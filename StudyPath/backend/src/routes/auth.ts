import { Router } from 'express';
import { one, query } from '../db.js';
import { wrap, bad } from '../middleware/errors.js';
import { limit, byIpAndEmail } from '../middleware/limits.js';
import * as v from '../middleware/validate.js';
import type { AppDependencies } from '../types/app.js';

/** Public auth endpoints. Supabase Auth owns passwords, e-mail codes, sessions and resets. */
export default function authRoutes({ auth }: Pick<AppDependencies, 'auth'>) {
  const r = Router();

  // UC-01 step 1-3: create the account; Supabase e-mails a numeric code.
  r.post('/auth/register', limit({ max: 20 }), wrap(async (req, res) => {
    const name = v.username(req.body.username);
    const mail = v.email(req.body.email);
    const pass = v.password(req.body.password);

    if (await one('select 1 from users where username = $1', [name])) bad('Username already taken', 409);

    const { userId } = await auth.signUp({ email: mail, password: pass, username: name });
    // The DB trigger creates users/user_profiles automatically and gives the new user a unique suffix
    // (name_ab12cd34). Replace it with the username the student actually chose.
    if (userId) {
      try {
        await query('update users set username = $2 where id = $1', [userId, name]);
      } catch (err) {
        await auth.deleteUser(userId);
        if (err.code === '23505') bad('Username already taken', 409);
        throw err;
      }
    }
    // Same answer whether or not the e-mail already existed: do not reveal account details (UC-01 alt. B).
    res.status(201).json({ ok: true, message: 'If the details are valid, a verification code has been e-mailed.' });
  }));

  r.post('/auth/verify', limit({ max: 15, windowMs: 15 * 60 * 1000, key: byIpAndEmail }), wrap(async (req, res) => {
    await auth.verifySignup({ email: v.email(req.body.email), code: v.code(req.body.code) });
    res.json({ ok: true });
  }));

  r.post('/auth/resend', limit({ max: 3, key: byIpAndEmail }), wrap(async (req, res) => {
    await auth.resend({ email: v.email(req.body.email) });
    res.json({ ok: true });
  }));

  r.post('/auth/login', limit({ max: 30, windowMs: 15 * 60 * 1000, key: byIpAndEmail }), wrap(async (req, res) => {
    const mail = v.email(req.body.email);
    if (typeof req.body.password !== 'string' || !req.body.password) bad('Invalid credentials', 401);
    const s = await auth.login({ email: mail, password: req.body.password });
    const u = await one(
      `select status = 'suspended' or exists (
         select 1 from user_sanctions
          where user_id = $1 and type = 'suspend'
            and starts_at <= now() and (ends_at is null or ends_at > now())
       ) as suspended
       from users where id = $1`,
      [s.userId],
    );
    if (u?.suspended) bad('Your account is suspended', 403);
    res.json({ token: s.token, refresh_token: s.refresh_token, expires_at: s.expires_at });
  }));

  r.post('/auth/refresh', limit({ max: 120, windowMs: 15 * 60 * 1000 }), wrap(async (req, res) => {
    const t = v.str(req.body.refresh_token, { name: 'refresh_token', min: 1, max: 500 });
    res.json(await auth.refresh({ refreshToken: t }));
  }));

  r.post('/auth/forgot', limit({ max: 5, key: byIpAndEmail }), wrap(async (req, res) => {
    await auth.forgotPassword({ email: v.email(req.body.email) });
    res.json({ ok: true });
  }));

  r.post('/auth/reset', limit({ max: 10, windowMs: 15 * 60 * 1000, key: byIpAndEmail }), wrap(async (req, res) => {
    await auth.resetPassword({ email: v.email(req.body.email), code: v.code(req.body.code), password: v.password(req.body.password) });
    res.json({ ok: true });
  }));

  return r;
}
