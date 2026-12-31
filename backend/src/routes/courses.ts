import { Router } from 'express';
import { one, rows, query } from '../db.js';
import { wrap, notFound, bad, HttpError } from '../middleware/errors.js';
import * as v from '../middleware/validate.js';
import { limit, byUser } from '../middleware/limits.js';
import { PLAYLISTS_PER_SUBJECT, bookSubject, discoverSubject, ensureVideos, normalizeSubject, refreshCourse } from '../services/youtube.js';
import { onlyMatching, searchCourses } from '../services/course-search.js';

export default function courseRoutes() {
  const r = Router();

  // Popular courses (home, 6 tiles) or the full / searched list (?all=1&q=...). FR-09, FR-10.
  r.get('/courses', wrap(async (req, res) => {
    const q = v.str(req.query.q ?? '', { name: 'q', max: 100 });
    const max = req.query.all || q ? 200 : 6;
    res.json(await rows(
      `select c.id, c.title, c.slug, c.description, c.category, c.is_popular
         from courses c
        where c.is_active
          and ($1 = '' or c.title ilike $2 or c.title ilike $4
               or exists (select 1 from playlists p where p.course_id = c.id and p.title ilike $2))
        order by case when $5 then (select max(view_count) from playlists p where p.course_id = c.id) end desc nulls last,
                 c.is_popular desc, c.popular_rank nulls last, c.title
        limit $3`,
      [q, v.like(q), max, v.like(normalizeSubject(q) || q), max > 6]));
  }));

  // Every saved playlist once: most watched on StudyPath first, then by YouTube views. ?all=1 lists them all.
  r.get('/popular-playlists', wrap(async (req, res) => {
    res.json(await rows(
      `select * from (
         select distinct on (p.youtube_playlist_id)
                p.id, p.course_id, p.title, p.thumbnail_url, p.view_count, cr.name as creator, coalesce(w.watchers, 0)::int as watchers
           from playlists p
           join courses c on c.id = p.course_id
           join creators cr on cr.id = p.creator_id
           left join (select playlist_id, count(distinct user_id) as watchers from video_progress group by playlist_id) w on w.playlist_id = p.id
          where c.is_active and p.youtube_playlist_id is not null and not p.unavailable and p.title <> 'YouTube playlist'
          order by p.youtube_playlist_id, w.watchers desc nulls last, p.view_count desc nulls last, p.id
       ) s order by watchers desc, view_count desc nulls last, id
       limit $1`, [req.query.all ? null : 24]));
  }));

  // Playlists for the subject of the student's most recently saved book.
  // ?within=seconds: only a book added that recently, so the row follows the current visit.
  r.get('/book-playlists', limit({ max: 120, key: byUser }), wrap(async (req, res) => {
    const seconds = Number(req.query.within);
    const within = req.query.within && Number.isFinite(seconds) ? Math.min(Math.max(Math.ceil(seconds), 0), 31_536_000) : null;
    const book = await one(
      `select coalesce(ur.custom_title, r.title) as title
         from user_resources ur join resources r on r.id = ur.resource_id
        where ur.user_id = $1 and r.type = 'book' and ($2::int is null or ur.added_at > now() - make_interval(secs => $2))
        order by ur.added_at desc limit 1`, [req.user.id, within]);
    if (!book) return res.json({ book: null, playlists: [] });
    let courseId: number, topic: string | null;
    try {
      const subject = await bookSubject(book.title);
      if (!subject) return res.json({ book: book.title, playlists: [] });
      ({ courseId, topic } = await discoverSubject(subject, req.user.id));
    } catch (error) {
      if (!(error instanceof HttpError)) throw error;
      return res.json({ book: book.title, playlists: [], message: error.message });
    }
    await refreshCourse(courseId);
    res.json({
      book: book.title,
      playlists: await rows(
        `select p.id, p.course_id, p.title, p.thumbnail_url, p.view_count, c.name as creator
           from playlists p join creators c on c.id = p.creator_id
          where p.course_id = $1 and p.youtube_playlist_id is not null and not p.unavailable
            and case when $2::text is null then p.is_main
                     else exists (select 1 from topic_playlists t where t.playlist_id = p.id and t.topic = $2) end
          order by (select count(distinct user_id) from video_progress vp where vp.playlist_id = p.id) desc,
                   p.view_count desc nulls last, p.id
          limit 24`, [courseId, topic]),
    });
  }));

  // Search YouTube for a subject; creates the course the first time.
  r.post('/courses/discover', limit({ max: 30, key: byUser }), wrap(async (req, res) => {
    const q = v.str(req.body?.q, { name: 'Subject', min: 1, max: 80 });
    res.json(await discoverSubject(q, req.user.id));
  }));

  // The Courses search box: only playlists and videos that match the (corrected) text.
  r.post('/courses/search', limit({ max: 60, key: byUser }), wrap(async (req, res) => {
    const q = v.str(req.body?.q, { name: 'Search', min: 1, max: 80 });
    res.json(await searchCourses(q, req.body?.exact === true, req.user.id));
  }));

  // Playlists (with creator) and related topics for one course. FR-10, FR-11.
  r.get('/courses/:id', wrap(async (req, res) => {
    const id = v.id(req.params.id);
    const course = await one('select id, title, slug, description, category from courses where id = $1 and is_active', [id]);
    if (!course) notFound('Course');
    await refreshCourse(id);
    const [playlists, related] = await Promise.all([
      rows(`select p.id, p.title, p.url, p.thumbnail_url, p.lesson_count, p.description, p.unavailable,
                   p.youtube_playlist_id, p.view_count, c.name as creator, p.is_main,
                   array(select t.topic from topic_playlists t where t.playlist_id = p.id) as topics,
                   (select max(updated_at) from video_progress where playlist_id = p.id and user_id = $2) as watched_at
              from playlists p join creators c on c.id = p.creator_id
             where p.course_id = $1 order by (p.youtube_playlist_id is null), p.view_count desc nulls last, p.id`, [id, req.user.id]),
      rows('select name as topic from course_topics where course_id = $1 order by sort_order, name', [id]),
    ]);
    const { playlist_depth: depth } = await one('select playlist_depth from courses where id = $1', [id]);
    res.json({ needs_more: depth < PLAYLISTS_PER_SUBJECT, course, playlists, related });
  }));

  // Lectures of one playlist, with this student's progress.
  r.get('/playlists/:id/lectures', limit({ max: 300, key: byUser }), wrap(async (req, res) => {
    const id = v.id(req.params.id);
    const playlist = await one(
      `select p.id, p.youtube_playlist_id, p.unavailable,
              coalesce(p.videos_fetched_at > now() - interval '25 days', false) as fresh
         from playlists p join courses c on c.id = p.course_id where p.id = $1 and c.is_active`, [id]);
    if (!playlist) notFound('Playlist');
    if (!playlist.youtube_playlist_id || playlist.unavailable) return res.json({ lectures: [], resume: null });
    await ensureVideos(playlist);
    const search = v.str(req.query.search ?? '', { name: 'search', max: 80 });
    const all = rows(
      `select pv.video_id, pv.title, coalesce(vp.completed, false) as completed,
              coalesce(vp.position_seconds, 0) as position_seconds, vp.updated_at
         from playlist_videos pv
         left join video_progress vp on vp.playlist_id = pv.playlist_id and vp.video_id = pv.video_id and vp.user_id = $2
        where pv.playlist_id = $1 order by pv.position`, [id, req.user.id]);
    // Opened from a search: only its matching videos.
    const lectures: any[] = search ? await onlyMatching(all, id, search, req.user.id) : await all;
    // Continue with the last lecture watched; if it is finished, the next unfinished one.
    let last = -1;
    lectures.forEach((l, i) => { if (l.updated_at && (last < 0 || l.updated_at > lectures[last].updated_at)) last = i; });
    const next = last >= 0 && !lectures[last].completed ? lectures[last]
      : lectures.slice(last + 1).find(l => !l.completed) ?? lectures.find(l => !l.completed) ?? lectures[0];
    res.json({ lectures, resume: next?.video_id ?? null });
  }));

  r.put('/playlists/:id/lectures/:videoId/progress', wrap(async (req, res) => {
    const id = v.id(req.params.id);
    const videoId = v.str(req.params.videoId, { name: 'videoId', min: 1, max: 30 });
    const completed = req.body?.completed;
    const position = req.body?.position_seconds;
    if (completed !== undefined && typeof completed !== 'boolean') bad('completed must be true or false');
    if (position !== undefined && !(Number.isInteger(position) && position >= 0 && position <= 200_000)) bad('Invalid position');
    if (!(await one('select 1 from playlist_videos where playlist_id=$1 and video_id=$2', [id, videoId]))) notFound('Lecture');
    await query(
      `insert into video_progress(user_id, playlist_id, video_id, completed, position_seconds)
       values ($1,$2,$3, coalesce($4::boolean, false), coalesce($5::int, 0))
       on conflict (user_id, playlist_id, video_id) do update set
         completed = coalesce($4::boolean, video_progress.completed),
         position_seconds = coalesce($5::int, video_progress.position_seconds), updated_at = now()`,
      [req.user.id, id, videoId, completed ?? null, position ?? null]);
    res.json({ ok: true });
  }));

  // Playlists this student has started, most recently watched first. ?all=1 lists them all.
  r.get('/continue-learning', wrap(async (req, res) => {
    res.json(await rows(
      `select p.id, p.course_id, p.title, p.thumbnail_url, p.view_count, cr.name as creator
         from video_progress vp
         join playlists p on p.id = vp.playlist_id
         join courses c on c.id = p.course_id
         join creators cr on cr.id = p.creator_id
        where vp.user_id = $1 and c.is_active and not p.unavailable
        group by p.id, cr.name order by max(vp.updated_at) desc limit $2`, [req.user.id, req.query.all ? null : 8]));
  }));

  // Each saved course as a playlist: the one last watched, otherwise the most viewed.
  r.get('/my-playlists', wrap(async (req, res) => {
    res.json(await rows(
      `select c.id as course_id, c.title as course_title, p.id, p.title, p.thumbnail_url, p.view_count, p.creator
         from user_courses uc
         join courses c on c.id = uc.course_id and c.is_active
         left join lateral (
           select p.id, p.title, p.thumbnail_url, p.view_count, cr.name as creator
             from playlists p join creators cr on cr.id = p.creator_id
            where p.course_id = c.id and p.youtube_playlist_id is not null and not p.unavailable
            order by (select max(updated_at) from video_progress where playlist_id = p.id and user_id = uc.user_id) desc nulls last,
                     p.view_count desc nulls last, p.id
            limit 1) p on true
        where uc.user_id = $1
        order by uc.added_at desc`, [req.user.id]));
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
