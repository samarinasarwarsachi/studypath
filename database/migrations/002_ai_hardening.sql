BEGIN;
ALTER TABLE ai_messages ADD COLUMN IF NOT EXISTS aad_version SMALLINT NOT NULL DEFAULT 0;

ALTER TABLE ai_conversations
  ADD COLUMN IF NOT EXISTS encrypted_title           BYTEA,
  ADD COLUMN IF NOT EXISTS title_nonce               BYTEA,
  ADD COLUMN IF NOT EXISTS title_authentication_tag  BYTEA,
  ADD COLUMN IF NOT EXISTS title_encryption_version  TEXT,
  ADD COLUMN IF NOT EXISTS title_aad_version         SMALLINT NOT NULL DEFAULT 0;
ALTER TABLE ai_conversations ALTER COLUMN title SET DEFAULT '';
DO $$ BEGIN
  ALTER TABLE ai_conversations ADD CONSTRAINT ai_conversations_title_nonce_length
    CHECK (title_nonce IS NULL OR octet_length(title_nonce) = 12);
  ALTER TABLE ai_conversations ADD CONSTRAINT ai_conversations_title_tag_length
    CHECK (title_authentication_tag IS NULL OR octet_length(title_authentication_tag) = 16);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS ai_requests (
  id              BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id         UUID   NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  usage_date      DATE   NOT NULL,
  state           TEXT   NOT NULL DEFAULT 'reserved' CHECK (state IN ('reserved','completed','refunded')),
  reserved_micros BIGINT NOT NULL CHECK (reserved_micros >= 0),
  cost_micros     BIGINT CHECK (cost_micros IS NULL OR cost_micros >= 0),
  input_tokens    INT,
  output_tokens   INT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  settled_at      TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS ix_ai_requests_stale ON ai_requests(created_at) WHERE state = 'reserved';

CREATE TABLE IF NOT EXISTS ai_spend_daily (
  usage_date      DATE PRIMARY KEY,
  reserved_micros BIGINT NOT NULL DEFAULT 0 CHECK (reserved_micros >= 0),
  spent_micros    BIGINT NOT NULL DEFAULT 0 CHECK (spent_micros >= 0)
);

CREATE TABLE IF NOT EXISTS rate_limit_hits (
  key          TEXT        NOT NULL,
  window_start TIMESTAMPTZ NOT NULL,
  hits         INT         NOT NULL DEFAULT 1,
  PRIMARY KEY (key, window_start)
);
ALTER TABLE ai_requests     ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_spend_daily  ENABLE ROW LEVEL SECURITY;
ALTER TABLE rate_limit_hits ENABLE ROW LEVEL SECURITY;
COMMIT;