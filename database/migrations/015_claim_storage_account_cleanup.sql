ALTER TABLE public.storage_account_deletion
  ADD COLUMN IF NOT EXISTS auth_delete_attempt_count INTEGER NOT NULL DEFAULT 0
    CHECK (auth_delete_attempt_count >= 0);

ALTER TABLE public.storage_account_deletion
  ADD COLUMN IF NOT EXISTS auth_delete_next_attempt_at TIMESTAMPTZ;

CREATE OR REPLACE FUNCTION public.claim_storage_account_cleanup(
  p_worker_id TEXT,
  p_lease_seconds INTEGER,
  p_limit INTEGER
)
RETURNS TABLE(
  user_id UUID,
  state TEXT,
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
    RAISE EXCEPTION 'Invalid account cleanup lease parameters';
  END IF;

  RETURN QUERY
  WITH candidates AS (
    SELECT d.user_id
    FROM public.storage_account_deletion d
    WHERE d.state IN ('starting','waiting','cleanup')
      AND (
        d.lease_until <= now()
        OR d.lease_owner LIKE 'account-deletion-request:%'
        OR d.lease_owner = p_worker_id
      )
    ORDER BY d.updated_at, d.user_id
    LIMIT p_limit
      FOR UPDATE SKIP LOCKED
  )
  UPDATE public.storage_account_deletion d
  SET lease_owner=p_worker_id,
      lease_generation=d.lease_generation+1,
      lease_token=gen_random_uuid(),
      lease_until=now()+make_interval(secs=>p_lease_seconds),
      updated_at=now()
  FROM candidates c
  WHERE d.user_id=c.user_id
  RETURNING d.user_id,d.state,d.lease_owner,d.lease_generation,d.lease_token;
END;
$$;

CREATE OR REPLACE FUNCTION public.record_storage_account_auth_delete_failure(
  p_user_id UUID,
  p_error_type TEXT
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  UPDATE public.storage_account_deletion
  SET auth_delete_attempt_count=auth_delete_attempt_count+1,
      auth_delete_next_attempt_at=now()+make_interval(
        secs=>LEAST(86400, (30 * power(2, LEAST(auth_delete_attempt_count, 10)))::INTEGER)
      ),
      terminal_reason=left(COALESCE(p_error_type,'provider-error'),100),
      updated_at=now()
  WHERE user_id=p_user_id AND state='completed';
END;
$$;

REVOKE ALL ON FUNCTION public.claim_storage_account_cleanup(TEXT, INTEGER, INTEGER)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.record_storage_account_auth_delete_failure(UUID, TEXT)
  FROM PUBLIC, anon, authenticated;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.claim_storage_account_cleanup(TEXT, INTEGER, INTEGER) TO service_role';
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.record_storage_account_auth_delete_failure(UUID, TEXT) TO service_role';
  END IF;
END $$;
