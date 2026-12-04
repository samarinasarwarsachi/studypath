CREATE OR REPLACE FUNCTION public.register_orphan_lifecycle_object()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  INSERT INTO public.storage_object_lifecycle(provider, object_key, state)
  VALUES (NEW.provider, NEW.object_key, 'idle')
  ON CONFLICT (provider, object_key) DO NOTHING;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS register_orphan_lifecycle_object
  ON public.storage_orphan_cleanup;
CREATE TRIGGER register_orphan_lifecycle_object
  BEFORE INSERT ON public.storage_orphan_cleanup
  FOR EACH ROW EXECUTE FUNCTION public.register_orphan_lifecycle_object();

INSERT INTO public.storage_object_lifecycle(provider, object_key, state)
SELECT DISTINCT orphan.provider, orphan.object_key, 'idle'
FROM public.storage_orphan_cleanup AS orphan
ON CONFLICT (provider, object_key) DO NOTHING;
