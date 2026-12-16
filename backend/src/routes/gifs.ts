import { Router } from 'express';
import { wrap, bad } from '../middleware/errors.js';
import { limit, byUser } from '../middleware/limits.js';

/** GIF search for the chat. The GIPHY key stays on the server (GIPHY_API_KEY in backend/.env); the browser never sees it. */
export default function gifRoutes() {
  const r = Router();
  const cache = new Map<string, { at: number; data: unknown }>();
  const TTL = 5 * 60 * 1000;

  r.get('/gifs', limit({ max: 90, key: byUser }), wrap(async (req, res) => {
    const key = process.env.GIPHY_API_KEY;
    if (!key) bad('GIF search is not set up on this server yet.', 503);
    const q = String(req.query.q ?? '').trim().slice(0, 60);
    const pos = Math.max(0, Math.min(200, Number(req.query.pos) || 0));
    const cacheKey = q.toLowerCase() + '|' + pos;
    const hit = cache.get(cacheKey);
    if (hit && Date.now() - hit.at < TTL) return res.json(hit.data);

    const url = new URL('https://api.giphy.com/v1/gifs/' + (q ? 'search' : 'trending'));
    url.searchParams.set('api_key', key as string);
    url.searchParams.set('limit', '24');
    url.searchParams.set('offset', String(pos));
    url.searchParams.set('rating', 'pg');
    if (q) url.searchParams.set('q', q);

    const upstream = await fetch(url, { signal: AbortSignal.timeout(6000) }).catch(() => null);
    if (!upstream || !upstream.ok) bad('GIFs are unavailable right now. Please try again.', 502);
    const json: any = await upstream.json();
    const data = {
      next: pos + 24,
      items: (json.data ?? []).map((g: any) => ({
        id: String(g.id),
        title: String(g.title ?? '').slice(0, 80),
        preview: g.images?.fixed_width_small?.url ?? g.images?.fixed_width?.url,
        url: g.images?.fixed_height?.url ?? g.images?.original?.url,
        w: Number(g.images?.fixed_height?.width) || 200,
        h: Number(g.images?.fixed_height?.height) || 200,
      })).filter((g: any) => g.preview && g.url),
    };
    if (cache.size > 200) cache.clear();
    cache.set(cacheKey, { at: Date.now(), data });
    res.json(data);
  }));
  return r;
}