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

export const authService = {
  /** Returns { userId, existing }. `existing` = the e-mail is already registered (Supabase hides this on purpose). */
  async signUp({ email, password, username }) {
    const { data, error } = await anonClient().auth.signUp({ email, password, options: { data: { username } } });
    if (error) {
      if (isRateLimited(error)) throwRate();
      if (/already registered|already been registered/i.test(error.message)) return { userId: null, existing: true };
      if (/password/i.test(error.message)) throw new HttpError(400, error.message);
      throw new HttpError(400, 'Could not create the account');
    }
    // With e-mail confirmation on, an already-registered address returns a user with no identities.
    const existing = !data.user || (Array.isArray(data.user.identities) && data.user.identities.length === 0);
    return { userId: existing ? null : data.user.id, existing };
  },

  async verifySignup({ email, code }) {
    const client = anonClient();
    let { error } = await client.auth.verifyOtp({ email, token: code, type: 'signup' });
    if (error) ({ error } = await anonClient().auth.verifyOtp({ email, token: code, type: 'email' }));
    if (error) throw new HttpError(400, 'Invalid or expired code');
  },

  async resend({ email }) {
    const { error } = await anonClient().auth.resend({ type: 'signup', email });
    if (error && isRateLimited(error)) throwRate();
    // Any other error is swallowed on purpose: do not reveal whether the e-mail exists.
  },

  async login({ email, password }) {
    const { data, error } = await anonClient().auth.signInWithPassword({ email, password });
    if (error) {
      if (isNotConfirmed(error)) throw new HttpError(403, 'Please verify your e-mail first');
      if (isRateLimited(error)) throw new HttpError(429, 'Too many attempts, please wait and try again');
      throw new HttpError(401, 'Invalid credentials');
    }
    return { token: data.session.access_token, refresh_token: data.session.refresh_token, expires_at: data.session.expires_at, userId: data.user.id };
  },

  async refresh({ refreshToken }) {
    const { data, error } = await anonClient().auth.refreshSession({ refresh_token: refreshToken });
    if (error || !data.session) throw new HttpError(401, 'Session expired, please sign in again');
    return { token: data.session.access_token, refresh_token: data.session.refresh_token, expires_at: data.session.expires_at };
  },

  async logout({ token }) {
    try { await adminClient().auth.admin.signOut(token, 'global'); } catch { /* token already invalid: fine */ }
  },

  /** Returns { id } for a valid access token, otherwise null. */
  async verifyToken(token) {
    const { data, error } = await adminClient().auth.getUser(token);
    if (error || !data?.user) return null;
    return { id: data.user.id };
  },

  async forgotPassword({ email }) {
    const { error } = await anonClient().auth.resetPasswordForEmail(email);
    if (error && isRateLimited(error)) throwRate();
  },

  /** Verifies the recovery code, then sets the new password with the admin API. */
  async resetPassword({ email, code, password }) {
    const { data, error } = await anonClient().auth.verifyOtp({ email, token: code, type: 'recovery' });
    if (error || !data?.user) throw new HttpError(400, 'Invalid or expired code');
    const { error: e2 } = await adminClient().auth.admin.updateUserById(data.user.id, { password });
    if (e2) throw new HttpError(400, e2.message || 'Could not set the new password');
  },

  async setPassword({ userId, password }) {
    const { error } = await adminClient().auth.admin.updateUserById(userId, { password });
    if (error) throw new HttpError(400, error.message || 'Could not change the password');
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
    const { error } = await anonClient().auth.verifyOtp({ email, token: code, type: 'email_change' });
    if (error) throw new HttpError(400, 'Invalid or expired code');
  },

  async deleteUser(userId) {
    try { await adminClient().auth.admin.deleteUser(userId); } catch { /* best effort cleanup */ }
  },
};
