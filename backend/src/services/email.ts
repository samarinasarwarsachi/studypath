import { HttpError } from '../middleware/errors.js';
import type { EmailContent } from './auth-email-templates.js';

type BrevoMailerOptions = {
  apiKey: string;
  fromAddress: string;
  fromName: string;
  fetcher?: typeof fetch;
};

const EMAIL_ADDRESS_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

const errorType = (error: unknown) => {
  if (
    typeof error === 'object'
    && error !== null
    && 'name' in error
    && typeof error.name === 'string'
    && /^[A-Za-z0-9_.-]{1,50}$/.test(error.name)
  ) {
    return error.name;
  }
  return 'Error';
};

export function createBrevoMailer({
  apiKey,
  fromAddress,
  fromName,
  fetcher = fetch,
}: BrevoMailerOptions) {
  return async (to: string, content: EmailContent) => {
    if (
      !apiKey
      || !EMAIL_ADDRESS_RE.test(fromAddress)
      || !fromName.trim()
      || !EMAIL_ADDRESS_RE.test(to)
    ) {
      throw new HttpError(503, 'Transactional email is not configured');
    }

    let response: Response;
    try {
      response = await fetcher('https://api.brevo.com/v3/smtp/email', {
        method: 'POST',
        headers: {
          'api-key': apiKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          sender: { name: fromName, email: fromAddress },
          to: [{ email: to }],
          subject: content.subject,
          htmlContent: content.html,
          textContent: content.text,
        }),
        signal: AbortSignal.timeout(10000),
      });
    } catch (error) {
      console.error(`[email] Brevo transactional request failed type=${errorType(error)}`);
      throw new HttpError(503, 'Transactional email delivery failed');
    }

    if (!response.ok) {
      console.error(`[email] Brevo transactional request failed status=${response.status}`);
      throw new HttpError(503, 'Transactional email delivery failed');
    }
  };
}
