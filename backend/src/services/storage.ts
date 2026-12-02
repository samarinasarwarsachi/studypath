import { adminClient } from './supabase.js';
import { config } from '../config.js';
import {
  SupabaseStorageAdapter,
  type SupabaseStorageClientLike,
} from '../storage/index.js';

type LegacyStorageService = {
  ensureBucket(): Promise<void>;
  upload(key: string, buffer: Uint8Array, contentType: string): Promise<void>;
  signedUrl(key: string, seconds?: number): Promise<string | null>;
  signedUrls(keys: string[], seconds?: number): Promise<Map<string, string>>;
  remove(keys: string[]): Promise<void>;
};

export function createStorageService(adapter: SupabaseStorageAdapter): LegacyStorageService {
  return {
  async ensureBucket() {
    await adapter.ensureBucket();
  },
  async upload(key, buffer, contentType) {
    const ownerId = key.split('/')[0] || 'unknown';
    await adapter.upload({
      metadata: {
        ownerId,
        objectKey: key,
        originalName: key.split('/').pop() || key,
        mimeType: contentType,
        sizeBytes: buffer.byteLength,
      },
      content: buffer,
      contentType,
    });
  },
  async signedUrl(key, seconds = config.limits.signedUrlSeconds) {
    try {
      const download = await adapter.createDownloadUrl({
        objectKey: key,
        expiresInSeconds: seconds,
      });
      return download.url;
    } catch {
      return null;
    }
  },
  /** Batch version: one round trip for a whole page of messages. */
  async signedUrls(keys, seconds = config.limits.signedUrlSeconds) {
    if (!keys.length) return new Map();
    try {
      const urls = await adapter.createDownloadUrls(keys, seconds);
      return new Map([...urls].map(([key, download]) => [key, download.url]));
    } catch {
      return new Map();
    }
  },
  async remove(keys) {
    if (!keys.length) return;
    await adapter.deleteObjects({ objectKeys: keys });
  },
  };
}

/** Private Supabase Storage bucket. Files are never public: clients get short-lived signed URLs. */
let storageServiceAdapter: SupabaseStorageAdapter | undefined;

const lazySupabaseClient: SupabaseStorageClientLike = {
  storage: {
    from(bucketName) {
      return (adminClient() as unknown as SupabaseStorageClientLike).storage.from(bucketName);
    },
    getBucket(bucketName) {
      return (adminClient() as unknown as SupabaseStorageClientLike).storage.getBucket(bucketName);
    },
    createBucket(bucketName, options) {
      return (adminClient() as unknown as SupabaseStorageClientLike).storage.createBucket(bucketName, options);
    },
  },
};

export const storageService = createStorageService(
  storageServiceAdapter ??= new SupabaseStorageAdapter({
    client: lazySupabaseClient,
    bucketName: config.supabase.bucket,
    maxFileBytes: config.limits.maxFileBytes,
  }),
);
