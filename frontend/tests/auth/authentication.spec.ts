import { test, expect, type Page } from '@playwright/test';

const fakeJwt = 'header.eyJzdWIiOiIxMTExMTExMS0xMTExLTExMTEtMTExMS0xMTExMTExMTExMTEiLCJleHAiOjIwMDAwMDAwMDB9.signature';

// Requests without their own mock must not reach a backend that happens to be running: it would
// refuse the fake login and sign the page out. Mocks added later in a test are used before this one.
test.beforeEach(({ page }) => page.route('**/api/**', route => route.fulfill({
  status: 503,
  contentType: 'application/json',
  body: '{"error":"Not mocked in this test"}',
})));

async function mockAuthenticatedShell(page: Page) {
  await page.route('**/api/me', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      id: '11111111-1111-1111-1111-111111111111',
      username: 'auth_test',
      full_name: 'Auth Test',
      email: 'auth-test@example.com',
      role: 'student',
      theme: 'ocean',
      avatar_url: null,
      points: 0,
      tier: 'Bronze',
    }),
  }));
  await page.route('**/api/notifications', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: '[]',
  }));
  await page.route('**/api/auth/logout', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: '{"ok":true}',
  }));
  await page.route('**/api/search**', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: '{"courses":[],"notes":[],"questions":[]}',
  }));
}

test('AUTH-PAGE-001 guest landing is shown for direct protected URL', async ({ page }) => {
  await page.goto('/profile');
  await expect(page.getByRole('button', { name: 'Sign In', exact: true }).first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'StudyPath' })).toBeVisible();
  await expect(page.locator('text=Your profile')).not.toBeVisible();
});

test('AUTH-SIGNUP-001 valid signup moves to mocked OTP verification', async ({ page }) => {
  await page.route('**/api/auth/register', route => route.fulfill({
    status: 201,
    contentType: 'application/json',
    body: JSON.stringify({ ok: true, message: 'A verification code has been e-mailed.' }),
  }));
  await page.route('**/api/auth/verification-status', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ resend_seconds: 0, lock_seconds: 0 }),
  }));
  await page.route('**/api/auth/verify', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: '{"ok":true}',
  }));

  await page.goto('/');
  await page.getByRole('button', { name: 'Sign Up' }).first().click();
  await page.getByLabel('Full name').fill('Auth Test Student');
  await page.getByLabel('E-mail').fill('auth-test@example.com');
  await page.getByLabel('Create password').fill('Valid123!');
  await page.getByLabel('Confirm password').fill('Valid123!');
  await page.getByRole('button', { name: 'Sign Up' }).last().click();

  await expect(page.getByText('Check your email')).toBeVisible();
  for (const [index, digit] of [...'123456'].entries()) {
    await page.getByLabel(`Digit ${index + 1} of 6`).fill(digit);
  }
  await page.getByRole('button', { name: 'Verify email' }).click();
  await expect(page.getByText('Verified! Please sign in.')).toBeVisible();
});

test('AUTH-SIGNUP-002 UI rejects password mismatch and weak password', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Sign Up' }).first().click();
  await page.getByLabel('Full name').fill('Auth Test Student');
  await page.getByLabel('E-mail').fill('auth-test@example.com');
  await page.getByLabel('Create password').fill('weak');
  await page.getByLabel('Confirm password').fill('different');
  await page.getByRole('button', { name: 'Sign Up' }).last().click();
  await expect(page.getByRole('progressbar', { name: /Password requirements/ })).toHaveAttribute(
    'aria-valuenow',
    '1',
  );

  await page.getByLabel('Create password').fill('Valid123!');
  await page.getByLabel('Confirm password').fill('Different123!');
  await page.getByRole('button', { name: 'Sign Up' }).last().click();
  await expect(page.getByText('Passwords must match')).toBeVisible();
});

test('AUTH-SIGNUP-003 duplicate email shows actual API error', async ({ page }) => {
  await page.route('**/api/auth/register', route => route.fulfill({
    status: 409,
    contentType: 'application/json',
    body: JSON.stringify({ error: 'This e-mail is already registered. Please sign in or use a different e-mail.' }),
  }));

  await page.goto('/');
  await page.getByRole('button', { name: 'Sign Up' }).first().click();
  await page.getByLabel('Full name').fill('Existing Student');
  await page.getByLabel('E-mail').fill('used@example.com');
  await page.getByLabel('Create password').fill('Valid123!');
  await page.getByLabel('Confirm password').fill('Valid123!');
  await page.getByRole('button', { name: 'Sign Up' }).last().click();
  await expect(page.getByText(/already registered/i)).toBeVisible();
});

test('AUTH-LOGIN-001 successful login establishes local session and refresh restores shell', async ({ page }) => {
  await mockAuthenticatedShell(page);
  await page.route('**/api/auth/login', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ token: fakeJwt, refresh_token: 'mock-refresh-token', expires_at: 2000000000 }),
  }));

  await page.goto('/');
  await page.getByRole('button', { name: 'Sign In' }).first().click();
  await page.getByLabel('E-mail').fill('auth-test@example.com');
  await page.getByRole('textbox', { name: 'Password', exact: true }).fill('Valid123!');
  await page.getByRole('button', { name: 'Sign In' }).last().click();
  await expect(page.getByRole('heading', { name: /Welcome Auth Test/i })).toBeVisible();
  await page.reload();
  await expect(page.getByRole('heading', { name: /Welcome Auth Test/i })).toBeVisible();
});

test('AUTH-SESSION-002 profile load recovers when the browser reconnects', async ({ page }) => {
  let profileAvailable = false;
  await page.route('**/api/me', route => {
    if (!profileAvailable) return route.abort('failed');
    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        id: '11111111-1111-1111-1111-111111111111',
        username: 'auth_test',
        full_name: 'Auth Test',
        email: 'auth-test@example.com',
        role: 'student',
        theme: 'ocean',
        avatar_url: null,
        points: 0,
        tier: 'Bronze',
      }),
    });
  });
  await page.addInitScript(token => {
    localStorage.setItem('token', token);
    localStorage.setItem('refresh', 'mock-refresh-token');
  }, fakeJwt);

  await page.goto('/');
  await expect(page.getByText(/Could not connect to StudyPath/i)).toBeVisible();

  profileAvailable = true;
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(page.getByRole('heading', { name: /Welcome Auth Test/i })).toBeVisible();
});

test('AUTH-LOGIN-002 failed login shows incorrect credentials without storing a session', async ({ page }) => {
  await page.route('**/api/auth/login', route => route.fulfill({
    status: 401,
    contentType: 'application/json',
    body: JSON.stringify({ error: 'Invalid credentials' }),
  }));
  await page.goto('/');
  await page.getByRole('button', { name: 'Sign In' }).first().click();
  await page.getByLabel('E-mail').fill('unknown@example.com');
  await page.getByRole('textbox', { name: 'Password', exact: true }).fill('Wrong123!');
  await page.getByRole('button', { name: 'Sign In' }).last().click();
  await expect(page.getByText('Invalid credentials')).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('token'))).toBeNull();
});

test('AUTH-LOGOUT-001 logout clears tokens and redirects to guest state', async ({ page }) => {
  await mockAuthenticatedShell(page);
  await page.goto('/');
  await page.evaluate(({ token }) => {
    localStorage.setItem('token', token);
    localStorage.setItem('refresh', 'mock-refresh-token');
  }, { token: fakeJwt });
  await page.reload();
  await expect(page.getByRole('heading', { name: /Welcome Auth Test/i })).toBeVisible();
  await page.getByRole('button', { name: 'Sign Out' }).click();
  await page.getByRole('button', { name: 'Log out', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Sign In' }).first()).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('token'))).toBeNull();
  expect(await page.evaluate(() => localStorage.getItem('refresh'))).toBeNull();

  await page.goto('/profile');
  await expect(page.getByRole('button', { name: 'Sign In' }).first()).toBeVisible();
});

test('AUTH-SESSION-001 invalid/expired API response triggers local session clearing', async ({ page }) => {
  await page.route('**/api/me', route => route.fulfill({
    status: 401,
    contentType: 'application/json',
    body: JSON.stringify({ error: 'Unauthorized' }),
  }));
  await page.route('**/api/auth/refresh', route => route.fulfill({
    status: 401,
    contentType: 'application/json',
    body: JSON.stringify({ error: 'Session expired, please sign in again' }),
  }));
  await page.addInitScript(token => {
    localStorage.setItem('token', token);
    localStorage.setItem('refresh', 'expired-refresh-token');
  }, fakeJwt);

  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Sign In' }).first()).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('token'))).toBeNull();
  expect(await page.evaluate(() => localStorage.getItem('refresh'))).toBeNull();
});
