BEGIN;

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
  -- A live file must never be hard-deleted.
  IF OLD.deleted_at IS NULL THEN
    RAISE EXCEPTION 'Live file hard delete prohibited';
  END IF;

  SELECT *
  INTO d
  FROM public.storage_deletion_outbox
  WHERE file_id = OLD.id
    AND provider = OLD.storage_provider
    AND object_key = COALESCE(OLD.provider_object_id, OLD.storage_key)
    AND state = 'completed';

  IF FOUND
     AND d.owner_id IS NOT DISTINCT FROM OLD.owner_id
     AND d.size_bytes = OLD.size_bytes
     AND (
       -- Normal deletion: quota was deducted during finalization.
       EXISTS (
         SELECT 1
         FROM public.storage_usage_movements m
         WHERE m.source_type = 'deletion'
           AND m.source_id = d.id::text
           AND m.owner_id IS NOT DISTINCT FROM OLD.owner_id
           AND m.delta_bytes = -d.size_bytes
       )

       OR

       -- Deduplicated deletion: quota was already deducted
       -- by the matching deduplication movement.
       (
         OLD.owner_id IS NOT NULL
         AND EXISTS (
           SELECT 1
           FROM public.storage_usage_movements deletion_movement
           WHERE deletion_movement.source_type = 'deletion'
             AND deletion_movement.source_id = d.id::text
             AND deletion_movement.owner_id = OLD.owner_id
             AND deletion_movement.delta_bytes = 0
         )
         AND EXISTS (
           SELECT 1
           FROM public.storage_usage_movements dedup_movement
           WHERE dedup_movement.source_type = 'deduplication'
             AND dedup_movement.source_id IN (
               'migration-019:' || OLD.id::text,
               OLD.upload_session_id::text,
               OLD.id::text
             )
             AND dedup_movement.owner_id = OLD.owner_id
             AND dedup_movement.delta_bytes = -d.size_bytes
         )
       )
     )
  THEN
    RETURN OLD;
  END IF;

  -- Preserve the existing ownerless orphan-cleanup allowance.
  SELECT *
  INTO orphan
  FROM public.storage_orphan_cleanup
  WHERE provider = OLD.storage_provider
    AND object_key = COALESCE(OLD.provider_object_id, OLD.storage_key)
    AND state = 'completed';

  IF OLD.owner_id IS NULL AND FOUND THEN
    RETURN OLD;
  END IF;

  RAISE EXCEPTION 'Hard delete lacks confirmed deletion accounting';
END;
$$;

COMMIT;
