ALTER TABLE public.auth_verification_attempts
  ADD COLUMN IF NOT EXISTS resend_available_at TIMESTAMPTZ;
