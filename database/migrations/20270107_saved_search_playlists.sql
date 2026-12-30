-- A saved playlist remembers the search it was opened from and its matching videos.
-- Folders remember when they were last edited. Only adds columns. Safe to run more than once.
ALTER TABLE public.playlist_folder_items
  ADD COLUMN IF NOT EXISTS search    TEXT,
  ADD COLUMN IF NOT EXISTS video_ids TEXT[];
ALTER TABLE public.playlist_folders
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ;
