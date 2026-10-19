import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { api } from './api';
import { TEXT } from './content.js';

/**
 * Sign In / Sign Up popup.
 *   mode:    'in' | 'up' | 'verify' | null   (null = closed)
 *   setMode: change the mode (pass null to close)
 *   onLogin: called after a successful login
 * Same API calls as before: /auth/login, /auth/register, /auth/verify, /auth/resend.
 */
export default function AuthModal({ mode, setMode, onLogin }) {
  const [f, setF] = useState({}), [er, setEr] = useState(''), [info, setInfo] = useState(''), [busy, setBusy] = useState(false);
  const firstField = useRef(null);
  const isOpen = !!mode;

  // Esc closes, page behind does not scroll while the popup is open
  useEffect(() => {
    if (!isOpen) return;
    const onKey = e => e.key === 'Escape' && setMode(null);
    document.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.removeEventListener('keydown', onKey); document.body.style.overflow = prev; };
  }, [isOpen]);

  // every time the mode changes: clear the error and focus the first field
  useEffect(() => { if (isOpen) { setEr(''); firstField.current?.focus(); } }, [mode]);

  if (!isOpen) return null;

  const set = k => e => setF({ ...f, [k]: e.target.value });
  const switchTo = m => { setInfo(''); setMode(m); };

  const submit = async e => {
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
    <div className="am" onMouseDown={e => e.target === e.currentTarget && setMode(null)}>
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