UPDATE public.storage_file_categories
   SET max_bytes = 31457280, updated_at = now()  -- 30 MiB, same as the app
 WHERE category = 'image';
