-- Remember which playlist a comment was written in, so "My Activity" can open the same course again.
-- Safe to run more than once. Older comments keep NULL and fall back to the first playlist with that video.
ALTER TABLE public.video_comments
  ADD COLUMN IF NOT EXISTS playlist_id BIGINT REFERENCES public.playlists(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS ix_video_comments_user ON public.video_comments(user_id, created_at DESC);
