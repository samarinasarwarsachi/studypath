BEGIN;

CREATE TEMP TABLE migration_20261211_file_map ON COMMIT DROP AS
WITH canonical AS (
  SELECT sha256, size_bytes, min(id) AS canonical_id
  FROM public.files
  WHERE sha256 IS NOT NULL
    AND status = 'ready'
    AND deleted_at IS NULL
  GROUP BY sha256, size_bytes
)
SELECT f.id AS duplicate_id, c.canonical_id
FROM public.files AS f
JOIN canonical AS c
  ON c.sha256 = f.sha256
 AND c.size_bytes = f.size_bytes
WHERE f.id <> c.canonical_id
  AND f.deleted_at IS NULL;

UPDATE public.files AS canonical
SET upload_session_id = NULL
FROM migration_20261211_file_map AS m
JOIN public.files AS duplicate ON duplicate.id = m.duplicate_id
WHERE canonical.id = m.canonical_id
  AND duplicate.upload_session_id IS NOT NULL
  AND canonical.upload_session_id IS NOT DISTINCT FROM duplicate.upload_session_id;

UPDATE public.storage_deletion_outbox AS d
SET file_id = m.duplicate_id
FROM migration_20261211_file_map AS m
JOIN public.files AS duplicate ON duplicate.id = m.duplicate_id
WHERE d.file_id = m.canonical_id
  AND d.provider = duplicate.storage_provider
  AND d.object_key = COALESCE(duplicate.provider_object_id, duplicate.storage_key);

UPDATE public.storage_cleanup_queue AS q
SET file_id = m.duplicate_id
FROM migration_20261211_file_map AS m
JOIN public.files AS duplicate ON duplicate.id = m.duplicate_id
WHERE q.file_id = m.canonical_id
  AND q.provider = duplicate.storage_provider
  AND q.storage_key = COALESCE(duplicate.provider_object_id, duplicate.storage_key);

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
     OR p_verified_size > 20 * 1024 * 1024 THEN
    RAISE EXCEPTION 'Verified upload size invalid';
  END IF;
  IF p_original_name IS DISTINCT FROM intent.original_name
     OR p_mime_type IS DISTINCT FROM intent.mime_type THEN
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
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Upload file row missing';
  END IF;
  IF file.owner_id IS DISTINCT FROM intent.owner_id
     OR file.storage_provider IS DISTINCT FROM intent.provider
     OR file.size_bytes IS DISTINCT FROM p_verified_size
     OR file.upload_session_id IS DISTINCT FROM intent.id
     OR file.sha256 IS NULL
     OR lower(trim(file.sha256::text)) IS DISTINCT FROM normalized_sha256
     OR file.status NOT IN ('ready','quarantined') THEN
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

CREATE OR REPLACE FUNCTION public.resolve_global_file_deduplication(
  p_staged_file_id BIGINT,
  p_owner_id UUID,
  p_sha256 CHAR(64),
  p_upload_source_id TEXT,
  p_display_name TEXT DEFAULT NULL,
  p_mime_type TEXT DEFAULT NULL
)
RETURNS public.files
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  staged public.files%ROWTYPE;
  canonical public.files%ROWTYPE;
  intent public.storage_upload_intents%ROWTYPE;
  upload_session public.storage_upload_sessions%ROWTYPE;
  existing_movement public.storage_usage_movements%ROWTYPE;
  staged_size BIGINT;
  staged_sha256 CHAR(64);
  normalized_sha256 TEXT;
  movement_source_id TEXT;
  movement_delta BIGINT;
  source_found BOOLEAN := false;
BEGIN
  normalized_sha256 := lower(trim(p_sha256::text));
  IF normalized_sha256 IS NULL
     OR normalized_sha256 !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Invalid global file checksum';
  END IF;

  SELECT size_bytes, sha256
  INTO staged_size, staged_sha256
  FROM public.files
  WHERE id = p_staged_file_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Staged file not found';
  END IF;

  PERFORM pg_advisory_xact_lock(
    hashtext(normalized_sha256 || ':' || staged_size::text)
  );

  SELECT * INTO staged
  FROM public.files
  WHERE id = p_staged_file_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Staged file not found';
  END IF;
  IF staged.size_bytes IS DISTINCT FROM staged_size
     OR staged.sha256 IS DISTINCT FROM staged_sha256 THEN
    RAISE EXCEPTION 'Staged file changed while deduplicating';
  END IF;
  IF staged.owner_id IS DISTINCT FROM p_owner_id
     OR staged.deleted_at IS NOT NULL
     OR staged.status NOT IN ('ready','quarantined') THEN
    RAISE EXCEPTION 'Staged file ownership or status is invalid';
  END IF;
  IF staged.sha256 IS NOT NULL
     AND lower(trim(staged.sha256::text)) IS DISTINCT FROM normalized_sha256 THEN
    RAISE EXCEPTION 'Staged file checksum conflicts';
  END IF;

  SELECT * INTO canonical
  FROM public.files
  WHERE id <> staged.id
    AND sha256 = normalized_sha256
    AND size_bytes = staged.size_bytes
    AND status = 'ready'
    AND deleted_at IS NULL
  ORDER BY id
  LIMIT 1
  FOR UPDATE;

  IF p_upload_source_id IS NOT NULL THEN
    SELECT * INTO intent
    FROM public.storage_upload_intents
    WHERE id::text = p_upload_source_id;
    IF FOUND THEN
      source_found := true;
      IF intent.owner_id IS DISTINCT FROM p_owner_id
         OR intent.status <> 'finalized'
         OR intent.file_id IS NULL
         OR intent.expected_size_bytes IS DISTINCT FROM staged.size_bytes
         OR intent.verified_size_bytes IS DISTINCT FROM staged.size_bytes
         OR intent.storage_key IS DISTINCT FROM staged.storage_key
         OR intent.sha256 IS NULL
         OR staged.upload_session_id IS DISTINCT FROM intent.id
         OR (intent.file_id IS DISTINCT FROM staged.id
             AND (canonical.id IS NULL
               OR intent.file_id IS DISTINCT FROM canonical.id)) THEN
        RAISE EXCEPTION 'Upload intent is not finalized';
      END IF;
      IF lower(trim(intent.sha256::text)) IS DISTINCT FROM normalized_sha256 THEN
        RAISE EXCEPTION 'Upload intent checksum conflicts';
      END IF;
    END IF;

    SELECT * INTO upload_session
    FROM public.storage_upload_sessions
    WHERE id::text = p_upload_source_id;
    IF FOUND THEN
      source_found := true;
      IF upload_session.user_id IS DISTINCT FROM p_owner_id
         OR upload_session.expected_size_bytes IS DISTINCT FROM staged.size_bytes
         OR upload_session.expected_sha256 IS NULL
         OR upload_session.object_key IS DISTINCT FROM staged.storage_key
         OR upload_session.state NOT IN ('verifying','quarantined','finalized')
         OR upload_session.file_id IS NULL
         OR (staged.upload_session_id IS NOT NULL
             AND staged.upload_session_id IS DISTINCT FROM upload_session.id)
         OR (upload_session.file_id IS DISTINCT FROM staged.id
             AND (canonical.id IS NULL
               OR upload_session.file_id IS DISTINCT FROM canonical.id)) THEN
        RAISE EXCEPTION 'Upload session is not finalizable';
      END IF;
      IF lower(trim(upload_session.expected_sha256::text))
         IS DISTINCT FROM normalized_sha256 THEN
        RAISE EXCEPTION 'Upload session checksum conflicts';
      END IF;
    END IF;

    IF NOT source_found THEN
      RAISE EXCEPTION 'Upload source not found';
    END IF;
  END IF;

  IF canonical.id IS NOT NULL THEN
    UPDATE public.files
    SET status = 'quarantined'
    WHERE id = staged.id
      AND deleted_at IS NULL
      AND status IN ('ready','quarantined');

    INSERT INTO public.file_references(
      file_id, user_id, reference_kind, source_id, display_name, mime_type
    )
    VALUES(
      canonical.id, p_owner_id, 'upload', p_upload_source_id,
      COALESCE(p_display_name, staged.original_name),
      COALESCE(p_mime_type, staged.mime_type)
    )
    ON CONFLICT DO NOTHING;

    movement_source_id := COALESCE(p_upload_source_id, staged.id::text);
    movement_delta := NULL;
    INSERT INTO public.storage_usage_movements(
      source_type, source_id, owner_id, delta_bytes
    )
    VALUES(
      'deduplication',
      movement_source_id,
      p_owner_id,
      -staged.size_bytes
    )
    ON CONFLICT(source_type, source_id) DO NOTHING
    RETURNING delta_bytes INTO movement_delta;

    IF movement_delta IS NULL THEN
      SELECT *
      INTO existing_movement
      FROM public.storage_usage_movements
      WHERE source_type = 'deduplication'
        AND source_id = movement_source_id;
      IF NOT FOUND
         OR existing_movement.owner_id IS DISTINCT FROM p_owner_id
         OR existing_movement.delta_bytes IS DISTINCT FROM -staged.size_bytes THEN
        RAISE EXCEPTION 'Conflicting deduplication quota movement';
      END IF;
    ELSE
      UPDATE public.storage_quotas
      SET used_bytes = used_bytes + movement_delta,
          grandfathered_over_quota =
            used_bytes + movement_delta > quota_bytes,
          updated_at = now()
      WHERE user_id = p_owner_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'Storage quota row missing';
      END IF;
    END IF;

    INSERT INTO public.storage_deletion_outbox(
      file_id, owner_id, provider, object_key, size_bytes, state, next_attempt_at
    )
    SELECT staged.id, p_owner_id, staged.storage_provider,
           COALESCE(staged.provider_object_id, staged.storage_key),
           staged.size_bytes, 'pending', now()
    WHERE NOT EXISTS (
      SELECT 1 FROM public.files other
      WHERE other.id <> staged.id
        AND other.deleted_at IS NULL
        AND other.storage_provider = staged.storage_provider
        AND COALESCE(other.provider_object_id, other.storage_key) =
          COALESCE(staged.provider_object_id, staged.storage_key)
    )
      AND NOT public.file_has_protected_reference(staged.id, p_owner_id)
    ON CONFLICT (provider, object_key) DO NOTHING;

    DELETE FROM public.storage_scan_jobs
    WHERE file_id = staged.id;

    IF intent.id IS NOT NULL THEN
      UPDATE public.storage_upload_intents
      SET file_id = canonical.id,
          sha256 = normalized_sha256,
          updated_at = now()
      WHERE id = intent.id;
    END IF;
    IF upload_session.id IS NOT NULL THEN
      UPDATE public.storage_upload_sessions
      SET file_id = canonical.id,
          state = 'finalized',
          completed_at = COALESCE(completed_at, now()),
          updated_at = now()
      WHERE id = upload_session.id
        AND state IN ('verifying','quarantined','finalized');
    END IF;

    RETURN canonical;
  END IF;

  UPDATE public.files
  SET sha256 = normalized_sha256,
      verified_at = COALESCE(verified_at, now()),
      status = 'ready'
  WHERE id = staged.id
    AND deleted_at IS NULL
    AND status IN ('ready','quarantined')
  RETURNING * INTO staged;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Staged file is not ready';
  END IF;

  INSERT INTO public.file_references(
    file_id, user_id, reference_kind, source_id, display_name, mime_type
  )
  VALUES(
    staged.id, p_owner_id, 'upload', p_upload_source_id,
    COALESCE(p_display_name, staged.original_name),
    COALESCE(p_mime_type, staged.mime_type)
  )
  ON CONFLICT DO NOTHING;

  IF intent.id IS NOT NULL THEN
    UPDATE public.storage_upload_intents
    SET file_id = staged.id,
        sha256 = normalized_sha256,
        updated_at = now()
    WHERE id = intent.id;
  END IF;
  IF upload_session.id IS NOT NULL THEN
    UPDATE public.storage_upload_sessions
    SET file_id = staged.id,
        state = 'finalized',
        completed_at = COALESCE(completed_at, now()),
        updated_at = now()
    WHERE id = upload_session.id
      AND state IN ('verifying','quarantined','finalized');
  END IF;

  RETURN staged;
END;
$$;

REVOKE ALL ON FUNCTION public.resolve_global_file_deduplication(
  BIGINT, UUID, CHAR(64), TEXT, TEXT, TEXT
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.resolve_global_file_deduplication(
  BIGINT, UUID, CHAR(64), TEXT, TEXT, TEXT
) TO service_role;

COMMIT;
