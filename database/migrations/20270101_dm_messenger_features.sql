-- Messenger-style DM features: pinned messages, themes, quick emoji, nicknames,
-- mute notifications, message permissions, disappearing messages, read receipts,
-- restrict, and end-to-end encryption verification metadata.

ALTER TABLE public.conversations
  ADD COLUMN IF NOT EXISTS theme_id TEXT NOT NULL DEFAULT 'default',
  ADD COLUMN IF NOT EXISTS quick_emoji TEXT,
  ADD COLUMN IF NOT EXISTS nickname_low TEXT,
  ADD COLUMN IF NOT EXISTS nickname_high TEXT,
  ADD COLUMN IF NOT EXISTS muted_until_low TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS muted_until_high TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS allow_sharing BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS disappearing_seconds INTEGER,
  ADD COLUMN IF NOT EXISTS read_receipts_low BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS read_receipts_high BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS restricted_low BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS restricted_high BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS e2ee_verified_low_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS e2ee_verified_high_at TIMESTAMPTZ;

ALTER TABLE public.messages
  ADD COLUMN IF NOT EXISTS pinned_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS pinned_by UUID REFERENCES users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS edited_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS ix_messages_pinned
  ON public.messages(conversation_id, pinned_at DESC)
  WHERE pinned_at IS NOT NULL AND NOT is_removed;

CREATE INDEX IF NOT EXISTS ix_messages_expires
  ON public.messages(expires_at)
  WHERE expires_at IS NOT NULL;
