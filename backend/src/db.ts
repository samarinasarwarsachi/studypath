import pg from 'pg';
import { config } from './config.js';

// bigint (int8) -> JS number: ids and counts are far below 2^53, and JSON clients expect numbers, not strings.
pg.types.setTypeParser(20, v => Number(v));
// date -> 'YYYY-MM-DD' string (no timezone shifting of a calendar date such as todo_tasks.task_date).
pg.types.setTypeParser(1082, v => v);

let pool: pg.Pool | undefined;

export function getPool() {
  if (pool) return pool;
  if (!config.db.url) throw new Error('DATABASE_URL is not set');
  pool = new pg.Pool({
    connectionString: config.db.url,
    ssl: config.db.ssl ? {
      rejectUnauthorized: true,
      ...(config.db.sslCa ? { ca: config.db.sslCa.replace(/\\n/g, '\n') } : {}),
    } : false,
    max: config.db.poolMax,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    statement_timeout: config.db.statementTimeoutMs,
    query_timeout: config.db.statementTimeoutMs + 5_000,
    application_name: 'studypath-api',
    keepAlive: true,
  });
  // An idle client can be dropped by the pooler; never let that crash the process.
  pool.on('error', err => console.error('[db] idle client error:', err.message));
  return pool;
}

type DbRunner = {
  query: (text: string, params?: any[]) => Promise<pg.QueryResult>;
};
type DbHelpers = {
  query: DbRunner['query'];
  rows: (text: string, params?: any[]) => Promise<any[]>;
  one: (text: string, params?: any[]) => Promise<any | null>;
};
export type DbTransaction = DbHelpers;
const wrap = (runner: DbRunner): DbHelpers => ({
  query: (text, params) => runner.query(text, params),
  rows: async (text, params) => (await runner.query(text, params)).rows,
  one: async (text, params) => (await runner.query(text, params)).rows[0] ?? null,
});

const base = wrap({ query: (t, p) => getPool().query(t, p) });
export const query = base.query;
export const rows = base.rows;
export const one = base.one;

/**
 * Run fn(t) inside a transaction. `t` has the same query/rows/one helpers.
 * Commits on success, rolls back on any throw, always releases the client.
 */
export async function tx<T>(fn: (transaction: DbHelpers) => Promise<T> | T): Promise<T> {
  const client = await getPool().connect();
  let broken = false;
  try {
    await client.query('BEGIN');
    const result = await fn(wrap(client));
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try { await client.query('ROLLBACK'); } catch { broken = true; }
    throw err;
  } finally {
    client.release(broken || undefined);
  }
}

export async function ping() {
  const r = await getPool().query('select 1 as ok, now() as now');
  return r.rows[0];
}


export async function checkProfileAuthSchema() {
  const result = await getPool().query(`
    SELECT
      current_database() AS database_name,
      current_user AS database_user,
      inet_server_addr()::text AS server_address,
      EXISTS (
        SELECT 1
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'users'
          AND column_name = 'full_name'
      ) AS has_full_name,
      to_regclass('public.auth_verification_attempts') IS NOT NULL
        AS has_verification_attempts,
      to_regclass('public.auth_signup_notification_limits') IS NOT NULL
        AS has_signup_notification_limits
  `);

  console.log('[db] schema diagnostic:', result.rows[0]);

  const schema = result.rows[0];
  const missing = [];

  if (!schema.has_full_name) missing.push('users.full_name');
  if (!schema.has_verification_attempts) {
    missing.push('auth_verification_attempts');
  }
  if (!schema.has_signup_notification_limits) {
    missing.push('auth_signup_notification_limits');
  }

  if (missing.length) {
    throw new Error(
      `Database schema is missing ${missing.join(' and ')}.`
    );
  }
}

export async function closePool() {
  if (pool) { const p = pool; pool = undefined; await p.end(); }
}

/** Test helper: use an already-created pool (keeps tests independent of .env). */
export function __setPoolForTests(p: pg.Pool) { pool = p; }
