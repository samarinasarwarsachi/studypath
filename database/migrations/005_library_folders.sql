-- StudyPath: Drive-style folders for My Books and My Research Papers. Idempotent: safe to run more than once.
--   * Folders are private to their owner and can be nested (a folder inside a folder).
--   * A folder holds only one kind of item: a "book" folder holds books, a "paper" folder holds papers.
--   * An item that is in no folder lives at the top level ("My Books" / "My Research Papers").
--   * Deleting a folder never deletes books or papers (the API moves its contents up one level first).

CREATE TABLE IF NOT EXISTS library_folders (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id    UUID          NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind       resource_type NOT NULL,
  parent_id  BIGINT        REFERENCES library_folders(id) ON DELETE CASCADE,
  name       TEXT          NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  created_at TIMESTAMPTZ   NOT NULL DEFAULT now()
);

-- No two folders with the same name side by side (case-insensitive), like Google Drive asks you to rename.
CREATE UNIQUE INDEX IF NOT EXISTS ux_library_folders_name
  ON library_folders (user_id, kind, coalesce(parent_id, 0), lower(name));
CREATE INDEX IF NOT EXISTS ix_library_folders_owner  ON library_folders (user_id, kind);
CREATE INDEX IF NOT EXISTS ix_library_folders_parent ON library_folders (parent_id);

-- Which folder holds this item for this user (NULL = top level).
ALTER TABLE user_resources
  ADD COLUMN IF NOT EXISTS folder_id BIGINT REFERENCES library_folders(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS ix_user_resources_folder ON user_resources (folder_id);

-- Same rule as every other table: the browser (anon key) can never read it directly, only the API can.
ALTER TABLE library_folders ENABLE ROW LEVEL SECURITY;