import { Router } from 'express';
import multer from 'multer';
import { one, rows, query, tx } from '../db.js';
import { wrap, bad, notFound, HttpError } from '../middleware/errors.js';
import { upload, saveUpload, discardFile, inspectUpload } from '../services/files.js';
import { createFileDeliveryUrl } from '../services/storage-delivery.js';
import { colorToHex } from './me.js';
import { encrypt, decrypt } from '../services/crypto.js';
import { sanitizeNoteHtml } from '../services/sanitize.js';
import * as v from '../middleware/validate.js';
import type { AppDependencies } from '../types/app.js';

const COLOR_NAME = `case upper(n.paper_color) when '#FFFFFF' then 'white' when '#FDD8A8' then 'peach' when '#8FD3F6' then 'blue' else n.paper_color end`;
const MAX_NOTE_FOLDER_DEPTH = 8;
const MAX_NOTE_FOLDERS = 200;

const folderNameOf = (raw: unknown, field = 'Folder name'): string => {
  const s = v.str(raw, { name: field, min: 1, max: 80 }).replace(/\s+/g, ' ');
  if (/[\\/]/.test(s)) bad('A folder name cannot contain / or \\');
  return s;
};

const noteFolderIdOf = async (db: { one: typeof one }, raw: unknown, userId: string): Promise<number | null> => {
  if (raw === undefined || raw === null || raw === '') return null;
  const id = v.id(raw, 'parent_id');
  if (!(await db.one('select 1 from note_collections where id = $1 and user_id = $2', [id, userId]))) {
    notFound('Folder');
  }
  return id;
};

const noteAncestorsOf = (db: { rows: typeof rows }, folderId: number, userId: string) => db.rows(
  `with recursive up as (
     select id, parent_id, 1 as depth from note_collections where id = $1 and user_id = $2
     union all
     select c.id, c.parent_id, up.depth + 1 from note_collections c join up on c.id = up.parent_id where c.user_id = $2
   )
   select id, depth from up order by depth`,
  [folderId, userId],
);

const noteSubtreeHeight = async (db: { one: typeof one }, folderId: number, userId: string): Promise<number> =>
  (await db.one(
    `with recursive down as (
       select id, 1 as h from note_collections where id = $1 and user_id = $2
       union all
       select c.id, down.h + 1 from note_collections c join down on c.parent_id = down.id where c.user_id = $2
     )
     select max(h)::int as h from down`,
    [folderId, userId],
  ))?.h ?? 1;

async function ensureRootCollection(t: { one: typeof one }, userId: string, rawName: unknown): Promise<{ id: number; course_code: string }> {
  const name = folderNameOf(rawName, 'Collection');
  const existing = await t.one(
    `select id, course_code from note_collections
      where user_id = $1 and parent_id is null and lower(course_code) = lower($2)`,
    [userId, name],
  );
  if (existing) return existing;
  try {
    return await t.one(
      `insert into note_collections(user_id, course_code, parent_id)
       values ($1, $2, null)
       returning id, course_code`,
      [userId, name],
    );
  } catch (err: any) {
    if (err?.code === '23505') {
      const hit = await t.one(
        `select id, course_code from note_collections
          where user_id = $1 and parent_id is null and lower(course_code) = lower($2)`,
        [userId, name],
      );
      if (hit) return hit;
    }
    throw err;
  }
}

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
      `select n.id, n.type, n.message as text, n.is_read as read, n.created_at,
              n.request_id, n.message_id, n.question_id, n.answer_id,
              n.actor_id, actor.username as actor_username,
              n.comment_id, n.playlist_id, vc.video_id, pl.course_id
         from notifications n
         left join users actor on actor.id = n.actor_id
         left join video_comments vc on vc.id = n.comment_id
         left join playlists pl on pl.id = n.playlist_id
        where n.user_id = $1 order by n.created_at desc, n.id desc limit 50`, [req.user.id]));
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
    select n.id, n.collection_id, c.course_code as collection, n.title, n.lecture_no, n.paper, ${COLOR_NAME} as color,
           n.content, (n.file_id is not null) as has_file, n.file_id, f.status as file_status,
           coalesce(fr.mime_type, f.mime_type) as file_mime,
           coalesce(fr.display_name, f.original_name) as file_name,
           n.is_favorite, n.created_at, n.updated_at
      from notes n
      join note_collections c on c.id = n.collection_id
      left join files f on f.id = n.file_id and f.deleted_at is null
      left join lateral (
        select r.display_name, r.mime_type from public.file_references r
         where r.file_id = n.file_id and r.user_id = c.user_id
           and r.reference_kind = 'note' and r.source_id = n.id::text
         limit 1
      ) fr on true
     where c.user_id = $1
       and ($2::bigint is null or n.collection_id = $2)
       and ($3::text is null or c.course_code = $3)
       and ($4 = '' or n.title ilike $5)
     order by c.course_code, n.lecture_no nulls last, n.id`;

  r.get('/notes', wrap(async (req, res) => {
    const q = v.str(req.query.q ?? '', { name: 'q', max: 100 });
    const colId = req.query.collection_id ? v.id(req.query.collection_id, 'collection_id') : null;
    const col = !colId && req.query.collection ? folderNameOf(req.query.collection, 'Collection') : null;
    const rawList = await rows(NOTE_LIST, [req.user.id, colId, col, q, v.like(q)]);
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
    const thumbs = await rows(
      'select note_id, thumb from note_pdfs where thumb is not null and note_id = any($1::bigint[])',
      [list.map((n: any) => n.id)]);
    const byId = new Map(thumbs.map((t: any) => [String(t.note_id), t.thumb]));
    res.json(list.map((n: any) => {
      let thumb = null;
      try {
        const saved = byId.get(String(n.id));
        if (saved) thumb = decrypt(saved, req.user.id);
      } catch { /* show the text preview instead */ }
      return { ...n, thumb };
    }));
  }));

  r.get('/notes/collections', wrap(async (req, res) => {
    res.json(await rows(
      `select c.id, c.parent_id, c.course_code as title, c.course_code as name, c.created_at,
              count(n.id)::int as notes
         from note_collections c
         left join notes n on n.collection_id = c.id
        where c.user_id = $1
        group by c.id
        order by lower(c.course_code), c.id`, [req.user.id]));
  }));

  // Create a new empty folder or nested subfolder
  r.post('/notes/collections', wrap(async (req, res) => {
    const name = folderNameOf(req.body?.name ?? req.body?.title ?? req.body?.collection, 'Folder name');
    const folder = await tx(async t => {
      const parentId = await noteFolderIdOf(t, req.body?.parent_id, req.user.id);
      if (parentId && (await noteAncestorsOf(t, parentId, req.user.id)).length >= MAX_NOTE_FOLDER_DEPTH) {
        bad(`Folders can be nested at most ${MAX_NOTE_FOLDER_DEPTH} levels deep`);
      }
      const { n } = await t.one('select count(*)::int as n from note_collections where user_id = $1', [req.user.id]);
      if (n >= MAX_NOTE_FOLDERS) {
        bad(`You can have at most ${MAX_NOTE_FOLDERS} folders here`);
      }
      try {
        return await t.one(
          `insert into note_collections(user_id, course_code, parent_id)
           values ($1, $2, $3)
           returning id, parent_id, course_code as name, course_code as title, 0::int as notes, created_at`,
          [req.user.id, name, parentId],
        );
      } catch (err: any) {
        if (err?.code === '23505') bad('A folder with this name already exists here', 409);
        throw err;
      }
    });
    res.status(201).json(folder);
  }));

  // Rename or move a folder/subfolder by ID
  r.patch('/notes/collections/id/:id', wrap(async (req, res) => {
    const id = v.id(req.params.id);
    const b = req.body ?? {};
    if (b.name === undefined && b.parent_id === undefined) bad('Nothing to update');
    const updated = await tx(async t => {
      const cur = await t.one(
        'select id, parent_id, course_code from note_collections where id = $1 and user_id = $2 for update',
        [id, req.user.id],
      );
      if (!cur) notFound('Folder');
      const name = b.name !== undefined ? folderNameOf(b.name, 'Folder name') : null;
      let parentId: number | null = cur.parent_id;
      if (b.parent_id !== undefined) {
        parentId = await noteFolderIdOf(t, b.parent_id, req.user.id);
        if (parentId !== null) {
          const chain = await noteAncestorsOf(t, parentId, req.user.id);
          if (chain.some(a => a.id === id)) bad('A folder cannot be moved into itself or into one of its own subfolders');
          if (chain.length + (await noteSubtreeHeight(t, id, req.user.id)) > MAX_NOTE_FOLDER_DEPTH) {
            bad(`Folders can be nested at most ${MAX_NOTE_FOLDER_DEPTH} levels deep`);
          }
        }
      }
      try {
        return await t.one(
          `update note_collections
              set course_code = coalesce($3, course_code),
                  parent_id = $4
            where id = $1 and user_id = $2
            returning id, parent_id, course_code as name, course_code as title`,
          [id, req.user.id, name, parentId],
        );
      } catch (err: any) {
        if (err?.code === '23505') bad('A folder with this name already exists there', 409);
        throw err;
      }
    });
    res.json({ ok: true, ...updated });
  }));

  // Delete a folder and all subfolders & notes inside it
  r.delete('/notes/collections/id/:id', wrap(async (req, res) => {
    const id = v.id(req.params.id);
    await tx(async t => {
      const target = await t.one(
        'select id from note_collections where id = $1 and user_id = $2 for update',
        [id, req.user.id],
      );
      if (!target) return;
      const noteIds = await t.rows(
        `with recursive tree as (
           select id from note_collections where id = $1 and user_id = $2
           union all
           select c.id from note_collections c join tree on c.parent_id = tree.id where c.user_id = $2
         )
         select n.id::text as sid from notes n join tree on tree.id = n.collection_id`,
        [id, req.user.id],
      );
      if (noteIds.length) {
        await t.query(
          `delete from public.file_references
            where user_id = $1 and reference_kind = 'note' and source_id = any($2::text[])`,
          [req.user.id, noteIds.map(x => x.sid)],
        );
      }
      await t.query('delete from note_collections where id = $1 and user_id = $2', [id, req.user.id]);
    });
    res.json({ ok: true });
  }));

  // Legacy rename by folder name (kept for compatibility)
  const renameCollection = wrap(async (req, res) => {
    const oldName = folderNameOf(req.params.name, 'Collection');
    const newName = folderNameOf(req.body.name || req.body.title || req.body.collection, 'Collection');
    if (oldName === newName) {
      return res.json({ ok: true, name: newName });
    }
    const target = await one(
      `select id, parent_id from note_collections
        where user_id = $1 and course_code = $2
        order by parent_id nulls first, id limit 1`,
      [req.user.id, oldName],
    );
    if (!target) notFound('Folder');
    const clash = await one(
      `select id from note_collections
        where user_id = $1 and coalesce(parent_id, 0) = coalesce($2::bigint, 0)
          and lower(course_code) = lower($3) and id <> $4`,
      [req.user.id, target.parent_id, newName, target.id],
    );
    if (clash) bad('A folder with this name already exists', 409);

    const row = await one(
      `update note_collections
          set course_code = $1
        where id = $2 and user_id = $3
        returning id, course_code as name`,
      [newName, target.id, req.user.id],
    );
    res.json({ ok: true, name: row.name });
  });

  r.patch('/notes/collections/:name', renameCollection);
  r.put('/notes/collections/:name', renameCollection);

  // Signed file URL for opening uploaded PDF notes in the shared PdfReader
  r.get('/notes/:id/file', wrap(async (req, res) => {
    const f = await one(
      `select f.id, f.storage_key, f.storage_provider,
              coalesce(fr.display_name, f.original_name) as original_name,
              coalesce(fr.mime_type, f.mime_type) as mime_type
         from notes n
         join note_collections c on c.id = n.collection_id
         join files f on f.id = n.file_id and f.deleted_at is null and f.status = 'ready'
         left join lateral (
           select r.display_name, r.mime_type from public.file_references r
            where r.file_id = n.file_id and r.user_id = c.user_id
              and r.reference_kind = 'note' and r.source_id = n.id::text
            limit 1
         ) fr on true
        where n.id = $1 and c.user_id = $2`,
      [v.id(req.params.id), req.user.id],
    );
    if (!f) notFound('File');
    const url = await createFileDeliveryUrl(f, req.user.id, storage);
    if (!url) throw new HttpError(503, 'The file is temporarily unavailable. Please try again.');
    res.json({ url, name: f.original_name, mime: f.mime_type });
  }));

  // ---------- PDF copy of a written note (Read mode)
  const pdfUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 10 * 1024 * 1024, files: 1 } });
  const ownNote = async (noteId: number, userId: any) => {
    const n = await one(
      `select n.id from notes n join note_collections c on c.id = n.collection_id
        where n.id = $1 and c.user_id = $2`, [noteId, userId]);
    if (!n) notFound('Note');
  };

  r.put('/notes/:id/pdf', pdfUpload.single('file'), wrap(async (req, res) => {
    const noteId = v.id(req.params.id);
    await ownNote(noteId, req.user.id);
    if (!req.file || req.file.buffer.subarray(0, 5).toString() !== '%PDF-') bad('A PDF file is required');
    const thumb = String(req.body?.thumb ?? '');
    await query(
      `insert into note_pdfs (note_id, data, thumb) values ($1, $2, $3)
       on conflict (note_id) do update
         set data = excluded.data, thumb = excluded.thumb, updated_at = now()`,
      [noteId, encrypt(req.file!.buffer.toString('base64'), req.user.id),
       thumb.startsWith('data:image/jpeg;base64,') ? encrypt(thumb, req.user.id) : null]);
    res.json({ ok: true });
  }));

  r.get('/notes/:id/pdf', wrap(async (req, res) => {
    const noteId = v.id(req.params.id);
    await ownNote(noteId, req.user.id);
    const p = await one(
      `select p.data, p.updated_at < n.updated_at as stale
         from note_pdfs p join notes n on n.id = p.note_id where p.note_id = $1`, [noteId]);
    res.json(p && !p.stale ? { data: decrypt(p.data, req.user.id) } : { data: null });
  }));

  r.get('/notes/:id', wrap(async (req, res) => {
    const note = await one(
      `select n.id, n.collection_id, c.course_code as collection, n.title, n.lecture_no, n.paper, ${COLOR_NAME} as color,
              coalesce(n.content, '') as content, n.is_favorite, n.created_at, n.updated_at, f.id as file_id,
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
      out.file_mime = mime_type;
    }
    if (out.content) {
      out.content = decrypt(out.content, req.user.id);
    }
    res.json(out);
  }));

  // Create a note on chosen paper (FR-44). Supports collection_id (nested folders) or root collection name.
  r.post('/notes', wrap(async (req, res) => {
    const collectionId = req.body?.collection_id !== undefined && req.body?.collection_id !== null && req.body?.collection_id !== ''
      ? v.id(req.body.collection_id, 'collection_id')
      : null;
    const collection = collectionId ? null : folderNameOf(req.body.collection ?? 'General', 'Collection');
    const paper = v.oneOf(req.body.paper ?? 'plain', ['plain', 'grid', 'graph'], 'paper');
    const color = colorToHex(req.body.color);
    const rawContent = v.str(req.body.content ?? '', { name: 'Content', max: 200_000 });
    const title = v.str(req.body.title ?? '', { name: 'Title', max: 150 });
    const cleanContent = sanitizeNoteHtml(rawContent);
    const encryptedContent = cleanContent ? encrypt(cleanContent, req.user.id) : '';
    res.status(201).json(await createNote({
      userId: req.user.id,
      collection,
      collectionId,
      paper,
      color,
      content: encryptedContent,
      title,
      fileId: null,
    }));
  }));

  const updateNote = wrap(async (req, res) => {
    const noteId = v.id(req.params.id);
    const b = req.body ?? {};
    const result = await tx(async t => {
      const existing = await t.one(
        `select n.id, n.collection_id
           from notes n
           join note_collections c on c.id = n.collection_id
          where n.id = $1 and c.user_id = $2`,
        [noteId, req.user.id],
      );
      if (!existing) notFound('Note');

      const sets: string[] = [];
      const params: unknown[] = [noteId, req.user.id];
      let movedCol: { id: number; course_code: string } | null = null;

      if (b.content !== undefined) {
        const rawContent = v.str(b.content, { name: 'Content', max: 200_000 });
        const cleanContent = sanitizeNoteHtml(rawContent);
        const encryptedContent = cleanContent ? encrypt(cleanContent, req.user.id) : '';
        params.push(encryptedContent);
        sets.push(`content = $${params.length}`);
      }
      if (b.title !== undefined) {
        params.push(v.str(b.title, { name: 'Title', min: 1, max: 150 }));
        sets.push(`title = $${params.length}`);
      }
      if (b.is_favorite !== undefined) {
        if (typeof b.is_favorite !== 'boolean') bad('is_favorite must be true or false');
        params.push(b.is_favorite);
        sets.push(`is_favorite = $${params.length}`);
      }
      if (b.collection_id !== undefined) {
        const targetId = v.id(b.collection_id, 'collection_id');
        movedCol = await t.one(
          'select id, course_code from note_collections where id = $1 and user_id = $2',
          [targetId, req.user.id],
        );
        if (!movedCol) notFound('Folder');
      } else if (b.collection !== undefined) {
        movedCol = await ensureRootCollection(t, req.user.id, b.collection);
      }

      if (movedCol && movedCol.id !== existing.collection_id) {
        const nextNum = await t.one('select coalesce(max(lecture_no), 0) + 1 as n from notes where collection_id = $1', [movedCol.id]);
        params.push(movedCol.id);
        sets.push(`collection_id = $${params.length}`);
        params.push(nextNum.n);
        sets.push(`lecture_no = $${params.length}`);
      }

      if (!sets.length) {
        if (movedCol) return { ok: true, collection: movedCol.course_code, collection_id: movedCol.id };
        bad('Nothing to update');
      }
      await t.query(
        `update notes n set ${sets.join(', ')}
           from note_collections c
          where n.id = $1 and c.id = n.collection_id and c.user_id = $2`,
        params,
      );
      return {
        ok: true,
        ...(movedCol ? { collection: movedCol.course_code, collection_id: movedCol.id } : {}),
      };
    });
    res.json(result);
  });

  r.put('/notes/:id', updateNote);
  r.patch('/notes/:id', updateNote);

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

  // Upload an existing PDF note (FR-45). Strictly PDF only (no images or other formats).
  r.post('/notes/upload', upload.single('file'), wrap(async (req, res) => {
    const collectionId = req.body?.collection_id !== undefined && req.body?.collection_id !== null && req.body?.collection_id !== ''
      ? v.id(req.body.collection_id, 'collection_id')
      : null;
    const collection = collectionId ? null : folderNameOf(req.body?.collection || 'General', 'Collection');
    if (collectionId !== null) {
      const target = await one('select 1 from note_collections where id = $1 and user_id = $2', [collectionId, req.user.id]);
      if (!target) notFound('Folder');
    }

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
      if (fileRow.mime_type !== 'application/pdf') {
        bad('Only PDF files are allowed for notes', 409);
      }
    } else {
      const info = inspectUpload(req.file);
      if (info.mime !== 'application/pdf') {
        bad('Only PDF files are allowed for notes');
      }
      fileRow = await saveUpload({ db, storage, userId: req.user.id, file: req.file, idempotencyKey: req.headers['idempotency-key'] });
    }
    const cleanTitle = fileRow.original_name.replace(/\.pdf$/i, '').trim().slice(0, 150) || fileRow.original_name.slice(0, 150);
    try {
      const note = await createNote({
        userId: req.user.id,
        collection,
        collectionId,
        paper: 'plain',
        color: '#FFFFFF',
        content: null,
        title: cleanTitle,
        fileId: fileRow.id,
      });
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

    async function createNote({
    userId,
    collection,
    collectionId = null,
    paper,
    color,
    content,
    title,
    fileId,
  }: {
    userId: string;
    collection?: string | null;
    collectionId?: number | null;
    paper: string;
    color: string;
    content: string | null;
    title: string;
    fileId: number | null;
  }) {
    return tx(async t => {
      let col: { id: number; course_code: string } | null = null;
      if (collectionId !== null && collectionId !== undefined) {
        col = await t.one(
          'select id, course_code from note_collections where id = $1 and user_id = $2',
          [collectionId, userId],
        );
        if (!col) notFound('Folder');
      } else {
        col = await ensureRootCollection(t, userId, collection || 'General');
      }
      // Serialise concurrent creates in the same folder so lecture numbers stay unique.
      await t.query('select pg_advisory_xact_lock($1)', [col.id]);
      const { n } = await t.one('select coalesce(max(lecture_no), 0) + 1 as n from notes where collection_id = $1', [col.id]);
      const note = await t.one(
        `insert into notes(collection_id, file_id, title, lecture_no, paper, paper_color, content)
         values ($1,$2,$3,$4,$5::paper_type,$6,$7)
         returning id, collection_id, title, lecture_no, paper, is_favorite, created_at`,
        [col.id, fileId, title || `Lecture_${n}`, n, paper, color, content],
      );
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

    // ---------- To-do (Personal tasks, Scheduled tasks + Reminders, Categories & Daily-reset tasks)
  const TODAY = `(now() at time zone p.timezone)::date`;
  const PRIORITY_VALUES = ['low', 'medium', 'high'] as const;
  const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
  const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/;
  const HEX_RE = /^#[0-9A-Fa-f]{6}$/;

  const parseDueDate = (raw: unknown): string | null => {
    if (raw === undefined || raw === null || raw === '') return null;
    const s = v.str(raw, { name: 'Due date', min: 10, max: 10 });
    if (!DATE_RE.test(s)) bad('Due date must be in YYYY-MM-DD format');
    const [y, m, d] = s.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
      bad('Due date is not a valid calendar date');
    }
    return s;
  };

  const parseDueTime = (raw: unknown): string | null => {
    if (raw === undefined || raw === null || raw === '') return null;
    const s = v.str(raw, { name: 'Due time', min: 5, max: 8 });
    if (!TIME_RE.test(s)) bad('Due time must be in HH:MM format');
    return s.length === 5 ? `${s}:00` : s;
  };

  const parseOffsetMinutes = (raw: unknown): number | null => {
    if (raw === undefined || raw === null || raw === '') return null;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 1 || n > 10080) {
      bad('Reminder lead time must be between 1 minute and 7 days (10080 minutes)');
    }
    return n;
  };

  const resolveCategoryId = async (userId: string, raw: unknown): Promise<number | null> => {
    if (raw === undefined || raw === null || raw === '') return null;
    const catId = v.id(raw, 'category_id');
    const hit = await one('select id from todo_categories where id = $1 and user_id = $2', [catId, userId]);
    if (!hit) notFound('Category');
    return hit.id;
  };

  const TODO_SELECT = `
    t.id,
    t.task_text as text,
    t.task_text as title,
    coalesce(t.description, '') as description,
    t.is_done as done,
    t.task_date as day,
    t.daily_reset,
    t.category_id,
    cat.name as category_name,
    cat.color as category_color,
    t.priority,
    to_char(t.due_date, 'YYYY-MM-DD') as due_date,
    to_char(t.due_time, 'HH24:MI') as due_time,
    t.due_at,
    t.reminder_enabled,
    t.reminder_offset_minutes,
    t.remind_email,
    t.remind_at,
    t.reminder_sent_at,
    t.completed_at,
    t.created_at,
    t.updated_at,
    to_char(${TODAY}, 'YYYY-MM-DD') as user_today`;

  r.get('/todos/categories', wrap(async (req, res) => {
    res.json(await rows(
      `select c.id, c.name, c.color, c.created_at,
              count(t.id)::int as total_tasks,
              count(t.id) filter (where t.is_done)::int as done_tasks
         from todo_categories c
         join user_profiles p on p.user_id = c.user_id
         left join todo_tasks t on t.category_id = c.id
           and (not t.daily_reset or t.task_date = ${TODAY})
        where c.user_id = $1
        group by c.id
        order by lower(c.name), c.id`,
      [req.user.id],
    ));
  }));

  r.post('/todos/categories', wrap(async (req, res) => {
    const name = v.str(req.body?.name, { name: 'Category name', min: 1, max: 40 }).replace(/\s+/g, ' ');
    const rawColor = req.body?.color ? v.str(req.body.color, { name: 'Color', min: 7, max: 7 }) : '#2f86a3';
    if (!HEX_RE.test(rawColor)) bad('Category color must be a hex color like #2f86a3');
    const existing = await one(
      'select id from todo_categories where user_id = $1 and lower(name) = lower($2)',
      [req.user.id, name],
    );
    if (existing) bad('A category with this name already exists', 409);
    const { n } = await one('select count(*)::int as n from todo_categories where user_id = $1', [req.user.id]);
    if (n >= 50) bad('You can create at most 50 categories', 409);

    const created = await one(
      `insert into todo_categories(user_id, name, color)
       values ($1, $2, $3)
       returning id, name, color, created_at, 0::int as total_tasks, 0::int as done_tasks`,
      [req.user.id, name, rawColor],
    );
    res.status(201).json(created);
  }));

  r.patch('/todos/categories/:id', wrap(async (req, res) => {
    const catId = v.id(req.params.id, 'category_id');
    const cur = await one('select id, name, color from todo_categories where id = $1 and user_id = $2', [catId, req.user.id]);
    if (!cur) notFound('Category');

    const name = req.body?.name !== undefined
      ? v.str(req.body.name, { name: 'Category name', min: 1, max: 40 }).replace(/\s+/g, ' ')
      : cur.name;
    const color = req.body?.color !== undefined
      ? v.str(req.body.color, { name: 'Color', min: 7, max: 7 })
      : cur.color;
    if (!HEX_RE.test(color)) bad('Category color must be a hex color like #2f86a3');

    if (name.toLowerCase() !== cur.name.toLowerCase()) {
      const clash = await one(
        'select id from todo_categories where user_id = $1 and lower(name) = lower($2) and id <> $3',
        [req.user.id, name, catId],
      );
      if (clash) bad('A category with this name already exists', 409);
    }

    const updated = await one(
      `update todo_categories set name = $3, color = $4 where id = $1 and user_id = $2
       returning id, name, color, created_at`,
      [catId, req.user.id, name, color],
    );
    res.json(updated);
  }));

  r.delete('/todos/categories/:id', wrap(async (req, res) => {
    await query('delete from todo_categories where id = $1 and user_id = $2', [v.id(req.params.id, 'category_id'), req.user.id]);
    res.json({ ok: true });
  }));

  r.get('/todos', wrap(async (req, res) => {
    res.json(await rows(
      `select ${TODO_SELECT}
         from todo_tasks t
         join user_profiles p on p.user_id = t.user_id
         left join todo_categories cat on cat.id = t.category_id
        where t.user_id = $1
          and (not t.daily_reset or t.task_date = ${TODAY})
        order by t.is_done asc,
                 t.due_date asc nulls last,
                 t.due_time asc nulls last,
                 t.id desc`,
      [req.user.id],
    ));
  }));

  r.post('/todos', wrap(async (req, res) => {
    const b = req.body ?? {};
    const text = v.str(b.text ?? b.title, { name: 'Task', min: 1, max: 300 });
    const description = b.description !== undefined && b.description !== null
      ? v.str(b.description, { name: 'Details', max: 2000 }) || null
      : null;
    const priority = b.priority !== undefined
      ? v.oneOf(b.priority, [...PRIORITY_VALUES], 'priority')
      : 'medium';
    const categoryId = await resolveCategoryId(req.user.id, b.category_id);
    const dueDate = parseDueDate(b.due_date);
    const dueTime = dueDate ? parseDueTime(b.due_time) : null;

    // Personal (no-deadline) or scheduled tasks persist across days; plain `{ text }` preserves legacy midnight reset.
    const dailyReset = dueDate ? false : (typeof b.daily_reset === 'boolean' ? b.daily_reset : true);

    const reminderRequested = Boolean(b.reminder_enabled);
    if (reminderRequested && !dueDate) {
      bad('Reminders require a scheduled due date');
    }
    const reminderEnabled = Boolean(dueDate && reminderRequested);
    const reminderOffset = reminderEnabled ? (parseOffsetMinutes(b.reminder_offset_minutes) ?? 30) : null;
    const remindEmail = reminderEnabled ? Boolean(b.remind_email) : false;

    const inserted = await one(
      `insert into todo_tasks(
         user_id, task_text, description, category_id, priority, daily_reset, task_date,
         due_date, due_time, due_at,
         reminder_enabled, reminder_offset_minutes, remind_email, remind_at
       )
       select $1, $2, $3, $4, $5, $6, coalesce($7::date, ${TODAY}),
              $7::date, $8::time,
              case when $7::date is not null and $8::time is not null
                   then (($7::date + $8::time) at time zone p.timezone)
                   else null end,
              $9, $10, $11,
              case when $9 and $7::date is not null
                   then ((($7::date + coalesce($8::time, time '09:00:00')) at time zone p.timezone) - ($10::int * interval '1 minute'))
                   else null end
         from user_profiles p
        where p.user_id = $1
          and (select count(*) from todo_tasks x where x.user_id = $1 and (not x.daily_reset or x.task_date = ${TODAY})) < 300
       returning id`,
      [
        req.user.id,
        text,
        description,
        categoryId,
        priority,
        dailyReset,
        dueDate,
        dueTime,
        reminderEnabled,
        reminderOffset,
        remindEmail,
      ],
    );
    if (!inserted) bad('You can have at most 300 active tasks at once', 409);

    const fullRow = await one(
      `select ${TODO_SELECT}
         from todo_tasks t
         join user_profiles p on p.user_id = t.user_id
         left join todo_categories cat on cat.id = t.category_id
        where t.id = $1 and t.user_id = $2`,
      [inserted.id, req.user.id],
    );
    res.status(201).json(fullRow);
  }));

  // "Create a new schedule": replace today's daily-reset list in one go (keeps personal & scheduled tasks safe).
  r.post('/todos/schedule', wrap(async (req, res) => {
    const tasks = (Array.isArray(req.body.tasks) ? req.body.tasks : []).slice(0, 100).map(t => v.str(t, { name: 'Task', min: 1, max: 300 }));
    res.json(await tx(async t => {
      await t.query(
        `delete from todo_tasks x using user_profiles p
          where x.user_id = $1 and p.user_id = $1 and x.daily_reset and x.task_date = ${TODAY}`,
        [req.user.id],
      );
      if (!tasks.length) return [];
      return t.rows(
        `insert into todo_tasks(user_id, task_text, task_date, daily_reset)
         select $1, x, ${TODAY}, true from unnest($2::text[]) with ordinality as u(x, ord), user_profiles p
          where p.user_id = $1 order by ord
         returning id, task_text as text, task_text as title, is_done as done, task_date as day, daily_reset`,
        [req.user.id, tasks],
      );
    }));
  }));

  const updateTodo = wrap(async (req, res) => {
    const taskId = v.id(req.params.id);
    const cur = await one('select * from todo_tasks where id = $1 and user_id = $2', [taskId, req.user.id]);
    if (!cur) notFound('Task');

    const b = req.body ?? {};
    const hasFields = Object.keys(b).length > 0;

    // Empty PATCH body toggles completion (backward-compatible with simple checkbox calls)
    if (!hasFields && req.method === 'PATCH') {
      const toggled = await one(
        `update todo_tasks
            set is_done = not is_done,
                completed_at = case when not is_done then now() else null end
          where id = $1 and user_id = $2
          returning id, is_done as done, completed_at`,
        [taskId, req.user.id],
      );
      return res.json({ ok: true, ...toggled });
    }

    const nextText = (b.text !== undefined || b.title !== undefined)
      ? v.str(b.text ?? b.title, { name: 'Task', min: 1, max: 300 })
      : cur.task_text;
    const nextDesc = b.description !== undefined
      ? (b.description ? v.str(b.description, { name: 'Details', max: 2000 }) || null : null)
      : cur.description;
    const nextPriority = b.priority !== undefined
      ? v.oneOf(b.priority, [...PRIORITY_VALUES], 'priority')
      : cur.priority;
    const nextCatId = b.category_id !== undefined
      ? await resolveCategoryId(req.user.id, b.category_id)
      : cur.category_id;

    const curDueDate = cur.due_date ? String(cur.due_date).slice(0, 10) : null;
    const curDueTime = cur.due_time ? String(cur.due_time).slice(0, 8) : null;

    const nextDueDate = b.due_date !== undefined ? parseDueDate(b.due_date) : curDueDate;
    const nextDueTime = nextDueDate
      ? (b.due_time !== undefined ? parseDueTime(b.due_time) : curDueTime)
      : null;

    const nextDailyReset = nextDueDate
      ? false
      : (typeof b.daily_reset === 'boolean' ? b.daily_reset : cur.daily_reset);

    let nextDone = cur.is_done;
    if (b.done !== undefined) {
      if (typeof b.done !== 'boolean') bad('done must be true or false');
      nextDone = b.done;
    }

    const nextReminderEnabled = b.reminder_enabled !== undefined
      ? Boolean(b.reminder_enabled)
      : Boolean(cur.reminder_enabled);
    if (nextReminderEnabled && !nextDueDate) {
      bad('Reminders require a scheduled due date');
    }

    const finalReminderEnabled = Boolean(nextDueDate && nextReminderEnabled);
    const nextOffset = finalReminderEnabled
      ? (b.reminder_offset_minutes !== undefined ? parseOffsetMinutes(b.reminder_offset_minutes) : (cur.reminder_offset_minutes ?? 30))
      : null;
    const nextRemindEmail = finalReminderEnabled
      ? (b.remind_email !== undefined ? Boolean(b.remind_email) : Boolean(cur.remind_email))
      : false;

    const scheduleChanged =
      nextDueDate !== curDueDate
      || nextDueTime !== curDueTime
      || finalReminderEnabled !== Boolean(cur.reminder_enabled)
      || nextOffset !== (cur.reminder_offset_minutes ?? null)
      || nextRemindEmail !== Boolean(cur.remind_email);

    await one(
      `update todo_tasks t
          set task_text = $3,
              description = $4,
              category_id = $5,
              priority = $6,
              daily_reset = $7,
              due_date = $8::date,
              due_time = $9::time,
              due_at = case when $8::date is not null and $9::time is not null
                            then (($8::date + $9::time) at time zone p.timezone)
                            else null end,
              is_done = $10,
              completed_at = case when $10 and not t.is_done then now()
                                  when not $10 then null
                                  else t.completed_at end,
              reminder_enabled = $11,
              reminder_offset_minutes = $12,
              remind_email = $13,
              remind_at = case when $11 and $8::date is not null
                               then ((($8::date + coalesce($9::time, time '09:00:00')) at time zone p.timezone) - ($12::int * interval '1 minute'))
                               else null end,
              reminder_sent_at = case when not $11 then null
                                      when $14 then null
                                      else t.reminder_sent_at end
         from user_profiles p
        where t.id = $1 and t.user_id = $2 and p.user_id = t.user_id
       returning t.id`,
      [
        taskId,
        req.user.id,
        nextText,
        nextDesc,
        nextCatId,
        nextPriority,
        nextDailyReset,
        nextDueDate,
        nextDueTime,
        nextDone,
        finalReminderEnabled,
        nextOffset,
        nextRemindEmail,
        scheduleChanged,
      ],
    );

    const updated = await one(
      `select ${TODO_SELECT}
         from todo_tasks t
         join user_profiles p on p.user_id = t.user_id
         left join todo_categories cat on cat.id = t.category_id
        where t.id = $1 and t.user_id = $2`,
      [taskId, req.user.id],
    );
    res.json({ ok: true, ...updated });
  });

  r.put('/todos/:id', updateTodo);
  r.patch('/todos/:id', updateTodo);

  r.delete('/todos/:id', wrap(async (req, res) => {
    await query('delete from todo_tasks where id = $1 and user_id = $2', [v.id(req.params.id), req.user.id]);
    res.json({ ok: true });
  }));

  return r;
}