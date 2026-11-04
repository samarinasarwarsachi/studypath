// npm run ai:check  -> sends ONE tiny request to Gemini using backend/.env and prints exactly what Google answers.
// It never prints your API key.
import { config } from '../src/config.js';

const ok = (m: string) => console.log(`  \u2713 ${m}`);
const fail = (m: string) => { console.error(`  \u2717 ${m}`); process.exitCode = 1; };

console.log('AI settings being used:');
console.log(`  AI_API_URL = ${config.ai.url || '(empty)'}`);
console.log(`  AI_MODEL   = ${config.ai.model}`);
console.log(`  AI_API_KEY = ${config.ai.key ? `set (${config.ai.key.length} chars, starts with "${config.ai.key.slice(0, 3)}")` : '(empty)'}`);
console.log(`  AI_DAILY_LIMIT = ${config.ai.dailyLimit}\n`);

if (!config.ai.url || !config.ai.key) {
  fail('AI_API_URL or AI_API_KEY is empty in backend/.env');
} else {
  try {
    const res = await fetch(config.ai.url, {
      method: 'POST',
      signal: AbortSignal.timeout(config.ai.timeoutMs),
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.ai.key}` },
      body: JSON.stringify({ model: config.ai.model, messages: [{ role: 'user', content: 'Reply with the single word: pong' }], max_tokens: 20 }),
    });
    const text = await res.text();
    console.log(`HTTP status from Google: ${res.status}`);
    console.log(text.slice(0, 800), '\n');
    if (res.ok) ok('Gemini replied - the key, URL and model are all fine.');
    else fail('Gemini rejected the request. Read the "message" above: it says exactly why.');
  } catch (e) {
    fail(`Could not reach Gemini: ${(e as Error).name}: ${(e as Error).message}`);
  }
}