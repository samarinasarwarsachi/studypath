import crypto from 'node:crypto';
import { HttpError } from '../../src/middleware/errors.js';

/** In-memory stand-ins for Supabase Auth + Storage. They write to the real auth.users table of the test
 *  database, so the production trigger (public.handle_new_auth_user) is exercised by the tests. */
export function makeFakes(pool) {
  const passwords = new Map(), tokens = new Map(), pendingEmail = new Map();
  const signupOtps = new Map(), recoveryOtps = new Map();
  const signupNoticeCounts = new Map();
  const signupNotices = [];
  const otpGenerationCounts = new Map();
  const otpRequests = [], otpVerifications = [];
  const q = (t, p) => pool.query(t, p);
  const issue = userId => { const t = `tok_${crypto.randomUUID()}`; tokens.set(t, userId); return t; };
  const recordOtp = (map, email, type) => {
    const key = `${type}:${email}`;
    const generation = otpGenerationCounts.get(key) || 0;
    otpGenerationCounts.set(key, generation + 1);
    const initialCode = type === 'signup' ? 123456 : 654321;
    const otp = {
      code: String((initialCode + generation) % 1_000_000).padStart(6, '0'),
      expiresAt: Date.now() + 2 * 60 * 1000,
    };
    map.set(email, otp);
    otpRequests.push({ email, type, code: otp.code });
  };
  const validOtp = (map, email, code) => {
    const otp = map.get(email);
    if (otp?.code !== code || otp.expiresAt <= Date.now()) return false;
    map.delete(email);
    return true;
  };

  const auth = {
    CODE: '123456',
    async signUp({ email, password, fullName, username }) {
      if ((await q('select 1 from auth.users where email=$1', [email])).rowCount) return { userId: null, existing: true };
      const { rows: [u] } = await q(
        'insert into auth.users(id, email, raw_user_meta_data) values (gen_random_uuid(),$1,$2) returning id',
        [email, JSON.stringify({ username, full_name: fullName })],
      );
      passwords.set(email, password);
      recordOtp(signupOtps, email, 'signup');
      return { userId: u.id, existing: false };
    },
    async startSignupCooldown({ email }) {
      const emailHash = crypto.createHash('sha256').update(email).digest('hex');
      await q(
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
      otpVerifications.push({ email, type: 'signup' });
      if (!validOtp(signupOtps, email, code)) throw new HttpError(400, 'Invalid or expired code');
      await q('update auth.users set email_confirmed_at = now() where email=$1', [email]);
    },
    async resend({ email }) {
      const { rowCount } = await q('select 1 from auth.users where email=$1', [email]);
      if (rowCount) recordOtp(signupOtps, email, 'signup');
    },
    async login({ email, password }) {
      const { rows: [u] } = await q('select id, email_confirmed_at from auth.users where email=$1', [email]);
      if (!u || passwords.get(email) !== password) throw new HttpError(401, 'Invalid credentials');
      if (!u.email_confirmed_at) throw new HttpError(403, 'Please verify your e-mail first');
      return { token: issue(u.id), refresh_token: `ref_${u.id}`, expires_at: 0, userId: u.id };
    },
    async refresh({ refreshToken }) {
      const id = refreshToken.startsWith('ref_') ? refreshToken.slice(4) : '';
      if (!id || !(await q('select 1 from auth.users where id=$1', [id])).rowCount) throw new HttpError(401, 'Session expired, please sign in again');
      return { token: issue(id), refresh_token: refreshToken, expires_at: 0 };
    },
    async logout({ token }) { tokens.delete(token); },
    async verifyToken(token) { const id = tokens.get(token); return id ? { id } : null; },
    async forgotPassword({ email }) {
      const { rowCount } = await q('select 1 from auth.users where email=$1', [email]);
      if (rowCount) recordOtp(recoveryOtps, email, 'recovery');
    },
    async claimExistingSignupNotification({ email }) {
      const count = signupNoticeCounts.get(email) || 0;
      if (count >= 3) return false;
      signupNoticeCounts.set(email, count + 1);
      return true;
    },
    async notifyExistingSignupAttempt({ email }) {
      signupNotices.push({ email });
    },
    async resetPassword({ email, code, password }) {
      otpVerifications.push({ email, type: 'recovery' });
      if (!validOtp(recoveryOtps, email, code)) throw new HttpError(400, 'Invalid or expired code');
      passwords.set(email, password);
    },
    expireOtp({ email, type = 'signup' }) {
      const otp = (type === 'recovery' ? recoveryOtps : signupOtps).get(email);
      if (otp) otp.expiresAt = Date.now() - 1;
    },
    async setPassword({ userId, email, currentPassword, password }) {
      if (passwords.get(email) !== currentPassword) throw new HttpError(400, 'Current password is incorrect');
      const { rows: [u] } = await q('select email from auth.users where id=$1', [userId]);
      passwords.set(u.email, password);
    },
    async verifyPassword({ userId, email, password }) {
      const { rows: [u] } = await q('select id from auth.users where email=$1', [email]);
      if (!u || u.id !== userId || passwords.get(email) !== password) {
        throw new HttpError(401, 'Current password is incorrect');
      }
    },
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
    provider: 'supabase' as const,
    objects,
    async ensureBucket() {},
    async upload(key: string, buf: Uint8Array) { objects.set(key, buf); },
    async signedUrl(key: string): Promise<string | null> { return objects.has(key) ? `https://storage.test/${key}?token=x` : null; },
    async signedUrls(keys: string[]): Promise<Map<string, string>> { return new Map(keys.filter(k => objects.has(k)).map(k => [k, `https://storage.test/${k}?token=x`])); },
    async remove(keys: string[]) { keys.forEach(k => objects.delete(k)); },
  };
  return { auth, storage, otpRequests, otpVerifications, signupNotices };
}
