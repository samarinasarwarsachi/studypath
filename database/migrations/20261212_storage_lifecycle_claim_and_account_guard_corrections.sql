BEGIN;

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

CREATE OR REPLACE FUNCTION public.claim_normal_deletion(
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
  d public.storage_deletion_outbox%ROWTYPE;
  op_id UUID := gen_random_uuid();
  attempt_id UUID := gen_random_uuid();
BEGIN
  SELECT * INTO d
  FROM public.storage_deletion_outbox
  WHERE id = p_outbox_id
  FOR UPDATE;

  IF NOT FOUND
     OR d.state NOT IN ('pending','retry_wait')
     OR d.attempt_count >= d.max_attempt_count
     OR (d.next_attempt_at IS NOT NULL AND d.next_attempt_at > now())
  THEN
    RETURN;
  END IF;

  PERFORM 1
  FROM public.storage_account_deletion
  WHERE user_id = d.owner_id AND state = 'inactive'
  FOR UPDATE;

  PERFORM 1
  FROM public.storage_object_lifecycle
  WHERE provider = d.provider AND object_key = d.object_key
  FOR UPDATE;

  IF EXISTS (
    SELECT 1 FROM public.storage_provider_operations
    WHERE provider = d.provider
      AND object_key = d.object_key
      AND state IN ('pending','claimed','running','unknown','recovery_required')
  ) THEN
    RAISE EXCEPTION 'Unresolved provider operation';
  END IF;

  IF d.file_id IS NOT NULL THEN
    PERFORM 1
    FROM public.files
    WHERE id = d.file_id
      AND storage_provider = d.provider
      AND COALESCE(provider_object_id, storage_key) = d.object_key
      AND size_bytes = d.size_bytes
    FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Deletion outbox/file mismatch';
    END IF;
  END IF;

  UPDATE public.storage_object_lifecycle AS lifecycle
  SET state = 'normal_deletion',
      lease_owner = p_worker_id,
      lease_generation = lifecycle.lease_generation + 1,
      lease_token = gen_random_uuid(),
      lease_until = now() + make_interval(secs => p_lease_seconds),
      updated_at = now()
  WHERE lifecycle.provider = d.provider
    AND lifecycle.object_key = d.object_key
    AND lifecycle.state = 'idle';

  IF NOT FOUND THEN
    RETURN;
  END IF;

  UPDATE public.storage_orphan_cleanup
  SET state = 'superseded',
      lease_owner = NULL,
      lease_token = NULL,
      lease_until = NULL,
      next_attempt_at = NULL,
      terminal_reason = 'superseded_by_normal_file_deletion',
      updated_at = now()
  WHERE provider = d.provider
    AND object_key = d.object_key
    AND state IN ('pending','retry_wait');

  INSERT INTO public.storage_provider_operations (
    id, session_id, outbox_kind, outbox_id, provider, object_key, operation, state
  )
  VALUES (
    op_id, NULL, 'deletion', d.id, d.provider, d.object_key, 'delete', 'running'
  );

  INSERT INTO public.storage_provider_operation_attempts (
    id, operation_id, attempt_number, provider, object_key, operation, state,
    lifecycle_generation, lifecycle_token, lease_owner, lease_until, started_at
  )
  SELECT
    attempt_id, op_id, d.attempt_count + 1, d.provider, d.object_key, 'delete',
    'running', lifecycle.lease_generation, lifecycle.lease_token,
    lifecycle.lease_owner, lifecycle.lease_until, now()
  FROM public.storage_object_lifecycle AS lifecycle
  WHERE lifecycle.provider = d.provider
    AND lifecycle.object_key = d.object_key;

  UPDATE public.storage_deletion_outbox AS deletion
  SET state = 'deleting',
      provider_operation_id = op_id,
      provider_attempt_id = attempt_id,
      lease_owner = p_worker_id,
      lease_generation = lifecycle.lease_generation,
      lease_token = lifecycle.lease_token,
      lease_until = lifecycle.lease_until,
      attempt_count = deletion.attempt_count + 1,
      next_attempt_at = NULL,
      updated_at = now()
  FROM public.storage_object_lifecycle AS lifecycle
  WHERE deletion.id = d.id
    AND deletion.state IN ('pending','retry_wait')
    AND lifecycle.provider = d.provider
    AND lifecycle.object_key = d.object_key;

  RETURN QUERY
  SELECT op_id, attempt_id, lifecycle.lease_generation, lifecycle.lease_token
  FROM public.storage_object_lifecycle AS lifecycle
  WHERE lifecycle.provider = d.provider
    AND lifecycle.object_key = d.object_key;
END;
$$;

CREATE OR REPLACE FUNCTION public.prevent_incomplete_upload_account_deletion()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NEW.state = 'completed'
     AND OLD.state IS DISTINCT FROM NEW.state
     AND EXISTS (
       SELECT 1
         FROM public.storage_upload_sessions s
        WHERE s.user_id = NEW.user_id
          AND (
            s.state IN ('initiated','uploading','verifying')
            OR (
              s.abort_requested_at IS NOT NULL
              AND s.abort_completed_at IS NULL
            )
          )
     )
  THEN
    RAISE EXCEPTION 'Storage upload cleanup remains incomplete';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS prevent_incomplete_upload_account_deletion
  ON public.storage_account_deletion;
CREATE TRIGGER prevent_incomplete_upload_account_deletion
  BEFORE UPDATE OF state ON public.storage_account_deletion
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_incomplete_upload_account_deletion();

REVOKE ALL ON FUNCTION public.prevent_incomplete_upload_account_deletion()
  FROM PUBLIC, anon, authenticated;

COMMIT;
