import { one, rows, query } from '../db.js';
import { config } from '../config.js';
import { HttpError } from '../middleware/errors.js';
import { MAX_HISTORY_MESSAGES, estimateTokens, summarizeConversation, type ChatTurn } from './ai.js';
import { costMicros, reserveBackground, safeSettle } from './ai-budget.js';
import { CONTEXT_COLUMNS, MESSAGE_COLUMNS, encryptSummary, readSummary, tryDecryptMessage } from './ai-store.js';

const MAX_BATCH = 40;
const inFlight = new Set<number>();

export type SummaryResult = 'updated' | 'skipped' | 'busy' | 'gone' | 'stale' | 'failed';
type Summarizer = typeof summarizeConversation;

export async function updateSummary(conversationId: number, userId: string, summarize: Summarizer = summarizeConversation): Promise<SummaryResult> {
  const every = config.ai.summaryEveryMessages;
  if (every <= 0) return 'skipped';
  if (inFlight.has(conversationId)) return 'busy';
  inFlight.add(conversationId);
  try {
    const conv = await one(`SELECT ${CONTEXT_COLUMNS} FROM ai_conversations WHERE id = $1 AND user_id = $2`, [conversationId, userId]);
    if (!conv) return 'gone';
    const through: number = conv.summary_through_id;
    const total = (await one('SELECT count(*)::int AS n FROM ai_messages WHERE conversation_id = $1 AND id > $2', [conversationId, through])).n;
    const pending = total - MAX_HISTORY_MESSAGES;
    if (pending < every) return 'skipped';

    const batch = await rows(`SELECT ${MESSAGE_COLUMNS} FROM ai_messages WHERE conversation_id = $1 AND id > $2 ORDER BY id LIMIT $3`,
      [conversationId, through, Math.min(pending, MAX_BATCH)]);
    if (!batch.length) return 'skipped';
    const coversUpTo: number = batch[batch.length - 1].id;
    const transcript: ChatTurn[] = batch
      .map(m => ({ role: m.role as ChatTurn['role'], content: tryDecryptMessage(m) }))
      .filter((m): m is ChatTurn => !!m.content);
    if (!transcript.length) return 'skipped';

    const previous = readSummary(conv);
    const inputTokens = estimateTokens(previous ?? '') + transcript.reduce((n, m) => n + estimateTokens(m.content), 0) + 300;
    let requestId: number;
    try { requestId = await reserveBackground(userId, costMicros(inputTokens, config.ai.summaryMaxOutputTokens)); }
    catch (err) { if (err instanceof HttpError) return 'skipped'; throw err; }

    let result: Awaited<ReturnType<Summarizer>>;
    try { result = await summarize(previous, transcript); }
    catch (err) {
      console.error(`[ai] summary generation failed (${(err as Error).name})`);
      await safeSettle(requestId, { state: 'refunded', costMicros: 0, refundQuota: false });
      return 'failed';
    }

    const updated = await query(
      `UPDATE ai_conversations SET encrypted_summary = $3, summary_nonce = $4, summary_authentication_tag = $5,
              summary_encryption_version = $6, summary_aad_version = $7, summary_through_id = $8
        WHERE id = $1 AND user_id = $2 AND summary_through_id < $8`,
      [conversationId, userId, ...encryptSummary(conversationId, result.summary), coversUpTo],
    );
    await safeSettle(requestId, {
      state: 'completed', refundQuota: false,
      costMicros: costMicros(result.usage?.promptTokens ?? inputTokens, result.usage?.completionTokens ?? estimateTokens(result.summary)),
      inputTokens: result.usage?.promptTokens ?? inputTokens, outputTokens: result.usage?.completionTokens ?? estimateTokens(result.summary),
    });
    if (updated.rowCount) return 'updated';
    return (await one('SELECT 1 AS ok FROM ai_conversations WHERE id = $1', [conversationId])) ? 'stale' : 'gone';
  } finally {
    inFlight.delete(conversationId);
  }
}

export function scheduleSummary(conversationId: number, userId: string): void {
  if (config.ai.summaryEveryMessages <= 0 || !config.ai.url || !config.ai.key) return;
  void updateSummary(conversationId, userId).catch(err => console.error(`[ai] summary update failed (${(err as Error)?.name || 'Error'})`));
}