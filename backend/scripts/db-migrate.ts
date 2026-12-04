// npm run db:migrate -> applies unrecorded database/migrations/*.sql in file-name order.
// A migration and its schema_migrations record are committed in one transaction.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getPool, closePool } from '../src/db.js';
import { normalizeMigrationSql } from './migration-sql.js';
import { applyMigrationAtomically } from './migration-transaction.js';
import { getStorageMigrationPreflightIssues } from './storage-migration-preflight.js';

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../database/migrations');
const ok = (m: string) => console.log(`  \u2713 ${m}`);
const fail = (m: string) => { console.error(`  \u2717 ${m}`); process.exitCode = 1; };

try {
  const pool = getPool();
  const client = await pool.connect();
  let lockHeld = false;
  let transactionOpen = false;
  try {
    await client.query('SELECT pg_advisory_lock(192837465, 564738291)');
    lockHeld = true;

    const { rows: [base] } = await client.query(
      `SELECT to_regclass('public.users') IS NOT NULL AS installed`,
    );
    if (!base.installed) {
      throw new Error('The base schema is not installed. Apply the project base schema before migrations.');
    }

    const { rows: [ledger] } = await client.query(
      `SELECT to_regclass('public.schema_migrations') IS NOT NULL AS installed`,
    );
    const done = new Set<string>();
    if (ledger.installed) {
      const recorded = await client.query<{ filename: string }>(
        'SELECT filename FROM public.schema_migrations',
      );
      for (const row of recorded.rows) done.add(row.filename);
    }
    const files = readdirSync(dir).filter(file => file.endsWith('.sql')).sort();
    if (!files.length) throw new Error(`No migration files found in ${dir}`);

    const pending = files.filter(file => !done.has(file));
    const migrations = pending.map(file => ({
      file,
      sql: normalizeMigrationSql(readFileSync(path.join(dir, file), 'utf8')),
    }));
    const issues = await getStorageMigrationPreflightIssues(client, pending, done);
    if (issues.length) {
      throw new Error(`Storage migration preflight blocked:\n- ${issues.join('\n- ')}`);
    }

    await client.query('BEGIN');
    transactionOpen = true;
    await client.query(`CREATE TABLE IF NOT EXISTS public.schema_migrations (
      filename text PRIMARY KEY,
      applied_at timestamptz NOT NULL DEFAULT now()
    )`);
    await client.query('ALTER TABLE public.schema_migrations ENABLE ROW LEVEL SECURITY');
    await client.query('COMMIT');
    transactionOpen = false;

    let applied = 0;
    for (const migration of migrations) {
      await applyMigrationAtomically(client, migration.file, migration.sql);
      ok(`applied ${migration.file}`);
      applied += 1;
    }
    console.log(applied
      ? `\nDone: ${applied} migration(s) applied.`
      : '\nNothing to do: the database is up to date.');
  } finally {
    if (transactionOpen) await client.query('ROLLBACK').catch(() => {});
    if (lockHeld) await client.query('SELECT pg_advisory_unlock(192837465, 564738291)').catch(() => {});
    client.release();
  }
} catch (error) {
  fail(error instanceof Error ? error.message : 'Unknown migration error');
} finally {
  await closePool();
}