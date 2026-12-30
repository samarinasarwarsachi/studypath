-- Courses search: AI verdicts, saved results with their matching videos, and the search count.
-- Only adds new tables. Safe to run more than once.
CREATE TABLE IF NOT EXISTS public.search_verdicts (
  search     TEXT PRIMARY KEY,
  is_study   BOOLEAN NOT NULL,
  corrected  TEXT NOT NULL,
  course     TEXT NOT NULL,
  checked_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- course_id is null when YouTube had no matching video.
CREATE TABLE IF NOT EXISTS public.course_searches (
  search      TEXT PRIMARY KEY,
  course_id   BIGINT REFERENCES public.courses(id) ON DELETE CASCADE,
  searched_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.course_search_videos (
  search      TEXT NOT NULL REFERENCES public.course_searches(search) ON DELETE CASCADE,
  playlist_id BIGINT NOT NULL REFERENCES public.playlists(id) ON DELETE CASCADE,
  video_id    TEXT NOT NULL,
  PRIMARY KEY (search, playlist_id, video_id)
);
CREATE INDEX IF NOT EXISTS ix_course_search_videos_playlist ON public.course_search_videos(playlist_id);

-- One row per YouTube search call. user_id is null for the preload script.
CREATE TABLE IF NOT EXISTS public.course_search_log (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id    UUID REFERENCES public.users(id) ON DELETE SET NULL,
  kind       TEXT NOT NULL CHECK (kind IN ('checked', 'unchecked', 'preload')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_course_search_log ON public.course_search_log(created_at);

ALTER TABLE public.search_verdicts      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.course_searches      ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.course_search_videos ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.course_search_log    ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.search_verdicts, public.course_searches,
  public.course_search_videos, public.course_search_log FROM anon, authenticated;
