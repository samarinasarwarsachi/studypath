
import 'dotenv/config';
import { parseChatEncryptionConfig } from './services/chat-crypto.js';
import { DEFAULT_MAX_FILE_BYTES } from './storage/validation.js';
import { resolveDatabaseSslCa } from './config/database-ssl-ca.js';

const env = process.env;
const EMAIL_ADDRESS_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const DEFAULT_DEV_OTP_EXPIRY_SECONDS = 120;
const num = (v, d) => (v === undefined || v === '' || Number.isNaN(Number(v)) ? d : Number(v));
const bool = (v, d) => (v === undefined || v === '' ? d : ['1', 'true', 'yes', 'on'].includes(String(v).toLowerCase()));
const list = (v, d) => (v ? String(v).split(',').map(s => s.trim()).filter(Boolean) : d);

export function resolveOtpExpirySeconds(value: string | undefined, nodeEnv: string | undefined) {
  return num(
    value,
    nodeEnv === 'production' ? 0 : DEFAULT_DEV_OTP_EXPIRY_SECONDS,
  );
}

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
    sslCa: resolveDatabaseSslCa(env.DATABASE_SSL_CA),
    poolMax: num(env.DB_POOL_MAX, 5),
    statementTimeoutMs: num(env.DB_STATEMENT_TIMEOUT_MS, 15000),
  }),

  supabase: Object.freeze({
    url: (env.SUPABASE_URL || '').replace(/\/+$/, ''),
    anonKey: env.SUPABASE_ANON_KEY || '',
    serviceRoleKey: env.SUPABASE_SERVICE_ROLE_KEY || '',
    bucket: env.STORAGE_BUCKET || 'studypath-files',
    otpExpirySeconds: resolveOtpExpirySeconds(env.SUPABASE_OTP_EXPIRY_SECONDS, env.NODE_ENV),
  }),
  storage: Object.freeze({
    provider: env.STORAGE_PROVIDER || 'b2',
  }),
  r2: Object.freeze({
    accountId: env.R2_ACCOUNT_ID || '',
    endpoint: env.R2_ENDPOINT || '',
    accessKeyId: env.R2_ACCESS_KEY_ID || '',
    secretAccessKey: env.R2_SECRET_ACCESS_KEY || '',
    bucket: env.R2_BUCKET || '',
    region: env.R2_REGION || 'auto',
  }),
  cloudflare: Object.freeze({
    fileDomain: (env.CLOUDFLARE_FILE_DOMAIN || '').replace(/\/+$/, ''),
    fileSigningSecret: env.CLOUDFLARE_FILE_SIGNING_SECRET || '',
  }),
  b2: Object.freeze({
    applicationKeyId: env.B2_APPLICATION_KEY_ID || '',
    applicationKey: env.B2_APPLICATION_KEY || '',
    bucket: env.B2_BUCKET || '',
    region: env.B2_REGION || 'eu-central-003',
    endpoint: env.B2_ENDPOINT || `https://s3.${env.B2_REGION || 'eu-central-003'}.backblazeb2.com`,
  }),
  email: Object.freeze({
    brevoApiKey: env.BREVO_API_KEY || '',
    fromAddress: env.STUDYPATH_EMAIL_FROM || '',
    fromName: env.STUDYPATH_EMAIL_FROM_NAME || 'StudyPath Team',
    appUrl: (env.STUDYPATH_APP_URL || '').replace(/\/+$/, ''),
  }),

  // AI study assistant. Primary provider: Google Gemini through its OpenAI-compatible endpoint.
  // Any other OpenAI-compatible chat-completions API also works by changing AI_API_URL / AI_MODEL.
  ai: Object.freeze({
    url: env.AI_API_URL || '',
    key: env.AI_API_KEY || '',
    model: env.AI_MODEL || 'gemini-3.5-flash-lite',
    dailyLimit: num(env.AI_DAILY_LIMIT, 50),
    timeoutMs: num(env.AI_TIMEOUT_MS, 30000),
    maxOutputTokens: num(env.AI_MAX_OUTPUT_TOKENS, 1500),
    maxRetries: num(env.AI_MAX_RETRIES, 2),
    retryBaseMs: num(env.AI_RETRY_BASE_MS, 500),
    maxRetryDelayMs: num(env.AI_MAX_RETRY_DELAY_MS, 8000),
    maxConcurrentProviderCalls: num(env.AI_MAX_CONCURRENT_PROVIDER_CALLS, 3),
    circuitBreakerThreshold: num(env.AI_CIRCUIT_BREAKER_THRESHOLD, 3),
    circuitBreakerCooldownMs: num(env.AI_CIRCUIT_BREAKER_COOLDOWN_MS, 30000),
    historyTokenBudget: num(env.AI_HISTORY_TOKEN_BUDGET, 8000),
    maxInputTokens: num(env.AI_MAX_INPUT_TOKENS, 12000),
    summaryEveryMessages: num(env.AI_SUMMARY_EVERY_MESSAGES, 8),
    summaryMaxOutputTokens: num(env.AI_SUMMARY_MAX_OUTPUT_TOKENS, 500),
    maxQuestionChars: num(env.AI_MAX_QUESTION_CHARS, 4000),
    streamTimeoutMs: num(env.AI_STREAM_TIMEOUT_MS, 90000),
    perfLogging: bool(env.AI_PERF_LOG, false),
    resetTimezone: env.AI_RESET_TIMEZONE || 'America/Los_Angeles',
    globalDailyCapUsd: num(env.AI_GLOBAL_DAILY_CAP_USD, 5),
    globalDailyRequestLimit: num(env.AI_GLOBAL_DAILY_REQUEST_LIMIT, 0),
    globalRequestsPerMinute: num(env.AI_GLOBAL_REQUESTS_PER_MINUTE, 0),

    // USD per 1,000,000 tokens.
    pricing: Object.freeze({
      inputPerMTokUsd: num(env.AI_PRICE_INPUT_PER_MTOK_USD, 0),
      outputPerMTokUsd: num(env.AI_PRICE_OUTPUT_PER_MTOK_USD, 0),
      safetyFactor: num(env.AI_COST_SAFETY_FACTOR, 1.25),
    }),
  }),

  // Moderation and subject checks for Courses. Separate from the AI chat so they never use its quota.
  courseAi: Object.freeze({
    url: env.COURSE_AI_API_URL || 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
    key: env.COURSE_AI_API_KEY || '',
    model: env.COURSE_AI_MODEL || 'gemini-3.5-flash-lite',
  }),

  // Courses search: spelling and study check (Groq free tier).
  groq: Object.freeze({
    key: env.GROQ_API_KEY || '',
    model: env.GROQ_MODEL || 'openai/gpt-oss-20b',
  }),

  // YouTube allows 100 searches a day for the whole app.
  courseSearch: Object.freeze({
    dailySearches: num(env.YOUTUBE_DAILY_SEARCHES, 90),
    preloadPerDay: num(env.YOUTUBE_PRELOAD_DAILY, 20),
    uncheckedPerUser: num(env.SEARCH_UNCHECKED_USER_DAILY, 3),
  }),

  youtube: Object.freeze({
    apiKey: env.YOUTUBE_API_KEY || '',
    userDailySearches: num(env.YOUTUBE_USER_DAILY_SEARCHES, 15),
  }),

  chatEncryption: Object.freeze({
    provider: env.KEY_PROVIDER || 'env',
    keys: env.CHAT_ENCRYPTION_KEYS || '',
    activeVersion: env.CHAT_ENCRYPTION_ACTIVE_VERSION || '',
    keysFile: env.CHAT_ENCRYPTION_KEYS_FILE || '',
    gcpSecret: env.CHAT_ENCRYPTION_GCP_SECRET || '',
  }),

  // NFR-M7: thresholds are configuration, not hard-coded in business logic.
  limits: Object.freeze({
    maxFileBytes: DEFAULT_MAX_FILE_BYTES,
    maxBufferedFileBytes: 20 * 1024 * 1024,
    signedUrlSeconds: num(env.SIGNED_URL_SECONDS, 900),
    multipartPartBytes: 10 * 1024 * 1024,
    multipartConcurrency: 3,
    multipartRetries: 3,
    bioWords: 60,
  }),

  // Section 4.8 of the proposal: +10 / -10, speed bonus +5 (<=1h) / +2 (<=24h).
  membership: Object.freeze({
    rightPoints: num(env.POINTS_RIGHT, 10),
    wrongPoints: num(env.POINTS_WRONG, -10),
    fastBonus: num(env.BONUS_FAST, 5),
    fastSeconds: num(env.BONUS_FAST_SECONDS, 3600),
    slowBonus: num(env.BONUS_SLOW, 2),
    slowSeconds: num(env.BONUS_SLOW_SECONDS, 86400),

    // Anti-gaming: limit repeated ratings between the same requester and owner.
    pairCap: num(env.PAIR_CAP, 3),
    pairWindowDays: num(env.PAIR_WINDOW_DAYS, 7),
  }),

  jobs: Object.freeze({
    enabled: bool(env.ENABLE_JOBS, true),
  }),

  // Encryption key for private Notes content.
  notesEncryptionKey: env.NOTES_ENCRYPTION_KEY || '',
});

/** Fail fast with ONE readable message listing everything that is missing. */
export function assertConfig() {
  const missing = [];
  if (config.isProd && !config.db.ssl) {
    throw new Error('DATABASE_SSL must be enabled in production.');
  }
  if (env.MAX_FILE_BYTES !== undefined && env.MAX_FILE_BYTES !== '') {
    const configuredMax = Number(env.MAX_FILE_BYTES);
    if (!Number.isSafeInteger(configuredMax) || configuredMax !== DEFAULT_MAX_FILE_BYTES) {
      throw new Error(`MAX_FILE_BYTES must be exactly ${DEFAULT_MAX_FILE_BYTES} (500 MiB).`);
    }
  }

  if (!['b2', 'r2', 'supabase'].includes(config.storage.provider)) {
    throw new Error('STORAGE_PROVIDER must be b2, r2, or supabase.');
  }
  if (config.storage.provider === 'b2') {
    if (!config.b2.bucket) missing.push('B2_BUCKET');
    if (!config.b2.applicationKeyId) missing.push('B2_APPLICATION_KEY_ID');
    if (!config.b2.applicationKey) missing.push('B2_APPLICATION_KEY');
    if (!config.b2.region) missing.push('B2_REGION');
  }
  if (!config.db.url) missing.push('DATABASE_URL');
  if (!config.supabase.url) missing.push('SUPABASE_URL');
  if (!config.supabase.anonKey) missing.push('SUPABASE_ANON_KEY');
  if (!config.supabase.serviceRoleKey) missing.push('SUPABASE_SERVICE_ROLE_KEY');
  if (config.storage.provider === 'r2') {
    if (!config.r2.bucket) missing.push('R2_BUCKET');
    if (!config.r2.accessKeyId) missing.push('R2_ACCESS_KEY_ID');
    if (!config.r2.secretAccessKey) missing.push('R2_SECRET_ACCESS_KEY');
    if (!config.r2.endpoint && !config.r2.accountId) missing.push('R2_ENDPOINT or R2_ACCOUNT_ID');
  }
  if (env.CLOUDFLARE_FILE_DOMAIN && !config.cloudflare.fileSigningSecret) {
    missing.push('CLOUDFLARE_FILE_SIGNING_SECRET');
  }

  if (!config.notesEncryptionKey) {
    missing.push('NOTES_ENCRYPTION_KEY');
  }

  if (config.chatEncryption.provider === 'env') {
    if (!config.chatEncryption.keys) missing.push('CHAT_ENCRYPTION_KEYS');
    if (!config.chatEncryption.activeVersion) missing.push('CHAT_ENCRYPTION_ACTIVE_VERSION');
  }

  if (!env.AI_PRICE_INPUT_PER_MTOK_USD) {
    missing.push('AI_PRICE_INPUT_PER_MTOK_USD');
  }

  if (!env.AI_PRICE_OUTPUT_PER_MTOK_USD) {
    missing.push('AI_PRICE_OUTPUT_PER_MTOK_USD');
  }

  if (config.isProd) {
    if (!config.email.brevoApiKey) missing.push('BREVO_API_KEY');
    if (!config.email.fromAddress) missing.push('STUDYPATH_EMAIL_FROM');
    if (!config.email.appUrl) missing.push('STUDYPATH_APP_URL');
    if (!Number.isInteger(config.supabase.otpExpirySeconds) || config.supabase.otpExpirySeconds <= 0) {
      missing.push('SUPABASE_OTP_EXPIRY_SECONDS');
    }
    if (config.email.fromAddress && !EMAIL_ADDRESS_RE.test(config.email.fromAddress)) {
      throw new Error('STUDYPATH_EMAIL_FROM must be a valid email address.');
    }
  }

  if (missing.length) {
    throw new Error(
      `Missing required environment variables: ${missing.join(', ')}. Copy backend/.env.example to backend/.env and fill them in.`
    );
  }

  const keyBuf = Buffer.from(config.notesEncryptionKey, 'base64');

  if (keyBuf.length !== 32) {
    throw new Error(
      `NOTES_ENCRYPTION_KEY must be a 32-byte base64-encoded string (got ${keyBuf.length} bytes)`
    );
  }

  if (config.chatEncryption.provider === 'env') {
    parseChatEncryptionConfig(
      config.chatEncryption.keys,
      config.chatEncryption.activeVersion
    );

    if (config.isProd) {
      console.warn(
        '[keys] KEY_PROVIDER=env in production: make sure the keys come from your host\'s secret store, not a committed file.'
      );
    }
  }

  if (/YOUR|PROJECT_REF|REGION/.test(config.db.url)) {
    throw new Error(
      'DATABASE_URL still contains placeholder text. Paste the real Supabase connection string.'
    );
  }

  if (config.email.appUrl) {
    let appUrl: URL;
    try {
      appUrl = new URL(config.email.appUrl);
    } catch {
      throw new Error('STUDYPATH_APP_URL must be an absolute URL.');
    }
    if (appUrl.username || appUrl.password || appUrl.search || appUrl.hash) {
      throw new Error('STUDYPATH_APP_URL must not include credentials, a query, or a fragment.');
    }
    if (appUrl.protocol !== 'https:' && !(appUrl.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(appUrl.hostname))) {
      throw new Error('STUDYPATH_APP_URL must use HTTPS outside local development.');
    }
  }
}
