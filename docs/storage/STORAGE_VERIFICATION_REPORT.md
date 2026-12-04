# StudyPath Storage Verification Report

**Audit date:** 2026-12-03

**Overall verdict: BLOCKED**

The local unit suite and static architecture checks executed successfully, but essential disposable-PostgreSQL, live-Supabase, and live-R2 verification prerequisites were unavailable to the verification suite. The storage system is therefore not complete and is not claimed production-ready.

## 1. Architecture overview

StudyPath uses:

- React/TypeScript frontend
- Express/TypeScript backend
- PostgreSQL/Supabase metadata and auth
- Private Supabase Storage as the default provider
- An opt-in Cloudflare R2 S3-compatible provider
- Memory-backed Multer uploads
- PostgreSQL reservation/finalization tables and Phase 4 lifecycle structures
- Short-lived signed URLs
- Library/resource/message file sharing through PostgreSQL relations

The R2 adapter and S3 methods exist, but HTTP multipart lifecycle integration is absent.

## 2. Components inspected

- Storage interfaces and adapters:
  - `backend/src/storage/interfaces/StorageProvider.ts`
  - `backend/src/storage/adapters/SupabaseStorageAdapter.ts`
  - `backend/src/storage/adapters/CloudflareR2StorageAdapter.ts`
- Storage service/configuration:
  - `backend/src/services/storage.ts`
  - `backend/src/config.ts`
- Upload lifecycle:
  - `backend/src/services/files.ts`
- Upload/download route callers:
  - `backend/src/routes/me.ts`
  - `backend/src/routes/messages.ts`
  - `backend/src/routes/qa.ts`
  - `backend/src/routes/resources.ts`
  - `backend/src/routes/toolkit.ts`
- Cleanup:
  - `backend/src/jobs/index.ts`
- Database:
  - `database/migrations/006_phase4_storage_lifecycle.sql`
  - `database/migrations/007_phase4_storage_lifecycle_corrections.sql`
  - `supabase-schema.sql`
- Tests:
  - `backend/tests/storage.test.ts`
  - `backend/tests/storage-verification/`
- Frontend storage callers:
  - `frontend/src/api.ts`
  - storage-related frontend components

## 3. Verification matrix

The complete matrix is maintained in [STORAGE_VERIFICATION_MATRIX.md](STORAGE_VERIFICATION_MATRIX.md).

## 4. Counts

| Status | Count |
|---|---:|
| PASS | 39 |
| FAIL | 0 |
| NOT TESTED | 68 |
| MISSING | 8 |

File-size correction verification:

- Backend storage/provider suite: 37 passed.
- Frontend API suite: 5 passed.
- Migration structure checks: 3 passed.
- PostgreSQL schema and boundary tests: 2 skipped because Docker/PostgreSQL was unavailable.

Live Supabase and R2 verification was not attempted.

## 5. Critical and high-severity defects

### CRITICAL

No executed disposable-PostgreSQL lifecycle test covers lock ordering, concurrent reservation, idempotent replay, quota atomicity, reconciliation, deletion authorization, recovery, and account deletion.

- Actual behavior: SQL is present, but it has not been proven by the dedicated verification suite.
- Relevant files: both Phase 4 migrations.
- Severity: CRITICAL
- Suggested correction: Execute migrations and lifecycle concurrency tests in an explicitly disposable PostgreSQL database.

### HIGH

**Repository correction prepared; live database remains unverified.**

- Canonical limit: 20 MiB (20 × 1024 × 1024 bytes).
- Forward-only migrations 008 and 009 were created for database alignment and safe grandfathering of existing oversized rows.
- `supabase-schema.sql` remains unchanged as an export of the prior schema; it was not regenerated from an unavailable linked database.
- Runtime, validation, provider, frontend, and forward-migration target values now agree.
- The exported schema still records 50 MB because it is a prior snapshot, and migrations 008/009 have not been applied remotely.

**S3 multipart methods are not exposed by an HTTP lifecycle.**

- Requirement: R2 upload should use a callable multipart protocol.
- Actual: R2 adapter methods exist, but no route/frontend caller initiates or completes multipart uploads.
- Relevant file: `backend/src/storage/adapters/CloudflareR2StorageAdapter.ts`
- Severity: HIGH
- Suggested correction: Implement and test route/UI multipart lifecycle integration.

**Provider worker and recovery workflows are not integrated.**

- Requirement: Retry, stale-worker rejection, lease recovery, and orphan/deletion execution must run.
- Actual: SQL structures/functions exist, but no complete provider worker is wired and no worker execution test exists.
- Relevant files: migration SQL, `backend/src/jobs/index.ts`
- Severity: HIGH
- Suggested correction: Integrate claim/result/retry workers and execute database/provider tests.

**Expired upload intent handling is not verified or workered.**

- Requirement: Expired sessions release reservations and stage orphan cleanup.
- Actual: SQL and reservation fields exist, but no executable expiration worker or route test is present.
- Severity: HIGH
- Suggested correction: Add and test a lifecycle-expiration worker.

**Live provider behavior is unverified.**

- Supabase live signed URLs, deletion, metadata, and private bucket settings were not executed against dedicated credentials.
- R2 live upload, delete, metadata, multipart, and signed URL behavior was not executed.
- Severity: HIGH

## 6. Database verification

The migration files exist and migration 007 was previously applied to the local throwaway PostgreSQL instance in an earlier session. It reached `MIGRATION_007_OK`.

This verification suite did not run migration 006/007 against a dedicated clean `TEST_DATABASE_URL`, so:

- Required table existence: NOT TESTED
- Required function signatures: NOT TESTED
- Trigger existence: NOT TESTED
- RLS/policies: NOT TESTED
- Grants: NOT TESTED
- Foreign keys: NOT TESTED
- Concurrent lock behavior: NOT TESTED
- Legacy export compatibility: static mismatch identified

## 7. Provider verification

PASS:

- Supabase and R2 implementations compile.
- Supabase unit upload, delete, metadata, signed URL, batch signed URL, and failure behavior passes.
- R2 methods and provider selection source checks pass statically.
- Supabase is the default provider.
- R2 is opt-in.
- 20 MB runtime validation remains.

NOT TESTED:

- R2 live operations
- R2 multipart live operations
- Supabase live private bucket and signed URL behavior
- Provider timeouts and unavailable-provider behavior
- Live deletion and reconciliation

## 8. Frontend integration

NOT TESTED:

- Browser upload progress
- Failure/retry UI
- Large-file UI behavior
- Download flow
- Shared-file download
- Permission-change behavior

MISSING:

- Verified multipart retry/progress mechanism

## 9. Security verification

PASS:

- Existing auth middleware and route guards
- Magic-byte MIME validation
- No secrets recorded in reports
- Parameterized database calls in audited storage paths

NOT TESTED:

- Cross-user download/IDOR
- Object-key/path manipulation
- Unauthorized deletion
- Signed URL leakage
- Storage-specific rate limiting
- Permission revocation followed by URL issuance

## 10. Phase 4 independent status

Phase 4 is **INCOMPLETE**:

- Static SQL and local migration application evidence exists.
- Runtime upload reservation/finalization is partially wired.
- Database concurrency and lifecycle result tests are missing.
- Exact deletion trigger behavior is unexecuted.
- Recovery/retry workers are not complete or verified.
- Reconciliation is unexecuted.
- Account deletion is unexecuted.
- Privilege execution tests are absent.

## 11. Complete parts

- Provider-independent interface
- Supabase compatibility adapter
- R2 adapter source implementation
- Opt-in provider selection
- 20 MB runtime validation
- Supabase adapter unit behavior
- Legacy object-key format preservation
- Static route reservation/finalization wiring
- Static orphan queue work creation

## 12. Incomplete parts

- Disposable migration/database verification
- PostgreSQL concurrency and lock-order verification
- Complete quota execution tests
- Reconciliation execution tests
- Exact deletion authorization execution tests
- Worker/retry/recovery execution
- Account-deletion execution
- R2 live verification
- Supabase live verification
- Multipart HTTP lifecycle
- Frontend storage integration tests
- Cross-user security tests

## 13. Environment limitations

- `TEST_DATABASE_URL` was not set for this verification run.
- Supabase project is not linked in the repository session.
- No dedicated live Supabase storage credentials were enabled.
- No dedicated live R2 credentials or bucket were enabled.
- Live tests are intentionally disabled unless explicit environment flags are set.

## 14. Files created

- `backend/tests/storage-verification/architecture.test.ts`
- `backend/tests/storage-verification/database.test.ts`
- `backend/tests/storage-verification/live.test.ts`
- `docs/storage/STORAGE_VERIFICATION_MATRIX.md`
- `docs/storage/STORAGE_VERIFICATION_REPORT.md`

Package scripts were added to `backend/package.json` and `package.json`.

No implementation source or SQL migration was modified as part of this audit.

## 15. Exact commands

```powershell
npm run test:storage:verify
npm run test:storage:unit
npm run test:storage:integration
npm run test:storage:database
npm run test:storage:live
```

Database verification:

```powershell
$env:TEST_DATABASE_URL="postgresql://.../disposable_studypath"
npm run test:storage:database
```

Live verification is separate and intentionally opt-in:

```powershell
$env:STORAGE_VERIFY_LIVE_SUPABASE="true"
$env:STORAGE_VERIFY_LIVE_R2="true"
npm run test:storage:live
```

Do not use production database credentials or live production storage credentials.

## 16. Implement first after approval

1. Add executable disposable-PostgreSQL lifecycle and concurrency tests.
2. Implement and test the HTTP S3 multipart lifecycle for R2.
3. Implement the provider worker for claim, result, retry, stale fencing, deletion, orphan cleanup, and reconciliation.
4. Execute cross-user download/sharing/deletion security tests.
5. Execute live Supabase and R2 tests using dedicated non-production environments.

## 17. B2 implementation progress

The following local implementation work has been completed:

- The Backblaze B2 S3-compatible adapter is implemented behind the provider-independent storage interface.
- B2 is configurable as the default new-upload provider; Supabase remains available for legacy objects.
- Category limits, the 500 MiB global ceiling, 10 MiB multipart part size, signed-URL expiry, and 20 MiB legacy buffer behavior are represented in application configuration.
- Migration 011 adds B2 provider values, category and quota configuration, upload sessions, scan jobs, provider constraints, quarantine triggers, and scanning claim/completion functions.
- Download routes were updated to require `files.status = 'ready'` and `deleted_at IS NULL`.
- New uploads are validated by server-side MIME/magic-byte and size/checksum checks before being marked available. The legacy quarantine/scanner worker is removed from application startup and scheduling.
- Legacy in-memory uploads retain their existing 20 MiB cap and use a stable idempotency-derived object key.

Verification completed locally:

- Backend and frontend typechecks pass.
- Storage unit verification passes 43 tests with 5 expected live/database skips.
- Frontend source Vitest verification passes 35 tests.
- A six-test disposable PostgreSQL suite passed once against migration 006–011, including B2 legacy and multipart reservations, idempotency replay, quota reservation, category boundaries, and provider constraints.
- The disposable B2 scan-claim tests were added, but the Docker daemon became unavailable before a rerun after the most recent migration/test edits.

Not verified or not yet implemented:

- Browser multipart HTTP routes and frontend chunk transfer helpers.
- Live B2 bucket operations and CORS.
- Live provider credentials, private bucket configuration, and bucket size limit.
- Full cross-provider deletion, account-deletion, reconciliation, and concurrent-worker integration.
- The latest scan-claim and mismatch test edits require another run on a disposable database.
