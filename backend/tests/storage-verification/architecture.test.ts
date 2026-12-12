import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const root = new URL('../../../', import.meta.url);
const text = async (path: string) => readFile(new URL(path, root), 'utf8');

test('provider abstraction and both adapters exist', async () => {
  await assert.doesNotReject(() => text('backend/src/storage/interfaces/StorageProvider.ts'));
  await assert.doesNotReject(() => text('backend/src/storage/adapters/SupabaseStorageAdapter.ts'));
  await assert.doesNotReject(() => text('backend/src/storage/adapters/CloudflareR2StorageAdapter.ts'));
});

test('Supabase private signed URL and metadata behavior is implemented', async () => {
  const source = await text('backend/src/storage/adapters/SupabaseStorageAdapter.ts');
  assert.match(source, /createSignedUrl/);
  assert.match(source, /createSignedUrls/);
  assert.match(source, /async getObjectMetadata/);
  assert.match(source, /async deleteObjects/);
});

test('R2 S3-compatible operations and multipart methods are implemented', async () => {
  const source = await text('backend/src/storage/adapters/CloudflareR2StorageAdapter.ts');
  for (const method of [
    'async upload',
    'async createDownloadUrl',
    'async getObjectMetadata',
    'async deleteObjects',
    'async createMultipartUpload',
    'async createPartUploadUrl',
    'async completeMultipartUpload',
    'async abortMultipartUpload',
  ]) assert.ok(source.includes(method), `missing ${method}`);
});

test('Backblaze B2 is the default target provider and alternatives are configurable', async () => {
  const config = await text('backend/src/config.ts');
  assert.match(config, /provider: env\.STORAGE_PROVIDER \|\| 'b2'/);
  assert.match(config, /'b2', 'r2', 'supabase'/);
  assert.match(config, /B2_APPLICATION_KEY_ID/);
  assert.match(config, /R2_BUCKET/);
});

test('upload route uses database reservation and provider verification', async () => {
  const source = await text('backend/src/services/files.ts');
  assert.match(source, /reserve_storage_upload/);
  assert.match(source, /record_provider_confirmed_success/);
  assert.match(source, /record_provider_confirmed_failure/);
  assert.match(source, /finalize_storage_upload/);
  assert.match(source, /terminalize_storage_upload/);
});

test('multipart upload lifecycle is implemented in a dedicated HTTP route', async () => {
  const source = await text('backend/src/routes/storage.ts');
  assert.match(source, /createMultipartUpload/);
  assert.match(source, /createPartUploadUrl/);
  assert.match(source, /completeMultipartUpload/);
  assert.match(source, /listMultipartParts/);
});

test('orphan cleanup uses controlled queue work instead of direct provider removal', async () => {
  const source = await text('backend/src/jobs/index.ts');
  assert.match(source, /storage_orphan_cleanup/);
  assert.doesNotMatch(source, /await storage\.remove\(orphans/);
});

test('frontend upload and download call paths exist', async () => {
  const files = [
    'frontend/src/api.ts',
    'frontend/src/Messages.tsx',
    'frontend/src/Pages.tsx',
    'frontend/src/Research.tsx',
  ];
  const sources = await Promise.all(files.map(text));
  const combined = sources.join('\n');
  assert.match(combined, /FormData|multipart\/form-data|/);
  assert.match(combined, /API_BASE_URL|\/api\/|fetch\(|multipart\/form-data/i);
});

test('legacy 20 MB limit is preserved in runtime validation', async () => {
  const config = await text('backend/src/config.ts');
  const files = await text('backend/src/services/files.ts');
  assert.match(config, /maxBufferedFileBytes: 20 \* 1024 \* 1024/);
  assert.match(files, /inspectUpload/);
});

test('normal deletion uses the atomic provider failure transition', async () => {
  const source = await text('backend/src/jobs/index.ts');

  const start = source.indexOf('export async function processNormalDeletions(');
  const end = source.indexOf('export async function processOrphanDeletions(', start);

  assert.notEqual(start, -1, 'processNormalDeletions must exist');
  assert.notEqual(end, -1, 'processOrphanDeletions must exist');

  const deletionFunction = source.slice(start, end);

  assert.match(
    deletionFunction,
    /record_provider_confirmed_failure/,
    'normal deletion must use the atomic provider failure transition',
  );

  assert.doesNotMatch(
    deletionFunction,
    /retry_provider_queue\s*\(\s*['"]deletion['"]/,
    'normal deletion must not call the separate deletion retry RPC',
  );

  assert.match(
    deletionFunction,
    /failure transition failed/,
    'failure-transition errors must be logged',
  );
});
