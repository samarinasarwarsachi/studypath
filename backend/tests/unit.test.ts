
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import express from 'express';

import { scoreRequest, tierProgress } from '../src/services/membership.js';
import { inspectUpload } from '../src/services/files.js';
import * as v from '../src/middleware/validate.js';
import { byIpAndEmail } from '../src/middleware/limits.js';
import authRoutes from '../src/routes/auth.js';
import { errorHandler } from '../src/middleware/errors.js';
import { authService } from '../src/services/auth.js';
import {
  decryptChatContent,
  encryptChatContent,
  parseChatEncryptionConfig,
} from '../src/services/chat-crypto.js';

const M = {
  rightPoints: 10,
  wrongPoints: -10,
  fastBonus: 5,
  fastSeconds: 3600,
  slowBonus: 2,
  slowSeconds: 86400,
};

test('membership scoring follows proposal section 4.8', () => {
  assert.deepEqual(scoreRequest('right', 60, M), {
    accuracyPoints: 10,
    speedBonus: 5,
    pointsDelta: 15,
  });

  assert.equal(scoreRequest('right', 3600, M).pointsDelta, 15);
  assert.equal(scoreRequest('right', 3601, M).pointsDelta, 12);
  assert.equal(scoreRequest('right', 86401, M).pointsDelta, 10);

  assert.deepEqual(scoreRequest('wrong', 5, M), {
    accuracyPoints: -10,
    speedBonus: 0,
    pointsDelta: -10,
  });
});

test('pair cap (R13): a capped rating records accuracy but moves no points', () => {
  assert.deepEqual(scoreRequest('right', 60, M, true), {
    accuracyPoints: 0,
    speedBonus: 0,
    pointsDelta: 0,
  });

  assert.deepEqual(scoreRequest('wrong', 60, M, true), {
    accuracyPoints: 0,
    speedBonus: 0,
    pointsDelta: 0,
  });

  assert.equal(scoreRequest('right', 60, M, false).pointsDelta, 15);
});

const f = (name: string, buf: Buffer) => ({
  originalname: name,
  buffer: buf,
  size: buf.length,
});

test('upload sniffing accepts real files and rejects disguised or forbidden ones', () => {
  assert.equal(
    inspectUpload(f('a.pdf', Buffer.from('%PDF-1.4 x'))).mime,
    'application/pdf',
  );

  assert.equal(
    inspectUpload(f('n.txt', Buffer.from('hello'))).mime,
    'text/plain',
  );

  assert.throws(
    () => inspectUpload(f('evil.pdf', Buffer.from('MZ\x90\x00'))),
    /does not match/,
  );

  assert.throws(
    () => inspectUpload(f('run.exe', Buffer.from('MZ'))),
    /not allowed/,
  );

  assert.throws(
    () => inspectUpload(f('empty.pdf', Buffer.alloc(0))),
    /non-empty/,
  );

  assert.throws(
    () => inspectUpload(f('bin.txt', Buffer.from([0, 1, 2, 3]))),
    /does not match/,
  );

  assert.ok(
    !inspectUpload(f('../../x.pdf', Buffer.from('%PDF-1')))
      .cleanName.includes('/'),
  );
});

test('validators', () => {
  assert.equal(v.email(' A@B.com '), 'a@b.com');
  assert.throws(() => v.email('nope'));

  assert.throws(() => v.password('short1'));
  assert.throws(() => v.password('allletters'));
  assert.throws(() => v.password('abcdefg1'));
  assert.equal(v.password('abcdefg1!'), 'abcdefg1!');

  assert.throws(() => v.username('a b'));
  assert.throws(() => v.id('0'));
  assert.throws(() => v.uuid('not-a-uuid'));

  assert.equal(v.like('50%_off'), '%50\\%\\_off%');
  assert.equal(v.wordCount('  one two  three '), 3);
  assert.equal(v.slugify('Probability & Statistics'), 'probability-statistics');

  assert.equal(v.code('123456'), '123456');
  assert.throws(() => v.code('1234567'));
  assert.throws(() => v.code('12ab56'));
});

test('registration rejects an existing e-mail without starting verification', async t => {
  const app = express();
  app.use(express.json());
  app.use(authRoutes({
    auth: {
      ...authService,
      async signUp() {
        return { userId: null, existing: true };
      },
    },
  }));
  app.use(errorHandler);

  const server = app.listen(0);
  await new Promise<void>(resolve => server.once('listening', resolve));
  t.after(() => new Promise<void>((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
  }));

  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const response = await fetch(`http://127.0.0.1:${address.port}/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      full_name: 'Existing Student',
      email: 'existing@example.com',
      password: 'strongpass1!',
    }),
  });

  assert.equal(response.status, 409);
  assert.match((await response.json()).error, /already registered/i);
});

test('email rate-limit key normalizes casing and surrounding whitespace', () => {
  assert.equal(
    byIpAndEmail({
      ip: '127.0.0.1',
      body: { email: '  Student@Example.com ' },
    }),
    '127.0.0.1|student@example.com',
  );
});

// Membership tier progress tests from HEAD.

const TIERS = [
  { name: 'Golden', min_points: 150 },
  { name: 'Bronze', min_points: 0 },
  { name: 'Silver', min_points: 50 },
];

test('tier progress: thresholds, next tier and top tier', () => {
  assert.deepEqual(tierProgress(0, TIERS), {
    current: 'Bronze',
    next: 'Silver',
    pointsToNext: 50,
    percent: 0,
  });

  assert.deepEqual(tierProgress(25, TIERS), {
    current: 'Bronze',
    next: 'Silver',
    pointsToNext: 25,
    percent: 50,
  });

  assert.equal(tierProgress(49, TIERS).current, 'Bronze');

  assert.deepEqual(tierProgress(50, TIERS), {
    current: 'Silver',
    next: 'Golden',
    pointsToNext: 100,
    percent: 0,
  });

  assert.equal(tierProgress(100, TIERS).percent, 50);

  assert.deepEqual(tierProgress(150, TIERS), {
    current: 'Golden',
    next: null,
    pointsToNext: 0,
    percent: 100,
  });

  assert.equal(tierProgress(999, TIERS).current, 'Golden');
});

// Chat encryption tests from origin/learning.

test('AES-256-GCM chat encryption authenticates content and uses a fresh nonce', () => {
  const keys = `test:${randomBytes(32).toString('base64')}`;

  const first = encryptChatContent('private study message', keys, 'test');
  const second = encryptChatContent('private study message', keys, 'test');

  assert.equal(
    decryptChatContent(first, keys, 'test'),
    'private study message',
  );

  assert.notDeepEqual(first.nonce, second.nonce);
  assert.notDeepEqual(first.encrypted_content, second.encrypted_content);

  assert.throws(() =>
    decryptChatContent(
      {
        ...first,
        encrypted_content: Buffer.from(first.encrypted_content).fill(0),
      },
      keys,
      'test',
    ),
  );

  assert.throws(() =>
    decryptChatContent(
      { ...first, nonce: Buffer.alloc(11) },
      keys,
      'test',
    ),
  );

  assert.throws(() =>
    decryptChatContent(
      { ...first, authentication_tag: Buffer.alloc(16) },
      keys,
      'test',
    ),
  );
});

test('chat encryption rejects missing, malformed, and unconfigured keys', () => {
  assert.throws(() => parseChatEncryptionConfig('', 'v1'), /required/);

  assert.throws(
    () =>
      parseChatEncryptionConfig(
        `v1:${Buffer.alloc(16).toString('base64')}`,
        'v1',
      ),
    /32-byte/,
  );

  assert.throws(
    () =>
      parseChatEncryptionConfig(
        `v1:${randomBytes(32).toString('base64')}`,
        'v2',
      ),
    /match/,
  );
});

test('chat messages remain decryptable across key rotation using their stored version', () => {
  const oldKey = randomBytes(32).toString('base64');
  const newKey = randomBytes(32).toString('base64');

  const oldMessage = encryptChatContent(
    'before rotation',
    `v1:${oldKey}`,
    'v1',
  );

  const newMessage = encryptChatContent(
    'after rotation',
    `v1:${oldKey},v2:${newKey}`,
    'v2',
  );

  assert.equal(
    decryptChatContent(oldMessage, `v1:${oldKey},v2:${newKey}`, 'v2'),
    'before rotation',
  );

  assert.equal(
    decryptChatContent(newMessage, `v1:${oldKey},v2:${newKey}`, 'v2'),
    'after rotation',
  );
});
