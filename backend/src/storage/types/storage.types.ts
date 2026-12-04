export type UploadState =
  | 'initiated'
  | 'uploading'
  | 'verifying'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'expired';

export interface UploadMetadata {
  ownerId: string;
  objectKey: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  sha256?: string;
}

export interface ObjectMetadata {
  objectKey: string;
  sizeBytes: number;
  mimeType?: string;
  etag?: string;
  sha256?: string;
  lastModified?: Date;
}

export interface ListObjectsInput {
  prefix?: string;
  continuationToken?: string;
  maxKeys?: number;
}

export interface ListObjectsResult {
  objects: ObjectMetadata[];
  continuationToken?: string;
}

export interface StoredMultipartPart {
  partNumber: number;
  sizeBytes: number;
  etag: string;
}

export interface MultipartPart {
  partNumber: number;
  sizeBytes: number;
  sha256?: string;
  uploadedAt?: Date;
  etag?: string;
}

export interface UploadSession {
  id: string;
  state: UploadState;
  metadata: UploadMetadata;
  providerUploadId?: string;
  parts: MultipartPart[];
  expiresAt: Date;
  createdAt: Date;
  updatedAt: Date;
}

export interface UploadCompletionResult {
  object: ObjectMetadata;
  completedAt: Date;
}

export interface SingleUploadInput {
  metadata: UploadMetadata;
  content: Uint8Array;
  contentType: string;
}

export interface SingleUploadResult {
  object: ObjectMetadata;
}

export interface DownloadUrlInput {
  objectKey: string;
  expiresInSeconds: number;
  fileName?: string;
  contentType?: string;
}

export interface DownloadUrl {
  url: string;
  expiresAt: Date;
}

export interface DeleteObjectsInput {
  objectKeys: string[];
}

export interface DeleteObjectsResult {
  deletedObjectKeys: string[];
}

export interface CreateMultipartUploadInput {
  metadata: UploadMetadata;
  expiresAt: Date;
}

export interface CreateMultipartUploadResult {
  sessionId: string;
  providerUploadId: string;
  objectKey: string;
  expiresAt: Date;
}

export interface PartUploadUrlInput {
  sessionId: string;
  objectKey: string;
  providerUploadId: string;
  partNumber: number;
  expiresInSeconds: number;
}

export interface PartUploadUrl {
  url: string;
  partNumber: number;
  expiresAt: Date;
}

export interface CompleteMultipartUploadInput {
  sessionId: string;
  objectKey: string;
  providerUploadId: string;
  parts: MultipartPart[];
  metadata: UploadMetadata;
}

export interface ListMultipartPartsInput {
  objectKey: string;
  providerUploadId: string;
}

export interface AbortMultipartUploadInput {
  sessionId: string;
  objectKey: string;
  providerUploadId: string;
}
