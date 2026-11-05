import test from 'node:test';
import assert from 'node:assert/strict';
import { scoreRequest } from '../src/services/membership.js';
import { inspectUpload } from '../src/services/files.js';
import * as v from '../src/middleware/validate.js';
import { byIpAndEmail } from '../src/middleware/limits.js';
import { randomBytes } from 'node:crypto';
import { decryptChatContent, encryptChatContent, parseChatEncryptionConfig } from '../src/services/chat-crypto.js';


const M = { rightPoints: 10, wrongPoints: -10, fastBonus: 5, fastSeconds: 3600, slowBonus: 2, slowSeconds: 86400 };

test('membership scoring follows proposal section 4.8', () => {
  assert.deepEqual(scoreRequest('right', 60, M), { accuracyPoints: 10, speedBonus: 5, pointsDelta: 15 });
  assert.equal(scoreRequest('right', 3600, M).pointsDelta, 15);       // boundary: exactly 1 h is still fast
  assert.equal(scoreRequest('right', 3601, M).pointsDelta, 12);       // within 24 h
  assert.equal(scoreRequest('right', 86401, M).pointsDelta, 10);      // later: no bonus
  assert.deepEqual(scoreRequest('wrong', 5, M), { accuracyPoints: -10, speedBonus: 0, pointsDelta: -10 }); // no bonus when wrong
});

const f = (name, buf) => ({ originalname: name, buffer: buf, size: buf.length });
test('upload sniffing accepts real files and rejects disguised or forbidden ones', () => {
  assert.equal(inspectUpload(f('a.pdf', Buffer.from('%PDF-1.4 x'))).mime, 'application/pdf');
  assert.equal(inspectUpload(f('n.txt', Buffer.from('hello'))).mime, 'text/plain');
  assert.throws(() => inspectUpload(f('evil.pdf', Buffer.from('MZ\x90\x00'))), /does not match/);
  assert.throws(() => inspectUpload(f('run.exe', Buffer.from('MZ'))), /not allowed/);
  assert.throws(() => inspectUpload(f('empty.pdf', Buffer.alloc(0))), /non-empty/);
  assert.throws(() => inspectUpload(f('bin.txt', Buffer.from([0, 1, 2, 3]))), /does not match/);
  assert.ok(!inspectUpload(f('../../x.pdf', Buffer.from('%PDF-1'))).cleanName.includes('/'));
});

test('validators', () => {
  assert.equal(v.email(' A@B.com '), 'a@b.com');
  assert.throws(() => v.email('nope'));
  assert.throws(() => v.password('short1'));
  assert.throws(() => v.password('allletters'));
  assert.equal(v.password('abcdefg1'), 'abcdefg1');
  assert.throws(() => v.username('a b'));
  assert.throws(() => v.id('0'));
  assert.throws(() => v.uuid('not-a-uuid'));
  assert.equal(v.like('50%_off'), '%50\\%\\_off%');
  assert.equal(v.wordCount('  one two  three '), 3);
  assert.equal(v.slugify('Probability & Statistics'), 'probability-statistics');
  assert.throws(() => v.code('12ab56'));
});

test('email rate-limit key normalizes casing and surrounding whitespace', () => {
  assert.equal(byIpAndEmail({ ip: '127.0.0.1', body: { email: '  Student@Example.com ' } }), '127.0.0.1|student@example.com');
});

test('AES-256-GCM chat encryption authenticates content and uses a fresh nonce', () => {
  const keys = `test:${randomBytes(32).toString('base64')}`;
  const first = encryptChatContent('private study message', keys, 'test');
  const second = encryptChatContent('private study message', keys, 'test');
  assert.equal(decryptChatContent(first, keys, 'test'), 'private study message');
  assert.notDeepEqual(first.nonce, second.nonce);
  assert.notDeepEqual(first.encrypted_content, second.encrypted_content);
  assert.throws(() => decryptChatContent({ ...first, encrypted_content: Buffer.from(first.encrypted_content).fill(0) }, keys, 'test'));
  assert.throws(() => decryptChatContent({ ...first, nonce: Buffer.alloc(11) }, keys, 'test'));
  assert.throws(() => decryptChatContent({ ...first, authentication_tag: Buffer.alloc(16) }, keys, 'test'));
});

test('chat encryption rejects missing, malformed, and unconfigured keys', () => {
  assert.throws(() => parseChatEncryptionConfig('', 'v1'), /required/);
  assert.throws(() => parseChatEncryptionConfig(`v1:${Buffer.alloc(16).toString('base64')}`, 'v1'), /32-byte/);
  assert.throws(() => parseChatEncryptionConfig(`v1:${randomBytes(32).toString('base64')}`, 'v2'), /match/);
});

test('chat messages remain decryptable across key rotation using their stored version', () => {
  const oldKey = randomBytes(32).toString('base64');
  const newKey = randomBytes(32).toString('base64');
  const oldMessage = encryptChatContent('before rotation', `v1:${oldKey}`, 'v1');
  const newMessage = encryptChatContent('after rotation', `v1:${oldKey},v2:${newKey}`, 'v2');
  assert.equal(decryptChatContent(oldMessage, `v1:${oldKey},v2:${newKey}`, 'v2'), 'before rotation');
  assert.equal(decryptChatContent(newMessage, `v1:${oldKey},v2:${newKey}`, 'v2'), 'after rotation');
});


