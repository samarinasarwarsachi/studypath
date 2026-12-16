BEGIN;

DROP FUNCTION IF EXISTS public.reserve_storage_upload(UUID,UUID,TEXT,TEXT,TEXT,TEXT,BIGINT,CHAR(64),TIMESTAMPTZ);
DROP FUNCTION IF EXISTS public.record_provider_confirmed_success(UUID,UUID);
DROP FUNCTION IF EXISTS public.record_provider_confirmed_failure(UUID,UUID,TEXT);
DROP FUNCTION IF EXISTS public.record_provider_unknown(UUID,UUID,TEXT);
DROP FUNCTION IF EXISTS public.retry_provider_queue(TEXT,BIGINT);
DROP FUNCTION IF EXISTS public.cancel_account_uploads(UUID);
DROP FUNCTION IF EXISTS public.reconcile_storage_usage(UUID,UUID,CHAR(64),TEXT,TEXT[],JSONB,BOOLEAN);
DROP FUNCTION IF EXISTS public.start_storage_account_deletion(UUID,TEXT,INTEGER);
DROP FUNCTION IF EXISTS public.create_account_cleanup_work(UUID);
DROP FUNCTION IF EXISTS public.complete_storage_account_deletion(UUID);

ALTER TABLE public.storage_upload_intents
  ADD COLUMN IF NOT EXISTS provider_object_id TEXT,
  ADD COLUMN IF NOT EXISTS failed_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS expired_at TIMESTAMPTZ;

ALTER TABLE public.storage_account_normal_deletion_objects
  DROP CONSTRAINT IF EXISTS storage_account_normal_deletion_objects_account_deletion_user_id_fkey;
ALTER TABLE public.storage_account_normal_deletion_objects
  ADD CONSTRAINT storage_account_normal_deletion_objects_account_deletion_user_id_fkey
  FOREIGN KEY (account_deletion_user_id)
  REFERENCES public.users(id)
  ON DELETE RESTRICT;

ALTER TABLE public.storage_account_orphan_objects
  DROP CONSTRAINT IF EXISTS storage_account_orphan_objects_account_deletion_user_id_fkey;
ALTER TABLE public.storage_account_orphan_objects
  ADD CONSTRAINT storage_account_orphan_objects_account_deletion_user_id_fkey
  FOREIGN KEY (account_deletion_user_id)
  REFERENCES public.users(id)
  ON DELETE RESTRICT;

ALTER TABLE public.storage_quotas
  DROP CONSTRAINT IF EXISTS storage_quotas_user_id_fkey;
ALTER TABLE public.storage_quotas
  ADD CONSTRAINT storage_quotas_user_id_fkey
  FOREIGN KEY (user_id)
  REFERENCES public.users(id)
  ON DELETE RESTRICT;

ALTER TABLE public.storage_account_deletion
  DROP CONSTRAINT IF EXISTS storage_account_deletion_user_id_fkey;
ALTER TABLE public.storage_account_deletion
  ADD CONSTRAINT storage_account_deletion_user_id_fkey
  FOREIGN KEY (user_id)
  REFERENCES public.users(id)
  ON DELETE RESTRICT;

CREATE OR REPLACE FUNCTION public.reserve_storage_upload(
  p_intent_id UUID,
  p_owner_id UUID,
  p_idempotency_key TEXT,
  p_storage_key TEXT,
  p_original_name TEXT,
  p_mime_type TEXT,
  p_expected_size BIGINT,
  p_sha256 CHAR(64),
  p_expires_at TIMESTAMPTZ,
  p_provider TEXT DEFAULT 'supabase'
)
RETURNS public.storage_upload_intents
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  account public.storage_account_deletion%ROWTYPE;
  lifecycle public.storage_object_lifecycle%ROWTYPE;
  quota public.storage_quotas%ROWTYPE;
  intent public.storage_upload_intents%ROWTYPE;
  op_id UUID := gen_random_uuid();
  attempt_id UUID := gen_random_uuid();
BEGIN
  IF p_provider NOT IN ('supabase','r2') THEN
    RAISE EXCEPTION 'Unsupported storage provider';
  END IF;
  IF p_idempotency_key IS NULL OR btrim(p_idempotency_key) = '' THEN
    RAISE EXCEPTION 'Idempotency key required';
  END IF;
  IF p_expected_size <= 0 OR p_expected_size > 20 * 1024 * 1024 THEN
    RAISE EXCEPTION 'Invalid upload size';
  END IF;

  SELECT * INTO account
  FROM public.storage_account_deletion
  WHERE user_id = p_owner_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Permanent account coordination missing'; END IF;
  IF account.state <> 'inactive' THEN RAISE EXCEPTION 'Account deletion blocks upload'; END IF;

  PERFORM 1
  FROM public.storage_account_normal_deletion_objects
  WHERE account_deletion_user_id = p_owner_id
  ORDER BY outbox_id
  FOR UPDATE;

  PERFORM 1
  FROM public.storage_account_orphan_objects
  WHERE account_deletion_user_id = p_owner_id
  ORDER BY orphan_id
  FOR UPDATE;

  INSERT INTO public.storage_object_lifecycle(
    provider, object_key, state, lease_owner, lease_generation, lease_token, lease_until
  )
  VALUES(p_provider, p_storage_key, 'idle', NULL, 0, NULL, NULL)
  ON CONFLICT (provider, object_key) DO NOTHING;

  SELECT * INTO lifecycle
  FROM public.storage_object_lifecycle
  WHERE provider = p_provider AND object_key = p_storage_key
  FOR UPDATE;

  PERFORM 1
  FROM public.storage_provider_operations
  WHERE provider = p_provider
    AND object_key = p_storage_key
    AND state IN ('pending','claimed','running','unknown','recovery_required')
  ORDER BY id
  FOR UPDATE;

  PERFORM 1
  FROM public.storage_provider_operation_attempts
  WHERE provider = p_provider
    AND object_key = p_storage_key
    AND state IN ('started','running','unknown')
  ORDER BY id
  FOR UPDATE;

  SELECT * INTO quota
  FROM public.storage_quotas
  WHERE user_id = p_owner_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Quota row missing'; END IF;

  PERFORM 1
  FROM public.storage_quota_config WHERE id = 1 FOR UPDATE;

  SELECT * INTO intent
  FROM public.storage_upload_intents
  WHERE owner_id = p_owner_id
    AND idempotency_key = p_idempotency_key
  FOR UPDATE;

  IF FOUND THEN
    IF intent.provider IS DISTINCT FROM p_provider
       OR intent.storage_key IS DISTINCT FROM p_storage_key
       OR intent.original_name IS DISTINCT FROM p_original_name
       OR intent.mime_type IS DISTINCT FROM p_mime_type
       OR intent.expected_size_bytes IS DISTINCT FROM p_expected_size
       OR intent.sha256 IS DISTINCT FROM p_sha256
    THEN
      RAISE EXCEPTION 'Idempotency key metadata conflict';
    END IF;
    IF account.state <> 'inactive' THEN
      RAISE EXCEPTION 'Account deletion blocks upload replay';
    END IF;
    RETURN intent;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.storage_deletion_outbox
    WHERE provider = p_provider AND object_key = p_storage_key
      AND state IN ('pending','deleting','retry_wait')
  ) THEN
    RAISE EXCEPTION 'Object owned by normal deletion';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.storage_orphan_cleanup
    WHERE provider = p_provider AND object_key = p_storage_key
      AND state IN ('pending','deleting','retry_wait')
  ) THEN
    RAISE EXCEPTION 'Object owned by orphan cleanup';
  END IF;

  IF lifecycle.state <> 'idle' THEN
    RAISE EXCEPTION 'Object lifecycle occupied';
  END IF;
  IF quota.grandfathered_over_quota
     OR quota.used_bytes + quota.reserved_bytes + p_expected_size > quota.quota_bytes
  THEN
    RAISE EXCEPTION 'Storage quota exceeded';
  END IF;

  INSERT INTO public.storage_upload_intents(
    id, idempotency_key, owner_id, storage_key, original_name, mime_type,
    expected_size_bytes, reserved_bytes, status, expires_at, provider,
    sha256, lifecycle_generation, lifecycle_token, lease_owner, lease_until
  )
  VALUES(
    p_intent_id, p_idempotency_key, p_owner_id, p_storage_key, p_original_name, p_mime_type,
    p_expected_size, p_expected_size, 'pending', p_expires_at, p_provider,
    p_sha256, 0, NULL, NULL, NULL
  )
  ON CONFLICT (owner_id, idempotency_key) DO NOTHING
  RETURNING * INTO intent;

  IF NOT FOUND THEN
    SELECT * INTO intent
    FROM public.storage_upload_intents
    WHERE owner_id = p_owner_id AND idempotency_key = p_idempotency_key
    FOR UPDATE;
    RETURN intent;
  END IF;

  UPDATE public.storage_quotas
  SET reserved_bytes = reserved_bytes + p_expected_size,
      updated_at = now()
  WHERE user_id = p_owner_id;

  UPDATE public.storage_object_lifecycle
  SET state = 'active_upload',
      lease_owner = p_intent_id::text,
      lease_generation = lease_generation + 1,
      lease_token = gen_random_uuid(),
      lease_until = p_expires_at,
      updated_at = now()
  WHERE provider = p_provider AND object_key = p_storage_key
  RETURNING * INTO lifecycle;

  UPDATE public.storage_upload_intents
  SET lifecycle_generation = lifecycle.lease_generation,
      lifecycle_token = lifecycle.lease_token,
      lease_owner = lifecycle.lease_owner,
      lease_until = lifecycle.lease_until,
      provider_object_id = p_storage_key,
      updated_at = now()
  WHERE id = p_intent_id;

  INSERT INTO public.storage_provider_operations(
    id, session_id, outbox_kind, outbox_id, provider, object_key, operation, state
  )
  VALUES(op_id, p_intent_id, 'none', NULL, p_provider, p_storage_key, 'upload', 'running');

  INSERT INTO public.storage_provider_operation_attempts(
    id, operation_id, attempt_number, provider, object_key, operation, state,
    lifecycle_generation, lifecycle_token, lease_owner, lease_until, heartbeat_at, started_at
  )
  VALUES(
    attempt_id, op_id, 1, p_provider, p_storage_key, 'upload', 'running',
    lifecycle.lease_generation, lifecycle.lease_token, lifecycle.lease_owner,
    lifecycle.lease_until, now(), now()
  );

  RETURN intent;
END;
$$;


DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='studypath_app') THEN
    CREATE ROLE studypath_app NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='studypath_worker') THEN
    CREATE ROLE studypath_worker NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='studypath_storage_service') THEN
    CREATE ROLE studypath_storage_service NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='studypath_migration') THEN
    CREATE ROLE studypath_migration NOLOGIN;
  END IF;
END;
$$;

REVOKE ALL ON TABLE
  public.storage_account_deletion,
  public.storage_account_normal_deletion_objects,
  public.storage_account_orphan_objects,
  public.storage_object_lifecycle,
  public.storage_provider_operations,
  public.storage_provider_operation_attempts,
  public.storage_quotas,
  public.storage_quota_config,
  public.storage_upload_intents,
  public.storage_cleanup_queue,
  public.storage_usage_movements,
  public.storage_deletion_outbox,
  public.storage_orphan_cleanup,
  public.storage_reconciliation_receipts
FROM PUBLIC, studypath_app, studypath_worker, studypath_storage_service;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN
    EXECUTE 'REVOKE ALL ON TABLE public.storage_account_deletion, public.storage_account_normal_deletion_objects, public.storage_account_orphan_objects, public.storage_object_lifecycle, public.storage_provider_operations, public.storage_provider_operation_attempts, public.storage_quotas, public.storage_quota_config, public.storage_upload_intents, public.storage_cleanup_queue, public.storage_usage_movements, public.storage_deletion_outbox, public.storage_orphan_cleanup, public.storage_reconciliation_receipts FROM authenticated';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN
    EXECUTE 'REVOKE ALL ON TABLE public.storage_account_deletion, public.storage_account_normal_deletion_objects, public.storage_account_orphan_objects, public.storage_object_lifecycle, public.storage_provider_operations, public.storage_provider_operation_attempts, public.storage_quotas, public.storage_quota_config, public.storage_upload_intents, public.storage_cleanup_queue, public.storage_usage_movements, public.storage_deletion_outbox, public.storage_orphan_cleanup, public.storage_reconciliation_receipts FROM service_role';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.prevent_unclean_storage_account_delete()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.storage_account_deletion d
    WHERE d.user_id=OLD.id AND d.state='completed'
  ) THEN RAISE EXCEPTION 'Account storage cleanup incomplete'; END IF;
  IF EXISTS (
    SELECT 1 FROM public.storage_upload_intents i
    WHERE i.owner_id=OLD.id AND i.status IN ('pending','verifying')
  ) THEN RAISE EXCEPTION 'Active upload remains'; END IF;
  IF EXISTS (
    SELECT 1 FROM public.files f
    WHERE f.owner_id=OLD.id AND f.deleted_at IS NULL
  ) THEN RAISE EXCEPTION 'Live file remains'; END IF;
  IF EXISTS (
    SELECT 1 FROM public.storage_quotas q
    WHERE q.user_id=OLD.id AND (q.used_bytes<>0 OR q.reserved_bytes<>0)
  ) THEN RAISE EXCEPTION 'Account quota remains'; END IF;
  IF EXISTS (
    SELECT 1 FROM public.storage_account_normal_deletion_objects n
    JOIN public.storage_deletion_outbox d ON d.id=n.outbox_id
    WHERE n.account_deletion_user_id=OLD.id
      AND (n.state<> 'completed' OR d.state IN ('pending','deleting','retry_wait'))
  ) THEN RAISE EXCEPTION 'Normal-deletion work remains'; END IF;
  IF EXISTS (
    SELECT 1 FROM public.storage_account_orphan_objects n
    JOIN public.storage_orphan_cleanup o ON o.id=n.orphan_id
    WHERE n.account_deletion_user_id=OLD.id
      AND (n.state<> 'completed' OR o.state IN ('pending','deleting','retry_wait'))
  ) THEN RAISE EXCEPTION 'Orphan work remains'; END IF;
  RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS prevent_unclean_storage_account_delete ON public.users;
CREATE TRIGGER prevent_unclean_storage_account_delete
BEFORE DELETE ON public.users
FOR EACH ROW EXECUTE FUNCTION public.prevent_unclean_storage_account_delete();

CREATE OR REPLACE FUNCTION public.claim_upload_lifecycle(
  p_session_id UUID,
  p_worker_id TEXT,
  p_lease_seconds INTEGER
)
RETURNS TABLE(provider TEXT,object_key TEXT,lease_generation BIGINT,lease_token UUID)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE intent public.storage_upload_intents%ROWTYPE;
DECLARE lifecycle public.storage_object_lifecycle%ROWTYPE;
BEGIN
  SELECT * INTO intent FROM public.storage_upload_intents
  WHERE id=p_session_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Upload intent not found'; END IF;

  PERFORM 1 FROM public.storage_account_deletion
  WHERE user_id=intent.owner_id AND state='inactive' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Account deletion blocks upload'; END IF;
  PERFORM 1 FROM public.storage_account_normal_deletion_objects
  WHERE account_deletion_user_id=intent.owner_id ORDER BY outbox_id FOR UPDATE;
  PERFORM 1 FROM public.storage_account_orphan_objects
  WHERE account_deletion_user_id=intent.owner_id ORDER BY orphan_id FOR UPDATE;
  SELECT * INTO lifecycle FROM public.storage_object_lifecycle
  WHERE provider=intent.provider AND object_key=intent.storage_key FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Lifecycle row missing'; END IF;
  PERFORM 1 FROM public.storage_provider_operations
  WHERE provider=intent.provider AND object_key=intent.storage_key
    AND state IN ('pending','claimed','running','unknown','recovery_required')
  ORDER BY id FOR UPDATE;
  PERFORM 1 FROM public.storage_provider_operation_attempts
  WHERE provider=intent.provider AND object_key=intent.storage_key
    AND state IN ('started','running','unknown')
  ORDER BY id FOR UPDATE;
  PERFORM 1 FROM public.storage_quotas
  WHERE user_id=intent.owner_id FOR UPDATE;

  IF intent.status<> 'pending' THEN
    RETURN QUERY SELECT lifecycle.provider,lifecycle.object_key,
                        lifecycle.lease_generation,lifecycle.lease_token;
    RETURN;
  END IF;
  UPDATE public.storage_object_lifecycle
  SET state='active_upload',lease_owner=p_worker_id,
      lease_generation=lease_generation+1,
      lease_token=gen_random_uuid(),
      lease_until=now()+make_interval(secs=>p_lease_seconds),
      updated_at=now()
  WHERE provider=intent.provider AND object_key=intent.storage_key
    AND state='idle';
  IF NOT FOUND THEN RAISE EXCEPTION 'Lifecycle unavailable'; END IF;
  UPDATE public.storage_upload_intents
  SET status='verifying',updated_at=now()
  WHERE id=intent.id AND status='pending';
  RETURN QUERY
  SELECT l.provider,l.object_key,l.lease_generation,l.lease_token
  FROM public.storage_object_lifecycle l
  WHERE l.provider=intent.provider AND l.object_key=intent.storage_key;
END;
$$;

CREATE OR REPLACE FUNCTION public.start_upload_provider_operation(
  p_operation_id UUID,
  p_attempt_id UUID,
  p_session_id UUID,
  p_lease_owner TEXT,
  p_lease_generation BIGINT,
  p_lease_token UUID,
  p_lease_seconds INTEGER
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE intent public.storage_upload_intents%ROWTYPE;
BEGIN
  SELECT * INTO intent FROM public.storage_upload_intents
  WHERE id=p_session_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Upload intent not found'; END IF;
  PERFORM 1 FROM public.storage_account_deletion
  WHERE user_id=intent.owner_id AND state='inactive' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Account storage operations suspended'; END IF;
  PERFORM 1 FROM public.storage_account_normal_deletion_objects
  WHERE account_deletion_user_id=intent.owner_id ORDER BY outbox_id FOR UPDATE;
  PERFORM 1 FROM public.storage_account_orphan_objects
  WHERE account_deletion_user_id=intent.owner_id ORDER BY orphan_id FOR UPDATE;
  PERFORM 1 FROM public.storage_object_lifecycle
  WHERE provider=intent.provider AND object_key=intent.storage_key
    AND state='active_upload'
    AND lease_owner=p_lease_owner
    AND lease_generation=p_lease_generation
    AND lease_token=p_lease_token
    AND lease_until>now()
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Invalid lifecycle lease'; END IF;
  PERFORM 1 FROM public.storage_provider_operations
  WHERE provider=intent.provider AND object_key=intent.storage_key
    AND state IN ('pending','claimed','running','unknown','recovery_required')
  ORDER BY id FOR UPDATE;
  IF FOUND THEN RAISE EXCEPTION 'Active provider operation exists'; END IF;
  PERFORM 1 FROM public.storage_provider_operation_attempts
  WHERE provider=intent.provider AND object_key=intent.storage_key
    AND state IN ('started','running','unknown')
  ORDER BY id FOR UPDATE;
  PERFORM 1 FROM public.storage_quotas
  WHERE user_id=intent.owner_id FOR UPDATE;

  INSERT INTO public.storage_provider_operations(
    id,session_id,outbox_kind,outbox_id,provider,object_key,operation,state
  )
  VALUES(p_operation_id,p_session_id,'none',NULL,intent.provider,intent.storage_key,'upload','running');
  INSERT INTO public.storage_provider_operation_attempts(
    id,operation_id,attempt_number,provider,object_key,operation,state,
    lifecycle_generation,lifecycle_token,lease_owner,lease_until,heartbeat_at,started_at
  )
  VALUES(p_attempt_id,p_operation_id,1,intent.provider,intent.storage_key,'upload','running',
         p_lease_generation,p_lease_token,p_lease_owner,
         now()+make_interval(secs=>p_lease_seconds),now(),now());
END;
$$;

CREATE OR REPLACE FUNCTION public.cancel_account_uploads(
  p_user_id UUID,
  p_lease_owner TEXT DEFAULT NULL,
  p_lease_generation BIGINT DEFAULT NULL,
  p_lease_token UUID DEFAULT NULL
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE canceled_bytes BIGINT := 0;
DECLARE account public.storage_account_deletion%ROWTYPE;
BEGIN
  SELECT * INTO account
  FROM public.storage_account_deletion
  WHERE user_id=p_user_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Permanent account coordination missing'; END IF;
  IF account.state NOT IN ('starting','waiting','cleanup') THEN
    RAISE EXCEPTION 'Invalid account deletion state';
  END IF;
  IF p_lease_owner IS NOT NULL
     AND (account.lease_owner IS DISTINCT FROM p_lease_owner
       OR account.lease_generation IS DISTINCT FROM p_lease_generation
       OR account.lease_token IS DISTINCT FROM p_lease_token)
  THEN RAISE EXCEPTION 'Stale account deletion lease'; END IF;

  PERFORM 1 FROM public.storage_account_normal_deletion_objects
  WHERE account_deletion_user_id=p_user_id ORDER BY outbox_id FOR UPDATE;
  PERFORM 1 FROM public.storage_account_orphan_objects
  WHERE account_deletion_user_id=p_user_id ORDER BY orphan_id FOR UPDATE;
  PERFORM 1 FROM public.storage_object_lifecycle l
  JOIN public.storage_upload_intents i
    ON i.provider=l.provider AND i.storage_key=l.object_key
  WHERE i.owner_id=p_user_id AND i.status IN ('pending','verifying')
  ORDER BY l.provider,l.object_key FOR UPDATE;
  PERFORM 1 FROM public.storage_provider_operations o
  JOIN public.storage_upload_intents i ON i.id=o.session_id
  WHERE i.owner_id=p_user_id AND i.status IN ('pending','verifying')
  ORDER BY o.id FOR UPDATE;
  PERFORM 1 FROM public.storage_provider_operation_attempts a
  JOIN public.storage_provider_operations o ON o.id=a.operation_id
  JOIN public.storage_upload_intents i ON i.id=o.session_id
  WHERE i.owner_id=p_user_id AND i.status IN ('pending','verifying')
  ORDER BY a.id FOR UPDATE;
  PERFORM 1 FROM public.storage_quotas WHERE user_id=p_user_id FOR UPDATE;
  PERFORM 1 FROM public.storage_upload_intents
  WHERE owner_id=p_user_id AND status IN ('pending','verifying')
  ORDER BY id FOR UPDATE;

  WITH canceled AS (
    UPDATE public.storage_upload_intents
    SET status='cancelled',reservation_released=true,
        cancelled_at=now(),updated_at=now()
    WHERE owner_id=p_user_id
      AND status IN ('pending','verifying')
      AND reservation_released=false
    RETURNING reserved_bytes
  )
  SELECT COALESCE(SUM(reserved_bytes),0) INTO canceled_bytes FROM canceled;

  UPDATE public.storage_quotas
  SET reserved_bytes=GREATEST(reserved_bytes-canceled_bytes,0),updated_at=now()
  WHERE user_id=p_user_id;

  UPDATE public.storage_account_deletion
  SET state='waiting',updated_at=now()
  WHERE user_id=p_user_id AND state='starting';
END;
$$;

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
  SELECT * INTO c FROM public.storage_account_deletion
  WHERE user_id=p_user_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Permanent account coordination missing'; END IF;
  IF c.state NOT IN ('inactive','failed') THEN RAISE EXCEPTION 'Account deletion already in progress'; END IF;

  UPDATE public.storage_account_deletion
  SET state='starting',lease_owner=p_worker_id,
      lease_generation=lease_generation+1,
      lease_token=gen_random_uuid(),
      lease_until=now()+make_interval(secs=>p_lease_seconds),
      terminal_reason=NULL,failed_at=NULL,updated_at=now()
  WHERE user_id=p_user_id AND state IN ('inactive','failed')
  RETURNING storage_account_deletion.lease_owner,
            storage_account_deletion.lease_generation,
            storage_account_deletion.lease_token
  INTO lease_owner,lease_generation,lease_token;
  RETURN NEXT;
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
DECLARE c public.storage_account_deletion%ROWTYPE;
BEGIN
  SELECT * INTO c FROM public.storage_account_deletion
  WHERE user_id=p_user_id FOR UPDATE;
  IF NOT FOUND OR c.state NOT IN ('starting','waiting') THEN
    RAISE EXCEPTION 'Invalid account cleanup state';
  END IF;
  IF c.lease_owner IS DISTINCT FROM p_lease_owner
     OR c.lease_generation IS DISTINCT FROM p_lease_generation
     OR c.lease_token IS DISTINCT FROM p_lease_token
  THEN RAISE EXCEPTION 'Stale account deletion lease'; END IF;

  PERFORM 1 FROM public.storage_account_normal_deletion_objects
  WHERE account_deletion_user_id=p_user_id ORDER BY outbox_id FOR UPDATE;
  PERFORM 1 FROM public.storage_account_orphan_objects
  WHERE account_deletion_user_id=p_user_id ORDER BY orphan_id FOR UPDATE;
  PERFORM 1 FROM public.storage_object_lifecycle l
  JOIN public.storage_upload_intents i ON i.provider=l.provider AND i.storage_key=l.object_key
  WHERE i.owner_id=p_user_id ORDER BY l.provider,l.object_key FOR UPDATE;
  PERFORM 1 FROM public.storage_provider_operations o
  JOIN public.storage_upload_intents i ON i.id=o.session_id
  WHERE i.owner_id=p_user_id ORDER BY o.id FOR UPDATE;
  PERFORM 1 FROM public.storage_provider_operation_attempts a
  JOIN public.storage_provider_operations o ON o.id=a.operation_id
  JOIN public.storage_upload_intents i ON i.id=o.session_id
  WHERE i.owner_id=p_user_id ORDER BY a.id FOR UPDATE;
  PERFORM 1 FROM public.storage_quotas WHERE user_id=p_user_id FOR UPDATE;
  PERFORM 1 FROM public.storage_upload_intents
  WHERE owner_id=p_user_id ORDER BY id FOR UPDATE;
  PERFORM 1 FROM public.files
  WHERE owner_id=p_user_id AND deleted_at IS NULL ORDER BY id FOR UPDATE;
  PERFORM 1 FROM public.storage_usage_movements
  WHERE owner_id=p_user_id ORDER BY id FOR UPDATE;
  PERFORM 1 FROM public.storage_deletion_outbox
  WHERE owner_id=p_user_id ORDER BY id FOR UPDATE;

  INSERT INTO public.storage_deletion_outbox(
    file_id,owner_id,provider,object_key,size_bytes,state,next_attempt_at
  )
  SELECT f.id,f.owner_id,f.storage_provider,
         COALESCE(f.provider_object_id,f.storage_key),f.size_bytes,'pending',now()
  FROM public.files f
  WHERE f.owner_id=p_user_id AND f.deleted_at IS NULL
  ON CONFLICT(provider,object_key) DO NOTHING;

  INSERT INTO public.storage_account_normal_deletion_objects(
    account_deletion_user_id,outbox_id,provider,object_key,state
  )
  SELECT p_user_id,d.id,d.provider,d.object_key,'pending'
  FROM public.storage_deletion_outbox d
  WHERE d.owner_id=p_user_id
  ON CONFLICT(account_deletion_user_id,outbox_id) DO NOTHING;

  INSERT INTO public.storage_orphan_cleanup(provider,object_key,state,next_attempt_at)
  SELECT i.provider,i.storage_key,'pending',now()
  FROM public.storage_upload_intents i
  WHERE i.owner_id=p_user_id
    AND i.status='cancelled'
    AND NOT EXISTS(
      SELECT 1 FROM public.files f
      WHERE f.deleted_at IS NULL
        AND f.storage_provider=i.provider
        AND COALESCE(f.provider_object_id,f.storage_key)=i.storage_key
    )
    AND NOT EXISTS(
      SELECT 1 FROM public.storage_deletion_outbox d
      WHERE d.provider=i.provider AND d.object_key=i.storage_key
    )
  ON CONFLICT(provider,object_key) DO NOTHING;

  INSERT INTO public.storage_account_orphan_objects(
    account_deletion_user_id,orphan_id,provider,object_key,state
  )
  SELECT p_user_id,o.id,o.provider,o.object_key,'pending'
  FROM public.storage_orphan_cleanup o
  WHERE EXISTS(
    SELECT 1 FROM public.storage_upload_intents i
    WHERE i.owner_id=p_user_id AND i.status='cancelled'
      AND i.provider=o.provider AND i.storage_key=o.object_key
  )
  ON CONFLICT(account_deletion_user_id,orphan_id) DO NOTHING;

  UPDATE public.storage_account_deletion
  SET state='cleanup',updated_at=now()
  WHERE user_id=p_user_id
    AND lease_owner=p_lease_owner
    AND lease_generation=p_lease_generation
    AND lease_token=p_lease_token
    AND state IN ('starting','waiting');
END;
$$;

CREATE OR REPLACE FUNCTION public.complete_storage_account_deletion(
  p_user_id UUID,
  p_lease_owner TEXT,
  p_lease_generation BIGINT,
  p_lease_token UUID
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE c public.storage_account_deletion%ROWTYPE;
BEGIN
  SELECT * INTO c FROM public.storage_account_deletion
  WHERE user_id=p_user_id FOR UPDATE;
  IF NOT FOUND OR c.state<> 'cleanup' THEN RAISE EXCEPTION 'Account not in cleanup state'; END IF;
  IF c.lease_owner IS DISTINCT FROM p_lease_owner
     OR c.lease_generation IS DISTINCT FROM p_lease_generation
     OR c.lease_token IS DISTINCT FROM p_lease_token
  THEN RAISE EXCEPTION 'Stale account deletion lease'; END IF;

  PERFORM 1 FROM public.storage_account_normal_deletion_objects
  WHERE account_deletion_user_id=p_user_id ORDER BY outbox_id FOR UPDATE;
  PERFORM 1 FROM public.storage_account_orphan_objects
  WHERE account_deletion_user_id=p_user_id ORDER BY orphan_id FOR UPDATE;
  PERFORM 1 FROM public.storage_upload_intents
  WHERE owner_id=p_user_id AND status IN ('pending','verifying') ORDER BY id FOR UPDATE;
  PERFORM 1 FROM public.files
  WHERE owner_id=p_user_id AND deleted_at IS NULL ORDER BY id FOR UPDATE;
  PERFORM 1 FROM public.storage_quotas WHERE user_id=p_user_id FOR UPDATE;
  PERFORM 1 FROM public.storage_provider_operations o
  JOIN public.storage_account_normal_deletion_objects n
    ON n.provider=o.provider AND n.object_key=o.object_key
  WHERE n.account_deletion_user_id=p_user_id
    AND o.state IN ('pending','claimed','running','unknown','recovery_required')
  FOR UPDATE;
  IF FOUND THEN RAISE EXCEPTION 'Unresolved normal-deletion operation'; END IF;
  PERFORM 1 FROM public.storage_provider_operations o
  JOIN public.storage_account_orphan_objects n
    ON n.provider=o.provider AND n.object_key=o.object_key
  WHERE n.account_deletion_user_id=p_user_id
    AND o.state IN ('pending','claimed','running','unknown','recovery_required')
  FOR UPDATE;
  IF FOUND THEN RAISE EXCEPTION 'Unresolved orphan operation'; END IF;

  IF EXISTS (
    SELECT 1 FROM public.storage_upload_intents
    WHERE owner_id=p_user_id AND status IN ('pending','verifying')
  ) THEN RAISE EXCEPTION 'Active upload remains'; END IF;
  IF EXISTS (
    SELECT 1 FROM public.files
    WHERE owner_id=p_user_id AND deleted_at IS NULL
  ) THEN RAISE EXCEPTION 'Live file remains'; END IF;
  IF EXISTS (
    SELECT 1 FROM public.storage_quotas
    WHERE user_id=p_user_id AND (used_bytes<>0 OR reserved_bytes<>0)
  ) THEN RAISE EXCEPTION 'Account quota remains'; END IF;

  IF EXISTS (
    SELECT 1 FROM public.storage_account_normal_deletion_objects n
    JOIN public.storage_deletion_outbox d ON d.id=n.outbox_id
    WHERE n.account_deletion_user_id=p_user_id
      AND (n.state<> 'completed' OR d.state IN ('pending','deleting','retry_wait'))
  ) THEN RAISE EXCEPTION 'Normal-deletion work remains'; END IF;
  IF EXISTS (
    SELECT 1 FROM public.storage_account_orphan_objects n
    JOIN public.storage_orphan_cleanup o ON o.id=n.orphan_id
    WHERE n.account_deletion_user_id=p_user_id
      AND (n.state<> 'completed' OR o.state IN ('pending','deleting','retry_wait'))
  ) THEN RAISE EXCEPTION 'Orphan work remains'; END IF;

  UPDATE public.storage_account_deletion
  SET state='completed',completed_at=now(),
      lease_owner=NULL,lease_generation=lease_generation,
      lease_token=NULL,lease_until=NULL,updated_at=now()
  WHERE user_id=p_user_id AND state='cleanup'
    AND lease_owner=p_lease_owner
    AND lease_generation=p_lease_generation
    AND lease_token=p_lease_token;
  IF NOT FOUND THEN RAISE EXCEPTION 'Account completion transition failed'; END IF;
  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.reconcile_storage_usage(
  p_owner_id UUID,
  p_receipt_id UUID,
  p_request_hash CHAR(64),
  p_provider TEXT,
  p_object_keys TEXT[],
  p_inventory JSONB,
  p_provider_inventory_complete BOOLEAN
)
RETURNS public.storage_reconciliation_receipts
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  account public.storage_account_deletion%ROWTYPE;
  quota public.storage_quotas%ROWTYPE;
  receipt public.storage_reconciliation_receipts%ROWTYPE;
  calculated BIGINT := 0;
  previous BIGINT;
BEGIN
  IF p_provider NOT IN ('supabase','r2') THEN
    RAISE EXCEPTION 'Unsupported provider';
  END IF;

  SELECT * INTO account
  FROM public.storage_account_deletion
  WHERE user_id=p_owner_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Permanent account coordination missing'; END IF;

  SELECT * INTO receipt
  FROM public.storage_reconciliation_receipts
  WHERE id=p_receipt_id
  FOR UPDATE;

  IF FOUND THEN
    IF receipt.owner_id IS DISTINCT FROM p_owner_id
       OR receipt.request_hash IS DISTINCT FROM p_request_hash
       OR receipt.provider IS DISTINCT FROM p_provider
    THEN RAISE EXCEPTION 'Receipt owner/request/provider mismatch'; END IF;
    IF receipt.state='completed' OR receipt.state='manual_required' THEN
      RETURN receipt;
    END IF;
    IF receipt.state='started' THEN
      RAISE EXCEPTION 'Reconciliation replay active';
    END IF;
  ELSE
    INSERT INTO public.storage_reconciliation_receipts(
      id,owner_id,provider,object_key,request_hash,provider_listing_complete,state,started_at
    )
    VALUES(p_receipt_id,p_owner_id,p_provider,NULL,p_request_hash,p_provider_inventory_complete,'started',now())
    RETURNING * INTO receipt;
  END IF;

  PERFORM 1 FROM public.storage_account_normal_deletion_objects
  WHERE account_deletion_user_id=p_owner_id ORDER BY outbox_id FOR UPDATE;
  PERFORM 1 FROM public.storage_account_orphan_objects
  WHERE account_deletion_user_id=p_owner_id ORDER BY orphan_id FOR UPDATE;

  PERFORM 1 FROM public.storage_object_lifecycle
  WHERE provider=p_provider
    AND object_key=ANY(COALESCE(p_object_keys,ARRAY[]::TEXT[]))
  ORDER BY provider,object_key FOR UPDATE;
  PERFORM 1 FROM public.storage_provider_operations
  WHERE provider=p_provider
    AND object_key=ANY(COALESCE(p_object_keys,ARRAY[]::TEXT[]))
  ORDER BY id FOR UPDATE;
  PERFORM 1 FROM public.storage_provider_operation_attempts
  WHERE provider=p_provider
    AND object_key=ANY(COALESCE(p_object_keys,ARRAY[]::TEXT[]))
  ORDER BY id FOR UPDATE;

  SELECT * INTO quota
  FROM public.storage_quotas
  WHERE user_id=p_owner_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Quota row missing'; END IF;

  PERFORM 1 FROM public.storage_upload_intents
  WHERE owner_id=p_owner_id ORDER BY id FOR UPDATE;
  PERFORM 1 FROM public.files
  WHERE owner_id=p_owner_id ORDER BY id FOR UPDATE;
  PERFORM 1 FROM public.storage_usage_movements
  WHERE owner_id=p_owner_id ORDER BY id FOR UPDATE;
  PERFORM 1 FROM public.storage_deletion_outbox
  WHERE owner_id=p_owner_id ORDER BY id FOR UPDATE;
  PERFORM 1 FROM public.storage_orphan_cleanup
  WHERE provider=p_provider
    AND object_key=ANY(COALESCE(p_object_keys,ARRAY[]::TEXT[]))
  ORDER BY id FOR UPDATE;
  PERFORM 1 FROM public.storage_quota_config WHERE id=1 FOR UPDATE;

  IF NOT p_provider_inventory_complete THEN
    UPDATE public.storage_reconciliation_receipts
    SET provider_listing_complete=false,state='manual_required',
        reason='Provider inventory incomplete',completed_at=now()
    WHERE id=p_receipt_id AND state='started'
    RETURNING * INTO receipt;
    RETURN receipt;
  END IF;

  IF jsonb_typeof(p_inventory) <> 'array' THEN
    UPDATE public.storage_reconciliation_receipts
    SET provider_listing_complete=false,state='manual_required',
        reason='Invalid provider inventory',completed_at=now()
    WHERE id=p_receipt_id AND state='started'
    RETURNING * INTO receipt;
    RETURN receipt;
  END IF;

  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_inventory) e
    WHERE e->>'provider' IS DISTINCT FROM p_provider
       OR e->>'object_key' IS NULL
       OR NOT ((e->>'object_key')=ANY(COALESCE(p_object_keys,ARRAY[]::TEXT[])))
       OR (e->>'size_bytes') IS NULL
       OR NOT ((e->>'size_bytes') ~ '^[0-9]+$')
       OR (e->>'size_bytes')::BIGINT<=0
  ) THEN
    UPDATE public.storage_reconciliation_receipts
    SET provider_listing_complete=false,state='manual_required',
        reason='Invalid provider inventory entry',completed_at=now()
    WHERE id=p_receipt_id AND state='started'
    RETURNING * INTO receipt;
    RETURN receipt;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.files f
    WHERE f.owner_id=p_owner_id
      AND f.deleted_at IS NULL
      AND f.storage_provider=p_provider
      AND NOT EXISTS (
        SELECT 1 FROM jsonb_array_elements(p_inventory) e
        WHERE e->>'provider'=p_provider
          AND e->>'object_key'=COALESCE(f.provider_object_id,f.storage_key)
          AND (e->>'size_bytes')::BIGINT=f.size_bytes
      )
  ) THEN
    UPDATE public.storage_reconciliation_receipts
    SET provider_listing_complete=false,state='manual_required',
        reason='Provider inventory missing or mismatching live file',completed_at=now()
    WHERE id=p_receipt_id AND state='started'
    RETURNING * INTO receipt;
    RETURN receipt;
  END IF;

  SELECT COALESCE(SUM((e->>'size_bytes')::BIGINT),0)::BIGINT
  INTO calculated
  FROM jsonb_array_elements(p_inventory) e
  WHERE EXISTS (
    SELECT 1 FROM public.files f
    WHERE f.owner_id=p_owner_id
      AND f.deleted_at IS NULL
      AND f.storage_provider=p_provider
      AND COALESCE(f.provider_object_id,f.storage_key)=e->>'object_key'
  );

  previous := quota.used_bytes;

  INSERT INTO public.storage_usage_movements(source_type,source_id,owner_id,delta_bytes)
  VALUES('reconciliation',p_receipt_id::text,p_owner_id,calculated-previous)
  ON CONFLICT(source_type,source_id) DO NOTHING;

  UPDATE public.storage_quotas
  SET used_bytes=calculated,
      grandfathered_over_quota=calculated+reserved_bytes>quota_bytes,
      updated_at=now()
  WHERE user_id=p_owner_id;

  UPDATE public.storage_reconciliation_receipts
  SET previous_used_bytes=previous,
      calculated_used_bytes=calculated,
      active_reserved_bytes=quota.reserved_bytes,
      provider_listing_complete=true,
      state='completed',
      completed_at=now()
  WHERE id=p_receipt_id AND state='started'
  RETURNING * INTO receipt;
  RETURN receipt;
END;
$$;

CREATE OR REPLACE FUNCTION public.finalize_storage_file_deletion(
  p_outbox_id BIGINT,
  p_operation_id UUID,
  p_attempt_id UUID,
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
  d public.storage_deletion_outbox%ROWTYPE;
  op public.storage_provider_operations%ROWTYPE;
  attempt public.storage_provider_operation_attempts%ROWTYPE;
  f public.files%ROWTYPE;
BEGIN
  SELECT * INTO d FROM public.storage_deletion_outbox
  WHERE id=p_outbox_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Deletion outbox not found'; END IF;
  IF d.state='completed' THEN RETURN; END IF;
  IF d.state<> 'deleting'
     OR d.lease_owner IS DISTINCT FROM p_lease_owner
     OR d.lease_generation IS DISTINCT FROM p_lease_generation
     OR d.lease_token IS DISTINCT FROM p_lease_token
  THEN RAISE EXCEPTION 'Stale deletion lease'; END IF;

  PERFORM 1 FROM public.storage_object_lifecycle
  WHERE provider=d.provider AND object_key=d.object_key
    AND state='normal_deletion'
    AND lease_owner=p_lease_owner
    AND lease_generation=p_lease_generation
    AND lease_token=p_lease_token
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Invalid lifecycle lease'; END IF;

  SELECT * INTO op FROM public.storage_provider_operations
  WHERE id=p_operation_id FOR UPDATE;
  IF NOT FOUND
     OR op.state <> 'confirmed_success'
     OR op.outbox_kind <> 'deletion'
     OR op.outbox_id IS DISTINCT FROM d.id
     OR op.provider IS DISTINCT FROM d.provider
     OR op.object_key IS DISTINCT FROM d.object_key
     OR op.operation <> 'delete'
  THEN RAISE EXCEPTION 'Deletion provider result not confirmed'; END IF;

  SELECT * INTO attempt FROM public.storage_provider_operation_attempts
  WHERE id=p_attempt_id FOR UPDATE;
  IF NOT FOUND
     OR attempt.operation_id IS DISTINCT FROM op.id
     OR attempt.state <> 'confirmed_success'
     OR attempt.provider IS DISTINCT FROM d.provider
     OR attempt.object_key IS DISTINCT FROM d.object_key
     OR attempt.operation <> 'delete'
     OR attempt.lifecycle_generation IS DISTINCT FROM d.lease_generation
     OR attempt.lifecycle_token IS DISTINCT FROM d.lease_token
     OR attempt.lease_owner IS DISTINCT FROM d.lease_owner
  THEN RAISE EXCEPTION 'Deletion attempt not confirmed'; END IF;

  SELECT * INTO f FROM public.files WHERE id=d.file_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Deletion file missing'; END IF;
  IF f.deleted_at IS NULL THEN
    IF f.owner_id IS DISTINCT FROM d.owner_id
       OR f.storage_provider IS DISTINCT FROM d.provider
       OR COALESCE(f.provider_object_id,f.storage_key) IS DISTINCT FROM d.object_key
       OR f.size_bytes IS DISTINCT FROM d.size_bytes
    THEN RAISE EXCEPTION 'Deletion/file mismatch'; END IF;

    PERFORM 1 FROM public.storage_quotas
    WHERE user_id=d.owner_id FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'Quota row missing'; END IF;

    UPDATE public.storage_quotas
    SET used_bytes=GREATEST(used_bytes-d.size_bytes,0),
        grandfathered_over_quota=
          GREATEST(used_bytes-d.size_bytes,0)>quota_bytes,
        updated_at=now()
    WHERE user_id=d.owner_id AND used_bytes>=d.size_bytes;
    IF NOT FOUND THEN RAISE EXCEPTION 'Insufficient used_bytes'; END IF;

    INSERT INTO public.storage_usage_movements(source_type,source_id,owner_id,delta_bytes)
    VALUES('deletion',d.id::text,d.owner_id,-d.size_bytes)
    ON CONFLICT(source_type,source_id) DO NOTHING;

    PERFORM set_config('studypath.deletion_outbox_id', d.id::text, true);
    PERFORM set_config('studypath.deletion_operation_id', op.id::text, true);
    PERFORM set_config('studypath.deletion_attempt_id', attempt.id::text, true);

    UPDATE public.files SET deleted_at=now()
    WHERE id=f.id AND deleted_at IS NULL;
  END IF;

  UPDATE public.storage_deletion_outbox
  SET state='completed', completed_at=now(),
      lease_owner=NULL, lease_token=NULL, lease_until=NULL,
      next_attempt_at=NULL, updated_at=now()
  WHERE id=d.id AND state='deleting';

  UPDATE public.storage_object_lifecycle
  SET state='idle', lease_owner=NULL, lease_token=NULL, lease_until=NULL,
      updated_at=now()
  WHERE provider=d.provider AND object_key=d.object_key;
END;
$$;

CREATE OR REPLACE FUNCTION public.prevent_direct_file_soft_delete()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  d public.storage_deletion_outbox%ROWTYPE;
  op public.storage_provider_operations%ROWTYPE;
  attempt public.storage_provider_operation_attempts%ROWTYPE;
  lifecycle public.storage_object_lifecycle%ROWTYPE;
BEGIN
  IF NEW.deleted_at IS NOT NULL AND OLD.deleted_at IS NULL THEN
    BEGIN
      d.id := NULLIF(current_setting('studypath.deletion_outbox_id', true),'')::BIGINT;
      op.id := NULLIF(current_setting('studypath.deletion_operation_id', true),'')::UUID;
      attempt.id := NULLIF(current_setting('studypath.deletion_attempt_id', true),'')::UUID;
    EXCEPTION WHEN others THEN
      RAISE EXCEPTION 'Direct file soft-delete prohibited';
    END;
    IF d.id IS NULL OR op.id IS NULL OR attempt.id IS NULL THEN
      RAISE EXCEPTION 'Direct file soft-delete prohibited';
    END IF;

    SELECT * INTO d FROM public.storage_deletion_outbox WHERE id=d.id FOR SHARE;
    SELECT * INTO op FROM public.storage_provider_operations WHERE id=op.id FOR SHARE;
    SELECT * INTO attempt FROM public.storage_provider_operation_attempts WHERE id=attempt.id FOR SHARE;
    SELECT * INTO lifecycle
    FROM public.storage_object_lifecycle
    WHERE provider=d.provider AND object_key=d.object_key
    FOR SHARE;

    IF d.file_id IS DISTINCT FROM OLD.id
       OR d.owner_id IS DISTINCT FROM OLD.owner_id
       OR d.provider IS DISTINCT FROM OLD.storage_provider
       OR d.object_key IS DISTINCT FROM COALESCE(OLD.provider_object_id,OLD.storage_key)
       OR d.size_bytes IS DISTINCT FROM OLD.size_bytes
       OR d.state <> 'deleting'
       OR d.provider_operation_id IS DISTINCT FROM op.id
       OR d.provider_attempt_id IS DISTINCT FROM attempt.id
       OR op.outbox_kind <> 'deletion'
       OR op.outbox_id IS DISTINCT FROM d.id
       OR op.operation <> 'delete'
       OR op.state <> 'confirmed_success'
       OR op.provider IS DISTINCT FROM d.provider
       OR op.object_key IS DISTINCT FROM d.object_key
       OR attempt.operation_id IS DISTINCT FROM op.id
       OR attempt.operation <> 'delete'
       OR attempt.state <> 'confirmed_success'
       OR attempt.provider IS DISTINCT FROM d.provider
       OR attempt.object_key IS DISTINCT FROM d.object_key
       OR attempt.lifecycle_generation IS DISTINCT FROM d.lease_generation
       OR attempt.lifecycle_token IS DISTINCT FROM d.lease_token
       OR attempt.lease_owner IS DISTINCT FROM d.lease_owner
       OR lifecycle.state <> 'normal_deletion'
       OR lifecycle.lease_owner IS DISTINCT FROM d.lease_owner
       OR lifecycle.lease_generation IS DISTINCT FROM d.lease_generation
       OR lifecycle.lease_token IS DISTINCT FROM d.lease_token
    THEN
      RAISE EXCEPTION 'Direct file soft-delete prohibited';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS prevent_direct_file_soft_delete ON public.files;
CREATE TRIGGER prevent_direct_file_soft_delete
BEFORE UPDATE OF deleted_at ON public.files
FOR EACH ROW EXECUTE FUNCTION public.prevent_direct_file_soft_delete();

CREATE OR REPLACE FUNCTION public.prevent_unrecorded_file_delete()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  d public.storage_deletion_outbox%ROWTYPE;
  orphan public.storage_orphan_cleanup%ROWTYPE;
BEGIN
  IF OLD.deleted_at IS NULL THEN
    RAISE EXCEPTION 'Live file hard delete prohibited';
  END IF;

  SELECT * INTO d
  FROM public.storage_deletion_outbox
  WHERE file_id=OLD.id
    AND provider=OLD.storage_provider
    AND object_key=COALESCE(OLD.provider_object_id,OLD.storage_key)
    AND state='completed';
  IF FOUND AND EXISTS (
    SELECT 1 FROM public.storage_usage_movements
    WHERE source_type='deletion'
      AND source_id=d.id::text
      AND owner_id IS NOT DISTINCT FROM OLD.owner_id
      AND delta_bytes=-d.size_bytes
  ) THEN
    RETURN OLD;
  END IF;

  SELECT * INTO orphan
  FROM public.storage_orphan_cleanup
  WHERE provider=OLD.storage_provider
    AND object_key=COALESCE(OLD.provider_object_id,OLD.storage_key)
    AND state='completed';
  IF OLD.owner_id IS NULL AND FOUND THEN RETURN OLD; END IF;

  RAISE EXCEPTION 'Hard delete lacks confirmed deletion accounting';
END;
$$;

DROP TRIGGER IF EXISTS prevent_unrecorded_file_delete ON public.files;
CREATE TRIGGER prevent_unrecorded_file_delete
BEFORE DELETE ON public.files
FOR EACH ROW EXECUTE FUNCTION public.prevent_unrecorded_file_delete();

CREATE OR REPLACE FUNCTION public.record_provider_confirmed_success(
  p_operation_id UUID,
  p_attempt_id UUID,
  p_lease_owner TEXT,
  p_lease_generation BIGINT,
  p_lease_token UUID
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE op public.storage_provider_operations%ROWTYPE;
DECLARE attempt public.storage_provider_operation_attempts%ROWTYPE;
BEGIN
  SELECT * INTO op FROM public.storage_provider_operations WHERE id=p_operation_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Provider operation not found'; END IF;
  SELECT * INTO attempt FROM public.storage_provider_operation_attempts
  WHERE id=p_attempt_id AND operation_id=p_operation_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Provider attempt not found'; END IF;
  IF attempt.state NOT IN ('started','running','unknown')
     OR attempt.lease_owner IS DISTINCT FROM p_lease_owner
     OR attempt.lifecycle_generation IS DISTINCT FROM p_lease_generation
     OR attempt.lifecycle_token IS DISTINCT FROM p_lease_token
  THEN RAISE EXCEPTION 'Stale provider attempt'; END IF;

  UPDATE public.storage_provider_operation_attempts
  SET state='confirmed_success', result_verified_at=now(), terminal_at=now(),
      lease_until=NULL, updated_at=now()
  WHERE id=p_attempt_id;
  UPDATE public.storage_provider_operations
  SET state='confirmed_success', terminal_at=now(), updated_at=now()
  WHERE id=p_operation_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.record_provider_confirmed_failure(
  p_operation_id UUID,
  p_attempt_id UUID,
  p_error TEXT,
  p_lease_owner TEXT,
  p_lease_generation BIGINT,
  p_lease_token UUID
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE op public.storage_provider_operations%ROWTYPE;
DECLARE attempt public.storage_provider_operation_attempts%ROWTYPE;
BEGIN
  SELECT * INTO op FROM public.storage_provider_operations WHERE id=p_operation_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Provider operation not found'; END IF;
  SELECT * INTO attempt FROM public.storage_provider_operation_attempts
  WHERE id=p_attempt_id AND operation_id=p_operation_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Provider attempt not found'; END IF;
  IF attempt.state NOT IN ('started','running','unknown')
     OR attempt.lease_owner IS DISTINCT FROM p_lease_owner
     OR attempt.lifecycle_generation IS DISTINCT FROM p_lease_generation
     OR attempt.lifecycle_token IS DISTINCT FROM p_lease_token
  THEN RAISE EXCEPTION 'Stale provider attempt'; END IF;

  UPDATE public.storage_provider_operation_attempts
  SET state='confirmed_failure', last_error=NULLIF(p_error,''),
      result_verified_at=now(), terminal_at=now(), lease_until=NULL, updated_at=now()
  WHERE id=p_attempt_id;
  UPDATE public.storage_provider_operations
  SET state='confirmed_failure', terminal_at=now(), updated_at=now()
  WHERE id=p_operation_id;

  IF op.outbox_kind='deletion' THEN
    UPDATE public.storage_deletion_outbox
    SET state='retry_wait', next_attempt_at=now()+interval '30 seconds',
        last_error=NULLIF(p_error,''), lease_owner=NULL, lease_token=NULL,
        lease_until=NULL, updated_at=now()
    WHERE id=op.outbox_id AND state='deleting';
  ELSIF op.outbox_kind='orphan' THEN
    UPDATE public.storage_orphan_cleanup
    SET state='retry_wait', next_attempt_at=now()+interval '30 seconds',
        last_error=NULLIF(p_error,''), lease_owner=NULL, lease_token=NULL,
        lease_until=NULL, updated_at=now()
    WHERE id=op.outbox_id AND state='deleting';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.record_provider_unknown(
  p_operation_id UUID,
  p_attempt_id UUID,
  p_error TEXT,
  p_lease_owner TEXT,
  p_lease_generation BIGINT,
  p_lease_token UUID
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE op public.storage_provider_operations%ROWTYPE;
DECLARE attempt public.storage_provider_operation_attempts%ROWTYPE;
BEGIN
  SELECT * INTO op FROM public.storage_provider_operations WHERE id=p_operation_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Provider operation not found'; END IF;
  SELECT * INTO attempt FROM public.storage_provider_operation_attempts
  WHERE id=p_attempt_id AND operation_id=p_operation_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Provider attempt not found'; END IF;
  IF attempt.state NOT IN ('started','running')
     OR attempt.lease_owner IS DISTINCT FROM p_lease_owner
     OR attempt.lifecycle_generation IS DISTINCT FROM p_lease_generation
     OR attempt.lifecycle_token IS DISTINCT FROM p_lease_token
  THEN RAISE EXCEPTION 'Stale provider attempt'; END IF;

  UPDATE public.storage_provider_operation_attempts
  SET state='unknown', last_error=NULLIF(p_error,''), heartbeat_at=now(),
      updated_at=now()
  WHERE id=p_attempt_id;
  UPDATE public.storage_provider_operations
  SET state='unknown', updated_at=now()
  WHERE id=p_operation_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.retry_provider_queue(
  p_kind TEXT,
  p_queue_id BIGINT,
  p_lease_owner TEXT,
  p_lease_generation BIGINT,
  p_lease_token UUID,
  p_error TEXT
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE attempt_active BOOLEAN;
BEGIN
  IF p_kind='deletion' THEN
    PERFORM 1 FROM public.storage_deletion_outbox
    WHERE id=p_queue_id AND lease_owner=p_lease_owner
      AND lease_generation=p_lease_generation AND lease_token=p_lease_token
    FOR UPDATE;
  ELSE
    PERFORM 1 FROM public.storage_orphan_cleanup
    WHERE id=p_queue_id AND lease_owner=p_lease_owner
      AND lease_generation=p_lease_generation AND lease_token=p_lease_token
    FOR UPDATE;
  END IF;
  IF NOT FOUND THEN RAISE EXCEPTION 'Stale queue lease'; END IF;

  IF p_kind='deletion' THEN
    UPDATE public.storage_deletion_outbox
    SET state=CASE WHEN attempt_count>=max_attempt_count THEN 'failed' ELSE 'retry_wait' END,
        next_attempt_at=CASE WHEN attempt_count>=max_attempt_count THEN NULL
          ELSE now()+make_interval(secs=>LEAST(3600,30*POWER(2,LEAST(attempt_count,7))::INTEGER) )
        END,
        terminal_reason=CASE WHEN attempt_count>=max_attempt_count THEN 'retry_limit_reached' ELSE NULL END,
        failed_at=CASE WHEN attempt_count>=max_attempt_count THEN now() ELSE NULL END,
        lease_owner=NULL,lease_generation=lease_generation,lease_token=NULL,lease_until=NULL,
        last_error=NULLIF(p_error,''),updated_at=now()
    WHERE id=p_queue_id AND state='deleting';
  ELSE
    UPDATE public.storage_orphan_cleanup
    SET state=CASE WHEN attempt_count>=max_attempt_count THEN 'failed' ELSE 'retry_wait' END,
        next_attempt_at=CASE WHEN attempt_count>=max_attempt_count THEN NULL
          ELSE now()+make_interval(secs=>LEAST(3600,30*POWER(2,LEAST(attempt_count,7))::INTEGER) )
        END,
        terminal_reason=CASE WHEN attempt_count>=max_attempt_count THEN 'retry_limit_reached' ELSE NULL END,
        failed_at=CASE WHEN attempt_count>=max_attempt_count THEN now() ELSE NULL END,
        lease_owner=NULL,lease_generation=lease_generation,lease_token=NULL,lease_until=NULL,
        last_error=NULLIF(p_error,''),updated_at=now()
    WHERE id=p_queue_id AND state='deleting';
  END IF;
  IF NOT FOUND THEN RAISE EXCEPTION 'Queue retry transition failed'; END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.request_storage_file_deletion(
  p_file_id BIGINT,
  p_owner_id UUID
)
RETURNS BIGINT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  f public.files%ROWTYPE;
  d public.storage_deletion_outbox%ROWTYPE;
BEGIN
  SELECT * INTO f FROM public.files WHERE id = p_file_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'File not found'; END IF;
  IF f.owner_id IS DISTINCT FROM p_owner_id THEN RAISE EXCEPTION 'File owner mismatch'; END IF;
  IF f.deleted_at IS NOT NULL THEN
    SELECT * INTO d FROM public.storage_deletion_outbox WHERE file_id = f.id;
    RETURN d.id;
  END IF;

  INSERT INTO public.storage_deletion_outbox(
    file_id, owner_id, provider, object_key, size_bytes, state, next_attempt_at
  )
  VALUES(
    f.id, f.owner_id, f.storage_provider,
    COALESCE(f.provider_object_id, f.storage_key), f.size_bytes,
    'pending', now()
  )
  ON CONFLICT (provider, object_key) DO UPDATE
  SET file_id = excluded.file_id,
      owner_id = excluded.owner_id,
      size_bytes = excluded.size_bytes,
      updated_at = now()
  RETURNING * INTO d;

  RETURN d.id;
END;
$$;

CREATE OR REPLACE FUNCTION public.finalize_storage_upload(
  p_intent_id UUID,
  p_verified_size BIGINT,
  p_sha256 CHAR(64),
  p_original_name TEXT,
  p_mime_type TEXT
)
RETURNS public.files
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  intent public.storage_upload_intents%ROWTYPE;
  lifecycle public.storage_object_lifecycle%ROWTYPE;
  quota public.storage_quotas%ROWTYPE;
  file public.files%ROWTYPE;
  existing_movement public.storage_usage_movements%ROWTYPE;
  normalized_sha256 TEXT;
  movement_delta BIGINT;
BEGIN
  normalized_sha256 := lower(trim(p_sha256::text));
  IF normalized_sha256 IS NULL
     OR normalized_sha256 !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Invalid SHA-256 checksum';
  END IF;

  SELECT * INTO intent
  FROM public.storage_upload_intents
  WHERE id = p_intent_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Upload intent not found'; END IF;

  SELECT * INTO lifecycle
  FROM public.storage_object_lifecycle
  WHERE provider = intent.provider AND object_key = intent.storage_key
  FOR UPDATE;

  SELECT * INTO quota
  FROM public.storage_quotas
  WHERE user_id = intent.owner_id
  FOR UPDATE;

  IF intent.status = 'finalized' THEN
    SELECT * INTO file FROM public.files WHERE id = intent.file_id FOR UPDATE;
    RETURN file;
  END IF;
  IF intent.status NOT IN ('pending','verifying') OR intent.reservation_released THEN
    RAISE EXCEPTION 'Upload intent is not active';
  END IF;
  IF p_verified_size <= 0 OR p_verified_size > intent.reserved_bytes
     OR p_verified_size > 20 * 1024 * 1024
  THEN
    RAISE EXCEPTION 'Verified upload size invalid';
  END IF;
  IF p_original_name IS DISTINCT FROM intent.original_name
     OR p_mime_type IS DISTINCT FROM intent.mime_type
  THEN
    RAISE EXCEPTION 'Upload metadata conflict';
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtext(normalized_sha256 || ':' || p_verified_size::text)
  );

  INSERT INTO public.files(
    owner_id, original_name, storage_key, mime_type, size_bytes, sha256,
    status, storage_provider, provider_object_id, upload_session_id, verified_at
  )
  VALUES(
    intent.owner_id, p_original_name, intent.storage_key, p_mime_type,
    p_verified_size, normalized_sha256, 'quarantined',
    intent.provider, intent.storage_key, intent.id, now()
  )
  ON CONFLICT (storage_key) DO NOTHING
  RETURNING * INTO file;

  IF file.id IS NULL THEN
    SELECT * INTO file FROM public.files
    WHERE storage_key = intent.storage_key
    FOR UPDATE;
  END IF;
  IF file.owner_id IS DISTINCT FROM intent.owner_id
     OR file.storage_provider IS DISTINCT FROM intent.provider
     OR file.size_bytes IS DISTINCT FROM p_verified_size
     OR file.upload_session_id IS DISTINCT FROM intent.id
     OR file.sha256 IS NULL
     OR lower(trim(file.sha256::text)) IS DISTINCT FROM normalized_sha256
     OR file.status NOT IN ('ready','quarantined')
  THEN
    RAISE EXCEPTION 'Pre-existing file conflicts with upload intent';
  END IF;

  movement_delta := NULL;
  INSERT INTO public.storage_usage_movements(source_type, source_id, owner_id, delta_bytes)
  VALUES('upload', intent.id::text, intent.owner_id, p_verified_size)
  ON CONFLICT (source_type, source_id) DO NOTHING
  RETURNING delta_bytes INTO movement_delta;

  IF movement_delta IS NULL THEN
    SELECT *
    INTO existing_movement
    FROM public.storage_usage_movements
    WHERE source_type = 'upload'
      AND source_id = intent.id::text;
    IF NOT FOUND
       OR existing_movement.owner_id IS DISTINCT FROM intent.owner_id
       OR existing_movement.delta_bytes IS DISTINCT FROM p_verified_size THEN
      RAISE EXCEPTION 'Conflicting upload quota movement';
    END IF;
  ELSE
    SELECT * INTO quota
    FROM public.storage_quotas
    WHERE user_id = intent.owner_id
    FOR UPDATE;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Storage quota row missing';
    END IF;
    IF quota.reserved_bytes < intent.reserved_bytes THEN
      RAISE EXCEPTION 'Storage reservation accounting is inconsistent';
    END IF;

    UPDATE public.storage_quotas
    SET reserved_bytes = reserved_bytes - intent.reserved_bytes,
        used_bytes = used_bytes + movement_delta,
        grandfathered_over_quota =
          used_bytes + movement_delta > quota_bytes,
        updated_at = now()
    WHERE user_id = intent.owner_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Storage quota row missing';
    END IF;
  END IF;

  UPDATE public.storage_upload_intents
  SET status='finalized',
      reservation_released=true,
      verified_size_bytes=p_verified_size,
      sha256=normalized_sha256,
      file_id=file.id,
      finalized_at=now(),
      updated_at=now()
  WHERE id=intent.id AND status IN ('pending','verifying');

  UPDATE public.storage_object_lifecycle
  SET state='idle', lease_owner=NULL, lease_token=NULL, lease_until=NULL,
      lease_generation=lease_generation, updated_at=now()
  WHERE provider=intent.provider AND object_key=intent.storage_key;

  RETURN file;
END;
$$;

CREATE OR REPLACE FUNCTION public.terminalize_storage_upload(
  p_intent_id UUID,
  p_terminal_state TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  intent public.storage_upload_intents%ROWTYPE;
BEGIN
  IF p_terminal_state NOT IN ('failed','cancelled','expired') THEN
    RAISE EXCEPTION 'Invalid terminal state';
  END IF;

  SELECT * INTO intent
  FROM public.storage_upload_intents
  WHERE id=p_intent_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Upload intent not found'; END IF;
  IF intent.status IN ('failed','cancelled','expired','finalized') THEN RETURN false; END IF;
  IF intent.reservation_released THEN RETURN false; END IF;

  PERFORM 1 FROM public.storage_account_deletion
  WHERE user_id=intent.owner_id FOR UPDATE;
  PERFORM 1 FROM public.storage_object_lifecycle
  WHERE provider=intent.provider AND object_key=intent.storage_key FOR UPDATE;
  PERFORM 1 FROM public.storage_provider_operations
  WHERE session_id=intent.id ORDER BY id FOR UPDATE;
  PERFORM 1 FROM public.storage_provider_operation_attempts
  WHERE operation_id IN (SELECT id FROM public.storage_provider_operations WHERE session_id=intent.id)
  ORDER BY id FOR UPDATE;
  PERFORM 1 FROM public.storage_quotas WHERE user_id=intent.owner_id FOR UPDATE;

  UPDATE public.storage_upload_intents
  SET status=p_terminal_state,
      reservation_released=true,
      failed_at=CASE WHEN p_terminal_state='failed' THEN now() ELSE failed_at END,
      cancelled_at=CASE WHEN p_terminal_state='cancelled' THEN now() ELSE cancelled_at END,
      expired_at=CASE WHEN p_terminal_state='expired' THEN now() ELSE expired_at END,
      updated_at=now()
  WHERE id=intent.id AND status IN ('pending','verifying') AND reservation_released=false;
  IF NOT FOUND THEN RETURN false; END IF;

  UPDATE public.storage_quotas
  SET reserved_bytes=GREATEST(reserved_bytes-intent.reserved_bytes,0),
      updated_at=now()
  WHERE user_id=intent.owner_id;

  UPDATE public.storage_object_lifecycle
  SET state='idle', lease_owner=NULL, lease_token=NULL, lease_until=NULL, updated_at=now()
  WHERE provider=intent.provider
    AND object_key=intent.storage_key
    AND state='active_upload';

  RETURN true;
END;
$$;

REVOKE ALL ON FUNCTION
  public.reserve_storage_upload(UUID,UUID,TEXT,TEXT,TEXT,TEXT,BIGINT,CHAR(64),TIMESTAMPTZ,TEXT),
  public.terminalize_storage_upload(UUID,TEXT),
  public.cancel_storage_upload(UUID),
  public.finalize_storage_upload(UUID,BIGINT,CHAR(64),TEXT,TEXT),
  public.request_storage_file_deletion(BIGINT,UUID),
  public.finalize_storage_file_deletion(BIGINT,UUID,UUID,TEXT,BIGINT,UUID),
  public.record_provider_confirmed_success(UUID,UUID,TEXT,BIGINT,UUID),
  public.record_provider_confirmed_failure(UUID,UUID,TEXT,TEXT,BIGINT,UUID),
  public.record_provider_unknown(UUID,UUID,TEXT,TEXT,BIGINT,UUID),
  public.retry_provider_queue(TEXT,BIGINT,TEXT,BIGINT,UUID,TEXT),
  public.reconcile_storage_usage(UUID,UUID,CHAR(64),TEXT,TEXT[],JSONB,BOOLEAN),
  public.cancel_account_uploads(UUID,TEXT,BIGINT,UUID),
  public.start_storage_account_deletion(UUID,TEXT,INTEGER),
  public.create_account_cleanup_work(UUID,TEXT,BIGINT,UUID),
  public.complete_storage_account_deletion(UUID,TEXT,BIGINT,UUID),
  public.claim_upload_lifecycle(UUID,TEXT,INTEGER),
  public.start_upload_provider_operation(UUID,UUID,UUID,TEXT,BIGINT,UUID,INTEGER)
FROM PUBLIC;

GRANT EXECUTE ON FUNCTION
  public.reserve_storage_upload(UUID,UUID,TEXT,TEXT,TEXT,TEXT,BIGINT,CHAR(64),TIMESTAMPTZ,TEXT),
  public.terminalize_storage_upload(UUID,TEXT),
  public.cancel_storage_upload(UUID),
  public.finalize_storage_upload(UUID,BIGINT,CHAR(64),TEXT,TEXT),
  public.request_storage_file_deletion(BIGINT,UUID)
TO studypath_app;

GRANT EXECUTE ON FUNCTION
  public.record_provider_confirmed_success(UUID,UUID,TEXT,BIGINT,UUID),
  public.record_provider_confirmed_failure(UUID,UUID,TEXT,TEXT,BIGINT,UUID),
  public.record_provider_unknown(UUID,UUID,TEXT,TEXT,BIGINT,UUID),
  public.retry_provider_queue(TEXT,BIGINT,TEXT,BIGINT,UUID,TEXT),
  public.claim_upload_lifecycle(UUID,TEXT,INTEGER),
  public.start_upload_provider_operation(UUID,UUID,UUID,TEXT,BIGINT,UUID,INTEGER),
  public.finalize_storage_file_deletion(BIGINT,UUID,UUID,TEXT,BIGINT,UUID),
  public.reconcile_storage_usage(UUID,UUID,CHAR(64),TEXT,TEXT[],JSONB,BOOLEAN),
  public.cancel_account_uploads(UUID,TEXT,BIGINT,UUID),
  public.create_account_cleanup_work(UUID,TEXT,BIGINT,UUID),
  public.complete_storage_account_deletion(UUID,TEXT,BIGINT,UUID),
  public.start_storage_account_deletion(UUID,TEXT,INTEGER)
TO studypath_worker;

GRANT EXECUTE ON FUNCTION
  public.record_provider_confirmed_success(UUID,UUID,TEXT,BIGINT,UUID),
  public.record_provider_confirmed_failure(UUID,UUID,TEXT,TEXT,BIGINT,UUID),
  public.record_provider_unknown(UUID,UUID,TEXT,TEXT,BIGINT,UUID),
  public.reconcile_storage_usage(UUID,UUID,CHAR(64),TEXT,TEXT[],JSONB,BOOLEAN)
TO studypath_storage_service;

GRANT USAGE ON SCHEMA public TO studypath_app, studypath_worker, studypath_storage_service;

ALTER FUNCTION public.reserve_storage_upload(UUID,UUID,TEXT,TEXT,TEXT,TEXT,BIGINT,CHAR(64),TIMESTAMPTZ,TEXT) OWNER TO postgres;
ALTER FUNCTION public.terminalize_storage_upload(UUID,TEXT) OWNER TO postgres;
ALTER FUNCTION public.cancel_storage_upload(UUID) OWNER TO postgres;
ALTER FUNCTION public.finalize_storage_upload(UUID,BIGINT,CHAR(64),TEXT,TEXT) OWNER TO postgres;
ALTER FUNCTION public.request_storage_file_deletion(BIGINT,UUID) OWNER TO postgres;
ALTER FUNCTION public.finalize_storage_file_deletion(BIGINT,UUID,UUID,TEXT,BIGINT,UUID) OWNER TO postgres;
ALTER FUNCTION public.record_provider_confirmed_success(UUID,UUID,TEXT,BIGINT,UUID) OWNER TO postgres;
ALTER FUNCTION public.record_provider_confirmed_failure(UUID,UUID,TEXT,TEXT,BIGINT,UUID) OWNER TO postgres;
ALTER FUNCTION public.record_provider_unknown(UUID,UUID,TEXT,TEXT,BIGINT,UUID) OWNER TO postgres;
ALTER FUNCTION public.retry_provider_queue(TEXT,BIGINT,TEXT,BIGINT,UUID,TEXT) OWNER TO postgres;
ALTER FUNCTION public.reconcile_storage_usage(UUID,UUID,CHAR(64),TEXT,TEXT[],JSONB,BOOLEAN) OWNER TO postgres;
ALTER FUNCTION public.cancel_account_uploads(UUID,TEXT,BIGINT,UUID) OWNER TO postgres;
ALTER FUNCTION public.start_storage_account_deletion(UUID,TEXT,INTEGER) OWNER TO postgres;
ALTER FUNCTION public.create_account_cleanup_work(UUID,TEXT,BIGINT,UUID) OWNER TO postgres;
ALTER FUNCTION public.complete_storage_account_deletion(UUID,TEXT,BIGINT,UUID) OWNER TO postgres;
ALTER FUNCTION public.claim_upload_lifecycle(UUID,TEXT,INTEGER) OWNER TO postgres;
ALTER FUNCTION public.start_upload_provider_operation(UUID,UUID,UUID,TEXT,BIGINT,UUID,INTEGER) OWNER TO postgres;

CREATE INDEX IF NOT EXISTS ix_storage_upload_intents_owner_status
  ON public.storage_upload_intents(owner_id,status);
CREATE INDEX IF NOT EXISTS ix_storage_upload_intents_idempotency
  ON public.storage_upload_intents(owner_id,idempotency_key);
CREATE INDEX IF NOT EXISTS ix_storage_operations_session
  ON public.storage_provider_operations(session_id);
CREATE INDEX IF NOT EXISTS ix_storage_attempts_operation_state
  ON public.storage_provider_operation_attempts(operation_id,state);

COMMIT;
