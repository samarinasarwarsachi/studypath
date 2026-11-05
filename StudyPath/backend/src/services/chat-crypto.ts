import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { config } from '../config.js';

const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const VERSION_RE = /^[A-Za-z0-9._-]{1,32}$/;
const BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

export type ChatEncryptionConfig = {
  keys: Map<string, Buffer>;
  activeVersion: string;
};

export type EncryptedChatContent = {
  encrypted_content: Buffer;
  nonce: Buffer;
  authentication_tag: Buffer;
  encryption_version: string;
};

export function parseChatEncryptionConfig(keys: string, activeVersion: string): ChatEncryptionConfig {
  if (!keys || !activeVersion || !VERSION_RE.test(activeVersion)) {
    throw new Error('Chat encryption keys and an active version are required');
  }

  const parsed = new Map<string, Buffer>();
  for (const entry of keys.split(',')) {
    const separator = entry.indexOf(':');
    const version = entry.slice(0, separator);
    const encodedKey = entry.slice(separator + 1);
    if (separator <= 0 || !VERSION_RE.test(version) || parsed.has(version) || !BASE64_RE.test(encodedKey)) {
      throw new Error('CHAT_ENCRYPTION_KEYS must contain unique version:base64-key entries');
    }

    const key = Buffer.from(encodedKey, 'base64');
    if (key.length !== 32 || key.toString('base64') !== encodedKey) {
      throw new Error('Each CHAT_ENCRYPTION_KEYS value must be a canonical base64-encoded 32-byte key');
    }
    parsed.set(version, key);
  }
  if (!parsed.has(activeVersion)) throw new Error('CHAT_ENCRYPTION_ACTIVE_VERSION must match a configured key version');
  return { keys: parsed, activeVersion };
}

function keyring(keys?: string, activeVersion?: string) {
  return parseChatEncryptionConfig(
    keys ?? config.chatEncryption.keys,
    activeVersion ?? config.chatEncryption.activeVersion,
  );
}

export function encryptChatContent(
  plaintext: string,
  keys?: string,
  activeVersion?: string,
): EncryptedChatContent {
  const ring = keyring(keys, activeVersion);
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv('aes-256-gcm', ring.keys.get(ring.activeVersion)!, nonce, { authTagLength: TAG_BYTES });
  const encrypted_content = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return {
    encrypted_content,
    nonce,
    authentication_tag: cipher.getAuthTag(),
    encryption_version: ring.activeVersion,
  };
}

export function decryptChatContent(
  encrypted: Pick<EncryptedChatContent, 'encrypted_content' | 'nonce' | 'authentication_tag' | 'encryption_version'>,
  keys?: string,
  activeVersion?: string,
): string {
  const ring = keyring(keys, activeVersion);
  const key = ring.keys.get(encrypted.encryption_version);
  if (!key || !Buffer.isBuffer(encrypted.encrypted_content) || encrypted.nonce?.length !== NONCE_BYTES ||
    encrypted.authentication_tag?.length !== TAG_BYTES) {
    throw new Error('Invalid encrypted chat message');
  }

  try {
    const decipher = createDecipheriv('aes-256-gcm', key, encrypted.nonce, { authTagLength: TAG_BYTES });
    decipher.setAuthTag(encrypted.authentication_tag);
    return Buffer.concat([decipher.update(encrypted.encrypted_content), decipher.final()]).toString('utf8');
  } catch {
    throw new Error('Invalid encrypted chat message');
  }
}

export function validateChatEncryptionConfig() {
  return keyring();
}
