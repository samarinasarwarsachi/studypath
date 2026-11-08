-- 003_ai_global_requests.sql (additive, idempotent: safe to run more than once)
-- Counts AI requests per day for the whole app, for free-tier request limits.
ALTER TABLE ai_spend_daily
  ADD COLUMN IF NOT EXISTS request_count BIGINT NOT NULL DEFAULT 0 CHECK (request_count >= 0);