-- Which comment a reply notification points to, and the playlist it was posted from. Safe to run more than once.
ALTER TABLE public.notifications
  ADD COLUMN IF NOT EXISTS comment_id  BIGINT REFERENCES public.video_comments(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS playlist_id BIGINT REFERENCES public.playlists(id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS ix_notifications_comment ON public.notifications(comment_id);