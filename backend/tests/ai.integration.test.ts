// AI integration tests: real Express app + REAL PostgreSQL (a THROWAWAY test database, never production), with Supabase
// Auth/Storage replaced by in-memory fakes and Gemini replaced by a tiny fake server. Run with:
//   TEST_DATABASE_URL=postgresql://user:pass@127.0.0.1:5432/sp_test npm test
// WARNING: this file deletes every user in the database it is pointed at.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import pg from 'pg';
import type { AddressInfo } from 'node:net';
import type { makeFakes } from './helpers/fakes.js';

const URL = process.env.TEST_DATABASE_URL;
const skip = URL ? false : 'set TEST_DATABASE_URL to run integration tests';

// A tiny OpenAI-compatible server so the assistant's success path is tested without a real key.
let aiServer, aiHits = 0, aiFail = false, aiCutStream = false;
const aiBodies: any[] = []; // every request body the fake provider received (system prompt included)
if (!skip) {
  aiServer = http.createServer((req, res) => {
    aiHits++;
    let raw = '';
    req.on('data', chunk => { raw += chunk; });
    req.on('end', () => {
      let body: any = {};
      try { body = JSON.parse(raw); } catch { /* not JSON */ }
      aiBodies.push(body);
      if (aiFail) { res.writeHead(500); return res.end('{}'); }
      if (body.stream) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'Streamed ' } }] })}\n\n`);
        if (aiCutStream) return res.end();           // connection drops: no finish_reason, no [DONE]
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'answer' }, finish_reason: 'stop' }] })}\n\n`);
        return res.end('data: [DONE]\n\n');
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: 'Bayes theorem relates conditional probabilities.' } }] }));
    });
  });
  await new Promise<void>(r => aiServer.listen(0, '127.0.0.1', r));
  process.env.AI_API_URL = `http://127.0.0.1:${(aiServer.address() as AddressInfo).port}/chat`;
  process.env.AI_API_KEY = 'test-key'; process.env.AI_DAILY_LIMIT = '3'; process.env.AI_SUMMARY_EVERY_MESSAGES = '4';
  process.env.CHAT_ENCRYPTION_KEYS = `v1:${randomBytes(32).toString('base64')}`;
  process.env.CHAT_ENCRYPTION_ACTIVE_VERSION = 'v1';
  process.env.NODE_ENV = 'test'; process.env.DATABASE_URL = URL; process.env.DATABASE_SSL = 'false';
}

let base: string, server: http.Server, pool: pg.Pool, fakes: ReturnType<typeof makeFakes>;

async function call(method: string, path: string, { token, body, form }: { token?: string; body?: Record<string, unknown>; form?: BodyInit } = {}) {
  const headers: Record<string, string> = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body) headers['Content-Type'] = 'application/json';
  const res = await fetch(base + '/api' + path, { method, headers, body: form ?? (body ? JSON.stringify(body) : undefined) });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

async function signUp(name: string, { admin = false }: { admin?: boolean } = {}) {
  const email = `${name}@test.dev`;
  let r = await call('POST', '/auth/register', { body: { username: name, email, password: 'passw0rdX!' } });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  const beforeVerify = await pool.query('select is_verified from users where email=$1', [email]);
  assert.equal(beforeVerify.rows[0].is_verified, false);
  assert.ok(fakes.otpRequests.some(otp => otp.email === email && otp.type === 'signup' && /^\d{6}$/.test(otp.code)));
  r = await call('POST', '/auth/login', { body: { email, password: 'passw0rdX!' } });
  assert.equal(r.status, 403, 'login before verification must be refused');
  assert.equal(r.data.error, 'Please verify your e-mail first');
  r = await call('POST', '/auth/verify', { body: { email, code: '123456' } });
  assert.equal(r.status, 200);
  const afterVerify = await pool.query('select is_verified from users where email=$1', [email]);
  assert.equal(afterVerify.rows[0].is_verified, true);
  r = await call('POST', '/auth/login', { body: { email, password: 'passw0rdX!' } });
  assert.equal(r.status, 200);
  if (admin) await pool.query(`update users set role='admin' where email=$1`, [email]);
  const me = (await call('GET', '/me', { token: r.data.token })).data;
  return { token: r.data.token, refresh: r.data.refresh_token, id: me.id, email, me };
}

before(async () => {
  if (skip) return;
  pool = new pg.Pool({ connectionString: URL, max: 4 });
  const { __setPoolForTests } = await import('../src/db.js');
  __setPoolForTests(pool);
  // audit_logs / user_sanctions use ON DELETE RESTRICT on purpose (history must outlive admins): clear them first
  await pool.query('delete from audit_logs'); await pool.query('delete from user_sanctions');
  await pool.query(`delete from courses where slug like 'compiler-design%'`);
  await pool.query('delete from auth.users');                       // cascades through the whole app schema
  await pool.query('delete from resources'); await pool.query('delete from files'); // shared tables are not owned by one user
  const { createApp } = await import('../src/app.js');
  const { makeFakes } = await import('./helpers/fakes.js');
  fakes = makeFakes(pool);
  server = createApp(fakes).listen(0);
  await new Promise(r => server.once('listening', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => { server?.close(); aiServer?.close(); await pool?.end(); });

// ======================================================================================================
// AI subsystem: teaching modes, preferences, rolling summary, streaming completion. Fake Gemini (see top).
// ======================================================================================================
const systemOf = (b: any) => String(b?.messages?.[0]?.content ?? '');
const isSummaryCall = (b: any) => systemOf(b).startsWith('You maintain a rolling summary');
const lastChat = () => [...aiBodies].reverse().find(b => !isSummaryCall(b));
/** One chat turn with a fresh daily quota (these tests are about behaviour, not the quota; the regression test checks that). */
async function ask(user: { id: string; token: string }, body: Record<string, unknown>) {
  await pool.query('delete from ai_usage_daily where user_id=$1', [user.id]);
  return call('POST', '/ai', { token: user.token, body });
}
async function streamAsk(user: { id: string; token: string }, body: Record<string, unknown>) {
  const res = await fetch(base + '/api/ai/stream', { method: 'POST', headers: { Authorization: `Bearer ${user.token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const text = await res.text();
  const events = text.split('\n\n').filter(Boolean).map(block => ({
    event: /^event: (.+)$/m.exec(block)?.[1], data: JSON.parse(/^data: (.+)$/m.exec(block)?.[1] ?? 'null'),
  }));
  return { status: res.status, events, text };
}
const conversationRow = async (id: number) => (await pool.query('select * from ai_conversations where id=$1', [id])).rows[0];
const messageCount = async (userId: string) => (await pool.query('select count(*)::int n from ai_messages m join ai_conversations c on c.id=m.conversation_id where c.user_id=$1', [userId])).rows[0].n;

/** Inserts n encrypted messages straight into a conversation (what earlier turns would have left behind). */
async function seedMessages(conversationId: number, n: number): Promise<number[]> {
  const { encryptChatContent } = await import('../src/services/chat-crypto.js');
  const ids: number[] = [];
  for (let i = 0; i < n; i++) {
    const role = i % 2 === 0 ? 'user' : 'assistant';
    const id = Number((await pool.query(`select nextval(pg_get_serial_sequence('ai_messages','id')) id`)).rows[0].id);
    const e = encryptChatContent(`seed message ${ids.length}`, undefined, undefined, { kind: 'message', conversationId, messageId: id, role });
    await pool.query(
      `insert into ai_messages(id, conversation_id, role, encrypted_content, nonce, authentication_tag, encryption_version, aad_version)
       overriding system value values ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [id, conversationId, role, e.encrypted_content, e.nonce, e.authentication_tag, e.encryption_version, e.aad_version]);
    ids.push(id);
  }
  return ids;
}

test('AI regression: new and existing conversations, persistence, ownership, failures, quota, deletion, streaming', { skip }, async () => {
  const a = await signUp('aireg'), b = await signUp('aireg2');
  assert.equal((await call('POST', '/ai', { token: a.token, body: { question: '' } })).status, 400);

  // a brand-new conversation without any mode behaves exactly as before and reports the default mode
  const first = await call('POST', '/ai', { token: a.token, body: { question: "Explain Bayes's theorem", history: [{ role: 'user', content: 'ignored client history' }] } });
  assert.equal(first.status, 200); assert.match(first.data.answer, /Bayes/); assert.equal(first.data.teaching_mode, 'learn');
  const id = first.data.conversation_id;
  assert.match(systemOf(lastChat()), /Mode: LEARN/);
  assert.doesNotMatch(systemOf(lastChat()), /TITLE:/);
  assert.ok(!lastChat().messages.some((m: any) => m.content === 'ignored client history'), 'client-supplied history is still ignored');
  const stored = await pool.query('select encrypted_content, nonce, authentication_tag, encryption_version from ai_messages where conversation_id=$1 order by id', [id]);
  assert.equal(stored.rowCount, 2);
  assert.ok(stored.rows.every(m => m.nonce.length === 12 && m.authentication_tag.length === 16 && !m.encrypted_content.includes(Buffer.from('Bayes'))));
  const got = await call('GET', `/ai/conversations/${id}`, { token: a.token });
  assert.equal(got.data.messages[0].content, "Explain Bayes's theorem"); assert.equal(got.data.teaching_mode, 'learn');
  assert.equal((await call('PATCH', `/ai/conversations/${id}`, { token: a.token, body: { title: 'Bayes review' } })).data.title, 'Bayes review');

  // a conversation created before this feature existed (row without any of the new values) still works
  const legacy = (await pool.query(`insert into ai_conversations(user_id, title) values ($1, 'Old chat') returning id`, [a.id])).rows[0].id;
  assert.equal((await conversationRow(legacy)).teaching_mode, 'learn');
  const cont = await ask(a, { question: 'continue please', conversation_id: legacy });
  assert.equal(cont.status, 200); assert.equal(cont.data.conversation_id, legacy);
  assert.equal((await call('GET', '/ai/conversations', { token: a.token })).data.length, 2);

  // ownership
  assert.equal((await call('GET', `/ai/conversations/${id}`, { token: b.token })).status, 404);
  assert.equal((await call('PATCH', `/ai/conversations/${id}`, { token: b.token, body: { title: 'x' } })).status, 404);
  assert.equal((await call('POST', '/ai', { token: b.token, body: { question: 'not yours', conversation_id: id } })).status, 404);
  assert.equal((await call('POST', '/ai', { token: b.token, body: { question: 'not yours', conversation_id: id, mode: 'hint' } })).status, 404);
  assert.equal((await call('DELETE', `/ai/conversations/${id}`, { token: b.token })).status, 404);

  // provider failure: nothing stored, quota given back
  const before = await messageCount(a.id);
  await pool.query('delete from ai_usage_daily where user_id=$1', [a.id]);
  aiFail = true;
  const f = await call('POST', '/ai', { token: a.token, body: { question: 'again', conversation_id: id } });
  aiFail = false;
  assert.equal(f.status, 503); assert.match(f.data.error, /unavailable/);
  assert.equal(await messageCount(a.id), before);
  assert.equal((await pool.query('select coalesce(sum(request_count),0)::int n from ai_usage_daily where user_id=$1', [a.id])).rows[0].n, 0);

  // daily limit (3) still enforced, and the money reservation is settled
  await pool.query('delete from ai_usage_daily where user_id=$1', [a.id]);
  for (const q of ['one', 'two', 'three']) assert.equal((await call('POST', '/ai', { token: a.token, body: { question: q } })).status, 200);
  assert.equal((await call('POST', '/ai', { token: a.token, body: { question: 'four' } })).status, 429);
  assert.equal((await pool.query(`select count(*)::int n from ai_requests where user_id=$1 and state='reserved'`, [a.id])).rows[0].n, 0, 'no reservation is left open');

  // streaming: same contract (delta... then done), saved as complete; a dropped connection is an error and is not saved
  await pool.query('delete from ai_usage_daily where user_id=$1', [a.id]);
  const ok = await streamAsk(a, { question: 'stream me', conversation_id: id, mode: 'code' });
  assert.deepEqual(ok.events.map(e => e.event), ['delta', 'delta', 'done']);
  assert.equal(ok.events.at(-1).data.answer, 'Streamed answer'); assert.equal(ok.events.at(-1).data.teaching_mode, 'code');
  const n = await messageCount(a.id);
  await pool.query('delete from ai_usage_daily where user_id=$1', [a.id]);
  aiCutStream = true;
  const cut = await streamAsk(a, { question: 'cut me', conversation_id: id });
  aiCutStream = false;
  assert.deepEqual(cut.events.map(e => e.event), ['delta', 'error']);
  assert.equal(await messageCount(a.id), n, 'an interrupted answer is never persisted as a finished one');
  assert.equal((await pool.query('select coalesce(sum(request_count),0)::int n from ai_usage_daily where user_id=$1', [a.id])).rows[0].n, 0, 'and the quota is refunded');
  assert.equal(JSON.stringify(cut.events).includes('fake'), false);

  // deletion
  assert.equal((await call('DELETE', `/ai/conversations/${id}`, { token: a.token })).status, 200);
  assert.equal((await pool.query('select count(*)::int n from ai_messages where conversation_id=$1', [id])).rows[0].n, 0);
  assert.equal((await call('DELETE', '/ai/conversations', { token: a.token, body: { confirm: true } })).status, 200);
  assert.equal(await messageCount(a.id), 0);
});

test('AI teaching modes: validation, default, hint progression, practice continuity, mode switch', { skip }, async () => {
  const u = await signUp('aimodes');
  for (const mode of ['cheat', 5, '', {}, ['hint']]) {
    assert.equal((await call('POST', '/ai', { token: u.token, body: { question: 'hi', mode } })).status, 400, `mode ${JSON.stringify(mode)}`);
  }
  assert.equal(await messageCount(u.id), 0, 'rejected requests stored nothing');
  assert.equal((await ask(u, { question: 'null mode is the same as no mode', mode: null })).data.teaching_mode, 'learn');

  // HINT: first message opens a problem, "another hint" continues it, an unrelated long question starts a new one
  const h1 = await ask(u, { question: 'Find the median of 3, 1, 2', mode: 'hint' });
  assert.equal(h1.status, 200); const hid = h1.data.conversation_id;
  assert.match(systemOf(lastChat()), /Mode: HINT[\s\S]*new problem\. Give hint number 1/);
  let row = await conversationRow(hid);
  assert.equal(row.teaching_mode, 'hint'); assert.equal(row.session_turns, 1); assert.equal(row.session_anchor_id, h1.data.user_message_id);
  await ask(u, { question: 'another hint please', conversation_id: hid });                    // no mode: the conversation stays in hint mode
  assert.match(systemOf(lastChat()), /Hints already given for it: 1[\s\S]*hint number 2[\s\S]*Find the median of 3, 1, 2/);
  assert.ok(lastChat().messages.some((m: any) => m.content === 'Find the median of 3, 1, 2'), 'the earlier problem message is still in the recent history');
  row = await conversationRow(hid); assert.equal(row.session_turns, 2); assert.equal(row.session_anchor_id, h1.data.user_message_id);
  await ask(u, { question: 'still stuck, one more clue', conversation_id: hid });
  assert.match(systemOf(lastChat()), /Hints already given for it: 2[\s\S]*hint number 3/);
  const fresh = 'Write a C++ function that reverses a singly linked list in place and explain its complexity, here is my plan so far. '.repeat(3);
  const h4 = await ask(u, { question: fresh, conversation_id: hid });
  assert.match(systemOf(lastChat()), /new problem\. Give hint number 1/);
  row = await conversationRow(hid); assert.equal(row.session_turns, 1); assert.equal(row.session_anchor_id, h4.data.user_message_id);

  // PRACTICE: the session (topic request + turn count) survives across messages; answers need no mode in the request
  const p1 = await ask(u, { question: 'Quiz me on stacks', mode: 'practice' }); const pid = p1.data.conversation_id;
  assert.match(systemOf(lastChat()), /Mode: PRACTICE[\s\S]*new session\. Ask the first question/);
  await ask(u, { question: 'B: last in first out', conversation_id: pid });
  assert.match(systemOf(lastChat()), /Turns completed so far: 1[\s\S]*Quiz me on stacks/);
  assert.ok(lastChat().messages.some((m: any) => m.role === 'assistant'), 'the question that is being answered is in the recent history');
  await ask(u, { question: 'next question', conversation_id: pid });
  assert.match(systemOf(lastChat()), /Turns completed so far: 2/);
  assert.equal((await conversationRow(pid)).session_turns, 3);

  // switching mode: new session state, mode remembered, API reports it
  const sw = await ask(u, { question: 'int x = 5; int *p = &x;', conversation_id: pid, mode: 'code' });
  assert.equal(sw.data.teaching_mode, 'code'); assert.match(systemOf(lastChat()), /Mode: CODE EXPLANATION/); assert.ok(!systemOf(lastChat()).includes('Practice session'));
  row = await conversationRow(pid); assert.equal(row.teaching_mode, 'code'); assert.equal(row.session_anchor_id, null); assert.equal(row.session_turns, 0);
  await ask(u, { question: 'and what is *p?', conversation_id: pid });
  assert.match(systemOf(lastChat()), /Mode: CODE EXPLANATION/, 'a request without a mode keeps the conversation mode');
  assert.equal((await call('GET', `/ai/conversations/${pid}`, { token: u.token })).data.teaching_mode, 'code');
  assert.ok((await call('GET', '/ai/conversations', { token: u.token })).data.every((c: any) => ['learn', 'hint', 'practice', 'code'].includes(c.teaching_mode)));
  // returning to practice starts a NEW session
  await ask(u, { question: 'quiz me on pointers', conversation_id: pid, mode: 'practice' });
  assert.match(systemOf(lastChat()), /new session/);
});

test('AI preferences: defaults, update, validation, ownership, reset, and effect on the prompt', { skip }, async () => {
  const a = await signUp('aiprefa'), b = await signUp('aiprefb');
  assert.equal((await call('GET', '/ai/preferences')).status, 401);
  const defaults = { explanationLevel: 'intermediate', responseStyle: 'step_by_step', preferredLanguage: 'Auto' };
  assert.deepEqual((await call('GET', '/ai/preferences', { token: a.token })).data, defaults);   // existing users: no row needed

  const put = await call('PUT', '/ai/preferences', { token: a.token, body: { explanationLevel: 'advanced', preferredLanguage: 'Bangla' } });
  assert.equal(put.status, 200); assert.deepEqual(put.data, { explanationLevel: 'advanced', responseStyle: 'step_by_step', preferredLanguage: 'Bangla' });
  assert.deepEqual((await call('GET', '/ai/preferences', { token: a.token })).data, put.data);

  for (const bad of [{ explanationLevel: 'expert' }, { responseStyle: 'poetry' }, { preferredLanguage: 'French' }, 'beginner', []]) {
    assert.equal((await call('PUT', '/ai/preferences', { token: a.token, body: bad as any })).status, 400, JSON.stringify(bad));
  }
  assert.deepEqual((await call('GET', '/ai/preferences', { token: a.token })).data, put.data, 'invalid updates change nothing');

  // ownership: another student neither sees nor changes them, and cannot target them with a user id
  assert.deepEqual((await call('GET', '/ai/preferences', { token: b.token })).data, defaults);
  await call('PUT', '/ai/preferences', { token: b.token, body: { responseStyle: 'concise', user_id: a.id } });
  assert.equal((await call('GET', '/ai/preferences', { token: a.token })).data.responseStyle, 'step_by_step');
  assert.equal((await call('GET', '/ai/preferences', { token: b.token })).data.responseStyle, 'concise');
  assert.equal((await pool.query('select count(*)::int n from ai_preferences')).rows[0].n >= 2, true);

  // preferences reach Gemini's system prompt, different students get different instructions
  await ask(a, { question: 'Explain recursion' });
  assert.match(systemOf(lastChat()), /advanced - assume a strong background[\s\S]*Reply language: Bangla/);
  await ask(b, { question: 'Explain recursion' });
  assert.match(systemOf(lastChat()), /intermediate[\s\S]*concise - the answer and the key reason only[\s\S]*Reply language: the language of the student's latest message/);

  // reset to default
  assert.deepEqual((await call('DELETE', '/ai/preferences', { token: a.token })).data, defaults);
  assert.deepEqual((await call('GET', '/ai/preferences', { token: a.token })).data, defaults);
  assert.equal((await pool.query('select count(*)::int n from ai_preferences where user_id=$1', [a.id])).rows[0].n, 0);
  await ask(a, { question: 'Explain recursion' });
  assert.match(systemOf(lastChat()), /intermediate - assume a basic university background/);
});

test('AI summary: generated from old messages, encrypted, combined with recent messages, safe under failure, races and deletion', { skip }, async () => {
  const { updateSummary } = await import('../src/services/ai-summary.js');
  const { encryptSummary, readSummary } = await import('../src/services/ai-store.js');
  const u = await signUp('aisum'), other = await signUp('aisum2');
  const created = await ask(u, { question: 'seed question' }); const id = created.data.conversation_id;
  const ids = await seedMessages(id, 14);                                  // 16 messages in total; the newest 6 are the "recent window"
  const allIds = (await pool.query('select id from ai_messages where conversation_id=$1 order by id', [id])).rows.map(r => Number(r.id));
  const q = (sql: string, p: unknown[] = []) => pool.query(sql, p);
  const spendCount = async () => Number((await q('select coalesce(sum(request_count),0) n from ai_spend_daily')).rows[0].n);
  const userCount = async () => Number((await q('select coalesce(sum(request_count),0) n from ai_usage_daily where user_id=$1', [u.id])).rows[0].n);
  const seen: { prev: string | null; n: number }[] = [];
  const summarizer = (text: string) => async (prev: string | null, transcript: unknown[]) => { seen.push({ prev, n: transcript.length }); return { summary: text }; };

  // 1. generation: 10 old messages are summarised, stored encrypted, quota of the student untouched, global request counted
  const quotaBefore = await userCount(), spendBefore = await spendCount();
  assert.equal(await updateSummary(id, u.id, summarizer('- Student is learning stacks in C++')), 'updated');
  assert.deepEqual(seen[0], { prev: null, n: 10 });
  let row = await conversationRow(id);
  assert.equal(row.summary_through_id, allIds[9]);
  assert.equal(readSummary(row), '- Student is learning stacks in C++');
  assert.ok(!Buffer.from(row.encrypted_summary).includes(Buffer.from('stacks')), 'the summary is stored encrypted');
  assert.equal(await userCount(), quotaBefore, 'background summaries never use the student\'s own question quota');
  assert.equal(await spendCount(), spendBefore + 1, 'but they do count as a provider request against the global limit');
  assert.equal((await q(`select count(*)::int n from ai_requests where user_id=$1 and state='reserved'`, [u.id])).rows[0].n, 0);

  // 2. retrieval + combination with recent messages in the next prompt
  assert.equal((await ask(u, { question: 'continue with queues', conversation_id: id })).status, 200);
  assert.match(systemOf(lastChat()), /earlier part of this conversation[\s\S]*Student is learning stacks in C\+\+/);
  assert.ok(lastChat().messages.some((m: any) => m.content === 'seed message 13'), 'recent messages are still sent next to the summary');
  await new Promise(r => setTimeout(r, 400)); // let the background check scheduled by that turn finish
  assert.equal(await updateSummary(id, u.id, summarizer('should not run')), 'skipped', 'too few new old messages: no extra provider call');

  // 3. update merges the previous summary
  await seedMessages(id, 8);
  assert.equal(await updateSummary(id, u.id, summarizer('- stacks and queues')), 'updated');
  assert.equal(seen.at(-1)!.prev, '- Student is learning stacks in C++');
  row = await conversationRow(id); assert.equal(readSummary(row), '- stacks and queues'); const through = row.summary_through_id;

  // 4. failure leaves everything as it was and does not throw; chat keeps working
  await seedMessages(id, 8);
  const failures = (await q(`select count(*)::int n from ai_requests where state='refunded'`)).rows[0].n;
  assert.equal(await updateSummary(id, u.id, async () => { throw new Error('provider down'); }), 'failed');
  row = await conversationRow(id); assert.equal(readSummary(row), '- stacks and queues'); assert.equal(row.summary_through_id, through);
  assert.equal((await q(`select count(*)::int n from ai_requests where state='refunded'`)).rows[0].n, failures + 1);

  // 5. concurrency: a second job for the same conversation is refused; an older/slower job cannot overwrite a newer summary
  let release!: () => void;
  const gate = new Promise<void>(r => { release = r; });
  const slow = updateSummary(id, u.id, async () => { await gate; return { summary: 'OLDER SLOW SUMMARY' }; });
  await new Promise(r => setTimeout(r, 100));
  assert.equal(await updateSummary(id, u.id, summarizer('duplicate')), 'busy');
  const e = encryptSummary(id, 'NEWER SUMMARY');
  await q(`update ai_conversations set encrypted_summary=$2, summary_nonce=$3, summary_authentication_tag=$4, summary_encryption_version=$5,
           summary_aad_version=$6, summary_through_id=summary_through_id + 1000000 where id=$1`, [id, ...e]);
  release();
  assert.equal(await slow, 'stale');
  assert.equal(readSummary(await conversationRow(id)), 'NEWER SUMMARY');

  // 6. ownership and deletion
  assert.equal(await updateSummary(id, other.id, summarizer('x')), 'gone', 'another student cannot trigger or read it');
  const c2 = (await ask(u, { question: 'second chat' })).data.conversation_id; await seedMessages(c2, 14);
  let release2!: () => void;
  const gate2 = new Promise<void>(r => { release2 = r; });
  const doomed = updateSummary(c2, u.id, async () => { await gate2; return { summary: 'for a deleted chat' }; });
  await new Promise(r => setTimeout(r, 100));
  assert.equal((await call('DELETE', `/ai/conversations/${c2}`, { token: u.token })).status, 200);
  release2();
  assert.equal(await doomed, 'gone');
  assert.equal((await q('select count(*)::int n from ai_conversations where id=$1', [c2])).rows[0].n, 0);

  // 7. a summary that cannot be authenticated is ignored, never breaks chat
  const c3 = (await ask(u, { question: 'third chat' })).data.conversation_id;
  await q(`update ai_conversations set encrypted_summary=$2, summary_nonce=$3, summary_authentication_tag=$4, summary_encryption_version=$5, summary_aad_version=$6 where id=$1`, [c3, ...encryptSummary(c3 + 999, 'wrong binding')]);
  assert.equal((await ask(u, { question: 'still works', conversation_id: c3 })).status, 200);
  assert.ok(!systemOf(lastChat()).includes('earlier part of this conversation'));
  // 8. ... and the automatic path works end to end with the real provider call (fake server)
  await seedMessages(id, 8);
  await q('update ai_conversations set summary_through_id = $2 where id = $1', [id, allIds[9]]); // back to a small summarised prefix
  const hitsBefore = aiBodies.filter(isSummaryCall).length;
  assert.equal((await ask(u, { question: 'one more turn', conversation_id: id })).status, 200);
  await new Promise(r => setTimeout(r, 600));
  assert.ok(aiBodies.filter(isSummaryCall).length > hitsBefore, 'a finished answer schedules a background summary');
  assert.equal(readSummary(await conversationRow(id)), 'Bayes theorem relates conditional probabilities.', 'fake provider text stored via the real call path');
  assert.ok(ids.length === 14);
});