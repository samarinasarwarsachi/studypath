import { readFile } from 'node:fs/promises';
import { config } from '../config.js';
import { parseChatEncryptionConfig, setChatKeyring, type ChatEncryptionConfig } from './chat-crypto.js';

/**
 *  env  - CHAT_ENCRYPTION_KEYS / CHAT_ENCRYPTION_ACTIVE_VERSION (local dev, or platform secrets injected as env)
 *  file - JSON {"keys":"v1:...,v2:...","active_version":"v2"} (Docker/K8s/Render secret files, Vault agent)
 *  gcp  - Google Secret Manager; payload is the same JSON. Needs `npm i @google-cloud/secret-manager`.
 */
export type KeyMaterial = { keys: string; activeVersion: string };
export interface KeyProvider { name: string; load(): Promise<KeyMaterial> }

const parseJson = (raw: string, source: string): KeyMaterial => {
  let data: any;
  try { data = JSON.parse(raw); } catch { throw new Error(`${source} must contain JSON like {"keys":"v1:...","active_version":"v1"}`); }
  return { keys: String(data?.keys ?? ''), activeVersion: String(data?.active_version ?? '') };
};

const providers: Record<string, KeyProvider> = {
  env: { name: 'env', load: async () => ({ keys: config.chatEncryption.keys, activeVersion: config.chatEncryption.activeVersion }) },
  file: {
    name: 'file',
    async load() {
      const path = config.chatEncryption.keysFile;
      if (!path) throw new Error('CHAT_ENCRYPTION_KEYS_FILE is required when KEY_PROVIDER=file');
      return parseJson(await readFile(path, 'utf8'), 'CHAT_ENCRYPTION_KEYS_FILE');
    },
  },
  gcp: {
    name: 'gcp',
    async load() {
      const name = config.chatEncryption.gcpSecret; // projects/<id>/secrets/<name>/versions/latest
      if (!name) throw new Error('CHAT_ENCRYPTION_GCP_SECRET is required when KEY_PROVIDER=gcp');
      const moduleName = '@google-cloud/secret-manager'; // loaded lazily, so the dependency is optional
      let mod: any;
      try { mod = await import(moduleName); } catch { throw new Error('KEY_PROVIDER=gcp requires: npm install @google-cloud/secret-manager'); }
      const [version] = await new mod.SecretManagerServiceClient().accessSecretVersion({ name });
      return parseJson(version.payload.data.toString('utf8'), 'the Secret Manager payload');
    },
  },
};

export async function initChatKeys(): Promise<ChatEncryptionConfig> {
  const provider = providers[config.chatEncryption.provider];
  if (!provider) throw new Error(`Unknown KEY_PROVIDER "${config.chatEncryption.provider}" (use env, file or gcp)`);
  const material = await provider.load();
  const ring = parseChatEncryptionConfig(material.keys, material.activeVersion); // clear error, never logs key bytes
  setChatKeyring(ring);
  console.log(`[keys] loaded ${ring.keys.size} chat key version(s) from "${provider.name}"; active=${ring.activeVersion}`);
  return ring;
}