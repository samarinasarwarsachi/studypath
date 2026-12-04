BEGIN;

CREATE TABLE IF NOT EXISTS public.storage_upload_parts (
  session_id UUID NOT NULL REFERENCES public.storage_upload_sessions(id) ON DELETE CASCADE,
  part_number INTEGER NOT NULL CHECK (part_number BETWEEN 1 AND 10000),
  size_bytes BIGINT NOT NULL CHECK (size_bytes > 0),
  etag TEXT NOT NULL,
  sha256 CHAR(64),
  uploaded_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (session_id, part_number)
);

CREATE INDEX IF NOT EXISTS ix_storage_upload_parts_session
  ON public.storage_upload_parts(session_id, part_number);

ALTER TABLE public.storage_upload_sessions
  ADD COLUMN IF NOT EXISTS last_error TEXT,
  ADD COLUMN IF NOT EXISTS abort_requested_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS abort_completed_at TIMESTAMPTZ;

ALTER TABLE public.storage_upload_parts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.storage_upload_parts FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.record_storage_upload_part(
  p_session_id UUID,
  p_user_id UUID,
  p_part_number INTEGER,
  p_size_bytes BIGINT,
  p_etag TEXT,
  p_sha256 CHAR(64)
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  intent public.storage_upload_sessions%ROWTYPE;
BEGIN
  SELECT * INTO intent
  FROM public.storage_upload_sessions
  WHERE id = p_session_id AND user_id = p_user_id
  FOR UPDATE;
  IF NOT FOUND OR intent.state NOT IN ('initiated','uploading')
     OR intent.expires_at <= now()
     OR p_part_number NOT BETWEEN 1 AND 10000
     OR p_size_bytes <= 0
     OR p_etag IS NULL OR btrim(p_etag) = '' THEN
    RETURN false;
  END IF;

  INSERT INTO public.storage_upload_parts(
    session_id, part_number, size_bytes, etag, sha256
  )
  VALUES(p_session_id, p_part_number, p_size_bytes, btrim(p_etag), p_sha256)
  ON CONFLICT (session_id, part_number) DO UPDATE
  SET size_bytes = EXCLUDED.size_bytes,
      etag = EXCLUDED.etag,
      sha256 = EXCLUDED.sha256,
      uploaded_at = now();

  UPDATE public.storage_upload_sessions
  SET state = 'uploading', updated_at = now()
  WHERE id = p_session_id;
  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.cancel_storage_upload_session(
  p_session_id UUID,
  p_user_id UUID,
  p_reason TEXT DEFAULT 'cancelled'
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  intent public.storage_upload_sessions%ROWTYPE;
  quota public.storage_quotas%ROWTYPE;
BEGIN
  SELECT * INTO intent
  FROM public.storage_upload_sessions
  WHERE id = p_session_id AND user_id = p_user_id
  FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF intent.state IN ('cancelled','expired','failed','finalized') THEN
    RETURN intent.state IN ('cancelled','expired');
  END IF;
  IF intent.state NOT IN ('initiated','uploading','verifying','quarantined') THEN
    RETURN false;
  END IF;

  SELECT * INTO quota
  FROM public.storage_quotas
  WHERE user_id = p_user_id
  FOR UPDATE;
  IF FOUND AND quota.reserved_bytes >= intent.reserved_bytes THEN
    UPDATE public.storage_quotas
    SET reserved_bytes = reserved_bytes - intent.reserved_bytes,
        updated_at = now()
    WHERE user_id = p_user_id;
  END IF;

  UPDATE public.storage_upload_sessions
  SET state = CASE WHEN p_reason = 'expired' THEN 'expired' ELSE 'cancelled' END,
      last_error = left(p_reason, 1000),
      abort_requested_at = CASE WHEN p_reason <> 'expired' THEN now() ELSE abort_requested_at END,
      completed_at = now(),
      lease_owner = NULL,
      lease_token = NULL,
      lease_until = NULL,
      updated_at = now()
  WHERE id = p_session_id;

  UPDATE public.storage_object_lifecycle
  SET state = 'idle',
      lease_owner = NULL,
      lease_token = NULL,
      lease_until = NULL,
      updated_at = now()
  WHERE provider = intent.provider AND object_key = intent.object_key;

  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.expire_storage_upload_sessions(
  p_limit INTEGER DEFAULT 100
)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  expired_count INTEGER := 0;
  intent public.storage_upload_sessions%ROWTYPE;
BEGIN
  FOR intent IN
    SELECT * FROM public.storage_upload_sessions
    WHERE state IN ('initiated','uploading','verifying')
      AND expires_at <= now()
    ORDER BY expires_at
    LIMIT GREATEST(1, LEAST(p_limit, 500))
    FOR UPDATE SKIP LOCKED
  LOOP
    PERFORM public.cancel_storage_upload_session(intent.id, intent.user_id, 'expired');
    expired_count := expired_count + 1;
  END LOOP;
  RETURN expired_count;
END;
$$;

REVOKE ALL ON FUNCTION public.record_storage_upload_part(UUID, UUID, INTEGER, BIGINT, TEXT, CHAR(64))
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.cancel_storage_upload_session(UUID, UUID, TEXT)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.expire_storage_upload_sessions(INTEGER)
  FROM PUBLIC, anon, authenticated;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.record_storage_upload_part(UUID, UUID, INTEGER, BIGINT, TEXT, CHAR(64)) TO service_role';
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.cancel_storage_upload_session(UUID, UUID, TEXT) TO service_role';
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.expire_storage_upload_sessions(INTEGER) TO service_role';
  END IF;
END;
$$;

COMMIT;
