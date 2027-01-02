import { readFileSync } from 'node:fs';
import type { Pool } from 'pg';
import { assertDisposableTestPool } from './test-database-safety.js';

const seedSql = readFileSync(new URL('../../../database/seed.sql', import.meta.url), 'utf8');
const researchSeedSql = readFileSync(new URL('../../../database/seed_research_fields.sql', import.meta.url), 'utf8');

export async function resetIntegrationDatabase(pool: Pool) {
  await assertDisposableTestPool(pool, process.env.TEST_DATABASE_URL);
  await pool.query('TRUNCATE auth.users CASCADE');
  await pool.query(`
    TRUNCATE TABLE
      public.storage_usage_movements,
      public.storage_account_normal_deletion_objects,
      public.storage_account_orphan_objects,
      public.storage_deletion_outbox,
      public.storage_orphan_cleanup,
      public.storage_provider_operation_attempts,
      public.storage_provider_operations,
      public.storage_object_lifecycle
    RESTART IDENTITY CASCADE
  `);
  await pool.query('DELETE FROM public.resources');
  await pool.query('DELETE FROM public.files');
  await pool.query('DELETE FROM public.auth_signup_notification_limits');
  await pool.query('DELETE FROM public.auth_verification_attempts');
  await pool.query(seedSql);
  await pool.query(researchSeedSql);
}
