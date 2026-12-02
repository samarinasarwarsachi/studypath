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
  type SingleUploadInput,
  SupabaseStorageAdapter,
  type SupabaseStorageClientLike,
  type SupabaseStorageBucketLike,
  type SupabaseStorageError,
} from '../src/storage/index.js';
import { createStorageService } from '../src/services/storage.js';
import { saveUpload } from '../src/services/files.js';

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

test('Supabase adapter performs successful upload and upload failures propagate', async () => {
  const runtime = createSupabaseFake();
  const adapter = new SupabaseStorageAdapter({
    client: runtime.client,
    bucketName: 'studypath-files',
  });

  const uploaded = await adapter.upload({
    metadata: { ...metadata, sizeBytes: 1024 },
    content: new Uint8Array(1024),
    contentType: metadata.mimeType,
  });
  assert.equal(uploaded.object.objectKey, metadata.objectKey);
  assert.equal(runtime.objects.has(metadata.objectKey), true);

  runtime.failUpload = true;
  await assert.rejects(
    () => adapter.upload({
      metadata: { ...metadata, objectKey: 'failed.pdf', sizeBytes: 1 },
      content: new Uint8Array([1]),
      contentType: metadata.mimeType,
    }),
    (error: unknown) =>
      error instanceof StorageProviderError &&
      error.code === 'PROVIDER_FAILURE' &&
      /Storage upload failed/.test(error.message),
  );
});

test('Supabase adapter rejects content size mismatches before upload', async () => {
  const runtime = createSupabaseFake();
  const adapter = new SupabaseStorageAdapter({
    client: runtime.client,
    bucketName: 'studypath-files',
  });

  await assert.rejects(
    () => adapter.upload({
      metadata: { ...metadata, sizeBytes: 10 },
      content: new Uint8Array(9),
      contentType: metadata.mimeType,
    }),
    (error: unknown) =>
      error instanceof StorageProviderError &&
      error.code === 'INVALID_UPLOAD_METADATA' &&
      /does not match/.test(error.message),
  );
  assert.equal(runtime.objects.has(metadata.objectKey), false);
  assert.equal(runtime.uploadCalls, 0);
});

test('Supabase ensureBucket returns for existing bucket and creates only confirmed missing buckets', async () => {
  const existing = createSupabaseFake();
  const existingAdapter = new SupabaseStorageAdapter({
    client: existing.client,
    bucketName: 'studypath-files',
    maxFileBytes: DEFAULT_MAX_FILE_BYTES,
  });
  await existingAdapter.ensureBucket();
  assert.equal(existing.createBucketCalls, 0);

  const missing = createSupabaseFake();
  missing.getBucketError = { message: 'Bucket not found', statusCode: 404 };
  const missingAdapter = new SupabaseStorageAdapter({
    client: missing.client,
    bucketName: 'studypath-files',
    maxFileBytes: DEFAULT_MAX_FILE_BYTES,
  });
  await missingAdapter.ensureBucket();
  assert.equal(missing.createBucketCalls, 1);
  assert.equal(missing.createdBucketOptions?.public, false);
  assert.equal(missing.createdBucketOptions?.fileSizeLimit, DEFAULT_MAX_FILE_BYTES);
});

test('Supabase ensureBucket throws provider failure for permission and unexpected getBucket errors', async () => {
  for (const getBucketError of [
    { message: 'Permission denied', statusCode: 403 },
    { message: 'Network failure', statusCode: 500 },
  ]) {
    const runtime = createSupabaseFake();
    runtime.getBucketError = getBucketError;
    const adapter = new SupabaseStorageAdapter({
      client: runtime.client,
      bucketName: 'studypath-files',
    });
    await assert.rejects(
      () => adapter.ensureBucket(),
      (error: unknown) =>
        error instanceof StorageProviderError &&
        error.code === 'PROVIDER_FAILURE',
    );
    assert.equal(runtime.createBucketCalls, 0);
  }
});

test('Supabase adapter creates signed download URLs', async () => {
  const runtime = createSupabaseFake();
  const adapter = new SupabaseStorageAdapter({
    client: runtime.client,
    bucketName: 'studypath-files',
  });
  runtime.objects.set(metadata.objectKey, { size: 1024 });

  const download = await adapter.createDownloadUrl({
    objectKey: metadata.objectKey,
    expiresInSeconds: 3600,
  });
  assert.match(download.url, /signature=signed/);
  const remaining = download.expiresAt.getTime() - Date.now();
  assert.ok(remaining >= 3599000 && remaining <= 3600000);
});

test('Supabase adapter reports missing object metadata', async () => {
  const runtime = createSupabaseFake();
  const adapter = new SupabaseStorageAdapter({
    client: runtime.client,
    bucketName: 'studypath-files',
  });
  runtime.notFoundKeys.add('missing.pdf');

  assert.equal(await adapter.getObjectMetadata('missing.pdf'), null);
});

test('Supabase adapter rejects missing or invalid object size metadata', async () => {
  const runtime = createSupabaseFake();
  const adapter = new SupabaseStorageAdapter({
    client: runtime.client,
    bucketName: 'studypath-files',
  });
  runtime.objects.set(metadata.objectKey, { size: undefined as unknown as number });

  await assert.rejects(
    () => adapter.getObjectMetadata(metadata.objectKey),
    (error: unknown) =>
      error instanceof StorageProviderError &&
      error.code === 'PROVIDER_FAILURE' &&
      /no valid size/.test(error.message),
  );

  runtime.objects.set(metadata.objectKey, { size: 0 });
  await assert.rejects(
    () => adapter.getObjectMetadata(metadata.objectKey),
    (error: unknown) =>
      error instanceof StorageProviderError &&
      error.code === 'PROVIDER_FAILURE' &&
      /no valid size/.test(error.message),
  );
});

test('Supabase adapter performs deletion and propagates deletion failure', async () => {
  const runtime = createSupabaseFake();
  const adapter = new SupabaseStorageAdapter({
    client: runtime.client,
    bucketName: 'studypath-files',
  });
  runtime.objects.set(metadata.objectKey, { size: 1024 });

  const deleted = await adapter.deleteObjects({ objectKeys: [metadata.objectKey] });
  assert.deepEqual(deleted.deletedObjectKeys, [metadata.objectKey]);
  assert.equal(runtime.objects.has(metadata.objectKey), false);

  runtime.failDeleteKeys.add(metadata.objectKey);
  await assert.rejects(
    () => adapter.deleteObjects({ objectKeys: [metadata.objectKey] }),
    (error: unknown) =>
      error instanceof StorageProviderError &&
      error.code === 'DELETION_FAILED' &&
      error.failedObjectKeys?.includes(metadata.objectKey),
  );
});

test('Supabase adapter reports actual deleted keys and partial deletion failures', async () => {
  const runtime = createSupabaseFake();
  const adapter = new SupabaseStorageAdapter({
    client: runtime.client,
    bucketName: 'studypath-files',
  });
  const firstKey = 'first.pdf';
  const secondKey = 'second.pdf';
  runtime.objects.set(firstKey, { size: 10 });
  runtime.objects.set(secondKey, { size: 10 });
  runtime.partialDeleteKeys = [firstKey];

  await assert.rejects(
    () => adapter.deleteObjects({ objectKeys: [firstKey, secondKey] }),
    (error: unknown) =>
      error instanceof StorageProviderError &&
      error.code === 'DELETION_FAILED' &&
      error.failedObjectKeys?.includes(secondKey),
  );
});

test('Supabase adapter explicitly rejects multipart operations', async () => {
  const runtime = createSupabaseFake();
  const adapter = new SupabaseStorageAdapter({
    client: runtime.client,
    bucketName: 'studypath-files',
  });
  const expiresAt = new Date('2030-01-01T00:00:00.000Z');

  await assert.rejects(
    () => adapter.createMultipartUpload({ metadata, expiresAt }),
    (error: unknown) =>
      error instanceof StorageProviderError &&
      error.code === 'UNSUPPORTED_OPERATION',
  );
  await assert.rejects(
    () => adapter.createPartUploadUrl({
      sessionId: session.id,
      objectKey: metadata.objectKey,
      providerUploadId: 'provider-upload-1',
      partNumber: 1,
      expiresInSeconds: 3600,
    }),
    (error: unknown) =>
      error instanceof StorageProviderError &&
      error.code === 'UNSUPPORTED_OPERATION',
  );
  await assert.rejects(
    () => adapter.completeMultipartUpload({
      sessionId: session.id,
      objectKey: metadata.objectKey,
      providerUploadId: 'provider-upload-1',
      parts: [{ partNumber: 1, sizeBytes: 1024 }],
      metadata,
    }),
    (error: unknown) =>
      error instanceof StorageProviderError &&
      error.code === 'UNSUPPORTED_OPERATION',
  );
  await assert.rejects(
    () => adapter.abortMultipartUpload({
      sessionId: session.id,
      objectKey: metadata.objectKey,
      providerUploadId: 'provider-upload-1',
    }),
    (error: unknown) =>
      error instanceof StorageProviderError &&
      error.code === 'UNSUPPORTED_OPERATION',
  );
});

test('existing storageService caller signatures remain backward compatible', async () => {
  const runtime = createSupabaseFake();
  const adapter = new SupabaseStorageAdapter({
    client: runtime.client,
    bucketName: 'studypath-files',
  });
  const service = createStorageService(adapter);
  const key = `${metadata.ownerId}/backward.pdf`;

  await service.ensureBucket();
  await service.upload(key, new Uint8Array([37, 80, 68, 70]), 'application/pdf');
  assert.equal(runtime.objects.has(key), true);

  runtime.objects.set(key, { size: 4 });
  assert.equal(
    await service.signedUrl(key, 60),
    `https://storage.test/${key}?signature=signed`,
  );

  const urls = await service.signedUrls([key], 60);
  assert.equal(urls.get(key), `https://storage.test/${key}?signature=signed`);

  await service.remove([key]);
  assert.equal(runtime.objects.has(key), false);
});

test('existing storageService extracts owner ID from the first object-key segment', async () => {
  const runtime = createSupabaseFake();
  const adapter = new CapturingSupabaseStorageAdapter({
    client: runtime.client,
    bucketName: 'studypath-files',
  });
  const service = createStorageService(adapter);
  const ownerId = '11111111-1111-4111-8111-111111111111';

  await service.upload(`${ownerId}/owner-check.pdf`, new Uint8Array([1]), 'application/pdf');

  assert.equal(adapter.uploadInputs.length, 1);
  assert.equal(adapter.uploadInputs[0].metadata.ownerId, ownerId);
  assert.equal(adapter.uploadInputs[0].metadata.objectKey, `${ownerId}/owner-check.pdf`);
});

test('saveUpload preserves the existing userId/randomUUID/extension key format', async () => {
  const uploadedKeys: string[] = [];
  const db = {
    async one(_sql: string, params: unknown[]) {
      return {
        id: 42,
        storage_key: params[2],
        original_name: params[1],
        mime_type: params[3],
        size_bytes: params[4],
      };
    },
    async query() {
      return { rowCount: 0 };
    },
  };
  const storage = {
    async upload(key: string) {
      uploadedKeys.push(key);
    },
    async remove() {},
  };
  const userId = '11111111-1111-4111-8111-111111111111';

  const row = await saveUpload({
    db,
    storage,
    userId,
    file: {
      originalname: 'report.pdf',
      buffer: Buffer.from('%PDF-1.4 test'),
      size: 12,
    },
  });

  assert.equal(uploadedKeys.length, 1);
  assert.match(
    uploadedKeys[0],
    new RegExp(`^${userId}/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\\.pdf$`, 'i'),
  );
  assert.equal(row.storage_key, uploadedKeys[0]);
});

test('storageService signedUrl returns null when the adapter fails', async () => {
  const runtime = createSupabaseFake();
  runtime.failSignedUrl = true;
  const adapter = new SupabaseStorageAdapter({
    client: runtime.client,
    bucketName: 'studypath-files',
  });
  const service = createStorageService(adapter);

  assert.equal(await service.signedUrl('missing/file.pdf', 60), null);
});

test('storageService signedUrls returns an empty Map when the adapter fails', async () => {
  const runtime = createSupabaseFake();
  runtime.failSignedUrls = true;
  const adapter = new SupabaseStorageAdapter({
    client: runtime.client,
    bucketName: 'studypath-files',
  });
  const service = createStorageService(adapter);

  const urls = await service.signedUrls(['one/file.pdf', 'two/file.pdf'], 60);
  assert.ok(urls instanceof Map);
  assert.equal(urls.size, 0);
});

test('storageService remove([]) does not call the provider', async () => {
  const runtime = createSupabaseFake();
  const adapter = new SupabaseStorageAdapter({
    client: runtime.client,
    bucketName: 'studypath-files',
  });
  const service = createStorageService(adapter);

  await service.remove([]);
  assert.equal(runtime.removeCalls, 0);
});

class CapturingSupabaseStorageAdapter extends SupabaseStorageAdapter {
  readonly uploadInputs: SingleUploadInput[] = [];

  override async upload(input: SingleUploadInput) {
    this.uploadInputs.push(input);
    return super.upload(input);
  }
}

function createSupabaseFake(): {
  client: SupabaseStorageClientLike;
  objects: Map<string, { size: number | undefined; content_type?: string }>;
  notFoundKeys: Set<string>;
  failUpload: boolean;
  failSignedUrl: boolean;
  failSignedUrls: boolean;
  failDeleteKeys: Set<string>;
  partialDeleteKeys: string[];
  uploadCalls: number;
  removeCalls: number;
  getBucketError: SupabaseStorageError | null;
  createBucketCalls: number;
  createdBucketOptions: { public: boolean; fileSizeLimit: number } | null;
} {
  const objects = new Map<string, { size: number | undefined; content_type?: string }>();
  const notFoundKeys = new Set<string>();
  const failDeleteKeys = new Set<string>();
  const runtime: {
    client: SupabaseStorageClientLike;
    objects: Map<string, { size: number | undefined; content_type?: string }>;
    notFoundKeys: Set<string>;
    failUpload: boolean;
    failSignedUrl: boolean;
    failSignedUrls: boolean;
    failDeleteKeys: Set<string>;
    partialDeleteKeys: string[];
    uploadCalls: number;
    removeCalls: number;
    getBucketError: SupabaseStorageError | null;
    createBucketCalls: number;
    createdBucketOptions: { public: boolean; fileSizeLimit: number } | null;
  } = {
    client: null as unknown as SupabaseStorageClientLike,
    objects,
    notFoundKeys,
    failDeleteKeys,
    failUpload: false,
    failSignedUrl: false,
    failSignedUrls: false,
    partialDeleteKeys: [],
    uploadCalls: 0,
    removeCalls: 0,
    getBucketError: null,
    createBucketCalls: 0,
    createdBucketOptions: null,
  };
  const bucket: SupabaseStorageBucketLike = {
    async upload(objectKey, _content, _options) {
      runtime.uploadCalls += 1;
      if (runtime.failUpload) {
        return { error: { message: 'Simulated upload failure', statusCode: 500 } };
      }
      objects.set(objectKey, { size: _content.byteLength, content_type: _options.contentType });
      return { data: { path: objectKey }, error: null };
    },
    async createSignedUrl(objectKey) {
      if (runtime.failSignedUrl) {
        return { data: null, error: { message: 'Signed URL failure', statusCode: 500 } };
      }
      if (!objects.has(objectKey) && !notFoundKeys.has(objectKey)) {
        return { data: null, error: { message: 'Object not found', statusCode: 404 } };
      }
      return {
        data: { signedUrl: `https://storage.test/${objectKey}?signature=signed` },
        error: null,
      };
    },
    async createSignedUrls(objectKeys) {
      if (runtime.failSignedUrls) {
        return { data: null, error: { message: 'Batch signed URL failure', statusCode: 500 } };
      }
      return {
        data: objectKeys
          .filter(key => objects.has(key))
          .map(key => ({
            path: key,
            signedUrl: `https://storage.test/${key}?signature=signed`,
          })),
        error: null,
      };
    },
    async remove(objectKeys) {
      runtime.removeCalls += 1;
      const failed = objectKeys.filter(key => failDeleteKeys.has(key));
      if (failed.length) {
        return { data: [], error: { message: 'Simulated deletion failure', statusCode: 500 } };
      }
      if (runtime.partialDeleteKeys.length) {
        const deletedKeys = objectKeys.filter(key => runtime.partialDeleteKeys.includes(key));
        deletedKeys.forEach(key => objects.delete(key));
        return { data: deletedKeys.map(name => ({ name })), error: null };
      }
      objectKeys.forEach(key => objects.delete(key));
      return { data: objectKeys.map(name => ({ name })), error: null };
    },
    async info(objectKey) {
      if (notFoundKeys.has(objectKey) || !objects.has(objectKey)) {
        return { data: null, error: { message: 'Object not found', statusCode: 404 } };
      }
      const object = objects.get(objectKey)!;
      return {
        data: {
          size: object.size,
          content_type: object.content_type,
          etag: 'etag-1',
          last_modified: '2026-01-01T00:00:00.000Z',
        },
        error: null,
      };
    },
  };
  const client: SupabaseStorageClientLike = {
    storage: {
      from() {
        return bucket;
      },
      async getBucket() {
        if (runtime.getBucketError) {
          return { data: null, error: runtime.getBucketError };
        }
        return { data: {}, error: null };
      },
      async createBucket(_bucketName, options) {
        runtime.createBucketCalls += 1;
        runtime.createdBucketOptions = options;
        return { data: {}, error: null };
      },
    },
  };
  runtime.client = client;
  return runtime;
}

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
