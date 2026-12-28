-- Replies under Q&A answers, and thumbs up/down on questions. Safe to run more than once.
CREATE TABLE IF NOT EXISTS public.answer_replies (
  id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  answer_id  BIGINT NOT NULL REFERENCES public.answers(id) ON DELETE CASCADE,
  parent_id  BIGINT REFERENCES public.answer_replies(id) ON DELETE CASCADE,
  user_id    UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  body       TEXT NOT NULL CHECK (char_length(body) BETWEEN 1 AND 1000),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  edited_at  TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS ix_answer_replies_answer ON public.answer_replies(answer_id);

CREATE TABLE IF NOT EXISTS public.question_votes (
  question_id BIGINT NOT NULL REFERENCES public.questions(id) ON DELETE CASCADE,
  user_id     UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  vote        SMALLINT NOT NULL CHECK (vote IN (-1, 1)),
  PRIMARY KEY (question_id, user_id)
);

ALTER TABLE public.answer_replies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.question_votes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.answer_replies, public.question_votes FROM anon, authenticated;
