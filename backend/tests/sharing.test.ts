// Integration tests for the sharing section: books, research papers, ranking and tiers.
// Same setup as integration.test.ts (real PostgreSQL + in-memory Supabase fakes). Needs database/schema.sql AND
// database/migrations/001_research_upgrade.sql applied. Run with:
//   $env:TEST_DATABASE_URL='postgresql://postgres@127.0.0.1:15440/studypath_test'; $env:STUDYPATH_TEST_DB_CONFIRM='studypath_test'; npm test
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import pg from 'pg';
import type { AddressInfo } from 'node:net';
import type { makeFakes } from './helpers/fakes.js';
import { assertDisposableTestDatabaseUrl, assertDisposableTestPool } from './helpers/test-database-safety.js';

const URL = assertDisposableTestDatabaseUrl(process.env.TEST_DATABASE_URL);
const skip = URL ? false : 'set TEST_DATABASE_URL to run integration tests';

if (!skip) { process.env.NODE_ENV = 'test'; process.env.DATABASE_URL = URL; process.env.DATABASE_SSL = 'false'; }

let base: string, server: http.Server, pool: pg.Pool, fakes: ReturnType<typeof makeFakes>;
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\n%%EOF');

async function call(method: string, path: string, { token, body, form }: { token?: string; body?: Record<string, unknown>; form?: BodyInit } = {}) {
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body) headers['Content-Type'] = 'application/json';
  const res = await fetch(base + '/api' + path, { method, headers, body: form ?? (body ? JSON.stringify(body) : undefined) });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}
const fileForm = (name: string, buf: Buffer, extra: Record<string, string> = {}) => { const f = new FormData(); f.append('file', new Blob([Uint8Array.from(buf)]), name); for (const [k, v] of Object.entries(extra)) f.append(k, v); return f; };

async function signUp(name: string, { admin = false }: { admin?: boolean } = {}) {
  const email = `${name}@test.dev`;
  let r = await call('POST', '/auth/register', { body: { username: name, email, password: 'passw0rdX!' } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const beforeVerify = await pool.query('select is_verified from users where email=$1', [email]);
  assert.equal(beforeVerify.rows[0].is_verified, false);
  assert.ok(fakes.otpRequests.some(otp => otp.email === email && otp.type === 'signup' && /^\d{6}$/.test(otp.code)));
  r = await call('POST', '/auth/login', { body: { email, password: 'passw0rdX!' } });
  assert.equal(r.status, 403, 'login before verification must be refused');
  assert.equal(r.data.error, 'Please verify your e-mail first');
  r = await call('POST', '/auth/verify', { body: { email, code: '123456' } });
  assert.equal(r.status, 200);
  const afterVerify = await pool.query('select is_verified from users where email=$1', [email]);
  assert.equal(afterVerify.rows[0].is_verified, true);
  r = await call('POST', '/auth/login', { body: { email, password: 'passw0rdX!' } });
  assert.equal(r.status, 200);
  if (admin) await pool.query(`update users set role='admin' where email=$1`, [email]);
  const me = (await call('GET', '/me', { token: r.data.token })).data;
  return { token: r.data.token, refresh: r.data.refresh_token, id: me.id, email, me };
}

before(async () => {
  if (skip) return;
  pool = new pg.Pool({ connectionString: URL, max: 4 });
  await assertDisposableTestPool(pool, URL);
  const { __setPoolForTests } = await import('../src/db.js');
  __setPoolForTests(pool);
  const { resetIntegrationDatabase } = await import('./helpers/reset-integration-database.js');
  await resetIntegrationDatabase(pool);
  const { createApp } = await import('../src/app.js');
  const { makeFakes } = await import('./helpers/fakes.js');
  fakes = makeFakes(pool);
  server = createApp(fakes).listen(0);
  await new Promise(r => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => { server?.close(); await pool?.end(); });

test('ranking: stored file, search order, request -> send -> rate, score card, leaderboard, blocking', { skip }, async () => {
  const a = await signUp('rkalice'), b = await signUp('rkbobby'), c = await signUp('rkcara'), admin = await signUp('rkboss', { admin: true });
  for (const u of [a, c]) assert.equal((await call('PATCH', '/me', { token: u.token, body: { sharing: true } })).status, 200);

  let r = await call('GET', '/research-fields', { token: a.token });
  assert.equal(r.status, 200); assert.ok(Array.isArray(r.data));

  r = await call('POST', '/items', { token: a.token, body: { kind: 'paper', title: 'Attention Is All You Need', author: 'Vaswani', field: 'AI/ML' } });
  assert.equal(r.status, 201); const rid = r.data.id;
  await call('POST', '/items', { token: c.token, body: { kind: 'paper', title: 'Attention Is All You Need', author: 'Vaswani', field: 'AI/ML' } });

  // a stored copy of the file: attach, reject a disguised file, refuse items I do not hold, then it shows as has_file
  r = await call('POST', `/items/${rid}/file`, { token: a.token, form: fileForm('p.pdf', PDF) });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const fileId = r.data.fileId;
  let ownedItem = (await call('GET', '/items?kind=paper', { token: a.token })).data[0];
  assert.equal(ownedItem.has_file, true);
  assert.equal(ownedItem.file_id, fileId);
  assert.equal(ownedItem.file_status, (await pool.query('select status from files where id=$1', [fileId])).rows[0].status);
  await pool.query(`update files set status='quarantined' where id=$1`, [fileId]);
  ownedItem = (await call('GET', '/items?kind=paper', { token: a.token })).data[0];
  assert.equal(ownedItem.has_file, true);
  assert.equal(ownedItem.file_status, 'quarantined');
  await pool.query(`update files set status='ready' where id=$1`, [fileId]);
  assert.equal((await call('POST', `/items/${rid}/file`, { token: a.token, form: fileForm('evil.pdf', Buffer.from('MZ\x90')) })).status, 400);
  assert.equal((await call('POST', `/items/${rid}/file`, { token: b.token, form: fileForm('p.pdf', PDF) })).status, 404);
  assert.equal((await call('POST', `/items/${rid}/file`, { token: a.token })).status, 400);

  // search lists higher-ranked members first
  await pool.query('update user_profiles set membership_points = 60, tier_id = 2 where user_id = $1', [c.id]);
  r = await call('GET', '/items/search?kind=paper&q=attention', { token: b.token });
  assert.equal(r.status, 200); assert.equal(r.data.length, 2);
  assert.equal(r.data[0].username, 'rkcara'); assert.equal(r.data[0].points, 60); assert.equal(r.data[0].tier, 'Silver');

  // request -> accept (sends the stored copy) -> rate right: +10 accuracy +5 speed
  r = await call('POST', '/requests', { token: b.token, body: { resource_id: rid, owner_id: a.id } });
  assert.equal(r.status, 201); const reqId = r.data.id;
  const overview = async (u: { token: string }) => (await call('GET', '/sharing/overview', { token: u.token })).data;
  assert.deepEqual(await overview(a), { incoming_pending: 1, awaiting_my_file: 0, outgoing_open: 0, to_rate: 0 });
  assert.deepEqual(await overview(b), { incoming_pending: 0, awaiting_my_file: 0, outgoing_open: 1, to_rate: 0 });
  r = await call('GET', '/requests?dir=from', { token: b.token });
  assert.equal(r.data[0].resource_id, rid); assert.equal(r.data[0].peer_id, a.id); // lets the UI show "Requested" after a reload
  assert.equal((await call('PATCH', `/requests/${reqId}`, { token: a.token, body: { action: 'accept' } })).status, 200);
  // the stored copy is sent automatically on accept
  assert.deepEqual(await overview(a), { incoming_pending: 0, awaiting_my_file: 0, outgoing_open: 0, to_rate: 0 });
  assert.equal((await overview(b)).to_rate, 1);
  r = await call('POST', `/requests/${reqId}/rate`, { token: b.token, body: { right: true } });
  assert.equal(r.status, 200); assert.equal(r.data.points_delta, 15);
  assert.deepEqual(await overview(b), { incoming_pending: 0, awaiting_my_file: 0, outgoing_open: 0, to_rate: 0 });
  assert.equal((await call('GET', '/sharing/overview', {})).status, 401);

  // score card
  r = await call('GET', '/membership', { token: a.token });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.points, 15); assert.equal(r.data.tier, 'Bronze'); assert.equal(r.data.rank, 2, 'rkcara has 60');
  assert.deepEqual(r.data.progress, { current: 'Bronze', next: 'Silver', pointsToNext: 35, percent: 30 });
  assert.equal(r.data.stats.right_count, 1); assert.equal(r.data.stats.wrong_count, 0);
  assert.equal(r.data.history.length, 1); assert.equal(r.data.history[0].title, 'Attention Is All You Need');
  assert.equal(r.data.tiers.length, 3); assert.equal(r.data.scoring.rightPoints, 10);
  r = await call('GET', '/membership', { token: b.token });
  assert.equal(r.data.points, 0); assert.equal(r.data.history.length, 0); assert.equal(r.data.stats.avg_response_seconds, 0); assert.equal(r.data.rank, 3);

  // leaderboard: equal ranks share a place, admins are not ranked, limit applies, "me" is always returned
  r = await call('GET', '/ranking', { token: b.token });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.deepEqual(r.data.leaders.map((x: any) => [x.username, x.rank]), [['rkcara', 1], ['rkalice', 2], ['rkbobby', 3]]);
  assert.ok(!r.data.leaders.some((x: any) => x.username === 'rkboss'), 'admins are not ranked');
  assert.equal(r.data.leaders.find((x: any) => x.is_me).username, 'rkbobby'); assert.equal(r.data.me.rank, 3);
  r = await call('GET', '/ranking?limit=1', { token: b.token });
  assert.equal(r.data.leaders.length, 1); assert.equal(r.data.me.rank, 3);
  assert.equal((await call('GET', '/ranking', { token: admin.token })).status, 200);

  // blocking hides a member from the board but never changes anybody's rank
  assert.equal((await call('POST', `/blocks/${c.id}`, { token: b.token })).status, 200);
  r = await call('GET', '/ranking', { token: b.token });
  assert.deepEqual(r.data.leaders.map((x: any) => [x.username, x.rank]), [['rkalice', 2], ['rkbobby', 3]]);
  r = await call('GET', '/ranking', { token: c.token });
  assert.ok(!r.data.leaders.some((x: any) => x.username === 'rkbobby'));

  assert.equal((await call('DELETE', `/items/${rid}/file`, { token: a.token })).status, 200);
  assert.equal((await call('GET', '/items?kind=paper', { token: a.token })).data[0].has_file, false);
  assert.equal((await call('GET', '/ranking', {})).status, 401);
});

test('research hub: metadata, DOI de-duplication, private library, discover filters', { skip }, async () => {
  const a = await signUp('rsalice'), b = await signUp('rsbobby'), c = await signUp('rscara');
  for (const u of [a, c]) await call('PATCH', '/me', { token: u.token, body: { sharing: true } });
  const TITLE = 'Deep Residual Learning for Image Recognition';

  // validation
  let r = await call('POST', '/items', { token: a.token, body: { kind: 'paper', title: 'X', doi: 'has a space' } });
  assert.equal(r.status, 400); assert.match(r.data.error, /DOI/);
  // development default: a dummy DOI is accepted; DOI_STRICT=1 (final release) accepts real DOI formats only
  r = await call('POST', '/items', { token: a.token, body: { kind: 'paper', title: 'Dummy DOI paper', doi: 'DUMMY-001' } });
  assert.equal(r.status, 201); assert.equal(r.data.doi, 'DUMMY-001');
  process.env.DOI_STRICT = '1';
  try {
    r = await call('POST', '/items', { token: a.token, body: { kind: 'paper', title: 'Strict DOI paper', doi: 'DUMMY-002' } });
    assert.equal(r.status, 400); assert.match(r.data.error, /not valid/);
    r = await call('POST', '/items', { token: a.token, body: { kind: 'paper', title: 'Strict DOI paper', doi: '10.1145/3292500.3330701' } });
    assert.equal(r.status, 201);
  } finally { delete process.env.DOI_STRICT; }
  assert.equal((await call('POST', '/items', { token: a.token, body: { kind: 'paper', title: 'X', year: 1492 } })).status, 400);
  assert.equal((await call('POST', '/items', { token: a.token, body: { kind: 'paper', title: 'X', tags: 'nlp' } })).status, 400);
  assert.equal((await call('POST', '/items', { token: a.token, body: { kind: 'paper', title: 'X', tags: ['1', '2', '3', '4', '5', '6', '7', '8', '9'] } })).status, 400);

  // a DOI given as a URL is normalised; tags are lower-cased and de-duplicated
  r = await call('POST', '/items', { token: a.token, body: { kind: 'paper', title: TITLE, author: 'He, K.; Zhang, X.', field: 'Computer Vision',
    publication_name: 'CVPR', year: 2016, doi: 'https://doi.org/10.1109/CVPR.2016.90', tags: ['ResNet', 'cnn', 'CNN'] } });
  assert.equal(r.status, 201, JSON.stringify(r.data)); const rid = r.data.id;
  assert.equal(r.data.doi, '10.1109/CVPR.2016.90'); assert.deepEqual(r.data.tags, ['resnet', 'cnn']);

  // the same DOI with a differently typed title, from another member, is the SAME catalogue paper
  r = await call('POST', '/items', { token: c.token, body: { kind: 'paper', title: 'deep residual learning (2016)', doi: 'doi:10.1109/CVPR.2016.90' } });
  assert.equal(r.status, 201); assert.equal(r.data.id, rid);

  r = await call('GET', '/items?kind=paper', { token: a.token });
  assert.equal(r.data[0].year, 2016); assert.equal(r.data[0].reading_status, 'to_read'); assert.equal(r.data[0].is_favorite, false); assert.equal(r.data[0].publication_name, 'CVPR');
  r = await call('GET', '/items?kind=paper', { token: c.token });
  assert.equal(r.data[0].year, 2016, 'metadata comes from the shared row'); assert.equal(r.data[0].field, 'Computer Vision');

  // private library edits touch only my own row
  r = await call('PATCH', `/items/${rid}`, { token: a.token, body: { reading_status: 'reading', is_favorite: true, notes: 'Read section 3', tags: ['skip-connections'] } });
  assert.equal(r.status, 200);
  r = await call('GET', '/items?kind=paper', { token: a.token });
  assert.equal(r.data[0].reading_status, 'reading'); assert.equal(r.data[0].is_favorite, true); assert.equal(r.data[0].notes, 'Read section 3'); assert.deepEqual(r.data[0].tags, ['skip-connections']);
  assert.equal((await call('GET', '/items?kind=paper', { token: c.token })).data[0].reading_status, 'to_read', "another member's library is untouched");
  assert.equal((await call('PATCH', `/items/${rid}`, { token: a.token, body: { reading_status: 'done' } })).status, 400);
  assert.equal((await call('PATCH', `/items/${rid}`, { token: a.token, body: {} })).status, 400);
  assert.equal((await call('PATCH', `/items/${rid}`, { token: b.token, body: { is_favorite: true } })).status, 404, 'cannot edit an item you do not hold');
  assert.equal((await call('PATCH', `/items/${rid}`, { token: a.token, body: { notes: '' } })).status, 200);

  // discover: file-ready flag, filters and sorting
  await call('POST', `/items/${rid}/file`, { token: a.token, form: fileForm('p.pdf', PDF) });
  await pool.query('update user_profiles set membership_points = 60, tier_id = 2 where user_id = $1', [c.id]);
  r = await call('GET', '/items/search?kind=paper&q=residual', { token: b.token });
  assert.equal(r.data.length, 2); assert.equal(r.data[0].username, 'rscara');
  const alice = r.data.find((x: any) => x.username === 'rsalice');
  assert.equal(alice.has_file, true); assert.equal(alice.year, 2016); assert.equal(alice.field, 'Computer Vision'); assert.equal(alice.doi, '10.1109/CVPR.2016.90');
  assert.equal((await call('GET', '/items/search?kind=paper&q=residual&sort=ready', { token: b.token })).data[0].username, 'rsalice', 'file-ready members first');
  assert.equal((await call('GET', '/items/search?kind=paper&field=computer%20vision', { token: b.token })).data.length, 2, 'field only, case-insensitive');
  assert.equal((await call('GET', '/items/search?kind=paper&field=Robotics', { token: b.token })).data.length, 0);
  assert.equal((await call('GET', '/items/search?kind=paper&q=10.1109', { token: b.token })).data.length, 2, 'search by DOI');
  assert.deepEqual((await call('GET', '/items/search?kind=paper', { token: b.token })).data, []);
  assert.equal((await call('GET', '/items/search?kind=paper&q=residual&sort=bogus', { token: b.token })).status, 400);
  assert.equal((await call('GET', '/items/search?kind=paper&q=residual&sort=newest', { token: b.token })).status, 200);

  // books are unaffected: year and DOI are paper-only
  r = await call('POST', '/items', { token: a.token, body: { kind: 'book', title: 'Clean Code', author: 'Martin', year: 2008, doi: '10.1/x' } });
  assert.equal(r.status, 201); assert.equal(r.data.year, null);
});
test('fair play: pair cap stops point farming, search shows reliability, admin can reset a rank', { skip }, async () => {
  const owner = await signUp('fpowner'), req = await signUp('fpreq'), boss = await signUp('fpboss', { admin: true });
  assert.equal((await call('PATCH', '/me', { token: owner.token, body: { sharing: true } })).status, 200);
  let r = await call('POST', '/items', { token: owner.token, body: { kind: 'book', title: 'Cap Test Book', author: 'Nobody' } });
  const rid = r.data.id;
  assert.equal((await call('POST', `/items/${rid}/file`, { token: owner.token, form: fileForm('b.pdf', PDF) })).status, 200);

  // a new sharer has no ratings yet
  r = await call('GET', '/items/search?kind=book&q=cap%20test', { token: req.token });
  assert.equal(r.data[0].rated_count, 0); assert.equal(r.data[0].accuracy_pct, null);

  // the same pair completes 4 rated requests: default cap is 3 per 7 days, so the 4th earns nothing (but is still recorded)
  const deltas: number[] = [];
  for (let i = 0; i < 4; i++) {
    r = await call('POST', '/requests', { token: req.token, body: { resource_id: rid, owner_id: owner.id } });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    const id = r.data.id;
    assert.equal((await call('PATCH', `/requests/${id}`, { token: owner.token, body: { action: 'accept' } })).status, 200);
    r = await call('POST', `/requests/${id}/rate`, { token: req.token, body: { right: true } });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    deltas.push(r.data.points_delta);
    if (i === 3) assert.equal(r.data.capped, true);
  }
  assert.deepEqual(deltas.map(d => d >= 10 && d <= 15), [true, true, true, false]);
  assert.equal(deltas[3], 0);

  r = await call('GET', '/membership', { token: owner.token });
  assert.equal(r.data.stats.right_count, 4, 'the score card still lists capped ratings');
  assert.equal(r.data.points, deltas.reduce((a, b) => a + b, 0));
  assert.equal(r.data.history[0].points_delta, 0);

  // reliability is visible to people searching
  r = await call('GET', '/items/search?kind=book&q=cap%20test', { token: req.token });
  assert.equal(r.data[0].rated_count, 3, 'a capped rating does not count for others'); assert.equal(r.data[0].accuracy_pct, 100);

  // admin reset: students cannot, a reason is required, history before the reset is no longer counted
  assert.equal((await call('POST', `/admin/users/${owner.id}/reset-rank`, { token: req.token, body: { reason: 'please' } })).status, 403);
  assert.equal((await call('POST', `/admin/users/${owner.id}/reset-rank`, { token: boss.token, body: {} })).status, 400);
  assert.equal((await call('POST', `/admin/users/${owner.id}/reset-rank`, { token: boss.token, body: { reason: 'Suspected rating farming' } })).status, 200);
  r = await call('GET', '/membership', { token: owner.token });
  assert.equal(r.data.points, 0); assert.equal(r.data.tier, 'Bronze'); assert.equal(r.data.stats.right_count, 0); assert.equal(r.data.history.length, 0);
  const audit = await pool.query(`select 1 from audit_logs where action = 'reset_rank'`);
  assert.equal(audit.rowCount, 1);
  assert.equal((await call('POST', `/admin/users/00000000-0000-4000-8000-000000000000/reset-rank`, { token: boss.token, body: { reason: 'missing user' } })).status, 404);
});

test('my library: the owner can open the saved file, nobody else can', { skip }, async () => {
  const me = await signUp('opnme'), other = await signUp('opnother');
  let r = await call('POST', '/items', { token: me.token, body: { kind: 'book', title: 'Open Me Book', author: 'Someone' } });
  const rid = r.data.id;
  assert.equal((await call('GET', `/items/${rid}/file`, { token: me.token })).status, 404, 'no file saved yet');
  assert.equal((await call('POST', `/items/${rid}/file`, { token: me.token, form: fileForm('b.pdf', PDF) })).status, 200);
  r = await call('GET', `/items/${rid}/file`, { token: me.token });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.match(r.data.url, /^https:\/\/storage\.test\//); assert.equal(r.data.name, 'b.pdf'); assert.equal(r.data.mime, 'application/pdf');
  assert.equal((await call('GET', `/items/${rid}/file`, { token: other.token })).status, 404, 'another member never gets a link');
  assert.equal((await call('GET', `/items/${rid}/file`, {})).status, 401);
  assert.equal((await call('GET', '/items/abc/file', { token: me.token })).status, 400);
});

test('identical files: a sent and saved copy keeps the sender\'s file name, not the first uploader\'s', { skip }, async () => {
  const first = await signUp('dupfirst'), sender = await signUp('dupsender'), getter = await signUp('dupgetter');
  const same = Buffer.concat([PDF, Buffer.from('identical-name-check')]);
  const add = async (who: any, title: string, name: string) => {
    const item = await call('POST', '/items', { token: who.token, body: { kind: 'book', title, author: 'Someone' } });
    assert.equal((await call('POST', `/items/${item.data.id}/file`, { token: who.token, form: fileForm(name, same) })).status, 200);
    return item.data.id;
  };
  assert.equal((await call('PATCH', '/me', { token: sender.token, body: { sharing: true } })).status, 200);
  await add(first, 'Dup Name Private', 'private-to-first.pdf');
  const rid = await add(sender, 'Dup Name Shared', 'senders-name.pdf');
  const req = await call('POST', '/requests', { token: getter.token, body: { resource_id: rid, owner_id: sender.id } });
  const acc = await call('PATCH', `/requests/${req.data.id}`, { token: sender.token, body: { action: 'accept' } });
  assert.equal(acc.status, 200, JSON.stringify([req.data, acc.data]));
  assert.equal((await call('POST', `/requests/${req.data.id}/save`, { token: getter.token })).status, 200);
  assert.equal((await call('GET', `/items/${rid}/file`, { token: getter.token })).data.name, 'senders-name.pdf');
});
