CREATE OR REPLACE VIEW public.v_orphan_files
WITH (security_invoker = true)
AS
SELECT f.id,
       f.owner_id,
       f.original_name,
       f.storage_key,
       f.mime_type,
       f.size_bytes,
       f.sha256,
       f.status,
       f.created_at,
       f.deleted_at
FROM public.files f
WHERE f.deleted_at IS NULL
  AND NOT EXISTS (SELECT 1 FROM public.messages m WHERE m.file_id = f.id)
  AND NOT EXISTS (SELECT 1 FROM public.notes n WHERE n.file_id = f.id)
  AND NOT EXISTS (SELECT 1 FROM public.questions q WHERE q.attachment_file_id = f.id)
  AND NOT EXISTS (SELECT 1 FROM public.user_resources ur WHERE ur.file_id = f.id)
  AND NOT EXISTS (SELECT 1 FROM public.user_profiles p WHERE p.avatar_file_id = f.id)
  AND NOT EXISTS (SELECT 1 FROM public.note_inline_image_refs nr WHERE nr.file_id = f.id);
