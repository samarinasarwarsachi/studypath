-- How many playlists a course was last searched for. Safe to run more than once.
ALTER TABLE public.courses ADD COLUMN IF NOT EXISTS playlist_depth SMALLINT NOT NULL DEFAULT 0;
