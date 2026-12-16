-- Allow a message to quote another message in the same conversation.
ALTER TABLE messages
  ADD COLUMN IF NOT EXISTS reply_to_id BIGINT REFERENCES messages(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS ix_messages_reply_to ON messages(reply_to_id) WHERE reply_to_id IS NOT NULL;
