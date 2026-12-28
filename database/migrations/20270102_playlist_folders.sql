-- Student-named folders of saved playlists. Safe to run more than once.
CREATE TABLE IF NOT EXISTS public.playlist_folders (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id    UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  name       TEXT NOT NULL CHECK (char_length(name) BETWEEN 1 AND 60),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_playlist_folders_name ON public.playlist_folders(user_id, lower(name));

CREATE TABLE IF NOT EXISTS public.playlist_folder_items (
  folder_id   BIGINT NOT NULL REFERENCES public.playlist_folders(id) ON DELETE CASCADE,
  playlist_id BIGINT NOT NULL REFERENCES public.playlists(id) ON DELETE CASCADE,
  added_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (folder_id, playlist_id)
);

ALTER TABLE public.playlist_folders      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.playlist_folder_items ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.playlist_folders, public.playlist_folder_items FROM anon, authenticated;
