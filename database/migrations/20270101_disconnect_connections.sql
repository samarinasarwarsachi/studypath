CREATE TABLE IF NOT EXISTS public.disconnected_connections (
  user_low_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  user_high_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  disconnected_by UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  disconnected_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (user_low_id < user_high_id),
  PRIMARY KEY (user_low_id, user_high_id)
);

ALTER TABLE public.disconnected_connections ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.disconnected_connections FROM anon, authenticated;
