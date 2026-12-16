BEGIN;

CREATE TABLE IF NOT EXISTS public.file_references (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  file_id BIGINT NOT NULL REFERENCES public.files(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  reference_kind TEXT NOT NULL CHECK (reference_kind IN (
    'upload','dm','library','note','avatar','question','resource_request'
  )),
  source_id TEXT,
  display_name TEXT,
  mime_type TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.file_references
  ADD COLUMN IF NOT EXISTS display_name TEXT,
  ADD COLUMN IF NOT EXISTS mime_type TEXT;

ALTER TABLE public.file_references
  DROP CONSTRAINT IF EXISTS file_references_file_id_user_id_reference_kind_source_id_key;

CREATE INDEX IF NOT EXISTS ix_file_references_user
  ON public.file_references(user_id, file_id);
CREATE INDEX IF NOT EXISTS ix_file_references_file
  ON public.file_references(file_id);

ALTER TABLE public.storage_usage_movements
  DROP CONSTRAINT IF EXISTS storage_usage_movements_source_type_check;
ALTER TABLE public.storage_usage_movements
  ADD CONSTRAINT storage_usage_movements_source_type_check
  CHECK (source_type IN (
    'upload','deletion','reconciliation','account_cleanup','deduplication'
  ));

CREATE OR REPLACE FUNCTION public.file_has_protected_reference(
  p_file_id BIGINT,
  p_owner_id UUID
)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT
    EXISTS (
      SELECT 1 FROM public.file_references r
      WHERE r.file_id = p_file_id
        AND (p_owner_id IS NULL OR r.user_id <> p_owner_id)
    )
    OR EXISTS (
      SELECT 1 FROM public.user_resources ur
      WHERE ur.file_id = p_file_id
        AND (p_owner_id IS NULL OR ur.user_id <> p_owner_id)
    )
    OR EXISTS (
      SELECT 1 FROM public.notes n
      JOIN public.note_collections c ON c.id = n.collection_id
      WHERE n.file_id = p_file_id
        AND (p_owner_id IS NULL OR c.user_id <> p_owner_id)
    )
    OR EXISTS (
  SELECT 1 FROM public.messages m
  WHERE m.file_id = p_file_id
    AND NOT COALESCE(m.is_removed, false)
)
    OR EXISTS (
      SELECT 1 FROM public.questions q
      WHERE q.attachment_file_id = p_file_id
        AND NOT COALESCE(q.is_removed, false)
        AND (p_owner_id IS NULL OR q.author_id <> p_owner_id)
    )
    OR EXISTS (
      SELECT 1 FROM public.user_profiles p
      WHERE p.avatar_file_id = p_file_id
        AND (p_owner_id IS NULL OR p.user_id <> p_owner_id)
    )
    OR EXISTS (
      SELECT 1 FROM public.storage_upload_intents i
      WHERE i.file_id = p_file_id
        AND (p_owner_id IS NULL OR i.owner_id <> p_owner_id)
    )
    OR EXISTS (
      SELECT 1 FROM public.storage_upload_sessions s
      WHERE s.file_id = p_file_id
        AND (p_owner_id IS NULL OR s.user_id <> p_owner_id)
    )
$$;


CREATE OR REPLACE FUNCTION public.preserve_shared_canonical_file()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  file_owner UUID;
  file_size BIGINT;
  movement_delta BIGINT;
  existing_movement public.storage_usage_movements%ROWTYPE;
  detach_delta BIGINT;
BEGIN
  IF NEW.file_id IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT f.owner_id, f.size_bytes
  INTO file_owner, file_size
  FROM public.files f
  WHERE f.id = NEW.file_id
  FOR UPDATE;

  IF NOT FOUND
     OR NOT public.file_has_protected_reference(NEW.file_id, file_owner) THEN
    RETURN NEW;
  END IF;

  IF file_owner IS NOT NULL THEN
    detach_delta := -file_size;

    SELECT *
    INTO existing_movement
    FROM public.storage_usage_movements
    WHERE source_type = 'deduplication'
      AND source_id IN (
        'migration-019:' || NEW.file_id::text,
        (
          SELECT f.upload_session_id::text
          FROM public.files f
          WHERE f.id = NEW.file_id
        ),
        NEW.file_id::text
      )
    ORDER BY id
    LIMIT 1
    FOR UPDATE;

    IF FOUND THEN
      IF existing_movement.owner_id IS DISTINCT FROM file_owner
         OR existing_movement.delta_bytes IS DISTINCT FROM -file_size THEN
        RAISE EXCEPTION 'Conflicting deduplication quota movement';
      END IF;

      detach_delta := 0;
    END IF;

    movement_delta := NULL;

    INSERT INTO public.storage_usage_movements(
      source_type, source_id, owner_id, delta_bytes
    )
    VALUES(
      'deletion',
      'owner-detach:' || NEW.file_id::text,
      file_owner,
      detach_delta
    )
    ON CONFLICT(source_type, source_id) DO NOTHING
    RETURNING delta_bytes INTO movement_delta;

    IF movement_delta IS NULL THEN
      SELECT *
      INTO existing_movement
      FROM public.storage_usage_movements
      WHERE source_type = 'deletion'
        AND source_id = 'owner-detach:' || NEW.file_id::text
      FOR UPDATE;

      IF NOT FOUND
         OR existing_movement.owner_id IS DISTINCT FROM file_owner
         OR existing_movement.delta_bytes IS DISTINCT FROM detach_delta THEN
        RAISE EXCEPTION 'Conflicting owner-detach quota movement';
      END IF;
    END IF;

    IF movement_delta IS NOT NULL AND movement_delta <> 0 THEN
      UPDATE public.storage_quotas
      SET used_bytes = used_bytes + movement_delta,
          grandfathered_over_quota =
            used_bytes + movement_delta > quota_bytes,
          updated_at = now()
      WHERE user_id = file_owner;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'Storage quota row missing';
      END IF;
    END IF;

    UPDATE public.files
    SET owner_id = NULL
    WHERE id = NEW.file_id
      AND owner_id = file_owner;
  END IF;

  RETURN NULL;
END;
$$;


DROP TRIGGER IF EXISTS preserve_shared_canonical_file_on_deletion
  ON public.storage_deletion_outbox;
CREATE TRIGGER preserve_shared_canonical_file_on_deletion
BEFORE INSERT ON public.storage_deletion_outbox
FOR EACH ROW EXECUTE FUNCTION public.preserve_shared_canonical_file();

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
  movement_delta BIGINT;
  dedup_movement public.storage_usage_movements%ROWTYPE;
  deletion_delta BIGINT;
BEGIN
  SELECT * INTO d FROM public.storage_deletion_outbox
  WHERE id = p_outbox_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Deletion outbox not found';
  END IF;
  IF d.state = 'completed' THEN
    RETURN;
  END IF;
  IF d.state <> 'deleting'
     OR d.lease_owner IS DISTINCT FROM p_lease_owner
     OR d.lease_generation IS DISTINCT FROM p_lease_generation
     OR d.lease_token IS DISTINCT FROM p_lease_token THEN
    RAISE EXCEPTION 'Stale deletion lease';
  END IF;

  PERFORM 1 FROM public.storage_object_lifecycle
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

  SELECT * INTO op FROM public.storage_provider_operations
  WHERE id = p_operation_id FOR UPDATE;
  IF NOT FOUND
     OR op.state <> 'confirmed_success'
     OR op.outbox_kind <> 'deletion'
     OR op.outbox_id IS DISTINCT FROM d.id
     OR op.provider IS DISTINCT FROM d.provider
     OR op.object_key IS DISTINCT FROM d.object_key
     OR op.operation <> 'delete' THEN
    RAISE EXCEPTION 'Deletion provider result not confirmed';
  END IF;

  SELECT * INTO attempt FROM public.storage_provider_operation_attempts
  WHERE id = p_attempt_id FOR UPDATE;
  IF NOT FOUND
     OR attempt.operation_id IS DISTINCT FROM op.id
     OR attempt.state <> 'confirmed_success'
     OR attempt.provider IS DISTINCT FROM d.provider
     OR attempt.object_key IS DISTINCT FROM d.object_key
     OR attempt.operation <> 'delete'
     OR attempt.lifecycle_generation IS DISTINCT FROM d.lease_generation
     OR attempt.lifecycle_token IS DISTINCT FROM d.lease_token
     OR attempt.lease_owner IS DISTINCT FROM d.lease_owner THEN
    RAISE EXCEPTION 'Deletion attempt not confirmed';
  END IF;

  SELECT * INTO f FROM public.files WHERE id = d.file_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Deletion file missing';
  END IF;
  IF f.deleted_at IS NULL THEN
    IF f.owner_id IS DISTINCT FROM d.owner_id
       OR f.storage_provider IS DISTINCT FROM d.provider
       OR COALESCE(f.provider_object_id, f.storage_key) IS DISTINCT FROM d.object_key
       OR f.size_bytes IS DISTINCT FROM d.size_bytes THEN
      RAISE EXCEPTION 'Deletion/file mismatch';
    END IF;

        SELECT *
    INTO dedup_movement
    FROM public.storage_usage_movements
    WHERE source_type = 'deduplication'
      AND source_id IN (
        'migration-019:' || f.id::text,
        f.upload_session_id::text,
        f.id::text
      )
    ORDER BY id
    LIMIT 1
    FOR UPDATE;

    deletion_delta := -d.size_bytes;

    IF FOUND THEN
      IF dedup_movement.owner_id IS DISTINCT FROM d.owner_id
         OR dedup_movement.delta_bytes IS DISTINCT FROM -d.size_bytes THEN
        RAISE EXCEPTION 'Conflicting deduplication quota movement';
      END IF;

      deletion_delta := 0;
    END IF;

    movement_delta := NULL;

    INSERT INTO public.storage_usage_movements(
      source_type, source_id, owner_id, delta_bytes
    )
    VALUES(
      'deletion', d.id::text, d.owner_id, deletion_delta
    )
    ON CONFLICT(source_type, source_id) DO NOTHING
    RETURNING delta_bytes INTO movement_delta;

    IF movement_delta IS NULL THEN
      SELECT *
      INTO dedup_movement
      FROM public.storage_usage_movements
      WHERE source_type = 'deletion'
        AND source_id = d.id::text
      FOR UPDATE;

      IF NOT FOUND
         OR dedup_movement.owner_id IS DISTINCT FROM d.owner_id
         OR dedup_movement.delta_bytes IS DISTINCT FROM deletion_delta THEN
        RAISE EXCEPTION 'Conflicting deletion quota movement';
      END IF;
    END IF;
    IF d.owner_id IS NOT NULL AND movement_delta IS NOT NULL THEN
      UPDATE public.storage_quotas
      SET used_bytes = used_bytes + movement_delta,
          grandfathered_over_quota =
            used_bytes + movement_delta > quota_bytes,
          updated_at = now()
      WHERE user_id = d.owner_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'Storage quota row missing';
      END IF;
    END IF;

    PERFORM set_config('studypath.deletion_outbox_id', d.id::text, true);
    PERFORM set_config('studypath.deletion_operation_id', op.id::text, true);
    PERFORM set_config('studypath.deletion_attempt_id', attempt.id::text, true);

    UPDATE public.files
    SET deleted_at = now()
    WHERE id = f.id
      AND deleted_at IS NULL;
  END IF;

  UPDATE public.storage_deletion_outbox
  SET state = 'completed',
      completed_at = now(),
      lease_owner = NULL,
      lease_token = NULL,
      lease_until = NULL,
      next_attempt_at = NULL,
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
    AND object_key = d.object_key;
END;
$$;

UPDATE public.files
SET sha256 = lower(trim(sha256::text))
WHERE sha256 IS NOT NULL
  AND trim(sha256::text) ~* '^[0-9a-f]{64}$';

CREATE TEMP TABLE migration_019_quarantine_map ON COMMIT DROP AS
WITH ranked AS (
  SELECT
    f.id,
    first_value(f.id) OVER (
      PARTITION BY f.sha256, f.size_bytes
      ORDER BY f.id
    ) AS canonical_id
  FROM public.files f
  WHERE f.sha256 IS NOT NULL
    AND f.status = 'ready'
    AND f.deleted_at IS NULL
)
SELECT id AS duplicate_id, canonical_id
FROM ranked
WHERE id <> canonical_id;

CREATE INDEX migration_019_quarantine_map_duplicate
  ON migration_019_quarantine_map(duplicate_id);

UPDATE public.files AS duplicate
SET status = 'quarantined'
FROM migration_019_quarantine_map m
WHERE duplicate.id = m.duplicate_id
  AND duplicate.deleted_at IS NULL
  AND duplicate.status = 'ready';

CREATE TEMP TABLE migration_019_file_map ON COMMIT DROP AS
SELECT
  q.duplicate_id,
  q.canonical_id
FROM migration_019_quarantine_map q
JOIN public.files canonical
  ON canonical.id = q.canonical_id
WHERE canonical.status = 'ready'
  AND canonical.deleted_at IS NULL
  AND NOT EXISTS (
    SELECT 1
    FROM public.storage_deletion_outbox d
    WHERE d.file_id = canonical.id
       OR (
         d.provider = canonical.storage_provider
         AND d.object_key = COALESCE(
           canonical.provider_object_id,
           canonical.storage_key
         )
       )
  );


CREATE INDEX migration_019_file_map_duplicate
  ON migration_019_file_map(duplicate_id);

UPDATE public.files AS duplicate
SET status = 'quarantined'
FROM migration_019_file_map m
WHERE duplicate.id = m.duplicate_id
  AND duplicate.deleted_at IS NULL
  AND duplicate.status = 'ready';

DO $migration$
DECLARE
  duplicate public.files%ROWTYPE;
  existing_movement public.storage_usage_movements%ROWTYPE;
  movement_inserted BOOLEAN;
BEGIN
  FOR duplicate IN
    SELECT f.*
    FROM public.files AS f
    JOIN migration_019_file_map AS m ON m.duplicate_id = f.id
    ORDER BY f.id
  LOOP
    movement_inserted := false;
    INSERT INTO public.storage_usage_movements(
      source_type, source_id, owner_id, delta_bytes
    )
    VALUES(
      'deduplication',
      'migration-019:' || duplicate.id::text,
      duplicate.owner_id,
      -duplicate.size_bytes
    )
    ON CONFLICT(source_type, source_id) DO NOTHING
    RETURNING * INTO existing_movement;

    IF FOUND THEN
      movement_inserted := true;
    ELSE
      SELECT *
      INTO existing_movement
      FROM public.storage_usage_movements
      WHERE source_type = 'deduplication'
        AND source_id = 'migration-019:' || duplicate.id::text;
      IF NOT FOUND
         OR existing_movement.owner_id IS DISTINCT FROM duplicate.owner_id
         OR existing_movement.delta_bytes IS DISTINCT FROM -duplicate.size_bytes THEN
        RAISE EXCEPTION 'Conflicting deduplication quota movement';
      END IF;
    END IF;

    IF movement_inserted AND duplicate.owner_id IS NOT NULL THEN
      UPDATE public.storage_quotas
      SET used_bytes = used_bytes + existing_movement.delta_bytes,
          grandfathered_over_quota =
            used_bytes + existing_movement.delta_bytes > quota_bytes,
          updated_at = now()
      WHERE user_id = duplicate.owner_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'Storage quota row missing';
      END IF;
    END IF;
  END LOOP;
END;
$migration$;

INSERT INTO public.file_references(file_id, user_id, reference_kind)
SELECT f.id, f.owner_id, 'upload'
FROM public.files f
WHERE f.owner_id IS NOT NULL
  AND f.deleted_at IS NULL
    AND NOT EXISTS (
    SELECT 1
    FROM public.storage_deletion_outbox d
    WHERE d.file_id = f.id
  )
  AND NOT EXISTS (
    SELECT 1 FROM public.file_references r
    WHERE r.file_id = f.id
      AND r.user_id = f.owner_id
      AND r.reference_kind = 'upload'
      AND r.source_id IS NULL
  );

UPDATE public.file_references r
SET display_name = f.original_name,
    mime_type = f.mime_type
FROM public.files f
WHERE r.file_id = f.id
  AND r.display_name IS NULL;

UPDATE public.user_resources AS ur
SET file_id = m.canonical_id
FROM migration_019_file_map m
WHERE ur.file_id = m.duplicate_id;

UPDATE public.notes AS n
SET file_id = m.canonical_id
FROM migration_019_file_map m
WHERE n.file_id = m.duplicate_id;

UPDATE public.messages AS msg
SET file_id = m.canonical_id
FROM migration_019_file_map m
WHERE msg.file_id = m.duplicate_id;

UPDATE public.questions AS q
SET attachment_file_id = m.canonical_id
FROM migration_019_file_map m
WHERE q.attachment_file_id = m.duplicate_id;

UPDATE public.user_profiles AS p
SET avatar_file_id = m.canonical_id
FROM migration_019_file_map m
WHERE p.avatar_file_id = m.duplicate_id;


UPDATE public.storage_upload_intents AS i
SET file_id = m.canonical_id
FROM migration_019_file_map m
WHERE i.file_id = m.duplicate_id
  AND NOT EXISTS (
    SELECT 1
    FROM public.storage_upload_intents AS existing
    WHERE existing.file_id = m.canonical_id
      AND existing.id <> i.id
  );


UPDATE public.storage_upload_sessions AS s
SET file_id = m.canonical_id
FROM migration_019_file_map m
WHERE s.file_id = m.duplicate_id;

UPDATE public.storage_deletion_outbox AS d
SET file_id = m.canonical_id
FROM migration_019_file_map m
JOIN public.files canonical ON canonical.id = m.canonical_id
WHERE d.file_id = m.duplicate_id
  AND d.provider = canonical.storage_provider
  AND d.object_key = COALESCE(canonical.provider_object_id, canonical.storage_key);

UPDATE public.storage_cleanup_queue AS q
SET file_id = m.canonical_id
FROM migration_019_file_map m
JOIN public.files canonical ON canonical.id = m.canonical_id
WHERE q.file_id = m.duplicate_id
  AND q.provider = canonical.storage_provider
  AND q.storage_key = COALESCE(canonical.provider_object_id, canonical.storage_key);

UPDATE public.storage_scan_jobs AS canonical
SET expected_sha256 = COALESCE(canonical.expected_sha256, duplicate.expected_sha256)
FROM migration_019_file_map m
JOIN public.storage_scan_jobs duplicate ON duplicate.file_id = m.duplicate_id
WHERE canonical.file_id = m.canonical_id;

DELETE FROM public.storage_scan_jobs AS duplicate
USING migration_019_file_map m
WHERE duplicate.file_id = m.duplicate_id
  AND EXISTS (
    SELECT 1 FROM public.storage_scan_jobs canonical
    WHERE canonical.file_id = m.canonical_id
  );

UPDATE public.storage_scan_jobs AS duplicate
SET file_id = m.canonical_id
FROM migration_019_file_map m
WHERE duplicate.file_id = m.duplicate_id
  AND NOT EXISTS (
    SELECT 1 FROM public.storage_scan_jobs canonical
    WHERE canonical.file_id = m.canonical_id
  );

UPDATE public.file_references AS r
SET file_id = m.canonical_id
FROM migration_019_file_map m
WHERE r.file_id = m.duplicate_id;

WITH ranked AS (
  SELECT r.id,
         row_number() OVER (
           PARTITION BY r.file_id, r.user_id, r.reference_kind, r.source_id
           ORDER BY r.id
         ) AS duplicate_number
  FROM public.file_references r
)
UPDATE public.file_references AS r
SET display_name = COALESCE(
      r.display_name,
      (
        SELECT min(d.display_name)
        FROM public.file_references d
        WHERE d.file_id = r.file_id
          AND d.user_id = r.user_id
          AND d.reference_kind = r.reference_kind
          AND d.source_id IS NOT DISTINCT FROM r.source_id
      )
    ),
    mime_type = COALESCE(
      r.mime_type,
      (
        SELECT min(d.mime_type)
        FROM public.file_references d
        WHERE d.file_id = r.file_id
          AND d.user_id = r.user_id
          AND d.reference_kind = r.reference_kind
          AND d.source_id IS NOT DISTINCT FROM r.source_id
      )
    )
FROM ranked k
WHERE r.id = k.id
  AND k.duplicate_number = 1;

WITH ranked AS (
  SELECT r.id,
         row_number() OVER (
           PARTITION BY r.file_id, r.user_id, r.reference_kind, r.source_id
           ORDER BY r.id
         ) AS duplicate_number
  FROM public.file_references r
)
DELETE FROM public.file_references r
USING ranked k
WHERE r.id = k.id
  AND k.duplicate_number > 1;

INSERT INTO public.file_references(
  file_id, user_id, reference_kind, source_id, display_name, mime_type
)
SELECT ur.file_id, ur.user_id, 'library', ur.resource_id::text,
       f.original_name, f.mime_type
FROM public.user_resources ur
JOIN public.files f ON f.id = ur.file_id
WHERE ur.file_id IS NOT NULL
  AND NOT EXISTS (
    SELECT 1
    FROM public.storage_deletion_outbox d
    WHERE d.file_id = ur.file_id
  )
  AND NOT EXISTS (
    SELECT 1 FROM public.file_references r
    WHERE r.file_id = ur.file_id
      AND r.user_id = ur.user_id
      AND r.reference_kind = 'library'
      AND r.source_id IS NOT DISTINCT FROM ur.resource_id::text
  );

INSERT INTO public.file_references(
  file_id, user_id, reference_kind, source_id, display_name, mime_type
)
SELECT n.file_id, c.user_id, 'note', n.id::text,
       f.original_name, f.mime_type
FROM public.notes n
JOIN public.note_collections c ON c.id = n.collection_id
JOIN public.files f ON f.id = n.file_id
WHERE n.file_id IS NOT NULL
  AND NOT EXISTS (
    SELECT 1
    FROM public.storage_deletion_outbox d
    WHERE d.file_id = n.file_id
  )
  AND NOT EXISTS (
    SELECT 1 FROM public.file_references r
    WHERE r.file_id = n.file_id
      AND r.user_id = c.user_id
      AND r.reference_kind = 'note'
      AND r.source_id IS NOT DISTINCT FROM n.id::text
  );

INSERT INTO public.file_references(
  file_id, user_id, reference_kind, source_id, display_name, mime_type
)
SELECT m.file_id, m.sender_id, 'dm', m.id::text,
       f.original_name, f.mime_type
FROM public.messages m
JOIN public.files f ON f.id = m.file_id
WHERE m.file_id IS NOT NULL
  AND NOT COALESCE(m.is_removed, false)
  AND NOT EXISTS (
    SELECT 1
    FROM public.storage_deletion_outbox d
    WHERE d.file_id = m.file_id
  )
  AND NOT EXISTS (
    SELECT 1 FROM public.file_references r
    WHERE r.file_id = m.file_id
      AND r.user_id = m.sender_id
      AND r.reference_kind = 'dm'
      AND r.source_id IS NOT DISTINCT FROM m.id::text
  )
UNION
SELECT m.file_id,
       CASE WHEN c.user_low_id = m.sender_id THEN c.user_high_id ELSE c.user_low_id END,
       'dm', m.id::text, f.original_name, f.mime_type
FROM public.messages m
JOIN public.conversations c ON c.id = m.conversation_id
JOIN public.files f ON f.id = m.file_id
WHERE m.file_id IS NOT NULL
  AND NOT COALESCE(m.is_removed, false)
  AND NOT EXISTS (
    SELECT 1
    FROM public.storage_deletion_outbox d
    WHERE d.file_id = m.file_id
  )
  AND NOT EXISTS (
    SELECT 1 FROM public.file_references r
    WHERE r.file_id = m.file_id
      AND r.user_id =
        CASE WHEN c.user_low_id = m.sender_id THEN c.user_high_id ELSE c.user_low_id END
      AND r.reference_kind = 'dm'
      AND r.source_id IS NOT DISTINCT FROM m.id::text
  );

INSERT INTO public.file_references(
  file_id, user_id, reference_kind, source_id, display_name, mime_type
)
SELECT p.avatar_file_id, p.user_id, 'avatar', p.user_id::text,
       f.original_name, f.mime_type
FROM public.user_profiles p
JOIN public.files f ON f.id = p.avatar_file_id
WHERE p.avatar_file_id IS NOT NULL
  AND NOT EXISTS (
    SELECT 1
    FROM public.storage_deletion_outbox d
    WHERE d.file_id = p.avatar_file_id
  )
  AND NOT EXISTS (
    SELECT 1 FROM public.file_references r
    WHERE r.file_id = p.avatar_file_id
      AND r.user_id = p.user_id
      AND r.reference_kind = 'avatar'
      AND r.source_id IS NOT DISTINCT FROM p.user_id::text
  );

INSERT INTO public.file_references(
  file_id, user_id, reference_kind, source_id, display_name, mime_type
)
SELECT q.attachment_file_id, q.author_id, 'question', q.id::text,
       f.original_name, f.mime_type
FROM public.questions q
JOIN public.files f ON f.id = q.attachment_file_id
WHERE q.attachment_file_id IS NOT NULL
  AND NOT COALESCE(q.is_removed, false)
  AND NOT EXISTS (
    SELECT 1
    FROM public.storage_deletion_outbox d
    WHERE d.file_id = q.attachment_file_id
  )
  AND NOT EXISTS (
    SELECT 1 FROM public.file_references r
    WHERE r.file_id = q.attachment_file_id
      AND r.user_id = q.author_id
      AND r.reference_kind = 'question'
      AND r.source_id IS NOT DISTINCT FROM q.id::text
  );

INSERT INTO public.file_references(
  file_id, user_id, reference_kind, source_id, display_name, mime_type
)
SELECT m.file_id, rr.requester_id, 'resource_request', rr.id::text,
       f.original_name, f.mime_type
FROM public.resource_requests rr
JOIN public.messages m ON m.id = rr.delivered_message_id
JOIN public.files f ON f.id = m.file_id
WHERE m.file_id IS NOT NULL
  AND NOT EXISTS (
    SELECT 1
    FROM public.storage_deletion_outbox d
    WHERE d.file_id = m.file_id
  )
  AND NOT EXISTS (
    SELECT 1 FROM public.file_references r
    WHERE r.file_id = m.file_id
      AND r.user_id = rr.requester_id
      AND r.reference_kind = 'resource_request'
      AND r.source_id IS NOT DISTINCT FROM rr.id::text
  )
UNION
SELECT m.file_id, rr.owner_id, 'resource_request', rr.id::text,
       f.original_name, f.mime_type
FROM public.resource_requests rr
JOIN public.messages m ON m.id = rr.delivered_message_id
JOIN public.files f ON f.id = m.file_id
WHERE m.file_id IS NOT NULL
  AND NOT EXISTS (
    SELECT 1
    FROM public.storage_deletion_outbox d
    WHERE d.file_id = m.file_id
  )
  AND NOT EXISTS (
    SELECT 1 FROM public.file_references r
    WHERE r.file_id = m.file_id
      AND r.user_id = rr.owner_id
      AND r.reference_kind = 'resource_request'
      AND r.source_id IS NOT DISTINCT FROM rr.id::text
  );

DROP INDEX IF EXISTS public.ux_file_references_identity;
CREATE UNIQUE INDEX ux_file_references_identity
  ON public.file_references(file_id, user_id, reference_kind, source_id)
  NULLS NOT DISTINCT;

INSERT INTO public.storage_deletion_outbox(
  file_id, owner_id, provider, object_key, size_bytes, state, next_attempt_at
)
SELECT duplicate.id, duplicate.owner_id, duplicate.storage_provider,
       COALESCE(duplicate.provider_object_id, duplicate.storage_key),
       duplicate.size_bytes, 'pending', now()
FROM public.files duplicate
JOIN migration_019_file_map m ON m.duplicate_id = duplicate.id
WHERE duplicate.deleted_at IS NULL
  AND NOT EXISTS (
    SELECT 1 FROM public.files other
    WHERE other.id <> duplicate.id
      AND other.deleted_at IS NULL
      AND other.storage_provider = duplicate.storage_provider
      AND COALESCE(other.provider_object_id, other.storage_key) =
        COALESCE(duplicate.provider_object_id, duplicate.storage_key)
  )
  AND NOT public.file_has_protected_reference(
    duplicate.id, duplicate.owner_id
  )
ON CONFLICT (provider, object_key) DO NOTHING;
CREATE OR REPLACE FUNCTION public.remove_dm_file_references()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    DELETE FROM public.file_references
    WHERE reference_kind = 'dm'
      AND source_id = OLD.id::text;
  ELSIF NEW.is_removed THEN
    DELETE FROM public.file_references
    WHERE reference_kind = 'dm'
      AND source_id = OLD.id::text;
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$;

DROP TRIGGER IF EXISTS remove_dm_file_references_on_update ON public.messages;
CREATE TRIGGER remove_dm_file_references_on_update
AFTER UPDATE OF is_removed ON public.messages
FOR EACH ROW EXECUTE FUNCTION public.remove_dm_file_references();

DROP TRIGGER IF EXISTS remove_dm_file_references_on_delete ON public.messages;
CREATE TRIGGER remove_dm_file_references_on_delete
AFTER DELETE ON public.messages
FOR EACH ROW EXECUTE FUNCTION public.remove_dm_file_references();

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
  IF EXISTS (
  SELECT 1
  FROM public.storage_deletion_outbox d
  WHERE d.file_id = staged.id
     OR (
       d.provider = staged.storage_provider
       AND d.object_key = COALESCE(staged.provider_object_id, staged.storage_key)
     )
) THEN
  RAISE EXCEPTION 'Staged file has an existing deletion record';
END IF;

  SELECT f.* INTO canonical
FROM public.files f
WHERE f.id <> staged.id
  AND f.sha256 = normalized_sha256
  AND f.size_bytes = staged.size_bytes
  AND f.status = 'ready'
  AND f.deleted_at IS NULL
  AND NOT EXISTS (
  SELECT 1
  FROM public.storage_deletion_outbox d
  WHERE d.file_id = f.id
     OR (
       d.provider = f.storage_provider
       AND d.object_key = COALESCE(f.provider_object_id, f.storage_key)
     )
)
ORDER BY f.id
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

    movement_source_id := staged.id::text;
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
      SET sha256 = normalized_sha256,
          updated_at = now()
      WHERE id = intent.id
        AND NOT EXISTS (
          SELECT 1
          FROM public.storage_upload_intents existing
          WHERE existing.file_id = canonical.id
            AND existing.id <> intent.id
        );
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

REVOKE ALL ON TABLE public.file_references FROM anon, authenticated;
REVOKE ALL ON FUNCTION public.file_has_protected_reference(BIGINT, UUID)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.resolve_global_file_deduplication(
  BIGINT, UUID, CHAR(64), TEXT, TEXT, TEXT
) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.resolve_global_file_deduplication(
  BIGINT, UUID, CHAR(64), TEXT, TEXT, TEXT
) TO service_role;

DROP INDEX IF EXISTS public.ux_files_global_sha256;
DROP INDEX IF EXISTS public.ux_files_global_ready_sha256;
CREATE UNIQUE INDEX ux_files_global_ready_sha256
  ON public.files(sha256, size_bytes)
  WHERE sha256 IS NOT NULL
    AND status = 'ready'
    AND deleted_at IS NULL;

COMMIT;
