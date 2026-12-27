-- Topic searches live inside their main course. Safe to run more than once.
ALTER TABLE public.playlists        ADD COLUMN IF NOT EXISTS is_main  BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE public.subject_searches ADD COLUMN IF NOT EXISTS is_topic BOOLEAN NOT NULL DEFAULT FALSE;

CREATE TABLE IF NOT EXISTS public.topic_playlists (
  topic       TEXT NOT NULL,
  playlist_id BIGINT NOT NULL REFERENCES public.playlists(id) ON DELETE CASCADE,
  PRIMARY KEY (topic, playlist_id)
);
ALTER TABLE public.topic_playlists ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.topic_playlists FROM anon, authenticated;
