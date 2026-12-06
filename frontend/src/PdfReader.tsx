// PATH: StudyPath/frontend/src/PdfReader.tsx  (replace the whole file with this)
import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as pdfjs from 'pdfjs-dist';
import 'pdfjs-dist/web/pdf_viewer.css';

type Point = { x: number; y: number };
type Rect = { x: number; y: number; w: number; h: number };
type Mark =
  | { id: string; kind: 'highlight'; page: number; color: string; rects: Rect[] }
  | { id: string; kind: 'pen'; page: number; color: string; points: Point[] }
  | { id: string; kind: 'text'; page: number; color: string; x: number; y: number; text: string };
type Mode = 'select' | 'highlight' | 'pen' | 'text' | 'eraser';
type ColorTarget = 'highlight' | 'pen' | 'text';
type PenMark = Extract<Mark, { kind: 'pen' }>;
type Box = { w: number; h: number };
type PdfDocument = Awaited<ReturnType<typeof pdfjs.getDocument>['promise']>;
type TextItem = { value: string; x: number; y: number; width: number; height: number };

const COLORS = ['#ffe36b', '#91e6b5', '#8fd5ff', '#ffaccc', '#c7a4ff'];
const INITIAL_COLORS: Record<ColorTarget, string> = {
  highlight: COLORS[0],
  pen: COLORS[0],
  text: COLORS[0],
};
const markId = () => crypto.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;
const clamp = (v: number) => Math.max(0, Math.min(100, v));
const PAGE_SCALE = 1.25;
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

function PdfPage({ doc, pageNumber, marks, query, mode, color, zoom, pageBox, forceRender, onAdd, onErase, onSearchResults }: {
  doc: PdfDocument; pageNumber: number; marks: Mark[]; query: string; mode: Mode; color: string; zoom: number;
  pageBox: Box | null; forceRender: boolean;
  onAdd: (mark: Mark) => void; onErase: (page: number, point: Point, box: Box) => void;
  onSearchResults: (page: number, matches: number) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const pageEl = useRef<HTMLDivElement>(null);
  const textLayerEl = useRef<HTMLDivElement>(null);
  const drawing = useRef<Point[]>([]);
  const erasing = useRef(false);
  const frame = useRef(0);
  const draftFinished = useRef(false);
  const [live, setLive] = useState<Point[]>([]);          // the stroke being drawn right now (shown while the mouse is still down)
  const [near, setNear] = useState(false);                // pages are only drawn when they are close to the screen
  const active = near || forceRender;
  const [text, setText] = useState<TextItem[]>([]);
  const [viewportSize, setViewportSize] = useState({ width: 0, height: 0, scale: 1 });
  const [availableWidth, setAvailableWidth] = useState(0);
  const [draft, setDraft] = useState<{ x: number; y: number; kind: 'text' } | null>(null);
  const [selection, setSelection] = useState<{ text: string; left: number; top: number } | null>(null);
  const [copyError, setCopyError] = useState(false);

  useEffect(() => {
    const el = pageEl.current;
    if (!el) return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) setNear(true);
    }, { root: el.closest('.pdf-pages'), rootMargin: '800px 0px' });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  useEffect(() => () => { if (frame.current) cancelAnimationFrame(frame.current); }, []);

  useEffect(() => {
    const container = pageEl.current?.parentElement;
    if (!container) return;
    const observer = new ResizeObserver(entries => {
      const width = entries[0]?.contentRect.width ?? 0;
      setAvailableWidth(previous => previous === width ? previous : width);
    });
    observer.observe(container);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!active || availableWidth <= 0) return;
    let cancelled = false;
    let renderTask: ReturnType<Awaited<ReturnType<typeof doc.getPage>>['render']> | undefined;
    setText([]);
    (async () => {
      const page = await doc.getPage(pageNumber);
      const fitScale = availableWidth > 0
        ? Math.min(1, availableWidth / page.getViewport({ scale: PAGE_SCALE }).width)
        : 1;
      const viewport = page.getViewport({ scale: PAGE_SCALE * zoom * fitScale });
      const outputScale = window.devicePixelRatio || 1;
      const currentCanvas = canvas.current;
      if (!currentCanvas || cancelled) return;
      setViewportSize({ width: viewport.width, height: viewport.height, scale: viewport.scale });
      currentCanvas.width = Math.floor(viewport.width * outputScale);
      currentCanvas.height = Math.floor(viewport.height * outputScale);
      currentCanvas.style.width = `${viewport.width}px`;
      currentCanvas.style.height = `${viewport.height}px`;
      const context = currentCanvas.getContext('2d');
      if (!context) throw new Error('Canvas is not available for PDF rendering.');
      renderTask = page.render({
        canvasContext: context,
        viewport,
        transform: outputScale === 1 ? undefined : [outputScale, 0, 0, outputScale, 0, 0],
      });
      await renderTask.promise;
      const content = await page.getTextContent();
      if (cancelled) return;
      const textLayerElement = textLayerEl.current;
      if (!textLayerElement || cancelled) return;
      textLayerElement.replaceChildren();
      const textLayer = new pdfjs.TextLayer({ textContentSource: content, container: textLayerElement, viewport });
      await textLayer.render();
      if (cancelled) return;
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
      textLayerEl.current?.replaceChildren();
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
    if (mode === 'highlight') {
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
    if (!draftFinished.current && draft && value.trim()) onAdd({ id: markId(), kind: draft.kind, page: pageNumber, color, x: draft.x, y: draft.y, text: value.trim() });
    draftFinished.current = true;
    setDraft(null);
  };
  const eraseAt = (position: Point) => {
    const rect = pageEl.current?.getBoundingClientRect();
    if (rect) onErase(pageNumber, position, { w: rect.width, h: rect.height });
  };
  const showLive = () => { frame.current = 0; setLive([...drawing.current]); };
  const down = (event: React.PointerEvent) => {
    const position = point(event);
    if (!position) return;
    if (mode === 'pen') {
      drawing.current = [position];
      setLive([position]);
      event.currentTarget.setPointerCapture(event.pointerId);
    } else if (mode === 'eraser') {
      erasing.current = true;                       // keep rubbing out while the mouse moves with the button held
      event.currentTarget.setPointerCapture(event.pointerId);
      eraseAt(position);
    }
  };
  const move = (event: React.PointerEvent) => {
    if (mode === 'pen' && drawing.current.length) {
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
    if (mode !== 'text') return;
    const position = point(event);
    if (!position) return;
    draftFinished.current = false;
    setDraft({ ...position, kind: mode });
  };
  const up = () => {
    if (mode === 'pen' && drawing.current.length > 1) {
      onAdd({ id: markId(), kind: 'pen', page: pageNumber, color, points: drawing.current });
    }
    drawing.current = [];
    erasing.current = false;
    if (frame.current) { cancelAnimationFrame(frame.current); frame.current = 0; }
    setLive(previous => previous.length ? [] : previous);
  };
  const placeholder: React.CSSProperties | undefined = viewportSize.width === 0 && pageBox
    ? { width: pageBox.w * zoom * Math.min(1, availableWidth > 0 ? availableWidth / pageBox.w : 1), height: pageBox.h * zoom * Math.min(1, availableWidth > 0 ? availableWidth / pageBox.w : 1) }
    : undefined;

  return <section className="pdf-page" ref={pageEl} data-page={pageNumber} style={placeholder} onMouseUp={handleSelection}>
    <canvas ref={canvas} />
    <div className="pdf-text-layer textLayer" ref={textLayerEl} aria-label={`Text on page ${pageNumber}`} style={{ width: viewportSize.width, height: viewportSize.height, '--scale-factor': viewportSize.scale } as React.CSSProperties} />
    {searchRects.map((rect, index) => <div key={index} className="pdf-search-hit pdf-hit" data-page={pageNumber} style={{ left: `${rect.x}%`, top: `${rect.y}%`, width: `${rect.w}%`, height: `${rect.h}%` }} />)}
    <svg
      className="pdf-ink"
      viewBox="0 0 100 100"
      preserveAspectRatio="none"
    >
      {marks.map(mark => mark.kind === 'highlight'
        ? mark.rects.map((rect, index) => <rect key={`${mark.id}-${index}`} x={rect.x} y={rect.y} width={rect.w} height={rect.h} fill={mark.color} fillOpacity=".48" />)
        : mark.kind === 'pen'
          ? <polyline key={mark.id} points={mark.points.map(position => `${position.x},${position.y}`).join(' ')} fill="none" stroke={mark.color} strokeWidth=".35" strokeLinecap="round" strokeLinejoin="round" />
          : null)}
      {live.length > 1 && <polyline points={live.map(position => `${position.x},${position.y}`).join(' ')} fill="none" stroke={color} strokeWidth=".35" strokeLinecap="round" strokeLinejoin="round" />}
    </svg>
    <div
      className={`pdf-interaction pdf-interaction--${mode}`}
      aria-hidden="true"
      onPointerDown={down}
      onClick={placeDraft}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
    />
    {marks.filter((mark): mark is Extract<Mark, { kind: 'text' }> => mark.kind === 'text')
      .map(mark => <div key={mark.id} className="pdf-note pdf-note--text" style={{ left: `${mark.x}%`, top: `${mark.y}%`, color: mark.color }} aria-label={mark.text}>{mark.text}</div>)}
    {draft && <textarea
      className="pdf-draft"
      autoFocus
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

export function PdfReader({ src, fileName }: { src: string; fileName: string }) {
  const [doc, setDoc] = useState<PdfDocument | null>(null);
  const [error, setError] = useState('');
  const [pageBox, setPageBox] = useState<Box | null>(null);
  const [mode, setMode] = useState<Mode>('select');
  const [colors, setColors] = useState<Record<ColorTarget, string>>(INITIAL_COLORS);
  const [query, setQuery] = useState('');
  const [zoom, setZoom] = useState(1);
  const [currentPage, setCurrentPage] = useState(1);
  const [marks, setMarks] = useState<Mark[]>(() => loadMarks(fileName));
  const [searchCounts, setSearchCounts] = useState<Record<number, number>>({});
  const [searchCursor, setSearchCursor] = useState(-1);
  const pagesEl = useRef<HTMLDivElement>(null);
  const searchTotal = Object.values(searchCounts).reduce((total, count) => total + count, 0);
  // The colour palette belongs to the tool that is switched on. With no drawing tool on, there is nothing to colour.
  const paletteTarget: ColorTarget | null = mode === 'highlight' || mode === 'pen' || mode === 'text' ? mode : null;

  useEffect(() => {
    setMarks(loadMarks(fileName));
  }, [fileName]);
  useEffect(() => {
    try {
      localStorage.setItem(storageKey(fileName), JSON.stringify(marks));
    } catch (storageError) {
      console.error('Could not save PDF annotations.', storageError);
      setError('Annotations could not be saved in this browser.');
    }
  }, [fileName, marks]);
  useEffect(() => {
    let live = true;
    let loadingTask: ReturnType<typeof pdfjs.getDocument> | undefined;
    setDoc(null);
    setError('');
    setPageBox(null);
    setSearchCounts({});
    const open = (source: string | { data: ArrayBuffer }) => {
      // Big range chunks = fewer round trips to the file server, so the first page shows sooner.
      const task = pdfjs.getDocument((typeof source === 'string' ? { url: source, rangeChunkSize: 1 << 20 } : source) as any);
      loadingTask = task;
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
      if (live) setDoc(loaded);
      else void loaded.destroy();
    })().catch(loadError => {
      if (live) {
        console.error('Could not open PDF.', loadError);
        setError('This PDF could not be opened. Download it and try again.');
      }
    });
    return () => {
      live = false;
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

  const pageMarks = (page: number) => marks.filter(mark => mark.page === page);
  const add = (mark: Mark) => setMarks(previous => [...previous, mark]);
  /** Rub out only what is under the eraser: a piece of a pen line, one line of a highlight, or a text box. */
  const erase = (page: number, position: Point, box: Box) => setMarks(previous => previous.flatMap((mark): Mark[] => {
    if (mark.page !== page) return [mark];
    if (mark.kind === 'highlight') {
      const kept = mark.rects.filter(rect => !(position.x >= rect.x && position.x <= rect.x + rect.w && position.y >= rect.y && position.y <= rect.y + rect.h));
      return kept.length === mark.rects.length ? [mark] : kept.length ? [{ ...mark, rects: kept }] : [];
    }
    if (mark.kind === 'pen') return erasePen(mark, position, box) ?? [mark];
    const at = toPx({ x: mark.x, y: mark.y }, box), c = toPx(position, box);
    const width = Math.min(box.w * 0.32, mark.text.length * 8 + 10), height = mark.text.split('\n').length * 20 + 6;
    const hit = c.x >= at.x - 6 && c.x <= at.x + width + 6 && c.y >= at.y - 6 && c.y <= at.y + height + 6;
    return hit ? [] : [mark];
  }));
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
    const target = Math.min(Math.max(page, 1), doc?.numPages || 1);
    setCurrentPage(target);
    pagesEl.current?.querySelector<HTMLElement>(`.pdf-page[data-page="${target}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  const tools: [Mode, string, string][] = [
    ['highlight', '▰', 'Highlight text'],
    ['pen', '✎', 'Draw with pen'],
    ['text', 'T', 'Add text box'],
    ['eraser', '⌫', 'Erase annotation'],
  ];
  /** Click a tool to switch it on; click the same tool again to switch it off (back to selecting text). */
  const pickTool = (id: Mode) => setMode(current => current === id ? 'select' : id);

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
      const pages = Array.from(container.querySelectorAll<HTMLElement>('.pdf-page'));
      const top = container.getBoundingClientRect().top;
      const visible = pages.find(page => page.getBoundingClientRect().bottom > top + 8);
      if (visible) setCurrentPage(Number(visible.dataset.page));
    };
    container.addEventListener('scroll', updatePage, { passive: true });
    return () => container.removeEventListener('scroll', updatePage);
  }, [doc]);

  return <div className="pdf-reader">
    <div className="pdf-tools" role="toolbar" aria-label="PDF reader tools">
      <button className={mode === 'select' ? 'on' : ''} aria-pressed={mode === 'select'} title="Select text" onClick={() => setMode('select')}>↖<span>Select text</span></button>
      {tools.map(([id, icon, label]) => <button key={id} className={mode === id ? 'on' : ''} aria-pressed={mode === id} title={mode === id ? `${label} (click again to switch off)` : label} onClick={() => pickTool(id)}>{icon}<span>{label}</span></button>)}
      {paletteTarget && <span className="pdf-color-controls" role="group" aria-label="Annotation colors">
        <span className="pdf-colors" aria-label={`Preset colors for ${paletteTarget}`}>
          {COLORS.map(value => <button key={value} className={colors[paletteTarget] === value ? 'on' : ''} style={{ backgroundColor: value }} aria-label={`Set ${paletteTarget} color to ${value}`} aria-pressed={colors[paletteTarget] === value} onClick={() => setColors(previous => ({ ...previous, [paletteTarget]: value }))} />)}
        </span>
        <label className="pdf-gradient-picker" title={`Choose custom ${paletteTarget} color`}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M12 2.8a9.2 9.2 0 1 0 0 18.4h1.2a2.1 2.1 0 0 0 1.5-3.5c-.8-.9-.2-2.2 1-2.2h1.5a3.1 3.1 0 0 0 3.1-3.1c0-5.3-4.1-9.6-8.3-9.6Z" fill="#fff" stroke="#71838a" strokeWidth="1.2" />
            <circle cx="7.5" cy="11.5" r="1.5" fill="#f06464" />
            <circle cx="9.5" cy="7.5" r="1.5" fill="#f4b942" />
            <circle cx="14" cy="7" r="1.5" fill="#58b77a" />
            <circle cx="17.5" cy="10" r="1.5" fill="#5688d8" />
            <path d="M5 17 18.5 8" stroke={colors[paletteTarget]} strokeWidth="2" strokeLinecap="round" />
          </svg>
          <input type="color" value={colors[paletteTarget]} aria-label={`Custom ${paletteTarget} color`} onChange={event => setColors(previous => ({ ...previous, [paletteTarget]: event.target.value }))} />
        </label>
      </span>}
      <div className="pdf-page-controls" aria-label="Page navigation">
        <button title="Previous page" aria-label="Previous page" disabled={!doc || currentPage <= 1} onClick={() => goToPage(currentPage - 1)}>↑</button>
        <span>{currentPage} / {doc?.numPages || '—'}</span>
        <button title="Next page" aria-label="Next page" disabled={!doc || currentPage >= (doc.numPages || 1)} onClick={() => goToPage(currentPage + 1)}>↓</button>
      </div>
      <div className="pdf-zoom" aria-label="Zoom controls">
        <button title="Zoom out" aria-label="Zoom out" disabled={zoom <= 0.6} onClick={() => setZoom(value => Math.max(0.6, Math.round((value - 0.2) * 10) / 10))}>−</button>
        <span>{Math.round(zoom * 100)}%</span>
        <button title="Zoom in" aria-label="Zoom in" disabled={zoom >= 2} onClick={() => setZoom(value => Math.min(2, Math.round((value + 0.2) * 10) / 10))}>+</button>
      </div>
      <label className="pdf-search">⌕ <input value={query} onChange={event => {
        setQuery(event.target.value);
        setSearchCounts({});
        setSearchCursor(-1);
      }} placeholder="Search in PDF" aria-label="Search in PDF" />
        {query && <><small>{searchTotal} matches</small><button title="Previous match" aria-label="Previous match" disabled={!searchTotal} onClick={() => goToSearchMatch(-1)}>‹</button><button title="Next match" aria-label="Next match" disabled={!searchTotal} onClick={() => goToSearchMatch(1)}>›</button></>}
      </label>
      <button className="pdf-clear" onClick={() => {
        if (marks.length && window.confirm('Remove all annotations from this PDF?')) setMarks([]);
      }}>Clear marks</button>
    </div>
    {error && <p className="err" role="alert">{error}</p>}
      {doc && Array.from({ length: doc.numPages }, (_, index) => <PdfPage
        key={index + 1}
        doc={doc}
        pageNumber={index + 1}
        marks={pageMarks(index + 1)}
        query={query}
        mode={mode}
        color={colors[paletteTarget ?? 'highlight']}
        zoom={zoom}
        pageBox={pageBox}
        forceRender={!!query.trim()}
        onAdd={add}
        onErase={erase}
        onSearchResults={reportSearch}
      />)}
    </div>
}