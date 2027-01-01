import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import pg from 'pg';
import type { DbTransaction } from '../../src/db.js';
import { assertDisposableTestDatabaseUrl, assertDisposableTestPool } from '../helpers/test-database-safety.js';

type DeliveryPayload = {
  fileId: number;
  subject: string;
  key: string;
  expires: number;
};

const databaseUrl = assertDisposableTestDatabaseUrl(process.env.TEST_DATABASE_URL) || '';
const skip = databaseUrl ? false : 'set TEST_DATABASE_URL to the disposable PostgreSQL database';
const signingSecret = 'storage-delivery-authorization-test-secret';

function signPayload(payload: DeliveryPayload) {
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signature = createHmac('sha256', signingSecret).update(encoded).digest('base64url');
  return `${encoded}.${signature}`;
}

test('file delivery authorization enforces signatures and current PostgreSQL permissions', { skip }, async t => {
  const target = new URL(databaseUrl);
  assert.equal(target.protocol, 'postgresql:');
  assert.equal(target.hostname, '127.0.0.1');
  assert.equal(target.username, 'postgres');
  assert.ok(target.pathname.length > 1);

  const isolatedDotenvPath = join(tmpdir(), `studypath-no-dotenv-${randomUUID()}.env`);
  assert.equal(existsSync(isolatedDotenvPath), false);
  process.env.DOTENV_CONFIG_PATH = isolatedDotenvPath;
  process.env.NODE_ENV = 'test';
  process.env.DATABASE_URL = databaseUrl;
  process.env.DATABASE_SSL = 'false';
  process.env.STORAGE_PROVIDER = 'b2';
  process.env.B2_BUCKET = 'storage-verification-test-only';
  process.env.B2_REGION = 'eu-central-003';
  process.env.B2_ENDPOINT = 'https://s3.eu-central-003.backblazeb2.com';
  process.env.B2_APPLICATION_KEY_ID = 'storage-verification-test-key-id';
  process.env.B2_APPLICATION_KEY = 'storage-verification-test-key';
  process.env.CLOUDFLARE_FILE_SIGNING_SECRET = signingSecret;
  process.env.CLOUDFLARE_FILE_DOMAIN = 'https://files.example.test';

  const pool = new pg.Pool({
    connectionString: databaseUrl,
    ssl: false,
    max: 1,
  });
  await assertDisposableTestPool(pool, databaseUrl);
  let client: pg.PoolClient | undefined;
  let server: http.Server | undefined;
  let transactionStarted = false;
  let poolRegistered = false;
  let closePool: (() => Promise<void>) | undefined;
  let baseUrl = '';

  try {
    client = await pool.connect();
    const identity = await client.query(`
      select current_database() as database_name,
             host(inet_server_addr()) as server_address,
             inet_server_port() as server_port,
             current_user as database_user
    `);
    assert.equal(identity.rows[0].database_name, target.pathname.slice(1));
    assert.ok(typeof identity.rows[0].server_address === 'string');
    assert.ok(identity.rows[0].server_address.length > 0);
    assert.equal(identity.rows[0].database_user, 'postgres');

    const pendingAccountWork = await client.query(`
      select count(*)::int as count
        from public.storage_account_deletion
       where state in ('starting','waiting','cleanup')
          or (state='completed' and auth_deleted_at is null
              and (auth_delete_next_attempt_at is null or auth_delete_next_attempt_at <= now())
              and (auth_delete_lease_until is null or auth_delete_lease_until <= now()))
    `);
    assert.equal(Number(pendingAccountWork.rows[0].count), 0,
      'refusing to claim pre-existing account-deletion worker jobs in the disposable database');

    const pendingAborts = await client.query(`
      select count(*)::int as count
        from public.storage_upload_sessions
       where state in ('cancelled','expired')
         and provider_upload_id is not null
         and abort_requested_at is not null
         and abort_completed_at is null
    `);
    assert.equal(Number(pendingAborts.rows[0].count), 0,
      'refusing to claim pre-existing multipart abort jobs in the disposable database');

    await client.query('BEGIN');
    transactionStarted = true;
    const transaction: DbTransaction = {
      query: (text, params) => client!.query(text, params),
      rows: async (text, params) => (await client!.query(text, params)).rows,
      one: async (text, params) => (await client!.query(text, params)).rows[0] ?? null,
    };
    Object.defineProperty(pool, 'query', {
      configurable: true,
      value: client.query.bind(client),
    });

    const { __setPoolForTests, closePool: closeDatabasePool } = await import('../../src/db.js');
    closePool = closeDatabasePool;
    __setPoolForTests(pool);
    poolRegistered = true;

    const { makeFakes } = await import('../helpers/fakes.js');
    const fakes = makeFakes(pool);
    const { createApp } = await import('../../src/app.js');
    const { prepareStorageAccountCleanup } = await import('../../src/services/storage-account-cleanup.js');
    server = createApp(fakes).listen(0, '127.0.0.1');
    await new Promise<void>(resolve => server?.once('listening', resolve));
    const address = server.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${address.port}`;

    const runId = randomUUID();
    const createUser = async (label: string) => {
      const result = await client!.query(
        `insert into auth.users(id, email, raw_user_meta_data)
         values(gen_random_uuid(), $1, '{}'::jsonb) returning id`,
        [`storage-delivery-${runId}-${label}@example.test`],
      );
      return result.rows[0].id as string;
    };
    const createHttpUser = async (label: string) => {
      const email = `storage-delivery-http-${runId}-${label}@example.test`;
      const username = `u${randomUUID().replace(/-/g, '').slice(0, 18)}`;
      const registered = await fakes.auth.signUp({
        email,
        password: 'disposable-test-password',
        fullName: `Storage ${label}`,
        username,
      });
      assert.ok(registered.userId);
      await client!.query(
        'update auth.users set email_confirmed_at=now() where id=$1',
        [registered.userId],
      );
      await client!.query(
        'update public.users set is_verified=true where id=$1',
        [registered.userId],
      );
      const session = await fakes.auth.login({ email, password: 'disposable-test-password' });
      return { id: registered.userId, token: session.token };
    };
    const ownerId = await createUser('owner');
    const sharedUserId = await createUser('shared');
    const strangerId = await createUser('stranger');

    const createFile = async (label: string, deletedAt: Date | null = null, sizeBytes = 128) => {
      const objectKey = `${ownerId}/${runId}-${label}.pdf`;
      const sha256 = createHash('sha256').update(`${runId}:${label}`).digest('hex');
      const result = await client!.query(
        `insert into public.files(
           owner_id, original_name, storage_key, mime_type, size_bytes, sha256,
           storage_provider, provider_object_id, verified_at, file_category, deleted_at
         )
         values($1, $2, $3, 'application/pdf', $6, $4,
                'b2', $3, now(), 'textbook', $5)
         returning id, status`,
        [ownerId, `${label}.pdf`, objectKey, sha256, deletedAt, sizeBytes],
      );
      return {
        id: Number(result.rows[0].id),
        objectKey,
        sha256,
        status: result.rows[0].status as string,
      };
    };

    const markValidatedAvailable = async (file: Awaited<ReturnType<typeof createFile>>) => {
      assert.equal(file.status, 'quarantined');
      await client!.query(
        `update public.files set status='ready', sha256=$2, verified_at=now()
         where id=$1`,
        [file.id, file.sha256],
      );
      await client!.query('delete from public.storage_scan_jobs where file_id=$1', [file.id]);
      const current = await client!.query('select status from public.files where id=$1', [file.id]);
      assert.equal(current.rows[0].status, 'ready');
    };

    const readyFile = await createFile('ready');
    await markValidatedAvailable(readyFile);
    const deletedFile = await createFile('deleted', new Date());
    await markValidatedAvailable(deletedFile);
    const quarantinedFile = await createFile('quarantined');

    const resource = await client.query(
      `insert into public.resources(type, title)
       values('book', $1) returning id`,
      [`Storage delivery test ${runId}`],
    );
    const tokenFor = (fileId: number, subject: string, key: string, expires = Math.floor(Date.now() / 1000) + 600) =>
      signPayload({ fileId, subject, key, expires });
    const requestAuthorization = (fileId: number, token: string) => fetch(
      `${baseUrl}/api/storage/delivery-authorize/${fileId}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ t: token }),
      },
    );
    const requestDownload = (fileId: number, token: string) => fetch(
      `${baseUrl}/api/storage/files/${fileId}/download`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    const expectAllowed = async (fileId: number, token: string) => {
      const response = await requestAuthorization(fileId, token);
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { authorized: true, fileId });
    };
    const expectDenied = async (fileId: number, token: string) => {
      const response = await requestAuthorization(fileId, token);
      assert.equal(response.status, 401);
      assert.deepEqual(await response.json(), { authorized: false });
    };
    const workerModule = await import(
      new URL('../../../cloudflare-worker/src/index.ts', import.meta.url).href
    );
    const worker = workerModule.default;
    const browserOrigin = 'https://app.example.test';
    const workerEnv = {
      CLOUDFLARE_FILE_SIGNING_SECRET: signingSecret,
      STUDYPATH_API_URL: baseUrl,
      B2_S3_ENDPOINT: 'https://s3.test-region.backblazeb2.com',
      B2_BUCKET: 'private-test-bucket',
      B2_REGION: 'test-region',
      B2_APPLICATION_KEY_ID: 'test-key-id',
      B2_APPLICATION_KEY: 'test-key',
      STUDYPATH_ALLOWED_ORIGINS: browserOrigin,
    };
    const b2Requests: Array<{ method: string; range: string | null }> = [];
    let largeStreamChunksEmitted = 0;
    const runWorker = async (
      fileId: number,
      token: string,
      method = 'GET',
      range?: string,
      origin = browserOrigin,
    ) => {
      const originalFetch = globalThis.fetch;
      globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const requestUrl = typeof input === 'string'
          ? input
          : input instanceof URL ? input.toString() : input.url;
        const target = new URL(requestUrl);
        if (target.origin === new URL(baseUrl).origin) return originalFetch(input, init);
        if (target.origin !== workerEnv.B2_S3_ENDPOINT) {
          throw new Error(`Unexpected outbound Worker request to ${target.origin}`);
        }

        const headers = init?.headers instanceof Headers
          ? init.headers
          : new Headers(init?.headers || {});
        const requestMethod = init?.method || (input instanceof Request ? input.method : 'GET');
        const requestedRange = headers.get('Range');
        b2Requests.push({ method: requestMethod, range: requestedRange });

        if (requestedRange === 'bytes=999-') {
          return new Response(null, {
            status: 416,
            headers: { 'Content-Range': 'bytes */128' },
          });
        }
        if (requestMethod === 'HEAD') {
          return new Response(null, {
            status: 200,
            headers: {
              'Content-Length': '128',
              'Content-Type': 'application/pdf',
              ETag: '"worker-etag"',
            },
          });
        }
        if (requestedRange) {
          return new Response(new Uint8Array(64), {
            status: 206,
            headers: {
              'Content-Length': '64',
              'Content-Range': 'bytes 0-63/128',
              'Content-Type': 'application/pdf',
              ETag: '"worker-range-etag"',
            },
          });
        }

        const isLarge = target.pathname.includes('large-stream');
        if (!isLarge) {
          return new Response(new Uint8Array(128), {
            status: 200,
            headers: {
              'Content-Length': '128',
              'Content-Type': 'application/pdf',
              ETag: '"worker-etag"',
            },
          });
        }

        const chunkCount = 20;
        const chunkSize = 1024 * 1024;
        let emitted = 0;
        const body = new ReadableStream<Uint8Array>({
          pull(controller) {
            if (emitted === chunkCount) {
              controller.close();
              return;
            }
            controller.enqueue(new Uint8Array(chunkSize));
            emitted++;
            largeStreamChunksEmitted = emitted;
          },
        });
        return new Response(body, {
          status: 200,
          headers: {
            'Content-Length': String(chunkCount * chunkSize),
            'Content-Type': 'application/pdf',
            ETag: '"worker-large-etag"',
          },
        });
      }) as typeof fetch;

      try {
        const url = new URL(`https://files.example.test/file/${fileId}`);
        if (token) url.searchParams.set('t', token);
        const headers = new Headers();
        if (origin) headers.set('Origin', origin);
        if (range) headers.set('Range', range);
        return await worker.fetch(new Request(url, { method, headers }), workerEnv);
      } finally {
        globalThis.fetch = originalFetch;
      }
    };
    const setDeletionState = async (userId: string, state: string) => {
      const needsLease = ['starting', 'waiting', 'cleanup'].includes(state);
      await client!.query(`
        update public.storage_account_deletion
           set state=$2,
               lease_owner=case when $3 then $4 else null end,
               lease_generation=lease_generation + case when $3 then 1 else 0 end,
               lease_token=case when $3 then $5::uuid else null end,
               lease_until=case when $3 then now()+interval '5 minutes' else null end,
               completed_at=case when $2='completed' then now() else null end,
               failed_at=case when $2='failed' then now() else null end,
               updated_at=now()
         where user_id=$1
      `, [
        userId,
        state,
        needsLease,
        `delivery-auth-state-${runId}`,
        needsLease ? randomUUID() : null,
      ]);
    };

    const ownerToken = tokenFor(readyFile.id, ownerId, readyFile.objectKey);
    const sharedToken = tokenFor(readyFile.id, sharedUserId, readyFile.objectKey);

    await t.test('allows the owner to access a READY B2 file', async () => {
      await expectAllowed(readyFile.id, ownerToken);
    });

    await t.test('Express multipart upload uses PostgreSQL state and provider-confirmed parts', async () => {
      const { BackblazeB2StorageAdapter } =
        await import('../../src/storage/adapters/BackblazeB2StorageAdapter.js');
      const prototype = BackblazeB2StorageAdapter.prototype;
      const originalMethods = {
        createMultipartUpload: prototype.createMultipartUpload,
        createPartUploadUrl: prototype.createPartUploadUrl,
        listMultipartParts: prototype.listMultipartParts,
        completeMultipartUpload: prototype.completeMultipartUpload,
        getObjectMetadata: prototype.getObjectMetadata,
        getObjectStream: prototype.getObjectStream,
        abortMultipartUpload: prototype.abortMultipartUpload,
      };
      const providerParts: Array<{ partNumber: number; sizeBytes: number; etag: string }> = [];
      let completedSize = 0;
      let providerUploadId = '';

      prototype.createMultipartUpload = async input => {
        providerUploadId = `disposable-http-upload-${runId}`;
        return {
          sessionId: input.metadata.objectKey,
          providerUploadId,
          objectKey: input.metadata.objectKey,
          expiresAt: input.expiresAt,
        };
      };
      prototype.createPartUploadUrl = async input => ({
        url: `https://b2.invalid/part/${input.partNumber}`,
        partNumber: input.partNumber,
        expiresAt: new Date(Date.now() + 60_000),
      });
      prototype.listMultipartParts = async input => {
        assert.equal(input.providerUploadId, providerUploadId);
        return providerParts;
      };
      prototype.completeMultipartUpload = async input => {
        completedSize = input.metadata.sizeBytes;
        return {
          object: {
            objectKey: input.objectKey,
            sizeBytes: input.metadata.sizeBytes,
            mimeType: input.metadata.mimeType,
          },
          completedAt: new Date(),
        };
      };
      prototype.getObjectMetadata = async objectKey => completedSize
        ? { objectKey, sizeBytes: completedSize, mimeType: 'application/pdf' }
        : null;
      // The finished upload is read back to check its contents.
      prototype.getObjectStream = async function (objectKey) {
        assert.ok(objectKey);
        return (async function* () {
          yield Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(completedSize - 9, 32)]);
        })();
      };
      prototype.abortMultipartUpload = async () => {};

      // A database error here must not stop the tests that follow in the same transaction.
      await client!.query('SAVEPOINT multipart_http');
      let finished = false;
      try {
        const uploadUser = await createHttpUser('multipart-http');
        const initiation = await fetch(`${baseUrl}/api/storage/uploads/initiate`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${uploadUser.token}`,
            'Content-Type': 'application/json',
            'Idempotency-Key': `multipart-http-${runId}`,
          },
          body: JSON.stringify({
            category: 'textbook',
            fileName: 'multipart-http.pdf',
            mimeType: 'application/pdf',
            sizeBytes: 128,
          }),
        });
        assert.equal(initiation.status, 201);
        const session = await initiation.json() as { uploadId: string; objectKey: string; partSizeBytes: number; retries: number };
        assert.equal(session.partSizeBytes, 10 * 1024 * 1024);
        assert.equal(session.retries, 3);

        const partUrl = await fetch(`${baseUrl}/api/storage/uploads/${session.uploadId}/parts`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${uploadUser.token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ partNumber: 1, partSizeBytes: 128, isLast: 1 }),
        });
        assert.equal(partUrl.status, 200);
        assert.match((await partUrl.json() as { url: string }).url, /^https:\/\/b2\.invalid\//);

        providerParts.push({ partNumber: 1, sizeBytes: 128, etag: '"multipart-http-etag"' });
        const recordedPart = await fetch(
          `${baseUrl}/api/storage/uploads/${session.uploadId}/parts/1`,
          {
            method: 'POST',
            headers: {
              Authorization: `Bearer ${uploadUser.token}`,
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({ sizeBytes: 128, etag: '"multipart-http-etag"' }),
          },
        );
        assert.equal(recordedPart.status, 200);

        const status = await fetch(`${baseUrl}/api/storage/uploads/${session.uploadId}/status`, {
          headers: { Authorization: `Bearer ${uploadUser.token}` },
        });
        assert.equal(status.status, 200);
        const statusBody = await status.json() as {
          uploadedParts: Array<{ part_number: number; size_bytes: number; etag: string; sha256: string | null }>;
        };
        assert.deepEqual(statusBody.uploadedParts.map(({ part_number, size_bytes, etag, sha256 }) => ({
          part_number, size_bytes, etag, sha256,
        })), [{
          part_number: 1,
          size_bytes: 128,
          etag: '"multipart-http-etag"',
          sha256: null,
        }]);

        const completion = await fetch(`${baseUrl}/api/storage/uploads/${session.uploadId}/complete`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${uploadUser.token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            parts: [{ partNumber: 1, sizeBytes: 128, etag: '"multipart-http-etag"' }],
          }),
        });
        assert.equal(completion.status, 200);
        const completed = await completion.json() as { fileId: number; state: string };
        assert.equal(completed.state, 'available');
        assert.equal(completedSize, 128);

        const file = await client!.query(
          'select owner_id, storage_key, storage_provider, status from public.files where id=$1',
          [completed.fileId],
        );
        assert.deepEqual(file.rows[0], {
          owner_id: uploadUser.id,
          storage_key: session.objectKey,
          storage_provider: 'b2',
          status: 'ready',
        });
        finished = true;
      } finally {
        if (!finished) await client!.query('ROLLBACK TO SAVEPOINT multipart_http');
        prototype.createMultipartUpload = originalMethods.createMultipartUpload;
        prototype.createPartUploadUrl = originalMethods.createPartUploadUrl;
        prototype.listMultipartParts = originalMethods.listMultipartParts;
        prototype.completeMultipartUpload = originalMethods.completeMultipartUpload;
        prototype.getObjectMetadata = originalMethods.getObjectMetadata;
        prototype.getObjectStream = originalMethods.getObjectStream;
        prototype.abortMultipartUpload = originalMethods.abortMultipartUpload;
      }
    });

    await t.test('Worker rechecks Express authorization and streams GET, HEAD, Range, and CORS', async () => {
      const preflight = await runWorker(readyFile.id, '', 'OPTIONS');
      assert.equal(preflight.status, 204);
      assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), browserOrigin);
      assert.match(preflight.headers.get('Access-Control-Allow-Methods') || '', /GET/);

      const get = await runWorker(readyFile.id, ownerToken);
      assert.equal(get.status, 200);
      assert.equal(get.headers.get('Cache-Control'), 'private, no-store');
      assert.equal(get.headers.get('ETag'), '"worker-etag"');
      assert.match(get.headers.get('Access-Control-Expose-Headers') || '', /ETag/);
      assert.equal(get.headers.get('Access-Control-Allow-Origin'), browserOrigin);

      const head = await runWorker(readyFile.id, ownerToken, 'HEAD');
      assert.equal(head.status, 200);
      assert.equal(head.headers.get('Content-Length'), '128');
      assert.equal(await head.text(), '');

      const ranged = await runWorker(readyFile.id, ownerToken, 'GET', 'bytes=0-63');
      assert.equal(ranged.status, 206);
      assert.equal(ranged.headers.get('Content-Range'), 'bytes 0-63/128');

      const unsatisfiableRange = await runWorker(readyFile.id, ownerToken, 'GET', 'bytes=999-');
      assert.equal(unsatisfiableRange.status, 416);
      assert.equal(unsatisfiableRange.headers.get('Content-Range'), 'bytes */128');

      const b2RequestCount = b2Requests.length;
      const expired = await runWorker(
        readyFile.id,
        tokenFor(readyFile.id, ownerId, readyFile.objectKey, Math.floor(Date.now() / 1000) - 1),
      );
      assert.equal(expired.status, 401);
      assert.equal(b2Requests.length, b2RequestCount, 'expired signatures must not reach B2');
    });

    await t.test('Worker streams a 20 MiB B2 response without buffering it first', async () => {
      const largeFile = await createFile('large-stream', null, 20 * 1024 * 1024);
      await markValidatedAvailable(largeFile);
      const response = await runWorker(
        largeFile.id,
        tokenFor(largeFile.id, ownerId, largeFile.objectKey),
      );
      assert.equal(response.status, 200);
      assert.ok(largeStreamChunksEmitted < 20, 'Worker should return before consuming the full B2 body');

      const reader = response.body?.getReader();
      assert.ok(reader);
      let totalBytes = 0;
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        totalBytes += value.byteLength;
      }
      assert.equal(totalBytes, 20 * 1024 * 1024);
    });

    await t.test('denies access when ownership no longer belongs to the signed subject', async () => {
      await client!.query('update public.files set owner_id=$2 where id=$1', [readyFile.id, sharedUserId]);
      await expectDenied(readyFile.id, ownerToken);
      await expectAllowed(readyFile.id, sharedToken);
      await client!.query('update public.files set owner_id=$2 where id=$1', [readyFile.id, ownerId]);
    });

    await t.test('denies owner access throughout account deletion and after completion or failure', async () => {
      for (const state of ['starting', 'waiting', 'cleanup', 'completed', 'failed']) {
        await setDeletionState(ownerId, state);
        await expectDenied(readyFile.id, ownerToken);
      }
      await setDeletionState(ownerId, 'inactive');
      await expectAllowed(readyFile.id, ownerToken);
    });

    await t.test('denies a signed subject with no account identity', async () => {
      await expectDenied(
        readyFile.id,
        tokenFor(readyFile.id, randomUUID(), readyFile.objectKey),
      );
    });

    await t.test('denies a user without a sharing relationship', async () => {
      await expectDenied(readyFile.id, sharedToken);
    });

    await client.query(
      `insert into public.user_resources(user_id, resource_id, file_id)
       values($1,$2,$3)`,
      [sharedUserId, resource.rows[0].id, readyFile.id],
    );

    await t.test('allows a shared user while the permission row exists', async () => {
      await expectAllowed(readyFile.id, sharedToken);
      const sharedDelivery = await runWorker(readyFile.id, sharedToken);
      assert.equal(sharedDelivery.status, 200);
    });

    const httpViewer = await createHttpUser('viewer');
    await client.query(
      `insert into public.user_resources(user_id, resource_id, file_id)
       values($1,$2,$3)`,
      [httpViewer.id, resource.rows[0].id, readyFile.id],
    );
    await t.test('download URL endpoint enforces sharing and current account state', async () => {
      const allowed = await requestDownload(readyFile.id, httpViewer.token);
      assert.equal(allowed.status, 200);
      const body = await allowed.json() as { url: string };
      assert.match(body.url, /^https:\/\/files\.example\.test\/file\//);

      await setDeletionState(httpViewer.id, 'cleanup');
      const denied = await requestDownload(readyFile.id, httpViewer.token);
      assert.equal(denied.status, 403);
      await setDeletionState(httpViewer.id, 'inactive');
    });
    await client.query(
      'delete from public.user_resources where user_id=$1 and resource_id=$2',
      [httpViewer.id, resource.rows[0].id],
    );

    await t.test('denies shared access while the account is in cleanup', async () => {
      await setDeletionState(sharedUserId, 'cleanup');
      await expectDenied(readyFile.id, sharedToken);
      await setDeletionState(sharedUserId, 'inactive');
      await expectAllowed(readyFile.id, sharedToken);
    });

    await client.query(
      'delete from public.user_resources where user_id=$1 and resource_id=$2',
      [sharedUserId, resource.rows[0].id],
    );

    await t.test('denies the same signed link after sharing permission is revoked', async () => {
      await expectDenied(readyFile.id, sharedToken);
      const b2RequestCount = b2Requests.length;
      const revokedDelivery = await runWorker(readyFile.id, sharedToken);
      assert.equal(revokedDelivery.status, 401);
      assert.equal(b2Requests.length, b2RequestCount, 'revoked permissions must prevent B2 access');
    });

    await t.test('continues to allow the owner after shared access is revoked', async () => {
      await expectAllowed(readyFile.id, ownerToken);
    });

    await t.test('denies a deleted file even when its status is READY', async () => {
      const result = await client!.query(
        'select status, deleted_at from public.files where id=$1',
        [deletedFile.id],
      );
      assert.equal(result.rows[0].status, 'ready');
      assert.ok(result.rows[0].deleted_at);
      await expectDenied(
        deletedFile.id,
        tokenFor(deletedFile.id, ownerId, deletedFile.objectKey),
      );
    });

    await t.test('denies a non-READY file', async () => {
      assert.equal(quarantinedFile.status, 'quarantined');
      await expectDenied(
        quarantinedFile.id,
        tokenFor(quarantinedFile.id, ownerId, quarantinedFile.objectKey),
      );
    });

    await t.test('denies an expired signature', async () => {
      await expectDenied(
        readyFile.id,
        tokenFor(readyFile.id, ownerId, readyFile.objectKey, Math.floor(Date.now() / 1000) - 1),
      );
    });

    await t.test('denies an invalid HMAC signature', async () => {
      const [payload, signature] = ownerToken.split('.');
      const alteredSignature = `${signature[0] === 'A' ? 'B' : 'A'}${signature.slice(1)}`;
      await expectDenied(readyFile.id, `${payload}.${alteredSignature}`);
    });

    await t.test('denies when the route file ID differs from the signed file ID', async () => {
      await expectDenied(readyFile.id + 1, ownerToken);
    });

    await t.test('denies when the signed object key differs from the stored key', async () => {
      await expectDenied(
        readyFile.id,
        tokenFor(readyFile.id, ownerId, `${ownerId}/${runId}-wrong.pdf`),
      );
    });

    await t.test('denies a validly signed token bound to an unrelated subject', async () => {
      await expectDenied(
        readyFile.id,
        tokenFor(readyFile.id, strangerId, readyFile.objectKey),
      );
    });

    const collection = await client.query(
      `insert into public.note_collections(user_id, course_code)
       values($1,$2) returning id`,
      [sharedUserId, `delivery-${runId}`],
    );
    await client.query(
      `insert into public.notes(collection_id, file_id, title)
       values($1,$2,$3)`,
      [collection.rows[0].id, readyFile.id, `Delivery test ${runId}`],
    );

    await t.test('allows a note attachment only for its current collection owner', async () => {
      await expectAllowed(readyFile.id, sharedToken);
      await expectDenied(readyFile.id, tokenFor(readyFile.id, strangerId, readyFile.objectKey));
      await client!.query(
        'update public.note_collections set user_id=$2 where id=$1',
        [collection.rows[0].id, strangerId],
      );
      await expectDenied(readyFile.id, sharedToken);
      await expectAllowed(readyFile.id, tokenFor(readyFile.id, strangerId, readyFile.objectKey));
    });

    const messageFile = await createFile('message');
    await markValidatedAvailable(messageFile);
    const conversation = await client.query(
      `insert into public.conversations(user_low_id, user_high_id)
       values(least($1::uuid,$2::uuid),greatest($1::uuid,$2::uuid)) returning id`,
      [ownerId, sharedUserId],
    );
    const message = await client.query(
      `insert into public.messages(conversation_id, sender_id, file_id)
       values($1,$2,$3) returning id`,
      [conversation.rows[0].id, ownerId, messageFile.id],
    );
    const messageParticipantToken = tokenFor(messageFile.id, sharedUserId, messageFile.objectKey);

    await t.test('allows current conversation participants and denies nonparticipants', async () => {
      await expectAllowed(messageFile.id, messageParticipantToken);
      await expectDenied(
        messageFile.id,
        tokenFor(messageFile.id, strangerId, messageFile.objectKey),
      );
    });

    await t.test('revokes message attachment access for blocks in either direction', async () => {
      await client!.query(
        'insert into public.blocks(blocker_id, blocked_id) values($1,$2)',
        [sharedUserId, ownerId],
      );
      await expectDenied(messageFile.id, messageParticipantToken);
      await client!.query(
        'delete from public.blocks where blocker_id=$1 and blocked_id=$2',
        [sharedUserId, ownerId],
      );
      await client!.query(
        'insert into public.blocks(blocker_id, blocked_id) values($1,$2)',
        [ownerId, sharedUserId],
      );
      await expectDenied(messageFile.id, messageParticipantToken);
      await client!.query(
        'delete from public.blocks where blocker_id=$1 and blocked_id=$2',
        [ownerId, sharedUserId],
      );
    });

    await t.test('revokes message attachment access when the message is removed', async () => {
      await client!.query('update public.messages set is_removed=true where id=$1', [message.rows[0].id]);
      await expectDenied(messageFile.id, messageParticipantToken);
    });

    const questionFile = await createFile('question');
    await markValidatedAvailable(questionFile);
    const creator = await client.query(
      'insert into public.creators(name) values($1) returning id',
      [`Storage delivery ${runId}`],
    );
    const course = await client.query(
      'insert into public.courses(title, slug, created_by) values($1,$2,$3) returning id',
      [`Storage delivery ${runId}`, `storage-delivery-${runId}`, ownerId],
    );
    const playlist = await client.query(
      `insert into public.playlists(course_id, creator_id, title, url)
       values($1,$2,$3,$4) returning id`,
      [course.rows[0].id, creator.rows[0].id, `Storage delivery ${runId}`, `https://example.test/${runId}`],
    );
    const question = await client.query(
      `insert into public.questions(
         playlist_id, author_id, attachment_file_id, title, body
       ) values($1,$2,$3,$4,$5) returning id`,
      [playlist.rows[0].id, ownerId, questionFile.id, 'Question attachment', 'Delivery authorization test'],
    );
    const questionViewerToken = tokenFor(questionFile.id, strangerId, questionFile.objectKey);

    await t.test('allows an authenticated non-author to access a visible question attachment', async () => {
      await expectAllowed(questionFile.id, questionViewerToken);
      const download = await requestDownload(questionFile.id, httpViewer.token);
      assert.equal(download.status, 200);
    });

    await t.test('revokes question attachment access when the question is removed', async () => {
      await client!.query('update public.questions set is_removed=true where id=$1', [question.rows[0].id]);
      await expectDenied(questionFile.id, questionViewerToken);
      const download = await requestDownload(questionFile.id, httpViewer.token);
      assert.equal(download.status, 403);
    });

    await t.test('account cleanup cancels active multipart sessions and waits for abort completion', async () => {
      const pendingAbort = await client!.query(`
        select count(*)::int as count
          from public.storage_upload_sessions
         where state in ('cancelled','expired')
           and provider_upload_id is not null
           and abort_requested_at is not null
           and abort_completed_at is null
      `);
      assert.equal(Number(pendingAbort.rows[0].count), 0,
        'refusing to claim pre-existing multipart abort jobs in the disposable database');

      const cleanupUserId = await createUser('cleanup');
      const uploadSessionId = randomUUID();
      const workerId = `delivery-cleanup-upload-${runId}`;
      const upload = await client!.query(
        `select * from public.reserve_storage_upload_session(
          $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12
        )`,
        [
          uploadSessionId,
          cleanupUserId,
          `account-cleanup-${runId}`,
          `${cleanupUserId}/${runId}-pending.pdf`,
          'pending.pdf',
          'application/pdf',
          'textbook',
          128,
          null,
          'b2',
          workerId,
          new Date(Date.now() + 15 * 60 * 1000),
        ],
      );
      const uploadLease = upload.rows[0];
      const multipartStarted = await client!.query(
        `select public.record_storage_multipart_upload_id($1,$2,$3,$4,$5,$6) as recorded`,
        [
          uploadSessionId,
          cleanupUserId,
          workerId,
          uploadLease.lease_generation,
          uploadLease.lease_token,
          `disposable-upload-${runId}`,
        ],
      );
      assert.equal(multipartStarted.rows[0].recorded, true);

      const deletionOwner = `account-deletion-request:${runId}`;
      const deletionLeaseResult = await client!.query(
        'select * from public.start_storage_account_deletion($1,$2,$3)',
        [cleanupUserId, deletionOwner, 300],
      );
      const deletionLease = deletionLeaseResult.rows[0];
      await prepareStorageAccountCleanup(transaction, cleanupUserId, {
        owner: deletionLease.lease_owner,
        generation: deletionLease.lease_generation,
        token: deletionLease.lease_token,
      });

      const cancelled = await client!.query(
        `select state, reserved_bytes, abort_requested_at, abort_completed_at
           from public.storage_upload_sessions where id=$1`,
        [uploadSessionId],
      );
      assert.equal(cancelled.rows[0].state, 'cancelled');
      assert.equal(Number(cancelled.rows[0].reserved_bytes), 128);
      assert.ok(cancelled.rows[0].abort_requested_at);
      assert.equal(cancelled.rows[0].abort_completed_at, null);
      const releasedQuota = await client!.query(
        'select reserved_bytes from public.storage_quotas where user_id=$1',
        [cleanupUserId],
      );
      assert.equal(Number(releasedQuota.rows[0].reserved_bytes), 0);

      await client!.query('SAVEPOINT incomplete_abort_guard');
      await assert.rejects(
        client!.query(`
          update public.storage_account_deletion
             set state='completed', lease_owner=NULL, lease_token=NULL,
                 lease_until=NULL, completed_at=now()
           where user_id=$1
        `, [cleanupUserId]),
        /Storage upload cleanup remains incomplete/,
      );
      await client!.query('ROLLBACK TO SAVEPOINT incomplete_abort_guard');
      await client!.query('RELEASE SAVEPOINT incomplete_abort_guard');

      const abortClaim = await client!.query(
        'select * from public.claim_storage_multipart_abort($1,$2,$3)',
        [`delivery-cleanup-abort-${runId}`, 300, 10],
      );
      assert.equal(abortClaim.rows.length, 1);
      assert.equal(abortClaim.rows[0].session_id, uploadSessionId);
      const abortFinished = await client!.query(
        'select public.finish_storage_multipart_abort($1,$2,$3,$4,NULL) as finished',
        [
          abortClaim.rows[0].session_id,
          `delivery-cleanup-abort-${runId}`,
          abortClaim.rows[0].lease_generation,
          abortClaim.rows[0].lease_token,
        ],
      );
      assert.equal(abortFinished.rows[0].finished, true);

      const completed = await client!.query(
        'select public.complete_storage_account_deletion($1,$2,$3,$4) as completed',
        [
          cleanupUserId,
          deletionLease.lease_owner,
          deletionLease.lease_generation,
          deletionLease.lease_token,
        ],
      );
      assert.equal(completed.rows[0].completed, true);
    });

    await t.test('account deletion HTTP route and scheduled cleanup worker cancel uploads safely', async () => {
      const deletionUser = await createHttpUser('route-deletion');
      const uploadSessionId = randomUUID();
      const workerId = `delivery-route-deletion-${runId}`;
      const upload = await client!.query(
        `select * from public.reserve_storage_upload_session(
          $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12
        )`,
        [
          uploadSessionId,
          deletionUser.id,
          `account-deletion-route-${runId}`,
          `${deletionUser.id}/${runId}-route-deletion.pdf`,
          'route-deletion.pdf',
          'application/pdf',
          'textbook',
          128,
          null,
          'b2',
          workerId,
          new Date(Date.now() + 15 * 60 * 1000),
        ],
      );
      const uploadLease = upload.rows[0];
      const multipartStarted = await client!.query(
        'select public.record_storage_multipart_upload_id($1,$2,$3,$4,$5,$6) as recorded',
        [
          uploadSessionId,
          deletionUser.id,
          workerId,
          uploadLease.lease_generation,
          uploadLease.lease_token,
          `disposable-route-upload-${runId}`,
        ],
      );
      assert.equal(multipartStarted.rows[0].recorded, true);

      const originalConnect = pool.connect;
      let savepointGeneration = 0;
      Object.defineProperty(pool, 'connect', {
        configurable: true,
        value: async () => {
          const savepoint = `storage_route_tx_${++savepointGeneration}`;
          return {
            query: async (text: string, params?: unknown[]) => {
              const command = text.trim().toUpperCase();
              if (command === 'BEGIN') return client!.query(`SAVEPOINT ${savepoint}`);
              if (command === 'COMMIT') return client!.query(`RELEASE SAVEPOINT ${savepoint}`);
              if (command === 'ROLLBACK') {
                await client!.query(`ROLLBACK TO SAVEPOINT ${savepoint}`);
                return client!.query(`RELEASE SAVEPOINT ${savepoint}`);
              }
              return client!.query(text, params);
            },
            release() {},
          };
        },
      });

      try {
        const deletionResponse = await fetch(`${baseUrl}/api/me/account`, {
          method: 'DELETE',
          headers: {
            Authorization: `Bearer ${deletionUser.token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ password: 'disposable-test-password' }),
        });
        assert.equal(deletionResponse.status, 202);
        assert.deepEqual(await deletionResponse.json(), { ok: true, state: 'cleanup' });

        const cancelled = await client!.query(
          `select state, abort_requested_at, abort_completed_at
             from public.storage_upload_sessions where id=$1`,
          [uploadSessionId],
        );
        assert.equal(cancelled.rows[0].state, 'cancelled');
        assert.ok(cancelled.rows[0].abort_requested_at);
        assert.equal(cancelled.rows[0].abort_completed_at, null);

        const { abortCancelledMultipartUploads, processStorageAccountCleanup } =
          await import('../../src/jobs/index.js');
        const abortedSessions: string[] = [];
        const abortedCount = await abortCancelledMultipartUploads(async session => {
          assert.equal(session.provider, 'b2');
          assert.equal(session.object_key, `${deletionUser.id}/${runId}-route-deletion.pdf`);
          assert.equal(session.provider_upload_id, `disposable-route-upload-${runId}`);
          abortedSessions.push(session.session_id);
        });
        assert.equal(abortedCount, 1);
        assert.deepEqual(abortedSessions, [uploadSessionId]);

        const abortCompletion = await client!.query(
          'select abort_completed_at from public.storage_upload_sessions where id=$1',
          [uploadSessionId],
        );
        assert.ok(abortCompletion.rows[0].abort_completed_at);

        const processedCount = await processStorageAccountCleanup(fakes.auth);
        assert.ok(processedCount >= 1);
        const authUser = await client!.query(
          'select 1 from auth.users where id=$1',
          [deletionUser.id],
        );
        assert.equal(authUser.rowCount, 0, 'scheduled cleanup should delete the disposable Auth user last');
      } finally {
        Object.defineProperty(pool, 'connect', {
          configurable: true,
          value: originalConnect,
        });
      }
    });
  } finally {
    try {
      if (server) {
        await new Promise<void>((resolve, reject) => {
          server!.close(error => error ? reject(error) : resolve());
        });
      }
    } finally {
      try {
        if (client && transactionStarted) await client.query('ROLLBACK');
      } finally {
        client?.release();
        if (poolRegistered && closePool) await closePool();
        else await pool.end();
      }
    }
  }
});
