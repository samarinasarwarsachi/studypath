ALTER TABLE public.storage_quotas
  DROP CONSTRAINT IF EXISTS storage_quotas_user_id_fkey;
ALTER TABLE public.storage_quotas
  ADD CONSTRAINT storage_quotas_user_id_fkey
  FOREIGN KEY (user_id)
  REFERENCES public.users(id)
  ON DELETE CASCADE;

ALTER TABLE public.storage_account_deletion
  DROP CONSTRAINT IF EXISTS storage_account_deletion_user_id_fkey;
ALTER TABLE public.storage_account_deletion
  ADD CONSTRAINT storage_account_deletion_user_id_fkey
  FOREIGN KEY (user_id)
  REFERENCES public.users(id)
  ON DELETE CASCADE;

ALTER TABLE public.storage_account_normal_deletion_objects
  DROP CONSTRAINT IF EXISTS storage_account_normal_deletion_objects_account_deletion_user_id_fkey;

ALTER TABLE public.storage_account_orphan_objects
  DROP CONSTRAINT IF EXISTS storage_account_orphan_objects_account_deletion_user_id_fkey;
ALTER TABLE public.storage_account_orphan_objects
  ADD CONSTRAINT storage_account_orphan_objects_account_deletion_user_id_fkey
  FOREIGN KEY (account_deletion_user_id)
  REFERENCES public.users(id)
  ON DELETE CASCADE;
