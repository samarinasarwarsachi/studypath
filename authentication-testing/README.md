# StudyPath Authentication Test Evidence

## Run the tests

From the repository root:

```powershell
npm run test:auth
```

This runs:

1. 7 isolated backend authentication tests.
2. 8 Chromium authentication browser tests.

## Reports and evidence

- Playwright HTML report: `authentication-testing/playwright-report/index.html`
- Playwright test artifacts: `authentication-testing/test-results/`
- Execution report: `authentication-testing/Authentication-Test-Execution-Report.md`

The browser tests run against the local Vite server. API responses are mocked where they must exercise the UI without using real Supabase accounts or real e-mail delivery.

## Important safety

- Do not point the integration suite at production or a database containing real users.
- The browser suite does not use real OTP e-mail delivery.
- The backend suite uses in-memory fake authentication services and does not connect to the configured remote database.
- No passwords, tokens, cookies, OTP values or secrets are stored in test evidence.
