BEGIN;

CREATE TABLE IF NOT EXISTS public.storage_role_quota_config (
  role_name TEXT PRIMARY KEY CHECK (role_name IN ('student', 'researcher', 'admin')),
  quota_bytes BIGINT NOT NULL CHECK (quota_bytes >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO public.storage_role_quota_config (role_name, quota_bytes)
VALUES
  ('student', 1073741824),
  ('researcher', 2147483648),
  ('admin', 1073741824)
ON CONFLICT (role_name) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.storage_file_categories (
  category TEXT PRIMARY KEY,
  max_bytes BIGINT NOT NULL CHECK (max_bytes > 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO public.storage_file_categories (category, max_bytes)
VALUES
  ('textbook', 209715200),
  ('paper', 209715200),
  ('thesis', 209715200),
  ('source_archive', 209715200),
  ('lecture_notes', 52428800),
  ('presentation', 104857600),
  ('image', 15728640),
  ('video', 524288000)
ON CONFLICT (category) DO UPDATE
SET max_bytes = EXCLUDED.max_bytes,
    updated_at = now();

CREATE OR REPLACE FUNCTION public.storage_category_max_bytes(p_category TEXT)
RETURNS BIGINT
LANGUAGE SQL
STABLE
SET search_path = ''
AS $$
  SELECT max_bytes
  FROM public.storage_file_categories
  WHERE category = p_category
$$;

ALTER TABLE public.files
  ADD COLUMN IF NOT EXISTS file_category TEXT NOT NULL DEFAULT 'legacy';

ALTER TABLE public.files
  DROP CONSTRAINT IF EXISTS files_file_category_check;
ALTER TABLE public.files
  ADD CONSTRAINT files_file_category_check
  CHECK (file_category IN (
    'legacy','textbook','paper','thesis','source_archive',
    'lecture_notes','presentation','image','video'
  )) NOT VALID;
ALTER TABLE public.files
  VALIDATE CONSTRAINT files_file_category_check;

ALTER TABLE public.files
  DROP CONSTRAINT IF EXISTS files_size_bytes_check;
ALTER TABLE public.files
  ADD CONSTRAINT files_size_bytes_check
  CHECK (size_bytes > 0 AND (size_bytes <= 524288000 OR storage_limit_legacy))
  NOT VALID;
ALTER TABLE public.files
  VALIDATE CONSTRAINT files_size_bytes_check;

CREATE OR REPLACE FUNCTION public.enforce_storage_file_size_limit()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.size_bytes > 524288000 OR NEW.storage_limit_legacy THEN
      RAISE EXCEPTION 'New files cannot exceed 500 MiB';
    END IF;
    NEW.storage_limit_legacy := false;
  ELSIF OLD.storage_limit_legacy THEN
    IF NEW.size_bytes > OLD.size_bytes THEN
      RAISE EXCEPTION 'Grandfathered file size cannot be increased';
    END IF;
    NEW.storage_limit_legacy := NEW.size_bytes > 20971520;
  ELSE
    IF NEW.size_bytes > 524288000 OR NEW.storage_limit_legacy THEN
      RAISE EXCEPTION 'Files cannot exceed 500 MiB';
    END IF;
    NEW.storage_limit_legacy := false;
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.enforce_storage_file_category_limit()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  category_limit BIGINT;
BEGIN
  IF NEW.file_category = 'legacy' THEN
    IF TG_OP = 'INSERT' AND NEW.size_bytes > 20971520 THEN
      RAISE EXCEPTION 'New legacy-format uploads cannot exceed 20 MiB';
    END IF;
    IF TG_OP = 'UPDATE' AND NEW.size_bytes > OLD.size_bytes THEN
      RAISE EXCEPTION 'Legacy file size cannot be increased';
    END IF;
    RETURN NEW;
  END IF;

  SELECT max_bytes
  INTO category_limit
  FROM public.storage_file_categories
  WHERE category = NEW.file_category;

  IF category_limit IS NULL OR NEW.size_bytes <= 0 OR NEW.size_bytes > category_limit THEN
    RAISE EXCEPTION 'File size exceeds the configured category limit';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS enforce_storage_file_category_limit ON public.files;
CREATE TRIGGER enforce_storage_file_category_limit
BEFORE INSERT OR UPDATE OF file_category, size_bytes ON public.files
FOR EACH ROW
EXECUTE FUNCTION public.enforce_storage_file_category_limit();

ALTER TABLE public.storage_object_lifecycle
  DROP CONSTRAINT IF EXISTS storage_object_lifecycle_provider_check;
ALTER TABLE public.storage_object_lifecycle
  ADD CONSTRAINT storage_object_lifecycle_provider_check
  CHECK (provider IN ('supabase','r2','b2')) NOT VALID;
ALTER TABLE public.storage_object_lifecycle
  VALIDATE CONSTRAINT storage_object_lifecycle_provider_check;

ALTER TABLE public.storage_provider_operations
  DROP CONSTRAINT IF EXISTS storage_provider_operations_provider_check;
ALTER TABLE public.storage_provider_operations
  ADD CONSTRAINT storage_provider_operations_provider_check
  CHECK (provider IN ('supabase','r2','b2')) NOT VALID;
ALTER TABLE public.storage_provider_operations
  VALIDATE CONSTRAINT storage_provider_operations_provider_check;

ALTER TABLE public.storage_provider_operation_attempts
  DROP CONSTRAINT IF EXISTS storage_provider_operation_attempts_provider_check;
ALTER TABLE public.storage_provider_operation_attempts
  ADD CONSTRAINT storage_provider_operation_attempts_provider_check
  CHECK (provider IN ('supabase','r2','b2')) NOT VALID;
ALTER TABLE public.storage_provider_operation_attempts
  VALIDATE CONSTRAINT storage_provider_operation_attempts_provider_check;

ALTER TABLE public.storage_upload_intents
  DROP CONSTRAINT IF EXISTS storage_upload_intents_provider_check;
ALTER TABLE public.storage_upload_intents
  ADD CONSTRAINT storage_upload_intents_provider_check
  CHECK (provider IN ('supabase','r2','b2')) NOT VALID;
ALTER TABLE public.storage_upload_intents
  VALIDATE CONSTRAINT storage_upload_intents_provider_check;

ALTER TABLE public.storage_cleanup_queue
  DROP CONSTRAINT IF EXISTS storage_cleanup_queue_provider_check;
ALTER TABLE public.storage_cleanup_queue
  ADD CONSTRAINT storage_cleanup_queue_provider_check
  CHECK (provider IN ('supabase','r2','b2')) NOT VALID;
ALTER TABLE public.storage_cleanup_queue
  VALIDATE CONSTRAINT storage_cleanup_queue_provider_check;

ALTER TABLE public.storage_reconciliation_receipts
  DROP CONSTRAINT IF EXISTS storage_reconciliation_receipts_provider_check;
ALTER TABLE public.storage_reconciliation_receipts
  ADD CONSTRAINT storage_reconciliation_receipts_provider_check
  CHECK (provider IS NULL OR provider IN ('supabase','r2','b2')) NOT VALID;
ALTER TABLE public.storage_reconciliation_receipts
  VALIDATE CONSTRAINT storage_reconciliation_receipts_provider_check;

ALTER TABLE public.storage_deletion_outbox
  DROP CONSTRAINT IF EXISTS storage_deletion_outbox_provider_check;
ALTER TABLE public.storage_deletion_outbox
  ADD CONSTRAINT storage_deletion_outbox_provider_check
  CHECK (provider IN ('supabase','r2','b2')) NOT VALID;
ALTER TABLE public.storage_deletion_outbox
  VALIDATE CONSTRAINT storage_deletion_outbox_provider_check;

ALTER TABLE public.storage_orphan_cleanup
  DROP CONSTRAINT IF EXISTS storage_orphan_cleanup_provider_check;
ALTER TABLE public.storage_orphan_cleanup
  ADD CONSTRAINT storage_orphan_cleanup_provider_check
  CHECK (provider IN ('supabase','r2','b2')) NOT VALID;
ALTER TABLE public.storage_orphan_cleanup
  VALIDATE CONSTRAINT storage_orphan_cleanup_provider_check;

ALTER TABLE public.storage_account_normal_deletion_objects
  DROP CONSTRAINT IF EXISTS storage_account_normal_deletion_objects_provider_check;
ALTER TABLE public.storage_account_normal_deletion_objects
  ADD CONSTRAINT storage_account_normal_deletion_objects_provider_check
  CHECK (provider IN ('supabase','r2','b2')) NOT VALID;
ALTER TABLE public.storage_account_normal_deletion_objects
  VALIDATE CONSTRAINT storage_account_normal_deletion_objects_provider_check;

ALTER TABLE public.storage_account_orphan_objects
  DROP CONSTRAINT IF EXISTS storage_account_orphan_objects_provider_check;
ALTER TABLE public.storage_account_orphan_objects
  ADD CONSTRAINT storage_account_orphan_objects_provider_check
  CHECK (provider IN ('supabase','r2','b2')) NOT VALID;
ALTER TABLE public.storage_account_orphan_objects
  VALIDATE CONSTRAINT storage_account_orphan_objects_provider_check;

ALTER TABLE public.files
  DROP CONSTRAINT IF EXISTS fk_files_storage_provider;
ALTER TABLE public.files
  ADD CONSTRAINT fk_files_storage_provider
  CHECK (storage_provider IN ('supabase','r2','b2')) NOT VALID;
ALTER TABLE public.files
  VALIDATE CONSTRAINT fk_files_storage_provider;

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
  IF p_provider NOT IN ('supabase','r2','b2') THEN
    RAISE EXCEPTION 'Unsupported storage provider';
  END IF;
  IF p_idempotency_key IS NULL OR btrim(p_idempotency_key) = '' THEN
    RAISE EXCEPTION 'Idempotency key required';
  END IF;
  IF p_storage_key IS NULL OR p_storage_key NOT LIKE p_owner_id::text || '/%'
     OR p_original_name IS NULL OR length(p_original_name) NOT BETWEEN 1 AND 255
     OR p_mime_type IS NULL OR length(p_mime_type) NOT BETWEEN 1 AND 255
     OR p_expires_at IS NULL OR p_expires_at <= now()
     OR p_expires_at > now() + interval '24 hours' THEN
    RAISE EXCEPTION 'Invalid upload metadata';
  END IF;
  IF p_expected_size <= 0 OR p_expected_size > 20 * 1024 * 1024 THEN
    RAISE EXCEPTION 'Invalid upload size';
  END IF;
  IF p_sha256 IS NOT NULL AND p_sha256 !~ '^[0-9a-fA-F]{64}$' THEN
    RAISE EXCEPTION 'Invalid SHA-256 checksum';
  END IF;

  SELECT * INTO account
  FROM public.storage_account_deletion
  WHERE user_id = p_owner_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Permanent account coordination missing'; END IF;
  IF account.state <> 'inactive' THEN RAISE EXCEPTION 'Account deletion blocks upload'; END IF;

  PERFORM 1 FROM public.storage_account_normal_deletion_objects
  WHERE account_deletion_user_id = p_owner_id ORDER BY outbox_id FOR UPDATE;
  PERFORM 1 FROM public.storage_account_orphan_objects
  WHERE account_deletion_user_id = p_owner_id ORDER BY orphan_id FOR UPDATE;

  INSERT INTO public.storage_object_lifecycle(
    provider, object_key, state, lease_owner, lease_generation, lease_token, lease_until
  )
  VALUES(p_provider, p_storage_key, 'idle', NULL, 0, NULL, NULL)
  ON CONFLICT (provider, object_key) DO NOTHING;

  SELECT * INTO lifecycle
  FROM public.storage_object_lifecycle
  WHERE provider = p_provider AND object_key = p_storage_key
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Object lifecycle row missing'; END IF;

  PERFORM 1 FROM public.storage_provider_operations
  WHERE provider = p_provider AND object_key = p_storage_key
    AND state IN ('pending','claimed','running','unknown','recovery_required')
  ORDER BY id FOR UPDATE;
  PERFORM 1 FROM public.storage_provider_operation_attempts
  WHERE provider = p_provider AND object_key = p_storage_key
    AND state IN ('started','running','unknown')
  ORDER BY id FOR UPDATE;
  PERFORM 1 FROM public.storage_quota_config WHERE id = 1 FOR UPDATE;

  SELECT * INTO quota
  FROM public.storage_quotas
  WHERE user_id = p_owner_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Quota row missing'; END IF;

  SELECT * INTO intent
  FROM public.storage_upload_intents
  WHERE owner_id = p_owner_id AND idempotency_key = p_idempotency_key
  FOR UPDATE;
  IF FOUND THEN
    IF intent.provider IS DISTINCT FROM p_provider
       OR intent.storage_key IS DISTINCT FROM p_storage_key
       OR intent.original_name IS DISTINCT FROM p_original_name
       OR intent.mime_type IS DISTINCT FROM p_mime_type
       OR intent.expected_size_bytes IS DISTINCT FROM p_expected_size
       OR intent.sha256 IS DISTINCT FROM p_sha256 THEN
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
  IF lifecycle.state <> 'idle' THEN RAISE EXCEPTION 'Object lifecycle occupied'; END IF;
  IF quota.grandfathered_over_quota
     OR quota.used_bytes + quota.reserved_bytes + p_expected_size > quota.quota_bytes THEN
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
  ON CONFLICT (owner_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL
  DO NOTHING
  RETURNING * INTO intent;
  IF NOT FOUND THEN
    SELECT * INTO intent FROM public.storage_upload_intents
    WHERE owner_id = p_owner_id AND idempotency_key = p_idempotency_key
    FOR UPDATE;
    IF intent.provider IS DISTINCT FROM p_provider
       OR intent.storage_key IS DISTINCT FROM p_storage_key
       OR intent.original_name IS DISTINCT FROM p_original_name
       OR intent.mime_type IS DISTINCT FROM p_mime_type
       OR intent.expected_size_bytes IS DISTINCT FROM p_expected_size
       OR intent.sha256 IS DISTINCT FROM p_sha256 THEN
      RAISE EXCEPTION 'Idempotency key metadata conflict';
    END IF;
    RETURN intent;
  END IF;

  UPDATE public.storage_quotas
  SET reserved_bytes = reserved_bytes + p_expected_size, updated_at = now()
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
  WHERE id = p_intent_id
  RETURNING * INTO intent;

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

CREATE TABLE IF NOT EXISTS public.storage_upload_sessions (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  idempotency_key TEXT NOT NULL CHECK (length(idempotency_key) BETWEEN 1 AND 128),
  provider TEXT NOT NULL CHECK (provider IN ('supabase','r2','b2')),
  object_key TEXT NOT NULL,
  original_name TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  file_category TEXT NOT NULL CHECK (file_category IN (
    'textbook','paper','thesis','source_archive',
    'lecture_notes','presentation','image','video'
  )),
  expected_size_bytes BIGINT NOT NULL CHECK (expected_size_bytes > 0 AND expected_size_bytes <= 524288000),
  expected_sha256 CHAR(64) CHECK (expected_sha256 IS NULL OR expected_sha256 ~ '^[0-9a-fA-F]{64}$'),
  reserved_bytes BIGINT NOT NULL CHECK (reserved_bytes = expected_size_bytes),
  provider_upload_id TEXT,
  file_id BIGINT REFERENCES public.files(id) ON DELETE SET NULL,
  state TEXT NOT NULL CHECK (state IN (
    'initiated','uploading','verifying','quarantined','finalized',
    'failed','cancelled','expired'
  )),
  expires_at TIMESTAMPTZ NOT NULL,
  lease_owner TEXT,
  lease_generation BIGINT NOT NULL DEFAULT 0 CHECK (lease_generation >= 0),
  lease_token UUID,
  lease_until TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at TIMESTAMPTZ,
  UNIQUE (user_id, idempotency_key),
  UNIQUE (provider, object_key),
  CHECK (
    (state IN ('initiated','uploading','verifying')
      AND lease_owner IS NOT NULL AND lease_generation > 0
      AND lease_token IS NOT NULL AND lease_until IS NOT NULL)
    OR state NOT IN ('initiated','uploading','verifying')
  )
);

CREATE INDEX IF NOT EXISTS ix_storage_upload_sessions_user_state
  ON public.storage_upload_sessions(user_id, state, expires_at);
CREATE INDEX IF NOT EXISTS ix_storage_upload_sessions_provider_key_state
  ON public.storage_upload_sessions(provider, object_key, state);

CREATE TABLE IF NOT EXISTS public.storage_scan_jobs (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  file_id BIGINT NOT NULL UNIQUE REFERENCES public.files(id) ON DELETE CASCADE,
  expected_sha256 CHAR(64) CHECK (expected_sha256 IS NULL OR expected_sha256 ~ '^[0-9a-fA-F]{64}$'),
  state TEXT NOT NULL DEFAULT 'pending'
    CHECK (state IN ('pending','scanning','clean','infected','checksum_mismatch','failed')),
  lease_owner TEXT,
  lease_generation BIGINT NOT NULL DEFAULT 0 CHECK (lease_generation >= 0),
  lease_token UUID,
  lease_until TIMESTAMPTZ,
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  next_attempt_at TIMESTAMPTZ,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS ix_storage_scan_jobs_pending
  ON public.storage_scan_jobs(state, next_attempt_at, created_at)
  WHERE state IN ('pending','failed');

CREATE OR REPLACE FUNCTION public.quarantine_external_provider_file()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NEW.storage_provider IN ('r2','b2') THEN
    NEW.status := 'quarantined';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS zz_quarantine_external_provider_file ON public.files;
CREATE TRIGGER zz_quarantine_external_provider_file
BEFORE INSERT ON public.files
FOR EACH ROW
EXECUTE FUNCTION public.quarantine_external_provider_file();

CREATE OR REPLACE FUNCTION public.enqueue_external_provider_scan()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NEW.storage_provider IN ('r2','b2') THEN
    INSERT INTO public.storage_scan_jobs(file_id, expected_sha256)
    VALUES (NEW.id, NEW.sha256)
    ON CONFLICT (file_id) DO NOTHING;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS zz_enqueue_external_provider_scan ON public.files;
CREATE TRIGGER zz_enqueue_external_provider_scan
AFTER INSERT ON public.files
FOR EACH ROW
EXECUTE FUNCTION public.enqueue_external_provider_scan();

UPDATE public.files
SET status = 'quarantined'
WHERE storage_provider IN ('r2','b2')
  AND deleted_at IS NULL
  AND status = 'ready'
  AND NOT EXISTS (
    SELECT 1 FROM public.storage_scan_jobs j
    WHERE j.file_id = files.id AND j.state = 'clean'
  );

INSERT INTO public.storage_scan_jobs(file_id, expected_sha256)
SELECT id, sha256
FROM public.files
WHERE storage_provider IN ('r2','b2')
  AND deleted_at IS NULL
  AND status = 'quarantined'
ON CONFLICT (file_id) DO NOTHING;

CREATE OR REPLACE FUNCTION public.sync_storage_quota_role()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  INSERT INTO public.storage_quotas (user_id, quota_bytes, used_bytes, reserved_bytes, grandfathered_over_quota)
  SELECT NEW.id, c.quota_bytes, 0, 0, false
  FROM public.storage_role_quota_config c
  WHERE c.role_name = NEW.role::text
  ON CONFLICT (user_id) DO UPDATE
  SET quota_bytes = EXCLUDED.quota_bytes,
      grandfathered_over_quota =
        public.storage_quotas.used_bytes + public.storage_quotas.reserved_bytes > EXCLUDED.quota_bytes,
      updated_at = now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS zz_storage_quota_role_sync ON public.users;
CREATE TRIGGER zz_storage_quota_role_sync
AFTER INSERT OR UPDATE OF role ON public.users
FOR EACH ROW
EXECUTE FUNCTION public.sync_storage_quota_role();

UPDATE public.storage_quotas q
SET quota_bytes = c.quota_bytes,
    grandfathered_over_quota = q.used_bytes + q.reserved_bytes > c.quota_bytes,
    updated_at = now()
FROM public.users u
JOIN public.storage_role_quota_config c ON c.role_name = u.role::text
WHERE q.user_id = u.id;

CREATE OR REPLACE FUNCTION public.reserve_storage_upload_session(
  p_session_id UUID,
  p_user_id UUID,
  p_idempotency_key TEXT,
  p_object_key TEXT,
  p_original_name TEXT,
  p_mime_type TEXT,
  p_file_category TEXT,
  p_expected_size BIGINT,
  p_expected_sha256 CHAR(64),
  p_provider TEXT,
  p_worker_id TEXT,
  p_expires_at TIMESTAMPTZ
)
RETURNS public.storage_upload_sessions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  account_state TEXT;
  lifecycle public.storage_object_lifecycle%ROWTYPE;
  quota public.storage_quotas%ROWTYPE;
  intent public.storage_upload_sessions%ROWTYPE;
  category_limit BIGINT;
  token UUID := gen_random_uuid();
  active_key TEXT := p_object_key;
BEGIN
  IF p_idempotency_key IS NULL OR length(btrim(p_idempotency_key)) NOT BETWEEN 1 AND 128 THEN
    RAISE EXCEPTION 'Invalid idempotency key';
  END IF;
  IF p_provider NOT IN ('supabase','r2','b2') THEN
    RAISE EXCEPTION 'Unsupported storage provider';
  END IF;
  IF p_worker_id IS NULL OR length(btrim(p_worker_id)) NOT BETWEEN 1 AND 128
     OR p_object_key IS NULL OR p_object_key NOT LIKE p_user_id::text || '/%'
     OR p_original_name IS NULL OR length(p_original_name) NOT BETWEEN 1 AND 255
     OR p_mime_type IS NULL OR length(p_mime_type) NOT BETWEEN 1 AND 255 THEN
    RAISE EXCEPTION 'Invalid upload metadata';
  END IF;
  IF p_expires_at <= now() OR p_expires_at > now() + interval '24 hours' THEN
    RAISE EXCEPTION 'Invalid upload expiration';
  END IF;

  SELECT max_bytes INTO category_limit
  FROM public.storage_file_categories
  WHERE category = p_file_category;
  IF category_limit IS NULL OR p_expected_size <= 0 OR p_expected_size > category_limit
     OR p_expected_size > 524288000 THEN
    RAISE EXCEPTION 'File size exceeds the configured category limit';
  END IF;

  SELECT state INTO account_state
  FROM public.storage_account_deletion
  WHERE user_id = p_user_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Storage account coordination missing'; END IF;
  IF account_state <> 'inactive' THEN RAISE EXCEPTION 'Account deletion blocks upload'; END IF;

  PERFORM 1 FROM public.storage_account_normal_deletion_objects
  WHERE account_deletion_user_id = p_user_id ORDER BY outbox_id FOR UPDATE;
  PERFORM 1 FROM public.storage_account_orphan_objects
  WHERE account_deletion_user_id = p_user_id ORDER BY orphan_id FOR UPDATE;

  SELECT * INTO intent
  FROM public.storage_upload_sessions
  WHERE user_id = p_user_id AND idempotency_key = p_idempotency_key;
  IF FOUND THEN
    IF intent.provider <> p_provider
       OR intent.original_name <> p_original_name
       OR intent.mime_type <> p_mime_type
       OR intent.file_category <> p_file_category
       OR intent.expected_size_bytes <> p_expected_size
       OR intent.expected_sha256 IS DISTINCT FROM p_expected_sha256 THEN
      RAISE EXCEPTION 'Idempotency key metadata conflict';
    END IF;
    active_key := intent.object_key;
  END IF;

  INSERT INTO public.storage_object_lifecycle(
    provider, object_key, state, lease_generation
  )
  VALUES (p_provider, active_key, 'idle', 0)
  ON CONFLICT (provider, object_key) DO NOTHING;

  SELECT * INTO lifecycle
  FROM public.storage_object_lifecycle
  WHERE provider = p_provider AND object_key = active_key
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Object lifecycle row is missing'; END IF;
  IF lifecycle.state <> 'idle'
     AND NOT (intent.id IS NOT NULL AND lifecycle.lease_owner = intent.lease_owner
              AND lifecycle.lease_generation = intent.lease_generation
              AND lifecycle.lease_token = intent.lease_token)
  THEN
    RAISE EXCEPTION 'Object lifecycle is occupied';
  END IF;

  PERFORM 1 FROM public.storage_provider_operations
  WHERE provider = p_provider AND object_key = active_key
    AND state IN ('pending','claimed','running','unknown','recovery_required')
  ORDER BY id FOR UPDATE;
  PERFORM 1 FROM public.storage_provider_operation_attempts
  WHERE provider = p_provider AND object_key = active_key
    AND state IN ('started','running','unknown')
  ORDER BY id FOR UPDATE;

  PERFORM 1 FROM public.storage_quota_config WHERE id = 1 FOR UPDATE;
  SELECT * INTO quota FROM public.storage_quotas WHERE user_id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Storage quota row missing'; END IF;

  SELECT * INTO intent
  FROM public.storage_upload_sessions
  WHERE user_id = p_user_id AND idempotency_key = p_idempotency_key
  FOR UPDATE;
  IF FOUND THEN
    IF intent.provider <> p_provider
       OR intent.original_name <> p_original_name
       OR intent.mime_type <> p_mime_type
       OR intent.file_category <> p_file_category
       OR intent.expected_size_bytes <> p_expected_size
       OR intent.expected_sha256 IS DISTINCT FROM p_expected_sha256 THEN
      RAISE EXCEPTION 'Idempotency key metadata conflict';
    END IF;
    RETURN intent;
  END IF;

  IF quota.grandfathered_over_quota
     OR quota.used_bytes + quota.reserved_bytes + p_expected_size > quota.quota_bytes THEN
    RAISE EXCEPTION 'Storage quota exceeded';
  END IF;
  IF lifecycle.state <> 'idle' THEN RAISE EXCEPTION 'Object lifecycle is occupied'; END IF;

  UPDATE public.storage_object_lifecycle
  SET state = 'active_upload',
      lease_owner = p_worker_id,
      lease_generation = lease_generation + 1,
      lease_token = token,
      lease_until = p_expires_at,
      updated_at = now()
  WHERE provider = p_provider AND object_key = active_key
  RETURNING * INTO lifecycle;

  INSERT INTO public.storage_upload_sessions(
    id, user_id, idempotency_key, provider, object_key, original_name,
    mime_type, file_category, expected_size_bytes, expected_sha256,
    reserved_bytes, state, expires_at, lease_owner, lease_generation,
    lease_token, lease_until
  )
  VALUES(
    p_session_id, p_user_id, p_idempotency_key, p_provider, active_key,
    p_original_name, p_mime_type, p_file_category, p_expected_size,
    p_expected_sha256, p_expected_size, 'initiated', p_expires_at,
    p_worker_id, lifecycle.lease_generation, lifecycle.lease_token,
    lifecycle.lease_until
  )
  ON CONFLICT (user_id, idempotency_key) DO NOTHING
  RETURNING * INTO intent;

  IF intent.id IS NULL THEN
    UPDATE public.storage_object_lifecycle
    SET state = 'idle', lease_owner = NULL, lease_token = NULL,
        lease_until = NULL, updated_at = now()
    WHERE provider = p_provider AND object_key = active_key
      AND lease_owner = p_worker_id
      AND lease_generation = lifecycle.lease_generation
      AND lease_token = lifecycle.lease_token;
    SELECT * INTO intent FROM public.storage_upload_sessions
    WHERE user_id = p_user_id AND idempotency_key = p_idempotency_key
    FOR UPDATE;
    IF intent.provider <> p_provider
       OR intent.original_name <> p_original_name
       OR intent.mime_type <> p_mime_type
       OR intent.file_category <> p_file_category
       OR intent.expected_size_bytes <> p_expected_size
       OR intent.expected_sha256 IS DISTINCT FROM p_expected_sha256 THEN
      RAISE EXCEPTION 'Idempotency key metadata conflict';
    END IF;
    RETURN intent;
  END IF;

  UPDATE public.storage_quotas
  SET reserved_bytes = reserved_bytes + p_expected_size,
      updated_at = now()
  WHERE user_id = p_user_id;
  RETURN intent;
END;
$$;

CREATE OR REPLACE FUNCTION public.record_storage_multipart_upload_id(
  p_session_id UUID,
  p_user_id UUID,
  p_worker_id TEXT,
  p_generation BIGINT,
  p_token UUID,
  p_provider_upload_id TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  intent public.storage_upload_sessions%ROWTYPE;
  lifecycle public.storage_object_lifecycle%ROWTYPE;
BEGIN
  SELECT * INTO intent FROM public.storage_upload_sessions WHERE id = p_session_id;
  IF NOT FOUND OR intent.user_id <> p_user_id THEN RETURN false; END IF;

  PERFORM 1 FROM public.storage_account_deletion WHERE user_id = p_user_id FOR UPDATE;
  PERFORM 1 FROM public.storage_account_normal_deletion_objects
  WHERE account_deletion_user_id = p_user_id ORDER BY outbox_id FOR UPDATE;
  PERFORM 1 FROM public.storage_account_orphan_objects
  WHERE account_deletion_user_id = p_user_id ORDER BY orphan_id FOR UPDATE;
  SELECT * INTO lifecycle FROM public.storage_object_lifecycle
  WHERE provider = intent.provider AND object_key = intent.object_key FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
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

  SELECT * INTO intent FROM public.storage_upload_sessions
  WHERE id = p_session_id FOR UPDATE;
  IF intent.state <> 'initiated'
     OR intent.lease_owner <> p_worker_id
     OR intent.lease_generation <> p_generation
     OR intent.lease_token <> p_token
     OR lifecycle.lease_owner <> p_worker_id
     OR lifecycle.lease_generation <> p_generation
     OR lifecycle.lease_token <> p_token
     OR intent.expires_at <= now() THEN
    RETURN false;
  END IF;

  UPDATE public.storage_upload_sessions
  SET provider_upload_id = p_provider_upload_id,
      state = 'uploading',
      updated_at = now()
  WHERE id = p_session_id;
  RETURN true;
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
  SELECT * INTO intent FROM public.storage_upload_sessions
  WHERE id = p_session_id AND user_id = p_user_id;
  IF NOT FOUND THEN RETURN NULL; END IF;

  PERFORM 1 FROM public.storage_account_deletion WHERE user_id = p_user_id FOR UPDATE;
  PERFORM 1 FROM public.storage_account_normal_deletion_objects
  WHERE account_deletion_user_id = p_user_id ORDER BY outbox_id FOR UPDATE;
  PERFORM 1 FROM public.storage_account_orphan_objects
  WHERE account_deletion_user_id = p_user_id ORDER BY orphan_id FOR UPDATE;
  SELECT * INTO lifecycle FROM public.storage_object_lifecycle
  WHERE provider = intent.provider AND object_key = intent.object_key FOR UPDATE;
  IF NOT FOUND THEN RETURN NULL; END IF;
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

  SELECT * INTO intent FROM public.storage_upload_sessions
  WHERE id = p_session_id AND user_id = p_user_id FOR UPDATE;
  IF intent.state <> 'uploading' OR intent.provider_upload_id IS NULL
     OR intent.expires_at <= now() OR lifecycle.state <> 'active_upload'
     OR intent.lease_until <= now() THEN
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

CREATE OR REPLACE FUNCTION public.finalize_storage_upload_session(
  p_session_id UUID,
  p_user_id UUID,
  p_worker_id TEXT,
  p_generation BIGINT,
  p_token UUID,
  p_verified_size BIGINT
)
RETURNS public.files
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  intent public.storage_upload_sessions%ROWTYPE;
  lifecycle public.storage_object_lifecycle%ROWTYPE;
  quota public.storage_quotas%ROWTYPE;
  stored_file public.files%ROWTYPE;
BEGIN
  SELECT * INTO intent FROM public.storage_upload_sessions
  WHERE id = p_session_id AND user_id = p_user_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Upload session not found'; END IF;

  PERFORM 1 FROM public.storage_account_deletion WHERE user_id = p_user_id FOR UPDATE;
  PERFORM 1 FROM public.storage_account_normal_deletion_objects
  WHERE account_deletion_user_id = p_user_id ORDER BY outbox_id FOR UPDATE;
  PERFORM 1 FROM public.storage_account_orphan_objects
  WHERE account_deletion_user_id = p_user_id ORDER BY orphan_id FOR UPDATE;
  SELECT * INTO lifecycle FROM public.storage_object_lifecycle
  WHERE provider = intent.provider AND object_key = intent.object_key FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Object lifecycle row is missing'; END IF;
  PERFORM 1 FROM public.storage_provider_operations
  WHERE provider = intent.provider AND object_key = intent.object_key
    AND state IN ('pending','claimed','running','unknown','recovery_required')
  ORDER BY id FOR UPDATE;
  PERFORM 1 FROM public.storage_provider_operation_attempts
  WHERE provider = intent.provider AND object_key = intent.object_key
    AND state IN ('started','running','unknown')
  ORDER BY id FOR UPDATE;
  PERFORM 1 FROM public.storage_quota_config WHERE id = 1 FOR UPDATE;
  SELECT * INTO quota FROM public.storage_quotas WHERE user_id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Storage quota row missing'; END IF;

  SELECT * INTO intent FROM public.storage_upload_sessions
  WHERE id = p_session_id AND user_id = p_user_id FOR UPDATE;
  IF intent.state IN ('quarantined','finalized') AND intent.file_id IS NOT NULL THEN
    SELECT * INTO stored_file FROM public.files WHERE id = intent.file_id;
    RETURN stored_file;
  END IF;
  IF intent.state <> 'verifying'
     OR intent.lease_owner <> p_worker_id
     OR intent.lease_generation <> p_generation
     OR intent.lease_token <> p_token
     OR intent.lease_until <= now()
     OR lifecycle.lease_owner <> p_worker_id
     OR lifecycle.lease_generation <> p_generation
     OR lifecycle.lease_token <> p_token THEN
    RAISE EXCEPTION 'Upload completion lease is stale';
  END IF;
  IF p_verified_size <> intent.expected_size_bytes THEN
    RAISE EXCEPTION 'Provider object size does not match the reservation';
  END IF;
  IF quota.reserved_bytes < intent.reserved_bytes THEN
    RAISE EXCEPTION 'Storage reservation accounting is inconsistent';
  END IF;

  INSERT INTO public.files(
    owner_id, original_name, storage_key, mime_type, size_bytes, sha256,
    status, storage_provider, provider_object_id, file_category
  )
  VALUES(
    p_user_id, intent.original_name, intent.object_key, intent.mime_type,
    p_verified_size, NULL, 'quarantined', intent.provider,
    intent.object_key, intent.file_category
  )
  ON CONFLICT (storage_key) DO NOTHING
  RETURNING * INTO stored_file;

  IF stored_file.id IS NULL THEN
    SELECT * INTO stored_file FROM public.files
    WHERE storage_key = intent.object_key FOR UPDATE;
    IF stored_file.owner_id <> p_user_id
       OR stored_file.storage_provider <> intent.provider
       OR stored_file.size_bytes <> p_verified_size
       OR stored_file.file_category <> intent.file_category THEN
      RAISE EXCEPTION 'Existing file metadata conflicts with the upload session';
    END IF;
  END IF;

  UPDATE public.storage_quotas
  SET reserved_bytes = reserved_bytes - intent.reserved_bytes,
      used_bytes = used_bytes + p_verified_size,
      grandfathered_over_quota =
        used_bytes + p_verified_size > quota_bytes,
      updated_at = now()
  WHERE user_id = p_user_id;

  INSERT INTO public.storage_usage_movements(source_type, source_id, owner_id, delta_bytes)
  VALUES('upload', intent.id::text, p_user_id, p_verified_size)
  ON CONFLICT (source_type, source_id) DO NOTHING;

  INSERT INTO public.storage_scan_jobs(file_id, expected_sha256)
  VALUES(stored_file.id, intent.expected_sha256)
  ON CONFLICT (file_id) DO NOTHING;

  UPDATE public.storage_upload_sessions
  SET state = 'quarantined', file_id = stored_file.id, completed_at = now(),
      lease_owner = NULL, lease_token = NULL, lease_until = NULL, updated_at = now()
  WHERE id = p_session_id;

  UPDATE public.storage_object_lifecycle
  SET state = 'idle', lease_owner = NULL, lease_token = NULL,
      lease_until = NULL, updated_at = now()
  WHERE provider = intent.provider AND object_key = intent.object_key;

  RETURN stored_file;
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
  IF p_provider NOT IN ('supabase','r2','b2') THEN
    RAISE EXCEPTION 'Unsupported provider';
  END IF;

  SELECT * INTO account
  FROM public.storage_account_deletion
  WHERE user_id = p_owner_id
  FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Permanent account coordination missing'; END IF;

  SELECT * INTO receipt
  FROM public.storage_reconciliation_receipts
  WHERE id = p_receipt_id
  FOR UPDATE;
  IF FOUND THEN
    IF receipt.owner_id IS DISTINCT FROM p_owner_id
       OR receipt.request_hash IS DISTINCT FROM p_request_hash
       OR receipt.provider IS DISTINCT FROM p_provider THEN
      RAISE EXCEPTION 'Receipt owner/request/provider mismatch';
    END IF;
    IF receipt.state IN ('completed','manual_required') THEN RETURN receipt; END IF;
    IF receipt.state = 'started' THEN RAISE EXCEPTION 'Reconciliation replay active'; END IF;
  ELSE
    INSERT INTO public.storage_reconciliation_receipts(
      id, owner_id, provider, object_key, request_hash,
      provider_listing_complete, state, started_at
    )
    VALUES(
      p_receipt_id, p_owner_id, p_provider, NULL, p_request_hash,
      p_provider_inventory_complete, 'started', now()
    )
    RETURNING * INTO receipt;
  END IF;

  PERFORM 1 FROM public.storage_account_normal_deletion_objects
  WHERE account_deletion_user_id = p_owner_id ORDER BY outbox_id FOR UPDATE;
  PERFORM 1 FROM public.storage_account_orphan_objects
  WHERE account_deletion_user_id = p_owner_id ORDER BY orphan_id FOR UPDATE;
  PERFORM 1 FROM public.storage_object_lifecycle
  WHERE provider = p_provider
    AND object_key = ANY(COALESCE(p_object_keys, ARRAY[]::TEXT[]))
  ORDER BY provider, object_key FOR UPDATE;
  PERFORM 1 FROM public.storage_provider_operations
  WHERE provider = p_provider
    AND object_key = ANY(COALESCE(p_object_keys, ARRAY[]::TEXT[]))
  ORDER BY id FOR UPDATE;
  PERFORM 1 FROM public.storage_provider_operation_attempts
  WHERE provider = p_provider
    AND object_key = ANY(COALESCE(p_object_keys, ARRAY[]::TEXT[]))
  ORDER BY id FOR UPDATE;
  SELECT * INTO quota FROM public.storage_quotas
  WHERE user_id = p_owner_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Quota row missing'; END IF;
  PERFORM 1 FROM public.storage_upload_intents
  WHERE owner_id = p_owner_id ORDER BY id FOR UPDATE;
  PERFORM 1 FROM public.files
  WHERE owner_id = p_owner_id ORDER BY id FOR UPDATE;
  PERFORM 1 FROM public.storage_usage_movements
  WHERE owner_id = p_owner_id ORDER BY id FOR UPDATE;
  PERFORM 1 FROM public.storage_deletion_outbox
  WHERE owner_id = p_owner_id ORDER BY id FOR UPDATE;
  PERFORM 1 FROM public.storage_orphan_cleanup
  WHERE provider = p_provider
    AND object_key = ANY(COALESCE(p_object_keys, ARRAY[]::TEXT[]))
  ORDER BY id FOR UPDATE;
  PERFORM 1 FROM public.storage_quota_config WHERE id = 1 FOR UPDATE;

  IF NOT p_provider_inventory_complete THEN
    UPDATE public.storage_reconciliation_receipts
    SET provider_listing_complete = false, state = 'manual_required',
        reason = 'Provider inventory incomplete', completed_at = now()
    WHERE id = p_receipt_id AND state = 'started'
    RETURNING * INTO receipt;
    RETURN receipt;
  END IF;
  IF jsonb_typeof(p_inventory) <> 'array' THEN
    UPDATE public.storage_reconciliation_receipts
    SET provider_listing_complete = false, state = 'manual_required',
        reason = 'Invalid provider inventory', completed_at = now()
    WHERE id = p_receipt_id AND state = 'started'
    RETURNING * INTO receipt;
    RETURN receipt;
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_array_elements(p_inventory) e
    WHERE e->>'provider' IS DISTINCT FROM p_provider
       OR e->>'object_key' IS NULL
       OR NOT ((e->>'object_key') = ANY(COALESCE(p_object_keys, ARRAY[]::TEXT[])))
       OR (e->>'size_bytes') IS NULL
       OR NOT ((e->>'size_bytes') ~ '^[0-9]+$')
       OR (e->>'size_bytes')::BIGINT <= 0
  ) THEN
    UPDATE public.storage_reconciliation_receipts
    SET provider_listing_complete = false, state = 'manual_required',
        reason = 'Invalid provider inventory entry', completed_at = now()
    WHERE id = p_receipt_id AND state = 'started'
    RETURNING * INTO receipt;
    RETURN receipt;
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.files f
    WHERE f.owner_id = p_owner_id AND f.deleted_at IS NULL
      AND f.storage_provider = p_provider
      AND NOT EXISTS (
        SELECT 1 FROM jsonb_array_elements(p_inventory) e
        WHERE e->>'provider' = p_provider
          AND e->>'object_key' = COALESCE(f.provider_object_id, f.storage_key)
          AND (e->>'size_bytes')::BIGINT = f.size_bytes
      )
  ) THEN
    UPDATE public.storage_reconciliation_receipts
    SET provider_listing_complete = false, state = 'manual_required',
        reason = 'Provider inventory missing or mismatching live file', completed_at = now()
    WHERE id = p_receipt_id AND state = 'started'
    RETURNING * INTO receipt;
    RETURN receipt;
  END IF;

  SELECT COALESCE(SUM((e->>'size_bytes')::BIGINT), 0)::BIGINT
  INTO calculated
  FROM jsonb_array_elements(p_inventory) e
  WHERE EXISTS (
    SELECT 1 FROM public.files f
    WHERE f.owner_id = p_owner_id AND f.deleted_at IS NULL
      AND f.storage_provider = p_provider
      AND COALESCE(f.provider_object_id, f.storage_key) = e->>'object_key'
  );
  previous := quota.used_bytes;
  INSERT INTO public.storage_usage_movements(source_type, source_id, owner_id, delta_bytes)
  VALUES('reconciliation', p_receipt_id::text, p_owner_id, calculated - previous)
  ON CONFLICT(source_type, source_id) DO NOTHING;
  UPDATE public.storage_quotas
  SET used_bytes = calculated,
      grandfathered_over_quota = calculated + reserved_bytes > quota_bytes,
      updated_at = now()
  WHERE user_id = p_owner_id;
  UPDATE public.storage_reconciliation_receipts
  SET previous_used_bytes = previous,
      calculated_used_bytes = calculated,
      active_reserved_bytes = quota.reserved_bytes,
      provider_listing_complete = true,
      state = 'completed',
      completed_at = now()
  WHERE id = p_receipt_id AND state = 'started'
  RETURNING * INTO receipt;
  RETURN receipt;
END;
$$;

CREATE OR REPLACE FUNCTION public.claim_storage_scan_job(
  p_worker_id TEXT,
  p_lease_seconds INTEGER
)
RETURNS TABLE (
  job_id BIGINT,
  file_id BIGINT,
  provider TEXT,
  object_key TEXT,
  expected_sha256 CHAR(64),
  expected_size_bytes BIGINT,
  lease_generation BIGINT,
  lease_token UUID
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  selected_id BIGINT;
  token UUID := gen_random_uuid();
  selected_user_id UUID;
  account_state TEXT;
BEGIN
  IF p_worker_id IS NULL OR length(btrim(p_worker_id)) NOT BETWEEN 1 AND 128
     OR p_lease_seconds NOT BETWEEN 30 AND 3600 THEN
    RAISE EXCEPTION 'Invalid scan lease parameters';
  END IF;
  SELECT f.owner_id INTO selected_user_id
  FROM public.storage_scan_jobs j
  JOIN public.files f ON f.id = j.file_id
  JOIN public.storage_account_deletion d ON d.user_id = f.owner_id
  WHERE f.status = 'quarantined'
    AND d.state = 'inactive'
    AND (
      (j.state = 'pending' AND (j.next_attempt_at IS NULL OR j.next_attempt_at <= now()))
      OR (j.state = 'failed' AND j.attempt_count < 10
          AND (j.next_attempt_at IS NULL OR j.next_attempt_at <= now()))
      OR (j.state = 'scanning' AND j.attempt_count < 10 AND j.lease_until <= now())
    )
  ORDER BY j.created_at, j.id
  LIMIT 1;
  IF NOT FOUND THEN RETURN; END IF;
  SELECT d.state INTO account_state
  FROM public.storage_account_deletion d
  WHERE d.user_id = selected_user_id
  FOR UPDATE;
  IF NOT FOUND OR account_state <> 'inactive' THEN RETURN; END IF;

  SELECT j.id INTO selected_id
  FROM public.storage_scan_jobs j
  JOIN public.files f ON f.id = j.file_id
  WHERE f.owner_id = selected_user_id
    AND f.status = 'quarantined'
    AND (
      (j.state = 'pending' AND (j.next_attempt_at IS NULL OR j.next_attempt_at <= now()))
      OR (j.state = 'failed' AND j.attempt_count < 10
          AND (j.next_attempt_at IS NULL OR j.next_attempt_at <= now()))
      OR (j.state = 'scanning' AND j.attempt_count < 10 AND j.lease_until <= now())
    )
  ORDER BY j.created_at, j.id
  LIMIT 1
  FOR UPDATE OF j SKIP LOCKED;
  IF selected_id IS NULL THEN RETURN; END IF;

  RETURN QUERY
  WITH claimed AS (
    UPDATE public.storage_scan_jobs j
    SET state = 'scanning',
        lease_owner = p_worker_id,
        lease_generation = j.lease_generation + 1,
        lease_token = token,
        lease_until = now() + make_interval(secs => p_lease_seconds),
        attempt_count = j.attempt_count + 1,
        next_attempt_at = NULL,
        updated_at = now()
    WHERE j.id = selected_id
    RETURNING j.id, j.file_id, j.expected_sha256, j.lease_generation, j.lease_token
  )
  SELECT claimed.id, f.id, f.storage_provider,
         COALESCE(f.provider_object_id, f.storage_key),
         claimed.expected_sha256, f.size_bytes,
         claimed.lease_generation, claimed.lease_token
  FROM claimed
  JOIN public.files f ON f.id = claimed.file_id
  WHERE f.status = 'quarantined';
END;
$$;

CREATE OR REPLACE FUNCTION public.complete_storage_file_scan(
  p_job_id BIGINT,
  p_lease_generation BIGINT,
  p_lease_token UUID,
  p_result TEXT,
  p_sha256 CHAR(64),
  p_error TEXT DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  job public.storage_scan_jobs%ROWTYPE;
  resolved_result TEXT := p_result;
  scan_user_id UUID;
  account_state TEXT;
BEGIN
  SELECT f.owner_id INTO scan_user_id
  FROM public.storage_scan_jobs j
  JOIN public.files f ON f.id = j.file_id
  WHERE j.id = p_job_id;
  IF NOT FOUND THEN RETURN false; END IF;
  SELECT d.state INTO account_state
  FROM public.storage_account_deletion d
  WHERE d.user_id = scan_user_id
  FOR UPDATE;
  IF NOT FOUND OR account_state <> 'inactive' THEN RETURN false; END IF;
  SELECT * INTO job FROM public.storage_scan_jobs WHERE id = p_job_id FOR UPDATE;
  IF NOT FOUND OR job.state <> 'scanning'
     OR job.lease_generation <> p_lease_generation
     OR job.lease_token <> p_lease_token
     OR job.lease_until <= now() THEN
    RETURN false;
  END IF;
  IF p_result NOT IN ('clean','infected','checksum_mismatch','failed') THEN
    RAISE EXCEPTION 'Invalid scan result';
  END IF;
  IF p_result = 'clean' AND (p_sha256 IS NULL OR p_sha256 !~ '^[0-9a-fA-F]{64}$') THEN
    RAISE EXCEPTION 'A valid computed SHA-256 is required for a clean scan';
  END IF;
  IF p_result = 'clean' AND job.expected_sha256 IS NOT NULL
     AND lower(job.expected_sha256::text) <> lower(p_sha256::text) THEN
    resolved_result := 'checksum_mismatch';
  END IF;

  UPDATE public.storage_scan_jobs
  SET state = resolved_result,
      lease_owner = NULL,
      lease_token = NULL,
      lease_until = NULL,
      last_error = left(p_error, 1000),
      next_attempt_at = CASE
        WHEN resolved_result = 'failed' AND attempt_count < 10
          THEN now() + make_interval(mins => LEAST(attempt_count * 2, 60))
        ELSE NULL
      END,
      updated_at = now(),
      completed_at = CASE WHEN resolved_result = 'failed' THEN NULL ELSE now() END
  WHERE id = p_job_id;

  IF resolved_result = 'clean' THEN
    UPDATE public.files f
    SET status = 'ready', sha256 = p_sha256, verified_at = now()
    WHERE f.id = job.file_id AND f.status = 'quarantined';
    IF NOT FOUND THEN RAISE EXCEPTION 'Quarantined file is missing'; END IF;
  END IF;
  RETURN true;
END;
$$;

ALTER TABLE public.storage_role_quota_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.storage_file_categories ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.storage_upload_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.storage_scan_jobs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.storage_role_quota_config,
  public.storage_file_categories, public.storage_upload_sessions,
  public.storage_scan_jobs FROM PUBLIC, anon, authenticated, service_role;

REVOKE ALL ON FUNCTION public.storage_category_max_bytes(TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.reserve_storage_upload_session(
  UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, BIGINT, CHAR(64), TEXT, TEXT, TIMESTAMPTZ
) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.record_storage_multipart_upload_id(
  UUID, UUID, TEXT, BIGINT, UUID, TEXT
) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.claim_storage_upload_completion(UUID, UUID, TEXT, INTEGER)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.finalize_storage_upload_session(UUID, UUID, TEXT, BIGINT, UUID, BIGINT)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.complete_storage_file_scan(BIGINT, BIGINT, UUID, TEXT, CHAR(64), TEXT)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.claim_storage_scan_job(TEXT, INTEGER)
  FROM PUBLIC, anon, authenticated;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.reserve_storage_upload_session(UUID, UUID, TEXT, TEXT, TEXT, TEXT, TEXT, BIGINT, CHAR(64), TEXT, TEXT, TIMESTAMPTZ) TO service_role';
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.record_storage_multipart_upload_id(UUID, UUID, TEXT, BIGINT, UUID, TEXT) TO service_role';
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.claim_storage_upload_completion(UUID, UUID, TEXT, INTEGER) TO service_role';
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.finalize_storage_upload_session(UUID, UUID, TEXT, BIGINT, UUID, BIGINT) TO service_role';
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.complete_storage_file_scan(BIGINT, BIGINT, UUID, TEXT, CHAR(64), TEXT) TO service_role';
    EXECUTE 'GRANT EXECUTE ON FUNCTION public.claim_storage_scan_job(TEXT, INTEGER) TO service_role';
  END IF;
END;
$$;

COMMIT;
