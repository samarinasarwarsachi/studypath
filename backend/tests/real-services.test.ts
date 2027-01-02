// Checks the REAL services with the keys in backend/.env. Nothing runs unless you name the service:
//   $env:TEST_REAL_SERVICES='ai,youtube'; npm run test:real-services
// Names: ai, course-ai, groq, youtube, giphy, supabase, storage, delivery, email   (or: all)
//   ai, course-ai, groq, youtube, giphy   one small request each; it counts towards the daily limits
//   supabase, storage, delivery           only look, nothing is changed
//   email                                 sends ONE real e-mail, to TEST_REAL_EMAIL_TO
// The real database is never used: its address is removed before the app's code is loaded.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

const chosen = new Set((process.env.TEST_REAL_SERVICES ?? '').split(',').map(name => name.trim().toLowerCase()).filter(Boolean));
const off = (name: string) => chosen.has(name) || chosen.has('all') ? false : `off: add "${name}" to TEST_REAL_SERVICES to run it`;
process.env.DATABASE_URL = '';
const settings = async () => (await import('../src/config.js')).config;
const need = (value: unknown, name: string) => assert.ok(value, `${name} is empty in backend/.env`);

test('real AI assistant answers a question', { skip: off('ai'), timeout: 60_000 }, async () => {
  const { ai } = await settings();
  need(ai.key && ai.url, 'AI_API_KEY or AI_API_URL');
  const { askAssistant, streamAssistant } = await import('../src/services/ai.js');
  const reply = await askAssistant({ question: 'What is 2 + 2? Answer with the number only.' }, { config: { maxRetries: 0 } } as any);
  assert.match(reply.answer, /4|four/i);
  let pieces = '';
  await streamAssistant({ question: 'What is 3 + 3? Answer with the number only.' }, text => { pieces += text; }, undefined, { config: { maxRetries: 0 } } as any);
  assert.match(pieces, /6|six/i);
});

test('real Courses AI recognises a study question', { skip: off('course-ai'), timeout: 30_000 }, async () => {
  need((await settings()).courseAi.key, 'COURSE_AI_API_KEY');
  const { checkQuestion } = await import('../src/services/question-check.js');
  assert.equal(await checkQuestion('Why does a compiler need a symbol table?'), true, 'null means the service could not be reached');
});

test('real Groq accepts the key and the model', { skip: off('groq'), timeout: 30_000 }, async () => {
  const { groq } = await settings();
  need(groq.key, 'GROQ_API_KEY');
  const res = await fetch('https://api.groq.com/openai/v1/models', { headers: { Authorization: `Bearer ${groq.key}` }, signal: AbortSignal.timeout(15_000) });
  assert.equal(res.status, 200);
  const models = ((await res.json()) as any).data.map((m: any) => m.id);
  assert.ok(models.includes(groq.model), `the model ${groq.model} no longer exists`);
});

test('real YouTube returns a playlist', { skip: off('youtube'), timeout: 30_000 }, async () => {
  need((await settings()).youtube.apiKey, 'YOUTUBE_API_KEY');
  const { youtube } = await import('../src/services/youtube.js');
  const found = await youtube('videos', { part: 'snippet', id: 'jNQXAC9IVRw' }); // the first video on YouTube; costs 1 of 10,000 daily units
  assert.equal(found.items[0].id, 'jNQXAC9IVRw');
});

test('real GIPHY finds GIFs that the chat accepts', { skip: off('giphy'), timeout: 30_000 }, async () => {
  await settings();
  need(process.env.GIPHY_API_KEY, 'GIPHY_API_KEY');
  const { default: express } = await import('express');
  const { default: gifRoutes } = await import('../src/routes/gifs.js');
  const server = express().use(gifRoutes()).listen(0, '127.0.0.1');
  try {
    await new Promise(resolve => server.once('listening', resolve));
    const res = await fetch(`http://127.0.0.1:${(server.address() as any).port}/gifs?q=study`);
    assert.equal(res.status, 200);
    const { items } = await res.json() as any;
    assert.ok(items.length > 0);
    for (const gif of items) assert.match(gif.url, /^https:\/\/media\d*\.giphy\.com\//);
  } finally { server.close(); }
});

test('real Supabase sign-in is reachable and refuses a wrong password', { skip: off('supabase'), timeout: 30_000 }, async () => {
  const { supabase } = await settings();
  need(supabase.url && supabase.anonKey, 'SUPABASE_URL or SUPABASE_ANON_KEY');
  const health = await fetch(`${supabase.url}/auth/v1/health`, { headers: { apikey: supabase.anonKey }, signal: AbortSignal.timeout(15_000) });
  assert.equal(health.status, 200);
  const { authService } = await import('../src/services/auth.js');
  await assert.rejects(authService.login({ email: `nobody-${randomUUID()}@example.com`, password: 'wrong-password' }), (error: any) => error.status === 401);
  assert.equal(await authService.verifyToken('not-a-real-token'), null);
});

test('real file storage accepts the keys', { skip: off('storage'), timeout: 30_000 }, async () => {
  const { storage } = await settings();
  const { getStorageAdapter } = await import('../src/services/storage.js');
  const adapter = getStorageAdapter(storage.provider as 'b2') as any;
  assert.ok(adapter.getObjectMetadata, `${storage.provider} has no read-only check`);
  assert.equal(await adapter.getObjectMetadata(`studypath-storage-verification/${randomUUID()}.bin`), null, 'a file that does not exist');
});

test('real file delivery refuses links that were not signed', { skip: off('delivery'), timeout: 30_000 }, async () => {
  const { cloudflare } = await settings();
  need(cloudflare.fileDomain, 'CLOUDFLARE_FILE_DOMAIN');
  for (const path of ['/file/1', '/file/1?t=fake.signature']) {
    const res = await fetch(cloudflare.fileDomain + path, { signal: AbortSignal.timeout(15_000) });
    assert.ok([400, 401, 403, 404].includes(res.status), `${path} answered ${res.status}`);
  }
});

test('real e-mail is accepted for sending', { skip: off('email'), timeout: 30_000 }, async () => {
  const { email } = await settings();
  const to = process.env.TEST_REAL_EMAIL_TO;
  assert.ok(to, 'set TEST_REAL_EMAIL_TO to your own address');
  need(email.brevoApiKey && email.fromAddress, 'BREVO_API_KEY or STUDYPATH_EMAIL_FROM');
  const { createBrevoMailer } = await import('../src/services/email.js');
  const send = createBrevoMailer({ apiKey: email.brevoApiKey, fromAddress: email.fromAddress, fromName: email.fromName });
  await send(to, { subject: 'StudyPath test e-mail', html: '<p>The StudyPath e-mail test works.</p>', text: 'The StudyPath e-mail test works.' });
});
