import { Router } from 'express';
import { one, rows, query } from '../db.js';
import { wrap, notFound } from '../middleware/errors.js';
import * as v from '../middleware/validate.js';

export default function courseRoutes() {
  const r = Router();

  // Popular courses (home, 6 tiles) or the full / searched list (?all=1&q=...). FR-09, FR-10.
  r.get('/courses', wrap(async (req, res) => {
    const q = v.str(req.query.q ?? '', { name: 'q', max: 100 });
    const limit = req.query.all || q ? 200 : 6;
    res.json(await rows(
      `select c.id, c.title, c.slug, c.description, c.category, c.is_popular
         from courses c
        where c.is_active
          and ($1 = '' or c.title ilike $2 or exists (select 1 from playlists p where p.course_id = c.id and p.title ilike $2))
        order by c.is_popular desc, c.popular_rank nulls last, c.title
        limit $3`,
      [q, v.like(q), limit]));
  }));

  // Playlists (with creator) and related topics for one course. FR-10, FR-11.
  r.get('/courses/:id', wrap(async (req, res) => {
    const id = v.id(req.params.id);
    const course = await one('select id, title, slug, description, category from courses where id = $1 and is_active', [id]);
    if (!course) notFound('Course');
    const [playlists, related] = await Promise.all([
      rows(`select p.id, p.title, p.url, p.thumbnail_url, p.lesson_count, c.name as creator
              from playlists p join creators c on c.id = p.creator_id
             where p.course_id = $1 order by p.id`, [id]),
      rows('select name as topic from course_topics where course_id = $1 order by sort_order, name', [id]),
    ]);
    res.json({ course, playlists, related });
  }));

  // My Courses. FR-12.
  r.get('/my-courses', wrap(async (req, res) => {
    const q = v.str(req.query.q ?? '', { name: 'q', max: 100 });
    res.json(await rows(
      `select c.id, c.title, c.slug, c.description
         from user_courses uc join courses c on c.id = uc.course_id
        where uc.user_id = $1 and c.is_active
          and ($2 = '' or c.title ilike $3 or exists (select 1 from playlists p where p.course_id = c.id and p.title ilike $3))
        order by uc.added_at desc`,
      [req.user.id, q, v.like(q)]));
  }));

  r.post('/my-courses/:id', wrap(async (req, res) => {
    const id = v.id(req.params.id);
    if (!(await one('select 1 from courses where id = $1 and is_active', [id]))) notFound('Course');
    await query('insert into user_courses(user_id, course_id) values ($1,$2) on conflict do nothing', [req.user.id, id]);
    res.json({ ok: true });
  }));

  r.delete('/my-courses/:id', wrap(async (req, res) => {
    await query('delete from user_courses where user_id = $1 and course_id = $2', [req.user.id, v.id(req.params.id)]);
    res.json({ ok: true });
  }));

  // Global search from the home screen. FR-48.
  r.get('/search', wrap(async (req, res) => {
    const q = v.str(req.query.q ?? '', { name: 'q', max: 100 });
    if (q.length < 2) return res.json({ courses: [], notes: [], questions: [] });
    const [courses, notes, questions] = await Promise.all([
      rows(`select id, title from courses where is_active and title ilike $1 order by is_popular desc, title limit 10`, [v.like(q)]),
      rows(`select n.id, n.title, c.course_code as collection
              from notes n join note_collections c on c.id = n.collection_id
             where c.user_id = $1 and n.title ilike $2 order by n.updated_at desc limit 10`, [req.user.id, v.like(q)]),
      rows(`select q.id, q.title, q.playlist_id
              from questions q where not q.is_removed and q.search_vector @@ websearch_to_tsquery('english', $1)
             order by ts_rank(q.search_vector, websearch_to_tsquery('english', $1)) desc limit 10`, [q]),
    ]);
    res.json({ courses, notes, questions });
  }));

  return r;
}
