import { createHash } from 'node:crypto';
import { adminClient, anonClient } from './supabase.js';
import { one } from '../db.js';
import { config } from '../config.js';
import { HttpError } from '../middleware/errors.js';
import { existingSignupAttemptEmail } from './auth-email-templates.js';
import { createBrevoMailer } from './email.js';

/**
 * Auth service backed by Supabase Auth (passwords, e-mail codes, sessions and resets are handled by Supabase;
 * this app never stores a password or password hash).
 * The same interface is faked in tests (see tests/helpers/fakes.js).
 */
const isNotConfirmed = e => /not confirmed/i.test(e?.message || '') || e?.code === 'email_not_confirmed';
const isRateLimited = e => e?.status === 429 || /rate limit|too many/i.test(e?.message || '');
const throwRate = () => { throw new HttpError(429, 'Too many e-mails requested. Please wait a few minutes and try again.'); };
const providerUnavailable = () => new HttpError(503, 'Authentication service is temporarily unavailable');
const logProviderFailure = (operation: string, error: unknown) => {
  let type = 'Error';
  let status: number | 'unknown' = 'unknown';
  if (typeof error === 'object' && error !== null) {
    const metadata = error as { name?: unknown; status?: unknown };
    if (typeof metadata.name === 'string' && /^[A-Za-z0-9_.-]{1,50}$/.test(metadata.name)) {
      type = metadata.name;
    }
    if (typeof metadata.status === 'number') status = metadata.status;
  }
  console.error(`[auth] Supabase ${operation} failed type=${type} status=${status}`);
};
const sendBrevoEmail = createBrevoMailer({
  apiKey: config.email.brevoApiKey,
  fromAddress: config.email.fromAddress,
  fromName: config.email.fromName,
});

export const authService = {
  /** Returns { userId, existing }. `existing` = the e-mail is already registered (Supabase hides this on purpose). */
  async signUp({ email, password, fullName, username }) {
    let result;
    try {
      result = await anonClient().auth.signUp({ email, password, options: { data: { full_name: fullName, username } } });
    } catch (error) {
      logProviderFailure('sign-up', error);
      throw providerUnavailable();
    }
    const { data, error } = result;
    if (error) {
      logProviderFailure('sign-up', error);
      if (isRateLimited(error)) throwRate();
      if (/already registered|already been registered/i.test(error.message)) return { userId: null, existing: true };
      if (/password/i.test(error.message)) throw new HttpError(400, 'Password does not meet the authentication provider requirements');
      throw providerUnavailable();
    }
    // With e-mail confirmation on, an already-registered address returns a user with no identities.
    if (!data?.user) throw providerUnavailable();
    const existing = Array.isArray(data.user.identities) && data.user.identities.length === 0;
    return { userId: existing ? null : data.user.id, existing };
  },

  async startSignupCooldown({ email }) {
    const emailHash = createHash('sha256').update(email).digest('hex');
    await one(
      `insert into auth_verification_attempts(email_hash, resend_available_at)
       values ($1, now() + interval '60 seconds')
       on conflict (email_hash) do update
         set resend_available_at = now() + interval '60 seconds'
       where auth_verification_attempts.resend_available_at is null
          or auth_verification_attempts.resend_available_at <= now()
       returning email_hash`,
      [emailHash],
    );
  },

  async verifySignup({ email, code }) {
    let result;
    try {
      result = await anonClient().auth.verifyOtp({ email, token: code, type: 'signup' });
    } catch {
      throw providerUnavailable();
    }
    const { error } = result;
    if (error) throw new HttpError(400, 'Invalid or expired code');
  },

  async resend({ email }) {
    try {
      const { error } = await anonClient().auth.resend({ type: 'signup', email });
      if (error) {
        logProviderFailure('signup-email-resend', error);
        if (isRateLimited(error)) throwRate();
        throw providerUnavailable();
      }
    } catch (err) {
      if (err instanceof HttpError) throw err;
      logProviderFailure('signup-email-resend', err);
      throw providerUnavailable();
    }
  },

  async login({ email, password }) {
    let result;
    try {
      result = await anonClient().auth.signInWithPassword({ email, password });
    } catch {
      throw providerUnavailable();
    }
    const { data, error } = result;
    if (error) {
      if (isNotConfirmed(error)) throw new HttpError(403, 'Please verify your e-mail first');
      if (isRateLimited(error)) throw new HttpError(429, 'Too many attempts, please wait and try again');
      throw new HttpError(401, 'Invalid credentials');
    }
    if (!data?.session || !data.user) throw providerUnavailable();
    return { token: data.session.access_token, refresh_token: data.session.refresh_token, expires_at: data.session.expires_at, userId: data.user.id };
  },

  async refresh({ refreshToken }) {
    let result;
    try {
      result = await anonClient().auth.refreshSession({ refresh_token: refreshToken });
    } catch {
      throw providerUnavailable();
    }
    const { data, error } = result;
    if (error || !data.session) throw new HttpError(401, 'Session expired, please sign in again');
    return { token: data.session.access_token, refresh_token: data.session.refresh_token, expires_at: data.session.expires_at };
  },

  async logout({ token }) {
    try { await adminClient().auth.admin.signOut(token, 'global'); } catch { /* token already invalid: fine */ }
  },

  /** Returns { id } for a valid access token, otherwise null. */
  async verifyToken(token) {
    try {
      const { data, error } = await adminClient().auth.getUser(token);
      if (error || !data?.user) return null;
      return { id: data.user.id };
    } catch {
      return null;
    }
  },

  async forgotPassword({ email }) {
    try {
      const options = config.email.appUrl
        ? { redirectTo: `${config.email.appUrl}/?flow=recovery` }
        : undefined;
      const { error } = await anonClient().auth.resetPasswordForEmail(email, options);
      if (error) {
        logProviderFailure('password-recovery-email', error);
        if (isRateLimited(error)) throwRate();
        throw providerUnavailable();
      }
    } catch (err) {
      if (err instanceof HttpError) throw err;
      logProviderFailure('password-recovery-email', err);
      throw providerUnavailable();
    }
  },

  async notifyExistingSignupAttempt({ email }) {
    const appUrl = config.email.appUrl;
    if (!appUrl) throw new HttpError(503, 'Transactional email is not configured');
    await sendBrevoEmail(email, existingSignupAttemptEmail(appUrl));
  },

  async claimExistingSignupNotification({ email }) {
    const emailHash = createHash('sha256').update(`existing-signup-notice:${email}`).digest('hex');
    const slot = await one(
      `insert into auth_signup_notification_limits(email_hash, sent_count, window_started_at)
       values ($1, 1, now())
       on conflict (email_hash) do update
         set sent_count = case
               when auth_signup_notification_limits.window_started_at <= now() - interval '24 hours' then 1
               else auth_signup_notification_limits.sent_count + 1
             end,
             window_started_at = case
               when auth_signup_notification_limits.window_started_at <= now() - interval '24 hours' then now()
               else auth_signup_notification_limits.window_started_at
             end
       where auth_signup_notification_limits.window_started_at <= now() - interval '24 hours'
          or auth_signup_notification_limits.sent_count < 3
       returning email_hash`,
      [emailHash],
    );
    return !!slot;
  },

  /** Verifies the recovery code, then sets the new password with the admin API. */
  async resetPassword({ email, code, password }) {
    let result;
    try {
      result = await anonClient().auth.verifyOtp({ email, token: code, type: 'recovery' });
    } catch {
      throw providerUnavailable();
    }
    const { data, error } = result;
    if (error || !data?.user) throw new HttpError(400, 'Invalid or expired code');
    try {
      const { error: e2 } = await adminClient().auth.admin.updateUserById(data.user.id, { password });
      if (e2) throw new HttpError(400, 'Could not set the new password');
    } catch (err) {
      if (err instanceof HttpError) throw err;
      throw providerUnavailable();
    }
  },

  async setPassword({ userId, email, currentPassword, password }) {
    let verification;
    try {
      verification = await anonClient().auth.signInWithPassword({ email, password: currentPassword });
    } catch {
      throw providerUnavailable();
    }
    if (verification.error || !verification.data?.user || verification.data.user.id !== userId) {
      throw new HttpError(400, 'Current password is incorrect');
    }
    try {
      const { error } = await adminClient().auth.admin.updateUserById(userId, { password });
      if (error) throw new HttpError(400, 'Could not change the password');
      const accessToken = verification.data.session?.access_token;
      if (accessToken) {
        try {
          await adminClient().auth.admin.signOut(accessToken, 'global');
        } catch {
          // The password is already changed; a session revocation failure must not report failure.
        }
      }
    } catch (err) {
      if (err instanceof HttpError) throw err;
      throw providerUnavailable();
    }
  },

  async verifyPassword({ userId, email, password }) {
    let result;
    try {
      result = await anonClient().auth.signInWithPassword({ email, password });
    } catch {
      throw providerUnavailable();
    }
    if (result.error || !result.data?.user || result.data.user.id !== userId) {
      throw new HttpError(401, 'Current password is incorrect');
    }
  },

  /** Asks Supabase to e-mail a confirmation code to the NEW address (PUT /auth/v1/user with the user's own token). */
  async requestEmailChange({ token, email }) {
    const res = await fetch(`${config.supabase.url}/auth/v1/user`, {
      method: 'PUT',
      headers: { apikey: config.supabase.anonKey, Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email }),
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      if (res.status === 429) throwRate();
      throw new HttpError(400, /already|registered/i.test(body.msg || body.message || '') ? 'That e-mail cannot be used' : 'Could not start the e-mail change');
    }
  },

  async confirmEmailChange({ email, code }) {
    let result;
    try {
      result = await anonClient().auth.verifyOtp({ email, token: code, type: 'email_change' });
    } catch {
      throw providerUnavailable();
    }
    const { error } = result;
    if (error) throw new HttpError(400, 'Invalid or expired code');
  },

  async deleteUser(userId) {
    try {
      const { error } = await adminClient().auth.admin.deleteUser(userId);
      if (error) throw error;
    } catch (error) {
      logProviderFailure('delete-user', error);
      throw providerUnavailable();
    }
  },
};
