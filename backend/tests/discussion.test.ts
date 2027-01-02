// Questions and answers under a lecture: votes, ratings, replies, editing, deleting.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { skip, startTestApp, useTestSettings, type TestApp, type TestUser } from './helpers/test-app.js';

useTestSettings();
let app: TestApp, asker: TestUser, helper: TestUser, admin: TestUser, playlist: number, base: string;

before(async () => {
  if (skip) return;
  app = await startTestApp();
  asker = await app.signUp('qa_asker');
  helper = await app.signUp('qa_helper');
  admin = await app.signUp('qa_admin', { admin: true });
  const id = async (sql: string, params: unknown[] = []) => (await app.pool.query(sql, params)).rows[0].id as number;
  const course = await id(`insert into courses(title, slug) values ('Test Course','test-course-discussion') returning id`);
  const creator = await id(`insert into creators(name) values ('Discussion Test Channel') returning id`);
  playlist = await id(
    `insert into playlists(course_id, creator_id, title, url) values ($1,$2,'Lectures','https://www.youtube.com/playlist?list=PLdiscussion') returning id`,
    [course, creator]);
  await app.pool.query(`insert into playlist_videos(playlist_id, video_id, title, position) values ($1,'lecture-1','Lecture 1',0), ($1,'lecture-2','Lecture 2',1)`, [playlist]);
  base = `/playlists/${playlist}/videos/lecture-1/questions`;
});
after(async () => { await app?.close(); });

const list = (who: TestUser, query = ''): Promise<any[]> => app.ok(200, 'GET', base + query, { token: who.token });
async function ask(body: string) {
  assert.deepEqual(await app.ok(201, 'POST', base, { token: asker.token, body: { body } }), { pending: false });
  return (await list(asker)).find(q => q.body === body)!;
}
const answer = (questionId: number, body: string) =>
  app.ok(201, 'POST', `/questions/${questionId}/answers`, { token: helper.token, body: { body } });

test('lecture questions: ask, filter, search and edit', { skip }, async () => {
  const q = await ask('What does a lexer do?');
  assert.equal(q.mine, true);
  assert.equal((await list(helper)).find(x => x.id === q.id).mine, false);
  assert.ok((await list(helper, '?status=unanswered')).some(x => x.id === q.id));
  await answer(q.id, 'It turns characters into tokens.');
  assert.ok((await list(helper, '?status=answered')).some(x => x.id === q.id));
  assert.ok(!(await list(helper, '?status=unanswered')).some(x => x.id === q.id));
  assert.deepEqual((await list(helper, '?q=tokens')).map(x => x.id), [q.id], 'search also looks in the answers');

  const other = await app.ok(200, 'GET', `/playlists/${playlist}/videos/lecture-2/questions`, { token: asker.token });
  assert.ok(!other.some((x: any) => x.id === q.id), 'a question stays under its own lecture');

  await app.ok(404, 'PATCH', `/video-questions/${q.id}`, { token: helper.token, body: { body: 'Changed by someone else' } });
  await app.ok(200, 'PATCH', `/video-questions/${q.id}`, { token: asker.token, body: { body: 'What does a parser do?' } });
  assert.equal((await list(asker)).find(x => x.id === q.id).body, 'What does a parser do?');

  await app.ok(400, 'POST', base, { token: asker.token, body: { body: 'Hm?' } });
  await app.ok(404, 'POST', `/playlists/${playlist}/videos/no-such-video/questions`, { token: asker.token, body: { body: 'Is anyone here?' } });
  await app.ok(400, 'GET', `${base}?status=maybe`, { token: asker.token });
});

test('lecture questions: one vote per person, and popular questions come first', { skip }, async () => {
  const older = await ask('Why is recursion useful?');
  const newer = await ask('What is a stack frame?');
  const vote = (who: TestUser, value: unknown, id = older.id) => app.call('PUT', `/video-questions/${id}/vote`, { token: who.token, body: { vote: value } });
  const shown = async (who: TestUser) => (await list(who)).find(x => x.id === older.id);
  assert.equal((await vote(helper, 1)).status, 200);
  assert.equal((await vote(helper, 1)).status, 200);
  assert.equal((await shown(helper)).likes, 1, 'voting twice counts once');
  assert.equal((await shown(helper)).my_vote, 1);
  assert.equal((await shown(asker)).my_vote, 0);
  const order = (await list(asker)).map(x => x.id);
  assert.ok(order.indexOf(older.id) < order.indexOf(newer.id));
  await vote(helper, -1);
  assert.equal((await shown(helper)).likes, 0);
  await vote(helper, 0);
  assert.equal((await shown(helper)).my_vote, 0);
  assert.equal((await vote(helper, 5)).status, 400);
  assert.equal((await vote(helper, 1, 999999)).status, 404);
});

test('answers: rate, edit and delete', { skip }, async () => {
  const q = await ask('What is a compiler?');
  const first = await answer(q.id, 'A translator for programs.');
  const second = await answer(q.id, 'It turns source code into machine code.');
  const rate = (who: TestUser, id: number, rating: unknown) => app.call('PUT', `/answers/${id}/rating`, { token: who.token, body: { rating } });
  assert.equal((await rate(helper, first.id, 3)).status, 400, 'not my own answer');
  assert.equal((await rate(asker, first.id, 4)).status, 400);
  assert.equal((await rate(asker, 999999, 2)).status, 404);
  assert.equal((await rate(asker, first.id, 1)).status, 200);
  assert.equal((await rate(asker, first.id, 2)).status, 200);
  assert.equal((await rate(admin, first.id, 3)).status, 200);
  let answers = (await list(asker)).find(x => x.id === q.id).answers;
  assert.equal(answers[0].id, first.id, 'the best rated answer comes first');
  assert.equal(answers[0].rating, 2.5);
  assert.equal(answers[0].ratings, 2, 'a changed rating replaces the old one');
  assert.equal(answers[0].my_rating, 2);

  await app.ok(404, 'PATCH', `/answers/${second.id}`, { token: asker.token, body: { body: 'changed' } });
  await app.ok(200, 'PATCH', `/answers/${second.id}`, { token: helper.token, body: { body: 'Edited answer.' } });
  await app.ok(404, 'DELETE', `/answers/${first.id}`, { token: asker.token });
  await app.ok(200, 'DELETE', `/answers/${first.id}`, { token: helper.token });
  answers = (await list(asker)).find(x => x.id === q.id).answers;
  assert.deepEqual(answers.map((a: any) => a.body), ['Edited answer.']);

  await app.ok(200, 'DELETE', `/answers/${second.id}`, { token: admin.token });
  assert.deepEqual((await list(asker)).find(x => x.id === q.id).answers, []);
  const { rowCount } = await app.pool.query(`select 1 from audit_logs where action='remove_content' and target_type='answer' and target_id::text=$1`, [String(second.id)]);
  assert.equal(rowCount, 1, 'an admin removal is logged');
});

test('answer replies: nest, edit and delete', { skip }, async () => {
  const q = await ask('What is a token?');
  const a = await answer(q.id, 'The smallest unit of a program.');
  const reply = (who: TestUser, body: unknown, id = a.id) => app.call('POST', `/answers/${id}/replies`, { token: who.token, body });
  const replies = async () => (await list(asker)).find(x => x.id === q.id).answers[0].replies;
  assert.equal((await reply(asker, { body: 'Like a word?' })).status, 201);
  const [top] = await replies();
  assert.equal((await reply(helper, { body: 'Exactly.', parent_id: top.id })).status, 201);
  assert.equal((await replies())[0].replies[0].body, 'Exactly.');
  assert.equal((await reply(asker, { body: '' })).status, 400);
  assert.equal((await reply(asker, { body: 'x' }, 999999)).status, 404);
  assert.equal((await reply(asker, { body: 'x', parent_id: 999999 })).status, 404);

  await app.ok(404, 'PATCH', `/answer-replies/${top.id}`, { token: helper.token, body: { body: 'changed' } });
  await app.ok(200, 'PATCH', `/answer-replies/${top.id}`, { token: asker.token, body: { body: 'Like a word in a sentence?' } });
  assert.ok((await replies())[0].edited_at);
  await app.ok(404, 'DELETE', `/answer-replies/${top.id}`, { token: helper.token });
  await app.ok(200, 'DELETE', `/answer-replies/${top.id}`, { token: admin.token });
  assert.deepEqual(await replies(), []);
});

test('questions: only the author or an admin can delete one', { skip }, async () => {
  const mine = await ask('Can I delete this question?');
  await app.ok(404, 'DELETE', `/questions/${mine.id}`, { token: helper.token });
  await app.ok(200, 'DELETE', `/questions/${mine.id}`, { token: asker.token });
  await app.ok(404, 'GET', `/questions/${mine.id}`, { token: asker.token });
  const rude = await ask('Is this question allowed here?');
  await app.ok(200, 'DELETE', `/questions/${rude.id}`, { token: admin.token });
  assert.ok(!(await list(asker)).some(x => x.id === rude.id));
});
