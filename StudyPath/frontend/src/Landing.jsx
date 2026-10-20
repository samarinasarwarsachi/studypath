import React, { useEffect, useRef, useState } from 'react';
import AuthModal from './AuthModal.jsx';
import { TITLE, TAGLINE, TEXT, GOALS, GUEST_COURSES } from './content.js';

/* ------------------------------------------------------------------
   Reusable hover effect: put {...spot} and className="tilt spot" on any
   card. It tilts toward the mouse and a soft "lamp light" follows it.
   (Exported so the logged-in homepage can reuse it later.)
------------------------------------------------------------------ */
const MAX_TILT = 9; // degrees
export const spot = {
  onMouseMove(e) {
    const el = e.currentTarget, r = el.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
    el.style.setProperty('--mx', x * 100 + '%');
    el.style.setProperty('--my', y * 100 + '%');
    el.style.setProperty('--ry', (x - 0.5) * 2 * MAX_TILT + 'deg');
    el.style.setProperty('--rx', (0.5 - y) * 2 * MAX_TILT + 'deg');
  },
  onMouseLeave(e) {
    e.currentTarget.style.removeProperty('--rx');
    e.currentTarget.style.removeProperty('--ry');
  },
};

/* Fades its children in (one after another) when scrolled into view. */
export function Reveal({ as: Tag = 'div', className = '', children, ...rest }) {
  const ref = useRef(null), [shown, setShown] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el || !('IntersectionObserver' in window)) { setShown(true); return; }
    const io = new IntersectionObserver(([en]) => { if (en.isIntersecting) { setShown(true); io.disconnect(); } }, { threshold: 0.12 });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return <Tag ref={ref} className={`reveal${shown ? ' in' : ''} ${className}`.trim()} {...rest}>{children}</Tag>;
}

/* ------------------------------------------------------------------
   Guest landing page. `lamp` is the lamp illustration (passed in from
   Pages.jsx so it lives in one place).
------------------------------------------------------------------ */
export default function Landing({ onLogin, lamp, authError }) {
  const [modal, setModal] = useState(null); // null | 'in' | 'up' | 'verify'
  const openSignIn = () => setModal('in'); // goals and courses ask guests to sign in

  useEffect(() => { if (authError) setModal('in'); }, [authError]);

  return (
    <div className="landing">
      <header className="hero">
        <div className="hero__text">
          <h1 className="hero__title">{TITLE.map(w => <span key={w}>{w}</span>)}</h1>
          <p className="hero__tagline">{TAGLINE}</p>
          <div className="hero__cta">
            <button type="button" className="pill" onClick={() => setModal('in')}>{TEXT.signIn}</button>
            <button type="button" className="pill alt" onClick={() => setModal('up')}>{TEXT.signUp}</button>
          </div>
        </div>
        <div className="hero__art" aria-hidden="true"><div className="hero__lamp">{lamp}</div></div>
      </header>

      <Reveal as="section" className="goalcards" aria-label="Goals">
        {GOALS.map((g, i) => (
          <div key={g.id} type="button" className="gcard tilt spot" style={{ '--i': i }} onClick={openSignIn} {...spot}>
            <span className="gcard__icon">{g.icon}</span>
            <b className="gcard__label">{g.label}</b>
          </div>
        ))}
      </Reveal>

      <section className="courses">
        <Reveal className="courses__head"><h2 className="courses__title">{TEXT.coursesHeading}</h2></Reveal>
        <Reveal className="courses__grid">
          {GUEST_COURSES.map((c, i) => (
            <button key={c.id} type="button" className="ctile tilt spot" style={{ '--i': i }} onClick={openSignIn} {...spot}>
              <span>{c.title}</span><i aria-hidden="true">→</i>
            </button>
          ))}
        </Reveal>
      </section>

      <AuthModal mode={modal} setMode={setModal} onLogin={onLogin} authError={authError} />
    </div>
  );
}