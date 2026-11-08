BEGIN;
ALTER TABLE ai_conversations
  ADD COLUMN IF NOT EXISTS teaching_mode              TEXT     NOT NULL DEFAULT 'learn',
  ADD COLUMN IF NOT EXISTS session_anchor_id          BIGINT,
  ADD COLUMN IF NOT EXISTS session_turns              INT      NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS summary_through_id         BIGINT   NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS encrypted_summary          BYTEA,
  ADD COLUMN IF NOT EXISTS summary_nonce              BYTEA,
  ADD COLUMN IF NOT EXISTS summary_authentication_tag BYTEA,
  ADD COLUMN IF NOT EXISTS summary_encryption_version TEXT,
  ADD COLUMN IF NOT EXISTS summary_aad_version        SMALLINT NOT NULL DEFAULT 0;

DO $$ BEGIN ALTER TABLE ai_conversations ADD CONSTRAINT ai_conversations_teaching_mode_check
  CHECK (teaching_mode IN ('learn','hint','code','practice'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE ai_conversations ADD CONSTRAINT ai_conversations_summary_nonce_length
  CHECK (summary_nonce IS NULL OR octet_length(summary_nonce) = 12);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN ALTER TABLE ai_conversations ADD CONSTRAINT ai_conversations_summary_tag_length
  CHECK (summary_authentication_tag IS NULL OR octet_length(summary_authentication_tag) = 16);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS ai_preferences (
  user_id            UUID PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  explanation_level  TEXT NOT NULL DEFAULT 'intermediate' CHECK (explanation_level IN ('beginner','intermediate','advanced')),
  response_style     TEXT NOT NULL DEFAULT 'step_by_step' CHECK (response_style IN ('step_by_step','examples','concise')),
  preferred_language TEXT NOT NULL DEFAULT 'Auto'         CHECK (preferred_language IN ('English','Bangla','Auto')),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE ai_preferences ENABLE ROW LEVEL SECURITY;
COMMIT;