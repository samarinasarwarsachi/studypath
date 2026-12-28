-- Favourite playlists inside a collection folder. Safe to run more than once.
ALTER TABLE public.playlist_folder_items ADD COLUMN IF NOT EXISTS is_favorite BOOLEAN NOT NULL DEFAULT false;
