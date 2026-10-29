import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { api } from './api';
import { getSupabaseClient } from './authClient';
import { TEXT } from './content.ts';

type AuthMode = 'in' | 'up' | 'verify' | null;
type AuthModalProps = {
  mode: AuthMode;
  setMode: (mode: AuthMode) => void;
  onLogin: () => void;
  authError: string;
};

/**
 * Sign In / Sign Up popup.
 *   mode:    'in' | 'up' | 'verify' | null   (null = closed)
 *   setMode: change the mode (pass null to close)
 *   onLogin: called after a successful login
 * Same API calls as before: /auth/login, /auth/register, /auth/verify, /auth/resend.
 */
export default function AuthModal({ mode, setMode, onLogin, authError }: AuthModalProps) {
  const [f, setF] = useState<Record<string, string>>({}), [er, setEr] = useState(''), [info, setInfo] = useState(''), [busy, setBusy] = useState(false);
  const firstField = useRef<HTMLInputElement | null>(null);
  const isOpen = !!mode;

  // Esc closes, page behind does not scroll while the popup is open
  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setMode(null);
    document.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.removeEventListener('keydown', onKey); document.body.style.overflow = prev; };
  }, [isOpen]);

  // every time the mode changes: clear the error and focus the first field
  useEffect(() => { if (isOpen) { setEr(authError || ''); firstField.current?.focus(); } }, [mode, authError]);

  if (!isOpen) return null;

  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });
  const switchTo = (m: AuthMode) => { setInfo(''); setMode(m); };

  const signInWithGoogle = async () => {
    setEr(''); setBusy(true);
    try {
      const { error } = await getSupabaseClient().auth.signInWithOAuth({
        provider: 'google',
        options: { redirectTo: window.location.origin },
      });
      if (error) throw error;
    } catch (x) {
      setEr(x.message);
      setBusy(false);
    }
  };

  const submit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    setEr(''); setBusy(true);
    try {
      if (mode === 'in') {
        const { token, refresh_token } = await api('/auth/login', { method: 'POST', body: { email: f.email, password: f.password } });
        localStorage.token = token; localStorage.refresh = refresh_token || '';
        onLogin();
      } else if (mode === 'up') {
        await api('/auth/register', { method: 'POST', body: { username: f.username, email: f.email, password: f.password } });
        setMode('verify'); setInfo('Enter the 6-digit code sent to your e-mail.');
      } else {
        await api('/auth/verify', { method: 'POST', body: { email: f.email, code: f.code } });
        setMode('in'); setInfo('Verified! Please sign in.');
      }
    } catch (x) { setEr(x.message); }
    finally { setBusy(false); }
  };

  const resend = () => api('/auth/resend', { method: 'POST', body: { email: f.email } }).then(() => setInfo('New code sent.')).catch(x => setEr(x.message));

  const submitLabel = mode === 'verify' ? 'Verify' : mode === 'in' ? TEXT.signIn : TEXT.signUp;

  return createPortal(
    <div className="am" onMouseDown={(e: React.MouseEvent<HTMLDivElement>) => e.target === e.currentTarget && setMode(null)}>
      <div className="am__panel" role="dialog" aria-modal="true" aria-label={submitLabel}>
        <div className="am__top">
          {mode === 'verify' ? (
            <h2 className="am__title">Verify</h2>
          ) : (
            <div className="am__tabs">
              <button type="button" className={'am__tab' + (mode === 'in' ? ' on' : '')} onClick={() => switchTo('in')}>{TEXT.signIn}</button>
              <button type="button" className={'am__tab' + (mode === 'up' ? ' on' : '')} onClick={() => switchTo('up')}>{TEXT.signUp}</button>
            </div>
          )}
          <button type="button" className="am__close" onClick={() => setMode(null)} aria-label="Close">×</button>
        </div>

        {mode !== 'verify' && (
          <>
            <button type="button" className="pill alt am__google" onClick={signInWithGoogle} disabled={busy}>
              <svg aria-hidden="true" viewBox="0 0 48 48"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5Z" /><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.74 7.18l7.73 6C44.43 38.03 46.98 31.8 46.98 24.55Z" /><path fill="#FBBC05" d="M10.53 28.59A14.4 14.4 0 0 1 9.75 24c0-1.59.27-3.13.76-4.59l-7.98-6.19A23.9 23.9 0 0 0 0 24c0 3.87.93 7.52 2.56 10.78l7.97-6.19Z" /><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.91-5.8l-7.73-6c-2.13 1.43-4.86 2.28-8.18 2.28-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48Z" /></svg>
              Continue with Google
            </button>
            <p className="am__or">or continue with e-mail</p>
          </>
        )}

        <form className="am__form" onSubmit={submit}>
          {mode === 'up' && <input ref={firstField} placeholder="Username" autoComplete="username" value={f.username || ''} onChange={set('username')} />}
          <input ref={mode === 'up' ? null : firstField} type="email" placeholder="E-mail" autoComplete="email" value={f.email || ''} onChange={set('email')} />
          {mode === 'verify'
            ? <input placeholder="6-digit code" inputMode="numeric" autoComplete="one-time-code" value={f.code || ''} onChange={set('code')} />
            : <input type="password" placeholder="Password" autoComplete={mode === 'up' ? 'new-password' : 'current-password'} value={f.password || ''} onChange={set('password')} />}

          {er && <p className="err">{er}</p>}
          {info && <p className="c">{info}</p>}

          <button type="submit" className="pill am__submit" disabled={busy}>{busy ? '...' : submitLabel}</button>
        </form>

        {mode !== 'verify' && <p className="c"><button type="button" className="am__link" onClick={() => switchTo('verify')}>Have a verification code?</button></p>}
        {mode === 'verify' && <button type="button" className="pill alt am__submit" onClick={resend}>Resend code</button>}
      </div>
    </div>,
    document.body
  );
}