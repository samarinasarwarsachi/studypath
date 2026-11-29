
import React, { useCallback, useEffect, useRef, useState } from 'react';
import AuthModal from './AuthModal.tsx';
import { TITLE, TAGLINE, TEXT, GOALS, GUEST_COURSES } from './content.ts';
import { readSignupOtpDraft } from './authOtp';

type AuthMode =
  | 'in'
  | 'up'
  | 'verify'
  | 'forgot'
  | 'reset'
  | 'reset-link'
  | 'recovery-sent'
  | null;

type LandingProps = {
  onLogin: () => void;
  lamp: React.ReactNode;
  authError: string;
  recoveryError: string;
  onRecoveryEnd: () => void;
  initialAuthMode?: AuthMode;
};

type RevealProps = React.HTMLAttributes<HTMLElement> & {
  as?: 'div' | 'section';
};

type CustomCSSProperties = React.CSSProperties & {
  [key: `--${string}`]: string | number;
};

/* Reusable hover effect: tilts toward the mouse and follows the cursor
   with a soft lamp light. */
const MAX_TILT = 9;

export const spot = {
  onMouseMove(e: React.MouseEvent<HTMLElement>) {
    const el = e.currentTarget;
    const r = el.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width;
    const y = (e.clientY - r.top) / r.height;

    el.style.setProperty('--mx', x * 100 + '%');
    el.style.setProperty('--my', y * 100 + '%');
    el.style.setProperty('--ry', (x - 0.5) * 2 * MAX_TILT + 'deg');
    el.style.setProperty('--rx', (0.5 - y) * 2 * MAX_TILT + 'deg');
  },

  onMouseLeave(e: React.MouseEvent<HTMLElement>) {
    e.currentTarget.style.removeProperty('--rx');
    e.currentTarget.style.removeProperty('--ry');
  },
};

/* Fades its children in when scrolled into view. */
export function Reveal({
  as = 'div',
  className = '',
  children,
  ...rest
}: RevealProps) {
  const Tag: React.ElementType = as;
  const ref = useRef<HTMLElement | null>(null);
  const [shown, setShown] = useState(false);

  const setElement = useCallback((element: HTMLElement | null) => {
    ref.current = element;
  }, []);

  useEffect(() => {
    const el = ref.current;

    if (!el || !('IntersectionObserver' in window)) {
      setShown(true);
      return;
    }

    const io = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) {
          setShown(true);
          io.disconnect();
        }
      },
      { threshold: 0.12 }
    );

    io.observe(el);
    return () => io.disconnect();
  }, []);

  return React.createElement(
    Tag,
    {
      ...rest,
      ref: setElement,
      className: `reveal${shown ? ' in' : ''} ${className}`.trim(),
    },
    children
  );
}

/* Guest landing page. */
export default function Landing({
  onLogin,
  lamp,
  authError,
  recoveryError,
  onRecoveryEnd,
  initialAuthMode,
}: LandingProps) {
  const [modal, setModal] = useState<AuthMode>(
    () => initialAuthMode || (readSignupOtpDraft() ? 'verify' : null),
  );
  const previousInitialAuthMode = useRef(initialAuthMode);

  const openSignIn = () => setModal('in');

  useEffect(() => {
    if (authError && !initialAuthMode) setModal('in');
  }, [authError, initialAuthMode]);

  useEffect(() => {
    if (initialAuthMode) {
      setModal(initialAuthMode);
    } else if (previousInitialAuthMode.current) {
      setModal(current => current === 'reset-link' ? null : current);
    }
    previousInitialAuthMode.current = initialAuthMode;
  }, [initialAuthMode]);

  return (
    <div className="landing">
      <header className="hero">
        <div className="hero__text">
          <h1 className="hero__title">
            {TITLE.map(w => <span key={w}>{w}</span>)}
          </h1>

          <p className="hero__tagline">{TAGLINE}</p>

          <div className="hero__cta">
            <button
              type="button"
              className="pill"
              onClick={() => setModal('in')}
            >
              {TEXT.signIn}
            </button>

            <button
              type="button"
              className="pill alt"
              onClick={() => setModal('up')}
            >
              {TEXT.signUp}
            </button>
          </div>
        </div>

        <div className="hero__art">
          <div className="hero__orbit">
            {GOALS.map((g, i) => (
              <button
                key={g.id}
                type="button"
                className="horbit__item"
                style={{
                  '--oi': i,
                  '--ot': GOALS.length,
                } as CustomCSSProperties}
                onClick={openSignIn}
                aria-label={g.label}
                title={g.label}
              >
                <span className="horbit__icon">{g.icon}</span>
              </button>
            ))}

            <div className="horbit__lamp" aria-hidden="true">
              <span className="horbit__glow" />
              {lamp}
            </div>
          </div>
        </div>
      </header>

      <section className="courses">
        <Reveal className="courses__head">
          <h2 className="courses__title">{TEXT.coursesHeading}</h2>
        </Reveal>

        <Reveal className="courses__grid">
          {GUEST_COURSES.map((c, i) => (
            <button
              key={c.id}
              type="button"
              className="ctile tilt spot"
              style={{ '--i': i } as CustomCSSProperties}
              onClick={openSignIn}
              {...spot}
            >
              <span>{c.title}</span>
              <i aria-hidden="true">→</i>
            </button>
          ))}
        </Reveal>
      </section>

      <AuthModal
        mode={modal}
        setMode={setModal}
        onLogin={onLogin}
        authError={authError}
        recoveryError={recoveryError}
        onRecoveryEnd={onRecoveryEnd}
      />
    </div>
  );
}
