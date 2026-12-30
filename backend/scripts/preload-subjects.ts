// npm run courses:preload -> saves playlists for the subjects in scripts/basic-subjects.txt.
// Safe to stop and run again: subjects saved in the last 25 days are skipped, and only
// YOUTUBE_PRELOAD_DAILY searches are made per day. Run it again on later days to finish the list.
import { readFileSync } from 'node:fs';
import { config } from '../src/config.js';
import { closePool } from '../src/db.js';
import { ensureSearch, purgeCourseSearches, subjectOf, videosKept } from '../src/services/course-search.js';
import { saveVerdict } from '../src/services/search-check.js';
import { purgeStaleYouTubeData } from '../src/services/youtube.js';

try {
  if (!config.youtube.apiKey) throw new Error('YOUTUBE_API_KEY is not set in backend/.env');
  const subjects = readFileSync(new URL('./basic-subjects.txt', import.meta.url), 'utf8')
    .split(/\r?\n/).map(s => s.trim()).filter(s => s && !s.startsWith('#'));
  await purgeStaleYouTubeData();
  await purgeCourseSearches();
  let done = 0;
  for (const name of subjects) {
    const subject = subjectOf(name);
    if (!(await ensureSearch(subject, subject, 'preload', null))) {
      console.log(`\nToday's searches are used up. Run this again tomorrow to continue from "${name}".`);
      break;
    }
    await videosKept();
    // Subjects on this list need no AI check when a student searches for them.
    await saveVerdict(name, { isStudy: true, corrected: name, course: name });
    done += 1;
    console.log(`  \u2713 ${name}`);
  }
  console.log(`\n${done} of ${subjects.length} subjects are ready.`);
} catch (error) {
  console.error(`  \u2717 ${error instanceof Error ? error.message : 'Unknown error'}`);
  process.exitCode = 1;
} finally {
  await closePool();
}
