import { StorageProviderError } from './errors.js';
import type { MultipartPart, UploadMetadata } from './types/storage.types.js';

export const DEFAULT_MAX_FILE_BYTES = 20 * 1024 * 1024;

export function validateUploadMetadata(
  metadata: UploadMetadata,
  maxBytes: number = DEFAULT_MAX_FILE_BYTES,
): void {
  if (!metadata.ownerId.trim()) {
    throw new StorageProviderError('INVALID_UPLOAD_METADATA', 'Owner ID is required');
  }
  if (!metadata.objectKey.trim()) {
    throw new StorageProviderError('INVALID_UPLOAD_METADATA', 'Object key is required');
  }
  if (!metadata.originalName.trim()) {
    throw new StorageProviderError('INVALID_UPLOAD_METADATA', 'Original name is required');
  }
  if (!metadata.mimeType.trim()) {
    throw new StorageProviderError('INVALID_UPLOAD_METADATA', 'MIME type is required');
  }
  if (!Number.isSafeInteger(metadata.sizeBytes) || metadata.sizeBytes <= 0) {
    throw new StorageProviderError('INVALID_UPLOAD_METADATA', 'File size must be a positive integer');
  }
  if (metadata.sizeBytes > maxBytes) {
    throw new StorageProviderError(
      'INVALID_UPLOAD_METADATA',
      `File size exceeds the ${maxBytes}-byte limit`,
    );
  }
  if (metadata.sha256 && !/^[a-f0-9]{64}$/i.test(metadata.sha256)) {
    throw new StorageProviderError('INVALID_UPLOAD_METADATA', 'SHA-256 checksum must contain 64 hexadecimal characters');
  }
}

export function validateMultipartPart(part: MultipartPart): void {
  if (!Number.isSafeInteger(part.partNumber) || part.partNumber < 1) {
    throw new StorageProviderError('INVALID_MULTIPART_PART', 'Multipart part number must be a positive integer');
  }
  if (!Number.isSafeInteger(part.sizeBytes) || part.sizeBytes <= 0) {
    throw new StorageProviderError('INVALID_MULTIPART_PART', 'Multipart part size must be a positive integer');
  }
  if (part.sha256 && !/^[a-f0-9]{64}$/i.test(part.sha256)) {
    throw new StorageProviderError('INVALID_MULTIPART_PART', 'Multipart SHA-256 checksum must contain 64 hexadecimal characters');
  }
  if (part.etag !== undefined && !part.etag.trim()) {
    throw new StorageProviderError('INVALID_MULTIPART_PART', 'Multipart ETag cannot be empty');
  }
}
