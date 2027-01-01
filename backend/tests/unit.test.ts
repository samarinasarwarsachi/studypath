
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
import { resolveOtpExpirySeconds } from '../src/config.js';
import {
  deliveredRequestScore,
  limitReliabilityRequests,
  reliabilityStatus,
  scoreReliabilityRequest,
} from '../src/services/sharer-rating.js';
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

test('OTP expiry defaults to 120 seconds outside production but stays explicit in production', () => {
  assert.equal(resolveOtpExpirySeconds(undefined, 'development'), 120);
  assert.equal(resolveOtpExpirySeconds(undefined, 'production'), 0);
  assert.equal(resolveOtpExpirySeconds('300', 'production'), 300);
});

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

test('reliability delivery-time boundaries', () => {
  const created = new Date('2027-01-01T00:00:00Z');
  assert.equal(deliveredRequestScore(created, '2027-01-01T24:00:00Z'), 100);
  assert.equal(deliveredRequestScore(created, '2027-01-02T00:00:01Z'), 80);
  assert.equal(deliveredRequestScore(created, '2027-01-04T00:00:00Z'), 80);
  assert.equal(deliveredRequestScore(created, '2027-01-04T00:00:01Z'), 50);
  assert.equal(deliveredRequestScore(created, '2027-01-08T00:00:00Z'), 50);
  assert.equal(deliveredRequestScore(created, '2027-01-08T00:00:01Z'), 30);
  assert.equal(deliveredRequestScore(created, '2027-01-09T00:00:00Z'), 30);
  assert.equal(deliveredRequestScore(created, '2026-12-31T23:59:59Z'), 0);
});

test('reliability single-request scoring covers every outcome and 7-day window', () => {
  const now = new Date('2027-01-20T00:00:00Z');
  const created = '2027-01-01T00:00:00Z';

  // Explicitly rated right / wrong
  assert.equal(scoreReliabilityRequest({ status: 'fulfilled', created_at: created, sent_at: '2027-01-01T24:00:00Z', rating: 'right' }, now), 100);
  assert.equal(scoreReliabilityRequest({ status: 'fulfilled', created_at: created, sent_at: '2027-01-02T00:00:01Z', rating: 'right' }, now), 80);
  assert.equal(scoreReliabilityRequest({ status: 'fulfilled', created_at: created, sent_at: '2027-01-04T00:00:01Z', rating: 'right' }, now), 50);
  assert.equal(scoreReliabilityRequest({ status: 'fulfilled', created_at: created, sent_at: '2027-01-08T00:00:01Z', rating: 'right' }, now), 30);
  assert.equal(scoreReliabilityRequest({ status: 'fulfilled', created_at: created, sent_at: '2027-01-01T01:00:00Z', rating: 'wrong' }, now), 0);

  // Delivered within 7d, unrated, rating window still open -> excluded
  assert.equal(scoreReliabilityRequest({ status: 'sent', created_at: '2027-01-15T00:00:00Z', sent_at: '2027-01-16T00:00:00Z', rating: null }, now), null);
  // Delivered within 7d, unrated, rating window ended (7 days from delivery) -> locked as correct
  assert.equal(scoreReliabilityRequest({ status: 'sent', created_at: '2027-01-10T00:00:00Z', sent_at: '2027-01-13T00:00:00Z', rating: null }, now), 80);

  // Delivered late (>7d), unrated, rating window STILL open -> stays 0 until window ends
  assert.equal(scoreReliabilityRequest({ status: 'sent', created_at: '2027-01-05T00:00:00Z', sent_at: '2027-01-15T00:00:00Z', rating: null }, now), 0);
  // Delivered late (>7d), unrated, rating window ENDED -> locks as correct (30)
  assert.equal(scoreReliabilityRequest({ status: 'sent', created_at: '2027-01-01T00:00:00Z', sent_at: '2027-01-09T00:00:00Z', rating: null }, now), 30);

  // No file within 7 days (pending / accepted) -> 0 after 7d, excluded before 7d
  assert.equal(scoreReliabilityRequest({ status: 'pending', created_at: '2027-01-14T00:00:00Z' }, now), null);
  assert.equal(scoreReliabilityRequest({ status: 'pending', created_at: '2027-01-13T00:00:00Z' }, now), 0);
  assert.equal(scoreReliabilityRequest({ status: 'accepted', created_at: '2027-01-13T00:00:00Z' }, now), 0);

  // Rejected before/at 7d -> excluded even if created long ago; rejected after 7d -> 0
  assert.equal(scoreReliabilityRequest({ status: 'rejected', created_at: created, responded_at: '2027-01-08T00:00:00Z' }, now), null);
  assert.equal(scoreReliabilityRequest({ status: 'rejected', created_at: created, responded_at: '2027-01-08T00:00:01Z' }, now), 0);
  assert.equal(scoreReliabilityRequest({ status: 'rejected', created_at: created, responded_at: null }, now), null);

  // Cancelled before/at 7d -> excluded even if created long ago; cancelled after 7d -> 0
  assert.equal(scoreReliabilityRequest({ status: 'cancelled', created_at: created, cancelled_at: '2027-01-08T00:00:00Z' }, now), null);
  assert.equal(scoreReliabilityRequest({ status: 'cancelled', created_at: created, cancelled_at: '2027-01-08T00:00:01Z' }, now), 0);
  assert.equal(scoreReliabilityRequest({ status: 'cancelled', created_at: created, cancelled_at: null }, now), null);
});

test('reliability labels follow rating count and percentage thresholds', () => {
  assert.equal(reliabilityStatus(0, null), 'Not rated yet');
  assert.equal(reliabilityStatus(1, 100), 'New sharer');
  assert.equal(reliabilityStatus(2, 70), 'New sharer');
  assert.equal(reliabilityStatus(3, 90), 'Highly reliable');
  assert.equal(reliabilityStatus(3, 89), 'Mostly reliable');
  assert.equal(reliabilityStatus(3, 70), 'Mostly reliable');
  assert.equal(reliabilityStatus(3, 69), 'Low reliability');
});

test('reliability aggregation keeps latest 3 per requester then latest 20 overall', () => {
  const requests = [];
  for (let requester = 1; requester <= 3; requester++) {
    for (let n = 1; n <= 5; n++) {
      requests.push({
        id: requester * 100 + n,
        requester_id: `r${requester}`,
        created_at: new Date(Date.UTC(2027, 0, requester, n)).toISOString(),
        score: 100,
      });
    }
  }
  const limited = limitReliabilityRequests(requests);
  assert.equal(limited.length, 9);
  assert.equal(limited.filter((item) => item.requester_id === 'r1').length, 3);
  assert.equal(limited.filter((item) => item.requester_id === 'r2').length, 3);
  assert.equal(limited.filter((item) => item.requester_id === 'r3').length, 3);

  const many = Array.from({ length: 30 }, (_, index) => ({
    id: index + 1,
    requester_id: `r${index}`,
    created_at: new Date(Date.UTC(2027, 0, 1, index)).toISOString(),
    score: 100,
  }));
  assert.equal(limitReliabilityRequests(many).length, 20);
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

  assert.equal(
    inspectUpload(f('voice_12s.webm', Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))).mime,
    'audio/webm',
  );
  assert.equal(
    inspectUpload(f('voice_12s.ogg', Buffer.from('OggS'))).mime,
    'audio/ogg',
  );
  assert.equal(
    inspectUpload(f('voice_12s.m4a', Buffer.from([0, 0, 0, 0, ...Buffer.from('ftyp')]))).mime,
    'audio/mp4',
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
  assert.throws(() => v.password('lowercase1!'));
  assert.throws(() => v.password('UPPERCASE1!'));
  assert.equal(v.password('Abcdefg1!'), 'Abcdefg1!');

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

test('registration shows the same response for an existing e-mail', async t => {
  const app = express();
  app.use(express.json());
  let recoveryRequests = 0;
  let securityNotifications = 0;
  let failNotificationDelivery = false;
  let failNotificationLimitCheck = false;
  app.use(authRoutes({
    auth: {
      ...authService,
      async signUp() {
        return { userId: null, existing: true };
      },
      async startSignupCooldown() {},
      async forgotPassword() {
        recoveryRequests++;
      },
      async claimExistingSignupNotification() {
        if (failNotificationLimitCheck) throw new Error('test database failure');
        return true;
      },
      async notifyExistingSignupAttempt() {
        securityNotifications++;
        if (failNotificationDelivery) throw new Error('test mail failure');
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
  const register = () => fetch(`http://127.0.0.1:${address.port}/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      full_name: 'Existing Student',
      email: 'existing@example.com',
      password: 'Strongpass1!',
    }),
  });
  const response = await register();

  assert.equal(response.status, 201);
  const body = await response.json();
  assert.equal(body.message, 'If this e-mail can be used, check your inbox for the next steps.');
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(recoveryRequests, 0, 'an existing-email signup attempt must not trigger a reset email');
  assert.equal(securityNotifications, 1, 'an existing-email signup attempt sends a separate security notice');

  failNotificationDelivery = true;
  const deliveryFailureResponse = await register();
  assert.equal(deliveryFailureResponse.status, 201);
  assert.deepEqual(await deliveryFailureResponse.json(), body);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(securityNotifications, 2);

  failNotificationLimitCheck = true;
  const limitFailureResponse = await register();
  assert.equal(limitFailureResponse.status, 201);
  assert.deepEqual(await limitFailureResponse.json(), body);
  await new Promise<void>(resolve => setImmediate(resolve));
  assert.equal(securityNotifications, 2, 'notifications are not sent when the limit check fails');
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
