-- StudyPath: Drive-style nested folders, favourites, and created_at support for Notes.

ALTER TABLE public.note_collections
  ADD COLUMN IF NOT EXISTS parent_id BIGINT REFERENCES public.note_collections(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT now();

-- Replace flat (user_id, course_code) constraint with per-parent case-insensitive uniqueness
-- so subfolders in different parents can share names while siblings cannot clash.
ALTER TABLE public.note_collections
  DROP CONSTRAINT IF EXISTS note_collections_user_id_course_code_key;

DROP INDEX IF EXISTS public.note_collections_user_id_course_code_key;

-- Merge any existing case-duplicate folders safely into the oldest folder ID (two separate statements so ON DELETE CASCADE never deletes moved notes)
UPDATE public.notes n
   SET collection_id = d.keep_id
  FROM (
    SELECT id,
           min(id) OVER (PARTITION BY user_id, coalesce(parent_id, 0), lower(course_code)) AS keep_id
      FROM public.note_collections
  ) d
 WHERE n.collection_id = d.id
   AND d.id <> d.keep_id;

DELETE FROM public.note_collections nc
USING (
  SELECT id,
         min(id) OVER (PARTITION BY user_id, coalesce(parent_id, 0), lower(course_code)) AS keep_id
    FROM public.note_collections
) d
WHERE nc.id = d.id
  AND d.id <> d.keep_id;

CREATE UNIQUE INDEX IF NOT EXISTS ux_note_collections_folder_name
  ON public.note_collections (user_id, coalesce(parent_id, 0), lower(course_code));

CREATE INDEX IF NOT EXISTS ix_note_collections_owner_parent
  ON public.note_collections (user_id, parent_id);

ALTER TABLE public.notes
  ADD COLUMN IF NOT EXISTS is_favorite BOOLEAN NOT NULL DEFAULT FALSE;

CREATE INDEX IF NOT EXISTS ix_notes_favorite
  ON public.notes (collection_id)
  WHERE is_favorite;