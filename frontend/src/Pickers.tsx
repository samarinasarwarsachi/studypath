// Date and time pickers in the site theme (replace the browser's own pop-ups).
import React, { useEffect, useRef, useState } from 'react';

const pad = (n: number) => String(n).padStart(2, '0');
const toIso = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const fromIso = (iso: string) => { const [y, m, d] = iso.split('-').map(Number); return new Date(y, m - 1, d); };

/* open / close a panel; closes on outside click or Escape */
function usePanel() {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); } };
    document.addEventListener('mousedown', down);
    window.addEventListener('keydown', key, true);
    return () => { document.removeEventListener('mousedown', down); window.removeEventListener('keydown', key, true); };
  }, [open]);
  return { open, setOpen, box };
}

export function DatePicker({ id, value, min, onChange }: { id: string; value: string; min: string; onChange: (v: string) => void }) {
  const { open, setOpen, box } = usePanel();
  const [month, setMonth] = useState(() => fromIso(value || min));
  const first = new Date(month.getFullYear(), month.getMonth(), 1);
  const days = Array.from({ length: 42 }, (_, i) =>
    new Date(first.getFullYear(), first.getMonth(), 1 - ((first.getDay() + 6) % 7) + i));
  const shift = (n: number) => setMonth(new Date(first.getFullYear(), first.getMonth() + n, 1));
  const pick = (iso: string) => { onChange(iso); setOpen(false); };

  return (
    <div className="pk" ref={box}>
      <button id={id} type="button" className="pk-field" aria-expanded={open}
        onClick={() => { setMonth(fromIso(value || min)); setOpen(!open); }}>
        <span>{value ? value.split('-').reverse().join('/') : 'Pick a date'}</span>
        <span aria-hidden="true">📅</span>
      </button>
      {open && (
        <div className="pk-panel">
          <div className="pk-bar">
            <button type="button" className="pk-arrow" aria-label="Previous month" onClick={() => shift(-1)}>‹</button>
            <b>{first.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })}</b>
            <button type="button" className="pk-arrow" aria-label="Next month" onClick={() => shift(1)}>›</button>
          </div>
          <div className="pk-grid">
            {['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'].map(w => <small key={w}>{w}</small>)}
            {days.map(d => {
              const iso = toIso(d);
              return (
                <button key={iso} type="button" disabled={iso < min} aria-label={d.toDateString()}
                  className={`pk-day${iso === value ? ' on' : ''}${d.getMonth() !== first.getMonth() ? ' out' : ''}`}
                  onClick={() => pick(iso)}>
                  {d.getDate()}
                </button>
              );
            })}
          </div>
          <button type="button" className="pill sm" onClick={() => pick(min)}>Today</button>
        </div>
      )}
    </div>
  );
}

const split = (v: string) => {
  if (!v) return { h: '', m: '', pm: false };
  const [h, m] = v.split(':').map(Number);
  return { h: pad(h % 12 || 12), m: pad(m), pm: h >= 12 };
};
const join = (h: string, m: string, pm: boolean) => {
  const hour = Number(h);
  const min = Number(m || 0);
  if (!h || hour < 1 || hour > 12 || min > 59) return '';
  return `${pad((hour % 12) + (pm ? 12 : 0))}:${pad(min)}`;
};

/** value is "HH:MM" (24 h) or "" for no time */
export function TimePicker({ id, value, onChange }: { id: string; value: string; onChange: (v: string) => void }) {
  const { open, setOpen, box } = usePanel();
  const [t, setT] = useState(() => split(value));
  const sent = useRef(value);
  const minutes = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (value !== sent.current) { sent.current = value; setT(split(value)); }
  }, [value]);

  const update = (patch: Partial<typeof t>) => {
    const next = { ...t, ...patch };
    setT(next);
    sent.current = join(next.h, next.m, next.pm);
    onChange(sent.current);
  };
  const digits = (s: string, max: number) => {
    const d = s.replace(/\D/g, '').slice(-2);
    return Number(d) > max ? d.slice(-1) : d;
  };
  // typing "a" or "p" switches AM / PM
  const onKey = (e: React.KeyboardEvent) => {
    const k = e.key.toLowerCase();
    if (k === 'a' || k === 'p') { e.preventDefault(); update({ pm: k === 'p' }); }
  };
  const column = (label: string, items: string[], current: string, choose: (v: string) => void) => (
    <div className="pk-col" role="group" aria-label={label}>
      <small>{label}</small>
      {items.map(v => (
        <button key={v} type="button" className={`pk-day${v === current ? ' on' : ''}`} onClick={() => choose(v)}>{v}</button>
      ))}
    </div>
  );

  return (
    <div className="pk" ref={box}>
      <div className="pk-time">
        <input id={id} inputMode="numeric" aria-label="Hour" placeholder="--" value={t.h}
          onFocus={e => e.target.select()} onKeyDown={onKey}
          onChange={e => {
            const h = digits(e.target.value, 12);
            update({ h });
            if (h.length === 2 || Number(h) > 1) minutes.current?.focus();
          }} />
        <b>:</b>
        <input ref={minutes} inputMode="numeric" aria-label="Minute" placeholder="--" value={t.m}
          onFocus={e => e.target.select()} onKeyDown={onKey}
          onChange={e => update({ m: digits(e.target.value, 59) })}
          onBlur={() => { if (t.m.length === 1) update({ m: pad(Number(t.m)) }); }} />
        <div className="pk-ampm" role="group" aria-label="AM or PM">
          <button type="button" className={t.pm ? '' : 'on'} aria-pressed={!t.pm} onClick={() => update({ pm: false })}>AM</button>
          <button type="button" className={t.pm ? 'on' : ''} aria-pressed={t.pm} onClick={() => update({ pm: true })}>PM</button>
        </div>
        <button type="button" className="pk-clock" aria-label="Choose from list" aria-expanded={open} onClick={() => setOpen(!open)}>🕒</button>
      </div>
      {open && (
        <div className="pk-panel">
          <div className="pk-cols">
            {column('Hour', Array.from({ length: 12 }, (_, i) => pad(i + 1)), t.h, h => update({ h, m: t.m || '00' }))}
            {column('Minute', Array.from({ length: 12 }, (_, i) => pad(i * 5)), t.m, m => update({ m, h: t.h || '12' }))}
          </div>
          <div className="pk-acts">
            <button type="button" className="pill sm alt" onClick={() => { update({ h: '', m: '' }); setOpen(false); }}>Clear</button>
            <button type="button" className="pill sm" onClick={() => setOpen(false)}>Done</button>
          </div>
        </div>
      )}
    </div>
  );
}