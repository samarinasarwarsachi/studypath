import 'dotenv/config';
import { parseChatEncryptionConfig } from './services/chat-crypto.js';

const env = process.env;
const num = (v, d) => (v === undefined || v === '' || Number.isNaN(Number(v)) ? d : Number(v));
const bool = (v, d) => (v === undefined || v === '' ? d : ['1', 'true', 'yes', 'on'].includes(String(v).toLowerCase()));
const list = (v, d) => (v ? String(v).split(',').map(s => s.trim()).filter(Boolean) : d);

export const config = Object.freeze({
  env: env.NODE_ENV || 'development',
  isProd: env.NODE_ENV === 'production',
  isTest: env.NODE_ENV === 'test',
  port: num(env.PORT, 4000),
  corsOrigins: list(env.CORS_ORIGINS, ['http://localhost:5173']),
  trustProxy: bool(env.TRUST_PROXY, false) ? 1 : false,

  db: Object.freeze({
    url: env.DATABASE_URL || '',
    ssl: bool(env.DATABASE_SSL, true),
    poolMax: num(env.DB_POOL_MAX, 10),
    statementTimeoutMs: num(env.DB_STATEMENT_TIMEOUT_MS, 15000),
  }),

  supabase: Object.freeze({
    url: (env.SUPABASE_URL || '').replace(/\/+$/, ''),
    anonKey: env.SUPABASE_ANON_KEY || '',
    serviceRoleKey: env.SUPABASE_SERVICE_ROLE_KEY || '',
    bucket: env.STORAGE_BUCKET || 'studypath-files',
  }),

   // AI study assistant. Primary provider: Google Gemini through its OpenAI-compatible endpoint
  // (https://generativelanguage.googleapis.com/v1beta/openai/chat/completions). Any other OpenAI-compatible
  // chat-completions API still works by changing AI_API_URL / AI_MODEL.
  ai: Object.freeze({
    url: env.AI_API_URL || '',
    key: env.AI_API_KEY || '',
    model: env.AI_MODEL || 'gemini-3.5-flash-lite',
    dailyLimit: num(env.AI_DAILY_LIMIT, 50),
    timeoutMs: num(env.AI_TIMEOUT_MS, 30000),         // per provider attempt
    maxOutputTokens: num(env.AI_MAX_OUTPUT_TOKENS, 1500),
    maxRetries: num(env.AI_MAX_RETRIES, 2),           // retries after the first attempt
    retryBaseMs: num(env.AI_RETRY_BASE_MS, 500),      // exponential backoff: base * 2^attempt (+ jitter)
    maxRetryDelayMs: num(env.AI_MAX_RETRY_DELAY_MS, 8000),
    maxConcurrentProviderCalls: num(env.AI_MAX_CONCURRENT_PROVIDER_CALLS, 3),
    circuitBreakerThreshold: num(env.AI_CIRCUIT_BREAKER_THRESHOLD, 3),
    circuitBreakerCooldownMs: num(env.AI_CIRCUIT_BREAKER_COOLDOWN_MS, 30000),
    historyTokenBudget: num(env.AI_HISTORY_TOKEN_BUDGET, 8000), // model-context budget for OLD messages (separate from the input limit)
    maxInputTokens: num(env.AI_MAX_INPUT_TOKENS, 12000),          // hard cap for the WHOLE prompt
    summaryEveryMessages: num(env.AI_SUMMARY_EVERY_MESSAGES, 8),   // 0 = summaries off
    summaryMaxOutputTokens: num(env.AI_SUMMARY_MAX_OUTPUT_TOKENS, 500),
    maxQuestionChars: num(env.AI_MAX_QUESTION_CHARS, 4000),      // one student message; frontend reads it from GET /ai/usage
    streamTimeoutMs: num(env.AI_STREAM_TIMEOUT_MS, 90000),       // whole streamed answer
    resetTimezone: env.AI_RESET_TIMEZONE || 'America/Los_Angeles',        // "a day" for the per-user quota AND the global cap
    globalDailyCapUsd: num(env.AI_GLOBAL_DAILY_CAP_USD, 5),
    globalDailyRequestLimit: num(env.AI_GLOBAL_DAILY_REQUEST_LIMIT, 0), // all students together; 0 = off. Match your Gemini free-tier RPD
    globalRequestsPerMinute: num(env.AI_GLOBAL_REQUESTS_PER_MINUTE, 0), // all students together; 0 = off. Match your Gemini free-tier RPM
    // USD per 1,000,000 tokens. Copy the current numbers for AI_MODEL from Google's pricing page; do not guess.
    pricing: Object.freeze({
      inputPerMTokUsd: num(env.AI_PRICE_INPUT_PER_MTOK_USD, 0),
      outputPerMTokUsd: num(env.AI_PRICE_OUTPUT_PER_MTOK_USD, 0),
      safetyFactor: num(env.AI_COST_SAFETY_FACTOR, 1.25),      // covers hidden "thinking" tokens and rounding
    }),
  }),

  chatEncryption: Object.freeze({
    provider: env.KEY_PROVIDER || 'env',                     // env | file | gcp  (see services/key-provider.ts)
    keys: env.CHAT_ENCRYPTION_KEYS || '',
    activeVersion: env.CHAT_ENCRYPTION_ACTIVE_VERSION || '',
    keysFile: env.CHAT_ENCRYPTION_KEYS_FILE || '',
    gcpSecret: env.CHAT_ENCRYPTION_GCP_SECRET || '',
  }),

  // NFR-M7: thresholds are configuration, not hard-coded in business logic.
  limits: Object.freeze({
    maxFileBytes: num(env.MAX_FILE_BYTES, 20 * 1024 * 1024), // matches files.size_bytes CHECK (20 MB)
    signedUrlSeconds: num(env.SIGNED_URL_SECONDS, 3600),
    bioWords: 60,
  }),

  // Section 4.8 of the proposal: +10 / -10, speed bonus +5 (<=1h) / +2 (<=24h) for a right resource.
  membership: Object.freeze({
    rightPoints: num(env.POINTS_RIGHT, 10),
    wrongPoints: num(env.POINTS_WRONG, -10),
    fastBonus: num(env.BONUS_FAST, 5),
    fastSeconds: num(env.BONUS_FAST_SECONDS, 3600),
    slowBonus: num(env.BONUS_SLOW, 2),
    slowSeconds: num(env.BONUS_SLOW_SECONDS, 86400),
  }),

  jobs: Object.freeze({ enabled: bool(env.ENABLE_JOBS, true) }),
});

/** Fail fast with ONE readable message listing everything that is missing. */
export function assertConfig() {
  const missing = [];
  if (!config.db.url) missing.push('DATABASE_URL');
  if (!config.supabase.url) missing.push('SUPABASE_URL');
  if (!config.supabase.anonKey) missing.push('SUPABASE_ANON_KEY');
  if (!config.supabase.serviceRoleKey) missing.push('SUPABASE_SERVICE_ROLE_KEY');
  if (config.chatEncryption.provider === 'env') {
    if (!config.chatEncryption.keys) missing.push('CHAT_ENCRYPTION_KEYS');
    if (!config.chatEncryption.activeVersion) missing.push('CHAT_ENCRYPTION_ACTIVE_VERSION');
  }
  if (!env.AI_PRICE_INPUT_PER_MTOK_USD) missing.push('AI_PRICE_INPUT_PER_MTOK_USD');
  if (!env.AI_PRICE_OUTPUT_PER_MTOK_USD) missing.push('AI_PRICE_OUTPUT_PER_MTOK_USD');
  if (missing.length) {
    throw new Error(`Missing required environment variables: ${missing.join(', ')}. Copy backend/.env.example to backend/.env and fill them in.`);
  }
  if (config.chatEncryption.provider === 'env') {
    parseChatEncryptionConfig(config.chatEncryption.keys, config.chatEncryption.activeVersion);
    if (config.isProd) console.warn('[keys] KEY_PROVIDER=env in production: make sure the keys come from your host\'s secret store, not a committed file.');
  }
  if (/YOUR|PROJECT_REF|REGION/.test(config.db.url)) {
    throw new Error('DATABASE_URL still contains placeholder text. Paste the real Supabase connection string.');
  }
}