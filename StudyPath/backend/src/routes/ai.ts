import { Router } from 'express';
import { one, query } from '../db.js';
import { wrap, HttpError } from '../middleware/errors.js';
import { limit, byUser } from '../middleware/limits.js';
import { askAssistant } from '../services/ai.js';
import { config } from '../config.js';
import * as v from '../middleware/validate.js';

export default function aiRoutes() {
  const r = Router();

  // FR-18..22. Per-minute burst limit + per-day quota stored in ai_usage_daily (atomic upsert).
  r.post('/ai', limit({ max: 10, windowMs: 60_000, key: byUser }), wrap(async (req, res) => {
    const question = v.str(req.body.question, { name: 'Question', min: 1, max: 1000 });
    const history = Array.isArray(req.body.history) ? req.body.history : [];

    const quota = await one(
      `insert into ai_usage_daily(user_id, usage_date, request_count)
       values ($1, current_date, 1)
       on conflict (user_id, usage_date) do update set request_count = ai_usage_daily.request_count + 1
         where ai_usage_daily.request_count < $2
       returning request_count`, [req.user.id, config.ai.dailyLimit]);
    if (!quota) throw new HttpError(429, 'Daily assistant limit reached. Try again tomorrow.');

    let answer;
    try {
      answer = await askAssistant({ question, history });
    } catch (err) {
      // A failed call must not use up the student's quota.
      await query(`update ai_usage_daily set request_count = greatest(0, request_count - 1) where user_id = $1 and usage_date = current_date`, [req.user.id]);
      throw err;
    }

    // Keep the chat for the current study session (last 6 h) so it can be cleared on request.
    const conv = (await one(
      `select id from ai_conversations where user_id = $1 and created_at > now() - interval '6 hours' order by id desc limit 1`, [req.user.id]))
      ?? (await one('insert into ai_conversations(user_id) values ($1) returning id', [req.user.id]));
    await query(`insert into ai_messages(conversation_id, role, content) values ($1,'user',$2), ($1,'assistant',$3)`, [conv.id, question, answer]);

    // How many of today's messages are left (a failed call above was already given back).
    res.json({ answer, limit: config.ai.dailyLimit, remaining: Math.max(0, config.ai.dailyLimit - quota.request_count) });
  }));

  // Lets the Assistant page show "X of 20 messages left today" as soon as it opens.
  r.get('/ai/usage', wrap(async (req, res) => {
    const row = await one('select request_count from ai_usage_daily where user_id = $1 and usage_date = current_date', [req.user.id]);
    const used = row?.request_count ?? 0;
    res.json({ used, limit: config.ai.dailyLimit, remaining: Math.max(0, config.ai.dailyLimit - used) });
  }));

  // "Clear" button: remove the stored session conversation.
  r.delete('/ai/conversation', wrap(async (req, res) => {
    await query('delete from ai_conversations where user_id = $1', [req.user.id]);
    res.json({ ok: true });
  }));

  return r;
}