// PATH: StudyPath/frontend/src/PdfReader.tsx
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Dots } from './Dots';
import * as pdfjs from 'pdfjs-dist';
import 'pdfjs-dist/web/pdf_viewer.css';

type Point = { x: number; y: number };
type Rect = { x: number; y: number; w: number; h: number };
type Mark =
  | { id: string; kind: 'highlight'; page: number; color: string; rects: Rect[] }
  | { id: string; kind: 'pen'; page: number; color: string; points: Point[] }
  | { id: string; kind: 'text'; page: number; color: string; x: number; y: number; text: string }
  | { id: string; kind: 'note'; page: number; color: string; x: number; y: number; text: string; title?: string }
  | { id: string; kind: 'tape'; page: number; color: string; points: Point[] }
  | { id: string; kind: 'image'; page: number; x: number; y: number; dataUrl: string; width?: number; height?: number };
type Mode = 'select' | 'highlight' | 'pen' | 'text' | 'note' | 'tape' | 'eraser';
type ColorTarget = 'highlight' | 'pen' | 'text' | 'note';
type PenMark = Extract<Mark, { kind: 'pen' }> | Extract<Mark, { kind: 'tape' }>;
type Box = { w: number; h: number };
type PdfDocument = Awaited<ReturnType<typeof pdfjs.getDocument>['promise']>;
type TextItem = { value: string; x: number; y: number; width: number; height: number };

const COLORS = [
  '#ffe36b', '#91e6b5', '#8fd5ff', '#ffaccc', '#c7a4ff',
  '#ff6b6b', '#ff9f43', '#feca57', '#2ed573', '#1e90ff',
  '#5352ed', '#a55eea', '#ffffff', '#2f3542', '#000000',
];
const DEFAULT_FAVORITE_COLORS = ['#ffe36b', '#91e6b5', '#8fd5ff', '#ffaccc', '#c7a4ff', '#ff6b6b'];
const INITIAL_COLORS: Record<ColorTarget, string> = {
  highlight: COLORS[0],
  pen: COLORS[0],
  text: COLORS[0],
  note: '#fff2ad',
};
const markId = () => crypto.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;
const clamp = (v: number) => Math.max(0, Math.min(100, v));
const clampSize = (v: number) => Math.max(5, Math.min(80, v));
const PAGE_SCALE = 1.25;
const FALLBACK_PAGE_BOX: Box = { w: 765, h: 990 }; // US Letter @ 1.25x so pages never collapse to 0px while page 1 loads
// Set once when this file is loaded (the app loads it early, while idle), not on every open.
pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).toString();
const ERASER_RADIUS_PX = 10;   // how big the rubber is
const ERASER_STEP_PX = 3;      // strokes are cut into pieces about this long, so only the touched part disappears

const toPx = (p: Point, box: Box): Point => ({ x: p.x * box.w / 100, y: p.y * box.h / 100 });
function distToSegment(p: Point, a: Point, b: Point) {
  const dx = b.x - a.x, dy = b.y - a.y, len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}
/** Rub out only the part of a pen stroke under the eraser. Returns null when the eraser did not touch the stroke,
 *  otherwise the pieces of the stroke that are left (0, 1 or more strokes). */
function erasePen(mark: PenMark, position: Point, box: Box): PenMark[] | null {
  const c = toPx(position, box);
  const px = mark.points.map(p => toPx(p, box));
  let touched = px.length === 1 && Math.hypot(px[0].x - c.x, px[0].y - c.y) < ERASER_RADIUS_PX;
  for (let i = 0; i < px.length - 1 && !touched; i++) if (distToSegment(c, px[i], px[i + 1]) < ERASER_RADIUS_PX) touched = true;
  if (!touched) return null;
  const dense: Point[] = [];
  mark.points.forEach((a, i) => {
    dense.push(a);
    const b = mark.points[i + 1];
    if (!b) return;
    const steps = Math.floor(Math.hypot((b.x - a.x) * box.w / 100, (b.y - a.y) * box.h / 100) / ERASER_STEP_PX);
    for (let s = 1; s <= steps; s++) { const t = s / (steps + 1); dense.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }); }
  });
  const pieces: PenMark[] = [];
  let run: Point[] = [];
  const flush = () => { if (run.length > 1) pieces.push({ ...mark, id: markId(), points: run }); run = []; };
  for (const p of dense) {
    const q = toPx(p, box);
    if (Math.hypot(q.x - c.x, q.y - c.y) < ERASER_RADIUS_PX) flush(); else run.push(p);
  }
  flush();
  if (pieces.length === 1 && pieces[0].points.length === dense.length) return null; // nothing was actually removed
  return pieces;
}

/** The PDF that is open in the reader. Download reads the bytes from it, so nothing is downloaded a second time. */
let activeDoc: { src: string; doc: PdfDocument } | null = null;

function storageKey(file: string) { return `studypath:pdf-marks:${file}`; }
function splitSearchText(value: string, query: string): { value: string; match: boolean }[] {
  if (!query) return [{ value, match: false }];
  const parts: { value: string; match: boolean }[] = [];
  let cursor = 0;
  while (cursor < value.length) {
    const index = value.toLocaleLowerCase().indexOf(query, cursor);
    if (index < 0) break;
    if (index > cursor) parts.push({ value: value.slice(cursor, index), match: false });
    parts.push({ value: value.slice(index, index + query.length), match: true });
    cursor = index + query.length;
  }
  if (cursor < value.length) parts.push({ value: value.slice(cursor), match: false });
  return parts;
}

function loadMarks(file: string): Mark[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(storageKey(file)) || '[]');
    return Array.isArray(value) ? value as Mark[] : [];
  } catch {
    return [];
  }
}

function PdfPage({ doc, pageNumber, marks, query, mode, color, zoom, pageBox, forceRender, editable, activeNote, onSelectNote, onAdd, onEditText, onErase, onEraseStart, onEraseEnd, onMoveNote, onMoveImage, onResizeImage, onSearchResults }: {
  doc: PdfDocument; pageNumber: number; marks: Mark[]; query: string; mode: Mode; color: string; zoom: number;
  pageBox: Box | null; forceRender: boolean; editable: boolean; activeNote: string | null; onSelectNote: (id: string | null) => void;
  onAdd: (mark: Mark) => void; onEditText: (id: string, text: string) => void; onErase: (page: number, point: Point, box: Box) => void;
  onEraseStart: () => void; onEraseEnd: () => void;
  onMoveNote: (id: string, x: number, y: number, finish?: boolean) => void;
  onMoveImage: (id: string, x: number, y: number, finish?: boolean) => void;
  onResizeImage: (id: string, width: number, height: number, finish?: boolean) => void;
  onSearchResults: (page: number, matches: number) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const pageEl = useRef<HTMLDivElement>(null);
  const textLayerEl = useRef<HTMLDivElement>(null);
  const drawing = useRef<Point[]>([]);
  const erasing = useRef(false);
  const frame = useRef(0);
  const draftFinished = useRef(false);
  const renderedScaleRef = useRef<number | null>(null);
  const renderedDocRef = useRef<PdfDocument | null>(null);
  const [live, setLive] = useState<Point[]>([]);          // the stroke being drawn right now (shown while the mouse is still down)
  const [near, setNear] = useState(pageNumber === 1);    // page 1 starts immediately; others render only when near the screen
  const active = near || forceRender;
  const [text, setText] = useState<TextItem[]>([]);
  const [viewportSize, setViewportSize] = useState({ width: 0, height: 0, scale: 1 });
  const [availableWidth, setAvailableWidth] = useState(0);
  const [draft, setDraft] = useState<{ x: number; y: number; kind: 'text'; id?: string; text?: string } | null>(null);
  const [selection, setSelection] = useState<{ text: string; left: number; top: number } | null>(null);
  const [copyError, setCopyError] = useState(false);
  const [drawn, setDrawn] = useState(false);
  const noteDrag = useRef<{ id: string; startX: number; startY: number; moved: boolean } | null>(null);
  const imageDrag = useRef<{ id: string; startX: number; startY: number; x: number; y: number } | null>(null);
  const imageResize = useRef<{ id: string; startX: number; startY: number; width: number; height: number } | null>(null);
  const suppressNoteClick = useRef(false);

  useEffect(() => {
    const el = pageEl.current;
    if (!el || pageNumber === 1 || !pageBox) return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) setNear(true);
    }, { root: el.closest('.pdf-pages'), rootMargin: '400px 0px' });
    observer.observe(el);
    return () => observer.disconnect();
  }, [pageBox, pageNumber]);
  useEffect(() => () => { if (frame.current) cancelAnimationFrame(frame.current); }, []);

  useEffect(() => {
    const container = pageEl.current?.parentElement;
    if (!container) return;
    // Measure immediately so Page 1 starts rendering without waiting for ResizeObserver.
    if (container.clientWidth > 0) {
      setAvailableWidth(previous => previous === container.clientWidth ? previous : container.clientWidth);
    }
    let resizeTimer = 0;
    const observer = new ResizeObserver(entries => {
      const width = entries[0]?.contentRect.width ?? 0;
      // Ignore transient 0px measurements (e.g. while minimizing) so visible pages are never wiped.
      if (width <= 0) return;
      window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => {
        setAvailableWidth(previous => Math.abs(previous - width) < 2 ? previous : width);
      }, 150);
    });
    observer.observe(container);
    return () => {
      window.clearTimeout(resizeTimer);
      observer.disconnect();
    };
  }, []);

  useEffect(() => {
    if (!active || availableWidth <= 0) return;
    let cancelled = false;
    let renderTask: ReturnType<Awaited<ReturnType<typeof doc.getPage>>['render']> | undefined;
    (async () => {
      const page = await doc.getPage(pageNumber);
      if (cancelled) return;
      const baseWidth = page.getViewport({ scale: PAGE_SCALE }).width;
      const fitScale = availableWidth > 0
        ? Math.min(1, availableWidth / baseWidth)
        : 1;
      const targetScale = PAGE_SCALE * zoom * fitScale;
      // Skip re-rendering if the effective scale didn't change (e.g. maximizing/restoring on wide screens).
      if (
        renderedDocRef.current === doc &&
        renderedScaleRef.current !== null &&
        Math.abs(renderedScaleRef.current - targetScale) < 0.005
      ) {
        return;
      }
      const viewport = page.getViewport({ scale: targetScale });
      const outputScale = Math.min(window.devicePixelRatio || 1, 2); // sharper than 2x only costs time
      const currentCanvas = canvas.current;
      if (!currentCanvas || cancelled) return;

      // Render into an offscreen buffer first so resizing/maximizing never flashes the visible page blank white.
      const buffer = document.createElement('canvas');
      buffer.width = Math.floor(viewport.width * outputScale);
      buffer.height = Math.floor(viewport.height * outputScale);
      const bufferCtx = buffer.getContext('2d');
      if (!bufferCtx) throw new Error('Canvas is not available for PDF rendering.');

      renderTask = page.render({
        canvasContext: bufferCtx,
        viewport,
        transform: outputScale === 1 ? undefined : [outputScale, 0, 0, outputScale, 0, 0],
      });
      await renderTask.promise;
      if (cancelled) return;

      // Swap the completed frame onto the visible canvas in one paint.
      currentCanvas.width = buffer.width;
      currentCanvas.height = buffer.height;
      currentCanvas.style.width = `${viewport.width}px`;
      currentCanvas.style.height = `${viewport.height}px`;
      const context = currentCanvas.getContext('2d');
      if (context) context.drawImage(buffer, 0, 0);

      renderedDocRef.current = doc;
      renderedScaleRef.current = targetScale;
      setViewportSize({ width: viewport.width, height: viewport.height, scale: viewport.scale });
      setDrawn(true);

      const content = await page.getTextContent();
      if (cancelled) return;
      const textLayerElement = textLayerEl.current;
      if (!textLayerElement || cancelled) return;
      const fragment = document.createElement('div');
      fragment.className = 'pdf-text-layer textLayer';
      fragment.style.setProperty('--scale-factor', String(viewport.scale));
      const textLayer = new pdfjs.TextLayer({ textContentSource: content, container: fragment, viewport });
      await textLayer.render();
      if (cancelled) return;
      textLayerElement.replaceChildren(...Array.from(fragment.childNodes));
      setText(content.items.flatMap((item): TextItem[] => {
        if (!('str' in item)) return [];
        return [{ value: item.str, x: 0, y: 0, width: 0, height: 0 }];
      }));
    })().catch(error => {
      if (!cancelled && !(error instanceof Error && error.name === 'RenderingCancelledException')) console.error(error);
    });
    return () => {
      cancelled = true;
      renderTask?.cancel();
    };
  }, [doc, pageNumber, zoom, availableWidth, active]);

  const q = query.trim().toLocaleLowerCase();
  const matchingText = useMemo(() => text.reduce((count, item) => count + splitSearchText(item.value, q).filter(part => part.match).length, 0), [q, text]);
  const searchRects = useMemo(() => {
    const container = textLayerEl.current;
    const page = pageEl.current;
    if (!container || !page || !q) return [];
    const pageRect = page.getBoundingClientRect();
    const rects: Rect[] = [];
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
    let node: Node | null;
    while ((node = walker.nextNode())) {
      const value = node.textContent || '';
      const lower = value.toLocaleLowerCase();
      let index = 0;
      while ((index = lower.indexOf(q, index)) !== -1) {
        const range = document.createRange();
        range.setStart(node, index);
        range.setEnd(node, index + q.length);
        for (const rect of Array.from(range.getClientRects())) {
          if (rect.width && rect.height && pageRect.width && pageRect.height) {
            rects.push({
              x: (rect.left - pageRect.left) / pageRect.width * 100,
              y: (rect.top - pageRect.top) / pageRect.height * 100,
              w: rect.width / pageRect.width * 100,
              h: rect.height / pageRect.height * 100,
            });
          }
        }
        index += q.length;
      }
    }
    return rects;
  }, [q, text]);
  useEffect(() => onSearchResults(pageNumber, matchingText), [matchingText, onSearchResults, pageNumber]);

  const point = (event: { clientX: number; clientY: number }): Point | null => {
    const rect = pageEl.current?.getBoundingClientRect();
    if (!rect) return null;
    return {
      x: clamp((event.clientX - rect.left) / rect.width * 100),
      y: clamp((event.clientY - rect.top) / rect.height * 100),
    };
  };
  const handleSelection = () => {
    const selected = window.getSelection();
    const range = selected?.rangeCount ? selected.getRangeAt(0) : null;
    const page = pageEl.current;
    if (!selected || !range || selected.isCollapsed || !page || !page.contains(range.commonAncestorContainer)) {
      setSelection(null);
      return;
    }
    if (editable && mode === 'highlight') {
      const pageRect = page.getBoundingClientRect();
      const rects = Array.from(range.getClientRects())
        .map(rect => ({
          x: clamp((rect.left - pageRect.left) / pageRect.width * 100),
          y: clamp((rect.top - pageRect.top) / pageRect.height * 100),
          w: clamp(rect.width / pageRect.width * 100),
          h: clamp(rect.height / pageRect.height * 100),
        }))
        .filter(rect => rect.w > 0 && rect.h > 0);
      if (rects.length) onAdd({ id: markId(), kind: 'highlight', page: pageNumber, color, rects });
      selected.removeAllRanges();
      setSelection(null);
      return;
    }
    if (mode !== 'select') return;
    const pageRect = page.getBoundingClientRect();
    const selectionRect = range.getBoundingClientRect();
    setCopyError(false);
    setSelection({
      text: selected.toString(),
      left: Math.max(8, Math.min(selectionRect.left - pageRect.left, pageRect.width - 100)),
      top: Math.max(8, selectionRect.top - pageRect.top - 38),
    });
  };
  const copySelection = async () => {
    if (!selection) return;
    try {
      await navigator.clipboard.writeText(selection.text);
      setSelection(null);
      window.getSelection()?.removeAllRanges();
    } catch (error) {
      console.error('Could not copy selected PDF text.', error);
      setCopyError(true);
    }
  };
  const finishDraft = (value: string) => {
    if (draftFinished.current || !draft) { draftFinished.current = true; setDraft(null); return; }
    draftFinished.current = true;
    const t = value.trim();
    if (draft.id) onEditText(draft.id, t);                       // an existing text box: save the change (empty = remove it)
    else if (t) onAdd({ id: markId(), kind: draft.kind, page: pageNumber, color, x: draft.x, y: draft.y, text: t });
    setDraft(null);
  };
  /** Click a text box to edit it again. */
  const openNote = (mark: Extract<Mark, { kind: 'text' }>) => {
    draftFinished.current = false;
    onSelectNote(mark.id);                                       // the colour palette now changes THIS text box
    setDraft({ x: mark.x, y: mark.y, kind: 'text', id: mark.id, text: mark.text });
  };
  const eraseAt = (position: Point) => {
    const rect = pageEl.current?.getBoundingClientRect();
    if (rect) onErase(pageNumber, position, { w: rect.width, h: rect.height });
  };
  const showLive = () => { frame.current = 0; setLive([...drawing.current]); };
  const down = (event: React.PointerEvent) => {
    if (!editable) return;
    const position = point(event);
    if (!position) return;
    if (mode === 'pen' || mode === 'tape') {
      drawing.current = [position];
      setLive([position]);
      event.currentTarget.setPointerCapture(event.pointerId);
    } else if (mode === 'eraser') {
      erasing.current = true;                       // keep rubbing out while the mouse moves with the button held
      onEraseStart();
      event.currentTarget.setPointerCapture(event.pointerId);
      eraseAt(position);
    }
  };
  const move = (event: React.PointerEvent) => {
    if (!editable) return;
    if ((mode === 'pen' || mode === 'tape') && drawing.current.length) {
      const position = point(event);
      if (!position) return;
      drawing.current.push(position);
      if (!frame.current) frame.current = requestAnimationFrame(showLive); // draw the line while the mouse is down
    } else if (mode === 'eraser' && erasing.current) {
      const position = point(event);
      if (position) eraseAt(position);
    }
  };
  const placeDraft = (event: React.MouseEvent<HTMLDivElement>) => {
    if (!editable) return;
    if (mode !== 'text' && mode !== 'note') return;
    const position = point(event);
    if (!position) return;
    draftFinished.current = false;
    onSelectNote(null);
    if (mode === 'note') {
      onSelectNote(null);
      window.dispatchEvent(new CustomEvent('studypath:open-pdf-note', { detail: { x: position.x, y: position.y, page: pageNumber } }));
      return;
    }
    setDraft({ ...position, kind: mode });
  };
  const up = () => {
    if (editable && (mode === 'pen' || mode === 'tape') && drawing.current.length > 1) {
      onAdd({ id: markId(), kind: mode, page: pageNumber, color, points: drawing.current });
    }
    const wasErasing = erasing.current;
    drawing.current = [];
    erasing.current = false;
    if (wasErasing) onEraseEnd();
    if (frame.current) { cancelAnimationFrame(frame.current); frame.current = 0; }
    setLive(previous => previous.length ? [] : previous);
  };
  const effectiveBox = pageBox ?? FALLBACK_PAGE_BOX;
  const placeholder: React.CSSProperties | undefined = viewportSize.width === 0
    ? { width: effectiveBox.w * zoom * Math.min(1, availableWidth > 0 ? availableWidth / effectiveBox.w : 1), height: effectiveBox.h * zoom * Math.min(1, availableWidth > 0 ? availableWidth / effectiveBox.w : 1) }
    : undefined;

  return <section className="pdf-page" ref={pageEl} data-page={pageNumber} style={placeholder}
    onMouseUp={handleSelection}
    onPointerUp={event => { if (event.pointerType !== 'mouse') handleSelection(); }}
    onTouchEnd={() => window.setTimeout(handleSelection, 0)}>
    <canvas ref={canvas} />
    {!drawn && <div className="pdf-page-wait"><i className="pdf-spin" aria-hidden="true" /><span>Loading page {pageNumber}<Dots /></span></div>}
    <div className="pdf-text-layer textLayer" ref={textLayerEl} aria-label={`Text on page ${pageNumber}`} style={{ width: viewportSize.width, height: viewportSize.height, '--scale-factor': viewportSize.scale } as React.CSSProperties} />
    {searchRects.map((rect, index) => <div key={index} className="pdf-search-hit pdf-hit" data-page={pageNumber} style={{ left: `${rect.x}%`, top: `${rect.y}%`, width: `${rect.w}%`, height: `${rect.h}%` }} />)}
    <svg
      className="pdf-ink"
      viewBox="0 0 100 100"
      preserveAspectRatio="none"
    >
      {marks.map(mark => mark.kind === 'highlight'
        ? mark.rects.map((rect, index) => <rect key={`${mark.id}-${index}`} x={rect.x} y={rect.y} width={rect.w} height={rect.h} fill={mark.color} fillOpacity=".48" />)
        : mark.kind === 'pen' || mark.kind === 'tape'
          ? <polyline key={mark.id} points={mark.points.map(position => `${position.x},${position.y}`).join(' ')} fill="none" stroke={mark.color} strokeWidth={mark.kind === 'tape' ? '.9' : '.35'} strokeDasharray={mark.kind === 'tape' ? '1.2 1.2' : undefined} strokeLinecap="round" strokeLinejoin="round" />
          : null)}
      {live.length > 1 && <polyline points={live.map(position => `${position.x},${position.y}`).join(' ')} fill="none" stroke={color} strokeWidth=".35" strokeLinecap="round" strokeLinejoin="round" />}
    </svg>
    <div
      className={`pdf-interaction pdf-interaction--${editable ? mode : 'select'}`}
      aria-hidden="true"
      onPointerDown={down}
      onClick={placeDraft}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
    />
    {marks.filter((mark): mark is Extract<Mark, { kind: 'text' }> => mark.kind === 'text' && mark.id !== draft?.id)
      .map(mark => {
        const noteEditable = editable && (mode === 'text' || mode === 'select');
        return <div key={mark.id} className={`pdf-note pdf-note--text${noteEditable ? ' pdf-note--editable' : ''}${mark.id === activeNote ? ' pdf-note--active' : ''}`} style={{ left: `${mark.x}%`, top: `${mark.y}%`, color: mark.color }} aria-label={mark.text} title={noteEditable ? 'Click to edit' : undefined}
          onClick={noteEditable ? event => { event.stopPropagation(); openNote(mark); } : undefined}>{mark.text}</div>;
      })}
    {marks.filter((mark): mark is Extract<Mark, { kind: 'note' }> => mark.kind === 'note')
      .map(mark => <button key={mark.id} type="button" className="pdf-note-card" style={{ left: `${mark.x}%`, top: `${mark.y}%`, '--note-color': mark.color } as React.CSSProperties}
        onPointerDown={event => {
          if (!editable) return;
          event.stopPropagation();
          noteDrag.current = { id: mark.id, startX: event.clientX, startY: event.clientY, moved: false };
          suppressNoteClick.current = false;
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={event => {
          if (!editable) return;
          const drag = noteDrag.current;
          if (!drag || drag.id !== mark.id) return;
          if (Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) > 4) drag.moved = true;
          if (!drag.moved) return;
          const rect = pageEl.current?.getBoundingClientRect();
          if (!rect) return;
          onMoveNote(mark.id, clamp((event.clientX - rect.left) / rect.width * 100), clamp((event.clientY - rect.top) / rect.height * 100));
        }}
        onPointerUp={event => {
          if (!editable) return;
          const drag = noteDrag.current;
          if (drag?.moved) { suppressNoteClick.current = true; onMoveNote(mark.id, mark.x, mark.y, true); }
          noteDrag.current = null;
          event.currentTarget.releasePointerCapture(event.pointerId);
        }}
        onClick={event => {
          event.stopPropagation();
          if (suppressNoteClick.current) { suppressNoteClick.current = false; return; }
          if (!editable) return;
          onSelectNote(mark.id);
          window.dispatchEvent(new CustomEvent('studypath:open-pdf-existing-note', { detail: { id: mark.id, page: pageNumber, x: mark.x, y: mark.y, text: mark.text, title: mark.title } }));
        }}><b>{mark.title || 'Note'}</b><span>{mark.text}</span></button>)}
    {marks.filter((mark): mark is Extract<Mark, { kind: 'image' }> => mark.kind === 'image')
      .map(mark => <div key={mark.id} className="pdf-image-mark" style={{ left: `${mark.x}%`, top: `${mark.y}%`, width: `${mark.width ?? 28}%`, height: `${mark.height ?? 20}%` }}
        onPointerDown={event => {
          if (!editable || (event.target as HTMLElement).closest('.pdf-image-resize')) return;
          event.stopPropagation();
          imageDrag.current = { id: mark.id, startX: event.clientX, startY: event.clientY, x: mark.x, y: mark.y };
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={event => {
          const drag = imageDrag.current;
          const rect = pageEl.current?.getBoundingClientRect();
          if (!drag || drag.id !== mark.id || !rect) return;
          onMoveImage(mark.id, clamp(drag.x + (event.clientX - drag.startX) / rect.width * 100), clamp(drag.y + (event.clientY - drag.startY) / rect.height * 100));
        }}
        onPointerUp={event => {
          const drag = imageDrag.current;
          const rect = pageEl.current?.getBoundingClientRect();
          if (drag?.id === mark.id && rect) {
            onMoveImage(
              mark.id,
              clamp(drag.x + (event.clientX - drag.startX) / rect.width * 100),
              clamp(drag.y + (event.clientY - drag.startY) / rect.height * 100),
              true,
            );
          }
          imageDrag.current = null;
          event.currentTarget.releasePointerCapture(event.pointerId);
        }}>
        <img src={mark.dataUrl} alt="PDF annotation" />
        {editable && <button type="button" className="pdf-image-resize" aria-label="Resize image"
          onPointerDown={event => {
            event.stopPropagation();
            imageResize.current = { id: mark.id, startX: event.clientX, startY: event.clientY, width: mark.width ?? 28, height: mark.height ?? 20 };
            event.currentTarget.setPointerCapture(event.pointerId);
          }}
          onPointerMove={event => {
            const resize = imageResize.current;
            const rect = pageEl.current?.getBoundingClientRect();
            if (!resize || resize.id !== mark.id || !rect) return;
            onResizeImage(mark.id, clampSize(resize.width + (event.clientX - resize.startX) / rect.width * 100), clampSize(resize.height + (event.clientY - resize.startY) / rect.height * 100));
          }}
          onPointerUp={event => {
            const resize = imageResize.current;
            const rect = pageEl.current?.getBoundingClientRect();
            if (resize?.id === mark.id && rect) {
              onResizeImage(
                mark.id,
                clampSize(resize.width + (event.clientX - resize.startX) / rect.width * 100),
                clampSize(resize.height + (event.clientY - resize.startY) / rect.height * 100),
                true,
              );
            }
            imageResize.current = null;
            event.currentTarget.releasePointerCapture(event.pointerId);
          }} />}
      </div>)}
    {editable && draft && <textarea
      key={draft.id ?? 'new'}
      className="pdf-draft"
      autoFocus
      defaultValue={draft.text ?? ''}
      onFocus={event => { const end = event.currentTarget.value.length; event.currentTarget.setSelectionRange(end, end); }}
      style={{ left: `${draft.x}%`, top: `${draft.y}%` }}
      placeholder="Write text…"
      onBlur={event => finishDraft(event.target.value)}
      onKeyDown={event => {
        if (event.key === 'Escape') {
          event.preventDefault();
          draftFinished.current = true;
          setDraft(null);
        }
        if (event.key === 'Enter' && !event.shiftKey) {
          event.preventDefault();
          finishDraft(event.currentTarget.value);
        }
      }}
    />}
    {selection && mode === 'select' && <button
      className="pdf-copy-popover"
      style={{ left: selection.left, top: selection.top }}
      onMouseDown={event => event.preventDefault()}
      onClick={copySelection}
    >{copyError ? 'Copy failed' : 'Copy'}</button>}
  </section>;
}

export function PdfReader({ src, fileName, canEdit = false, startEditing = false }: { src: string; fileName: string; canEdit?: boolean; startEditing?: boolean }) {
  const [doc, setDoc] = useState<PdfDocument | null>(null);
  const [error, setError] = useState('');
  const [percent, setPercent] = useState(0);
  const [pageBox, setPageBox] = useState<Box | null>(null);
  const [editingEnabled, setEditingEnabled] = useState(false);
  const [askEdit, setAskEdit] = useState(false);
  const [mode, setMode] = useState<Mode>('select');
  const [colors, setColors] = useState<Record<ColorTarget, string>>(INITIAL_COLORS);
  const [query, setQuery] = useState('');
  const [zoom, setZoom] = useState(1);
  const [currentPage, setCurrentPage] = useState(1);
  const [marks, setMarks] = useState<Mark[]>(() => (canEdit ? loadMarks(fileName) : []));
  const [past, setPast] = useState<Mark[][]>([]);
  const [future, setFuture] = useState<Mark[][]>([]);
  const marksRef = useRef(marks);
  const pastRef = useRef<Mark[][]>([]);
  const futureRef = useRef<Mark[][]>([]);
  const [searchCounts, setSearchCounts] = useState<Record<number, number>>({});
  const [searchCursor, setSearchCursor] = useState(-1);
  const [activeNote, setActiveNote] = useState<string | null>(null);
  const [noteModal, setNoteModal] = useState<{ page: number; x: number; y: number; id?: string; text: string; title: string } | null>(null);
  const customColorInputRef = useRef<HTMLInputElement>(null);
  const noteMoveBaseline = useRef<Mark[] | null>(null);
  const imageMoveBaseline = useRef<Mark[] | null>(null);
  const imageResizeBaseline = useRef<Mark[] | null>(null);
  const pagesEl = useRef<HTMLDivElement>(null);
  const editWrapRef = useRef<HTMLDivElement>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [favoriteColors, setFavoriteColors] = useState(DEFAULT_FAVORITE_COLORS);
  const [selectedFavorite, setSelectedFavorite] = useState(0);
  const clearWrapRef = useRef<HTMLSpanElement>(null);
  const jumping = useRef(false);
  const jumpTimer = useRef(0);
  const searchTotal = Object.values(searchCounts).reduce((total, count) => total + count, 0);
  const editable = canEdit && editingEnabled;
  // The colour palette belongs to the tool that is switched on. With no drawing tool on, there is nothing to colour.
  const paletteTarget: ColorTarget | null = editable && (mode === 'highlight' || mode === 'pen' || mode === 'text' || mode === 'note') ? mode : editable && activeNote ? (marks.find(mark => mark.id === activeNote)?.kind === 'note' ? 'note' : 'text') : null;

  const moveImage = (id: string, x: number, y: number, finish = false) => {
    if (!imageMoveBaseline.current) imageMoveBaseline.current = marksRef.current;
    replaceMarks(marksRef.current.map(mark => mark.id === id && mark.kind === 'image' ? { ...mark, x, y } : mark));
    if (!finish) return;
    const baseline = imageMoveBaseline.current;
    imageMoveBaseline.current = null;
    if (!baseline || JSON.stringify(baseline) === JSON.stringify(marksRef.current)) return;
    pastRef.current = [...pastRef.current.slice(-99), baseline];
    futureRef.current = [];
    setPast(pastRef.current);
    setFuture([]);
  };
  const resizeImage = (id: string, width: number, height: number, finish = false) => {
    if (!imageResizeBaseline.current) imageResizeBaseline.current = marksRef.current;
    replaceMarks(marksRef.current.map(mark => mark.id === id && mark.kind === 'image' ? { ...mark, width, height } : mark));
    if (!finish) return;
    const baseline = imageResizeBaseline.current;
    imageResizeBaseline.current = null;
    if (!baseline || JSON.stringify(baseline) === JSON.stringify(marksRef.current)) return;
    pastRef.current = [...pastRef.current.slice(-99), baseline];
    futureRef.current = [];
    setPast(pastRef.current);
    setFuture([]);
  };

  useEffect(() => {
    setEditingEnabled(startEditing); // "Write" opens with the tools already on
    setAskEdit(false);
    setMode('select');
    setActiveNote(null);
    setConfirmClear(false);
    pastRef.current = [];
    futureRef.current = [];
    setPast([]);
    setFuture([]);
  }, [src, fileName, canEdit]);
  useEffect(() => {
    const openNote = (event: Event) => {
      const detail = (event as CustomEvent<{ page: number; x: number; y: number }>).detail;
      if (detail) setNoteModal({ ...detail, text: '', title: '' });
    };
    const openExisting = (event: Event) => {
      const detail = (event as CustomEvent<{ id: string; page: number; x: number; y: number; text: string; title?: string }>).detail;
      if (detail) setNoteModal({ ...detail, title: detail.title ?? '' });
    };
    window.addEventListener('studypath:open-pdf-note', openNote);
    window.addEventListener('studypath:open-pdf-existing-note', openExisting);
    return () => {
      window.removeEventListener('studypath:open-pdf-note', openNote);
      window.removeEventListener('studypath:open-pdf-existing-note', openExisting);
    };
  }, []);
  useEffect(() => {
    const loaded = canEdit ? loadMarks(fileName) : [];
    marksRef.current = loaded;
    pastRef.current = [];
    futureRef.current = [];
    setMarks(loaded);
    setPast([]);
    setFuture([]);
  }, [fileName, canEdit]);
  useEffect(() => {
    const container = pagesEl.current;
    if (!container) return;
    const wheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      setZoom(value => Math.max(0.6, Math.min(2.5, Math.round((value + (event.deltaY < 0 ? 0.1 : -0.1)) * 10) / 10)));
    };
    const gesture = (event: Event) => event.preventDefault();
    container.addEventListener('wheel', wheel, { passive: false });
    container.addEventListener('gesturestart', gesture, { passive: false });
    container.addEventListener('gesturechange', gesture, { passive: false });
    return () => {
      container.removeEventListener('wheel', wheel);
      container.removeEventListener('gesturestart', gesture);
      container.removeEventListener('gesturechange', gesture);
    };
  }, []);
  useEffect(() => {
    if (!canEdit) return;
    try {
      localStorage.setItem(storageKey(fileName), JSON.stringify(marks));
    } catch (storageError) {
      console.error('Could not save PDF annotations.', storageError);
      setError('Annotations could not be saved in this browser.');
    }
  }, [fileName, marks, canEdit]);
  useEffect(() => {
    let live = true;
    let loadingTask: ReturnType<typeof pdfjs.getDocument> | undefined;
    setDoc(null);
    setError('');
    setPageBox(null);
    setSearchCounts({});
    setPercent(0);
    const open = (source: string | { data: ArrayBuffer }) => {
      // Range chunks: the first page can show before the whole file has arrived.
      const task = pdfjs.getDocument((typeof source === 'string' ? { url: source, rangeChunkSize: 1 << 18 } : source) as any);
      loadingTask = task;
      task.onProgress = ({ loaded, total }: { loaded: number; total: number }) => {
        if (live && total) setPercent(Math.min(99, Math.round(loaded / total * 100)));
      };
      return task.promise;
    };
    (async () => {
      let loaded: PdfDocument;
      try {
        // Show the first pages while the rest is still downloading (no need to wait for the whole file first).
        loaded = await open(src);
      } catch (streamError) {
        if (!live) return;
        // Some storage servers refuse partial downloads: fall back to downloading the whole file once.
        const res = await fetch(src);
        if (!res.ok) throw streamError;
        loaded = await open({ data: await res.arrayBuffer() });
      }
      if (live) {
        activeDoc = { src, doc: loaded };
        setDoc(loaded);
        const idle = (window as any).requestIdleCallback as undefined | ((cb: () => void) => number);
        const warm = () => { void import('pdf-lib').catch(() => { /* loaded again on download */ }); };
        if (idle) idle(warm); else window.setTimeout(warm, 800);   // get the download code ready in the background
      } else void loaded.destroy();
    })().catch(loadError => {
      if (live) {
        console.error('Could not open PDF.', loadError);
        setError('This PDF could not be opened. Download it and try again.');
      }
    });
    return () => {
      live = false;
      if (activeDoc?.src === src) activeDoc = null;
      void loadingTask?.destroy();
    };
  }, [src]);
  useEffect(() => {
    if (!doc) return;
    let live = true;
    // The size of page 1 is used as the empty box for pages that have not been drawn yet.
    doc.getPage(1).then(page => {
      const viewport = page.getViewport({ scale: PAGE_SCALE });
      if (live) setPageBox({ w: viewport.width, h: viewport.height });
    }).catch(() => { /* the empty boxes just keep their default size */ });
    return () => { live = false; };
  }, [doc]);

  const replaceMarks = (next: Mark[]) => {
    marksRef.current = next;
    setMarks(next);
  };
  const commitMarks = (next: Mark[]) => {
    const previous = marksRef.current;
    if (JSON.stringify(previous) === JSON.stringify(next)) return;
    pastRef.current = [...pastRef.current.slice(-99), previous];
    futureRef.current = [];
    setPast(pastRef.current);
    setFuture([]);
    replaceMarks(next);
  };
  const undo = () => {
    const previous = pastRef.current[pastRef.current.length - 1];
    if (!previous) return;
    pastRef.current = pastRef.current.slice(0, -1);
    futureRef.current = [marksRef.current, ...futureRef.current].slice(0, 100);
    setPast(pastRef.current);
    setFuture(futureRef.current);
    replaceMarks(previous);
    setActiveNote(null);
  };
  const redo = () => {
    const next = futureRef.current[0];
    if (!next) return;
    futureRef.current = futureRef.current.slice(1);
    pastRef.current = [...pastRef.current.slice(-99), marksRef.current];
    setFuture(futureRef.current);
    setPast(pastRef.current);
    replaceMarks(next);
    setActiveNote(null);
  };
  const eraseBaseline = useRef<Mark[] | null>(null);
  const pageMarks = (page: number) => marks.filter(mark => mark.page === page);
  const add = (mark: Mark) => commitMarks([...marksRef.current, mark]);
  const moveNote = (id: string, x: number, y: number, finish = false) => {
    if (!noteMoveBaseline.current) noteMoveBaseline.current = marksRef.current;
    replaceMarks(marksRef.current.map(mark => mark.id === id && mark.kind === 'note' ? { ...mark, x, y } : mark));
    if (!finish) return;
    const baseline = noteMoveBaseline.current;
    noteMoveBaseline.current = null;
    if (!baseline || JSON.stringify(baseline) === JSON.stringify(marksRef.current)) return;
    pastRef.current = [...pastRef.current.slice(-99), baseline];
    futureRef.current = [];
    setPast(pastRef.current);
    setFuture([]);
  };
  const editText = (id: string, text: string) => commitMarks(text
    ? marksRef.current.map(mark => mark.id === id && (mark.kind === 'text' || mark.kind === 'note') ? { ...mark, text } : mark)
    : marksRef.current.filter(mark => mark.id !== id));
  /** Rub out only what is under the eraser: a piece of a pen line, one line of a highlight, or a text box. */
  const erase = (page: number, position: Point, box: Box) => {
    const next = marksRef.current.flatMap((mark): Mark[] => {
    if (mark.page !== page) return [mark];
    if (mark.kind === 'highlight') {
      const kept = mark.rects.filter(rect => !(position.x >= rect.x && position.x <= rect.x + rect.w && position.y >= rect.y && position.y <= rect.y + rect.h));
      return kept.length === mark.rects.length ? [mark] : kept.length ? [{ ...mark, rects: kept }] : [];
    }
    if (mark.kind === 'pen' || mark.kind === 'tape') return erasePen(mark, position, box) ?? [mark];
    if (mark.kind === 'image') {
      const at = toPx({ x: mark.x, y: mark.y }, box), c = toPx(position, box);
      const hit = c.x >= at.x - 6 && c.x <= at.x + box.w * .28 + 6 && c.y >= at.y - 6 && c.y <= at.y + box.h * .18 + 6;
      return hit ? [] : [mark];
    }
    const at = toPx({ x: mark.x, y: mark.y }, box), c = toPx(position, box);
    const width = Math.min(box.w * 0.32, mark.text.length * 8 + 10), height = mark.text.split('\n').length * 20 + 6;
    const hit = c.x >= at.x - 6 && c.x <= at.x + width + 6 && c.y >= at.y - 6 && c.y <= at.y + height + 6;
    return hit ? [] : [mark];
    });
    replaceMarks(next);
  };
  const eraseStart = () => { eraseBaseline.current = marksRef.current; };
  const eraseEnd = () => {
    const baseline = eraseBaseline.current;
    eraseBaseline.current = null;
    if (!baseline || JSON.stringify(baseline) === JSON.stringify(marksRef.current)) return;
    pastRef.current = [...pastRef.current.slice(-99), baseline];
    futureRef.current = [];
    setPast(pastRef.current);
    setFuture([]);
  };
  const reportSearch = (page: number, matches: number) => setSearchCounts(previous => {
    if (previous[page] === matches) return previous;
    return { ...previous, [page]: matches };
  });
  const goToSearchMatch = (direction: -1 | 1) => {
    const hits = pagesEl.current?.querySelectorAll<HTMLElement>('.pdf-hit');
    if (!hits?.length) return;
    const next = (searchCursor + direction + hits.length * 2) % hits.length;
    setSearchCursor(next);
    hits[next].scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
  };
  const goToPage = (page: number) => {
    const container = pagesEl.current;
    const target = Math.min(Math.max(page, 1), doc?.numPages || 1);
    setCurrentPage(target);
    const el = container?.querySelector<HTMLElement>(`.pdf-page[data-page="${target}"]`);
    if (!container || !el) return;
    // Ignore the scroll events caused by this jump, so the page number does not flicker through the pages in between.
    jumping.current = true;
    window.clearTimeout(jumpTimer.current);
    jumpTimer.current = window.setTimeout(() => { jumping.current = false; }, 700);
    const top = container.scrollTop + el.getBoundingClientRect().top - container.getBoundingClientRect().top - 12;
    container.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
  };
  const tools: [Mode, string, string][] = [
    ['highlight', '▰', 'Highlight text'],
    ['pen', '✎', 'Draw with pen'],
    ['text', 'T', 'Add text box'],
    ['note', '≡', 'Add note'],
    ['eraser', '⌫', 'Erase annotation'],
  ];
  /** Click a tool to switch it on; click the same tool again to switch it off (back to selecting text). */
  const pickTool = (id: Mode) => {
    if (id !== 'text') setActiveNote(null);
    setMode(current => current === id ? 'select' : id);
  };
  /** Pick a colour. If a text box is selected, that text box changes colour too. */
  const setColor = (target: ColorTarget, value: string) => {
    setColors(previous => ({ ...previous, [target]: value }));
    if ((target === 'text' || target === 'note') && activeNote) commitMarks(marksRef.current.map(mark => mark.id === activeNote && mark.kind === target ? { ...mark, color: value } : mark));
  };
  const selectNote = (id: string | null) => {
    setActiveNote(id);
    const mark = id ? marks.find(m => m.id === id) : undefined;
    if (mark && mark.kind !== 'image') setColors(previous => ({ ...previous, [mark.kind === 'note' ? 'note' : 'text']: mark.color }));
  };

  useEffect(() => {
    if (!confirmClear && !askEdit) return;
    const onDown = (event: MouseEvent | TouchEvent) => {
      const target = event.target as Node;
      if (confirmClear && clearWrapRef.current && !clearWrapRef.current.contains(target)) setConfirmClear(false);
      if (askEdit && editWrapRef.current && !editWrapRef.current.contains(target)) setAskEdit(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setConfirmClear(false);
        setAskEdit(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('touchstart', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('touchstart', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [confirmClear, askEdit]);
  useEffect(() => {
    if (!marks.length && confirmClear) setConfirmClear(false);
  }, [marks.length, confirmClear]);
  useEffect(() => {
    if (!query) {
      setSearchCursor(-1);
      return;
    }
    if (searchCursor >= searchTotal) setSearchCursor(searchTotal - 1);
  }, [query, searchCursor, searchTotal]);
  useEffect(() => {
    const container = pagesEl.current;
    if (!container) return;
    const updatePage = () => {
      if (jumping.current) return;
      const pages = Array.from(container.querySelectorAll<HTMLElement>('.pdf-page'));
      const top = container.getBoundingClientRect().top;
      const visible = pages.find(page => page.getBoundingClientRect().bottom > top + 8);
      if (visible) setCurrentPage(Number(visible.dataset.page));
    };
    container.addEventListener('scroll', updatePage, { passive: true });
    updatePage();
    return () => container.removeEventListener('scroll', updatePage);
  }, [doc]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest('input, textarea, [contenteditable="true"]')) return;
      const command = event.metaKey || event.ctrlKey;
      if (!command || event.altKey) return;
      if (event.key.toLocaleLowerCase() === 'z') {
        event.preventDefault();
        if (event.shiftKey) redo(); else undo();
      } else if (event.key.toLocaleLowerCase() === 'y') {
        event.preventDefault();
        redo();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  const exitEditing = () => {
    setEditingEnabled(false);
    setAskEdit(false);
    setMode('select');
    setActiveNote(null);
    setConfirmClear(false);
  };

  return <div className="pdf-reader">
    <div className="pdf-tools" role="toolbar" aria-label="PDF reader tools">
      {editable && <>
        <button type="button" title="Undo (Ctrl/Cmd+Z)" aria-label="Undo" disabled={!past.length} onClick={undo}>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <path d="M12.5 8c-2.65 0-5.05.99-6.9 2.6L2 7v9h9l-3.62-3.62c1.39-1.16 3.16-1.88 5.12-1.88 3.54 0 6.55 2.31 7.6 5.5l2.37-.78C21.08 11.03 17.15 8 12.5 8Z" />
          </svg>
        </button>
        <button type="button" title="Redo (Ctrl/Cmd+Shift+Z or Ctrl+Y)" aria-label="Redo" disabled={!future.length} onClick={redo}>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <path d="M12.5 8c-2.65 0-5.05.99-6.9 2.6L2 7v9h9l-3.62-3.62c1.39-1.16 3.16-1.88 5.12-1.88 3.54 0 6.55 2.31 7.6 5.5l2.37-.78C21.08 11.03 17.15 8 12.5 8Z" transform="translate(24 0) scale(-1 1)" />
          </svg>
        </button>
        <button className={mode === 'select' ? 'on' : ''} aria-pressed={mode === 'select'} title="Select text" onClick={() => {  setActiveNote(null); setMode('select'); }}>↖<span>Select text</span></button>
        {tools.map(([id, icon, label]) => <button key={id} className={mode === id ? 'on' : ''} aria-pressed={mode === id} title={mode === id ? `${label} (click again to switch off)` : label} onClick={() => pickTool(id)}><span className="pdf-tool-sign" aria-hidden="true"><b>{icon}</b></span><span>{label}</span></button>)}
      </>}
      {paletteTarget && <span className="pdf-color-controls" role="group" aria-label="Annotation colors">
        <span className="pdf-colors" aria-label={`Preset colors for ${paletteTarget}`}>
          {favoriteColors.map((value, index) => <button key={`${value}-${index}`} className={colors[paletteTarget] === value ? 'on' : ''} style={{ backgroundColor: value }} aria-label={`Set ${paletteTarget} color to ${value}`} aria-pressed={colors[paletteTarget] === value} onMouseDown={event => event.preventDefault()} onClick={() => { setSelectedFavorite(index); setColor(paletteTarget, value); }} />)}
        </span>
        <>
          <button
            className="pdf-custom-plus__button"
            type="button"
            aria-label="Choose a custom color"
            style={{ boxSizing: 'border-box', width: 25, height: 25, padding: 0, borderRadius: 6, border: '1px solid var(--line)', background: 'var(--mbox)', color: 'var(--ink)', fontFamily: 'Arial, sans-serif', fontSize: 15, fontWeight: 400, fontStyle: 'normal', lineHeight: '25px', cursor: 'pointer', WebkitTextStroke: 0 }}
            onClick={() => customColorInputRef.current?.click()}
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <path d="M11 5h2v6h6v2h-6v6h-2v-6H5v-2h6V5Z" />
            </svg>
          </button>
          <input ref={customColorInputRef} type="color" hidden aria-label="Edit selected preset color" value={favoriteColors[selectedFavorite]} onChange={event => {
            const value = event.target.value;
            setFavoriteColors(previous => previous.map((color, index) => index === selectedFavorite ? value : color));
            setColor(paletteTarget, value);
          }} />
        </>
      </span>}
      <div className="pdf-page-controls" aria-label="Page navigation">
        <button title="Previous page" aria-label="Previous page" disabled={!doc || currentPage <= 1} onClick={() => goToPage(currentPage - 1)}>↑</button>
        <span>{currentPage} / {doc?.numPages || '—'}</span>
        <button title="Next page" aria-label="Next page" disabled={!doc || currentPage >= (doc.numPages || 1)} onClick={() => goToPage(currentPage + 1)}>↓</button>
      </div>
      <div className="pdf-zoom" aria-label="Zoom controls">
        <button title="Zoom out" aria-label="Zoom out" disabled={zoom <= 0.6} onClick={() => setZoom(value => Math.max(0.6, Math.round((value - 0.1) * 10) / 10))}>−</button>
        <span>{Math.round(zoom * 100)}%</span>
        <button
          title="Zoom in"
          aria-label="Zoom in"
          disabled={zoom >= 2.5}
          style={{ boxSizing: 'border-box', width: 25, height: 25, padding: 0, borderRadius: 6, border: '1px solid var(--line)', background: 'var(--mbox)', color: 'var(--ink)', fontFamily: 'Arial, sans-serif', fontSize: 15, fontWeight: 400, fontStyle: 'normal', lineHeight: '25px', WebkitTextStroke: 0 }}
          onClick={() => setZoom(value => Math.min(2.5, Math.round((value + 0.1) * 10) / 10))}
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <path d="M11 5h2v6h6v2h-6v6h-2v-6H5v-2h6V5Z" />
          </svg>
        </button>
      </div>
      <label className="pdf-search">⌕ <input value={query} onChange={event => {
        setQuery(event.target.value);
        setSearchCounts({});
        setSearchCursor(-1);
      }} placeholder="Search in PDF" aria-label="Search in PDF" />
        {query && <><button type="button" title="Clear search" aria-label="Clear search" onClick={() => { setQuery(''); setSearchCounts({}); setSearchCursor(-1); }}>✕</button><small>{searchTotal} matches</small><button title="Previous match" aria-label="Previous match" disabled={!searchTotal} onClick={() => goToSearchMatch(-1)}>‹</button><button title="Next match" aria-label="Next match" disabled={!searchTotal} onClick={() => goToSearchMatch(1)}>›</button></>}
      </label>
      {editable && <>
        <span ref={clearWrapRef} className="pdf-clear">
          <button type="button" disabled={!marks.length} onClick={() => {
            if (marks.length) setConfirmClear(open => !open);
          }}>Clear marks</button>
          {confirmClear && <div className="pdf-confirm" role="alertdialog" aria-label="Clear marks">
            <p>Remove all annotations from this PDF?</p>
            <div className="pdf-confirm__acts">
              <button type="button" className="pdf-confirm__danger" onClick={() => { commitMarks([]); setConfirmClear(false); }}>Remove</button>
              <button type="button" onClick={() => setConfirmClear(false)}>Cancel</button>
            </div>
          </div>}
        </span>
        <button type="button" className="pdf-done-edit" onClick={exitEditing} title="Switch back to read-only mode">Done</button>
      </>}
    </div>
    {error && <p className="err" role="alert">{error}</p>}
    <div className="pdf-pages" ref={pagesEl} onMouseDown={event => { if (!(event.target as HTMLElement).closest('.pdf-note, .pdf-draft')) setActiveNote(null); }}>
      {!doc && !error && <p className="pdf-loading" role="status"><i className="pdf-spin" aria-hidden="true" /><span>Loading PDF<Dots /></span>{percent > 0 ? ` ${percent}%` : ''}</p>}
      {doc && Array.from({ length: doc.numPages }, (_, index) => <PdfPage
        key={index + 1}
        doc={doc}
        pageNumber={index + 1}
        marks={pageMarks(index + 1)}
        query={query}
        mode={editable ? mode : 'select'}
        color={colors[paletteTarget ?? 'highlight']}
        zoom={zoom}
        pageBox={pageBox}
        forceRender={!!query.trim()}
        editable={editable}
        activeNote={editable ? activeNote : null}
        onSelectNote={selectNote}
        onAdd={add}
        onEditText={editText}
        onErase={erase}
        onEraseStart={eraseStart}
        onEraseEnd={eraseEnd}
        onMoveNote={moveNote}
        onMoveImage={moveImage}
        onResizeImage={resizeImage}
        onSearchResults={reportSearch}
      />)}
    </div>
    {noteModal && <div className="pdf-note-modal" role="dialog" aria-modal="true" aria-label="PDF note">
      <div className="pdf-note-modal__panel">
        <div className="pdf-note-modal__head"><b>Note</b><button type="button" aria-label="Close note" onClick={() => setNoteModal(null)}>×</button></div>
        <input className="pdf-note-modal__title" value={noteModal.title} onChange={event => setNoteModal(previous => previous ? { ...previous, title: event.target.value } : previous)} placeholder="Short topic name…" maxLength={24} />
        <textarea autoFocus value={noteModal.text} onChange={event => setNoteModal(previous => previous ? { ...previous, text: event.target.value } : previous)} placeholder="Write a long note…"/>
        <div className="pdf-note-modal__acts">
          <button type="button" onClick={() => setNoteModal(null)}>Cancel</button>
          <button type="button" className="pdf-note-modal__save" onClick={() => {
            const text = noteModal.text.trim();
            const title = noteModal.title.trim();
            if (noteModal.id) commitMarks(marksRef.current.map(mark => mark.id === noteModal.id && mark.kind === 'note' ? { ...mark, text, title } : mark));
            else if (text) add({ id: markId(), kind: 'note', page: noteModal.page, color: colors.note, x: noteModal.x, y: noteModal.y, text, title });
            setNoteModal(null);
          }}>{noteModal.id ? 'Save' : 'Add note'}</button>
        </div>
      </div>
    </div>}
    {canEdit && !editingEnabled && (
      <div ref={editWrapRef} className="pdf-edit-fab-wrap">
        {askEdit && (
          <div className="pdf-edit-prompt" role="dialog" aria-modal="false" aria-label="Enable PDF editing">
            <b>Edit this PDF?</b>
            <p>Allow highlighting, drawing, text boxes, and erasing on this saved file.</p>
            <div className="pdf-edit-prompt__acts">
              <button type="button" onClick={() => setAskEdit(false)}>Cancel</button>
              <button
                type="button"
                className="pdf-edit-prompt__ok"
                onClick={() => {
                  setAskEdit(false);
                  setEditingEnabled(true);
                }}
              >
                Enable editing
              </button>
            </div>
          </div>
        )}
        <button
          type="button"
          className="pdf-edit-fab"
          aria-label="Edit PDF"
          aria-expanded={askEdit}
          title="Enable editing"
          onClick={() => setAskEdit(open => !open)}
        >
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M12 20h9" />
            <path d="M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4 12.5-12.5Z" />
          </svg>
        </button>
      </div>
    )}
  </div>;
}

/* ------------------------------------------------------------------------------------------------
   Download / open the PDF WITH the highlights, pen lines and text boxes drawn into it.
   The marks are kept in the browser (localStorage) by the reader, so this works from the viewer's top bar.
   ------------------------------------------------------------------------------------------------ */
const hexParts = (hex: string): [number, number, number] => {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  const n = m ? parseInt(m[1], 16) : 0xffe36b;
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
};

export function hasPdfMarks(fileName: string): boolean {
  return loadMarks(fileName).length > 0;
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error(message)), ms);
    promise.then(
      value => { window.clearTimeout(timer); resolve(value); },
      error => { window.clearTimeout(timer); reject(error); },
    );
  });
}

async function fetchPdfBytes(src: string): Promise<Uint8Array> {
  const controller = new AbortController();
  const timer = window.setTimeout(() => controller.abort(), 30_000);
  try {
    const res = await fetch(src, { signal: controller.signal });
    if (!res.ok) throw new Error('The file could not be downloaded. Please try again.');
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (!bytes.byteLength) throw new Error('The PDF file appears to be empty. Please try again.');
    return bytes;
  } catch (error) {
    if (controller.signal.aborted) {
      throw new Error('Downloading the PDF timed out. Please check your connection and try again.');
    }
    throw error;
  } finally {
    window.clearTimeout(timer);
  }
}

/** The original PDF with my annotations drawn on top. If there are no annotations the original file is returned. */
export async function buildPdfBlob(src: string, fileName: string, includeMarks = true): Promise<Blob> {
  const marks = includeMarks ? loadMarks(fileName) : [];
  let bytes: Uint8Array | null = null;
  if (activeDoc && activeDoc.src === src) {
    // Cap getData() so a stalled PDF.js range stream falls back to a direct fetch instead of hanging forever.
    try { bytes = await withTimeout(activeDoc.doc.getData(), 5_000, 'PDF data read timed out'); } catch { bytes = null; }
  }
  if (!bytes || !bytes.byteLength) bytes = await fetchPdfBytes(src);
  if (!marks.length) return new Blob([bytes as BlobPart], { type: 'application/pdf' });
  const { PDFDocument, StandardFonts, rgb, degrees, LineCapStyle } = await import('pdf-lib');
  const pdf = await PDFDocument.load(bytes, { ignoreEncryption: true });
  const font = await pdf.embedFont(StandardFonts.HelveticaBold);
  const pages = pdf.getPages();
  const safe = (value: string) => Array.from(value).map(ch => {
    try { font.widthOfTextAtSize(ch, 10); return ch; } catch { return '?'; }   // letters Helvetica cannot draw
  }).join('');
  for (const mark of marks) {
    const page = pages[mark.page - 1];
    if (!page) continue;
    const box = page.getCropBox();
    const angle = ((page.getRotation().angle % 360) + 360) % 360;
    const dispW = angle === 90 || angle === 270 ? box.height : box.width;
    const dispH = angle === 90 || angle === 270 ? box.width : box.height;
    // percent of the shown page (from top-left)  ->  PDF coordinates (from bottom-left)
    const map = (px: number, py: number) => {
      const u = px / 100 * dispW, v = py / 100 * dispH;
      if (angle === 90) return { x: box.x + v, y: box.y + u };
      if (angle === 180) return { x: box.x + box.width - u, y: box.y + v };
      if (angle === 270) return { x: box.x + box.width - v, y: box.y + box.height - u };
      return { x: box.x + u, y: box.y + box.height - v };
    };
    if (mark.kind === 'highlight') {
      const color = rgb(...hexParts(mark.color));
      for (const r of mark.rects) {
        const a = map(r.x, r.y), b = map(r.x + r.w, r.y + r.h);
        page.drawRectangle({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(b.x - a.x), height: Math.abs(b.y - a.y), color, opacity: 0.48 });
      }
    } else if (mark.kind === 'pen' || mark.kind === 'tape') {
      const color = rgb(...hexParts(mark.color));
      const thickness = Math.max(0.8, dispW * 0.0035);
      for (let i = 0; i < mark.points.length - 1; i++) {
        page.drawLine({
          start: map(mark.points[i].x, mark.points[i].y), end: map(mark.points[i + 1].x, mark.points[i + 1].y),
          thickness: mark.kind === 'tape' ? thickness * 2.4 : thickness,
          color, opacity: mark.kind === 'tape' ? .62 : 1, lineCap: LineCapStyle.Round,
        });
      }
    } else if (mark.kind === 'image') {
      const base64 = mark.dataUrl.split(',')[1];
      if (base64) {
        const bytes = Uint8Array.from(atob(base64), char => char.charCodeAt(0));
        const embedded = /^data:image\/png/i.test(mark.dataUrl) ? await pdf.embedPng(bytes) : await pdf.embedJpg(bytes);
        const width = dispW * .28, height = width * embedded.height / embedded.width;
        const start = map(mark.x, mark.y);
        page.drawImage(embedded, { x: start.x, y: start.y - height, width, height });
      }
    } else if (mark.kind === 'text' || mark.kind === 'note') {
      const color = rgb(...hexParts(mark.color));
      const size = 11, lineHeight = size * 1.25, pad = 3;
      const maxWidth = dispW * 0.32 - pad * 2;
      const lines: string[] = [];
      for (const paragraph of safe(mark.text).split('\n')) {
        let line = '';
        for (const word of paragraph.split(/\s+/)) {
          const tryLine = line ? `${line} ${word}` : word;
          if (line && font.widthOfTextAtSize(tryLine, size) > maxWidth) { lines.push(line); line = word; } else line = tryLine;
        }
        lines.push(line);
      }
      const start = map(mark.x, mark.y);
      const widest = Math.max(...lines.map(l => font.widthOfTextAtSize(l, size)), 0);
      const top = start.y, left = start.x;   // (rotated pages keep the box upright only for 0 degrees, which is the normal case)
      if (angle === 0) {
        page.drawRectangle({ x: left, y: top - lines.length * lineHeight - pad, width: widest + pad * 2, height: lines.length * lineHeight + pad, color: rgb(1, 1, 1), opacity: 0.78 });
        lines.forEach((l, i) => page.drawText(l, { x: left + pad, y: top - pad - size - i * lineHeight + 2, size, font, color }));
      } else {
        lines.forEach((l, i) => page.drawText(l, { x: start.x, y: start.y - i * lineHeight, size, font, color, rotate: degrees(angle) }));
      }
    }
  }
  const out = await pdf.save();
  return new Blob([out as BlobPart], { type: 'application/pdf' });
}
/** Save a Blob to the computer without leaving the page. */
export function saveBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = /\.pdf$/i.test(name) ? name : `${name}.pdf`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}