ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS full_name TEXT NOT NULL DEFAULT '';

CREATE TABLE IF NOT EXISTS public.auth_verification_attempts (
  email_hash        CHAR(64) PRIMARY KEY,
  failed_attempts   SMALLINT NOT NULL DEFAULT 0 CHECK (failed_attempts >= 0),
  window_started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  locked_until      TIMESTAMPTZ,
  resend_available_at TIMESTAMPTZ
);
ALTER TABLE public.auth_verification_attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.auth_verification_attempts FROM anon, authenticated;

UPDATE public.users u
   SET full_name = COALESCE(
     NULLIF(a.raw_user_meta_data ->> 'full_name', ''),
     NULLIF(a.raw_user_meta_data ->> 'name', ''),
     u.username
   )
  FROM auth.users a
 WHERE a.id = u.id
   AND u.full_name = '';

CREATE OR REPLACE FUNCTION public.handle_new_auth_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  base_username TEXT;
  full_name TEXT;
BEGIN
  full_name := COALESCE(
    NULLIF(NEW.raw_user_meta_data ->> 'full_name', ''),
    NULLIF(NEW.raw_user_meta_data ->> 'name', ''),
    ''
  );
  base_username := COALESCE(
    NULLIF(NEW.raw_user_meta_data ->> 'username', ''),
    NULLIF(full_name, ''),
    split_part(COALESCE(NEW.email, 'student'), '@', 1)
  );
  base_username := regexp_replace(lower(base_username), '[^a-z0-9_.-]', '_', 'g');
  base_username := left(COALESCE(NULLIF(base_username, ''), 'student'), 40)
                   || '_' || left(replace(NEW.id::text, '-', ''), 8);

  INSERT INTO public.users (id, username, full_name, email, is_verified)
  VALUES (NEW.id, base_username, full_name, NEW.email, NEW.email_confirmed_at IS NOT NULL)
  ON CONFLICT (id) DO UPDATE
    SET email = EXCLUDED.email,
        full_name = COALESCE(NULLIF(public.users.full_name, ''), NULLIF(EXCLUDED.full_name, ''), public.users.full_name),
        is_verified = EXCLUDED.is_verified,
        updated_at = now();

  INSERT INTO public.user_profiles (user_id)
  VALUES (NEW.id)
  ON CONFLICT (user_id) DO NOTHING;

  RETURN NEW;
END;
$$;
