-- StudyPath: Research hub upgrade (paper metadata + personal reading library).
-- Idempotent: safe to run more than once.
--   * Existing database  -> run this file once in the Supabase SQL Editor.
--   * New database       -> paste this file at the very END of schema.sql (or run it right after schema.sql).

-- Shared catalogue facts about a paper (same for everybody)
ALTER TABLE resources
  ADD COLUMN IF NOT EXISTS year SMALLINT CHECK (year IS NULL OR year BETWEEN 1800 AND 2200),
  ADD COLUMN IF NOT EXISTS doi  TEXT     CHECK (doi  IS NULL OR doi ~* '^10\.[0-9]{4,9}/[^[:space:]]+$');
CREATE INDEX IF NOT EXISTS ix_resources_doi ON resources (lower(doi)) WHERE doi IS NOT NULL;

-- Personal reading library (private to each user)
DO $$ BEGIN
  CREATE TYPE reading_status AS ENUM ('to_read', 'reading', 'read');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

ALTER TABLE user_resources
  ADD COLUMN IF NOT EXISTS reading_status reading_status NOT NULL DEFAULT 'to_read',
  ADD COLUMN IF NOT EXISTS notes          TEXT CHECK (notes IS NULL OR char_length(notes) <= 4000),
  ADD COLUMN IF NOT EXISTS tags           TEXT[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS is_favorite    BOOLEAN NOT NULL DEFAULT FALSE;