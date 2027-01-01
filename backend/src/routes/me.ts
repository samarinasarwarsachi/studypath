import { createHash, randomUUID } from 'node:crypto';
import { prepareStorageAccountCleanup } from '../services/storage-account-cleanup.js';
import { Router } from 'express';
import { one, query, rows, tx } from '../db.js';
import { wrap, bad, notFound } from '../middleware/errors.js';
import { limit, byUser } from '../middleware/limits.js';
import * as v from '../middleware/validate.js';
import { config } from '../config.js';
import { clearAuthCache } from '../middleware/auth.js';
import type { AppDependencies } from '../types/app.js';
import { upload, saveUpload, discardFile, extOf } from '../services/files.js';
import { createFileDeliveryUrl } from '../services/storage-delivery.js';

const PROFILE = `
  select u.id, u.username, u.full_name, u.email, u.role,
         p.bio, p.status_text as status, p.resource_sharing_enabled as sharing,
         p.membership_points as points, t.name as tier, p.theme,
         p.streak_current as streak, p.streak_best, p.timezone,
         f.id as avatar_file_id, f.storage_key as avatar_storage_key,
         f.storage_provider as avatar_storage_provider, f.original_name as avatar_original_name,
         f.mime_type as avatar_mime_type
    from users u
    join user_profiles p on p.user_id = u.id
    join membership_tiers t on t.id = p.tier_id
    left join files f on f.id = p.avatar_file_id and f.deleted_at is null and f.status = 'ready'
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
   where up.user_id = $1
   returning up.streak_current, up.streak_best`;

const COLORS = { white: '#FFFFFF', peach: '#FDD8A8', blue: '#8FD3F6' };
export const colorToHex = c => (COLORS[c] ?? (/^#[0-9a-fA-F]{6}$/.test(c || '') ? c.toUpperCase() : COLORS.white));

export default function meRoutes({ auth, storage }: Pick<AppDependencies, 'auth' | 'storage'>) {
  const r = Router();

  const profile = async (userId, storage) => {
    const row = await one(PROFILE, [userId]);
    if (!row) return null;
    const avatar_url = row.avatar_storage_key ? await createFileDeliveryUrl({
      id: row.avatar_file_id,
      storage_key: row.avatar_storage_key,
      storage_provider: row.avatar_storage_provider,
      original_name: row.avatar_original_name,
      mime_type: row.avatar_mime_type,
    }, userId, storage) : null;
    const {
      avatar_file_id,
      avatar_storage_key,
      avatar_storage_provider,
      avatar_original_name,
      avatar_mime_type,
      ...data
    } = row;
    return { ...data, avatar_file_id, avatar_url };
  };

  r.get('/me', wrap(async (req, res) => {
    const [streak, data, week] = await Promise.all([
      query(TOUCH_STREAK, [req.user.id]),
      profile(req.user.id, storage),
      rows(
        `with p as (
           select (now() at time zone timezone)::date as today
             from user_profiles where user_id = $1
         ),
         week as (
           select today - (((extract(dow from today)::int + 6) % 7))::int + i as activity_date
             from p cross join generate_series(0,6) i
         )
         select w.activity_date,
                exists (
                  select 1 from user_activity_days a
                   where a.user_id = $1 and a.activity_date = w.activity_date
                ) as active
           from week w
          order by w.activity_date`,
        [req.user.id],
      ),
    ]);
    if (data && streak.rows[0]) {
      data.streak = streak.rows[0].streak_current;
      data.streak_best = streak.rows[0].streak_best;
    }
    if (data) data.streak_week = week.map((day: any) => !!day.active);
    res.json(data);
  }));
// Check username availability while editing profile
// Check username availability while editing profile
r.get(
  '/me/username-availability',
  limit({ max: 60, windowMs: 15 * 60 * 1000, key: byUser }),
  wrap(async (req, res) => {
    const username = v.username(req.query.username);

    const existing = await one(
      `SELECT 1
         FROM users
        WHERE username = $1
          AND id <> $2`,
      [username, req.user.id],
    );

    res.json({ available: !existing });
  }),
);
  r.patch('/me', wrap(async (req, res) => {
    const { bio, status, sharing, theme, username, full_name } = req.body;
    const sets = [], params = [req.user.id], userSets = [], userParams = [req.user.id];
    const add = (col, val) => { params.push(val); sets.push(`${col} = $${params.length}`); };
    const addUser = (col, val) => { userParams.push(val); userSets.push(`${col} = $${userParams.length}`); };

    if (username !== undefined) {
  const cleanUsername = v.username(username);

  const existing = await one(
    `SELECT 1
       FROM users
      WHERE username = $1
        AND id <> $2`,
    [cleanUsername, req.user.id],
  );

  if (existing) {
    bad('Username already taken', 409);
  }

  addUser('username', cleanUsername);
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
    res.json(await profile(req.user.id, storage));
  }));

 

r.post('/me/avatar', limit({ max: 10, key: byUser }), upload.single('file'), wrap(async (req, res) => {
  if (!req.body.file_id && (!req.file || !['png', 'jpg', 'jpeg', 'gif', 'webp'].includes(extOf(req.file.originalname)))) {
    bad('Choose a PNG, JPEG, GIF, or WebP profile picture');
  }

  const db = { one, query };
  let file;

  if (req.body.file_id) {
    const fileId = v.id(req.body.file_id, 'file id');

    file = await one(
      `select * from files f
       where f.id=$1 and f.status='ready' and f.deleted_at is null
         and (f.owner_id=$2 or exists (
           select 1 from public.file_references r
           where r.file_id=f.id and r.user_id=$2
         ))`,
      [fileId, req.user.id],
    );

    if (!file) notFound('Ready image');

    if (!['legacy', 'image'].includes(file.file_category)
      || !['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(file.mime_type)) {
      bad('Avatar file must be a PNG, JPEG, GIF, or WebP image', 409);
    }
  }

  let stage = 'save_upload';

  try {
    if (!req.body.file_id) {
      file = await saveUpload({
        db,
        storage,
        userId: req.user.id,
        file: req.file,
        idempotencyKey: req.headers['idempotency-key'],
      });
    }

    stage = 'lock_profile';

    await tx(async t => {
      const previous = await t.one(
        'select avatar_file_id from user_profiles where user_id=$1 for update',
        [req.user.id],
      );

      stage = 'update_avatar';

      await t.query(
        'update user_profiles set avatar_file_id = $2 where user_id = $1',
        [req.user.id, file.id],
      );

      if (previous?.avatar_file_id && previous.avatar_file_id !== file.id) {
        stage = 'remove_previous_reference';

        await t.query(
          `delete from public.file_references
           where file_id = $1
             and user_id = $2
             and reference_kind = 'avatar'
             and source_id = $2::text`,
          [previous.avatar_file_id, req.user.id],
        );
      }

      stage = 'insert_avatar_reference';

await t.query(
  `insert into public.file_references(
     file_id, user_id, reference_kind, source_id, display_name, mime_type
   )
   values($1, $2, 'avatar', $5, $3, $4)
   on conflict do nothing`,
  [
    file.id,
    req.user.id,
    file.original_name,
    file.mime_type,
    String(req.user.id),
  ],
);
    });

    stage = 'profile_response';

    return res.json(await profile(req.user.id, storage));

  } catch (err) {
    if (
      ['lock_profile', 'update_avatar', 'remove_previous_reference', 'insert_avatar_reference'].includes(stage)
      && file
    ) {
      await discardFile({
        db,
        storage,
        fileRow: file,
        userId: req.user.id,
      }).catch(() => {});
    }

    const error = err as {
      code?: string;
      constraint?: string;
      message?: string;
      status?: number;
      statusCode?: number;
    };

    const pgCode = /^[0-9A-Z]{5}$/.test(error?.code || '')
      ? error.code
      : null;

    const status = Number(error?.statusCode ?? error?.status);
    const responseStatus =
      Number.isInteger(status) && status >= 400 && status <= 599
        ? status
        : 500;

    return res.status(responseStatus).json({
      error: 'Avatar upload failed',
      diagnostic: {
        stage,
        code: pgCode,
        message: typeof error?.message === 'string'
          ? error.message.slice(0, 200)
          : null,
        constraint: error?.constraint || null,
      },
    });
  }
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

  r.delete('/me/account', limit({ max: 3, windowMs: 60 * 60 * 1000, key: byUser }), wrap(async (req, res) => {
    const password = v.str(req.body?.password, { name: 'Current password', min: 1, max: 72 });
    await auth.verifyPassword({
      userId: req.user.id,
      email: req.user.email,
      password,
    });
    const leaseOwner = `account-deletion-request:${randomUUID()}`;
    await tx(async t => {
      await t.query(
        'select public.start_storage_account_deletion($1,$2,$3)',
        [req.user.id, leaseOwner, 300],
      );
      const account = await t.one(
        `select lease_owner, lease_generation, lease_token
           from public.storage_account_deletion
          where user_id=$1 and state='starting'`,
        [req.user.id],
      );
      if (!account) throw new Error('Storage account deletion lease was not created');
      await prepareStorageAccountCleanup(t, req.user.id, {
        owner: account.lease_owner,
        generation: account.lease_generation,
        token: account.lease_token,
      });
    });
    clearAuthCache();
    res.status(202).json({ ok: true, state: 'cleanup' });
  }));

  return r;
}
