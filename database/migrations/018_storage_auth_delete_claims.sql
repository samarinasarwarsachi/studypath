BEGIN;

ALTER TABLE public.storage_account_deletion
  ADD COLUMN IF NOT EXISTS auth_deleted_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS auth_delete_lease_owner TEXT,
  ADD COLUMN IF NOT EXISTS auth_delete_lease_generation BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS auth_delete_lease_token UUID,
  ADD COLUMN IF NOT EXISTS auth_delete_lease_until TIMESTAMPTZ;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'public.storage_account_deletion'::regclass
      AND conname = 'storage_account_auth_delete_lease_check'
  ) THEN
    ALTER TABLE public.storage_account_deletion
      ADD CONSTRAINT storage_account_auth_delete_lease_check CHECK (
        (auth_delete_lease_owner IS NULL AND auth_delete_lease_token IS NULL AND auth_delete_lease_until IS NULL)
        OR
        (auth_delete_lease_owner IS NOT NULL AND auth_delete_lease_token IS NOT NULL AND auth_delete_lease_until IS NOT NULL)
      );
  END IF;
END;
$$;

CREATE INDEX IF NOT EXISTS ix_storage_account_auth_delete_due
  ON public.storage_account_deletion(auth_delete_next_attempt_at, auth_delete_lease_until)
  WHERE state = 'completed' AND auth_deleted_at IS NULL;

CREATE OR REPLACE FUNCTION public.claim_storage_account_auth_deletion(
  p_worker_id TEXT,
  p_lease_seconds INTEGER,
  p_limit INTEGER
)
RETURNS TABLE(
  user_id UUID,
  lease_owner TEXT,
  lease_generation BIGINT,
  lease_token UUID
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF p_worker_id IS NULL OR btrim(p_worker_id) = ''
     OR p_lease_seconds NOT BETWEEN 30 AND 3600
     OR p_limit NOT BETWEEN 1 AND 1000 THEN
    RAISE EXCEPTION 'Invalid account Auth deletion lease parameters';
  END IF;

  RETURN QUERY
  WITH candidates AS (
    SELECT deletion.user_id
    FROM public.storage_account_deletion AS deletion
    WHERE deletion.state = 'completed'
      AND deletion.auth_deleted_at IS NULL
      AND (deletion.auth_delete_next_attempt_at IS NULL OR deletion.auth_delete_next_attempt_at <= now())
      AND (deletion.auth_delete_lease_until IS NULL OR deletion.auth_delete_lease_until <= now())
    ORDER BY deletion.auth_delete_next_attempt_at NULLS FIRST, deletion.completed_at, deletion.user_id
    LIMIT p_limit
      FOR UPDATE SKIP LOCKED
  )
  UPDATE public.storage_account_deletion AS deletion
  SET auth_delete_lease_owner = p_worker_id,
      auth_delete_lease_generation = deletion.auth_delete_lease_generation + 1,
      auth_delete_lease_token = gen_random_uuid(),
      auth_delete_lease_until = now() + make_interval(secs => p_lease_seconds),
      updated_at = now()
  FROM candidates
  WHERE deletion.user_id = candidates.user_id
  RETURNING deletion.user_id,
            deletion.auth_delete_lease_owner,
            deletion.auth_delete_lease_generation,
            deletion.auth_delete_lease_token;
END;
$$;

CREATE OR REPLACE FUNCTION public.finish_storage_account_auth_deletion(
  p_user_id UUID,
  p_lease_owner TEXT,
  p_lease_generation BIGINT,
  p_lease_token UUID,
  p_error_type TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  UPDATE public.storage_account_deletion AS deletion
  SET auth_deleted_at = CASE WHEN p_error_type IS NULL THEN now() ELSE NULL END,
      auth_delete_attempt_count = CASE
        WHEN p_error_type IS NULL THEN deletion.auth_delete_attempt_count
        ELSE deletion.auth_delete_attempt_count + 1
      END,
      auth_delete_next_attempt_at = CASE
        WHEN p_error_type IS NULL THEN NULL
        ELSE now() + make_interval(
          secs => LEAST(86400, (30 * power(2, LEAST(deletion.auth_delete_attempt_count, 10)))::INTEGER)
        )
      END,
      terminal_reason = CASE
        WHEN p_error_type IS NULL THEN deletion.terminal_reason
        ELSE left(COALESCE(p_error_type, 'provider-error'), 100)
      END,
      auth_delete_lease_owner = NULL,
      auth_delete_lease_token = NULL,
      auth_delete_lease_until = NULL,
      updated_at = now()
  WHERE deletion.user_id = p_user_id
    AND deletion.state = 'completed'
    AND deletion.auth_delete_lease_owner = p_lease_owner
    AND deletion.auth_delete_lease_generation = p_lease_generation
    AND deletion.auth_delete_lease_token = p_lease_token;

  IF FOUND THEN
    RETURN TRUE;
  END IF;

  RETURN NOT EXISTS (
    SELECT 1 FROM public.storage_account_deletion AS deletion WHERE deletion.user_id = p_user_id
  );
END;
$$;

REVOKE ALL ON FUNCTION public.claim_storage_account_auth_deletion(TEXT, INTEGER, INTEGER)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.finish_storage_account_auth_deletion(UUID, TEXT, BIGINT, UUID, TEXT)
  FROM PUBLIC, anon, authenticated;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.claim_storage_account_auth_deletion(TEXT, INTEGER, INTEGER) TO service_role';
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.finish_storage_account_auth_deletion(UUID, TEXT, BIGINT, UUID, TEXT) TO service_role';
  END IF;
END;
$$;

COMMIT;
