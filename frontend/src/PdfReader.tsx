import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as pdfjs from 'pdfjs-dist';
import 'pdfjs-dist/web/pdf_viewer.css';

type Point = { x: number; y: number };
type Rect = { x: number; y: number; w: number; h: number };
type Mark =
  | { id: string; kind: 'highlight'; page: number; color: string; rects: Rect[] }
  | { id: string; kind: 'pen'; page: number; color: string; points: Point[] }
  | { id: string; kind: 'text' | 'comment'; page: number; color: string; x: number; y: number; text: string };
type Mode = 'select' | 'highlight' | 'pen' | 'text' | 'comment' | 'eraser';
type ColorTarget = 'highlight' | 'pen' | 'text' | 'comment';
type PdfDocument = Awaited<ReturnType<typeof pdfjs.getDocument>['promise']>;
type TextItem = { value: string; x: number; y: number; width: number; height: number };

const COLORS = ['#ffe36b', '#91e6b5', '#8fd5ff', '#ffaccc', '#c7a4ff'];
const COLOR_TARGETS: { id: ColorTarget; name: string; short: string }[] = [
  { id: 'highlight', name: 'Highlight', short: 'H' },
  { id: 'pen', name: 'Pen', short: 'P' },
  { id: 'text', name: 'Text', short: 'T' },
  { id: 'comment', name: 'Comment', short: 'C' },
];
const INITIAL_COLORS: Record<ColorTarget, string> = {
  highlight: COLORS[0],
  pen: COLORS[0],
  text: COLORS[0],
  comment: COLORS[0],
};
const markId = () => crypto.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;
const clamp = (v: number) => Math.max(0, Math.min(100, v));
const PAGE_SCALE = 1.25;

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

function PdfPage({ doc, pageNumber, marks, query, mode, color, zoom, onAdd, onErase, onSearchResults }: {
  doc: PdfDocument; pageNumber: number; marks: Mark[]; query: string; mode: Mode; color: string; zoom: number;
  onAdd: (mark: Mark) => void; onErase: (page: number, point: Point) => void;
  onSearchResults: (page: number, matches: number) => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const pageEl = useRef<HTMLDivElement>(null);
  const textLayerEl = useRef<HTMLDivElement>(null);
  const drawing = useRef<Point[]>([]);
  const draftFinished = useRef(false);
  const [text, setText] = useState<TextItem[]>([]);
  const [viewportSize, setViewportSize] = useState({ width: 0, height: 0, scale: 1 });
  const [availableWidth, setAvailableWidth] = useState(0);
  const [draft, setDraft] = useState<{ x: number; y: number; kind: 'text' | 'comment' } | null>(null);
  const [selection, setSelection] = useState<{ text: string; left: number; top: number } | null>(null);
  const [copyError, setCopyError] = useState(false);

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
  }, [doc, pageNumber, zoom, availableWidth]);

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
  const down = (event: React.PointerEvent) => {
    const position = point(event);
    if (!position) return;
    if (mode === 'pen') {
      drawing.current = [position];
      event.currentTarget.setPointerCapture(event.pointerId);
    } else if (mode === 'eraser') {
      onErase(pageNumber, position);
    }
  };
  const placeDraft = (event: React.MouseEvent<HTMLDivElement>) => {
    if (mode !== 'text' && mode !== 'comment') return;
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
  };

  return <section className="pdf-page" ref={pageEl} data-page={pageNumber} onMouseUp={handleSelection}>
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
    </svg>
    <div
      className={`pdf-interaction pdf-interaction--${mode}`}
      aria-hidden="true"
      onPointerDown={down}
      onClick={placeDraft}
      onPointerMove={event => {
        if (mode === 'pen' && drawing.current.length) {
          const position = point(event);
          if (position) drawing.current.push(position);
        }
      }}
      onPointerUp={up}
      onPointerCancel={up}
    />
    {marks.filter((mark): mark is Extract<Mark, { kind: 'text' | 'comment' }> => mark.kind === 'text' || mark.kind === 'comment')
      .map(mark => <div key={mark.id} className={'pdf-note pdf-note--' + mark.kind} style={{ left: `${mark.x}%`, top: `${mark.y}%`, color: mark.color }} title={mark.kind === 'comment' ? mark.text : undefined} aria-label={mark.kind === 'comment' ? `Comment: ${mark.text}` : mark.text}>
        {mark.kind === 'comment' ? '💬' : mark.text}
      </div>)}
    {draft && <textarea
      className="pdf-draft"
      autoFocus
      style={{ left: `${draft.x}%`, top: `${draft.y}%` }}
      placeholder={draft.kind === 'comment' ? 'Write a comment…' : 'Write text…'}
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
  const [mode, setMode] = useState<Mode>('select');
  const [colors, setColors] = useState<Record<ColorTarget, string>>(INITIAL_COLORS);
  const [colorTarget, setColorTarget] = useState<ColorTarget>('highlight');
  const [query, setQuery] = useState('');
  const [zoom, setZoom] = useState(1);
  const [currentPage, setCurrentPage] = useState(1);
  const [marks, setMarks] = useState<Mark[]>(() => loadMarks(fileName));
  const [searchCounts, setSearchCounts] = useState<Record<number, number>>({});
  const [searchCursor, setSearchCursor] = useState(-1);
  const pagesEl = useRef<HTMLDivElement>(null);
  const searchTotal = Object.values(searchCounts).reduce((total, count) => total + count, 0);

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
    setDoc(null);
    setError('');
    setSearchCounts({});
    pdfjs.GlobalWorkerOptions.workerSrc = new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).toString();
    const loadingTask = pdfjs.getDocument(src);
    loadingTask.promise.then(loaded => {
      if (live) setDoc(loaded);
      else void loaded.destroy();
    }).catch(loadError => {
      if (live) {
        console.error('Could not open PDF.', loadError);
        setError('This PDF could not be opened. Download it and try again.');
      }
    });
    return () => {
      live = false;
      void loadingTask.destroy();
    };
  }, [src]);

  const pageMarks = (page: number) => marks.filter(mark => mark.page === page);
  const add = (mark: Mark) => setMarks(previous => [...previous, mark]);
  const erase = (page: number, position: Point) => setMarks(previous => previous.filter(mark => {
    if (mark.page !== page) return true;
    if (mark.kind === 'highlight') return !mark.rects.some(rect => position.x >= rect.x && position.x <= rect.x + rect.w && position.y >= rect.y && position.y <= rect.y + rect.h);
    if (mark.kind === 'pen') return !mark.points.some(point => Math.hypot(point.x - position.x, point.y - position.y) < 3);
    return Math.hypot(mark.x - position.x, mark.y - position.y) > 4;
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
    ['comment', '💬', 'Add comment'],
    ['eraser', '⌫', 'Erase annotation'],
  ];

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
      {tools.map(([id, icon, label]) => <button key={id} className={mode === id ? 'on' : ''} aria-pressed={mode === id} title={label} onClick={() => {
        setMode(id);
        if (id === 'highlight' || id === 'pen' || id === 'text' || id === 'comment') setColorTarget(id);
      }}>{icon}<span>{label}</span></button>)}
      <span className="pdf-color-controls" role="group" aria-label="Annotation colors">
        <span className="pdf-color-targets">
          {COLOR_TARGETS.map(target => <button
            key={target.id}
            className={colorTarget === target.id ? 'on' : ''}
            title={`Choose ${target.name} color`}
            aria-label={`Choose ${target.name} color`}
            aria-pressed={colorTarget === target.id}
            onClick={() => setColorTarget(target.id)}
          ><i style={{ backgroundColor: colors[target.id] }} />{target.short}</button>)}
        </span>
        <span className="pdf-colors" aria-label={`Preset colors for ${colorTarget}`}>
          {COLORS.map(value => <button key={value} className={colors[colorTarget] === value ? 'on' : ''} style={{ backgroundColor: value }} aria-label={`Set ${colorTarget} color to ${value}`} aria-pressed={colors[colorTarget] === value} onClick={() => setColors(previous => ({ ...previous, [colorTarget]: value }))} />)}
        </span>
        <label className="pdf-gradient-picker" title={`Choose custom ${colorTarget} color`}>
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M12 2.8a9.2 9.2 0 1 0 0 18.4h1.2a2.1 2.1 0 0 0 1.5-3.5c-.8-.9-.2-2.2 1-2.2h1.5a3.1 3.1 0 0 0 3.1-3.1c0-5.3-4.1-9.6-8.3-9.6Z" fill="#fff" stroke="#71838a" strokeWidth="1.2" />
            <circle cx="7.5" cy="11.5" r="1.5" fill="#f06464" />
            <circle cx="9.5" cy="7.5" r="1.5" fill="#f4b942" />
            <circle cx="14" cy="7" r="1.5" fill="#58b77a" />
            <circle cx="17.5" cy="10" r="1.5" fill="#5688d8" />
            <path d="M5 17 18.5 8" stroke={colors[colorTarget]} strokeWidth="2" strokeLinecap="round" />
          </svg>
          <input type="color" value={colors[colorTarget]} aria-label={`Custom ${colorTarget} color`} onChange={event => setColors(previous => ({ ...previous, [colorTarget]: event.target.value }))} />
        </label>
      </span>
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
    {!doc && !error && <p className="c pdf-loading">Loading PDF…</p>}
    <div className="pdf-pages" ref={pagesEl}>
      {doc && Array.from({ length: doc.numPages }, (_, index) => <PdfPage
        key={index + 1}
        doc={doc}
        pageNumber={index + 1}
        marks={pageMarks(index + 1)}
        query={query}
        mode={mode}
        color={colors[mode === 'highlight' || mode === 'pen' || mode === 'text' || mode === 'comment' ? mode : colorTarget]}
        zoom={zoom}
        onAdd={add}
        onErase={erase}
        onSearchResults={reportSearch}
      />)}
    </div>
  </div>;
}
