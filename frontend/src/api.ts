import React from 'react';
import { getSupabaseClient, isSupabaseConfigured } from './authClient';

/* ---- Last-known data per page request (stale-while-revalidate) ----
   useLoad() starts from the cached copy, so switching pages shows the previous data instantly and refreshes it quietly in
   the background (no empty-state flash). Entries are keyed by the signed-in user id, and the cache is wiped on logout / session end. */
const cache = new Map<string, unknown>();
const userId = (): string => {
  try { return JSON.parse(atob(String(localStorage.token).split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).sub || ''; }
  catch { return ''; }
};
const keyOf = (path: string) => userId() + '|' + path;
export const peek = (path: string): any => cache.get(keyOf(path));
export const clearCache = () => cache.clear();

const clearSession = async () => {
  clearCache();
  localStorage.removeItem('token');
  localStorage.removeItem('refresh');
  if (isSupabaseConfigured) {
    try {
      const { error } = await getSupabaseClient().auth.signOut({ scope: 'local' });
      if (error) console.error('[auth] Could not clear the local Supabase session', error);
    } catch (error) {
      console.error('[auth] Could not clear the local Supabase session', error);
    }
  }
};
let refreshing = null; // one refresh at a time, even if several requests get a 401 together
const refresh = () => (refreshing ??= (async () => {
  if (isSupabaseConfigured) {
    const client = getSupabaseClient();
    const { data, error } = await client.auth.getSession();
    if (error) throw error;
    if (data.session?.refresh_token === localStorage.refresh) {
      const { data: refreshed, error: refreshError } = await client.auth.refreshSession();
      if (refreshError) throw refreshError;
      if (!refreshed.session) throw new Error('Supabase did not return a refreshed session');
      localStorage.token = refreshed.session.access_token;
      localStorage.refresh = refreshed.session.refresh_token;
      return true;
    }
  }
  const res = await fetch('/api/auth/refresh', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ refresh_token: localStorage.refresh || '' }),
  });
  if (!res.ok) return false;
  const d = await res.json();
  if (!d.token || !d.refresh_token) throw new Error('The API returned an incomplete refreshed session');
  localStorage.token = d.token;
  localStorage.refresh = d.refresh_token;
  return true;
})().catch(error => {
  console.warn('[auth] Session refresh failed', error);
  return false;
}).finally(() => { refreshing = null; }));

export const api = async <T = any>(
  path: string,
  { method = 'GET', body, form }: { method?: string; body?: unknown; form?: BodyInit } = {},
  retried = false,
): Promise<T> => {
  const h: Record<string, string> = { Authorization: 'Bearer ' + (localStorage.token || '') }; if (body) h['Content-Type'] = 'application/json';
  const res = await fetch('/api' + path, { method, headers: h, body: form || (body && JSON.stringify(body)) });
  const d = await res.json().catch(() => ({}));
  if (res.status === 401 && localStorage.token && !path.startsWith('/auth/')) {
    if (!retried && localStorage.refresh && await refresh()) return api(path, { method, body, form }, true);
    await clearSession(); location.reload();
  }
  if (!res.ok) throw new Error(d.error || 'Request failed'); return d;
};
export const logout = async () => {
  try { await api('/auth/logout', { method: 'POST' }); } catch { /* already expired */ }
  await clearSession();
  location.reload();
};
/** Fill the cache in the background (called once after login) so the first visit to a page is instant too. */
export const prefetch = (...paths: string[]) => paths.forEach(p => { api(p).then(d => { cache.set(keyOf(p), d); }).catch(() => { /* the page will retry when it opens */ }); });

/** Returns [data, reload, error]. data is null only until the first answer; error is set when the very first load fails. */
export const useLoad = (path: string, deps: unknown[] = []) => {
  const [d, setD] = React.useState<any>(() => peek(path) ?? null); // cached copy first, null only on the very first visit
  const [error, setError] = React.useState('');
  const current = React.useRef(path); current.current = path;
  const shown = React.useRef(d !== null); shown.current = d !== null;
  const load = () => api(path)
    .then(r => { cache.set(keyOf(path), r); if (current.current === path) { setD(r); setError(''); } })
    .catch(e => {
      console.error('[useLoad]', path, e);
      if (current.current !== path || shown.current) return; // a failed background refresh keeps what is already on screen
      setD([]); setError(e?.message || 'Request failed');
    });
  React.useEffect(() => { const c = peek(path); if (c !== undefined) setD(c); load(); }, [path, ...deps]);
  return [d, load, error] as const;
};