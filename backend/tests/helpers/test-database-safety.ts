import pg from 'pg';
import type { Pool } from 'pg';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

function parseDisposableUrl(value: string | undefined, confirmation: string | undefined) {
  if (!value) return null;

  let target: URL;
  try {
    target = new URL(value);
  } catch {
    throw new Error('TEST_DATABASE_URL must be a valid PostgreSQL URL.');
  }
  if (!['postgres:', 'postgresql:'].includes(target.protocol)
    || !LOOPBACK_HOSTS.has(target.hostname.toLowerCase())
    || target.search
    || target.hash) {
    throw new Error('Database tests require a loopback PostgreSQL URL without query options.');
  }

  const database = decodeURIComponent(target.pathname.replace(/^\/+/, ''));
  if (!database || !/test|disposable/i.test(database)) {
    throw new Error('Database tests require a database name containing "test" or "disposable".');
  }
  if (confirmation !== database) {
    throw new Error('Set STUDYPATH_TEST_DB_CONFIRM to the exact disposable database name before running database tests.');
  }
  return { target, database };
}

export function assertDisposableTestDatabaseUrl(
  value: string | undefined,
  confirmation = process.env.STUDYPATH_TEST_DB_CONFIRM,
): string | undefined {
  parseDisposableUrl(value, confirmation);
  return value;
}

export async function assertDisposableTestPool(pool: Pool, value: string | undefined) {
  const parsed = parseDisposableUrl(value, process.env.STUDYPATH_TEST_DB_CONFIRM);
  if (!parsed) throw new Error('A disposable TEST_DATABASE_URL is required.');

  const options = pool.options;
  const configuredHost = options.host || parsed.target.hostname;
  const configuredDatabase = options.database || parsed.database;
  if (!LOOPBACK_HOSTS.has(configuredHost.toLowerCase())
    || configuredDatabase !== parsed.database) {
    throw new Error('The database pool does not match the confirmed loopback test database.');
  }

  const { rows: [identity] } = await pool.query('select current_database() as database_name');
  if (identity?.database_name !== parsed.database) {
    throw new Error('Connected database identity does not match the confirmed disposable test database.');
  }
}

export async function connectDisposableTestClient(value: string | undefined) {
  const parsed = parseDisposableUrl(value, process.env.STUDYPATH_TEST_DB_CONFIRM);
  if (!parsed) throw new Error('A disposable TEST_DATABASE_URL is required.');

  const client = new pg.Client({ connectionString: value });
  await client.connect();
  try {
    const { rows: [identity] } = await client.query('select current_database() as database_name');
    if (identity?.database_name !== parsed.database) {
      throw new Error('Connected database identity does not match the confirmed disposable test database.');
    }
    return client;
  } catch (error) {
    await client.end();
    throw error;
  }
}
