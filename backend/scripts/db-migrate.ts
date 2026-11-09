// npm run db:migrate  -> applies every database/migrations/*.sql that has not been applied yet, in file-name order.
// Safe to run on an existing project: the migration files are idempotent, and the ones you already ran by hand are simply
// re-applied once and then recorded. Run it after database/schema.sql (and again after pulling new migrations).
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertConfig } from '../src/config.js';
import { getPool, closePool } from '../src/db.js';

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../database/migrations');
const ok = (m: string) => console.log(`  \u2713 ${m}`);
const fail = (m: string) => { console.error(`  \u2717 ${m}`); process.exitCode = 1; };

try {
  assertConfig();
  const pool = getPool();

  const { rows: [t] } = await pool.query(`select to_regclass('public.users') is not null as installed`);
  if (!t.installed) throw new Error('The base schema is not installed yet. Run database/schema.sql in the Supabase SQL Editor first.');

  // Bookkeeping table. RLS is switched on (no policies) like every other table, so the public Supabase API cannot read it.
  await pool.query(`create table if not exists public.schema_migrations (
    filename   text primary key,
    applied_at timestamptz not null default now())`);
  await pool.query('alter table public.schema_migrations enable row level security');

  const done = new Set((await pool.query('select filename from public.schema_migrations')).rows.map(r => r.filename));
  const files = readdirSync(dir).filter(f => f.endsWith('.sql')).sort();
  if (!files.length) throw new Error(`No migration files found in ${dir}`);

  let applied = 0;
  for (const file of files) {
    if (done.has(file)) { console.log(`  - ${file} (already applied)`); continue; }
    const client = await pool.connect();
    try {
      await client.query('begin');
      await client.query(readFileSync(path.join(dir, file), 'utf8'));
      await client.query('insert into public.schema_migrations(filename) values ($1)', [file]);
      await client.query('commit');
      ok(`applied ${file}`); applied++;
    } catch (e) {
      await client.query('rollback').catch(() => {});
      throw new Error(`${file} failed and was rolled back: ${e.message}`);
    } finally { client.release(); }
  }
  console.log(applied ? `\nDone: ${applied} migration(s) applied.` : '\nNothing to do: the database is up to date.');
} catch (e) { fail(e.message); }
await closePool();