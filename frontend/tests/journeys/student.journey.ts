// What a student really does, from the browser to the database and back.
import { expect, test, type Browser, type Page } from '@playwright/test';

const api = 'http://127.0.0.1:4100/api';
const password = 'Valid123!';
const pdf = (text: string) => Buffer.from(`%PDF-1.4\n1 0 obj<<>>endobj\n% ${text} ${Date.now()} ${Math.random()}\n%%EOF`);
const unique = (name: string) => `${name}_${Math.random().toString(36).slice(2, 8)}`;

type User = { id: string; username: string; token: string; refresh: string };

async function request(method: string, path: string, { token, body, form }: { token?: string; body?: unknown; form?: FormData } = {}) {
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
async function newUser(name: string): Promise<User> {
  const username = unique(name), email = `${username}@test.dev`;
  await request('POST', '/auth/register', { body: { username, email, password } });
  await request('POST', '/auth/verify', { body: { email, code: '123456' } });
  const session = await request('POST', '/auth/login', { body: { email, password } });
  const me = await request('GET', '/me', { token: session.token });
  return { id: me.id, username, token: session.token, refresh: session.refresh_token };
}

/** Only the local website and backend may be reached. */
const stayLocal = (page: Page) => page.route(url => url.hostname !== '127.0.0.1' && url.protocol.startsWith('http'), route => route.abort());

async function openAs(browser: Browser, user: User, path: string) {
  const page = await (await browser.newContext()).newPage();
  await stayLocal(page);
  await page.addInitScript(u => { localStorage.setItem('token', u.token); localStorage.setItem('refresh', u.refresh); }, user);
  await page.goto(path);
  return page;
}

test('sign up, log in, upload a note and find it again', async ({ page }) => {
  await stayLocal(page);
  const email = `${unique('journey')}@test.dev`;
  await page.goto('/');
  await page.getByRole('button', { name: 'Sign Up' }).first().click();
  await page.getByLabel('Full name').fill('Journey Student');
  await page.getByLabel('E-mail').fill(email);
  await page.getByLabel('Create password').fill(password);
  await page.getByLabel('Confirm password').fill(password);
  await page.getByRole('button', { name: 'Sign Up' }).last().click();
  for (const [index, digit] of [...'123456'].entries()) await page.getByLabel(`Digit ${index + 1} of 6`).fill(digit);
  await page.getByRole('button', { name: 'Verify email' }).click();
  await expect(page.getByText('Verified! Please sign in.')).toBeVisible();
  await page.getByLabel('E-mail').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign In', exact: true }).last().click();
  await expect(page.getByLabel('Find members by the books and research papers they have')).toBeVisible();

  await page.goto('/notes');
  await page.getByRole('button', { name: 'Create New Folder' }).first().click();
  await page.getByLabel('Folder Name').fill('CSE 3109');
  await page.getByRole('button', { name: 'Create Folder', exact: true }).click();
  await page.getByRole('button', { name: 'Open folder CSE 3109' }).click();
  await page.getByRole('button', { name: 'Upload PDF' }).first().click();
  await page.getByRole('dialog').locator('input[type=file]').setInputFiles({ name: 'lexer-slides.pdf', mimeType: 'application/pdf', buffer: pdf('slides') });
  await expect(page.getByRole('dialog')).toBeHidden();
  await expect(page.getByText('lexer-slides').first()).toBeVisible();

  await page.reload();
  const search = page.getByPlaceholder(/^Search (all folders and notes|in this folder)/);
  await search.fill('lexer');
  await expect(page.getByText('lexer-slides').first()).toBeVisible();
  await search.fill('no such note');
  await expect(page.getByText('lexer-slides')).toHaveCount(0);
});

test('request a book, receive it in chat and rate it', async ({ browser }) => {
  const [owner, reader] = await Promise.all([newUser('owner'), newUser('reader')]);
  const title = unique('Operating Systems');
  await request('PATCH', '/me', { token: owner.token, body: { sharing: true } });
  const item = await request('POST', '/items', { token: owner.token, body: { kind: 'book', title, author: 'Tanenbaum' } });
  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(pdf('book'))]), 'os-book.pdf');
  await request('POST', `/items/${item.id}/file`, { token: owner.token, form });

  const readerPage = await openAs(browser, reader, '/');
  await readerPage.getByLabel('Find members by the books and research papers they have').fill(title);
  await readerPage.getByRole('button', { name: 'Request file' }).click();
  await expect(readerPage.getByRole('button', { name: 'Request file' })).toHaveCount(0);

  const ownerPage = await openAs(browser, owner, '/messages');
  await ownerPage.getByRole('button', { name: /^Requests/ }).or(ownerPage.getByRole('tab', { name: /^Requests/ })).first().click();
  await expect(ownerPage.getByText(title)).toBeVisible();
  await ownerPage.getByRole('button', { name: 'Accept', exact: true }).click();
  await expect(ownerPage.getByText('os-book').first()).toBeVisible();

  await readerPage.goto(`/messages/${owner.id}`);
  await expect(readerPage.getByText('os-book').first()).toBeVisible();
  await readerPage.getByRole('button', { name: 'Right resource' }).click();
  const confirm = readerPage.getByRole('dialog', { name: 'Confirm right resource' });
  await confirm.getByRole('button').last().click();
  await expect(readerPage.getByRole('button', { name: 'Right resource' })).toHaveCount(0);
  await expect.poll(async () => (await request('GET', '/membership', { token: owner.token })).stats.right_count).toBe(1);
});

test('ask a question under a lecture and get an answer', async ({ browser }) => {
  const [asker, helper] = await Promise.all([newUser('asker'), newUser('helper')]);
  const lecture = '/courses/9001?playlist=9001&video=journeyvid1';
  const question = `${unique('Why')} does a parser need tokens?`;
  const askerPage = await openAs(browser, asker, lecture);
  await askerPage.getByLabel('Ask a question about this lecture…').fill(question);
  await askerPage.getByRole('button', { name: 'Ask', exact: true }).click();
  await expect(askerPage.getByLabel('Questions and answers').getByText(question)).toBeVisible();

  const helperPage = await openAs(browser, helper, lecture);
  const thread = helperPage.locator('.talk__thread').filter({ hasText: question });
  await thread.getByRole('button', { name: 'Answer', exact: true }).first().click();
  await helperPage.getByLabel('Add an answer…').fill('Because the grammar is written in tokens.');
  await helperPage.getByLabel('Add an answer…').locator('xpath=ancestor::*[contains(@class,"talk__composer")]').getByRole('button', { name: 'Answer', exact: true }).click();
  await expect(helperPage.getByText('Because the grammar is written in tokens.')).toBeVisible();

  const told = await request('GET', '/notifications', { token: asker.token });
  expect(told.some((n: any) => n.type === 'new_answer' && n.text.includes(helper.username))).toBe(true);
});

test('send a message request, accept it and chat', async ({ browser }) => {
  const [alice, bob] = await Promise.all([newUser('alice'), newUser('bob')]);
  const alicePage = await openAs(browser, alice, `/messages/${bob.id}`);
  await alicePage.getByPlaceholder(/^Write a short request/).fill('Hi, are you in CSE 3109?');
  await alicePage.getByRole('button', { name: 'Send request' }).click();
  await expect(alicePage.getByText('Request sent').first()).toBeVisible();

  const bobPage = await openAs(browser, bob, `/messages/${alice.id}`);
  await expect(bobPage.getByText('Hi, are you in CSE 3109?').first()).toBeVisible();
  await bobPage.getByRole('button', { name: 'Accept', exact: true }).first().click();
  await bobPage.getByPlaceholder('Aa').fill('Yes! See you in class.');
  await bobPage.getByRole('button', { name: 'Send message' }).click();
  await expect(bobPage.getByText('Yes! See you in class.').first()).toBeVisible();

  await alicePage.reload();
  await expect(alicePage.getByText('Yes! See you in class.').first()).toBeVisible();
  await expect(alicePage.getByPlaceholder('Aa')).toBeVisible();
});
