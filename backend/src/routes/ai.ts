
import { Router, type RequestHandler } from 'express';
import { one, query, rows } from '../db.js';
import { wrap, HttpError, notFound } from '../middleware/errors.js';
import { limit, byUser } from '../middleware/limits.js';
import { dbLimit } from '../middleware/db-limit.js';
import { config } from '../config.js';
import { runChatTurn } from '../services/chat-turn.js';
import { encryptChatContent } from '../services/chat-crypto.js';
import { getUsage } from '../services/ai-budget.js';
import { CONVERSATION_COLUMNS, MESSAGE_COLUMNS, encryptTitle, toApiConversation, toApiMessage } from '../services/ai-store.js';
import * as v from '../middleware/validate.js';
import { TEACHING_MODES } from '../services/ai-prompt.js';
import { getPreferences, resetPreferences, updatePreferences } from '../services/ai-preferences.js';
import { recordAiPerf } from '../services/ai-perf.js';

/** What an SSE `error` event may contain: never internals, only the safe message, code and extras. */
const publicError = (err: any) => err instanceof HttpError && err.expose
  ? { error: err.message, code: err.code, ...(err.extra ?? {}) }
  : { error: 'Assistant unavailable, please try again', code: 'PROVIDER_DOWN' };

export default function aiRoutes() {
  const r = Router();
  const chatLimit = limit({ max: 10, windowMs: 60_000, key: byUser });
  const readLimit = limit({ max: 60, windowMs: 60_000, key: byUser });
  const usageLimit = limit({ max: 30, windowMs: 60_000, key: byUser });
  const clearLimit = dbLimit({ name: 'ai-clear', max: 3, windowMs: 10 * 60_000 });
  const globalRpm: RequestHandler = config.ai.globalRequestsPerMinute > 0
    ? dbLimit({ name: 'ai-global-rpm', max: config.ai.globalRequestsPerMinute, windowMs: 60_000, key: () => 'all' })
    : (_req, _res, next) => next();

  const inFlight = new Map<string, number>();
  const oneAtATime: RequestHandler = (req, res, next) => {
    const id = req.user.id;
    const n = inFlight.get(id) ?? 0;
    if (n >= 2) return next(new HttpError(429, 'Please wait for your current answer to finish.', 'TOO_MANY_INFLIGHT'));
    inFlight.set(id, n + 1);
    let released = false;
    res.once('close', () => {
      if (released) return;
      released = true;
      const left = (inFlight.get(id) ?? 1) - 1;
      if (left <= 0) inFlight.delete(id); else inFlight.set(id, left);
    });
    next();
  };

  const parseTurn = (body: any) => ({
    question: v.str(body?.question, { name: 'Question', min: 1, max: config.ai.maxQuestionChars }),
    conversationId: body?.conversation_id === undefined ? undefined : v.id(body.conversation_id, 'conversation id'),
    // Optional so existing clients keep working. A value that is present must be valid (validated here, not in the UI).
    teachingMode: body?.mode === undefined || body?.mode === null ? undefined : v.oneOf(body.mode, TEACHING_MODES, 'Teaching mode'),
  });

  // Classic request/response (kept for existing clients and tests).
  r.post('/ai', chatLimit, oneAtATime, globalRpm, wrap(async (req, res) => {
    const { question, conversationId, teachingMode } = parseTurn(req.body);
    res.json(await runChatTurn({ userId: req.user.id, question, conversationId, teachingMode, mode: 'json' }));
  }));

  // Streaming over Server-Sent Events. Same auth, ownership, quota and spending checks (it calls the same code).
  r.post('/ai/stream', chatLimit, oneAtATime, globalRpm, wrap(async (req, res) => {
    const { question, conversationId, teachingMode } = parseTurn(req.body);
    const perf = res.locals.aiPerf;
    const abort = new AbortController();
    res.on('close', () => { if (!res.writableEnded) abort.abort(); }); // student pressed Stop / closed the tab

    let started = false;
    const send = (event: string, data: unknown) => {
      if (res.writableEnded || res.destroyed) return;
      res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };
    const start = () => {
      if (started) return;
      started = true;
      res.status(200).set({ 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache, no-transform', 'X-Accel-Buffering': 'no' });
      res.flushHeaders();
    };
    try {
      const result = await runChatTurn({
        userId: req.user.id, question, conversationId, teachingMode, mode: 'stream', signal: abort.signal,
        perf,
        onDelta: text => { start(); send('delta', { text }); },
      });
      start(); send('done', result); res.end();
    } catch (err) {
      if (perf && perf.stages.visible_ttft_ms === undefined) {
        recordAiPerf(perf, 'visible_ttft_ms', performance.now() - perf.startedAt);
      }
      if (!started) throw err;                       // nothing sent yet: normal JSON error with the right HTTP status
      if (!abort.signal.aborted) send('error', publicError(err));
      res.end();
    }
  }));

  r.get('/ai/usage', usageLimit, wrap(async (req, res) => {
    res.json({ ...(await getUsage(req.user.id)), max_question_chars: config.ai.maxQuestionChars });
  }));

  // Learning preferences. Always the caller's own row (no id in the URL), so another student's cannot be read or changed.
  r.get('/ai/preferences', readLimit, wrap(async (req, res) => { res.json(await getPreferences(req.user.id)); }));
  r.put('/ai/preferences', readLimit, wrap(async (req, res) => { res.json(await updatePreferences(req.user.id, req.body)); }));
  r.delete('/ai/preferences', readLimit, wrap(async (req, res) => { res.json(await resetPreferences(req.user.id)); }));

  r.get('/ai/conversations', readLimit, wrap(async (req, res) => {
    const list = await rows(
      `SELECT ${CONVERSATION_COLUMNS} FROM ai_conversations WHERE user_id = $1 ORDER BY updated_at DESC, id DESC LIMIT 100`, [req.user.id]);
    res.json(list.map(toApiConversation)); // titles decrypted only here, only for the owner
  }));

  r.get('/ai/conversations/:id', readLimit, wrap(async (req, res) => {
    const id = v.id(req.params.id, 'conversation id');
    const conversation = await one(`SELECT ${CONVERSATION_COLUMNS} FROM ai_conversations WHERE id = $1 AND user_id = $2`, [id, req.user.id]);
    if (!conversation) notFound('Conversation');
    const messages = await rows(`SELECT ${MESSAGE_COLUMNS} FROM ai_messages WHERE conversation_id = $1 ORDER BY created_at, id`, [conversation.id]);
    res.json({ ...toApiConversation(conversation), messages: messages.map(toApiMessage) });
  }));

  // Get an individual message. Only its conversation owner can access it.
  r.get('/ai/messages/:id', readLimit, wrap(async (req, res) => {
    const id = v.id(req.params.id, 'message id');

    const message = await one(
      `SELECT ${MESSAGE_COLUMNS}
       FROM ai_messages
       WHERE id = $1
         AND EXISTS (
           SELECT 1
           FROM ai_conversations c
           WHERE c.id = ai_messages.conversation_id
             AND c.user_id = $2
         )`,
      [id, req.user.id],
    );

    if (!message) notFound('Message');

    res.json(toApiMessage(message));
  }));

  // Edit an existing user message. Only the conversation owner can edit it.
  r.patch('/ai/messages/:id', readLimit, wrap(async (req, res) => {
    const id = v.id(req.params.id, 'message id');
    const content = v.str(req.body?.content, {
      name: 'Message',
      min: 1,
      max: config.ai.maxQuestionChars,
    });

    // Verify ownership and retrieve the original encryption context.
    const message = await one(
      `SELECT m.id, m.conversation_id, m.role
       FROM ai_messages m
       JOIN ai_conversations c ON c.id = m.conversation_id
       WHERE m.id = $1 AND c.user_id = $2`,
      [id, req.user.id],
    );

    if (!message || message.role !== 'user') notFound('Message');

    // Re-encrypt using the original message ID, conversation ID and role.
    const encrypted = encryptChatContent(content, undefined, undefined, {
      kind: 'message',
      conversationId: message.conversation_id,
      messageId: message.id,
      role: message.role,
    });

    const updated = await one(
      `UPDATE ai_messages
       SET encrypted_content = $2,
           nonce = $3,
           authentication_tag = $4,
           encryption_version = $5,
           aad_version = $6
       WHERE id = $1 AND conversation_id = $7
       RETURNING ${MESSAGE_COLUMNS}`,
      [
        id,
        encrypted.encrypted_content,
        encrypted.nonce,
        encrypted.authentication_tag,
        encrypted.encryption_version,
        encrypted.aad_version,
        message.conversation_id,
      ],
    );

    if (!updated) notFound('Message');

    await query(
      'UPDATE ai_conversations SET updated_at = now() WHERE id = $1 AND user_id = $2',
      [message.conversation_id, req.user.id],
    );

    res.json(toApiMessage(updated));
  }));

  r.patch('/ai/conversations/:id', readLimit, wrap(async (req, res) => {
    const id = v.id(req.params.id, 'conversation id');
    const title = v.str(req.body?.title, { name: 'Title', min: 1, max: 80 });
    const updated = await one(
      `UPDATE ai_conversations SET encrypted_title = $3, title_nonce = $4, title_authentication_tag = $5,
              title_encryption_version = $6, title_aad_version = $7, title = ''
        WHERE id = $1 AND user_id = $2 RETURNING ${CONVERSATION_COLUMNS}`,
      [id, req.user.id, ...encryptTitle(id, title)],
    );
    if (!updated) notFound('Conversation');
    res.json(toApiConversation(updated));
  }));

  r.delete('/ai/conversations/:id', readLimit, wrap(async (req, res) => {
    const id = v.id(req.params.id, 'conversation id');
    const deleted = await one('DELETE FROM ai_conversations WHERE id = $1 AND user_id = $2 RETURNING id', [id, req.user.id]);
    if (!deleted) notFound('Conversation');
    res.json({ ok: true });
  }));

  // Clear ALL of the caller's history. One statement = atomic; ON DELETE CASCADE removes the encrypted messages and
  // titles. Usage/quota rows are deliberately NOT touched (clearing must not reset the daily limit).
  r.delete('/ai/conversations', clearLimit, wrap(async (req, res) => {
    if (req.body?.confirm !== true) throw new HttpError(400, 'Confirmation required to delete all conversations', 'CONFIRM_REQUIRED');
    const result = await query('DELETE FROM ai_conversations WHERE user_id = $1', [req.user.id]);
    res.json({ ok: true, deleted: result.rowCount });
  }));

  return r;
}
