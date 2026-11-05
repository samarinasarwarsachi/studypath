import { Router } from 'express';
import { one, query, rows, tx } from '../db.js';
import { wrap, HttpError, notFound } from '../middleware/errors.js';
import { limit, byUser } from '../middleware/limits.js';
import { askAssistant } from '../services/ai.js';
import { config } from '../config.js';
import { decryptChatContent, encryptChatContent } from '../services/chat-crypto.js';
import * as v from '../middleware/validate.js';

const HISTORY_LIMIT = 6;

const decryptMessage = row => ({
  id: row.id,
  role: row.role,
  sender: row.role === 'user' ? 'USER' : 'AI',
  content: decryptChatContent(row),
  created_at: row.created_at,
});

export default function aiRoutes() {
  const r = Router();
  const historyLimit = limit({ max: 60, windowMs: 60_000, key: byUser });

  r.post('/ai', limit({ max: 10, windowMs: 60_000, key: byUser }), wrap(async (req, res) => {
    const question = v.str(req.body?.question, { name: 'Question', min: 1, max: 1000 });
    const conversationId = req.body?.conversation_id === undefined
      ? undefined
      : v.id(req.body.conversation_id, 'conversation id');
    let history = [];

    if (conversationId !== undefined) {
      const conversation = await one(
        'SELECT id FROM ai_conversations WHERE id = $1 AND user_id = $2',
        [conversationId, req.user.id],
      );
      if (!conversation) notFound('Conversation');
      const messages = await rows(
        `SELECT id, role, encrypted_content, nonce, authentication_tag, encryption_version, created_at
           FROM ai_messages WHERE conversation_id = $1
          ORDER BY created_at DESC, id DESC LIMIT $2`,
        [conversation.id, HISTORY_LIMIT],
      );
      history = messages.reverse().map(decryptMessage);
    }

    const quota = await one(
      `INSERT INTO ai_usage_daily(user_id, usage_date, request_count)
       VALUES ($1, current_date, 1)
       ON CONFLICT (user_id, usage_date) DO UPDATE
         SET request_count = ai_usage_daily.request_count + 1
         WHERE ai_usage_daily.request_count < $2
       RETURNING request_count`,
      [req.user.id, config.ai.dailyLimit],
    );
    if (!quota) throw new HttpError(429, 'Daily assistant limit reached. Try again tomorrow.');

    try {
      const answer = await askAssistant({ question, history });
      const encryptedUser = encryptChatContent(question);
      const encryptedAssistant = encryptChatContent(answer);
      const conversation = await tx(async t => {
        let owned;
        if (conversationId !== undefined) {
          owned = await t.one(
            'SELECT id FROM ai_conversations WHERE id = $1 AND user_id = $2 FOR UPDATE',
            [conversationId, req.user.id],
          );
          if (!owned) notFound('Conversation');
        } else {
          owned = await t.one(
            `INSERT INTO ai_conversations(user_id, title) VALUES ($1, $2) RETURNING id`,
            [req.user.id, question.slice(0, 80)],
          );
        }

        await t.query(
          `INSERT INTO ai_messages(conversation_id, role, encrypted_content, nonce, authentication_tag, encryption_version)
           VALUES ($1, 'user', $2, $3, $4, $5), ($1, 'assistant', $6, $7, $8, $9)`,
          [
            owned.id,
            encryptedUser.encrypted_content, encryptedUser.nonce, encryptedUser.authentication_tag, encryptedUser.encryption_version,
            encryptedAssistant.encrypted_content, encryptedAssistant.nonce, encryptedAssistant.authentication_tag, encryptedAssistant.encryption_version,
          ],
        );
        await t.query('UPDATE ai_conversations SET updated_at = now() WHERE id = $1', [owned.id]);
        return owned;
      });

      res.json({
        answer,
        conversation_id: conversation.id,
        limit: config.ai.dailyLimit,
        remaining: Math.max(0, config.ai.dailyLimit - quota.request_count),
      });
    } catch (err) {
      await query(
        `UPDATE ai_usage_daily SET request_count = greatest(0, request_count - 1)
          WHERE user_id = $1 AND usage_date = current_date`,
        [req.user.id],
      );
      throw err;
    }
  }));

  r.get('/ai/usage', wrap(async (req, res) => {
    const row = await one(
      'SELECT request_count FROM ai_usage_daily WHERE user_id = $1 AND usage_date = current_date',
      [req.user.id],
    );
    const used = row?.request_count ?? 0;
    res.json({ used, limit: config.ai.dailyLimit, remaining: Math.max(0, config.ai.dailyLimit - used) });
  }));

  r.post('/ai/conversations', historyLimit, wrap(async (req, res) => {
    const title = v.str(req.body?.title, { name: 'Title', min: 0, max: 80, optional: true }) || 'New conversation';
    const conversation = await one(
      'INSERT INTO ai_conversations(user_id, title) VALUES ($1, $2) RETURNING id, title, created_at, updated_at',
      [req.user.id, title],
    );
    res.status(201).json(conversation);
  }));

  r.get('/ai/conversations', historyLimit, wrap(async (req, res) => {
    const conversations = await rows(
      `SELECT id, title, created_at, updated_at
         FROM ai_conversations WHERE user_id = $1
        ORDER BY updated_at DESC, id DESC LIMIT 100`,
      [req.user.id],
    );
    res.json(conversations);
  }));

  r.patch('/ai/conversations/:id', historyLimit, wrap(async (req, res) => {
    const id = v.id(req.params.id, 'conversation id');
    const title = v.str(req.body?.title, { name: 'Title', min: 1, max: 80 });
    const conversation = await one(
      `UPDATE ai_conversations SET title = $3
        WHERE id = $1 AND user_id = $2
        RETURNING id, title, created_at, updated_at`,
      [id, req.user.id, title],
    );
    if (!conversation) notFound('Conversation');
    res.json(conversation);
  }));

  r.get('/ai/conversations/:id', historyLimit, wrap(async (req, res) => {
    const id = v.id(req.params.id, 'conversation id');
    const conversation = await one(
      'SELECT id, title, created_at, updated_at FROM ai_conversations WHERE id = $1 AND user_id = $2',
      [id, req.user.id],
    );
    if (!conversation) notFound('Conversation');
    const messages = await rows(
      `SELECT id, role, encrypted_content, nonce, authentication_tag, encryption_version, created_at
         FROM ai_messages WHERE conversation_id = $1 ORDER BY created_at, id`,
      [conversation.id],
    );
    res.json({ ...conversation, messages: messages.map(decryptMessage) });
  }));

  r.delete('/ai/conversations/:id', historyLimit, wrap(async (req, res) => {
    const id = v.id(req.params.id, 'conversation id');
    const deleted = await one(
      'DELETE FROM ai_conversations WHERE id = $1 AND user_id = $2 RETURNING id',
      [id, req.user.id],
    );
    if (!deleted) notFound('Conversation');
    res.json({ ok: true });
  }));

  r.get('/ai/messages/:id', historyLimit, wrap(async (req, res) => {
    const id = v.id(req.params.id, 'message id');
    const message = await one(
      `SELECT m.id, m.role, m.encrypted_content, m.nonce, m.authentication_tag, m.encryption_version, m.created_at
         FROM ai_messages m JOIN ai_conversations c ON c.id = m.conversation_id
        WHERE m.id = $1 AND c.user_id = $2`,
      [id, req.user.id],
    );
    if (!message) notFound('Message');
    res.json(decryptMessage(message));
  }));

  r.patch('/ai/messages/:id', historyLimit, wrap(async (req, res) => {
    const id = v.id(req.params.id, 'message id');
    const content = v.str(req.body?.content, { name: 'Message', min: 1, max: 12_000 });
    const encrypted = encryptChatContent(content);
    const updated = await tx(async t => {
      const owned = await t.one(
        `SELECT m.id, m.conversation_id FROM ai_messages m
          JOIN ai_conversations c ON c.id = m.conversation_id
         WHERE m.id = $1 AND c.user_id = $2 FOR UPDATE OF m`,
        [id, req.user.id],
      );
      if (!owned) return null;
      await t.query(
        `UPDATE ai_messages
            SET encrypted_content = $2, nonce = $3, authentication_tag = $4, encryption_version = $5
          WHERE id = $1`,
        [id, encrypted.encrypted_content, encrypted.nonce, encrypted.authentication_tag, encrypted.encryption_version],
      );
      await t.query('UPDATE ai_conversations SET updated_at = now() WHERE id = $1', [owned.conversation_id]);
      return t.one(
        `SELECT m.id, m.role, m.encrypted_content, m.nonce, m.authentication_tag, m.encryption_version, m.created_at
           FROM ai_messages m WHERE m.id = $1`,
        [id],
      );
    });
    if (!updated) notFound('Message');
    res.json(decryptMessage(updated));
  }));

  r.delete('/ai/messages/:id', historyLimit, wrap(async (req, res) => {
    const id = v.id(req.params.id, 'message id');
    const deleted = await tx(async t => {
      const message = await t.one(
        `DELETE FROM ai_messages m USING ai_conversations c
          WHERE m.conversation_id = c.id AND m.id = $1 AND c.user_id = $2
          RETURNING m.id, m.conversation_id`,
        [id, req.user.id],
      );
      if (message) await t.query('UPDATE ai_conversations SET updated_at = now() WHERE id = $1', [message.conversation_id]);
      return message;
    });
    if (!deleted) notFound('Message');
    res.json({ ok: true });
  }));

  // Retained for clients using the old "clear all assistant history" action.
  r.delete('/ai/conversation', wrap(async (req, res) => {
    await query('DELETE FROM ai_conversations WHERE user_id = $1', [req.user.id]);
    res.json({ ok: true });
  }));

  return r;
}
