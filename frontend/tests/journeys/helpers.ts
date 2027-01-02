// Shared by all browser journeys: accounts made through the API, and pages that can only reach this computer.
import { expect, type Browser, type Page } from '@playwright/test';

export const api = 'http://127.0.0.1:4100/api';
/** The search box on the home page: seeing it means the student is signed in. */
export const homeSearch = /^Find members by the books/;
export const password = 'Valid123!';
export const pdf = (text: string) => Buffer.from(`%PDF-1.4\n1 0 obj<<>>endobj\n% ${text} ${Date.now()} ${Math.random()}\n%%EOF`);
export const unique = (name: string) => `${name}_${Math.random().toString(36).slice(2, 8)}`;

export type User = { id: string; username: string; token: string; refresh: string };

export async function request(method: string, path: string, { token, body, form }: { token?: string; body?: unknown; form?: FormData } = {}) {
  const res = await fetch(api + path, {
    method,
    headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: form ?? (body ? JSON.stringify(body) : undefined),
  });
  const data = await res.json();
  expect(res.ok, `${method} ${path}: ${JSON.stringify(data)}`).toBe(true);
  return data;
}

/** A ready account, made through the API so each journey only clicks through its own subject. */
export async function newUser(name: string): Promise<User> {
  const username = unique(name), email = `${username}@test.dev`;
  await request('POST', '/auth/register', { body: { username, email, password } });
  await request('POST', '/auth/verify', { body: { email, code: '123456' } });
  const session = await request('POST', '/auth/login', { body: { email, password } });
  const me = await request('GET', '/me', { token: session.token });
  return { id: me.id, username, token: session.token, refresh: session.refresh_token };
}

/** Only the local website and backend may be reached. */
export const stayLocal = (page: Page) => page.route(url => url.hostname !== '127.0.0.1' && url.protocol.startsWith('http'), route => route.abort());

export async function openAs(browser: Browser, user: User, path: string) {
  const page = await (await browser.newContext()).newPage();
  await stayLocal(page);
  await page.addInitScript(u => { localStorage.setItem('token', u.token); localStorage.setItem('refresh', u.refresh); }, user);
  await page.goto(path);
  return page;
}

const session = (data: any, me: any): User => ({ id: me.id, username: me.username, token: data.token, refresh: data.refresh_token });

/** The administrator that backend/tests/helpers/journeys-server.ts creates. */
export async function adminUser(): Promise<User> {
  const data = await request('POST', '/auth/login', { body: { email: 'journey_admin@test.dev', password: 'passw0rdX!' } });
  return session(data, await request('GET', '/me', { token: data.token }));
}

/** A student with something on every page, and a friend who has written to them. */
export async function busyStudent() {
  const [student, friend] = await Promise.all([newUser('busy'), newUser('friend')]);
  const { token } = student;
  const note = await request('POST', '/notes', { token, body: { collection: 'CSE 3109', title: 'Lexer summary', content: '<p>Tokens and patterns</p>' } });
  await request('POST', '/items', { token, body: { kind: 'book', title: 'Compilers', author: 'Aho' } });
  await request('POST', '/items', { token, body: { kind: 'paper', title: 'Attention Is All You Need', author: 'Vaswani, A.', year: 2017, publication_name: 'Conference', field: 'AI/ML' } });
  await request('POST', '/todos', { token, body: { text: 'Read chapter 3', daily_reset: false } });
  await request('POST', `/messages/${student.id}`, { token: friend.token, body: { body: 'Hi, shall we study together?' } });
  await request('PATCH', `/message-requests/${friend.id}`, { token, body: { action: 'accept' } });
  await request('POST', '/playlists/9001/videos/journeyvid1/questions', { token, body: { body: 'What is a regular expression?' } });
  return { student, friend, noteId: note.id as number };
}

/** Every page a signed-in student can open. */
export const pagesOf = ({ friend, noteId }: { friend: User; noteId: number }): Array<[name: string, path: string]> => [
  ['home', '/'], ['courses', '/courses'], ['lecture', '/courses/9001?playlist=9001&video=journeyvid1'],
  ['notes', '/notes'], ['note editor', `/notes/edit/${noteId}`], ['books', '/books'], ['research', '/research'],
  ['to-do', '/todos'], ['messages', '/messages'], ['chat', `/messages/${friend.id}`], ['assistant', '/assistant'],
  ['notifications', '/notifications'], ['profile', '/profile'], ['public profile', `/users/${friend.username}`], ['settings', '/settings'],
];

/** Waits until a page shows its real content instead of "Loading". */
export async function settled(page: Page) {
  await expect(page.locator('h1, h2, .ne-title-input, .m-field textarea').filter({ visible: true }).first()).toBeVisible();
  await expect(page.getByText(/^(Loading|Opening)/)).toHaveCount(0);
}
