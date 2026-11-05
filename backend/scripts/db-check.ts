// npm run db:check  -> verifies the .env database + Supabase settings and that the schema is installed.
import { config, assertConfig } from '../src/config.js';
import { getPool, closePool } from '../src/db.js';
import { adminClient } from '../src/services/supabase.js';

const EXPECTED = ['users', 'user_profiles', 'courses', 'playlists', 'questions', 'answers', 'resources', 'user_resources',
  'resource_requests', 'membership_events', 'membership_tiers', 'conversations', 'messages', 'notifications', 'notes', 'todo_tasks', 'reports', 'audit_logs', 'files',
  'auth_verification_attempts'];
const ok = m => console.log(`  \u2713 ${m}`);
const fail = m => { console.error(`  \u2717 ${m}`); process.exitCode = 1; };

try {
  assertConfig(); ok('environment variables present');
  const pool = getPool();
  const { rows: [r] } = await pool.query('select current_user as u, version() as v, current_setting(\'is_superuser\') as su');
  ok(`connected as "${r.u}" (${r.v.split(',')[0]})`);

  const { rows: t } = await pool.query(`select tablename from pg_tables where schemaname='public'`);
  const have = new Set(t.map(x => x.tablename));
  const missing = EXPECTED.filter(x => !have.has(x));
  missing.length
    ? fail(`missing tables: ${missing.join(', ')} -> for an existing database, run database/migrations/20261103_profile_auth.sql; for a fresh database, run database/schema.sql`)
    : ok(`schema installed (${have.size} tables)`);
  const { rows: [profileColumn] } = await pool.query(`
    select exists (
      select 1 from information_schema.columns
       where table_schema='public' and table_name='users' and column_name='full_name'
    ) as present
  `);
  profileColumn.present ? ok('profile full_name column installed') : fail('missing users.full_name -> run database/migrations/20261103_profile_auth.sql');

  const { rows: [bypass] } = await pool.query('select rolbypassrls as b from pg_roles where rolname = current_user');
  bypass?.b ? ok('role bypasses RLS (required: RLS is on and no policies exist)') : fail('this DB role does NOT bypass RLS - use the "postgres" user from the Supabase connection string');

  const { rows: [{ n }] } = await pool.query('select count(*)::int as n from courses');
  n ? ok(`${n} courses seeded`) : console.log('  - no courses yet: run database/seed.sql');

  const { error } = await adminClient().auth.admin.listUsers({ page: 1, perPage: 1 });
  error ? fail(`Supabase Auth admin API: ${error.message} (check SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY)`) : ok('Supabase Auth admin API reachable');
  const { data: b } = await adminClient().storage.getBucket(config.supabase.bucket);
  b ? ok(`storage bucket "${config.supabase.bucket}" exists (public=${b.public})`) : console.log(`  - bucket "${config.supabase.bucket}" will be created on first start`);
} catch (e) { fail(e.message); }
await closePool();
