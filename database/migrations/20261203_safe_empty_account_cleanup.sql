CREATE OR REPLACE FUNCTION public.complete_empty_storage_account_deletion(p_user_id UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  account public.storage_account_deletion%ROWTYPE;
BEGIN
  SELECT * INTO account
  FROM public.storage_account_deletion
  WHERE user_id = p_user_id
  FOR UPDATE;

  IF NOT FOUND OR account.state NOT IN ('inactive', 'failed') THEN
    RAISE EXCEPTION 'Account is not eligible for empty-storage cleanup';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.storage_upload_intents
    WHERE owner_id = p_user_id AND status IN ('pending', 'verifying')
  ) THEN
    RAISE EXCEPTION 'Active upload remains';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.files
    WHERE owner_id = p_user_id AND deleted_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Live file remains';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.storage_quotas
    WHERE user_id = p_user_id AND (used_bytes <> 0 OR reserved_bytes <> 0)
  ) THEN
    RAISE EXCEPTION 'Account quota remains';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.storage_account_normal_deletion_objects n
    JOIN public.storage_deletion_outbox d ON d.id = n.outbox_id
    WHERE n.account_deletion_user_id = p_user_id
      AND (n.state <> 'completed' OR d.state IN ('pending', 'deleting', 'retry_wait'))
  ) OR EXISTS (
    SELECT 1 FROM public.storage_account_orphan_objects n
    JOIN public.storage_orphan_cleanup o ON o.id = n.orphan_id
    WHERE n.account_deletion_user_id = p_user_id
      AND (n.state <> 'completed' OR o.state IN ('pending', 'deleting', 'retry_wait'))
  ) THEN
    RAISE EXCEPTION 'Storage cleanup work remains';
  END IF;

  UPDATE public.storage_account_deletion
  SET state = 'completed',
      completed_at = now(),
      lease_owner = NULL,
      lease_token = NULL,
      lease_until = NULL,
      updated_at = now()
  WHERE user_id = p_user_id;

  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION public.complete_empty_storage_account_deletion(UUID)
  FROM PUBLIC, anon, authenticated;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.complete_empty_storage_account_deletion(UUID) TO service_role';
  END IF;
END
$$;
