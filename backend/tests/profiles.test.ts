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

async function rate(right: boolean, points: number, hoursToDeliver = 1, createdDaysAgo = 0) {
  const [{ id: resource }] = await q(`insert into resources(type, title) values ('book', 'T' || random()) returning id`);
  const [{ id: request }] = await q(
    `insert into resource_requests(requester_id, owner_id, resource_id, status, created_at, responded_at, sent_at, rating)
     values ($1,$2,$3,'fulfilled',
             now() - ($5::int * interval '1 day') - ($6::int * interval '1 hour'),
             now() - ($5::int * interval '1 day'),
             now() - ($5::int * interval '1 day'),
             $4)
     returning id`,
    [user.rafi.id, user.nadia.id, resource, right ? 'right' : 'wrong', createdDaysAgo, hoursToDeliver],
  );
  await q(`insert into membership_events(owner_id, request_id, accuracy, response_seconds, accuracy_points, speed_bonus, points_delta)
    values ($1,$2,$3,600,$4,0,$4)`, [user.nadia.id, request, right ? 'right' : 'wrong', points]);
  return request;
}

test('rating: unrated is null, latest 3 per requester replaces points cap, status and calculated_at included', { skip }, async () => {
  let r = await call('nadia', 'GET', '/me/rating');
  assert.equal(r.data.rated, 0);
  assert.equal(r.data.right, 0);
  assert.equal(r.data.pct, null);
  assert.equal(r.data.status, 'Not rated yet');
  assert.ok(r.data.calculated_at);

  // Older 2 requests should be ignored once 3 newer requests exist from the same requester (regardless of points cap).
  await rate(false, -10, 1, 10);
  await rate(false, -10, 1, 9);
  await rate(true, 10, 12, 3);  // <=24h => 100
  await rate(true, 0, 48, 2);   // >24h..<=72h => 80 (0 points, still counted!)
  await rate(false, 0, 1, 1);   // wrong => 0 (0 points, still counted!)

  r = await call('nadia', 'GET', '/me/rating');
  assert.equal(r.data.rated, 3);
  assert.equal(r.data.right, 2);
  assert.equal(r.data.pct, 60); // avg(100, 80, 0) = 60
  assert.equal(r.data.status, 'Low reliability');
  assert.ok(r.data.calculated_at);
});

test('public profile hides private fields and blocked members', { skip }, async () => {
  const r = await call('rafi', 'GET', `/users/${user.nadia.username}/profile`);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.rating.pct, 60);
  assert.equal(r.data.rating.status, 'Low reliability');
  assert.ok(r.data.rating.calculated_at);
  assert.equal(r.data.mine, false);
  for (const key of ['email', 'role', 'membership_points', 'storage_key']) assert.ok(!(key in r.data), key);
  assert.equal((await call('rafi', 'GET', '/users/nobody/profile')).status, 404);

  await q('update users set full_name = $2 where id = $1', [user.nadia.id, 'Nadia Profile']);
  const search = await call('rafi', 'GET', '/users/search?q=Profile');
  const searchedMember = search.data.find((member: any) => member.id === user.nadia.id);
  assert.ok(searchedMember);
  assert.equal(searchedMember.full_name, 'Nadia Profile');
  assert.ok(!('bio' in searchedMember));
  assert.ok(searchedMember.rating && typeof searchedMember.rating.rated === 'number');

  await q('insert into blocks(blocker_id, blocked_id) values ($1,$2)', [user.nadia.id, user.mitu.id]);
  assert.equal((await call('mitu', 'GET', `/users/${user.nadia.username}/profile`)).status, 404);
  const blockedSearch = await call('mitu', 'GET', '/users/search?q=Profile');
  assert.equal(blockedSearch.data.some((member: any) => member.id === user.nadia.id), false);
});

test('rating submission is requester-only, concurrent/duplicate-safe and locks after 7 days', { skip }, async () => {
  const [{ id: resource }] = await q(`insert into resources(type,title) values ('book','Rating lock') returning id`);
  const [{ id: active }] = await q(
    `insert into resource_requests(requester_id,owner_id,resource_id,status,responded_at,sent_at)
     values ($1,$2,$3,'sent',now()-interval '2 hours',now()) returning id`,
    [user.rafi.id, user.nadia.id, resource],
  );
  // Owner and unrelated third party cannot rate.
  assert.equal((await call('nadia', 'POST', `/requests/${active}/rate`, { right: true })).status, 404);
  assert.equal((await call('mitu', 'POST', `/requests/${active}/rate`, { right: true })).status, 404);

  // Concurrent duplicate submissions: exactly one succeeds, one returns 409.
  const [first, second] = await Promise.all([
    call('rafi', 'POST', `/requests/${active}/rate`, { right: true }),
    call('rafi', 'POST', `/requests/${active}/rate`, { right: false }),
  ]);
  assert.deepEqual([first.status, second.status].sort(), [200, 409]);
  assert.equal((await call('rafi', 'POST', `/requests/${active}/rate`, { right: false })).status, 409);

  const [{ id: expired }] = await q(
    `insert into resource_requests(requester_id,owner_id,resource_id,status,responded_at,sent_at)
     values ($1,$2,$3,'sent',now()-interval '8 days',now()-interval '8 days') returning id`,
    [user.rafi.id, user.nadia.id, resource],
  );
  const locked = await call('rafi', 'POST', `/requests/${expired}/rate`, { right: false });
  assert.equal(locked.status, 409);
  assert.equal(locked.data.locked, true);
  const [stored] = await q(`select rating,rated_at,status from resource_requests where id=$1`, [expired]);
  assert.equal(stored.rating, 'right');
  assert.equal(stored.status, 'fulfilled');
  assert.ok(stored.rated_at);
});

test('rating outcomes: rejected/cancelled before vs after 7d, late delivery window, latest 20 overall', { skip }, async () => {
  await q('delete from resource_requests where owner_id = $1', [user.mitu.id]);
  const makeResource = async () => (await q(`insert into resources(type,title) values ('book','Outcome ' || random()) returning id`))[0].id;

  // Rejected before 7d (even if created 10d ago) -> excluded
  await q(
    `insert into resource_requests(requester_id,owner_id,resource_id,status,created_at,responded_at)
     values ($1,$2,$3,'rejected',now()-interval '10 days',now()-interval '9 days')`,
    [user.rafi.id, user.mitu.id, await makeResource()],
  );
  // Cancelled before 7d (even if created 10d ago) -> excluded
  await q(
    `insert into resource_requests(requester_id,owner_id,resource_id,status,created_at,cancelled_at)
     values ($1,$2,$3,'cancelled',now()-interval '10 days',now()-interval '8 days')`,
    [user.rafi.id, user.mitu.id, await makeResource()],
  );
  // Delivered within 7d, unrated, window still open -> excluded
  await q(
    `insert into resource_requests(requester_id,owner_id,resource_id,status,created_at,responded_at,sent_at)
     values ($1,$2,$3,'sent',now()-interval '2 days',now()-interval '1 day',now()-interval '1 day')`,
    [user.rafi.id, user.mitu.id, await makeResource()],
  );
  let r = await call('mitu', 'GET', '/me/rating');
  assert.equal(r.data.rated, 0);
  assert.equal(r.data.status, 'Not rated yet');

  // Late delivery (>7d), unrated, rating window STILL open -> stays 0
  await q(
    `insert into resource_requests(requester_id,owner_id,resource_id,status,created_at,responded_at,sent_at)
     values ($1,$2,$3,'sent',now()-interval '10 days',now()-interval '2 days',now()-interval '2 days')`,
    [user.rafi.id, user.mitu.id, await makeResource()],
  );
  // Rejected after 7d -> 0
  await q(
    `insert into resource_requests(requester_id,owner_id,resource_id,status,created_at,responded_at)
     values ($1,$2,$3,'rejected',now()-interval '12 days',now()-interval '4 days')`,
    [user.rafi.id, user.mitu.id, await makeResource()],
  );
  r = await call('mitu', 'GET', '/me/rating');
  assert.equal(r.data.rated, 2);
  assert.equal(r.data.pct, 0);
  assert.equal(r.data.status, 'New sharer');

  // Cancelled after 7d -> 0 (3rd eligible request from rafi)
  await q(
    `insert into resource_requests(requester_id,owner_id,resource_id,status,created_at,cancelled_at)
     values ($1,$2,$3,'cancelled',now()-interval '15 days',now()-interval '7 days')`,
    [user.rafi.id, user.mitu.id, await makeResource()],
  );
  r = await call('mitu', 'GET', '/me/rating');
  assert.equal(r.data.rated, 3);
  assert.equal(r.data.pct, 0);
  assert.equal(r.data.status, 'Low reliability');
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
  // nadia has pct 60 (3 requests), mitu has pct 0 (3 requests)
  assert.deepEqual(r.data.map((x: any) => x.username), [user.nadia.username, user.mitu.username], JSON.stringify(r.data));
});

test('a linked comment older than the newest 100 threads is still loaded', { skip }, async () => {
  const [{ id }] = await q(`select id from video_comments where body = 'old one'`);
  await q(`insert into video_comments(video_id, user_id, body) select 'vid1', $1, 'filler ' || n from generate_series(1,100) n`, [user.rafi.id]);
  const has = async (query: string) => (await call('nadia', 'GET', `/videos/vid1/comments${query}`)).data.some((c: any) => Number(c.id) === Number(id));
  assert.equal(await has(''), false);
  assert.equal(await has(`?focus=${id}`), true);
});
