import 'dotenv/config';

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

  ai: Object.freeze({
    url: env.AI_API_URL || '',
    key: env.AI_API_KEY || '',
    model: env.AI_MODEL || 'llama-3.1-8b-instant',
    dailyLimit: num(env.AI_DAILY_LIMIT, 50),
    timeoutMs: num(env.AI_TIMEOUT_MS, 30000),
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
    // Anti-gaming (risk R13): after this many rated requests between the SAME requester and owner inside the window, further ratings are recorded but earn 0 points.
    pairCap: num(env.PAIR_CAP, 3),
    pairWindowDays: num(env.PAIR_WINDOW_DAYS, 7),
  }),

  jobs: Object.freeze({ enabled: bool(env.ENABLE_JOBS, true) }),
  notesEncryptionKey: env.NOTES_ENCRYPTION_KEY || '',
});

/** Fail fast with ONE readable message listing everything that is missing. */
export function assertConfig() {
  const missing = [];
  if (!config.db.url) missing.push('DATABASE_URL');
  if (!config.supabase.url) missing.push('SUPABASE_URL');
  if (!config.supabase.anonKey) missing.push('SUPABASE_ANON_KEY');
  if (!config.supabase.serviceRoleKey) missing.push('SUPABASE_SERVICE_ROLE_KEY');
  if (!config.notesEncryptionKey) missing.push('NOTES_ENCRYPTION_KEY');
  if (missing.length) {
    throw new Error(`Missing required environment variables: ${missing.join(', ')}. Copy backend/.env.example to backend/.env and fill them in.`);
  }
  const keyBuf = Buffer.from(config.notesEncryptionKey, 'base64');
  if (keyBuf.length !== 32) {
    throw new Error(`NOTES_ENCRYPTION_KEY must be a 32-byte base64-encoded string (got ${keyBuf.length} bytes)`);
  }
  if (/YOUR|PROJECT_REF|REGION/.test(config.db.url)) {
    throw new Error('DATABASE_URL still contains placeholder text. Paste the real Supabase connection string.');
  }
}