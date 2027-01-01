// The Courses search against a real disposable PostgreSQL; Groq, Gemini and YouTube are faked.
import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import type { AddressInfo } from 'node:net';
import { assertDisposableTestDatabaseUrl, assertDisposableTestPool } from './helpers/test-database-safety.js';

process.env.NODE_ENV = 'test';
process.env.YOUTUBE_API_KEY = 'fake-key';
process.env.COURSE_AI_API_URL = 'https://ai.test';
process.env.COURSE_AI_API_KEY = 'fake';
process.env.GROQ_API_KEY = 'fake-groq';
process.env.YOUTUBE_DAILY_SEARCHES = '10';
process.env.YOUTUBE_PRELOAD_DAILY = '2';
process.env.SEARCH_UNCHECKED_USER_DAILY = '2';
const URL_ = assertDisposableTestDatabaseUrl(process.env.TEST_DATABASE_URL);
const skip = URL_ ? false : 'set TEST_DATABASE_URL to run';

let pool: pg.Pool, server: any, base = '', user = '';
let searches = 0, groqCalls = 0, youtubeCalls = 0;
let groq: 'ok' | 'limit' | 'throw' | 'garbage' = 'ok';
let quotaUsed = false, relevanceCalls = 0;
let relevance: 'ok' | 'down' = 'ok';

const answer = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const says = (content: string) => answer({ choices: [{ message: { content } }] });
const verdicts: Record<string, unknown> = {
  'compilr design': { is_study: true, corrected: 'compiler design', course: 'compiler design' },
  'my stuff': { is_study: false, corrected: 'my stuff', course: '' },
  'funny cats': { is_study: false, corrected: 'funny cats', course: '' },
};
const video = (id: string, title: string, description = '') => ({ snippet: { title, description, resourceId: { videoId: id } } });
const PLAYLISTS: Record<string, any[]> = {
  PLmixed: [video('intro', 'Welcome'), video('c1', 'Compiler Design lecture 1'), video('c2', 'Parsing', 'Part of compiler design'), video('private', 'Compiler design hidden')],
  PLone: [video('one', 'Compiler Design in one video'), video('x1', 'Cooking')],
  PLmention: [video('m1', 'Automata', 'Also useful for compiler design')],
  PLnone: [video('n1', 'Travel vlog')],
};
async function fakeFetch(url: string, init?: RequestInit) {
  if (url.startsWith('https://api.groq.com/')) {
    groqCalls++;
    if (groq === 'throw') throw new Error('timeout');
    if (groq === 'limit') return answer({ error: {} }, 429);
    if (groq === 'garbage') return says('sure, happy to help');
    const request = JSON.parse(String(init?.body)), text = request.messages[1].content;
    if (request.response_format.json_schema.name === 'relevance_check') {
      groqCalls--; // counted apart from the spelling check
      relevanceCalls++;
      if (relevance === 'down') return answer({ error: {} }, 429);
      return says(JSON.stringify({ keep: JSON.parse(text).playlists.filter((p: any) => !/song/i.test(p.channel)).map((p: any) => p.number) }));
    }
    return says(JSON.stringify(verdicts[text.toLowerCase()] ?? { is_study: true, corrected: text, course: text }));
  }
  if (!url.startsWith('https://www.googleapis.com/youtube/')) return says(JSON.parse(String(init?.body)).messages[1].content);
  youtubeCalls++;
  const u = new URL(url), name = u.pathname.split('/').pop();
  if (name === 'search') {
    searches++;
    if (quotaUsed) return answer({ error: { errors: [{ reason: 'quotaExceeded' }] } }, 403);
    return answer({ items: Object.keys(PLAYLISTS).map(playlistId => ({ id: { playlistId } })) });
  }
  if (name === 'playlists') {
    return answer({ items: u.searchParams.get('id')!.split(',').map(id => ({ id, snippet: { title: id === 'PLmixed' ? 'Compiler Design course' : `Title ${id}`, channelTitle: id === 'PLsong' ? 'Song Channel' : 'Test Channel' }, contentDetails: { itemCount: 4 } })) });
  }
  if (name === 'playlistItems') return answer({ items: PLAYLISTS[u.searchParams.get('playlistId')!] });
  return answer({ items: u.searchParams.get('id')!.split(',').map(id => ({
    id, snippet: { categoryId: id.startsWith('song') ? '10' : '27' }, status: { embeddable: true, privacyStatus: id === 'private' ? 'private' : 'public' }, statistics: { viewCount: id === 'intro' ? '500' : '10' },
  })) });
}

const call = async (method: string, path: string, body?: unknown) => {
  const res = await fetch(base + '/api' + path, {
    method, body: body ? JSON.stringify(body) : undefined,
    headers: { Authorization: 'Bearer any', 'Content-Type': 'application/json' },
  });
  return { status: res.status, data: await res.json() as any };
};
const find = (q: string, exact = false) => call('POST', '/courses/search', { q, exact });
const count = async (table: string) => (await pool.query(`select count(*)::int as n from ${table}`)).rows[0].n;

before(async () => {
  if (skip) return;
  pool = new pg.Pool({ connectionString: URL_, max: 4 });
  await assertDisposableTestPool(pool, URL_);
  (await import('../src/db.js')).__setPoolForTests(pool);
  await (await import('./helpers/reset-integration-database.js')).resetIntegrationDatabase(pool);
  (await import('../src/services/youtube.js')).http.fetch = fakeFetch;
  user = (await pool.query('insert into auth.users(id, email, email_confirmed_at) values (gen_random_uuid(), $1, now()) returning id', ['search@test.dev'])).rows[0].id;
  await pool.query('update users set is_verified = true where id = $1', [user]).catch(() => {});
  const { createApp } = await import('../src/app.js');
  const fakes = (await import('./helpers/fakes.js')).makeFakes(pool);
  fakes.auth.verifyToken = async () => ({ id: user, email: 'search@test.dev' }) as any;
  server = createApp(fakes).listen(0);
  await new Promise(r => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => { if (!skip) await (await import('../src/services/course-search.js')).videosKept(); server?.close(); await pool?.end(); });
beforeEach(async () => {
  if (skip) return;
  await (await import('../src/services/course-search.js')).videosKept();
  await pool.query('truncate search_verdicts, course_searches, course_search_videos, course_search_log, youtube_search_log');
  await pool.query('delete from playlists where youtube_playlist_id is not null');
  searches = groqCalls = youtubeCalls = 0;
  groq = 'ok';
  quotaUsed = false;
  relevanceCalls = 0;
  relevance = 'ok';
  delete PLAYLISTS.PLsong;
});

test('matching compares whole words and common forms', async () => {
  const { matcher, subjectOf, youtubeQuery } = await import('../src/services/course-search.js');
  const os = matcher('Operating Systems');
  assert.equal(os.title('Operating System lecture 1'), true, 'singular and plural match');
  assert.equal(os.title('OS full course'), true, 'the usual abbreviation matches');
  assert.equal(os.title('Solar system'), false);
  assert.equal(matcher('augmented matrix').title('Augmented Matrices: Row Echelon Form'), true);
  assert.equal(matcher("Markov's").title('Vladi Markov - S tebe mi e'), true, 'a name alone still matches; the meaning is checked later');
  assert.equal(matcher("Markov's inequality").title('Markovs Inequality explained'), true, 'possessives match');
  assert.equal(youtubeQuery(subjectOf('Markov’s'), 'probability and statistics'), 'markov probability and statistics');
  assert.equal(matcher('C++').title('C programming'), false, 'C++ is not C');
  assert.equal(matcher('Java').title('JavaScript basics'), false, 'only whole words match');
  assert.deepEqual([youtubeQuery('augmented matrix', 'linear algebra'), youtubeQuery('deadlock', 'operating systems'), youtubeQuery('calculus', 'calculus')],
    ['augmented matrix', 'deadlock operating systems', 'calculus course lectures']);
});

test('a passing mention in a description is not a match', async () => {
  const { pickVideos } = await import('../src/services/course-search.js');
  const v = (id: string, title: string, description = '') => ({ id, title, description });
  const pick = (...playlists: any[]) => pickVideos('augmented matrix', playlists).map((p: any) => [p.title, p.videos.map((x: any) => x.id)]);
  const passing = { title: 'Matrices and Determinants', videos: [v('p1', 'Row echelon form', 'We put an augmented matrix into row echelon form')] };
  assert.deepEqual(pick(passing,
    { title: 'Augmented Matrices', videos: [v('a1', 'Pivot positions', 'Pivots of an augmented matrix'), v('a2', 'Inverse')] },
    { title: 'Matrices', videos: [v('m1', 'What is an augmented matrix?'), v('m2', 'Adding matrices', 'Next: augmented matrix')] },
  ), [['Augmented Matrices', ['a1']], ['Matrices', ['m1']]]);
  assert.deepEqual(pick(passing), [['Matrices and Determinants', ['p1']]], 'used only when no title matches anywhere');
});

test('keeps only matching videos and corrects spelling', { skip }, async () => {
  const found = await find('  Compilr   DESIGN ');
  assert.equal(found.status, 200, JSON.stringify(found.data));
  assert.equal(found.data.search, 'compiler design');
  assert.equal(found.data.corrected_from, 'Compilr DESIGN');
  assert.deepEqual(found.data.playlists.map((p: any) => [p.title, p.creator, p.video_count]),
    [['Compiler Design course', 'Test Channel', 2], ['Title PLone', 'Test Channel', 1]], 'a playlist without a match is skipped');

  const [mixed, one] = found.data.playlists;
  const ids = async (path: string) => (await call('GET', path)).data.lectures.map((l: any) => l.video_id);
  assert.deepEqual(await ids(`/playlists/${mixed.id}/lectures?search=compiler%20design`), ['c1', 'c2']);
  assert.deepEqual(await ids(`/playlists/${one.id}/lectures?search=compiler%20design`), ['one']);
  assert.equal((await ids(`/playlists/${mixed.id}/lectures`)).length, 3, 'without a search the whole playlist is shown');
});

test('verdicts and results are reused; the original text can be searched', { skip }, async () => {
  await find('compilr design');
  const calls = youtubeCalls;
  await find('COMPILR  design');
  await find('Compiler Design');
  assert.deepEqual([groqCalls, searches, youtubeCalls], [1, 1, calls], 'spaces, capitals and the corrected text need no new call');
  const exact = await find('compilr design', true);
  assert.deepEqual([exact.data.search, exact.data.corrected_from, exact.data.playlists.length], ['compilr design', null, 0]);
  assert.deepEqual([groqCalls, searches], [1, 2]);
  await find('compilr design', true);
  assert.equal(searches, 2, 'an empty result is saved too');
});

test('an invalid search never reaches YouTube or the daily count', { skip }, async () => {
  for (const q of ['funny cats', 'Funny  Cats', '12345']) {
    const r = await find(q);
    assert.deepEqual([r.status, r.data.error, r.data.code], [400, 'Invalid search', 'INVALID_SEARCH']);
  }
  assert.equal((await find('funny cats', true)).status, 400, 'searching the original text does not skip the check');
  assert.deepEqual([groqCalls, youtubeCalls, await count('course_search_log')], [1, 0, 0]);
});

test('without Groq the typed text is searched, unsaved and capped', { skip }, async () => {
  const typed: [typeof groq, string][] = [['limit', 'compilr design'], ['throw', 'graph theory']];
  for (const [mode, q] of typed) {
    groq = mode;
    const r = await find(q);
    assert.deepEqual([r.status, r.data.search, r.data.corrected_from, r.data.ready], [200, q, null, true]);
  }
  groq = 'garbage';
  const capped = await find('number theory');
  assert.deepEqual([capped.status, capped.data.ready, capped.data.playlists.length], [200, false, 0]);
  assert.doesNotMatch(JSON.stringify(capped.data), /limit/i);
  assert.equal(searches, 2);
  assert.equal(await count('search_verdicts'), 0);
  groq = 'ok';
  assert.equal((await find('number theory')).data.ready, true, 'checked searches are not capped');
});

test('the shared daily limit is silent and keeps saved results', { skip }, async () => {
  await find('compiler design');
  await pool.query(`insert into course_search_log(kind) select 'checked' from generate_series(1, 9)`);
  const blocked = await find('graph theory');
  assert.deepEqual([blocked.status, blocked.data.ready, searches], [200, false, 1]);
  assert.equal((await find('compiler design')).data.playlists.length, 2);
  await pool.query('truncate course_search_log');
  quotaUsed = true;
  const quota = await find('graph theory');
  assert.deepEqual([quota.status, quota.data.ready], [200, false], 'the YouTube quota error is not shown');
  await pool.query(`update course_searches set searched_at = now() - interval '26 days'`);
  assert.equal((await find('compiler design')).data.playlists.length, 2, 'older results stay while they cannot be refreshed');
});

test('preloading stops at its own limit and continues later', { skip }, async () => {
  const { ensureSearch, purgeCourseSearches } = await import('../src/services/course-search.js');
  const load = (s: string) => ensureSearch(s, s, 'preload', null);
  assert.deepEqual([await load('compiler design'), await load('graph theory'), await load('number theory')], [true, true, false]);
  assert.equal(searches, 2);
  await pool.query(`update course_search_log set created_at = now() - interval '25 hours'`);
  assert.deepEqual([await load('compiler design'), await load('number theory')], [true, true]);
  assert.equal(searches, 3, 'saved subjects are skipped on the next run');

  await pool.query(`update course_searches set searched_at = now() - interval '31 days' where search = 'compiler design'`);
  await purgeCourseSearches();
  assert.equal((await pool.query(`select 1 from course_search_videos where search = 'compiler design'`)).rowCount, 0);
  assert.equal(await count('course_searches'), 2);
});

test('a searched playlist opens without waiting for YouTube', { skip }, async () => {
  const [mixed] = (await find('compiler design')).data.playlists;
  await (await import('../src/services/course-search.js')).videosKept();
  const calls = youtubeCalls;
  const lectures = async (q = '') => (await call('GET', `/playlists/${mixed.id}/lectures${q}`)).data.lectures.map((l: any) => l.video_id);
  assert.deepEqual(await lectures('?search=compiler%20design'), ['c1', 'c2']);
  assert.deepEqual(await lectures(), ['intro', 'c1', 'c2'], 'in playlist order, without the private video');
  assert.equal(youtubeCalls, calls);
});

test('saving from a search keeps its name and only its videos', { skip }, async () => {
  const [mixed] = (await find('compiler design')).data.playlists;
  const folder = (await call('POST', '/playlist-folders', { name: 'Saved' })).data.id;
  const item = `/playlist-folders/${folder}/playlists/${mixed.id}`;
  const saved = async () => (await call('GET', '/playlist-folders')).data.find((f: any) => f.id === folder).playlists
    .map((p: any) => [p.id, p.title, p.playlist_title, p.search]);

  assert.equal((await call('PUT', item)).status, 200);
  assert.deepEqual(await saved(), [[mixed.id, 'Compiler Design course', 'Compiler Design course', null]], 'without a search nothing changes');
  assert.equal((await call('PUT', item, { search: 'compiler design' })).status, 200);
  assert.deepEqual(await saved(), [[mixed.id, 'compiler design', 'Compiler Design course', 'compiler design']], 'only the opened playlist, under the search name');
  assert.equal((await call('PUT', item, { search: 'Compiler Design' })).status, 200, 'saving it again is harmless');
  assert.equal((await call('PUT', item, { search: 'parsing' })).data.code, 'ALREADY_SAVED');

  await pool.query('truncate course_searches cascade');
  const kept = await call('GET', `/playlists/${mixed.id}/lectures?search=compiler%20design`);
  assert.deepEqual(kept.data.lectures.map((l: any) => l.video_id), ['c1', 'c2'], 'the same videos after the search itself has expired');
});

test('the folder edited last comes first', { skip }, async () => {
  const [mixed] = (await find('compiler design')).data.playlists;
  await pool.query('delete from playlist_folders');
  const add = async (name: string) => (await call('POST', '/playlist-folders', { name })).data.id;
  const [a, b] = [await add('A'), await add('B')];
  const order = async () => (await call('GET', '/playlist-folders')).data.map((f: any) => f.name).join('');
  assert.equal(await order(), 'BA');
  await call('PUT', `/playlist-folders/${a}/playlists/${mixed.id}`);
  assert.equal(await order(), 'AB', 'adding a playlist');
  await call('PUT', `/playlist-folders/${b}/playlists/${mixed.id}`);
  await call('PATCH', `/playlist-folders/${a}/playlists/${mixed.id}`, { favorite: true });
  assert.equal(await order(), 'AB', 'choosing a favourite');
  await call('DELETE', `/playlist-folders/${b}/playlists/${mixed.id}`);
  assert.equal(await order(), 'BA', 'removing a playlist');
  await pool.query('update playlist_folders set updated_at = null');
  await pool.query(`update playlist_folders set created_at = now() + interval '1 day' where name = 'A'`);
  assert.equal(await order(), 'AB', 'older folders use the dates they already have');
});

test('exploring a folder follows its name, otherwise what it holds', { skip }, async () => {
  const folder = async (name: string) => (await call('POST', '/playlist-folders', { name })).data.id;
  const explore = async (id: number) => (await call('GET', `/playlist-folders/${id}/explore`)).data;
  const titles = (r: any) => r.playlists.map((p: any) => p.title);

  const named = await explore(await folder('Compiler Design'));
  assert.deepEqual([named.ready, titles(named)], [true, ['Compiler Design course', 'Title PLone']]);
  assert.equal('search' in named.playlists[0], false, 'whole playlists under their own names');

  const other = await folder('My Stuff');
  assert.deepEqual(await explore(other), { ready: true, playlists: [] }, 'nothing to go by yet');
  await call('PUT', `/playlist-folders/${other}/playlists/${named.playlists[0].id}`);
  const before = searches;
  assert.deepEqual(titles(await explore(other)), ['Compiler Design course', 'Title PLone'], 'by the subject of the saved playlist');
  assert.equal(searches, before, 'saved results are reused');
  assert.equal((await call('GET', '/playlist-folders/999999/explore')).status, 404);
});

test('popular playlists lists every saved playlist once', { skip }, async () => {
  await find('compiler design');
  await find('graph theory');
  const list = (await call('GET', '/popular-playlists?all=1')).data;
  const saved = (await pool.query(`select count(distinct youtube_playlist_id)::int as n from playlists where youtube_playlist_id is not null and not unavailable`)).rows[0].n;
  assert.equal(list.length, saved);
  assert.equal(list[0].title, 'Compiler Design course', 'the most viewed first');
  assert.ok((await call('GET', '/popular-playlists')).data.length <= 24);
});

test('the book row only follows a book added during the visit', { skip }, async () => {
  const add = async (title: string, age: string) => {
    const id = (await pool.query(`insert into resources(type, title) values ('book', $1) returning id`, [title])).rows[0].id;
    await pool.query('insert into user_resources(user_id, resource_id, added_at) values ($1,$2, now() - $3::interval)', [user, id, age]);
    await pool.query('insert into book_subjects(book_title, subject) values ($1,$2) on conflict do nothing', [title.toLowerCase(), 'compiler design']);
  };
  await add('Old Dragon Book', '2 hours');
  assert.deepEqual((await call('GET', '/book-playlists?within=600')).data, { book: null, playlists: [] });
  assert.equal(youtubeCalls, 0, 'nothing is searched for an old book');
  assert.equal((await call('GET', '/book-playlists')).data.book, 'Old Dragon Book');
  await add('New Dragon Book', '1 minute');
  assert.equal((await call('GET', '/book-playlists?within=600')).data.book, 'New Dragon Book');
});

test('songs that share a name are left out, with and without the AI', { skip }, async () => {
  PLAYLISTS.PLsong = [video('song1', 'Compiler Design (official music video)')];
  const titles = async (q: string) => (await find(q)).data.playlists.map((p: any) => p.title);
  assert.deepEqual(await titles('compiler design'), ['Compiler Design course', 'Title PLone']);
  assert.equal(relevanceCalls, 1);
  await find('compiler design');
  assert.equal(relevanceCalls, 1, 'saved results are not checked again');

  await pool.query('truncate course_searches cascade');
  relevance = 'down';
  assert.deepEqual(await titles('compiler design'), ['Compiler Design course', 'Title PLone'], 'the YouTube category still removes it');
});

test('continue watching shows the last 8, or everything started', { skip }, async () => {
  const [mixed] = (await find('compiler design')).data.playlists;
  await pool.query(`insert into playlists(course_id, creator_id, title, url, youtube_playlist_id)
    select p.course_id, p.creator_id, 'Started ' || n, 'https://www.youtube.com/playlist?list=PLs' || n, 'PLs' || n
      from playlists p, generate_series(1, 10) n where p.id = $1`, [mixed.id]);
  await pool.query(`insert into video_progress(user_id, playlist_id, video_id) select $1, id, 'v' from playlists where title like 'Started %'`, [user]);
  assert.equal((await call('GET', '/continue-learning')).data.length, 8);
  assert.equal((await call('GET', '/continue-learning?all=1')).data.length, 10);
});

test('video lists are saved ahead: used playlists first, a few at a time, within the daily limit', { skip }, async () => {
  const { saveVideosAhead } = await import('../src/services/youtube.js');
  const [mixed] = (await find('compiler design')).data.playlists;
  await (await import('../src/services/course-search.js')).videosKept();
  await pool.query(`insert into playlists(course_id, creator_id, title, url, youtube_playlist_id, view_count)
    select p.course_id, p.creator_id, 'Ahead ' || n, 'https://www.youtube.com/playlist?list=PLa' || n, 'PLa' || n, n
      from playlists p, generate_series(1, 8) n where p.id = $1`, [mixed.id]);
  for (let n = 1; n <= 8; n++) PLAYLISTS['PLa' + n] = [video('a' + n, 'Lecture')];
  const ready = async () => (await pool.query(
    `select right(title, 1)::int as n from playlists p where title like 'Ahead %' and exists (select 1 from playlist_videos v where v.playlist_id = p.id) order by 1`)).rows.map(r => r.n);
  try {
    await pool.query(`insert into video_progress(user_id, playlist_id, video_id) select $1, id, 'a1' from playlists where title = 'Ahead 1'`, [user]);
    assert.equal(await saveVideosAhead(), 5);
    assert.deepEqual(await ready(), [1, 5, 6, 7, 8], 'the started one, then the most viewed');
    const id = (await pool.query(`select id from playlists where title = 'Ahead 8'`)).rows[0].id, calls = youtubeCalls;
    assert.deepEqual((await call('GET', `/playlists/${id}/lectures`)).data.lectures.map((l: any) => l.video_id), ['a8']);
    assert.equal(youtubeCalls, calls, 'its first opening does not ask YouTube');
    await pool.query(`insert into playlists(course_id, creator_id, title, url, youtube_playlist_id, videos_fetched_at)
      select p.course_id, p.creator_id, 'Full ' || n, 'https://www.youtube.com/playlist?list=PLf' || n, 'PLf' || n, now()
        from playlists p, generate_series(1, 100) n where p.id = $1`, [mixed.id]);
    assert.equal(await saveVideosAhead(), 0, 'the daily limit is reached');
    await pool.query(`update playlists set videos_fetched_at = now() - interval '2 days' where videos_fetched_at is not null`);
    assert.ok(await saveVideosAhead() >= 3);
    assert.deepEqual(await ready(), [1, 2, 3, 4, 5, 6, 7, 8]);
  } finally {
    for (let n = 1; n <= 8; n++) delete PLAYLISTS['PLa' + n];
  }
});
