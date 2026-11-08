import type { RequestHandler } from 'express';
import { one } from '../db.js';
import { config } from '../config.js';
import { HttpError } from './errors.js';
import { byUser } from './limits.js';

/** Fixed-window limiter whose counters live in PostgreSQL, so every API instance shares them. Fails closed. */
export const dbLimit = ({ name, max, windowMs, key = byUser }: { name: string; max: number; windowMs: number; key?: (req: any) => string }): RequestHandler =>
  async (req, res, next) => {
    if (config.isTest) return next();
    try {
      const bucket = Math.floor(Date.now() / windowMs) * windowMs;
      const hit = await one(
        `INSERT INTO rate_limit_hits(key, window_start, hits) VALUES ($1, to_timestamp($2::double precision / 1000.0), 1)
         ON CONFLICT (key, window_start) DO UPDATE SET hits = rate_limit_hits.hits + 1 RETURNING hits`,
        [`${name}:${key(req)}`, bucket],
      );
      if (hit.hits > max) {
        res.set('Retry-After', String(Math.ceil((bucket + windowMs - Date.now()) / 1000)));
        throw new HttpError(429, 'Too many requests, please slow down and try again later', 'RATE_LIMIT');
      }
      next();
    } catch (err) { next(err); }
  };