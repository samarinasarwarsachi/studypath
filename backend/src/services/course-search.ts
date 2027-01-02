import { config } from '../config.js';
import { one, rows, query, tx } from '../db.js';
import { HttpError } from '../middleware/errors.js';
import { checkSearch, pickRelevant, searchKey } from './search-check.js';
import {
  ALIASES, PLAYLISTS_PER_SUBJECT, clean, createCourse, findCourse, mainCourse,
  normalizeSubject, playlistDetails, remember, unavailable, youtube,
} from './youtube.js';

const FRESH = `interval '25 days'`;      // search again before YouTube's 30-day limit
const EMPTY_FRESH = `interval '7 days'`; // a search without matches is tried again sooner
const EXPIRED = `interval '30 days'`;    // delete copied data after this
// Results saved before the stricter matching are searched again.
const RULES_SINCE = `timestamptz '2026-12-30T18:03:00Z'`;
// YouTube counts its daily searches from midnight Pacific time.
const TODAY = `(date_trunc('day', now() at time zone 'America/Los_Angeles') at time zone 'America/Los_Angeles')`;

export type SearchKind = 'checked' | 'unchecked' | 'preload';
type Video = { id: string; title: string; description: string };

const owner = (s: string) => s.replace(/['\u2019\u02BC]s(?![\p{L}\p{N}])/giu, ''); // Markov's -> Markov
/** The name a search is saved under. */
export const subjectOf = (text: string) => normalizeSubject(owner(text)) || normalizeSubject(text);

// ---------- Matching ----------
const FILLER = new Set(['a', 'an', 'the', 'and', 'or', 'of', 'in', 'to', 'for', 'on', 'with', 'by',
  'course', 'courses', 'lecture', 'lectures', 'tutorial', 'tutorials', 'video', 'videos', 'class', 'classes', 'learn']);
const stem = (w: string) => /^(matr|vert|vort|ind|append)(ices|ix|ex)$/.test(w) ? w.replace(/(ices|ix|ex)$/, 'ix') // matrices, matrix
  : w.length > 4 && w.endsWith('ies') ? w.slice(0, -3) + 'y'
  : w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w;
const words = (s: string) => clean(owner(s)).split(' ').map(w => stem(w.replace(/^\.+|\.+$/g, ''))).filter(Boolean);

/** Does a text contain every important word of the search? */
export function matcher(search: string) {
  const subject = subjectOf(search);
  const important = clean(subject).split(' ').filter(w => !FILLER.has(w)).flatMap(words);
  const wanted = important.length ? important : words(subject);
  // "OS" in a title also matches "operating systems".
  const short = Object.keys(ALIASES).filter(k => ALIASES[k] === subject);
  const has = (text: string) => {
    const found = new Set(words(text));
    return wanted.length > 0 && wanted.every(w => found.has(w));
  };
  return { title: (text: string) => has(text) || short.some(k => words(text).includes(k)), description: has };
}

/**
 * The videos of each playlist that are really about the search. Descriptions often mention other
 * topics, so they only count in a playlist whose own title matches. If no title matches anywhere,
 * a video whose description starts with the topic is better than nothing.
 */
export function pickVideos<T extends { title: string; videos: Video[] }>(search: string, playlists: T[]): T[] {
  const is = matcher(search);
  const pick = (keep: (v: Video, p: T) => boolean) => playlists
    .map(p => ({ ...p, videos: p.videos.filter(v => keep(v, p)) })).filter(p => p.videos.length);
  const good = pick((v, p) => is.title(v.title) || (is.title(p.title) && is.description(v.description)));
  return good.length ? good : pick(v => is.description(v.description.slice(0, 200)));
}

/** Playlists about the topic itself come before long courses that only touch it. */
const focus = (search: string, p: { title: string; matched: number; total: number }) =>
  p.matched / Math.max(p.total, p.matched) + Math.min(p.matched, 10) / 10 + (matcher(search).title(p.title) ? 0.5 : 0);

// ---------- YouTube ----------
async function playlistVideos(youtubeId: string): Promise<Video[]> {
  const items: Video[] = [];
  let pageToken = '';
  for (let page = 0; page < 4; page++) { // up to 200 lectures, like the player
    const data = await youtube('playlistItems', {
      part: 'snippet', playlistId: youtubeId, maxResults: '50', ...(pageToken && { pageToken }),
      fields: 'nextPageToken,items/snippet(title,description,resourceId/videoId)', // a much smaller, faster reply
    });
    for (const i of data.items ?? []) {
      const id = i.snippet?.resourceId?.videoId;
      if (id) items.push({ id, title: String(i.snippet?.title ?? ''), description: String(i.snippet?.description ?? '') });
    }
    pageToken = data.nextPageToken ?? '';
    if (!pageToken) break;
  }
  return items;
}

/** What to type into YouTube: broad words find whole courses, the topic alone finds its own playlists. */
export function youtubeQuery(subject: string, parent: string | null) {
  if (!parent || parent === subject) return `${subject} course lectures`;
  return subject.includes(' ') ? subject : `${subject} ${parent}`; // one word alone can mean anything
}

// YouTube categories: film, music, animals, sport, gaming, comedy, entertainment.
const LEISURE = new Set(['1', '10', '15', '17', '20', '23', '24']);
const LEISURE_SUBJECT = /music|film|cinema|sport|physical education|game|animal|zoo|veterinar|theat|media/i;

/** Playlists for a subject, each with only its matching and playable videos. */
async function findMatches(subject: string, parent: string | null, check: boolean) {
  const data = await youtube('search', {
    part: 'snippet', type: 'playlist', q: youtubeQuery(subject, parent),
    relevanceLanguage: 'en', safeSearch: 'strict', maxResults: '30',
  });
  const ids = [...new Set<string>((data.items ?? []).map((i: any) => i.id?.playlistId).filter(Boolean))];
  if (!ids.length) return [];
  // One playlist that cannot be read must not fail the whole search.
  const [details, contents] = await Promise.all([playlistDetails(ids), Promise.allSettled(ids.map(playlistVideos))]);
  const failed = contents.find(c => c.status === 'rejected') as PromiseRejectedResult | undefined;
  if (failed && (failed.reason?.code === 'YOUTUBE_QUOTA' || contents.every(c => c.status === 'rejected'))) throw failed.reason;
  const videos = new Map(ids.map((id, i) => [id, contents[i].status === 'fulfilled' ? (contents[i] as PromiseFulfilledResult<Video[]>).value : []]));
  const found = pickVideos(subject, details.map((p: any) => ({ ...p, first: videos.get(p.id)?.[0]?.id, all: videos.get(p.id) ?? [], videos: videos.get(p.id) ?? [] })) as any[])
    .map(p => ({ ...p, videos: [...new Set<string>(p.videos.map((v: Video) => v.id))] }));

  const wanted = [...new Set<string>(found.flatMap(p => [p.first, ...p.videos]))];
  const chunks = Array.from({ length: Math.ceil(wanted.length / 50) }, (_, i) => wanted.slice(i * 50, i * 50 + 50));
  // The meaning is checked while the video details load: matching words alone also finds songs and people.
  const titles = new Map([...videos.values()].flat().map(v => [v.id, v.title]));
  const relevant = found.length && check
    ? pickRelevant(subject, parent, found.map(p => ({ title: p.title, channel: p.creator, videos: p.videos.slice(0, 3).map((id: string) => titles.get(id) ?? '') })))
    : Promise.resolve(null);
  const info = new Map<string, any>();
  for (const part of await Promise.all(chunks.map(c => youtube('videos', {
    part: 'snippet,status,statistics', id: c.join(','), fields: 'items(id,snippet/categoryId,status(embeddable,privacyStatus),statistics/viewCount)',
  })))) {
    for (const v of part.items ?? []) info.set(v.id, v);
  }
  const playable = (id: string) => info.get(id)?.status?.embeddable && info.get(id).status.privacyStatus !== 'private';
  const kept = await relevant;
  // Without the AI, YouTube's own category still rules out music, films, sport and games.
  const leisure = (id: string) => !kept && !LEISURE_SUBJECT.test(`${subject} ${parent ?? ''}`) && LEISURE.has(String(info.get(id)?.snippet?.categoryId));
  const score = (p: any) => focus(subject, { title: p.title, matched: p.videos.length, total: p.count });
  const isTopic = !!parent && parent !== subject;
  return found
    .filter((_, i) => !kept || kept.has(i))
    .map(p => ({ ...p, videos: p.videos.filter((id: string) => playable(id) && !leisure(id)), views: Number(info.get(p.first)?.statistics?.viewCount ?? 0) }))
    .filter(p => p.videos.length)
    .sort((x, y) => (isTopic ? score(y) - score(x) : 0) || y.views - x.views)
    .slice(0, PLAYLISTS_PER_SUBJECT);
}

// ---------- Daily limits ----------
/** Counts one YouTube search. false: today's searches are used up. */
async function reserveSearch(kind: SearchKind, userId: string | null): Promise<boolean> {
  return tx(async t => {
    await t.query(`select pg_advisory_xact_lock(hashtext('course_search_log'))`);
    const used = await t.one(
      `select count(*)::int as day,
              (count(*) filter (where kind = 'unchecked' and user_id = $1))::int as unchecked,
              (count(*) filter (where kind = 'preload'))::int as preload,
              (select count(*)::int from youtube_search_log where created_at >= ${TODAY}) as other
         from course_search_log where created_at >= ${TODAY}`, [userId]);
    if (used.day + used.other >= config.courseSearch.dailySearches) return false;
    if (kind === 'unchecked' && used.unchecked >= config.courseSearch.uncheckedPerUser) return false;
    if (kind === 'preload' && used.preload >= config.courseSearch.preloadPerDay) return false;
    await t.query('insert into course_search_log(user_id, kind) values ($1,$2)', [userId, kind]);
    return true;
  });
}

// ---------- Saved results ----------
const usable = (subject: string) => one(
  `select s.course_id, c.is_active, coalesce(t.is_topic, false) as is_topic,
          s.searched_at > ${RULES_SINCE}
            and s.searched_at > now() - case when s.course_id is null then ${EMPTY_FRESH} else ${FRESH} end as fresh
     from course_searches s left join courses c on c.id = s.course_id left join subject_searches t on t.subject = s.search
    where s.search = $1 and s.searched_at > now() - ${EXPIRED}`, [subject]);

async function save(subject: string, parent: string, found: any[], userId: string | null): Promise<{ id: number; all: Video[] }[]> {
  let courseId: number | null = null;
  const saved: { id: number; videos: string[]; all: Video[] }[] = [];
  if (found.length) {
    const topic = parent === subject ? null : subject;
    const main = await findCourse(parent);
    unavailable(main);
    courseId = main?.id ?? await createCourse(parent, userId);
    const urls = new Map((await rows(
      'select youtube_playlist_id as yt, url from playlists where course_id = $1 and youtube_playlist_id is not null', [courseId]))
      .map(r => [r.yt, r.url]));
    // One query for all playlists: the database is far away, so every extra query is slow.
    const names = [...new Set<string>(found.map(p => p.creator))].sort();
    const creators = new Map((await rows(
      `insert into creators(name) select unnest($1::text[])
       on conflict (name) do update set name = excluded.name returning id, name`, [names])).map(c => [c.name, c.id]));
    const ids = new Map((await rows(
      `insert into playlists(course_id, creator_id, title, url, thumbnail_url, lesson_count, description, youtube_playlist_id, fetched_at, view_count, views_at, is_main)
       select $1, p.creator_id, p.title, p.url, p.thumbnail, p.count, p.description, p.yt, now(), p.views, now(), $2
         from unnest($3::bigint[], $4::text[], $5::text[], $6::text[], $7::int[], $8::text[], $9::text[], $10::bigint[])
           as p(creator_id, title, url, thumbnail, count, description, yt, views)
       on conflict (course_id, url) do update set creator_id = excluded.creator_id, title = excluded.title,
         thumbnail_url = excluded.thumbnail_url, lesson_count = excluded.lesson_count, description = excluded.description,
         youtube_playlist_id = excluded.youtube_playlist_id, fetched_at = now(), unavailable = false,
         view_count = excluded.view_count, views_at = now(), is_main = playlists.is_main or excluded.is_main
       returning id, youtube_playlist_id as yt`,
      [courseId, !topic, found.map(p => creators.get(p.creator)), found.map(p => p.title),
        found.map(p => urls.get(p.id) ?? `https://www.youtube.com/playlist?list=${p.id}`), found.map(p => p.thumbnail),
        found.map(p => p.count), found.map(p => p.description), found.map(p => p.id), found.map(p => p.views)])).map(p => [p.yt, p.id]));
    for (const p of found) saved.push({ id: ids.get(p.id), videos: p.videos, all: p.all });
    await Promise.all([
      topic
        ? query('insert into topic_playlists(topic, playlist_id) select $1, unnest($2::bigint[]) on conflict do nothing', [topic, saved.map(p => p.id)])
        : query('update courses set playlist_depth = $2 where id = $1', [courseId, PLAYLISTS_PER_SUBJECT]),
      remember(subject, courseId!, topic),
    ]);
  }
  await tx(async t => {
    await t.query(
      `insert into course_searches(search, course_id) values ($1,$2)
       on conflict (search) do update set course_id = excluded.course_id, searched_at = now()`, [subject, courseId]);
    // Playlists this search listed before but no longer finds also leave its topic.
    await t.query(
      `delete from topic_playlists where topic = $1 and not playlist_id = any($2::bigint[])
          and playlist_id in (select playlist_id from course_search_videos where search = $1)`, [subject, saved.map(p => p.id)]);
    await t.query('delete from course_search_videos where search = $1', [subject]);
    const pairs = saved.flatMap(p => p.videos.map(video => [p.id, video] as const));
    await t.query(
      `insert into course_search_videos(search, playlist_id, video_id)
       select $1, v.playlist_id, v.video_id from unnest($2::bigint[], $3::text[]) as v(playlist_id, video_id)
       on conflict do nothing`, [subject, pairs.map(v => v[0]), pairs.map(v => v[1])]);
  });
  return saved;
}

/** Saves the video lists that were just read, so opening one of these playlists does not wait for YouTube. */
async function keepVideos(playlists: { id: number; all: Video[] }[]) {
  const stale = `(videos_fetched_at is null or videos_fetched_at < now() - ${FRESH})`;
  const due = new Set((await rows(`select id from playlists where id = any($1::bigint[]) and ${stale}`, [playlists.map(p => p.id)])).map(p => p.id));
  const wanted = playlists.filter(p => due.has(p.id));
  const ids = [...new Set(wanted.flatMap(p => p.all.map(v => v.id)))];
  const chunks = Array.from({ length: Math.ceil(ids.length / 50) }, (_, i) => ids.slice(i * 50, i * 50 + 50));
  const playable = new Set((await Promise.all(chunks.map(c => youtube('videos', {
    part: 'status', id: c.join(','), fields: 'items(id,status(embeddable,privacyStatus))',
  })))).flatMap(d => (d.items ?? []).filter((v: any) => v.status?.embeddable && v.status.privacyStatus !== 'private').map((v: any) => v.id)));
  const lists = wanted.map(p => ({ id: p.id, videos: [...new Map(p.all.filter(v => playable.has(v.id)).map(v => [v.id, v])).values()] }))
    .filter(p => p.videos.length);
  if (!lists.length) return;
  await tx(async t => {
    const locked = new Set((await t.rows(`select id from playlists where id = any($1::bigint[]) and ${stale} order by id for update`,
      [lists.map(p => p.id)])).map(p => p.id));
    const all = lists.filter(p => locked.has(p.id)).flatMap(p => p.videos.map((v, i) => ({ playlist: p.id, id: v.id, title: v.title, position: i + 1 })));
    await t.query('delete from playlist_videos where playlist_id = any($1::bigint[])', [[...locked]]);
    await t.query(
      `insert into playlist_videos(playlist_id, video_id, title, position)
       select * from unnest($1::bigint[], $2::text[], $3::text[], $4::int[])`,
      [all.map(v => v.playlist), all.map(v => v.id), all.map(v => v.title), all.map(v => v.position)]);
    await t.query('update playlists set videos_fetched_at = now() where id = any($1::bigint[])', [[...locked]]);
  });
}

const background = new Set<Promise<void>>();
/** Resolves when the video lists of finished searches are saved. */
export const videosKept = () => Promise.all(background);
function keepInBackground(playlists: { id: number; all: Video[] }[]) {
  const job = keepVideos(playlists)
    .catch(error => console.error('[courses] saving video lists failed:', error instanceof Error ? error.message : 'unknown'))
    .finally(() => background.delete(job));
  background.add(job);
}

const running = new Map<string, Promise<boolean>>();

/**
 * Makes sure a subject has saved results. parent is its main course, null when it is not known.
 * false: today's searches are used up and nothing is saved.
 */
export function ensureSearch(subject: string, parent: string | null, kind: SearchKind, userId: string | null): Promise<boolean> {
  let job = running.get(subject);
  if (!job) {
    job = search(subject, parent, kind, userId).finally(() => running.delete(subject));
    running.set(subject, job);
  }
  return job;
}

async function search(subject: string, parent: string | null, kind: SearchKind, userId: string | null): Promise<boolean> {
  const old = await usable(subject);
  if (old?.fresh) return true;
  if (!(await reserveSearch(kind, userId))) return !!old;
  try {
    const [found, course] = await Promise.all([
      findMatches(subject, parent, kind !== 'preload'),
      parent ?? findCourse(subject).then(known => (known ? subject : mainCourse(subject))),
    ]);
    keepInBackground(await save(subject, course ?? subject, found, userId));
    return true;
  } catch (error) {
    if (!(error instanceof HttpError)) throw error;
    if (old) return true; // keep what we have
    if (error.code === 'YOUTUBE_QUOTA') return false;
    throw error;
  }
}

/** Helper to read saved playlists for a subject once it exists in course_searches. */
async function readSavedPlaylists(subject: string, text: string, isTopic: boolean) {
  const playlists = await rows(
    `select p.id, p.course_id, p.title, p.thumbnail_url, p.view_count, p.lesson_count, p.youtube_playlist_id, c.name as creator,
            count(*)::int as video_count, $2::text as search
       from course_search_videos s
       join playlists p on p.id = s.playlist_id and not p.unavailable
       join creators c on c.id = p.creator_id
      where s.search = $1
      group by p.id, c.name order by p.view_count desc nulls last, p.id`, [subject, text]);
  const score = (p: any) => focus(subject, { title: p.title, matched: p.video_count, total: p.lesson_count ?? 0 });
  if (isTopic) playlists.sort((x, y) => score(y) - score(x));
  return playlists;
}

/** The Courses search. exact: search the text as typed, without the spelling correction. */
export async function searchCourses(raw: string, exact: boolean, userId: string) {
  const typed = raw.replace(/\s+/g, ' ').trim();
  const invalid = () => new HttpError(400, 'Invalid search', 'INVALID_SEARCH');
  if (!/\p{L}/u.test(typed)) throw invalid();

  // Fast path: if this subject already has fresh saved playlists, return them right away
  // without waiting on the external spelling/study-check AI call or YouTube.
  const typedSubject = subjectOf(typed);
  if (typedSubject) {
    const fast = await usable(typedSubject);
    if (fast?.fresh && fast.course_id) {
      unavailable(fast);
      const playlists = await readSavedPlaylists(typedSubject, typed, fast.is_topic);
      if (playlists.length) {
        return { search: typed, corrected_from: null, ready: true, playlists };
      }
    }
  }

  const verdict = await checkSearch(typed);
  if (verdict && !verdict.isStudy) throw invalid();

  const text = verdict && !exact ? verdict.corrected : typed;
  const subject = subjectOf(text);
  const parent = verdict && subjectOf(verdict.course);
  const ready = await ensureSearch(subject, parent || null, verdict ? 'checked' : 'unchecked', userId);

  const saved = await usable(subject);
  if (saved?.course_id) unavailable(saved);
  const playlists = await readSavedPlaylists(subject, text, !!saved?.is_topic);
  return { search: text, corrected_from: searchKey(text) === searchKey(typed) ? null : typed, ready, playlists };
}

/**
 * Playlists to add to a folder: those matching its name or, when the name is not a subject
 * or finds nothing, those matching what is already saved in it.
 */
export async function exploreFolder(name: string, saved: string[], userId: string) {
  let ready = true;
  const find = async (text: string): Promise<any[]> => {
    try {
      const found = await searchCourses(text, false, userId);
      if (!found.ready) ready = false;
      return found.playlists;
    } catch (error) {
      if (!(error instanceof HttpError)) throw error;
      if (error.code !== 'INVALID_SEARCH') ready = false;
      return [];
    }
  };
  let lists = [await find(name)];
  if (!lists[0].length) lists = await Promise.all(saved.map(find));
  // One from each list in turn, so every saved subject is represented.
  const mixed = Array.from({ length: Math.max(0, ...lists.map(l => l.length)) }, (_, i) => lists.map(l => l[i])).flat().filter(Boolean);
  // Whole playlists with their own names: the student did not search for these.
  const playlists = [...new Map(mixed.map(({ search: _search, video_count: _count, ...p }) => [p.id, p])).values()].slice(0, 24);
  return { ready: ready || playlists.length > 0, playlists };
}

/** The videos a playlist showed for a search. Empty when that result is no longer saved. */
export const matchingVideos = async (playlistId: number, text: string): Promise<string[]> => (await rows(
  'select video_id from course_search_videos where search = $1 and playlist_id = $2', [subjectOf(text), playlistId]))
  .map(r => r.video_id);

/** Keeps only the lectures that belong to a search. Older links fall back to the titles. */
export async function onlyMatching<T extends { video_id: string; title: string }>(all: Promise<T[]>, playlistId: number, text: string, userId: string): Promise<T[]> {
  const [lectures, found, own] = await Promise.all([
    all,
    matchingVideos(playlistId, text),
    // A playlist saved from this search keeps exactly the videos it had then.
    one(`select i.video_ids from playlist_folder_items i join playlist_folders f on f.id = i.folder_id
          where f.user_id = $1 and i.playlist_id = $2 and lower(i.search) = lower($3) and i.video_ids is not null
          order by i.added_at desc limit 1`, [userId, playlistId, text]),
  ]);
  const saved = new Set<string>(own?.video_ids ?? found);
  const matches = matcher(text);
  const kept = lectures.filter(l => (saved.size ? saved.has(l.video_id) : matches.title(l.title)));
  return kept.length ? kept : lectures;
}

/** Saved results older than YouTube's 30-day limit are removed, with their videos. */
export async function purgeCourseSearches() {
  const old = await query(`delete from course_searches where searched_at < now() - ${EXPIRED}`);
  await query(`delete from course_search_log where created_at < now() - interval '2 days'`);
  return old.rowCount ?? 0;
}
