import { Router } from 'express';
import { one, rows, query, tx } from '../db.js';
import { wrap, bad, notFound, HttpError } from '../middleware/errors.js';
import { upload, saveUpload, discardFile, withOwnName } from '../services/files.js';
import { createFileDeliveryUrl } from '../services/storage-delivery.js';
import { notify } from '../services/notify.js';
import { limit, byUser } from '../middleware/limits.js';
import * as v from '../middleware/validate.js';
import { assertUsefulAnswer } from '../services/question-check.js';
import type { AppDependencies } from '../types/app.js';

export default function qaRoutes({ storage }: Pick<AppDependencies, 'storage'>) {
  const r = Router();

  // Search earlier questions in a playlist, or across playlists with ?all=1&q=... FR-16, UC-04.
  r.get('/playlists/:id/questions', wrap(async (req, res) => {
    const playlistId = v.id(req.params.id, 'playlist id');
    const q = v.str(req.query.q ?? '', { name: 'q', max: 200 });
    const across = req.query.all === '1' && q !== '';
    res.json(await rows(
      `select qu.id, qu.playlist_id, qu.title, left(qu.body, 160) as snippet, qu.created_at,
              u.username, qu.answer_count as answers
         from questions qu join users u on u.id = qu.author_id
        where not qu.is_removed
          and ($2::boolean or qu.playlist_id = $1)
          and ($3 = '' or qu.search_vector @@ websearch_to_tsquery('english', $3))
        order by case when $3 = '' then 0 else ts_rank(qu.search_vector, websearch_to_tsquery('english', $3)) end desc,
                 qu.created_at desc
        limit 50`,
      [playlistId, across, q]));
  }));

  // Ask a question (optional attachment). FR-13.
  r.post('/playlists/:id/questions', limit({ max: 60, key: byUser }), upload.single('file'), wrap(async (req, res) => {
    const playlistId = v.id(req.params.id, 'playlist id');
    const title = v.str(req.body.title, { name: 'Title', min: 1, max: 200 });
    const body = v.str(req.body.body, { name: 'Description', min: 1, max: 5000 });
    if (!(await one('select 1 from playlists where id = $1', [playlistId]))) notFound('Playlist');

    let fileRow = null;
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
      fileRow = await withOwnName({ one }, fileRow, req.user.id);
      if (!['legacy', 'lecture_notes'].includes(fileRow.file_category)
        || !['application/pdf', 'text/plain', 'text/markdown'].includes(fileRow.mime_type)) {
        bad('Question attachment must be a PDF, text, or Markdown file', 409);
      }
    } else {
      fileRow = req.file ? await saveUpload({ db: { one, query }, storage, userId: req.user.id, file: req.file, idempotencyKey: req.headers['idempotency-key'] }) : null;
    }
    try {
const q = await tx(async t => {
  const question = await t.one(
    `insert into questions(playlist_id, author_id, attachment_file_id, title, body)
     values ($1,$2,$3,$4,$5)
     returning id`,
    [playlistId, req.user.id, fileRow?.id ?? null, title, body],
  );

  if (fileRow?.id) {
    await t.query(
      `insert into public.file_references(
         file_id, user_id, reference_kind, source_id, display_name, mime_type
       )
       values($1,$2,'question',$3,$4,$5)
       on conflict do nothing`,
      [
        fileRow.id,
        req.user.id,
        question.id.toString(),
        fileRow.original_name,
        fileRow.mime_type,
      ],
    );
  }

  return question;
});
      res.status(201).json(q);
    } catch (err) { await discardFile({ db: { query }, storage, fileRow, userId: req.user.id }); throw err; }
  }));

  r.get('/questions/:id', wrap(async (req, res) => {
    const id = v.id(req.params.id);
    const question = await one(
      `select q.id, q.playlist_id, q.video_id,
              (select course_id from playlists p where p.id = q.playlist_id) as course_id, q.title, q.body, q.created_at, q.updated_at, q.author_id, u.username,
              f.id as file_id, f.storage_key, f.storage_provider,
              coalesce(fr.display_name, f.original_name) as original_name,
              coalesce(fr.mime_type, f.mime_type) as mime_type
         from questions q join users u on u.id = q.author_id
         left join files f on f.id = q.attachment_file_id and f.deleted_at is null and f.status = 'ready'
         left join lateral (
           select r.display_name, r.mime_type from public.file_references r
            where r.file_id=q.attachment_file_id and r.user_id=q.author_id
              and r.reference_kind='question' and r.source_id=q.id::text
            limit 1
         ) fr on true
        where q.id = $1 and not q.is_removed`, [id]);
    if (!question) notFound('Question');
    const answers = await rows(
      `select a.id, a.body, a.created_at, a.author_id, u.username
         from answers a join users u on u.id = a.author_id
        where a.question_id = $1 and not a.is_removed order by a.created_at`, [id]);
    const { file_id, storage_key, storage_provider, original_name, mime_type, ...q } = question;
    if (storage_key && file_id) {
      q.attachment = await createFileDeliveryUrl({
        id: file_id, storage_key, storage_provider, original_name, mime_type,
      }, req.user.id, storage);
      q.attachment_name = original_name;
    }
    res.json({ question: q, answers });
  }));

  // Answer (many answers per question allowed). FR-14.
  r.post('/questions/:id/answers', limit({ max: 120, key: byUser }), wrap(async (req, res) => {
    const qid = v.id(req.params.id);
    const body = v.str(req.body.body, { name: 'Answer', min: 1, max: 5000 });
    await assertUsefulAnswer(qid, body);
    const out = await tx(async t => {
      const q = await t.one('select author_id from questions where id = $1 and not is_removed', [qid]);
      if (!q) notFound('Question');
      if (q.author_id === req.user.id) bad('You cannot answer your own question');
      const a = await t.one(
        `insert into answers(question_id, author_id, body) values ($1,$2,$3) returning id, body, created_at, author_id`,
        [qid, req.user.id, body]);
      await notify(t, { userId: q.author_id, actorId: req.user.id, type: 'new_answer', questionId: qid, answerId: a.id,
        message: `${req.user.username} answered your question!` });
      return a;
    });
    res.status(201).json({ ...out, username: req.user.username });
  }));

  // FR-15: authors edit/delete their own content; administrators remove any content (soft remove, audited).
  const editor = (table, col) => wrap(async (req, res) => {
    const id = v.id(req.params.id);
    const sets = [], params = [id, req.user.id];
    if (req.body.body !== undefined) { params.push(v.str(req.body.body, { name: 'Text', min: 1, max: 5000 })); sets.push(`body = $${params.length}`); }
    if (table === 'questions' && req.body.title !== undefined) { params.push(v.str(req.body.title, { name: 'Title', min: 1, max: 200 })); sets.push(`title = $${params.length}`); }
    if (!sets.length) bad('Nothing to update');
    if (table === 'answers') {
      const own = await one('select question_id from answers where id = $1 and author_id = $2', [id, req.user.id]);
      if (own) await assertUsefulAnswer(own.question_id, req.body.body);
    }
    const row = await one(`update ${table} set ${sets.join(', ')} where id = $1 and ${col} = $2 and not is_removed returning id`, params);
    if (!row) throw new HttpError(404, 'Not found or not yours');
    res.json({ ok: true });
  });
  r.patch('/questions/:id', editor('questions', 'author_id'));
  r.patch('/answers/:id', editor('answers', 'author_id'));

  const remover = table => wrap(async (req, res) => {
    const id = v.id(req.params.id);
    await tx(async t => {
      if (req.user.role === 'admin') {
        const row = await t.one(`update ${table} set is_removed = true where id = $1 returning id, author_id`, [id]);
        if (!row) notFound('Item');
        await t.query(`insert into audit_logs(admin_id, action, target_type, target_id) values ($1,'remove_content',$2,$3)`,
          [req.user.id, table === 'questions' ? 'question' : 'answer', id]);
        if (table === 'questions') {
          await t.query(
            `delete from public.file_references
              where user_id=$1 and reference_kind='question' and source_id=$2`,
            [row.author_id, id.toString()],
          );
        }
      } else {
        const row = await t.one(`delete from ${table} where id = $1 and author_id = $2 returning id`, [id, req.user.id]);
        if (!row) throw new HttpError(404, 'Not found or not yours');
        if (table === 'questions') {
          await t.query(
            `delete from public.file_references
              where user_id=$1 and reference_kind='question' and source_id=$2`,
            [req.user.id, id.toString()],
          );
        }
      }
    });
    res.json({ ok: true });
  });
  r.delete('/questions/:id', remover('questions'));
  r.delete('/answers/:id', remover('answers'));

  // Report content or a user (FR-17). The DB enforces "exactly one target".
  r.post('/reports', limit({ max: 30, key: byUser }), wrap(async (req, res) => {
    const kind = v.oneOf(req.body.kind, ['question', 'answer', 'message', 'user'], 'kind');
    const reason = v.str(req.body.reason, { name: 'Reason', min: 3, max: 500 });
    const col = { question: 'question_id', answer: 'answer_id', message: 'message_id', user: 'reported_user_id' }[kind];
    const target = kind === 'user' ? v.uuid(req.body.target_id, 'target_id') : v.id(req.body.target_id, 'target_id');
    if (kind === 'user' && target === req.user.id) bad('You cannot report yourself');
    // A message may only be reported by a participant of its conversation.
    if (kind === 'message' && !(await one(
      `select 1 from messages m join conversations c on c.id = m.conversation_id
        where m.id = $1 and $2 in (c.user_low_id, c.user_high_id)`, [target, req.user.id]))) notFound('Message');
    await query(`insert into reports(reporter_id, ${col}, reason) values ($1,$2,$3)`, [req.user.id, target, reason]);
    res.status(201).json({ ok: true });
  }));

  return r;
}
