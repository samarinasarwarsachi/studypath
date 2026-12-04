import { adminClient } from './supabase.js';
import { config } from '../config.js';
import {
  SupabaseStorageAdapter,
  CloudflareR2StorageAdapter,
  BackblazeB2StorageAdapter,
  type SupabaseStorageClientLike,
} from '../storage/index.js';

type LegacyStorageService = {
  provider?: 'supabase' | 'r2' | 'b2';
  ensureBucket(): Promise<void>;
  upload(key: string, buffer: Uint8Array, contentType: string): Promise<void>;
  getObjectMetadata?(key: string): Promise<{ sizeBytes: number } | null>;
  signedUrl(key: string, seconds?: number): Promise<string | null>;
  signedUrls(keys: string[], seconds?: number): Promise<Map<string, string>>;
  remove(keys: string[]): Promise<void>;
};

type LegacyStorageAdapter = SupabaseStorageAdapter | CloudflareR2StorageAdapter | BackblazeB2StorageAdapter;

const storageAdapters = new Map<string, LegacyStorageAdapter>();

export function getStorageAdapter(provider: 'supabase' | 'r2' | 'b2' = config.storage.provider as 'supabase' | 'r2' | 'b2'): LegacyStorageAdapter {
  const cached = storageAdapters.get(provider);
  if (cached) return cached;

  let adapter: LegacyStorageAdapter;
  if (provider === 'b2') {
    adapter = new BackblazeB2StorageAdapter({
      bucketName: config.b2.bucket,
      endpoint: config.b2.endpoint,
      applicationKeyId: config.b2.applicationKeyId,
      applicationKey: config.b2.applicationKey,
      region: config.b2.region,
      maxFileBytes: config.limits.maxFileBytes,
    });
  } else if (provider === 'r2') {
    adapter = new CloudflareR2StorageAdapter({
      accountId: config.r2.accountId,
      endpoint: config.r2.endpoint,
      accessKeyId: config.r2.accessKeyId,
      secretAccessKey: config.r2.secretAccessKey,
      bucketName: config.r2.bucket,
      region: config.r2.region,
      maxFileBytes: config.limits.maxFileBytes,
    });
  } else {
    adapter = storageServiceAdapter ??= new SupabaseStorageAdapter({
      client: lazySupabaseClient,
      bucketName: config.supabase.bucket,
      maxFileBytes: config.limits.maxFileBytes,
    });
  }
  storageAdapters.set(provider, adapter);
  return adapter;
}

export function createStorageService(adapterOrFactory: LegacyStorageAdapter | (() => LegacyStorageAdapter)): LegacyStorageService {
  const getAdapter = () => typeof adapterOrFactory === 'function' ? adapterOrFactory() : adapterOrFactory;
  const provider = typeof adapterOrFactory === 'function'
    ? config.storage.provider as LegacyStorageService['provider']
    : adapterOrFactory instanceof SupabaseStorageAdapter
      ? 'supabase'
      : adapterOrFactory.provider;
  return {
  provider,
  async ensureBucket() {
    const adapter = getAdapter();
    if (adapter instanceof SupabaseStorageAdapter) {
      await adapter.ensureBucket();
    }
  },
  async upload(key, buffer, contentType) {
    const adapter = getAdapter();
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
  async getObjectMetadata(key) {
    return await getAdapter().getObjectMetadata(key);
  },
  async signedUrl(key, seconds = config.limits.signedUrlSeconds) {
    const download = await getAdapter().createDownloadUrl({
      objectKey: key,
      expiresInSeconds: seconds,
    });
    return download.url;
  },
  /** Batch version: one round trip for a whole page of messages. */
  async signedUrls(keys, seconds = config.limits.signedUrlSeconds) {
    if (!keys.length) return new Map();
    const urls = await getAdapter().createDownloadUrls(keys, seconds);
    return new Map([...urls].map(([key, download]) => [key, download.url]));
  },
  async remove(keys) {
    if (!keys.length) return;
    await getAdapter().deleteObjects({ objectKeys: keys });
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

export const storageService = createStorageService(() => {
  return getStorageAdapter();
});
