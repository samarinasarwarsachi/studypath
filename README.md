StudyPath
Student study, discussion & resource-sharing platform (CSE 3102 project, Team Batman_Never_Studies).
Project structure
StudyPath/
├── database/   schema.sql, seed files, and SQL migrations
├── backend/    Express API – PostgreSQL via pg, Supabase Auth, and private Storage
└── frontend/   React + Vite UI (calls /api, proxied to the backend in development)
1. Architecture
React (Vite :5173) ──/api──▶ Express (:4000) ──pg Pool──▶ Supabase PostgreSQL
                                  │
                                  ├── Supabase Auth (sign-up, email verification, login, reset, JWT)
                                  └── Supabase Storage (private bucket; short-lived signed URLs)
- Passwords are never stored by this app. Supabase Auth manages passwords. A database trigger creates the corresponding users and user_profiles rows when a user signs up.
- The browser does not access application tables directly. Database access goes through the API. Row Level Security (RLS) is enabled on application tables without browser-facing policies. The backend connects using its configured PostgreSQL role.
- Keep the Supabase service-role key and database password only in backend/.env. The frontend uses the public anon key for Google OAuth. Never expose the service-role key in frontend variables.
2. Supabase setup
1. Create a new, empty Supabase project. The initial database/schema.sql creates database types and tables; do not rerun it on a database where those objects already exist.
2. In the Supabase SQL Editor, run:
   - database/schema.sql
   - database/seed.sql
   - database/seed_research_fields.sql
   For an existing StudyPath database, use the applicable migrations rather than rerunning the full schema. In particular, run database/migrations/20261103_profile_auth.sql if that migration is needed by your database.
3. From the repository root, run the database migration command:
   npm run db:migrate
   The migration script applies SQL files in database/migrations/ and records applied migrations in schema_migrations. Review migration files before running them against an existing or production database.
4. In Authentication → Email Templates → Confirm signup, make the email display the verification code, for example:
   Your StudyPath code: {{ .Token }}
   Configure the Reset password and Change email address templates similarly if the UI uses OTP codes. The UI expects a 6-digit code. Set the email OTP expiry to 600 seconds (10 minutes), if that matches the configured Auth flow.
5. In Authentication → Providers → Email, enable email confirmation. Review the Secure email change setting against the email-change flow implemented by the application.
6. In Authentication → Providers → Google, enable Google and add the Google OAuth client ID and secret. In Google Cloud, add the Supabase callback URL shown on the provider page as an authorized redirect URI. In Supabase URL Configuration, allow the frontend URL, such as http://localhost:5173/, and your production URL.
7. In Project Settings → API, copy the Project URL, anon key, and service-role key.
8. In Connect → Session pooler, copy the PostgreSQL connection string if using the session pooler. Use the connection details appropriate for your network and deployment. URL-encode special characters in the database password (for example, @ becomes %40).
3. Environment variables and running locally
Create the backend environment file:
cd backend
cp .env.example .env
Fill in the values required by the backend, including:
- DATABASE_URL
- SUPABASE_URL
- SUPABASE_ANON_KEY
- SUPABASE_SERVICE_ROLE_KEY
- AI_API_KEY (optional, if the AI assistant is enabled)
Install dependencies and check the database:
npm install
npm run db:check
Build and start the API:
npm run build
npm start
The API runs on port 4000 by default.

For frontend development, open another terminal:
cd frontend
cp .env.example .env
Set:
- VITE_SUPABASE_URL
- VITE_SUPABASE_ANON_KEY
Then install and run:
npm install
npm run dev
The Vite development server runs on port 5173 and proxies /api requests to the backend. If the repository-root development script is configured, npm run dev from the root can start the backend and frontend together.
4. Creating an admin user
After registering an account, an authorized project administrator can promote it using SQL:
UPDATE users
SET role = 'admin'
WHERE email = 'you@example.com';
Run this only in the intended project database and replace the email with the correct account.
5. AI assistant configuration
The project can use an OpenAI-compatible API endpoint. Configure:
- AI_API_KEY
- AI_API_URL (if using a non-default endpoint)
- AI_MODEL
Without a valid key, the assistant may report that it is unavailable; other platform features should remain usable.
6. Tests
Backend unit tests:
cd backend
npm test
If integration tests are configured to use a separate PostgreSQL database, set TEST_DATABASE_URL to a disposable test database before running them:
TEST_DATABASE_URL=postgresql://user:pass@127.0.0.1:5432/studypath_test npm test
Never point destructive integration tests at production or a database containing important user data. Check the test setup and database requirements before running them. The test environment may need the schema, seed data, and an auth.users table.

Frontend tests, if configured:
cd frontend
npm test
7. API overview
All application API endpoints are under /api. Authenticated endpoints generally require:
Authorization: Bearer <token>
Area	Example endpoints
Authentication	POST /auth/register, /auth/verify, /auth/resend, /auth/login, /auth/refresh, /auth/forgot, /auth/reset; POST /auth/logout
Profile and settings	GET/PATCH /me, POST /me/avatar, POST /me/password, POST /me/email, /me/email/confirm
Courses	GET /courses, GET /courses/:id, GET/POST/DELETE /my-courses
Q&A	GET/POST /playlists/:id/questions, GET /questions/:id, POST /questions/:id/answers
AI assistant	POST /ai, DELETE /ai/conversation
Books and papers	GET/POST/DELETE /items, GET /items/search, POST /requests, PATCH /requests/:id
Messaging	GET /users/search, GET /inbox, GET/POST /messages/:userId
Toolkit	Notifications, notes, note uploads, collections, and to-do endpoints
Administration	Admin statistics, reports, users, audit, courses, and playlists
Health	GET /health, GET /health/db


For exact request bodies, permissions, and response formats, inspect the corresponding route files in backend/src/routes/.
8. Security and implementation notes
- Authentication: Supabase Auth manages credentials and issues tokens. The backend validates authenticated requests.
- Database access: use parameterized SQL queries. Never concatenate untrusted input into SQL.
- Storage: keep the bucket private. Use short-lived signed URLs rather than exposing permanent public file URLs.
- File uploads: enforce file type, size, and content validation on the server. Do not trust a filename or browser-provided MIME type alone.
- Authorization: verify resource ownership and conversation participation on the backend. Hiding a UI control is not authorization.
- Privacy: do not include unnecessary personal information in AI requests or application logs.
- Abuse prevention: apply rate limits to authentication, verification, messaging, resource requests, and AI endpoints.
- Secrets: never commit .env files, database passwords, service-role keys, or other credentials.
9. Development notes
- Review every new SQL migration before applying it.
- Keep database/schema.sql, seed files, migrations, and backend queries consistent.
- Use a disposable database for integration tests.
- Replace sample or search-based resource URLs with verified links before deployment.
- Do not commit backend/.env or frontend/.env.