import { StorageProviderError } from '../errors.js';
import { CloudflareR2StorageAdapter } from './CloudflareR2StorageAdapter.js';

export interface BackblazeB2StorageAdapterOptions {
  bucketName: string;
  endpoint: string;
  applicationKeyId: string;
  applicationKey: string;
  region: string;
  maxFileBytes?: number;
}

export class BackblazeB2StorageAdapter extends CloudflareR2StorageAdapter {
  constructor(options: BackblazeB2StorageAdapterOptions) {
    if (!/^https:\/\/s3\.[a-z0-9-]+\.backblazeb2\.com$/i.test(options.endpoint)) {
      throw new StorageProviderError(
        'PROVIDER_FAILURE',
        'Backblaze B2 endpoint must be its HTTPS S3 endpoint',
      );
    }
    super({
      bucketName: options.bucketName,
      endpoint: options.endpoint,
      accessKeyId: options.applicationKeyId,
      secretAccessKey: options.applicationKey,
      region: options.region,
      maxFileBytes: options.maxFileBytes,
      providerName: 'Backblaze B2',
    });
  }
}
