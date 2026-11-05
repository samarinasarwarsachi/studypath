import { adminClient, anonClient } from './supabase.js';
import { config } from '../config.js';
import { HttpError } from '../middleware/errors.js';

/**
 * Auth service backed by Supabase Auth (passwords, e-mail codes, sessions and resets are handled by Supabase;
 * this app never stores a password or password hash).
 * The same interface is faked in tests (see tests/helpers/fakes.js).
 */
const isNotConfirmed = e => /not confirmed/i.test(e?.message || '') || e?.code === 'email_not_confirmed';
const isRateLimited = e => e?.status === 429 || /rate limit|too many/i.test(e?.message || '');
const throwRate = () => { throw new HttpError(429, 'Too many e-mails requested. Please wait a few minutes and try again.'); };
const providerUnavailable = () => new HttpError(503, 'Authentication service is temporarily unavailable');

export const authService = {
  /** Returns { userId, existing }. `existing` = the e-mail is already registered (Supabase hides this on purpose). */
  async signUp({ email, password, fullName, username }) {
    let result;
    try {
      result = await anonClient().auth.signUp({ email, password, options: { data: { full_name: fullName, username } } });
    } catch {
      throw providerUnavailable();
    }
    const { data, error } = result;
    if (error) {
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
        if (isRateLimited(error)) throwRate();
        throw providerUnavailable();
      }
    } catch (err) {
      if (err instanceof HttpError) throw err;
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
      const { error } = await anonClient().auth.resetPasswordForEmail(email);
      if (error) {
        if (isRateLimited(error)) throwRate();
        throw providerUnavailable();
      }
    } catch (err) {
      if (err instanceof HttpError) throw err;
      throw providerUnavailable();
    }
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
    } catch (err) {
      if (err instanceof HttpError) throw err;
      throw providerUnavailable();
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
    try { await adminClient().auth.admin.deleteUser(userId); } catch { /* best effort cleanup */ }
  },
};
