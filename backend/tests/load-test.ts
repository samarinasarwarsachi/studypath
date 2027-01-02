// npm run test:load -> many students using the app at the same time, on this computer only.
// It builds its own database with a realistic amount of data. Change the size with LOAD_STUDENTS and LOAD_SECONDS.
// The numbers depend on the computer: compare runs on the same one, they do not predict the live server.
import { performance } from 'node:perf_hooks';
import { buildTestDatabase, dropTestDatabase } from './helpers/build-test-database.js';

const STUDENTS = Math.min(200, Number(process.env.LOAD_STUDENTS) || 50);
const SECONDS = Math.min(300, Number(process.env.LOAD_SECONDS) || 20);
const SLOW_MS = 1000; // 95 of 100 requests must be faster than this
const NAME = 'studypath_load_test';

process.env.TEST_DATABASE_URL = await buildTestDatabase(NAME);
process.env.STUDYPATH_TEST_DB_CONFIRM = NAME;
const { fileForm, startTestApp, uniquePdf, useTestSettings } = await import('./helpers/test-app.js');
useTestSettings();
const app = await startTestApp();
const problems: string[] = [];
const check = (good: boolean, text: string) => { console.log(`${good ? 'OK  ' : 'FAIL'}  ${text}`); if (!good) problems.push(text); };

try {
  const students = [];
  for (let i = 0; i < STUDENTS; i++) students.push(await app.signUp(`load_${i}`));
  const partner = (i: number) => students[i ^ 1] ?? students[0];
  for (let i = 0; i + 1 < STUDENTS; i += 2) await app.connect(students[i], students[i + 1]);
  await Promise.all(students.slice(0, 10).map(s => app.ok(200, 'PATCH', '/me', { token: s.token, body: { sharing: true } })));
  // History: 400 messages in every chat and 60 notes for every student.
  await app.pool.query(`insert into messages(conversation_id, sender_id, body, created_at)
    select c.id, case when n % 2 = 0 then c.user_low_id else c.user_high_id end, 'Old message ' || n || ' about compilers', now() - n * interval '1 minute'
      from conversations c, generate_series(1, 400) n`);
  await app.pool.query(`insert into note_collections(user_id, course_code) select id, 'History' from users`);
  await app.pool.query(`insert into notes(collection_id, title, lecture_no, paper, paper_color, content)
    select c.id, 'Old note ' || n, n, 'plain', '#FFFFFF', '' from note_collections c, generate_series(1, 60) n`);
  await app.pool.query('analyze');
  console.log(`${STUDENTS} students are ready. Using the app for ${SECONDS} seconds...`);

  const times = new Map<string, number[]>();
  const failures: string[] = [];
  let sent = 0;
  const step = async (name: string, method: string, path: string, token: string, body?: unknown) => {
    const from = performance.now();
    const r = await app.call(method, path, { token, body }).catch(error => ({ status: 0, data: { error: String(error) } }));
    times.set(name, [...(times.get(name) ?? []), performance.now() - from]);
    if (r.status < 200 || r.status > 299) failures.push(`${name}: ${r.status} ${r.data?.error ?? ''}`);
    return r.status;
  };
  const until = Date.now() + SECONDS * 1000;
  const pause = () => new Promise(resolve => setTimeout(resolve, 100 + Math.random() * 400));
  await Promise.all(students.map(async ({ token }, i) => {
    const chat = partner(i).id;
    for (let round = 0; Date.now() < until; round++) {
      await step('open home', 'GET', '/me', token); await pause();
      await step('open inbox', 'GET', '/inbox', token);
      await step('open chat', 'GET', `/messages/${chat}`, token); await pause();
      if (await step('send message', 'POST', `/messages/${chat}`, token, { body: `load message ${i}-${round}` }) === 201) sent++;
      await step('search chat', 'GET', `/conversations/${chat}/search?q=compilers`, token); await pause();
      await step('list notes', 'GET', '/notes', token);
      await step('find books', 'GET', '/items/search?kind=book&q=compilers', token); await pause();
      await step('notifications', 'GET', '/notifications', token); await pause();
    }
  }));

  const percentile = (list: number[], p: number) => Math.round([...list].sort((a, b) => a - b)[Math.min(list.length - 1, Math.floor(list.length * p))]);
  console.log('\nAction           Requests   Usual ms   Slowest 5% ms');
  for (const [name, list] of times) console.log(`${name.padEnd(16)} ${String(list.length).padStart(8)} ${String(percentile(list, 0.5)).padStart(10)} ${String(percentile(list, 0.95)).padStart(15)}`);
  const all = [...times.values()].flat();
  console.log(`\n${all.length} requests, ${Math.round(all.length / SECONDS)} per second`);
  check(failures.length === 0, `no request failed${failures.length ? `: ${failures.length} did, first: ${failures[0]}` : ''}`);
  for (const [name, list] of times) if (percentile(list, 0.95) > SLOW_MS) check(false, `"${name}" is slower than ${SLOW_MS} ms for 5% of requests`);
  const stored = (await app.pool.query(`select count(*)::int as n from messages where body like 'load message %'`)).rows[0].n;
  check(stored === sent, `every sent message was stored once (${stored} of ${sent})`);

  // Many actions at exactly the same moment must not mix up the data.
  const one = students[0];
  const made = await Promise.all(Array.from({ length: 30 }, () => app.call('POST', '/notes', { token: one.token, body: { collection: 'Same moment' } })));
  const numbers = new Set(made.map(r => r.data.lecture_no));
  check(made.every(r => r.status === 201) && numbers.size === 30, `30 notes made at once get 30 different lecture numbers (${numbers.size})`);
  const bytes = uniquePdf();
  const uploads = await Promise.all(students.slice(0, 20).map((s, i) => app.call('POST', '/notes/upload', { token: s.token, form: fileForm(`copy-${i}.pdf`, bytes, { collection: 'Same file' }) })));
  const bad = uploads.find(r => r.status !== 201);
  check(!bad, `20 students upload the same file at once${bad ? `: ${bad.status} ${JSON.stringify(bad.data)}` : ''}`);
  const names = await Promise.all(students.slice(0, 20).map(async s => (await app.ok(200, 'GET', '/notes?collection=Same%20file', { token: s.token }))[0]?.title));
  check(names.every((name, i) => name === `copy-${i}`), 'and everyone keeps their own file name');
} finally {
  await app.close();
  await dropTestDatabase(NAME);
}
console.log(problems.length ? `\nLoad test failed: ${problems.length} problem(s)` : '\nLoad test passed');
process.exitCode = problems.length ? 1 : 0;
