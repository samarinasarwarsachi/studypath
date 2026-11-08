import test from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeNoteHtml } from '../src/services/sanitize.js';
import { encrypt, decrypt, getMasterKey, deriveUserKey } from '../src/services/crypto.js';

// Ensure NOTES_ENCRYPTION_KEY is present for tests if not loaded from .env
if (!process.env.NOTES_ENCRYPTION_KEY) {
  process.env.NOTES_ENCRYPTION_KEY = Buffer.from('01234567890123456789012345678901').toString('base64');
}

test('sanitiser strips script/onerror and javascript: URLs', () => {
  const dirty = `
    <h1 style="text-align: center;">Centered Heading 1</h1>
    <h2 style="text-align: right;">Right Heading 2</h2>
    <p style="color: #ff0000; font-size: 14px; text-align: center;">Safe paragraph with <mark data-color="#fef08a" style="background-color: #fef08a; color: inherit;">highlighted text</mark></p>
    <script>alert("xss")</script>
    <img src="https://example.com/pic.png" data-file-id="42" width="300" alt="Test" onerror="alert('hack')" />
    <a href="javascript:alert(1)">Bad Link</a>
    <a href="https://studypath.org">Good Link</a>
    <table style="border: 1px solid black;">
      <thead><tr><th>Head</th></tr></thead>
      <tbody><tr><td>Cell</td></tr></tbody>
    </table>
    <ul data-type="taskList"><li data-type="taskItem" data-checked="true">Done task</li></ul>
  `;

  const clean = sanitizeNoteHtml(dirty);

  // Script and dangerous handlers must be gone
  assert.ok(!clean.includes('<script>'), 'script tag should be stripped');
  assert.ok(!clean.includes('alert('), 'script body/calls should be stripped');
  assert.ok(!clean.includes('onerror'), 'onerror attribute should be stripped');
  assert.ok(!clean.includes('javascript:'), 'javascript: scheme should be stripped');

  // Allowed elements and attributes must remain
  assert.ok(clean.includes('text-align:center') || clean.includes('text-align: center'), 'heading text-align should be preserved');
  assert.ok(clean.includes('<mark'), 'mark tag should be preserved');
  assert.ok(clean.includes('background-color:#fef08a') || clean.includes('background-color: #fef08a'), 'mark background-color should be preserved');
  assert.ok(clean.includes('data-file-id="42"'), 'img data-file-id should be preserved');
  assert.ok(clean.includes('data-checked="true"'), 'task list data-checked should be preserved');
  assert.ok(clean.includes('href="https://studypath.org"'), 'https link should be preserved');
  assert.ok(clean.includes('<table') && clean.includes('</table>'), 'table should be preserved');
});

test('sanitiser rejects unsafe CSS values and preserves editor styles', () => {
  const dirty = `
    <p style="color: #dc2626; font-size: 16px; text-align: center;">
      Safe text
    </p>
    <p style="color: red; font-size: 999px; text-align: expression(alert(1));">
      Unsafe text
    </p>
    <mark style="background-color: #fef08a; color: inherit;">Highlight</mark>
    <mark style="background-color: url(javascript:alert(1));">Bad highlight</mark>
    <img
      src="https://example.com/image.png"
      style="width: 300px; max-width: 100%; display: block; margin-left: auto; margin-right: 0;"
    />
    <img src="https://example.com/bad.png"
      style="width: 50px; max-width: 200%; display: none; margin-left: expression(alert(1));"
    />
  `;

  const clean = sanitizeNoteHtml(dirty);

  // Valid editor styles must survive.
  assert.match(clean, /color:\s*#dc2626/i);
  assert.match(clean, /font-size:\s*16px/i);
  assert.match(clean, /text-align:\s*center/i);
  assert.match(clean, /background-color:\s*#fef08a/i);
  assert.match(clean, /color:\s*inherit/i);
  assert.match(clean, /width:\s*300px/i);
  assert.match(clean, /max-width:\s*100%/i);
  assert.match(clean, /display:\s*block/i);

  // Unsafe CSS values must be removed.
  assert.doesNotMatch(clean, /color:\s*red/i);
  assert.doesNotMatch(clean, /999px/i);
  assert.doesNotMatch(clean, /expression/i);
  assert.doesNotMatch(clean, /javascript:/i);
  assert.doesNotMatch(clean, /max-width:\s*200%/i);
  assert.doesNotMatch(clean, /display:\s*none/i);
  assert.doesNotMatch(clean, /width:\s*50px/i);
});


test('crypto round-trip', () => {
  const userId = '11111111-2222-3333-4444-555555555555';
  const plaintext = '<p>Secret StudyPath note content with Unicode: 🚀 \u00a9 \u2764\ufe0f</p>';

  const ciphertext = encrypt(plaintext, userId);
  assert.ok(ciphertext.startsWith('enc:v1:'), 'ciphertext must start with enc:v1:');
  assert.notEqual(ciphertext, plaintext);

  const decrypted = decrypt(ciphertext, userId);
  assert.equal(decrypted, plaintext, 'decrypted text must match original plaintext');
});

test('unique IV for each encryption', () => {
  const userId = 'user-unique-iv-test';
  const plaintext = '<p>Same note content</p>';

  const cipher1 = encrypt(plaintext, userId);
  const cipher2 = encrypt(plaintext, userId);

  assert.notEqual(cipher1, cipher2, 'two encryptions of identical content must not produce identical ciphertext');

  const parts1 = cipher1.split(':');
  const parts2 = cipher2.split(':');
  // Format: enc:v1:<iv>:<tag>:<ciphertext>
  assert.equal(parts1[0], 'enc');
  assert.equal(parts1[1], 'v1');
  const iv1 = parts1[2];
  const iv2 = parts2[2];

  assert.notEqual(iv1, iv2, 'IV must be uniquely generated for every encryption');

  // Both still decrypt correctly
  assert.equal(decrypt(cipher1, userId), plaintext);
  assert.equal(decrypt(cipher2, userId), plaintext);
});

test('tampered ciphertext throws', () => {
  const userId = 'user-tamper-test';
  const plaintext = '<p>Do not tamper with me</p>';
  const validCipher = encrypt(plaintext, userId);

  const parts = validCipher.split(':');
  assert.equal(parts.length, 5);

  // Tamper with the ciphertext byte sequence
  const ct = parts[4];
  const tamperedCt = (ct[0] === 'a' ? 'b' : 'a') + ct.slice(1);
  const tamperedCipher = `${parts[0]}:${parts[1]}:${parts[2]}:${parts[3]}:${tamperedCt}`;

  assert.throws(
    () => decrypt(tamperedCipher, userId),
    /Unsupported state or unable to authenticate data|bad decrypt|auth|decipher/i,
    'decrypting tampered ciphertext must throw an authentication failure'
  );

  // Tamper with auth tag
  const tag = parts[3];
  const tamperedTag = (tag[0] === '0' ? '1' : '0') + tag.slice(1);
  const tamperedTagCipher = `${parts[0]}:${parts[1]}:${parts[2]}:${tamperedTag}:${parts[4]}`;

  assert.throws(
    () => decrypt(tamperedTagCipher, userId),
    /Unsupported state or unable to authenticate data|bad decrypt|auth|decipher/i,
    'decrypting with modified tag must throw an authentication failure'
  );
});

test('wrong user key throws', () => {
  const userA = 'user-alice-123';
  const userB = 'user-bob-456';
  const plaintext = '<p>Alice private notes</p>';

  const cipherA = encrypt(plaintext, userA);

  assert.throws(
    () => decrypt(cipherA, userB),
    /Unsupported state or unable to authenticate data|bad decrypt|auth|decipher/i,
    'decrypting with wrong user key must fail tag authentication'
  );
});

test('legacy plaintext passes through', () => {
  const userId = 'user-legacy-test';
  const legacyContent = '<p>Legacy unencrypted note from before v1 encryption was deployed</p>';

  const result = decrypt(legacyContent, userId);
  assert.equal(result, legacyContent, 'legacy plaintext should pass through decrypt() unmodified');

  // Null, undefined and empty string also pass through
  assert.equal(decrypt('', userId), '');
  assert.equal(decrypt(null as any, userId), null);
  assert.equal(decrypt(undefined as any, userId), undefined);
});
