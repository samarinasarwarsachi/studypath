// npm run chat:migrate-v2
// Run AFTER: (1) 002_ai_hardening.sql, (2) adding the v2 key and making it active (keep v1 in the list).
import { assertConfig } from '../src/config.js';
import { closePool, rows, tx } from '../src/db.js';
import { initChatKeys } from '../src/services/key-provider.js';
import { decryptChatContent, encryptChatContent } from '../src/services/chat-crypto.js';

const BATCH = 200;
assertConfig();
const ring = await initChatKeys();
let titles = 0, messages = 0, skipped = 0;

for (;;) {
  const n = await tx(async t => {
    const batch = await t.rows(
      `SELECT id, title FROM ai_conversations WHERE encrypted_title IS NULL AND title <> '' ORDER BY id LIMIT $1 FOR UPDATE SKIP LOCKED`, [BATCH]);
    for (const c of batch) {
      const e = encryptChatContent(c.title, undefined, undefined, { kind: 'title', conversationId: c.id });
      await t.query(
        `UPDATE ai_conversations SET encrypted_title=$2, title_nonce=$3, title_authentication_tag=$4, title_encryption_version=$5,
                title_aad_version=$6, title='' WHERE id=$1`,
        [c.id, e.encrypted_content, e.nonce, e.authentication_tag, e.encryption_version, e.aad_version]);
    }
    return batch.length;
  });
  titles += n;
  if (n < BATCH) break;
}

let lastId = 0;
for (;;) {
  const n = await tx(async t => {
    const batch = await t.rows(
      `SELECT id, conversation_id, role, encrypted_content, nonce, authentication_tag, encryption_version
         FROM ai_messages WHERE aad_version = 0 AND id > $1 ORDER BY id LIMIT $2 FOR UPDATE SKIP LOCKED`, [lastId, BATCH]);
    for (const m of batch) {
      lastId = m.id;
      let plain: string;
      try { plain = decryptChatContent({ ...m, aad_version: 0 }); }
      catch { skipped++; console.error(`[migrate] message ${m.id} cannot be decrypted with the configured keys; left unchanged`); continue; }
      const e = encryptChatContent(plain, undefined, undefined, { kind: 'message', conversationId: m.conversation_id, messageId: m.id, role: m.role });
      await t.query(
        `UPDATE ai_messages SET encrypted_content=$2, nonce=$3, authentication_tag=$4, encryption_version=$5, aad_version=$6 WHERE id=$1 AND aad_version=0`,
        [m.id, e.encrypted_content, e.nonce, e.authentication_tag, e.encryption_version, e.aad_version]);
      messages++;
    }
    return batch.length;
  });
  if (n < BATCH) break;
}

const left = (await rows(`SELECT (SELECT count(*) FROM ai_messages WHERE aad_version = 0)::int AS messages,
                                 (SELECT count(*) FROM ai_conversations WHERE encrypted_title IS NULL AND title <> '')::int AS titles`))[0];
console.log(`[migrate] titles encrypted: ${titles}, messages re-encrypted under "${ring.activeVersion}" with AAD: ${messages}, skipped: ${skipped}`);
console.log(`[migrate] still in old format -> messages: ${left.messages}, titles: ${left.titles}`);
console.log('[migrate] Next: VACUUM FULL ai_conversations, ai_messages. Do NOT remove the v1 key until "still in old format" is 0 and old backups have expired.');
await closePool();