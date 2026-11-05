# StudyPath

Student study, discussion & resource-sharing platform (CSE 3102 project, Team Batman_Never_Studies).

```
StudyPath/
├─ database/   schema.sql (31 tables, Supabase Auth based) + seed.sql (courses, topics, research fields)
├─ backend/    Express API  – PostgreSQL via `pg`, Supabase Auth + private Storage, 4 unit + 21 integration tests
└─ frontend/   React + Vite UI (calls /api, proxied to the backend in dev)
```

## 1. How the pieces connect

```
 React (Vite :5173) ──/api──▶ Express (:4000) ──pg Pool (postgres role, bypasses RLS)──▶ Supabase PostgreSQL
                                   │
                                   ├── Supabase Auth  (sign-up, e-mail code, login, reset, JWT)   [service-role key, server only]
                                   └── Supabase Storage (PRIVATE bucket; users get short-lived signed URLs)
```

* **Passwords are never stored by this app.** Supabase Auth owns them; a database trigger creates the matching
  `users` + `user_profiles` rows when someone signs up.
* **The database is only reachable through the API.** RLS is enabled on every table with no policies, so the browser
  (anon key) cannot read anything directly. The API connects with the `postgres` role, which bypasses RLS.
* Keep the Supabase service-role key and DB password **only** in `backend/.env`. The frontend uses the public anon key
  for Google OAuth; never put the service-role key in frontend variables.

## 2. One-time Supabase setup (10 minutes)

1. **Create a new, empty Supabase project.** (`schema.sql` creates types/tables and cannot be re-run on a project that already has them.)
2. **SQL Editor →** run `database/schema.sql`, then `database/seed.sql` (seed is safe to re-run).
   For an existing StudyPath database, run `database/migrations/20261103_profile_auth.sql` instead of rerunning the schema.
3. **Authentication → Email Templates → "Confirm signup"**: make the body show the code, e.g. `Your StudyPath code: {{ .Token }}`
   (do the same for "Reset password" and "Change email address"). The UI asks for the 6-digit code, not a link.
   Set the email OTP expiry to **600 seconds (10 minutes)** in Supabase Auth settings.
4. **Authentication → Providers → Email:** keep *Confirm email* **on**. Turn **Secure email change off**
   (otherwise Supabase wants a code from both the old *and* the new address).
5. **Authentication → Providers → Google:** enable Google and add your Google OAuth client ID and secret. In Google Cloud,
   add the Supabase callback URL shown on this provider page as an authorized redirect URI. In Supabase URL
   Configuration, allow your frontend URL (for local development, `http://localhost:5173/`; add your production URL too).
6. **Project Settings → API:** copy the Project URL, the `anon` key and the `service_role` key.
7. **Connect → Session pooler:** copy the connection string (user `postgres.<ref>`, port 5432). Use the *pooler*, not
   "Direct connection": the direct host is IPv6-only and fails on many home/campus networks. Special characters in the
   password must be URL-encoded (`@` → `%40`).

## 3. Run it

```bash
cd backend
cp .env.example .env        # fill DATABASE_URL, SUPABASE_URL, SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY, AI_API_KEY
npm install
npm run db:check            # ✓ / ✗ checklist: DB reachable, schema installed, RLS bypass, Auth + Storage reachable
npm run build               # compile the TypeScript API into backend/dist
npm start                   # API on :4000 – fails fast with a clear message if anything is wrong

cd ../frontend
cp .env.example .env      # fill VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY for Google sign-in
npm install && npm run dev  # UI on :5173
```

Make yourself an admin (after you have signed up once):

```sql
update users set role = 'admin' where email = 'you@example.com';
```

Free AI assistant: create a key at <https://console.groq.com> and put it in `AI_API_KEY`
(any OpenAI-compatible endpoint works through `AI_API_URL` / `AI_MODEL`). The assistant degrades gracefully: without a key
it answers "Assistant unavailable" and nothing else is affected.

## 4. Tests

```bash
cd backend
npm test                                                   # unit tests (no database needed)
TEST_DATABASE_URL=postgresql://user:pass@127.0.0.1:5432/studypath_test npm test   # + 17 integration tests
```

The integration tests run the **real Express app against a real PostgreSQL loaded with `database/schema.sql` + `seed.sql`**
(a throw-away database that has an `auth.users` table – a plain local Postgres works; **never point it at production**,
it wipes users). Supabase Auth/Storage are replaced by in-memory fakes, and the production sign-up trigger still runs.
They cover the full journey of the proposal's demo scenario: register → code → login → course → Q&A → AI → book request →
accept → send → save → rate → rank → notes → to-do, plus blocking, moderation, suspension, ranking and permission checks.

## 5. API map (all under `/api`, JSON, `Authorization: Bearer <token>` except the public auth routes)

| Area | Endpoints |
|---|---|
| Auth (public) | `POST /auth/register` `/auth/verify` `/auth/resend` `/auth/login` `/auth/refresh` `/auth/forgot` `/auth/reset` · `POST /auth/logout` (signed in) |
| Profile & settings | `GET/PATCH /me` · `POST /me/avatar` · `POST /me/password` (current password required) · `POST /me/email` + `/me/email/confirm` · `GET/POST/DELETE /blocks` · `GET /connections` |
| Courses | `GET /courses[?q&all]` · `GET /courses/:id` · `GET/POST/DELETE /my-courses[/:id]` · `GET /search?q` |
| Q&A | `GET/POST /playlists/:id/questions` · `GET /questions/:id` · `POST /questions/:id/answers` · `PATCH/DELETE /questions/:id` `/answers/:id` · `POST /reports` |
| AI assistant | `POST /ai` · `DELETE /ai/conversation` |
| Books & papers | `GET/POST/DELETE /items` · `GET /items/search` · `POST /requests` · `GET /requests?dir=to\|from` · `PATCH /requests/:id` (accept/reject/cancel) · `POST /requests/:id/send` `/save` `/rate` |
| Messaging | `GET /users/search` · `GET /inbox` · `GET/POST /messages/:userId` |
| Toolkit | `GET /notifications` `POST /notifications/read` · `GET/POST/PUT/DELETE /notes` `POST /notes/upload` `GET /notes/collections` · `GET/POST/PATCH/DELETE /todos` `POST /todos/schedule` |
| Admin | `GET /admin/stats` `/admin/reports` `/admin/users` `/admin/audit` · `POST /admin/reports/:id` · `PATCH /admin/users/:id` · `POST/PATCH/DELETE /admin/courses…` `/admin/playlists/:id` |
| Health | `GET /health` · `GET /health/db` |

## 6. What the backend does for correctness & security

* **Atomic workflows**: request → accept → send → save → rate runs in transactions with row locks; the accept/reject/cancel race is
  decided by a single conditional `UPDATE`; one open request per (requester, owner, item) is enforced by a partial unique index.
* **Ranking** (+10 / −10, +5 within 1 h, +2 within 24 h) is a pure, unit-tested function; a DB trigger keeps points and tier
  (Bronze/Silver/Golden from `membership_tiers`) in sync with the `membership_events` ledger.
* **Files**: content-sniffed (magic bytes must match the extension), ≤ 20 MB, random storage keys, private bucket, signed URLs only,
  rolled back from storage if the database step fails, orphans cleaned by a background job.
* **Privacy**: only conversation participants can read a chat; blocked users can't message, request or appear in search;
  AI calls carry no name/e-mail/username; the e-mail-exists answer at sign-up is deliberately neutral.
* **Abuse limits**: per-IP / per-account rate limits on login, verification, resend, posting, requests, messages and AI;
  per-user daily AI quota (a failed AI call refunds the quota); helmet headers; CORS allow-list; parameterised SQL only;
  `LIKE` wildcards escaped; PG error codes mapped to safe messages (no SQL leaks).
* **Suspensions and role changes** apply immediately on the instance that made them (auth cache cleared), within 15 s elsewhere.

## 7. Things worth knowing

* **Usernames**: the sign-up trigger appends a suffix (`name_ab12cd34`) so it can never collide; the API renames the new account to
  the username the student typed right after sign-up. (Cleaner long-term: change the trigger to use the raw username when free.)
* **Profile and auth UI**: sign-up collects a full name and email, then verifies a 6-digit code; Google OAuth remains available through Supabase.
  Profile pictures use the existing private file bucket and signed URLs. Verification requests allow at most five unsuccessful attempts per
  IP/email in 15 minutes; resend requests are limited to three per hour. Change the OTP expiry in Supabase as described above.
* **Deleting an admin** who has audit entries or sanctions fails by design (`ON DELETE RESTRICT` keeps history). Demote the
  account (`role = 'student'`) instead of deleting it.
* Files are buffered in memory (≤ 20 MB) before upload; fine for a class project, use streaming uploads if you expect heavy traffic.
* Background jobs (to-do "resets within 1 h" reminder, orphan-file cleanup) run inside the API process; disable with `ENABLE_JOBS=0`.
* Seed playlist URLs are YouTube search links – replace them with real playlist URLs through the admin endpoints.
* Do not commit `backend/.env`.
