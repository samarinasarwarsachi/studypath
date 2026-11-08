/**
 * crypto.ts — Note content encryption service (FR-44/FR-46)
 *
 * AES-256-GCM authenticated encryption with per-user key derivation via HKDF-SHA256.
 * Stored format: "enc:v1:<iv>:<tag>:<ciphertext>" (all components hex-encoded).
 * Legacy plaintext (without the "enc:v1:" prefix) passes through decrypt() unchanged.
 *
 * Security guarantees:
 *  - Unique random 12-byte IV for every encryption call.
 *  - 16-byte GCM authentication tag verifies data integrity and authenticity.
 *  - Master key is never logged and never stored alongside notes.
 *  - Each user's notes are encrypted under a distinct derived key.
 */

import crypto from 'node:crypto';
import { config } from '../config.js';

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12; // 96 bits recommended for GCM
const TAG_LENGTH = 16; // 128 bits auth tag
const HKDF_INFO = 'studypath-notes-v1';
const PREFIX = 'enc:v1:';

/**
 * Returns the 32-byte master key Buffer from environment / config.
 * Fails fast if missing or wrong length.
 */
export function getMasterKey(): Buffer {
  const b64 = process.env.NOTES_ENCRYPTION_KEY || config.notesEncryptionKey;
  if (!b64) {
    throw new Error('NOTES_ENCRYPTION_KEY environment variable is required');
  }
  const key = Buffer.from(b64, 'base64');
  if (key.length !== 32) {
    throw new Error(`NOTES_ENCRYPTION_KEY must be a 32-byte base64-encoded string (got ${key.length} bytes)`);
  }
  return key;
}

/**
 * Derives a 32-byte user-specific AES key using HKDF-SHA256.
 * Salt is the user's ID as a string; info is fixed to "studypath-notes-v1".
 */
export function deriveUserKey(masterKey: Buffer, userId: string | number): Buffer {
  const salt = String(userId);
  return Buffer.from(crypto.hkdfSync('sha256', masterKey, salt, HKDF_INFO, 32));
}

/**
 * Helper to decode either hex or base64 encoded strings into a Buffer.
 */
function decodeBuffer(str: string): Buffer {
  if (/^[0-9a-fA-F]+$/.test(str) && str.length % 2 === 0) {
    return Buffer.from(str, 'hex');
  }
  return Buffer.from(str, 'base64');
}

/**
 * Encrypts note plaintext with AES-256-GCM under the user's derived key.
 * Returns: "enc:v1:<iv>:<tag>:<ciphertext>"
 */
export function encrypt(plaintext: string, userId: string | number): string {
  if (plaintext === null || plaintext === undefined) {
    return plaintext as any;
  }
  const masterKey = getMasterKey();
  const userKey = deriveUserKey(masterKey, userId);
  const iv = crypto.randomBytes(IV_LENGTH);

  const cipher = crypto.createCipheriv(ALGORITHM, userKey, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();

  return `${PREFIX}${iv.toString('hex')}:${tag.toString('hex')}:${ciphertext.toString('hex')}`;
}

/**
 * Decrypts note content with AES-256-GCM.
 * If the string does not start with "enc:v1:", it is treated as legacy plaintext
 * and returned as-is.
 * Throws if the format is invalid, ciphertext was tampered with, or wrong user key.
 */
export function decrypt(ciphertextOrPlaintext: string | null | undefined, userId: string | number): string {
  if (ciphertextOrPlaintext === null || ciphertextOrPlaintext === undefined) {
    return ciphertextOrPlaintext as any;
  }
  if (typeof ciphertextOrPlaintext !== 'string') {
    return String(ciphertextOrPlaintext);
  }

  // Pass legacy plaintext through untouched
  if (!ciphertextOrPlaintext.startsWith(PREFIX)) {
    return ciphertextOrPlaintext;
  }

  const parts = ciphertextOrPlaintext.split(':');
  // Expected: ["enc", "v1", iv, tag, ...ciphertext]
  if (parts.length < 5) {
    throw new Error('Invalid encrypted note format: expected enc:v1:<iv>:<tag>:<ciphertext>');
  }

  const [, , ivStr, tagStr, ...ctParts] = parts;
  const ctStr = ctParts.join(':');

  const iv = decodeBuffer(ivStr);
  const tag = decodeBuffer(tagStr);
  const ciphertext = decodeBuffer(ctStr);

  if (iv.length !== IV_LENGTH) {
    throw new Error(`Invalid IV length: expected ${IV_LENGTH} bytes, got ${iv.length}`);
  }
  if (tag.length !== TAG_LENGTH) {
    throw new Error(`Invalid auth tag length: expected ${TAG_LENGTH} bytes, got ${tag.length}`);
  }

  const masterKey = getMasterKey();
  const userKey = deriveUserKey(masterKey, userId);

  const decipher = crypto.createDecipheriv(ALGORITHM, userKey, iv);
  decipher.setAuthTag(tag);
  const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);

  return decrypted.toString('utf8');
}
