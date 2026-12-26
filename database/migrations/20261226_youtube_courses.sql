-- YouTube course discovery, lecture cache and progress. Safe to run more than once.
ALTER TABLE public.playlists
  ADD COLUMN IF NOT EXISTS youtube_playlist_id TEXT,
  ADD COLUMN IF NOT EXISTS description         TEXT,
  ADD COLUMN IF NOT EXISTS fetched_at          TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS videos_fetched_at   TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS unavailable         BOOLEAN NOT NULL DEFAULT FALSE;
CREATE UNIQUE INDEX IF NOT EXISTS ux_playlists_youtube ON public.playlists(course_id, youtube_playlist_id);

CREATE TABLE IF NOT EXISTS public.playlist_videos (
  playlist_id BIGINT NOT NULL REFERENCES public.playlists(id) ON DELETE CASCADE,
  video_id    TEXT NOT NULL,
  title       TEXT NOT NULL,
  position    INT NOT NULL,
  fetched_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (playlist_id, video_id)
);

-- Deliberately no foreign key to playlist_videos: progress survives cache refreshes.
CREATE TABLE IF NOT EXISTS public.video_progress (
  user_id          UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  playlist_id      BIGINT NOT NULL REFERENCES public.playlists(id) ON DELETE CASCADE,
  video_id         TEXT NOT NULL,
  completed        BOOLEAN NOT NULL DEFAULT FALSE,
  position_seconds INT NOT NULL DEFAULT 0 CHECK (position_seconds >= 0),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, playlist_id, video_id)
);

CREATE TABLE IF NOT EXISTS public.subject_searches (
  subject   TEXT PRIMARY KEY,
  course_id BIGINT NOT NULL REFERENCES public.courses(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS public.youtube_search_log (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id    UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_youtube_search_log ON public.youtube_search_log(user_id, created_at);

ALTER TABLE public.playlist_videos    ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.video_progress     ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.subject_searches   ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.youtube_search_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.playlist_videos, public.video_progress,
  public.subject_searches, public.youtube_search_log FROM anon, authenticated;
