CREATE OR REPLACE FUNCTION public.start_storage_account_deletion(
  p_user_id UUID,
  p_worker_id TEXT,
  p_lease_seconds INTEGER
)
RETURNS TABLE(lease_owner TEXT, lease_generation BIGINT, lease_token UUID)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE c public.storage_account_deletion%ROWTYPE;
BEGIN
  SELECT * INTO c
  FROM public.storage_account_deletion
  WHERE user_id=p_user_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Permanent account coordination missing'; END IF;
  IF c.state NOT IN ('inactive','failed') THEN
    RAISE EXCEPTION 'Account deletion already in progress';
  END IF;

  UPDATE public.storage_account_deletion AS d
  SET state='starting',
      lease_owner=p_worker_id,
      lease_generation=d.lease_generation+1,
      lease_token=gen_random_uuid(),
      lease_until=now()+make_interval(secs=>p_lease_seconds),
      terminal_reason=NULL,
      failed_at=NULL,
      updated_at=now()
  WHERE d.user_id=p_user_id AND d.state IN ('inactive','failed')
  RETURNING d.lease_owner,d.lease_generation,d.lease_token
  INTO lease_owner,lease_generation,lease_token;
  RETURN NEXT;
END;
$$;
