import { query, rows, one } from '../db.js';
import { config } from '../config.js';
import { sendMail } from '../services/mail.js';
import { reconcileStaleReservations } from '../services/ai-budget.js';
import { storageService } from '../services/storage.js';

/**
 * Background jobs run inside the API process (fine for a course project / single instance).
 * Both are idempotent, so running two instances only costs a duplicate attempt, never duplicate data.
 */
const timers = [];

// FR-42: tell students with unfinished tasks that their deadline is within the hour.
// Default (no deadline set): local 23:00-23:59, i.e. the list resets within an hour.
// With a deadline set (user_profiles.todo_deadline, e.g. 14:00): the hour before that time.
export async function todoReminders() {
  const r = await query(
    `insert into notifications(user_id, type, message)
     select p.user_id, 'todo_reset_reminder',
            case when p.todo_deadline is null
                 then 'Your to-do list is about to reset within 1h. Check out now what you haven''t completed yet!'
                 else 'Your study deadline is within 1h. Check out now what you haven''t completed yet!' end
       from user_profiles p
      where (case when p.todo_deadline is null
                  then (now() at time zone p.timezone)::time >= time '23:00'
                  else (now() at time zone p.timezone)::time >= p.todo_deadline - interval '1 hour'
                   and (now() at time zone p.timezone)::time <  p.todo_deadline end)
        and exists (select 1 from todo_tasks t
                     where t.user_id = p.user_id and not t.is_done
                       and t.task_date = (now() at time zone p.timezone)::date)
        and not exists (select 1 from notifications n
                         where n.user_id = p.user_id and n.type = 'todo_reset_reminder'
                         and n.created_at > now() - interval '20 hours')
     returning user_id, message`);

  // Same reminder by e-mail (like Google Classroom). A mail failure must never break the job or lose the in-app notification.
  for (const n of r.rows) {
    try {
      const u = await one('select email, full_name from users where id = $1', [n.user_id]);
      if (!u?.email) continue;
      await sendMail(
        u.email,
        'StudyPath: you still have unfinished study tasks',
        `Hi ${u.full_name || 'there'},\n\n${n.message}\n\nOpen your to-do list: ${config.mail.appUrl}/notes\n\n- StudyPath`,
      );
    } catch (e) {
      console.error('[todo-reminders] e-mail failed:', e.message);
    }
  }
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
export async function pruneAiTables() {
  const a = await query(`DELETE FROM rate_limit_hits WHERE window_start < now() - interval '2 days'`);
  const b = await query(`DELETE FROM ai_requests WHERE state <> 'reserved' AND created_at < now() - interval '35 days'`);
  return (a.rowCount ?? 0) + (b.rowCount ?? 0);
}


// Old to-do rows are never shown again (the list only shows "today"), so remove anything older than a week.
export async function cleanupOldTodos() {
  const r = await query(`delete from todo_tasks where task_date < current_date - 7`);
  return r.rowCount ?? 0;
}
export function startJobs() {
  every(10 * 60 * 1000, 'todo-reminders', todoReminders); 
  every(24 * 60 * 60 * 1000, 'todo-cleanup', cleanupOldTodos);
  every(6 * 60 * 60 * 1000, 'file-cleanup', () => cleanupOrphanFiles());
  every(5 * 60 * 1000, 'ai-reconcile', () => reconcileStaleReservations());
  every(24 * 60 * 60 * 1000, 'ai-prune', pruneAiTables);
}
export function stopJobs() { timers.forEach(clearInterval); timers.length = 0; }
