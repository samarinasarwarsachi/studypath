import crypto from 'node:crypto';
import { HttpError } from '../../src/middleware/errors.js';

/** In-memory stand-ins for Supabase Auth + Storage. They write to the real auth.users table of the test
 *  database, so the production trigger (public.handle_new_auth_user) is exercised by the tests. */
export function makeFakes(pool) {
  const passwords = new Map(), tokens = new Map(), pendingEmail = new Map();
  const q = (t, p) => pool.query(t, p);
  const issue = userId => { const t = `tok_${crypto.randomUUID()}`; tokens.set(t, userId); return t; };

  const auth = {
    CODE: '123456',
    async signUp({ email, password, username }) {
      if ((await q('select 1 from auth.users where email=$1', [email])).rowCount) return { userId: null, existing: true };
      const { rows: [u] } = await q('insert into auth.users(email, raw_user_meta_data) values ($1,$2) returning id', [email, JSON.stringify({ username })]);
      passwords.set(email, password);
      return { userId: u.id, existing: false };
    },
    async verifySignup({ email, code }) {
      if (code !== this.CODE) throw new HttpError(400, 'Invalid or expired code');
      await q('update auth.users set email_confirmed_at = now() where email=$1', [email]);
    },
    async resend() {},
    async login({ email, password }) {
      const { rows: [u] } = await q('select id, email_confirmed_at from auth.users where email=$1', [email]);
      if (!u || passwords.get(email) !== password) throw new HttpError(401, 'Invalid credentials');
      if (!u.email_confirmed_at) throw new HttpError(403, 'Please verify your e-mail first');
      return { token: issue(u.id), refresh_token: `ref_${u.id}`, expires_at: 0, userId: u.id };
    },
    async refresh({ refreshToken }) { const id = refreshToken.replace('ref_', ''); return { token: issue(id), refresh_token: refreshToken, expires_at: 0 }; },
    async logout({ token }) { tokens.delete(token); },
    async verifyToken(token) { const id = tokens.get(token); return id ? { id } : null; },
    async forgotPassword() {},
    async resetPassword({ email, code, password }) { if (code !== this.CODE) throw new HttpError(400, 'Invalid or expired code'); passwords.set(email, password); },
    async setPassword({ userId, password }) { const { rows: [u] } = await q('select email from auth.users where id=$1', [userId]); passwords.set(u.email, password); },
    async requestEmailChange({ token, email }) { pendingEmail.set(email, tokens.get(token)); },
    async confirmEmailChange({ email, code }) {
      if (code !== this.CODE || !pendingEmail.has(email)) throw new HttpError(400, 'Invalid or expired code');
      const { rows: [old] } = await q('select email from auth.users where id=$1', [pendingEmail.get(email)]);
      await q('update auth.users set email=$2 where id=$1', [pendingEmail.get(email), email]);
      passwords.set(email, passwords.get(old.email)); // the password follows the user, like in Supabase
    },
    async deleteUser(id) { await q('delete from auth.users where id=$1', [id]); },
  };

  const objects = new Map();
  const storage = {
    objects,
    async ensureBucket() {},
    async upload(key, buf) { objects.set(key, buf); },
    async signedUrl(key) { return objects.has(key) ? `https://storage.test/${key}?token=x` : null; },
    async signedUrls(keys) { return new Map(keys.filter(k => objects.has(k)).map(k => [k, `https://storage.test/${k}?token=x`])); },
    async remove(keys) { keys.forEach(k => objects.delete(k)); },
  };
  return { auth, storage };
}
