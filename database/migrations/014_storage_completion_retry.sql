CREATE OR REPLACE FUNCTION public.release_storage_upload_completion_claim(
  p_session_id UUID,
  p_user_id UUID,
  p_worker_id TEXT,
  p_lease_generation BIGINT,
  p_lease_token UUID,
  p_error TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  intent public.storage_upload_sessions%ROWTYPE;
  lifecycle public.storage_object_lifecycle%ROWTYPE;
BEGIN
  SELECT * INTO intent
  FROM public.storage_upload_sessions
  WHERE id=p_session_id AND user_id=p_user_id;
  IF NOT FOUND THEN RETURN false; END IF;

  PERFORM 1 FROM public.storage_account_deletion
  WHERE user_id=p_user_id FOR UPDATE;
  SELECT * INTO lifecycle
  FROM public.storage_object_lifecycle
  WHERE provider=intent.provider AND object_key=intent.object_key
  FOR UPDATE;
  IF NOT FOUND
     OR lifecycle.state <> 'active_upload'
     OR lifecycle.lease_owner IS DISTINCT FROM p_worker_id
     OR lifecycle.lease_generation <> p_lease_generation
     OR lifecycle.lease_token IS DISTINCT FROM p_lease_token THEN
    RETURN false;
  END IF;

  SELECT * INTO intent
  FROM public.storage_upload_sessions
  WHERE id=p_session_id AND user_id=p_user_id
  FOR UPDATE;
  IF NOT FOUND
     OR intent.state <> 'verifying'
     OR intent.lease_owner IS DISTINCT FROM p_worker_id
     OR intent.lease_generation <> p_lease_generation
     OR intent.lease_token IS DISTINCT FROM p_lease_token THEN
    RETURN false;
  END IF;

  UPDATE public.storage_object_lifecycle
  SET lease_until=now(), updated_at=now()
  WHERE provider=intent.provider AND object_key=intent.object_key;
  UPDATE public.storage_upload_sessions
  SET state='uploading',
      lease_until=now(),
      last_error=left(COALESCE(p_error,'Completion attempt failed'),1000),
      updated_at=now()
  WHERE id=p_session_id;
  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.release_storage_upload_completion_claim(UUID, UUID, TEXT, BIGINT, UUID, TEXT)
  FROM PUBLIC, anon, authenticated;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.release_storage_upload_completion_claim(UUID, UUID, TEXT, BIGINT, UUID, TEXT) TO service_role';
  END IF;
END $$;
