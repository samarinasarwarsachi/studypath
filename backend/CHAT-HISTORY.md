# Encrypted AI chat history

The API persists AI conversations in `ai_conversations` and messages in `ai_messages`. Messages are encrypted in the API process with Node.js AES-256-GCM before insertion. The database stores ciphertext, a fresh 12-byte nonce, the 16-byte authentication tag, and a key version; it has no plaintext message column after the migration. The existing Supabase-authenticated API remains the only database access path.

## Configure encryption keys

Set these variables in the backend's secret environment, never in the frontend:

- `CHAT_ENCRYPTION_KEYS`: comma-separated `version:base64-key` entries. Each key must decode to exactly 32 bytes.
- `CHAT_ENCRYPTION_ACTIVE_VERSION`: the version used for new messages, and it must be present in the key list.

Generate a key with `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"`. Back up keys securely: losing a key makes messages encrypted with it unrecoverable. Do not commit populated secret values.

For rotation, add a new version while retaining previous versions, then set it active, for example `CHAT_ENCRYPTION_KEYS=v1:<old>,v2:<new>` and `CHAT_ENCRYPTION_ACTIVE_VERSION=v2`. Reads select the key by each message's `encryption_version`. Remove an old key only after all messages using it have been re-encrypted and backups requiring it have expired.

## Existing database migration

Back up the database and configure the new encryption key variables before migrating. Stop all old API instances first so they cannot write plaintext after the migration; deploy the new code, migrate while the API is stopped, then start the new version. From `backend`, run:

```sh
npm run chat:migrate-encryption
```

The migration locks the AI chat tables, encrypts each legacy plaintext row in a single transaction, drops the old `content` column, adds conversation titles/update timestamps, and enforces non-null encrypted fields. It then runs `VACUUM FULL` on `ai_messages` to rewrite live table storage and reclaim legacy plaintext pages. Schedule this during a maintenance window: `VACUUM FULL` takes an exclusive table lock. If encryption or a database operation fails before commit, the transaction rolls back and the original rows remain unchanged. The migration is safe to rerun after success. No plaintext rollback is provided; restore the pre-migration backup only if a rollback is required.

For a new database, use the encrypted AI table definitions in `database/schema.sql` instead of running this legacy migration. Configure the key before starting the API; startup validates key format and active-version availability and fails closed if they are missing or invalid. Expire or securely protect pre-migration database backups, WAL archives, and replicas according to the organization's retention policy; application-level encryption cannot retroactively encrypt these historical copies.

## API

All endpoints below require the existing authenticated bearer token. Ownership is checked against the verified `req.user.id`; unknown and other users' IDs both return 404.

- `POST /api/ai` accepts `question` and optional `conversation_id`. Without an ID it creates a conversation. AI context is loaded from the last six messages in that owned conversation; client-provided `history` is ignored.
- `POST /api/ai/conversations`, `GET /api/ai/conversations`, `GET /api/ai/conversations/:id`, `DELETE /api/ai/conversations/:id`
- `GET /api/ai/messages/:id`, `PATCH /api/ai/messages/:id`, `DELETE /api/ai/messages/:id`
- `GET /api/ai/usage` and the compatibility endpoint `DELETE /api/ai/conversation` (clears all of the current user's conversations)

The encryption protects message contents stored in the database, not plaintext during backend processing or information deliberately sent to the configured AI provider. The API sends only the current question and up to six messages from the authorized conversation.
