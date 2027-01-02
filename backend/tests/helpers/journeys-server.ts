// The backend for the browser journeys: the real app on its own test database, with fake sign-in e-mails and file storage.
// Started by frontend/playwright.journeys.config.ts.
import { buildTestDatabase } from './build-test-database.js';

const name = 'studypath_journeys_test';
process.env.TEST_DATABASE_URL = await buildTestDatabase(name);
process.env.STUDYPATH_TEST_DB_CONFIRM = name;

const { startTestApp, useTestSettings } = await import('./test-app.js');
useTestSettings({ CORS_ORIGINS: process.env.JOURNEYS_WEB_ORIGIN ?? '' });
const app = await startTestApp({ port: Number(process.env.JOURNEYS_API_PORT) });

// One lecture for the question journey. Its videos count as already loaded, so YouTube is never asked.
await app.pool.query(`
  insert into courses(id, title, slug) overriding system value values (9001, 'Journey Course', 'journey-course');
  insert into creators(id, name) overriding system value values (9001, 'Journey Channel');
  insert into playlists(id, course_id, creator_id, title, url, youtube_playlist_id, fetched_at, videos_fetched_at, lesson_count)
    overriding system value values (9001, 9001, 9001, 'Journey Lectures', 'https://www.youtube.com/playlist?list=PLjourney', 'PLjourney', now(), now(), 1);
  insert into playlist_videos(playlist_id, video_id, title, position) values (9001, 'journeyvid1', 'Journey Lecture 1', 0);
`);
console.log(`Journeys backend ready on ${app.base}`);
