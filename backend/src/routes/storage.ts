import { Router } from 'express';
import crypto from 'node:crypto';
import { one, rows, query } from '../db.js';
import { requestOwnedStorageFileDeletion } from '../services/storage-file-deletion.js';
import { bad, notFound, wrap, HttpError } from '../middleware/errors.js';
import { limit, byUser } from '../middleware/limits.js';
import * as v from '../middleware/validate.js';
import { getStorageAdapter } from '../services/storage.js';
import { createFileDeliveryUrl } from '../services/storage-delivery.js';
import { validStorageContentSignature } from '../services/files.js';
import { config } from '../config.js';
import {
  MAX_FILE_BYTES_BY_CATEGORY,
  multipartPartsMatchProvider,
  validateCategorySize,
} from '../storage/validation.js';
import type { AppDependencies } from '../types/app.js';
import type { MultipartPart } from '../storage/types/storage.types.js';

const workerId = `api:${process.pid}:${crypto.randomUUID()}`;
const MIME_BY_CATEGORY: Record<string, Set<string>> = {
  textbook: new Set(['application/pdf']),
  paper: new Set(['application/pdf']),
  thesis: new Set(['application/pdf']),
  source_archive: new Set(['application/zip', 'application/x-zip-compressed']),
  lecture_notes: new Set(['application/pdf', 'text/plain', 'text/markdown']),
  presentation: new Set([
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'application/pdf',
  ]),
  image: new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']),
  video: new Set(['video/mp4', 'video/quicktime', 'video/webm']),
};

function categoryOf(value: unknown) {
  return v.oneOf(value, Object.keys(MAX_FILE_BYTES_BY_CATEGORY), 'Category');
}

function cleanName(value: unknown) {
  const name = v.str(value, { name: 'File name', min: 1, max: 255 })
    .replace(/[\u0000-\u001f\u007f/\\]/g, '_');
  return name || 'upload';
}

function sha256(value: unknown, name = 'SHA-256') {
  if (value === undefined || value === null || value === '') return null;
  const result = v.str(value, { name, min: 64, max: 64 }).toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(result)) bad(`${name} must contain 64 hexadecimal characters`);
  return result;
}

async function ownedSession(sessionId: string, userId: string) {
  const session = await one(
    'select * from public.storage_upload_sessions where id=$1 and user_id=$2',
    [sessionId, userId],
  );
  if (!session) notFound('Upload session');
  return session;
}

export default function storageRoutes(_deps: AppDependencies) {
  const r = Router();
  const multipartLimit = limit({ max: 300, windowMs: 60 * 60 * 1000, key: byUser });

  r.get('/storage/health', wrap(async (_req, res) => {
    res.json({
      provider: config.storage.provider,
      serverValidationEnabled: true,
      legacyQuarantineFailClosed: true,
      cloudflareDeliveryConfigured: Boolean(config.cloudflare.fileDomain),
    });
  }));

  r.post('/storage/uploads/initiate', multipartLimit, wrap(async (req, res) => {
    const category = categoryOf(req.body?.category);
    const originalName = cleanName(req.body?.fileName);
    const mimeType = v.str(req.body?.mimeType, { name: 'MIME type', min: 1, max: 255 }).toLowerCase();
    const allowed = MIME_BY_CATEGORY[category];
    if (!allowed?.has(mimeType)) bad('MIME type is not allowed for this category');
    const size = Number(req.body?.sizeBytes);
    if (!Number.isSafeInteger(size) || size <= 0) bad('A valid positive file size is required');
    validateCategorySize(category as keyof typeof MAX_FILE_BYTES_BY_CATEGORY, size);

    const idempotencyKey = req.headers['idempotency-key'];
    const replayKey = typeof idempotencyKey === 'string'
      ? idempotencyKey.trim().slice(0, 128)
      : '';
    if (!replayKey) bad('Idempotency-Key header is required');
    const expectedSha256 = sha256(req.body?.sha256);
    const provider = config.storage.provider;
    if (provider === 'supabase') bad('Multipart uploads require B2 or Cloudflare R2', 400);

    const replayId = crypto.createHash('sha256').update(`${req.user.id}:${replayKey}`).digest('hex');
    const ext = (originalName.toLowerCase().match(/\.([a-z0-9]{1,5})$/) || [])[1] || 'bin';
    const objectKey = `${req.user.id}/${replayId}.${ext}`;
    const sessionId = crypto.randomUUID();
    const expiresAt = new Date(Date.now() + 15 * 60 * 1000);

    let session;
    try {
      session = await one(
        `select * from public.reserve_storage_upload_session(
          $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12
        )`,
        [
          sessionId,
          req.user.id,
          replayKey,
          objectKey,
          originalName,
          mimeType,
          category,
          size,
          expectedSha256,
          provider,
          workerId,
          expiresAt,
        ],
      );
    } catch (error: any) {
      if (/quota/i.test(error.message || '')) throw new HttpError(413, 'Storage quota exceeded', 'STORAGE_QUOTA_EXCEEDED');
      throw error;
    }
    if (!session) throw new Error('Upload session reservation failed');

    try {
      if (!session.provider_upload_id) {
        const result = await getStorageAdapter(provider as 'b2' | 'r2').createMultipartUpload({
          metadata: {
            ownerId: req.user.id,
            objectKey: session.object_key,
            originalName,
            mimeType,
            sizeBytes: size,
            sha256: expectedSha256 || undefined,
          },
          expiresAt,
        });
        const recorded = await one(
          'select public.record_storage_multipart_upload_id($1,$2,$3,$4,$5,$6) as recorded',
          [session.id, req.user.id, workerId, session.lease_generation, session.lease_token, result.providerUploadId],
        );
        if (!recorded?.recorded) throw new Error('Upload session lease is no longer valid');
        session.provider_upload_id = result.providerUploadId;
        session.state = 'uploading';
      }
    } catch (error) {
      await one(
        'select public.cancel_storage_upload_session($1,$2,$3) as canceled',
        [session.id, req.user.id, 'provider-init-failed'],
      ).catch(() => null);
      throw error;
    }

    res.status(201).json({
      uploadId: session.id,
      objectKey: session.object_key,
      provider,
      state: session.state,
      expiresAt: session.expires_at,
      partSizeBytes: config.limits.multipartPartBytes,
      maxPartCount: 10000,
      maxSizeBytes: MAX_FILE_BYTES_BY_CATEGORY[category],
      concurrency: config.limits.multipartConcurrency,
      retries: config.limits.multipartRetries,
    });
  }));

  r.post('/storage/uploads/:id/parts', multipartLimit, wrap(async (req, res) => {
    const sessionId = v.uuid(req.params.id, 'upload id');
    const session = await ownedSession(sessionId, req.user.id);
    if (!['initiated', 'uploading'].includes(session.state) || new Date(session.expires_at) <= new Date()) {
      bad('Upload session is expired or not active', 409);
    }
    if (!session.provider_upload_id) bad('Multipart upload is not initialized', 409);
    const partNumber = Number(req.body?.partNumber);
    if (!Number.isSafeInteger(partNumber) || partNumber < 1 || partNumber > 10000) {
      bad('Invalid multipart part number');
    }
    const partSize = Number(req.body?.partSizeBytes);
    if (!Number.isSafeInteger(partSize) || partSize <= 0) bad('Invalid multipart part size');
    if (partSize > 5 * 1024 * 1024 * 1024) bad('Multipart part size is too large');
    if (partSize > session.expected_size_bytes) bad('Multipart part exceeds the declared file size');
    if (partNumber > Math.ceil(session.expected_size_bytes / config.limits.multipartPartBytes)
      && !(partNumber === 1 && session.expected_size_bytes <= config.limits.multipartPartBytes)) {
      bad('Multipart part number exceeds the expected part count');
    }
    if (partSize < config.limits.multipartPartBytes && Number(req.body?.isLast) !== 1) {
      bad('Non-final multipart parts must use the configured chunk size');
    }

    const url = await getStorageAdapter(session.provider).createPartUploadUrl({
      sessionId: session.id,
      objectKey: session.object_key,
      providerUploadId: session.provider_upload_id,
      partNumber,
      expiresInSeconds: 900,
    });
    res.json({
      uploadId: session.id,
      partNumber: url.partNumber,
      url: url.url,
      expiresAt: url.expiresAt,
    });
  }));

  r.post('/storage/uploads/:id/parts/:partNumber', multipartLimit, wrap(async (req, res) => {
    const sessionId = v.uuid(req.params.id, 'upload id');
    const session = await ownedSession(sessionId, req.user.id);
    const partNumber = Number(req.params.partNumber);
    const sizeBytes = Number(req.body?.sizeBytes);
    const etag = v.str(req.body?.etag, { name: 'ETag', min: 1, max: 255 }).replace(/^"|"$/g, '"');
    const partSha256 = sha256(req.body?.sha256);
    if (!Number.isSafeInteger(partNumber) || partNumber < 1 || partNumber > 10000) bad('Invalid multipart part number');
    if (!Number.isSafeInteger(sizeBytes) || sizeBytes <= 0) bad('Invalid multipart part size');

    const provider = getStorageAdapter(session.provider);
    const parts = await provider.listMultipartParts({
      objectKey: session.object_key,
      providerUploadId: session.provider_upload_id,
    });
    const providerPart = parts.find(part => part.partNumber === partNumber);
    if (!providerPart) bad('Multipart part was not found in storage', 409);
    if (providerPart.sizeBytes !== sizeBytes) bad('Multipart part size mismatch', 409);
    const providerEtag = providerPart.etag.replace(/^"|"$/g, '"');
    if (providerEtag !== etag.replace(/^"|"$/g, '"')) bad('Multipart ETag mismatch', 409);

    const recorded = await one(
      'select public.record_storage_upload_part($1,$2,$3,$4,$5,$6) as recorded',
      [session.id, req.user.id, partNumber, sizeBytes, providerEtag, partSha256],
    );
    if (!recorded?.recorded) bad('Upload session is no longer active', 409);
    res.json({ ok: true, partNumber, sizeBytes, etag: providerEtag });
  }));

  r.get('/storage/uploads/:id/parts', wrap(async (req, res) => {
    const session = await ownedSession(v.uuid(req.params.id, 'upload id'), req.user.id);
    if (!session.provider_upload_id) return res.json({ parts: [] });
    const providerParts = await getStorageAdapter(session.provider).listMultipartParts({
      objectKey: session.object_key,
      providerUploadId: session.provider_upload_id,
    });
    const known = await rows(
      'select part_number, size_bytes, etag, sha256, uploaded_at from public.storage_upload_parts where session_id=$1 order by part_number',
      [session.id],
    );
    res.json({ parts: providerParts, recordedParts: known });
  }));

  r.get('/storage/uploads/:id/status', wrap(async (req, res) => {
    const session = await ownedSession(v.uuid(req.params.id, 'upload id'), req.user.id);
    let known = await rows(
      'select part_number, size_bytes, etag, sha256, uploaded_at from public.storage_upload_parts where session_id=$1 order by part_number',
      [session.id],
    );
    if (session.provider_upload_id && ['initiated', 'uploading'].includes(session.state)) {
      const providerParts = await getStorageAdapter(session.provider).listMultipartParts({
        objectKey: session.object_key,
        providerUploadId: session.provider_upload_id,
      });
      const partCount = Math.ceil(session.expected_size_bytes / config.limits.multipartPartBytes);
      for (const part of providerParts) {
        const expectedSize = part.partNumber === partCount
          ? session.expected_size_bytes - (part.partNumber - 1) * config.limits.multipartPartBytes
          : config.limits.multipartPartBytes;
        if (!Number.isSafeInteger(part.partNumber)
          || part.partNumber < 1
          || part.partNumber > partCount
          || part.sizeBytes !== expectedSize) {
          bad('Stored multipart part does not match the upload session', 409);
        }
        const recorded = known.find(entry => entry.part_number === part.partNumber);
        const providerEtag = part.etag.replace(/^"|"$/g, '"');
        if (!recorded
          || Number(recorded.size_bytes) !== part.sizeBytes
          || recorded.etag !== providerEtag) {
          const result = await one(
            'select public.record_storage_upload_part($1,$2,$3,$4,$5,NULL) as recorded',
            [session.id, req.user.id, part.partNumber, part.sizeBytes, providerEtag],
          );
          if (!result?.recorded) bad('Upload session is no longer active', 409);
        }
      }
      known = await rows(
        'select part_number, size_bytes, etag, sha256, uploaded_at from public.storage_upload_parts where session_id=$1 order by part_number',
        [session.id],
      );
    }
    res.json({
      uploadId: session.id,
      state: session.state,
      expiresAt: session.expires_at,
      partSizeBytes: config.limits.multipartPartBytes,
      retries: config.limits.multipartRetries,
      provider: session.provider,
      originalName: session.original_name,
      mimeType: session.mime_type,
      category: session.file_category,
      expectedSizeBytes: session.expected_size_bytes,
      reservedBytes: session.reserved_bytes,
      fileId: session.file_id,
      lastError: session.last_error,
      uploadedParts: known,
    });
  }));

  r.post('/storage/uploads/:id/complete', multipartLimit, wrap(async (req, res) => {
    const session = await ownedSession(v.uuid(req.params.id, 'upload id'), req.user.id);
    if (!['uploading', 'verifying'].includes(session.state)) {
      if (session.state === 'quarantined' && session.file_id) {
        return res.json({ ok: true, fileId: session.file_id, state: 'unavailable', duplicate: true });
      }
      if (session.state === 'finalized' && session.file_id) {
        const file = await one(
          `select id, status from public.files where id=$1 and owner_id=$2 and deleted_at is null`,
          [session.file_id, req.user.id],
        );
        return res.json({
          ok: true,
          fileId: session.file_id,
          state: file?.status === 'ready' ? 'available' : 'unavailable',
          duplicate: true,
        });
      }
      bad('Upload session is not ready for completion', 409);
    }
    if (!session.provider_upload_id) bad('Multipart upload is not initialized', 409);

    const claimed = await one(
      'select * from public.claim_storage_upload_completion($1,$2,$3,$4)',
      [session.id, req.user.id, workerId, 900],
    );
    if (!claimed?.id) bad('Upload completion is already in progress or its lease expired', 409);

    const provider = getStorageAdapter(session.provider);
    const releaseClaim = async (error: unknown) => {
      await one(
        `select public.release_storage_upload_completion_claim($1,$2,$3,$4,$5,$6)`,
        [
          session.id,
          req.user.id,
          workerId,
          claimed.lease_generation,
          claimed.lease_token,
          error instanceof Error ? error.message.slice(0, 1000) : 'Completion attempt failed',
        ],
      );
    };
    let metadata;
    try {
      metadata = await provider.getObjectMetadata(session.object_key);
    } catch (error) {
      await releaseClaim(error);
      throw error;
    }
    if (metadata && metadata.sizeBytes !== Number(session.expected_size_bytes)) {
      await query(`
        insert into public.storage_orphan_cleanup(provider, object_key, state, next_attempt_at)
        values($1,$2,'pending',now())
        on conflict (provider, object_key) do nothing
      `, [session.provider, session.object_key]);
      await one(
        'select public.cancel_storage_upload_session($1,$2,$3) as canceled',
        [session.id, req.user.id, 'provider-object-size-mismatch'],
      );
      bad('Provider object size verification failed', 409);
    }

    let multipartParts: MultipartPart[] = [];
    if (!metadata) {
      try {
        const providerParts = await provider.listMultipartParts({
          objectKey: session.object_key,
          providerUploadId: session.provider_upload_id,
        });
        if (!providerParts.length) bad('No uploaded multipart parts were found', 409);
        const recordedParts = await rows(
          'select part_number, size_bytes, etag from public.storage_upload_parts where session_id=$1 order by part_number',
          [session.id],
        );
        if (!multipartPartsMatchProvider(
          providerParts,
          recordedParts,
          session.expected_size_bytes,
          config.limits.multipartPartBytes,
        )) {
          bad('Database part records do not match storage', 409);
        }

        const reported = Array.isArray(req.body?.parts) ? req.body.parts : [];
        const reportedMap = new Map<number, { sizeBytes: number; etag: string }>();
        for (const item of reported) {
          const partNumber = Number(item?.partNumber);
          const sizeBytes = Number(item?.sizeBytes);
          const etag = typeof item?.etag === 'string' ? item.etag : '';
          if (!Number.isSafeInteger(partNumber) || !Number.isSafeInteger(sizeBytes) || !etag) bad('Invalid multipart part report');
          reportedMap.set(partNumber, { sizeBytes, etag });
        }
        if (reportedMap.size && reportedMap.size !== providerParts.length) bad('Reported part list does not match uploaded parts', 409);

        multipartParts = providerParts.map(part => {
          const reportedPart = reportedMap.get(part.partNumber);
          if (reportedPart && (reportedPart.sizeBytes !== part.sizeBytes
            || reportedPart.etag.replace(/^"|"$/g, '') !== part.etag.replace(/^"|"$/g, ''))) {
            bad('Multipart part report does not match storage', 409);
          }
          return {
            partNumber: part.partNumber,
            sizeBytes: part.sizeBytes,
            etag: part.etag,
          };
        });
      } catch (error) {
        await releaseClaim(error);
        throw error;
      }
    }

    if (!metadata) {
      try {
        await provider.completeMultipartUpload({
          sessionId: session.id,
          objectKey: session.object_key,
          providerUploadId: session.provider_upload_id,
          parts: multipartParts,
          metadata: {
            ownerId: req.user.id,
            objectKey: session.object_key,
            originalName: session.original_name,
            mimeType: session.mime_type,
            sizeBytes: Number(session.expected_size_bytes),
            sha256: session.expected_sha256 || undefined,
          },
        });
      } catch (error) {
        try {
          metadata = await provider.getObjectMetadata(session.object_key);
        } catch {
          await releaseClaim(error);
          throw error;
        }
        if (!metadata) {
          await releaseClaim(error);
          throw error;
        }
      }
      if (!metadata) {
        try {
          metadata = await provider.getObjectMetadata(session.object_key);
        } catch (error) {
          await releaseClaim(error);
          throw error;
        }
      }
    }

    if (!metadata || metadata.sizeBytes !== Number(session.expected_size_bytes)) {
      const error = new Error('Provider object size verification failed');
      if (metadata) {
        await query(`
          insert into public.storage_orphan_cleanup(provider, object_key, state, next_attempt_at)
          values($1,$2,'pending',now())
          on conflict (provider, object_key) do nothing
        `, [session.provider, session.object_key]);
        await one(
          'select public.cancel_storage_upload_session($1,$2,$3) as canceled',
          [session.id, req.user.id, 'provider-object-size-mismatch'],
        );
      } else {
        await releaseClaim(error);
      }
      throw error;
    }

    let validatedSha256: string | null = null;
    try {
      const stream = await provider.getObjectStream(session.object_key);
      const hash = crypto.createHash('sha256');
      let bytesRead = 0;
      let prefix = Buffer.alloc(0);
      for await (const chunk of stream) {
        const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        bytesRead += buffer.byteLength;
        if (bytesRead > Number(session.expected_size_bytes)) {
          bad('Provider object size verification failed', 409);
        }
        if (prefix.length < 4096) {
          prefix = Buffer.concat([prefix, buffer.subarray(0, 4096 - prefix.length)]);
        }
        hash.update(buffer);
      }
      if (bytesRead !== Number(session.expected_size_bytes)) {
        bad('Provider object size verification failed', 409);
      }
      if (!validStorageContentSignature(session.mime_type, prefix)) {
        bad('The file content does not match its declared type', 400);
      }
      validatedSha256 = hash.digest('hex');
      if (session.expected_sha256 && validatedSha256 !== session.expected_sha256.toLowerCase()) {
        bad('Provider object checksum verification failed', 409);
      }
    } catch (error) {
      await releaseClaim(error);
      throw error;
    }

    let file;
    try {
      file = await one(
        `select * from public.finalize_storage_upload_session(
          $1,$2,$3,$4,$5,$6
        )`,
        [
          session.id,
          req.user.id,
          workerId,
          claimed.lease_generation,
          claimed.lease_token,
          metadata.sizeBytes,
        ],
      );
    } catch (error) {
      await query(
        `insert into public.storage_orphan_cleanup(provider, object_key, state, next_attempt_at)
         values($1,$2,'pending',now())
         on conflict (provider, object_key) do nothing`,
        [session.provider, session.object_key],
      ).catch(() => undefined);
      await one(
        'select public.cancel_storage_upload_session($1,$2,$3) as canceled',
        [session.id, req.user.id, 'database-finalization-failed'],
      ).catch(() => null);
      throw error;
    }
    await query(
      `delete from public.storage_scan_jobs where file_id=$1`,
      [file.id],
    ).catch(() => undefined);
    // Deduplication requires the session to carry the checksum, which the browser does not send. Lend it the one
    // computed above, then restore it so that retrying initiate with the same key still matches the session.
    const setSessionSha256 = (value: string | null) => query(
      'update public.storage_upload_sessions set expected_sha256=$2 where id=$1', [session.id, value]);
    await setSessionSha256(validatedSha256);
    try {
      file = await one(
        `select * from public.resolve_global_file_deduplication($1,$2,$3,$4,$5,$6)`,
        [file.id, req.user.id, validatedSha256, session.id, session.original_name, session.mime_type],
      );
    } finally {
      await setSessionSha256(session.expected_sha256);
    }
    await query(
      `update public.storage_upload_sessions
       set state='finalized', file_id=$3, updated_at=now()
       where id=$1 and user_id=$2`,
      [session.id, req.user.id, file.id],
    );
    res.json({
      ok: true,
      fileId: file.id,
      state: 'available',
      uploadId: session.id,
      duplicate: file.id !== session.file_id,
    });
  }));

  r.post('/storage/uploads/:id/abort', multipartLimit, wrap(async (req, res) => {
    const session = await ownedSession(v.uuid(req.params.id, 'upload id'), req.user.id);
    const cancellation = await one(
      'select public.cancel_storage_upload_session($1,$2,$3) as canceled',
      [session.id, req.user.id, 'cancelled'],
    );
    if (!cancellation?.canceled && !['cancelled', 'expired'].includes(session.state)) {
      bad('This upload can no longer be cancelled', 409);
    }
    if (session.provider_upload_id) {
      try {
        await getStorageAdapter(session.provider).abortMultipartUpload({
          sessionId: session.id,
          objectKey: session.object_key,
          providerUploadId: session.provider_upload_id,
        });
        await query(`
          update public.storage_upload_sessions
             set abort_completed_at=now(), abort_lease_owner=NULL, abort_lease_token=NULL,
                 abort_lease_until=NULL, updated_at=now()
           where id=$1 and state='cancelled'
        `, [session.id]);
      } catch (error) {
        console.warn('[storage] multipart abort will be retried:', error instanceof Error ? error.message : 'unknown');
      }
    }
    res.json({ ok: true, uploadId: session.id, state: 'cancelled' });
  }));

  r.get('/storage/files/:id/download', wrap(async (req, res) => {
    const fileId = v.id(req.params.id, 'file id');
    const file = await one(`
      select f.id, f.owner_id, f.storage_key, f.storage_provider,
             coalesce(fr.display_name, f.original_name) as original_name,
             f.mime_type, f.status, f.deleted_at
        from public.files f
        left join lateral (
          select r.display_name from public.file_references r
           where r.file_id=f.id and r.user_id=$2
           order by r.id desc limit 1
        ) fr on true
       where f.id=$1
         and f.deleted_at is null
         and f.status='ready'
    `, [fileId, req.user.id]);
    if (!file) notFound('File');

    const authorized = await one(`
      select 1
        from public.storage_account_deletion d
       where d.user_id=$2 and d.state='inactive'
         and (
           exists (
             select 1 from public.files f
              where f.id=$1 and f.owner_id=$2
           )
           or exists (
             select 1 from public.user_resources ur
              where ur.file_id=$1 and ur.user_id=$2
           )
           or exists (
             select 1 from public.notes n
             join public.note_collections c on c.id=n.collection_id
              where n.file_id=$1 and c.user_id=$2
           )
           or exists (
             select 1 from public.messages m
             join public.conversations c on c.id=m.conversation_id
              where m.file_id=$1 and not m.is_removed
                and $2 in (c.user_low_id,c.user_high_id)
                and not exists (
                  select 1 from public.blocks b
                   where (b.blocker_id=$2 and b.blocked_id=case when c.user_low_id=$2 then c.user_high_id else c.user_low_id end)
                      or (b.blocked_id=$2 and b.blocker_id=case when c.user_low_id=$2 then c.user_high_id else c.user_low_id end)
                )
           )
           or exists (
             select 1 from public.questions q
              where q.attachment_file_id=$1 and not q.is_removed
           )
         )
    `, [fileId, req.user.id]);
    if (!authorized) throw new HttpError(403, 'Forbidden');

    const deliveryUrl = await createFileDeliveryUrl(file, req.user.id, _deps.storage);
    if (!deliveryUrl) throw new HttpError(503, 'Private file delivery is not configured');
    const expiresAt = new Date(Date.now() + config.limits.signedUrlSeconds * 1000);
    res.json({ url: deliveryUrl, name: file.original_name, mime: file.mime_type, expiresAt });
  }));

  r.delete('/storage/files/:id', multipartLimit, wrap(async (req, res) => {
    const fileId = v.id(req.params.id, 'file id');
    const deletion = await requestOwnedStorageFileDeletion(fileId, req.user.id);
    res.status(deletion.state === 'completed' ? 200 : 202).json({
      ok: true,
      fileId,
      state: deletion.state,
      idempotent: deletion.idempotent,
    });
  }));

  r.delete('/storage/uploads/:id', multipartLimit, wrap(async (req, res) => {
    const session = await ownedSession(v.uuid(req.params.id, 'upload id'), req.user.id);
    let abortSucceeded = false;
    if (session.provider_upload_id) {
      try {
        await getStorageAdapter(session.provider).abortMultipartUpload({
          sessionId: session.id,
          objectKey: session.object_key,
          providerUploadId: session.provider_upload_id,
        });
        abortSucceeded = true;
      } catch (error) {
        console.warn('[storage] multipart abort will be retried:', error instanceof Error ? error.message : 'unknown');
      }
    }
    const cancellation = await one(
      'select public.cancel_storage_upload_session($1,$2,$3) as canceled',
      [session.id, req.user.id, 'cancelled'],
    );
    if (!cancellation?.canceled && !['cancelled', 'expired'].includes(session.state)) {
      bad('This upload can no longer be cancelled', 409);
    }
    if (abortSucceeded) {
      await query(`
        update public.storage_upload_sessions
           set abort_completed_at=now(), abort_lease_owner=NULL, abort_lease_token=NULL,
               abort_lease_until=NULL, updated_at=now()
         where id=$1 and state='cancelled'
           and abort_completed_at is null
      `, [session.id]);
    }
    res.status(204).end();
  }));

  return r;
}
