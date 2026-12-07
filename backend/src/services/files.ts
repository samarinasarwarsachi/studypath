import crypto from 'node:crypto';
import multer from 'multer';
import { config } from '../config.js';
import { bad } from '../middleware/errors.js';
import { getStorageAdapter } from './storage.js';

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
  if (!type) bad('This file type is not allowed. Allowed: PDF, images, Office files, ZIP, TXT/MD/CSV');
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
    if (existing.status === 'quarantined') {
      await db.query(
        `update public.files set status='ready', sha256=$2, verified_at=now()
         where id=$1 and owner_id=$3 and deleted_at is null`,
        [existing.id, info.sha256, userId],
      );
      await db.query(`delete from public.storage_scan_jobs where file_id=$1`, [existing.id]).catch(() => undefined);
      return await db.one(`select * from public.files where id=$1 and owner_id=$2`, [existing.id, userId]);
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
      `update public.files set status='ready', sha256=$2, verified_at=now()
       where id=$1 and owner_id=$3 and deleted_at is null`,
      [finalized.id, info.sha256, userId],
    );
    await db.query(
      `delete from public.storage_scan_jobs where file_id=$1`,
      [finalized.id],
    ).catch(() => undefined);
    return await db.one(
      `select * from public.files where id=$1 and owner_id=$2`,
      [finalized.id, userId],
    );
  } catch (err) {
    await db.query(`select public.cancel_storage_upload($1)`, [intent.id]).catch(() => {});
    throw err;
  }
}

export async function discardFile({ db, storage, fileRow }) {
  if (!fileRow) return;
  if (fileRow.upload_session_id) {
    const canceled = await db.one(
      `select public.cancel_storage_upload($1) as canceled`,
      [fileRow.upload_session_id],
    ).catch(() => null);
    if (!canceled?.canceled) {
      await db.query(
        `select public.request_storage_file_deletion($1,$2)`,
        [fileRow.id, fileRow.owner_id],
      ).catch(() => {});
    }
  }
}

/** Reads a stored object fully into memory (only for files within the buffered limit). Returns null when it cannot be read. */
async function readStoredFile(source: { storage_key: string; storage_provider: 'supabase' | 'r2' | 'b2' }): Promise<Buffer | null> {
  const max = config.limits.maxBufferedFileBytes;
  try {
    const stream = await getStorageAdapter(source.storage_provider).getObjectStream(source.storage_key);
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of stream) {
      const part = Buffer.from(chunk);
      total += part.byteLength;
      if (total > max) return null; // too big to copy here: the caller keeps a reference instead
      chunks.push(part);
    }
    return total > 0 ? Buffer.concat(chunks) : null;
  } catch {
    return null;
  }
}

/**
 * Gives `userId` their OWN copy of a file that someone else sent them (a book, a PDF note ...).
 * The copy is a normal `files` row owned by that user, so it shows up in their library, can be opened by the PDF reader,
 * and it survives even if the sender later deletes the original.
 * Returns the new files row, or null when the original cannot be copied (then the caller keeps a reference to it).
 * Real storage errors (for example "storage full") are thrown so the user sees them.
 */
export async function copyFileForUser({ db, storage, source, userId, idempotencyKey }) {
  const buffer = await readStoredFile(source);
  if (!buffer) return null;
  const file = {
    buffer,
    size: buffer.byteLength,
    // multer hands over names decoded as latin1, and inspectUpload converts them back to utf8
    originalname: Buffer.from(String(source.original_name || 'file.pdf'), 'utf8').toString('latin1'),
  };
  let copy = await saveUpload({ db, storage, userId, file, idempotencyKey });
  if (copy?.deleted_at) copy = await saveUpload({ db, storage, userId, file, idempotencyKey: `${idempotencyKey}-${Date.now()}` });
  return copy;
}