BEGIN;

DROP FUNCTION IF EXISTS public.reserve_storage_upload(UUID,UUID,TEXT,TEXT,TEXT,TEXT,BIGINT,CHAR(64),TIMESTAMPTZ,TEXT);
DROP FUNCTION IF EXISTS public.finalize_storage_upload(UUID,BIGINT,CHAR(64),TEXT,TEXT);
DROP FUNCTION IF EXISTS public.reconcile_storage_usage(UUID,UUID,CHAR(64),TEXT,TEXT[],JSONB,BOOLEAN);
DROP FUNCTION IF EXISTS public.complete_storage_account_deletion(UUID,TEXT,BIGINT,UUID);
DROP FUNCTION IF EXISTS public.cancel_storage_upload(UUID);
DROP FUNCTION IF EXISTS public.terminalize_storage_upload(UUID,TEXT);
DROP FUNCTION IF EXISTS public.finalize_storage_file_deletion(BIGINT,UUID,UUID,TEXT,BIGINT,UUID);
DROP FUNCTION IF EXISTS public.request_storage_file_deletion(BIGINT,UUID);
DROP FUNCTION IF EXISTS public.start_storage_account_deletion(UUID,TEXT,INTEGER);

CREATE TABLE IF NOT EXISTS public.storage_upload_intents (
  id UUID PRIMARY KEY,
  idempotency_key TEXT,
  owner_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  storage_key TEXT NOT NULL UNIQUE,
  original_name TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  expected_size_bytes BIGINT NOT NULL CHECK (expected_size_bytes > 0 AND expected_size_bytes <= 20 * 1024 * 1024),
  reserved_bytes BIGINT NOT NULL CHECK (reserved_bytes >= expected_size_bytes AND reserved_bytes <= 20 * 1024 * 1024),
  status TEXT NOT NULL CHECK (status IN ('pending','verifying','cancelled','failed','expired','finalized')),
  expires_at TIMESTAMPTZ NOT NULL,
  file_id BIGINT REFERENCES public.files(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  finalized_at TIMESTAMPTZ,
  staging_cleanup_at TIMESTAMPTZ,
  cleanup_queued_at TIMESTAMPTZ
);

ALTER TABLE public.storage_upload_intents
  ADD COLUMN IF NOT EXISTS idempotency_key TEXT,
  ADD COLUMN IF NOT EXISTS provider TEXT NOT NULL DEFAULT 'supabase',
  ADD COLUMN IF NOT EXISTS verified_size_bytes BIGINT,
  ADD COLUMN IF NOT EXISTS sha256 CHAR(64),
  ADD COLUMN IF NOT EXISTS reservation_released BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS lifecycle_generation BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS lifecycle_token UUID,
  ADD COLUMN IF NOT EXISTS lease_owner TEXT,
  ADD COLUMN IF NOT EXISTS lease_until TIMESTAMPTZ;

CREATE UNIQUE INDEX IF NOT EXISTS ux_storage_upload_intent_owner_idempotency
  ON public.storage_upload_intents(owner_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.storage_cleanup_queue (
  storage_key TEXT PRIMARY KEY,
  file_id BIGINT,
  intent_id UUID,
  provider TEXT NOT NULL DEFAULT 'supabase',
  provider_operation_id UUID,
  provider_attempt_id UUID,
  queued_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_attempt_at TIMESTAMPTZ,
  claimed_until TIMESTAMPTZ,
  claim_token UUID,
  completed_at TIMESTAMPTZ,
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  CHECK (
    (file_id IS NULL OR intent_id IS NULL)
  )
);

ALTER TABLE public.storage_cleanup_queue
  ADD COLUMN IF NOT EXISTS provider TEXT NOT NULL DEFAULT 'supabase',
  ADD COLUMN IF NOT EXISTS provider_operation_id UUID,
  ADD COLUMN IF NOT EXISTS provider_attempt_id UUID;

CREATE TABLE IF NOT EXISTS public.storage_quota_config (
  id SMALLINT PRIMARY KEY CHECK (id = 1),
  default_quota_bytes BIGINT NOT NULL CHECK (default_quota_bytes >= 0),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
INSERT INTO public.storage_quota_config (id, default_quota_bytes)
VALUES (1, 20 * 1024 * 1024)
ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.storage_quotas (
  user_id UUID PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
  quota_bytes BIGINT NOT NULL CHECK (quota_bytes >= 0),
  used_bytes BIGINT NOT NULL DEFAULT 0 CHECK (used_bytes >= 0),
  reserved_bytes BIGINT NOT NULL DEFAULT 0 CHECK (reserved_bytes >= 0),
  grandfathered_over_quota BOOLEAN NOT NULL DEFAULT false,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.storage_account_deletion (
  user_id UUID PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
  state TEXT NOT NULL CHECK (state IN ('inactive','starting','waiting','cleanup','completed','failed')),
  lease_owner TEXT,
  lease_generation BIGINT NOT NULL DEFAULT 0 CHECK (lease_generation >= 0),
  lease_token UUID,
  lease_until TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at TIMESTAMPTZ,
  failed_at TIMESTAMPTZ,
  terminal_reason TEXT,
  CHECK (
    (state IN ('starting','waiting','cleanup')
      AND lease_owner IS NOT NULL
      AND lease_generation > 0
      AND lease_token IS NOT NULL
      AND lease_until IS NOT NULL)
    OR
    (state NOT IN ('starting','waiting','cleanup')
      AND lease_owner IS NULL
      AND lease_token IS NULL
      AND lease_until IS NULL)
  )
);

CREATE TABLE IF NOT EXISTS public.storage_object_lifecycle (
  provider TEXT NOT NULL CHECK (provider IN ('supabase','r2')),
  object_key TEXT NOT NULL,
  state TEXT NOT NULL CHECK (
    state IN ('idle','active_upload','normal_deletion','orphan_deletion','account_deletion','reconciliation_required')
  ),
  lease_owner TEXT,
  lease_generation BIGINT NOT NULL DEFAULT 0 CHECK (lease_generation >= 0),
  lease_token UUID,
  lease_until TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (provider, object_key),
  CHECK (
    (state = 'idle' AND lease_owner IS NULL AND lease_token IS NULL AND lease_until IS NULL)
    OR
    (state <> 'idle' AND lease_owner IS NOT NULL AND lease_generation > 0
      AND lease_token IS NOT NULL AND lease_until IS NOT NULL)
  )
);

CREATE TABLE IF NOT EXISTS public.storage_provider_operations (
  id UUID PRIMARY KEY,
  session_id UUID,
  outbox_kind TEXT CHECK (outbox_kind IN ('none','deletion','orphan')),
  outbox_id BIGINT,
  provider TEXT NOT NULL CHECK (provider IN ('supabase','r2')),
  object_key TEXT NOT NULL,
  operation TEXT NOT NULL CHECK (operation IN ('upload','verify','delete','abort')),
  state TEXT NOT NULL CHECK (
    state IN (
      'pending','claimed','running','confirmed_success','confirmed_failure',
      'stopped','superseded','unknown','recovery_required'
    )
  ),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  terminal_at TIMESTAMPTZ,
  CHECK (
    (outbox_kind = 'none' AND session_id IS NOT NULL AND outbox_id IS NULL)
    OR
    (outbox_kind = 'deletion' AND session_id IS NULL AND outbox_id IS NOT NULL)
    OR
    (outbox_kind = 'orphan' AND session_id IS NULL AND outbox_id IS NOT NULL)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_storage_active_provider_operation
  ON public.storage_provider_operations(provider, object_key)
  WHERE state IN ('pending','claimed','running','unknown','recovery_required');

CREATE TABLE IF NOT EXISTS public.storage_provider_operation_attempts (
  id UUID PRIMARY KEY,
  operation_id UUID NOT NULL REFERENCES public.storage_provider_operations(id) ON DELETE RESTRICT,
  attempt_number INTEGER NOT NULL CHECK (attempt_number > 0),
  provider TEXT NOT NULL CHECK (provider IN ('supabase','r2')),
  object_key TEXT NOT NULL,
  operation TEXT NOT NULL CHECK (operation IN ('upload','verify','delete','abort')),
  state TEXT NOT NULL CHECK (
    state IN ('started','running','confirmed_success','confirmed_failure','stopped','unknown','superseded')
  ),
  lifecycle_generation BIGINT NOT NULL CHECK (lifecycle_generation > 0),
  lifecycle_token UUID NOT NULL,
  lease_owner TEXT NOT NULL,
  lease_until TIMESTAMPTZ,
  heartbeat_at TIMESTAMPTZ,
  provider_request_id TEXT,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  terminal_at TIMESTAMPTZ,
  result_verified_at TIMESTAMPTZ,
  last_error TEXT,
  UNIQUE (operation_id, attempt_number),
  CHECK (
    (state IN ('started','running','unknown') AND terminal_at IS NULL AND lease_until IS NOT NULL)
    OR
    (state IN ('confirmed_success','confirmed_failure','stopped','superseded') AND terminal_at IS NOT NULL)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_storage_active_provider_attempt
  ON public.storage_provider_operation_attempts(operation_id)
  WHERE state IN ('started','running','unknown');

CREATE TABLE IF NOT EXISTS public.storage_usage_movements (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  source_type TEXT NOT NULL CHECK (
    source_type IN ('upload','deletion','reconciliation','account_cleanup')
  ),
  source_id TEXT NOT NULL,
  owner_id UUID,
  delta_bytes BIGINT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (source_type, source_id)
);

CREATE TABLE IF NOT EXISTS public.storage_reconciliation_receipts (
  id UUID PRIMARY KEY,
  owner_id UUID,
  provider TEXT,
  object_key TEXT,
  request_hash CHAR(64) NOT NULL,
  provider_listing_complete BOOLEAN,
  previous_used_bytes BIGINT CHECK (previous_used_bytes >= 0),
  calculated_used_bytes BIGINT CHECK (calculated_used_bytes >= 0),
  active_reserved_bytes BIGINT CHECK (active_reserved_bytes >= 0),
  state TEXT NOT NULL CHECK (
    state IN ('started','completed','inconsistent','failed','manual_required')
  ),
  reason TEXT,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at TIMESTAMPTZ
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_storage_reconciliation_active
  ON public.storage_reconciliation_receipts(owner_id)
  WHERE state = 'started';

CREATE TABLE IF NOT EXISTS public.storage_deletion_outbox (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  file_id BIGINT,
  owner_id UUID,
  provider TEXT NOT NULL CHECK (provider IN ('supabase','r2')),
  object_key TEXT NOT NULL,
  size_bytes BIGINT NOT NULL CHECK (size_bytes > 0),
  provider_operation_id UUID,
  provider_attempt_id UUID,
  state TEXT NOT NULL DEFAULT 'pending'
    CHECK (state IN ('pending','deleting','retry_wait','completed','failed','superseded')),
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  max_attempt_count INTEGER NOT NULL DEFAULT 10 CHECK (max_attempt_count BETWEEN 1 AND 20),
  lease_owner TEXT,
  lease_generation BIGINT NOT NULL DEFAULT 0 CHECK (lease_generation >= 0),
  lease_token UUID,
  lease_until TIMESTAMPTZ,
  next_attempt_at TIMESTAMPTZ,
  last_error TEXT,
  terminal_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at TIMESTAMPTZ,
  failed_at TIMESTAMPTZ,
  UNIQUE (provider, object_key),
  UNIQUE (id, provider, object_key)
);

CREATE TABLE IF NOT EXISTS public.storage_orphan_cleanup (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  provider TEXT NOT NULL CHECK (provider IN ('supabase','r2')),
  object_key TEXT NOT NULL,
  provider_operation_id UUID,
  provider_attempt_id UUID,
  state TEXT NOT NULL DEFAULT 'pending'
    CHECK (state IN ('pending','deleting','retry_wait','completed','failed','superseded')),
  attempt_count INTEGER NOT NULL DEFAULT 0 CHECK (attempt_count >= 0),
  max_attempt_count INTEGER NOT NULL DEFAULT 10 CHECK (max_attempt_count BETWEEN 1 AND 20),
  lease_owner TEXT,
  lease_generation BIGINT NOT NULL DEFAULT 0 CHECK (lease_generation >= 0),
  lease_token UUID,
  lease_until TIMESTAMPTZ,
  next_attempt_at TIMESTAMPTZ,
  last_error TEXT,
  terminal_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at TIMESTAMPTZ,
  failed_at TIMESTAMPTZ,
  UNIQUE (provider, object_key),
  UNIQUE (id, provider, object_key)
);

DO $migration$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname='fk_deletion_operation' AND conrelid='public.storage_deletion_outbox'::regclass
  ) THEN
    ALTER TABLE public.storage_deletion_outbox
      ADD CONSTRAINT fk_deletion_operation
      FOREIGN KEY (provider_operation_id)
      REFERENCES public.storage_provider_operations(id)
      ON DELETE RESTRICT;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname='fk_deletion_attempt' AND conrelid='public.storage_deletion_outbox'::regclass
  ) THEN
    ALTER TABLE public.storage_deletion_outbox
      ADD CONSTRAINT fk_deletion_attempt
      FOREIGN KEY (provider_attempt_id)
      REFERENCES public.storage_provider_operation_attempts(id)
      ON DELETE RESTRICT;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname='fk_orphan_operation' AND conrelid='public.storage_orphan_cleanup'::regclass
  ) THEN
    ALTER TABLE public.storage_orphan_cleanup
      ADD CONSTRAINT fk_orphan_operation
      FOREIGN KEY (provider_operation_id)
      REFERENCES public.storage_provider_operations(id)
      ON DELETE RESTRICT;
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname='fk_orphan_attempt' AND conrelid='public.storage_orphan_cleanup'::regclass
  ) THEN
    ALTER TABLE public.storage_orphan_cleanup
      ADD CONSTRAINT fk_orphan_attempt
      FOREIGN KEY (provider_attempt_id)
      REFERENCES public.storage_provider_operation_attempts(id)
      ON DELETE RESTRICT;
  END IF;
END
$migration$;

CREATE TABLE IF NOT EXISTS public.storage_account_normal_deletion_objects (
  account_deletion_user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  outbox_id BIGINT NOT NULL,
  provider TEXT NOT NULL CHECK (provider IN ('supabase','r2')),
  object_key TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending','completed','failed','superseded')),
  PRIMARY KEY (account_deletion_user_id, outbox_id),
  UNIQUE (account_deletion_user_id, provider, object_key)
);

DO $migration$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname='fk_account_normal_outbox'
      AND conrelid='public.storage_account_normal_deletion_objects'::regclass
  ) THEN
    ALTER TABLE public.storage_account_normal_deletion_objects
      ADD CONSTRAINT fk_account_normal_outbox
      FOREIGN KEY (outbox_id, provider, object_key)
      REFERENCES public.storage_deletion_outbox(id, provider, object_key)
      ON DELETE RESTRICT;
  END IF;
END
$migration$;

CREATE TABLE IF NOT EXISTS public.storage_account_orphan_objects (
  account_deletion_user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  orphan_id BIGINT NOT NULL,
  provider TEXT NOT NULL CHECK (provider IN ('supabase','r2')),
  object_key TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('pending','completed','failed','superseded')),
  PRIMARY KEY (account_deletion_user_id, orphan_id),
  UNIQUE (account_deletion_user_id, provider, object_key)
);

DO $migration$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname='fk_account_orphan'
      AND conrelid='public.storage_account_orphan_objects'::regclass
  ) THEN
    ALTER TABLE public.storage_account_orphan_objects
      ADD CONSTRAINT fk_account_orphan
      FOREIGN KEY (orphan_id, provider, object_key)
      REFERENCES public.storage_orphan_cleanup(id, provider, object_key)
      ON DELETE RESTRICT;
  END IF;
END
$migration$;

ALTER TABLE public.files
  ADD COLUMN IF NOT EXISTS storage_provider TEXT;

ALTER TABLE public.files
  ADD COLUMN IF NOT EXISTS provider_object_id TEXT;

ALTER TABLE public.files
  ADD COLUMN IF NOT EXISTS upload_session_id UUID;

ALTER TABLE public.files
  ADD COLUMN IF NOT EXISTS verified_at TIMESTAMPTZ;

ALTER TABLE public.files
  ADD COLUMN IF NOT EXISTS deletion_requested_at TIMESTAMPTZ;

UPDATE public.files
SET storage_provider = 'supabase',
    provider_object_id = COALESCE(provider_object_id, storage_key),
    verified_at = COALESCE(verified_at, created_at)
WHERE storage_provider IS NULL
   OR provider_object_id IS NULL
   OR verified_at IS NULL;

ALTER TABLE public.files
    ALTER COLUMN storage_provider SET NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS ux_files_provider_object
  ON public.files(storage_provider, provider_object_id)
  WHERE provider_object_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS ux_files_upload_session
  ON public.files(upload_session_id)
  WHERE upload_session_id IS NOT NULL;

DO $migration$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname='fk_files_storage_provider' AND conrelid='public.files'::regclass
  ) THEN
    ALTER TABLE public.files
      ADD CONSTRAINT fk_files_storage_provider
      CHECK (storage_provider IN ('supabase','r2'))
      NOT VALID;
  END IF;
  ALTER TABLE public.files VALIDATE CONSTRAINT fk_files_storage_provider;
END
$migration$;

INSERT INTO public.storage_quotas (
  user_id,
  quota_bytes,
  used_bytes,
  reserved_bytes,
  grandfathered_over_quota
)
SELECT
  u.id,
  c.default_quota_bytes,
  COALESCE(SUM(f.size_bytes) FILTER (
    WHERE f.owner_id = u.id
      AND f.deleted_at IS NULL
  ), 0),
  COALESCE((
    SELECT SUM(i.reserved_bytes)
    FROM public.storage_upload_intents i
    WHERE i.owner_id = u.id
      AND i.status IN ('pending','verifying')
  ), 0),
  false
FROM public.users u
CROSS JOIN public.storage_quota_config c
LEFT JOIN public.files f ON f.owner_id = u.id
WHERE c.id = 1
GROUP BY u.id, c.default_quota_bytes
ON CONFLICT (user_id) DO NOTHING;

UPDATE public.storage_quotas s
SET grandfathered_over_quota =
      s.used_bytes > s.quota_bytes
      OR s.reserved_bytes > GREATEST(s.quota_bytes - s.used_bytes, 0);

INSERT INTO public.storage_account_deletion (
  user_id,
  state
)
SELECT id, 'inactive'
FROM public.users
ON CONFLICT (user_id) DO NOTHING;

ALTER TABLE public.storage_upload_intents
  DROP CONSTRAINT IF EXISTS storage_upload_intents_status_check;

ALTER TABLE public.storage_upload_intents
  ADD CONSTRAINT storage_upload_intents_status_check
  CHECK (status IN ('pending','verifying','cancelled','failed','expired','finalized'))
  NOT VALID;

ALTER TABLE public.storage_upload_intents
  VALIDATE CONSTRAINT storage_upload_intents_status_check;

CREATE OR REPLACE FUNCTION public.reserve_storage_upload(
  p_intent_id UUID,
  p_owner_id UUID,
  p_idempotency_key TEXT,
  p_storage_key TEXT,
  p_original_name TEXT,
  p_mime_type TEXT,
  p_expected_size BIGINT,
  p_sha256 CHAR(64),
  p_expires_at TIMESTAMPTZ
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
  -- 1. Account.
  SELECT *
  INTO account
  FROM public.storage_account_deletion
  WHERE user_id = p_owner_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Permanent account coordination missing';
  END IF;
  IF account.state <> 'inactive' THEN
    RAISE EXCEPTION 'Account deletion blocks upload';
  END IF;

  -- 2. Account object tracking.
  PERFORM 1
  FROM public.storage_account_normal_deletion_objects
  WHERE account_deletion_user_id = p_owner_id
    AND provider = 'supabase'
    AND object_key = p_storage_key
  FOR UPDATE;

  PERFORM 1
  FROM public.storage_account_orphan_objects
  WHERE account_deletion_user_id = p_owner_id
    AND provider = 'supabase'
    AND object_key = p_storage_key
  FOR UPDATE;

  -- 3. Lifecycle.
  INSERT INTO public.storage_object_lifecycle (
    provider,
    object_key,
    state,
    lease_owner,
    lease_generation,
    lease_token,
    lease_until
  )
  VALUES (
    'supabase',
    p_storage_key,
    'idle',
    NULL,
    0,
    NULL,
    NULL
  )
  ON CONFLICT (provider, object_key) DO NOTHING;

  SELECT *
  INTO lifecycle
  FROM public.storage_object_lifecycle
  WHERE provider = 'supabase'
    AND object_key = p_storage_key
  FOR UPDATE;

  -- 4-5. Logical operation and attempt.
  PERFORM 1
  FROM public.storage_provider_operations
  WHERE provider = 'supabase'
    AND object_key = p_storage_key
    AND state IN ('pending','claimed','running','unknown','recovery_required')
  FOR UPDATE;

  IF FOUND THEN
    RAISE EXCEPTION 'Object has unresolved provider work';
  END IF;

  PERFORM 1
  FROM public.storage_provider_operation_attempts
  WHERE provider = 'supabase'
    AND object_key = p_storage_key
    AND state IN ('started','running','unknown')
  FOR UPDATE;

  IF FOUND THEN
    RAISE EXCEPTION 'Object has active provider attempt';
  END IF;

  -- 6. Quota.
  SELECT *
  INTO quota
  FROM public.storage_quotas
  WHERE user_id = p_owner_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Quota row missing';
  END IF;

  IF quota.grandfathered_over_quota
     OR quota.used_bytes + quota.reserved_bytes + p_expected_size > quota.quota_bytes
  THEN
    RAISE EXCEPTION 'Storage quota exceeded';
  END IF;

  PERFORM 1
  FROM public.storage_quota_config
  WHERE id = 1
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Quota configuration missing';
  END IF;

  -- 7. Session replay.
  SELECT *
  INTO intent
  FROM public.storage_upload_intents
  WHERE owner_id = p_owner_id
    AND idempotency_key = p_idempotency_key
  FOR UPDATE;

  IF FOUND THEN
    IF intent.storage_key IS DISTINCT FROM p_storage_key
       OR intent.original_name IS DISTINCT FROM p_original_name
       OR intent.mime_type IS DISTINCT FROM p_mime_type
       OR intent.expected_size_bytes IS DISTINCT FROM p_expected_size
    THEN
      RAISE EXCEPTION 'Idempotency key metadata conflict';
    END IF;
    RETURN intent;
  END IF;

  IF lifecycle.state <> 'idle' THEN
    RAISE EXCEPTION 'Object lifecycle is occupied';
  END IF;

  INSERT INTO public.storage_upload_intents (
    id,
    idempotency_key,
    owner_id,
    storage_key,
    original_name,
    mime_type,
    expected_size_bytes,
    reserved_bytes,
    status,
    expires_at
  )
  VALUES (
    p_intent_id,
    p_idempotency_key,
    p_owner_id,
    p_storage_key,
    p_original_name,
    p_mime_type,
    p_expected_size,
    p_expected_size,
    'pending',
    p_expires_at
  )
  ON CONFLICT (owner_id, idempotency_key) DO NOTHING
  RETURNING *
  INTO intent;

  IF intent.id IS NULL THEN
    SELECT *
    INTO intent
    FROM public.storage_upload_intents
    WHERE owner_id = p_owner_id
      AND idempotency_key = p_idempotency_key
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
  WHERE provider = 'supabase'
    AND object_key = p_storage_key;

  INSERT INTO public.storage_provider_operations (
    id,
    session_id,
    outbox_kind,
    outbox_id,
    provider,
    object_key,
    operation,
    state
  )
  VALUES (
    op_id,
    p_intent_id,
    'none',
    NULL,
    'supabase',
    p_storage_key,
    'upload',
    'running'
  );

  INSERT INTO public.storage_provider_operation_attempts (
    id,
    operation_id,
    attempt_number,
    provider,
    object_key,
    operation,
    state,
    lifecycle_generation,
    lifecycle_token,
    lease_owner,
    lease_until,
    started_at
  )
  SELECT
    attempt_id,
    op_id,
    1,
    'supabase',
    p_storage_key,
    'upload',
    'running',
    lease_generation,
    lease_token,
    lease_owner,
    lease_until,
    now()
  FROM public.storage_object_lifecycle
  WHERE provider = 'supabase'
    AND object_key = p_storage_key;

  RETURN intent;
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

  SELECT *
  INTO intent
  FROM public.storage_upload_intents
  WHERE id = p_intent_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Upload intent not found';
  END IF;
  IF intent.status IN ('failed','cancelled','expired','finalized') THEN
    RETURN false;
  END IF;
  IF intent.reservation_released THEN
    RAISE EXCEPTION 'Reservation already released';
  END IF;

  PERFORM 1
  FROM public.storage_account_deletion
  WHERE user_id = intent.owner_id
  FOR UPDATE;

  PERFORM 1
  FROM public.storage_object_lifecycle
  WHERE provider = intent.provider
    AND object_key = intent.storage_key
  FOR UPDATE;

  PERFORM 1
  FROM public.storage_provider_operations
  WHERE session_id = intent.id
  FOR UPDATE;

  PERFORM 1
  FROM public.storage_provider_operation_attempts
  WHERE operation_id IN (
    SELECT id
    FROM public.storage_provider_operations
    WHERE session_id = intent.id
  )
  FOR UPDATE;

  PERFORM 1
  FROM public.storage_quotas
  WHERE user_id = intent.owner_id
  FOR UPDATE;

  UPDATE public.storage_upload_intents
  SET status = p_terminal_state,
      reservation_released = true,
      failed_at = CASE WHEN p_terminal_state = 'failed' THEN now() ELSE failed_at END,
      cancelled_at = CASE WHEN p_terminal_state = 'cancelled' THEN now() ELSE cancelled_at END,
      expired_at = CASE WHEN p_terminal_state = 'expired' THEN now() ELSE expired_at END,
      updated_at = now()
  WHERE id = intent.id
    AND status IN ('pending','verifying')
    AND reservation_released = false;

  IF NOT FOUND THEN
    RETURN false;
  END IF;

  UPDATE public.storage_quotas
  SET reserved_bytes =
          GREATEST(reserved_bytes - intent.reserved_bytes, 0),
      updated_at = now()
  WHERE user_id = intent.owner_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Reserved-byte accounting inconsistency';
  END IF;

  RETURN true;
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
  SELECT *
  INTO d
  FROM public.storage_deletion_outbox
  WHERE id = p_outbox_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Deletion outbox not found';
  END IF;

  IF d.state = 'completed' THEN
    RETURN;
  END IF;

  IF d.state <> 'deleting'
     OR d.lease_owner IS DISTINCT FROM p_lease_owner
     OR d.lease_generation IS DISTINCT FROM p_lease_generation
     OR d.lease_token IS DISTINCT FROM p_lease_token
  THEN
    RAISE EXCEPTION 'Stale deletion lease';
  END IF;

  PERFORM 1
  FROM public.storage_object_lifecycle
  WHERE provider = d.provider
    AND object_key = d.object_key
    AND state = 'normal_deletion'
    AND lease_owner = p_lease_owner
    AND lease_generation = p_lease_generation
    AND lease_token = p_lease_token
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invalid lifecycle lease';
  END IF;

  SELECT *
  INTO op
  FROM public.storage_provider_operations
  WHERE id = p_operation_id
  FOR UPDATE;

  IF NOT FOUND
     OR op.state <> 'confirmed_success'
     OR op.outbox_kind <> 'deletion'
     OR op.outbox_id IS DISTINCT FROM d.id
     OR op.provider IS DISTINCT FROM d.provider
     OR op.object_key IS DISTINCT FROM d.object_key
  THEN
    RAISE EXCEPTION 'Deletion provider result not confirmed';
  END IF;

  SELECT *
  INTO attempt
  FROM public.storage_provider_operation_attempts
  WHERE id = p_attempt_id
  FOR UPDATE;

  IF NOT FOUND
     OR attempt.operation_id IS DISTINCT FROM op.id
     OR attempt.state <> 'confirmed_success'
     OR attempt.provider IS DISTINCT FROM d.provider
     OR attempt.object_key IS DISTINCT FROM d.object_key
     OR attempt.operation IS DISTINCT FROM 'delete'
     OR attempt.lifecycle_generation IS DISTINCT FROM d.lease_generation
     OR attempt.lifecycle_token IS DISTINCT FROM d.lease_token
  THEN
    RAISE EXCEPTION 'Deletion attempt not confirmed';
  END IF;

  IF d.file_id IS NULL THEN
    RAISE EXCEPTION 'Deletion outbox missing file';
  END IF;

  SELECT *
  INTO f
  FROM public.files
  WHERE id = d.file_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Deletion file missing';
  END IF;

  IF f.deleted_at IS NULL THEN
    IF f.owner_id IS DISTINCT FROM d.owner_id
       OR f.storage_provider IS DISTINCT FROM d.provider
       OR COALESCE(f.provider_object_id, f.storage_key) IS DISTINCT FROM d.object_key
       OR f.size_bytes IS DISTINCT FROM d.size_bytes
    THEN
      RAISE EXCEPTION 'Deletion/file mismatch';
    END IF;

    IF d.owner_id IS NOT NULL THEN
      PERFORM 1
      FROM public.storage_quotas
      WHERE user_id = d.owner_id
      FOR UPDATE;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'Quota row missing';
      END IF;

      UPDATE public.storage_quotas
      SET used_bytes = GREATEST(used_bytes - d.size_bytes, 0),
          grandfathered_over_quota =
            GREATEST(used_bytes - d.size_bytes, 0) > quota_bytes,
          updated_at = now()
      WHERE user_id = d.owner_id
        AND used_bytes >= d.size_bytes;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'Insufficient used_bytes';
      END IF;
    END IF;

    UPDATE public.files
    SET deleted_at = now()
    WHERE id = f.id
      AND deleted_at IS NULL;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Live-to-deleted transition failed';
    END IF;

    INSERT INTO public.storage_usage_movements (
      source_type,
      source_id,
      owner_id,
      delta_bytes
    )
    VALUES (
      'deletion',
      d.id::text,
      d.owner_id,
      -d.size_bytes
    )
    ON CONFLICT (source_type, source_id) DO NOTHING;
  ELSE
    IF NOT EXISTS (
      SELECT 1
      FROM public.storage_usage_movements
      WHERE source_type = 'deletion'
        AND source_id = d.id::text
        AND owner_id IS NOT DISTINCT FROM d.owner_id
        AND delta_bytes = -d.size_bytes
    ) THEN
      RAISE EXCEPTION 'Already-deleted file lacks movement';
    END IF;
  END IF;

  UPDATE public.storage_deletion_outbox
  SET state = 'completed',
      completed_at = now(),
      lease_owner = NULL,
      lease_token = NULL,
      lease_until = NULL,
      next_attempt_at = NULL,
      terminal_reason = NULL,
      updated_at = now()
  WHERE id = d.id
    AND state = 'deleting';

  UPDATE public.storage_object_lifecycle
  SET state = 'idle',
      lease_owner = NULL,
      lease_token = NULL,
      lease_until = NULL,
      updated_at = now()
  WHERE provider = d.provider
    AND object_key = d.object_key
    AND lease_owner = p_lease_owner
    AND lease_generation = p_lease_generation
    AND lease_token = p_lease_token;
END;
$$;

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

  UPDATE public.storage_object_lifecycle
  SET state = 'orphan_deletion',
      lease_owner = p_worker_id,
      lease_generation = storage_object_lifecycle.lease_generation + 1,
      lease_token = gen_random_uuid(),
      lease_until = now() + make_interval(secs => p_lease_seconds),
      updated_at = now()
  WHERE provider = o.provider
    AND object_key = o.object_key
    AND state = 'idle';

  IF NOT FOUND THEN
    RETURN;
  END IF;

  INSERT INTO public.storage_provider_operations (
    id,
    session_id,
    outbox_kind,
    outbox_id,
    provider,
    object_key,
    operation,
    state
  )
  VALUES (
    op_id,
    NULL,
    'orphan',
    o.id,
    o.provider,
    o.object_key,
    'delete',
    'running'
  );

  INSERT INTO public.storage_provider_operation_attempts (
    id,
    operation_id,
    attempt_number,
    provider,
    object_key,
    operation,
    state,
    lifecycle_generation,
    lifecycle_token,
    lease_owner,
    lease_until,
    started_at
  )
  SELECT
    attempt_id,
    op_id,
    o.attempt_count + 1,
    o.provider,
    o.object_key,
    'delete',
    'running',
    l.lease_generation,
    l.lease_token,
    l.lease_owner,
    l.lease_until,
    now()
  FROM public.storage_object_lifecycle l
  WHERE l.provider = o.provider
    AND l.object_key = o.object_key;

  UPDATE public.storage_orphan_cleanup
  SET state = 'deleting',
      provider_operation_id = op_id,
      provider_attempt_id = attempt_id,
      lease_owner = p_worker_id,
      lease_generation =
          (
            SELECT lease_generation
            FROM public.storage_object_lifecycle
            WHERE provider = o.provider
              AND object_key = o.object_key
          ),
      lease_token =
          (
            SELECT lease_token
            FROM public.storage_object_lifecycle
            WHERE provider = o.provider
              AND object_key = o.object_key
          ),
      lease_until =
          (
            SELECT lease_until
            FROM public.storage_object_lifecycle
            WHERE provider = o.provider
              AND object_key = o.object_key
          ),
      attempt_count = attempt_count + 1,
      next_attempt_at = NULL,
      updated_at = now()
  WHERE id = o.id
    AND state IN ('pending','retry_wait');

  RETURN QUERY
  SELECT
    op_id,
    attempt_id,
    l.lease_generation,
    l.lease_token
  FROM public.storage_object_lifecycle AS l
  WHERE l.provider = o.provider
    AND l.object_key = o.object_key;
END;
$$;

CREATE OR REPLACE FUNCTION public.finalize_orphan_cleanup(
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
  o public.storage_orphan_cleanup%ROWTYPE;
  op public.storage_provider_operations%ROWTYPE;
  attempt public.storage_provider_operation_attempts%ROWTYPE;
BEGIN
  SELECT *
  INTO o
  FROM public.storage_orphan_cleanup
  WHERE id = p_outbox_id
  FOR UPDATE;

  IF o.state <> 'deleting'
     OR o.lease_owner IS DISTINCT FROM p_lease_owner
     OR o.lease_generation IS DISTINCT FROM p_lease_generation
     OR o.lease_token IS DISTINCT FROM p_lease_token
  THEN
    RAISE EXCEPTION 'Stale orphan lease';
  END IF;

  SELECT *
  INTO op
  FROM public.storage_provider_operations
  WHERE id = p_operation_id
  FOR UPDATE;

  IF NOT FOUND
     OR op.state <> 'confirmed_success'
     OR op.outbox_kind <> 'orphan'
     OR op.outbox_id IS DISTINCT FROM o.id
     OR op.provider IS DISTINCT FROM o.provider
     OR op.object_key IS DISTINCT FROM o.object_key
  THEN
    RAISE EXCEPTION 'Orphan provider result not confirmed';
  END IF;

  SELECT *
  INTO attempt
  FROM public.storage_provider_operation_attempts
  WHERE id = p_attempt_id
  FOR UPDATE;

  IF NOT FOUND
     OR attempt.operation_id IS DISTINCT FROM op.id
     OR attempt.state <> 'confirmed_success'
     OR attempt.lifecycle_generation IS DISTINCT FROM p_lease_generation
     OR attempt.lifecycle_token IS DISTINCT FROM p_lease_token
  THEN
    RAISE EXCEPTION 'Orphan attempt not confirmed';
  END IF;

  PERFORM 1
  FROM public.storage_object_lifecycle
  WHERE provider = o.provider
    AND object_key = o.object_key
    AND state = 'orphan_deletion'
    AND lease_owner = p_lease_owner
    AND lease_generation = p_lease_generation
    AND lease_token = p_lease_token
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invalid orphan lifecycle lease';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.files
    WHERE deleted_at IS NULL
      AND storage_provider = o.provider
      AND COALESCE(provider_object_id, storage_key) = o.object_key
  ) OR EXISTS (
    SELECT 1
    FROM public.storage_upload_intents
    WHERE provider = o.provider
      AND storage_key = o.object_key
      AND status IN ('pending','verifying')
  ) OR EXISTS (
    SELECT 1
    FROM public.storage_deletion_outbox
    WHERE provider = o.provider
      AND object_key = o.object_key
      AND state IN ('pending','deleting','retry_wait')
  ) THEN
    UPDATE public.storage_orphan_cleanup
    SET state = 'superseded',
        terminal_reason = 'ownership_reintroduced_after_provider_success',
        lease_owner = NULL,
        lease_token = NULL,
        lease_until = NULL,
        updated_at = now()
    WHERE id = o.id;

    UPDATE public.storage_object_lifecycle
    SET state = 'reconciliation_required',
        updated_at = now()
    WHERE provider = o.provider
      AND object_key = o.object_key;

    INSERT INTO public.storage_reconciliation_receipts (
      id,
      provider,
      object_key,
      request_hash,
      provider_listing_complete,
      state,
      reason,
      started_at,
      completed_at
    )
    VALUES (
      gen_random_uuid(),
      o.provider,
      o.object_key,
      encode(digest(o.provider || ':' || o.object_key, 'sha256'), 'hex'),
      false,
      'manual_required',
      'Provider success followed by ownership reintroduction',
      now(),
      now()
    );

    RETURN;
  END IF;

  UPDATE public.storage_orphan_cleanup
  SET state = 'completed',
      completed_at = now(),
      lease_owner = NULL,
      lease_token = NULL,
      lease_until = NULL,
      terminal_reason = NULL,
      updated_at = now()
  WHERE id = o.id;

  UPDATE public.storage_object_lifecycle
  SET state = 'idle',
      lease_owner = NULL,
      lease_token = NULL,
      lease_until = NULL,
      updated_at = now()
  WHERE provider = o.provider
    AND object_key = o.object_key
    AND lease_owner = p_lease_owner
    AND lease_generation = p_lease_generation
    AND lease_token = p_lease_token;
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
BEGIN
  SELECT *
  INTO intent
  FROM public.storage_upload_intents
  WHERE id = p_intent_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Upload intent not found';
  END IF;

  IF intent.status = 'finalized' THEN
    IF intent.file_id IS NOT NULL THEN
      SELECT *
      INTO file
      FROM public.files
      WHERE id = intent.file_id
      FOR UPDATE;
      RETURN file;
    END IF;
  END IF;

  SELECT *
  INTO lifecycle
  FROM public.storage_object_lifecycle
  WHERE provider = 'supabase'
    AND object_key = intent.storage_key
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Lifecycle row missing';
  END IF;

  SELECT *
  INTO quota
  FROM public.storage_quotas
  WHERE user_id = intent.owner_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Quota row missing';
  END IF;

  IF p_verified_size > intent.expected_size_bytes THEN
    UPDATE public.storage_upload_intents
    SET status = 'cancelled',
        reservation_released = TRUE,
        verified_size_bytes = p_verified_size,
        updated_at = now()
    WHERE id = intent.id
      AND status IN ('pending','verifying')
      AND NOT reservation_released;

    UPDATE public.storage_quotas
    SET reserved_bytes = GREATEST(reserved_bytes - intent.reserved_bytes, 0),
        updated_at = now()
    WHERE user_id = intent.owner_id;

    INSERT INTO public.storage_cleanup_queue (
      storage_key,
      intent_id,
      provider,
      queued_at
    )
    VALUES (
      intent.storage_key,
      intent.id,
      'supabase',
      now()
    )
    ON CONFLICT (storage_key) DO UPDATE
    SET intent_id = public.storage_cleanup_queue.intent_id,
        provider = 'supabase',
        queued_at = now();

    UPDATE public.storage_object_lifecycle
    SET state = 'reconciliation_required',
        updated_at = now()
    WHERE provider = 'supabase'
      AND object_key = intent.storage_key;

    RETURN NULL;
  END IF;

  IF p_verified_size <= 0
     OR p_verified_size > 20 * 1024 * 1024
  THEN
    RAISE EXCEPTION 'Invalid verified size';
  END IF;

  INSERT INTO public.files (
    owner_id,
    original_name,
    storage_key,
    mime_type,
    size_bytes,
    sha256,
    storage_provider,
    provider_object_id,
    upload_session_id,
    verified_at
  )
  VALUES (
    intent.owner_id,
    p_original_name,
    intent.storage_key,
    p_mime_type,
    p_verified_size,
    p_sha256,
    'supabase',
    intent.storage_key,
    intent.id,
    now()
  )
  ON CONFLICT (storage_key) DO NOTHING
  RETURNING *
  INTO file;

  IF file.id IS NULL THEN
    SELECT *
    INTO file
    FROM public.files
    WHERE storage_key = intent.storage_key
    FOR UPDATE;
  END IF;

  IF file.owner_id IS DISTINCT FROM intent.owner_id
     OR file.size_bytes IS DISTINCT FROM p_verified_size
     OR file.upload_session_id IS DISTINCT FROM intent.id
  THEN
    RAISE EXCEPTION 'Pre-existing file conflicts with upload intent';
  END IF;

  UPDATE public.storage_quotas
  SET reserved_bytes = GREATEST(reserved_bytes - intent.reserved_bytes, 0),
      used_bytes = used_bytes + p_verified_size,
      grandfathered_over_quota =
        used_bytes + p_verified_size > quota_bytes,
      updated_at = now()
  WHERE user_id = intent.owner_id
    AND NOT EXISTS (
      SELECT 1
      FROM public.storage_usage_movements
      WHERE source_type = 'upload'
        AND source_id = intent.id::TEXT
    );

  IF NOT FOUND THEN
    IF NOT EXISTS (
      SELECT 1
      FROM public.storage_usage_movements
      WHERE source_type = 'upload'
        AND source_id = intent.id::TEXT
        AND owner_id = intent.owner_id
        AND delta_bytes = p_verified_size
    ) THEN
      RAISE EXCEPTION 'Upload usage movement conflict';
    END IF;
  END IF;

  INSERT INTO public.storage_usage_movements (
    source_type,
    source_id,
    owner_id,
    delta_bytes
  )
  VALUES (
    'upload',
    intent.id::TEXT,
    intent.owner_id,
    p_verified_size
  )
  ON CONFLICT (source_type, source_id) DO NOTHING;

  UPDATE public.storage_upload_intents
  SET status = 'finalized',
      verified_size_bytes = p_verified_size,
      sha256 = p_sha256,
      file_id = file.id,
      finalized_at = now(),
      updated_at = now()
  WHERE id = intent.id
    AND status IN ('pending','verifying');

  UPDATE public.storage_object_lifecycle
  SET state = 'idle',
      lease_owner = NULL,
      lease_token = NULL,
      lease_until = NULL,
      updated_at = now()
  WHERE provider = 'supabase'
    AND object_key = intent.storage_key;

  RETURN file;
END;
$$;

CREATE OR REPLACE FUNCTION public.cancel_storage_upload(
  p_intent_id UUID
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  intent public.storage_upload_intents%ROWTYPE;
BEGIN
  PERFORM 1
  FROM public.storage_account_deletion c
  WHERE c.user_id = (
    SELECT owner_id
    FROM public.storage_upload_intents
    WHERE id = p_intent_id
  )
  FOR UPDATE;

  PERFORM 1
  FROM public.storage_account_normal_deletion_objects
  WHERE account_deletion_user_id = (
    SELECT owner_id
    FROM public.storage_upload_intents
    WHERE id = p_intent_id
  )
  ORDER BY outbox_id
  FOR UPDATE;

  PERFORM 1
  FROM public.storage_account_orphan_objects
  WHERE account_deletion_user_id = (
    SELECT owner_id
    FROM public.storage_upload_intents
    WHERE id = p_intent_id
  )
  ORDER BY orphan_id
  FOR UPDATE;

  SELECT *
  INTO intent
  FROM public.storage_upload_intents
  WHERE id = p_intent_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Upload intent not found';
  END IF;

  PERFORM 1
  FROM public.storage_object_lifecycle
  WHERE provider = 'supabase'
    AND object_key = intent.storage_key
  FOR UPDATE;

  PERFORM 1
  FROM public.storage_provider_operations
  WHERE session_id = intent.id
  FOR UPDATE;

  PERFORM 1
  FROM public.storage_provider_operation_attempts
  WHERE operation_id IN (
    SELECT id
    FROM public.storage_provider_operations
    WHERE session_id = intent.id
  )
  FOR UPDATE;

  PERFORM 1
  FROM public.storage_quotas
  WHERE user_id = intent.owner_id
  FOR UPDATE;

  IF intent.status IN ('cancelled','failed','expired','finalized') THEN
    RETURN false;
  END IF;

  UPDATE public.storage_upload_intents
  SET status = 'cancelled',
      reservation_released = TRUE,
      updated_at = now()
  WHERE id = intent.id
    AND status IN ('pending','verifying');

  IF NOT FOUND THEN
    RETURN false;
  END IF;

  UPDATE public.storage_quotas
  SET reserved_bytes =
          GREATEST(reserved_bytes - intent.reserved_bytes, 0),
      updated_at = now()
  WHERE user_id = intent.owner_id;

  INSERT INTO public.storage_cleanup_queue (
    storage_key,
    intent_id,
    provider,
    queued_at
  )
  VALUES (
    intent.storage_key,
    intent.id,
    'supabase',
    now()
  )
  ON CONFLICT (storage_key) DO UPDATE
  SET intent_id = public.storage_cleanup_queue.intent_id,
      provider = 'supabase',
      queued_at = now();

  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.prevent_direct_file_soft_delete()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NEW.deleted_at IS NOT NULL
     AND OLD.deleted_at IS NULL
  THEN
    IF NOT EXISTS (
      SELECT 1
      FROM public.storage_deletion_outbox d
      JOIN public.storage_provider_operations o
        ON o.outbox_kind = 'deletion'
       AND o.outbox_id = d.id
      JOIN public.storage_provider_operation_attempts a
        ON a.operation_id = o.id
       AND a.state = 'confirmed_success'
      JOIN public.storage_object_lifecycle l
        ON l.provider = d.provider
       AND l.object_key = d.object_key
      WHERE d.file_id = OLD.id
        AND d.state = 'deleting'
        AND d.provider_operation_id = o.id
        AND d.provider_attempt_id = a.id
        AND d.provider = OLD.storage_provider
        AND d.object_key = COALESCE(OLD.provider_object_id, OLD.storage_key)
        AND d.lease_owner = l.lease_owner
        AND d.lease_generation = l.lease_generation
        AND d.lease_token = l.lease_token
        AND a.lifecycle_generation = d.lease_generation
        AND a.lifecycle_token = d.lease_token
        AND o.operation = 'delete'
        AND o.state = 'confirmed_success'
        AND l.state = 'normal_deletion'
    ) THEN
      RAISE EXCEPTION 'Direct file soft-delete prohibited';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS prevent_direct_file_soft_delete ON public.files;
CREATE TRIGGER prevent_direct_file_soft_delete
BEFORE UPDATE OF deleted_at ON public.files
FOR EACH ROW
EXECUTE FUNCTION public.prevent_direct_file_soft_delete();

CREATE OR REPLACE FUNCTION public.prevent_unrecorded_file_delete()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF OLD.deleted_at IS NULL THEN
    RAISE EXCEPTION 'Live file hard delete prohibited';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.storage_deletion_outbox d
    JOIN public.storage_usage_movements m
      ON m.source_type = 'deletion'
     AND m.source_id = d.id::text
     AND m.owner_id IS NOT DISTINCT FROM OLD.owner_id
     AND m.delta_bytes = -d.size_bytes
    WHERE d.file_id = OLD.id
      AND d.provider = OLD.storage_provider
      AND d.object_key = COALESCE(OLD.provider_object_id, OLD.storage_key)
      AND d.state = 'completed'
  ) THEN
    RETURN OLD;
  END IF;

  IF OLD.owner_id IS NULL
     AND EXISTS (
       SELECT 1
       FROM public.storage_orphan_cleanup o
       WHERE o.provider = OLD.storage_provider
         AND o.object_key = COALESCE(OLD.provider_object_id, OLD.storage_key)
         AND o.state = 'completed'
     )
  THEN
    RETURN OLD;
  END IF;

  RAISE EXCEPTION 'Hard delete lacks confirmed deletion accounting';
END;
$$;

DROP TRIGGER IF EXISTS prevent_unrecorded_file_delete ON public.files;
CREATE TRIGGER prevent_unrecorded_file_delete
BEFORE DELETE ON public.files
FOR EACH ROW
EXECUTE FUNCTION public.prevent_unrecorded_file_delete();

ALTER TABLE public.storage_account_deletion ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.storage_object_lifecycle ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.storage_provider_operations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.storage_provider_operation_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.storage_quotas ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.storage_upload_intents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.storage_cleanup_queue ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.storage_usage_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.storage_deletion_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.storage_orphan_cleanup ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.storage_reconciliation_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.storage_account_normal_deletion_objects ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.storage_account_orphan_objects ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.prevent_unclean_storage_account_delete()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM public.storage_account_deletion d
    WHERE d.user_id = OLD.id
      AND d.state = 'completed'
  ) THEN
    RAISE EXCEPTION 'Account storage cleanup incomplete';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.storage_upload_sessions s
    WHERE s.user_id = OLD.id
      AND s.state IN ('initiated','uploading','verifying')
  ) THEN
    RAISE EXCEPTION 'Active upload remains';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.files f
    WHERE f.owner_id = OLD.id
      AND f.deleted_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Live file remains';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.storage_quotas q
    WHERE q.user_id = OLD.id
      AND (q.used_bytes <> 0 OR q.reserved_bytes <> 0)
  ) THEN
    RAISE EXCEPTION 'Account quota remains';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.storage_account_normal_deletion_objects n
    JOIN public.storage_deletion_outbox d ON d.id = n.outbox_id
    WHERE n.account_deletion_user_id = OLD.id
      AND (
        n.state <> 'completed'
        OR d.state IN ('pending','deleting','retry_wait')
      )
  ) THEN
    RAISE EXCEPTION 'Normal-deletion work remains';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.storage_account_orphan_objects o
    JOIN public.storage_orphan_cleanup q ON q.id = o.orphan_id
    WHERE o.account_deletion_user_id = OLD.id
      AND (
        o.state <> 'completed'
        OR q.state IN ('pending','deleting','retry_wait')
      )
  ) THEN
    RAISE EXCEPTION 'Orphan work remains';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.storage_provider_operations op
    JOIN public.storage_account_normal_deletion_objects n
      ON n.provider = op.provider
     AND n.object_key = op.object_key
    WHERE n.account_deletion_user_id = OLD.id
      AND op.state IN ('pending','claimed','running','unknown','recovery_required')
  ) THEN
    RAISE EXCEPTION 'Unresolved normal-deletion operation';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.storage_provider_operations op
    JOIN public.storage_account_orphan_objects o
      ON o.provider = op.provider
     AND o.object_key = op.object_key
    WHERE o.account_deletion_user_id = OLD.id
      AND op.state IN ('pending','claimed','running','unknown','recovery_required')
  ) THEN
    RAISE EXCEPTION 'Unresolved orphan operation';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.storage_object_lifecycle l
    JOIN public.storage_account_normal_deletion_objects n
      ON n.provider = l.provider
     AND n.object_key = l.object_key
    WHERE n.account_deletion_user_id = OLD.id
      AND l.state <> 'idle'
  ) THEN
    RAISE EXCEPTION 'Normal-deletion lifecycle remains';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.storage_object_lifecycle l
    JOIN public.storage_account_orphan_objects o
      ON o.provider = l.provider
     AND o.object_key = l.object_key
    WHERE o.account_deletion_user_id = OLD.id
      AND l.state <> 'idle'
  ) THEN
    RAISE EXCEPTION 'Orphan lifecycle remains';
  END IF;

  RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS prevent_unclean_storage_account_delete ON public.users;
CREATE TRIGGER prevent_unclean_storage_account_delete
BEFORE DELETE ON public.users
FOR EACH ROW
EXECUTE FUNCTION public.prevent_unclean_storage_account_delete();

CREATE OR REPLACE FUNCTION public.handle_new_auth_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  base_username TEXT;
  full_name TEXT;
  configured_quota BIGINT;
BEGIN
  full_name := COALESCE(
    NULLIF(NEW.raw_user_meta_data ->> 'full_name', ''),
    NULLIF(NEW.raw_user_meta_data ->> 'name', ''),
    ''
  );
  base_username := COALESCE(
    NULLIF(NEW.raw_user_meta_data ->> 'username', ''),
    NULLIF(full_name, ''),
    split_part(COALESCE(NEW.email, 'student'), '@', 1)
  );
  base_username := regexp_replace(lower(base_username), '[^a-z0-9_.-]', '_', 'g');
  base_username :=
    left(COALESCE(NULLIF(base_username, ''), 'student'), 40)
    || '_'
    || left(replace(NEW.id::text, '-', ''), 8);

  INSERT INTO public.users (
    id,
    username,
    full_name,
    email,
    is_verified
  )
  VALUES (
    NEW.id,
    base_username,
    full_name,
    NEW.email,
    NEW.email_confirmed_at IS NOT NULL
  )
  ON CONFLICT (id) DO UPDATE
  SET email = EXCLUDED.email,
      full_name = COALESCE(
        NULLIF(public.users.full_name, ''),
        NULLIF(EXCLUDED.full_name, ''),
        public.users.full_name
      ),
      is_verified = EXCLUDED.is_verified,
      updated_at = now();

  INSERT INTO public.user_profiles (user_id)
  VALUES (NEW.id)
  ON CONFLICT (user_id) DO NOTHING;

  INSERT INTO public.storage_account_deletion (user_id, state)
  VALUES (NEW.id, 'inactive')
  ON CONFLICT (user_id) DO NOTHING;

  SELECT default_quota_bytes
  INTO configured_quota
  FROM public.storage_quota_config
  WHERE id = 1;

  IF configured_quota IS NULL THEN
    RAISE EXCEPTION 'Storage quota configuration is missing';
  END IF;

  INSERT INTO public.storage_quotas (
    user_id,
    quota_bytes,
    used_bytes,
    reserved_bytes,
    grandfathered_over_quota
  )
  VALUES (NEW.id, configured_quota, 0, 0, false)
  ON CONFLICT (user_id) DO NOTHING;

  RETURN NEW;
END;
$$;

CREATE INDEX IF NOT EXISTS ix_storage_account_deletion_objects_normal
  ON public.storage_account_normal_deletion_objects(account_deletion_user_id, state);

CREATE INDEX IF NOT EXISTS ix_storage_account_deletion_objects_orphan
  ON public.storage_account_orphan_objects(account_deletion_user_id, state);

CREATE INDEX IF NOT EXISTS ix_storage_reconciliation_owner
  ON public.storage_reconciliation_receipts(owner_id, started_at DESC);

CREATE INDEX IF NOT EXISTS ix_storage_deletion_ready
  ON public.storage_deletion_outbox(state, next_attempt_at)
  WHERE state IN ('pending','retry_wait');

CREATE INDEX IF NOT EXISTS ix_storage_orphan_ready
  ON public.storage_orphan_cleanup(state, next_attempt_at)
  WHERE state IN ('pending','retry_wait');

CREATE OR REPLACE FUNCTION public.validate_storage_provider_operation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NEW.outbox_kind = 'none' THEN
    IF NEW.session_id IS NULL OR NEW.outbox_id IS NOT NULL THEN
      RAISE EXCEPTION 'Upload operation source is invalid';
    END IF;
  ELSIF NEW.outbox_kind = 'deletion' THEN
    IF NEW.session_id IS NOT NULL OR NEW.outbox_id IS NULL THEN
      RAISE EXCEPTION 'Deletion operation source is invalid';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM public.storage_deletion_outbox d
      WHERE d.id = NEW.outbox_id
        AND d.provider = NEW.provider
        AND d.object_key = NEW.object_key
    ) THEN
      RAISE EXCEPTION 'Deletion operation source mismatch';
    END IF;
  ELSIF NEW.outbox_kind = 'orphan' THEN
    IF NEW.session_id IS NOT NULL OR NEW.outbox_id IS NULL THEN
      RAISE EXCEPTION 'Orphan operation source is invalid';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM public.storage_orphan_cleanup o
      WHERE o.id = NEW.outbox_id
        AND o.provider = NEW.provider
        AND o.object_key = NEW.object_key
    ) THEN
      RAISE EXCEPTION 'Orphan operation source mismatch';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS validate_storage_provider_operation ON public.storage_provider_operations;
CREATE TRIGGER validate_storage_provider_operation
BEFORE INSERT OR UPDATE ON public.storage_provider_operations
FOR EACH ROW
EXECUTE FUNCTION public.validate_storage_provider_operation();

CREATE OR REPLACE FUNCTION public.validate_storage_provider_attempt()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  op public.storage_provider_operations%ROWTYPE;
  lifecycle public.storage_object_lifecycle%ROWTYPE;
BEGIN
  SELECT *
  INTO op
  FROM public.storage_provider_operations
  WHERE id = NEW.operation_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Logical provider operation missing';
  END IF;

  IF NEW.provider IS DISTINCT FROM op.provider
     OR NEW.object_key IS DISTINCT FROM op.object_key
     OR NEW.operation IS DISTINCT FROM op.operation
  THEN
    RAISE EXCEPTION 'Attempt mismatches logical operation';
  END IF;

  SELECT *
  INTO lifecycle
  FROM public.storage_object_lifecycle
  WHERE provider = NEW.provider
    AND object_key = NEW.object_key
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Lifecycle row missing';
  END IF;

  IF lifecycle.lease_generation IS DISTINCT FROM NEW.lifecycle_generation
     OR lifecycle.lease_token IS DISTINCT FROM NEW.lifecycle_token
     OR lifecycle.lease_owner IS DISTINCT FROM NEW.lease_owner
  THEN
    RAISE EXCEPTION 'Attempt lifecycle mismatch';
  END IF;

  IF NEW.attempt_number <>
     (
       SELECT COALESCE(max(attempt_number), 0) + 1
       FROM public.storage_provider_operation_attempts
       WHERE operation_id = NEW.operation_id
         AND id <> NEW.id
     )
  THEN
    RAISE EXCEPTION 'Attempt numbering mismatch';
  END IF;

  IF NEW.state IN ('started','running','unknown')
     AND EXISTS (
       SELECT 1
       FROM public.storage_provider_operation_attempts
       WHERE operation_id = NEW.operation_id
         AND id <> NEW.id
         AND state IN ('started','running','unknown')
     )
  THEN
    RAISE EXCEPTION 'Active provider attempt already exists';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS validate_storage_provider_attempt ON public.storage_provider_operation_attempts;
CREATE TRIGGER validate_storage_provider_attempt
BEFORE INSERT OR UPDATE ON public.storage_provider_operation_attempts
FOR EACH ROW
EXECUTE FUNCTION public.validate_storage_provider_attempt();

CREATE OR REPLACE FUNCTION public.record_provider_confirmed_success(
  p_operation_id UUID,
  p_attempt_id UUID
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  UPDATE public.storage_provider_operation_attempts
  SET state = 'confirmed_success',
      result_verified_at = now(),
      terminal_at = now(),
      updated_at = now()
  WHERE id = p_attempt_id
    AND operation_id = p_operation_id
    AND state IN ('started','running','unknown');

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Provider attempt transition failed';
  END IF;

  UPDATE public.storage_provider_operations
  SET state = 'confirmed_success',
      terminal_at = now(),
      updated_at = now()
  WHERE id = p_operation_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Provider operation transition failed';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.record_provider_confirmed_failure(
  p_operation_id UUID,
  p_attempt_id UUID,
  p_error TEXT
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  UPDATE public.storage_provider_operation_attempts
  SET state = 'confirmed_failure',
      last_error = p_error,
      terminal_at = now(),
      result_verified_at = now(),
      updated_at = now()
  WHERE id = p_attempt_id
    AND operation_id = p_operation_id
    AND state IN ('started','running','unknown');

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Provider attempt transition failed';
  END IF;

  UPDATE public.storage_provider_operations
  SET state = 'confirmed_failure',
      terminal_at = now(),
      updated_at = now()
  WHERE id = p_operation_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Provider operation transition failed';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.record_provider_unknown(
  p_operation_id UUID,
  p_attempt_id UUID,
  p_error TEXT
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  UPDATE public.storage_provider_operation_attempts
  SET state = 'unknown',
      last_error = p_error,
      heartbeat_at = now(),
      updated_at = now()
  WHERE id = p_attempt_id
    AND operation_id = p_operation_id
    AND state IN ('started','running');

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Provider attempt transition failed';
  END IF;

  UPDATE public.storage_provider_operations
  SET state = 'unknown',
      updated_at = now()
  WHERE id = p_operation_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Provider operation transition failed';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.retry_provider_queue(
  p_kind TEXT,
  p_queue_id BIGINT
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF p_kind = 'deletion' THEN
    UPDATE public.storage_deletion_outbox
    SET state = CASE
          WHEN attempt_count >= max_attempt_count THEN 'failed'
          ELSE 'retry_wait'
        END,
        next_attempt_at = CASE
          WHEN attempt_count >= max_attempt_count THEN NULL
          ELSE now() + make_interval(
            secs => LEAST(
              3600,
              30 * POWER(2, LEAST(attempt_count, 7))::INTEGER
            )
          )
        END,
        terminal_reason = CASE
          WHEN attempt_count >= max_attempt_count
          THEN 'retry_limit_reached'
          ELSE NULL
        END,
        failed_at = CASE
          WHEN attempt_count >= max_attempt_count THEN now()
          ELSE NULL
        END,
        lease_owner = NULL,
        lease_token = NULL,
        lease_until = NULL,
        updated_at = now()
    WHERE id = p_queue_id
      AND state = 'deleting';

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Deletion queue transition failed';
    END IF;
  ELSIF p_kind = 'orphan' THEN
    UPDATE public.storage_orphan_cleanup
    SET state = CASE
          WHEN attempt_count >= max_attempt_count THEN 'failed'
          ELSE 'retry_wait'
        END,
        next_attempt_at = CASE
          WHEN attempt_count >= max_attempt_count THEN NULL
          ELSE now() + make_interval(
            secs => LEAST(
              3600,
              30 * POWER(2, LEAST(attempt_count, 7))::INTEGER
            )
          )
        END,
        terminal_reason = CASE
          WHEN attempt_count >= max_attempt_count
          THEN 'retry_limit_reached'
          ELSE NULL
        END,
        failed_at = CASE
          WHEN attempt_count >= max_attempt_count THEN now()
          ELSE NULL
        END,
        lease_owner = NULL,
        lease_token = NULL,
        lease_until = NULL,
        updated_at = now()
    WHERE id = p_queue_id
      AND state = 'deleting';

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Orphan queue transition failed';
    END IF;
  ELSE
    RAISE EXCEPTION 'Invalid queue kind';
  END IF;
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
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  account public.storage_account_deletion%ROWTYPE;
  quota public.storage_quotas%ROWTYPE;
  existing_receipt public.storage_reconciliation_receipts%ROWTYPE;
  calculated BIGINT;
BEGIN
  SELECT *
  INTO account
  FROM public.storage_account_deletion
  WHERE user_id = p_owner_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Permanent account coordination missing';
  END IF;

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

  PERFORM 1
  FROM public.storage_object_lifecycle
  WHERE provider = p_provider
    AND object_key = ANY(p_object_keys)
  ORDER BY provider, object_key
  FOR UPDATE;

  PERFORM 1
  FROM public.storage_provider_operations
  WHERE provider = p_provider
    AND object_key = ANY(p_object_keys)
  ORDER BY id
  FOR UPDATE;

  PERFORM 1
  FROM public.storage_provider_operation_attempts
  WHERE provider = p_provider
    AND object_key = ANY(p_object_keys)
  ORDER BY id
  FOR UPDATE;

  SELECT *
  INTO quota
  FROM public.storage_quotas
  WHERE user_id = p_owner_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Quota row missing';
  END IF;

  PERFORM 1
  FROM public.storage_upload_sessions
  WHERE user_id = p_owner_id
  ORDER BY id
  FOR UPDATE;

  PERFORM 1
  FROM public.files
  WHERE owner_id = p_owner_id
  ORDER BY id
  FOR UPDATE;

  PERFORM 1
  FROM public.storage_usage_movements
  WHERE owner_id = p_owner_id
  ORDER BY id
  FOR UPDATE;

  PERFORM 1
  FROM public.storage_deletion_outbox
  WHERE owner_id = p_owner_id
  ORDER BY id
  FOR UPDATE;

  PERFORM 1
  FROM public.storage_orphan_cleanup
  WHERE provider = p_provider
    AND object_key = ANY(p_object_keys)
  ORDER BY id
  FOR UPDATE;

  SELECT *
  INTO existing_receipt
  FROM public.storage_reconciliation_receipts
  WHERE id = p_receipt_id
  FOR UPDATE;

  IF FOUND THEN
    IF existing_receipt.owner_id IS DISTINCT FROM p_owner_id
       OR existing_receipt.request_hash IS DISTINCT FROM p_request_hash
    THEN
      RAISE EXCEPTION 'Receipt reused for different input';
    END IF;
    IF existing_receipt.state = 'completed' THEN
      RETURN;
    END IF;
    IF existing_receipt.state = 'started' THEN
      RAISE EXCEPTION 'Reconciliation already active';
    END IF;
    IF existing_receipt.state IN ('failed','inconsistent') THEN
      RAISE EXCEPTION 'Use a new reconciliation receipt';
    END IF;
  ELSE
    INSERT INTO public.storage_reconciliation_receipts (
      id,
      owner_id,
      provider,
      object_key,
      request_hash,
      provider_listing_complete,
      state,
      started_at
    )
    VALUES (
      p_receipt_id,
      p_owner_id,
      p_provider,
      NULL,
      p_request_hash,
      p_provider_inventory_complete,
      'started',
      now()
    );
  END IF;

  PERFORM 1
  FROM public.storage_quota_config
  WHERE id = 1
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Quota configuration missing';
  END IF;

  IF NOT p_provider_inventory_complete THEN
    UPDATE public.storage_reconciliation_receipts
    SET provider_listing_complete = false,
        state = 'manual_required',
        reason = 'Provider inventory incomplete',
        completed_at = now()
    WHERE id = p_receipt_id
      AND state = 'started';
    RETURN;
  END IF;

  IF jsonb_typeof(p_inventory) <> 'array' THEN
    UPDATE public.storage_reconciliation_receipts
    SET provider_listing_complete = false,
        state = 'manual_required',
        reason = 'Invalid provider inventory',
        completed_at = now()
    WHERE id = p_receipt_id;
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM jsonb_array_elements(p_inventory) e
    WHERE e->>'provider' IS DISTINCT FROM p_provider
       OR e->>'object_key' IS NULL
       OR NOT (e->>'object_key' = ANY(p_object_keys))
       OR COALESCE((e->>'size_bytes')::BIGINT, -1) < 0
  ) THEN
    UPDATE public.storage_reconciliation_receipts
    SET provider_listing_complete = false,
        state = 'manual_required',
        reason = 'Invalid provider inventory entry',
        completed_at = now()
    WHERE id = p_receipt_id;
    RETURN;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.files f
    WHERE f.owner_id = p_owner_id
      AND f.deleted_at IS NULL
      AND NOT EXISTS (
        SELECT 1
        FROM jsonb_array_elements(p_inventory) e
        WHERE e->>'provider' = p_provider
          AND e->>'object_key' =
              COALESCE(f.provider_object_id, f.storage_key)
          AND (e->>'size_bytes')::BIGINT = f.size_bytes
      )
  ) THEN
    UPDATE public.storage_reconciliation_receipts
    SET provider_listing_complete = false,
        state = 'manual_required',
        reason = 'Provider inventory missing or mismatching live file',
        completed_at = now()
    WHERE id = p_receipt_id;
    RETURN;
  END IF;

  SELECT COALESCE(sum((e->>'size_bytes')::BIGINT), 0)::BIGINT
  INTO calculated
  FROM jsonb_array_elements(p_inventory) e
  WHERE EXISTS (
    SELECT 1
    FROM public.files f
    WHERE f.owner_id = p_owner_id
      AND f.deleted_at IS NULL
      AND COALESCE(f.provider_object_id, f.storage_key)
          = e->>'object_key'
  );

  UPDATE public.storage_reconciliation_receipts
  SET previous_used_bytes = quota.used_bytes,
      calculated_used_bytes = calculated,
      active_reserved_bytes = quota.reserved_bytes,
      provider_listing_complete = true,
      state = 'completed',
      completed_at = now()
  WHERE id = p_receipt_id
    AND state = 'started';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Reconciliation receipt transition failed';
  END IF;

  UPDATE public.storage_quotas
  SET used_bytes = calculated,
      grandfathered_over_quota =
        calculated + reserved_bytes > quota_bytes,
      updated_at = now()
  WHERE user_id = p_owner_id;

  INSERT INTO public.storage_usage_movements (
    source_type,
    source_id,
    owner_id,
    delta_bytes
  )
  VALUES (
    'reconciliation',
    p_receipt_id::text,
    p_owner_id,
    calculated - quota.used_bytes
  )
  ON CONFLICT (source_type, source_id) DO NOTHING;
END;
$$;

CREATE OR REPLACE FUNCTION public.cancel_account_uploads(
  p_user_id UUID
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  canceled_bytes BIGINT;
BEGIN
  PERFORM 1
  FROM public.storage_account_deletion
  WHERE user_id = p_user_id
    AND state IN ('starting','waiting','cleanup')
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invalid account deletion state';
  END IF;

  PERFORM 1
  FROM public.storage_account_normal_deletion_objects
  WHERE account_deletion_user_id = p_user_id
  ORDER BY outbox_id
  FOR UPDATE;

  PERFORM 1
  FROM public.storage_account_orphan_objects
  WHERE account_deletion_user_id = p_user_id
  ORDER BY orphan_id
  FOR UPDATE;

  PERFORM 1
  FROM public.storage_object_lifecycle l
  JOIN public.storage_upload_intents i
    ON i.provider = l.provider
   AND i.storage_key = l.object_key
  WHERE i.owner_id = p_user_id
    AND i.status IN ('pending','verifying')
  ORDER BY l.provider, l.object_key
  FOR UPDATE;

  PERFORM 1
  FROM public.storage_provider_operations o
  JOIN public.storage_upload_intents i
    ON i.id = o.session_id
  WHERE i.owner_id = p_user_id
    AND i.status IN ('pending','verifying')
  ORDER BY o.id
  FOR UPDATE;

  PERFORM 1
  FROM public.storage_provider_operation_attempts a
  JOIN public.storage_provider_operations o
    ON o.id = a.operation_id
  JOIN public.storage_upload_intents i
    ON i.id = o.session_id
  WHERE i.owner_id = p_user_id
    AND i.status IN ('pending','verifying')
  ORDER BY a.id
  FOR UPDATE;

  PERFORM 1
  FROM public.storage_quotas
  WHERE user_id = p_user_id
  FOR UPDATE;

  PERFORM 1
  FROM public.storage_upload_intents
  WHERE owner_id = p_user_id
    AND status IN ('pending','verifying')
  ORDER BY id
  FOR UPDATE;

  WITH canceled AS (
    UPDATE public.storage_upload_intents
    SET status = 'cancelled',
        reservation_released = true,
        updated_at = now()
    WHERE owner_id = p_user_id
      AND status IN ('pending','verifying')
      AND reservation_released = false
    RETURNING reserved_bytes
  )
  SELECT COALESCE(sum(reserved_bytes), 0)
  INTO canceled_bytes
  FROM canceled;

  UPDATE public.storage_quotas
  SET reserved_bytes =
          GREATEST(reserved_bytes - canceled_bytes, 0),
      updated_at = now()
  WHERE user_id = p_user_id;

  UPDATE public.storage_account_deletion
  SET state = 'waiting',
      updated_at = now()
  WHERE user_id = p_user_id
    AND state = 'starting';
END;
$$;

CREATE OR REPLACE FUNCTION public.start_storage_account_deletion(
  p_user_id UUID,
  p_worker_id TEXT,
  p_lease_seconds INTEGER
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  c public.storage_account_deletion%ROWTYPE;
BEGIN
  SELECT *
  INTO c
  FROM public.storage_account_deletion
  WHERE user_id = p_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Permanent account coordination missing';
  END IF;
  IF c.state NOT IN ('inactive','failed') THEN
    RAISE EXCEPTION 'Account deletion already in progress';
  END IF;

  UPDATE public.storage_account_deletion
  SET state = 'starting',
      lease_owner = p_worker_id,
      lease_generation = lease_generation + 1,
      lease_token = gen_random_uuid(),
      lease_until = now() + make_interval(secs => p_lease_seconds),
      terminal_reason = NULL,
      failed_at = NULL,
      updated_at = now()
  WHERE user_id = p_user_id
    AND state IN ('inactive','failed');
END;
$$;

CREATE OR REPLACE FUNCTION public.create_account_cleanup_work(
  p_user_id UUID
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  c public.storage_account_deletion%ROWTYPE;
BEGIN
  SELECT *
  INTO c
  FROM public.storage_account_deletion
  WHERE user_id = p_user_id
  FOR UPDATE;

  IF NOT FOUND OR c.state NOT IN ('starting','waiting') THEN
    RAISE EXCEPTION 'Invalid account cleanup state';
  END IF;

  PERFORM 1
  FROM public.storage_account_normal_deletion_objects
  WHERE account_deletion_user_id = p_user_id
  ORDER BY outbox_id
  FOR UPDATE;

  PERFORM 1
  FROM public.storage_account_orphan_objects
  WHERE account_deletion_user_id = p_user_id
  ORDER BY orphan_id
  FOR UPDATE;

  PERFORM 1
  FROM public.storage_object_lifecycle l
  JOIN public.storage_upload_intents i
    ON i.provider = l.provider
   AND i.storage_key = l.object_key
  WHERE i.owner_id = p_user_id
  ORDER BY l.provider, l.object_key
  FOR UPDATE;

  PERFORM 1
  FROM public.storage_upload_sessions
  WHERE user_id = p_user_id
  ORDER BY id
  FOR UPDATE;

  PERFORM 1
  FROM public.files
  WHERE owner_id = p_user_id
    AND deleted_at IS NULL
  ORDER BY id
  FOR UPDATE;

  INSERT INTO public.storage_deletion_outbox (
    file_id,
    owner_id,
    provider,
    object_key,
    size_bytes,
    state,
    next_attempt_at
  )
  SELECT
    f.id,
    f.owner_id,
    f.storage_provider,
    COALESCE(f.provider_object_id, f.storage_key),
    f.size_bytes,
    'pending',
    now()
  FROM public.files f
  WHERE f.owner_id = p_user_id
    AND f.deleted_at IS NULL
  ON CONFLICT (provider, object_key) DO NOTHING;

  INSERT INTO public.storage_account_normal_deletion_objects (
    account_deletion_user_id,
    outbox_id,
    provider,
    object_key,
    state
  )
  SELECT
    p_user_id,
    d.id,
    d.provider,
    d.object_key,
    'pending'
  FROM public.storage_deletion_outbox d
  WHERE d.owner_id = p_user_id
  ON CONFLICT (account_deletion_user_id, outbox_id) DO NOTHING;

  INSERT INTO public.storage_orphan_cleanup (
    provider,
    object_key,
    state,
    next_attempt_at
  )
  SELECT
    i.provider,
    i.storage_key,
    'pending',
    now()
  FROM public.storage_upload_intents i
  WHERE i.owner_id = p_user_id
    AND i.status = 'cancelled'
    AND NOT EXISTS (
      SELECT 1
      FROM public.files f
      WHERE f.deleted_at IS NULL
        AND f.storage_provider = i.provider
        AND COALESCE(f.provider_object_id, f.storage_key) = i.storage_key
    )
    AND NOT EXISTS (
      SELECT 1
      FROM public.storage_deletion_outbox d
      WHERE d.provider = i.provider
        AND d.object_key = i.storage_key
    )
  ON CONFLICT (provider, object_key) DO NOTHING;

  INSERT INTO public.storage_account_orphan_objects (
    account_deletion_user_id,
    orphan_id,
    provider,
    object_key,
    state
  )
  SELECT
    p_user_id,
    o.id,
    o.provider,
    o.object_key,
    'pending'
  FROM public.storage_orphan_cleanup o
  WHERE EXISTS (
    SELECT 1
    FROM public.storage_upload_intents i
    WHERE i.owner_id = p_user_id
      AND i.status = 'cancelled'
      AND i.provider = o.provider
      AND i.storage_key = o.object_key
  )
  ON CONFLICT (account_deletion_user_id, orphan_id) DO NOTHING;

  UPDATE public.storage_account_deletion
  SET state = 'cleanup',
      updated_at = now()
  WHERE user_id = p_user_id
    AND state IN ('starting','waiting');
END;
$$;

CREATE OR REPLACE FUNCTION public.complete_storage_account_deletion(
  p_user_id UUID
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM 1
  FROM public.storage_account_deletion
  WHERE user_id = p_user_id
    AND state = 'cleanup'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Account not in cleanup state';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.storage_upload_intents
    WHERE owner_id = p_user_id
      AND status IN ('pending','verifying')
  ) THEN
    RAISE EXCEPTION 'Active upload remains';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.files
    WHERE owner_id = p_user_id
      AND deleted_at IS NULL
  ) THEN
    RAISE EXCEPTION 'Live file remains';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.storage_quotas
    WHERE user_id = p_user_id
      AND (used_bytes <> 0 OR reserved_bytes <> 0)
  ) THEN
    RAISE EXCEPTION 'Account quota remains';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.storage_account_normal_deletion_objects n
    JOIN public.storage_deletion_outbox d ON d.id = n.outbox_id
    WHERE n.account_deletion_user_id = p_user_id
      AND (
        n.state <> 'completed'
        OR d.state IN ('pending','deleting','retry_wait')
      )
  ) THEN
    RAISE EXCEPTION 'Normal-deletion work remains';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.storage_account_orphan_objects o
    JOIN public.storage_orphan_cleanup q ON q.id = o.orphan_id
    WHERE o.account_deletion_user_id = p_user_id
      AND (
        o.state <> 'completed'
        OR q.state IN ('pending','deleting','retry_wait')
      )
  ) THEN
    RAISE EXCEPTION 'Orphan work remains';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.storage_provider_operations o
    JOIN public.storage_account_normal_deletion_objects n
      ON n.provider = o.provider
     AND n.object_key = o.object_key
    WHERE n.account_deletion_user_id = p_user_id
      AND o.state IN ('pending','claimed','running','unknown','recovery_required')
  ) THEN
    RAISE EXCEPTION 'Unresolved normal-deletion operation';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.storage_provider_operations o
    JOIN public.storage_account_orphan_objects oobj
      ON oobj.provider = o.provider
     AND oobj.object_key = o.object_key
    WHERE oobj.account_deletion_user_id = p_user_id
      AND o.state IN ('pending','claimed','running','unknown','recovery_required')
  ) THEN
    RAISE EXCEPTION 'Unresolved orphan operation';
  END IF;

  UPDATE public.storage_account_deletion
  SET state = 'completed',
      completed_at = now(),
      lease_owner = NULL,
      lease_token = NULL,
      lease_until = NULL,
      updated_at = now()
  WHERE user_id = p_user_id
    AND state = 'cleanup';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Account completion transition failed';
  END IF;

  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.claim_upload_lifecycle(
  p_session_id UUID,
  p_worker_id TEXT,
  p_lease_seconds INTEGER
)
RETURNS TABLE (
  provider TEXT,
  object_key TEXT,
  lease_generation BIGINT,
  lease_token UUID
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  intent public.storage_upload_intents%ROWTYPE;
BEGIN
  SELECT *
  INTO intent
  FROM public.storage_upload_intents
  WHERE id = p_session_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Upload intent not found';
  END IF;

  PERFORM 1
  FROM public.storage_account_deletion
  WHERE user_id = intent.owner_id
    AND state = 'inactive'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Account deletion blocks upload';
  END IF;

  PERFORM 1
  FROM public.storage_object_lifecycle
  WHERE provider = intent.provider
    AND object_key = intent.storage_key
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Lifecycle row missing';
  END IF;

  PERFORM 1
  FROM public.storage_provider_operations
  WHERE provider = intent.provider
    AND object_key = intent.storage_key
    AND state IN ('pending','claimed','running','unknown','recovery_required')
  FOR UPDATE;

  IF FOUND THEN
    RAISE EXCEPTION 'Unresolved provider operation';
  END IF;

  IF intent.status <> 'pending' THEN
    RETURN QUERY
    SELECT l.provider,
           l.object_key,
           l.lease_generation,
           l.lease_token
    FROM public.storage_object_lifecycle l
    WHERE l.provider = intent.provider
      AND l.object_key = intent.storage_key;
    RETURN;
  END IF;

  UPDATE public.storage_object_lifecycle
  SET state = 'active_upload',
      lease_owner = p_worker_id,
      lease_generation = lease_generation + 1,
      lease_token = gen_random_uuid(),
      lease_until = now() + make_interval(secs => p_lease_seconds),
      updated_at = now()
  WHERE provider = intent.provider
    AND object_key = intent.storage_key
    AND state = 'idle';

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Lifecycle unavailable';
  END IF;

  UPDATE public.storage_upload_intents
  SET status = 'verifying',
      updated_at = now()
  WHERE id = intent.id
    AND status = 'pending';

  RETURN QUERY
  SELECT l.provider,
         l.object_key,
         l.lease_generation,
         l.lease_token
  FROM public.storage_object_lifecycle l
  WHERE l.provider = intent.provider
    AND l.object_key = intent.storage_key;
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
DECLARE
  intent public.storage_upload_intents%ROWTYPE;
BEGIN
  SELECT *
  INTO intent
  FROM public.storage_upload_intents
  WHERE id = p_session_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Upload intent not found';
  END IF;

  PERFORM 1
  FROM public.storage_account_deletion
  WHERE user_id = intent.owner_id
    AND state = 'inactive'
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Account storage operations suspended';
  END IF;

  PERFORM 1
  FROM public.storage_object_lifecycle
  WHERE provider = intent.provider
    AND object_key = intent.storage_key
    AND state = 'active_upload'
    AND lease_owner = p_lease_owner
    AND lease_generation = p_lease_generation
    AND lease_token = p_lease_token
    AND lease_until > now()
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invalid lifecycle lease';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.storage_provider_operations
    WHERE provider = intent.provider
      AND object_key = intent.storage_key
      AND state IN ('pending','claimed','running','unknown','recovery_required')
    FOR UPDATE
  ) THEN
    RAISE EXCEPTION 'Active provider operation exists';
  END IF;

  INSERT INTO public.storage_provider_operations (
    id,
    session_id,
    outbox_kind,
    outbox_id,
    provider,
    object_key,
    operation,
    state
  )
  VALUES (
    p_operation_id,
    p_session_id,
    'none',
    NULL,
    intent.provider,
    intent.storage_key,
    'upload',
    'running'
  );

  INSERT INTO public.storage_provider_operation_attempts (
    id,
    operation_id,
    attempt_number,
    provider,
    object_key,
    operation,
    state,
    lifecycle_generation,
    lifecycle_token,
    lease_owner,
    lease_until,
    heartbeat_at,
    started_at
  )
  SELECT
    p_attempt_id,
    p_operation_id,
    1,
    intent.provider,
    intent.storage_key,
    'upload',
    'running',
    p_lease_generation,
    p_lease_token,
    p_lease_owner,
    now() + make_interval(secs => 300),
    now(),
    now();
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
  SELECT *
  INTO d
  FROM public.storage_deletion_outbox
  WHERE id = p_outbox_id
  FOR UPDATE;

  IF NOT FOUND
     OR d.state NOT IN ('pending','retry_wait')
     OR d.attempt_count >= d.max_attempt_count
     OR (
       d.next_attempt_at IS NOT NULL
       AND d.next_attempt_at > now()
     )
  THEN
    RETURN;
  END IF;

  PERFORM 1
  FROM public.storage_account_deletion
  WHERE user_id = d.owner_id
    AND state = 'inactive'
  FOR UPDATE;

  PERFORM 1
  FROM public.storage_object_lifecycle
  WHERE provider = d.provider
    AND object_key = d.object_key
  FOR UPDATE;

  IF EXISTS (
    SELECT 1
    FROM public.storage_provider_operations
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

  UPDATE public.storage_object_lifecycle
  SET state = 'normal_deletion',
      lease_owner = p_worker_id,
      lease_generation = storage_object_lifecycle.lease_generation + 1,
      lease_token = gen_random_uuid(),
      lease_until = now() + make_interval(secs => p_lease_seconds),
      updated_at = now()
  WHERE provider = d.provider
    AND object_key = d.object_key
    AND state = 'idle';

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
    id,
    session_id,
    outbox_kind,
    outbox_id,
    provider,
    object_key,
    operation,
    state
  )
  VALUES (
    op_id,
    NULL,
    'deletion',
    d.id,
    d.provider,
    d.object_key,
    'delete',
    'running'
  );

  INSERT INTO public.storage_provider_operation_attempts (
    id,
    operation_id,
    attempt_number,
    provider,
    object_key,
    operation,
    state,
    lifecycle_generation,
    lifecycle_token,
    lease_owner,
    lease_until,
    started_at
  )
  SELECT
    attempt_id,
    op_id,
    d.attempt_count + 1,
    d.provider,
    d.object_key,
    'delete',
    'running',
    l.lease_generation,
    l.lease_token,
    l.lease_owner,
    l.lease_until,
    now()
  FROM public.storage_object_lifecycle l
  WHERE l.provider = d.provider
    AND l.object_key = d.object_key;

  UPDATE public.storage_deletion_outbox
  SET state = 'deleting',
      provider_operation_id = op_id,
      provider_attempt_id = attempt_id,
      lease_owner = p_worker_id,
      lease_generation =
          (
            SELECT lease_generation
            FROM public.storage_object_lifecycle
            WHERE provider = d.provider
              AND object_key = d.object_key
          ),
      lease_token =
          (
            SELECT lease_token
            FROM public.storage_object_lifecycle
            WHERE provider = d.provider
              AND object_key = d.object_key
          ),
      lease_until =
          (
            SELECT lease_until
            FROM public.storage_object_lifecycle
            WHERE provider = d.provider
              AND object_key = d.object_key
          ),
      attempt_count = attempt_count + 1,
      next_attempt_at = NULL,
      updated_at = now()
  WHERE id = d.id
    AND state IN ('pending','retry_wait');

  RETURN QUERY
  SELECT
    op_id,
    attempt_id,
    l.lease_generation,
    l.lease_token
  FROM public.storage_object_lifecycle AS l
  WHERE l.provider = d.provider
    AND l.object_key = d.object_key;
END;
$$;

COMMIT;
