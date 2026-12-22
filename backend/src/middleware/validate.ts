import { bad } from './errors.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export const isUuid = v => typeof v === 'string' && UUID_RE.test(v);

export function uuid(v, name = 'id') {
  if (!isUuid(v)) bad(`Invalid ${name}`);
  return v.toLowerCase();
}
export function id(v, name = 'id') {
  const n = Number(v);
  if (!Number.isSafeInteger(n) || n <= 0) bad(`Invalid ${name}`);
  return n;
}
/** Trimmed string within [min,max]. Returns '' for undefined when min is 0. */
export function str(v, { name = 'value', min = 0, max = 1000, optional = false } = {}) {
  if (v === undefined || v === null) {
    if (optional || min === 0) return optional ? undefined : '';
    bad(`${name} is required`);
  }
  if (typeof v !== 'string') bad(`${name} must be text`);
  // PostgreSQL text cannot contain NUL; lone UTF-16 surrogates can also fail
  // when serialized for a database parameter. Normalize both at input.
  const s = v
    .replace(/\0/g, '')
    .replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]|[\uD800-\uDBFF]|[\uDC00-\uDFFF]/g, match =>
      match.length === 2 ? match : '\uFFFD')
    .trim();
  if (s.length < min) bad(min === 1 ? `${name} is required` : `${name} must be at least ${min} characters`);
  if (s.length > max) bad(`${name} must be at most ${max} characters`);
  return s;
}
export function email(v, name = 'E-mail') {
  const s = str(v, { name, min: 1, max: 254 }).toLowerCase();
  if (!EMAIL_RE.test(s)) bad(`${name} is not valid`);
  return s;
}
export function username(v) {
  const s = str(v, { name: 'Username', min: 3, max: 30 });
  if (!/^[A-Za-z0-9_.-]+$/.test(s)) bad('Username may contain letters, digits, dot, dash and underscore only');
  return s;
}
/** Password policy: >= 8 characters with mixed case, a digit, and a special character. */
export function password(v) {
  if (typeof v !== 'string') bad('Password is required');
  if (
    v.length < 8
    || !/[A-Z]/.test(v)
    || !/[a-z]/.test(v)
    || !/\d/.test(v)
    || !/[^A-Za-z0-9\s]/.test(v)
    || Buffer.byteLength(v) > 72
  ) {
    bad('Password must be 8-72 characters and contain uppercase and lowercase letters, a digit, and a special character');
  }
  return v;
}
export function oneOf(v, allowed, name = 'value') {
  if (!allowed.includes(v)) bad(`${name} must be one of: ${allowed.join(', ')}`);
  return v;
}
export const wordCount = s => (s.trim() ? s.trim().split(/\s+/).length : 0);
export function code(v) {
  const s = String(v ?? '').trim();
  if (!/^\d{6}$/.test(s)) bad('Enter the 6-digit code from your e-mail');
  return s;
}
/** Escape LIKE wildcards so user input cannot turn into a pattern. */
export const likeEscape = s => s.replace(/[\\%_]/g, c => '\\' + c);
export const like = s => `%${likeEscape(s)}%`;
export const limitParam = (v, def = 50, max = 100) => {
  const n = Number.parseInt(v, 10);
  return Number.isFinite(n) && n > 0 ? Math.min(n, max) : def;
};
export const slugify = s =>
  s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'course';
