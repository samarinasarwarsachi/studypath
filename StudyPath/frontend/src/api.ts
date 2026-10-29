import React from 'react';
import { getSupabaseClient, isSupabaseConfigured } from './authClient';

const clearSession = async () => {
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
export const useLoad = (path: string, deps: unknown[] = []) => { const [d, setD] = React.useState<any>(null); const load = () => api(path).then(setD).catch(() => setD([])); React.useEffect(() => { load(); }, [path, ...deps]); return [d, load] as const; };
