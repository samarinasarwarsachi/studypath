// PATH: StudyPath/frontend/src/GifPicker.tsx  (replace the whole file)
import React, { useEffect, useRef, useState } from 'react';
import { api } from './api';
import { msgOf } from './shared';
import { Dots } from './Dots';
import { Icon } from './icons';

type Gif = { id: string; title: string; preview: string; url: string; w: number; h: number };

/* The same quick categories Messenger and Facebook show above the GIFs. "Trending" is the default. */
const CATEGORIES: Array<[string, string]> = [
  ['Trending', ''], ['Happy', 'happy'], ['Excited', 'excited'], ['Love', 'love'], ['LOL', 'lol'],
  ['Thumbs up', 'thumbs up'], ['Yes', 'yes'], ['No', 'no'], ['OMG', 'omg'], ['Sad', 'sad'],
  ['Angry', 'angry'], ['Thanks', 'thank you'], ['Hug', 'hug'], ['Dance', 'dance'],
  ['Good luck', 'good luck'], ['Congrats', 'congratulations'], ['Studying', 'studying'], ['Exam', 'exam'],
];

/** Search GIFs through our own server (/gifs), so the GIPHY key is never exposed in the browser. */
export function GifPicker({ onPick }: { onPick: (g: Gif) => void }) {
  const [q, setQ] = useState('');
  const [cat, setCat] = useState('Trending');
  const [items, setItems] = useState<Gif[]>([]);
  const [next, setNext] = useState(0);
  const [busy, setBusy] = useState(true);
  const [err, setErr] = useState('');
  const run = useRef(0);
  const chipsRef = useRef<HTMLDivElement>(null);

  const load = async (term: string, pos: number, append: boolean) => {
    const id = ++run.current;
    setBusy(true);
    setErr('');
    try {
      const r: any = await api('/gifs?' + new URLSearchParams({ q: term, pos: String(pos) }).toString());
      if (id !== run.current) return;
      setItems((old) => (append ? [...old, ...(r.items || [])] : r.items || []));
      setNext(r.next ?? pos + 24);
    } catch (e) {
      if (id === run.current) { setItems([]); setErr(msgOf(e)); }
    }
    if (id === run.current) setBusy(false);
  };

  useEffect(() => {
    const t = setTimeout(() => load(q.trim(), 0, false), q ? 350 : 0);
    return () => clearTimeout(t);
  }, [q]);

  const chooseCat = (label: string, term: string) => {
    setCat(label);
    setQ(term);
  };
  const scrollChips = (dir: number) => chipsRef.current?.scrollBy({ left: dir * 160, behavior: 'smooth' });
  const notSetUp = /not set up/i.test(err);

  return (
    <div className="m-gif" role="dialog" aria-label="Choose a GIF">
      <div className="m-gif__search">
        <Icon n="search" s={16} />
        <input autoFocus value={q} placeholder="Search GIPHY" aria-label="Search GIFs"
          onChange={(e) => { setQ(e.target.value); setCat(e.target.value ? '' : 'Trending'); }} />
        {q && <button className="m-gif__clear" aria-label="Clear search" onClick={() => chooseCat('Trending', '')}><Icon n="x" s={14} /></button>}
      </div>

      <div className="m-gif__cats">
        <button className="m-gif__arrow" aria-label="Scroll categories left" onClick={() => scrollChips(-1)}><Icon n="down" s={16} className="l" /></button>
        <div className="m-gif__chips" ref={chipsRef} role="tablist">
          {CATEGORIES.map(([label, term]) => (
            <button key={label} role="tab" aria-selected={cat === label} className={cat === label ? 'on' : ''} onClick={() => chooseCat(label, term)}>
              {label}
            </button>
          ))}
        </div>
        <button className="m-gif__arrow" aria-label="Scroll categories right" onClick={() => scrollChips(1)}><Icon n="down" s={16} className="r" /></button>
      </div>

      <div className="m-gif__scroll">
        <div className="m-gif__grid">
          {items.map((g) => (
            <button key={g.id} className="m-gif__item" title={g.title} onClick={() => onPick(g)}
              style={{ aspectRatio: g.w && g.h ? `${g.w} / ${g.h}` : undefined }}>
              <img src={g.preview} alt={g.title || 'GIF'} loading="lazy" />
            </button>
          ))}
          {busy && items.length === 0 && Array.from({ length: 9 }, (_, i) => (
            <span key={i} className="m-gif__skel" style={{ height: 70 + ((i * 37) % 60) }} aria-hidden="true" />
          ))}
        </div>
        {!busy && !err && items.length === 0 && <p className="m-gif__msg">No GIFs found. Try another word.</p>}
        {err && (
          <div className="m-gif__msg">
            <b>{notSetUp ? 'GIF search is not set up yet' : err}</b>
            {notSetUp && <small>Add a free GIPHY key as GIPHY_API_KEY in backend/.env and restart the backend.</small>}
          </div>
        )}
        {!busy && items.length >= 24 && (
          <button className="m-gif__more" onClick={() => load(q.trim(), next, true)}>Show more</button>
        )}
        {busy && items.length > 0 && <p className="m-gif__msg">Loading<Dots /></p>}
      </div>
      <small className="m-gif__credit">Powered by GIPHY</small>
    </div>
  );
}
export type { Gif };