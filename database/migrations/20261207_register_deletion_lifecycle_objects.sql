CREATE OR REPLACE FUNCTION public.register_deletion_lifecycle_object()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  INSERT INTO public.storage_object_lifecycle(provider, object_key, state)
  VALUES (NEW.provider, NEW.object_key, 'idle')
  ON CONFLICT (provider, object_key) DO NOTHING;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS register_deletion_lifecycle_object
  ON public.storage_deletion_outbox;
CREATE TRIGGER register_deletion_lifecycle_object
  BEFORE INSERT ON public.storage_deletion_outbox
  FOR EACH ROW EXECUTE FUNCTION public.register_deletion_lifecycle_object();

INSERT INTO public.storage_object_lifecycle(provider, object_key, state)
SELECT DISTINCT deletion.provider, deletion.object_key, 'idle'
FROM public.storage_deletion_outbox AS deletion
ON CONFLICT (provider, object_key) DO NOTHING;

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
  VALUES (op_id, NULL, 'deletion', d.id, d.provider, d.object_key, 'delete', 'running');

  INSERT INTO public.storage_provider_operation_attempts (
    id, operation_id, attempt_number, provider, object_key, operation, state,
    lifecycle_generation, lifecycle_token, lease_owner, lease_until, started_at
  )
  SELECT attempt_id, op_id, d.attempt_count + 1, d.provider, d.object_key, 'delete',
         'running', lifecycle.lease_generation, lifecycle.lease_token,
         lifecycle.lease_owner, lifecycle.lease_until, now()
  FROM public.storage_object_lifecycle AS lifecycle
  WHERE lifecycle.provider = d.provider AND lifecycle.object_key = d.object_key;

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
  WHERE lifecycle.provider = d.provider AND lifecycle.object_key = d.object_key;
END;
$$;
