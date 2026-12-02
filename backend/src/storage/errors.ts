export type StorageErrorCode =
  | 'INVALID_UPLOAD_METADATA'
  | 'INVALID_MULTIPART_PART'
  | 'INVALID_UPLOAD_STATE'
  | 'OBJECT_NOT_FOUND'
  | 'PROVIDER_FAILURE'
  | 'DELETION_FAILED'
  | 'COMPLETION_FAILED'
  | 'ABORT_FAILED'
  | 'UNSUPPORTED_OPERATION';

export class StorageProviderError extends Error {
  constructor(
    public readonly code: StorageErrorCode,
    message: string,
    public readonly failedObjectKeys?: string[],
  ) {
    super(message);
    this.name = 'StorageProviderError';
  }
}
