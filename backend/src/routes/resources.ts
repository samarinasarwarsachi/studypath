import { Router } from 'express';
import { one, rows, query, tx } from '../db.js';
import { wrap, bad, notFound, HttpError } from '../middleware/errors.js';
import { upload, saveUpload, discardFile, withOwnName } from '../services/files.js';
import { createFileDeliveryUrl } from '../services/storage-delivery.js';
import { notify } from '../services/notify.js';
import { scoreRequest } from '../services/membership.js';
import { config } from '../config.js';
import { limit, byUser } from '../middleware/limits.js';
import * as v from '../middleware/validate.js';
import type { AppDependencies } from '../types/app.js';
import { ratingJson } from '../services/sharer-rating.js';

/** Books, research papers, and the request -> accept -> send -> save -> rate workflow (UC-07..09). */
/** Puts the requested file into the chat of the two members and marks the request as sent. Runs inside a transaction. */
async function deliver(
  t: any, id: number,
  rr: { owner_id: string; requester_id: string; resource_id: number; title: string; kind: string },
  fileId: number, username: string, uploadedName: string | null = null,
) {
  const conv = await t.one(
    `insert into conversations(user_low_id, user_high_id)
     values (least($1::uuid,$2::uuid), greatest($1::uuid,$2::uuid))
     on conflict (user_low_id, user_high_id) do update set user_low_id = excluded.user_low_id returning id`,
    [rr.owner_id, rr.requester_id]);
  const msg = await t.one(
    `insert into messages(conversation_id, sender_id, body, file_id, share_kind) values ($1,$2,$3,$4,$5) returning id`,
    [conv.id, rr.owner_id, `Here is the file you requested: ${rr.title}`, fileId, rr.kind === 'book' ? 'book' : null]);
  await t.query(`update conversations set last_message_at = now(), status = 'accepted' where id = $1`, [conv.id]);
  await t.query(`update resource_requests set status = 'sent', sent_at = now(), delivered_message_id = $2 where id = $1`, [id, msg.id]);
  // The owner's own file name: the shared files row may hold another student's name.
  const fileMetadata = await t.one(
    `select coalesce($4::text, fr.display_name, f.original_name) as original_name,
            coalesce(fr.mime_type, f.mime_type) as mime_type
       from files f
       left join public.file_references fr
         on fr.file_id=f.id and fr.user_id=$2 and fr.reference_kind='library' and fr.source_id=$3
      where f.id=$1`,
    [fileId, rr.owner_id, rr.resource_id.toString(), uploadedName]);
  await t.query(
    `insert into public.file_references(file_id,user_id,reference_kind,source_id,display_name,mime_type)
     values
       ($1,$2,'dm',$3,$5,$6),
       ($1,$4,'dm',$3,$5,$6),
       ($1,$2,'resource_request',$7,$5,$6),
       ($1,$4,'resource_request',$7,$5,$6)
     on conflict do nothing`,
    [fileId, rr.owner_id, msg.id.toString(), rr.requester_id, fileMetadata.original_name, fileMetadata.mime_type, id.toString()],
  );
  await notify(t, {
    userId: rr.requester_id, actorId: rr.owner_id, type: 'resource_received', requestId: id, messageId: msg.id,
    message: `${username} sent you a resource file!`
  });
}

export default function resourceRoutes({ storage }: Pick<AppDependencies, 'storage'>) {
  const r = Router();
  const kindOf = q => v.oneOf(q, ['book', 'paper'], 'kind');
  let cancelledAtSupported = false;
  const hasCancelledAt = async (db: { one: typeof one }) => {
    if (cancelledAtSupported) return true;
    const found = await db.one(
      `select 1 from information_schema.columns
        where table_schema = 'public' and table_name = 'resource_requests' and column_name = 'cancelled_at'`,
    );
    if (found) cancelledAtSupported = true;
    return Boolean(found);
  };

  // ---- Research metadata validators (papers)
  const DOI_RE = /^10\.\d{4,9}\/\S+$/i;
  const doiOf = (raw: unknown): string | null => {
    const s = v.str(raw ?? '', { name: 'DOI', max: 200 }).replace(/^(https?:\/\/)?(dx\.)?doi\.org\//i, '').replace(/^doi:\s*/i, '').trim();
    if (!s) return null;
    // DOI_STRICT=1 -> real DOI format only. Default (development): any 3-200 character value without spaces, so dummy DOIs like DUMMY-001 work.
    const strict = ['1', 'true', 'yes', 'on'].includes(String(process.env.DOI_STRICT ?? '').toLowerCase());
    if (strict ? !DOI_RE.test(s) : !/^\S{3,200}$/.test(s)) bad(strict ? 'DOI is not valid (example: 10.1145/3292500.3330701)' : 'DOI must be 3-200 characters without spaces (a real DOI like 10.1145/3292500.3330701, or a dummy like DUMMY-001)');
    return s;
  };
  const yearOf = (raw: unknown): number | null => {
    if (raw === undefined || raw === null || raw === '') return null;
    const n = Number(raw);
    if (!Number.isInteger(n) || n < 1800 || n > new Date().getFullYear() + 1) bad('Year is not valid');
    return n;
  };
  const tagsOf = (raw: unknown): string[] => {
    if (raw === undefined || raw === null) return [];
    if (!Array.isArray(raw)) bad('Tags must be a list');
    const clean = [...new Set((raw as unknown[]).map(t => v.str(t, { name: 'Tag', max: 30 }).toLowerCase().replace(/\s+/g, ' ')).filter(Boolean))];
    if (clean.length > 8) bad('You can add at most 8 tags');
    return clean;
  };

  // ---- Folders (Drive-style) ---------------------------------------------------------------------------------
  const MAX_FOLDER_DEPTH = 8, MAX_FOLDERS = 200;
  const folderNameOf = (raw: unknown): string => {
    const s = v.str(raw, { name: 'Folder name', min: 1, max: 80 }).replace(/\s+/g, ' ');
    if (/[\\/]/.test(s)) bad('A folder name cannot contain / or \\');
    return s;
  };
  /** null / '' -> top level. Otherwise the folder must be MINE and of the same kind. */
  const folderIdOf = async (db: { one: typeof one }, raw: unknown, userId: string, kind: string): Promise<number | null> => {
    if (raw === undefined || raw === null || raw === '') return null;
    const id = v.id(raw, 'folder_id');
    if (!(await db.one('select 1 from library_folders where id = $1 and user_id = $2 and kind = $3::resource_type', [id, userId, kind]))) notFound('Folder');
    return id;
  };
  /** The folder and all of its parents, nearest first (depth 1 = the folder itself). */
  const ancestorsOf = (db: { rows: typeof rows }, folderId: number, userId: string) => db.rows(
    `with recursive up as (
       select id, parent_id, 1 as depth from library_folders where id = $1 and user_id = $2
       union all
       select f.id, f.parent_id, up.depth + 1 from library_folders f join up on f.id = up.parent_id where f.user_id = $2)
     select id, depth from up order by depth`, [folderId, userId]);
  /** Height of the subtree under a folder (1 = no subfolders), so a move cannot push it past the depth limit. */
  const subtreeHeight = async (db: { one: typeof one }, folderId: number, userId: string): Promise<number> => (await db.one(
    `with recursive down as (
       select id, 1 as h from library_folders where id = $1 and user_id = $2
       union all
       select f.id, down.h + 1 from library_folders f join down on f.parent_id = down.id where f.user_id = $2)
     select max(h)::int as h from down`, [folderId, userId]))?.h ?? 1;

  // List every folder of the chosen kind. The page builds the tree, breadcrumbs and counts from this flat list.
  r.get('/folders', wrap(async (req, res) => {
    res.json(await rows(
      `select id, kind, parent_id, name, created_at from library_folders
        where user_id = $1 and kind = $2::resource_type order by lower(name)`, [req.user.id, kindOf(req.query.kind)]));
  }));

  r.post('/folders', limit({ max: 60, key: byUser }), wrap(async (req, res) => {
    const kind = kindOf(req.body.kind);
    const name = folderNameOf(req.body.name);
    const folder = await tx(async t => {
      const parentId = await folderIdOf(t, req.body.parent_id, req.user.id, kind);
      if (parentId && (await ancestorsOf(t, parentId, req.user.id)).length >= MAX_FOLDER_DEPTH) bad(`Folders can be nested at most ${MAX_FOLDER_DEPTH} levels deep`);
      if ((await t.one('select count(*)::int as n from library_folders where user_id = $1 and kind = $2::resource_type', [req.user.id, kind])).n >= MAX_FOLDERS)
        bad(`You can have at most ${MAX_FOLDERS} folders here`);
      try {
        return await t.one(
          'insert into library_folders(user_id, kind, parent_id, name) values ($1,$2::resource_type,$3,$4) returning id, kind, parent_id, name, created_at',
          [req.user.id, kind, parentId, name]);
      } catch (err) { if (err.code === '23505') bad('A folder with this name already exists here', 409); throw err; }
    });
    res.status(201).json(folder);
  }));

  // Rename and/or move a folder (to another folder or back to the top level with parent_id: null).
  r.patch('/folders/:id', wrap(async (req, res) => {
    const id = v.id(req.params.id);
    const b = req.body ?? {};
    if (b.name === undefined && b.parent_id === undefined) bad('Nothing to update');
    await tx(async t => {
      const cur = await t.one('select id, kind, parent_id from library_folders where id = $1 and user_id = $2 for update', [id, req.user.id]);
      if (!cur) notFound('Folder');
      const name = b.name !== undefined ? folderNameOf(b.name) : null;
      let parentId: number | null = cur.parent_id;
      if (b.parent_id !== undefined) {
        parentId = await folderIdOf(t, b.parent_id, req.user.id, cur.kind);
        if (parentId !== null) {
          const chain = await ancestorsOf(t, parentId, req.user.id);
          if (chain.some(a => a.id === id)) bad('A folder cannot be moved into itself or into one of its own subfolders');
          if (chain.length + (await subtreeHeight(t, id, req.user.id)) > MAX_FOLDER_DEPTH) bad(`Folders can be nested at most ${MAX_FOLDER_DEPTH} levels deep`);
        }
      }
      try {
        await t.query('update library_folders set name = coalesce($3, name), parent_id = $4 where id = $1 and user_id = $2', [id, req.user.id, name, parentId]);
      } catch (err) { if (err.code === '23505') bad('A folder with this name already exists there', 409); throw err; }
    });
    res.json({ ok: true });
  }));

  // Delete a folder. Nothing inside is lost: books / papers and subfolders move up to the parent folder (or the top level).
  r.delete('/folders/:id', wrap(async (req, res) => {
    const id = v.id(req.params.id);
    await tx(async t => {
      const cur = await t.one('select id, parent_id from library_folders where id = $1 and user_id = $2 for update', [id, req.user.id]);
      if (!cur) return; // already gone: deleting twice is fine
      // Free its name first, so a subfolder called the same as this folder can move up into its place without a clash.
      await t.query(`update library_folders set name = '~deleting~' || id::text where id = $1`, [id]);
      // A subfolder that has the same name as one already in the parent would clash: give it a numbered name first.
      const kids = await t.rows('select id, name from library_folders where parent_id = $1 and user_id = $2 order by id', [id, req.user.id]);
      for (const k of kids) {
        let name = k.name, n = 1;
        while (await t.one(
          `select 1 from library_folders where user_id = $1 and kind = (select kind from library_folders where id = $2)
              and coalesce(parent_id, 0) = coalesce($3::bigint, 0) and lower(name) = lower($4)`, [req.user.id, id, cur.parent_id, name])) {
          n++; name = `${k.name.slice(0, 70)} (${n})`;
        }
        await t.query('update library_folders set parent_id = $2, name = $3 where id = $1', [k.id, cur.parent_id, name]);
      }
      await t.query('update user_resources set folder_id = $3 where user_id = $1 and folder_id = $2', [req.user.id, id, cur.parent_id]);
      await t.query('delete from library_folders where id = $1 and user_id = $2', [id, req.user.id]);
    });
    res.json({ ok: true });
  }));

  // ---- My Books / My Research Papers (FR-23, FR-24)
  r.get('/items', wrap(async (req, res) => {
    res.json(await rows(
      // CHANGED: title is my own custom name for the item when I set one, otherwise the shared catalogue title
      `select r.id, r.type as kind, coalesce(ur.custom_title, r.title) as title, coalesce(r.author,'') as author, f.name as field,
              r.publication_name, r.year, r.doi, (ur.file_id is not null) as has_file, ur.file_id,
              attached_file.status as file_status, ur.added_at,
              ur.reading_status, ur.notes, ur.tags, ur.is_favorite, ur.folder_id
         from user_resources ur
         join resources r on r.id = ur.resource_id
         left join research_fields f on f.id = r.field_id
         left join files attached_file on attached_file.id = ur.file_id
              and attached_file.deleted_at is null
        where ur.user_id = $1 and r.type = $2
        order by f.name nulls last, coalesce(ur.custom_title, r.title)`, [req.user.id, kindOf(req.query.kind)]));
  }));

  r.post('/items', wrap(async (req, res) => {
    const kind = kindOf(req.body.kind);
    // Collapse inner whitespace so "Clean  Code" and "Clean Code" share one catalogue row.
    const title = v.str(req.body.title, { name: 'Title', min: 1, max: 300 }).replace(/\s+/g, ' ');
    const author = v.str(req.body.author ?? '', { name: 'Author', max: 300 }).replace(/\s+/g, ' ');
    const field = kind === 'paper' ? v.str(req.body.field ?? '', { name: 'Field', max: 80 }) : '';
    const publication = kind === 'paper' ? v.str(req.body.publication_name ?? '', { name: 'Publication', max: 200 }) : '';
    const year = kind === 'paper' ? yearOf(req.body.year) : null;
    let doi = kind === 'paper' ? doiOf(req.body.doi) : null; // CHANGED: let (was const) so a DOI can be generated below
    const tags = tagsOf(req.body.tags);

    const item = await tx(async t => {
      const folderId = await folderIdOf(t, req.body.folder_id, req.user.id, kind); // optional: add straight into a folder
      let fieldId = null;
      if (field) {
        fieldId = (await t.one('select id from research_fields where lower(name) = lower($1)', [field]))?.id
          ?? (await t.one('insert into research_fields(name) values ($1) on conflict (name) do update set name = excluded.name returning id', [field])).id;
      }
      // Same DOI = same paper, even if the title was typed differently: reuse the catalogue row and fill what it lacks.
      let resourceId: number | null = null;
      if (doi) {
        resourceId = (await t.one('select id from resources where type = $1 and lower(doi) = lower($2) limit 1', [kind, doi]))?.id ?? null;
        if (resourceId) {
          await t.query(
            `update resources set field_id = coalesce(field_id, $2), publication_name = coalesce(publication_name, $3),
                    year = coalesce(year, $4) where id = $1`, [resourceId, fieldId, publication || null, year]);
        }
      }
      if (!resourceId) {
        // One shared catalogue row per (type, title, author); the unique expression index makes this race-safe.
        resourceId = (await t.one(
          `insert into resources(type, title, author, field_id, publication_name, year, doi)
           values ($1,$2,$3,$4,$5,$6,$7)
           on conflict (type, lower(title), lower(coalesce(author,'')))
           do update set field_id = coalesce(resources.field_id, excluded.field_id),
                         publication_name = coalesce(resources.publication_name, excluded.publication_name),
                         year = coalesce(resources.year, excluded.year),
                         doi = case
                           when resources.doi like '10.5555/sp.%' then excluded.doi
                           else coalesce(excluded.doi, resources.doi)
                         end
           returning id`, [kind, title, author || null, fieldId, publication || null, year, doi])).id;
      }
      await t.query(
        `insert into user_resources(user_id, resource_id, tags, folder_id)
         values ($1,$2,$3::text[],$4)
         on conflict (user_id, resource_id)
         do update set folder_id = excluded.folder_id,
                       tags = case
                         when cardinality(excluded.tags) > 0 then excluded.tags
                         else user_resources.tags
                       end`,
        [req.user.id, resourceId, tags, folderId],
      );
      return { id: resourceId, kind, title, author, field: field || null, year, doi, tags, folder_id: folderId };
    });
    res.status(201).json(item);
  }));

  // ---- My private reading library: status, favourite, tags and notes (only the owner's row changes)
  r.patch('/items/:id', wrap(async (req, res) => {
    const sets: string[] = [], params: unknown[] = [req.user.id, v.id(req.params.id)];
    const add = (col: string, val: unknown, cast = '') => { params.push(val); sets.push(`${col} = $${params.length}${cast}`); };
    const b = req.body ?? {};
    if (b.reading_status !== undefined) add('reading_status', v.oneOf(b.reading_status, ['to_read', 'reading', 'read'], 'reading_status'), '::reading_status');
    if (b.is_favorite !== undefined) {
      if (typeof b.is_favorite !== 'boolean') bad('is_favorite must be true or false');
      add('is_favorite', b.is_favorite);
    }
    // CHANGED: "Edit name" - my own name for it; other members still see the shared title
    if (b.title !== undefined) add('custom_title', v.str(b.title, { name: 'Title', min: 1, max: 300 }).replace(/\s+/g, ' '));
    if (b.tags !== undefined) add('tags', tagsOf(b.tags), '::text[]');
    if (b.notes !== undefined) add('notes', v.str(b.notes ?? '', { name: 'Notes', max: 4000 }) || null);
    if (b.folder_id !== undefined) { // move to a folder, or back to the top level with folder_id: null
      const held = await one('select r.type from user_resources ur join resources r on r.id = ur.resource_id where ur.user_id = $1 and ur.resource_id = $2', [req.user.id, params[1]]);
      if (!held) notFound('Item');
      add('folder_id', await folderIdOf({ one }, b.folder_id, req.user.id, held.type));
    }
    if (!sets.length) bad('Nothing to update');
    const done = await query(`update user_resources set ${sets.join(', ')} where user_id = $1 and resource_id = $2`, params);
    if (!done.rowCount) notFound('Item');
    res.json({ ok: true });
  }));

  r.delete('/items/:id', wrap(async (req, res) => {
    const resourceId = v.id(req.params.id);
    await tx(async t => {
      const resource = await t.one('select id from resources where id = $1 for update', [resourceId]);
      if (!resource) return;
      const removed = await t.query('delete from user_resources where user_id = $1 and resource_id = $2', [req.user.id, resourceId]);
      if (removed.rowCount) {
        await t.query(
          `delete from public.file_references
            where user_id=$1 and reference_kind='library' and source_id=$2`,
          [req.user.id, resourceId.toString()],
        );
        await t.query(
          'delete from resources r where r.id = $1 and not exists (select 1 from user_resources ur where ur.resource_id = r.id)',
          [resourceId]);
      }
    });
    res.json({ ok: true });
  }));

  // ---- Field suggestions for the "Add a paper" form
  r.get('/research-fields', wrap(async (_req, res) => {
    res.json(await rows('select name from research_fields order by name'));
  }));

  // ---- Keep a copy of the file with my item, so "Send file" can reuse it (UC-08)
  r.post('/items/:id/file', limit({ max: 30, key: byUser }), upload.single('file'), wrap(async (req, res) => {
    const resourceId = v.id(req.params.id);
    const db = { one, query };
    const item = await one(
      `select r.type from user_resources ur join resources r on r.id=ur.resource_id
        where ur.user_id=$1 and ur.resource_id=$2`,
      [req.user.id, resourceId],
    );
    if (!item) notFound('Item');
    let fileRow;
    if (req.body?.file_id) {
      const fileId = v.id(req.body.file_id, 'file id');
      fileRow = await one(
        `select id, owner_id, original_name, mime_type, storage_key, status, deleted_at, file_category
           from files f
          where id=$1 and status='ready' and deleted_at is null
            and (owner_id=$2 or exists (
              select 1 from public.file_references fr where fr.file_id=f.id and fr.user_id=$2
            ))`,
        [fileId, req.user.id],
      );
      if (!fileRow) notFound('Ready file');
      fileRow = await withOwnName({ one }, fileRow, req.user.id);
      const expectedCategory = item.type === 'book' ? 'textbook' : 'paper';
      if (!['legacy', expectedCategory].includes(fileRow.file_category)) {
        bad('File category does not match this library item', 409);
      }
    } else {
      fileRow = await saveUpload({ db, storage, userId: req.user.id, file: req.file, idempotencyKey: req.headers['idempotency-key'] });
    }
    let attached = false;
    try {
      attached = await tx(async t => {
        const updated = await t.query(
          'update user_resources set file_id = $3 where user_id = $1 and resource_id = $2',
          [req.user.id, resourceId, fileRow.id],
        );
        if (updated.rowCount) {
          await t.query(
            `insert into public.file_references(file_id,user_id,reference_kind,source_id,display_name,mime_type)
             values($1,$2,'library',$3,$4,$5) on conflict do nothing`,
            [fileRow.id, req.user.id, resourceId.toString(), fileRow.original_name, fileRow.mime_type],
          );
        }
        return updated.rowCount > 0;
      });
    } catch (err) { await discardFile({ db, storage, fileRow, userId: req.user.id }); throw err; }
    if (!attached) { await discardFile({ db, storage, fileRow, userId: req.user.id }); notFound('Item'); } // deleted while uploading
    res.json({ ok: true, has_file: true, fileId: fileRow.id, file_status: fileRow.status });
  }));

  // ---- Read my own saved file (it is my personal library): a short-lived signed link, only for the holder of the item
  r.get('/items/:id/file', wrap(async (req, res) => {
    const f = await one(
      `select f.id, f.storage_key, f.storage_provider,
              coalesce(fr.display_name, f.original_name) as original_name,
              coalesce(fr.mime_type, f.mime_type) as mime_type
         from user_resources ur join files f on f.id = ur.file_id
          and f.deleted_at is null and f.status = 'ready'
         left join public.file_references fr
           on fr.file_id=f.id and fr.user_id=ur.user_id
          and fr.reference_kind='library' and fr.source_id=ur.resource_id::text
        where ur.user_id = $1 and ur.resource_id = $2`, [req.user.id, v.id(req.params.id)]);
    if (!f) notFound('File');
    const url = await createFileDeliveryUrl(f, req.user.id, storage);
    if (!url) throw new HttpError(503, 'The file is temporarily unavailable. Please try again.');
    res.json({ url, name: f.original_name, mime: f.mime_type });
  }));

  r.delete('/items/:id/file', wrap(async (req, res) => {
    const resourceId = v.id(req.params.id);
    await tx(async t => {
      await t.query('update user_resources set file_id = null where user_id = $1 and resource_id = $2', [req.user.id, resourceId]);
      await t.query(
        `delete from public.file_references where user_id=$1 and reference_kind='library' and source_id=$2`,
        [req.user.id, resourceId.toString()],
      );
    });
    res.json({ ok: true, has_file: false });
  }));

  // ---- Who can share it? Only members with sharing ON, holding the item, not blocked either way (FR-25/26)
  // Text search and/or a research-field filter; sorted by reliability, newest item, title or "file ready" first.
  // Supports kind=book, kind=paper and kind=note (note metadata only, never private note contents).
  const attachAvatarUrls = async (list: any[], viewerId: string) => {
    const cache = new Map<string, Promise<string | null>>();
    return Promise.all(list.map(async (row) => {
      let avatar_url: string | null = null;
      if (storage && row.avatar_storage_key && row.avatar_file_id) {
        const key = `${row.avatar_file_id}:${viewerId}:${row.avatar_storage_key}`;
        let p = cache.get(key);
        if (!p) {
          p = createFileDeliveryUrl({
            id: row.avatar_file_id,
            storage_key: row.avatar_storage_key,
            storage_provider: row.avatar_storage_provider,
            original_name: row.avatar_original_name,
            mime_type: row.avatar_mime_type,
          }, viewerId, storage).catch(() => null);
          cache.set(key, p);
        }
        avatar_url = await p;
      }
      const {
        avatar_file_id: _id,
        avatar_storage_key: _key,
        avatar_storage_provider: _prov,
        avatar_original_name: _name,
        avatar_mime_type: _mime,
        ...rest
      } = row;
      return { ...rest, avatar_url };
    }));
  };

  r.get('/items/search', wrap(async (req, res) => {
    const kind = v.oneOf(req.query.kind, ['book', 'paper', 'note'], 'kind') as 'book' | 'paper' | 'note';
    const q = v.str(req.query.q ?? '', { name: 'q', max: 100 });
    const field = kind === 'paper' ? v.str(req.query.field ?? '', { name: 'field', max: 80 }) : '';
    const sort = v.oneOf(req.query.sort ?? 'rank', ['rank', 'newest', 'title', 'ready'], 'sort') as 'rank' | 'newest' | 'title' | 'ready';
    if (q.length < 2 && !field) return res.json([]);

    // Reliability is the primary search signal, with rating volume before points.
    // The same latest-3-per-requester / latest-20-overall calculation is used by profiles.
    const best = `(coalesce((rt.rating->>'pct')::int, -1)) desc,
                  (coalesce((rt.rating->>'rated')::int, 0)) desc,
                  up.membership_points desc`;

    if (kind === 'note') {
      const noteOrder = {
        rank: `${best}, n.title, u.username`,
        newest: `n.updated_at desc nulls last, ${best}, n.title, u.username`,
        title: `n.title, ${best}, u.username`,
        ready: `(n.file_id is not null) desc, ${best}, n.title, u.username`,
      }[sort];
      const list = await rows(
        `select n.id as resource_id, 'note'::text as kind, u.id as owner_id, n.title, ''::text as author,
                u.username, u.full_name, t.name as tier, up.bio, up.status_text,
                up.membership_points as points, coalesce(nullif(btrim(nc.title), ''), nc.course_code) as field,
                nc.course_code, null::text as publication_name, null::int as year, null::text as doi,
                (n.file_id is not null) as has_file,
                (rt.rating->>'rated')::int as rated_count,
                (rt.rating->>'pct')::int as accuracy_pct,
                (rt.rating->>'response_seconds')::int as response_seconds,
                rt.rating->>'status' as reliability_status,
                rt.rating->>'calculated_at' as rating_calculated_at,
                af.id as avatar_file_id, af.storage_key as avatar_storage_key,
                af.storage_provider as avatar_storage_provider, af.original_name as avatar_original_name,
                af.mime_type as avatar_mime_type
           from notes n
           join note_collections nc on nc.id = n.collection_id
           join users u on u.id = nc.user_id and u.status = 'active'
           join user_profiles up on up.user_id = u.id and up.resource_sharing_enabled
           join membership_tiers t on t.id = up.tier_id
           left join files af on af.id = up.avatar_file_id and af.deleted_at is null and af.status = 'ready'
          cross join lateral (
            select ${ratingJson('u.id', 'up.rank_reset_at')} as rating
          ) rt
          where u.id <> $1
            and (n.title ilike $2 or nc.course_code ilike $2 or coalesce(nc.title, '') ilike $2)
            and not exists (select 1 from blocks b
                             where (b.blocker_id = u.id and b.blocked_id = $1)
                                or (b.blocker_id = $1 and b.blocked_id = u.id))
          order by ${noteOrder}
          limit 50`,
        [req.user.id, v.like(q)],
      );
      return res.json(await attachAvatarUrls(list, req.user.id));
    }

    const params: unknown[] = [kind, req.user.id];
    let where = '';
    if (q.length >= 2) {
      params.push(v.like(q));
      where += ` and (r.title ilike $${params.length} or r.author ilike $${params.length} or r.publication_name ilike $${params.length}
                      or r.doi ilike $${params.length} or f.name ilike $${params.length}
                      or array_to_string(ur.tags, ' ') ilike $${params.length})`;
    }
    if (field) { params.push(field); where += ` and lower(f.name) = lower($${params.length})`; }
    const order = {
      rank: `${best}, r.title, s.username`,
      newest: `r.year desc nulls last, ${best}, r.title, s.username`,
      title: `r.title, ${best}, s.username`,
      ready: `(ur.file_id is not null) desc, ${best}, r.title, s.username`,
    }[sort];

    // rated_count / accuracy_pct follow the same rule as the profile rating (see services/sharer-rating.ts).
    const list = await rows(
      `select r.id as resource_id, r.type as kind, s.owner_id, r.title, coalesce(r.author,'') as author,
              s.username, u.full_name, s.tier, up.bio, up.status_text,
              up.membership_points as points, f.name as field, r.publication_name, r.year, r.doi,
              (ur.file_id is not null) as has_file,
              (rt.rating->>'rated')::int as rated_count,
              (rt.rating->>'pct')::int as accuracy_pct,
              (rt.rating->>'response_seconds')::int as response_seconds,
              rt.rating->>'status' as reliability_status,
              rt.rating->>'calculated_at' as rating_calculated_at,
              af.id as avatar_file_id, af.storage_key as avatar_storage_key,
              af.storage_provider as avatar_storage_provider, af.original_name as avatar_original_name,
              af.mime_type as avatar_mime_type
         from resources r
         join v_sharers s on s.resource_id = r.id
         join users u on u.id = s.owner_id
         join user_profiles up on up.user_id = s.owner_id
         join user_resources ur on ur.resource_id = r.id and ur.user_id = s.owner_id
         left join research_fields f on f.id = r.field_id
         left join files af on af.id = up.avatar_file_id and af.deleted_at is null and af.status = 'ready'
        cross join lateral (
          select ${ratingJson('s.owner_id', 'up.rank_reset_at')} as rating
        ) rt
        where r.type = $1 and s.owner_id <> $2 ${where}
          and not exists (select 1 from blocks b
                           where (b.blocker_id = s.owner_id and b.blocked_id = $2)
                              or (b.blocker_id = $2 and b.blocked_id = s.owner_id))
        order by ${order}
        limit 50`, params);
    res.json(await attachAvatarUrls(list, req.user.id));
  }));

  // ---- Send a request (FR-27)
  r.post('/requests', limit({ max: 60, key: byUser }), wrap(async (req, res) => {
    const resourceId = v.id(req.body.resource_id, 'resource_id');
    const ownerId = v.uuid(req.body.owner_id, 'owner_id');
    if (ownerId === req.user.id) bad('You cannot request your own item');

    const out = await tx(async t => {
      const holder = await t.one(
        `select s.username, r.title, r.type
           from v_sharers s join resources r on r.id = s.resource_id
          where s.resource_id = $1 and s.owner_id = $2
            and not exists (select 1 from blocks b
                             where (b.blocker_id = $2 and b.blocked_id = $3) or (b.blocker_id = $3 and b.blocked_id = $2))`,
        [resourceId, ownerId, req.user.id]);
      if (!holder) bad('Member is no longer available', 409);
      let reqRow;
      try {
        reqRow = await t.one('insert into resource_requests(requester_id, owner_id, resource_id) values ($1,$2,$3) returning id, status, created_at',
          [req.user.id, ownerId, resourceId]);
      } catch (err) { if (err.code === '23505') bad('You already have an open request for this item', 409); throw err; }
      await notify(t, {
        userId: ownerId, actorId: req.user.id, type: 'resource_request', requestId: reqRow.id,
        message: `${req.user.username} has sent you a ${holder.type === 'book' ? 'book' : 'research paper'} request!`
      });
      return reqRow;
    });
    res.status(201).json(out);
  }));

  // ---- To Me / From Me tabs (FR-28)
  r.get('/requests', wrap(async (req, res) => {
    const to = req.query.dir === 'to';
    const list = await rows(
      `select rr.id, rr.status, rr.created_at, rr.responded_at, rr.sent_at, rr.rating, rr.resource_id,
              r.title, r.type as kind, u.id as peer_id, u.username,
              af.id as avatar_file_id, af.storage_key as avatar_storage_key,
              af.storage_provider as avatar_storage_provider, af.original_name as avatar_original_name,
              af.mime_type as avatar_mime_type,
              exists (select 1 from user_resources ur join files f on f.id = ur.file_id and f.deleted_at is null
                       where ur.user_id = rr.owner_id and ur.resource_id = rr.resource_id) as has_stored_file
         from resource_requests rr
         join resources r on r.id = rr.resource_id
         join users u on u.id = ${to ? 'rr.requester_id' : 'rr.owner_id'}
         left join user_profiles up on up.user_id = u.id
         left join files af on af.id = up.avatar_file_id and af.deleted_at is null and af.status = 'ready'
        where ${to ? 'rr.owner_id' : 'rr.requester_id'} = $1
        order by rr.created_at desc limit 100`, [req.user.id]);
    res.json(await attachAvatarUrls(list, req.user.id));
  }));

  // ---- What needs my attention? Small counters for the Books / Research pages (no personal data, only my own rows)
  r.get('/sharing/overview', wrap(async (req, res) => {
    res.json(await one(
      `select count(*) filter (where owner_id = $1 and status = 'pending')::int as incoming_pending,
              count(*) filter (where owner_id = $1 and status = 'accepted')::int as awaiting_my_file,
              count(*) filter (where requester_id = $1 and status in ('pending','accepted'))::int as outgoing_open,
              count(*) filter (where requester_id = $1 and status = 'sent')::int as to_rate
         from resource_requests where owner_id = $1 or requester_id = $1`, [req.user.id]));
  }));

  // accept / reject (owner) only while pending; cancel (requester) while pending or accepted; one atomic UPDATE decides the race.
  r.patch('/requests/:id', wrap(async (req, res) => {
    let sent = false;
    const id = v.id(req.params.id);
    const action = v.oneOf(req.body.action, ['accept', 'reject', 'cancel'], 'action');
    const spec = {
      accept: { status: 'accepted', who: 'owner_id', from: ['pending'], notice: ['request_accepted', 'Your request was accepted!'], to: 'requester_id' },
      reject: { status: 'rejected', who: 'owner_id', from: ['pending'], notice: ['request_rejected', 'Your request was rejected.'], to: 'requester_id' },
      // The requester may also cancel an ACCEPTED request, e.g. when the owner removed the book and can no longer send it.
      cancel: { status: 'cancelled', who: 'requester_id', from: ['pending', 'accepted'], notice: null, to: null },
    }[action];

    await tx(async t => {
      const canSaveCancelTime = action === 'cancel' && await hasCancelledAt(t);
      const row = await t.one(
        canSaveCancelTime
          ? `update resource_requests
                set status = $3::request_status,
                    responded_at = case when $4 then now() else responded_at end,
                    cancelled_at = now()
              where id = $1 and ${spec.who} = $2 and status = any($5::request_status[])
              returning requester_id, owner_id`
          : `update resource_requests
                set status = $3::request_status,
                    responded_at = case when $4 then now() else responded_at end
              where id = $1 and ${spec.who} = $2 and status = any($5::request_status[])
              returning requester_id, owner_id`,
        [id, req.user.id, spec.status, action !== 'cancel', spec.from],
      );
      if (!row) {
        const exists = await t.one('select status, requester_id, owner_id from resource_requests where id = $1', [id]);
        if (!exists || ![exists.requester_id, exists.owner_id].includes(req.user.id)) notFound('Request');
        if (!spec.from.includes(exists.status)) bad('Request can no longer be changed', 409);
        throw new HttpError(403, 'Forbidden');
      }
      if (action === 'accept' || action === 'reject' || action === 'cancel') {
        await t.query(
          `update notifications
              set is_read = true
            where request_id = $1
              and type = 'resource_request'
              and user_id = $2`,
          [id, req.user.id],
        );
      }
      if (spec.notice) await notify(t, { userId: row[spec.to], actorId: req.user.id, type: spec.notice[0], message: spec.notice[1], requestId: id });

      // Accepting sends my stored copy into the chat right away. Without a stored file the request stays
      // "accepted" and I can upload one from the Requests list.
      if (action !== 'accept') return;
      const rr = await t.one(
        `select rr.requester_id, rr.owner_id, rr.resource_id, r.title, r.type as kind
           from resource_requests rr join resources r on r.id = rr.resource_id where rr.id = $1`, [id]);
      if (await t.one(`select 1 from blocks where (blocker_id = $1 and blocked_id = $2) or (blocker_id = $2 and blocked_id = $1)`, [rr.requester_id, rr.owner_id])) return;
      const stored = await t.one(
        `select f.id from user_resources ur join files f on f.id = ur.file_id and f.deleted_at is null and f.status = 'ready'
          where ur.user_id = $1 and ur.resource_id = $2`, [req.user.id, rr.resource_id]);
      if (!stored) return;
      await deliver(t, id, rr, stored.id, req.user.username);
      sent = true;
    });
    res.json({ ok: true, sent });
  }));

  // ---- Owner sends the file in chat (FR-29, UC-08). File is uploaded now, or the owner's stored copy is reused.
  r.post('/requests/:id/send', limit({ max: 60, key: byUser }), upload.single('file'), wrap(async (req, res) => {
    const id = v.id(req.params.id);
    const db = { one, query };
    let fileRow = null, fileIsNew = false;
    try {
      if (req.body?.file_id) {
        const fileId = v.id(req.body.file_id, 'file id');
        fileRow = await one(
          `select f.id, f.owner_id, f.original_name, f.storage_key, f.status, f.deleted_at
             from files f where f.id=$1 and f.status='ready' and f.deleted_at is null
              and (f.owner_id=$2 or exists (
                select 1 from public.file_references fr where fr.file_id=f.id and fr.user_id=$2
              ))`,
          [fileId, req.user.id],
        );
        if (!fileRow) notFound('Ready file');
        fileRow = await withOwnName({ one }, fileRow, req.user.id);
      } else if (req.file) {
        fileRow = await saveUpload({ db, storage, userId: req.user.id, file: req.file, idempotencyKey: req.headers['idempotency-key'] });
        fileIsNew = true;
      }

      await tx(async t => {
        const rr = await t.one(
          `select rr.*, r.title, r.type as kind from resource_requests rr join resources r on r.id = rr.resource_id
            where rr.id = $1 and rr.owner_id = $2 for update of rr`, [id, req.user.id]);
        if (!rr) notFound('Request');
        if (rr.status !== 'accepted') bad('Request is not accepted yet', 409);
        if (await t.one(`select 1 from blocks where (blocker_id = $1 and blocked_id = $2) or (blocker_id = $2 and blocked_id = $1)`, [rr.requester_id, rr.owner_id]))
          bad('Not allowed', 403);
        if (req.body?.file_id && !(await t.one(
          `select 1 from user_resources where user_id=$1 and resource_id=$2 and file_id=$3`,
          [rr.owner_id, rr.resource_id, fileRow.id],
        ))) bad('The selected file is not attached to this library item', 409);

        if (!fileRow) {
          fileRow = await t.one(
            `select f.id, f.storage_key, f.original_name, f.mime_type from user_resources ur join files f on f.id = ur.file_id
              and f.deleted_at is null and f.status = 'ready'
              where ur.user_id = $1 and ur.resource_id = $2`, [req.user.id, rr.resource_id]);
          if (!fileRow) bad('A valid file is required');
        }

        await deliver(t, id, rr, fileRow.id, req.user.username, fileIsNew ? fileRow.original_name : null);
      });
    } catch (err) {
      if (fileIsNew) await discardFile({ db, storage, fileRow, userId: req.user.id });
      throw err;
    }
    res.json({ ok: true });
  }));

  // ---- Requester saves the received file into their own collection (FR-30, UC-09)
  r.post('/requests/:id/save', limit({ max: 60, key: byUser }), wrap(async (req, res) => {
    const id = v.id(req.params.id);
    await tx(async t => {
      const source = await t.one(
        `select rr.requester_id, rr.resource_id, rr.id, f.id as file_id,
                coalesce(fr.display_name, f.original_name) as original_name,
                coalesce(fr.mime_type, f.mime_type) as mime_type
           from resource_requests rr
           join messages m on m.id = rr.delivered_message_id
           join files f on f.id = m.file_id and f.deleted_at is null and f.status = 'ready'
           left join public.file_references fr
             on fr.file_id=f.id and fr.user_id=rr.requester_id and fr.reference_kind='dm' and fr.source_id=m.id::text
          where rr.id = $1 and rr.requester_id = $2 and rr.status in ('sent','fulfilled')
          for update of rr`, [id, req.user.id]);
      if (!source) bad('Nothing to save yet', 409);
      await t.query(
        `insert into user_resources(user_id, resource_id, file_id, source_request_id)
         values ($1,$2,$3,$4)
         on conflict (user_id, resource_id) do update
           set file_id = excluded.file_id, source_request_id = excluded.source_request_id`,
        [source.requester_id, source.resource_id, source.file_id, source.id],
      );
      await t.query(
        `delete from public.file_references
          where user_id=$1 and reference_kind='library' and source_id=$2`,
        [req.user.id, source.resource_id.toString()],
      );
      await t.query(
        `insert into public.file_references(file_id,user_id,reference_kind,source_id,display_name,mime_type)
         values($1,$2,'library',$3,$4,$5) on conflict do nothing`,
        [source.file_id, req.user.id, source.resource_id.toString(), source.original_name, source.mime_type],
      );
    });
    res.json({ ok: true });
  }));

  // ---- Right / wrong rating -> accuracy + speed ledger -> rank (FR-31, FR-37..39)
  r.post('/requests/:id/rate', limit({ max: 30, key: byUser }), wrap(async (req, res) => {
    const id = v.id(req.params.id);
    if (typeof req.body.right !== 'boolean') bad('right must be true or false');
    const accuracy = req.body.right ? 'right' : 'wrong';

    const result = await tx(async t => {
      const rr = await t.one(
        `select id, owner_id, requester_id, status, rating,
                sent_at,
                greatest(0, extract(epoch from (sent_at - responded_at)))::int as response_seconds
           from resource_requests where id = $1 and requester_id = $2 for update`, [id, req.user.id]);
      if (!rr) notFound('Request');
      if (rr.status !== 'sent' || rr.rating) bad('This request cannot be rated', 409);
      if (!rr.sent_at) bad('This request has not been delivered', 409);
      const clock = await t.one(`select now() as now`);
      if (new Date(rr.sent_at).getTime() <= new Date(clock.now).getTime() - 7 * 24 * 60 * 60 * 1000) {
        await t.query(
          `update resource_requests
              set rating = 'right'::rating_value, rated_at = now(), status = 'fulfilled'
            where id = $1`,
          [id],
        );
        return { locked: true };
      }

      // Serialise ratings of the same owner/requester pair so two simultaneous ratings cannot both slip under the cap.
      await t.query('select pg_advisory_xact_lock(hashtext($1))', [rr.owner_id + ':' + rr.requester_id]);
      // Anti-gaming (R13): count how often this same pair already completed a rating inside the window.
      const pair = await t.one(
        `select count(*)::int as n
           from membership_events e join resource_requests q on q.id = e.request_id
          where e.owner_id = $1 and q.requester_id = $2 and e.created_at > now() - make_interval(days => $3::int)`,
        [rr.owner_id, rr.requester_id, config.membership.pairWindowDays]);
      const capped = pair.n >= config.membership.pairCap;
      const s = scoreRequest(accuracy, rr.response_seconds, config.membership, capped);
      await t.query(`update resource_requests set rating = $2::rating_value, rated_at = now(), status = 'fulfilled' where id = $1`, [id, accuracy]);
      // The trg_apply_membership trigger adds the points to the owner's profile and recomputes the tier.
      await t.query(
        `insert into membership_events(owner_id, request_id, accuracy, response_seconds, accuracy_points, speed_bonus, points_delta)
         values ($1,$2,$3::rating_value,$4,$5,$6,$7)`,
        [rr.owner_id, id, accuracy, rr.response_seconds, s.accuracyPoints, s.speedBonus, s.pointsDelta]);
      return { ok: true, points_delta: s.pointsDelta, capped };
    });
    if (result.locked) {
      return res.status(409).json({
        ok: false,
        locked: true,
        message: 'The 7-day rating window has ended. The file was locked as correct.',
      });
    }
    res.json(result);
  }));

  return r;
}