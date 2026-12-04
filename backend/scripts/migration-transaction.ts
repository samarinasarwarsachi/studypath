import type { PoolClient } from 'pg';

type MigrationClient = Pick<PoolClient, 'query'>;

export async function applyMigrationAtomically(
  client: MigrationClient,
  filename: string,
  sql: string,
): Promise<void> {
  let transactionOpen = false;
  try {
    await client.query('BEGIN');
    transactionOpen = true;
    await client.query(sql);
    await client.query(
      'INSERT INTO public.schema_migrations(filename) VALUES ($1)',
      [filename],
    );
    await client.query('COMMIT');
    transactionOpen = false;
  } catch (error) {
    let rollbackFailure: unknown;
    if (transactionOpen) {
      try {
        await client.query('ROLLBACK');
      } catch (rollbackError) {
        rollbackFailure = rollbackError;
      }
    }
    const message = error instanceof Error ? error.message : 'Unknown database error';
    const rollbackMessage = rollbackFailure instanceof Error
      ? ` Rollback also failed: ${rollbackFailure.message}`
      : '';
    throw new Error(`${filename} failed and was rolled back: ${message}${rollbackMessage}`);
  }
}
