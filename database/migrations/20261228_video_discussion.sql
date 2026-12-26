-- Q&A under each lecture, answer ratings and comment editing. Safe to run more than once.
ALTER TABLE public.questions
  ADD COLUMN IF NOT EXISTS video_id       TEXT,
  ADD COLUMN IF NOT EXISTS awaiting_check BOOLEAN NOT NULL DEFAULT FALSE;
CREATE INDEX IF NOT EXISTS ix_questions_video ON public.questions(playlist_id, video_id);

ALTER TABLE public.video_comments ADD COLUMN IF NOT EXISTS edited_at TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS public.answer_ratings (
  answer_id BIGINT NOT NULL REFERENCES public.answers(id) ON DELETE CASCADE,
  user_id   UUID   NOT NULL REFERENCES public.users(id)   ON DELETE CASCADE,
  rating    SMALLINT NOT NULL CHECK (rating BETWEEN 1 AND 3),
  PRIMARY KEY (answer_id, user_id)
);
ALTER TABLE public.answer_ratings ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.answer_ratings FROM anon, authenticated;
