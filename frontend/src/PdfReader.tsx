import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as pdfjs from 'pdfjs-dist';
import 'pdfjs-dist/web/pdf_viewer.css';

type Point = { x: number; y: number };
type Mark =
  | { id: string; kind: 'highlight'; page: number; color: string; rects: { x: number; y: number; w: number; h: number }[] }
  | { id: string; kind: 'pen'; page: number; color: string; points: Point[] }
  | { id: string; kind: 'text' | 'comment'; page: number; color: string; x: number; y: number; text: string };
type Mode = 'select' | 'highlight' | 'pen' | 'text' | 'comment' | 'eraser';
type PdfDocument = Awaited<ReturnType<typeof pdfjs.getDocument>>['promise'] extends Promise<infer T> ? T : never;

const COLORS = ['#ffe36b', '#91e6b5', '#8fd5ff', '#ffaccc', '#c7a4ff'];
const markId = () => crypto.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;
const clamp = (v: number) => Math.max(0, Math.min(100, v));

function storageKey(file: string) { return `studypath:pdf-marks:${file}`; }
function loadMarks(file: string): Mark[] {
  try { return JSON.parse(localStorage.getItem(storageKey(file)) || '[]'); } catch { return []; }
}

function PdfPage({ doc, pageNumber, marks, query, mode, color, onAdd, onErase }: {
  doc: PdfDocument; pageNumber: number; marks: Mark[]; query: string; mode: Mode; color: string;
  onAdd: (mark: Mark) => void; onErase: (page: number, point: Point) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null), pageEl = useRef<HTMLDivElement>(null), drawing = useRef<Point[]>([]);
  const [text, setText] = useState<{ value: string; x: number; y: number; width: number; height: number }[]>([]);
  const [draft, setDraft] = useState<{ x: number; y: number; kind: 'text' | 'comment' } | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const page = await doc.getPage(pageNumber);
      const base = page.getViewport({ scale: 1.35 });
      const outputScale = window.devicePixelRatio || 1;
      const c = canvas.current;
      if (!c || cancelled) return;
      c.width = Math.floor(base.width * outputScale); c.height = Math.floor(base.height * outputScale);
      c.style.width = `${base.width}px`; c.style.height = `${base.height}px`;
      await page.render({ canvasContext: c.getContext('2d')!, viewport: base, transform: outputScale === 1 ? undefined : [outputScale, 0, 0, outputScale, 0, 0] }).promise;
      const content = await page.getTextContent();
      if (cancelled) return;
      const items = content.items.filter((i: any) => 'str' in i).map((i: any) => {
        const t = pdfjs.Util.transform(base.transform, i.transform);
        return { value: i.str as string, x: t[4], y: t[5] - Math.abs(t[3]), width: Math.max(2, i.width * base.scale), height: Math.max(8, Math.abs(t[3])) };
      });
      setText(items);
    })().catch(console.error);
    return () => { cancelled = true; };
  }, [doc, pageNumber]);

  const point = (e: React.PointerEvent): Point | null => {
    const r = pageEl.current?.getBoundingClientRect();
    if (!r) return null;
    return { x: clamp((e.clientX - r.left) / r.width * 100), y: clamp((e.clientY - r.top) / r.height * 100) };
  };
  const addHighlight = () => {
    const sel = window.getSelection(); const range = sel?.rangeCount ? sel.getRangeAt(0) : null; const page = pageEl.current;
    if (!range || !page || sel?.isCollapsed || !page.contains(range.commonAncestorContainer)) return;
    const pr = page.getBoundingClientRect();
    const rects = Array.from(range.getClientRects()).map(r => ({ x: clamp((r.left - pr.left) / pr.width * 100), y: clamp((r.top - pr.top) / pr.height * 100), w: clamp(r.width / pr.width * 100), h: clamp(r.height / pr.height * 100) })).filter(r => r.w > 0 && r.h > 0);
    if (rects.length) onAdd({ id: markId(), kind: 'highlight', page: pageNumber, color, rects });
    sel?.removeAllRanges();
  };
  const finishDraft = (value: string) => { if (!draft) return; if (value.trim()) onAdd({ id: markId(), kind: draft.kind, page: pageNumber, color, x: draft.x, y: draft.y, text: value.trim() }); setDraft(null); };
  const down = (e: React.PointerEvent) => {
    const p = point(e); if (!p) return;
    if (mode === 'pen') { drawing.current = [p]; (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId); }
    if (mode === 'text' || mode === 'comment') setDraft({ ...p, kind: mode });
    if (mode === 'eraser') onErase(pageNumber, p);
  };
  const up = () => { if (mode === 'pen' && drawing.current.length > 1) onAdd({ id: markId(), kind: 'pen', page: pageNumber, color, points: drawing.current }); drawing.current = []; };
  const q = query.trim().toLocaleLowerCase();
  return <section className="pdf-page" ref={pageEl} data-page={pageNumber}>
    <canvas ref={canvas} />
    <div className="pdf-text-layer" aria-label={`Text on page ${pageNumber}`}>{text.map((item, i) => <span key={i} className={q && item.value.toLowerCase().includes(q) ? 'pdf-hit' : ''} style={{ left: item.x, top: item.y, width: item.width, height: item.height }}>{item.value}</span>)}</div>
    <svg className={'pdf-ink pdf-ink--' + mode} viewBox="0 0 100 100" preserveAspectRatio="none" onPointerDown={down} onPointerMove={e => { if (mode === 'pen' && drawing.current.length) { const p = point(e); if (p) drawing.current.push(p); } }} onPointerUp={up}>
      {marks.map(m => m.kind === 'highlight' ? m.rects.map((r, i) => <rect key={`${m.id}-${i}`} x={r.x} y={r.y} width={r.w} height={r.h} fill={m.color} fillOpacity=".48" />)
        : m.kind === 'pen' ? <polyline key={m.id} points={m.points.map(p => `${p.x},${p.y}`).join(' ')} fill="none" stroke={m.color} strokeWidth=".35" strokeLinecap="round" strokeLinejoin="round" /> : null)}
    </svg>
    {marks.filter((m): m is Extract<Mark, { kind: 'text' | 'comment' }> => m.kind === 'text' || m.kind === 'comment').map(m => <div key={m.id} className={'pdf-note pdf-note--' + m.kind} style={{ left: `${m.x}%`, top: `${m.y}%`, color: m.color }} title={m.kind === 'comment' ? m.text : undefined}>{m.kind === 'comment' ? '💬' : m.text}</div>)}
    {draft && <textarea className="pdf-draft" autoFocus style={{ left: `${draft.x}%`, top: `${draft.y}%` }} placeholder={draft.kind === 'comment' ? 'Write a comment…' : 'Write text…'} onBlur={e => finishDraft(e.target.value)} onKeyDown={e => { if (e.key === 'Escape') setDraft(null); if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); finishDraft(e.currentTarget.value); } }} />}
    {mode === 'highlight' && <button className="pdf-highlight-action" onClick={addHighlight}>Highlight selected text</button>}
  </section>;
}

export function PdfReader({ src, fileName }: { src: string; fileName: string }) {
  const [doc, setDoc] = useState<PdfDocument | null>(null), [error, setError] = useState(''), [mode, setMode] = useState<Mode>('select'), [color, setColor] = useState(COLORS[0]), [query, setQuery] = useState('');
  const [marks, setMarks] = useState<Mark[]>(() => loadMarks(fileName));
  useEffect(() => { setMarks(loadMarks(fileName)); }, [fileName]);
  useEffect(() => { localStorage.setItem(storageKey(fileName), JSON.stringify(marks)); }, [fileName, marks]);
  useEffect(() => {
    let live = true;
    pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).toString();
    pdfjs.getDocument(src).promise.then(d => { if (live) setDoc(d); }).catch(() => { if (live) setError('This PDF could not be opened. Download it and try again.'); });
    return () => { live = false; };
  }, [src]);
  const pageMarks = (n: number) => marks.filter(m => m.page === n);
  const add = (m: Mark) => setMarks(old => [...old, m]);
  const erase = (page: number, p: Point) => setMarks(old => old.filter(m => {
    if (m.page !== page) return true;
    if (m.kind === 'highlight') return !m.rects.some(r => p.x >= r.x && p.x <= r.x + r.w && p.y >= r.y && p.y <= r.y + r.h);
    if (m.kind === 'pen') return !m.points.some(x => Math.hypot(x.x - p.x, x.y - p.y) < 3);
    return Math.hypot(m.x - p.x, m.y - p.y) > 4;
  }));
  const tools: [Mode, string, string][] = [['select', '↖', 'Select text'], ['highlight', '▰', 'Highlight selected text'], ['pen', '✎', 'Draw with pen'], ['text', 'T', 'Add text box'], ['comment', '💬', 'Add comment'], ['eraser', '⌫', 'Erase annotation']];
  const matches = useMemo(() => query ? document.querySelectorAll('.pdf-hit').length : 0, [query, doc]);
  return <div className="pdf-reader">
    <div className="pdf-tools" role="toolbar" aria-label="PDF annotation tools">
      {tools.map(([id, icon, label]) => <button key={id} className={mode === id ? 'on' : ''} aria-pressed={mode === id} title={label} onClick={() => setMode(id)}>{icon}<span>{label}</span></button>)}
      <span className="pdf-colors" aria-label="Annotation colour">{COLORS.map(c => <button key={c} className={color === c ? 'on' : ''} style={{ backgroundColor: c }} aria-label={`Use ${c}`} onClick={() => setColor(c)} />)}</span>
      <label className="pdf-search">⌕ <input value={query} onChange={e => setQuery(e.target.value)} placeholder="Search in PDF" aria-label="Search in PDF" />{query && <small>{matches} matches</small>}</label>
      <button className="pdf-clear" onClick={() => { if (window.confirm('Remove all annotations from this PDF?')) setMarks([]); }}>Clear marks</button>
    </div>
    {error && <p className="err">{error}</p>}
    {!doc && !error && <p className="c pdf-loading">Loading PDF…</p>}
    <div className="pdf-pages">{doc && Array.from({ length: doc.numPages }, (_, i) => <PdfPage key={i + 1} doc={doc} pageNumber={i + 1} marks={pageMarks(i + 1)} query={query} mode={mode} color={color} onAdd={add} onErase={erase} />)}</div>
  </div>;
}