import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { assertDisposableTestDatabaseUrl, connectDisposableTestClient } from '../helpers/test-database-safety.js';
import { normalizeMigrationSql } from '../../scripts/migration-sql.js';

const databaseUrl = assertDisposableTestDatabaseUrl(process.env.TEST_DATABASE_URL);
const skip = databaseUrl
  ? false
  : 'set TEST_DATABASE_URL to a disposable PostgreSQL database';
const lifecycleCorrectionsUrl = new URL(
  '../../../database/migrations/20261212_storage_lifecycle_claim_and_account_guard_corrections.sql',
  import.meta.url,
);
const accountCleanupForwardCorrectionUrl = new URL(
  '../../../database/migrations/20261213_account_cleanup_work_forward_correction.sql',
  import.meta.url,
);

test('migration 008 is forward-only and uses the canonical 20 MiB limit', async () => {
  const migration = await readFile(
    new URL('../../../database/migrations/008_canonical_max_file_size_20mb.sql', import.meta.url),
    'utf8',
  );
  assert.match(migration, /size_bytes <= 20 \* 1024 \* 1024/);
  assert.match(migration, /reserved_bytes <= 20 \* 1024 \* 1024/);
  assert.match(migration, /expected_size_bytes <= 20 \* 1024 \* 1024/);
  assert.doesNotMatch(migration, /DROP TABLE|DROP DATABASE|DELETE FROM public\.files/);
});

test('migration 009 preserves legacy oversized rows and blocks size increases', async () => {
  const migration = await readFile(
    new URL('../../../database/migrations/009_grandfather_legacy_oversized_storage.sql', import.meta.url),
    'utf8',
  );
  assert.match(migration, /storage_limit_legacy/);
  assert.match(migration, /Grandfathered file size cannot be increased/);
  assert.match(migration, /Grandfathered upload intent sizes cannot be increased/);
  assert.match(migration, /UPDATE storage\.buckets/);
  assert.doesNotMatch(migration, /DROP TABLE|DROP DATABASE|DELETE FROM public\.files/);
});

test('storage migration files are ordered and contain no placeholders', async () => {
  const [six, seven, eight, nine, thirteen, fourteen, fifteen, sixteen, eighteen, accountCleanupGuard, lifecycleCorrections] = await Promise.all([
    readFile(new URL('../../../database/migrations/006_phase4_storage_lifecycle.sql', import.meta.url), 'utf8'),
    readFile(new URL('../../../database/migrations/007_phase4_storage_lifecycle_corrections.sql', import.meta.url), 'utf8'),
    readFile(new URL('../../../database/migrations/008_canonical_max_file_size_20mb.sql', import.meta.url), 'utf8'),
    readFile(new URL('../../../database/migrations/009_grandfather_legacy_oversized_storage.sql', import.meta.url), 'utf8'),
    readFile(new URL('../../../database/migrations/013_storage_cleanup_and_completion_claims.sql', import.meta.url), 'utf8'),
    readFile(new URL('../../../database/migrations/014_storage_completion_retry.sql', import.meta.url), 'utf8'),
    readFile(new URL('../../../database/migrations/015_claim_storage_account_cleanup.sql', import.meta.url), 'utf8'),
    readFile(new URL('../../../database/migrations/016_fix_account_deletion_claim.sql', import.meta.url), 'utf8'),
    readFile(new URL('../../../database/migrations/018_storage_auth_delete_claims.sql', import.meta.url), 'utf8'),
    readFile(new URL('../../../database/migrations/20261208_account_cleanup_multipart_guard.sql', import.meta.url), 'utf8'),
    readFile(lifecycleCorrectionsUrl, 'utf8'),
  ]);
  for (const migration of [six, seven, eight, nine, thirteen, fourteen, fifteen, sixteen, eighteen, accountCleanupGuard, lifecycleCorrections]) {
    assert.doesNotMatch(migration, /\bTODO\b|\bTBD\b|<[A-Z_]+>/);
  }
  assert.match(six, /CREATE TABLE IF NOT EXISTS public\.storage_quotas/);
  assert.match(seven, /CREATE OR REPLACE FUNCTION public\.reconcile_storage_usage/);
  assert.match(eight, /20 \* 1024 \* 1024/);
  assert.match(nine, /storage_limit_legacy/);
  assert.match(thirteen, /intent\.state IN \('cancelled','expired','failed','finalized','quarantined'\)/);
  assert.match(fourteen, /release_storage_upload_completion_claim/);
  assert.match(fifteen, /claim_storage_account_cleanup/);
  assert.match(fifteen, /record_storage_account_auth_delete_failure/);
  assert.match(sixteen, /lease_generation=d\.lease_generation\+1/);
  assert.match(eighteen, /claim_storage_account_auth_deletion/);
  assert.match(eighteen, /FOR UPDATE SKIP LOCKED/);
  assert.match(eighteen, /finish_storage_account_auth_deletion/);
  assert.match(accountCleanupGuard, /prevent_incomplete_upload_account_deletion/);
  assert.match(accountCleanupGuard, /abort_completed_at IS NULL/);
  assert.match(lifecycleCorrections, /lease_generation = lifecycle\.lease_generation \+ 1/);
  assert.match(lifecycleCorrections, /CREATE TRIGGER prevent_incomplete_upload_account_deletion/);
});

test('account cleanup forward correction replaces the corrected function', async () => {
  const migration = await readFile(accountCleanupForwardCorrectionUrl, 'utf8');
  assert.match(
    migration,
    /CREATE OR REPLACE FUNCTION public\.create_account_cleanup_work\(\s*p_user_id UUID,\s*p_lease_owner TEXT,\s*p_lease_generation BIGINT,\s*p_lease_token UUID/,
  );
  assert.match(migration, /public\.file_has_protected_reference\(f\.id, p_user_id\)/);
  assert.match(migration, /used_bytes = quota\.used_bytes \+ quota_delta\.delta_bytes/);
  assert.match(
    migration,
    /grandfathered_over_quota\s*=[\s\S]*quota\.used_bytes \+ quota_delta\.delta_bytes > quota\.quota_bytes/,
  );
  assert.doesNotMatch(migration, /GREATEST\(/);
});

test('required Phase 4 tables, functions and triggers exist', { skip }, async () => {
  assert.ok(databaseUrl);
  const client = await connectDisposableTestClient(databaseUrl);
  try {
    await client.query(normalizeMigrationSql(
      await readFile(lifecycleCorrectionsUrl, 'utf8'),
    ));

    const tables = await client.query(`
      select table_name
      from information_schema.tables
      where table_schema='public'
        and table_name in (
          'storage_account_deletion','storage_object_lifecycle',
          'storage_provider_operations','storage_provider_operation_attempts',
          'storage_quotas','storage_upload_intents','storage_usage_movements',
          'storage_reconciliation_receipts','storage_deletion_outbox',
          'storage_orphan_cleanup'
        )
    `);
    assert.equal(tables.rows.length, 10);

    const functions = await client.query(`
      select proname
      from pg_proc
      join pg_namespace n on n.oid=pronamespace
      where n.nspname='public'
        and proname in (
          'reserve_storage_upload','finalize_storage_upload','terminalize_storage_upload',
          'record_provider_confirmed_success','record_provider_confirmed_failure',
          'record_provider_unknown','reconcile_storage_usage',
          'request_storage_file_deletion','finalize_storage_file_deletion',
          'start_storage_account_deletion','complete_storage_account_deletion',
          'claim_storage_account_auth_deletion','finish_storage_account_auth_deletion'
        )
    `);
    assert.equal(functions.rows.length, 13);

    const triggers = await client.query(`
      select t.tgname
      from pg_trigger as t
      join pg_class as c on c.oid=t.tgrelid
      join pg_namespace as n on n.oid=c.relnamespace
      where not t.tgisinternal
        and n.nspname='public'
        and (
          (t.tgname='prevent_direct_file_soft_delete' and c.relname='files')
          or (t.tgname='prevent_unrecorded_file_delete' and c.relname='files')
          or (t.tgname='prevent_unclean_storage_account_delete' and c.relname='users')
          or (
            t.tgname='prevent_incomplete_upload_account_deletion'
            and c.relname='storage_account_deletion'
          )
        )
    `);
    assert.equal(triggers.rows.length, 4);
  } finally {
    await client.end();
  }
});

test('migration 008 constrains files and upload intents to exactly 20 MiB', { skip }, async () => {
  assert.ok(databaseUrl);
  const client = await connectDisposableTestClient(databaseUrl);
  await client.query('BEGIN');
  try {
    await client.query(`
      insert into public.files(
        owner_id, original_name, storage_key, mime_type, size_bytes,
        storage_provider, provider_object_id, verified_at
      )
      values(null, 'exact.bin', '__limit_test_exact', 'application/octet-stream', 20971520,
             'supabase', '__limit_test_exact', now())
    `);

    await client.query('SAVEPOINT above_file');
    await assert.rejects(
      client.query(`
        insert into public.files(
          owner_id, original_name, storage_key, mime_type, size_bytes,
          storage_provider, provider_object_id, verified_at
        )
        values(null, 'above.bin', '__limit_test_above', 'application/octet-stream', 20971521,
               'supabase', '__limit_test_above', now())
      `),
    );
    await client.query('ROLLBACK TO SAVEPOINT above_file');

    const authUser = await client.query(`
      insert into auth.users(id, email, raw_user_meta_data)
      values(gen_random_uuid(), '__limit_test@example.test', '{}')
      returning id
    `);
    const ownerId = authUser.rows[0].id as string;

    await client.query(
      `
        insert into public.storage_upload_intents(
          id, owner_id, storage_key, original_name, mime_type,
          expected_size_bytes, reserved_bytes, status, expires_at
        )
        values(gen_random_uuid(), $1, '__intent_exact', 'exact.bin',
               'application/octet-stream', 20971520, 20971520,
               'pending', now() + interval '1 hour')
      `,
      [ownerId],
    );

    await client.query('SAVEPOINT above_intent');
    await assert.rejects(
      client.query(
        `
          insert into public.storage_upload_intents(
            id, owner_id, storage_key, original_name, mime_type,
            expected_size_bytes, reserved_bytes, status, expires_at
          )
          values(gen_random_uuid(), $1, '__intent_above', 'above.bin',
                 'application/octet-stream', 20971521, 20971521,
                 'pending', now() + interval '1 hour')
        `,
        [ownerId],
      ),
    );
    await client.query('ROLLBACK TO SAVEPOINT above_intent');
  } finally {
    await client.query('ROLLBACK');
    await client.end();
  }
});

test('B2 reservations honor provider checks, idempotency, quota and category limits', { skip }, async () => {
  assert.ok(databaseUrl);
  const client = await connectDisposableTestClient(databaseUrl);
  await client.query('BEGIN');
  try {
    await client.query(
      `insert into public.membership_tiers(id, name, min_points)
       values (1, 'Storage Verification', 0) on conflict (id) do nothing`,
    );
    const authUser = await client.query(
      `insert into auth.users(id, email, raw_user_meta_data)
       values(gen_random_uuid(), $1, '{}') returning id`,
      [`storage-b2-${randomUUID()}@example.test`],
    );
    const ownerId = authUser.rows[0].id as string;
    assert.ok((await client.query(
      'select 1 from public.storage_account_deletion where user_id=$1',
      [ownerId],
    )).rowCount);

    const legacy = await client.query(
      `select * from public.reserve_storage_upload(
        $1,$2,$3,$4,$5,$6,$7,$8,$9,$10
      )`,
      [
        randomUUID(),
        ownerId,
        'b2-legacy-boundary',
        `${ownerId}/legacy.pdf`,
        'legacy.pdf',
        'application/pdf',
        20 * 1024 * 1024,
        'a'.repeat(64),
        new Date(Date.now() + 15 * 60 * 1000),
        'b2',
      ],
    );
    assert.equal(legacy.rows[0].provider, 'b2');

    const sessionId = randomUUID();
    const sessionParams = [
      sessionId,
      ownerId,
      'b2-multipart-idempotency',
      `${ownerId}/book.bin`,
      'book.bin',
      'application/octet-stream',
      'textbook',
      200 * 1024 * 1024,
      null,
      'b2',
      'storage-test-worker',
      new Date(Date.now() + 15 * 60 * 1000),
    ];
    const reserved = await client.query(
      `select * from public.reserve_storage_upload_session(
        $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12
      )`,
      sessionParams,
    );
    assert.equal(reserved.rows[0].provider, 'b2');
    assert.equal(Number(reserved.rows[0].reserved_bytes), 200 * 1024 * 1024);

    const replay = await client.query(
      `select * from public.reserve_storage_upload_session(
        $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12
      )`,
      [
        randomUUID(),
        ownerId,
        'b2-multipart-idempotency',
        `${ownerId}/ignored-replay-key.bin`,
        'book.bin',
        'application/octet-stream',
        'textbook',
        200 * 1024 * 1024,
        null,
        'b2',
        'storage-test-worker',
        new Date(Date.now() + 15 * 60 * 1000),
      ],
    );
    assert.equal(replay.rows[0].id, reserved.rows[0].id);
    assert.equal(replay.rows[0].object_key, reserved.rows[0].object_key);

    await client.query('SAVEPOINT over_category_limit');
    await assert.rejects(client.query(
      `select * from public.reserve_storage_upload_session(
        $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12
      )`,
      [
        randomUUID(),
        ownerId,
        'b2-over-category-limit',
        `${ownerId}/too-large.bin`,
        'too-large.bin',
        'application/octet-stream',
        'textbook',
        200 * 1024 * 1024 + 1,
        null,
        'b2',
        'storage-test-worker',
        new Date(Date.now() + 15 * 60 * 1000),
      ],
    ));
    await client.query('ROLLBACK TO SAVEPOINT over_category_limit');

    const quota = await client.query(
      'select reserved_bytes from public.storage_quotas where user_id=$1',
      [ownerId],
    );
    assert.equal(Number(quota.rows[0].reserved_bytes), 220 * 1024 * 1024);

    await client.query(
      `update public.storage_upload_sessions
       set state='uploading', provider_upload_id='disposable-provider-upload'
       where id=$1`,
      [sessionId],
    );
    const firstCompletionClaim = await client.query(
      'select * from public.claim_storage_upload_completion($1,$2,$3,$4)',
      [sessionId, ownerId, 'storage-completion-test', 300],
    );
    assert.equal(firstCompletionClaim.rowCount, 1);
    await client.query(
      `update public.storage_upload_sessions
       set expires_at=now()-interval '1 second'
       where id=$1`,
      [sessionId],
    );
    const activeVerificationExpiry = await client.query(
      'select public.expire_storage_upload_sessions($1) as count',
      [100],
    );
    assert.equal(activeVerificationExpiry.rows[0].count, 0);
    const duplicateCompletionClaim = await client.query(
      'select * from public.claim_storage_upload_completion($1,$2,$3,$4)',
      [sessionId, ownerId, 'storage-completion-test-duplicate', 300],
    );
    assert.equal(duplicateCompletionClaim.rows[0].id, null);
    await client.query(
      `update public.storage_upload_sessions
       set expires_at=now()+interval '15 minutes'
       where id=$1`,
      [sessionId],
    );
    const releasedClaim = await client.query(
      `select public.release_storage_upload_completion_claim($1,$2,$3,$4,$5,$6) as released`,
      [
        sessionId,
        ownerId,
        'storage-completion-test',
        firstCompletionClaim.rows[0].lease_generation,
        firstCompletionClaim.rows[0].lease_token,
        'test retry release',
      ],
    );
    assert.equal(releasedClaim.rows[0].released, true);
    const retryCompletionClaim = await client.query(
      'select * from public.claim_storage_upload_completion($1,$2,$3,$4)',
      [sessionId, ownerId, 'storage-completion-test-retry', 300],
    );
    assert.equal(retryCompletionClaim.rowCount, 1);
    const duplicateRetryClaim = await client.query(
      'select * from public.claim_storage_upload_completion($1,$2,$3,$4)',
      [sessionId, ownerId, 'storage-completion-test-duplicate-retry', 300],
    );
    assert.equal(duplicateRetryClaim.rows[0].id, null);

    const file = await client.query(
      `insert into public.files(
        owner_id, original_name, storage_key, mime_type, size_bytes, sha256,
        storage_provider, provider_object_id, verified_at, file_category
      ) values ($1,'book.bin',$2,'application/octet-stream',$3,$4,'b2',$2,now(),'textbook')
      returning id,status`,
      [ownerId, `${ownerId}/verified-book.bin`, 200 * 1024 * 1024, 'b'.repeat(64)],
    );
    assert.equal(file.rows[0].status, 'quarantined');
    await client.query(
      `update public.files
       set status='ready', sha256=$2, verified_at=now()
       where id=$1`,
      [file.rows[0].id, 'b'.repeat(64)],
    );
    await client.query('delete from public.storage_scan_jobs where file_id=$1', [file.rows[0].id]);
    assert.equal((await client.query(
      'select status from public.files where id=$1',
      [file.rows[0].id],
    )).rows[0].status, 'ready');

    const mismatchFile = await client.query(
      `insert into public.files(
        owner_id, original_name, storage_key, mime_type, size_bytes, sha256,
        storage_provider, provider_object_id, verified_at, file_category
      ) values ($1,'mismatch.bin',$2,'application/octet-stream',100,$3,'b2',$2,now(),'textbook')
      returning id,status`,
      [ownerId, `${ownerId}/mismatch.bin`, 'c'.repeat(64)],
    );
    assert.equal(mismatchFile.rows[0].status, 'quarantined');
    assert.equal((await client.query(
      'select status from public.files where id=$1',
      [mismatchFile.rows[0].id],
    )).rows[0].status, 'quarantined');

    await client.query('SAVEPOINT over_file_category_limit');
    await assert.rejects(client.query(
      `insert into public.files(
        owner_id, original_name, storage_key, mime_type, size_bytes,
        storage_provider, provider_object_id, verified_at, file_category
      ) values ($1,'too-large.bin',$2,'application/octet-stream',$3,'b2',$2,now(),'textbook')`,
      [ownerId, `${ownerId}/too-large-book.bin`, 200 * 1024 * 1024 + 1],
    ));
    await client.query('ROLLBACK TO SAVEPOINT over_file_category_limit');

    await client.query(
      `update public.storage_quotas
       set reserved_bytes=reserved_bytes-$2, used_bytes=used_bytes+$2
       where user_id=$1`,
      [ownerId, 200 * 1024 * 1024],
    );
    await client.query(
      `update public.storage_upload_sessions
       set state='quarantined', file_id=$2
       where id=$1`,
      [sessionId, file.rows[0].id],
    );
    const beforeCancelledQuarantine = await client.query(
      'select reserved_bytes, used_bytes from public.storage_quotas where user_id=$1',
      [ownerId],
    );
    const cancelledQuarantine = await client.query(
      'select public.cancel_storage_upload_session($1,$2,$3) as cancelled',
      [sessionId, ownerId, 'late-cancel'],
    );
    assert.equal(cancelledQuarantine.rows[0].cancelled, false);
    const afterCancelledQuarantine = await client.query(
      'select reserved_bytes, used_bytes from public.storage_quotas where user_id=$1',
      [ownerId],
    );
    assert.deepEqual(afterCancelledQuarantine.rows[0], beforeCancelledQuarantine.rows[0]);

    await client.query(
      `update public.storage_upload_sessions
       set state='cancelled', abort_requested_at=now(), abort_completed_at=null,
           abort_next_attempt_at=null, abort_lease_owner=null, abort_lease_token=null,
           abort_lease_until=null
       where id=$1`,
      [sessionId],
    );
    const firstAbortClaim = await client.query(
      'select * from public.claim_storage_multipart_abort($1,$2,$3)',
      ['storage-abort-test', 300, 10],
    );
    assert.equal(firstAbortClaim.rowCount, 1);
    const duplicateAbortClaim = await client.query(
      'select * from public.claim_storage_multipart_abort($1,$2,$3)',
      ['storage-abort-test-duplicate', 300, 10],
    );
    assert.equal(duplicateAbortClaim.rowCount, 0);
    await client.query(
      'select public.finish_storage_multipart_abort($1,$2,$3,$4,$5)',
      [
        sessionId,
        'storage-abort-test',
        firstAbortClaim.rows[0].lease_generation,
        firstAbortClaim.rows[0].lease_token,
        'transient provider failure',
      ],
    );
    const abortRetry = await client.query(
      'select * from public.claim_storage_multipart_abort($1,$2,$3)',
      ['storage-abort-test-retry', 300, 10],
    );
    assert.equal(abortRetry.rowCount, 0);
  } finally {
    await client.query('ROLLBACK');
    await client.end();
  }
});

test('account cleanup claim is atomic and recovers after a worker lease expires', { skip }, async () => {
  assert.ok(databaseUrl);
  const client = await connectDisposableTestClient(databaseUrl);
  await client.query('BEGIN');
  try {
    const authUser = await client.query(
      `insert into auth.users(id, email, raw_user_meta_data)
       values(gen_random_uuid(), $1, '{}') returning id`,
      [`storage-account-cleanup-${randomUUID()}@example.test`],
    );
    const userId = authUser.rows[0].id as string;
    await client.query(
      'select public.start_storage_account_deletion($1,$2,$3)',
      [userId, 'account-deletion-request:test', 300],
    );
    const claimed = await client.query(
      'select * from public.claim_storage_account_cleanup($1,$2,$3)',
      ['account-cleanup-worker-1', 300, 10],
    );
    assert.equal(claimed.rowCount, 1);
    const duplicate = await client.query(
      'select * from public.claim_storage_account_cleanup($1,$2,$3)',
      ['account-cleanup-worker-2', 300, 10],
    );
    assert.equal(duplicate.rowCount, 0);

    await client.query(
      `update public.storage_account_deletion
       set lease_until=now()-interval '1 second'
       where user_id=$1`,
      [userId],
    );
    const recovered = await client.query(
      'select * from public.claim_storage_account_cleanup($1,$2,$3)',
      ['account-cleanup-worker-2', 300, 10],
    );
    assert.equal(recovered.rowCount, 1);
    assert.equal(
      Number(recovered.rows[0].lease_generation),
      Number(claimed.rows[0].lease_generation) + 1,
    );
  } finally {
    await client.query('ROLLBACK');
    await client.end();
  }
});

test('account Auth deletion claims are exclusive, retryable and lease-recoverable', { skip }, async () => {
  assert.ok(databaseUrl);
  const [setup, workerA, workerB] = await Promise.all([
    connectDisposableTestClient(databaseUrl),
    connectDisposableTestClient(databaseUrl),
    connectDisposableTestClient(databaseUrl),
  ]);
  const userId = randomUUID();
  try {
    await setup.query(
      `insert into auth.users(id, email, raw_user_meta_data)
       values($1, $2, '{}')`,
      [userId, `storage-auth-delete-${userId}@example.test`],
    );
    await setup.query(
      `update public.storage_account_deletion
       set state='completed', completed_at=now(), lease_owner=NULL, lease_token=NULL, lease_until=NULL
       where user_id=$1`,
      [userId],
    );

    const [claimA, claimB] = await Promise.all([
      workerA.query(
        'select * from public.claim_storage_account_auth_deletion($1,$2,$3)',
        ['auth-delete-worker-a', 300, 1],
      ),
      workerB.query(
        'select * from public.claim_storage_account_auth_deletion($1,$2,$3)',
        ['auth-delete-worker-b', 300, 1],
      ),
    ]);
    assert.equal((claimA.rowCount ?? 0) + (claimB.rowCount ?? 0), 1);
    const initialClaim = claimA.rows[0] ?? claimB.rows[0];
    const claimingClient = claimA.rowCount ? workerA : workerB;
    const otherClient = claimA.rowCount ? workerB : workerA;

    const failed = await claimingClient.query(
      'select public.finish_storage_account_auth_deletion($1,$2,$3,$4,$5) as recorded',
      [
        userId,
        initialClaim.lease_owner,
        initialClaim.lease_generation,
        initialClaim.lease_token,
        'provider-unavailable',
      ],
    );
    assert.equal(failed.rows[0].recorded, true);

    const deferred = await otherClient.query(
      'select * from public.claim_storage_account_auth_deletion($1,$2,$3)',
      ['auth-delete-worker-c', 300, 1],
    );
    assert.equal(deferred.rowCount, 0);

    await setup.query(
      `update public.storage_account_deletion
       set auth_delete_next_attempt_at=now()-interval '1 second'
       where user_id=$1`,
      [userId],
    );
    const retry = await otherClient.query(
      'select * from public.claim_storage_account_auth_deletion($1,$2,$3)',
      ['auth-delete-worker-c', 300, 1],
    );
    assert.equal(retry.rowCount, 1);
    await setup.query(
      `update public.storage_account_deletion
       set auth_delete_lease_until=now()-interval '1 second'
       where user_id=$1`,
      [userId],
    );
    const recovered = await claimingClient.query(
      'select * from public.claim_storage_account_auth_deletion($1,$2,$3)',
      ['auth-delete-worker-d', 300, 1],
    );
    assert.equal(recovered.rowCount, 1);
    assert.equal(
      Number(recovered.rows[0].lease_generation),
      Number(retry.rows[0].lease_generation) + 1,
    );

    const staleFinish = await otherClient.query(
      'select public.finish_storage_account_auth_deletion($1,$2,$3,$4,NULL) as completed',
      [userId, retry.rows[0].lease_owner, retry.rows[0].lease_generation, retry.rows[0].lease_token],
    );
    assert.equal(staleFinish.rows[0].completed, false);

    const finish = await claimingClient.query(
      'select public.finish_storage_account_auth_deletion($1,$2,$3,$4,NULL) as completed',
      [
        userId,
        recovered.rows[0].lease_owner,
        recovered.rows[0].lease_generation,
        recovered.rows[0].lease_token,
      ],
    );
    assert.equal(finish.rows[0].completed, true);
    const completed = await setup.query(
      `select auth_deleted_at, auth_delete_attempt_count
       from public.storage_account_deletion where user_id=$1`,
      [userId],
    );
    assert.ok(completed.rows[0].auth_deleted_at);
    assert.equal(completed.rows[0].auth_delete_attempt_count, 1);
    const noFurtherClaim = await otherClient.query(
      'select * from public.claim_storage_account_auth_deletion($1,$2,$3)',
      ['auth-delete-worker-e', 300, 1],
    );
    assert.equal(noFurtherClaim.rowCount, 0);
  } finally {
    await setup.query('delete from auth.users where id=$1', [userId]).catch(() => undefined);
    await Promise.all([setup.end(), workerA.end(), workerB.end()]);
  }
});
