// The screens the student journeys do not reach, used the way a student uses them.
import { expect, test } from '@playwright/test';
import { adminUser, busyStudent, newUser, openAs, request, unique } from './helpers';

// Replaces YouTube's player: it loads at once, and the test decides when it plays and pauses.
const FAKE_YOUTUBE = `
  window.YT = { PlayerState: { ENDED: 0, PLAYING: 1, PAUSED: 2 }, Player: function (host, options) {
    window.player = { video: options.videoId, start: options.playerVars.start, fire: data => options.events.onStateChange({ data }) };
    this.getCurrentTime = () => 42; this.destroy = () => {};
  } };
  window.onYouTubeIframeAPIReady();`;

test('video player: plays, remembers the position and marks a lecture as completed', async ({ browser }) => {
  const user = await newUser('viewer');
  const page = await openAs(browser, user, '/');
  await page.route('https://www.youtube.com/iframe_api', route => route.fulfill({ contentType: 'text/javascript', body: FAKE_YOUTUBE }));
  const player = (key: 'video' | 'start') => page.evaluate(k => (window as any).player?.[k], key);
  await page.goto('/courses/9001?playlist=9001&video=journeyvid1');
  await expect.poll(() => player('video')).toBe('journeyvid1');
  const saved = page.waitForResponse(r => r.url().endsWith('/progress') && r.request().postData()?.includes('42') === true);
  await page.evaluate(() => (window as any).player.fire(2)); // pause at 42 seconds
  expect((await saved).ok()).toBe(true);
  await page.reload();
  await expect.poll(() => player('start')).toBe(42);

  await page.getByRole('button', { name: 'Mark as completed' }).click();
  await expect(page.getByRole('button', { name: 'Mark as not completed' })).toBeVisible();
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await expect.poll(() => player('video')).toBe('journeyvid2');
  await expect.poll(async () => (await request('GET', '/playlists/9001/lectures', { token: user.token })).lectures[0].completed).toBe(true);
});

test('note editor: writing and formatting are saved, and a locked note cannot be changed', async ({ browser }) => {
  const user = await newUser('writer');
  const note = await request('POST', '/notes', { token: user.token, body: { collection: 'CSE 3109', title: 'Draft', content: '<p>First line</p>' } });
  const content = async () => (await request('GET', `/notes/${note.id}`, { token: user.token })).content as string;
  const page = await openAs(browser, user, `/notes/edit/${note.id}`);
  const editor = page.locator('.ProseMirror').first();
  await expect(editor).toContainText('First line');
  await editor.click();
  await page.keyboard.press('Control+End');
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Bold', exact: true }).click();
  await page.keyboard.type('Important rule');
  await page.getByLabel('Note title').fill('Final version');
  await expect.poll(content).toContain('<strong>Important rule</strong>');
  await expect.poll(async () => (await request('GET', `/notes/${note.id}`, { token: user.token })).title).toBe('Final version');

  await page.reload();
  await expect(editor).toContainText('Important rule');
  await page.getByRole('button', { name: 'Lock note' }).click();
  await expect(page.getByRole('button', { name: 'Unlock note' })).toBeVisible();
  await expect(editor).toHaveAttribute('contenteditable', 'false');
});

test('to-do: add a task, see it in the calendar and finish it', async ({ browser }) => {
  const user = await newUser('planner');
  const today = (await request('POST', '/todos', { token: user.token, body: { text: 'Planned for today' } })).user_today as string;
  const page = await openAs(browser, user, '/todos');
  await page.getByRole('button', { name: 'Create A New Schedule' }).first().click();
  const form = page.getByRole('dialog');
  await form.locator('#td-title').fill('Finish the lab report');
  await form.getByRole('button', { name: /^Personal/ }).click();
  await form.locator('button[type=submit]').click();
  await expect(form).toBeHidden();
  await expect(page.getByText('Finish the lab report').first()).toBeVisible();

  await page.getByRole('button', { name: /^My Calendar/ }).click();
  const day = new Date(`${today}T12:00:00`).toDateString();
  await page.getByRole('button', { name: new RegExp(`^${day}.*task`) }).click();
  await expect(page.locator('.td-cal__panel').getByText('Planned for today')).toBeVisible();
  await page.locator('.td-cal__panel').getByRole('button', { name: 'Mark "Planned for today" complete' }).click();
  await page.getByRole('dialog', { name: 'Confirm completion' }).getByRole('button', { name: 'Yes' }).click();
  await expect.poll(async () => (await request('GET', '/todos', { token: user.token })).find((t: any) => t.text === 'Planned for today').done).toBe(true);
});

test('AI assistant: the answer appears and is still there after a reload', async ({ browser }) => {
  const page = await openAs(browser, await newUser('curious'), '/assistant');
  await page.getByLabel('Message Study Assistant').fill('What is a lexer?');
  await page.getByRole('button', { name: 'Send message' }).click();
  await expect(page.locator('.assistant-message.from-assistant').last()).toContainText('Test tutor: you asked');
  await page.reload();
  await page.locator('.assistant-history').getByRole('button').first().click();
  await expect(page.locator('.assistant-message.from-user').first()).toContainText('What is a lexer?');
  await expect(page.locator('.assistant-message.from-assistant').first()).toContainText('Test tutor');
});

test('research: a paper needs a type, and can then be found', async ({ browser }) => {
  const user = await newUser('researcher');
  const page = await openAs(browser, user, '/research');
  await page.getByRole('button', { name: /(Create New Folder|\+ New folder)/ }).first().click();
  await page.getByRole('dialog').getByRole('textbox').first().fill('Thesis');
  await page.getByRole('dialog').getByRole('button', { name: /Create|Save/ }).last().click();
  await page.getByRole('button', { name: /Thesis/ }).first().click();
  await page.getByRole('button', { name: /Add paper/ }).first().click();
  const form = page.getByRole('dialog', { name: 'Add a paper' });
  const title = unique('Graph neural networks');
  await form.getByLabel('Title', { exact: true }).fill(title);
  await form.getByLabel('Year').fill('2023');
  await form.getByRole('button', { name: 'Add paper' }).click();
  await expect(form.getByText('Choose Journal or Conference')).toBeVisible();
  await form.getByRole('combobox', { name: 'Journal or conference' }).click();
  await page.getByRole('option', { name: 'Conference' }).click();
  await form.getByRole('button', { name: 'Add paper' }).click();
  await expect(form).toBeHidden();
  await expect(page.getByText(title).first()).toBeVisible();
});

test('profiles: My Activity lists my question, and others never see my e-mail', async ({ browser }) => {
  const { student, friend } = await busyStudent();
  const mine = await openAs(browser, student, '/profile');
  await expect(mine.getByRole('region', { name: 'My Activity' }).getByText('What is a regular expression?')).toBeVisible();
  const theirs = await openAs(browser, friend, `/users/${student.username}`);
  await expect(theirs.getByRole('heading', { level: 1 })).toContainText(student.username);
  await expect(theirs.locator('body')).not.toContainText(`${student.username}@test.dev`);
});

test('settings: theme and time zone are kept', async ({ browser }) => {
  const user = await newUser('settler');
  const page = await openAs(browser, user, '/settings');
  const theme = () => page.evaluate(() => document.documentElement.dataset.theme);
  const before = await theme();
  await page.getByRole('button', { name: /theme/i }).first().click();
  await page.locator('.theme-option:not(.active)').first().click();
  await expect.poll(theme).not.toBe(before);
  const chosen = await theme();
  await page.reload();
  await expect.poll(theme).toBe(chosen);
  await page.getByRole('button', { name: /timezone/i }).first().click();
  await page.getByLabel('Timezone').selectOption('UTC');
  await page.getByRole('button', { name: 'Save timezone' }).click();
  await expect.poll(async () => (await request('GET', '/me', { token: user.token })).timezone).toBe('UTC');
});

test('admin: a report can be handled; students get nothing', async ({ browser }) => {
  const [admin, student, reporter] = await Promise.all([adminUser(), newUser('reported'), newUser('reporter')]);
  const body = `${unique('Is this')} question rude?`;
  await request('POST', '/playlists/9001/videos/journeyvid2/questions', { token: student.token, body: { body } });
  const find = async () => (await request('GET', '/playlists/9001/videos/journeyvid2/questions', { token: reporter.token })).find((q: any) => q.body === body);
  const reason = unique('This is rude');
  await request('POST', '/reports', { token: reporter.token, body: { kind: 'question', target_id: (await find()).id, reason } });

  const studentPage = await openAs(browser, student, '/admin');
  await expect(studentPage.getByText(reason)).toHaveCount(0);
  await expect(studentPage.locator('.admin-stats')).toHaveCount(0);
  const page = await openAs(browser, admin, '/admin');
  await page.locator('.card').filter({ hasText: reason }).getByRole('button', { name: 'Remove' }).click();
  await expect(page.getByText(/^Report #\d+ removed/)).toBeVisible();
  expect(await find()).toBeUndefined();
});

test('notifications are listed, and signing out really ends the session', async ({ browser }) => {
  const { student } = await busyStudent();
  const page = await openAs(browser, student, '/notifications');
  await expect(page.getByText(/message request/).first()).toBeVisible();
  await page.evaluate(() => { (window as any).stillHere = true; });
  await page.getByRole('button', { name: 'Sign out' }).filter({ visible: true }).first().click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Log out' }).click();
  await expect(page.getByRole('button', { name: 'Sign In', exact: true }).first()).toBeVisible();
  const me = await fetch('http://127.0.0.1:4100/api/me', { headers: { Authorization: `Bearer ${student.token}` } });
  expect(me.status).toBe(401);
});
