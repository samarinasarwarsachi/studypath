import { Router } from 'express';
import { one, rows, query, tx } from '../db.js';
import { wrap, bad, notFound } from '../middleware/errors.js';
import { upload, saveUpload, discardFile } from '../services/files.js';
import { colorToHex } from './me.js';
import * as v from '../middleware/validate.js';
import type { AppDependencies } from '../types/app.js';

const COLOR_NAME = `case upper(n.paper_color) when '#FFFFFF' then 'white' when '#FDD8A8' then 'peach' when '#8FD3F6' then 'blue' else n.paper_color end`;
const collectionName = raw => v.str(raw, { name: 'Collection', min: 1, max: 30 }).replace(/\s+/g, ' ');

/** Notifications (FR-40..42), notes (FR-44..46) and the daily to-do list (FR-47). */
export default function toolkitRoutes({ storage }: Pick<AppDependencies, 'storage'>) {
  const r = Router();

  // ---------- Notifications
  r.get('/notifications', wrap(async (req, res) => {
    res.json(await rows(
      `select id, type, message as text, is_read as read, created_at, request_id, message_id, question_id, answer_id
         from notifications where user_id = $1 order by created_at desc, id desc limit 50`, [req.user.id]));
  }));
  r.get('/notifications/unread-count', wrap(async (req, res) => {
    res.json(await one('select count(*)::int as count from notifications where user_id = $1 and not is_read', [req.user.id]));
  }));
  r.post('/notifications/read', wrap(async (req, res) => {
    const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(i => v.id(i)).slice(0, 100) : null;
    await query(`update notifications set is_read = true where user_id = $1 and not is_read and ($2::bigint[] is null or id = any($2))`, [req.user.id, ids]);
    res.json({ ok: true });
  }));

  // ---------- Notes
  const NOTE_LIST = `
    select n.id, c.course_code as collection, n.title, n.lecture_no, n.paper, ${COLOR_NAME} as color,
           left(coalesce(n.content, ''), 80) as preview, (n.file_id is not null) as has_file, n.updated_at
      from notes n join note_collections c on c.id = n.collection_id
     where c.user_id = $1 and ($2::text is null or c.course_code = $2) and ($3 = '' or n.title ilike $4)
     order by c.course_code, n.lecture_no nulls last, n.id`;

  r.get('/notes', wrap(async (req, res) => {
    const q = v.str(req.query.q ?? '', { name: 'q', max: 100 });
    const col = req.query.collection ? collectionName(req.query.collection) : null;
    res.json(await rows(NOTE_LIST, [req.user.id, col, q, v.like(q)]));
  }));

  r.get('/notes/collections', wrap(async (req, res) => {
    res.json(await rows(
      `select c.id, c.course_code as title, count(n.id)::int as notes
         from note_collections c left join notes n on n.collection_id = c.id
        where c.user_id = $1 group by c.id order by c.course_code`, [req.user.id]));
  }));

  r.get('/notes/:id', wrap(async (req, res) => {
    const note = await one(
      `select n.id, c.course_code as collection, n.title, n.lecture_no, n.paper, ${COLOR_NAME} as color,
              coalesce(n.content, '') as content, n.updated_at, f.storage_key, f.original_name
         from notes n join note_collections c on c.id = n.collection_id left join files f on f.id = n.file_id
        where n.id = $1 and c.user_id = $2`, [v.id(req.params.id), req.user.id]);
    if (!note) notFound('Note');
    const { storage_key, original_name, ...out } = note;
    if (storage_key) { out.file_url = await storage.signedUrl(storage_key); out.file_name = original_name; }
    res.json(out);
  }));

  // Create a note on chosen paper (FR-44). Lecture_n numbering is computed in the same statement.
  r.post('/notes', wrap(async (req, res) => {
    const collection = collectionName(req.body.collection);
    const paper = v.oneOf(req.body.paper ?? 'plain', ['plain', 'grid', 'graph'], 'paper');
    const color = colorToHex(req.body.color);
    const content = v.str(req.body.content ?? '', { name: 'Content', max: 200_000 });
    const title = v.str(req.body.title ?? '', { name: 'Title', max: 150 });
    res.status(201).json(await createNote({ userId: req.user.id, collection, paper, color, content, title, fileId: null }));
  }));

  r.put('/notes/:id', wrap(async (req, res) => {
    const sets = [], params = [v.id(req.params.id), req.user.id];
    if (req.body.content !== undefined) { params.push(v.str(req.body.content, { name: 'Content', max: 200_000 })); sets.push(`content = $${params.length}`); }
    if (req.body.title !== undefined) { params.push(v.str(req.body.title, { name: 'Title', min: 1, max: 150 })); sets.push(`title = $${params.length}`); }
    if (!sets.length) bad('Nothing to update');
    const row = await one(
      `update notes n set ${sets.join(', ')}
         from note_collections c where n.id = $1 and c.id = n.collection_id and c.user_id = $2 returning n.id`, params);
    if (!row) notFound('Note');
    res.json({ ok: true });
  }));

  r.delete('/notes/:id', wrap(async (req, res) => {
    await query(`delete from notes n using note_collections c where n.id = $1 and c.id = n.collection_id and c.user_id = $2`, [v.id(req.params.id), req.user.id]);
    res.json({ ok: true });
  }));

  // Upload an existing note (FR-45).
  r.post('/notes/upload', upload.single('file'), wrap(async (req, res) => {
    const collection = collectionName(req.body.collection || 'General');
    const db = { one, query };
    const fileRow = await saveUpload({ db, storage, userId: req.user.id, file: req.file });
    try {
      const note = await createNote({ userId: req.user.id, collection, paper: 'plain', color: '#FFFFFF', content: null, title: fileRow.original_name.slice(0, 150), fileId: fileRow.id });
      res.status(201).json({ id: note.id });
    } catch (err) { await discardFile({ db, storage, fileRow }); throw err; }
  }));

  async function createNote({ userId, collection, paper, color, content, title, fileId }) {
    return tx(async t => {
      const col = await t.one(
        `insert into note_collections(user_id, course_code) values ($1,$2)
         on conflict (user_id, course_code) do update set course_code = excluded.course_code returning id`, [userId, collection]);
      // Serialise concurrent creates in the same collection so lecture numbers stay unique.
      await t.query('select pg_advisory_xact_lock($1)', [col.id]);
      const { n } = await t.one('select coalesce(max(lecture_no), 0) + 1 as n from notes where collection_id = $1', [col.id]);
      return t.one(
        `insert into notes(collection_id, file_id, title, lecture_no, paper, paper_color, content)
         values ($1,$2,$3,$4,$5::paper_type,$6,$7)
         returning id, title, lecture_no, paper`, [col.id, fileId, title || `Lecture_${n}`, n, paper, color, content]);
    });
  }

  // ---------- To-do ("Today's Task"; "resets at 12 am" = we only ever show the user's local today)
  const TODAY = `(now() at time zone p.timezone)::date`;
  r.get('/todos', wrap(async (req, res) => {
    res.json(await rows(
      `select t.id, t.task_text as text, t.is_done as done, t.task_date as day
         from todo_tasks t join user_profiles p on p.user_id = t.user_id
        where t.user_id = $1 and t.task_date = ${TODAY} order by t.id`, [req.user.id]));
  }));

  r.post('/todos', wrap(async (req, res) => {
    const text = v.str(req.body.text, { name: 'Task', min: 1, max: 300 });
    const row = await one(
      `insert into todo_tasks(user_id, task_text, task_date)
       select $1, $2, ${TODAY} from user_profiles p where p.user_id = $1
          and (select count(*) from todo_tasks x where x.user_id = $1 and x.task_date = ${TODAY}) < 100
       returning id, task_text as text, is_done as done, task_date as day`, [req.user.id, text]);
    if (!row) bad('You can have at most 100 tasks per day', 409);
    res.status(201).json(row);
  }));

  // "Create a new schedule": replace today's list in one go.
  r.post('/todos/schedule', wrap(async (req, res) => {
    const tasks = (Array.isArray(req.body.tasks) ? req.body.tasks : []).slice(0, 100).map(t => v.str(t, { name: 'Task', min: 1, max: 300 }));
    res.json(await tx(async t => {
      await t.query(`delete from todo_tasks x using user_profiles p where x.user_id = $1 and p.user_id = $1 and x.task_date = ${TODAY}`, [req.user.id]);
      if (!tasks.length) return [];
      return t.rows(
        `insert into todo_tasks(user_id, task_text, task_date)
         select $1, x, ${TODAY} from unnest($2::text[]) with ordinality as u(x, ord), user_profiles p where p.user_id = $1 order by ord
         returning id, task_text as text, is_done as done, task_date as day`, [req.user.id, tasks]);
    }));
  }));

  r.patch('/todos/:id', wrap(async (req, res) => {
    const row = await one('update todo_tasks set is_done = not is_done where id = $1 and user_id = $2 returning id, is_done as done', [v.id(req.params.id), req.user.id]);
    if (!row) notFound('Task');
    res.json({ ok: true, ...row });
  }));

  r.delete('/todos/:id', wrap(async (req, res) => {
    await query('delete from todo_tasks where id = $1 and user_id = $2', [v.id(req.params.id), req.user.id]);
    res.json({ ok: true });
  }));

  return r;
}
