// Cancelling an upload, deleting a file, and the nightly storage checks. Backblaze is replaced: nothing leaves the computer.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { fileForm, skip, startTestApp, uniquePdf, useTestSettings, type TestApp, type TestUser } from './helpers/test-app.js';

useTestSettings({
  STORAGE_PROVIDER: 'b2', B2_REGION: 'eu-central-003', B2_ENDPOINT: 'https://s3.eu-central-003.backblazeb2.com',
  B2_APPLICATION_KEY_ID: 'test', B2_APPLICATION_KEY: 'test', B2_BUCKET: 'test',
});
let app: TestApp, me: TestUser, other: TestUser;
const aborted: string[] = [];
let stored: Array<{ objectKey: string; sizeBytes: number; lastModified: Date }> = [];

before(async () => {
  if (skip) return;
  app = await startTestApp();
  me = await app.signUp('file_me');
  other = await app.signUp('file_other');
  const { BackblazeB2StorageAdapter } = await import('../src/storage/adapters/BackblazeB2StorageAdapter.js');
  Object.assign(BackblazeB2StorageAdapter.prototype, {
    createMultipartUpload: async (input: any) => ({ sessionId: input.metadata.objectKey, providerUploadId: `p-${randomUUID()}`, objectKey: input.metadata.objectKey, expiresAt: input.expiresAt }),
    abortMultipartUpload: async (input: any) => { aborted.push(input.providerUploadId); },
    listObjects: async ({ prefix = '' }: any = {}) => ({ objects: stored.filter(o => o.objectKey.startsWith(prefix)) }),
  });
});
after(async () => { await app?.close(); });

const MiB = 1024 * 1024;
const start = (who = me, body: Record<string, unknown> = {}) => app.call('POST', '/storage/uploads/initiate', {
  token: who.token, headers: { 'Idempotency-Key': randomUUID() },
  body: { category: 'lecture_notes', fileName: 'big.pdf', mimeType: 'application/pdf', sizeBytes: 25 * MiB, ...body },
});
const quota = async (who = me) => (await app.pool.query('select used_bytes, reserved_bytes from storage_quotas where user_id = $1', [who.id])).rows[0];

test('large uploads: both ways to cancel stop the upload and free the reserved space', { skip }, async () => {
  for (const cancel of ['abort', 'delete'] as const) {
    const upload = await start();
    assert.equal(upload.status, 201, JSON.stringify(upload.data));
    const path = `/storage/uploads/${upload.data.uploadId}`;
    assert.equal(Number((await quota()).reserved_bytes), 25 * MiB);
    const stop = (who: TestUser) => cancel === 'abort'
      ? app.call('POST', `${path}/abort`, { token: who.token })
      : app.call('DELETE', path, { token: who.token });
    assert.equal((await stop(other)).status, 404, 'another student cannot cancel it');
    const count = aborted.length;
    assert.equal((await stop(me)).status, cancel === 'abort' ? 200 : 204);
    assert.equal(aborted.length, count + 1, 'the storage provider was told');
    assert.equal(Number((await quota()).reserved_bytes), 0);
    assert.equal((await app.ok(200, 'GET', `${path}/status`, { token: me.token })).state, 'cancelled');
    await app.ok(409, 'POST', `${path}/parts`, { token: me.token, body: { partNumber: 1, partSizeBytes: 10 * MiB } });
  }
});

test('large uploads: wrong requests are refused before anything is stored', { skip }, async () => {
  assert.equal((await start(me, { mimeType: 'application/x-msdownload' })).status, 400);
  assert.equal((await start(me, { sizeBytes: 0 })).status, 400);
  assert.equal((await start(me, { sha256: 'abc' })).status, 400);
  assert.ok((await start(me, { sizeBytes: 501 * MiB })).status >= 400);
  const noKey = await app.call('POST', '/storage/uploads/initiate', {
    token: me.token, body: { category: 'lecture_notes', fileName: 'a.pdf', mimeType: 'application/pdf', sizeBytes: 100 },
  });
  assert.equal(noKey.status, 400);
  assert.equal(Number((await quota()).reserved_bytes), 0);
});

test('deleting a file: strangers are refused, the owner can ask twice safely', { skip }, async () => {
  const note = await app.ok(201, 'POST', '/notes/upload', { token: me.token, form: fileForm('mine.pdf', uniquePdf(), { collection: 'A' }) });
  const fileId = Number((await app.pool.query('select file_id from notes where id = $1', [note.id])).rows[0].file_id);
  await app.ok(404, 'DELETE', `/storage/files/${fileId}`, { token: other.token });
  await app.ok(404, 'DELETE', '/storage/files/999999', { token: me.token });
  await app.ok(200, 'DELETE', `/notes/${note.id}`, { token: me.token });
  const first = await app.ok(202, 'DELETE', `/storage/files/${fileId}`, { token: me.token });
  const again = await app.ok(202, 'DELETE', `/storage/files/${fileId}`, { token: me.token });
  assert.equal(first.fileId, fileId);
  assert.equal(again.idempotent, true);
  const { rowCount } = await app.pool.query('select 1 from storage_deletion_outbox where file_id = $1', [fileId]);
  assert.equal(rowCount, 1, 'queued once');
});

test('nightly check: only old, unknown StudyPath files are marked for removal', { skip }, async () => {
  const { discoverOrphanedProviderObjects } = await import('../src/jobs/index.js');
  const old = new Date(Date.now() - 3 * 86_400_000);
  const key = () => `${me.id}/${randomUUID().replace(/-/g, '').repeat(2)}.pdf`;
  const lost = key(), recent = key(), inUse = key();
  const session = await start();
  await app.pool.query('update storage_upload_sessions set object_key = $2 where id = $1', [session.data.uploadId, inUse]);
  stored = [
    { objectKey: lost, sizeBytes: 10, lastModified: old },
    { objectKey: recent, sizeBytes: 10, lastModified: new Date() },
    { objectKey: inUse, sizeBytes: 10, lastModified: old },
    { objectKey: 'backups/database.sql', sizeBytes: 10, lastModified: old },
  ];
  assert.equal(await discoverOrphanedProviderObjects(), 1);
  const { rows } = await app.pool.query('select object_key from storage_orphan_cleanup');
  assert.deepEqual(rows.map(r => r.object_key), [lost]);
  assert.equal(await discoverOrphanedProviderObjects(), 0, 'not queued twice');
  stored = [];
});

test('nightly check: a wrong "space used" number is corrected', { skip }, async () => {
  const { reconcileStorageQuotas } = await import('../src/jobs/index.js');
  const objectKey = `${other.id}/${randomUUID().replace(/-/g, '').repeat(2)}.pdf`;
  await app.pool.query(
    `insert into files(owner_id, original_name, storage_key, mime_type, size_bytes, storage_provider, provider_object_id, verified_at, file_category)
     values ($1,'kept.pdf',$2,'application/pdf',1000,'b2',$2,now(),'lecture_notes')`, [other.id, objectKey]);
  stored = [{ objectKey, sizeBytes: 1000, lastModified: new Date() }];
  await app.pool.query('update storage_quotas set used_bytes = 7777 where user_id = $1', [other.id]);
  await reconcileStorageQuotas();
  assert.equal(Number((await quota(other)).used_bytes), 1000);
});
