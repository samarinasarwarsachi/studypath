export const OTP_RESEND_COOLDOWN_SECONDS = 60;
export const SIGNUP_OTP_SESSION_KEY = 'studypath:signup-verification';

export type SignupOtpDraft = {
  email: string;
  expiresAt: number | null;
  resendUntil: number;
};

type SessionStorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export function readSignupOtpDraft(storage: SessionStorageLike = sessionStorage): SignupOtpDraft | null {
  const value = storage.getItem(SIGNUP_OTP_SESSION_KEY);
  if (!value) return null;
  try {
    const draft = JSON.parse(value) as Partial<SignupOtpDraft>;
    if (
      typeof draft.email !== 'string'
      || typeof draft.resendUntil !== 'number'
      || !Number.isFinite(draft.resendUntil)
      || !(draft.expiresAt === null || (
        typeof draft.expiresAt === 'number' && Number.isFinite(draft.expiresAt)
      ))
    ) {
      storage.removeItem(SIGNUP_OTP_SESSION_KEY);
      return null;
    }
    return {
      email: draft.email,
      expiresAt: draft.expiresAt,
      resendUntil: draft.resendUntil,
    };
  } catch {
    storage.removeItem(SIGNUP_OTP_SESSION_KEY);
    return null;
  }
}

export function writeSignupOtpDraft(
  draft: SignupOtpDraft,
  storage: SessionStorageLike = sessionStorage,
) {
  storage.setItem(SIGNUP_OTP_SESSION_KEY, JSON.stringify(draft));
}

export function clearSignupOtpDraft(storage: SessionStorageLike = sessionStorage) {
  storage.removeItem(SIGNUP_OTP_SESSION_KEY);
}

export function normalizeOtp(value: string) {
  return value.replace(/\D/g, '').slice(0, 6);
}

export function formatCountdown(seconds: number) {
  const bounded = Math.max(0, Math.floor(seconds));
  return `${String(Math.floor(bounded / 60)).padStart(2, '0')}:${String(bounded % 60).padStart(2, '0')}`;
}

export function secondsRemaining(until: number, now = Date.now()) {
  if (!Number.isFinite(until) || !Number.isFinite(now)) return 0;
  return Math.max(0, Math.ceil((until - now) / 1000));
}
