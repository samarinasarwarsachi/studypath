// Builds a complete, empty test database from database/schema.sql and all migrations.
// Supabase's own parts (auth.users and its roles) are replaced by small stand-ins.
import { readFileSync, readdirSync } from 'node:fs';
import pg from 'pg';
import { assertDisposableTestDatabaseUrl } from './test-database-safety.js';

/** The PostgreSQL server for the tests, for example postgresql://postgres@127.0.0.1:15440 */
export const TEST_SERVER = (process.env.TEST_DATABASE_SERVER || 'postgresql://postgres@127.0.0.1:15440').replace(/\/+$/, '');

/** Only databases of this computer with "test" in their name are ever touched. */
export function testDatabaseUrl(name: string): string {
  if (!/^[a-z0-9_]+$/.test(name)) throw new Error(`Unsafe test database name: ${name}`);
  return assertDisposableTestDatabaseUrl(`${TEST_SERVER}/${name}`, name)!;
}

const sql = (path: string) => readFileSync(new URL(`../../../database/${path}`, import.meta.url), 'utf8');

async function withClient<T>(url: string, work: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try { return await work(client); } finally { await client.end(); }
}
const onServer = (statement: string) => withClient(`${TEST_SERVER}/postgres`, client => client.query(statement));

export async function dropTestDatabase(name: string) {
  testDatabaseUrl(name);
  await onServer(`drop database if exists ${name} with (force)`);
}

export async function copyTestDatabase(from: string, to: string) {
  testDatabaseUrl(from);
  await dropTestDatabase(to);
  await onServer(`create database ${to} template ${from}`);
  return testDatabaseUrl(to);
}

const SUPABASE_STAND_IN = `
  do $$ begin
    if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
    if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
    if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin bypassrls; end if;
  end $$;
  create schema auth;
  create table auth.users (
    id uuid primary key default gen_random_uuid(),
    email text unique,
    email_confirmed_at timestamptz,
    raw_user_meta_data jsonb,
    raw_app_meta_data jsonb,
    created_at timestamptz default now(),
    updated_at timestamptz default now(),
    last_sign_in_at timestamptz
  );
  create function auth.uid() returns uuid language sql stable as 'select null::uuid';
  create schema storage;
  create table storage.buckets (
    id text primary key, name text, public boolean default false, file_size_limit bigint, allowed_mime_types text[]
  );
`;

// schema.sql changes playlist_folder_items but never creates it, so its migration runs just before that line.
const FOLDERS = '20270102_playlist_folders.sql';
const NEEDS_FOLDERS = 'ALTER TABLE public.playlist_folder_items';

export async function buildTestDatabase(name: string) {
  const url = testDatabaseUrl(name);
  await dropTestDatabase(name);
  await onServer(`create database ${name}`);
  await withClient(url, async client => {
    const run = async (label: string, text: string) => {
      try { await client.query(text); } catch (error) {
        throw new Error(`${label}: ${error instanceof Error ? error.message : error}`);
      }
    };
    await run('Supabase stand-in', SUPABASE_STAND_IN);
    const schema = sql('schema.sql');
    const cut = schema.includes('CREATE TABLE IF NOT EXISTS public.playlist_folder_items') ? -1 : schema.indexOf(NEEDS_FOLDERS);
    if (cut < 0) await run('schema.sql', schema);
    else {
      await run('schema.sql (first part)', schema.slice(0, cut));
      await run(FOLDERS, sql(`migrations/${FOLDERS}`));
      await run('schema.sql (last part)', schema.slice(cut));
    }
    const migrations = readdirSync(new URL('../../../database/migrations/', import.meta.url)).filter(file => file.endsWith('.sql')).sort();
    for (const file of migrations) await run(file, sql(`migrations/${file}`));
    // The same list that npm run db:migrate keeps.
    await client.query('create table if not exists public.schema_migrations (filename text primary key, applied_at timestamptz not null default now())');
    await client.query('insert into public.schema_migrations(filename) select unnest($1::text[]) on conflict do nothing', [migrations]);
  });
  return url;
}
