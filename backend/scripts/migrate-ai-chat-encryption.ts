import { assertConfig } from '../src/config.js';
import { closePool, getPool } from '../src/db.js';
import { encryptChatContent } from '../src/services/chat-crypto.js';

assertConfig();
const pool = getPool();

try {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('LOCK TABLE ai_conversations, ai_messages IN ACCESS EXCLUSIVE MODE');
    await client.query(`
      ALTER TABLE ai_conversations
        ADD COLUMN IF NOT EXISTS title TEXT,
        ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ;
      UPDATE ai_conversations SET title = 'Study session' WHERE title IS NULL;
      UPDATE ai_conversations c
         SET updated_at = GREATEST(c.created_at, COALESCE(
           (SELECT max(m.created_at) FROM ai_messages m WHERE m.conversation_id = c.id),
           c.created_at
         ))
       WHERE updated_at IS NULL;
      ALTER TABLE ai_conversations
        ALTER COLUMN title SET DEFAULT 'Study session',
        ALTER COLUMN title SET NOT NULL,
        ALTER COLUMN updated_at SET DEFAULT now(),
        ALTER COLUMN updated_at SET NOT NULL;
      ALTER TABLE ai_messages
        ADD COLUMN IF NOT EXISTS encrypted_content BYTEA,
        ADD COLUMN IF NOT EXISTS nonce BYTEA,
        ADD COLUMN IF NOT EXISTS authentication_tag BYTEA,
        ADD COLUMN IF NOT EXISTS encryption_version TEXT;
    `);

    const legacy = await client.query(`
      SELECT EXISTS (
        SELECT 1 FROM information_schema.columns
         WHERE table_schema = current_schema()
           AND table_name = 'ai_messages'
           AND column_name = 'content'
      ) AS has_content
    `);
    if (legacy.rows[0].has_content) {
      const { rows } = await client.query('SELECT id, content FROM ai_messages ORDER BY id FOR UPDATE');
      for (const row of rows) {
        if (typeof row.content !== 'string') throw new Error('Legacy chat contains an invalid plaintext message');
        const encrypted = encryptChatContent(row.content);
        await client.query(
          `UPDATE ai_messages
              SET encrypted_content = $2, nonce = $3, authentication_tag = $4, encryption_version = $5
            WHERE id = $1`,
          [row.id, encrypted.encrypted_content, encrypted.nonce, encrypted.authentication_tag, encrypted.encryption_version],
        );
      }
      await client.query('ALTER TABLE ai_messages DROP COLUMN content');
    }

    const incomplete = await client.query(`
      SELECT EXISTS (
        SELECT 1 FROM ai_messages
         WHERE encrypted_content IS NULL OR nonce IS NULL OR authentication_tag IS NULL OR encryption_version IS NULL
      ) AS has_incomplete
    `);
    if (incomplete.rows[0].has_incomplete) {
      throw new Error('Chat migration found messages without complete encrypted content');
    }
    await client.query(`
      ALTER TABLE ai_messages
        ALTER COLUMN encrypted_content SET NOT NULL,
        ALTER COLUMN nonce SET NOT NULL,
        ALTER COLUMN authentication_tag SET NOT NULL,
        ALTER COLUMN encryption_version SET NOT NULL;
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'ai_messages'::regclass AND conname = 'ai_messages_nonce_length') THEN
          ALTER TABLE ai_messages ADD CONSTRAINT ai_messages_nonce_length CHECK (octet_length(nonce) = 12);
        END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'ai_messages'::regclass AND conname = 'ai_messages_authentication_tag_length') THEN
          ALTER TABLE ai_messages ADD CONSTRAINT ai_messages_authentication_tag_length CHECK (octet_length(authentication_tag) = 16);
        END IF;
      END $$;
      CREATE INDEX IF NOT EXISTS ix_ai_conversations_owner_updated
        ON ai_conversations(user_id, updated_at DESC);
    `);
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
  await pool.query('VACUUM (FULL, ANALYZE) ai_messages');
  console.log('AI chat encryption migration completed and legacy table storage was rewritten.');
} catch (error) {
  const code = error && typeof error === 'object' && 'code' in error ? ` (code=${error.code})` : '';
  console.error(`AI chat encryption migration failed${code}; no message contents or secrets were logged.`);
  process.exitCode = 1;
} finally {
  await closePool();
}
