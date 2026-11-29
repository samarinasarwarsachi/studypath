export type EmailContent = {
  subject: string;
  html: string;
  text: string;
};

const shell = (preheader: string, heading: string, content: string) => `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="x-apple-disable-message-reformatting">
    <title>${heading}</title>
    <style>
      @media only screen and (max-width: 600px) {
        .email-card { padding: 28px 20px !important; }
        .email-code { font-size: 30px !important; letter-spacing: 8px !important; }
      }
    </style>
  </head>
  <body style="margin:0;padding:0;background:#f2f6fb;color:#18324b;font-family:Arial,Helvetica,sans-serif;">
    <div style="display:none;max-height:0;overflow:hidden;opacity:0;color:transparent;">${preheader}</div>
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background:#f2f6fb;padding:32px 12px;">
      <tr><td align="center">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:600px;">
          <tr><td align="center" style="padding:0 0 20px;">
            <div style="font-size:25px;line-height:1.2;font-weight:800;letter-spacing:-.5px;color:#164a72;">Study<span style="color:#16a6a1;">Path</span></div>
            <div style="padding-top:6px;color:#60758a;font-size:12px;letter-spacing:1.2px;text-transform:uppercase;">Personalized Learning. Better Together.</div>
          </td></tr>
          <tr><td class="email-card" style="padding:38px 42px;background:#ffffff;border:1px solid #dfe8f0;border-radius:16px;box-shadow:0 8px 28px rgba(24,50,75,.07);">
            <h1 style="margin:0 0 18px;color:#164a72;font-size:24px;line-height:1.3;">${heading}</h1>
            ${content}
          </td></tr>
          <tr><td align="center" style="padding:20px 12px 0;color:#718397;font-size:12px;line-height:1.6;">
            StudyPath Team<br>Personalized Learning. Better Together.
          </td></tr>
        </table>
      </td></tr>
    </table>
  </body>
</html>`;

export const signupVerificationEmail: EmailContent = {
  subject: 'Verify your StudyPath email',
  html: shell(
    'Complete your StudyPath registration with your verification code.',
    'Welcome to StudyPath',
    `<p style="margin:0 0 18px;font-size:16px;line-height:1.65;">Hello,</p>
     <p style="margin:0 0 22px;font-size:16px;line-height:1.65;">Thanks for joining StudyPath. Enter this code to verify your email and complete registration:</p>
     <div class="email-code" style="margin:0 0 22px;padding:20px 12px;border:1px solid #cfe7eb;border-radius:12px;background:#f2fbfb;color:#087e83;font-size:36px;font-weight:800;letter-spacing:12px;text-align:center;">{{ .Token }}</div>
     <p style="margin:0 0 14px;color:#425b72;font-size:14px;line-height:1.65;">For your security, never share this code. StudyPath will never ask for your password or verification code.</p>
     <p style="margin:0;color:#425b72;font-size:14px;line-height:1.65;">If you did not try to create a StudyPath account, you can safely ignore this email.</p>`
  ),
  text: `Welcome to StudyPath

Hello,

Thanks for joining StudyPath. Enter this code to verify your email and complete registration:

{{ .Token }}

For your security, never share this code. StudyPath will never ask for your password or verification code.

If you did not try to create a StudyPath account, you can safely ignore this email.

StudyPath Team
Personalized Learning. Better Together.`,
};

export const passwordRecoveryEmail: EmailContent = {
  subject: 'Reset your StudyPath password',
  html: shell(
    'Use the secure link to reset your StudyPath password.',
    'Reset your password',
    `<p style="margin:0 0 18px;font-size:16px;line-height:1.65;">Hello,</p>
     <p style="margin:0 0 24px;font-size:16px;line-height:1.65;">We received a request to reset the password associated with your StudyPath account.</p>
     <div style="margin:0 0 24px;text-align:center;">
       <a href="{{ .ConfirmationURL }}" style="display:inline-block;padding:14px 26px;border-radius:999px;background:#087e83;color:#ffffff;font-size:16px;font-weight:700;text-decoration:none;">Reset Password</a>
     </div>
     <p style="margin:0 0 8px;color:#425b72;font-size:14px;line-height:1.65;">If the button does not work, copy and paste this link into your browser:</p>
     <p style="margin:0 0 18px;overflow-wrap:anywhere;font-size:13px;line-height:1.65;"><a href="{{ .ConfirmationURL }}" style="color:#087e83;">{{ .ConfirmationURL }}</a></p>
     <p style="margin:0;color:#425b72;font-size:14px;line-height:1.65;">If you did not request a password reset, you can safely ignore this email. Your password will remain unchanged. Never share this link with anyone.</p>`
  ),
  text: `Reset your StudyPath password

Hello,

We received a request to reset the password associated with your StudyPath account.

Reset Password: {{ .ConfirmationURL }}

If you did not request a password reset, you can safely ignore this email. Your password will remain unchanged. Never share this link with anyone.

StudyPath Team
Personalized Learning. Better Together.`,
};

const escapeHtml = (value: string) =>
  value.replace(/[&<>"']/g, character => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[character]);

export const existingSignupAttemptEmail = (appUrl: string): EmailContent => {
  const safeUrl = escapeHtml(appUrl);
  return {
    subject: 'Security notice: StudyPath signup attempt',
    html: shell(
      'A signup attempt was made using your email address.',
      'A signup attempt used your email',
      `<p style="margin:0 0 18px;font-size:16px;line-height:1.65;">Hello,</p>
       <p style="margin:0 0 18px;font-size:16px;line-height:1.65;">Someone recently attempted to create a StudyPath account using your email address.</p>
       <div style="margin:0 0 20px;padding:16px 18px;border-left:4px solid #16a6a1;border-radius:8px;background:#f2fbfb;color:#24445d;font-size:15px;line-height:1.65;">
         No new account was created through this attempt, and your existing password was not changed.
       </div>
       <p style="margin:0 0 18px;color:#425b72;font-size:14px;line-height:1.65;">If this was you, you can sign in or choose <strong>Forgot password?</strong> on the official StudyPath sign-in page if you cannot access your account.</p>
       <p style="margin:0 0 20px;text-align:center;"><a href="${safeUrl}" style="display:inline-block;padding:13px 24px;border-radius:999px;background:#087e83;color:#ffffff;font-size:15px;font-weight:700;text-decoration:none;">Open StudyPath</a></p>
       <p style="margin:0;color:#425b72;font-size:14px;line-height:1.65;">If this was not you, no action is required; you can safely ignore this email. Never share your password or verification codes.</p>`
    ),
    text: `Security notice: StudyPath signup attempt

Hello,

Someone recently attempted to create a StudyPath account using your email address.

No new account was created through this attempt, and your existing password was not changed.

If this was you, you can sign in or choose “Forgot password?” on the official StudyPath sign-in page if you cannot access your account.
StudyPath: ${appUrl}

If this was not you, no action is required; you can safely ignore this email. Never share your password or verification codes.

StudyPath Security Team
Personalized Learning. Better Together.`,
  };
};
