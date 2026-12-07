import React, { useCallback, useEffect, useRef, useState } from 'react';
import AuthModal from './AuthModal.tsx';
import { TEXT, GUEST_COURSES, HERO, ABOUT_LABEL, FEATURES, FEATURES_HEADING } from './content.ts';
import lampImg from './assets/lamp_final.png';
import './landing.css';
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

const FEATURE_PATHS: Record<string, string[]> = {
  courses: ['M22 10 12 5 2 10l10 5 10-5z', 'M6 12v5c3 2 9 2 12 0v-5'],
  notes: [
    'M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z',
    'M14 3v5h5',
    'M9 13h6',
    'M9 17h6',
  ],
  books: [
    'M2 4h6a4 4 0 0 1 4 4v13a3 3 0 0 0-3-3H2z',
    'M22 4h-6a4 4 0 0 0-4 4v13a3 3 0 0 1 3-3h7z',
  ],
  research: [
    'M9 3h6',
    'M10 3v6L4.5 19a1.5 1.5 0 0 0 1.3 2.2h12.4a1.5 1.5 0 0 0 1.3-2.2L14 9V3',
    'M7.5 14h9',
  ],
  assistant: [
    'M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z',
    'M19 16l.7 1.8 1.8.7-1.8.7L19 21l-.7-1.8-1.8-.7 1.8-.7z',
  ],
  messages: [
    'M21 11.5a8.4 8.4 0 0 1-9 8.4 9 9 0 0 1-3.6-.8L3 21l1.9-5.1A8.4 8.4 0 0 1 3.5 11.5 8.5 8.5 0 0 1 12 3a8.5 8.5 0 0 1 9 8.5Z',
    'M8 10.5h8',
    'M8 14h5',
  ],
};

function FeatureIcon({ name }: { name: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {(FEATURE_PATHS[name] || []).map(d => (
        <path key={d} d={d} />
      ))}
    </svg>
  );
}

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

type InfoPage = 'terms' | 'privacy' | 'help' | 'about';

const INFO_CONTENT: Record<InfoPage, { title: string; items: string[] }> = {
  terms: {
    title: 'Terms & Conditions',
    items: [
      'Use StudyPath for personal learning, course discussions, and organizing your own notes and study library.',
      'Only upload or share textbooks, papers, and notes that you have permission to share.',
      'Keep Q&A and study messages respectful; reported or abusive content may be removed.',
    ],
  },
  privacy: {
    title: 'Privacy Policy',
    items: [
      'Your personal notes, folders, and reading library stay private unless you choose to enable resource sharing.',
      'Messages and file requests are only visible to the participants involved.',
      'AI Study Assistant prompts are processed to generate study help—avoid sharing sensitive personal information.',
    ],
  },
  help: {
    title: 'Help',
    items: [
      'Sign up or sign in to access Courses, Notes, Books, Research papers, Messages, and the AI Study Assistant.',
      'Use Resource Sharing in your Profile to let classmates discover books or papers in your library.',
      'Need account recovery? Click Sign In and choose Forgot password to reset it via email.',
    ],
  },
  about: {
    title: 'About Us',
    items: [
      'StudyPath brings courses, playlist Q&A, structured notes, research libraries, peer book sharing, and an AI tutor into one calm workspace.',
      'Built for focused revision—from daily study to-dos to late-night exam prep.',
    ],
  },
};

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
  const [infoModal, setInfoModal] = useState<InfoPage | null>(null);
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

  useEffect(() => {
    if (!infoModal) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setInfoModal(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [infoModal]);

  const activeInfo = infoModal ? INFO_CONTENT[infoModal] : null;

  return (
    <div className="lpage">
      <header className="lnav">
        <div className="lnav__inner">
          <button type="button" className="lnav__brand" onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}>
            <span className="lnav__logo"><img src={lampImg} alt="" /></span>
            StudyPath
          </button>

          <button type="button" className="lbtn lbtn--soft" onClick={() => setInfoModal('about')}>
            {ABOUT_LABEL}
          </button>
        </div>
      </header>

      <div className="landing">
        <section className="lhero">
          <div className="lhero__cone" aria-hidden="true" />
          <img className="lhero__lamp" src={lampImg} alt="" />

          <h1 className="lhero__title">{HERO.title}</h1>
          <p className="lhero__lead">{HERO.lead}</p>

          <div className="lhero__cta">
            <button type="button" className="pill" onClick={() => setModal('up')}>{TEXT.signUp}</button>
            <button type="button" className="pill lsoft" onClick={openSignIn}>{TEXT.signIn}</button>
          </div>
        </section>

        <section className="lfeatures">
          <Reveal className="lsechead">
            <h2>{FEATURES_HEADING}</h2>
          </Reveal>

          <Reveal className="lgrid">
            {FEATURES.map((f, i) => (
              <article
                key={f.id}
                className="lcardx tilt spot"
                style={{ '--i': i } as CustomCSSProperties}
                {...spot}
              >
                <span className="lcardx__icon" aria-hidden="true"><FeatureIcon name={f.icon} /></span>
                <h3 className="lcardx__title">{f.title}</h3>
                <p className="lcardx__text">{f.text}</p>
              </article>
            ))}
          </Reveal>
        </section>

        <section className="lcourses">
          <Reveal className="lsechead">
            <h2>{TEXT.coursesHeading}</h2>
          </Reveal>

          <Reveal className="lgrid">
            {GUEST_COURSES.map((c, i) => (
              <button
                key={c.id}
                type="button"
                className="lcardx lcardx--course tilt spot"
                style={{ '--i': i } as CustomCSSProperties}
                onClick={openSignIn}
                {...spot}
              >
                <span className="lcardx__icon" aria-hidden="true">🎓</span>
                <span className="lcardx__title">{c.title}</span>
                <span className="lcardx__text">Sign in to explore</span>
                <i className="lcardx__go" aria-hidden="true">→</i>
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

      <footer className="lfooter">
        <div className="lfooter__inner">
          <div className="lfooter__brand">
            <strong>StudyPath</strong>
            <p>Courses, notes, shared books, and AI study help — all in one calm place.</p>
          </div>

          <div className="lfooter__col">
            <div className="lfooter__links">
              <button type="button" onClick={() => setInfoModal('terms')}>Terms &amp; Conditions</button>
              <button type="button" onClick={() => setInfoModal('privacy')}>Privacy Policy</button>
              <button type="button" onClick={() => setInfoModal('help')}>Help</button>
              <button type="button" onClick={() => setInfoModal('about')}>About Us</button>
            </div>
          </div>
        </div>
      </footer>

      {activeInfo && (
        <div
          className="am"
          role="dialog"
          aria-modal="true"
          aria-label={activeInfo.title}
          onMouseDown={e => { if (e.target === e.currentTarget) setInfoModal(null); }}
        >
          <div className="am__panel">
            <div className="am__top">
              <h2 className="am__title">{activeInfo.title}</h2>
              <button type="button" className="am__close" aria-label="Close" onClick={() => setInfoModal(null)}>×</button>
            </div>
            <div className="linfo__body">
              {activeInfo.items.map(line => <p key={line}>{line}</p>)}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}