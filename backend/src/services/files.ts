import crypto from 'node:crypto';
import multer from 'multer';
import { config } from '../config.js';
import { bad } from '../middleware/errors.js';

/** Legacy routes remain memory-buffered and capped; larger files use the multipart storage API. */
export const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.limits.maxBufferedFileBytes, files: 1, fields: 20, fieldSize: 100_000 },
});

// Allowed types. The CONTENT must match (magic bytes), not just the file extension (NFR-S5).
const TYPES = {
  pdf:  { mime: 'application/pdf', magic: b => b.subarray(0, 5).toString('latin1') === '%PDF-' },
  png:  { mime: 'image/png', magic: b => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  jpg:  { mime: 'image/jpeg', magic: b => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  jpeg: { mime: 'image/jpeg', magic: b => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  gif:  { mime: 'image/gif', magic: b => ['GIF87a', 'GIF89a'].includes(b.subarray(0, 6).toString('latin1')) },
  webp: { mime: 'image/webp', magic: b => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP' },
  // Voice messages (recorded in the browser). The first bytes of the file must match the format.
  webm: { mime: 'audio/webm', magic: b => b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3 },
  ogg:  { mime: 'audio/ogg', magic: b => b.subarray(0, 4).toString('latin1') === 'OggS' },
  m4a:  { mime: 'audio/mp4', magic: b => b.subarray(4, 8).toString('latin1') === 'ftyp' },
  mp3:  { mime: 'audio/mpeg', magic: b => b.subarray(0, 3).toString('latin1') === 'ID3' || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0) },
  wav:  { mime: 'audio/wav', magic: b => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WAVE' },
  docx: { mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', magic: isZip },
  pptx: { mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', magic: isZip },
  xlsx: { mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', magic: isZip },
  zip:  { mime: 'application/zip', magic: isZip },
  txt:  { mime: 'text/plain', magic: isText },
  md:   { mime: 'text/markdown', magic: isText },
  csv:  { mime: 'text/csv', magic: isText },
};
function isZip(b) { return b[0] === 0x50 && b[1] === 0x4b && [3, 5, 7].includes(b[2]); }
function isText(b) { const head = b.subarray(0, 4096); return !head.includes(0) && !head.some(c => c < 9 || (c > 13 && c < 32 && c !== 27)); }

export function validStorageContentSignature(mimeType: string, prefix: Buffer): boolean {
  const type = Object.values(TYPES).find(item => item.mime === mimeType);
  return Boolean(type?.magic(prefix));
}

export const extOf = name => (String(name).toLowerCase().match(/\.([a-z0-9]{1,5})$/) || [])[1] || '';

/** Throws a 400 for empty / disallowed / disguised files, otherwise returns { mime, ext, sha256, cleanName }. */
export function inspectUpload(file) {
  if (!file || !file.buffer || file.size === 0) bad('A valid, non-empty file is required');
  if (file.size > config.limits.maxBufferedFileBytes) bad('File too large', 413);
  const original = Buffer.from(file.originalname, 'latin1').toString('utf8'); // multer decodes names as latin1
  const ext = extOf(original);
  const type = TYPES[ext];
  if (!type) bad('This file type is not allowed. Allowed: PDF, images, voice recordings, Office files, ZIP, TXT/MD/CSV');
  if (!type.magic(file.buffer)) bad('The file content does not match its type');
  const cleanName = original.replace(/[\u0000-\u001f\u007f/\\]/g, '_').slice(-180) || `file.${ext}`;
  return { mime: type.mime, ext, cleanName, sha256: crypto.createHash('sha256').update(file.buffer).digest('hex') };
}

/**
 * Validate, store in the private bucket and insert the `files` row. Returns the files row.
 * Call `discardFile` if the surrounding DB work later fails, so no orphaned object stays in storage.
 */
export async function saveUpload({ db, storage, userId, file, idempotencyKey = undefined }) {
  const info = inspectUpload(file);
  // Identical contents share one stored row, so the returned name and type must be this uploader's own.
  const row = await storeUpload({ db, storage, userId, file, idempotencyKey, info });
  return row && { ...row, original_name: info.cleanName, mime_type: info.mime };
}

async function storeUpload({ db, storage, userId, file, idempotencyKey, info }) {
  const canonical = await db.one(
    `select * from public.files
      where sha256=$1
        and size_bytes=$2
        and status='ready'
        and deleted_at is null
      order by id limit 1`,
    [info.sha256, file.size],
  );
  if (canonical) {
    await db.query(
      `insert into public.file_references(
         file_id,user_id,reference_kind,source_id,display_name,mime_type
       ) values($1,$2,'upload',NULL,$3,$4)
       on conflict do nothing`,
      [canonical.id, userId, info.cleanName, info.mime],
    );
    // An earlier failed attempt may have queued this file for deletion; it is wanted again.
    await db.query(
      `delete from public.storage_deletion_outbox d
        where d.file_id = $1 and d.state = 'pending' and d.attempt_count = 0
          and not exists (select 1 from public.storage_account_normal_deletion_objects a where a.outbox_id = d.id)`,
      [canonical.id],
    );
    return canonical;
  }
  const intentId = crypto.randomUUID();
  const replayKey = typeof idempotencyKey === 'string' && idempotencyKey.trim()
    ? idempotencyKey.trim().slice(0, 128)
    : crypto.randomUUID();
  const replayId = crypto.createHash('sha256').update(`${userId}:${replayKey}`).digest('hex');
  const storageKey = `${userId}/${replayId}.${info.ext}`;

  const intent = await db.one(
    `select * from public.reserve_storage_upload($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [
      intentId,
      userId,
      replayKey,
      storageKey,
      info.cleanName,
      info.mime,
      file.size,
      info.sha256,
      new Date(Date.now() + 15 * 60 * 1000),
      storage.provider || 'supabase',
    ],
  );
  if (intent.status === 'finalized' && intent.file_id) {
    const existing = await db.one('select * from public.files where id = $1 and owner_id = $2', [intent.file_id, userId]);
    if (!existing) throw new Error('Finalized upload metadata is missing');
    if (existing.deleted_at) {
      const canonical = await db.one(
        `select * from public.files
         where sha256=$1 and size_bytes=$2
           and status='ready' and deleted_at is null
         order by id limit 1`,
        [info.sha256, file.size],
      );
      if (!canonical) throw new Error('Deduplicated upload canonical file is missing');
      await db.query(
        `update public.storage_upload_intents set file_id=$2, updated_at=now() where id=$1`,
        [intent.id, canonical.id],
      );
      await db.query(
        `insert into public.file_references(file_id,user_id,reference_kind,source_id,display_name,mime_type)
         values($1,$2,'upload',$3,$4,$5) on conflict do nothing`,
        [canonical.id, userId, intent.id, info.cleanName, info.mime],
      );
      return canonical;
    }
    if (existing.status === 'quarantined') {
      await db.query(`delete from public.storage_scan_jobs where file_id=$1`, [existing.id]).catch(() => undefined);
      return await db.one(
        `select * from public.resolve_global_file_deduplication($1,$2,$3,$4,$5,$6)`,
        [existing.id, userId, info.sha256, intent.id, info.cleanName, info.mime],
      );
    }
    return existing;
  }

  let operationId: string | null = null;
  let attemptId: string | null = null;
  try {
    const existingOperation = await db.one(
      `select id from public.storage_provider_operations where session_id=$1 order by created_at desc limit 1`,
      [intent.id],
    );
    operationId = existingOperation?.id ?? null;
    if (operationId) {
      const existingAttempt = await db.one(
        `select id from public.storage_provider_operation_attempts where operation_id=$1 order by attempt_number desc limit 1`,
        [operationId],
      );
      attemptId = existingAttempt?.id ?? null;
    }

    await storage.upload(intent.storage_key, file.buffer, info.mime);
    const metadata = await storage.getObjectMetadata?.(intent.storage_key);
    if (metadata && metadata.sizeBytes !== file.size) {
      throw new Error(`Provider verification mismatch: expected ${file.size}, got ${metadata.sizeBytes}`);
    }
    if (operationId && attemptId) {
      await db.query(
        `select public.record_provider_confirmed_success($1,$2,$3,$4,$5)`,
        [
          operationId,
          attemptId,
          intent.lease_owner,
          intent.lifecycle_generation,
          intent.lifecycle_token,
        ],
      );
    }
  } catch (err) {
    if (operationId && attemptId) {
      await db.query(
        `select public.record_provider_confirmed_failure($1,$2,$3,$4,$5,$6)`,
        [
          operationId,
          attemptId,
          err instanceof Error ? err.message : 'Unknown upload failure',
          intent.lease_owner,
          intent.lifecycle_generation,
          intent.lifecycle_token,
        ],
      );
    }
    await db.query(`select public.terminalize_storage_upload($1,$2)`, [intent.id, 'failed']);
    throw err;
  }

  try {
    const finalized = await db.one(
      `select * from public.finalize_storage_upload($1,$2,$3,$4,$5)`,
      [intent.id, file.size, info.sha256, info.cleanName, info.mime],
    );
    await db.query(
      `delete from public.storage_scan_jobs where file_id=$1`,
      [finalized.id],
    ).catch(() => undefined);
    const resolved = await db.one(
      `select * from public.resolve_global_file_deduplication($1,$2,$3,$4,$5,$6)`,
      [finalized.id, userId, info.sha256, intent.id, info.cleanName, info.mime],
    );
    return resolved;
  } catch (err) {
    await db.query(`select public.cancel_storage_upload($1)`, [intent.id]).catch(() => {});
    throw err;
  }
}

export async function discardFile({ db, storage, fileRow, userId = undefined }) {
  if (!fileRow) return;
  if (userId && fileRow.owner_id && fileRow.owner_id !== userId) return;
  if (fileRow.upload_session_id) {
    const canceled = await db.one(
      `select public.cancel_storage_upload($1) as canceled`,
      [fileRow.upload_session_id],
    ).catch(() => null);
    if (!canceled?.canceled) {
      // An identical upload reuses the stored file, so it may still be saved by someone: delete it only when nothing uses it.
      await db.query(
        `select public.request_storage_file_deletion(id, owner_id) from public.v_orphan_files where id = $1 and owner_id = $2`,
        [fileRow.id, fileRow.owner_id],
      ).catch(() => {});
    }
  }
}

/** For a file attached by id: swap the stored (first uploader's) name for the name this user uploaded or received it under. */
export async function withOwnName(db, fileRow, userId) {
  const ref = await db.one(
    `select display_name from public.file_references
      where file_id=$1 and user_id=$2 and display_name is not null
      order by (reference_kind='upload') desc, id desc limit 1`,
    [fileRow.id, userId],
  );
  return ref ? { ...fileRow, original_name: ref.display_name } : fileRow;
}
