import type { Pool } from 'pg';
import { assertDisposableTestPool } from './test-database-safety.js';

type TestAuth = {
  deleteUser(userId: string): Promise<void>;
};

export async function deleteEmptyTestUsers(pool: Pool, auth: TestAuth, emails: string[]) {
  await assertDisposableTestPool(pool, process.env.TEST_DATABASE_URL);
  const { rows } = await pool.query<{ id: string }>(
    'SELECT id FROM auth.users WHERE email = ANY($1::text[])',
    [emails],
  );
  for (const { id } of rows) {
    const { rows: [cleanup] } = await pool.query<{ completed: boolean }>(
      'SELECT public.complete_empty_storage_account_deletion($1) as completed',
      [id],
    );
    if (!cleanup?.completed) {
      throw new Error('Test account did not complete the guarded empty-storage cleanup lifecycle.');
    }
    await auth.deleteUser(id);
  }
}
