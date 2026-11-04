import { config } from '../config.js';
import { HttpError } from '../middleware/errors.js';

const SYSTEM = 'You are a concise study assistant for university students. Explain topics or words simply, with a short example when useful. If you are unsure, say so.';
const UNAVAILABLE = 'Assistant unavailable, please try again';

/** Log the REAL reason in the backend terminal (never the API key, never shown to students). */
function logAiFailure(reason: string, status?: number, body?: string) {
  console.error(`[ai] ${reason}${status ? ` | HTTP ${status}` : ''}${body ? ` | ${body.slice(0, 600)}` : ''}`);
}

/**
 * Calls an OpenAI-compatible chat-completions API (Gemini's OpenAI-compatible endpoint). Only the question text and
 * the recent conversation are sent - never a name, e-mail or username (FR-20 / NFR-S8). The key stays on the server.
 */
export async function askAssistant({ question, history = [] }) {
  if (!config.ai.url || !config.ai.key) {
    logAiFailure(`AI_API_URL or AI_API_KEY is empty (url set: ${!!config.ai.url}, key set: ${!!config.ai.key}). Check backend/.env and restart the backend.`);
    throw new HttpError(503, UNAVAILABLE);
  }
  const messages = [
    { role: 'system', content: SYSTEM },
    ...history.slice(-6).filter(m => m && ['user', 'assistant'].includes(m.role)).map(m => ({ role: m.role, content: String(m.content ?? '').slice(0, 1000) })),
    { role: 'user', content: question },
  ];
  let res;
  try {
    res = await fetch(config.ai.url, {
      method: 'POST',
      signal: AbortSignal.timeout(config.ai.timeoutMs),
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.ai.key}` },
      // Gemini 3.5+ models ignore (and future ones reject) temperature/top_p/top_k, so they are not sent.
      body: JSON.stringify({ model: config.ai.model, messages, max_tokens: 700 }),
    });
  } catch (err) {
    logAiFailure(`network error or timeout calling ${config.ai.url}: ${(err as Error)?.name}: ${(err as Error)?.message}`);
    throw new HttpError(503, UNAVAILABLE);
  }
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    logAiFailure(`Gemini rejected the request (model "${config.ai.model}")`, res.status, body);
    if (res.status === 429) throw new HttpError(503, 'The AI provider is busy or its free quota is used up. Please try again in a minute.');
    throw new HttpError(503, UNAVAILABLE);
  }
  const data = await res.json().catch(() => null);
  const answer = data?.choices?.[0]?.message?.content;
  if (!answer) {
    logAiFailure('Gemini answered 200 but with no text', res.status, JSON.stringify(data));
    throw new HttpError(503, UNAVAILABLE);
  }
  return String(answer).trim();
}