import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const root = new URL('../../../', import.meta.url);
const text = (path: string) => readFile(new URL(path, root), 'utf8');

test('multipart HTTP route exposes the complete lifecycle', async () => {
  const source = await text('backend/src/routes/storage.ts');
  for (const endpoint of [
    '/storage/uploads/initiate',
    '/storage/uploads/:id/parts',
    '/storage/uploads/:id/status',
    '/storage/uploads/:id/complete',
    '/storage/uploads/:id/abort',
    '/storage/files/:id/download',
  ]) assert.ok(source.includes(endpoint), `missing ${endpoint}`);
});

test('multipart session database correction migration exists', async () => {
  const source = await text('database/migrations/012_multipart_session_parts_and_cleanup.sql');
  assert.match(source, /CREATE TABLE IF NOT EXISTS public\.storage_upload_parts/);
  assert.match(source, /record_storage_upload_part/);
  assert.match(source, /cancel_storage_upload_session/);
  assert.match(source, /expire_storage_upload_sessions/);
});

test('frontend resumable uploader uses chunking, retries and cancellation', async () => {
  const source = await text('frontend/src/multipartUpload.ts');
  assert.match(source, /partSizeBytes: status\.partSizeBytes/);
  assert.match(source, /XMLHttpRequest/);
  assert.match(source, /AbortController/);
  assert.match(source, /for \(let attempt = 0;/);
  assert.match(source, /\/complete/);
});

test('multipart status reconciles provider parts and returns configured upload parameters', async () => {
  const source = await text('backend/src/routes/storage.ts');
  const statusRoute = source.slice(source.indexOf("r.get('/storage/uploads/:id/status'"), source.indexOf("r.post('/storage/uploads/:id/complete'"));
  assert.match(statusRoute, /listMultipartParts/);
  assert.match(statusRoute, /record_storage_upload_part/);
  assert.match(statusRoute, /partSizeBytes: config\.limits\.multipartPartBytes/);
  assert.match(statusRoute, /retries: config\.limits\.multipartRetries/);
});

test('Cloudflare delivery links use the same signed payload and recheck Q&A access', async () => {
  const delivery = await text('backend/src/services/storage-delivery.ts');
  const app = await text('backend/src/app.ts');
  assert.match(delivery, /\.update\(payload\)/);
  assert.match(app, /q\.attachment_file_id=f\.id and not q\.is_removed/);
});

test('background jobs process expiration, abort, deletion and orphan work', async () => {
  const source = await text('backend/src/jobs/index.ts');
  assert.match(source, /cleanupExpiredMultipartUploads/);
  assert.match(source, /abortCancelledMultipartUploads/);
  assert.match(source, /processNormalDeletions/);
  assert.match(source, /processOrphanDeletions/);
  assert.match(source, /claim_storage_account_cleanup/);
  assert.match(source, /claim_storage_account_auth_deletion/);
  assert.match(source, /q\.used_bytes <> 0\s+or q\.reserved_bytes <> 0/);
  assert.match(source, /export async function processStorageAccountCleanup\(auth = authService\)/);
  assert.match(source, /await auth\.deleteUser\(account\.user_id\)/);
});

test('Cloudflare Worker rejects unsigned URLs and uses private no-store caching', async () => {
  const source = await text('cloudflare-worker/src/index.ts');
  assert.match(source, /Unauthorized/);
  assert.match(source, /private, no-store/);
  assert.match(source, /request\.headers\.get\('Range'\)/);
  assert.match(source, /allowedCorsOrigin/);
  assert.doesNotMatch(source, /Access-Control-Allow-Origin['"]:?\s*['"]\*/);
  assert.match(source, /Access-Control-Allow-Headers.*Range/);
  assert.match(source, /Access-Control-Expose-Headers/);
  assert.match(source, /request\.method === 'HEAD'/);
});

test('Cloudflare Worker GET, HEAD, OPTIONS and Range enforce exact-origin CORS and authorization', async () => {
  const { createHmac } = await import('node:crypto');
  const workerModule = await import(
    new URL('../../../cloudflare-worker/src/index.ts', import.meta.url).href
  ) as { default: { fetch: (request: Request, env: Record<string, string>) => Promise<Response> } };
  const worker = workerModule.default;
  const secret = 'test-worker-signing-secret';
  const allowedOrigin = 'https://app.example.test';
  const disallowedOrigin = 'https://attacker.example.test';
  const env = {
    CLOUDFLARE_FILE_SIGNING_SECRET: secret,
    STUDYPATH_API_URL: 'https://api.example.test',
    B2_S3_ENDPOINT: 'https://s3.test-region.backblazeb2.com',
    B2_BUCKET: 'private-test-bucket',
    B2_REGION: 'test-region',
    B2_APPLICATION_KEY_ID: 'test-key-id',
    B2_APPLICATION_KEY: 'test-key',
    STUDYPATH_ALLOWED_ORIGINS: `${allowedOrigin},http://localhost:5173`,
  };
  const payloadEncoded = Buffer.from(JSON.stringify({
    fileId: 42,
    subject: '11111111-1111-1111-1111-111111111111',
    key: '11111111-1111-1111-1111-111111111111/test-object.bin',
    name: 'test.bin',
    mime: 'application/octet-stream',
    expires: Math.floor(Date.now() / 1000) + 300,
  })).toString('base64url');
  const signature = createHmac('sha256', secret).update(payloadEncoded).digest('base64url');
  const token = `${payloadEncoded}.${signature}`;
  const originalFetch = globalThis.fetch;

  try {
    const allowedOptions = await worker.fetch(
      new Request('https://files.example.test/file/42?t=test', {
        method: 'OPTIONS',
        headers: { Origin: allowedOrigin, 'Access-Control-Request-Headers': 'Range' },
      }),
      env,
    );
    assert.equal(allowedOptions.status, 204);
    assert.equal(allowedOptions.headers.get('Access-Control-Allow-Origin'), allowedOrigin);
    assert.equal(allowedOptions.headers.get('Access-Control-Allow-Headers'), 'Range');
    assert.match(allowedOptions.headers.get('Access-Control-Expose-Headers') || '', /Content-Range/);

    const deniedOptions = await worker.fetch(
      new Request('https://files.example.test/file/42?t=test', {
        method: 'OPTIONS',
        headers: { Origin: disallowedOrigin },
      }),
      env,
    );
    assert.equal(deniedOptions.status, 403);
    assert.equal(deniedOptions.headers.get('Access-Control-Allow-Origin'), null);

    const unsigned = await worker.fetch(
      new Request('https://files.example.test/file/42', {
        headers: { Origin: allowedOrigin },
      }),
      env,
    );
    assert.equal(unsigned.status, 401);

    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const requestUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (requestUrl.includes('/api/storage/delivery-authorize/42')) {
        return new Response(JSON.stringify({ authorized: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (requestUrl.startsWith('https://s3.test-region.backblazeb2.com/')) {
        const method = init?.method || (input instanceof Request ? input.method : 'GET');
        return new Response(method === 'HEAD' ? null : 'test-content', {
          status: init?.headers instanceof Headers && init.headers.get('Range') ? 206 : 200,
          headers: method === 'HEAD'
            ? { 'Content-Length': '12', 'Content-Type': 'application/octet-stream' }
            : {
              'Content-Length': '12',
              'Content-Range': 'bytes 0-11/12',
              'Content-Type': 'application/octet-stream',
              ETag: '"test-etag"',
            },
        });
      }
      return new Response('unexpected', { status: 500 });
    }) as typeof fetch;

    const getResponse = await worker.fetch(
      new Request(`https://files.example.test/file/42?t=${token}`, {
        headers: { Origin: allowedOrigin },
      }),
      env,
    );
    assert.equal(getResponse.status, 200);
    assert.equal(getResponse.headers.get('Cache-Control'), 'private, no-store');
    assert.equal(getResponse.headers.get('Access-Control-Allow-Origin'), allowedOrigin);
    assert.equal(getResponse.headers.get('Vary'), 'Origin');

    const headResponse = await worker.fetch(
      new Request(`https://files.example.test/file/42?t=${token}`, {
        method: 'HEAD',
        headers: { Origin: allowedOrigin },
      }),
      env,
    );
    assert.equal(headResponse.status, 200);
    assert.equal(await headResponse.text(), '');

    const rangeResponse = await worker.fetch(
      new Request(`https://files.example.test/file/42?t=${token}`, {
        headers: { Origin: allowedOrigin, Range: 'bytes=0-11' },
      }),
      env,
    );
    assert.equal(rangeResponse.status, 206);
    assert.equal(rangeResponse.headers.get('Access-Control-Allow-Origin'), allowedOrigin);

    const invalidRange = await worker.fetch(
      new Request(`https://files.example.test/file/42?t=${token}`, {
        headers: { Origin: allowedOrigin, Range: 'items=0-11' },
      }),
      env,
    );
    assert.equal(invalidRange.status, 416);

    const unlistedGet = await worker.fetch(
      new Request(`https://files.example.test/file/42?t=${token}`, {
        headers: { Origin: disallowedOrigin },
      }),
      env,
    );
    assert.equal(unlistedGet.status, 200);
    assert.equal(unlistedGet.headers.get('Access-Control-Allow-Origin'), null);

    const unlistedHead = await worker.fetch(
      new Request(`https://files.example.test/file/42?t=${token}`, {
        method: 'HEAD',
        headers: { Origin: disallowedOrigin },
      }),
      env,
    );
    assert.equal(unlistedHead.status, 200);
    assert.equal(unlistedHead.headers.get('Access-Control-Allow-Origin'), null);

    const unlistedRange = await worker.fetch(
      new Request(`https://files.example.test/file/42?t=${token}`, {
        headers: { Origin: disallowedOrigin, Range: 'bytes=0-11' },
      }),
      env,
    );
    assert.equal(unlistedRange.status, 206);
    assert.equal(unlistedRange.headers.get('Access-Control-Allow-Origin'), null);
  } finally {
    globalThis.fetch = originalFetch;
  }
});
