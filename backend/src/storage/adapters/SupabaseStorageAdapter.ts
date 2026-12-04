import type { StorageProvider } from '../interfaces/StorageProvider.js';
import { StorageProviderError } from '../errors.js';
import { validateUploadMetadata } from '../validation.js';
import type {
  AbortMultipartUploadInput,
  CompleteMultipartUploadInput,
  CreateMultipartUploadInput,
  CreateMultipartUploadResult,
  DeleteObjectsInput,
  DeleteObjectsResult,
  DownloadUrl,
  DownloadUrlInput,
  ObjectMetadata,
  StoredMultipartPart,
  ListMultipartPartsInput,
  PartUploadUrl,
  PartUploadUrlInput,
  SingleUploadInput,
  SingleUploadResult,
  UploadCompletionResult,
} from '../types/storage.types.js';

export interface SupabaseStorageError {
  message?: string;
  statusCode?: number | string;
  status?: number;
  name?: string;
}

export interface SupabaseStorageBucketLike {
  upload(
    objectKey: string,
    content: Uint8Array,
    options: { contentType: string; upsert: false },
  ): Promise<{ data?: unknown; error: SupabaseStorageError | null }>;
  createSignedUrl(
    objectKey: string,
    expiresInSeconds: number,
  ): Promise<{ data: { signedUrl: string } | null; error: SupabaseStorageError | null }>;
  createSignedUrls(
    objectKeys: string[],
    expiresInSeconds: number,
  ): Promise<{
    data: Array<{ path: string; signedUrl: string }> | null;
    error: SupabaseStorageError | null;
  }>;
  remove(objectKeys: string[]): Promise<{
    data: Array<{ name?: string }> | null;
    error: SupabaseStorageError | null;
  }>;
  info(objectKey: string): Promise<{
    data: {
      size?: number;
      content_type?: string;
      etag?: string;
      last_modified?: string;
    } | null;
    error: SupabaseStorageError | null;
  }>;
}

export interface SupabaseStorageClientLike {
  storage: {
    from(bucketName: string): SupabaseStorageBucketLike;
    getBucket(bucketName: string): Promise<{ data: unknown | null; error: SupabaseStorageError | null }>;
    createBucket(
      bucketName: string,
      options: { public: boolean; fileSizeLimit: number },
    ): Promise<{ data: unknown | null; error: SupabaseStorageError | null }>;
  };
}

export interface SupabaseStorageAdapterOptions {
  client: SupabaseStorageClientLike;
  bucketName: string;
  maxFileBytes?: number;
}

export class SupabaseStorageAdapter implements StorageProvider {
  private readonly client: SupabaseStorageClientLike;
  private readonly bucketName: string;
  private readonly maxFileBytes: number;

  constructor(options: SupabaseStorageAdapterOptions) {
    this.client = options.client;
    this.bucketName = options.bucketName;
    this.maxFileBytes = options.maxFileBytes ?? 20 * 1024 * 1024;
  }

  private bucket(): SupabaseStorageBucketLike {
    return this.client.storage.from(this.bucketName);
  }

  async ensureBucket(): Promise<void> {
    const { data, error } = await this.client.storage.getBucket(this.bucketName);
    if (data) return;

    if (!error) {
      throw new StorageProviderError(
        'PROVIDER_FAILURE',
        `Could not confirm Supabase bucket "${this.bucketName}"`,
      );
    }
    if (!this.isMissingBucketError(error)) {
      throw new StorageProviderError(
        'PROVIDER_FAILURE',
        `Could not inspect Supabase bucket "${this.bucketName}": ${error.message ?? 'Unknown storage error'}`,
      );
    }

    const createResult = await this.client.storage.createBucket(this.bucketName, {
      public: false,
      fileSizeLimit: this.maxFileBytes,
    });
    if (createResult.error && !/already exists/i.test(createResult.error.message ?? '')) {
      throw new StorageProviderError(
        'PROVIDER_FAILURE',
        `Supabase bucket setup failed: ${createResult.error.message ?? 'Unknown storage error'}`,
      );
    }
  }

  async upload(input: SingleUploadInput): Promise<SingleUploadResult> {
    validateUploadMetadata(input.metadata, this.maxFileBytes);
    if (input.content.byteLength !== input.metadata.sizeBytes) {
      throw new StorageProviderError(
        'INVALID_UPLOAD_METADATA',
        'Uploaded content size does not match metadata size',
      );
    }

    const { error } = await this.bucket().upload(
      input.metadata.objectKey,
      input.content,
      { contentType: input.contentType, upsert: false },
    );
    if (error) {
      throw new StorageProviderError(
        'PROVIDER_FAILURE',
        `Storage upload failed: ${error.message ?? 'Unknown storage error'}`,
      );
    }

    const object: ObjectMetadata = {
      objectKey: input.metadata.objectKey,
      sizeBytes: input.metadata.sizeBytes,
      mimeType: input.contentType,
      sha256: input.metadata.sha256,
    };
    return { object };
  }

  async createDownloadUrl(input: DownloadUrlInput): Promise<DownloadUrl> {
    const { data, error } = await this.bucket().createSignedUrl(
      input.objectKey,
      input.expiresInSeconds,
    );
    if (error || !data?.signedUrl) {
      throw new StorageProviderError(
        'PROVIDER_FAILURE',
        `Could not create signed download URL: ${error?.message ?? 'No signed URL returned'}`,
      );
    }
    return {
      url: data.signedUrl,
      expiresAt: new Date(Date.now() + input.expiresInSeconds * 1000),
    };
  }

  async createDownloadUrls(
    objectKeys: string[],
    expiresInSeconds: number,
  ): Promise<Map<string, DownloadUrl>> {
    if (!objectKeys.length) return new Map();

    const { data, error } = await this.bucket().createSignedUrls(
      objectKeys,
      expiresInSeconds,
    );
    if (error) {
      throw new StorageProviderError(
        'PROVIDER_FAILURE',
        `Could not create signed download URLs: ${error.message ?? 'Unknown storage error'}`,
      );
    }

    const expiresAt = new Date(Date.now() + expiresInSeconds * 1000);
    const urls = new Map<string, DownloadUrl>();
    for (const item of data ?? []) {
      if (item.signedUrl) {
        urls.set(item.path, { url: item.signedUrl, expiresAt });
      }
    }
    return urls;
  }

  async getObjectMetadata(objectKey: string): Promise<ObjectMetadata | null> {
    const { data, error } = await this.bucket().info(objectKey);
    if (!error && data) {
      if (
        !Number.isSafeInteger(data.size)
        || typeof data.size !== 'number'
        || data.size <= 0
      ) {
        throw new StorageProviderError(
          'PROVIDER_FAILURE',
          `Supabase Storage returned no valid size for object "${objectKey}"`,
        );
      }
      return {
        objectKey,
        sizeBytes: data.size,
        mimeType: data.content_type,
        etag: data.etag,
        lastModified: data.last_modified ? new Date(data.last_modified) : undefined,
      };
    }
    if (error && this.isNotFoundError(error)) return null;
    throw new StorageProviderError(
      'PROVIDER_FAILURE',
      `Could not read object metadata: ${error?.message ?? 'Unknown storage error'}`,
    );
  }

  async deleteObjects(input: DeleteObjectsInput): Promise<DeleteObjectsResult> {
    if (!input.objectKeys.length) return { deletedObjectKeys: [] };

    const { data, error } = await this.bucket().remove(input.objectKeys);
    if (error) {
      throw new StorageProviderError(
        'DELETION_FAILED',
        `Storage deletion failed: ${error.message ?? 'Unknown storage error'}`,
        [...input.objectKeys],
      );
    }

    if (!Array.isArray(data)) {
      throw new StorageProviderError(
        'DELETION_FAILED',
        'Supabase Storage returned no deletion response',
        [...input.objectKeys],
      );
    }

    const deletedKeys = data
      .map(item => item.name)
      .filter((key): key is string => typeof key === 'string');
    const requestedKeys = new Set(input.objectKeys);
    const actualDeletedKeys = [...new Set(deletedKeys)]
      .filter(key => requestedKeys.has(key));
    const failedKeys = input.objectKeys.filter(key => !actualDeletedKeys.includes(key));

    if (failedKeys.length) {
      throw new StorageProviderError(
        'DELETION_FAILED',
        'One or more Supabase Storage objects could not be deleted',
        [...new Set(failedKeys)],
      );
    }
    return { deletedObjectKeys: actualDeletedKeys };
  }

  async createMultipartUpload(_input: CreateMultipartUploadInput): Promise<CreateMultipartUploadResult> {
    throw this.unsupported('create multipart upload');
  }

  async createPartUploadUrl(_input: PartUploadUrlInput): Promise<PartUploadUrl> {
    throw this.unsupported('create a multipart part upload URL');
  }

  async completeMultipartUpload(_input: CompleteMultipartUploadInput): Promise<UploadCompletionResult> {
    throw this.unsupported('complete multipart upload');
  }

  async listMultipartParts(_input: ListMultipartPartsInput): Promise<StoredMultipartPart[]> {
    throw this.unsupported('list multipart upload parts');
  }

  async getObjectStream(_objectKey: string): Promise<AsyncIterable<Uint8Array>> {
    throw this.unsupported('stream an object');
  }

  async abortMultipartUpload(_input: AbortMultipartUploadInput): Promise<void> {
    throw this.unsupported('abort multipart upload');
  }

  private unsupported(operation: string): StorageProviderError {
    return new StorageProviderError(
      'UNSUPPORTED_OPERATION',
      `Supabase Storage does not support ${operation}`,
    );
  }

  private isNotFoundError(error: SupabaseStorageError): boolean {
    const status = typeof error.statusCode === 'number'
      ? error.statusCode
      : error.status;
    return status === 404
      || /not found/i.test(error.message ?? '')
      || /object_not_found/i.test(error.name ?? '');
  }

  private isMissingBucketError(error: SupabaseStorageError): boolean {
    const status = typeof error.statusCode === 'number'
      ? error.statusCode
      : typeof error.statusCode === 'string'
        ? Number(error.statusCode)
        : error.status;
    return status === 404
      || /not found/i.test(error.message ?? '')
      || /no such bucket/i.test(error.message ?? '')
      || /bucket.*does not exist/i.test(error.message ?? '')
      || /bucket_not_found/i.test(error.name ?? '');
  }
}
