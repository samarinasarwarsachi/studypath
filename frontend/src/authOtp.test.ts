import { describe, expect, it } from 'vitest';
import {
  formatCountdown,
  readSignupOtpDraft,
  normalizeOtp,
  OTP_RESEND_COOLDOWN_SECONDS,
  secondsRemaining,
  SIGNUP_OTP_SESSION_KEY,
  writeSignupOtpDraft,
} from './authOtp';

describe('verification code helpers', () => {
  it('accepts only six numeric OTP digits', () => {
    expect(normalizeOtp('12a34567')).toBe('123456');
    expect(normalizeOtp('123')).toBe('123');
  });

  it('formats and measures independent countdown values', () => {
    expect(OTP_RESEND_COOLDOWN_SECONDS).toBe(60);
    expect(formatCountdown(60)).toBe('01:00');
    expect(formatCountdown(119)).toBe('01:59');
    expect(secondsRemaining(61_000, 1_000)).toBe(60);
    expect(secondsRemaining(999, 1_000)).toBe(0);
  });

  it('persists only the email and independent timer deadlines for refresh', () => {
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) || null,
      setItem: (key: string, value: string) => values.set(key, value),
      removeItem: (key: string) => values.delete(key),
    };
    const draft = { email: 'student@example.com', expiresAt: 120_000, resendUntil: 60_000 };

    writeSignupOtpDraft(draft, storage);
    expect(readSignupOtpDraft(storage)).toEqual(draft);
    expect(JSON.parse(values.get(SIGNUP_OTP_SESSION_KEY) || '{}')).not.toHaveProperty('code');
  });
});
