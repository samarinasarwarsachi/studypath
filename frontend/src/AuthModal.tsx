
import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { api } from './api';
import { getSupabaseClient } from './authClient';
import { getPasswordChecks } from './authValidation';
import { TEXT } from './content.ts';

type AuthMode = 'in' | 'up' | 'verify' | 'forgot' | 'reset' | null;

type AuthModalProps = {
  mode: AuthMode;
  setMode: (mode: AuthMode) => void;
  onLogin: () => void;
  authError: string;
};

export default function AuthModal({
  mode,
  setMode,
  onLogin,
  authError,
}: AuthModalProps) {
  const [f, setF] = useState<Record<string, string>>({});
  const [er, setEr] = useState('');
  const [info, setInfo] = useState('');
  const [busy, setBusy] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [expiresAt, setExpiresAt] = useState(0);
  const [resendSeconds, setResendSeconds] = useState(0);

  const firstField = useRef<HTMLInputElement | null>(null);
  const submissionInProgress = useRef(false);
  const isOpen = !!mode;

  // Close with Escape and prevent background scrolling.
  useEffect(() => {
    if (!isOpen) return;

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMode(null);
    };

    document.addEventListener('keydown', onKey);

    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prev;
    };
  }, [isOpen, setMode]);

  // Clear errors and focus the first field when mode changes.
  useEffect(() => {
    if (isOpen) {
      setEr(authError || '');
      firstField.current?.focus();
    }
  }, [mode, authError, isOpen]);

  // Update verification countdown.
  useEffect(() => {
    if (mode === 'verify' && expiresAt) {
      setSeconds(
        Math.max(0, Math.ceil((expiresAt - Date.now()) / 1000))
      );
    }
  }, [mode, expiresAt]);

  useEffect(() => {
    if (mode !== 'verify' || seconds <= 0) return;

    const timer = window.setTimeout(
      () => setSeconds(seconds - 1),
      1000
    );

    return () => window.clearTimeout(timer);
  }, [mode, seconds]);

  useEffect(() => {
    if (mode !== 'verify' || resendSeconds <= 0) return;

    const timer = window.setTimeout(
      () => setResendSeconds(previous => Math.max(0, previous - 1)),
      1000
    );

    return () => window.clearTimeout(timer);
  }, [mode, resendSeconds]);

  if (!isOpen) return null;

  const set = (key: string) =>
    (e: React.ChangeEvent<HTMLInputElement>) => {
      setF(previous => ({
        ...previous,
        [key]: e.target.value,
      }));
    };

  const switchTo = (nextMode: AuthMode) => {
    setEr('');
    setInfo('');
    setShowPassword(false);

    if (nextMode === 'verify' && !expiresAt) {
      setExpiresAt(Date.now() + 10 * 60 * 1000);
    }

    setMode(nextMode);
  };

  const signInWithGoogle = async () => {
    if (submissionInProgress.current) return;
    submissionInProgress.current = true;
    setEr('');
    setBusy(true);

    try {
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
          throw new Error('Password must be 8+ characters and include a letter, a number, and a special character.');
        }

        await api('/auth/register', {
          method: 'POST',
          body: {
            full_name: f.full_name,
            email: f.email,
            password: f.password,
          },
        });

        setExpiresAt(Date.now() + 10 * 60 * 1000);
        setResendSeconds(60);
        setMode('verify');
        setInfo('If the address is eligible, a verification code has been sent.');
      } else if (mode === 'verify') {
        await api('/auth/verify', {
          method: 'POST',
          body: {
            email: f.email,
            code: f.code,
          },
        });

        setMode('in');
        setInfo('Verified! Please sign in.');
      } else if (mode === 'forgot') {
        await api('/auth/forgot', {
          method: 'POST',
          body: {
            email: f.email,
          },
        });

        setMode('reset');
        setInfo(
          'If an account exists for that address, a recovery code has been sent.'
        );
      } else if (mode === 'reset') {
        if (f.password !== f.confirm) {
          throw new Error('Passwords must match');
        }
        if (!Object.values(getPasswordChecks(f.password || '')).every(Boolean)) {
          throw new Error('Password must be 8+ characters and include a letter, a number, and a special character.');
        }

        await api('/auth/reset', {
          method: 'POST',
          body: {
            email: f.email,
            code: f.code,
            password: f.password,
          },
        });

        setMode('in');
        setInfo('Password updated. Please sign in.');
      }
    } catch (x: any) {
      setEr(x?.message || 'Something went wrong.');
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
      await api('/auth/resend', {
        method: 'POST',
        body: {
          email: f.email,
        },
      });

      setInfo(
        'If the account can be verified, a new code has been sent.'
      );

      setExpiresAt(Date.now() + 10 * 60 * 1000);
      setResendSeconds(60);
    } catch (x: any) {
      setEr(x?.message || 'Could not resend the code.');
    } finally {
      submissionInProgress.current = false;
      setBusy(false);
    }
  };

  const submitLabel =
    mode === 'verify'
      ? 'Verify'
      : mode === 'in'
        ? TEXT.signIn
        : mode === 'up'
          ? TEXT.signUp
          : mode === 'forgot'
            ? 'Send recovery code'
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
          key === 'password' && (mode === 'up' || mode === 'reset')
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
    { label: 'At least one letter', met: passwordChecks.letters },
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
        if (e.target === e.currentTarget) setMode(null);
      }}
    >
      <div
        className="am__panel"
        role="dialog"
        aria-modal="true"
        aria-label={submitLabel}
      >
        <div className="am__top">
          {mode === 'verify' || mode === 'forgot' || mode === 'reset' ? (
            <h2 className="am__title">
              {mode === 'verify'
                ? 'Verify e-mail'
                : mode === 'forgot'
                  ? 'Forgot password'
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
            onClick={() => setMode(null)}
            aria-label="Close"
          >
            ×
          </button>
        </div>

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

        <form className="am__form" onSubmit={submit}>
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

          {mode !== 'verify' && (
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

          {(mode === 'in' || mode === 'up' || mode === 'reset') &&
            passwordInput(
              'password',
              mode === 'in' ? 'Password' : 'Create password',
              mode === 'in' ? 'current-password' : 'new-password'
            )}

          {(mode === 'up' || mode === 'reset') && (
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
                8+ characters <span>·</span> one letter <span>·</span> one number
                <span>·</span> one special character
              </p>
            </>
          )}

          {(mode === 'up' || mode === 'reset') &&
            passwordInput(
              'confirm',
              'Confirm password',
              'new-password'
            )}

          {(mode === 'verify' || mode === 'reset') && (
            <input
              placeholder="6-digit code"
              aria-label="6-digit verification or recovery code"
              inputMode="numeric"
              autoComplete="one-time-code"
              value={f.code || ''}
              onChange={set('code')}
              required
              pattern="[0-9]{6}"
              maxLength={6}
            />
          )}

          {mode === 'verify' && (
            <p className="c">
              Code expires in {Math.floor(seconds / 60)}:
              {String(seconds % 60).padStart(2, '0')}.
            </p>
          )}

          {er && <p className="err">{er}</p>}
          {info && <p className="c">{info}</p>}

          <button
            type="submit"
            className="pill am__submit"
            disabled={busy}
            aria-busy={busy}
          >
            {busy ? '...' : submitLabel}
          </button>
        </form>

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

        {mode === 'in' && (
          <p className="c">
            <button
              type="button"
              className="am__link"
              onClick={() => switchTo('verify')}
            >
              Have a verification code?
            </button>
          </p>
        )}

        {mode === 'verify' && (
          <button
            type="button"
            className="pill alt am__submit"
            onClick={resend}
            disabled={busy || resendSeconds > 0}
          >
            {resendSeconds > 0 ? `Resend code in ${resendSeconds}s` : 'Resend code'}
          </button>
        )}

        {(mode === 'forgot' || mode === 'reset' || mode === 'verify') && (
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
      </div>
    </div>,
    document.body
  );
}
