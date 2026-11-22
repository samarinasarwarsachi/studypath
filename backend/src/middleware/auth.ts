import { HttpError } from './errors.js';
import { one } from '../db.js';
import type { AuthenticatedUser } from '../types/express.js';
import type { RequestHandler } from 'express';

/**
 * Authentication = Supabase Auth issues the JWT; we verify it with Supabase (auth.getUser) and then load the
 * application user (role/status) from public.users. Both lookups are cached for a few seconds so a page that
 * fires 5 requests costs one verification, while role changes / suspensions still apply within seconds.
 */
const TTL_MS = 15_000;
const MAX_ENTRIES = 2000;
const cache = new Map();

const fromCache = key => {
  const hit = cache.get(key);
  if (!hit) return null;
  if (hit.exp < Date.now()) { cache.delete(key); return null; }
  return hit.user;
};
const toCache = (key, user) => {
  if (cache.size >= MAX_ENTRIES) cache.delete(cache.keys().next().value);
  cache.set(key, { user, exp: Date.now() + TTL_MS });
};
export const clearAuthCache = () => cache.clear();

const LOAD_USER = `
  select u.id, u.username, u.email, u.role, u.status, u.is_verified,
         p.timezone,
         (u.status = 'suspended' or exists (
            select 1 from user_sanctions s
             where s.user_id = u.id and s.type = 'suspend'
               and s.starts_at <= now() and (s.ends_at is null or s.ends_at > now()))) as suspended
    from users u join user_profiles p on p.user_id = u.id
   where u.id = $1`;

export function makeAuthMiddleware(authService: typeof import('../services/auth.js').authService) {
  const requireAuth = async (req, res, next) => {
    const perf = res.locals.aiPerf;
    const authStartedAt = perf ? performance.now() : 0;
    try {
      const header = req.headers.authorization || '';
      const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
      if (!token) throw new HttpError(401, 'Unauthorized');

      let user: AuthenticatedUser | null = fromCache(token);
      if (!user) {
        const identity = await authService.verifyToken(token); // { id } or null
        if (!identity) throw new HttpError(401, 'Unauthorized');
        user = await one(LOAD_USER, [identity.id]);
        if (!user) throw new HttpError(401, 'Account not found');
        if (!user.is_verified) throw new HttpError(403, 'Please verify your e-mail first');
        toCache(token, user);
      }
      if (user.suspended) throw new HttpError(403, 'Your account is suspended');
      req.user = user;
      req.token = token;
      next();
    } catch (err) {
      next(err);
    } finally {
      if (perf) {
        perf.stages.auth_ms = Math.round((performance.now() - authStartedAt) * 10) / 10;
      }
    }
  };

  const requireAdmin: RequestHandler = (req, _res, next) =>
    req.user?.role === 'admin' ? next() : next(new HttpError(403, 'Forbidden'));

  return { requireAuth, requireAdmin };
}
