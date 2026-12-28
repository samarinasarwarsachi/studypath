// Session-level avatar image cache so each profile photo is fetched only once
// even when rendered across the sidebar, thread header, info panel, and modals.
// (Private file delivery responses use Cache-Control: no-store, so without this
// cache every mount/re-render re-downloads the image from the worker/B2.)
import { useEffect, useState } from "react";

const blobCache = new Map<string, string>(); // key -> blob: URL
const failedCache = new Set<string>(); // keys that returned 401/404 in this session
const inFlight = new Map<string, Promise<string | null>>();

const cacheKeyOf = (rawUrl: string): string => {
  try {
    const u = new URL(rawUrl, window.location.href);
    // For worker URLs (/file/:id?t=...), key by file path so refreshed tokens reuse the cached blob.
    if (/^\/file\/\d+$/.test(u.pathname)) return u.origin + u.pathname;
    return u.origin + u.pathname + u.search;
  } catch {
    return rawUrl;
  }
};

export function useCachedAvatar(src?: string | null): string | null {
  const key = src ? cacheKeyOf(src) : "";
  const [resolved, setResolved] = useState<string | null>(() => {
    if (!key) return null;
    if (blobCache.has(key)) return blobCache.get(key)!;
    if (failedCache.has(key)) return null;
    return null;
  });

  useEffect(() => {
    if (!src || !key) {
      setResolved(null);
      return;
    }
    if (blobCache.has(key)) {
      setResolved(blobCache.get(key)!);
      return;
    }
    if (failedCache.has(key)) {
      setResolved(null);
      return;
    }

    let alive = true;
    let job = inFlight.get(key);
    if (!job) {
      job = fetch(src, { referrerPolicy: "no-referrer" })
        .then(async (res) => {
          if (!res.ok) {
            failedCache.add(key);
            return null;
          }
          const blob = await res.blob();
          const objUrl = URL.createObjectURL(blob);
          blobCache.set(key, objUrl);
          return objUrl;
        })
        .catch((): string | null => {
          failedCache.add(key);
          return null;
        })
        .finally(() => {
          inFlight.delete(key);
        });
      inFlight.set(key, job);
    }

    void job.then((url) => {
      if (alive) setResolved(url);
    });
    return () => {
      alive = false;
    };
  }, [src, key]);

  return resolved;
}
