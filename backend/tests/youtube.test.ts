// YouTube course discovery against a real disposable PostgreSQL; YouTube and Gemini are faked.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import type { AddressInfo } from 'node:net';
import { assertDisposableTestDatabaseUrl, assertDisposableTestPool } from './helpers/test-database-safety.js';

process.env.NODE_ENV = 'test';
process.env.YOUTUBE_API_KEY = 'fake-key';
process.env.COURSE_AI_API_URL = 'https://ai.test';
process.env.COURSE_AI_API_KEY = 'fake';
const URL_ = assertDisposableTestDatabaseUrl(process.env.TEST_DATABASE_URL);
const skip = URL_ ? false : 'set TEST_DATABASE_URL to run';

let pool: pg.Pool, server: any, base = '', token = '', searches = 0;

const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
async function fakeFetch(url: string, init?: RequestInit) {
  if (!url.startsWith('https://www.googleapis.com/youtube/')) {
    const asked = JSON.parse(String(init?.body)).messages[1].content;
    // answers must reach the AI together with the course they were asked in
    if (asked.includes('"answer"')) assert.match(asked, /"course":"Compiler Design"/);
    if (asked === 'agile model' || asked === 'lexer') return answer({ choices: [{ message: { content: asked === 'lexer' ? 'Compiler Design' : 'software engineering' } }] });
    if (asked === 'compiler design' || asked === 'quantum computing' || asked === 'data structures and algorithms') return answer({ choices: [{ message: { content: asked } }] });
    if (asked === 'funny cats') return answer({ choices: [{ message: { content: 'NONE' } }] });
    if (asked.includes('this is nothing')) return answer({ choices: [{ message: { content: 'NO' } }] });
    return answer({ choices: [{ message: { content: asked === 'funny cats' || asked === 'hello friends' ? 'NO' : asked === 'Compiler Design' ? 'compiler design' : 'YES' } }] });
  }
  const u = new URL(url), name = u.pathname.split('/').pop();
  if (name === 'search') {
    searches++;
    if (u.searchParams.get('q')!.startsWith('quantum')) return answer({ error: { errors: [{ reason: 'quotaExceeded' }] } }, 403);
    return answer({ items: [{ id: { playlistId: 'PLtest1' } }] });
  }
  if (name === 'playlists') return answer({ items: [{ id: 'PLtest1', snippet: { title: 'Compiler lectures', channelTitle: 'Test Channel' }, contentDetails: { itemCount: 5 } }] });
  if (u.searchParams.get('part') === 'statistics') return answer({ items: [{ id: 'v1', statistics: { viewCount: '1200' } }] });
  if (name === 'playlistItems') return answer({ items: ['v1', 'v2', 'hidden'].map(id => ({ snippet: { title: id, resourceId: { videoId: id } } })) });
  return answer({ items: ['v1', 'v2'].map(id => ({ id, status: { embeddable: true, privacyStatus: 'public' } })) });
}

const call = async (method: string, path: string, body?: unknown) => {
  const res = await fetch(base + '/api' + path, {
    method, body: body ? JSON.stringify(body) : undefined,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
  });
  return { status: res.status, data: await res.json() as any };
};

before(async () => {
  if (skip) return;
  pool = new pg.Pool({ connectionString: URL_, max: 4 });
  await assertDisposableTestPool(pool, URL_);
  (await import('../src/db.js')).__setPoolForTests(pool);
  await (await import('./helpers/reset-integration-database.js')).resetIntegrationDatabase(pool);
  await pool.query(`delete from courses where slug = 'compiler-design'`);
} );

after(async () => { server?.close(); await pool?.end(); });

test('discover, cache, watch, resume and purge', { skip }, async () => {
  const yt = await import('../src/services/youtube.js');
  yt.http.fetch = fakeFetch;
  const user = (await pool.query('insert into auth.users(id, email, email_confirmed_at) values (gen_random_uuid(), $1, now()) returning id', ['yt@test.dev'])).rows[0].id;
  await pool.query('update users set is_verified = true where id = $1', [user]).catch(() => {});
  const { createApp } = await import('../src/app.js');
  const fakes = (await import('./helpers/fakes.js')).makeFakes(pool);
  fakes.auth.verifyToken = async () => ({ id: user, email: 'yt@test.dev' }) as any;
  server = createApp(fakes).listen(0);
  await new Promise(r => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  token = 'any';

  const found = await call('POST', '/courses/discover', { q: '  Compiler   Design ' });
  assert.equal(found.status, 200, JSON.stringify(found.data));
  const again = await call('POST', '/courses/discover', { q: 'compiler design' });
  assert.equal(again.data.courseId, found.data.courseId);
  assert.equal(searches, 1, 'second search is served from the database');
  await pool.query('update courses set playlist_depth = 0 where id = $1', [found.data.courseId]);
  await call('POST', '/courses/discover', { q: 'compiler design' });
  await call('POST', '/courses/discover', { q: 'compiler design' });
  assert.equal(searches, 2, 'an older subject is searched once more, only once');
  await pool.query('delete from youtube_search_log');
  assert.equal((await call('POST', '/courses/discover', { q: 'funny cats' })).status, 400);
  assert.equal((await call('POST', '/courses/discover', { q: 'quantum computing' })).data.code, 'YOUTUBE_QUOTA');
  await call('POST', '/courses/discover', { q: 'dsa' });
  assert.equal(searches, 5, 'DSA uses the seeded course but still needs real playlists');

  await pool.query(`delete from courses where slug = 'software-engineering'`);
  await pool.query('delete from youtube_search_log');
  const sub = await call('POST', '/courses/discover', { q: 'Agile Model' });
  assert.equal(sub.data.topic, 'agile model', JSON.stringify(sub.data));
  const folder = (await call('GET', `/courses/${sub.data.courseId}`)).data;
  assert.equal(folder.course.title, 'Software Engineering', 'the folder carries the main course name');
  assert.deepEqual([folder.playlists[0].is_main, folder.playlists[0].topics], [false, ['agile model']]);
  const n = searches;
  assert.deepEqual((await call('POST', '/courses/discover', { q: 'agile model' })).data, sub.data);
  assert.equal(searches, n, 'a saved topic needs no new search');
  assert.equal((await call('POST', '/courses/discover', { q: 'lexer' })).data.courseId, found.data.courseId, 'filed into the existing course');
  await pool.query('delete from youtube_search_log');
  const course = await call('GET', `/courses/${found.data.courseId}`);
  assert.equal(course.data.course.title, 'Compiler Design');
  const id = course.data.playlists[0].id;
  let lectures = await call('GET', `/playlists/${id}/lectures`);
  assert.deepEqual(lectures.data.lectures.map((l: any) => l.video_id), ['v1', 'v2'], 'non-embeddable video hidden');
  assert.equal((await call('PUT', `/playlists/${id}/lectures/v1/progress`, { completed: true })).status, 200);
  assert.equal((await call('PUT', `/playlists/${id}/lectures/nope/progress`, { completed: true })).status, 404);
  lectures = await call('GET', `/playlists/${id}/lectures`);
  assert.equal(lectures.data.resume, 'v2');
  assert.equal((await call('GET', '/continue-learning')).data[0].course_id, found.data.courseId);
  await call('POST', `/my-courses/${found.data.courseId}`);
  assert.equal((await call('GET', '/my-playlists')).data[0].id, id);

  assert.equal((await call('GET', `/courses/${found.data.courseId}`)).data.playlists[0].view_count, 1200);
  assert.equal((await call('GET', '/popular-playlists')).data[0].id, id);
  const qa = `/playlists/${id}/videos/v1/questions`;
  assert.equal((await call('POST', qa, { body: 'hello friends' })).status, 422);
  assert.equal((await call('POST', qa, { body: 'What is a lexer?' })).status, 201);
  const question = (await call('GET', qa)).data[0];
  assert.equal((await call('POST', `/questions/${question.id}/answers`, { body: 'It splits text into tokens' })).status, 400, 'no answering your own question');
  const other_user = (await pool.query('insert into auth.users(id, email, email_confirmed_at) values (gen_random_uuid(), $1, now()) returning id', ['yt2@test.dev'])).rows[0].id;
  await pool.query('update users set is_verified = true where id = $1', [other_user]).catch(() => {});
  const asker = fakes.auth.verifyToken;
  fakes.auth.verifyToken = async () => ({ id: other_user, email: 'yt2@test.dev' }) as any;
  token = 'other';
  assert.equal((await call('POST', `/questions/${question.id}/answers`, { body: 'It splits text into tokens' })).status, 201);
  assert.equal((await call('POST', `/questions/${question.id}/answers`, { body: 'this is nothing' })).status, 422);
  const answer = (await call('GET', qa)).data[0].answers[0];
  assert.equal((await call('PATCH', `/answers/${answer.id}`, { body: 'this is nothing' })).status, 422);
  assert.equal((await call('PUT', `/answers/${answer.id}/rating`, { rating: 3 })).status, 400, 'no self rating');
  fakes.auth.verifyToken = asker;
  token = 'any';
  const other = `/playlists/${id}/videos/v2/questions`;
  assert.equal((await call('GET', other)).data.length, 0);
  assert.equal((await call('GET', `${other}?q=lexer`)).data.length, 1, 'search covers other lectures');
  assert.equal((await call('GET', `${other}?q=tokens`)).data.length, 1, 'search covers answers');
  assert.equal((await call('GET', `${qa}?status=answered`)).data.length, 1);
  assert.equal((await call('GET', `${qa}?status=unanswered`)).data.length, 0);
  assert.equal((await call('POST', '/videos/v1/comments', { body: 'Clear lecture' })).status, 201);
  const comments = (await call('GET', '/videos/v1/comments')).data;
  assert.equal(comments[0].body, 'Clear lecture');
  assert.equal((await call('PATCH', `/video-comments/${comments[0].id}`, { body: 'Very clear' })).status, 200);
  assert.equal((await call('POST', '/videos/v1/comments', { body: 'I agree', parent_id: comments[0].id })).status, 201);
  assert.equal((await call('GET', '/videos/v1/comments')).data[0].replies[0].body, 'I agree');
  assert.equal((await call('DELETE', `/video-comments/${comments[0].id}`)).status, 200);
  const book = (await pool.query(`insert into resources(type, title) values ('book', 'Compiler Design') returning id`)).rows[0].id;
  await pool.query('insert into user_resources(user_id, resource_id) values ($1,$2)', [user, book]);
  await pool.query('delete from book_subjects');
  const shelf = await call('GET', '/book-playlists');
  assert.equal(shelf.status, 200, JSON.stringify(shelf.data));
  await pool.query(`update playlists set views_at = now() - interval '31 days'`);
  await pool.query(`update playlists set fetched_at = now() - interval '31 days' where youtube_playlist_id is not null`);
  await pool.query(`update playlist_videos set fetched_at = now() - interval '31 days'`);
  await yt.purgeStaleYouTubeData();
  assert.equal((await pool.query('select title from playlists where id = $1', [id])).rows[0].title, 'YouTube playlist');
  assert.equal((await pool.query('select count(*)::int n from playlist_videos')).rows[0].n, 0);
  assert.equal(shelf.data.playlists[0].course_id, found.data.courseId);
  assert.equal((await call('GET', `/courses/${found.data.courseId}`)).data.playlists[0].title, 'Compiler lectures', 'refetched on open');
  assert.equal((await call('GET', `/playlists/${id}/lectures`)).data.lectures[0].completed, true, 'progress survives');
});
