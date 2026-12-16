ALTER TABLE public.conversations
  ADD COLUMN IF NOT EXISTS last_delivered_low_at timestamptz,
  ADD COLUMN IF NOT EXISTS last_delivered_high_at timestamptz;
