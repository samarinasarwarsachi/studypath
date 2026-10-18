import React from 'react';

const clearSession = () => { localStorage.removeItem('token'); localStorage.removeItem('refresh'); };
let refreshing = null; // one refresh at a time, even if several requests get a 401 together
const refresh = () => (refreshing ??= fetch('/api/auth/refresh', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ refresh_token: localStorage.refresh || '' }),
}).then(r => (r.ok ? r.json() : Promise.reject()))
  .then(d => { localStorage.token = d.token; if (d.refresh_token) localStorage.refresh = d.refresh_token; return true; })
  .catch(() => false)
  .finally(() => { refreshing = null; }));

export const api = async (path, { method = 'GET', body, form } = {}, retried = false) => {
  const h = { Authorization: 'Bearer ' + (localStorage.token || '') }; if (body) h['Content-Type'] = 'application/json';
  const res = await fetch('/api' + path, { method, headers: h, body: form || (body && JSON.stringify(body)) });
  const d = await res.json().catch(() => ({}));
  if (res.status === 401 && localStorage.token && !path.startsWith('/auth/')) {
    if (!retried && localStorage.refresh && await refresh()) return api(path, { method, body, form }, true);
    clearSession(); location.reload();
  }
  if (!res.ok) throw new Error(d.error || 'Request failed'); return d;
};
export const logout = async () => { try { await api('/auth/logout', { method: 'POST' }); } catch { /* already expired */ } clearSession(); location.reload(); };
export const useLoad = (path, deps = []) => { const [d, setD] = React.useState(null); const load = () => api(path).then(setD).catch(() => setD([])); React.useEffect(() => { load(); }, [path, ...deps]); return [d, load]; };
