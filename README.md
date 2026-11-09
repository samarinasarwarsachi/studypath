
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

4. In Authentication → Email Templates → Confirm signup, make the email display the verification code, for example:

   ```text
   Your StudyPath code: {{ .Token }}
   ```

   Configure the Reset password and Change email address templates similarly if the UI uses OTP codes. The UI expects a 6-digit code. Set the email OTP expiry to 600 seconds (10 minutes), if that matches the configured Auth flow.

5. In Authentication → Providers → Email, enable email confirmation. Review the Secure email change setting against the email-change flow implemented by the application.

6. In Authentication → Providers → Google:
   - Enable Google.
   - Add your Google OAuth client ID and secret.
   - In Google Cloud, add the Supabase callback URL shown on the provider page as an authorized redirect URI.
   - In Supabase URL Configuration, allow the frontend URL, such as `http://localhost:5173/`, and your production URL.

7. In Project Settings → API, copy:
   - Project URL
   - anon key
   - service-role key

8. In Connect → Session pooler, copy the PostgreSQL connection string if using the session pooler. Use the connection details appropriate for your network and deployment. URL-encode special characters in the database password (for example, `@` becomes `%40`).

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

If integration tests are configured to use a separate PostgreSQL database, set `TEST_DATABASE_URL` to a disposable test database:

```bash
TEST_DATABASE_URL=postgresql://user:pass@127.0.0.1:5432/studypath_test npm test
```

The integration tests may require:
- PostgreSQL.
- The StudyPath schema and seed data.
- An `auth.users` table.
- A separate disposable test database.

Never point destructive integration tests at production or a database containing important user data. Check the test setup and database requirements before running them.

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
