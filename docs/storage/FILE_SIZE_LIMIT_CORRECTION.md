# Storage File-Size Limit Correction

## Canonical maximum

The canonical application maximum is **20 MiB = 20,971,520 bytes**.

Evidence:

- The application schema in `database/schema.sql` already caps `files.size_bytes` at `20*1024*1024`.
- Runtime upload validation and the configured Multer limit default to 20 MiB.
- The provider validation default, Supabase adapter default, and R2 adapter default are 20 MiB.
- Existing upload tests and the integration upload rejection expect 20 MiB.
- Phase 4 migration 006 defines a 20 MiB reservation cap; migration 007 rejects reservations and finalizations over 20 MiB.
- The only 50,000,000-byte definitions were in the exported `supabase-schema.sql` snapshot. Its storage upload intent size fields were likewise 50,000,000 bytes.
- The frontend had a narrower 5 MiB limit for inline note images; that is an intentional feature-specific limit, not the general upload cap.

## Values that must agree

| Layer | Effective limit |
|---|---:|
| Application/file upload validation | 20,971,520 bytes |
| Multer request limit | 20,971,520 bytes |
| Provider adapter validation | 20,971,520 bytes |
| Frontend preflight for file uploads | 20,971,520 bytes |
| New `files.size_bytes` values | 20,971,520 bytes |
| New upload intent `expected_size_bytes` and `reserved_bytes` | 20,971,520 bytes |
| Supabase private bucket cap | 20,971,520 bytes after migration 009 |
| Inline note image feature | 5,242,880 bytes (intentional stricter limit) |
| Default per-user total quota | 20,971,520 bytes in migration 006 (separate aggregate quota, not a per-file check) |

R2 does not have an equivalent per-bucket cap configured here; both R2 adapter and API reject larger files before provider upload.

## Definition/enforcement inventory

| Location | Role/value |
|---|---|
| `database/schema.sql` | Existing canonical `files.size_bytes` check: 20 MiB |
| `supabase-schema.sql` | Historical exported constraints: 50,000,000 bytes for files and upload intents |
| `database/migrations/006_phase4_storage_lifecycle.sql` | New upload intent/reservation checks: 20 MiB |
| `database/migrations/007_phase4_storage_lifecycle_corrections.sql` | Reservation and finalization reject values over 20 MiB |
| `database/migrations/008_canonical_max_file_size_20mb.sql` | Forward migration aligning base SQL constraints |
| `database/migrations/009_grandfather_legacy_oversized_storage.sql` | Safe grandfathering, write enforcement, and Supabase bucket cap |
| `backend/src/config.ts` | Canonical 20 MiB config; rejects conflicting `MAX_FILE_BYTES` |
| `backend/.env.example` | Documents `MAX_FILE_BYTES=20971520` |
| `backend/src/services/files.ts` | Multer limit and upload request size check use config |
| `backend/src/storage/validation.ts` | Shared provider validation default: 20 MiB |
| `backend/src/storage/adapters/SupabaseStorageAdapter.ts` | Configured 20 MiB cap; applies on upload |
| `backend/src/storage/adapters/CloudflareR2StorageAdapter.ts` | Configured 20 MiB cap; applies on single and multipart metadata validation |
| `backend/src/services/storage.ts` | Passes the canonical config limit to both providers |
| `frontend/src/api.ts` | Rejects multipart files above 20 MiB before fetch |
| `frontend/src/NoteEditor.tsx` | Inline note images use a stricter 5 MiB feature-specific cap |
| `backend/src/middleware/errors.ts` | Displays configured limit on Multer size errors |
| `docs/resource-sharing.md` | Documents the general 20 MB safe-upload requirement |
| `backend/tests/storage.test.ts` | Provider boundary coverage |
| `backend/tests/integration.test.ts` | Existing request test rejects a file above 20 MiB |
| `frontend/src/api.test.ts` | Frontend exact-boundary coverage |

## Corrections

- `backend/src/config.ts` now takes the canonical value from the storage validation constant. A conflicting `MAX_FILE_BYTES` environment value fails startup validation.
- `backend/.env.example` documents the canonical byte value.
- `frontend/src/api.ts` performs a 20 MiB preflight for multipart `File` values.
- `database/migrations/008_canonical_max_file_size_20mb.sql` adds the forward-only size constraints.
- `database/migrations/009_grandfather_legacy_oversized_storage.sql` safely preserves existing oversized records, prevents increasing their sizes, enforces the limit for new uploads, and aligns the existing `studypath-files` Supabase bucket limit.
- Exact-boundary and one-byte-over tests were added for provider validation, frontend validation, and disposable PostgreSQL constraints.

## Existing data and export handling

No files, objects, or file-size metadata are deleted or resized. Migration 009 adds a grandfather marker to existing oversized rows and permits their sizes to stay unchanged or decrease; new records and increases above 20 MiB are rejected. The checks remain `NOT VALID` so existing rows are not rejected during migration.

`supabase-schema.sql` was intentionally not edited: it is a snapshot of the prior schema, not a regenerated dump. It still records the historical 50,000,000-byte constraints. The live project was not linked or inspected, and migrations 008/009 have **not** been applied remotely. Therefore the database correction is prepared but not yet active in any remote environment.

## Verification

- Backend storage suite: 28 passed.
- Frontend API boundary suite: 5 passed.
- Backend and frontend typechecks: passed.
- PostgreSQL boundary test: **NOT TESTED** in the final run because Docker/PostgreSQL was unavailable (`127.0.0.1:54322` refused the connection).
- The local database accepted migration 008 earlier, but migration 009 and its data-preservation behavior were not executed in this final verification.
- No remote migration or live storage configuration was changed.
