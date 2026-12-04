# StudyPath Cloudflare private-file delivery Worker

This Worker is an authorized delivery proxy for a private Backblaze B2 bucket.
It is not Cloudflare R2 and does not replace the B2 provider.

## Configuration

The base `[vars]` are deliberately non-deployable placeholders. Do not replace
them with production values for local testing. The `[env.storage-test.vars]`
environment points only to the disposable `studypath-storage-test` bucket and a
local backend; use it only with `wrangler dev --env storage-test --local`.

| Worker binding | Type | Purpose |
| --- | --- | --- |
| `B2_REGION` | Variable | Backblaze S3-compatible signing region |
| `B2_S3_ENDPOINT` | Variable | HTTPS S3 endpoint for the configured B2 region |
| `B2_BUCKET` | Variable | Private bucket used for object reads |
| `STUDYPATH_API_URL` | Variable | Express API origin used for live authorization checks |
| `STUDYPATH_ALLOWED_ORIGINS` | Variable | Comma-separated exact browser-origin allowlist |
| `CLOUDFLARE_FILE_SIGNING_SECRET` | Secret | HMAC secret; must match the backend value |
| `B2_APPLICATION_KEY_ID` | Secret | B2 read-only application-key ID |
| `B2_APPLICATION_KEY` | Secret | B2 read-only application-key secret |

Worker browser origins use the dedicated public binding
`STUDYPATH_ALLOWED_ORIGINS`, not backend `CORS_ORIGINS`. It is a
comma-separated exact-origin allowlist such as:

- Local: `http://localhost:5173`
- Production: `https://app.example.com`
- Multiple origins: `https://app.example.com,https://preview.example.com`

Do not use wildcards, paths, or trailing slashes. The binding is public
configuration and must contain only origins, never secrets.

## Local test environment

1. Copy `.dev.vars.storage-test.example` to `.dev.vars.storage-test` and fill it
   only with test credentials. `.dev.vars.storage-test` is ignored by Git.
2. The B2 key must be restricted to the private `studypath-storage-test` bucket
   and must not be a key for `studypath-resources`. Application object keys start
   with an owner UUID; if the disposable fixture uses a fixed owner, restrict the
   Worker key further to that owner's UUID prefix. The standalone live-storage
   verification key can instead be restricted to
   `studypath-storage-verification/`.
3. Start the backend locally against the disposable PostgreSQL database and its
   matching test signing secret.
4. Start the Worker locally:

```sh
cd cloudflare-worker
npx wrangler dev --env storage-test --local
```

This local Worker makes real requests to the configured disposable B2 bucket;
the Worker/backend integration test in the backend suite instead mocks only
B2 HTTP and uses the real local Express authorization route and PostgreSQL.
Do not run this local B2 flow without explicit test-bucket credentials and
confirmation.

## Deployment

1. Configure the base `[vars]` with the intended environment values only as part
   of a reviewed staging/production release. The API URL must reach the
   StudyPath backend over HTTPS. Set `STUDYPATH_ALLOWED_ORIGINS` to the exact
   comma-separated frontend origins described above; do not use wildcards,
   paths, or trailing slashes.
2. Create a Worker custom domain such as `files.example.com` in Cloudflare's
   Workers & Pages settings. Cloudflare provisions the associated DNS record for
   a custom domain; do not point the hostname directly at B2.
3. Store the secrets without putting them in `wrangler.toml` or source control:

```sh
cd cloudflare-worker
npx wrangler secret put CLOUDFLARE_FILE_SIGNING_SECRET
npx wrangler secret put B2_APPLICATION_KEY_ID
npx wrangler secret put B2_APPLICATION_KEY
npx wrangler deploy
```

4. Configure the StudyPath backend with:
   - `CLOUDFLARE_FILE_DOMAIN=https://files.example.com`
   - The exact same `CLOUDFLARE_FILE_SIGNING_SECRET` value used by the Worker.
   - The B2 credentials, bucket, region, and S3 endpoint used for uploads.
5. Give the Worker B2 key read-only access to this single private bucket. Keep
   the backend's B2 key separate and restrict it to that bucket with the
   read/write/delete/list capabilities required by upload and cleanup.
   The Worker must not receive write, delete, or list capabilities. Do not enable
   public bucket access or publish the B2 origin URL.
6. Configure B2 CORS with the exact StudyPath frontend origins, `PUT`/`GET`/`HEAD`
   methods, and `ETag` in `ExposeHeaders`. Verify the preflight and ETag from the
   browser origin before enabling multipart uploads.
7. Deploy first to a non-production Worker/domain and verify owner delivery,
   authorized sharing, revocation, expired tokens, Range responses, and
   `Cache-Control: private, no-store`. Only mark it live after real requests pass.

The backend issues short-lived HMAC-signed URLs. The Worker verifies the token,
uses the read-only B2 credentials to fetch the exact signed object key, forwards
range requests, rechecks current StudyPath permissions, and sets
`Cache-Control: private, no-store`. This repository does not prove that the Worker,
DNS, bindings, bucket policy, or secret values are live and correct.

## Backend storage variables

Set these in the backend secret environment (see `backend/.env.example`):

| Variable | Purpose |
| --- | --- |
| `STORAGE_PROVIDER` | Selects `b2` for Backblaze B2 storage |
| `B2_BUCKET` | Private B2 bucket for uploads and stored objects |
| `B2_REGION` | B2 region used for S3 request signing |
| `B2_ENDPOINT` | Backend HTTPS S3 endpoint, for example the regional B2 endpoint |
| `B2_APPLICATION_KEY_ID` | Bucket-restricted backend application-key ID |
| `B2_APPLICATION_KEY` | Bucket-restricted backend application-key secret |
| `CLOUDFLARE_FILE_DOMAIN` | Worker delivery origin, for example `https://files.example.com` |
| `CLOUDFLARE_FILE_SIGNING_SECRET` | HMAC secret shared with the Worker |
| `MAX_FILE_BYTES` | Must remain the canonical 500 MiB application ceiling |

The backend key must be bucket-restricted and supports the backend's B2 object
operations (read, write, delete, and list). The Worker key is a separate
bucket-restricted read-only key. A browser receives only short-lived, per-part
presigned URLs, never either application key.

## B2 CORS for direct browser multipart uploads

Configure the private B2 bucket CORS rules to allow the StudyPath frontend origin
and the required methods and headers:

- Origins: the exact frontend HTTPS origin and local Vite origin only for development.
- Allowed methods: `PUT`, `GET`, `HEAD`, `DELETE`
- Allowed headers: `*`
- Expose: `ETag`
- Cache age: at least 300 seconds

Do not enable public bucket access. The presigned part URLs remain short-lived and
the browser never receives the B2 application key.
