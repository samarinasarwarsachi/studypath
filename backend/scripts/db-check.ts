
// npm run db:check -> verifies the .env database + Supabase settings and that the schema is installed.

import { config, assertConfig } from '../src/config.js';
import { getPool, closePool } from '../src/db.js';
import { adminClient } from '../src/services/supabase.js';

const EXPECTED = [
  'users',
  'user_profiles',
  'courses',
  'playlists',
  'questions',
  'answers',
  'resources',
  'user_resources',
  'resource_requests',
  'membership_events',
  'membership_tiers',
  'conversations',
  'messages',
  'notifications',
  'notes',
  'todo_tasks',
  'reports',
  'audit_logs',
  'files',
  'auth_verification_attempts',
  'auth_signup_notification_limits',
  'ai_conversations',
  'ai_messages',
  'ai_usage_daily',
];

const EXPECTED_AI_COLUMNS = [
  ['ai_conversations', 'id'],
  ['ai_conversations', 'user_id'],
  ['ai_conversations', 'title'],
  ['ai_conversations', 'created_at'],
  ['ai_conversations', 'updated_at'],
  ['ai_messages', 'id'],
  ['ai_messages', 'conversation_id'],
  ['ai_messages', 'role'],
  ['ai_messages', 'encrypted_content'],
  ['ai_messages', 'nonce'],
  ['ai_messages', 'authentication_tag'],
  ['ai_messages', 'encryption_version'],
  ['ai_messages', 'created_at'],
  ['ai_usage_daily', 'user_id'],
  ['ai_usage_daily', 'usage_date'],
  ['ai_usage_daily', 'request_count'],
];

const EXPECTED_AUTH_COLUMNS = [
  ['auth_verification_attempts', 'email_hash'],
  ['auth_verification_attempts', 'failed_attempts'],
  ['auth_verification_attempts', 'window_started_at'],
  ['auth_verification_attempts', 'locked_until'],
  ['auth_verification_attempts', 'resend_available_at'],
  ['auth_signup_notification_limits', 'email_hash'],
  ['auth_signup_notification_limits', 'sent_count'],
  ['auth_signup_notification_limits', 'window_started_at'],
];

const ok = (m: string) => console.log(`  \u2713 ${m}`);
const fail = (m: string) => {
  console.error(`  \u2717 ${m}`);
  process.exitCode = 1;
};

try {
  assertConfig();
  ok('environment variables present');

  const pool = getPool();

  const {
    rows: [r],
  } = await pool.query(
    "select current_user as u, version() as v, current_setting('is_superuser') as su",
  );

  ok(`connected as "${r.u}" (${r.v.split(',')[0]})`);

  const { rows: t } = await pool.query(
    `select tablename from pg_tables where schemaname = 'public'`,
  );

  const have = new Set(t.map((x) => x.tablename));
  const missing = EXPECTED.filter((x) => !have.has(x));

  if (missing.length) {
    fail(
      `missing tables: ${missing.join(', ')} -> for an existing database, run the applicable database/migrations/*.sql files; for a fresh database, run database/schema.sql and the required migrations`,
    );
  } else {
    ok(`schema installed (${have.size} tables)`);
  }

  const { rows: authColumns } = await pool.query(
    `select table_name, column_name
       from information_schema.columns
      where table_schema = 'public'
        and table_name in ('auth_verification_attempts', 'auth_signup_notification_limits')`,
  );
  const haveAuthColumns = new Set(
    authColumns.map((x) => `${x.table_name}.${x.column_name}`),
  );
  const missingAuthColumns = EXPECTED_AUTH_COLUMNS
    .map(([table, column]) => `${table}.${column}`)
    .filter((column) => !haveAuthColumns.has(column));
  missingAuthColumns.length
    ? fail(`authentication security schema is outdated (missing: ${missingAuthColumns.join(', ')})`)
    : ok('authentication security table columns installed');

  const { rows: authSecurityTables } = await pool.query(`
    select c.relname as table_name,
           c.relrowsecurity as rls_enabled,
           (has_table_privilege('anon', c.oid, 'SELECT')
             or has_table_privilege('anon', c.oid, 'INSERT')
             or has_table_privilege('anon', c.oid, 'UPDATE')
             or has_table_privilege('anon', c.oid, 'DELETE')) as anon_has_data_access,
           (has_table_privilege('authenticated', c.oid, 'SELECT')
             or has_table_privilege('authenticated', c.oid, 'INSERT')
             or has_table_privilege('authenticated', c.oid, 'UPDATE')
             or has_table_privilege('authenticated', c.oid, 'DELETE')) as authenticated_has_data_access
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'public'
       and c.relname in ('auth_verification_attempts', 'auth_signup_notification_limits')
       and c.relkind = 'r'
  `);
  for (const table of authSecurityTables) {
    if (!table.rls_enabled || table.anon_has_data_access || table.authenticated_has_data_access) {
      fail(`${table.table_name} must have RLS enabled and no anon/authenticated data privileges`);
    } else {
      ok(`${table.table_name} has RLS enabled and no anon/authenticated data privileges`);
    }
  }

  // Check the profile column added by the profile/auth migration.
  const {
    rows: [profileColumn],
  } = await pool.query(`
    select exists (
      select 1
      from information_schema.columns
      where table_schema = 'public'
        and table_name = 'users'
        and column_name = 'full_name'
    ) as present
  `);

  profileColumn.present
    ? ok('profile full_name column installed')
    : fail(
        'missing users.full_name -> run database/migrations/20261103_profile_auth.sql',
      );

  // Check AI encryption columns only when all expected tables exist.
  const AI_TABLES = [
    'ai_conversations',
    'ai_messages',
    'ai_usage_daily',
  ];

  if (AI_TABLES.every((x) => have.has(x))) {
    const { rows: actualColumns } = await pool.query(
      `select table_name, column_name
       from information_schema.columns
       where table_schema = 'public'
         and table_name in ('ai_conversations', 'ai_messages', 'ai_usage_daily')`,
    );

    const haveColumns = new Set(
      actualColumns.map((x) => `${x.table_name}.${x.column_name}`),
    );

    const missingColumns = EXPECTED_AI_COLUMNS
      .map(([table, column]) => `${table}.${column}`)
      .filter((column) => !haveColumns.has(column));

    missingColumns.length
      ? fail(
          `AI chat schema is outdated (missing: ${missingColumns.join(', ')}) -> configure CHAT_ENCRYPTION_KEYS and run npm run chat:migrate-encryption`,
        )
      : ok('AI chat encryption schema installed');
  }

  // Check whether the current database role bypasses RLS.
  const {
    rows: [bypass],
  } = await pool.query(
    'select rolbypassrls as b from pg_roles where rolname = current_user',
  );

  bypass?.b
    ? ok('role bypasses RLS (required: RLS is on and no policies exist)')
    : fail(
        'this DB role does NOT bypass RLS - use the "postgres" user from the Supabase connection string',
      );

  // Check whether course seed data exists.
  const {
    rows: [{ n }],
  } = await pool.query('select count(*)::int as n from courses');

  n
    ? ok(`${n} courses seeded`)
    : console.log('  - no courses yet: run database/seed.sql');

  // Check Supabase Auth admin API connectivity.
  const { error } = await adminClient().auth.admin.listUsers({
    page: 1,
    perPage: 1,
  });

  error
    ? fail(
        `Supabase Auth admin API: ${error.message} (check SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY)`,
      )
    : ok('Supabase Auth admin API reachable');

  // Check whether the configured private storage bucket exists.
  const { data: b } = await adminClient().storage.getBucket(config.supabase.bucket);

  b
    ? ok(`storage bucket "${config.supabase.bucket}" exists (public=${b.public})`)
    : console.log(
        `  - bucket "${config.supabase.bucket}" will be created on first start`,
      );
} catch (e) {
  fail(e instanceof Error ? e.message : String(e));
}

await closePool();
