
# StudyPath

**Personalized Learning Path, Student Discussion & Educational Resource Sharing Platform**

CSE 3102 – Software Engineering project, Department of CSE, University of Dhaka.
Team: Batman_Never_Studies.

## Project Structure

```text
StudyPath/
├── database/   Schema, seed files and SQL migrations
├── backend/    Express API – PostgreSQL via pg, Supabase Auth and private Storage
└── frontend/   React + Vite UI (calls /api, proxied to the backend in development)
```

## 1. Architecture

```text
React (Vite :5173) ──/api──▶ Express (:4000) ──pg Pool──▶ Supabase PostgreSQL
                                  │
                                  ├── Supabase Auth (sign-up, email verification,
                                  │                  login, reset and JWT)
                                  └── Supabase Storage (private bucket;
                                                       short-lived signed URLs)
```

- **Passwords are never stored by this app.** Supabase Auth manages passwords. A database trigger creates the corresponding `users` and `user_profiles` rows when a user signs up.
- **The browser does not access application tables directly.** Database access goes through the API. Row Level Security (RLS) is enabled on application tables without browser-facing policies. The backend connects using its configured PostgreSQL role.
- Keep the Supabase service-role key and database password only in `backend/.env`. The frontend uses the public anon key for Google OAuth. Never expose the service-role key in frontend variables.
- Use parameterized SQL queries. Never concatenate untrusted input into SQL.

## 2. Supabase Setup

1. Create a new, empty Supabase project. The initial `database/schema.sql` creates database types and tables; do not rerun it on a database where those objects already exist.

2. In the Supabase SQL Editor, run:
   - `database/schema.sql`
   - `database/seed.sql`
   - `database/seed_research_fields.sql`

   For an existing StudyPath database, use the applicable migrations rather than rerunning the full schema.

3. From the repository root, run the database migration command:

   ```bash
   npm run db:migrate
   ```

   The migration script applies SQL files in `database/migrations/` and records applied migrations in `schema_migrations`. Review migration files before running them against an existing or production database.

4. Keep the existing Supabase Auth email templates and Brevo SMTP setup; they are Dashboard-managed and are not changed by repository code. The intended template variables are `{{ .Token }}` for Confirm Signup and `{{ .ConfirmationURL }}` for Reset Password. The branded source is in `backend/src/services/auth-email-templates.ts`; consult it only if a template needs correction. Do not add a two-minute expiry claim unless Email OTP Expiration is confirmed as 120 seconds in the Dashboard.

   In Supabase URL Configuration, allow the exact recovery redirect `STUDYPATH_APP_URL/?flow=recovery`. For local development this is `http://localhost:5173/?flow=recovery`. Keep the normal app origin allow-listed for Google OAuth. Disable Brevo click tracking for authentication emails if it rewrites Supabase recovery links; this project cannot inspect that Dashboard setting.

   Keep Supabase Auth email delivery on the existing Brevo SMTP configuration in the Supabase Dashboard. Use the SMTP credentials/settings supplied by Brevo there; do not move Auth delivery to an email hook or put SMTP credentials in the StudyPath backend or frontend environment. `BREVO_API_KEY` is a separate credential, used only by the backend Transactional Email API for existing-account security notices.

5. In the backend deployment secret store, set `BREVO_API_KEY`, `STUDYPATH_EMAIL_FROM`, and `STUDYPATH_APP_URL`; `STUDYPATH_EMAIL_FROM_NAME` is optional and defaults to `StudyPath Team` (see `backend/.env.example`). Use `NODE_ENV=production`; restrict the API key to transactional email and verify the sender address in Brevo. Existing-account notifications are sent through the backend API; signup and password recovery continue through Supabase Auth over SMTP. The signup API response stays generic if notification delivery fails.

6. In Supabase Auth settings, verify Email is enabled, email confirmation is on, Secure email change and Secure password change are enabled, and the password minimum and complexity policy match the application (8+ characters, uppercase, lowercase, number, and special character). The app's normal password-change flow asks for the current password. Set Email OTP length to 6 to match the UI. Local development defaults to a 120-second countdown to preserve the previous two-minute behavior; set `SUPABASE_OTP_EXPIRY_SECONDS` to the exact Email OTP Expiration value shown in the Dashboard if it differs. Production startup requires this value explicitly so the UI countdown does not guess; Supabase remains authoritative and rejects expired codes independently. These Dashboard settings have not been verified or changed by this code.

   Signup verification starts a separate 60-second resend cooldown after the initial signup request; the backend also persists and enforces that cooldown, including after a page refresh. The OTP expiry countdown uses the configured mirror above and is independent of the resend cooldown. The pending email and timer deadlines are stored only in `sessionStorage`; OTPs and passwords are never persisted.

   Password recovery uses a separate, short-lived `sessionStorage` marker tied to the active Supabase session. A `flow=recovery` URL by itself does not activate recovery mode. Callback URL parameters and the marker are cleared after recovery ends or logout.

7. In Authentication → Providers → Google:
   - Enable Google.
   - Add your Google OAuth client ID and secret.
   - In Google Cloud, add the Supabase callback URL shown on the provider page as an authorized redirect URI.
   - In Supabase URL Configuration, allow the frontend URL, such as `http://localhost:5173/`, and your production URL.

7. In Project Settings → API, copy:
   - Project URL
   - anon key
   - service-role key

8. In Connect → Session pooler, copy the PostgreSQL connection string if using the session pooler. Use the connection details appropriate for your network and deployment. URL-encode special characters in the database password (for example, `@` becomes `%40`).

For Supabase's 15-client session pooler, keep `DB_POOL_MAX` conservative (default
`3`) and ensure `DB_POOL_MAX × API instances`, plus any migration/admin connections,
stays below the pooler's client limit. In a multi-instance deployment, enable
`ENABLE_JOBS=1` on exactly one API instance and set it to `0` on the others; each
instance otherwise starts its own background workers.

The repository includes Supabase's public database CA certificate at `backend/certs/prod-ca-2021.crt`. Teammates do not need to download the certificate separately: the backend loads it automatically when `DATABASE_SSL_CA` is blank. To use a different CA, set `DATABASE_SSL_CA` to a certificate file path or inline PEM content. TLS certificate verification remains enabled.

## 3. Environment Variables and Running Locally

### Backend

Create the backend environment file:

```bash
cd backend
cp .env.example .env
```

Fill in the values required by the backend, including:

```env
DATABASE_URL=
SUPABASE_URL=
SUPABASE_ANON_KEY=
SUPABASE_SERVICE_ROLE_KEY=
AI_API_KEY=
```

Install dependencies and check the database:

```bash
npm install
npm run db:check
```

Build and start the API:

```bash
npm run build
npm start
```

The API runs on port 4000 by default.

### Frontend

Open another terminal:

```bash
cd frontend
cp .env.example .env
```

Set:

```env
VITE_SUPABASE_URL=
VITE_SUPABASE_ANON_KEY=
```

Then install and run:

```bash
npm install
npm run dev
```

The Vite development server runs on port 5173 and proxies `/api` requests to the backend. If the repository-root development script is configured, `npm run dev` from the root can start the backend and frontend together.

### Production release prerequisites

These settings require owner verification; local tests do not establish that
external production services are configured correctly:

- Apply the reviewed schema, seeds, and ordered migrations to a staging database
  first. Production PostgreSQL must use verified TLS (`DATABASE_SSL=true`).
- Configure Supabase Auth email/OTP policy, recovery and OAuth redirect
  allowlists, Google OAuth credentials, and Brevo SMTP/API settings in their
  respective dashboards and secret stores. Set
  `SUPABASE_OTP_EXPIRY_SECONDS` to the actual Auth dashboard value.
- Configure the private production B2 bucket, least-privilege backend key,
  Cloudflare Worker HTTPS origin, matching HMAC secret, separate read-only
  Worker key, exact browser-origin allowlists, and B2 CORS. The base Worker
  bindings are placeholders; never deploy the `storage-test` environment.
- Keep `ENABLE_JOBS=1` on exactly one API instance for storage cleanup, deletion,
  quota reconciliation, and the remaining lifecycle workers. Set it to `0` on
  other replicas. New uploads use server-side MIME and
  magic-byte validation plus size/checksum verification, then become available
  immediately. Legacy quarantined records remain unavailable and are never
  exposed or deleted by the new validation flow.
- Set server-side AI provider credentials and verified token prices/cost caps;
  configure the frontend's public Supabase URL/key and route `/api` to the
  production backend. Keep service-role, B2, Worker-signing, email, and
  encryption secrets out of frontend variables and source control.

## 4. Creating an Admin User

After registering an account, an authorized project administrator can promote it using SQL:

```sql
UPDATE users
SET role = 'admin'
WHERE email = 'you@example.com';
```

Run this only in the intended project database and replace the email with the correct account.

## 5. AI Assistant Configuration

The project can use an OpenAI-compatible API endpoint.

Configure:

```env
AI_API_KEY=
AI_API_URL=
AI_MODEL=
```

The default provider configuration may use Google Gemini through its OpenAI-compatible endpoint. Create a key at:

https://aistudio.google.com/apikey

Put it in `backend/.env` as `AI_API_KEY`. The URL and model can be configured in `.env.example`.

Run the AI key check from the backend directory:

```bash
npm run ai:check
```

The API key is read only by the backend and is never sent to the browser.

The AI assistant includes:
- Conversation history and context management.
- AI response generation.
- Daily AI usage limits.
- AI preferences and conversation summaries.
- Retry handling for temporary provider errors.
- Protection against unauthorized access to conversations.

Without a valid key, the assistant may report that it is unavailable; other platform features should remain usable.

## 6. Tests

### Backend Unit Tests

```bash
cd backend
npm test
```

Unit tests do not require a database unless a particular test is configured otherwise.

### Backend Integration Tests

Database tests require a loopback PostgreSQL URL whose database name contains
`test` or `disposable`, plus an explicit confirmation matching that database
name. They refuse remote hosts and query-string overrides before connecting;
the destructive suite reset also verifies the connected database identity.

```powershell
$env:TEST_DATABASE_URL = 'postgresql://postgres@127.0.0.1:15440/studypath_release_test'
$env:STUDYPATH_TEST_DB_CONFIRM = 'studypath_release_test'
npm test
Remove-Item Env:TEST_DATABASE_URL
Remove-Item Env:STUDYPATH_TEST_DB_CONFIRM
```

The integration tests may require:
- PostgreSQL.
- The StudyPath schema and seed data.
- An `auth.users` table.
- A separate disposable test database.

Never use an existing development database, production, or a database containing
important user data. The test suite resets its confirmed disposable database;
create a fresh one specifically for the test run and use the exact database name
for `STUDYPATH_TEST_DB_CONFIRM`.

### Frontend Tests

If configured:

```bash
cd frontend
npm test
```

## 7. API Overview

All application API endpoints are under `/api`.

Authenticated endpoints generally require:

```http
Authorization: Bearer <token>
```

| Area | Example endpoints |
|---|---|
| Authentication | `POST /auth/register`, `/auth/verify`, `/auth/resend`, `/auth/login`, `/auth/refresh`, `/auth/forgot`, `/auth/reset`; `POST /auth/logout` |
| Profile and settings | `GET/PATCH /me`, `POST /me/avatar`, `/me/password`, `/me/email`, `/me/email/confirm` |
| Courses | `GET /courses`, `GET /courses/:id`, `GET/POST/DELETE /my-courses` |
| Q&A | `GET/POST /playlists/:id/questions`, `GET /questions/:id`, `POST /questions/:id/answers` |
| AI assistant | `POST /ai`, `DELETE /ai/conversation` |
| Books and papers | `GET/POST/DELETE /items`, `GET /items/search`, `POST /requests`, `PATCH /requests/:id` |
| Messaging | `GET /users/search`, `GET /inbox`, `GET/POST /messages/:userId` |
| Toolkit | Notifications, notes, note uploads, collections and to-do endpoints |
| Administration | Admin statistics, reports, users, audit, courses and playlists |
| Health | `GET /health`, `GET /health/db` |

For exact request bodies, permissions and response formats, inspect the corresponding route files in `backend/src/routes/`.

## 8. Security and Implementation Notes

- **Authentication:** Supabase Auth manages credentials and issues tokens. The backend validates authenticated requests.
- **Database access:** Use parameterized SQL queries. Never concatenate untrusted input into SQL.
- **Storage:** Keep the bucket private. Use short-lived signed URLs rather than exposing permanent public file URLs.
- **File uploads:** Enforce file type, size and content validation on the server. Do not trust a filename or browser-provided MIME type alone.
- **Authorization:** Verify resource ownership and conversation participation on the backend. Hiding a UI control is not authorization.
- **Privacy:** Do not include unnecessary personal information in AI requests or application logs.
- **Abuse prevention:** Apply rate limits to authentication, verification, messaging, resource requests and AI endpoints.
- **Secrets:** Never commit `.env` files, database passwords, service-role keys or other credentials.

## 9. Development Notes

- Review every new SQL migration before applying it.
- Keep `database/schema.sql`, seed files, migrations and backend queries consistent.
- Use a disposable database for integration tests.
- Replace sample or search-based resource URLs with verified links before deployment.
- Do not commit `backend/.env` or `frontend/.env`.
- Background jobs run inside the API process. Review the job configuration before deploying multiple instances.
- Check `.env.example` files for the latest required configuration options.
