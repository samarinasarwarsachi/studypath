BEGIN;

-- Migration 008 tightened checks to 20 MiB. Replace those checks with
-- grandfather-aware constraints so existing larger rows remain operable.
ALTER TABLE public.files
  DROP CONSTRAINT IF EXISTS files_size_bytes_check;
ALTER TABLE public.storage_upload_intents
  DROP CONSTRAINT IF EXISTS storage_upload_intents_check;
ALTER TABLE public.storage_upload_intents
  DROP CONSTRAINT IF EXISTS storage_upload_intents_expected_size_bytes_check;

ALTER TABLE public.files
  ADD COLUMN IF NOT EXISTS storage_limit_legacy BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE public.storage_upload_intents
  ADD COLUMN IF NOT EXISTS storage_limit_legacy BOOLEAN NOT NULL DEFAULT false;

UPDATE public.files
SET storage_limit_legacy = true
WHERE size_bytes > 20 * 1024 * 1024;

UPDATE public.storage_upload_intents
SET storage_limit_legacy = true
WHERE expected_size_bytes > 20 * 1024 * 1024
   OR reserved_bytes > 20 * 1024 * 1024;

ALTER TABLE public.files
  ADD CONSTRAINT files_size_bytes_check
  CHECK (
    size_bytes > 0
    AND (size_bytes <= 20 * 1024 * 1024 OR storage_limit_legacy)
  )
  NOT VALID;

ALTER TABLE public.storage_upload_intents
  ADD CONSTRAINT storage_upload_intents_check
  CHECK (
    reserved_bytes >= expected_size_bytes
    AND (reserved_bytes <= 20 * 1024 * 1024 OR storage_limit_legacy)
  )
  NOT VALID;

ALTER TABLE public.storage_upload_intents
  ADD CONSTRAINT storage_upload_intents_expected_size_bytes_check
  CHECK (
    expected_size_bytes > 0
    AND (expected_size_bytes <= 20 * 1024 * 1024 OR storage_limit_legacy)
  )
  NOT VALID;

CREATE OR REPLACE FUNCTION public.enforce_storage_file_size_limit()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.size_bytes > 20 * 1024 * 1024 OR NEW.storage_limit_legacy THEN
      RAISE EXCEPTION 'New files cannot exceed 20 MiB';
    END IF;
    NEW.storage_limit_legacy := false;
  ELSIF OLD.storage_limit_legacy THEN
    IF NEW.size_bytes > OLD.size_bytes THEN
      RAISE EXCEPTION 'Grandfathered file size cannot be increased';
    END IF;
    NEW.storage_limit_legacy := NEW.size_bytes > 20 * 1024 * 1024;
  ELSE
    IF NEW.size_bytes > 20 * 1024 * 1024 OR NEW.storage_limit_legacy THEN
      RAISE EXCEPTION 'Files cannot exceed 20 MiB';
    END IF;
    NEW.storage_limit_legacy := false;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS enforce_storage_file_size_limit ON public.files;
CREATE TRIGGER enforce_storage_file_size_limit
BEFORE INSERT OR UPDATE OF size_bytes, storage_limit_legacy
ON public.files
FOR EACH ROW
EXECUTE FUNCTION public.enforce_storage_file_size_limit();

CREATE OR REPLACE FUNCTION public.enforce_storage_upload_intent_size_limit()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.expected_size_bytes > 20 * 1024 * 1024
       OR NEW.reserved_bytes > 20 * 1024 * 1024
       OR NEW.storage_limit_legacy
    THEN
      RAISE EXCEPTION 'New upload intents cannot exceed 20 MiB';
    END IF;
    NEW.storage_limit_legacy := false;
  ELSIF OLD.storage_limit_legacy THEN
    IF NEW.expected_size_bytes > OLD.expected_size_bytes
       OR NEW.reserved_bytes > OLD.reserved_bytes
    THEN
      RAISE EXCEPTION 'Grandfathered upload intent sizes cannot be increased';
    END IF;
    NEW.storage_limit_legacy :=
      NEW.expected_size_bytes > 20 * 1024 * 1024
      OR NEW.reserved_bytes > 20 * 1024 * 1024;
  ELSE
    IF NEW.expected_size_bytes > 20 * 1024 * 1024
       OR NEW.reserved_bytes > 20 * 1024 * 1024
       OR NEW.storage_limit_legacy
    THEN
      RAISE EXCEPTION 'Upload intents cannot exceed 20 MiB';
    END IF;
    NEW.storage_limit_legacy := false;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS enforce_storage_upload_intent_size_limit
  ON public.storage_upload_intents;
CREATE TRIGGER enforce_storage_upload_intent_size_limit
BEFORE INSERT OR UPDATE OF
  expected_size_bytes, reserved_bytes, storage_limit_legacy
ON public.storage_upload_intents
FOR EACH ROW
EXECUTE FUNCTION public.enforce_storage_upload_intent_size_limit();

-- Keep the existing private Supabase bucket cap aligned with the application.
UPDATE storage.buckets
SET file_size_limit = 20 * 1024 * 1024
WHERE name = 'studypath-files';

COMMIT;
