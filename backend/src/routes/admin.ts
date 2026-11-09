import { Router } from 'express';
import crypto from 'node:crypto';
import { one, rows, tx } from '../db.js';
import { wrap, bad, notFound } from '../middleware/errors.js';
import { notify } from '../services/notify.js';
import { clearAuthCache } from '../middleware/auth.js';
import * as v from '../middleware/validate.js';

const audit = (db, adminId, action, targetType, targetId, details = null) =>
  db.query('insert into audit_logs(admin_id, action, target_type, target_id, details) values ($1,$2,$3,$4,$5)',
    [adminId, action, targetType, targetId, details ? JSON.stringify(details) : null]);

/** Administration & moderation (FR-55..59, UC-13, UC-14). Mounted behind requireAuth + requireAdmin. */
export default function adminRoutes() {
  const r = Router();

  r.get('/stats', wrap(async (_req, res) => {
    res.json(await one(
      `select (select count(*) from users)::int as users,
              (select count(*) from questions where not is_removed)::int as questions,
              (select count(*) from answers where not is_removed)::int as answers,
              (select count(*) from resource_requests)::int as requests,
              (select count(*) from messages)::int as messages,
              (select count(*) from reports where status = 'open')::int as open_reports`));
  }));

  // ---- Moderation queue (UC-13)
  r.get('/reports', wrap(async (_req, res) => {
    res.json(await rows(
      `select r.id, r.reason, r.status, r.created_at, ru.username as reporter,
              case when r.question_id is not null then 'question' when r.answer_id is not null then 'answer'
                   when r.message_id is not null then 'message' else 'user' end as kind,
              coalesce(r.question_id::text, r.answer_id::text, r.message_id::text, r.reported_user_id::text) as target_id,
              left(coalesce(q.title, a.body, m.body, tu.username, ''), 200) as preview
         from reports r
         join users ru on ru.id = r.reporter_id
         left join questions q on q.id = r.question_id
         left join answers a on a.id = r.answer_id
         left join messages m on m.id = r.message_id
         left join users tu on tu.id = r.reported_user_id
        where r.status = 'open' order by r.created_at limit 200`));
  }));

  r.post('/reports/:id', wrap(async (req, res) => {
    const id = v.id(req.params.id);
    const action = v.oneOf(req.body.action, ['remove', 'dismiss', 'warn', 'suspend'], 'action');
    const note = v.str(req.body.note ?? '', { name: 'Note', max: 500 });
    const days = req.body.days === undefined ? null : v.id(req.body.days, 'days');

    await tx(async t => {
      const rep = await t.one(
        `select r.*, coalesce(q.author_id, a.author_id, m.sender_id, r.reported_user_id) as offender_id
           from reports r left join questions q on q.id = r.question_id left join answers a on a.id = r.answer_id left join messages m on m.id = r.message_id
          where r.id = $1 for update of r`, [id]);
      if (!rep) notFound('Report');
      if (rep.status !== 'open') bad(`Already handled (${rep.status})`, 409);

      let newStatus = 'dismissed';
      if (action === 'remove') {
        if (rep.question_id) await t.query('update questions set is_removed = true where id = $1', [rep.question_id]);
        else if (rep.answer_id) await t.query('update answers set is_removed = true where id = $1', [rep.answer_id]);
        else if (rep.message_id) await t.query('update messages set is_removed = true where id = $1', [rep.message_id]);
        else bad('A user cannot be removed; use warn or suspend');
        newStatus = 'removed';
      } else if (action === 'warn' || action === 'suspend') {
        const target = await t.one('select id, role from users where id = $1', [rep.offender_id]);
        if (!target) notFound('User');
        if (target.role === 'admin') bad('Administrators cannot be sanctioned here', 403);
        await t.query(
          `insert into user_sanctions(user_id, admin_id, report_id, type, reason, ends_at)
           values ($1,$2,$3,$4::sanction_type,$5, case when $6::int is null then null else now() + make_interval(days => $6::int) end)`,
          [target.id, req.user.id, id, action, note || rep.reason, days]);
        if (action === 'suspend' && days === null) await t.query(`update users set status = 'suspended' where id = $1`, [target.id]);
        newStatus = 'actioned';
      }
      await t.query(`update reports set status = $2::report_status, handled_by = $3, handled_at = now(), admin_note = $4 where id = $1`,
        [id, newStatus, req.user.id, note || null]);
      await audit(t, req.user.id, `report_${action}`, 'report', id, { offender: rep.offender_id });
      await notify(t, { userId: rep.reporter_id, actorId: req.user.id, type: 'report_outcome', message: 'Your report was reviewed.' });
    });
    clearAuthCache(); // a suspension must apply right away, not after the 15 s auth cache expires
    res.json({ ok: true });
  }));

  // ---- Users (FR-55)
  r.get('/users', wrap(async (req, res) => {
    const q = v.str(req.query.q ?? '', { name: 'q', max: 100 });
    res.json(await rows(
      `select u.id, u.username, u.email, u.role, u.status, u.is_verified, u.created_at, p.membership_points as points
         from users u join user_profiles p on p.user_id = u.id
        where $1 = '' or u.username ilike $2 or u.email ilike $2
        order by u.created_at desc limit 100`, [q, v.like(q)]));
  }));

  // Reset a member's rank to zero (R13: fake or abused ratings). History stays in the ledger and in the audit log.
  r.post('/users/:id/reset-rank', wrap(async (req, res) => {
    const id = v.uuid(req.params.id, 'user id');
    const reason = v.str(req.body?.reason, { name: 'Reason', min: 3, max: 300 });
    await tx(async t => {
      const row = await t.one('update user_profiles set membership_points = 0, tier_id = 1, rank_reset_at = now() where user_id = $1 returning user_id', [id]);
      if (!row) notFound('User');
      await audit(t, req.user.id, 'reset_rank', 'user', null, { user: id, reason });
    });
    res.json({ ok: true });
  }));

  r.patch('/users/:id', wrap(async (req, res) => {
    const id = v.uuid(req.params.id, 'user id');
    const role = req.body.role === undefined ? null : v.oneOf(req.body.role, ['student', 'admin'], 'role');
    const status = req.body.status === undefined ? null : v.oneOf(req.body.status, ['active', 'suspended'], 'status');
    if (!role && !status) bad('Nothing to update');
    if (id === req.user.id && (role === 'student' || status === 'suspended')) bad('You cannot demote or suspend yourself');
    await tx(async t => {
      const row = await t.one(`update users set role = coalesce($2::user_role, role), status = coalesce($3::account_status, status) where id = $1 returning id`, [id, role, status]);
      if (!row) notFound('User');
      if (status === 'active') await t.query(`update user_sanctions set ends_at = now() where user_id = $1 and type = 'suspend' and (ends_at is null or ends_at > now())`, [id]);
      await audit(t, req.user.id, 'update_user', 'user', null, { user: id, role, status });
    });
    clearAuthCache();
    res.json({ ok: true });
  }));

  // ---- Courses, playlists, related topics (FR-56, UC-14)
  const boolOpt = (x, name) => { if (x !== undefined && typeof x !== 'boolean') bad(`${name} must be true or false`); return x; };

  r.post('/courses', wrap(async (req, res) => {
    const title = v.str(req.body.title, { name: 'Title', min: 2, max: 150 });
    const description = v.str(req.body.description ?? '', { name: 'Description', max: 1000 }) || null;
    const category = v.str(req.body.category ?? '', { name: 'Category', max: 80 }) || null;
    const popular = boolOpt(req.body.is_popular, 'is_popular') ?? false;
    const rank = req.body.popular_rank === undefined ? null : v.id(req.body.popular_rank, 'popular_rank');
    let slug = v.slugify(title), row;
    for (let attempt = 0; attempt < 3 && !row; attempt++) {
      try {
        row = await tx(async t => {
          const c = await t.one(
            `insert into courses(title, slug, description, category, is_popular, popular_rank, created_by)
             values ($1,$2,$3,$4,$5,$6,$7) returning *`, [title, slug, description, category, popular, rank, req.user.id]);
          await audit(t, req.user.id, 'create_course', 'course', c.id);
          return c;
        });
      } catch (err) { if (err.code !== '23505') throw err; slug = `${v.slugify(title)}-${crypto.randomBytes(2).toString('hex')}`; }
    }
    if (!row) bad('Could not create the course', 409);
    res.status(201).json(row);
  }));

  r.patch('/courses/:id', wrap(async (req, res) => {
    const id = v.id(req.params.id);
    const sets = [], params = [id];
    const add = (c, val) => { params.push(val); sets.push(`${c} = $${params.length}`); };
    if (req.body.title !== undefined) add('title', v.str(req.body.title, { name: 'Title', min: 2, max: 150 }));
    if (req.body.description !== undefined) add('description', v.str(req.body.description, { name: 'Description', max: 1000 }) || null);
    if (req.body.category !== undefined) add('category', v.str(req.body.category, { name: 'Category', max: 80 }) || null);
    if (req.body.is_popular !== undefined) add('is_popular', boolOpt(req.body.is_popular, 'is_popular'));
    if (req.body.popular_rank !== undefined) add('popular_rank', req.body.popular_rank === null ? null : v.id(req.body.popular_rank, 'popular_rank'));
    if (req.body.is_active !== undefined) add('is_active', boolOpt(req.body.is_active, 'is_active'));
    if (!sets.length) bad('Nothing to update');
    await tx(async t => {
      if (!(await t.one(`update courses set ${sets.join(', ')} where id = $1 returning id`, params))) notFound('Course');
      await audit(t, req.user.id, 'update_course', 'course', id);
    });
    res.json({ ok: true });
  }));

  r.delete('/courses/:id', wrap(async (req, res) => {
    const id = v.id(req.params.id);
    await tx(async t => {
      if (!(await t.one('delete from courses where id = $1 returning id', [id]))) notFound('Course');
      await audit(t, req.user.id, 'delete_course', 'course', id);
    });
    res.json({ ok: true });
  }));

  r.post('/courses/:id/playlists', wrap(async (req, res) => {
    const courseId = v.id(req.params.id);
    const title = v.str(req.body.title, { name: 'Title', min: 2, max: 200 });
    const creator = v.str(req.body.creator, { name: 'Creator', min: 2, max: 120 });
    const url = v.str(req.body.url, { name: 'URL', min: 8, max: 500 });
    if (!/^https?:\/\//i.test(url)) bad('URL must start with http:// or https://');
    const thumb = v.str(req.body.thumbnail_url ?? '', { name: 'Thumbnail', max: 500 });
    if (thumb && !/^https?:\/\//i.test(thumb)) bad('Thumbnail must start with http:// or https://');
    const lessons = req.body.lesson_count === undefined ? null : Math.max(0, Number.parseInt(req.body.lesson_count, 10) || 0);
    res.status(201).json(await tx(async t => {
      if (!(await t.one('select 1 from courses where id = $1', [courseId]))) notFound('Course');
      const c = await t.one('insert into creators(name) values ($1) on conflict (name) do update set name = excluded.name returning id', [creator]);
      const p = await t.one(
        `insert into playlists(course_id, creator_id, title, url, thumbnail_url, lesson_count)
         values ($1,$2,$3,$4,$5,$6) returning id, title, url`, [courseId, c.id, title, url, thumb || null, lessons]);
      await audit(t, req.user.id, 'create_playlist', 'playlist', p.id);
      return p;
    }));
  }));

  r.delete('/playlists/:id', wrap(async (req, res) => {
    const id = v.id(req.params.id);
    await tx(async t => { await t.query('delete from playlists where id = $1', [id]); await audit(t, req.user.id, 'delete_playlist', 'playlist', id); });
    res.json({ ok: true });
  }));

  r.post('/courses/:id/topics', wrap(async (req, res) => {
    const courseId = v.id(req.params.id);
    const name = v.str(req.body.name, { name: 'Topic', min: 2, max: 120 });
    const order = req.body.sort_order === undefined ? 0 : Number.parseInt(req.body.sort_order, 10) || 0;
    const row = await one(`insert into course_topics(course_id, name, sort_order) values ($1,$2,$3)
                           on conflict (course_id, name) do update set sort_order = excluded.sort_order returning id, name`, [courseId, name, order]);
    res.status(201).json(row);
  }));

  r.get('/audit', wrap(async (req, res) => {
    res.json(await rows(
      `select a.id, a.action, a.target_type, a.target_id, a.details, a.created_at, u.username as admin
         from audit_logs a join users u on u.id = a.admin_id order by a.id desc limit $1`, [v.limitParam(req.query.limit, 50, 200)]));
  }));

  return r;
}