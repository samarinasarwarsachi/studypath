BEGIN;

ALTER TABLE public.storage_upload_sessions
  ADD COLUMN IF NOT EXISTS abort_attempt_count INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS abort_next_attempt_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS abort_lease_owner TEXT,
  ADD COLUMN IF NOT EXISTS abort_lease_generation BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS abort_lease_token UUID,
  ADD COLUMN IF NOT EXISTS abort_lease_until TIMESTAMPTZ;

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
  WHERE id = p_session_id AND user_id = p_user_id;
  IF NOT FOUND THEN RETURN false; END IF;

  PERFORM 1 FROM public.storage_account_deletion
  WHERE user_id = p_user_id FOR UPDATE;
  PERFORM 1 FROM public.storage_account_normal_deletion_objects
  WHERE account_deletion_user_id = p_user_id ORDER BY outbox_id FOR UPDATE;
  PERFORM 1 FROM public.storage_account_orphan_objects
  WHERE account_deletion_user_id = p_user_id ORDER BY orphan_id FOR UPDATE;
  PERFORM 1 FROM public.storage_object_lifecycle
  WHERE provider = intent.provider AND object_key = intent.object_key FOR UPDATE;
  PERFORM 1 FROM public.storage_provider_operations
  WHERE provider = intent.provider AND object_key = intent.object_key
    AND state IN ('pending','claimed','running','unknown','recovery_required')
  ORDER BY id FOR UPDATE;
  PERFORM 1 FROM public.storage_provider_operation_attempts
  WHERE provider = intent.provider AND object_key = intent.object_key
    AND state IN ('started','running','unknown')
  ORDER BY id FOR UPDATE;

  SELECT * INTO quota
  FROM public.storage_quotas
  WHERE user_id = p_user_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Storage quota row is missing'; END IF;

  SELECT * INTO intent
  FROM public.storage_upload_sessions
  WHERE id = p_session_id AND user_id = p_user_id
  FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF intent.state IN ('cancelled','expired','failed','finalized','quarantined') THEN
    RETURN intent.state IN ('cancelled','expired');
  END IF;
  IF intent.state NOT IN ('initiated','uploading','verifying') THEN
    RETURN false;
  END IF;
  IF quota.reserved_bytes < intent.reserved_bytes THEN
    RAISE EXCEPTION 'Storage reservation accounting is inconsistent';
  END IF;

  UPDATE public.storage_quotas
  SET reserved_bytes = reserved_bytes - intent.reserved_bytes,
      updated_at = now()
  WHERE user_id = p_user_id;

  UPDATE public.storage_upload_sessions
  SET state = CASE WHEN p_reason = 'expired' THEN 'expired' ELSE 'cancelled' END,
      last_error = left(p_reason, 1000),
      abort_requested_at = CASE
        WHEN intent.provider_upload_id IS NOT NULL THEN COALESCE(abort_requested_at, now())
        ELSE abort_requested_at
      END,
      completed_at = now(),
      lease_owner = NULL,
      lease_token = NULL,
      lease_until = NULL,
      updated_at = now()
  WHERE id = p_session_id;

  DELETE FROM public.storage_upload_parts WHERE session_id = p_session_id;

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

CREATE OR REPLACE FUNCTION public.claim_storage_multipart_abort(
  p_worker_id TEXT,
  p_lease_seconds INTEGER,
  p_limit INTEGER DEFAULT 100
)
RETURNS TABLE(
  session_id UUID,
  provider TEXT,
  object_key TEXT,
  provider_upload_id TEXT,
  lease_generation BIGINT,
  lease_token UUID
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  intent public.storage_upload_sessions%ROWTYPE;
BEGIN
  FOR intent IN
    SELECT s.*
      FROM public.storage_upload_sessions s
     WHERE s.state IN ('cancelled','expired')
       AND s.provider_upload_id IS NOT NULL
       AND s.abort_requested_at IS NOT NULL
       AND s.abort_completed_at IS NULL
       AND (s.abort_next_attempt_at IS NULL OR s.abort_next_attempt_at <= now())
       AND (s.abort_lease_until IS NULL OR s.abort_lease_until <= now())
     ORDER BY s.abort_requested_at
     LIMIT GREATEST(1, LEAST(p_limit, 500))
     FOR UPDATE SKIP LOCKED
  LOOP
    UPDATE public.storage_upload_sessions s
       SET abort_lease_owner = p_worker_id,
           abort_lease_generation = abort_lease_generation + 1,
           abort_lease_token = gen_random_uuid(),
           abort_lease_until = now() + make_interval(secs => p_lease_seconds),
           abort_attempt_count = abort_attempt_count + 1,
           updated_at = now()
     WHERE s.id = intent.id
     RETURNING s.* INTO intent;
    session_id := intent.id;
    provider := intent.provider;
    object_key := intent.object_key;
    provider_upload_id := intent.provider_upload_id;
    lease_generation := intent.abort_lease_generation;
    lease_token := intent.abort_lease_token;
    RETURN NEXT;
  END LOOP;
END;
$$;

CREATE OR REPLACE FUNCTION public.finish_storage_multipart_abort(
  p_session_id UUID,
  p_worker_id TEXT,
  p_lease_generation BIGINT,
  p_lease_token UUID,
  p_error TEXT DEFAULT NULL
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
   WHERE id = p_session_id
   FOR UPDATE;
  IF NOT FOUND
     OR intent.abort_lease_owner IS DISTINCT FROM p_worker_id
     OR intent.abort_lease_generation IS DISTINCT FROM p_lease_generation
     OR intent.abort_lease_token IS DISTINCT FROM p_lease_token
     OR intent.abort_lease_until <= now() THEN
    RETURN false;
  END IF;

  UPDATE public.storage_upload_sessions
     SET abort_completed_at = CASE WHEN p_error IS NULL THEN now() ELSE abort_completed_at END,
         abort_next_attempt_at = CASE
           WHEN p_error IS NULL THEN NULL
           ELSE now() + make_interval(secs => LEAST(3600, 15 * (2 ^ LEAST(abort_attempt_count, 8))::INTEGER))
         END,
         last_error = CASE WHEN p_error IS NULL THEN NULL ELSE left(p_error, 1000) END,
         abort_lease_owner = NULL,
         abort_lease_token = NULL,
         abort_lease_until = NULL,
         updated_at = now()
   WHERE id = p_session_id;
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
    SELECT *
      FROM public.storage_upload_sessions
     WHERE state IN ('initiated','uploading','verifying')
       AND expires_at <= now()
       AND (state <> 'verifying' OR lease_until <= now())
     ORDER BY expires_at
     LIMIT GREATEST(1, LEAST(p_limit, 500))
  LOOP
    PERFORM public.cancel_storage_upload_session(intent.id, intent.user_id, 'expired');
    expired_count := expired_count + 1;
  END LOOP;
  RETURN expired_count;
END;
$$;

CREATE OR REPLACE FUNCTION public.claim_storage_upload_completion(
  p_session_id UUID,
  p_user_id UUID,
  p_worker_id TEXT,
  p_lease_seconds INTEGER
)
RETURNS public.storage_upload_sessions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  intent public.storage_upload_sessions%ROWTYPE;
  lifecycle public.storage_object_lifecycle%ROWTYPE;
  token UUID := gen_random_uuid();
BEGIN
  SELECT * INTO intent
  FROM public.storage_upload_sessions
  WHERE id = p_session_id AND user_id = p_user_id;
  IF NOT FOUND
     OR intent.state NOT IN ('uploading','verifying')
     OR intent.provider_upload_id IS NULL
     OR intent.expires_at <= now()
     OR (intent.state = 'uploading' AND intent.lease_until <= now())
     OR (intent.state = 'verifying' AND intent.lease_until > now()) THEN
    RETURN NULL;
  END IF;

  PERFORM 1 FROM public.storage_account_deletion
  WHERE user_id = p_user_id FOR UPDATE;
  PERFORM 1 FROM public.storage_account_normal_deletion_objects
  WHERE account_deletion_user_id = p_user_id ORDER BY outbox_id FOR UPDATE;
  PERFORM 1 FROM public.storage_account_orphan_objects
  WHERE account_deletion_user_id = p_user_id ORDER BY orphan_id FOR UPDATE;
  SELECT * INTO lifecycle
  FROM public.storage_object_lifecycle
  WHERE provider = intent.provider AND object_key = intent.object_key
  FOR UPDATE;
  IF NOT FOUND
     OR lifecycle.state <> 'active_upload'
     OR lifecycle.lease_generation <> intent.lease_generation
     OR lifecycle.lease_owner IS DISTINCT FROM intent.lease_owner
     OR lifecycle.lease_token IS DISTINCT FROM intent.lease_token
     OR (intent.state = 'verifying' AND lifecycle.lease_until > now()) THEN
    RETURN NULL;
  END IF;
  PERFORM 1 FROM public.storage_provider_operations
  WHERE provider = intent.provider AND object_key = intent.object_key
    AND state IN ('pending','claimed','running','unknown','recovery_required')
  ORDER BY id FOR UPDATE;
  PERFORM 1 FROM public.storage_provider_operation_attempts
  WHERE provider = intent.provider AND object_key = intent.object_key
    AND state IN ('started','running','unknown')
  ORDER BY id FOR UPDATE;
  PERFORM 1 FROM public.storage_quota_config WHERE id = 1 FOR UPDATE;
  PERFORM 1 FROM public.storage_quotas WHERE user_id = p_user_id FOR UPDATE;

  SELECT * INTO intent
  FROM public.storage_upload_sessions
  WHERE id = p_session_id AND user_id = p_user_id
  FOR UPDATE;
  IF NOT FOUND
     OR intent.state NOT IN ('uploading','verifying')
     OR intent.provider_upload_id IS NULL
     OR intent.expires_at <= now()
     OR (intent.state = 'uploading' AND intent.lease_until <= now())
     OR (intent.state = 'verifying' AND intent.lease_until > now()) THEN
    RETURN NULL;
  END IF;
  IF lifecycle.state <> 'active_upload'
     OR lifecycle.lease_generation <> intent.lease_generation
     OR lifecycle.lease_owner IS DISTINCT FROM intent.lease_owner
     OR lifecycle.lease_token IS DISTINCT FROM intent.lease_token
     OR (intent.state = 'verifying' AND lifecycle.lease_until > now()) THEN
    RETURN NULL;
  END IF;

  UPDATE public.storage_object_lifecycle
  SET lease_owner = p_worker_id,
      lease_generation = lease_generation + 1,
      lease_token = token,
      lease_until = now() + make_interval(secs => p_lease_seconds),
      updated_at = now()
  WHERE provider = intent.provider AND object_key = intent.object_key
  RETURNING * INTO lifecycle;

  UPDATE public.storage_upload_sessions
  SET state = 'verifying',
      lease_owner = p_worker_id,
      lease_generation = lifecycle.lease_generation,
      lease_token = lifecycle.lease_token,
      lease_until = lifecycle.lease_until,
      updated_at = now()
  WHERE id = p_session_id
  RETURNING * INTO intent;
  RETURN intent;
END;
$$;

REVOKE ALL ON FUNCTION public.cancel_storage_upload_session(UUID, UUID, TEXT)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.claim_storage_upload_completion(UUID, UUID, TEXT, INTEGER)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.claim_storage_multipart_abort(TEXT, INTEGER, INTEGER)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.finish_storage_multipart_abort(UUID, TEXT, BIGINT, UUID, TEXT)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.expire_storage_upload_sessions(INTEGER)
  FROM PUBLIC, anon, authenticated;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.cancel_storage_upload_session(UUID, UUID, TEXT) TO service_role';
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.claim_storage_upload_completion(UUID, UUID, TEXT, INTEGER) TO service_role';
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.claim_storage_multipart_abort(TEXT, INTEGER, INTEGER) TO service_role';
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.finish_storage_multipart_abort(UUID, TEXT, BIGINT, UUID, TEXT) TO service_role';
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.expire_storage_upload_sessions(INTEGER) TO service_role';
  END IF;
END;
$$;

COMMIT;
