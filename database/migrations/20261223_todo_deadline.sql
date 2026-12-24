-- Optional daily study deadline (user's local time). NULL = default reminder at 23:00-23:59.
ALTER TABLE public.user_profiles ADD COLUMN IF NOT EXISTS todo_deadline TIME;
