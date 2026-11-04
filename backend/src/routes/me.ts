import { Router } from 'express';
import { one, tx } from '../db.js';
import { wrap, bad } from '../middleware/errors.js';
import { limit, byUser } from '../middleware/limits.js';
import * as v from '../middleware/validate.js';
import { config } from '../config.js';
import { clearAuthCache } from '../middleware/auth.js';
import type { AppDependencies } from '../types/app.js';

const PROFILE = `
  select u.id, u.username, u.email, u.role,
         p.bio, p.status_text as status, p.resource_sharing_enabled as sharing,
         p.membership_points as points, t.name as tier, p.theme,
         p.streak_current as streak, p.streak_best, p.timezone, p.avatar_file_id
    from users u
    join user_profiles p on p.user_id = u.id
    join membership_tiers t on t.id = p.tier_id
   where u.id = $1`;

// Records today's activity (user's own time zone) and maintains the streak in one atomic statement.
// The UPDATE only runs when today's row was newly inserted, so repeated calls the same day change nothing.
const TOUCH_STREAK = `
  with p as (select (now() at time zone timezone)::date as today from user_profiles where user_id = $1),
  ins as (
    insert into user_activity_days(user_id, activity_date)
    select $1, today from p on conflict do nothing returning activity_date
  ),
  cont as (
    select exists (select 1 from user_activity_days a, p
                    where a.user_id = $1 and a.activity_date = p.today - 1) as yes
  )
  update user_profiles up
     set streak_current = case when cont.yes then up.streak_current + 1 else 1 end,
         streak_best = greatest(up.streak_best, case when cont.yes then up.streak_current + 1 else 1 end)
    from ins, cont
   where up.user_id = $1`;

const COLORS = { white: '#FFFFFF', peach: '#FDD8A8', blue: '#8FD3F6' };
export const colorToHex = c => (COLORS[c] ?? (/^#[0-9a-fA-F]{6}$/.test(c || '') ? c.toUpperCase() : COLORS.white));

export default function meRoutes({ auth }: Pick<AppDependencies, 'auth'>) {
  const r = Router();

  r.get('/me', wrap(async (req, res) => {
    await tx(t => t.query(TOUCH_STREAK, [req.user.id]));
    res.json(await one(PROFILE, [req.user.id]));
  }));

  r.patch('/me', wrap(async (req, res) => {
    const { bio, status, sharing, theme } = req.body;
    const sets = [], params = [req.user.id];
    const add = (col, val) => { params.push(val); sets.push(`${col} = $${params.length}`); };

    if (bio !== undefined) {
      const text = v.str(bio, { name: 'Bio', max: 600 });
      if (v.wordCount(text) > config.limits.bioWords) bad('Bio must be 60 words or fewer');
      add('bio', text || null);
    }
    if (status !== undefined) add('status_text', v.str(status, { name: 'Status', min: 1, max: 40 }));
    if (sharing !== undefined) {
      if (typeof sharing !== 'boolean') bad('sharing must be true or false');
      add('resource_sharing_enabled', sharing);
    }
    if (theme !== undefined) add('theme', v.oneOf(theme, ['light', 'dark'], 'theme'));
    if (req.body.timezone !== undefined) {
      const tz = v.str(req.body.timezone, { name: 'Time zone', min: 1, max: 64 });
      if (!(await one('select 1 from pg_timezone_names where name = $1', [tz]))) bad('Unknown time zone');
      add('timezone', tz);
    }
    if (sets.length) await one(`update user_profiles set ${sets.join(', ')} where user_id = $1`, params);
    res.json(await one(PROFILE, [req.user.id]));
  }));

  // FR-50
  r.post('/me/password', limit({ max: 10, key: byUser }), wrap(async (req, res) => {
    if (req.body.password !== req.body.confirm) bad('Passwords must match');
    await auth.setPassword({ userId: req.user.id, password: v.password(req.body.password) });
    res.json({ ok: true });
  }));

  // FR-51 step 1: Supabase e-mails a code to the NEW address.
  r.post('/me/email', limit({ max: 5, key: byUser }), wrap(async (req, res) => {
    const mail = v.email(req.body.email);
    if (mail !== String(req.body.confirm || '').trim().toLowerCase()) bad('E-mails must match');
    await auth.requestEmailChange({ token: req.token, email: mail });
    res.json({ ok: true, needs_code: true });
  }));

  // FR-51 step 2: enter the code; a DB trigger then syncs public.users.email.
  r.post('/me/email/confirm', limit({ max: 10, key: byUser }), wrap(async (req, res) => {
    await auth.confirmEmailChange({ email: v.email(req.body.email), code: v.code(req.body.code) });
    clearAuthCache();
    res.json({ ok: true });
  }));

  r.post('/auth/logout', wrap(async (req, res) => {
    await auth.logout({ token: req.token });
    clearAuthCache();
    res.json({ ok: true });
  }));

  return r;
}
