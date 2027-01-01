// Profile rating, public profile and My Activity against a real PostgreSQL (same safety rules as integration.test.ts).
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import pg from 'pg';
import { assertDisposableTestDatabaseUrl, assertDisposableTestPool } from './helpers/test-database-safety.js';

const URL_ = assertDisposableTestDatabaseUrl(process.env.TEST_DATABASE_URL);
const skip = URL_ ? false : 'set TEST_DATABASE_URL to run integration tests';
if (URL_) { process.env.NODE_ENV = 'test'; process.env.DATABASE_URL = URL_; process.env.DATABASE_SSL = 'false'; }

let pool: pg.Pool, server: Server, base: string;
const tokens = new Map<string, string>();
const user: Record<string, { id: string; token: string; username: string }> = {};
let course = 0, playlist = 0;

const call = async (who: string, method: string, path: string, body?: object) => {
  const res = await fetch(`${base}/api${path}`, {
    method, body: body && JSON.stringify(body),
    headers: { Authorization: `Bearer ${user[who].token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
  });
  return { status: res.status, data: await res.json().catch(() => ({})) as any };
};
const q = async (sql: string, params: unknown[] = []) => (await pool.query(sql, params)).rows;

before(async () => {
  if (skip) return;
  pool = new pg.Pool({ connectionString: URL_, max: 4 });
  await assertDisposableTestPool(pool, URL_);
  const { __setPoolForTests } = await import('../src/db.js');
  __setPoolForTests(pool);
  const { resetIntegrationDatabase } = await import('./helpers/reset-integration-database.js');
  await resetIntegrationDatabase(pool);
  const { createApp } = await import('../src/app.js');
  const { makeFakes } = await import('./helpers/fakes.js');
  const fakes: any = makeFakes(pool);
  // Sessions are shortcut here; sign-up and login are covered by integration.test.ts.
  fakes.auth.verifyToken = async (token: string) => (tokens.has(token) ? { id: tokens.get(token) } : null);
  server = createApp(fakes).listen(0);
  await new Promise((r) => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  for (const name of ['nadia', 'rafi', 'mitu']) {
    const [row] = await q('insert into auth.users(id, email, raw_user_meta_data, email_confirmed_at) values (gen_random_uuid(),$1,$2,now()) returning id',
      [`${name}@test.dev`, JSON.stringify({ username: name, full_name: name })]);
    await q('update users set is_verified = true where id = $1', [row.id]);
    tokens.set(`tok-${name}`, row.id);
    const [{ username }] = await q('select username from users where id = $1', [row.id]);
    user[name] = { id: row.id, token: `tok-${name}`, username };
  }
  [{ id: course }] = await q(`insert into courses(title, slug) values ('Profile Test Course','profile-test-course')
    on conflict (slug) do update set title = excluded.title returning id`);
  const [{ id: creator }] = await q(`insert into creators(name) values ('Profile Tester') on conflict (name) do update set name = excluded.name returning id`);
  [{ id: playlist }] = await q(`insert into playlists(course_id, creator_id, title, url) values ($1,$2,'P','https://example.com/p')
    on conflict (course_id, url) do update set title = excluded.title returning id`, [course, creator]);
  await q(`insert into playlist_videos(playlist_id, video_id, title, position) values ($1,'vid1','Lecture one',1) on conflict do nothing`, [playlist]);
});
after(async () => { server?.close(); await pool?.end(); });

async function rate(right: boolean, points: number) {
  const [{ id: resource }] = await q(`insert into resources(type, title) values ('book', 'T' || random()) returning id`);
  const [{ id: request }] = await q(`insert into resource_requests(requester_id, owner_id, resource_id, status, responded_at, sent_at, rating)
    values ($1,$2,$3,'fulfilled',now(),now(),$4) returning id`, [user.rafi.id, user.nadia.id, resource, right ? 'right' : 'wrong']);
  await q(`insert into membership_events(owner_id, request_id, accuracy, response_seconds, accuracy_points, speed_bonus, points_delta)
    values ($1,$2,$3,600,$4,0,$4)`, [user.nadia.id, request, right ? 'right' : 'wrong', points]);
}

test('rating: unrated is null, capped ratings are ignored', { skip }, async () => {
  let r = await call('nadia', 'GET', '/me/rating');
  assert.deepEqual(r.data, { rated: 0, right: 0, pct: null, response_seconds: null });
  await rate(true, 10); await rate(true, 10); await rate(false, -10);
  await rate(true, 0); await rate(true, 0); // over the pair limit
  r = await call('nadia', 'GET', '/me/rating');
  assert.deepEqual(r.data, { rated: 3, right: 2, pct: 67, response_seconds: 600 });
});

test('public profile hides private fields and blocked members', { skip }, async () => {
  const r = await call('rafi', 'GET', `/users/${user.nadia.username}/profile`);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.rating.pct, 67);
  assert.equal(r.data.mine, false);
  for (const key of ['email', 'role', 'membership_points', 'storage_key']) assert.ok(!(key in r.data), key);
  assert.equal((await call('rafi', 'GET', '/users/nobody/profile')).status, 404);
  await q('insert into blocks(blocker_id, blocked_id) values ($1,$2)', [user.nadia.id, user.mitu.id]);
  assert.equal((await call('mitu', 'GET', `/users/${user.nadia.username}/profile`)).status, 404);
});

test('my activity: only mine, type and date filters, comment keeps its playlist', { skip }, async () => {
  assert.equal((await call('nadia', 'POST', '/videos/vid1/comments', { body: 'first comment', playlist_id: playlist })).status, 201);
  assert.equal((await call('rafi', 'POST', '/videos/vid1/comments', { body: 'not mine' })).status, 201);
  await q(`insert into questions(playlist_id, video_id, author_id, title, body) values ($1,'vid1',$2,'Why?','Why is it so?')`, [playlist, user.nadia.id]);
  // 00:30 on 10 March in Dhaka is still 9 March in UTC: the filter must use the member's own day.
  await q(`insert into video_comments(video_id, user_id, body, created_at) values ('vid1',$1,'old one','2026-03-09T18:30:00Z')`, [user.nadia.id]);

  let r = await call('nadia', 'GET', '/me/activity');
  assert.equal(r.data.total, 3, JSON.stringify(r.data));
  assert.equal(r.data.next_offset, null);
  const first = r.data.items.find((i: any) => i.body === 'first comment');
  assert.equal(first.playlist_id, playlist);
  assert.equal(first.course_id, course);
  assert.equal(first.video_title, 'Lecture one');
  assert.equal((await call('nadia', 'GET', '/me/activity?type=question')).data.total, 1);
  r = await call('nadia', 'GET', '/me/activity?from=2026-03-10&to=2026-03-10');
  assert.deepEqual(r.data.items.map((i: any) => i.body), ['old one']);
  assert.equal((await call('nadia', 'GET', '/me/activity?from=2026-02-30')).status, 400);
  assert.equal((await call('nadia', 'GET', '/me/activity?from=2026-03-11&to=2026-03-10')).status, 400);
});

test('my activity includes my answers and my replies to answers', { skip }, async () => {
  const [{ id: question }] = await q(`insert into questions(playlist_id, video_id, author_id, title, body)
    values ($1,'vid1',$2,'How?','How does it work?') returning id`, [playlist, user.rafi.id]);
  const [{ id: answer }] = await q(`insert into answers(question_id, author_id, body) values ($1,$2,'like this') returning id`, [question, user.nadia.id]);
  await q(`insert into answer_replies(answer_id, user_id, body) values ($1,$2,'one more thing')`, [answer, user.nadia.id]);
  const r = await call('nadia', 'GET', '/me/activity?type=answer');
  assert.deepEqual(r.data.items.map((i: any) => i.type).sort(), ['answer', 'reply']);
  assert.ok(r.data.items.every((i: any) => Number(i.question_id) === Number(question)));
  await q('update questions set is_removed = true where id = $1', [question]);
  assert.equal((await call('nadia', 'GET', '/me/activity?type=answer')).data.total, 0);
});

test('search puts a long good record above a single rating', { skip }, async () => {
  const [{ id: resource }] = await q(`insert into resources(type, title) values ('book', 'Order Check') returning id`);
  await q('update user_profiles set resource_sharing_enabled = true where user_id = any($1::uuid[])', [[user.nadia.id, user.mitu.id]]);
  await q('update user_profiles set membership_points = 500 where user_id = $1', [user.mitu.id]);
  for (const who of ['nadia', 'mitu']) await q('insert into user_resources(user_id, resource_id) values ($1,$2)', [user[who].id, resource]);
  await q('delete from blocks');
  const r = await call('rafi', 'GET', '/items/search?kind=book&q=order%20check');
  // nadia has 2 of 3 right, mitu has points but no ratings
  assert.deepEqual(r.data.map((x: any) => x.username), [user.nadia.username, user.mitu.username], JSON.stringify(r.data));
});

test('a linked comment older than the newest 100 threads is still loaded', { skip }, async () => {
  const [{ id }] = await q(`select id from video_comments where body = 'old one'`);
  await q(`insert into video_comments(video_id, user_id, body) select 'vid1', $1, 'filler ' || n from generate_series(1,100) n`, [user.rafi.id]);
  const has = async (query: string) => (await call('nadia', 'GET', `/videos/vid1/comments${query}`)).data.some((c: any) => Number(c.id) === Number(id));
  assert.equal(await has(''), false);
  assert.equal(await has(`?focus=${id}`), true);
});
