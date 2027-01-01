// Profile data: the sharer rating, another member's public profile and my own activity.
import { Router } from 'express';
import { one, rows } from '../db.js';
import { wrap, notFound, bad } from '../middleware/errors.js';
import * as v from '../middleware/validate.js';
import { createFileDeliveryUrl } from '../services/storage-delivery.js';
import { ratingJson } from '../services/sharer-rating.js';
import type { AppDependencies } from '../types/app.js';

const PAGE = 15;

const day = (value: unknown, name: string): string | null => {
  if (value === undefined || value === '') return null;
  const text = String(value);
  const parsed = new Date(`${text}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== text) {
    bad(`${name} must be a date (YYYY-MM-DD)`);
  }
  return text;
};

export default function profileRoutes(deps?: Partial<Pick<AppDependencies, 'storage'>>) {
  const r = Router();
  const storage = deps?.storage;

  r.get('/me/rating', wrap(async (req, res) => {
    const found = await one(
      `select ${ratingJson('p.user_id', 'p.rank_reset_at')} as rating from user_profiles p where p.user_id = $1`,
      [req.user.id]);
    if (!found) notFound('Profile');
    res.json(found.rating);
  }));

  // Public fields only: never e-mail, role or points. A block in either direction hides the profile.
  r.get('/users/:username/profile', wrap(async (req, res) => {
    const username = v.str(req.params.username, { name: 'Username', min: 1, max: 60 });
    const found = await one(
      `select u.id, u.username, u.full_name, p.bio, p.status_text as status, p.resource_sharing_enabled as sharing,
              ${ratingJson('u.id', 'p.rank_reset_at')} as rating,
              f.id as avatar_file_id, f.storage_key, f.storage_provider, f.original_name, f.mime_type
         from users u
         join user_profiles p on p.user_id = u.id
         left join files f on f.id = p.avatar_file_id and f.deleted_at is null and f.status = 'ready'
        where u.username = $1 and u.status = 'active'
          and not exists (select 1 from blocks b
                           where (b.blocker_id = u.id and b.blocked_id = $2)
                              or (b.blocker_id = $2 and b.blocked_id = u.id))`,
      [username, req.user.id]);
    if (!found) notFound('Member');
    const { avatar_file_id, storage_key, storage_provider, original_name, mime_type, ...member } = found;
    const avatar_url = storage && avatar_file_id && storage_key
      ? await createFileDeliveryUrl(
          { id: avatar_file_id, storage_key, storage_provider, original_name, mime_type }, req.user.id, storage,
        ).catch(() => null)
      : null;
    res.json({ ...member, avatar_url, mine: member.id === req.user.id });
  }));

  // My comments, questions, answers and replies, newest first. Dates are days in my own time zone.
  r.get('/me/activity', wrap(async (req, res) => {
    const type = v.oneOf(req.query.type ?? 'all', ['all', 'comment', 'question', 'answer'], 'type');
    const from = day(req.query.from, 'from');
    const to = day(req.query.to, 'to');
    if (from && to && from > to) bad('"From" date must not be after "To" date');
    const offset = Number(req.query.offset ?? 0);
    if (!Number.isInteger(offset) || offset < 0 || offset > 100000) bad('offset is not valid');

    const found = await rows(
      `with me as (select timezone as tz from user_profiles where user_id = $1),
       mine as (
         select 'comment'::text as type, m.id, m.body, m.created_at, m.video_id, m.playlist_id,
                m.parent_id is not null as is_reply, false as pending, null::bigint as question_id
           from video_comments m
          where m.user_id = $1 and $2 in ('all', 'comment')
         union all
         select 'question', q.id, q.body, q.created_at, q.video_id, q.playlist_id, false, q.awaiting_check, q.id
           from questions q
          where q.author_id = $1 and (not q.is_removed or q.awaiting_check) and $2 in ('all', 'question')
         union all
         select 'answer', x.id, x.body, x.created_at, q.video_id, q.playlist_id, false, false, q.id
           from answers x join questions q on q.id = x.question_id
          where x.author_id = $1 and not x.is_removed and not q.is_removed and $2 in ('all', 'answer')
         union all
         select 'reply', y.id, y.body, y.created_at, q.video_id, q.playlist_id, true, false, q.id
           from answer_replies y join answers x on x.id = y.answer_id join questions q on q.id = x.question_id
          where y.user_id = $1 and not x.is_removed and not q.is_removed and $2 in ('all', 'answer')
       )
       select a.type, a.id, a.body, a.created_at, a.video_id, a.is_reply, a.pending, a.question_id,
              pl.id as playlist_id, pl.course_id, c.title as course_title, pv.title as video_title,
              count(*) over()::int as total
         from mine a
         cross join me
         left join lateral (
           select p.id, p.course_id from playlists p
            where p.id = a.playlist_id
               or (a.playlist_id is null and exists
                    (select 1 from playlist_videos x where x.playlist_id = p.id and x.video_id = a.video_id))
            order by p.id limit 1) pl on true
         left join courses c on c.id = pl.course_id
         left join playlist_videos pv on pv.playlist_id = pl.id and pv.video_id = a.video_id
        where ($3::date is null or a.created_at >= ($3::date)::timestamp at time zone me.tz)
          and ($4::date is null or a.created_at < ($4::date + 1)::timestamp at time zone me.tz)
        order by a.created_at desc, a.type, a.id desc
        limit $5 offset $6`,
      [req.user.id, type, from, to, PAGE, offset]);

    const total = found[0]?.total ?? 0;
    res.json({
      items: found.map(({ total: _total, ...item }) => item),
      total,
      next_offset: offset + found.length < total ? offset + found.length : null,
    });
  }));

  return r;
}
