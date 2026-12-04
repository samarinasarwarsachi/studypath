BEGIN;

CREATE OR REPLACE FUNCTION public.prevent_incomplete_upload_account_deletion()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NEW.state = 'completed'
     AND OLD.state IS DISTINCT FROM NEW.state
     AND EXISTS (
       SELECT 1
         FROM public.storage_upload_sessions s
        WHERE s.user_id = NEW.user_id
          AND (
            s.state IN ('initiated','uploading','verifying')
            OR (
              s.abort_requested_at IS NOT NULL
              AND s.abort_completed_at IS NULL
            )
          )
     )
  THEN
    RAISE EXCEPTION 'Storage upload cleanup remains incomplete';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS prevent_incomplete_upload_account_deletion
  ON public.storage_account_deletion;
CREATE TRIGGER prevent_incomplete_upload_account_deletion
  BEFORE UPDATE OF state ON public.storage_account_deletion
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_incomplete_upload_account_deletion();

REVOKE ALL ON FUNCTION public.prevent_incomplete_upload_account_deletion()
  FROM PUBLIC, anon, authenticated;

COMMIT;
