BEGIN;

-- Canonical application limit: 20 MiB (20 * 1024 * 1024 bytes).
-- Migration 009 follows this migration to explicitly grandfather pre-existing
-- larger rows while preventing new or increased oversized values.

ALTER TABLE public.files
  DROP CONSTRAINT IF EXISTS files_size_bytes_check;

ALTER TABLE public.files
  ADD CONSTRAINT files_size_bytes_check
  CHECK (size_bytes > 0 AND size_bytes <= 20 * 1024 * 1024)
  NOT VALID;

ALTER TABLE public.storage_upload_intents
  DROP CONSTRAINT IF EXISTS storage_upload_intents_check;

ALTER TABLE public.storage_upload_intents
  ADD CONSTRAINT storage_upload_intents_check
  CHECK (reserved_bytes >= expected_size_bytes
     AND reserved_bytes <= 20 * 1024 * 1024)
  NOT VALID;

ALTER TABLE public.storage_upload_intents
  DROP CONSTRAINT IF EXISTS storage_upload_intents_expected_size_bytes_check;

ALTER TABLE public.storage_upload_intents
  ADD CONSTRAINT storage_upload_intents_expected_size_bytes_check
  CHECK (expected_size_bytes > 0
     AND expected_size_bytes <= 20 * 1024 * 1024)
  NOT VALID;

COMMIT;
