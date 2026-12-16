import test from 'node:test';
import assert from 'node:assert/strict';
import type { DbTransaction } from '../../src/db.js';
import { HttpError } from '../../src/middleware/errors.js';
import { requestOwnedStorageFileDeletion } from '../../src/services/storage-file-deletion.js';

const ownerId = 'c0a80123-0000-4000-8000-000000000001';
const objectKey = `${ownerId}/verification-file.pdf`;

type FileRow = {
  id: number;
  owner_id: string;
  storage_provider: string;
  storage_key: string;
  provider_object_id: string | null;
  size_bytes: number;
  status: string;
  deleted_at: string | null;
};

type OutboxRow = {
  id: number;
  file_id: number;
  owner_id: string;
  provider: string;
  object_key: string;
  state: string;
};

function makeFixture(options: {
  file?: Partial<FileRow> | null;
  existing?: OutboxRow | null;
  referenced?: boolean;
  finalized?: OutboxRow | null;
  reference?: { id: number } | null;
  deleteReferenceError?: Error;
} = {}) {
  const file: FileRow | null = options.file === null
    ? null
    : {
      id: 45,
      owner_id: ownerId,
      storage_provider: 'b2',
      storage_key: objectKey,
      provider_object_id: null,
      size_bytes: 4096,
      status: 'ready',
      deleted_at: null,
      ...options.file,
    };
  const existing = options.existing ?? null;
  const finalized = options.finalized ?? {
    id: 70,
    file_id: 45,
    owner_id: ownerId,
    provider: 'b2',
    object_key: objectKey,
    state: 'pending',
  };
  const calls: string[] = [];

  const transaction = async <T>(fn: (db: Pick<DbTransaction, 'one'>) => Promise<T>) => fn({
    one: async (sql: string) => {
      calls.push(sql);
      if (sql.includes('from public.files')) return file;
      if (sql.includes('from public.storage_deletion_outbox') && sql.includes('where provider=$1')) return existing;
      if (sql.includes('from public.storage_deletion_outbox') && sql.includes('where id=$1')) return finalized;
      if (sql.includes('as referenced')) return { referenced: options.referenced ?? false };
      if (sql.includes('from public.file_references') && sql.includes('select id')) {
        return options.reference === undefined ? { id: 88 } : options.reference;
      }
      if (sql.includes('delete from public.file_references')) {
        if (options.deleteReferenceError) throw options.deleteReferenceError;
        return { id: 88 };
      }
      if (sql.includes('request_storage_file_deletion')) return { id: 70 };
      throw new Error('Unexpected SQL in deletion test');
    },
  });

  return { transaction, calls };
}

async function assertHttpError(promise: Promise<unknown>, status: number) {
  await assert.rejects(promise, (error: unknown) =>
    error instanceof HttpError && error.status === status);
}

test('file deletion hides missing and foreign-owned file IDs', async () => {
  const missing = makeFixture({ file: null });
  await assertHttpError(requestOwnedStorageFileDeletion(45, ownerId, missing.transaction), 404);
  assert.equal(missing.calls.some(sql => sql.includes('request_storage_file_deletion')), false);

  const foreign = makeFixture({ file: { owner_id: 'c0a80123-0000-4000-8000-000000000002' } });
  const released = await requestOwnedStorageFileDeletion(45, ownerId, foreign.transaction);
  assert.deepEqual(released, { outboxId: 0, state: 'completed', idempotent: false });
  assert.equal(foreign.calls.some(sql => sql.includes('request_storage_file_deletion')), false);
  assert.equal(
    foreign.calls.filter(sql => sql.includes('from public.file_references'))
      .every(sql => sql.includes("reference_kind <> 'upload'")),
    true,
  );

  const failed = makeFixture({
    file: { owner_id: 'c0a80123-0000-4000-8000-000000000002' },
    deleteReferenceError: new Error('reference delete failed'),
  });
  await assert.rejects(
    requestOwnedStorageFileDeletion(45, ownerId, failed.transaction),
    /reference delete failed/,
  );
});

test('file deletion rejects unsafe keys, non-deletable states, and referenced files', async () => {
  const unsafeKey = makeFixture({ file: { storage_key: 'another-owner/private.pdf' } });
  await assertHttpError(requestOwnedStorageFileDeletion(45, ownerId, unsafeKey.transaction), 409);

  const invalidState = makeFixture({ file: { status: 'uploading' } });
  await assertHttpError(requestOwnedStorageFileDeletion(45, ownerId, invalidState.transaction), 409);

  const referenced = makeFixture({ referenced: true });
  await assertHttpError(requestOwnedStorageFileDeletion(45, ownerId, referenced.transaction), 409);
  assert.equal(referenced.calls.some(sql => sql.includes('request_storage_file_deletion')), false);
});

test('soft-removed messages and questions do not keep files attached', async () => {
  const fixture = makeFixture({ referenced: false });
  await requestOwnedStorageFileDeletion(45, ownerId, fixture.transaction);
  const referenceCheck = fixture.calls.find(sql => sql.includes('as referenced'));
  assert.match(referenceCheck ?? '', /public\.messages where file_id=\$1 and not is_removed/);
  assert.match(referenceCheck ?? '', /public\.questions where attachment_file_id=\$1 and not is_removed/);
});

test('file deletion queues only the exact owned B2 object and is idempotent', async () => {
  const first = makeFixture();
  const result = await requestOwnedStorageFileDeletion(45, ownerId, first.transaction);
  assert.deepEqual(result, { outboxId: 70, state: 'pending', idempotent: false });
  assert.equal(first.calls.filter(sql => sql.includes('request_storage_file_deletion')).length, 1);

  const queued: OutboxRow = {
    id: 70,
    file_id: 45,
    owner_id: ownerId,
    provider: 'b2',
    object_key: objectKey,
    state: 'retry_wait',
  };
  const retry = makeFixture({ existing: queued });
  const retried = await requestOwnedStorageFileDeletion(45, ownerId, retry.transaction);
  assert.deepEqual(retried, { outboxId: 70, state: 'retry_wait', idempotent: true });
  assert.equal(retry.calls.some(sql => sql.includes('request_storage_file_deletion')), false);
});

test('completed file deletion remains idempotent for the same owner and exact key', async () => {
  const completed: OutboxRow = {
    id: 70,
    file_id: 45,
    owner_id: ownerId,
    provider: 'b2',
    object_key: objectKey,
    state: 'completed',
  };
  const fixture = makeFixture({
    file: { deleted_at: '2026-12-04T00:00:00.000Z' },
    existing: completed,
  });
  const result = await requestOwnedStorageFileDeletion(45, ownerId, fixture.transaction);
  assert.deepEqual(result, { outboxId: 70, state: 'completed', idempotent: true });
  assert.equal(fixture.calls.some(sql => sql.includes('request_storage_file_deletion')), false);
});

test('file deletion rejects an outbox result that does not match the exact object key', async () => {
  const mismatched = makeFixture({ finalized: {
    id: 70,
    file_id: 45,
    owner_id: ownerId,
    provider: 'b2',
    object_key: `${ownerId}/different-file.pdf`,
    state: 'pending',
  } });
  await assertHttpError(requestOwnedStorageFileDeletion(45, ownerId, mismatched.transaction), 409);
});
