// The backend for the browser journeys: the real app on its own test database, with fake sign-in e-mails and file storage.
// Started by frontend/playwright.journeys.config.ts.
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { buildTestDatabase } from './build-test-database.js';

const name = 'studypath_journeys_test';
process.env.TEST_DATABASE_URL = await buildTestDatabase(name);
process.env.STUDYPATH_TEST_DB_CONFIRM = name;

// A stand-in for the AI company: it streams a fixed answer that repeats the question.
const ai = http.createServer((req, res) => {
  let text = '';
  req.on('data', chunk => { text += chunk; });
  req.on('end', () => {
    const body = JSON.parse(text || '{}');
    const question = String(body.messages?.at(-1)?.content ?? '').slice(-80);
    const words = ['Test tutor: ', 'you asked ', `"${question}"`];
    if (!body.stream) return void res.writeHead(200, { 'Content-Type': 'application/json' })
      .end(JSON.stringify({ choices: [{ message: { content: words.join('') }, finish_reason: 'stop' }] }));
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    for (const content of words) res.write(`data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`);
    res.end(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }] })}\n\ndata: [DONE]\n\n`);
  });
});
await new Promise<void>(resolve => { ai.listen(0, '127.0.0.1', resolve); });

const { startTestApp, useTestSettings } = await import('./test-app.js');
useTestSettings({
  CORS_ORIGINS: process.env.JOURNEYS_WEB_ORIGIN ?? '',
  AI_API_URL: `http://127.0.0.1:${(ai.address() as AddressInfo).port}/chat`, AI_API_KEY: 'test-key', AI_MAX_RETRIES: '0',
});
const app = await startTestApp({ port: Number(process.env.JOURNEYS_API_PORT) });

// One lecture for the question journey. Its videos count as already loaded, so YouTube is never asked.
await app.pool.query(`
  insert into courses(id, title, slug) overriding system value values (9001, 'Journey Course', 'journey-course');
  insert into creators(id, name) overriding system value values (9001, 'Journey Channel');
  insert into playlists(id, course_id, creator_id, title, url, youtube_playlist_id, fetched_at, videos_fetched_at, lesson_count)
    overriding system value values (9001, 9001, 9001, 'Journey Lectures', 'https://www.youtube.com/playlist?list=PLjourney', 'PLjourney', now(), now(), 2);
  insert into playlist_videos(playlist_id, video_id, title, position) values
    (9001, 'journeyvid1', 'Journey Lecture 1', 0), (9001, 'journeyvid2', 'Journey Lecture 2', 1);
`);
await app.signUp('journey_admin', { admin: true });
console.log(`Journeys backend ready on ${app.base}`);
