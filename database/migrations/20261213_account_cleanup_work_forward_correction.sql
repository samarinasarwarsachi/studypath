BEGIN;

CREATE OR REPLACE FUNCTION public.create_account_cleanup_work(
  p_user_id UUID,
  p_lease_owner TEXT,
  p_lease_generation BIGINT,
  p_lease_token UUID
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  c public.storage_account_deletion%ROWTYPE;
BEGIN
  SELECT * INTO c FROM public.storage_account_deletion
  WHERE user_id = p_user_id FOR UPDATE;
  IF NOT FOUND OR c.state NOT IN ('starting','waiting') THEN
    RAISE EXCEPTION 'Invalid account cleanup state';
  END IF;
  IF c.lease_owner IS DISTINCT FROM p_lease_owner
     OR c.lease_generation IS DISTINCT FROM p_lease_generation
     OR c.lease_token IS DISTINCT FROM p_lease_token
  THEN
    RAISE EXCEPTION 'Stale account deletion lease';
  END IF;

  PERFORM 1 FROM public.storage_account_normal_deletion_objects
  WHERE account_deletion_user_id = p_user_id ORDER BY outbox_id FOR UPDATE;
  PERFORM 1 FROM public.storage_account_orphan_objects
  WHERE account_deletion_user_id = p_user_id ORDER BY orphan_id FOR UPDATE;
  PERFORM 1 FROM public.storage_object_lifecycle AS lifecycle
  JOIN public.storage_upload_intents AS intent
    ON intent.provider = lifecycle.provider AND intent.storage_key = lifecycle.object_key
  WHERE intent.owner_id = p_user_id ORDER BY lifecycle.provider,lifecycle.object_key FOR UPDATE;
  PERFORM 1 FROM public.storage_provider_operations AS operation
  JOIN public.storage_upload_intents AS intent ON intent.id = operation.session_id
  WHERE intent.owner_id = p_user_id ORDER BY operation.id FOR UPDATE;
  PERFORM 1 FROM public.storage_provider_operation_attempts AS attempt
  JOIN public.storage_provider_operations AS operation ON operation.id = attempt.operation_id
  JOIN public.storage_upload_intents AS intent ON intent.id = operation.session_id
  WHERE intent.owner_id = p_user_id ORDER BY attempt.id FOR UPDATE;
  PERFORM 1 FROM public.storage_quotas
  WHERE user_id = p_user_id FOR UPDATE;
  PERFORM 1 FROM public.storage_upload_intents
  WHERE owner_id = p_user_id ORDER BY id FOR UPDATE;
  PERFORM 1 FROM public.files
  WHERE owner_id = p_user_id AND deleted_at IS NULL ORDER BY id FOR UPDATE;
  PERFORM 1 FROM public.storage_usage_movements
  WHERE owner_id = p_user_id ORDER BY id FOR UPDATE;
  PERFORM 1 FROM public.storage_deletion_outbox
  WHERE owner_id = p_user_id ORDER BY id FOR UPDATE;
  -- Require an existing quota row before changing retained-file ownership.
  PERFORM 1
  FROM public.storage_quotas
  WHERE user_id = p_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Storage quota row missing';
  END IF;

  -- Existing account-cleanup movements must match the expected owner and amount.
  IF EXISTS (
    SELECT 1
    FROM public.files AS f
    JOIN public.storage_usage_movements AS movement
      ON movement.source_type = 'account_cleanup'
     AND movement.source_id = 'retained-file:' || f.id::text
    WHERE f.owner_id = p_user_id
      AND f.deleted_at IS NULL
      AND public.file_has_protected_reference(f.id, p_user_id)
      AND NOT EXISTS (
        SELECT 1
        FROM public.storage_deletion_outbox AS deletion
        WHERE deletion.provider = f.storage_provider
          AND deletion.object_key =
            COALESCE(f.provider_object_id, f.storage_key)
      )
      AND (
        movement.owner_id IS DISTINCT FROM p_user_id
        OR movement.delta_bytes IS DISTINCT FROM -f.size_bytes
      )
  ) THEN
    RAISE EXCEPTION 'Conflicting account cleanup quota movement';
  END IF;
  WITH retained AS MATERIALIZED (
    SELECT f.id, f.size_bytes
    FROM public.files AS f
    WHERE f.owner_id = p_user_id
      AND f.deleted_at IS NULL
      AND public.file_has_protected_reference(f.id, p_user_id)
      AND NOT EXISTS (
        SELECT 1 FROM public.storage_deletion_outbox AS deletion
        WHERE deletion.provider = f.storage_provider
          AND deletion.object_key = COALESCE(f.provider_object_id, f.storage_key)
      )
    FOR UPDATE
  ),
  movements AS (
    INSERT INTO public.storage_usage_movements(source_type, source_id, owner_id, delta_bytes)
    SELECT 'account_cleanup', 'retained-file:' || retained.id::text, p_user_id, -retained.size_bytes
    FROM retained
    ON CONFLICT (source_type, source_id) DO NOTHING
    RETURNING delta_bytes
  ),
  quota_delta AS (
    SELECT COALESCE(SUM(delta_bytes), 0) AS delta_bytes FROM movements
  ),
  detached AS (
    UPDATE public.files AS f
    SET owner_id = NULL
    FROM retained
    WHERE f.id = retained.id AND f.owner_id = p_user_id
    RETURNING f.id
  )
  UPDATE public.storage_quotas AS quota
  SET used_bytes = quota.used_bytes + quota_delta.delta_bytes,
      grandfathered_over_quota =
        quota.used_bytes + quota_delta.delta_bytes > quota.quota_bytes,
      updated_at = now()
  FROM quota_delta
  WHERE quota.user_id = p_user_id;

  INSERT INTO public.storage_deletion_outbox(
    file_id, owner_id, provider, object_key, size_bytes, state, next_attempt_at
  )
  SELECT f.id, f.owner_id, f.storage_provider,
         COALESCE(f.provider_object_id, f.storage_key), f.size_bytes, 'pending', now()
  FROM public.files AS f
  WHERE f.owner_id = p_user_id AND f.deleted_at IS NULL
  ON CONFLICT (provider, object_key) DO NOTHING;

  INSERT INTO public.storage_account_normal_deletion_objects(
    account_deletion_user_id, outbox_id, provider, object_key, state
  )
  SELECT p_user_id, deletion.id, deletion.provider, deletion.object_key, 'pending'
  FROM public.storage_deletion_outbox AS deletion
  WHERE deletion.owner_id = p_user_id
  ON CONFLICT (account_deletion_user_id, outbox_id) DO NOTHING;

  INSERT INTO public.storage_orphan_cleanup(provider, object_key, state, next_attempt_at)
  SELECT intent.provider, intent.storage_key, 'pending', now()
  FROM public.storage_upload_intents AS intent
  WHERE intent.owner_id = p_user_id
    AND intent.status = 'cancelled'
    AND NOT EXISTS (
      SELECT 1 FROM public.files AS f
      WHERE f.deleted_at IS NULL
        AND f.storage_provider = intent.provider
        AND COALESCE(f.provider_object_id, f.storage_key) = intent.storage_key
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.storage_deletion_outbox AS deletion
      WHERE deletion.provider = intent.provider AND deletion.object_key = intent.storage_key
    )
  ON CONFLICT (provider, object_key) DO NOTHING;

  INSERT INTO public.storage_account_orphan_objects(
    account_deletion_user_id, orphan_id, provider, object_key, state
  )
  SELECT p_user_id, orphan.id, orphan.provider, orphan.object_key, 'pending'
  FROM public.storage_orphan_cleanup AS orphan
  WHERE EXISTS (
    SELECT 1 FROM public.storage_upload_intents AS intent
    WHERE intent.owner_id = p_user_id
      AND intent.status = 'cancelled'
      AND intent.provider = orphan.provider
      AND intent.storage_key = orphan.object_key
  )
  ON CONFLICT (account_deletion_user_id, orphan_id) DO NOTHING;

  UPDATE public.storage_account_deletion
  SET state = 'cleanup', updated_at = now()
  WHERE user_id = p_user_id
    AND lease_owner = p_lease_owner
    AND lease_generation = p_lease_generation
    AND lease_token = p_lease_token
    AND state IN ('starting','waiting');
END;
$$;

COMMIT;
