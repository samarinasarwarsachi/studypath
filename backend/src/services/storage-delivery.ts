import { createHmac } from 'node:crypto';
import { config } from '../config.js';
import { HttpError } from '../middleware/errors.js';
import { getStorageAdapter } from './storage.js';
import type { storageService } from './storage.js';

type FileDeliveryMetadata = {
  id: number | string;
  storage_key: string;
  storage_provider: 'supabase' | 'r2' | 'b2';
  original_name: string;
  mime_type: string;
};

export async function createFileDeliveryUrl(
  file: FileDeliveryMetadata,
  subject: string,
  storage: Pick<typeof storageService, 'provider' | 'signedUrl'>,
): Promise<string | null> {
  if (file.storage_provider === 'b2') {
    if (!config.cloudflare.fileDomain || !config.cloudflare.fileSigningSecret) {
      throw new HttpError(503, 'Private file delivery is not configured');
    }
    const now = Math.floor(Date.now() / 1000);
    const bucket = 300;
    const expires = Math.ceil((now + config.limits.signedUrlSeconds) / bucket) * bucket;
    const payload = Buffer.from(JSON.stringify({
      fileId: Number(file.id),
      subject,
      key: file.storage_key,
      name: file.original_name,
      mime: file.mime_type,
      expires,
    })).toString('base64url');
    const signature = createHmac('sha256', config.cloudflare.fileSigningSecret)
      .update(payload)
      .digest('base64url');
    const url = new URL(config.cloudflare.fileDomain);
    url.pathname = `/file/${file.id}`;
    url.searchParams.set('t', `${payload}.${signature}`);
    return url.toString();
  }

  if (file.storage_provider === storage.provider) {
    return storage.signedUrl(file.storage_key);
  }
  const download = await getStorageAdapter(file.storage_provider).createDownloadUrl({
    objectKey: file.storage_key,
    expiresInSeconds: config.limits.signedUrlSeconds,
    fileName: file.original_name,
    contentType: file.mime_type,
  });
  return download.url;
}
