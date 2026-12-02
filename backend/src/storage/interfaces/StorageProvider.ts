import type {
  AbortMultipartUploadInput,
  CompleteMultipartUploadInput,
  CreateMultipartUploadInput,
  CreateMultipartUploadResult,
  DeleteObjectsInput,
  DeleteObjectsResult,
  DownloadUrl,
  DownloadUrlInput,
  MultipartPart,
  ObjectMetadata,
  PartUploadUrl,
  PartUploadUrlInput,
  SingleUploadInput,
  SingleUploadResult,
  UploadCompletionResult,
} from '../types/storage.types.js';

/**
 * Provider-independent storage contract.
 *
 * Providers must:
 * - throw StorageProviderError for provider failures;
 * - throw a not-found error from getObjectMetadata or return null for a missing key;
 * - treat delete operations as atomic from the caller's perspective; partial deletion
 *   failures must be reported through StorageProviderError.failedObjectKeys;
 * - reject completion or abort failures instead of silently reporting success.
 */
export interface StorageProvider {
  upload(input: SingleUploadInput): Promise<SingleUploadResult>;

  createDownloadUrl(input: DownloadUrlInput): Promise<DownloadUrl>;

  getObjectMetadata(objectKey: string): Promise<ObjectMetadata | null>;

  deleteObjects(input: DeleteObjectsInput): Promise<DeleteObjectsResult>;

  createMultipartUpload(input: CreateMultipartUploadInput): Promise<CreateMultipartUploadResult>;

  createPartUploadUrl(input: PartUploadUrlInput): Promise<PartUploadUrl>;

  completeMultipartUpload(input: CompleteMultipartUploadInput): Promise<UploadCompletionResult>;

  abortMultipartUpload(input: AbortMultipartUploadInput): Promise<void>;

  validateMultipartPart?(sessionId: string, part: MultipartPart): void;
}
