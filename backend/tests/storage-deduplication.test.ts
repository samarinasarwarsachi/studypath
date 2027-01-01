import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';

import {
  assertDisposableTestDatabaseUrl,
  connectDisposableTestClient,
} from './helpers/test-database-safety.js';
import { normalizeMigrationSql } from '../scripts/migration-sql.js';

const migrationUrl = new URL(
  '../../database/migrations/019_global_file_deduplication.sql',
  import.meta.url,
);
const schemaUrl = new URL('../../database/schema.sql', import.meta.url);
const accountCleanupUrl = new URL(
  '../../database/migrations/20261205_storage_worker_and_shared_file_cleanup.sql',
  import.meta.url,
);
const migration006Url = new URL(
  '../../database/migrations/006_phase4_storage_lifecycle.sql',
  import.meta.url,
);
const migration007Url = new URL(
  '../../database/migrations/007_phase4_storage_lifecycle_corrections.sql',
  import.meta.url,
);
const runtimeCorrectionsUrl = new URL(
  '../../database/migrations/20261211_deduplication_runtime_corrections.sql',
  import.meta.url,
);
const lifecycleCorrectionsUrl = new URL(
  '../../database/migrations/20261212_storage_lifecycle_claim_and_account_guard_corrections.sql',
  import.meta.url,
);
const preflightUrl = new URL(
  '../scripts/storage-migration-preflight.ts',
  import.meta.url,
);

const databaseUrl = assertDisposableTestDatabaseUrl(process.env.TEST_DATABASE_URL);
const skip = databaseUrl
  ? false
  : 'set TEST_DATABASE_URL and STUDYPATH_TEST_DB_CONFIRM to the confirmed disposable PostgreSQL database';

async function connectTimedDisposableTestClient() {
  assert.ok(databaseUrl);
  const client = await connectDisposableTestClient(databaseUrl);
  await client.query(`
    SET statement_timeout = '15s';
    SET lock_timeout = '15s';
  `);
  return client;
}

async function runInTransactionAndCommit(
  client: Awaited<ReturnType<typeof connectDisposableTestClient>>,
  label: string,
  sql: string,
  params: unknown[],
) {
  try {
    const result = await client.query(sql, params);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    const message = error instanceof Error ? error.message : 'unknown database error';
    throw new Error(`[dedup concurrent] ${label} failed: ${message}`);
  }
}

async function awaitAllSettled<T>(
  operations: Promise<T>[],
  label: string,
) {
  const settled = await Promise.allSettled(operations);
  const failure = settled.find(
    (result): result is PromiseRejectedResult => result.status === 'rejected',
  );
  if (failure) {
    const message = failure.reason instanceof Error
      ? failure.reason.message
      : 'unknown database error';
    throw new Error(`[dedup concurrent] ${label} failed: ${message}`);
  }
  return settled.map(result =>
    (result as PromiseFulfilledResult<T>).value,
  );
}


async function cleanupConcurrentTestRows(
  setup: Awaited<ReturnType<typeof connectDisposableTestClient>>,
  ownerId: string,
  objectKeys: string[],
) {
  await setup.query('BEGIN');
  try {
    await setup.query(
      `update public.storage_account_deletion
       set state='inactive', updated_at=now()
       where user_id=$1`,
      [ownerId],
    );

    const files = await setup.query(
      `select id, storage_key, size_bytes
       from public.files
       where storage_key=any($1::text[])`,
      [objectKeys],
    );

    if (files.rows.length > 0) {
      const cleanupQuota = await setup.query(
        `update public.storage_quotas
         set used_bytes = coalesce((
           select sum(f.size_bytes)
           from public.files as f
           where f.storage_key=any($2::text[])
             and f.owner_id=$1
         ),0)
         where user_id=$1`,
        [ownerId, objectKeys],
      );

      if (cleanupQuota.rowCount !== 1) {
        throw new Error('Concurrent test cleanup could not prepare the owner quota');
      }
    }

    for (const file of files.rows) {
      const queued = await setup.query(
        'select public.request_storage_file_deletion($1,$2) as id',
        [file.id, ownerId],
      );
      const outboxId = queued.rows[0]?.id as number | undefined;
      if (!outboxId) {
        throw new Error('Concurrent test cleanup could not queue file deletion');
      }

      const claim = await setup.query(
        'select * from public.claim_normal_deletion($1,$2,$3)',
        [outboxId, 'dedup-test-cleanup', 30],
      );
      const claimed = claim.rows[0];
      if (!claimed) {
        throw new Error('Concurrent test cleanup could not claim file deletion');
      }

      await setup.query(
        `update public.storage_provider_operations
         set state='confirmed_success', terminal_at=now(), updated_at=now()
         where id=$1`,
        [claimed.provider_operation_id],
      );

      await setup.query(
        `update public.storage_provider_operation_attempts
         set state='confirmed_success', terminal_at=now(),
             result_verified_at=now()
         where id=$1`,
        [claimed.provider_attempt_id],
      );

      await setup.query(
        'select public.finalize_storage_file_deletion($1,$2,$3,$4,$5,$6)',
        [
          outboxId,
          claimed.provider_operation_id,
          claimed.provider_attempt_id,
          'dedup-test-cleanup',
          claimed.lease_generation,
          claimed.lease_token,
        ],
      );

      await setup.query('delete from public.files where id=$1', [file.id]);
    }

    const quotaReset = await setup.query(
      `update public.storage_quotas
       set used_bytes = 0
       where user_id = $1
         and reserved_bytes = 0
         and not exists (
           select 1
           from public.files f
           where f.owner_id = $1
         )`,
      [ownerId],
    );

    if (quotaReset.rowCount !== 1) {
      throw new Error(
        'Concurrent test cleanup could not reconcile the owner quota',
      );
    }

    await setup.query(
      `update public.storage_account_deletion
       set state='completed', updated_at=now()
       where user_id=$1`,
      [ownerId],
    );

    await setup.query('delete from auth.users where id=$1', [ownerId]);

    await setup.query(
      'delete from public.storage_usage_movements where owner_id=$1',
      [ownerId],
    );

    await setup.query(
      'delete from public.storage_deletion_outbox where owner_id=$1',
      [ownerId],
    );

    await setup.query(
      `delete from public.storage_provider_operation_attempts
       where provider='supabase' and object_key=any($1::text[])`,
      [objectKeys],
    );

    await setup.query(
      `delete from public.storage_provider_operations
       where provider='supabase' and object_key=any($1::text[])`,
      [objectKeys],
    );

    await setup.query(
      `delete from public.storage_cleanup_queue
       where provider='supabase' and storage_key=any($1::text[])`,
      [objectKeys],
    );

    await setup.query(
      `delete from public.storage_object_lifecycle
       where provider='supabase' and object_key=any($1::text[])`,
      [objectKeys],
    );

    await setup.query('COMMIT');
  } catch (error) {
    await setup.query('ROLLBACK').catch(() => undefined);
    throw error;
  }
}


async function migrationSql() {
  return readFile(migrationUrl, 'utf8');
}

async function preflightSql() {
  return readFile(preflightUrl, 'utf8');
}

test('same SHA and size with different MIME uses SHA + size identity', async () => {
  const sql = await migrationSql();
  assert.match(sql, /CREATE UNIQUE INDEX ux_files_global_ready_sha256\s+ON public\.files\(sha256, size_bytes\)/);
  assert.doesNotMatch(sql, /PARTITION BY f\.sha256, f\.size_bytes, f\.mime_type/);
  assert.doesNotMatch(sql, /AND mime_type = staged\.mime_type/);
});

test('same SHA with different size remains separate', async () => {
  const sql = await migrationSql();
  assert.match(sql, /PARTITION BY f\.sha256, f\.size_bytes/);
  assert.match(sql, /AND (?:f\.)?size_bytes = staged\.size_bytes/);
});

test('different SHA with same size remains separate', async () => {
  const sql = await migrationSql();
  assert.match(sql, /AND (?:f\.)?sha256 = normalized_sha256/);
  assert.match(sql, /AND (?:f\.)?size_bytes = staged\.size_bytes/);
});

test('two users retain independent references', async () => {
  const sql = await migrationSql();
  assert.match(sql, /canonical\.id,\s*p_owner_id,\s*'upload',\s*p_upload_source_id/);
  assert.match(sql, /file_references\(file_id, user_id, reference_kind/);
});

test('owner deletion detaches shared canonical files without deleting their object', async () => {
  const sql = await migrationSql();
  assert.match(sql, /file_has_protected_reference\(NEW\.file_id, file_owner\)/);
  assert.match(sql, /SET owner_id = NULL/);
  assert.match(sql, /RETURN NULL/);
});

test('removing a DM reference preserves an independent upload reference', async () => {
  const sql = await migrationSql();
  assert.match(sql, /WHERE reference_kind = 'dm'\s+AND source_id = OLD\.id::text/);
  assert.doesNotMatch(sql, /DELETE FROM public\.file_references[\s\S]*reference_kind <> 'dm'/);
});

test('historical duplicates repoint all associations before cleanup', async () => {
  const sql = await migrationSql();
  for (const table of [
    'public.user_resources',
    'public.notes',
    'public.messages',
    'public.questions',
    'public.user_profiles',
    'public.storage_upload_intents',
    'public.storage_upload_sessions',
  ]) {
    assert.match(sql, new RegExp(`UPDATE ${table.replace('.', '\\.')}`));
  }
  assert.match(sql, /INSERT INTO public\.storage_deletion_outbox/);
});

test('migration 006 qualifies ambiguous lease-generation return values', async () => {
  const sql = await readFile(migration006Url, 'utf8');
  assert.match(sql, /FROM public\.storage_object_lifecycle AS l[\s\S]*l\.lease_generation[\s\S]*l\.lease_token/);
});

test('historical reconciliation preserves upload-session and object identity', async () => {
  const sql = await migrationSql();
  assert.doesNotMatch(sql, /SET upload_session_id = duplicate\.upload_session_id/);
  assert.match(sql, /d\.provider = canonical\.storage_provider[\s\S]*d\.object_key = COALESCE\(canonical\.provider_object_id, canonical\.storage_key\)/);
  assert.match(sql, /q\.provider = canonical\.storage_provider[\s\S]*q\.storage_key = COALESCE\(canonical\.provider_object_id, canonical\.storage_key\)/);
});

test('unique association conflicts merge file references before the index', async () => {
  const sql = await migrationSql();
  assert.match(sql, /row_number\(\) OVER \([\s\S]*PARTITION BY r\.file_id, r\.user_id, r\.reference_kind, r\.source_id/);
  assert.match(sql, /DELETE FROM public\.file_references r[\s\S]*duplicate_number > 1/);
});

test('same-user resource requests are deduplicated before the unique index', async () => {
  const sql = await migrationSql();
  assert.match(
    sql,
    /SELECT m\.file_id, rr\.requester_id, 'resource_request', rr\.id::text[\s\S]*\sUNION\s+SELECT m\.file_id, rr\.owner_id, 'resource_request', rr\.id::text/,
  );
  assert.doesNotMatch(
    sql,
    /SELECT m\.file_id, rr\.requester_id, 'resource_request', rr\.id::text[\s\S]*\sUNION ALL\s+SELECT m\.file_id, rr\.owner_id, 'resource_request', rr\.id::text/,
  );
});

test('ready duplicates with deletion records are quarantined before the unique index', async () => {
  const sql = await migrationSql();
  assert.match(
    sql,
    /CREATE TEMP TABLE migration_019_quarantine_map[\s\S]*WHERE id <> canonical_id/,
  );
  assert.match(
    sql,
    /UPDATE public\.files AS duplicate[\s\S]*FROM migration_019_quarantine_map m[\s\S]*duplicate\.status = 'ready'/,
  );
});

test('migration 019 preflight matches the final SQL blockers', async () => {
  const sql = await preflightSql();
  assert.match(sql, /\^00\[6-9\]_\|\^01\[0-9\]_\|\^202612/);
  assert.match(sql, /pending_deductions AS[\s\S]*GROUP BY owner_id/);
  assert.match(sql, /used_bytes < pending_deduction_bytes/);
  assert.match(sql, /candidate AS[\s\S]*UNION\s+SELECT rr\.id AS request_id/);
  assert.match(sql, /r\.source_id IS NOT DISTINCT FROM c\.request_id::text/);
  assert.match(sql, /r\.user_id IS NOT NULL AND u\.id IS NULL/);
  assert.match(sql, /s\.file_id IS NOT NULL AND f\.id IS NULL/);
  assert.doesNotMatch(sql, /id <> duplicate_id/);
});

test('NULL source_id references remain unique', async () => {
  const sql = await migrationSql();
  const schema = await readFile(schemaUrl, 'utf8');
  assert.match(sql, /CREATE UNIQUE INDEX ux_file_references_identity[\s\S]*NULLS NOT DISTINCT/);
  assert.match(schema, /UNIQUE NULLS NOT DISTINCT \(file_id, user_id, reference_kind, source_id\)/);
});

test('quota retries insert the movement first and update only new movements', async () => {
  const sql = await migrationSql();
  assert.match(sql, /INSERT INTO public\.storage_usage_movements[\s\S]*ON CONFLICT\(source_type, source_id\) DO NOTHING[\s\S]*RETURNING (?:owner_id, delta_bytes|\* INTO existing_movement)/);
  assert.doesNotMatch(sql, /GREATEST\(.*used_bytes/);
});

test('runtime validation rejects incomplete intent and session metadata', async () => {
  const sql = await migrationSql();
  assert.match(sql, /intent\.expected_size_bytes IS DISTINCT FROM staged\.size_bytes/);
  assert.match(sql, /intent\.verified_size_bytes IS DISTINCT FROM staged\.size_bytes/);
  assert.match(sql, /intent\.storage_key IS DISTINCT FROM staged\.storage_key/);
  assert.match(sql, /intent\.sha256 IS NULL/);
  assert.match(sql, /upload_session\.expected_sha256 IS NULL/);
  assert.match(sql, /upload_session\.object_key IS DISTINCT FROM staged\.storage_key/);
  assert.match(sql, /staged\.upload_session_id IS DISTINCT FROM intent\.id/);
});

test('legacy upload function serializes and inserts a quarantined staged row', async () => {
  const sql = await readFile(migration007Url, 'utf8');
  assert.match(sql, /pg_advisory_xact_lock\([\s\S]*normalized_sha256 \|\| ':' \|\| p_verified_size::text/);
  assert.match(sql, /p_verified_size, normalized_sha256, 'quarantined'/);
  assert.match(sql, /ON CONFLICT \(source_type, source_id\) DO NOTHING[\s\S]*RETURNING delta_bytes INTO movement_delta/);
});

test('runtime correction migration preserves signatures and fail-safe accounting', async () => {
  const sql = await readFile(runtimeCorrectionsUrl, 'utf8');
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.finalize_storage_upload\([\s\S]*p_intent_id UUID[\s\S]*p_verified_size BIGINT[\s\S]*p_sha256 CHAR\(64\)/);
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.resolve_global_file_deduplication\([\s\S]*p_staged_file_id BIGINT[\s\S]*p_owner_id UUID[\s\S]*p_sha256 CHAR\(64\)/);
  assert.match(sql, /IF NOT FOUND THEN[\s\S]*RAISE EXCEPTION 'Storage quota row missing'/);
  assert.match(sql, /Conflicting deduplication quota movement/);
  assert.match(sql, /UPDATE public\.storage_deletion_outbox AS d[\s\S]*SET file_id = m\.duplicate_id/);
  assert.match(sql, /UPDATE public\.storage_cleanup_queue AS q[\s\S]*SET file_id = m\.duplicate_id/);
});

test('lifecycle correction migration qualifies deletion claims and restores the account guard', async () => {
  const sql = await readFile(lifecycleCorrectionsUrl, 'utf8');
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.claim_normal_deletion\([\s\S]*lease_generation = lifecycle\.lease_generation \+ 1/);
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.claim_orphan_cleanup\([\s\S]*lease_generation = lifecycle\.lease_generation \+ 1/);
  assert.match(sql, /CREATE OR REPLACE FUNCTION public\.prevent_incomplete_upload_account_deletion\(\)[\s\S]*abort_completed_at IS NULL/);
  assert.match(sql, /CREATE TRIGGER prevent_incomplete_upload_account_deletion[\s\S]*ON public\.storage_account_deletion/);
  assert.match(sql, /REVOKE ALL ON FUNCTION public\.prevent_incomplete_upload_account_deletion\(\)/);
});

test('B2 canonical objects are never queued for deletion', async () => {
  const sql = await migrationSql();
  assert.match(sql, /SELECT staged\.id, p_owner_id, staged\.storage_provider/);
  assert.match(sql, /WHERE other\.id <> staged\.id[\s\S]*COALESCE\(other\.provider_object_id, other\.storage_key\)/);
});

test('legacy Supabase cleanup uses the existing lifecycle outbox', async () => {
  const sql = await migrationSql();
  assert.match(sql, /INSERT INTO public\.storage_deletion_outbox/);
  assert.match(sql, /storage_object_lifecycle/);
});

test('cancelled, expired and failed uploads cannot be finalized', async () => {
  const sql = await migrationSql();
  assert.match(sql, /upload_session\.state NOT IN \('verifying','quarantined','finalized'\)/);
  assert.match(sql, /intent\.status <> 'finalized'/);
});

test('concurrent same-content uploads use a size-qualified advisory lock', async () => {
  const sql = await migrationSql();
  assert.match(sql, /pg_advisory_xact_lock\([\s\S]*normalized_sha256 \|\| ':' \|\| staged_size::text/);
  assert.ok(
    sql.indexOf('PERFORM pg_advisory_xact_lock') <
      sql.indexOf('SELECT * INTO staged'),
  );
});

test('NULL-owner shared canonical files remain protected', async () => {
  const sql = await migrationSql();
  assert.match(sql, /p_owner_id IS NULL OR r\.user_id <> p_owner_id/);
  assert.match(sql, /IF file_owner IS NOT NULL THEN/);
});

test('account cleanup uses the shared-reference helper without quota clamping', async () => {
  const sql = await readFile(accountCleanupUrl, 'utf8');
  assert.match(sql, /public\.file_has_protected_reference\(f\.id, p_user_id\)/);
  assert.doesNotMatch(sql, /GREATEST\(quota\.used_bytes \+ quota_delta\.delta_bytes, 0\)/);
});

test('runtime deduplication behavior and retry idempotency', { skip }, async () => {
  assert.ok(databaseUrl);
  const client = await connectDisposableTestClient(databaseUrl);
  try {
    await client.query('BEGIN');
    const owner = await client.query(
      `insert into auth.users(id,email,raw_user_meta_data)
       values(gen_random_uuid(),$1,'{}') returning id`,
      [`dedup-runtime-${randomUUID()}@example.test`],
    );
    const ownerId = owner.rows[0].id as string;
    const canonical = await client.query(
      `insert into public.files(
         owner_id,original_name,storage_key,mime_type,size_bytes,sha256,
         status,storage_provider,provider_object_id,verified_at
       ) values($1,'canonical.pdf',$2,'application/pdf',100,$3,'ready','supabase',$2,now())
       returning id`,
      [ownerId, `${ownerId}/canonical.pdf`, 'a'.repeat(64)],
    );
    const staged = await client.query(
      `insert into public.files(
         owner_id,original_name,storage_key,mime_type,size_bytes,sha256,
         status,storage_provider,provider_object_id,verified_at
       ) values($1,'staged.txt',$2,'text/plain',100,$3,'quarantined','supabase',$2,now())
       returning id`,
      [ownerId, `${ownerId}/staged.txt`, 'a'.repeat(64)],
    );
    const sessionId = randomUUID();
    await client.query(
      `insert into public.storage_upload_sessions(
         id,user_id,idempotency_key,provider,object_key,original_name,mime_type,
         file_category,expected_size_bytes,expected_sha256,reserved_bytes,
         file_id,state,expires_at
       ) values($1,$2,$3,'supabase',$4,'staged.txt','text/plain','textbook',
                100,$6,100,$5,'quarantined',now()+interval '15 minutes')`,
      [
        sessionId,
        ownerId,
        `runtime-${randomUUID()}`,
        `${ownerId}/staged.txt`,
        staged.rows[0].id,
        'a'.repeat(64),
      ],
    );
    await client.query(
      `update public.storage_quotas set used_bytes=200 where user_id=$1`,
      [ownerId],
    );

    const resolved = await client.query(
      `select * from public.resolve_global_file_deduplication($1,$2,$3,$4,$5,$6)`,
      [staged.rows[0].id, ownerId, 'a'.repeat(64), sessionId, 'staged.txt', 'text/plain'],
    );
    assert.equal(resolved.rows[0].id, canonical.rows[0].id);

    const retry = await client.query(
      `select * from public.resolve_global_file_deduplication($1,$2,$3,$4,$5,$6)`,
      [staged.rows[0].id, ownerId, 'a'.repeat(64), sessionId, 'staged.txt', 'text/plain'],
    );
    assert.equal(retry.rows[0].id, canonical.rows[0].id);
    const quota = await client.query(
      'select used_bytes from public.storage_quotas where user_id=$1',
      [ownerId],
    );
    assert.equal(Number(quota.rows[0].used_bytes), 100);
  } finally {
    try {
      await client.query('ROLLBACK');
    } catch {
      // Close the client even when BEGIN or ROLLBACK failed.
    } finally {
      await client.end();
    }
  }
});

test('runtime deduplication fails safely for missing quota, movement conflicts and incomplete metadata', { skip }, async () => {
  assert.ok(databaseUrl);
  const client = await connectDisposableTestClient(databaseUrl);
  try {
    await client.query('BEGIN');
    const owner = await client.query(
      `insert into auth.users(id,email,raw_user_meta_data)
       values(gen_random_uuid(),$1,'{}') returning id`,
      [`dedup-validation-${randomUUID()}@example.test`],
    );
    const ownerId = owner.rows[0].id as string;
    const canonical = await client.query(
      `insert into public.files(
         owner_id,original_name,storage_key,mime_type,size_bytes,sha256,
         status,storage_provider,provider_object_id,verified_at
       ) values($1,'canonical.pdf',$2,'application/pdf',100,$3,'ready','supabase',$2,now())
       returning id`,
      [ownerId, `${ownerId}/canonical-validation.pdf`, 'b'.repeat(64)],
    );
    const staged = await client.query(
      `insert into public.files(
         owner_id,original_name,storage_key,mime_type,size_bytes,sha256,
         status,storage_provider,provider_object_id,verified_at
       ) values($1,'staged.pdf',$2,'application/pdf',100,$3,'quarantined','supabase',$2,now())
       returning id`,
      [ownerId, `${ownerId}/staged-validation.pdf`, 'b'.repeat(64)],
    );
    const sessionId = randomUUID();
    await client.query(
      `insert into public.storage_upload_sessions(
         id,user_id,idempotency_key,provider,object_key,original_name,mime_type,
         file_category,expected_size_bytes,expected_sha256,reserved_bytes,
         file_id,state,expires_at
       ) values($1,$2,$3,'supabase',$4,'staged.pdf','application/pdf','textbook',
                100,$5,100,$6,'quarantined',now()+interval '15 minutes')`,
      [
        sessionId,
        ownerId,
        `validation-${randomUUID()}`,
        `${ownerId}/staged-validation.pdf`,
        'b'.repeat(64),
        staged.rows[0].id,
      ],
    );
    await client.query(
      'update public.storage_quotas set used_bytes=200 where user_id=$1',
      [ownerId],
    );

    await client.query('SAVEPOINT missing_quota');
    await client.query('delete from public.storage_quotas where user_id=$1', [ownerId]);
    await assert.rejects(client.query(
      `select * from public.resolve_global_file_deduplication($1,$2,$3,$4,$5,$6)`,
      [staged.rows[0].id, ownerId, 'b'.repeat(64), sessionId, 'staged.pdf', 'application/pdf'],
    ));
    await client.query('ROLLBACK TO SAVEPOINT missing_quota');

    await client.query('SAVEPOINT conflicting_movement');
    await client.query(
      `insert into public.storage_usage_movements(
         source_type,source_id,owner_id,delta_bytes
       ) values('deduplication',$1,$2,-99)`,
      [sessionId, ownerId],
    );
    await assert.rejects(client.query(
      `select * from public.resolve_global_file_deduplication($1,$2,$3,$4,$5,$6)`,
      [staged.rows[0].id, ownerId, 'b'.repeat(64), sessionId, 'staged.pdf', 'application/pdf'],
    ));
    await client.query('ROLLBACK TO SAVEPOINT conflicting_movement');

    await client.query('SAVEPOINT incomplete_metadata');
    await client.query(
      'update public.storage_upload_sessions set expected_sha256=null where id=$1',
      [sessionId],
    );
    await assert.rejects(client.query(
      `select * from public.resolve_global_file_deduplication($1,$2,$3,$4,$5,$6)`,
      [staged.rows[0].id, ownerId, 'b'.repeat(64), sessionId, 'staged.pdf', 'application/pdf'],
    ));
    await client.query('ROLLBACK TO SAVEPOINT incomplete_metadata');

    assert.equal(canonical.rows[0].id > 0, true);
  } finally {
    try {
      await client.query('ROLLBACK');
    } catch {
      // Close the client even when BEGIN or ROLLBACK failed.
    } finally {
      await client.end();
    }
  }
});

test('historical reconciliation preserves upload-session and object identity', { skip }, async () => {
  assert.ok(databaseUrl);
  const client = await connectDisposableTestClient(databaseUrl);
  const schemaName = `dedup_019_${randomUUID().replace(/-/g, '')}`;
  try {
    await client.query('BEGIN');
    await client.query(`create schema ${schemaName}`);
    await client.query(`
      create table ${schemaName}.users(id uuid primary key);
      create table ${schemaName}.files(
        id bigint generated always as identity primary key,
        owner_id uuid,
        original_name text not null,
        storage_key text not null,
        mime_type text not null,
        size_bytes bigint not null,
        sha256 char(64),
        status text not null,
        storage_provider text not null,
        provider_object_id text,
        upload_session_id uuid,
        verified_at timestamptz,
        deleted_at timestamptz
      );
      create table ${schemaName}.storage_usage_movements(
        id bigint generated always as identity primary key,
        source_type text not null,
        source_id text not null,
        owner_id uuid,
        delta_bytes bigint not null,
        created_at timestamptz not null default now()
      );
      create unique index ux_storage_usage_movements_source
        on ${schemaName}.storage_usage_movements(source_type,source_id);
      create table ${schemaName}.storage_quotas(
        user_id uuid primary key,
        quota_bytes bigint not null,
        used_bytes bigint not null default 0,
        grandfathered_over_quota boolean not null default false,
        updated_at timestamptz not null default now()
      );
      create table ${schemaName}.storage_upload_intents(
        id uuid primary key,
        owner_id uuid,
        storage_key text,
        expected_size_bytes bigint,
        verified_size_bytes bigint,
        status text,
        sha256 char(64),
        file_id bigint,
        updated_at timestamptz
      );
      create table ${schemaName}.storage_upload_sessions(
        id uuid primary key,
        user_id uuid,
        expected_size_bytes bigint,
        expected_sha256 char(64),
        object_key text,
        idempotency_key text,
        provider text,
        original_name text,
        mime_type text,
        file_category text,
        reserved_bytes bigint,
        state text,
        file_id bigint,
        completed_at timestamptz,
        updated_at timestamptz,
        expires_at timestamptz
      );
      create table ${schemaName}.storage_deletion_outbox(
        id bigint generated always as identity primary key,
        file_id bigint,
        owner_id uuid,
        provider text not null,
        object_key text not null,
        size_bytes bigint not null,
        state text not null,
        next_attempt_at timestamptz,
        lease_owner text,
        lease_generation bigint,
        lease_token uuid,
        lease_until timestamptz,
        provider_operation_id uuid,
        provider_attempt_id uuid,
        attempt_count integer,
        completed_at timestamptz,
        updated_at timestamptz
      );
      create unique index ux_storage_deletion_outbox_provider_object
        on ${schemaName}.storage_deletion_outbox(provider,object_key);
      create table ${schemaName}.storage_cleanup_queue(
        storage_key text primary key,
        file_id bigint,
        provider text
      );
      create table ${schemaName}.storage_scan_jobs(
        file_id bigint primary key,
        expected_sha256 char(64)
      );
      create table ${schemaName}.user_resources(
        file_id bigint,
        user_id uuid,
        resource_id bigint
      );
      create table ${schemaName}.notes(
        id bigint,
        file_id bigint,
        collection_id bigint
      );
      create table ${schemaName}.note_collections(
        id bigint,
        user_id uuid
      );
      create table ${schemaName}.messages(
        id bigint,
        file_id bigint,
        sender_id uuid,
        conversation_id bigint,
        is_removed boolean not null default false
      );
      create table ${schemaName}.conversations(
        id bigint,
        user_low_id uuid,
        user_high_id uuid
      );
      create table ${schemaName}.questions(
        id bigint,
        attachment_file_id bigint,
        author_id uuid,
        is_removed boolean not null default false
      );
      create table ${schemaName}.user_profiles(
        user_id uuid,
        avatar_file_id bigint
      );
      create table ${schemaName}.resource_requests(
        id bigint,
        requester_id uuid,
        owner_id uuid,
        delivered_message_id bigint
      );
      create table ${schemaName}.storage_object_lifecycle(
        provider text,
        object_key text,
        state text,
        lease_owner text,
        lease_generation bigint,
        lease_token uuid,
        lease_until timestamptz,
        updated_at timestamptz
      );
      create table ${schemaName}.storage_provider_operations(
        id uuid,
        state text,
        outbox_kind text,
        outbox_id bigint,
        provider text,
        object_key text,
        operation text
      );
      create table ${schemaName}.storage_provider_operation_attempts(
        id uuid,
        operation_id uuid,
        state text,
        provider text,
        object_key text,
        operation text,
        lifecycle_generation bigint,
        lifecycle_token uuid,
        lease_owner text
      );
    `);

    const owner = await client.query(
      `insert into ${schemaName}.users(id) values(gen_random_uuid()) returning id`,
    );
    const ownerId = owner.rows[0].id as string;
    const sessionId = randomUUID();
    const canonical = await client.query(
      `insert into ${schemaName}.files(
         owner_id,original_name,storage_key,mime_type,size_bytes,sha256,
         status,storage_provider,provider_object_id,verified_at
       ) values($1,'canonical.pdf',$2,'application/pdf',100,$3,'ready','supabase',$2,now())
       returning id`,
      [ownerId, `${ownerId}/history-canonical.pdf`, 'c'.repeat(64)],
    );
    const duplicate = await client.query(
      `insert into ${schemaName}.files(
         owner_id,original_name,storage_key,mime_type,size_bytes,sha256,
         status,storage_provider,provider_object_id,upload_session_id,verified_at
       ) values(null,'duplicate.txt',$1,'text/plain',100,$2,'ready','supabase',$1,$3,now())
       returning id`,
      [
        `${ownerId}/history-duplicate.txt`,
        'c'.repeat(64),
        sessionId,
      ],
    );
    await client.query(
      `insert into ${schemaName}.storage_upload_sessions(
         id,user_id,idempotency_key,provider,object_key,original_name,mime_type,
         file_category,expected_size_bytes,expected_sha256,reserved_bytes,
         file_id,state,expires_at
       ) values($1,$2,$3,'supabase',$4,'duplicate.txt','text/plain','textbook',
                100,$5,100,$6,'quarantined',now()+interval '15 minutes')`,
      [
        sessionId,
        ownerId,
        `history-${randomUUID()}`,
        `${ownerId}/history-duplicate.txt`,
        'c'.repeat(64),
        duplicate.rows[0].id,
      ],
    );
    await client.query(
      `insert into ${schemaName}.storage_deletion_outbox(
         file_id,owner_id,provider,object_key,size_bytes,state,next_attempt_at
       ) values($1,$2,'supabase',$3,100,'pending',now())`,
      [duplicate.rows[0].id, ownerId, `${ownerId}/history-duplicate.txt`],
    );
    await client.query(
      `insert into ${schemaName}.storage_cleanup_queue(storage_key,file_id,provider)
       values($1,$2,'supabase')`,
      [`${ownerId}/history-duplicate.txt`, duplicate.rows[0].id],
    );
    await client.query(
      `insert into ${schemaName}.storage_quotas(
         user_id,quota_bytes,used_bytes
       ) values($1,1000,200)`,
      [ownerId],
    );
    await client.query(
      `insert into ${schemaName}.messages(
         id,file_id,sender_id,conversation_id,is_removed
       ) values(1,$1,$2,null,false)`,
      [duplicate.rows[0].id, ownerId],
    );
    await client.query(
      `insert into ${schemaName}.resource_requests(
         id,requester_id,owner_id,delivered_message_id
       ) values(1,$1,$1,1)`,
      [ownerId],
    );

    const migration = (await migrationSql()).replace(/public\./g, `${schemaName}.`);
    await client.query(normalizeMigrationSql(migration));

    const duplicateRow = await client.query(
      `select upload_session_id,status from ${schemaName}.files where id=$1`,
      [duplicate.rows[0].id],
    );
    assert.equal(duplicateRow.rows[0].upload_session_id, sessionId);
    assert.equal(duplicateRow.rows[0].status, 'quarantined');

    const canonicalRow = await client.query(
      `select upload_session_id from ${schemaName}.files where id=$1`,
      [canonical.rows[0].id],
    );
    assert.equal(canonicalRow.rows[0].upload_session_id, null);

    const sessionRow = await client.query(
      `select file_id from ${schemaName}.storage_upload_sessions where id=$1`,
      [sessionId],
    );
    assert.equal(
  String(sessionRow.rows[0].file_id),
  String(canonical.rows[0].id),
);

    const outboxRow = await client.query(
      `select file_id from ${schemaName}.storage_deletion_outbox where object_key=$1`,
      [`${ownerId}/history-duplicate.txt`],
    );
    assert.equal(
  String(outboxRow.rows[0].file_id),
  String(duplicate.rows[0].id),
);

    const queueRow = await client.query(
      `select file_id from ${schemaName}.storage_cleanup_queue where storage_key=$1`,
      [`${ownerId}/history-duplicate.txt`],
    );
    assert.equal(
  String(queueRow.rows[0].file_id),
  String(duplicate.rows[0].id),
);

    const resourceRequestReference = await client.query(
      `select count(*)::int as count
       from ${schemaName}.file_references
       where file_id=$1
         and user_id=$2
         and reference_kind='resource_request'
         and source_id='1'`,
      [canonical.rows[0].id, ownerId],
    );
    assert.equal(resourceRequestReference.rows[0].count, 1);
  } finally {
    try {
      await client.query('ROLLBACK');
    } catch {
      // The client is closed below even when BEGIN or ROLLBACK failed.
    } finally {
      await client.end();
    }
  }
});

test('DM removal preserves an independent upload reference', { skip }, async () => {
  assert.ok(databaseUrl);
  const client = await connectDisposableTestClient(databaseUrl);
  try {
    await client.query('BEGIN');
    const users = await client.query(
      `insert into auth.users(id,email,raw_user_meta_data)
       values(gen_random_uuid(),$1,'{}'),(gen_random_uuid(),$2,'{}')
       returning id`,
      [
        `dedup-dm-owner-${randomUUID()}@example.test`,
        `dedup-dm-peer-${randomUUID()}@example.test`,
      ],
    );
    const ownerId = users.rows[0].id as string;
    const peerId = users.rows[1].id as string;
    const conversation = await client.query(
      `insert into public.conversations(user_low_id,user_high_id)
       values(least($1::uuid,$2::uuid),greatest($1::uuid,$2::uuid)) returning id`,
      [ownerId, peerId],
    );
    const file = await client.query(
      `insert into public.files(
         owner_id,original_name,storage_key,mime_type,size_bytes,sha256,
         status,storage_provider,provider_object_id,verified_at
       ) values($1,'shared.pdf',$2,'application/pdf',100,$3,'ready','supabase',$2,now())
       returning id`,
      [ownerId, `${ownerId}/dm-reference.pdf`, 'e'.repeat(64)],
    );
    const message = await client.query(
      `insert into public.messages(conversation_id,sender_id,file_id,body)
       values($1,$2,$3,'shared') returning id`,
      [conversation.rows[0].id, ownerId, file.rows[0].id],
    );
    await client.query(
      `insert into public.file_references(
         file_id,user_id,reference_kind,source_id
       ) values($1,$2,'upload',null),($1,$3,'dm',$4)`,
      [file.rows[0].id, ownerId, peerId, message.rows[0].id],
    );

    await client.query('delete from public.messages where id=$1', [message.rows[0].id]);

    const references = await client.query(
      `select reference_kind
       from public.file_references
       where file_id=$1
       order by reference_kind`,
      [file.rows[0].id],
    );
    assert.deepEqual(references.rows.map(row => row.reference_kind), ['upload']);
  } finally {
    try {
      await client.query('ROLLBACK');
    } catch {
      // Close the client even when BEGIN or ROLLBACK failed.
    } finally {
      await client.end();
    }
  }
});

test('concurrent legacy same-content uploads produce one READY canonical row', { skip }, async () => {
  assert.ok(databaseUrl);
  let setup: Awaited<ReturnType<typeof connectDisposableTestClient>> | null = null;
  let clientA: Awaited<ReturnType<typeof connectDisposableTestClient>> | null = null;
  let clientB: Awaited<ReturnType<typeof connectDisposableTestClient>> | null = null;
  let ownerId: string | null = null;
  let objectKeys: string[] = [];
  try {
    setup = await connectTimedDisposableTestClient();
    clientA = await connectTimedDisposableTestClient();
    clientB = await connectTimedDisposableTestClient();
    await setup.query(normalizeMigrationSql(await migrationSql()));
    await setup.query(normalizeMigrationSql(
      await readFile(runtimeCorrectionsUrl, 'utf8'),
    ));
    await setup.query(normalizeMigrationSql(
      await readFile(lifecycleCorrectionsUrl, 'utf8'),
    ));

    const owner = await setup.query(
      `insert into auth.users(id,email,raw_user_meta_data)
       values(gen_random_uuid(),$1,'{}') returning id`,
      [`dedup-concurrent-${randomUUID()}@example.test`],
    );
    ownerId = owner.rows[0].id as string;
    const intentIds = [randomUUID(), randomUUID()];
    const keys = [
      `${ownerId}/legacy-concurrent-a.pdf`,
      `${ownerId}/legacy-concurrent-b.pdf`,
    ];
    const checksum = randomUUID().replace(/-/g, '').repeat(2);
    objectKeys = keys;

    for (let index = 0; index < 2; index += 1) {
      await setup.query(
        `insert into public.storage_upload_intents(
           id,owner_id,storage_key,original_name,mime_type,
           expected_size_bytes,reserved_bytes,status,expires_at,
           provider,sha256
         ) values($1,$2,$3,'concurrent.pdf','application/pdf',
                  100,100,'verifying',now()+interval '15 minutes',
                  'supabase',$4)`,
        [intentIds[index], ownerId, keys[index], checksum],
      );
      await setup.query(
        `insert into public.storage_object_lifecycle(
           provider,object_key,state,lease_owner,lease_generation,lease_token,lease_until
         ) values('supabase',$1,'idle',null,0,null,null)`,
        [keys[index]],
      );
    }
    await setup.query(
      'update public.storage_quotas set reserved_bytes=200 where user_id=$1',
      [ownerId],
    );

    await clientA.query('BEGIN');
    await clientB.query('BEGIN');
    const [finalizedA, finalizedB] = await awaitAllSettled([
      runInTransactionAndCommit(
        clientA,
        'finalize client A',
        `select * from public.finalize_storage_upload($1,$2,$3,$4,$5)`,
        [intentIds[0], 100, checksum, 'concurrent.pdf', 'application/pdf'],
      ),
      runInTransactionAndCommit(
        clientB,
        'finalize client B',
        `select * from public.finalize_storage_upload($1,$2,$3,$4,$5)`,
        [intentIds[1], 100, checksum, 'concurrent.pdf', 'application/pdf'],
      ),
    ], 'finalize');

    await clientA.query('BEGIN');
    await clientB.query('BEGIN');
    const resolved = await awaitAllSettled([
      runInTransactionAndCommit(
        clientA,
        'resolve client A',
        `select * from public.resolve_global_file_deduplication($1,$2,$3,$4,$5,$6)`,
        [finalizedA.rows[0].id, ownerId, checksum, intentIds[0], 'concurrent.pdf', 'application/pdf'],
      ),
      runInTransactionAndCommit(
        clientB,
        'resolve client B',
        `select * from public.resolve_global_file_deduplication($1,$2,$3,$4,$5,$6)`,
        [finalizedB.rows[0].id, ownerId, checksum, intentIds[1], 'concurrent.pdf', 'application/pdf'],
      ),
    ], 'resolve');
    assert.equal(resolved[0].rows[0].id, resolved[1].rows[0].id);

    const ready = await setup.query(
      `select count(*)::int as count
       from public.files
       where owner_id=$1 and sha256=$2 and size_bytes=100
         and status='ready' and deleted_at is null`,
      [ownerId, checksum],
    );
    assert.equal(ready.rows[0].count, 1);
    const quota = await setup.query(
      'select used_bytes from public.storage_quotas where user_id=$1',
      [ownerId],
    );
    assert.equal(Number(quota.rows[0].used_bytes), 100);
  } finally {
    if (clientA) {
      await clientA.query('ROLLBACK').catch(() => undefined);
      await clientA.end();
    }
    if (clientB) {
      await clientB.query('ROLLBACK').catch(() => undefined);
      await clientB.end();
    }
    if (setup) {
      try {
        if (ownerId) {
          await cleanupConcurrentTestRows(setup, ownerId, objectKeys);
        }
      } finally {
        await setup.end();
      }
    }
  }
});
