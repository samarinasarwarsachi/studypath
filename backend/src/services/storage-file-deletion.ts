import { tx, type DbTransaction } from '../db.js';
import { bad, notFound } from '../middleware/errors.js';

type DeletionTransaction = Pick<DbTransaction, 'one'>;
type TransactionRunner = <T>(fn: (transaction: DeletionTransaction) => Promise<T>) => Promise<T>;

type FileRecord = {
  id: number;
  owner_id: string;
  storage_provider: string;
  storage_key: string;
  provider_object_id: string | null;
  size_bytes: number;
  status: string;
  deleted_at: string | null;
};

type DeletionRecord = {
  id: number;
  file_id: number;
  owner_id: string;
  provider: string;
  object_key: string;
  state: string;
};

const runTransaction: TransactionRunner = fn => tx(transaction => fn(transaction));

function isOwnedObjectKey(ownerId: string, objectKey: string) {
  if (!objectKey.startsWith(`${ownerId}/`) || objectKey.length > 2048 || /[\\\u0000-\u001f\u007f]/.test(objectKey)) {
    return false;
  }
  return objectKey.slice(ownerId.length + 1).split('/').every(part => part && part !== '.' && part !== '..');
}

function assertDeletionMatches(
  deletion: DeletionRecord | null,
  file: FileRecord,
  objectKey: string,
) {
  if (!deletion
    || deletion.file_id !== file.id
    || deletion.owner_id !== file.owner_id
    || deletion.provider !== file.storage_provider
    || deletion.object_key !== objectKey) {
    bad('File deletion metadata does not match the owned file', 409);
  }
}

export async function requestOwnedStorageFileDeletion(
  fileId: number,
  ownerId: string,
  transaction: TransactionRunner = runTransaction,
) {
  return transaction(async db => {
    const file = await db.one(
      `select id, owner_id, storage_provider, storage_key, provider_object_id,
              size_bytes, status, deleted_at
         from public.files
        where id=$1
        for update`,
      [fileId],
    ) as FileRecord | null;
    if (!file) notFound('File');
    if (file.owner_id !== ownerId) {
      const reference = await db.one(
        `select id from public.file_references
          where file_id=$1 and user_id=$2 and reference_kind <> 'upload'
          limit 1`,
        [fileId, ownerId],
      );
      if (!reference) notFound('File');
      const removed = await db.one(
        `delete from public.file_references
          where file_id=$1 and user_id=$2 and reference_kind <> 'upload'
          returning id`,
        [fileId, ownerId],
      );
      if (!removed) notFound('File reference');
      return { outboxId: 0, state: 'completed', idempotent: false };
    }

    const objectKey = file.provider_object_id || file.storage_key;
    if (!['b2', 'r2', 'supabase'].includes(file.storage_provider)
      || !isOwnedObjectKey(ownerId, objectKey)) {
      bad('File storage metadata cannot be safely deleted', 409);
    }

    const existing = await db.one(
      `select id, file_id, owner_id, provider, object_key, state
         from public.storage_deletion_outbox
        where provider=$1 and object_key=$2
        for update`,
      [file.storage_provider, objectKey],
    ) as DeletionRecord | null;

    if (file.deleted_at) {
      assertDeletionMatches(existing, file, objectKey);
      if (existing.state !== 'completed') {
        bad('File deletion is not yet complete', 409);
      }
      return { outboxId: existing.id, state: existing.state, idempotent: true };
    }

    if (!['ready', 'quarantined'].includes(file.status)) {
      bad('File is not in a deletable state', 409);
    }

    const references = await db.one(
      `select (
         exists (select 1 from public.user_resources where file_id=$1)
         or exists (select 1 from public.notes where file_id=$1)
         or exists (select 1 from public.messages where file_id=$1 and not is_removed)
         or exists (select 1 from public.questions where attachment_file_id=$1 and not is_removed)
         or exists (select 1 from public.user_profiles where avatar_file_id=$1)
         or exists (
           select 1 from public.file_references
            where file_id=$1
              and (user_id<>$2 or reference_kind<> 'upload')
         )
       ) as referenced`,
      [fileId, ownerId],
    ) as { referenced: boolean } | null;
    if (references?.referenced) {
      bad('Detach the file from all items before deleting it', 409);
    }

    if (existing) {
      assertDeletionMatches(existing, file, objectKey);
      if (['pending', 'deleting', 'retry_wait'].includes(existing.state)) {
        return { outboxId: existing.id, state: existing.state, idempotent: true };
      }
      bad('A previous file deletion is in a terminal state', 409);
    }

    const queued = await db.one(
      'select public.request_storage_file_deletion($1,$2) as id',
      [fileId, ownerId],
    ) as { id: number } | null;
    if (!queued?.id) throw new Error('Storage deletion was not queued');

    const deletion = await db.one(
      `select id, file_id, owner_id, provider, object_key, state
         from public.storage_deletion_outbox
        where id=$1
        for update`,
      [queued.id],
    ) as DeletionRecord | null;
    assertDeletionMatches(deletion, file, objectKey);
    if (!['pending', 'deleting', 'retry_wait'].includes(deletion.state)) {
      bad('Storage deletion entered an unexpected state', 409);
    }

    return { outboxId: deletion.id, state: deletion.state, idempotent: false };
  });
}
