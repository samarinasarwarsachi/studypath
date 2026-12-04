import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

const bucket = process.env.STORAGE_VERIFY_B2_BUCKET || '';
const expectedBucket = 'studypath-storage-test';
const prefix = process.env.STORAGE_VERIFY_B2_PREFIX || '';
const origin = process.env.STORAGE_VERIFY_B2_FRONTEND_ORIGIN || '';
const enabled = process.env.STORAGE_VERIFY_LIVE_B2 === 'true'
  && !!process.env.B2_APPLICATION_KEY_ID
  && !!process.env.B2_APPLICATION_KEY
  && !!bucket
  && bucket === expectedBucket
  && process.env.B2_BUCKET === bucket
  && process.env.STORAGE_VERIFY_B2_CONFIRM_BUCKET === bucket
  && /^studypath-storage-verification\/[a-zA-Z0-9/_-]*$/.test(prefix)
  && !prefix.includes('..')
  && !!origin;

test('Backblaze B2 multipart, CORS ETag, range download, abort and delete', {
  skip: enabled ? false : 'requires explicit opt-in, dedicated confirmed B2 test bucket/prefix, credentials and frontend origin',
}, async () => {
  const { config } = await import('../../src/config.js');
  const { BackblazeB2StorageAdapter } = await import('../../src/storage/adapters/BackblazeB2StorageAdapter.js');
  const adapter = new BackblazeB2StorageAdapter({
    bucketName: bucket,
    endpoint: config.b2.endpoint,
    applicationKeyId: config.b2.applicationKeyId,
    applicationKey: config.b2.applicationKey,
    region: config.b2.region,
    maxFileBytes: config.limits.maxFileBytes,
  });
  const runId = randomUUID();
  const objectKey = `${prefix.replace(/\/+$/, '')}/${runId}/multipart.bin`;
  const abortObjectKey = `${prefix.replace(/\/+$/, '')}/${runId}/abort.bin`;
  const content = Buffer.alloc(5 * 1024 * 1024 + 97, 0x5a);
  const firstPart = content.subarray(0, 5 * 1024 * 1024);
  const lastPart = content.subarray(5 * 1024 * 1024);
  let uploadId: string | undefined;
  let abortUploadId: string | undefined;
  let objectCreated = false;

  try {
    const created = await adapter.createMultipartUpload({
      metadata: {
        ownerId: runId,
        objectKey,
        originalName: 'multipart.bin',
        mimeType: 'application/octet-stream',
        sizeBytes: content.length,
      },
      expiresAt: new Date(Date.now() + 15 * 60 * 1000),
    });
    uploadId = created.providerUploadId;
    const firstUrl = await adapter.createPartUploadUrl({
      sessionId: runId,
      objectKey,
      providerUploadId: uploadId,
      partNumber: 1,
      expiresInSeconds: 900,
    });

    const preflight = await fetch(firstUrl.url, {
      method: 'OPTIONS',
      headers: {
        Origin: origin,
        'Access-Control-Request-Method': 'PUT',
        'Access-Control-Request-Headers': 'content-type',
      },
    });
    assert.ok(preflight.ok, `B2 CORS preflight returned HTTP ${preflight.status}`);
    assert.match(preflight.headers.get('access-control-allow-origin') || '', new RegExp(`^${origin.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`));
    const allowedMethods = preflight.headers.get('access-control-allow-methods');
    if (allowedMethods) {
      assert.match(allowedMethods, /(?:^|,\s*)put(?:\s*,|$)/i);
    }
    const allowedHeaders = preflight.headers.get('access-control-allow-headers');
    if (allowedHeaders) {
      assert.match(allowedHeaders, /(?:^|,\s*)content-type(?:\s*,|$)/i);
    }

    const uploadBuffer = async (partNumber: number, bytes: Buffer) => {
      const signed = await adapter.createPartUploadUrl({
        sessionId: runId,
        objectKey,
        providerUploadId: uploadId!,
        partNumber,
        expiresInSeconds: 900,
      });
      const response = await fetch(signed.url, {
        method: 'PUT',
        headers: {
          Origin: origin,
          'Content-Type': 'application/octet-stream',
        },
        body: Uint8Array.from(bytes),
      });
      assert.equal(response.status, 200);
      assert.match(response.headers.get('access-control-expose-headers') || '', /(?:^|,\s*)etag(?:\s*,|$)/i);
      const etag = response.headers.get('etag');
      assert.ok(etag, `B2 did not return ETag for part ${partNumber}`);
      return { partNumber, sizeBytes: bytes.length, etag };
    };

    const parts = [await uploadBuffer(1, firstPart), await uploadBuffer(2, lastPart)];
    const listed = await adapter.listMultipartParts({ objectKey, providerUploadId: uploadId });
    assert.deepEqual(listed.map(part => [part.partNumber, part.sizeBytes]), parts.map(part => [part.partNumber, part.sizeBytes]));
    assert.deepEqual(listed.map(part => part.etag.replaceAll('"', '')), parts.map(part => part.etag.replaceAll('"', '')));

    await adapter.completeMultipartUpload({
      sessionId: runId,
      objectKey,
      providerUploadId: uploadId,
      parts,
      metadata: {
        ownerId: runId,
        objectKey,
        originalName: 'multipart.bin',
        mimeType: 'application/octet-stream',
        sizeBytes: content.length,
      },
    });
    uploadId = undefined;
    objectCreated = true;
    const metadata = await adapter.getObjectMetadata(objectKey);
    assert.equal(metadata?.sizeBytes, content.length);

    const download = await adapter.createDownloadUrl({
      objectKey,
      expiresInSeconds: 300,
      fileName: 'multipart.bin',
      contentType: 'application/octet-stream',
    });
    const fullResponse = await fetch(download.url);
    assert.equal(fullResponse.status, 200);
    assert.deepEqual(Buffer.from(await fullResponse.arrayBuffer()), content);
    const rangeResponse = await fetch(download.url, { headers: { Range: 'bytes=0-31' } });
    assert.equal(rangeResponse.status, 206);
    assert.equal((await rangeResponse.arrayBuffer()).byteLength, 32);

    const abort = await adapter.createMultipartUpload({
      metadata: {
        ownerId: runId,
        objectKey: abortObjectKey,
        originalName: 'abort.bin',
        mimeType: 'application/octet-stream',
        sizeBytes: firstPart.length,
      },
      expiresAt: new Date(Date.now() + 15 * 60 * 1000),
    });
    abortUploadId = abort.providerUploadId;
    await adapter.abortMultipartUpload({
      sessionId: runId,
      objectKey: abortObjectKey,
      providerUploadId: abortUploadId,
    });
    abortUploadId = undefined;

    const deleted = await adapter.deleteObjects({ objectKeys: [objectKey] });
    assert.deepEqual(deleted.deletedObjectKeys, [objectKey]);
    objectCreated = false;
    assert.equal(await adapter.getObjectMetadata(objectKey), null);
  } finally {
    if (uploadId) {
      try {
        await adapter.abortMultipartUpload({ sessionId: runId, objectKey, providerUploadId: uploadId });
      } catch (error) {
        console.warn(JSON.stringify({ event: 'storage.live-test-abort-cleanup-failed', error: error instanceof Error ? error.name : 'unknown' }));
      }
    }
    if (abortUploadId) {
      try {
        await adapter.abortMultipartUpload({ sessionId: runId, objectKey: abortObjectKey, providerUploadId: abortUploadId });
      } catch (error) {
        console.warn(JSON.stringify({ event: 'storage.live-test-abort-cleanup-failed', error: error instanceof Error ? error.name : 'unknown' }));
      }
    }
    if (objectCreated) {
      try {
        await adapter.deleteObjects({ objectKeys: [objectKey] });
      } catch (error) {
        console.warn(JSON.stringify({ event: 'storage.live-test-object-cleanup-failed', error: error instanceof Error ? error.name : 'unknown' }));
      }
    }
  }
});
