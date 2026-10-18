import { query, rows } from '../db.js';
import { storageService } from '../services/storage.js';

/**
 * Background jobs run inside the API process (fine for a course project / single instance).
 * Both are idempotent, so running two instances only costs a duplicate attempt, never duplicate data.
 */
const timers = [];

// FR-42: tell students with unfinished tasks that the list resets within an hour (local 23:00-23:59).
export async function todoReminders() {
  const r = await query(
    `insert into notifications(user_id, type, message)
     select p.user_id, 'todo_reset_reminder',
            'Your to-do list is about to reset within 1h. Check out now what you haven''t completed yet!'
       from user_profiles p
      where extract(hour from (now() at time zone p.timezone)) = 23
        and exists (select 1 from todo_tasks t
                     where t.user_id = p.user_id and not t.is_done
                       and t.task_date = (now() at time zone p.timezone)::date)
        and not exists (select 1 from notifications n
                         where n.user_id = p.user_id and n.type = 'todo_reset_reminder'
                           and n.created_at > now() - interval '20 hours')`);
  return r.rowCount;
}

// Files nothing references any more (see view v_orphan_files): delete the stored object, then soft-delete the row.
export async function cleanupOrphanFiles(storage = storageService) {
  const orphans = await rows(`select id, storage_key from v_orphan_files where created_at < now() - interval '1 day' limit 100`);
  if (!orphans.length) return 0;
  await storage.remove(orphans.map(o => o.storage_key));
  await query('update files set deleted_at = now() where id = any($1::bigint[])', [orphans.map(o => o.id)]);
  return orphans.length;
}

const every = (ms, name, fn) => {
  const run = () => fn().then(n => n && console.log(`[job:${name}] processed ${n}`)).catch(e => console.error(`[job:${name}] failed:`, e.message));
  const t = setInterval(run, ms); t.unref(); timers.push(t);
  setTimeout(run, 15_000).unref();
};
export function startJobs() {
  every(10 * 60 * 1000, 'todo-reminders', todoReminders);
  every(6 * 60 * 60 * 1000, 'file-cleanup', () => cleanupOrphanFiles());
}
export function stopJobs() { timers.forEach(clearInterval); timers.length = 0; }
