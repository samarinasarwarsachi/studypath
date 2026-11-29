CREATE TABLE IF NOT EXISTS public.auth_signup_notification_limits (
  email_hash        CHAR(64) PRIMARY KEY,
  sent_count        SMALLINT NOT NULL DEFAULT 0 CHECK (sent_count >= 0),
  window_started_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE public.auth_signup_notification_limits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.auth_signup_notification_limits FROM anon, authenticated;
