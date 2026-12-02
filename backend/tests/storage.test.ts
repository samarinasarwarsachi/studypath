import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DEFAULT_MAX_FILE_BYTES,
  StorageProviderError,
  canTransitionUploadState,
  transitionUploadSession,
  validateMultipartPart,
  validateUploadMetadata,
  type UploadSession,
  type UploadMetadata,
  type ObjectMetadata,
  type StorageProvider,
  type MultipartPart,
  type DownloadUrl,
  type CreateMultipartUploadResult,
  type UploadCompletionResult,
  type DeleteObjectsResult,
  type SingleUploadResult,
  type PartUploadUrl,
  type AbortMultipartUploadInput,
} from '../src/storage/index.js';

const metadata: UploadMetadata = {
  ownerId: '11111111-1111-4111-8111-111111111111',
  objectKey: '11111111-1111-4111-8111-111111111111/example.pdf',
  originalName: 'example.pdf',
  mimeType: 'application/pdf',
  sizeBytes: 1024,
  sha256: 'a'.repeat(64),
};

const session: UploadSession = {
  id: 'upload-session-1',
  state: 'initiated',
  metadata,
  providerUploadId: 'provider-upload-1',
  parts: [],
  expiresAt: new Date('2030-01-01T00:00:00.000Z'),
  createdAt: new Date('2026-01-01T00:00:00.000Z'),
  updatedAt: new Date('2026-01-01T00:00:00.000Z'),
};

test('valid upload metadata is accepted and the existing 20 MB limit remains the default', () => {
  assert.doesNotThrow(() => validateUploadMetadata(metadata));
  assert.equal(DEFAULT_MAX_FILE_BYTES, 20 * 1024 * 1024);
});

test('invalid file size is rejected', () => {
  assert.throws(
    () => validateUploadMetadata({ ...metadata, sizeBytes: 0 }),
    (error: unknown) =>
      error instanceof StorageProviderError &&
      error.code === 'INVALID_UPLOAD_METADATA',
  );
  assert.throws(
    () => validateUploadMetadata({ ...metadata, sizeBytes: DEFAULT_MAX_FILE_BYTES + 1 }),
    /exceeds/,
  );
});

test('multipart part validation accepts valid parts and rejects invalid parts', () => {
  assert.doesNotThrow(() => validateMultipartPart({ partNumber: 1, sizeBytes: 512 }));
  assert.throws(
    () => validateMultipartPart({ partNumber: 0, sizeBytes: 512 }),
    (error: unknown) =>
      error instanceof StorageProviderError &&
      error.code === 'INVALID_MULTIPART_PART',
  );
  assert.throws(
    () => validateMultipartPart({ partNumber: 1, sizeBytes: 0 }),
    /size/,
  );
});

test('multipart completion behavior returns the completed object metadata', async () => {
  const provider = createFakeProvider();
  const parts: MultipartPart[] = [
    { partNumber: 1, sizeBytes: 512, etag: 'etag-1' },
    { partNumber: 2, sizeBytes: 512, etag: 'etag-2' },
  ];

  const result = await provider.completeMultipartUpload({
    sessionId: session.id,
    objectKey: metadata.objectKey,
    providerUploadId: 'provider-upload-1',
    parts,
    metadata,
  });

  assert.equal(result.object.objectKey, metadata.objectKey);
  assert.equal(result.object.sizeBytes, metadata.sizeBytes);
});

test('multipart abort behavior completes successfully and provider abort failure propagates', async () => {
  const provider = createFakeProvider();
  await assert.doesNotReject(() => provider.abortMultipartUpload({
    sessionId: session.id,
    objectKey: metadata.objectKey,
    providerUploadId: 'provider-upload-1',
  }));

  provider.failAbort = true;
  await assert.rejects(
    () => provider.abortMultipartUpload({
      sessionId: session.id,
      objectKey: metadata.objectKey,
      providerUploadId: 'provider-upload-1',
    }),
    (error: unknown) =>
      error instanceof StorageProviderError &&
      error.code === 'ABORT_FAILED',
  );
});

test('object not found is reported without masking the provider API', async () => {
  const provider = createFakeProvider();
  assert.equal(await provider.getObjectMetadata('missing.pdf'), null);
});

test('storage provider failures are propagated', async () => {
  const provider = createFakeProvider();
  provider.failUpload = true;
  await assert.rejects(
    () => provider.upload({
      metadata,
      content: new Uint8Array([1, 2, 3]),
      contentType: metadata.mimeType,
    }),
    (error: unknown) =>
      error instanceof StorageProviderError &&
      error.code === 'PROVIDER_FAILURE',
  );
});

test('deletion failures propagate failed object keys', async () => {
  const provider = createFakeProvider();
  provider.failDeleteKeys = [metadata.objectKey];
  await assert.rejects(
    () => provider.deleteObjects({ objectKeys: [metadata.objectKey] }),
    (error: unknown) =>
      error instanceof StorageProviderError &&
      error.code === 'DELETION_FAILED' &&
      error.failedObjectKeys?.includes(metadata.objectKey),
  );
});

test('invalid upload state transition is rejected', () => {
  assert.equal(canTransitionUploadState('completed', 'failed'), false);
  assert.throws(
    () => transitionUploadSession(
      { ...session, state: 'completed' },
      'failed',
    ),
    (error: unknown) =>
      error instanceof StorageProviderError &&
      error.code === 'INVALID_UPLOAD_STATE',
  );
});

test('successful upload lifecycle reaches completed', () => {
  let current = session;
  current = transitionUploadSession(current, 'uploading', new Date('2026-01-01T00:01:00.000Z'));
  current = transitionUploadSession(current, 'verifying', new Date('2026-01-01T00:02:00.000Z'));
  current = transitionUploadSession(current, 'completed', new Date('2026-01-01T00:03:00.000Z'));

  assert.equal(current.state, 'completed');
  assert.equal(current.updatedAt.toISOString(), '2026-01-01T00:03:00.000Z');
});

class FakeStorageProvider implements StorageProvider {
  failUpload = false;
  failDeleteKeys: string[] = [];
  failAbort = false;
  private objects = new Map<string, ObjectMetadata>();

  async upload(input: { metadata: UploadMetadata; content: Uint8Array; contentType: string }): Promise<SingleUploadResult> {
    if (this.failUpload) {
      throw new StorageProviderError('PROVIDER_FAILURE', 'Simulated storage provider failure');
    }
    const object: ObjectMetadata = {
      objectKey: input.metadata.objectKey,
      sizeBytes: input.metadata.sizeBytes,
      mimeType: input.contentType,
      sha256: input.metadata.sha256,
    };
    this.objects.set(object.objectKey, object);
    return { object };
  }

  async createDownloadUrl(input: { objectKey: string; expiresInSeconds: number }): Promise<DownloadUrl> {
    if (!this.objects.has(input.objectKey)) {
      throw new StorageProviderError('OBJECT_NOT_FOUND', 'Object not found');
    }
    return {
      url: `https://storage.test/${input.objectKey}`,
      expiresAt: new Date(Date.now() + input.expiresInSeconds * 1000),
    };
  }

  async getObjectMetadata(objectKey: string): Promise<ObjectMetadata | null> {
    return this.objects.get(objectKey) ?? null;
  }

  async deleteObjects(input: { objectKeys: string[] }): Promise<DeleteObjectsResult> {
    const failed = input.objectKeys.filter(key => this.failDeleteKeys.includes(key));
    if (failed.length) {
      throw new StorageProviderError('DELETION_FAILED', 'Simulated deletion failure', failed);
    }
    input.objectKeys.forEach(key => this.objects.delete(key));
    return { deletedObjectKeys: input.objectKeys };
  }

  async createMultipartUpload(input: { metadata: UploadMetadata; expiresAt: Date }): Promise<CreateMultipartUploadResult> {
    return {
      sessionId: 'upload-session-1',
      providerUploadId: 'provider-upload-1',
      objectKey: input.metadata.objectKey,
      expiresAt: input.expiresAt,
    };
  }

  async createPartUploadUrl(input: { sessionId: string; objectKey: string; providerUploadId: string; partNumber: number; expiresInSeconds: number }): Promise<PartUploadUrl> {
    validateMultipartPart({ partNumber: input.partNumber, sizeBytes: 512 });
    return {
      url: `https://storage.test/${input.objectKey}/parts/${input.partNumber}`,
      partNumber: input.partNumber,
      expiresAt: new Date(Date.now() + input.expiresInSeconds * 1000),
    };
  }

  async completeMultipartUpload(input: {
    sessionId: string;
    objectKey: string;
    providerUploadId: string;
    parts: MultipartPart[];
    metadata: UploadMetadata;
  }): Promise<UploadCompletionResult> {
    input.parts.forEach(validateMultipartPart);
    const uploadedBytes = input.parts.reduce((total, part) => total + part.sizeBytes, 0);
    if (uploadedBytes !== input.metadata.sizeBytes) {
      throw new StorageProviderError('COMPLETION_FAILED', 'Multipart parts do not match the declared upload size');
    }
    const object: ObjectMetadata = {
      objectKey: input.objectKey,
      sizeBytes: input.metadata.sizeBytes,
      mimeType: input.metadata.mimeType,
      sha256: input.metadata.sha256,
      etag: 'multipart-etag',
    };
    this.objects.set(object.objectKey, object);
    return { object, completedAt: new Date() };
  }

  async abortMultipartUpload(_input: AbortMultipartUploadInput): Promise<void> {
    if (this.failAbort) {
      throw new StorageProviderError('ABORT_FAILED', 'Simulated multipart abort failure');
    }
  }
}

function createFakeProvider(): FakeStorageProvider {
  return new FakeStorageProvider();
}
