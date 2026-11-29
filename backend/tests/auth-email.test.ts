import test from 'node:test';
import assert from 'node:assert/strict';
import { existingSignupAttemptEmail, passwordRecoveryEmail, signupVerificationEmail } from '../src/services/auth-email-templates.js';
import { createBrevoMailer } from '../src/services/email.js';

test('signup template displays the Supabase OTP without claiming an unverified expiry', () => {
  assert.equal(signupVerificationEmail.subject, 'Verify your StudyPath email');
  assert.match(signupVerificationEmail.html, /StudyPath/);
  assert.match(signupVerificationEmail.html, /\{\{ \.Token \}\}/);
  assert.match(signupVerificationEmail.text, /\{\{ \.Token \}\}/);
  assert.doesNotMatch(signupVerificationEmail.html, /expires in 2 minutes/i);
});

test('password recovery template uses the Supabase confirmation URL in its button and fallback', () => {
  assert.equal(passwordRecoveryEmail.subject, 'Reset your StudyPath password');
  assert.match(passwordRecoveryEmail.html, /href="\{\{ \.ConfirmationURL \}\}"/);
  assert.match(passwordRecoveryEmail.html, /copy and paste this link/i);
  assert.match(passwordRecoveryEmail.text, /Reset Password: \{\{ \.ConfirmationURL \}\}/);
  assert.match(passwordRecoveryEmail.text, /safely ignore this email/i);
});

test('existing-account notice explains the event and contains no recovery link', () => {
  const notice = existingSignupAttemptEmail('https://studypath.example');
  assert.match(notice.subject, /Security notice/);
  assert.match(notice.html, /No new account was created/);
  assert.match(notice.html, /password was not changed/);
  assert.match(notice.text, /Forgot password/);
  assert.match(notice.text, /safely ignore this email/);
  assert.doesNotMatch(notice.html, /\.ConfirmationURL|reset-password/i);
  assert.doesNotMatch(notice.text, /\.ConfirmationURL|reset-password/i);
});

test('Brevo sender submits both HTML and text and does not expose provider error bodies', async () => {
  let requestBody: any;
  const send = createBrevoMailer({
    apiKey: 'test-secret',
    fromAddress: 'no-reply@studypath.example',
    fromName: 'StudyPath Team',
    fetcher: async (_url, init) => {
      requestBody = JSON.parse(String(init?.body));
      return new Response(JSON.stringify({ messageId: 'test-id' }), { status: 201 });
    },
  });

  await send('student@example.test', existingSignupAttemptEmail('https://studypath.example'));
  assert.equal(requestBody.to[0].email, 'student@example.test');
  assert.match(requestBody.htmlContent, /No new account was created/);
  assert.match(requestBody.textContent, /No new account was created/);
  assert.equal(requestBody.sender.name, 'StudyPath Team');
});

test('Brevo sender rejects invalid sender and recipient addresses before making a request', async () => {
  let requestMade = false;
  const fetcher = async () => {
    requestMade = true;
    return new Response(null, { status: 201 });
  };
  const mailer = createBrevoMailer({
    apiKey: 'test-secret',
    fromAddress: 'no-reply@studypath.example',
    fromName: 'StudyPath Team',
    fetcher,
  });
  const invalidSenderMailer = createBrevoMailer({
    apiKey: 'test-secret',
    fromAddress: 'not-an-email',
    fromName: 'StudyPath Team',
    fetcher,
  });

  await assert.rejects(mailer('not-an-email', signupVerificationEmail), {
    message: 'Transactional email is not configured',
  });
  await assert.rejects(invalidSenderMailer('student@example.test', signupVerificationEmail), {
    message: 'Transactional email is not configured',
  });
  assert.equal(requestMade, false);
});

test('Brevo sender maps errors to safe messages without leaking provider response content', async () => {
  const logged: string[] = [];
  const originalError = console.error;
  console.error = (...args: unknown[]) => logged.push(args.join(' '));
  const send = createBrevoMailer({
    apiKey: 'test-secret',
    fromAddress: 'no-reply@studypath.example',
    fromName: 'StudyPath Team',
    fetcher: async () => new Response('private provider response', { status: 500 }),
  });

  try {
    await assert.rejects(send('student@example.test', signupVerificationEmail), {
      message: 'Transactional email delivery failed',
    });
  } finally {
    console.error = originalError;
  }
  assert.deepEqual(logged, ['[email] Brevo transactional request failed status=500']);
});

test('Brevo network failures log only a safe error type', async () => {
  const logged: string[] = [];
  const originalError = console.error;
  console.error = (...args: unknown[]) => logged.push(args.join(' '));
  const send = createBrevoMailer({
    apiKey: 'test-secret',
    fromAddress: 'no-reply@studypath.example',
    fromName: 'StudyPath Team',
    fetcher: async () => {
      throw new Error('private response containing the recipient and key');
    },
  });

  try {
    await assert.rejects(send('student@example.test', signupVerificationEmail), {
      message: 'Transactional email delivery failed',
    });
  } finally {
    console.error = originalError;
  }
  assert.deepEqual(logged, ['[email] Brevo transactional request failed type=Error']);
});
