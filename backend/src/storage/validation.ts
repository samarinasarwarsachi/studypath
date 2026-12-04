import { StorageProviderError } from './errors.js';
import type { MultipartPart, StoredMultipartPart, UploadMetadata } from './types/storage.types.js';

export const MEBIBYTE = 1024 * 1024;
export const DEFAULT_MAX_FILE_BYTES = 500 * MEBIBYTE;
export const MAX_FILE_BYTES_BY_CATEGORY = Object.freeze({
  textbook: 200 * MEBIBYTE,
  paper: 200 * MEBIBYTE,
  thesis: 200 * MEBIBYTE,
  source_archive: 200 * MEBIBYTE,
  lecture_notes: 50 * MEBIBYTE,
  presentation: 100 * MEBIBYTE,
  image: 15 * MEBIBYTE,
  video: 500 * MEBIBYTE,
});

export type StorageFileCategory = keyof typeof MAX_FILE_BYTES_BY_CATEGORY;

const STUDYPATH_OBJECT_KEY = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[0-9a-f]{64}\.[a-z0-9]{1,5}$/i;

export function isStudyPathStorageObjectKey(objectKey: string): boolean {
  return STUDYPATH_OBJECT_KEY.test(objectKey);
}

export function validateCategorySize(category: StorageFileCategory, sizeBytes: number): void {
  const maxBytes = MAX_FILE_BYTES_BY_CATEGORY[category];
  if (!Number.isSafeInteger(sizeBytes) || sizeBytes <= 0 || sizeBytes > maxBytes) {
    throw new StorageProviderError(
      'INVALID_UPLOAD_METADATA',
      `File size exceeds the ${category} limit of ${maxBytes} bytes`,
    );
  }
}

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

export function multipartPartsMatchProvider(
  providerParts: StoredMultipartPart[],
  recordedParts: Array<{ part_number: number; size_bytes: number | string; etag: string }>,
  expectedSizeBytes: number | string,
  partSizeBytes: number,
): boolean {
  const expectedSize = Number(expectedSizeBytes);
  if (!Number.isSafeInteger(expectedSize)
    || expectedSize <= 0
    || !Number.isSafeInteger(partSizeBytes)
    || partSizeBytes <= 0
    || providerParts.length !== recordedParts.length
    || providerParts.length !== Math.ceil(expectedSize / partSizeBytes)) {
    return false;
  }
  let totalSize = 0;
  for (let index = 0; index < providerParts.length; index++) {
    const providerPart = providerParts[index];
    const recorded = recordedParts.find(part => part.part_number === providerPart.partNumber);
    const expectedPartSize = index === providerParts.length - 1
      ? expectedSize - index * partSizeBytes
      : partSizeBytes;
    if (providerPart.partNumber !== index + 1
      || providerPart.sizeBytes !== expectedPartSize
      || !recorded
      || Number(recorded.size_bytes) !== providerPart.sizeBytes
      || recorded.etag.replace(/^"|"$/g, '') !== providerPart.etag.replace(/^"|"$/g, '')) {
      return false;
    }
    totalSize += providerPart.sizeBytes;
  }
  return totalSize === expectedSize;
}
