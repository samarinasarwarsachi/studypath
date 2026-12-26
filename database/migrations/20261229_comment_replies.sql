-- Replies to StudyPath comments. Safe to run more than once.
ALTER TABLE public.video_comments
  ADD COLUMN IF NOT EXISTS parent_id BIGINT REFERENCES public.video_comments(id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS ix_video_comments_parent ON public.video_comments(parent_id);
