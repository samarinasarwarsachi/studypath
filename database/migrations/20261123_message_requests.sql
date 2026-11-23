-- StudyPath: message requests for direct messages. Idempotent: safe to run more than once.
--   * The first message to someone you are not connected with is a "message request".
--   * The receiver can accept or decline it. Only after accepting can they reply (replying also accepts).
--   * Existing conversations stay normal conversations (status 'accepted').
--   * People who already have an accepted / completed file request between them are connected,
--     so their conversations start as 'accepted'.

ALTER TABLE conversations
  ADD COLUMN IF NOT EXISTS status       TEXT NOT NULL DEFAULT 'accepted',
  ADD COLUMN IF NOT EXISTS initiated_by UUID REFERENCES users(id) ON DELETE SET NULL;

ALTER TABLE conversations DROP CONSTRAINT IF EXISTS conversations_status_check;
ALTER TABLE conversations ADD CONSTRAINT conversations_status_check
  CHECK (status IN ('pending', 'accepted', 'declined'));

CREATE INDEX IF NOT EXISTS ix_conv_status_low  ON conversations (user_low_id,  status);
CREATE INDEX IF NOT EXISTS ix_conv_status_high ON conversations (user_high_id, status);
CREATE INDEX IF NOT EXISTS ix_conv_initiator   ON conversations (initiated_by, status, created_at);