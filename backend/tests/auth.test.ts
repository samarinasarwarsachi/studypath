import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import authRoutes from '../src/routes/auth.js';
import { makeAuthMiddleware } from '../src/middleware/auth.js';
import { errorHandler } from '../src/middleware/errors.js';
import * as v from '../src/middleware/validate.js';
import { __setPoolForTests } from '../src/db.js';

// Stands in for the database, so these tests never connect to the one in .env.
// It only knows the resend cooldown: every other query finds nothing.
const resendTaken = new Set<string>();
__setPoolForTests({
  async query(sql: string, [emailHash]: string[] = []) {
    const free = /^\s*insert into auth_verification_attempts\(email_hash, resend_available_at\)/.test(sql) && !resendTaken.has(emailHash);
    if (free) resendTaken.add(emailHash);
    const rows = free ? [{ resend_available_at: new Date() }] : [];
    return { rows, rowCount: rows.length };
  },
  async end() {},
} as any);

const signupNotices: string[] = [];
const fakeAuth = {
  async signUp({ email }: { email: string }) {
    if (email === 'used@example.com') return { userId: null, existing: true };
    return { userId: '11111111-1111-1111-1111-111111111111', existing: false };
  },
  async startSignupCooldown() {},
  async claimExistingSignupNotification() { return true; },
  async notifyExistingSignupAttempt({ email }: { email: string }) { signupNotices.push(email); },
  async verifySignup() {},
  async resend() {},
  async login({ email }: { email: string; password: string }) {
    if (email === 'verified@example.com') {
      return {
        token: 'test-access-token',
        refresh_token: 'test-refresh-token',
        expires_at: 2000000000,
        userId: '11111111-1111-1111-1111-111111111111',
      };
    }
    throw Object.assign(new Error('Invalid credentials'), { status: 401 });
  },
  async refresh({ refreshToken }: { refreshToken: string }) {
    if (refreshToken === 'valid-refresh-token') {
      return {
        token: 'rotated-access-token',
        refresh_token: 'valid-refresh-token',
        expires_at: 2000000000,
      };
    }
    throw Object.assign(new Error('Session expired, please sign in again'), { status: 401 });
  },
  async logout() {},
  async verifyToken(token: string) {
    if (token === 'valid-access-token') return { id: '11111111-1111-1111-1111-111111111111' };
    return null;
  },
  async forgotPassword() {},
  async resetPassword() {},
};

async function startAuthApp() {
  const app = express();
  app.use(express.json());
  app.use(authRoutes({ auth: fakeAuth as any }));
  app.use(errorHandler);
  const server = app.listen(0);
  await new Promise<void>(resolve => server.once('listening', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Test server did not start');
  return { server, base: `http://127.0.0.1:${address.port}` };
}

async function post(base: string, path: string, body: unknown, token?: string) {
  const res = await fetch(base + path, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

test('AUTH-VAL-001 password policy matches the UI and backend', () => {
  assert.throws(() => v.password('short'));
  assert.throws(() => v.password('allletters'));
  assert.throws(() => v.password('nospecial123'));
  assert.equal(v.password('Valid123!'), 'Valid123!');
  assert.throws(() => v.password('a'.repeat(65)));
});

test('AUTH-VAL-002 email, username, and OTP validation', () => {
  assert.equal(v.email('  Student@Example.com  '), 'student@example.com');
  assert.throws(() => v.email('missing-at.example'));
  assert.throws(() => v.username('bad name'));
  assert.equal(v.code('123456'), '123456');
  assert.throws(() => v.code('12345'));
  assert.throws(() => v.code('12a456'));
});

test('AUTH-REG-001 valid registration is accepted and a duplicate email gets the same answer', async t => {
  const { server, base } = await startAuthApp();
  t.after(() => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())));

  const valid = await post(base, '/auth/register', {
    full_name: 'Test Student',
    email: 'new@example.com',
    password: 'Valid123!',
  });
  assert.equal(valid.status, 201);
  assert.equal(valid.body.ok, true);

  const duplicate = await post(base, '/auth/register', {
    full_name: 'Test Student',
    email: 'used@example.com',
    password: 'Valid123!',
  });
  assert.equal(duplicate.status, 201, 'the answer does not reveal who has an account');
  assert.deepEqual(duplicate.body, valid.body);
  assert.deepEqual(signupNotices, ['used@example.com'], 'only the owner of the account is told by e-mail');
});

test('AUTH-REG-002 registration rejects missing and malformed fields', async t => {
  const { server, base } = await startAuthApp();
  t.after(() => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())));

  const cases = [
    { body: { email: 'new@example.com', password: 'Valid123!' }, status: 400 },
    { body: { full_name: 'Test Student', password: 'Valid123!' }, status: 400 },
    { body: { full_name: 'Test Student', email: 'new@example.com' }, status: 400 },
    { body: { full_name: 'Test Student', email: 'invalid-email', password: 'Valid123!' }, status: 400 },
    { body: { full_name: 'Test Student', email: 'new@example.com', password: 'short' }, status: 400 },
  ];

  for (const item of cases) {
    const response = await post(base, '/auth/register', item.body);
    assert.equal(response.status, item.status);
  }
});

test('AUTH-OTP-001 resend and unknown resend use the existing public behavior', async t => {
  const { server, base } = await startAuthApp();
  t.after(() => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())));

  const known = await post(base, '/auth/resend', { email: 'verified@example.com' });
  const unknown = await post(base, '/auth/resend', { email: 'unknown@example.com' });
  assert.equal(known.status, 200);
  assert.equal(unknown.status, 200);
  assert.deepEqual(known.body, unknown.body);
  const again = await post(base, '/auth/resend', { email: 'verified@example.com' });
  assert.equal(again.status, 429, 'a second code has to wait');
  assert.equal(again.body.code, 'RESEND_COOLDOWN');
});

test('AUTH-SESSION-001 refresh accepts a valid refresh token and rejects invalid/missing values', async t => {
  const { server, base } = await startAuthApp();
  t.after(() => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())));

  const valid = await post(base, '/auth/refresh', { refresh_token: 'valid-refresh-token' });
  assert.equal(valid.status, 200);
  assert.ok(valid.body.token);

  const invalid = await post(base, '/auth/refresh', { refresh_token: 'invalid-refresh-token' });
  assert.equal(invalid.status, 401);

  const missing = await post(base, '/auth/refresh', {});
  assert.equal(missing.status, 400);
});

test('AUTH-PROTECT-001 protected middleware rejects missing and malformed tokens', async t => {
  const app = express();
  app.use(express.json());
  const { requireAuth } = makeAuthMiddleware(fakeAuth as any);
  app.use('/protected', requireAuth, (req, res) => res.json({ ok: true }));
  app.use(errorHandler);
  const server = app.listen(0);
  await new Promise<void>(resolve => server.once('listening', resolve));
  t.after(() => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Test server did not start');
  const base = `http://127.0.0.1:${address.port}`;

  const missing = await fetch(base + '/protected');
  assert.equal(missing.status, 401);

  const malformed = await fetch(base + '/protected', { headers: { Authorization: 'Bearer garbage-token' } });
  assert.equal(malformed.status, 401);
});
