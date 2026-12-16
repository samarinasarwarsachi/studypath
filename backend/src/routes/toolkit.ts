import { Router } from 'express';
import multer from 'multer';
import { one, rows, query, tx } from '../db.js';
import { wrap, bad, notFound } from '../middleware/errors.js';
import { upload, saveUpload, discardFile, inspectUpload } from '../services/files.js';
import { createFileDeliveryUrl } from '../services/storage-delivery.js';
import { colorToHex } from './me.js';
import { encrypt, decrypt } from '../services/crypto.js';
import { sanitizeNoteHtml } from '../services/sanitize.js';
import * as v from '../middleware/validate.js';
import type { AppDependencies } from '../types/app.js';

const COLOR_NAME = `case upper(n.paper_color) when '#FFFFFF' then 'white' when '#FDD8A8' then 'peach' when '#8FD3F6' then 'blue' else n.paper_color end`;
const collectionName = raw => v.str(raw, { name: 'Collection', min: 1, max: 30 }).replace(/\s+/g, ' ');

/** Allowed mime types for inline note images. */
const IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
/** 5 MB hard cap for inline images (note content is capped at 200 k chars; no base64 stored). */
const IMAGE_MAX_BYTES = 5 * 1024 * 1024;
/** Dedicated multer instance with the smaller 5 MB limit. */
const imageUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: IMAGE_MAX_BYTES, files: 1, fields: 5, fieldSize: 1_000 },
});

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
           n.content, (n.file_id is not null) as has_file, n.updated_at
      from notes n join note_collections c on c.id = n.collection_id
     where c.user_id = $1 and ($2::text is null or c.course_code = $2) and ($3 = '' or n.title ilike $4)
     order by c.course_code, n.lecture_no nulls last, n.id`;

  r.get('/notes', wrap(async (req, res) => {
    const q = v.str(req.query.q ?? '', { name: 'q', max: 100 });
    const col = req.query.collection ? collectionName(req.query.collection) : null;
    const rawList = await rows(NOTE_LIST, [req.user.id, col, q, v.like(q)]);
    const list = rawList.map(({ content, ...rest }) => {
      let preview = '';
      if (content) {
        try {
          const plain = decrypt(content, req.user.id);
          preview = plain.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
        } catch {
          preview = '';
        }
      }
      return { ...rest, preview };
    });
    res.json(list);
  }));

  r.get('/notes/collections', wrap(async (req, res) => {
    res.json(await rows(
      `select c.id, c.course_code as title, count(n.id)::int as notes
         from note_collections c left join notes n on n.collection_id = c.id
        where c.user_id = $1 group by c.id order by c.course_code`, [req.user.id]));
  }));

  // Rename a note collection / folder
  const renameCollection = wrap(async (req, res) => {
    const oldName = collectionName(req.params.name);
    const newName = collectionName(req.body.name || req.body.title || req.body.collection);
    if (oldName === newName) {
      return res.json({ ok: true, name: newName });
    }

    const existing = await one(
      `select id from note_collections where user_id = $1 and course_code = $2`,
      [req.user.id, newName]
    );
    if (existing) {
      bad('A folder with this name already exists', 409);
    }

    const row = await one(
      `update note_collections
          set course_code = $1
        where user_id = $2 and course_code = $3
        returning id, course_code as name`,
      [newName, req.user.id, oldName]
    );
    if (!row) notFound('Folder');

    res.json({ ok: true, name: row.name });
  });

  r.patch('/notes/collections/:name', renameCollection);
  r.put('/notes/collections/:name', renameCollection);

  r.get('/notes/:id', wrap(async (req, res) => {
    const note = await one(
      `select n.id, c.course_code as collection, n.title, n.lecture_no, n.paper, ${COLOR_NAME} as color,
              coalesce(n.content, '') as content, n.updated_at, f.id as file_id,
              f.storage_key, f.storage_provider,
              coalesce(fr.display_name, f.original_name) as original_name,
              coalesce(fr.mime_type, f.mime_type) as mime_type
         from notes n join note_collections c on c.id = n.collection_id
         left join files f on f.id = n.file_id and f.deleted_at is null and f.status = 'ready'
         left join lateral (
           select r.display_name, r.mime_type from public.file_references r
            where r.file_id=n.file_id and r.user_id=c.user_id
              and r.reference_kind='note' and r.source_id=n.id::text
            limit 1
         ) fr on true
        where n.id = $1 and c.user_id = $2`, [v.id(req.params.id), req.user.id]);
    if (!note) notFound('Note');
    const { file_id, storage_key, storage_provider, original_name, mime_type, ...out } = note;
    if (storage_key && file_id) {
      out.file_url = await createFileDeliveryUrl({
        id: file_id, storage_key, storage_provider, original_name, mime_type,
      }, req.user.id, storage);
      out.file_name = original_name;
    }
    if (out.content) {
      out.content = decrypt(out.content, req.user.id);
    }
    res.json(out);
  }));

  // Create a note on chosen paper (FR-44). Lecture_n numbering is computed in the same statement.
  r.post('/notes', wrap(async (req, res) => {
    const collection = collectionName(req.body.collection);
    const paper = v.oneOf(req.body.paper ?? 'plain', ['plain', 'grid', 'graph'], 'paper');
    const color = colorToHex(req.body.color);
    const rawContent = v.str(req.body.content ?? '', { name: 'Content', max: 200_000 });
    const title = v.str(req.body.title ?? '', { name: 'Title', max: 150 });
    const cleanContent = sanitizeNoteHtml(rawContent);
    const encryptedContent = cleanContent ? encrypt(cleanContent, req.user.id) : '';
    res.status(201).json(await createNote({ userId: req.user.id, collection, paper, color, content: encryptedContent, title, fileId: null }));
  }));

  r.put('/notes/:id', wrap(async (req, res) => {
    const sets = [], params = [v.id(req.params.id), req.user.id];
    let newCollectionName: string | null = null;
    if (req.body.content !== undefined) {
      const rawContent = v.str(req.body.content, { name: 'Content', max: 200_000 });
      const cleanContent = sanitizeNoteHtml(rawContent);
      const encryptedContent = cleanContent ? encrypt(cleanContent, req.user.id) : '';
      params.push(encryptedContent);
      sets.push(`content = $${params.length}`);
    }
    if (req.body.title !== undefined) { params.push(v.str(req.body.title, { name: 'Title', min: 1, max: 150 })); sets.push(`title = $${params.length}`); }
    if (req.body.collection !== undefined) {
      newCollectionName = collectionName(req.body.collection);
      const targetCol = await one(
        `insert into note_collections(user_id, course_code) values ($1, $2)
         on conflict (user_id, course_code) do update set course_code = excluded.course_code returning id`,
        [req.user.id, newCollectionName]
      );
      const nextNum = await one('select coalesce(max(lecture_no), 0) + 1 as n from notes where collection_id = $1', [targetCol.id]);
      params.push(targetCol.id);
      sets.push(`collection_id = $${params.length}`);
      params.push(nextNum.n);
      sets.push(`lecture_no = $${params.length}`);
    }
    if (!sets.length) bad('Nothing to update');
    const row = await one(
      `update notes n set ${sets.join(', ')}
         from note_collections c where n.id = $1 and c.id = n.collection_id and c.user_id = $2 returning n.id`, params);
    if (!row) notFound('Note');
    res.json({ ok: true, ...(newCollectionName ? { collection: newCollectionName } : {}) });
  }));

  r.delete('/notes/:id', wrap(async (req, res) => {
    const noteId = v.id(req.params.id);
    await tx(async t => {
      await t.query(
        `delete from public.file_references
          where user_id=$1 and reference_kind='note' and source_id=$2`,
        [req.user.id, noteId.toString()],
      );
      await t.query(`delete from notes n using note_collections c where n.id = $1 and c.id = n.collection_id and c.user_id = $2`, [noteId, req.user.id]);
    });
    res.json({ ok: true });
  }));

  // Upload an existing note (FR-45).
  r.post('/notes/upload', upload.single('file'), wrap(async (req, res) => {
    const collection = collectionName(req.body.collection || 'General');
    const db = { one, query };
    let fileRow;
    if (req.body.file_id) {
      const fileId = v.id(req.body.file_id, 'file id');
      fileRow = await one(
        `select * from files f
         where f.id=$1 and f.status='ready' and f.deleted_at is null
           and (f.owner_id=$2 or exists (
             select 1 from public.file_references r where r.file_id=f.id and r.user_id=$2
           ))`,
        [fileId, req.user.id],
      );
      if (!fileRow) notFound('Ready file');
      if (!['legacy', 'lecture_notes'].includes(fileRow.file_category)) {
        bad('File category does not match a study document', 409);
      }
      if (!['application/pdf', 'text/plain', 'text/markdown'].includes(fileRow.mime_type)) {
        bad('Study documents must be a PDF, text, or Markdown file', 409);
      }
    } else {
      fileRow = await saveUpload({ db, storage, userId: req.user.id, file: req.file, idempotencyKey: req.headers['idempotency-key'] });
    }
    try {
      const note = await createNote({ userId: req.user.id, collection, paper: 'plain', color: '#FFFFFF', content: null, title: fileRow.original_name.slice(0, 150), fileId: fileRow.id });
      await query(
        `insert into public.file_references(file_id,user_id,reference_kind,source_id,display_name,mime_type)
         values($1,$2,'note',$3,$4,$5) on conflict do nothing`,
        [fileRow.id, req.user.id, note.id.toString(), fileRow.original_name, fileRow.mime_type],
      );
      res.status(201).json({ id: note.id });
    } catch (err) { await discardFile({ db, storage, fileRow, userId: req.user.id }); throw err; }
  }));

  // ---------- Inline note images (images embedded in note content)

  /**
   * POST /notes/images
   * Accepts: multipart/form-data with field "image".
   * Validates real mime type against magic bytes (png | jpeg | gif | webp).
   * Max 5 MB. Stores with the shared saveUpload/storage service.
   * Returns { id, url } where url is a fresh signed URL.
   * No base64 is ever stored; note content HTML uses <img data-file-id="N">.
   */
  r.post('/notes/images', imageUpload.single('image'), wrap(async (req, res) => {
    const db = { one, query };
    let fileRow;
    if (req.body?.file_id) {
      const fileId = v.id(req.body.file_id, 'file id');
      fileRow = await one(
        `select id, owner_id, mime_type, file_category, storage_key, storage_provider, original_name, status, deleted_at
           from files f
          where f.id=$1 and f.status='ready' and f.deleted_at is null
            and (f.owner_id=$2 or exists (
              select 1 from public.file_references r where r.file_id=f.id and r.user_id=$2
            ))`,
        [fileId, req.user.id],
      );
      if (!fileRow || !IMAGE_MIMES.has(fileRow.mime_type)
        || !['image','legacy'].includes(fileRow.file_category)) notFound('Ready image');
    } else {
      if (!req.file) bad('No image file provided');
      const info = inspectUpload(req.file);
      if (!IMAGE_MIMES.has(info.mime)) {
        bad('Only PNG, JPEG, GIF and WebP images are allowed');
      }
      fileRow = await saveUpload({ db, storage, userId: req.user.id, file: req.file, idempotencyKey: req.headers['idempotency-key'] });
    }
    await query(
      `insert into public.file_references(file_id,user_id,reference_kind,source_id,display_name,mime_type)
       values($1,$2,'note',$3,$4,$5) on conflict do nothing`,
      [fileRow.id, req.user.id, `image:${fileRow.id}`, fileRow.original_name, fileRow.mime_type],
    );
    const url = fileRow.status === 'ready' ? await createFileDeliveryUrl(fileRow, req.user.id, storage) : null;
    res.status(201).json({
      id: fileRow.id,
      url,
      state: fileRow.status === 'ready' ? 'available' : 'unavailable',
    });
  }));

  /**
   * GET /notes/images/:id/url
   * Owner-only. Returns a fresh signed URL for an image previously uploaded
   * via POST /notes/images. Used to refresh expired URLs on note load.
   */
  r.get('/notes/images/:id/url', wrap(async (req, res) => {
    const fileId = v.id(req.params.id);
    const row = await one(
      `select f.id, f.storage_key, f.storage_provider, f.original_name, f.mime_type, f.status
         from files f
        where f.id = $1 and f.owner_id = $2 and f.deleted_at is null`,
      [fileId, req.user.id]);
    if (!row) notFound('Image');
    if (row.status !== 'ready') return res.json({ state: 'unavailable' });
    const url = await createFileDeliveryUrl(row, req.user.id, storage);
    if (!url) return res.json({ state: 'unavailable' });
    res.json({ state: 'available', url });
  }));

  async function createNote({ userId, collection, paper, color, content, title, fileId }) {
    return tx(async t => {
      const col = await t.one(
        `insert into note_collections(user_id, course_code) values ($1,$2)
         on conflict (user_id, course_code) do update set course_code = excluded.course_code returning id`, [userId, collection]);
      // Serialise concurrent creates in the same collection so lecture numbers stay unique.
      await t.query('select pg_advisory_xact_lock($1)', [col.id]);
      const { n } = await t.one('select coalesce(max(lecture_no), 0) + 1 as n from notes where collection_id = $1', [col.id]);
      const note = await t.one(
        `insert into notes(collection_id, file_id, title, lecture_no, paper, paper_color, content)
         values ($1,$2,$3,$4,$5::paper_type,$6,$7)
         returning id, title, lecture_no, paper`, [col.id, fileId, title || `Lecture_${n}`, n, paper, color, content]);
      if (fileId) {
        await t.query(
          `insert into public.file_references(file_id,user_id,reference_kind,source_id,display_name,mime_type)
           select $1,$2,'note',$3,$4,f.mime_type from public.files f where f.id=$1
           on conflict do nothing`,
          [fileId, userId, note.id.toString(), title || null],
        );
      }
      return note;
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

    // Edit a task's text (only the owner can).
  r.put('/todos/:id', wrap(async (req, res) => {
    const text = v.str(req.body.text, { name: 'Task', min: 1, max: 300 });
    const row = await one(
      `update todo_tasks set task_text = $3 where id = $1 and user_id = $2
       returning id, task_text as text, is_done as done, task_date as day`, [v.id(req.params.id), req.user.id, text]);
    if (!row) notFound('Task');
    res.json(row);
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
