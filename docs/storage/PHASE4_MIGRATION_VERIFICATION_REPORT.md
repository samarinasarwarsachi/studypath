# Phase 4 Migration Verification Report

## Follow-up rehearsal — 2026-12-04

**Result:** The 21 pending migrations passed a local disposable-database
rehearsal. This does not establish compatibility with the main database.

The rehearsal used PostgreSQL 17 in a loopback-only, temporary Docker
container. It loaded the repository's `supabase-schema.sql` snapshot and
seeded the 17 migration filenames supplied as already applied. Because the
snapshot excludes Supabase's Auth/Storage platform schema and the SQL for
`20261127_files_size_limit_50mb.sql`, `20261128_secure_tus_uploads.sql`, and
`20261128_storage_cleanup_queue.sql` is absent from the repository, the fixture
used minimal synthetic Auth/Storage scaffolding. Its private
`studypath-files` bucket was seeded with a 50,000,000-byte limit to exercise
the expected legacy baseline; that value is a test-fixture assumption, not
evidence about the main bucket.

Read-only preflight passed on that fixture, then all 21 pending migrations
applied in filename order. A cloned unsafe fixture with those migration
records removed and the bucket marked public was rejected before writes.
The clone remained at 17 ledger rows, with its bucket still public and its
pre-existing multipart table still present. Post-migration inspection found
all 38 expected ledger entries, no pending migrations, all 13 expected
storage tables, the private legacy bucket at
20,971,520 bytes, B2's 524,288,000-byte global ceiling and category limits,
and the inline-image exclusion in `v_orphan_files`.

Validation run:

| Command/check | Result |
|---|---|
| `npm run test:db-migrate --prefix backend` with the disposable DB confirmation | 5 passed, including rollback when the migration-ledger insert fails |
| `npm run test:storage:database --prefix backend` with the disposable DB confirmation | 8 passed |
| `npm run test:storage:unit --prefix backend` | 44 passed |
| `npm run typecheck --prefix backend` | Passed |
| `npm run build --prefix backend` | Passed |
| Unsafe-fixture runner check | Blocked before writes; ledger and schema state unchanged |

This rehearsal validates the checked-in snapshot plus synthetic platform
scaffolding only. The missing legacy migration SQL and actual main Supabase
Auth/Storage catalog remain compatibility blockers to resolve with a read-only
main-database preflight before any main migration is considered. No main or
staging service was contacted.

**Run date:** 2026-12-03

**Final verdict:** **FAILED**

The migration sequence executed successfully once on a disposable PostgreSQL
database, and the 20 MiB boundary and grandfathering cases passed. The
verification also found migration and lifecycle defects that prevent an
unqualified pass: reservation fails, cancellation leaves the object lifecycle
leased, orphan cleanup references a missing table, the missing bucket is not
detected, and migration 006 is not repeatable.

## Environment and safety

| Check | Status | Evidence |
|---|---|---|
| Docker CLI and daemon | PASS | Docker CLI 29.9.3 and Docker Desktop 4.100.1. The daemon was initially stopped; `docker desktop start` started it. |
| Supabase CLI | PASS | Not installed globally. `npx --yes supabase@latest --version` returned 3.5.0. |
| Disposable PostgreSQL | PASS | PostgreSQL 17.12 in container `phase4-storage-verification-20261203`, using `postgres:17-alpine`, a temporary filesystem, no mounts, and host binding `127.0.0.1:15439`. The container was removed after testing. |
| Supabase platform schema | NOT TESTED | The disposable database used minimal synthetic `auth.users` and `storage.buckets` fixtures, not the complete Supabase Auth/Storage platform schema or Storage API. `citext`, `pg_trgm`, and `pgcrypto` were available. |
| Existing Supabase local stack | NOT TESTED | Docker showed an existing `StudyPath` stack whose Supabase CLI work directory is `E:\rishita\StudyPath`, not this workspace. It was not connected to or modified. |
| Remote database contact | PASS | No remote Supabase database was contacted. No remote migrations or DDL were run. |
| Real storage objects | PASS | No provider was contacted and no real or test object was uploaded, deleted, moved, or resized. |

An isolated Supabase CLI project was briefly started to check local service
availability. Its database port was published on `0.0.0.0`, so it was stopped
and its project-specific containers, volumes, and network were removed before
any migration was applied. All SQL verification then used the loopback-only
PostgreSQL container described above.

The test database was bootstrapped with synthetic Supabase-like roles and
minimal `auth.users` and `storage.buckets` tables, then loaded from
`database/schema.sql`. To represent pre-existing data under the former
50,000,000-byte checks, the disposable database's file constraint was widened
for the synthetic 30 MiB legacy file; the upload-intent constraints were
similarly set to the former 50,000,000-byte form before migration 008. These
test-only changes did not touch repository migrations or any other database.

## Commands executed

Commands relevant to environment setup and validation:

```powershell
docker desktop start
docker info
npx --yes supabase@latest --version
```

The disposable database was started with a command equivalent to the following
(the password was a temporary test-only value):

```powershell
docker run --detach --rm --name phase4-storage-verification-20261203 `
  --env POSTGRES_USER=postgres --env POSTGRES_PASSWORD=<temporary-only> `
  --env POSTGRES_DB=phase4verify `
  --tmpfs /var/lib/postgresql/data:rw,size=512m `
  --publish 127.0.0.1:15439:5432 `
  --health-cmd "pg_isready -U postgres -d phase4verify" `
  postgres:17-alpine
```

From `backend`, the test harness connected explicitly to
`127.0.0.1:15439`, loaded `database/schema.sql`, created synthetic baseline
records, and applied every `database/migrations/*.sql` file in the same
lexicographic filename order used by `backend/scripts/db-migrate.ts`.
`npm run db:migrate` was not run because it loads the existing backend
environment configuration and could target a database other than the
disposable one.

Tests run:

```powershell
npm run test:storage:database
npm run test:storage:unit
```

For the database test command, `TEST_DATABASE_URL` was set only for that
process to the loopback disposable database. It was unset immediately after.

## Migration execution

The base schema was loaded first. Every migration below applied successfully
once, in this order:

| Migration | Status |
|---|---|
| `001_research_upgrade.sql` | PASS |
| `002_ai_hardening.sql` | PASS |
| `002_rank_reset.sql` | PASS |
| `003_ai_global_requests.sql` | PASS |
| `003_relax_doi.sql` | PASS |
| `004_ai_modes_summary_preferences.sql` | PASS |
| `004_message_shares.sql` | PASS |
| `005_library_folders.sql` | PASS |
| `006_phase4_storage_lifecycle.sql` | PASS |
| `007_phase4_storage_lifecycle_corrections.sql` | PASS |
| `008_canonical_max_file_size_20mb.sql` | PASS |
| `009_grandfather_legacy_oversized_storage.sql` | PASS |
| `20261103_profile_auth.sql` | PASS |
| `20261129_auth_otp_hardening.sql` | PASS |
| `20261129_existing_signup_notifications.sql` | PASS |

The required migration files were not edited. This verifies execution against
the synthetic baseline described above, not against a linked or live Supabase
database.

### Repeatability

| Check | Status | Result |
|---|---|---|
| Reapply migration 006 | FAIL | PostgreSQL SQLSTATE `42710`: constraint `fk_deletion_operation` on `storage_deletion_outbox` already exists. |
| Reapply migration 007 | PASS | Re-executed successfully. |
| Reapply migration 008 followed by 009 | PASS | Both re-executed successfully with the legacy rows still present. |
| Reapply migration 009 after creating a private bucket | PASS | Updated the bucket limit and preserved its `public=false` setting. |

Migration 006 therefore cannot be treated as idempotent. The project migration
runner's comment that unrecorded migrations can be safely reapplied is not
supported for migration 006.

## Required database tests

| # | Test | Status | Result |
|---:|---|---|---|
| 1 | Existing 30 MiB legacy file survives | PASS | The synthetic file remained present after migrations 008 and 009. |
| 2 | Existing file metadata and `storage_key` unchanged | PASS | The original name, key, and size matched immediately after migration 009. |
| 3 | Oversized file receives `storage_limit_legacy=true` | PASS | The 30 MiB file was marked legacy. |
| 4 | New 20 MiB file accepted | PASS | A 20,971,520-byte insert succeeded. |
| 5 | New file at 20 MiB + 1 rejected | PASS | Rejected by the migration 009 size trigger. |
| 6 | New upload intent within limit accepted | PASS | An intent with expected and reserved size exactly 20 MiB succeeded. |
| 7 | Oversized upload intent rejected | PASS | A 20 MiB + 1 intent was rejected by the trigger. |
| 8 | Legacy file metadata-only update works | PASS | Name update succeeded without changing its key, size, or marker. |
| 9 | Legacy file size increase rejected | PASS | Rejected with `Grandfathered file size cannot be increased`. |
| 10 | Reducing legacy file below 20 MiB clears marker | PASS | At 20 MiB − 1, the file marker became false. |
| 11 | Legacy upload intent status-only update works | PASS | Status changed while the legacy marker remained true. |
| 12 | Legacy upload intent size increase rejected | PASS | Rejected with `Grandfathered upload intent sizes cannot be increased`. |
| 13 | Relevant constraints validate | PASS | File and both upload-intent checks validated successfully. |
| 14 | Missing bucket is detected | FAIL | Migration 009 completed when `studypath-files` had no row in `storage.buckets`; its `UPDATE` silently affected zero rows. |
| 15 | Existing bucket privacy preserved | PASS | A synthetic private bucket remained `public=false` after migration 009. |
| 16 | Bucket limit is 20 MiB | PASS | The bucket's `file_size_limit` became 20,971,520. |
| 17 | Reservation/finalization/cancellation, cleanup, and reconciliation compatibility | FAIL | Details are listed below. |

Additional trigger checks:

| Test | Status | Result |
|---|---|---|
| Forge legacy marker on a new file | PASS | Insert rejected. |
| Forge legacy marker on a new upload intent | PASS | Insert rejected. |
| Incomplete provider inventory changes no quota or usage movements | PASS | Reconciliation returned `manual_required`; `used_bytes` and reconciliation movements did not change. |

### Lifecycle findings for test 17

| Operation | Status | Result |
|---|---|---|
| `reserve_storage_upload` | FAIL | SQLSTATE `42P10`: “there is no unique or exclusion constraint matching the ON CONFLICT specification”. Migration 006 creates a **partial** unique index on `(owner_id, idempotency_key)` with `WHERE idempotency_key IS NOT NULL`; the function's `ON CONFLICT (owner_id, idempotency_key)` does not include a matching predicate. |
| `finalize_storage_upload` | PASS | Finalization succeeded with a manually seeded valid intent, lifecycle row, and quota reservation; the file-size trigger accepted the file and quota became used=100, reserved=0. End-to-end finalization through `reserve_storage_upload` remains blocked by the reservation failure. |
| `cancel_storage_upload` reservation release | PASS | With a manually seeded valid pending intent, cancellation set `reservation_released=true` and reduced reserved quota to zero. |
| `cancel_storage_upload` lifecycle release | FAIL | The lifecycle remained `active_upload` after cancellation. |
| Cleanup of live legacy object | PASS | Orphan cleanup marked work for a still-live legacy file `superseded` instead of deleting it. |
| Cleanup of unreferenced orphan | FAIL | `claim_orphan_cleanup` failed with SQLSTATE `42P01`: relation `public.storage_upload_sessions` does not exist. |
| Reconcile legacy object from provider inventory | PASS | A complete inventory containing the 30 MiB object produced a completed receipt and 30 MiB usage. |
| Reconcile finalized object from provider inventory | PASS | A complete inventory containing the 100-byte object produced a completed receipt and 100 bytes usage. |

The cleanup failure is a DDL/function mismatch: migration 006 defines
`storage_upload_intents`, but `claim_orphan_cleanup` queries
`public.storage_upload_sessions`.

## Test runner results

| Command | Status | Result |
|---|---|---|
| `npm run test:storage:database` | PASS | 5 tests passed, 0 failed, 0 skipped, with `TEST_DATABASE_URL` pointing to the disposable database. |
| `npm run test:storage:unit` | PASS | 37 tests passed, 0 failed, 0 skipped. |
| TypeScript typecheck | NOT TESTED | No application code was changed in this verification task. |
| Real Supabase Storage API integration | NOT TESTED | The database tests used a synthetic bucket table and did not run the Storage service. |
| Remote/live migration verification | NOT TESTED | No remote database was contacted. |

The existing automated tests passed but did not cover the reservation conflict,
missing bucket, stale lifecycle after cancellation, or missing cleanup table
defects found by the direct disposable-database checks.

## Files and cleanup

- Added only this report: `docs/storage/PHASE4_MIGRATION_VERIFICATION_REPORT.md`.
- No existing application code, migrations, production configuration, or
  environment files were changed.
- No remote migration was applied.
- The disposable PostgreSQL container, temporary Supabase CLI containers,
  volumes, and network were removed. The local verification port is no longer
  listening.
- The unrelated pre-existing worktree changes were left untouched.

## Remaining risks

1. Reservation cannot start through the migrated function because the partial
   idempotency index does not match its `ON CONFLICT` target.
2. Cancellation leaves object lifecycle state active.
3. Orphan cleanup cannot run its unreferenced-object path because it references
   a table absent from the schema.
4. Migration 009 does not fail when the configured bucket is missing.
5. Migration 006 is not repeatable.
6. This run used a synthetic Supabase-compatible schema fixture. The exact
   migration behavior against the full Supabase platform schema and Storage
   service remains unverified.
7. The actual live database schema remains unverified; no remote connection was
   available or attempted.

**Final verdict: FAILED**

## Superseding complete-sequence local rehearsal

This addendum supersedes earlier results only where the current repository state
and complete migration sequence were re-tested. It does not validate any
production database or external provider.

- A fresh, volume-less PostgreSQL 17 database was created on loopback with
  synthetic Supabase-compatible Auth and Storage schemas. After loading
  `database/schema.sql`, all 32 current migration files applied successfully.
- A second invocation of `db:migrate` skipped the recorded migrations and
  reported that the database was up to date. On a separate disposable database,
  the current migration 006 also applied twice successfully; the older
  repeatability failure above did not reproduce against the current file.
- Backend tests: 124 passed, 0 failed. Storage lifecycle database tests: 8
  passed, 0 failed. Signed-delivery authorization tests: 29 passed, 0 failed.
  Frontend tests: 43 passed, 0 failed. Both project typechecks and the backend
  and frontend production builds passed.
- `db:check` verified the local schema and security-table structure, but its
  Supabase Auth admin check failed because the rehearsal used a synthetic
  service-role value; the empty database also had no seed courses at that point.
  This was not an external-service verification.
- No production database, bucket, Worker, OAuth provider, email provider, or
  deployment target was accessed. The local disposable database container was
  used only for the rehearsal.

The current runner is safe to invoke repeatedly because it records migration
filenames and skips recorded files. Do not manually re-execute migrations
through another tool and assume the runner can detect or reconcile that state.
Production Supabase compatibility and owner-managed service configuration
remain unverified.
