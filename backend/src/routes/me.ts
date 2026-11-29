import { createHash } from 'node:crypto';
import { Router } from 'express';
import { one, query, tx } from '../db.js';
import { wrap, bad } from '../middleware/errors.js';
import { limit, byUser } from '../middleware/limits.js';
import * as v from '../middleware/validate.js';
import { config } from '../config.js';
import { clearAuthCache } from '../middleware/auth.js';
import type { AppDependencies } from '../types/app.js';
import { upload, saveUpload, discardFile, extOf } from '../services/files.js';

const PROFILE = `
  select u.id, u.username, u.full_name, u.email, u.role,
         p.bio, p.status_text as status, p.resource_sharing_enabled as sharing,
         p.membership_points as points, t.name as tier, p.theme,
         p.streak_current as streak, p.streak_best, p.timezone, p.avatar_file_id,
         f.storage_key as avatar_storage_key
    from users u
    join user_profiles p on p.user_id = u.id
    join membership_tiers t on t.id = p.tier_id
    left join files f on f.id = p.avatar_file_id and f.deleted_at is null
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

export default function meRoutes({ auth, storage }: Pick<AppDependencies, 'auth' | 'storage'>) {
  const r = Router();

  const profile = async userId => {
    const row = await one(PROFILE, [userId]);
    if (!row) return null;
    const avatar_url = row.avatar_storage_key ? await storage.signedUrl(row.avatar_storage_key) : null;
    const { avatar_storage_key, ...data } = row;
    return { ...data, avatar_url };
  };

  r.get('/me', wrap(async (req, res) => {
    await tx(t => t.query(TOUCH_STREAK, [req.user.id]));
    res.json(await profile(req.user.id));
  }));

  r.patch('/me', wrap(async (req, res) => {
    const { bio, status, sharing, theme, username, full_name } = req.body;
    const sets = [], params = [req.user.id], userSets = [], userParams = [req.user.id];
    const add = (col, val) => { params.push(val); sets.push(`${col} = $${params.length}`); };
    const addUser = (col, val) => { userParams.push(val); userSets.push(`${col} = $${userParams.length}`); };

    if (username !== undefined) {
      addUser('username', v.username(username));
    }
    if (full_name !== undefined) {
      addUser('full_name', v.str(full_name, { name: 'Full name', min: 1, max: 80 }));
    }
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
    if (sets.length || userSets.length) await tx(async t => {
      if (userSets.length) await t.query(`update users set ${userSets.join(', ')} where id = $1`, userParams);
      if (sets.length) await t.query(`update user_profiles set ${sets.join(', ')} where user_id = $1`, params);
    });
    if (userSets.length) clearAuthCache();
    res.json(await profile(req.user.id));
  }));

  r.post('/me/avatar', limit({ max: 10, key: byUser }), upload.single('file'), wrap(async (req, res) => {
    if (!req.file || !['png', 'jpg', 'jpeg', 'gif', 'webp'].includes(extOf(req.file.originalname))) {
      bad('Choose a PNG, JPEG, GIF, or WebP profile picture');
    }
    const db = { one, query };
    const file = await saveUpload({ db, storage, userId: req.user.id, file: req.file });
    try {
      await one('update user_profiles set avatar_file_id = $2 where user_id = $1', [req.user.id, file.id]);
    } catch (err) {
      await discardFile({ db, storage, fileRow: file });
      throw err;
    }
    res.json(await profile(req.user.id));
  }));

  // FR-50
  r.post('/me/password', limit({ max: 10, key: byUser }), wrap(async (req, res) => {
    if (req.body.password !== req.body.confirm) bad('Passwords must match');
    const currentPassword = v.str(req.body.current_password, { name: 'Current password', min: 1, max: 72 });
    await auth.setPassword({ userId: req.user.id, email: req.user.email, currentPassword, password: v.password(req.body.password) });
    console.log(`[security] password_changed user_hash=${createHash('sha256').update(req.user.id).digest('hex').slice(0, 12)}`);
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
    try {
      await auth.logout({ token: req.token });
      console.log(`[security] logout_succeeded user_hash=${createHash('sha256').update(req.user.id).digest('hex').slice(0, 12)}`);
      clearAuthCache();
      res.json({ ok: true });
    } catch (err) {
      console.error(`[security] logout_failed user_hash=${createHash('sha256').update(req.user.id).digest('hex').slice(0, 12)} reason=${err?.name || 'Error'}`);
      throw err;
    }
  }));

  return r;
}
