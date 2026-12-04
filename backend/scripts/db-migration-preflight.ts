import { readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getPool, closePool } from '../src/db.js';
import { getStorageMigrationPreflightIssues } from './storage-migration-preflight.js';

const migrationDirectory = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../database/migrations',
);

try {
  const pool = getPool();
  const client = await pool.connect();
  try {
    const hasLedger = await client.query<{ installed: boolean }>(
      `SELECT to_regclass('public.schema_migrations') IS NOT NULL AS installed`,
    );
    const recorded = new Set<string>();
    if (hasLedger.rows[0]?.installed) {
      const rows = await client.query<{ filename: string }>(
        'SELECT filename FROM public.schema_migrations',
      );
      for (const row of rows.rows) recorded.add(row.filename);
    }
    const pending = readdirSync(migrationDirectory)
      .filter(file => file.endsWith('.sql'))
      .sort()
      .filter(file => !recorded.has(file));
    const issues = await getStorageMigrationPreflightIssues(client, pending, recorded);
    if (issues.length) {
      console.error('Storage migration preflight blocked:');
      for (const issue of issues) console.error(`- ${issue}`);
      process.exitCode = 1;
    } else {
      console.log(`Storage migration preflight passed (${pending.length} pending migration(s)).`);
      console.log('This result applies only to the database inspected by this command.');
    }
  } finally {
    client.release();
  }
} catch (error) {
  const message = error instanceof Error ? error.message : 'Unknown preflight error';
  console.error(`Storage migration preflight failed: ${message}`);
  process.exitCode = 1;
} finally {
  await closePool();
}
