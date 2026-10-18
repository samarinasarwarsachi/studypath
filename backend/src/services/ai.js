import { config } from '../config.js';
import { HttpError } from '../middleware/errors.js';

const SYSTEM = 'You are a concise study assistant for university students. Explain topics or words simply, with a short example when useful. If you are unsure, say so.';

/**
 * Calls an OpenAI-compatible chat-completions API. Only the question text and the recent conversation are sent -
 * never a name, e-mail or username (FR-20 / NFR-S8). The key stays on the server.
 */
export async function askAssistant({ question, history = [] }) {
  if (!config.ai.url || !config.ai.key) throw new HttpError(503, 'Assistant unavailable, please try again');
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
      body: JSON.stringify({ model: config.ai.model, messages, max_tokens: 700, temperature: 0.4 }),
    });
  } catch {
    throw new HttpError(503, 'Assistant unavailable, please try again');
  }
  if (!res.ok) throw new HttpError(503, 'Assistant unavailable, please try again');
  const data = await res.json().catch(() => null);
  const answer = data?.choices?.[0]?.message?.content;
  if (!answer) throw new HttpError(503, 'Assistant unavailable, please try again');
  return String(answer).trim();
}
