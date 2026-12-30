import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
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

/* Floating ambient dust motes rendered inside the study lamp beam.
   Pure GPU-composited transforms & opacity — zero canvas or JS loop. */
const BEAM_MOTES = [
  { x: '34%', y: '18%', size: 3, dur: '8.5s', delay: '-1.2s', drift: '14px' },
  { x: '58%', y: '24%', size: 2.5, dur: '10s', delay: '-3.8s', drift: '-12px' },
  { x: '46%', y: '38%', size: 4, dur: '11.5s', delay: '-2.1s', drift: '16px' },
  { x: '66%', y: '44%', size: 3, dur: '9.2s', delay: '-5.4s', drift: '-18px' },
  { x: '29%', y: '52%', size: 3.5, dur: '12s', delay: '-0.6s', drift: '11px' },
  { x: '52%', y: '61%', size: 2.5, dur: '8.8s', delay: '-4.2s', drift: '-10px' },
  { x: '73%', y: '68%', size: 3, dur: '10.6s', delay: '-6.5s', drift: '-14px' },
  { x: '23%', y: '74%', size: 2.5, dur: '9.8s', delay: '-2.9s', drift: '13px' },
  { x: '42%', y: '80%', size: 3, dur: '11s', delay: '-7.1s', drift: '-9px' },
  { x: '61%', y: '84%', size: 2, dur: '9s', delay: '-1.8s', drift: '15px' },
];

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

/* Reusable hover effect: tilts subtly toward fine pointers and tracks
   a soft spotlight + illuminated border rim across cards. */
const MAX_TILT = 6;
const canFineHover = () =>
  typeof window !== 'undefined' &&
  window.matchMedia('(hover: hover) and (pointer: fine)').matches;

export const spot = {
  onMouseMove(e: React.MouseEvent<HTMLElement>) {
    if (!canFineHover()) return;
    const el = e.currentTarget;
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) return;
    const x = (e.clientX - r.left) / r.width;
    const y = (e.clientY - r.top) / r.height;

    el.style.setProperty('--mx', `${(x * 100).toFixed(2)}%`);
    el.style.setProperty('--my', `${(y * 100).toFixed(2)}%`);
    el.style.setProperty('--ry', `${((x - 0.5) * 2 * MAX_TILT).toFixed(2)}deg`);
    el.style.setProperty('--rx', `${((0.5 - y) * 2 * MAX_TILT).toFixed(2)}deg`);
  },

  onMouseLeave(e: React.MouseEvent<HTMLElement>) {
    const el = e.currentTarget;
    el.style.removeProperty('--rx');
    el.style.removeProperty('--ry');
  },
};

/* Tracks cursor position at the grid level so neighboring card borders
   catch a faint ambient glow (Linear / Raycast style). */
function handleGridPointerMove(e: React.MouseEvent<HTMLElement>) {
  if (!canFineHover()) return;
  const grid = e.currentTarget;
  const cards = grid.querySelectorAll<HTMLElement>('.lcardx');
  cards.forEach(card => {
    const rect = card.getBoundingClientRect();
    card.style.setProperty('--bx', `${e.clientX - rect.left}px`);
    card.style.setProperty('--by', `${e.clientY - rect.top}px`);
  });
}

function handleGridPointerLeave(e: React.MouseEvent<HTMLElement>) {
  const cards = e.currentTarget.querySelectorAll<HTMLElement>('.lcardx');
  cards.forEach(card => {
    card.style.removeProperty('--bx');
    card.style.removeProperty('--by');
  });
}

/* Reveals children with a smooth upward stagger when scrolled into view. */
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
      { threshold: 0.1, rootMargin: '0px 0px -6% 0px' }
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
  authError,
  recoveryError,
  onRecoveryEnd,
  initialAuthMode,
}: LandingProps) {
  const [modal, setModal] = useState<AuthMode>(
    () => initialAuthMode || (readSignupOtpDraft() ? 'verify' : null),
  );
  const [infoModal, setInfoModal] = useState<InfoPage | null>(null);
  const [lampOn, setLampOn] = useState(true);
  const [scrolled, setScrolled] = useState(false);

  const pageRef = useRef<HTMLDivElement | null>(null);
  const featuresRef = useRef<HTMLElement | null>(null);
  const previousInitialAuthMode = useRef(initialAuthMode);

  const openSignIn = () => setModal('in');

  /* Scroll-linked progress bar + subtle hero parallax depth (single rAF loop). */
  useEffect(() => {
    const pageEl = pageRef.current;
    if (!pageEl) return;

    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    let rafId = 0;

    const update = () => {
      rafId = 0;
      const y = window.scrollY || window.pageYOffset || 0;
      const maxScroll = Math.max(1, document.documentElement.scrollHeight - window.innerHeight);
      const progress = Math.min(1, Math.max(0, y / maxScroll));

      pageEl.style.setProperty('--scroll-p', progress.toFixed(4));
      setScrolled(y > 16);

      if (!reduceMotion) {
        const clampedY = Math.min(y, 700);
        const heroProgress = Math.min(1, clampedY / Math.max(360, window.innerHeight * 0.78));
        pageEl.style.setProperty('--hero-shift', `${(heroProgress * 36).toFixed(1)}px`);
        pageEl.style.setProperty('--hero-lamp-shift', `${(heroProgress * 18).toFixed(1)}px`);
        pageEl.style.setProperty('--hero-fade', (1 - heroProgress * 0.65).toFixed(3));
      } else {
        pageEl.style.setProperty('--hero-shift', '0px');
        pageEl.style.setProperty('--hero-lamp-shift', '0px');
        pageEl.style.setProperty('--hero-fade', '1');
      }
    };

    const onScroll = () => {
      if (!rafId) rafId = window.requestAnimationFrame(update);
    };

    update();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll, { passive: true });

    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
    };
  }, []);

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
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setInfoModal(null);
    };
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKey);
    };
  }, [infoModal]);

  const scrollToFeatures = () => {
    featuresRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const activeInfo = infoModal ? INFO_CONTENT[infoModal] : null;

  return (
    <div
      ref={pageRef}
      className={`lpage${lampOn ? ' is-lamp-on' : ' is-lamp-off'}`}
    >
      <header className={`lnav${scrolled ? ' is-scrolled' : ''}`}>
        <div className="lnav__inner">
          <button
            type="button"
            className="lnav__brand"
            onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
          >
            <span className="lnav__logo">
              <img src={lampImg} alt="" />
            </span>
            <span>StudyPath</span>
          </button>

          <div className="lnav__actions">
            <button
              type="button"
              className="lbtn lbtn--soft"
              onClick={() => setInfoModal('about')}
            >
              {ABOUT_LABEL}
            </button>
          </div>
        </div>
        <div className="lnav__progress" aria-hidden="true" />
      </header>

      <main className="lmain">
        {/* ---------- Full-viewport Dynamic Hero ---------- */}
        <section className="lhero" aria-label="Welcome to StudyPath">
          <div className="lhero__backdrop" aria-hidden="true">
            <div className="lhero__cone" />
            <div className="lhero__aura" />
            <div className="lhero__motes">
              {BEAM_MOTES.map((m, idx) => (
                <span
                  key={idx}
                  className="lhero__mote"
                  style={
                    {
                      left: m.x,
                      top: m.y,
                      width: `${m.size}px`,
                      height: `${m.size}px`,
                      '--dur': m.dur,
                      '--delay': m.delay,
                      '--drift': m.drift,
                    } as CustomCSSProperties
                  }
                />
              ))}
            </div>
          </div>

          <div className="lhero__content">
            <button
              type="button"
              className="lhero__lampBtn"
              onClick={() => setLampOn(on => !on)}
              aria-pressed={lampOn}
              aria-label={lampOn ? 'Switch off study light' : 'Switch on study light'}
              title={lampOn ? 'Switch off study light' : 'Switch on study light'}
            >
              <span className="lhero__lampRing" aria-hidden="true" />
              <img className="lhero__lamp" src={lampImg} alt="" />
              <span className="lhero__lampHint" aria-hidden="true">
                {lampOn ? 'Light on · click to dim' : 'Light off · click to illuminate'}
              </span>
            </button>

            <h1 className="lhero__title lhero__anim" style={{ '--d': '0.16s' } as CustomCSSProperties}>
              {HERO.title}
            </h1>
            <p className="lhero__lead lhero__anim" style={{ '--d': '0.3s' } as CustomCSSProperties}>
              {HERO.lead}
            </p>

            <div className="lhero__cta lhero__anim" style={{ '--d': '0.42s' } as CustomCSSProperties}>
              <button
                type="button"
                className="pill lcta-primary"
                onClick={() => setModal('up')}
              >
                <span>{TEXT.signUp}</span>
              </button>
              <button
                type="button"
                className="pill lsoft"
                onClick={openSignIn}
              >
                {TEXT.signIn}
              </button>
            </div>
          </div>

          <button
            type="button"
            className="lhero__scrollCue"
            onClick={scrollToFeatures}
            aria-label="Scroll to explore features"
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="m6 9 6 6 6-6" />
            </svg>
          </button>
        </section>

        {/* ---------- Full-bleed Explore With Us Band ---------- */}
        <section ref={featuresRef} className="lfeatures" aria-labelledby="lfeatures-heading">
          <div className="lfeatures__orb" aria-hidden="true" />
          <div className="lfeatures__inner">
            <Reveal className="lsechead">
              <h2 id="lfeatures-heading">{FEATURES_HEADING}</h2>
            </Reveal>

            <Reveal
              className="lgrid"
              onMouseMove={handleGridPointerMove}
              onMouseLeave={handleGridPointerLeave}
            >
              {FEATURES.map((f, i) => (
                <article
                  key={f.id}
                  className="lcardx tilt spot"
                  style={{ '--i': i } as CustomCSSProperties}
                  {...spot}
                >
                  <span className="lcardx__border" aria-hidden="true" />
                  <span className="lcardx__icon" aria-hidden="true">
                    <FeatureIcon name={f.icon} />
                  </span>
                  <h3 className="lcardx__title">{f.title}</h3>
                  <p className="lcardx__text">{f.text}</p>
                </article>
              ))}
            </Reveal>
          </div>
        </section>

        {/* ---------- Popular Courses Band ---------- */}
        <section className="lcourses" aria-labelledby="lcourses-heading">
          <div className="lcourses__inner">
            <Reveal className="lsechead">
              <h2 id="lcourses-heading">{TEXT.coursesHeading}</h2>
            </Reveal>

            <Reveal
              className="lgrid"
              onMouseMove={handleGridPointerMove}
              onMouseLeave={handleGridPointerLeave}
            >
              {GUEST_COURSES.map((c, i) => (
                <button
                  key={c.id}
                  type="button"
                  className="lcardx lcardx--course tilt spot"
                  style={{ '--i': i } as CustomCSSProperties}
                  onClick={openSignIn}
                  {...spot}
                >
                  <span className="lcardx__border" aria-hidden="true" />
                  <span className="lcardx__icon" aria-hidden="true">🎓</span>
                  <span className="lcardx__title">{c.title}</span>
                  <span className="lcardx__text">Sign in to explore</span>
                  <i className="lcardx__go" aria-hidden="true">→</i>
                </button>
              ))}
            </Reveal>
          </div>
        </section>
      </main>

      <AuthModal
        mode={modal}
        setMode={setModal}
        onLogin={onLogin}
        authError={authError}
        recoveryError={recoveryError}
        onRecoveryEnd={onRecoveryEnd}
      />

      <footer className="lfooter">
        <div className="lfooter__inner">
          <div className="lfooter__brand">
            <strong>StudyPath</strong>
            <p>Courses, notes, shared books, and AI study help — all in one calm place.</p>
          </div>

          <nav className="lfooter__col" aria-label="Footer navigation">
            <div className="lfooter__links">
              <button type="button" onClick={() => setInfoModal('terms')}>Terms &amp; Conditions</button>
              <button type="button" onClick={() => setInfoModal('privacy')}>Privacy Policy</button>
              <button type="button" onClick={() => setInfoModal('help')}>Help</button>
              <button type="button" onClick={() => setInfoModal('about')}>About Us</button>
            </div>
          </nav>
        </div>
      </footer>

      {activeInfo &&
        createPortal(
          <div
            className="am linfo-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby="linfo-title"
            onMouseDown={e => {
              if (e.target === e.currentTarget) setInfoModal(null);
            }}
          >
            <div className="am__panel">
              <div className="am__top">
                <h2 id="linfo-title" className="am__title">{activeInfo.title}</h2>
                <button
                  type="button"
                  className="am__close"
                  aria-label="Close"
                  onClick={() => setInfoModal(null)}
                >
                  ×
                </button>
              </div>
              <div className="linfo__body">
                {activeInfo.items.map(line => (
                  <p key={line}>{line}</p>
                ))}
              </div>
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}
