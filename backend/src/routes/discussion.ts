// StudyPath's own comments and Q&A under a lecture. Nothing here is sent to YouTube.
import { Router } from 'express';
import { one, rows, query, tx } from '../db.js';
import { wrap, notFound, bad, HttpError } from '../middleware/errors.js';
import { limit, byUser } from '../middleware/limits.js';
import * as v from '../middleware/validate.js';
import { checkQuestion, NOT_A_QUESTION } from '../services/question-check.js';
import { createFileDeliveryUrl } from '../services/storage-delivery.js';
import type { AppDependencies } from '../types/app.js';

const videoOf = (value: unknown) => v.str(value, { name: 'videoId', min: 1, max: 30 });

async function attachAvatars<T extends Record<string, any>>(
  list: T[],
  viewerId: string,
  storage?: AppDependencies['storage'],
) {
  const cache = new Map<string, Promise<string | null>>();
  const resolveUrl = (row: T): Promise<string | null> => {
    if (!storage || !row.avatar_storage_key || !row.avatar_file_id) {
      return Promise.resolve(null);
    }
    const key = String(row.avatar_file_id);
    let p = cache.get(key);
    if (!p) {
      p = createFileDeliveryUrl(
        {
          id: row.avatar_file_id,
          storage_key: row.avatar_storage_key,
          storage_provider: row.avatar_storage_provider,
          original_name: row.avatar_original_name,
          mime_type: row.avatar_mime_type,
        },
        viewerId,
        storage,
      ).catch(() => null);
      cache.set(key, p);
    }
    return p;
  };

  return Promise.all(
    list.map(async (row) => {
      const avatar_url = await resolveUrl(row);
      const {
        avatar_file_id: _id,
        avatar_storage_key: _key,
        avatar_storage_provider: _prov,
        avatar_original_name: _name,
        avatar_mime_type: _mime,
        ...rest
      } = row;
      return { ...rest, avatar_url };
    }),
  );
}

export default function discussionRoutes(deps?: Partial<Pick<AppDependencies, 'storage'>>) {
  const r = Router();
  const storage = deps?.storage;

    // Newest comments first, with full nested reply trees oldest first at each level.
  r.get('/videos/:videoId/comments', wrap(async (req, res) => {
    const raw = await rows(
      `with recursive chain as (
         select id, parent_id from video_comments where video_id = $1 and id = $4::bigint
         union all
         select c.id, c.parent_id from video_comments c join chain h on c.id = h.parent_id
       ),
       top as (
         (select id from video_comments where video_id = $1 and parent_id is null order by id desc limit 100)
         union
         -- A linked comment's thread is loaded even when it is older than the newest 100.
         select id from chain where parent_id is null
       ),
       tree as (
         select id from top
         union all
         select c.id from video_comments c join tree t on c.parent_id = t.id
       )
       select m.id, m.parent_id, m.body, m.created_at, m.edited_at, u.username,
              m.user_id = $2 as mine, (m.user_id = $2 or $3) as can_delete,
              f.id as avatar_file_id, f.storage_key as avatar_storage_key,
              f.storage_provider as avatar_storage_provider, f.original_name as avatar_original_name,
              f.mime_type as avatar_mime_type
         from video_comments m
         join users u on u.id = m.user_id
         left join user_profiles up on up.user_id = u.id
         left join files f on f.id = up.avatar_file_id and f.deleted_at is null and f.status = 'ready'
        where m.id in (select id from tree)
        order by m.id`,
      [videoOf(req.params.videoId), req.user.id, req.user.role === 'admin', req.query.focus ? v.id(req.query.focus) : null]);
    const found = await attachAvatars(raw, req.user.id, storage);
    const byId = new Map<number, any>();
    for (const c of found) byId.set(c.id, { ...c, replies: [] });
    const roots: any[] = [];
    for (const c of found) {
      const node = byId.get(c.id)!;
      if (c.parent_id && byId.has(c.parent_id)) {
        byId.get(c.parent_id)!.replies.push(node);
      } else if (!c.parent_id) {
        roots.push(node);
      }
    }
    res.json(roots.reverse());
  }));

  r.post('/videos/:videoId/comments', limit({ max: 60, key: byUser }), wrap(async (req, res) => {
    const videoId = videoOf(req.params.videoId);
    const body = v.str(req.body?.body, { name: 'Comment', min: 1, max: 1000 });
    const parent = req.body?.parent_id ? v.id(req.body.parent_id) : null;
    if (!(await one('select 1 from playlist_videos where video_id = $1 limit 1', [videoId]))) notFound('Lecture');
    const playlist = req.body?.playlist_id ? v.id(req.body.playlist_id) : null;
    const repliedTo = parent ? await one('select user_id from video_comments where id = $1 and video_id = $2', [parent, videoId]) : null;
    if (parent && !repliedTo) notFound('Comment');
    await tx(async t => {
      const comment = await t.one(
        `insert into video_comments(video_id, user_id, body, parent_id, playlist_id)
         values ($1,$2,$3,$4,(select playlist_id from playlist_videos where playlist_id = $5 and video_id = $1 limit 1))
         returning id`, [videoId, req.user.id, body, parent, playlist]);
      // 'new_answer' is reused: the notification type list has no separate value for comment replies.
      if (repliedTo && repliedTo.user_id !== req.user.id) {
        await t.query(
          `insert into notifications(user_id, actor_id, type, message, comment_id, playlist_id)
           values ($1,$2,'new_answer',$3,$4,(select playlist_id from playlist_videos where playlist_id = $5 and video_id = $6 limit 1))`,
          [repliedTo.user_id, req.user.id, `${req.user.username} replied to your comment`, comment.id, playlist, videoId]);
      }
    });
    res.status(201).json({ ok: true });
  }));

  r.patch('/video-comments/:id', wrap(async (req, res) => {
    const body = v.str(req.body?.body, { name: 'Comment', min: 1, max: 1000 });
    const done = await query('update video_comments set body = $3, edited_at = now() where id = $1 and user_id = $2',
      [v.id(req.params.id), req.user.id, body]);
    if (!done.rowCount) notFound('Comment');
    res.json({ ok: true });
  }));

  r.delete('/video-comments/:id', wrap(async (req, res) => {
    const done = await query('delete from video_comments where id = $1 and (user_id = $2 or $3)',
      [v.id(req.params.id), req.user.id, req.user.role === 'admin']);
    if (!done.rowCount) notFound('Comment');
    res.json({ ok: true });
  }));

  // Without a search: questions of this lecture. With a search: matching questions from the whole course.
  // Best-rated answers first, newer first when ratings are equal. Answering uses POST /questions/:id/answers.
  r.get('/playlists/:id/videos/:videoId/questions', wrap(async (req, res) => {
    const playlistId = v.id(req.params.id);
    const videoId = videoOf(req.params.videoId);
    const search = v.str(req.query.q ?? '', { name: 'Search', max: 200 }).trim();
    const status = v.oneOf(req.query.status ?? 'all', ['all', 'answered', 'unanswered'], 'status');
    const admin = req.user.role === 'admin';
    const focus = req.query.focus ? v.id(req.query.focus) : null;
    const rawQuestions = await rows(
      `select q.id, q.body, q.created_at, u.username, q.author_id = $4 as mine, (q.author_id = $4 or $5) as can_delete,
              (select count(*)::int from question_votes qv where qv.question_id = q.id and qv.vote = 1) as likes,
              coalesce((select qv.vote from question_votes qv where qv.question_id = q.id and qv.user_id = $4), 0)::int as my_vote,
              q.playlist_id = $1 and q.video_id is not distinct from $2 as this_lecture,
              f.id as avatar_file_id, f.storage_key as avatar_storage_key,
              f.storage_provider as avatar_storage_provider, f.original_name as avatar_original_name,
              f.mime_type as avatar_mime_type
         from questions q
         join users u on u.id = q.author_id
         left join user_profiles up on up.user_id = u.id
         left join files f on f.id = up.avatar_file_id and f.deleted_at is null and f.status = 'ready'
        cross join lateral (select concat_ws(' ', q.title, q.body,
                 (select string_agg(body, ' ') from answers where question_id = q.id and not is_removed)) as text) t
        where not q.is_removed
          and case when $3 = '' then q.playlist_id = $1 and (q.video_id = $2 or q.video_id is null)
                   else q.playlist_id in (select id from playlists where course_id = (select course_id from playlists where id = $1))
                    and (t.text ilike $6 or to_tsvector('english', t.text) @@ websearch_to_tsquery('english', $3)) end
          and ($7 = 'all' or ($7 = 'answered') = exists (select 1 from answers where question_id = q.id and not is_removed))
        -- A linked question first, then most thumbs up (when searching, this lecture's matches first).
        order by (q.id = $8::bigint) desc nulls last, ($3 <> '' and q.playlist_id = $1 and q.video_id = $2) desc nulls last,
                 likes desc, q.id desc limit 50`,
      [playlistId, videoId, search, req.user.id, admin, v.like(search), status, focus]);
    const rawAnswers = await rows(
      `select a.id, a.question_id, a.body, a.created_at, u.username, a.author_id = $2 as mine,
              (a.author_id = $2 or $3) as can_delete,
              round(avg(x.rating), 1)::float as rating, count(x.rating)::int as ratings,
              max(x.rating) filter (where x.user_id = $2) as my_rating,
              f.id as avatar_file_id, f.storage_key as avatar_storage_key,
              f.storage_provider as avatar_storage_provider, f.original_name as avatar_original_name,
              f.mime_type as avatar_mime_type
         from answers a
         join users u on u.id = a.author_id
         left join user_profiles up on up.user_id = u.id
         left join files f on f.id = up.avatar_file_id and f.deleted_at is null and f.status = 'ready'
         left join answer_ratings x on x.answer_id = a.id
        where a.question_id = any($1::bigint[]) and not a.is_removed
        group by a.id, u.username, f.id, f.storage_key, f.storage_provider, f.original_name, f.mime_type
        order by avg(x.rating) desc nulls last, a.created_at desc`,
      [rawQuestions.map(q => q.id), req.user.id, admin]);
    const rawReplies = await rows(
      `select m.id, m.answer_id, m.parent_id, m.body, m.created_at, m.edited_at, u.username,
              m.user_id = $2 as mine, (m.user_id = $2 or $3) as can_delete,
              f.id as avatar_file_id, f.storage_key as avatar_storage_key,
              f.storage_provider as avatar_storage_provider, f.original_name as avatar_original_name,
              f.mime_type as avatar_mime_type
         from answer_replies m
         join users u on u.id = m.user_id
         left join user_profiles up on up.user_id = u.id
         left join files f on f.id = up.avatar_file_id and f.deleted_at is null and f.status = 'ready'
        where m.answer_id = any($1::bigint[])
        order by m.id`,
      [rawAnswers.map(a => a.id), req.user.id, admin]);
    const [questions, answers, replies] = await Promise.all([
      attachAvatars(rawQuestions, req.user.id, storage),
      attachAvatars(rawAnswers, req.user.id, storage),
      attachAvatars(rawReplies, req.user.id, storage),
    ]);
    // A reply hangs under its parent reply, or directly under the answer.
    const byId = new Map<number, any>(replies.map((m: any) => [m.id, { ...m, replies: [] }]));
    const top = new Map<number, any[]>();
    for (const m of byId.values()) {
      if (m.parent_id) byId.get(m.parent_id)?.replies.push(m);
      else top.set(m.answer_id, [...(top.get(m.answer_id) ?? []), m]);
    }
    res.json(questions.map(q => ({ ...q, answers: answers.filter(a => a.question_id === q.id).map(a => ({ ...a, replies: top.get(a.id) ?? [] })) })));
  }));

  r.post('/playlists/:id/videos/:videoId/questions', limit({ max: 30, key: byUser }), wrap(async (req, res) => {
    const playlistId = v.id(req.params.id);
    const videoId = videoOf(req.params.videoId);
    const body = v.str(req.body?.body, { name: 'Question', min: 5, max: 2000 });
    if (!(await one('select 1 from playlist_videos where playlist_id = $1 and video_id = $2', [playlistId, videoId]))) notFound('Lecture');
    const verdict = await checkQuestion(body);
    if (verdict === false) throw new HttpError(422, NOT_A_QUESTION, 'NOT_A_QUESTION');
    const pending = verdict === null; // hidden until the background job can check it
    await query(
      `insert into questions(playlist_id, video_id, author_id, title, body, is_removed, awaiting_check)
       values ($1,$2,$3,$4,$5,$6,$6)`,
      [playlistId, videoId, req.user.id, body.slice(0, 200), body, pending]);
    res.status(201).json({ pending });
  }));

  r.patch('/video-questions/:id', limit({ max: 30, key: byUser }), wrap(async (req, res) => {
    const body = v.str(req.body?.body, { name: 'Question', min: 5, max: 2000 });
    const verdict = await checkQuestion(body);
    if (verdict !== true) {
      throw new HttpError(422, verdict === false ? NOT_A_QUESTION : 'The question could not be checked. Try again later.', 'NOT_A_QUESTION');
    }
    const done = await query(
      `update questions set title = $3, body = $4
        where id = $1 and author_id = $2 and video_id is not null and not is_removed`,
      [v.id(req.params.id), req.user.id, body.slice(0, 200), body]);
    if (!done.rowCount) notFound('Question');
    res.json({ ok: true });
  }));

  r.put('/video-questions/:id/vote', limit({ max: 200, key: byUser }), wrap(async (req, res) => {
    const id = v.id(req.params.id);
    const vote = req.body?.vote;
    if (![-1, 0, 1].includes(vote)) bad('Vote must be -1, 0 or 1');
    if (!(await one('select 1 from questions where id = $1 and not is_removed', [id]))) notFound('Question');
    if (vote === 0) await query('delete from question_votes where question_id = $1 and user_id = $2', [id, req.user.id]);
    else await query(
      `insert into question_votes(question_id, user_id, vote) values ($1,$2,$3)
       on conflict (question_id, user_id) do update set vote = excluded.vote`, [id, req.user.id, vote]);
    res.json({ ok: true });
  }));

  r.post('/answers/:id/replies', limit({ max: 60, key: byUser }), wrap(async (req, res) => {
    const id = v.id(req.params.id);
    const body = v.str(req.body?.body, { name: 'Reply', min: 1, max: 1000 });
    const parent = req.body?.parent_id ? v.id(req.body.parent_id) : null;
    if (!(await one(`select 1 from answers a join questions q on q.id = a.question_id
                      where a.id = $1 and not a.is_removed and not q.is_removed`, [id]))) notFound('Answer');
    if (parent && !(await one('select 1 from answer_replies where id = $1 and answer_id = $2', [parent, id]))) notFound('Reply');
    await query('insert into answer_replies(answer_id, parent_id, user_id, body) values ($1,$2,$3,$4)', [id, parent, req.user.id, body]);
    res.status(201).json({ ok: true });
  }));

  r.patch('/answer-replies/:id', wrap(async (req, res) => {
    const body = v.str(req.body?.body, { name: 'Reply', min: 1, max: 1000 });
    const done = await query('update answer_replies set body = $3, edited_at = now() where id = $1 and user_id = $2',
      [v.id(req.params.id), req.user.id, body]);
    if (!done.rowCount) notFound('Reply');
    res.json({ ok: true });
  }));

  r.delete('/answer-replies/:id', wrap(async (req, res) => {
    const done = await query('delete from answer_replies where id = $1 and (user_id = $2 or $3)',
      [v.id(req.params.id), req.user.id, req.user.role === 'admin']);
    if (!done.rowCount) notFound('Reply');
    res.json({ ok: true });
  }));

  r.put('/answers/:id/rating', limit({ max: 200, key: byUser }), wrap(async (req, res) => {
    const id = v.id(req.params.id);
    const rating = req.body?.rating;
    if (![1, 2, 3].includes(rating)) bad('Rating must be 1, 2 or 3');
    const answer = await one('select author_id from answers where id = $1 and not is_removed', [id]);
    if (!answer) notFound('Answer');
    if (answer.author_id === req.user.id) bad('You cannot rate your own answer');
    await query(
      `insert into answer_ratings(answer_id, user_id, rating) values ($1,$2,$3)
       on conflict (answer_id, user_id) do update set rating = excluded.rating`, [id, req.user.id, rating]);
    res.json({ ok: true });
  }));

  return r;
}