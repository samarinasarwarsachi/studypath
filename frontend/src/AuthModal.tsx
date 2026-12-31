
import React, { useEffect, useRef, useState } from 'react';
import { Dots } from './Dots';
import { createPortal } from 'react-dom';
import { api } from './api';
import { getSupabaseClient } from './authClient';
import {
  clearRecoveryMarker as clearRecoverySessionMarker,
  LEGACY_RECOVERY_KEY,
} from './authRecovery';
import {
  clearSignupOtpDraft,
  formatCountdown,
  normalizeOtp,
  OTP_RESEND_COOLDOWN_SECONDS,
  readSignupOtpDraft,
  secondsRemaining,
  writeSignupOtpDraft,
} from './authOtp';
import { getPasswordChecks } from './authValidation';
import { TEXT } from './content.ts';

type AuthMode = 'in' | 'up' | 'verify' | 'forgot' | 'reset' | 'reset-link' | 'recovery-sent' | null;

type AuthModalProps = {
  mode: AuthMode;
  setMode: (mode: AuthMode) => void;
  onLogin: () => void;
  authError: string;
  recoveryError: string;
  onRecoveryEnd: () => void;
};

const PASSWORD_POLICY_MESSAGE =
  'Password must be at least 8 characters and contain an uppercase letter, a lowercase letter, a number, and a special character.';
const AUTH_MODES = ['in', 'up', 'verify', 'forgot', 'reset', 'reset-link', 'recovery-sent'] as const;
type AuthScreen = typeof AUTH_MODES[number];

export default function AuthModal({
  mode,
  setMode,
  onLogin,
  authError,
  recoveryError,
  onRecoveryEnd,
}: AuthModalProps) {
  const savedOtpDraft = readSignupOtpDraft();
  const [f, setF] = useState<Record<string, string>>(() => ({
    ...(savedOtpDraft ? { email: savedOtpDraft.email, code: '' } : {}),
  }));
  const [otpDigits, setOtpDigits] = useState<string[]>(() => Array(6).fill(''));
  const [errors, setErrors] = useState<Partial<Record<AuthScreen, string>>>({});
  const [infos, setInfos] = useState<Partial<Record<AuthScreen, string>>>({});
  const [busy, setBusy] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [seconds, setSeconds] = useState<number | null>(
    savedOtpDraft?.expiresAt ? secondsRemaining(savedOtpDraft.expiresAt) : null,
  );
  const [expiresAt, setExpiresAt] = useState<number | null>(savedOtpDraft?.expiresAt ?? null);
  const [resendSeconds, setResendSeconds] = useState(
    savedOtpDraft ? secondsRemaining(savedOtpDraft.resendUntil) : 0,
  );
  const [resendUntil, setResendUntil] = useState(savedOtpDraft?.resendUntil ?? 0);
  const [lockUntil, setLockUntil] = useState(0);
  const [lockSeconds, setLockSeconds] = useState(0);

  const firstField = useRef<HTMLInputElement | null>(null);
  const otpInputs = useRef<Array<HTMLInputElement | null>>([]);
  const submissionInProgress = useRef(false);
  const initialAuthErrorApplied = useRef(false);
  const isOpen = !!mode;
  const er = mode ? errors[mode] || '' : '';
  const info = mode ? infos[mode] || '' : '';
  const setEr = (message: string) => {
    if (mode) setErrors(previous => ({ ...previous, [mode]: message }));
  };
  const setInfo = (message: string) => {
    if (mode) setInfos(previous => ({ ...previous, [mode]: message }));
  };
  const setErrorFor = (target: AuthScreen, message: string) => {
    setErrors(previous => ({ ...previous, [target]: message }));
  };
  const setInfoFor = (target: AuthScreen, message: string) => {
    setInfos(previous => ({ ...previous, [target]: message }));
  };

  const cancelPasswordRecovery = async (
    closeAfter = false,
    nextMode: AuthMode = 'in',
  ) => {
    if (submissionInProgress.current) return;
    submissionInProgress.current = true;
    setBusy(true);
    setEr('');
    try {
      const { error } = await getSupabaseClient().auth.signOut({ scope: 'local' });
      if (error) throw error;
      clearRecoverySessionMarker();
      localStorage.removeItem(LEGACY_RECOVERY_KEY);
      localStorage.removeItem('token');
      localStorage.removeItem('refresh');
      onRecoveryEnd();
      setErrors({});
      setInfos({});
      if (closeAfter) {
        setMode(null);
      } else {
        setMode(nextMode);
        if (nextMode === 'in') {
          setInfoFor('in', 'Password reset cancelled. You can sign in or request another reset email.');
        }
      }
    } catch {
      setEr('Could not close the password reset session. Please try again.');
    } finally {
      submissionInProgress.current = false;
      setBusy(false);
    }
  };

  const closeModal = () => {
    if (mode === 'reset-link') {
      void cancelPasswordRecovery(true);
      return;
    }
    setErrors({});
    setInfos({});
    setMode(null);
  };

  // Close with Escape and prevent background scrolling.
  useEffect(() => {
    if (!isOpen) return;

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeModal();
    };

    document.addEventListener('keydown', onKey);

    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prev;
    };
  }, [isOpen, mode]);

  // Clear errors and focus the first field when mode changes.
  useEffect(() => {
    if (isOpen) {
      if (mode === 'in' && authError && !initialAuthErrorApplied.current) {
        setErrorFor('in', authError);
        initialAuthErrorApplied.current = true;
      }
      if (mode === 'reset-link' && recoveryError) {
        setErrorFor('reset-link', recoveryError);
      }
      if (mode === 'verify') otpInputs.current[0]?.focus();
      else firstField.current?.focus();
    }
  }, [mode, isOpen, authError, recoveryError]);

  // The provider-backed expiry countdown is independent of the resend cooldown.
  useEffect(() => {
    if (mode !== 'verify' || !expiresAt) {
      setSeconds(null);
      return;
    }
    const update = () => {
      const remaining = secondsRemaining(expiresAt);
      setSeconds(remaining);
      if (remaining === 0) {
        setErrors(previous => ({ ...previous, verify: '' }));
      }
    };
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [expiresAt, mode]);

  // The resend cooldown remains tied to server state and is never reset on failure.
  useEffect(() => {
    if (!resendUntil || !['verify', 'reset', 'recovery-sent'].includes(mode || '')) {
      setResendSeconds(0);
      return;
    }
    const update = () => {
      const remaining = secondsRemaining(resendUntil);
      setResendSeconds(remaining);
      if (remaining === 0 && mode) {
        setErrors(previous => previous[mode] === 'Please wait before requesting another message.'
          ? { ...previous, [mode]: '' }
          : previous);
      }
    };
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [resendUntil, mode]);

  useEffect(() => {
    if (!lockUntil || (mode !== 'verify' && mode !== 'reset')) {
      setLockSeconds(0);
      return;
    }
    const update = () => setLockSeconds(Math.max(0, Math.ceil((lockUntil - Date.now()) / 1000)));
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [lockUntil, mode]);

  useEffect(() => {
    if (mode !== 'verify' || !f.email) return;
    let active = true;
    api('/auth/verification-status', {
      method: 'POST',
      body: { email: f.email, flow: 'signup' },
    }).then((status: any) => {
      if (!active) return;
      if (typeof status.resend_seconds === 'number') {
        const now = Date.now();
        setResendUntil(previous => status.resend_seconds > 0
          ? now + status.resend_seconds * 1000
          : previous > now ? previous : 0);
      }
      if (typeof status.lock_seconds === 'number' && status.lock_seconds > 0) {
        setLockUntil(Date.now() + status.lock_seconds * 1000);
      }
    }).catch(() => {
      console.warn('[auth] Could not sync verification status');
    });
    return () => { active = false; };
  }, [mode, f.email]);

  if (!isOpen) return null;

  const set = (key: string) =>
    (e: React.ChangeEvent<HTMLInputElement>) => {
      setF(previous => ({
        ...previous,
        [key]: e.target.value,
      }));
    };

  const switchTo = (nextMode: AuthMode) => {
    if (mode === 'reset-link') {
      void cancelPasswordRecovery(false, nextMode);
      return;
    }
    setErrors({});
    setInfos({});
    setShowPassword(false);
    setMode(nextMode);
  };

  const setOtpCode = (value: string, focusIndex?: number) => {
    const code = normalizeOtp(value);
    setOtpDigits(Array.from({ length: 6 }, (_, index) => code[index] || ''));
    setF(previous => ({ ...previous, code }));
    if (focusIndex !== undefined) otpInputs.current[focusIndex]?.focus();
  };

  const handleOtpChange = (index: number, value: string) => {
    const digits = normalizeOtp(value);
    if (digits.length > 1) {
      setOtpCode(digits, Math.min(digits.length, 5));
      return;
    }
    const next = [...otpDigits];
    next[index] = digits ? digits[digits.length - 1] : '';
    setOtpDigits(next);
    setF(previous => ({ ...previous, code: next.join('') }));
    if (digits && index < 5) otpInputs.current[index + 1]?.focus();
  };

  const handleOtpKeyDown = (index: number, event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Backspace' && !otpDigits[index] && index > 0) {
      otpInputs.current[index - 1]?.focus();
    } else if (event.key === 'ArrowLeft' && index > 0) {
      event.preventDefault();
      otpInputs.current[index - 1]?.focus();
    } else if (event.key === 'ArrowRight' && index < 5) {
      event.preventDefault();
      otpInputs.current[index + 1]?.focus();
    }
  };

  const handleOtpPaste = (event: React.ClipboardEvent<HTMLInputElement>) => {
    const code = normalizeOtp(event.clipboardData.getData('text'));
    if (!code) return;
    event.preventDefault();
    setOtpCode(code, Math.min(code.length, 5));
  };

  const signInWithGoogle = async () => {
    if (submissionInProgress.current) return;
    submissionInProgress.current = true;
    setEr('');
    setBusy(true);

    try {
      const { data: current, error: sessionError } = await getSupabaseClient().auth.getSession();
      if (sessionError) throw sessionError;
      if (current.session) {
        localStorage.token = current.session.access_token;
        localStorage.refresh = current.session.refresh_token;
        onLogin();
        return;
      }
      const { error } =
        await getSupabaseClient().auth.signInWithOAuth({
          provider: 'google',
          options: {
            redirectTo: window.location.origin,
          },
        });

      if (error) throw error;
    } catch (x: any) {
      setEr('Google sign-in could not be completed. Please try again.');
      submissionInProgress.current = false;
      setBusy(false);
    }
  };

  const submit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (submissionInProgress.current) return;
    submissionInProgress.current = true;
    setEr('');
    setBusy(true);

    try {
      if (mode === 'in') {
        const { token, refresh_token } = await api('/auth/login', {
          method: 'POST',
          body: {
            email: f.email,
            password: f.password,
          },
        });

        localStorage.token = token;
        localStorage.refresh = refresh_token || '';

        onLogin();
      } else if (mode === 'up') {
        if (f.password !== f.confirm) {
          throw new Error('Passwords must match');
        }
        if (!Object.values(getPasswordChecks(f.password || '')).every(Boolean)) {
          throw new Error(PASSWORD_POLICY_MESSAGE);
        }

        const issued = await api('/auth/register', {
          method: 'POST',
          body: {
            full_name: f.full_name,
            email: f.email,
            password: f.password,
          },
        });

        const now = Date.now();
        const expirySeconds = typeof issued.otp_expires_in_seconds === 'number'
          && issued.otp_expires_in_seconds > 0
          ? issued.otp_expires_in_seconds
          : null;
        const nextExpiresAt = expirySeconds === null ? null : now + expirySeconds * 1000;
        const cooldownSeconds = typeof issued.resend_seconds === 'number'
          && issued.resend_seconds > 0
          ? issued.resend_seconds
          : OTP_RESEND_COOLDOWN_SECONDS;
        const nextResendUntil = now + cooldownSeconds * 1000;
        setF(previous => ({ ...previous, email: f.email, code: '' }));
        setOtpCode('');
        setExpiresAt(nextExpiresAt);
        setResendUntil(nextResendUntil);
        setErrors({});
        setInfos({});
        writeSignupOtpDraft({
          email: f.email,
          expiresAt: nextExpiresAt,
          resendUntil: nextResendUntil,
        });
        setLockUntil(0);
        setMode('verify');
      } else if (mode === 'verify') {
        await api('/auth/verify', {
          method: 'POST',
          body: {
            email: f.email,
            code: f.code,
          },
        });

        clearSignupOtpDraft();
        setExpiresAt(null);
        setResendUntil(0);
        setOtpCode('');
        setErrors({});
        setInfos({});
        setInfoFor('in', 'Verified! Please sign in.');
        setMode('in');
      } else if (mode === 'forgot') {
        const issued = await api('/auth/forgot', {
          method: 'POST',
          body: {
            email: f.email,
          },
        });

        setMode('recovery-sent');
        setResendUntil(Date.now() + (
          typeof issued.resend_seconds === 'number' && issued.resend_seconds > 0
            ? issued.resend_seconds
            : OTP_RESEND_COOLDOWN_SECONDS
        ) * 1000);
        setLockUntil(0);
        setInfoFor('recovery-sent',
          'If an account exists for that address, check your inbox for a password reset link.'
        );
      } else if (mode === 'reset') {
        if (f.password !== f.confirm) {
          throw new Error('Passwords must match');
        }
        if (!Object.values(getPasswordChecks(f.password || '')).every(Boolean)) {
          throw new Error(PASSWORD_POLICY_MESSAGE);
        }

        await api('/auth/reset', {
          method: 'POST',
          body: {
            email: f.email,
            code: f.code,
            password: f.password,
          },
        });

        setErrors({});
        setInfos({});
        setInfoFor('in', 'Password updated, please sign in.');
        setMode('in');
      } else if (mode === 'reset-link') {
        if (f.password !== f.confirm) {
          throw new Error('Passwords must match');
        }
        if (!Object.values(getPasswordChecks(f.password || '')).every(Boolean)) {
          throw new Error(PASSWORD_POLICY_MESSAGE);
        }

        const { error } = await getSupabaseClient().auth.updateUser({ password: f.password });
        if (error) {
          if (/password|weak/i.test(`${error.code || ''} ${error.message || ''}`)) {
            throw new Error('This password does not meet the configured password requirements.');
          }
          throw new Error('Could not update your password. The reset link may be invalid or expired; request a new reset email if needed.');
        }

        clearRecoverySessionMarker();
        localStorage.removeItem(LEGACY_RECOVERY_KEY);
        localStorage.removeItem('token');
        localStorage.removeItem('refresh');
        onRecoveryEnd();
        const { error: signOutError } = await getSupabaseClient().auth.signOut({ scope: 'local' });
        if (signOutError) {
          console.error('[auth] Could not close the password recovery session', signOutError.name);
        }
        setErrors({});
        setInfos({});
        setInfoFor('in', 'Password updated. Please sign in with your new password.');
        setMode('in');
      }
    } catch (x: any) {
      setEr(x?.message || 'Something went wrong.');
      if (typeof x?.locked_until === 'string' && x.locked_until) {
        const until = Date.parse(x.locked_until);
        if (Number.isFinite(until)) setLockUntil(until);
        setEr(x?.message || 'Verification temporarily locked');
      } else if (x?.code === 'INVALID_OTP') {
        setEr(x?.attempts_remaining === 0
          ? 'The code is incorrect. Verification is unavailable.'
          : `The code is invalid or expired. ${x.attempts_remaining} attempt${x.attempts_remaining === 1 ? '' : 's'} remaining.`);
      }
    } finally {
      submissionInProgress.current = false;
      setBusy(false);
    }
  };

  const resend = async () => {
    if (submissionInProgress.current || resendSeconds > 0) return;
    submissionInProgress.current = true;
    setEr('');
    setBusy(true);

    try {
      const issued = await api('/auth/resend', {
        method: 'POST',
        body: {
          email: f.email,
          flow: mode === 'reset' || mode === 'recovery-sent' ? 'recovery' : 'signup',
        },
      });

      const now = Date.now();
      const cooldownSeconds = typeof issued.resend_seconds === 'number' && issued.resend_seconds > 0
        ? issued.resend_seconds
        : OTP_RESEND_COOLDOWN_SECONDS;
      setResendUntil(now + cooldownSeconds * 1000);
      if (mode === 'verify') {
        const expirySeconds = typeof issued.otp_expires_in_seconds === 'number'
          && issued.otp_expires_in_seconds > 0
          ? issued.otp_expires_in_seconds
          : null;
        const nextExpiresAt = expirySeconds === null ? null : now + expirySeconds * 1000;
        setExpiresAt(nextExpiresAt);
        setOtpCode('');
        writeSignupOtpDraft({
          email: f.email,
          expiresAt: nextExpiresAt,
          resendUntil: now + cooldownSeconds * 1000,
        });
        setInfo('A new verification code has been sent if this address is eligible.');
      } else {
        setInfo('If an account exists for that address, check your inbox for a password reset link.');
      }
    } catch (x: any) {
      if (x?.code === 'RESEND_COOLDOWN' && typeof x?.resend_seconds === 'number' && x.resend_seconds > 0) {
        const resendDeadline = Date.now() + x.resend_seconds * 1000;
        setResendUntil(resendDeadline);
        if (mode === 'verify') {
          writeSignupOtpDraft({
            email: f.email,
            expiresAt,
            resendUntil: resendDeadline,
          });
        }
        setEr('Please wait before requesting another message.');
      } else if (x?.status === 429 || x?.code === 'RESEND_COOLDOWN') {
        setEr('Please wait before requesting another message.');
      } else {
        setEr(mode === 'recovery-sent'
          ? 'Could not resend the reset link. If the account exists, try again shortly.'
          : 'Could not resend the code. If this address is eligible, try again shortly.');
      }
    } finally {
      submissionInProgress.current = false;
      setBusy(false);
    }
  };

  const submitLabel =
    mode === 'verify'
      ? 'Verify email'
      : mode === 'in'
        ? TEXT.signIn
        : mode === 'up'
          ? TEXT.signUp
          : mode === 'forgot'
            ? 'Send recovery link'
            : mode === 'recovery-sent'
              ? 'Check your email'
              : 'Reset password';

  const passwordInput = (
    key: 'password' | 'confirm',
    placeholder: string,
    autoComplete: string
  ) => (
    <div className="password-field">
      <input
        type={showPassword ? 'text' : 'password'}
        placeholder={placeholder}
        aria-label={placeholder}
        aria-describedby={
          key === 'password' && (mode === 'up' || mode === 'reset' || mode === 'reset-link')
            ? 'password-requirements'
            : undefined
        }
        autoComplete={autoComplete}
        value={f[key] || ''}
        onChange={set(key)}
        required
        minLength={8}
      />

      <button
        type="button"
        className="password-toggle"
        aria-label={showPassword ? 'Hide password' : 'Show password'}
        onClick={() => setShowPassword(!showPassword)}
      >
        <svg aria-hidden="true" viewBox="0 0 24 24">
          <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z" />
          <circle cx="12" cy="12" r="3" />
          {showPassword && <path d="m3 3 18 18" />}
        </svg>
      </button>
    </div>

  );
  const passwordChecks = getPasswordChecks(f.password || '');
  const passwordRequirements = [
    { label: 'At least 8 characters', met: passwordChecks.length },
    { label: 'At least one uppercase letter', met: passwordChecks.uppercase },
    { label: 'At least one lowercase letter', met: passwordChecks.lowercase },
    { label: 'At least one number', met: passwordChecks.digits },
    { label: 'At least one special character', met: passwordChecks.specialCharacters },
  ];
  const completedPasswordRequirements = passwordRequirements.filter(({ met }) => met).length;
  const allPasswordRequirementsMet =
    completedPasswordRequirements === passwordRequirements.length;

  return createPortal(
    <div
      className="am"
      onMouseDown={(e: React.MouseEvent<HTMLDivElement>) => {
        if (e.target === e.currentTarget) closeModal();
      }}
    >
      <div
        className={`am__panel${mode === 'verify' ? ' am__panel--verify' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label={submitLabel}
      >
        {mode === 'verify' ? (
          <div className="am__top am__top--verify">
            <button type="button" className="am__close" onClick={closeModal} aria-label="Close">×</button>
          </div>
        ) : (
          <div className="am__top">
            {mode === 'forgot' || mode === 'reset' || mode === 'reset-link' || mode === 'recovery-sent' ? (
            <h2 className="am__title">
              {mode === 'forgot'
                ? 'Forgot password'
                : mode === 'recovery-sent'
                  ? 'Check your email'
                  : 'Reset password'}
            </h2>
          ) : (
            <div className="am__tabs">
              <button
                type="button"
                className={'am__tab' + (mode === 'in' ? ' on' : '')}
                onClick={() => switchTo('in')}
              >
                {TEXT.signIn}
              </button>

              <button
                type="button"
                className={'am__tab' + (mode === 'up' ? ' on' : '')}
                onClick={() => switchTo('up')}
              >
                {TEXT.signUp}
              </button>
            </div>
          )}

            <button
              type="button"
              className="am__close"
              onClick={closeModal}
              aria-label="Close"
            >
              ×
            </button>
          </div>
        )}

        {mode === 'verify' && (
          lockSeconds <= 0 && (
            <>
              <div className="am__verify-icon" aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none">
                  <rect x="3" y="5" width="18" height="14" rx="3" />
                  <path d="m4 7 8 6 8-6" />
                  <path d="m15.5 15.5 1.5 1.5 3-3" />
                </svg>
              </div>
              <h2 className="am__verify-title">Check your email</h2>
              <p className="am__verify-intro">
                If eligible, a verification code has been sent to your email. Existing accounts should sign in.
              </p>
              <div className="am__verify-divider" />
              <h3 className="am__verify-section-title">Enter verification code</h3>
            </>
          )
        )}

        {(mode === 'in' || mode === 'up') && (
          <>
            <button
              type="button"
              className="pill alt am__google"
              onClick={signInWithGoogle}
              disabled={busy}
            >
              <svg aria-hidden="true" viewBox="0 0 48 48">
                <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5Z" />
                <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.74 7.18l7.73 6C44.43 38.03 46.98 31.8 46.98 24.55Z" />
                <path fill="#FBBC05" d="M10.53 28.59A14.4 14.4 0 0 1 9.75 24c0-1.59.27-3.13.76-4.59l-7.98-6.19A23.9 23.9 0 0 0 0 24c0 3.87.93 7.52 2.56 10.78l7.97-6.19Z" />
                <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.91-5.8l-7.73-6c-2.13 1.43-4.86 2.28-8.18 2.28-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48Z" />
              </svg>
              Continue with Google
            </button>

            <p className="am__or">or continue with e-mail</p>
          </>
        )}

        {mode === 'recovery-sent' && (
          <div className="am__otp-description">
            <p>If an account exists for that address, check your inbox for a password reset link.</p>
            <p>Use the secure link to choose a new password. If you did not request a reset, you can ignore the email.</p>
          </div>
        )}

        {mode !== 'recovery-sent' && <form className="am__form" onSubmit={submit}>
          {mode === 'up' && (
            <input
              ref={firstField}
              placeholder="Full name"
              aria-label="Full name"
              autoComplete="name"
              value={f.full_name || ''}
              onChange={set('full_name')}
              required
              maxLength={80}
            />
          )}

          {lockSeconds <= 0 && mode !== 'verify' && mode !== 'reset-link' && (
            <input
              ref={mode === 'up' ? null : firstField}
              type="email"
              placeholder="E-mail"
              aria-label="E-mail"
              autoComplete="email"
              value={f.email || ''}
              onChange={set('email')}
              required
              readOnly={mode === 'reset'}
            />
          )}

          {lockSeconds <= 0 && (mode === 'in' || mode === 'up' || mode === 'reset' || mode === 'reset-link') &&
            passwordInput(
              'password',
              mode === 'in' ? 'Password' : mode === 'reset-link' ? 'New password' : 'Create password',
              mode === 'in' ? 'current-password' : 'new-password'
            )}

          {lockSeconds <= 0 && (mode === 'up' || mode === 'reset' || mode === 'reset-link') && (
            <>
              <div
                id="password-requirements"
                className={`am__password-meter${allPasswordRequirementsMet ? ' is-complete' : ''}`}
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={passwordRequirements.length}
                aria-valuenow={completedPasswordRequirements}
                aria-label={`Password requirements: ${completedPasswordRequirements} of ${passwordRequirements.length} met`}
              >
                <span
                  className={`am__password-meter-icon${allPasswordRequirementsMet ? '' : ' is-loading'}`}
                  aria-hidden="true"
                >
                  {allPasswordRequirementsMet ? '✓' : '◌'}
                </span>
                <span className="am__password-meter-label" aria-live="polite">
                  {allPasswordRequirementsMet
                    ? 'All requirements met'
                    : 'Password requirements'}
                </span>
                <strong>{completedPasswordRequirements}/{passwordRequirements.length}</strong>
                <span className="am__password-meter-track" aria-hidden="true">
                  <span
                    style={{
                      width: `${(completedPasswordRequirements / passwordRequirements.length) * 100}%`,
                    }}
                  />
                </span>
              </div>
              <p className="am__password-hint">
                8+ characters <span>·</span> uppercase <span>·</span> lowercase <span>·</span> one number
                <span>·</span> one special character
              </p>
            </>
          )}

          {lockSeconds <= 0 && (mode === 'up' || mode === 'reset' || mode === 'reset-link') &&
            passwordInput(
              'confirm',
              'Confirm password',
              'new-password'
            )}

          {mode === 'verify' && lockSeconds > 0 ? null : mode === 'verify' ? (
            <div className="am__otp-inputs" role="group" aria-label="6-digit verification code">
              {otpDigits.map((digit, index) => (
                <input
                  key={index}
                  ref={element => { otpInputs.current[index] = element; }}
                  type="text"
                  inputMode="numeric"
                  autoComplete={index === 0 ? 'one-time-code' : 'off'}
                  aria-label={`Digit ${index + 1} of 6`}
                  value={digit}
                  onChange={event => handleOtpChange(index, event.target.value)}
                  onKeyDown={event => handleOtpKeyDown(index, event)}
                  onPaste={handleOtpPaste}
                  required
                  pattern="[0-9]"
                  maxLength={1}
                  disabled={busy}
                />
              ))}
            </div>
          ) : mode === 'reset' && lockSeconds <= 0 ? (
            <input
              placeholder="6-digit code"
              aria-label="6-digit verification or recovery code"
              inputMode="numeric"
              autoComplete="one-time-code"
              value={f.code || ''}
              onChange={event => setF(previous => ({
                ...previous,
                code: normalizeOtp(event.target.value),
              }))}
              onPaste={(event) => {
                const pasted = normalizeOtp(event.clipboardData.getData('text'));
                if (pasted) {
                  event.preventDefault();
                  setF(previous => ({ ...previous, code: pasted }));
                }
              }}
              required
              pattern="[0-9]{6}"
              maxLength={6}
            />
          ) : null}

          {mode === 'verify' && lockSeconds <= 0 && (
            <p className="am__verify-helper">Enter the 6-digit code sent to your inbox.</p>
          )}

          {mode === 'verify' && lockSeconds <= 0 && er && <p className="err am__otp-error" role="alert">{er}</p>}

          {mode === 'verify' && lockSeconds <= 0 && (
            expiresAt === null
              ? <p className="am__verify-expiry-hint" role="status">Code expiry is enforced by Supabase when you verify.</p>
              : seconds === 0
                ? <p className="am__verify-expired" role="status">Your verification code has expired. Request a new code.</p>
                : <p className="am__verify-countdown">Code expires in {formatCountdown(seconds ?? 0)}</p>
          )}

          {lockSeconds > 0 && (
            <div className="am__lock-card" role="alert" aria-live="assertive">
              <strong>Too many attempts</strong>
              <b>Temporarily locked</b>
              <span>
                Please wait {Math.floor(lockSeconds / 60)}:
                {String(lockSeconds % 60).padStart(2, '0')} before trying again.
              </span>
            </div>
          )}

          {lockSeconds <= 0 && mode !== 'verify' && er && <p className="err" role="alert">{er}</p>}
          {lockSeconds <= 0 && mode !== 'verify' && info && <p className="c" role="status">{info}</p>}
          {lockSeconds <= 0 && (
            <button
              type="submit"
              className="pill am__submit"
              disabled={
                busy
                || (mode === 'verify' && (
                  otpDigits.some(digit => !digit)
                  || (expiresAt !== null && seconds === 0)
                ))
                || (mode === 'reset' && (f.code || '').length !== 6)
              }
              aria-busy={busy}
            >
              {busy ? <><span className="am__button-spinner" aria-hidden="true" /><span>Processing<Dots /></span></> : submitLabel}
            </button>
          )}
        </form>}

        {mode === 'in' && (
          <p className="c">
            <button
              type="button"
              className="am__link"
              onClick={() => switchTo('forgot')}
            >
              Forgot password?
            </button>
          </p>
        )}

        {mode === 'verify' && lockSeconds <= 0 && (
          <section className="am__verify-resend" aria-label="Resend verification code">
            <p>Didn't receive a code?</p>
            <button
              type="button"
              className="am__link am__resend-link"
              onClick={resend}
              disabled={busy || resendSeconds > 0}
              aria-busy={busy}
            >
              {busy
                ? <span>Sending<Dots /></span>
                : resendSeconds > 0
                  ? `Resend code in ${formatCountdown(resendSeconds)}`
                  : 'Resend code'}
            </button>
            {info && <p className="am__resend-success" role="status">{info}</p>}
            <div className="am__verify-bottom">
              <p>Already have an account?</p>
              <div>
                <button type="button" className="am__link" onClick={() => switchTo('in')}>
                  Sign in
                </button>
                <span aria-hidden="true">·</span>
                <button type="button" className="am__link" onClick={() => switchTo('forgot')}>
                  Reset password
                </button>
              </div>
            </div>
          </section>
        )}

        {(mode === 'reset' || mode === 'recovery-sent') && (
          <>
            {mode === 'recovery-sent' && (
              <p className="c">Didn't receive the reset link?</p>
            )}
            <button
              type="button"
              className="pill alt am__submit"
              onClick={resend}
              disabled={busy || resendSeconds > 0}
            >
              {resendSeconds > 0
                ? `${mode === 'recovery-sent' ? 'Resend reset link' : 'Resend code'} in ${formatCountdown(resendSeconds)}`
                : mode === 'recovery-sent' ? 'Resend reset link' : 'Resend code'}
            </button>
          </>
        )}

        {(mode === 'forgot' || mode === 'reset' || mode === 'recovery-sent') && (
          <p className="c">
            <button
              type="button"
              className="am__link"
              onClick={() => switchTo('in')}
            >
              Back to Sign In
            </button>
          </p>
        )}

        {mode === 'reset-link' && (
          <div className="am__recovery-actions">
            <button
              type="button"
              className="am__link"
              onClick={() => void cancelPasswordRecovery(false, 'forgot')}
              disabled={busy}
            >
              Request a new reset email
            </button>
            <button
              type="button"
              className="am__link"
              onClick={() => void cancelPasswordRecovery(false, 'in')}
              disabled={busy}
            >
              Back to Sign In
            </button>
          </div>
        )}
      </div>
    </div>,
    document.body
  );
}
