import { adminClient } from './supabase.js';
import { config } from '../config.js';

/** Private Supabase Storage bucket. Files are never public: clients get short-lived signed URLs. */
const bucket = () => adminClient().storage.from(config.supabase.bucket);

export const storageService = {
  async ensureBucket() {
    const { data } = await adminClient().storage.getBucket(config.supabase.bucket);
    if (data) return;
    const { error } = await adminClient().storage.createBucket(config.supabase.bucket, {
      public: false,
      fileSizeLimit: config.limits.maxFileBytes,
    });
    if (error && !/already exists/i.test(error.message)) throw error;
  },
  async upload(key, buffer, contentType) {
    const { error } = await bucket().upload(key, buffer, { contentType, upsert: false });
    if (error) throw new Error(`Storage upload failed: ${error.message}`);
  },
  async signedUrl(key, seconds = config.limits.signedUrlSeconds) {
    const { data, error } = await bucket().createSignedUrl(key, seconds);
    return error ? null : data.signedUrl;
  },
  /** Batch version: one round trip for a whole page of messages. */
  async signedUrls(keys, seconds = config.limits.signedUrlSeconds) {
    if (!keys.length) return new Map();
    const { data, error } = await bucket().createSignedUrls(keys, seconds);
    const map = new Map();
    if (!error) for (const d of data) if (d.signedUrl) map.set(d.path, d.signedUrl);
    return map;
  },
  async remove(keys) {
    if (!keys.length) return;
    await bucket().remove(keys);
  },
};
