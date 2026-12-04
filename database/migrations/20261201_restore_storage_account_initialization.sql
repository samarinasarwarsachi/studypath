INSERT INTO public.storage_account_deletion (user_id, state)
SELECT id, 'inactive'
FROM public.users
ON CONFLICT (user_id) DO NOTHING;

INSERT INTO public.storage_quotas (
  user_id,
  quota_bytes,
  used_bytes,
  reserved_bytes,
  grandfathered_over_quota
)
SELECT u.id, c.default_quota_bytes, 0, 0, false
FROM public.users u
CROSS JOIN public.storage_quota_config c
WHERE c.id = 1
ON CONFLICT (user_id) DO NOTHING;

CREATE OR REPLACE FUNCTION public.handle_new_auth_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  base_username TEXT;
  full_name TEXT;
  configured_quota BIGINT;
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

  INSERT INTO public.storage_account_deletion (user_id, state)
  VALUES (NEW.id, 'inactive')
  ON CONFLICT (user_id) DO NOTHING;

  SELECT default_quota_bytes
  INTO configured_quota
  FROM public.storage_quota_config
  WHERE id = 1;

  IF configured_quota IS NULL THEN
    RAISE EXCEPTION 'Storage quota configuration is missing';
  END IF;

  INSERT INTO public.storage_quotas (
    user_id,
    quota_bytes,
    used_bytes,
    reserved_bytes,
    grandfathered_over_quota
  )
  VALUES (NEW.id, configured_quota, 0, 0, false)
  ON CONFLICT (user_id) DO NOTHING;

  RETURN NEW;
END;
$$;
