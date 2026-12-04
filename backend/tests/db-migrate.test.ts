import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { normalizeMigrationSql } from '../scripts/migration-sql.js';
import { applyMigrationAtomically } from '../scripts/migration-transaction.js';
import {
  assertDisposableTestDatabaseUrl,
  connectDisposableTestClient,
} from './helpers/test-database-safety.js';

const databaseUrl = assertDisposableTestDatabaseUrl(process.env.TEST_DATABASE_URL);
const databaseSkip = databaseUrl
  ? false
  : 'set TEST_DATABASE_URL to a disposable PostgreSQL database';

test('migration transaction boundaries are moved under the runner transaction', () => {
  const sql = `-- migration
BEGIN;
CREATE TABLE example (id integer);
COMMIT;`;

  assert.equal(
    normalizeMigrationSql(sql),
    `
CREATE TABLE example (id integer);`,
  );
});

test('transaction keywords inside strings, comments and dollar-quoted bodies are preserved', () => {
  const sql = `SELECT 'COMMIT;';
/* BEGIN; */
DO $body$
BEGIN
  PERFORM 'COMMIT;';
END
$body$;
SELECT "COMMIT" FROM example;`;

  assert.equal(normalizeMigrationSql(sql), sql);
});

test('only plain transaction wrappers and their work/transaction variants are accepted', () => {
  assert.equal(
    normalizeMigrationSql('BEGIN TRANSACTION; SELECT 1; END WORK;'),
    ' SELECT 1;',
  );
  assert.throws(() => normalizeMigrationSql('COMMIT AND CHAIN;'), /Unsupported transaction-control/);
  assert.throws(() => normalizeMigrationSql('ROLLBACK;'), /Unsupported transaction-control/);
  assert.throws(() => normalizeMigrationSql('SAVEPOINT inner;'), /Unsupported transaction-control/);
  assert.throws(() => normalizeMigrationSql('PREPARE TRANSACTION \'id\';'), /PREPARE TRANSACTION/);
});

test('quoted semicolons and nested comments do not split SQL statements', () => {
  const sql = `BEGIN;
SELECT 'one; two', E'escaped\\\\'; /* outer /* nested; */ comment */
COMMIT;`;

  assert.equal(
    normalizeMigrationSql(sql),
    `\nSELECT 'one; two', E'escaped\\\\';`,
  );
});

test('migration schema changes roll back when the ledger insert fails', { skip: databaseSkip }, async () => {
  assert.ok(databaseUrl);
  const client = await connectDisposableTestClient(databaseUrl);
  const suffix = randomUUID().replace(/-/g, '');
  const tableName = `migration_atomicity_${suffix}`;
  const filename = `test_atomicity_${suffix}.sql`;
  const triggerName = `test_migration_ledger_failure_${suffix}`;
  const functionName = `test_migration_ledger_failure_${suffix}`;

  try {
    await client.query(`
      CREATE FUNCTION public.${functionName}() RETURNS trigger
      LANGUAGE plpgsql AS $body$
      BEGIN
        RAISE EXCEPTION 'intentional migration-ledger test failure';
      END
      $body$
    `);
    await client.query(`
      CREATE TRIGGER ${triggerName}
      BEFORE INSERT ON public.schema_migrations
      FOR EACH ROW WHEN (NEW.filename = '${filename}')
      EXECUTE FUNCTION public.${functionName}()
    `);

    await assert.rejects(
      applyMigrationAtomically(
        client,
        filename,
        `CREATE TABLE public.${tableName}(id integer);`,
      ),
      /failed and was rolled back: intentional migration-ledger test failure/,
    );

    const result = await client.query<{ table_exists: string | null; recorded: boolean }>(
      `SELECT to_regclass('public.${tableName}')::text AS table_exists,
              EXISTS (SELECT 1 FROM public.schema_migrations WHERE filename = $1) AS recorded`,
      [filename],
    );
    assert.equal(result.rows[0].table_exists, null);
    assert.equal(result.rows[0].recorded, false);
  } finally {
    await client.query(`DROP TRIGGER IF EXISTS ${triggerName} ON public.schema_migrations`);
    await client.query(`DROP FUNCTION IF EXISTS public.${functionName}()`);
    await client.end();
  }
});
