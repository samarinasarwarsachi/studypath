
import React from 'react';
import { getSupabaseClient, isSupabaseConfigured } from './authClient';
import { LEGACY_RECOVERY_KEY, RECOVERY_SESSION_KEY } from './authRecovery';
import { SIGNUP_OTP_SESSION_KEY } from './authOtp';
import { API_BASE_URL } from './apiBase';

export {
  CATEGORY_LIMITS,
  ResumableMultipartUploader,
  validateMultipartFile,
  type MultipartCategory,
  type MultipartProgress,
  type MultipartUploadResult,
} from './multipartUpload';

export const MAX_FILE_BYTES = 500 * 1024 * 1024;

export const validateUploadFileSize = (file: Pick<File, 'name' | 'size'>): void => {
  if (!Number.isSafeInteger(file.size) || file.size <= 0) {
    throw new Error(`"${file.name}" is not a valid file`);
  }
  if (file.size > MAX_FILE_BYTES) {
    throw new Error(`"${file.name}" exceeds the 500 MiB limit`);
  }
};

/* ---- Last-known data per page request (stale-while-revalidate) ----
   useLoad() starts from the cached copy, so switching pages shows the previous data instantly and refreshes it quietly in
   the background (no empty-state flash). Entries are keyed by the signed-in user id, and the cache is wiped on logout / session end. */
const cache = new Map<string, unknown>();
const cacheTime = new Map<string, number>();
const CACHE_FRESH_MS = 12_000;

const userId = (): string => {
  try {
    return JSON.parse(
      atob(String(localStorage.token).split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))
    ).sub || '';
  } catch {
    return '';
  }
};

const keyOf = (path: string) => userId() + '|' + path;

export const SESSION_CLEARED_EVENT = 'studypath:session-cleared';

export const peek = (path: string): any => cache.get(keyOf(path));
export const remember = (path: string, data: unknown) => {
  cache.set(keyOf(path), data);
  cacheTime.set(keyOf(path), Date.now());
};
export const clearCache = () => {
  cache.clear();
  cacheTime.clear();
};

const clearSession = async () => {
  clearCache();
  localStorage.removeItem('token');
  localStorage.removeItem('refresh');
  localStorage.removeItem(LEGACY_RECOVERY_KEY);
  if (typeof window !== 'undefined' && 'sessionStorage' in window) {
    window.sessionStorage.removeItem(RECOVERY_SESSION_KEY);
    window.sessionStorage.removeItem(SIGNUP_OTP_SESSION_KEY);
  }

  if (typeof BroadcastChannel !== 'undefined') {
    const channel = new BroadcastChannel('studypath-auth');
    channel.postMessage({ type: 'logout' });
    channel.close();
  }

  if (isSupabaseConfigured) {
    try {
      const { error } = await getSupabaseClient().auth.signOut({ scope: 'local' });
      if (error) console.error('[auth] Could not clear the local Supabase session', error);
    } catch (error) {
      console.error('[auth] Could not clear the local Supabase session', error);
    }
  }
};

const endSession = () => {
  void clearSession();
  window.dispatchEvent(new Event(SESSION_CLEARED_EVENT));
};

let refreshing: Promise<boolean> | null = null;
const inFlightGets = new Map<string, Promise<unknown>>();

// One refresh at a time, even if several requests get a 401 together.
const refreshOnce = async (): Promise<boolean> => {
  if (isSupabaseConfigured) {
    const client = getSupabaseClient();
    const { data, error } = await client.auth.getSession();

    if (error) throw error;

    if (data.session) {
      const currentSub = userId().toLowerCase();
      const sessionSub = data.session.user?.id?.toLowerCase() || '';
      const isSameSupabaseSession =
        data.session.refresh_token === localStorage.refresh ||
        (Boolean(currentSub) && currentSub === sessionSub);

      if (isSameSupabaseSession) {
        // Supabase may have already rotated/refreshed the token while the tab was minimized.
        const expiresAtMs = (data.session.expires_at ?? 0) * 1000;
        if (
          data.session.access_token &&
          data.session.access_token !== localStorage.token &&
          expiresAtMs > Date.now() + 15_000
        ) {
          localStorage.token = data.session.access_token;
          localStorage.refresh = data.session.refresh_token;
          return true;
        }

        const { data: refreshed, error: refreshError } = await client.auth.refreshSession();

        if (refreshError) throw refreshError;
        if (!refreshed.session) throw new Error('Supabase did not return a refreshed session');

        localStorage.token = refreshed.session.access_token;
        localStorage.refresh = refreshed.session.refresh_token;
        return true;
      }
    }
  }

  const res = await fetchWithTimeout(`${API_BASE_URL}/auth/refresh`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ refresh_token: localStorage.refresh || '' }),
  });

  if (!res.ok) return false;

  const d = await res.json();

  if (!d.token || !d.refresh_token) {
    throw new Error('The API returned an incomplete refreshed session');
  }

  localStorage.token = d.token;
  localStorage.refresh = d.refresh_token;

  return true;
};

const refresh = () => (refreshing ??= (async () => {
  const locks = (navigator as Navigator & {
    locks?: {
      request: (name: string, options: { mode: 'exclusive' }, callback: () => Promise<boolean>) => Promise<boolean>;
    };
  }).locks;
  return locks ? locks.request('studypath-session-refresh', { mode: 'exclusive' }, refreshOnce) : refreshOnce();
})()
  .catch(error => {
    console.warn('[auth] Session refresh failed', error);
    return false;
  })
  .finally(() => {
    refreshing = null;
  }));

const API_REQUEST_TIMEOUT_MS = 30_000;

async function fetchWithTimeout(input: RequestInfo | URL, init: RequestInit = {}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), API_REQUEST_TIMEOUT_MS);
  try {
    return await fetch(input, { ...init, signal: controller.signal });
  } catch (error) {
    if (controller.signal.aborted) {
      throw new Error('Request timed out. Please check your connection and try again.');
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

export const api = async <T = any>(
  path: string,
  options: {
    method?: string;
    body?: unknown;
    form?: BodyInit;
  } = {},
  retried = false,
): Promise<T> => {
  const { method = 'GET', body, form } = options;
  const isDeduplicatedGet = method.toUpperCase() === 'GET' && !body && !form && !retried;

  if (isDeduplicatedGet) {
    const key = `${localStorage.token || ''}|${path}`;
    const pending = inFlightGets.get(key);
    if (pending) return pending as Promise<T>;

    const request = requestApi<T>(path, options, retried);
    inFlightGets.set(key, request);
    try {
      return await request;
    } finally {
      if (inFlightGets.get(key) === request) inFlightGets.delete(key);
    }
  }

  return requestApi<T>(path, options, retried);
};

const requestApi = async <T>(
  path: string,
  { method = 'GET', body, form }: {
    method?: string;
    body?: unknown;
    form?: BodyInit;
  } = {},
  retried = false,
): Promise<T> => {
  if (form instanceof FormData) {
    for (const [, value] of form.entries()) {
      if (typeof value !== 'string') {
        validateUploadFileSize(value);
      }
    }
  }
  const h: Record<string, string> = {
    Authorization: 'Bearer ' + (localStorage.token || ''),
  };

  if (body) h['Content-Type'] = 'application/json';

  const res = await fetchWithTimeout(`${API_BASE_URL}${path}`, {
    method,
    headers: h,
    body: form || (body && JSON.stringify(body)),
  });

  const d = await res.json().catch(() => ({}));

  if (res.status === 401 && localStorage.token && !path.startsWith('/auth/')) {
    if (!retried && localStorage.refresh && await refresh()) {
      return api(path, { method, body, form }, true);
    }

    void endSession();
  }

  if (!res.ok) {
    const error = new Error(d.error || 'Request failed') as Error & Record<string, unknown>;
    Object.entries(d).forEach(([key, value]) => {
      if (key !== 'error') error[key] = value;
    });
    throw error;
  }

  return d;
};

export const logout = () => {
  const token = localStorage.token;
  endSession();

  if (token) {
    const revoke = async (attempt: number): Promise<void> => {
      try {
        const res = await fetch(`${API_BASE_URL}/auth/logout`, {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + token },
        });
        if (!res.ok && res.status !== 401) throw new Error(`Logout request failed with status ${res.status}`);
      } catch (error) {
        if (attempt < 2) {
          await revoke(attempt + 1);
        } else {
          console.error('[auth] Could not revoke server session', error);
        }
      }
    };
    void revoke(1);
  }

};

/** Fill the cache in the background (called once after login) so the first visit to a page is instant too. */
export const prefetch = (...paths: string[]) => paths.forEach(p => {
  const k = keyOf(p);
  const t = cacheTime.get(k);
  if (t && Date.now() - t < CACHE_FRESH_MS) return;
  api(p)
    .then(d => {
      cache.set(k, d);
      cacheTime.set(k, Date.now());
    })
    .catch(() => {
      // The page will retry when it opens.
    });
});

/** Returns [data, reload, error]. data is null only until the first answer; error is set when the very first load fails. */
export const useLoad = (path: string, deps: unknown[] = [], reportRefreshError = false) => {
  const [d, setD] = React.useState<any>(() => peek(path) ?? null);
  const [error, setError] = React.useState('');

  const current = React.useRef(path);
  current.current = path;

  const shown = React.useRef(d !== null);
  shown.current = d !== null;

  const seqRef = React.useRef(0);
  const lastJsonRef = React.useRef<string>(null as unknown as string);
  if (lastJsonRef.current === null) {
    const initial = peek(path);
    lastJsonRef.current = initial === undefined ? '' : JSON.stringify(initial);
  }

  const load = () => {
    const seq = ++seqRef.current;
    const reqPath = path;
    return api(reqPath)
      .then(r => {
        if (current.current !== reqPath || seq !== seqRef.current) return;
        const k = keyOf(reqPath);
        cache.set(k, r);
        cacheTime.set(k, Date.now());
        const nextJson = JSON.stringify(r);
        if (nextJson !== lastJsonRef.current) {
          lastJsonRef.current = nextJson;
          setD(r);
          shown.current = true;
        }
        setError('');
      })
      .catch(e => {
        console.error('[useLoad]', reqPath, e);

        if (current.current !== reqPath || seq !== seqRef.current) return;

        if (!shown.current) {
          setD([]);
          shown.current = true;
        }
        if (!shown.current || reportRefreshError) setError(e?.message || 'Request failed');
      });
  };

  React.useEffect(() => {
    const k = keyOf(path);
    const c = peek(path);
    if (c !== undefined) {
      const cachedJson = JSON.stringify(c);
      if (cachedJson !== lastJsonRef.current) {
        lastJsonRef.current = cachedJson;
        setD(c);
        shown.current = true;
      }
      const fetchedAt = cacheTime.get(k) || 0;
      if (Date.now() - fetchedAt < CACHE_FRESH_MS) return;
    } else {
      lastJsonRef.current = '';
    }
    load();
  }, [path, ...deps]);

  return [d, load, error] as const;
};

/**
 * Streams an AI response using Server-Sent Events (SSE).
 * Calls onDelta whenever a new text chunk arrives.
 */
export async function streamAi(
  body: unknown,
  onDelta: (text: string) => void,
  signal: AbortSignal,
  retried = false,
  requestId?: string,
  onResponse?: (status: number, durationMs: number) => void,
): Promise<any> {
  const requestStartedAt = performance.now();
  const res = await fetch(`${API_BASE_URL}/ai/stream`, {
    method: 'POST',
    signal,
    headers: {
      'Content-Type': 'application/json',
      Authorization: 'Bearer ' + (localStorage.token || ''),
      ...(requestId ? { 'X-Request-ID': requestId } : {}),
    },
    body: JSON.stringify(body),
  });
  onResponse?.(res.status, performance.now() - requestStartedAt);

  if (
    res.status === 401 &&
    !retried &&
    localStorage.refresh &&
    await refresh()
  ) {
    return streamAi(body, onDelta, signal, true, requestId, onResponse);
  }

  if (!res.ok || !res.body) {
    const d = await res.json().catch(() => ({}));
    throw new Error(d.error || 'Request failed');
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();

  let buffer = '';
  let done: any = null;

  for (;;) {
    const { value, done: end } = await reader.read();

    if (end) break;

    buffer += decoder.decode(value, { stream: true });

    let i: number;

    while ((i = buffer.indexOf('\n\n')) >= 0) {
      const block = buffer.slice(0, i);
      buffer = buffer.slice(i + 2);

      const event = /^event: (.+)$/m.exec(block)?.[1];
      const data = /^data: (.+)$/m.exec(block)?.[1];

      if (!event || !data) continue;

      const payload = JSON.parse(data);

      if (event === 'delta') {
        onDelta(payload.text);
      } else if (event === 'done') {
        done = payload;
      } else if (event === 'error') {
        throw new Error(payload.error);
      }
    }
  }

  if (!done) {
    throw new Error('The answer was interrupted. Please try again.');
  }

  return done;
}
