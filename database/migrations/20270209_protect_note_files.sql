create or replace function protect_note_files() returns trigger
language plpgsql as $$
declare
  call_stack text;
begin
  get diagnostics call_stack = pg_context;
  if call_stack not like '%create_account_cleanup_work%'
     and exists (select 1 from public.file_references r
                  where r.file_id = new.file_id and r.reference_kind = 'note') then
    raise exception 'File % is still used in a note, so it cannot be deleted', new.file_id;
  end if;
  return new;
end $$;

drop trigger if exists protect_note_files on public.storage_deletion_outbox;
create trigger protect_note_files
  before insert on public.storage_deletion_outbox
  for each row execute function protect_note_files();