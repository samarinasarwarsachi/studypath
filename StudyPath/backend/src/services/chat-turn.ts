import { one, rows, tx } from '../db.js';
import { config } from '../config.js';
import { HttpError, notFound } from '../middleware/errors.js';
import { askAssistant, streamAssistant, buildMessages, estimateTokens, withTruncationNotice, closeOpenCodeFence, MAX_HISTORY_MESSAGES, type Usage } from './ai.js';
import { encryptChatContent } from './chat-crypto.js';
import { costMicros, reserve, safeSettle } from './ai-budget.js';
import { MESSAGE_COLUMNS, encryptTitle, tryDecryptMessage } from './ai-store.js';
import { createTitleStripper, fallbackTitle } from './ai-titles.js';

export type TurnInput = {
  userId: string; question: string; conversationId?: number;
  mode: 'json' | 'stream'; onDelta?: (text: string) => void; signal?: AbortSignal;
};

const STOPPED_NOTICE = '\n\n---\n*⏹ You stopped this answer before it finished.*';

export async function runChatTurn({ userId, question, conversationId, mode, onDelta, signal }: TurnInput) {
  let history: { role: string; content: string }[] = [];
  if (conversationId !== undefined) {
    const owned = await one('SELECT id FROM ai_conversations WHERE id = $1 AND user_id = $2', [conversationId, userId]);
    if (!owned) notFound('Conversation');
    const recent = await rows(
      `SELECT ${MESSAGE_COLUMNS} FROM ai_messages WHERE conversation_id = $1 ORDER BY created_at DESC, id DESC LIMIT $2`,
      [owned.id, MAX_HISTORY_MESSAGES],
    );
    history = recent.reverse()
      .map(m => ({ role: m.role, content: tryDecryptMessage(m) }))
      .filter((m): m is { role: string; content: string } => m.content !== null);
  }
  const wantTitle = conversationId === undefined;

  const courseTitles = (await rows(
    `SELECT c.title FROM user_courses uc JOIN courses c ON c.id = uc.course_id
      WHERE uc.user_id = $1 AND c.is_active ORDER BY uc.added_at DESC LIMIT 20`, [userId],
  ).catch(() => [])).map(r => r.title);

  const args = { question, history, courseTitles, wantTitle };
  const inputTokens = buildMessages(args, config.ai.historyTokenBudget).reduce((n, m) => n + estimateTokens(m.content) + 4, 0);
  const reservation = await reserve(userId, costMicros(inputTokens, config.ai.maxOutputTokens));

  const stripper = wantTitle ? createTitleStripper(t => onDelta?.(t)) : null;
  let streamed = '';
  let usage: Usage | undefined;

  const save = (answer: string) => tx(async t => {
    const title = wantTitle ? (stripper?.title ?? fallbackTitle(question)) : undefined;
    let convId = conversationId;
    if (convId !== undefined) {
      if (!(await t.one('SELECT id FROM ai_conversations WHERE id = $1 AND user_id = $2 FOR UPDATE', [convId, userId]))) notFound('Conversation');
    } else {
      convId = (await t.one(`INSERT INTO ai_conversations(user_id, title) VALUES ($1, '') RETURNING id`, [userId])).id;
      await t.query(
        `UPDATE ai_conversations SET encrypted_title = $2, title_nonce = $3, title_authentication_tag = $4,
                title_encryption_version = $5, title_aad_version = $6 WHERE id = $1`,
        [convId, ...encryptTitle(convId, title!)],
      );
    }
    const ids = (await t.rows(`SELECT nextval(pg_get_serial_sequence('ai_messages', 'id')) AS id FROM generate_series(1, 2)`))
      .map(r => r.id).sort((a, b) => a - b);
    const u = encryptChatContent(question, undefined, undefined, { kind: 'message', conversationId: convId, messageId: ids[0], role: 'user' });
    const a = encryptChatContent(answer, undefined, undefined, { kind: 'message', conversationId: convId, messageId: ids[1], role: 'assistant' });
    await t.query(
      `INSERT INTO ai_messages(id, conversation_id, role, encrypted_content, nonce, authentication_tag, encryption_version, aad_version)
       OVERRIDING SYSTEM VALUE
       VALUES ($1, $2, 'user', $3, $4, $5, $6, $7), ($8, $2, 'assistant', $9, $10, $11, $12, $13)`,
      [ids[0], convId, u.encrypted_content, u.nonce, u.authentication_tag, u.encryption_version, u.aad_version,
        ids[1], a.encrypted_content, a.nonce, a.authentication_tag, a.encryption_version, a.aad_version],
    );
    await t.query('UPDATE ai_conversations SET updated_at = now() WHERE id = $1', [convId]);
    return { convId: convId as number, userMessageId: ids[0] as number, assistantMessageId: ids[1] as number, title: title ?? null };
  });

  const keepPartial = async () => {
    stripper?.end();
    const partial = (stripper ? stripper.body : streamed).trim();
    if (!partial) return false;
    await save(`${closeOpenCodeFence(partial)}${STOPPED_NOTICE}`);
    await safeSettle(reservation.id, { state: 'completed', costMicros: costMicros(inputTokens, estimateTokens(streamed)), refundQuota: false });
    return true;
  };

  try {
    let answer: string, truncated: boolean;
    if (mode === 'stream') {
      const reply = await streamAssistant(args, chunk => { streamed += chunk; stripper ? stripper.push(chunk) : onDelta?.(chunk); }, signal);
      stripper?.end();
      const body = (stripper ? stripper.body : reply.answer).trim();
      truncated = reply.truncated; usage = reply.usage;
      answer = truncated ? withTruncationNotice(body) : body;
    } else {
      const reply = await askAssistant(args);
      truncated = reply.truncated; usage = reply.usage;
      if (stripper) { stripper.push(reply.answer); stripper.end(); }
      answer = (stripper ? stripper.body : reply.answer).trim();
      streamed = answer;
    }
    if (!answer) throw new HttpError(503, 'Assistant unavailable, please try again', 'PROVIDER_DOWN');

    const outTokens = usage?.completionTokens ?? estimateTokens(streamed);
    const actualCost = costMicros(usage?.promptTokens ?? inputTokens, outTokens);
    const saved = await save(answer);

    await safeSettle(reservation.id, { state: 'completed', costMicros: actualCost, inputTokens: usage?.promptTokens ?? inputTokens, outputTokens: outTokens, refundQuota: false });
    return {
      answer, truncated,
      conversation_id: saved.convId, title: saved.title,
      user_message_id: saved.userMessageId, assistant_message_id: saved.assistantMessageId,
      limit: reservation.limit, remaining: reservation.remaining, resets_at: reservation.resetsAt,
    };
  } catch (err) {
    let kept = false;
    if (mode === 'stream' && signal?.aborted) kept = await keepPartial().catch(() => false);
    if (!kept) {
      const cost = streamed ? costMicros(inputTokens, estimateTokens(streamed)) : 0;
      await safeSettle(reservation.id, { state: 'refunded', costMicros: cost, refundQuota: true });
    }
    throw err;
  }
}