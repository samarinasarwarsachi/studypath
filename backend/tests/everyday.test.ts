// Smaller everyday features: to-do list, reminders, notifications, profile, GIFs, AI usage, playlist folders.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { PNG, fileForm, skip, startTestApp, uniquePdf, useTestSettings, type TestApp, type TestUser } from './helpers/test-app.js';

useTestSettings();
let app: TestApp, me: TestUser, other: TestUser;

before(async () => {
  if (skip) return;
  app = await startTestApp();
  me = await app.signUp('day_me');
  other = await app.signUp('day_other');
});
after(async () => { await app?.close(); });

const dayFromNow = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
const todos = (who = me): Promise<any[]> => app.ok(200, 'GET', '/todos', { token: who.token });
const addTodo = (body: Record<string, unknown>) => app.ok(201, 'POST', '/todos', { token: me.token, body });

test('to-do: a planned task can be edited, finished and deleted, by its owner only', { skip }, async () => {
  const task = await addTodo({ text: 'Lab report', due_date: dayFromNow(3), due_time: '14:30' });
  assert.equal(task.due_time, '14:30');
  assert.equal(task.daily_reset, false, 'a planned task is not cleared at midnight');
  const change = (body: unknown, who = me, method = 'PUT') => app.call(method, `/todos/${task.id}`, { token: who.token, body });
  const edited = (await change({ text: 'Lab report 2', description: 'Chapters 1-3', due_date: dayFromNow(4) })).data;
  assert.equal(edited.text, 'Lab report 2');
  assert.equal(edited.due_date, dayFromNow(4));
  assert.equal(edited.due_time, '14:30', 'fields that were not sent stay the same');
  assert.equal((await change({ done: 'yes' })).status, 400);
  assert.equal((await change({ text: 'stolen' }, other)).status, 404);

  const done = (await change({ done: true })).data;
  assert.ok(done.done && done.completed_at);
  assert.equal((await change({ done: false })).data.done, true, 'a finished task stays finished');
  await app.call('DELETE', `/todos/${task.id}`, { token: other.token });
  assert.ok((await todos()).some(t => t.id === task.id), 'another student cannot delete it');
  await app.ok(200, 'DELETE', `/todos/${task.id}`, { token: me.token });
  assert.ok(!(await todos()).some(t => t.id === task.id));
});

test('to-do: wrong dates, times and reminders are refused', { skip }, async () => {
  for (const body of [
    { due_date: dayFromNow(-3) }, { due_date: '2030-02-30' }, { due_date: '01/02/2030' },
    { due_date: dayFromNow(3), due_time: '25:00' },
    { reminder_enabled: true },
    { due_date: dayFromNow(3), reminder_enabled: true, reminder_offset_minutes: 0 },
    { due_date: dayFromNow(3), reminder_enabled: true, reminder_offset_minutes: 10081 },
  ]) {
    const r = await app.call('POST', '/todos', { token: me.token, body: { text: 'Bad', ...body } });
    assert.equal(r.status, 400, JSON.stringify(body));
  }
});

test('to-do: a finished task disappears after 24 hours', { skip }, async () => {
  const task = await addTodo({ text: 'Old and done', daily_reset: false });
  await app.ok(200, 'PATCH', `/todos/${task.id}`, { token: me.token, body: { done: true } });
  assert.ok((await todos()).some(t => t.id === task.id));
  await app.pool.query(`update todo_tasks set completed_at = now() - interval '25 hours' where id = $1`, [task.id]);
  assert.ok(!(await todos()).some(t => t.id === task.id));
});

test('reminder job: reminds once about tasks that are due, not about finished ones', { skip }, async () => {
  const { todoTaskReminders } = await import('../src/jobs/index.js');
  const remind = { due_date: dayFromNow(5), due_time: '10:00', reminder_enabled: true, reminder_offset_minutes: 60 };
  const due = await addTodo({ text: 'Submit thesis', ...remind });
  const done = await addTodo({ text: 'Already finished', ...remind });
  const later = await addTodo({ text: 'Not yet', ...remind });
  assert.equal(new Date(due.due_at).getTime() - new Date(due.remind_at).getTime(), 3_600_000, 'one hour before');
  assert.equal(await todoTaskReminders(), 0, 'nothing is due yet');

  await app.ok(200, 'PATCH', `/todos/${done.id}`, { token: me.token, body: { done: true } });
  await app.pool.query(`update todo_tasks set remind_at = now() - interval '1 minute' where id = any($1::bigint[])`, [[due.id, done.id]]);
  assert.equal(await todoTaskReminders(), 1);
  assert.equal(await todoTaskReminders(), 0, 'only once');
  const notes = (await app.ok(200, 'GET', '/notifications', { token: me.token })).filter((n: any) => n.type === 'todo_task_reminder');
  assert.equal(notes.length, 1);
  assert.match(notes[0].text, /"Submit thesis" is scheduled in 1 hour/);

  const moved = await app.ok(200, 'PUT', `/todos/${due.id}`, { token: me.token, body: { due_date: dayFromNow(6) } });
  assert.equal(moved.reminder_sent_at, null, 'a new date brings a new reminder');
  for (const t of [due, done, later]) await app.ok(200, 'DELETE', `/todos/${t.id}`, { token: me.token });
});

test('clean-up jobs: old daily tasks and old AI records go, recent ones stay', { skip }, async () => {
  const { cleanupOldTodos, pruneAiTables } = await import('../src/jobs/index.js');
  const old = await addTodo({ text: 'Old daily task' }), fresh = await addTodo({ text: 'Fresh daily task' });
  await app.pool.query('update todo_tasks set task_date = current_date - 8 where id = $1', [old.id]);
  assert.equal(await cleanupOldTodos(), 1);
  const left = (await app.pool.query('select id from todo_tasks where id = any($1::bigint[])', [[old.id, fresh.id]])).rows;
  assert.deepEqual(left.map(r => Number(r.id)), [fresh.id]);

  await app.pool.query('delete from rate_limit_hits');
  await app.pool.query(`insert into rate_limit_hits(key, window_start) values ('old', now() - interval '3 days'), ('new', now())`);
  await app.pool.query(
    `insert into ai_requests(user_id, usage_date, state, reserved_micros, cost_micros, created_at, settled_at) values
       ($1, current_date - 40, 'completed', 1, 1, now() - interval '40 days', now() - interval '40 days'),
       ($1, current_date, 'completed', 1, 1, now(), now())`, [me.id]);
  assert.equal(await pruneAiTables(), 2);
  assert.deepEqual((await app.pool.query('select key from rate_limit_hits')).rows, [{ key: 'new' }]);
});

test('notifications: unread count and marking as read are personal', { skip }, async () => {
  const add = async (user: TestUser, message: string) => Number((await app.pool.query(
    `insert into notifications(user_id, type, message) values ($1,'report_outcome',$2) returning id`, [user.id, message])).rows[0].id);
  const unread = async (who: TestUser) => (await app.ok(200, 'GET', '/notifications/unread-count', { token: who.token })).count;
  await app.ok(200, 'POST', '/notifications/read', { token: me.token, body: {} });
  const a = await add(me, 'one'), theirs = await add(other, 'theirs');
  await add(me, 'two');
  const theirCount = await unread(other);
  assert.equal(await unread(me), 2);
  await app.ok(200, 'POST', '/notifications/read', { token: me.token, body: { ids: [a, theirs] } });
  assert.equal(await unread(me), 1);
  assert.equal(await unread(other), theirCount, 'I cannot mark someone else\'s as read');
  await app.ok(200, 'POST', '/notifications/read', { token: me.token, body: {} });
  assert.equal(await unread(me), 0);
  await app.ok(400, 'POST', '/notifications/read', { token: me.token, body: { ids: ['x'] } });
});

test('profile: photo upload and user name check', { skip }, async () => {
  const photo = (name: string, bytes: Buffer) => app.call('POST', '/me/avatar', { token: me.token, form: fileForm(name, bytes) });
  const saved = await photo('me.png', PNG);
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  assert.match((await app.ok(200, 'GET', '/me', { token: me.token })).avatar_url, /^https:\/\/storage\.test\//);
  assert.equal((await photo('me.pdf', uniquePdf())).status, 400);
  assert.equal((await photo('me.png', Buffer.from('not a picture'))).status, 400);

  const free = (name: string) => app.call('GET', `/me/username-availability?username=${name}`, { token: me.token });
  assert.equal((await free('brand_new_name')).data.available, true);
  assert.equal((await free(other.username)).data.available, false);
  assert.equal((await free(me.username)).data.available, true, 'my own name is fine');
  assert.equal((await free('a')).status, 400);
});

test('sign-in: code status is shown, and logging out ends the session', { skip }, async () => {
  const status = await app.ok(200, 'POST', '/auth/verification-status', { body: { email: 'nobody@test.dev' } });
  assert.equal(status.failed_attempts, 0);
  assert.equal(status.lock_seconds, 0);
  await app.ok(400, 'POST', '/auth/verification-status', { body: { email: 'not-an-email' } });
  const guest = await app.signUp('day_guest');
  await app.ok(200, 'POST', '/auth/logout', { token: guest.token });
  await app.ok(401, 'GET', '/me', { token: guest.token });
});

test('AI usage starts at zero and needs a login', { skip }, async () => {
  const usage = await app.ok(200, 'GET', '/ai/usage', { token: other.token });
  assert.ok(usage.max_question_chars > 0);
  assert.ok(Object.values(usage).includes(0), JSON.stringify(usage));
  await app.ok(401, 'GET', '/ai/usage');
});

test('GIF search: results are cleaned and remembered, and the key stays on the server', { skip }, async t => {
  await app.ok(503, 'GET', '/gifs?q=cat', { token: me.token });
  process.env.GIPHY_API_KEY = 'secret-test-key';
  const realFetch = globalThis.fetch;
  const asked: URL[] = [];
  let broken = false;
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = new URL(String(input?.url ?? input));
    if (url.hostname !== 'api.giphy.com') return realFetch(input, init);
    asked.push(url);
    if (broken) return new Response('{}', { status: 500 });
    const image = (name: string) => ({ url: `https://media.giphy.com/media/1/${name}.gif`, width: '200', height: '100' });
    return Response.json({ data: [
      { id: 1, title: 'Cat', images: { fixed_width_small: image('small'), fixed_height: image('big') } },
      { id: 2, title: 'No picture', images: {} },
    ] });
  }) as typeof fetch;
  t.after(() => { globalThis.fetch = realFetch; process.env.GIPHY_API_KEY = ''; });

  const found = await app.ok(200, 'GET', '/gifs?q=cat', { token: me.token });
  assert.deepEqual(found.items.map((g: any) => g.id), ['1'], 'results without a picture are left out');
  assert.ok(!JSON.stringify(found).includes('secret-test-key'));
  await app.ok(200, 'GET', '/gifs?q=CAT', { token: me.token });
  assert.equal(asked.length, 1, 'the same search is not sent twice');
  assert.equal(asked[0].searchParams.get('rating'), 'pg');
  broken = true;
  await app.ok(502, 'GET', '/gifs?q=dog', { token: me.token });
});

test('playlist folders: only the owner can delete one', { skip }, async () => {
  const folder = await app.ok(201, 'POST', '/playlist-folders', { token: me.token, body: { name: 'Exam prep' } });
  await app.ok(409, 'POST', '/playlist-folders', { token: me.token, body: { name: 'exam PREP' } });
  await app.ok(404, 'DELETE', `/playlist-folders/${folder.id}`, { token: other.token });
  await app.ok(200, 'DELETE', `/playlist-folders/${folder.id}`, { token: me.token });
  assert.deepEqual(await app.ok(200, 'GET', '/playlist-folders', { token: me.token }), []);
});
