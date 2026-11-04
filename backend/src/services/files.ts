import crypto from 'node:crypto';
import multer from 'multer';
import { config } from '../config.js';
import { bad } from '../middleware/errors.js';

/** multer keeps the upload in memory (<= 20 MB, one file) so it can be validated before anything is stored. */
export const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.limits.maxFileBytes, files: 1, fields: 20, fieldSize: 100_000 },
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

export const extOf = name => (String(name).toLowerCase().match(/\.([a-z0-9]{1,5})$/) || [])[1] || '';

/** Throws a 400 for empty / disallowed / disguised files, otherwise returns { mime, ext, sha256, cleanName }. */
export function inspectUpload(file) {
  if (!file || !file.buffer || file.size === 0) bad('A valid, non-empty file is required');
  if (file.size > config.limits.maxFileBytes) bad('File too large', 413);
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
export async function saveUpload({ db, storage, userId, file }) {
  const info = inspectUpload(file);
  const storageKey = `${userId}/${crypto.randomUUID()}.${info.ext}`; // random name, never derived from user input
  await storage.upload(storageKey, file.buffer, info.mime);
  try {
    return await db.one(
      `insert into files(owner_id, original_name, storage_key, mime_type, size_bytes, sha256)
       values ($1,$2,$3,$4,$5,$6) returning id, storage_key, original_name, mime_type, size_bytes`,
      [userId, info.cleanName, storageKey, info.mime, file.size, info.sha256],
    );
  } catch (err) {
    await storage.remove([storageKey]).catch(() => {});
    throw err;
  }
}

export async function discardFile({ db, storage, fileRow }) {
  if (!fileRow) return;
  await db.query('delete from files where id=$1', [fileRow.id]).catch(() => {});
  await storage.remove([fileRow.storage_key]).catch(() => {});
}
