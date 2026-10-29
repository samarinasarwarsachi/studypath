import { Router } from 'express';
import { rows as dbRows } from '../db.js';
import { wrap } from '../middleware/errors.js';
import { limit } from '../middleware/limits.js';
import type { PublicRoutesOptions } from '../types/app.js';

/** Public endpoints used before a student signs in. */
export default function publicRoutes({ rows = dbRows }: PublicRoutesOptions = {}) {
  const r = Router();

  r.get('/public/landing', limit({ max: 120, windowMs: 60 * 1000 }), wrap(async (_req, res) => {
    let courses;
    try {
      const popularCourses = await rows(
        `select id, title, slug
           from courses
          where is_active and is_popular
          order by is_popular desc, popular_rank nulls last, title
          limit 6`,
      );
      courses = popularCourses;

      if (courses.length < 6) {
        const remaining = await rows(
          `select id, title, slug
             from courses
            where is_active and not (id = any($1::bigint[]))
            order by created_at desc, id desc
            limit $2`,
          [popularCourses.map(course => course.id), 6 - courses.length],
        );
        courses = [...courses, ...remaining];
      } else {
        courses = popularCourses;
      }
    } catch {
      console.error('[public landing] database query failed');
      return res.status(503).json({ error: 'Landing data is temporarily unavailable' });
    }

    res.set('Cache-Control', 'public, max-age=60').json({
      tagline: 'If it can make Batman study, it can get you through finals. Are you ready to master every topic ?',
      goals: [
        { id: 1, label: 'Goal 1', icon: 'clock' },
        { id: 2, label: 'Goal 2', icon: 'phone' },
        { id: 3, label: 'Goal 3', icon: 'target' },
        { id: 4, label: 'Goal 4', icon: 'chart' },
        { id: 5, label: 'Goal 5', icon: 'trophy' },
      ],
      popularCourses: courses,
    });
  }));

  return r;
}
