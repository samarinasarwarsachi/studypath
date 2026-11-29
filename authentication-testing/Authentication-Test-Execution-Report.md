# StudyPath Authentication Test Execution Report

**Execution date:** 2026-11-27
**Command:** `npm run test:auth`
**Test environment:** Local Vite server plus isolated backend test process

## Summary

| Metric | Count |
|---|---:|
| Total tests executed | 15 |
| Passed | 15 |
| Failed | 0 |
| Blocked | 0 within the created isolated suite |
| Pass percentage | 100% |

## Backend test results

| Test ID | Test name | Type | Status | Expected | Actual |
|---|---|---|---|---|---|
| AUTH-VAL-001 | Password policy | Unit/API validation | PASS | Weak passwords are rejected | Weak passwords were rejected and valid password accepted |
| AUTH-VAL-002 | Email, username and OTP validation | Unit validation | PASS | Invalid values are rejected | Actual validators matched the tested rules |
| AUTH-REG-001 | Valid registration and duplicate email | Backend route | PASS | Valid 201; duplicate 409 | 201 and 409 observed with in-memory auth |
| AUTH-REG-002 | Missing and malformed registration fields | Backend negative | PASS | 400 for invalid fields | All cases returned 400 |
| AUTH-OTP-001 | Resend behavior | Backend route | PASS | Known/unknown resend responses remain public and consistent | Both returned 200 with the same body |
| AUTH-SESSION-001 | Refresh valid/invalid/missing values | Backend route | PASS | Valid 200; invalid 401; missing 400 | Observed |
| AUTH-PROTECT-001 | Missing and malformed bearer tokens | Backend security | PASS | Protected route returns 401 | Both missing and malformed tokens returned 401 |

## Browser test results

| Test ID | Test name | Status |
|---|---|---|
| AUTH-PAGE-001 | Direct protected URL shows guest auth state | PASS |
| AUTH-SIGNUP-001 | Mocked valid signup then mocked OTP verification | PASS |
| AUTH-SIGNUP-002 | Weak password and mismatched confirmation | PASS |
| AUTH-SIGNUP-003 | Duplicate-email API error is displayed | PASS |
| AUTH-LOGIN-001 | Mocked successful login, shell, and refresh | PASS |
| AUTH-LOGIN-002 | Mocked failed login does not establish a session | PASS |
| AUTH-LOGOUT-001 | Logout clears tokens and blocks direct protected navigation | PASS |
| AUTH-SESSION-001 | Expired/401 session response clears local session | PASS |

## OTP and database limitations

The following behaviors require a dedicated real test database or approved OTP test provider and were not claimed as passed by the mock suite:

- Real e-mail delivery.
- Retrieval of a real signup/recovery OTP.
- OTP expiry according to Supabase configuration.
- OTP lockout persistence in PostgreSQL.
- Logout global token invalidation in Supabase.
- Real refresh-token rotation and expiry behavior.
- Real expired access-token behavior.
- Cross-tab logout synchronization against Supabase.
- Google OAuth end-to-end login.

No real database was used because `TEST_DATABASE_URL` was not set and the configured `DATABASE_URL` points to a remote host. Local PostgreSQL was available, but a dedicated disposable test database was not created or applied during this run.

## Environment issues

- Playwright required Chromium and FFmpeg downloads.
- The local Vite server reported proxy connection messages for unmocked `/api/courses` and `/api/notifications` requests. These did not affect the 8 browser authentication results.
- The Playwright test setup uses API mocks and does not verify the real Supabase/provider implementation.

## Bugs found

No genuine StudyPath authentication bug was found by the isolated suite.

The initial failures were test implementation issues:

- A backend password test incorrectly treated a hyphen as an absent special character.
- A browser password assertion expected an error that the UI deliberately represents as a native validation tooltip and a password progress bar.
- Two browser locators were ambiguous because of the password visibility button or duplicate username text.
- The logout fixture re-added the fake token after every navigation.

All fixture/assertion issues were corrected; application authentication code was not modified.

## Evidence

- Backend test output: terminal execution from `npm run test:auth`.
- Browser HTML report: [Playwright report](./playwright-report/index.html).
- Browser artifacts: [test-results](./test-results/).
