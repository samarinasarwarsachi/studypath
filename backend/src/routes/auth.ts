import { createHash } from 'node:crypto';
import { Router } from 'express';
import { one, query } from '../db.js';
import { wrap, bad, HttpError } from '../middleware/errors.js';
import { limit, byIpAndEmail } from '../middleware/limits.js';
import * as v from '../middleware/validate.js';
import type { AppDependencies } from '../types/app.js';
import { config } from '../config.js';

const RESEND_COOLDOWN_SECONDS = 60;
const OTP_FAILED_ATTEMPT_LIMIT = 3;

const maskedEmailHash = (email: string) =>
  createHash('sha256').update(email.trim().toLowerCase()).digest('hex').slice(0, 12);

const securityLog = (event: string, email: string, extra: Record<string, unknown> = {}) =>
  console.log(`[security] ${event} email_hash=${maskedEmailHash(email)} ${Object.entries(extra).map(([key, value]) => `${key}=${value}`).join(' ')}`.trim());

const attemptHash = (email: string, flow: 'signup' | 'recovery') =>
  createHash('sha256').update(flow === 'recovery' ? `reset:${email}` : email).digest('hex');

const lockedMessage = (flow: 'signup' | 'recovery') =>
  flow === 'recovery'
    ? 'Too many wrong recovery codes. Try again in 5 minutes.'
    : 'Too many incorrect codes. Try again in 5 minutes.';

const getAttemptState = (emailHash: string) =>
  one(
    `select failed_attempts,
            extract(epoch from greatest(locked_until - now(), interval '0 seconds'))::int as lock_seconds,
            locked_until,
            extract(epoch from greatest(resend_available_at - now(), interval '0 seconds'))::int as resend_seconds
       from auth_verification_attempts
      where email_hash = $1`,
    [emailHash],
  );

const reserveResend = (emailHash: string) =>
  one(
    `insert into auth_verification_attempts(email_hash, resend_available_at)
     values ($1, now() + interval '60 seconds')
     on conflict (email_hash) do update
       set resend_available_at = now() + interval '60 seconds'
     where auth_verification_attempts.resend_available_at is null
        or auth_verification_attempts.resend_available_at <= now()
     returning resend_available_at`,
    [emailHash],
  );

const releaseResend = (emailHash: string) =>
  query('update auth_verification_attempts set resend_available_at = now() where email_hash = $1', [emailHash]);

const recordIncorrectAttempt = (emailHash: string) =>
  one(
    `insert into auth_verification_attempts(email_hash, failed_attempts, window_started_at)
     values ($1, 1, now())
     on conflict (email_hash) do update
       set failed_attempts = case
             when auth_verification_attempts.window_started_at <= now() - interval '15 minutes'
               or coalesce(auth_verification_attempts.locked_until <= now(), false) then 1
             else auth_verification_attempts.failed_attempts + 1
           end,
           window_started_at = case
             when auth_verification_attempts.window_started_at <= now() - interval '15 minutes'
               or coalesce(auth_verification_attempts.locked_until <= now(), false) then now()
             else auth_verification_attempts.window_started_at
           end,
           locked_until = case
             when auth_verification_attempts.locked_until > now() then auth_verification_attempts.locked_until
             when auth_verification_attempts.window_started_at <= now() - interval '15 minutes'
               or coalesce(auth_verification_attempts.locked_until <= now(), false) then null
             when auth_verification_attempts.failed_attempts + 1 >= ${OTP_FAILED_ATTEMPT_LIMIT}
               then now() + interval '5 minutes'
             else null
           end
     returning failed_attempts,
               extract(epoch from greatest(locked_until - now(), interval '0 seconds'))::int as lock_seconds,
               locked_until`,
    [emailHash],
  );

/** Public auth endpoints. Supabase Auth owns passwords, e-mail codes, sessions and resets. */
export default function authRoutes({ auth }: Pick<AppDependencies, 'auth'>) {
  const r = Router();

  // UC-01 step 1-3: create the account; Supabase e-mails a numeric code.
  r.post('/auth/register', limit({ max: 20 }), wrap(async (req, res) => {
    const fullName = v.str(req.body.full_name ?? req.body.name ?? req.body.username, { name: 'Full name', min: 1, max: 80 });
    const name = req.body.username === undefined ? undefined : v.username(req.body.username);
    const mail = v.email(req.body.email);
    const pass = v.password(req.body.password);

    if (name && await one('select 1 from users where username = $1', [name])) bad('Username already taken', 409);

    const { userId, existing } = await auth.signUp({ email: mail, password: pass, fullName, username: name });
    try {
      await auth.startSignupCooldown({ email: mail });
    } catch (err) {
      securityLog('signup_resend_cooldown_failed', mail, {
        reason: err?.status || err?.name || 'cooldown_storage_error',
      });
    }
    const response = {
      ok: true,
      message: 'If this e-mail can be used, check your inbox for the next steps.',
      otp_expires_in_seconds: config.supabase.otpExpirySeconds || null,
    };
    if (existing) {
      securityLog('existing_signup_attempt', mail);
      let noticeSlot: boolean | undefined;
      try {
        noticeSlot = await auth.claimExistingSignupNotification({ email: mail });
      } catch (err) {
        securityLog('existing_signup_notification_limit_failed', mail, {
          reason: err?.status || err?.name || 'rate_limit_check_failed',
        });
      }

      if (noticeSlot === false) {
        securityLog('existing_signup_notification_rate_limited', mail);
      } else if (noticeSlot) {
        void auth.notifyExistingSignupAttempt({ email: mail })
          .then(() => securityLog('existing_signup_notification_accepted', mail))
          .catch(err => securityLog('existing_signup_notification_failed', mail, {
            reason: err?.status || err?.name || 'delivery_error',
          }));
      }
      return res.status(201).json(response);
    }
    securityLog('signup_created', mail);

    // The DB trigger creates users/user_profiles automatically and gives the new user a unique suffix
    // (name_ab12cd34). Replace it with the username the student actually chose.
    if (userId && name) {
      try {
        await query('update users set username = $2 where id = $1', [userId, name]);
      } catch (err) {
        try {
          await query('select public.complete_empty_storage_account_deletion($1)', [userId]);
          await auth.deleteUser(userId);
        } catch (error) {
          console.error('[auth] signup rollback cleanup failed:', error instanceof Error ? error.name : 'unknown');
        }
        if (err.code === '23505') bad('Username already taken', 409);
        throw err;
      }
    }
    res.status(201).json(response);
  }));

  r.post('/auth/verify', limit({ max: 60, windowMs: 15 * 60 * 1000 }), wrap(async (req, res) => {
    const email = v.email(req.body.email);
    const code = v.code(req.body.code);
    const emailHash = attemptHash(email, 'signup');
    const attempt = await getAttemptState(emailHash);
    if (attempt?.lock_seconds > 0) {
      throw new HttpError(429, lockedMessage('signup'), 'VERIFICATION_LOCKED', {
        locked_until: attempt.locked_until,
        lock_seconds: attempt.lock_seconds,
        failed_attempts: attempt.failed_attempts,
      });
    }

    try {
      await auth.verifySignup({ email, code });
      await query('delete from auth_verification_attempts where email_hash = $1', [emailHash]);
      res.json({ ok: true });
    } catch (err) {
      if (err.status !== 400) throw err;
      const result = await recordIncorrectAttempt(emailHash);
      if (result?.lock_seconds > 0) {
        throw new HttpError(429, lockedMessage('signup'), 'VERIFICATION_LOCKED', {
          locked_until: result.locked_until,
          lock_seconds: result.lock_seconds,
          failed_attempts: result.failed_attempts,
        });
      }
      throw new HttpError(400, 'Invalid or expired code', 'INVALID_OTP', {
        failed_attempts: result?.failed_attempts || 1,
        attempts_remaining: Math.max(0, OTP_FAILED_ATTEMPT_LIMIT - (result?.failed_attempts || 1)),
      });
    }
  }));

  r.post('/auth/resend', limit({ max: 3, key: byIpAndEmail }), wrap(async (req, res) => {
    const email = v.email(req.body.email);
    const flow = req.body.flow === 'recovery' ? 'recovery' : 'signup';
    const emailHash = attemptHash(email, flow);
    const reserved = await reserveResend(emailHash);
    if (!reserved) {
      const state = await getAttemptState(emailHash);
      throw new HttpError(429, 'Please wait before requesting another code', 'RESEND_COOLDOWN', {
        resend_seconds: state?.resend_seconds || RESEND_COOLDOWN_SECONDS,
      });
    }

    try {
      if (flow === 'recovery') await auth.forgotPassword({ email });
      else await auth.resend({ email });
    } catch (err) {
      await releaseResend(emailHash);
      throw err;
    }
    res.json({
      ok: true,
      resend_seconds: RESEND_COOLDOWN_SECONDS,
      otp_expires_in_seconds: config.supabase.otpExpirySeconds || null,
    });
  }));

  r.post('/auth/verification-status', limit({ max: 60, key: byIpAndEmail }), wrap(async (req, res) => {
    const email = v.email(req.body.email);
    const flow = req.body.flow === 'recovery' ? 'recovery' : 'signup';
    const state = await getAttemptState(attemptHash(email, flow));
    res.json({
      ok: true,
      failed_attempts: state?.failed_attempts || 0,
      lock_seconds: state?.lock_seconds || 0,
      resend_seconds: state?.resend_seconds || 0,
      locked_until: state?.locked_until || null,
      otp_expires_in_seconds: config.supabase.otpExpirySeconds || null,
    });
  }));

  r.post('/auth/login', limit({ max: 10, windowMs: 15 * 60 * 1000, key: byIpAndEmail }), wrap(async (req, res) => {
    const mail = v.email(req.body.email);
    if (typeof req.body.password !== 'string' || !req.body.password) {
      securityLog('login_failed', mail, { reason: 'missing_password' });
      bad('Invalid credentials', 401);
    }
    let s;
    try {
      s = await auth.login({ email: mail, password: req.body.password });
    } catch (err) {
      securityLog('login_failed', mail, { status: err.status || 401 });
      throw err;
    }
    const u = await one(
      `select is_verified, status = 'suspended' or exists (
         select 1 from user_sanctions
          where user_id = $1 and type = 'suspend'
            and starts_at <= now() and (ends_at is null or ends_at > now())
       ) as suspended
       from users where id = $1`,
      [s.userId],
    );
    if (!u?.is_verified) bad('Please verify your e-mail first', 403);
    if (u?.suspended) bad('Your account is suspended', 403);
    securityLog('login_succeeded', mail);
    res.json({ token: s.token, refresh_token: s.refresh_token, expires_at: s.expires_at });
  }));

  r.post('/auth/refresh', limit({ max: 120, windowMs: 15 * 60 * 1000 }), wrap(async (req, res) => {
    const t = v.str(req.body.refresh_token, { name: 'refresh_token', min: 1, max: 500 });
    res.json(await auth.refresh({ refreshToken: t }));
  }));

  r.post('/auth/forgot', limit({ max: 5, key: byIpAndEmail }), wrap(async (req, res) => {
    const email = v.email(req.body.email);
    const emailHash = attemptHash(email, 'recovery');
    const reserved = await reserveResend(emailHash);
    if (!reserved) throw new HttpError(429, 'Please wait before requesting another code', 'RESEND_COOLDOWN');
    try {
      await auth.forgotPassword({ email });
    } catch (err) {
      await releaseResend(emailHash);
      throw err;
    }
    res.json({ ok: true, resend_seconds: 60 });
  }));

  r.post('/auth/reset', limit({ max: 10, windowMs: 15 * 60 * 1000, key: byIpAndEmail }), wrap(async (req, res) => {
    const email = v.email(req.body.email);
    const code = v.code(req.body.code);
    const emailHash = attemptHash(email, 'recovery');
    const attempt = await getAttemptState(emailHash);
    if (attempt?.lock_seconds > 0) {
      securityLog('reset_locked', email);
      throw new HttpError(429, lockedMessage('recovery'), 'VERIFICATION_LOCKED', {
        locked_until: attempt.locked_until,
        lock_seconds: attempt.lock_seconds,
        failed_attempts: attempt.failed_attempts,
      });
    }

    try {
      await auth.resetPassword({ email, code, password: v.password(req.body.password) });
      await query('delete from auth_verification_attempts where email_hash = $1', [emailHash]);
      securityLog('reset_succeeded', email);
      res.json({ ok: true });
    } catch (err) {
      if (err.status !== 400) throw err;
      const result = await recordIncorrectAttempt(emailHash);
      if (result?.lock_seconds > 0) {
        securityLog('reset_locked', email, { reason: 'wrong_code_limit' });
        throw new HttpError(429, lockedMessage('recovery'), 'VERIFICATION_LOCKED', {
          locked_until: result.locked_until,
          lock_seconds: result.lock_seconds,
          failed_attempts: result.failed_attempts,
        });
      }
      securityLog('reset_failed', email, { reason: 'wrong_code' });
      throw new HttpError(400, 'Invalid or expired code', 'INVALID_OTP', {
        failed_attempts: result?.failed_attempts || 1,
        attempts_remaining: Math.max(0, OTP_FAILED_ATTEMPT_LIMIT - (result?.failed_attempts || 1)),
      });
    }
  }));

  return r;
}
