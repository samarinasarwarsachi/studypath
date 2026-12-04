# StudyPath Storage Verification Matrix

Status values: `PASS`, `FAIL`, `NOT TESTED`, `MISSING`.

| Area | Verification item | Status | Evidence / limitation |
|---|---|---|---|
| Provider | Provider-independent interface exists | PASS | `backend/src/storage/interfaces/StorageProvider.ts` |
| Provider | Supabase adapter exists | PASS | `backend/src/storage/adapters/SupabaseStorageAdapter.ts` |
| Provider | R2 adapter exists | PASS | `backend/src/storage/adapters/CloudflareR2StorageAdapter.ts` |
| Provider | Supabase default / R2 opt-in selection | PASS | `backend/src/config.ts`, `backend/src/services/storage.ts` |
| Provider | Supabase upload unit behavior | PASS | `backend/tests/storage.test.ts` |
| Provider | Supabase metadata unit behavior | PASS | `backend/tests/storage.test.ts` |
| Provider | Supabase signed URL unit behavior | PASS | `backend/tests/storage.test.ts` |
| Provider | Supabase batch signed URL unit behavior | PASS | `backend/tests/storage.test.ts` |
| Provider | Supabase delete unit behavior | PASS | `backend/tests/storage.test.ts` |
| Provider | R2 adapter unit behavior | NOT TESTED | No dedicated R2 adapter fake/live test exists |
| Provider | R2 live upload/download/delete | NOT TESTED | No credentials or explicit live-test flag |
| Provider | Provider timeout handling | MISSING | No explicit timeout/cancellation contract in either adapter |
| Provider | Multipart HTTP API | MISSING | R2 multipart methods exist but no route or frontend caller |
| Upload | Authentication required | PASS | Existing integration/auth middleware and route guards |
| Upload | Multer memory upload | PASS | `backend/src/services/files.ts` |
| Upload | File size 20 MB validation | PASS | `backend/src/services/files.ts`, storage validation |
| Upload | MIME/magic-byte validation | PASS | `backend/src/services/files.ts` |
| Upload | Upload route idempotency key forwarding | PASS | Upload route callers pass the `Idempotency-Key` header |
| Upload | Database reservation call | PASS | `saveUpload` calls `reserve_storage_upload` |
| Upload | Reservation replay metadata validation | NOT TESTED | SQL exists; dedicated concurrent replay test not present |
| Upload | Object-key format preservation | PASS | Existing storage test |
| Upload | Provider result recording | PASS | `saveUpload` calls success/failure functions |
| Upload | Object verification | PASS | `saveUpload` invokes provider metadata and size checks |
| Upload | Database finalization | PASS | `saveUpload` calls `finalize_storage_upload` |
| Upload | Failed upload reservation release | NOT TESTED | SQL exists; database behavior test not present |
| Upload | Cancelled upload reservation release | NOT TESTED | SQL exists; database behavior test not present |
| Upload | Expired intent handling | MISSING | No executable worker test or route completion flow |
| Upload | Concurrent reservation behavior | NOT TESTED | Requires disposable PostgreSQL concurrency test |
| Upload | Duplicate finalization | NOT TESTED | SQL replay behavior not executed in verification |
| Upload | Partial-failure recovery | NOT TESTED | Requires provider failure plus database integration |
| Download | Backend owner authorization | PASS | Routes query `owner_id` or user-library ownership |
| Download | Shared library authorization | PASS | Resource/message routes verify ownership/share context |
| Download | Unauthorized download rejection | NOT TESTED | No dedicated cross-user signed URL test |
| Download | Private provider object access | PASS | Signed URL generation and private Supabase configuration |
| Download | Signed URL expiration | NOT TESTED | Adapter supports expiry; no time-bound live test |
| Download | Missing object behavior | PASS | Supabase missing-object unit test; R2 behavior not live-tested |
| Download | Deleted file behavior | NOT TESTED | No dedicated API deletion test |
| Download | Batch download authorization | NOT TESTED | Batch signed URLs exist but authorization scope is not dedicatedly tested |
| Sharing | Owner/file ownership model | PASS | `files.owner_id` and relation lookups |
| Sharing | Library sharing table | PASS | `user_resources` exported schema |
| Sharing | Message and resource file sharing | PASS | Backend routes attach file IDs |
| Sharing | Permission revocation | NOT TESTED | No dedicated permission lifecycle test |
| Sharing | Shared-file visibility | NOT TESTED | Integration tests do not exercise all cross-user paths |
| Sharing | URL invalidation after permission change | MISSING | No explicit URL/repermission mechanism test or mechanism |
| Sharing | Unauthorized permission modification | NOT TESTED | Requires dedicated integration test |
| Database | Legacy storage tables exist in export | PASS | `supabase-schema.sql` |
| Database | Phase 4 migration 006 exists | PASS | Migration file present |
| Database | Phase 4 correction migration 007 exists | PASS | Migration file present |
| Database | Migration 006/007 order is documented | PASS | Numeric migration filenames |
| Database | Clean 006/007 PostgreSQL execution | NOT TESTED | Disposable full migration test needs `TEST_DATABASE_URL` |
| Database | Legacy 50 MB/20 MB mismatch | NOT TESTED | Forward-only migrations 008/009 target alignment and preserve legacy rows; live DB has not been inspected/applied, export remains a pre-migration snapshot |
| Database | Required triggers exist in migration | PASS | Static trigger definitions exist |
| Database | RLS status | NOT TESTED | Requires live/disposable database query |
| Database | Function privileges | NOT TESTED | Migration statements exist; execution-role test not present |
| Database | Lock-order concurrency | NOT TESTED | No concurrent row-lock test |
| Database | Foreign-key behavior | NOT TESTED | No database mutation test |
| Quota | Reservation | NOT TESTED | SQL exists but no disposable DB execution test |
| Quota | Finalization | NOT TESTED | SQL exists but no disposable DB execution test |
| Quota | Cancellation | NOT TESTED | SQL exists but no disposable DB execution test |
| Quota | Failed release | NOT TESTED | SQL exists but no disposable DB execution test |
| Quota | Concurrent reservation | NOT TESTED | Requires PostgreSQL concurrency |
| Quota | Duplicate finalization | NOT TESTED | Usage movement uniqueness exists but no executed test |
| Quota | Deletion release | NOT TESTED | SQL exists but no executed database test |
| Quota | Negative usage prevention | NOT TESTED | Constraint/function test absent |
| Quota | Usage movement history | NOT TESTED | Table exists; no executed test |
| Deletion | User-requested deletion entrypoint | PASS | `request_storage_file_deletion` exists |
| Deletion | Exact outbox/operation/attempt trigger authorization | NOT TESTED | Trigger exists but no executed database test |
| Deletion | Soft deletion | NOT TESTED | Trigger test absent |
| Deletion | Hard deletion authorization | NOT TESTED | Trigger test absent |
| Deletion | Provider object deletion | NOT TESTED | Worker/provider integration absent |
| Deletion | Cleanup queue creation | PASS | Migration and route/job definitions exist |
| Deletion | Duplicate cleanup jobs | NOT TESTED | No executed queue test |
| Deletion | Worker crash recovery | MISSING | No complete worker implementation/test |
| Deletion | Expired leases | MISSING | No complete worker implementation/test |
| Deletion | Stale-worker fencing | NOT TESTED | SQL attempt identity exists; no execution test |
| Deletion | Orphan object cleanup | PASS | Job creates orphan cleanup work; provider execution not present |
| Deletion | Missing provider object handling | MISSING | No provider inventory/reconciliation worker test |
| Recovery | Operation creation | NOT TESTED | Migration SQL exists; no executed test |
| Recovery | Operation claiming | NOT TESTED | Migration SQL exists; no executed test |
| Recovery | Attempt identity | NOT TESTED | Migration SQL exists; no executed test |
| Recovery | Lease ownership | NOT TESTED | Migration SQL exists; no executed test |
| Recovery | Confirmed success | NOT TESTED | SQL exists; no database integration test |
| Recovery | Confirmed failure | NOT TESTED | SQL exists; no database integration test |
| Recovery | Unknown outcome | NOT TESTED | SQL exists; no database integration test |
| Recovery | Retry scheduling | NOT TESTED | SQL exists; no database integration test |
| Recovery | Stale attempt rejection | NOT TESTED | SQL exists; no database integration test |
| Recovery | Concurrent workers | NOT TESTED | Requires disposable database concurrency test |
| Reconciliation | Inventory completeness input | PASS | `reconcile_storage_usage` accepts completeness boolean |
| Reconciliation | Incomplete inventory quota protection | NOT TESTED | No executed database test |
| Reconciliation | Unknown/duplicate/missing inventory entries | NOT TESTED | SQL validation exists; no execution test |
| Reconciliation | Receipt replay | NOT TESTED | SQL exists; no executed replay test |
| Reconciliation | Concurrent reconciliation | NOT TESTED | Requires row-lock/concurrency test |
| Reconciliation | Manual review state | NOT TESTED | SQL exists; no executed test |
| Accounbion | Active provider operation handling | NOT TESTED | SQL exists; no executed test |
| Account deletion | Normal file cleanup | NOT TESTED | SQL exists; no executed test |
| Account deletion | Orphan cleanup | NOT TESTED | SQL exists; no executed test |
| Account deletion | Quota completion gate | NOT TESTED | SQL exists; no executed test |
| Account deletion | Permanent deletion protection | NOT TESTED | Trigger exists; no executed test |
| Account deletion | Concurrent deletion requests | NOT TESTED | Requires concurrency test |
| Frontend | Upload UI and progress | NOT TESTED | Frontend package exists; no storage-specific UI test |
| Frontend | Upload failure display | NOT TESTED | No dedicated storage UI test |
| Frontend | Retry behavior | MISSING | No idempotency/progress retry test or mechanism verified |
| Frontend | Download flow | NOT TESTED | API calls exist; no browser test |
| Frontend | Shared-file access | NOT TESTED | Integration/browser test absent |
| Frontend | Expired session behavior | NOT TESTED | No storage-specific browser test |
| Frontend | Large file behavior | NOT TESTED | No browser/progress test |
| Security | Authentication bypass | PASS | Existing route middleware tests |
| Security | Object key manipulation | NOT TESTED | No dedicated malicious-key test |
| Security | MIME spoofing | PASS | Magic-byte validation unit coverage |
| Security | Unauthorized deletion | NOT TESTED | No dedicated deletion authorization test |
| Security | Cross-user access | NOT TESTED | No dedicated cross-user storage test |
| Security | Signed URL leakage | NOT TESTED | Static code inspection only |
| Security | Secret exposure | PASS | No secret values in code/report |
| Security | SQL injection protection | PASS | Parameterized DB calls in audited paths |
| Security | Storage abuse/rate limiting | NOT TESTED | Generic limits exist; storage-specific test absent |

## Latest deep-verification supplement

This supplement supersedes older matrix rows where they conflict. It records
local verification only; it does not assert live provider or deployment status.

| Area | Latest status | Evidence / limitation |
|---|---|---|
| Database migrations 006–016 | PASS on disposable PostgreSQL | Project migration runner applied the storage migrations; a second run reported no pending migrations. Production was not touched. |
| Storage database behavior | PASS | `test:storage:database`: 7 passed, 0 failed, including quota reservation, completion claim/retry, cancellation quota protection, multipart abort leasing, and account-cleanup claim recovery. |
| Multipart upload | CODE PRESENT, BEHAVIOR UNVERIFIED against B2 | Status reconciles provider and database parts; completion checks exact part numbers, ETags, sizes, total size, and HeadObject metadata. Live provider workflow remains untested. |
| Retryable completion | PASS locally | Migration 014 and database test cover releasing and reclaiming a failed completion lease. |
| Account cleanup entrypoint | PREPARATION VERIFIED; HTTP/worker flow PARTIAL | Shared transaction helper cancels legacy intents and active multipart sessions before queuing cleanup. Disposable-PostgreSQL tests verify quota release, abort completion fencing, and successful completion afterward. The authenticated `DELETE /api/me/account` route and scheduled worker have not been exercised end-to-end. |
| Frontend integrations | CODE PRESENT, BEHAVIOR UNVERIFIED in browser | Multipart control is integrated into Books, Resources/Research, Notes and inline images, Q&A, Messages, and Profile avatar flows. Frontend typecheck/build/unit tests pass; no browser upload session was run. |
| Private B2 delivery | CODE PRESENT, BEHAVIOR UNVERIFIED live | B2 delivery links use the signed Worker URL and current backend authorization check; B2 direct-origin fallback fails closed when Worker configuration is missing. |
| Cloudflare Worker | CODE PRESENT, BEHAVIOR UNVERIFIED deployed | Worker TypeScript compilation passes. No Worker deployment, DNS, bucket policy, or real request was verified. |
| Server-side validation | IMPLEMENTED; live provider behavior pending isolated fixtures | New uploads use declared MIME, magic bytes, size, and optional checksum verification before becoming available. Legacy quarantined records fail closed. |
| B2 live verification | SKIPPED | `test:storage:live` skips unless explicitly enabled with a dedicated confirmed bucket/prefix, B2 credentials, and frontend origin. |
| Full backend suite with database | FAILED in the available disposable integration setup | 85 passed, 36 failed. Integration setup encountered missing unrelated AI schema objects (`42703`/`42P01`) and fixture user teardown blocked by the storage-cleanup guard. The non-database suite passed 85 tests with 36 database-dependent tests skipped. |
| Builds and typechecks | PASS | Backend/frontend typechecks and builds pass. Worker source also typechecks with the repository TypeScript compiler. |
| Delivery authorization and revocation | PASS on disposable PostgreSQL | Focused Express tests cover owner, saved-resource, note-owner, question visibility/removal, message participant/removal/block paths, ownership reassignment, signature/key binding, and current account-deletion states. |

## Delivery authorization and account deletion

The delivery authorization endpoint requires an existing
`storage_account_deletion` row in the `inactive` state for the signed subject.
This intentionally denies delivery while deletion is starting, waiting,
cleaning up, completed, failed, or when lifecycle coordination is missing.

The authenticated account-deletion request and its recovery worker share one
transactional preparation path: legacy upload intents and active multipart
sessions are cancelled before cleanup work is created. Cleanup completion also
waits for multipart abort requests to finish; a database trigger prevents
completion from bypassing either active sessions or outstanding aborts.

The test environment was a temporary PostgreSQL cluster and was stopped after
verification. Never use these local results as evidence of production readiness.
