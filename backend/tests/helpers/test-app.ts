// Shared start-up for the route tests: the real Express app on the disposable PostgreSQL database,
// with sign-in and file storage replaced by the in-memory fakes.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import type http from 'node:http';
import type { AddressInfo } from 'node:net';
import pg from 'pg';
import { assertDisposableTestDatabaseUrl, assertDisposableTestPool } from './test-database-safety.js';

export const TEST_DB = assertDisposableTestDatabaseUrl(process.env.TEST_DATABASE_URL);
export const skip = TEST_DB ? false : 'set TEST_DATABASE_URL to run these tests';

export const PDF = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\n%%EOF');
export const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);
/** Different bytes every time, so the app does not treat two files as identical. */
export const uniquePdf = () => Buffer.concat([PDF, Buffer.from(`\n% ${randomBytes(12).toString('hex')}`)]);

/** Settings are read once, when src/config.ts is first imported, so this must run before any src import.
 *  Empty values win over backend/.env: the tests can never reach a real service. */
export function useTestSettings(overrides: Record<string, string> = {}) {
  Object.assign(process.env, {
    NODE_ENV: 'test',
    DATABASE_URL: TEST_DB ?? '',
    DATABASE_SSL: 'false',
    STORAGE_PROVIDER: 'supabase',
    SUPABASE_URL: '', SUPABASE_ANON_KEY: '', SUPABASE_SERVICE_ROLE_KEY: '',
    B2_APPLICATION_KEY_ID: '', B2_APPLICATION_KEY: '', B2_BUCKET: '',
    CLOUDFLARE_FILE_DOMAIN: '', CLOUDFLARE_FILE_SIGNING_SECRET: '',
    BREVO_API_KEY: '', AI_API_URL: '', AI_API_KEY: '', COURSE_AI_API_KEY: '', GROQ_API_KEY: '',
    YOUTUBE_API_KEY: '', GIPHY_API_KEY: '',
    KEY_PROVIDER: 'env',
    CHAT_ENCRYPTION_KEYS: `v1:${randomBytes(32).toString('base64')}`,
    CHAT_ENCRYPTION_ACTIVE_VERSION: 'v1',
    NOTES_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
  }, overrides);
}

export const fileForm = (name: string, bytes: Buffer, extra: Record<string, string> = {}, field = 'file') => {
  const form = new FormData();
  form.append(field, new Blob([Uint8Array.from(bytes)]), name);
  for (const [key, value] of Object.entries(extra)) form.append(key, value);
  return form;
};

type CallOptions = { token?: string; body?: unknown; form?: FormData; headers?: Record<string, string> };
export type TestUser = { id: string; token: string; username: string; email: string };

export async function startTestApp({ port = 0 } = {}) {
  const pool = new pg.Pool({ connectionString: TEST_DB, max: 4 });
  await assertDisposableTestPool(pool, TEST_DB);
  (await import('../../src/db.js')).__setPoolForTests(pool);
  await (await import('./reset-integration-database.js')).resetIntegrationDatabase(pool);
  const fakes = (await import('./fakes.js')).makeFakes(pool);
  const { createApp } = await import('../../src/app.js');
  const server: http.Server = createApp(fakes).listen(port, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;

  async function call(method: string, path: string, { token, body, form, headers = {} }: CallOptions = {}) {
    const res = await fetch(base + path, {
      method,
      headers: {
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...headers,
      },
      body: form ?? (body !== undefined ? JSON.stringify(body) : undefined),
    });
    return { status: res.status, data: await res.json().catch(() => ({})) as any };
  }

  /** Calls the API, checks the status and returns the answer. */
  async function ok(status: number, method: string, path: string, options: CallOptions = {}) {
    const r = await call(method, path, options);
    assert.equal(r.status, status, `${method} ${path}: ${JSON.stringify(r.data)}`);
    return r.data;
  }

  async function signUp(username: string, { admin = false } = {}): Promise<TestUser> {
    const email = `${username}@test.dev`, password = 'passw0rdX!';
    await ok(201, 'POST', '/auth/register', { body: { username, email, password } });
    await ok(200, 'POST', '/auth/verify', { body: { email, code: '123456' } });
    if (admin) await pool.query(`update users set role='admin' where email=$1`, [email]);
    const { token } = await ok(200, 'POST', '/auth/login', { body: { email, password } });
    return { id: (await ok(200, 'GET', '/me', { token })).id, token, username, email };
  }

  /** `from` sends a message request and `to` accepts it. */
  async function connect(from: TestUser, to: TestUser) {
    await ok(201, 'POST', `/messages/${to.id}`, { token: from.token, body: { body: 'Hello, can we connect?' } });
    await ok(200, 'PATCH', `/message-requests/${from.id}`, { token: to.token, body: { action: 'accept' } });
  }

  const close = async () => {
    await new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); });
    await pool.end();
  };
  return { pool, fakes, base, call, ok, signUp, connect, close };
}
export type TestApp = Awaited<ReturnType<typeof startTestApp>>;
