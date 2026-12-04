// Integration tests for Drive-style folders in My Books / My Research Papers.
// Same setup as sharing.test.ts (real PostgreSQL + in-memory Supabase fakes). Needs database/schema.sql AND
// database/migrations/005_library_folders.sql applied. Run with:
//   $env:TEST_DATABASE_URL='postgresql://postgres@127.0.0.1:15440/studypath_test'; $env:STUDYPATH_TEST_DB_CONFIRM='studypath_test'; npm test
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import type http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { makeFakes } from './helpers/fakes.js';
import { assertDisposableTestDatabaseUrl, assertDisposableTestPool } from './helpers/test-database-safety.js';

const URL = assertDisposableTestDatabaseUrl(process.env.TEST_DATABASE_URL);
const skip = URL ? false : 'set TEST_DATABASE_URL to run integration tests';
if (!skip) { process.env.NODE_ENV = 'test'; process.env.DATABASE_URL = URL; process.env.DATABASE_SSL = 'false'; }

let base: string, server: http.Server, pool: pg.Pool, fakes: ReturnType<typeof makeFakes>;

async function call(method: string, path: string, { token, body }: { token?: string; body?: Record<string, unknown> } = {}) {
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body) headers['Content-Type'] = 'application/json';
  const res = await fetch(base + '/api' + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

async function signUp(name: string) {
  const email = `${name}@test.dev`;
  let r = await call('POST', '/auth/register', { body: { username: name, email, password: 'passw0rdX!' } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  r = await call('POST', '/auth/verify', { body: { email, code: '123456' } });
  assert.equal(r.status, 200);
  r = await call('POST', '/auth/login', { body: { email, password: 'passw0rdX!' } });
  assert.equal(r.status, 200);
  return { token: r.data.token as string };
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

test('folders: create, nest, add and move books, rename, delete keeps the contents', { skip }, async () => {
  const a = (await signUp('fdalice')).token;
  let r = await call('POST', '/folders', { token: a, body: { kind: 'book', name: '  Algorithms   ' } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(r.data.name, 'Algorithms', 'whitespace is cleaned'); assert.equal(r.data.parent_id, null);
  const algo = r.data.id;

  r = await call('POST', '/folders', { token: a, body: { kind: 'book', name: 'Semester 3', parent_id: algo } });
  assert.equal(r.status, 201); const sem = r.data.id; assert.equal(r.data.parent_id, algo);

  // same name next to each other (any letter case) is refused; the same name elsewhere is fine
  assert.equal((await call('POST', '/folders', { token: a, body: { kind: 'book', name: 'algorithms' } })).status, 409);
  assert.equal((await call('POST', '/folders', { token: a, body: { kind: 'book', name: 'Algorithms', parent_id: algo } })).status, 201);
  // bad names
  assert.equal((await call('POST', '/folders', { token: a, body: { kind: 'book', name: '   ' } })).status, 400);
  assert.equal((await call('POST', '/folders', { token: a, body: { kind: 'book', name: 'a/b' } })).status, 400);
  assert.equal((await call('POST', '/folders', { token: a, body: { kind: 'note', name: 'X' } })).status, 400);

  // add a book straight into a folder, one at the top level
  r = await call('POST', '/items', { token: a, body: { kind: 'book', title: 'CLRS', author: 'Cormen', folder_id: sem } });
  assert.equal(r.status, 201); const clrs = r.data.id; assert.equal(r.data.folder_id, sem);
  r = await call('POST', '/items', { token: a, body: { kind: 'book', title: 'Clean Code', author: 'Martin' } });
  const clean = r.data.id; assert.equal(r.data.folder_id, null);
  let items = (await call('GET', '/items?kind=book', { token: a })).data;
  assert.equal(items.find(i => i.id === clrs).folder_id, sem);
  assert.equal(items.find(i => i.id === clean).folder_id, null);

  // move a book into a folder and back to the top level
  assert.equal((await call('PATCH', `/items/${clean}`, { token: a, body: { folder_id: algo } })).status, 200);
  assert.equal((await call('GET', '/items?kind=book', { token: a })).data.find(i => i.id === clean).folder_id, algo);
  assert.equal((await call('PATCH', `/items/${clean}`, { token: a, body: { folder_id: null } })).status, 200);
  assert.equal((await call('GET', '/items?kind=book', { token: a })).data.find(i => i.id === clean).folder_id, null);
  assert.equal((await call('PATCH', `/items/${clean}`, { token: a, body: { folder_id: 999999 } })).status, 404);

  // rename and move a folder; a folder cannot go into itself or into its own subfolder
  assert.equal((await call('PATCH', `/folders/${sem}`, { token: a, body: { name: 'Semester 4' } })).status, 200);
  assert.equal((await call('PATCH', `/folders/${algo}`, { token: a, body: { parent_id: algo } })).status, 400);
  assert.equal((await call('PATCH', `/folders/${algo}`, { token: a, body: { parent_id: sem } })).status, 400);
  assert.equal((await call('PATCH', `/folders/${sem}`, { token: a, body: {} })).status, 400);
  assert.equal((await call('PATCH', `/folders/${sem}`, { token: a, body: { parent_id: null } })).status, 200);
  assert.equal((await call('PATCH', `/folders/${sem}`, { token: a, body: { parent_id: algo } })).status, 200);

  // deleting a folder does NOT delete the books: they and the subfolder move up to the parent
  assert.equal((await call('DELETE', `/folders/${algo}`, { token: a })).status, 200);
  const folders = (await call('GET', '/folders?kind=book', { token: a })).data;
  assert.equal(folders.find(f => f.id === algo), undefined);
  assert.equal(folders.find(f => f.id === sem).parent_id, null, 'subfolder moved up to the top level');
  items = (await call('GET', '/items?kind=book', { token: a })).data;
  assert.equal(items.length, 2, 'no book was deleted');
  assert.equal(items.find(i => i.id === clrs).folder_id, sem, 'the book stays in its own folder');
  assert.equal((await call('DELETE', `/folders/${algo}`, { token: a })).status, 200, 'deleting twice is fine');
});

test('folders: deleting a folder renames a subfolder that would clash with a folder already one level up', { skip }, async () => {
  const a = (await signUp('fdclash')).token;
  const outer = (await call('POST', '/folders', { token: a, body: { kind: 'paper', name: 'Notes' } })).data.id;
  const inner = (await call('POST', '/folders', { token: a, body: { kind: 'paper', name: 'Notes', parent_id: outer } })).data.id; // same name as its parent: allowed
  const sibling = (await call('POST', '/folders', { token: a, body: { kind: 'paper', name: 'Reading' } })).data.id;
  const clash = (await call('POST', '/folders', { token: a, body: { kind: 'paper', name: 'Reading', parent_id: outer } })).data.id;
  assert.equal((await call('DELETE', `/folders/${outer}`, { token: a })).status, 200);
  const list = (await call('GET', '/folders?kind=paper', { token: a })).data;
  assert.equal(list.length, 3);
  assert.deepEqual(list.map(f => f.parent_id), [null, null, null]);
  assert.equal(list.find(f => f.id === inner).name, 'Notes', 'the deleted folder itself is no reason to rename');
  assert.equal(list.find(f => f.id === sibling).name, 'Reading');
  assert.equal(list.find(f => f.id === clash).name, 'Reading (2)');
});

test('folders: private to the owner, one kind per folder, depth limit', { skip }, async () => {
  const a = (await signUp('fdowner')).token, b = (await signUp('fdother')).token;
  const bookFolder = (await call('POST', '/folders', { token: a, body: { kind: 'book', name: 'Mine' } })).data.id;

  // nobody else sees, renames, moves into or deletes my folder
  assert.deepEqual((await call('GET', '/folders?kind=book', { token: b })).data, []);
  assert.equal((await call('PATCH', `/folders/${bookFolder}`, { token: b, body: { name: 'Hacked' } })).status, 404);
  assert.equal((await call('POST', '/folders', { token: b, body: { kind: 'book', name: 'Sneaky', parent_id: bookFolder } })).status, 404);
  const bItem = (await call('POST', '/items', { token: b, body: { kind: 'book', title: 'Bs Book' } })).data.id;
  assert.equal((await call('PATCH', `/items/${bItem}`, { token: b, body: { folder_id: bookFolder } })).status, 404);
  await call('DELETE', `/folders/${bookFolder}`, { token: b });
  assert.equal((await call('GET', '/folders?kind=book', { token: a })).data.length, 1, "b's delete did nothing");

  // a book folder only holds books, a paper folder only papers
  const paper = (await call('POST', '/items', { token: a, body: { kind: 'paper', title: 'A Paper' } })).data.id;
  assert.equal((await call('PATCH', `/items/${paper}`, { token: a, body: { folder_id: bookFolder } })).status, 404);
  assert.equal((await call('POST', '/items', { token: a, body: { kind: 'paper', title: 'Another Paper', folder_id: bookFolder } })).status, 404);
  assert.equal((await call('POST', '/folders', { token: a, body: { kind: 'paper', name: 'Wrong', parent_id: bookFolder } })).status, 404);
  assert.deepEqual((await call('GET', '/folders?kind=paper', { token: a })).data, []);

  // depth limit: 8 levels
  let parent: number | null = null, last = 0;
  for (let i = 1; i <= 8; i++) { const r = await call('POST', '/folders', { token: a, body: { kind: 'paper', name: 'L' + i, parent_id: parent } }); assert.equal(r.status, 201, 'level ' + i); parent = last = r.data.id; }
  assert.equal((await call('POST', '/folders', { token: a, body: { kind: 'paper', name: 'L9', parent_id: last } })).status, 400);
  // moving a deep branch under another deep folder must not break the limit either
  const side = (await call('POST', '/folders', { token: a, body: { kind: 'paper', name: 'Side' } })).data.id;
  assert.equal((await call('PATCH', `/folders/${side}`, { token: a, body: { parent_id: last } })).status, 400);
  assert.equal((await call('GET', '/folders?kind=book', { token: a })).status, 200);
  assert.equal((await call('GET', '/folders', { token: a })).status, 400, 'kind is required');
});

test('folders: removing a book keeps the folder, deleting the account removes the folders', { skip }, async () => {
  const a = (await signUp('fdtidy')).token;
  const f = (await call('POST', '/folders', { token: a, body: { kind: 'book', name: 'Temp' } })).data.id;
  const it = (await call('POST', '/items', { token: a, body: { kind: 'book', title: 'Tidy Book', folder_id: f } })).data.id;
  assert.equal((await call('DELETE', `/items/${it}`, { token: a })).status, 200);
  assert.equal((await call('GET', '/items?kind=book', { token: a })).data.length, 0);
  assert.equal((await call('GET', '/folders?kind=book', { token: a })).data.length, 1, 'the folder stays');
  const deletion = await call('DELETE', '/me/account', { token: a, body: { password: 'passw0rdX!' } });
  assert.equal(deletion.status, 202, JSON.stringify(deletion.data));
  const { processStorageAccountCleanup } = await import('../src/jobs/index.js');
  await processStorageAccountCleanup(fakes.auth);
  assert.equal((await pool.query('select count(*)::int as n from library_folders where id = $1', [f])).rows[0].n, 0, 'cascade removes the folder');
});

test('books: deleting the final shelf association removes its catalogue entry', { skip }, async () => {
  const a = await signUp('fdcataloguea'), b = await signUp('fdcatalogueb');
  const first = await call('POST', '/items', { token: a.token, body: { kind: 'book', title: 'Shared Catalogue Cleanup' } });
  const shared = await call('POST', '/items', { token: b.token, body: { kind: 'book', title: 'Shared Catalogue Cleanup' } });
  assert.equal(first.status, 201); assert.equal(shared.status, 201);
  assert.equal(shared.data.id, first.data.id);

  assert.equal((await call('DELETE', `/items/${first.data.id}`, { token: a.token })).status, 200);
  assert.equal((await call('GET', '/items?kind=book', { token: b.token })).data.some(i => i.id === first.data.id), true,
    'another holder keeps the shared catalogue entry');
  assert.equal((await pool.query('select count(*)::int as n from resources where id = $1', [first.data.id])).rows[0].n, 1);

  assert.equal((await call('DELETE', `/items/${first.data.id}`, { token: b.token })).status, 200);
  assert.equal((await pool.query('select count(*)::int as n from resources where id = $1', [first.data.id])).rows[0].n, 0,
    'the catalogue entry is removed with its final shelf association');
});