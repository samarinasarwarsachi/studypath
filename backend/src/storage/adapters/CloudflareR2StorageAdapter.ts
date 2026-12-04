import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListPartsCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
  UploadPartCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import type { StorageProvider } from '../interfaces/StorageProvider.js';
import { StorageProviderError } from '../errors.js';
import { logAwsStorageFailure } from '../aws-storage-diagnostics.js';
import { DEFAULT_MAX_FILE_BYTES, validateMultipartPart, validateUploadMetadata } from '../validation.js';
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
  ListObjectsInput,
  ListObjectsResult,
  PartUploadUrl,
  PartUploadUrlInput,
  SingleUploadInput,
  SingleUploadResult,
  UploadCompletionResult,
} from '../types/storage.types.js';

export interface CloudflareR2StorageAdapterOptions {
  bucketName: string;
  accountId?: string;
  endpoint?: string;
  accessKeyId: string;
  secretAccessKey: string;
  region?: string;
  maxFileBytes?: number;
  providerName?: 'Cloudflare R2' | 'Backblaze B2';
}

export class CloudflareR2StorageAdapter implements StorageProvider {
  private readonly client: S3Client;
  private readonly bucketName: string;
  private readonly maxFileBytes: number;
  private readonly providerName: string;
  readonly provider: 'r2' | 'b2';

  constructor(options: CloudflareR2StorageAdapterOptions) {
    this.providerName = options.providerName ?? 'Cloudflare R2';
    this.provider = this.providerName === 'Backblaze B2' ? 'b2' : 'r2';
    if (!options.accessKeyId || !options.secretAccessKey) {
      throw new StorageProviderError(
        'PROVIDER_FAILURE',
        `${this.providerName} credentials are not configured`,
      );
    }

    const endpoint =
      options.endpoint ||
      (options.accountId
        ? `https://${options.accountId}.r2.cloudflarestorage.com`
        : '');
    if (!endpoint) {
      throw new StorageProviderError(
        'PROVIDER_FAILURE',
        `${this.providerName} endpoint is not configured`,
      );
    }

    this.bucketName = options.bucketName;
    this.maxFileBytes = options.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES;
    this.client = new S3Client({
      region: options.region || 'auto',
      endpoint,
      forcePathStyle: true,
      maxAttempts: 5,
      credentials: {
        accessKeyId: options.accessKeyId,
        secretAccessKey: options.secretAccessKey,
      },
    });
  }

  async upload(input: SingleUploadInput): Promise<SingleUploadResult> {
    validateUploadMetadata(input.metadata, this.maxFileBytes);
    if (input.content.byteLength !== input.metadata.sizeBytes) {
      throw new StorageProviderError(
        'INVALID_UPLOAD_METADATA',
        'Uploaded content size does not match metadata size',
      );
    }

    try {
      await this.client.send(new PutObjectCommand({
        Bucket: this.bucketName,
        Key: input.metadata.objectKey,
        Body: input.content,
        ContentType: input.contentType,
      }));
    } catch (error) {
      if (!(error instanceof StorageProviderError)) logAwsStorageFailure(this.providerName, 'PutObject', error);
      throw new StorageProviderError(
        'PROVIDER_FAILURE',
        `${this.providerName} upload failed: ${error instanceof Error ? error.message : 'Unknown storage error'}`,
      );
    }

    return {
      object: {
        objectKey: input.metadata.objectKey,
        sizeBytes: input.metadata.sizeBytes,
        mimeType: input.contentType,
        sha256: input.metadata.sha256,
      },
    };
  }

  async createDownloadUrl(input: DownloadUrlInput): Promise<DownloadUrl> {
    try {
      const url = await getSignedUrl(
        this.client,
        new GetObjectCommand({
          Bucket: this.bucketName,
          Key: input.objectKey,
          ResponseContentType: input.contentType,
          ResponseContentDisposition: input.fileName
            ? `attachment; filename*=UTF-8''${encodeURIComponent(input.fileName)}`
            : undefined,
        }),
        { expiresIn: input.expiresInSeconds },
      );
      return {
        url,
        expiresAt: new Date(
          Date.now() + input.expiresInSeconds * 1000,
        ),
      };
    } catch (error) {
      throw new StorageProviderError(
        'PROVIDER_FAILURE',
        `Could not create ${this.providerName} download URL: ${error instanceof Error ? error.message : 'Unknown storage error'}`,
      );
    }
  }

  async createDownloadUrls(
    objectKeys: string[],
    expiresInSeconds: number,
  ): Promise<Map<string, DownloadUrl>> {
    const urls = new Map<string, DownloadUrl>();
    for (const objectKey of objectKeys) {
      urls.set(objectKey, await this.createDownloadUrl({
        objectKey,
        expiresInSeconds,
      }));
    }
    return urls;
  }

  async getObjectMetadata(objectKey: string): Promise<ObjectMetadata | null> {
    try {
      const output = await this.client.send(new HeadObjectCommand({
        Bucket: this.bucketName,
        Key: objectKey,
      }));
      const sizeBytes = output.ContentLength;
      if (!Number.isSafeInteger(sizeBytes) || typeof sizeBytes !== 'number' || sizeBytes <= 0) {
        throw new StorageProviderError(
          'PROVIDER_FAILURE',
          `${this.providerName} returned no valid size for object "${objectKey}"`,
        );
      }
      return {
        objectKey,
        sizeBytes,
        mimeType: output.ContentType,
        etag: output.ETag,
        lastModified: output.LastModified,
      };
    } catch (error) {
      if (
        typeof error === 'object'
        && error !== null
        && (
          ('$metadata' in error
            && typeof error.$metadata === 'object'
            && error.$metadata !== null
            && 'httpStatusCode' in error.$metadata
            && error.$metadata.httpStatusCode === 404)
          || ('name' in error && error.name === 'NotFound')
        )
      ) {
        return null;
      }
      if (!(error instanceof StorageProviderError)) logAwsStorageFailure(this.providerName, 'HeadObject', error);
      if (error instanceof StorageProviderError) throw error;
      throw new StorageProviderError(
        'PROVIDER_FAILURE',
        `Could not read ${this.providerName} object metadata: ${error instanceof Error ? error.message : 'Unknown storage error'}`,
      );
    }
  }

  async listObjects(input: ListObjectsInput = {}): Promise<ListObjectsResult> {
    try {
      const output = await this.client.send(new ListObjectsV2Command({
        Bucket: this.bucketName,
        Prefix: input.prefix,
        ContinuationToken: input.continuationToken,
        MaxKeys: Math.min(1000, Math.max(1, input.maxKeys ?? 1000)),
      }));
      return {
        objects: (output.Contents ?? [])
          .filter(item => typeof item.Key === 'string' && Number.isSafeInteger(item.Size) && (item.Size ?? 0) > 0)
          .map(item => ({
            objectKey: item.Key!,
            sizeBytes: item.Size!,
            lastModified: item.LastModified,
          })),
        continuationToken: output.IsTruncated ? output.NextContinuationToken : undefined,
      };
    } catch (error) {
      if (!(error instanceof StorageProviderError)) logAwsStorageFailure(this.providerName, 'ListObjectsV2', error);
      throw new StorageProviderError(
        'PROVIDER_FAILURE',
        `Could not list ${this.providerName} objects: ${error instanceof Error ? error.message : 'Unknown storage error'}`,
      );
    }
  }

  async getObjectStream(objectKey: string): Promise<AsyncIterable<Uint8Array>> {
    try {
      const output = await this.client.send(new GetObjectCommand({
        Bucket: this.bucketName,
        Key: objectKey,
      }));
      const body = output.Body;
      if (!body || typeof body[Symbol.asyncIterator] !== 'function') {
        throw new StorageProviderError('PROVIDER_FAILURE', `${this.providerName} returned no readable object body`);
      }
      return body as AsyncIterable<Uint8Array>;
    } catch (error) {
      if (error instanceof StorageProviderError) throw error;
      logAwsStorageFailure(this.providerName, 'GetObject', error);
      throw new StorageProviderError(
        'PROVIDER_FAILURE',
        `Could not stream ${this.providerName} object: ${error instanceof Error ? error.message : 'Unknown storage error'}`,
      );
    }
  }

  async deleteObjects(input: DeleteObjectsInput): Promise<DeleteObjectsResult> {
    if (!input.objectKeys.length) return { deletedObjectKeys: [] };
    try {
      const output = await this.client.send(new DeleteObjectsCommand({
        Bucket: this.bucketName,
        Delete: {
          Objects: input.objectKeys.map(Key => ({ Key })),
          Quiet: false,
        },
      }));
      const deletedKeys = (output.Deleted ?? [])
        .map(item => item.Key)
        .filter((key): key is string => typeof key === 'string');
      const failedKeys = input.objectKeys.filter(key => !deletedKeys.includes(key));
      if (failedKeys.length) {
        throw new StorageProviderError(
          'DELETION_FAILED',
          `One or more ${this.providerName} objects could not be deleted`,
          failedKeys,
        );
      }
      return { deletedObjectKeys: deletedKeys };
    } catch (error) {
      if (error instanceof StorageProviderError) throw error;
      logAwsStorageFailure(this.providerName, 'DeleteObjects', error);
      throw new StorageProviderError(
        'DELETION_FAILED',
        `${this.providerName} deletion failed: ${error instanceof Error ? error.message : 'Unknown storage error'}`,
        [...input.objectKeys],
      );
    }
  }

  async createMultipartUpload(input: CreateMultipartUploadInput): Promise<CreateMultipartUploadResult> {
    validateUploadMetadata(input.metadata, this.maxFileBytes);
    try {
      const output = await this.client.send(new CreateMultipartUploadCommand({
        Bucket: this.bucketName,
        Key: input.metadata.objectKey,
        ContentType: input.metadata.mimeType,
      }));
      if (!output.UploadId) {
        throw new StorageProviderError(
          'PROVIDER_FAILURE',
          `${this.providerName} did not return a multipart upload ID`,
        );
      }
      return {
        sessionId: input.metadata.objectKey,
        providerUploadId: output.UploadId,
        objectKey: input.metadata.objectKey,
        expiresAt: input.expiresAt,
      };
    } catch (error) {
      if (error instanceof StorageProviderError) throw error;
      logAwsStorageFailure(this.providerName, 'CreateMultipartUpload', error);
      throw new StorageProviderError(
        'PROVIDER_FAILURE',
        `Could not create ${this.providerName} multipart upload: ${error instanceof Error ? error.message : 'Unknown storage error'}`,
      );
    }
  }

  async createPartUploadUrl(input: PartUploadUrlInput): Promise<PartUploadUrl> {
    if (!Number.isSafeInteger(input.partNumber) || input.partNumber < 1 || input.partNumber > 10_000) {
      throw new StorageProviderError(
        'INVALID_MULTIPART_PART',
        'Multipart part number must be between 1 and 10,000',
      );
    }
    if (!Number.isSafeInteger(input.expiresInSeconds) || input.expiresInSeconds < 1 || input.expiresInSeconds > 900) {
      throw new StorageProviderError(
        'INVALID_MULTIPART_PART',
        'Multipart part URL expiry must be between 1 and 900 seconds',
      );
    }
    try {
      const url = await getSignedUrl(
        this.client,
        new UploadPartCommand({
          Bucket: this.bucketName,
          Key: input.objectKey,
          UploadId: input.providerUploadId,
          PartNumber: input.partNumber,
        }),
        { expiresIn: input.expiresInSeconds },
      );
      return {
        url,
        partNumber: input.partNumber,
        expiresAt: new Date(Date.now() + input.expiresInSeconds * 1000),
      };
    } catch (error) {
      logAwsStorageFailure(this.providerName, 'PresignUploadPart', error);
      throw new StorageProviderError(
        'PROVIDER_FAILURE',
        `Could not create ${this.providerName} part upload URL: ${error instanceof Error ? error.message : 'Unknown storage error'}`,
      );
    }
  }

  async completeMultipartUpload(input: CompleteMultipartUploadInput): Promise<UploadCompletionResult> {
    input.parts.forEach(validateMultipartPart);
    try {
      const output = await this.client.send(new CompleteMultipartUploadCommand({
        Bucket: this.bucketName,
        Key: input.objectKey,
        UploadId: input.providerUploadId,
        MultipartUpload: {
          Parts: input.parts.map(part => ({
            ETag: part.etag,
            PartNumber: part.partNumber,
          })),
        },
      }));
      return {
        object: {
          objectKey: input.objectKey,
          sizeBytes: input.metadata.sizeBytes,
          mimeType: input.metadata.mimeType,
          sha256: input.metadata.sha256,
          etag: output.ETag,
        },
        completedAt: new Date(),
      };
    } catch (error) {
      if (!(error instanceof StorageProviderError)) logAwsStorageFailure(this.providerName, 'CompleteMultipartUpload', error);
      throw new StorageProviderError(
        'COMPLETION_FAILED',
        `${this.providerName} multipart completion failed: ${error instanceof Error ? error.message : 'Unknown storage error'}`,
      );
    }
  }

  async listMultipartParts(input: ListMultipartPartsInput): Promise<StoredMultipartPart[]> {
    const parts: StoredMultipartPart[] = [];
    let partNumberMarker: string | undefined;
    try {
      do {
        const output = await this.client.send(new ListPartsCommand({
          Bucket: this.bucketName,
          Key: input.objectKey,
          UploadId: input.providerUploadId,
          PartNumberMarker: partNumberMarker,
          MaxParts: 1000,
        }));
        for (const part of output.Parts ?? []) {
          if (
            !Number.isSafeInteger(part.PartNumber)
            || typeof part.Size !== 'number'
            || !Number.isSafeInteger(part.Size)
            || typeof part.ETag !== 'string'
          ) {
            throw new StorageProviderError('PROVIDER_FAILURE', `${this.providerName} returned invalid multipart part metadata`);
          }
          parts.push({ partNumber: part.PartNumber!, sizeBytes: part.Size, etag: part.ETag });
        }
        partNumberMarker = output.IsTruncated ? output.NextPartNumberMarker?.toString() : undefined;
        if (output.IsTruncated && !partNumberMarker) {
          throw new StorageProviderError('PROVIDER_FAILURE', `${this.providerName} returned an incomplete multipart parts page`);
        }
      } while (partNumberMarker);
      return parts;
    } catch (error) {
      if (error instanceof StorageProviderError) throw error;
      logAwsStorageFailure(this.providerName, 'ListParts', error);
      throw new StorageProviderError(
        'PROVIDER_FAILURE',
        `Could not list ${this.providerName} multipart parts: ${error instanceof Error ? error.message : 'Unknown storage error'}`,
      );
    }
  }

  async abortMultipartUpload(input: AbortMultipartUploadInput): Promise<void> {
    try {
      await this.client.send(new AbortMultipartUploadCommand({
        Bucket: this.bucketName,
        Key: input.objectKey,
        UploadId: input.providerUploadId,
      }));
    } catch (error) {
      if (!(error instanceof StorageProviderError)) logAwsStorageFailure(this.providerName, 'AbortMultipartUpload', error);
      throw new StorageProviderError(
        'ABORT_FAILED',
        `${this.providerName} multipart abort failed: ${error instanceof Error ? error.message : 'Unknown storage error'}`,
      );
    }
  }
}

