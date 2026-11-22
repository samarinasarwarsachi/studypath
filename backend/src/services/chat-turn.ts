import { one, rows, tx } from '../db.js';
import { config } from '../config.js';
import { HttpError, notFound } from '../middleware/errors.js';
import { askAssistant, streamAssistant, buildPrompt, estimateTokens, withTruncationNotice, closeOpenCodeFence, MAX_HISTORY_MESSAGES, type TurnArgs, type Usage } from './ai.js';
import { DEFAULT_MODE, DEFAULT_PREFERENCES, type SessionContext, type TeachingMode } from './ai-prompt.js';
import { planSession, type SessionState } from './ai-session.js';
import { selectCourseTitles } from './ai-context.js';
import { getPreferences } from './ai-preferences.js';
import { scheduleSummary } from './ai-summary.js';
import { encryptChatContent } from './chat-crypto.js';
import { costMicros, reserve, safeSettle } from './ai-budget.js';
import { CONTEXT_COLUMNS, MESSAGE_COLUMNS, encryptTitle, readSummary, tryDecryptMessage } from './ai-store.js';
import { fallbackTitle } from './ai-titles.js';
import type { AiPerfContext } from './ai-perf.js';
import { recordAiPerf } from './ai-perf.js';

export type TurnInput = {
  userId: string; question: string; conversationId?: number;
  teachingMode?: TeachingMode;                 // learn | hint | code | practice; omitted = the conversation's current mode
  mode: 'json' | 'stream'; onDelta?: (text: string) => void; signal?: AbortSignal;
  perf?: AiPerfContext;
};

const STOPPED_NOTICE = '\n\n---\n*⏹ You stopped this answer before it finished.*';

type LoadedConversation = { history: { role: string; content: string }[]; summary: string | null; state: SessionState };

/** Ownership check + everything the prompt needs from one conversation. A new conversation starts empty in the default mode. */
async function loadConversation(userId: string, conversationId?: number): Promise<LoadedConversation> {
  if (conversationId === undefined) return { history: [], summary: null, state: { mode: DEFAULT_MODE, anchorId: null, turns: 0 } };
  const owned = await one(`SELECT ${CONTEXT_COLUMNS} FROM ai_conversations WHERE id = $1 AND user_id = $2`, [conversationId, userId]);
  if (!owned) notFound('Conversation');
  const recent = await rows(
    `SELECT ${MESSAGE_COLUMNS} FROM ai_messages WHERE conversation_id = $1 ORDER BY created_at DESC, id DESC LIMIT $2`,
    [owned.id, MAX_HISTORY_MESSAGES],
  );
  return {
    history: recent.reverse()
      .map(m => ({ role: m.role, content: tryDecryptMessage(m) }))
      .filter((m): m is { role: string; content: string } => m.content !== null),
    summary: readSummary(owned),
    state: { mode: owned.teaching_mode, anchorId: owned.session_anchor_id, turns: owned.session_turns },
  };
}

async function loadAnchorText(conversationId: number, messageId: number): Promise<string | null> {
  const row = await one(`SELECT ${MESSAGE_COLUMNS} FROM ai_messages WHERE id = $1 AND conversation_id = $2`, [messageId, conversationId]);
  return row ? tryDecryptMessage(row) : null;
}

export async function runChatTurn({ userId, question, conversationId, teachingMode, mode, onDelta, signal, perf }: TurnInput) {
  const mark = (stage: string, startedAt: number) => recordAiPerf(perf, stage, performance.now() - startedAt);
  let stageStartedAt = performance.now();
  const loaded = await loadConversation(userId, conversationId);
  mark('conversation_history_ms', stageStartedAt);
  const { history } = loaded;
  const wantTitle = conversationId === undefined;

  // Mode: the request wins; otherwise the conversation keeps its last mode (old conversations are 'learn').
  const teaching: TeachingMode = teachingMode ?? loaded.state.mode;
  const plan = planSession(loaded.state, teaching, question);
  stageStartedAt = performance.now();
  const [anchorText, preferences, courseRows] = await Promise.all([
    plan.active && !plan.startsNew && conversationId !== undefined && loaded.state.anchorId !== null
      ? loadAnchorText(conversationId, loaded.state.anchorId)
      : Promise.resolve(null),
    getPreferences(userId).catch(() => DEFAULT_PREFERENCES),
    rows(
      `SELECT c.title FROM user_courses uc JOIN courses c ON c.id = uc.course_id
        WHERE uc.user_id = $1 AND c.is_active ORDER BY uc.added_at DESC LIMIT 20`, [userId],
    ).catch(() => []),
  ]);
  mark('context_queries_ms', stageStartedAt);
  const session: SessionContext | null = plan.active
    ? { mode: teaching as 'hint' | 'practice', startsNew: plan.startsNew, turns: plan.turns, anchorText } : null;

  const allTitles = courseRows.map(r => r.title);
  const previousQuestion = [...history].reverse().find(m => m.role === 'user')?.content ?? '';
  const courses = selectCourseTitles(allTitles, question, previousQuestion);

  const args: TurnArgs = { question, history, wantTitle: false, courseTitles: courses.titles, coursesMatched: courses.matched, mode: teaching, preferences, summary: loaded.summary, session };
  // Whole-prompt budget is enforced here (throws a 400 for an oversized message BEFORE any quota or money is reserved).
  stageStartedAt = performance.now();
  const inputTokens = buildPrompt(args, config.ai).inputTokens;
  mark('prompt_build_ms', stageStartedAt);
  stageStartedAt = performance.now();
  const reservation = await reserve(userId, costMicros(inputTokens, config.ai.maxOutputTokens));
  mark('quota_reservation_ms', stageStartedAt);

  let streamed = '';
  let usage: Usage | undefined;

  const save = (answer: string) => tx(async t => {
    const title = wantTitle ? fallbackTitle(question) : undefined;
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
    // Mode and hint/practice session are saved with the messages, under the same row lock, so they can never disagree.
    const sessionKind = !plan.active ? 'none' : plan.startsNew ? 'new' : 'continue';
    await t.query(
      `UPDATE ai_conversations SET updated_at = now(), teaching_mode = $2,
              session_anchor_id = CASE $3::text WHEN 'new' THEN $4::bigint WHEN 'continue' THEN session_anchor_id ELSE NULL END,
              session_turns     = CASE $3::text WHEN 'new' THEN 1 WHEN 'continue' THEN session_turns + 1 ELSE 0 END
        WHERE id = $1`,
      [convId, teaching, sessionKind, ids[0]],
    );
    return { convId: convId as number, userMessageId: ids[0] as number, assistantMessageId: ids[1] as number, title: title ?? null };
  });

  const keepPartial = async () => {
    const partial = streamed.trim();
    if (!partial) return false;
    await save(`${closeOpenCodeFence(partial)}${STOPPED_NOTICE}`);
    await safeSettle(reservation.id, { state: 'completed', costMicros: costMicros(inputTokens, estimateTokens(streamed)), refundQuota: false });
    return true;
  };

  try {
    let answer: string, truncated: boolean;
    if (mode === 'stream') {
      const reply = await streamAssistant(args, chunk => {
        streamed += chunk;
        if (perf && perf.stages.visible_ttft_ms === undefined) {
          recordAiPerf(perf, 'visible_ttft_ms', performance.now() - perf.startedAt);
        }
        onDelta?.(chunk);
      }, signal, { onTiming: (stage, durationMs) => recordAiPerf(perf, stage, durationMs) });
      const body = reply.answer.trim();
      truncated = reply.truncated; usage = reply.usage;
      answer = truncated ? withTruncationNotice(body) : body;
    } else {
      const reply = await askAssistant(args);
      truncated = reply.truncated; usage = reply.usage;
      answer = reply.answer.trim();
      streamed = answer;
    }
    if (!answer) throw new HttpError(503, 'Assistant unavailable, please try again', 'PROVIDER_DOWN');

    const outTokens = usage?.completionTokens ?? estimateTokens(streamed);
    const actualCost = costMicros(usage?.promptTokens ?? inputTokens, outTokens);
    stageStartedAt = performance.now();
    const saved = await save(answer);
    await safeSettle(reservation.id, { state: 'completed', costMicros: actualCost, inputTokens: usage?.promptTokens ?? inputTokens, outputTokens: outTokens, refundQuota: false });
    mark('save_and_settle_ms', stageStartedAt);
    scheduleSummary(saved.convId, userId); // background, never awaited: the student's answer is already complete
    return {
      answer, truncated, teaching_mode: teaching,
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