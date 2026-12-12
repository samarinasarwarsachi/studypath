CREATE OR REPLACE FUNCTION public.claim_orphan_cleanup(
  p_outbox_id BIGINT,
  p_worker_id TEXT,
  p_lease_seconds INTEGER
)
RETURNS TABLE (
  provider_operation_id UUID,
  provider_attempt_id UUID,
  lease_generation BIGINT,
  lease_token UUID
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  o public.storage_orphan_cleanup%ROWTYPE;
  op_id UUID := gen_random_uuid();
  attempt_id UUID := gen_random_uuid();
BEGIN
  SELECT *
  INTO o
  FROM public.storage_orphan_cleanup
  WHERE id = p_outbox_id
  FOR UPDATE;

  IF NOT FOUND
     OR o.state NOT IN ('pending','retry_wait')
     OR o.attempt_count >= o.max_attempt_count
  THEN
    RETURN;
  END IF;

  PERFORM 1
  FROM public.storage_object_lifecycle
  WHERE provider = o.provider
    AND object_key = o.object_key
  FOR UPDATE;

  IF EXISTS (
    SELECT 1
    FROM public.storage_provider_operations
    WHERE provider = o.provider
      AND object_key = o.object_key
      AND state IN ('pending','claimed','running','unknown','recovery_required')
  ) THEN
    RAISE EXCEPTION 'Unresolved provider operation';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.files
    WHERE deleted_at IS NULL
      AND storage_provider = o.provider
      AND COALESCE(provider_object_id, storage_key) = o.object_key
  ) THEN
    UPDATE public.storage_orphan_cleanup
    SET state = 'superseded',
        lease_owner = NULL,
        lease_token = NULL,
        lease_until = NULL,
        terminal_reason = 'superseded_by_live_file',
        updated_at = now()
    WHERE id = o.id;
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.storage_upload_sessions
    WHERE provider = o.provider
      AND object_key = o.object_key
      AND state IN ('initiated','uploading','verifying')
  ) THEN
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.storage_deletion_outbox
    WHERE provider = o.provider
      AND object_key = o.object_key
      AND state IN ('pending','deleting','retry_wait')
  ) THEN
    UPDATE public.storage_orphan_cleanup
    SET state = 'superseded',
        lease_owner = NULL,
        lease_token = NULL,
        lease_until = NULL,
        terminal_reason = 'superseded_by_normal_deletion',
        updated_at = now()
    WHERE id = o.id;
    RETURN;
  END IF;

  UPDATE public.storage_object_lifecycle AS lifecycle
  SET state = 'orphan_deletion',
      lease_owner = p_worker_id,
      lease_generation = lifecycle.lease_generation + 1,
      lease_token = gen_random_uuid(),
      lease_until = now() + make_interval(secs => p_lease_seconds),
      updated_at = now()
  WHERE lifecycle.provider = o.provider
    AND lifecycle.object_key = o.object_key
    AND lifecycle.state = 'idle';

  IF NOT FOUND THEN
    RETURN;
  END IF;

  INSERT INTO public.storage_provider_operations (
    id, session_id, outbox_kind, outbox_id, provider, object_key, operation, state
  )
  VALUES (
    op_id, NULL, 'orphan', o.id, o.provider, o.object_key, 'delete', 'running'
  );

  INSERT INTO public.storage_provider_operation_attempts (
    id, operation_id, attempt_number, provider, object_key, operation, state,
    lifecycle_generation, lifecycle_token, lease_owner, lease_until, started_at
  )
  SELECT
    attempt_id, op_id, o.attempt_count + 1, o.provider, o.object_key, 'delete',
    'running', lifecycle.lease_generation, lifecycle.lease_token,
    lifecycle.lease_owner, lifecycle.lease_until, now()
  FROM public.storage_object_lifecycle AS lifecycle
  WHERE lifecycle.provider = o.provider
    AND lifecycle.object_key = o.object_key;

  UPDATE public.storage_orphan_cleanup AS orphan
  SET state = 'deleting',
      provider_operation_id = op_id,
      provider_attempt_id = attempt_id,
      lease_owner = p_worker_id,
      lease_generation = lifecycle.lease_generation,
      lease_token = lifecycle.lease_token,
      lease_until = lifecycle.lease_until,
      attempt_count = orphan.attempt_count + 1,
      next_attempt_at = NULL,
      updated_at = now()
  FROM public.storage_object_lifecycle AS lifecycle
  WHERE orphan.id = o.id
    AND orphan.state IN ('pending','retry_wait')
    AND lifecycle.provider = o.provider
    AND lifecycle.object_key = o.object_key;

  RETURN QUERY
  SELECT op_id, attempt_id, lifecycle.lease_generation, lifecycle.lease_token
  FROM public.storage_object_lifecycle AS lifecycle
  WHERE lifecycle.provider = o.provider
    AND lifecycle.object_key = o.object_key;
END;
$$;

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
