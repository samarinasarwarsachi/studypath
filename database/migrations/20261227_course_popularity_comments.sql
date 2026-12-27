-- View counts, StudyPath video comments and book-to-subject cache. Safe to run more than once.
ALTER TABLE public.playlists
  ADD COLUMN IF NOT EXISTS view_count BIGINT,
  ADD COLUMN IF NOT EXISTS views_at   TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS public.video_comments (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  video_id   TEXT NOT NULL,
  user_id    UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  body       TEXT NOT NULL CHECK (char_length(body) BETWEEN 1 AND 1000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_video_comments ON public.video_comments(video_id, id DESC);

CREATE TABLE IF NOT EXISTS public.book_subjects (
  book_title TEXT PRIMARY KEY,
  subject    TEXT NOT NULL          -- empty: not a study book
);

ALTER TABLE public.video_comments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.book_subjects  ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.video_comments, public.book_subjects FROM anon, authenticated;
