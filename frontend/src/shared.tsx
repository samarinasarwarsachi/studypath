// PATH: StudyPath/frontend/src/shared.tsx  (replace the whole file with this)
import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { Dots } from './Dots';
import { api, logout, SESSION_CLEARED_EVENT, useLoad } from './api';
import './viewer.css';

const PdfReader = React.lazy(() => import('./PdfReader').then(({ PdfReader }) => ({ default: PdfReader })));

/* Pieces shared by Books, Research and Ranking, so each is written (and fixed) once. */

export const L = (x: any): any[] => Array.isArray(x) ? x : [];
export const msgOf = (e: unknown) => (e instanceof Error ? e.message : 'Something went wrong');
export const tagList = (text: string) => text.split(',').map(t => t.trim()).filter(Boolean);

export const Err = ({ e }: { e?: string }) => e ? <p className="err" role="alert">{e}</p> : null;
/** Shown when the first load of a page fails, instead of pretending the list is empty. */
export const LoadError = ({ e, onRetry }: { e?: string; onRetry: () => void }) => e
  ? <div className="card" role="alert" style={{ borderLeft: '5px solid #d23b3b' }}><b>Could not load this page.</b><p>{e}</p><button className="pill sm" onClick={onRetry}>Try again</button></div>
  : null;
/** Success message. With onDone, it clears itself after a few seconds. */
export const Okay = ({ text, onDone }: { text?: React.ReactNode; onDone?: () => void }) => {
  useEffect(() => {
    if (!text || !onDone) return;
    const timer = window.setTimeout(onDone, 3500);
    return () => window.clearTimeout(timer);
  }, [text]);
  return text ? <p className="okmsg" role="status">{text}</p> : null;
};
export const TierBadge = ({ name }: { name: string }) => <span className={'tier ' + name.toLowerCase()}>{name}</span>;

/** One scale for every place a rating is shown. */
export const ratingLevel = (pct: number | null, rated: number) =>
  rated === 0 || pct === null ? { key: 'none', label: 'Not rated yet' }
  : rated <= 2 ? { key: 'new', label: 'New sharer' }
  : pct >= 90 ? { key: 'high', label: 'Highly reliable' }
  : pct >= 70 ? { key: 'mid', label: 'Mostly reliable' }
  : { key: 'low', label: 'Low reliability' };

/** Trust signal next to a sharer's name. */
export const Reliability = ({ pct, rated, status }: { pct: number | null; rated: number; status?: string | null }) => {
  const { key, label } = ratingLevel(pct, rated);
  const displayLabel = status || label;
  const text = key === 'none' ? displayLabel
    : key === 'new' ? `${pct ?? 0}% · ${displayLabel} (${rated} request${rated === 1 ? '' : 's'})`
    : `✓ ${pct}% · ${displayLabel} (${rated} requests)`;
  return <small className={'rel-badge ' + (key === 'none' ? 'new' : key)} title={displayLabel}>{text}</small>;
};

/* ---------------------------------------------------------------------------------------------
   File viewer (replaces the old pop-up approach).
   Browsers block window.open() once an await has happened, which caused the red "blocked the pop-up"
   warning. Now the file opens INSIDE the app in a full-screen viewer, so there is no pop-up at all.
   <FileViewerHost /> is mounted once in App.tsx and listens for the event fired by viewFile().
   --------------------------------------------------------------------------------------------- */

   /** Top bar for every page: Back at the left corner, Log out at the right corner (Back is hidden on Home). */
export function PageBar() {
  const nav = useNavigate(), { pathname } = useLocation(), [busy, setBusy] = useState(false);
  const back = () => (window.history.length > 1 ? nav(-1) : nav('/'));
  const out = async () => {
    if (busy || !window.confirm('Log out of StudyPath?')) return;
    setBusy(true);
    await logout();
  };
  // return (
  //   <div className="pagebar">
  //     {pathname !== '/' && <button className="pagebar__icon pagebar__back" onClick={back} aria-label="Go back" title="Back">
  //       <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19 12H5m0 0 7-7m-7 7 7 7" /></svg>
  //     </button>}
      
  //     <div className="pagebar__actions">
  //       <button className="pagebar__icon pagebar__logout" onClick={out} disabled={busy} aria-label="Log out" title="Log out">
  //         <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M14 4h4a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-4M10 16l4-4-4-4m4 4H3" /></svg>
  //       </button>
  //     </div>
  //   </div>
  // );
}

export type ViewerFile = { url: string; name: string; mime?: string; canEdit?: boolean; edit?: boolean };
const VIEW_EVENT = 'sp:view-file';
const ACTIVE_VIEWER_KEY = 'studypath:active-viewer';
type SavedViewer = { type: 'item' | 'note'; id: number };

const saveActiveViewer = (entry: SavedViewer | null) => {
  try {
    if (entry) sessionStorage.setItem(ACTIVE_VIEWER_KEY, JSON.stringify(entry));
    else sessionStorage.removeItem(ACTIVE_VIEWER_KEY);
  } catch { /* ignore storage errors */ }
};

const readActiveViewer = (): SavedViewer | null => {
  try {
    const raw = sessionStorage.getItem(ACTIVE_VIEWER_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SavedViewer>;
    if ((parsed.type === 'item' || parsed.type === 'note') && typeof parsed.id === 'number' && Number.isSafeInteger(parsed.id)) {
      return { type: parsed.type, id: parsed.id };
    }
    return null;
  } catch {
    return null;
  }
};

const hasStoredPdfMarks = (fileName: string): boolean => {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(`studypath:pdf-marks:${fileName}`) || '[]');
    return Array.isArray(value) && value.length > 0;
  } catch {
    return false;
  }
};

const isInlineWorkerPdfUrl = (rawUrl: string): boolean => {
  try {
    const u = new URL(rawUrl, window.location.href);
    return /^\/file\/[1-9]\d*$/.test(u.pathname) && u.searchParams.has('t');
  } catch {
    return false;
  }
};

const writePopupState = (popup: Window, title: string, message: string, fallbackUrl?: string, isError = false) => {
  try {
    const doc = popup.document;
    doc.title = title;
    const style = doc.createElement('style');
    style.textContent = [
      'body{margin:0;min-height:100vh;display:grid;place-items:center;font-family:system-ui,-apple-system,Segoe UI,Arial,sans-serif;background:#eef3f5;color:#18343e;padding:24px;box-sizing:border-box}',
      '.box{max-width:420px;width:100%;background:#fff;border:1px solid #cdd8dc;border-radius:16px;padding:24px;text-align:center;box-shadow:0 12px 32px rgba(8,40,52,.08)}',
      '.spin{width:28px;height:28px;margin:0 auto 14px;border:3px solid #d5e1e5;border-top-color:#186c83;border-radius:50%;animation:s .75s linear infinite}',
      'h1{margin:0 0 8px;font-size:17px;line-height:1.35;overflow-wrap:anywhere}',
      'p{margin:0 0 16px;font-size:13.5px;color:#4a636c;line-height:1.45}',
      'a,button{display:inline-block;padding:9px 16px;border-radius:999px;border:1px solid #186c83;background:#186c83;color:#fff;font:600 13px system-ui,sans-serif;text-decoration:none;cursor:pointer;margin:4px}',
      'button.alt{background:#fff;color:#18343e;border-color:#c6d3d7}',
      '@keyframes s{to{transform:rotate(360deg)}}',
    ].join('');
    doc.head.replaceChildren(style);
    const box = doc.createElement('div');
    box.className = 'box';
    if (!isError) {
      const spin = doc.createElement('div');
      spin.className = 'spin';
      box.appendChild(spin);
    }
    const h1 = doc.createElement('h1');
    h1.textContent = title;
    const p = doc.createElement('p');
    p.textContent = message;
    box.appendChild(h1);
    box.appendChild(p);
    if (fallbackUrl) {
      const link = doc.createElement('a');
      link.href = fallbackUrl;
      link.rel = 'noopener noreferrer';
      link.textContent = 'Open original PDF';
      box.appendChild(link);
    }
    if (isError) {
      const closeBtn = doc.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'alt';
      closeBtn.textContent = 'Close tab';
      closeBtn.onclick = () => popup.close();
      box.appendChild(closeBtn);
    }
    doc.body.replaceChildren(box);
  } catch { /* popup may have been closed or navigated */ }
};

const MIME_BY_EXT: Record<string, string> = {
  pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
  txt: 'text/plain', md: 'text/plain', csv: 'text/plain',
};
export const extOfName = (n?: string) => ((String(n || '').toLowerCase().match(/\.([a-z0-9]{1,5})$/) || [])[1]) || '';
export const mimeFor = (name?: string, mime?: string) => (mime && mime !== 'application/octet-stream' ? mime : MIME_BY_EXT[extOfName(name)] || 'application/octet-stream');

const dispatchView = (f: ViewerFile) => window.dispatchEvent(new CustomEvent<ViewerFile>(VIEW_EVENT, { detail: f }));

/** Show any signed file URL in the in-app viewer. */
export const viewFile = (f: ViewerFile) => {
  saveActiveViewer(null);
  dispatchView(f);
};

type FileLink = { url: string; name?: string; mime?: string };
/* The signed file link is kept for one minute (it is valid for 15), so hovering "Open & read" and then clicking it
   needs only one request, and opening the same file again is instant. */
const fileLinks = new Map<number, { at: number; link: Promise<FileLink> }>();
const FILE_LINK_MS = 60_000;
const fileLinkOf = (itemId: number): Promise<FileLink> => {
  const hit = fileLinks.get(itemId);
  if (hit && Date.now() - hit.at < FILE_LINK_MS) return hit.link;
  const link = api<FileLink>(`/items/${itemId}/file`);
  fileLinks.set(itemId, { at: Date.now(), link });
  link.catch(() => fileLinks.delete(itemId));
  return link;
};
export type RecentReadEntry = { id: number; at: number };
export const RECENT_READS_EVENT = 'sp:recent-reads';
export const NOTIFICATIONS_READ_EVENT = 'sp:notifications-read';

const recentReadsKey = () => {
  try {
    const sub = JSON.parse(atob(String(localStorage.token || '').split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).sub || '';
    return `studypath:recent-reads:${sub}`;
  } catch {
    return 'studypath:recent-reads:anon';
  }
};

export const getRecentReads = (): RecentReadEntry[] => {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(recentReadsKey()) || '[]');
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (x): x is RecentReadEntry =>
        Boolean(x) && typeof (x as RecentReadEntry).id === 'number' && typeof (x as RecentReadEntry).at === 'number',
    );
  } catch {
    return [];
  }
};

const recordRecentRead = (itemId: number) => {
  try {
    const next: RecentReadEntry[] = [{ id: itemId, at: Date.now() }, ...getRecentReads().filter(x => x.id !== itemId)].slice(0, 20);
    localStorage.setItem(recentReadsKey(), JSON.stringify(next));
    window.dispatchEvent(new Event(RECENT_READS_EVENT));
  } catch { /* ignore storage errors */ }
};

/** Get everything ready before the click: the PDF viewer code and the file link. Called when the pointer reaches "Open & read". */
export const prefetchMyFile = (itemId: number) => {
  void import('./PdfReader').catch(() => { /* it will load again when the viewer opens */ });
  void fileLinkOf(itemId).catch(() => { /* the real click shows the error */ });
};

/** Open the file I saved with a book or paper. It opens in the in-app viewer (no new tab, so nothing can be blocked). */
export async function openMyFile(itemId: number) {
  void import('./PdfReader').catch(() => { /* it will load again when the viewer opens */ }); // start loading the PDF viewer while the file link is being fetched
  const f = await fileLinkOf(itemId);
  if (!f?.url) { fileLinks.delete(itemId); throw new Error('The file is temporarily unavailable. Please try again.'); }
  saveActiveViewer({ type: 'item', id: itemId });
  recordRecentRead(itemId);
  dispatchView({ url: f.url, name: f.name || 'File', mime: f.mime, canEdit: true });
}

const noteFileLinks = new Map<number, { at: number; link: Promise<FileLink> }>();
const noteFileLinkOf = (noteId: number): Promise<FileLink> => {
  const hit = noteFileLinks.get(noteId);
  if (hit && Date.now() - hit.at < FILE_LINK_MS) return hit.link;
  const link = api<FileLink>(`/notes/${noteId}/file`);
  noteFileLinks.set(noteId, { at: Date.now(), link });
  link.catch(() => noteFileLinks.delete(noteId));
  return link;
};

/** Preload the PDF reader chunk and signed URL when hovering an uploaded PDF note. */
export const prefetchNoteFile = (noteId: number) => {
  void import('./PdfReader').catch(() => { /* it will load again when the viewer opens */ });
  void noteFileLinkOf(noteId).catch(() => { /* the real click shows the error */ });
};

/** Open an uploaded PDF note using the same in-app PdfReader as Books and Research. */
export async function openNoteFile(noteId: number, edit = false) {
  void import('./PdfReader').catch(() => { /* it will load again when the viewer opens */ });
  const f = await noteFileLinkOf(noteId);
  if (!f?.url) {
    noteFileLinks.delete(noteId);
    throw new Error('The file is temporarily unavailable. Please try again.');
  }
  saveActiveViewer({ type: 'note', id: noteId });
  dispatchView({ url: f.url, name: f.name || 'Study Note.pdf', mime: f.mime || 'application/pdf', canEdit: true, edit });
}

export function FileViewerHost() {
  const [file, setFile] = useState<ViewerFile | null>(null);
  const [src, setSrc] = useState('');          // what the viewer shows (a local blob when possible)
  const [state, setState] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const [fullTab, setFullTab] = useState(true);
  const busy = React.useRef(false);                // stops a double click from starting two downloads
  const [note, setNote] = useState('');
  const manuallyOpened = React.useRef(false);

  const closeViewer = () => {
    saveActiveViewer(null);
    setFile(null);
  };

  useEffect(() => {
    // Load the PDF viewer code while the app is idle, so the first PDF opens without waiting for it.
    const warm = () => { void import('./PdfReader').catch(() => { /* retried when a PDF is opened */ }); };
    const idle = (window as any).requestIdleCallback as undefined | ((cb: () => void) => number);
    const handle = idle ? idle(warm) : window.setTimeout(warm, 1500);
    return () => { if (idle) (window as any).cancelIdleCallback?.(handle); else window.clearTimeout(handle); };
  }, []);

  useEffect(() => {
    const on = (e: Event) => {
      manuallyOpened.current = true;
      setFile((e as CustomEvent<ViewerFile>).detail);
    };
    const onClear = () => {
      saveActiveViewer(null);
      setFile(null);
    };
    window.addEventListener(VIEW_EVENT, on);
    window.addEventListener(SESSION_CLEARED_EVENT, onClear);
    return () => {
      window.removeEventListener(VIEW_EVENT, on);
      window.removeEventListener(SESSION_CLEARED_EVENT, onClear);
    };
  }, []);

  // If the browser reloaded or discarded the tab while a book/note PDF was open, restore it automatically.
  useEffect(() => {
    const saved = readActiveViewer();
    if (!saved) return;
    let cancelled = false;
    (saved.type === 'item' ? fileLinkOf(saved.id) : noteFileLinkOf(saved.id))
      .then(f => {
        if (cancelled || manuallyOpened.current) return;
        if (!f?.url) {
          saveActiveViewer(null);
          return;
        }
        setFile({
          url: f.url,
          name: f.name || (saved.type === 'note' ? 'Study Note.pdf' : 'File'),
          mime: f.mime || (saved.type === 'note' ? 'application/pdf' : undefined),
          canEdit: true,
        });
      })
      .catch(() => {
        if (!cancelled) saveActiveViewer(null);
      });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!file) { setSrc(''); setState('idle'); return; }
    let live = true, blobUrl = '';
    const type = mimeFor(file.name, file.mime);
    if (type === 'application/pdf') {
      // The PDF viewer downloads the file itself and shows the first pages while the rest is still arriving,
      // so there is no need to download the whole file here first.
      setSrc(file.url); setState('ready');
      return;
    }
    setState('loading'); setSrc('');
    (async () => {
      try {
        // A local copy avoids the storage server's "sandbox" headers, which stop PDFs rendering inside a frame.
        const res = await fetch(file.url);
        if (!res.ok) throw new Error('download failed');
        const blob = await res.blob();
        blobUrl = URL.createObjectURL(new Blob([blob], { type }));
        if (live) { setSrc(blobUrl); setState('ready'); }
      } catch {
        if (live) { setSrc(file.url); setState('ready'); } // fall back to the direct link
      }
    })();
    return () => { live = false; if (blobUrl) URL.revokeObjectURL(blobUrl); };
  }, [file]);

  useEffect(() => {
    if (!file) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') closeViewer(); };
    document.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow; document.body.style.overflow = 'hidden';
    return () => { document.removeEventListener('keydown', onKey); document.body.style.overflow = prev; };
  }, [file]);

  useEffect(() => { setNote(''); busy.current = false; }, [file]);

  /** PDF: Download / New tab give the PDF WITH my highlights, pen lines and text boxes. */
  const exportPdf = async (mode: 'download' | 'tab') => {
    if (!file || busy.current) return;

    const allowMarks = Boolean(file.canEdit);
    const hasAnnotations = allowMarks && hasStoredPdfMarks(file.name);

    // Fast path for unannotated (or read-only unsaved) PDFs served inline by the Cloudflare Worker: open directly with no blank wait page.
    if (mode === 'tab' && !hasAnnotations && isInlineWorkerPdfUrl(file.url)) {
      window.open(file.url, '_blank', 'noopener,noreferrer');
      return;
    }

    const popup = mode === 'tab' ? window.open('', '_blank') : null;   // opened now, while the click still counts
    const fallbackUrl = isInlineWorkerPdfUrl(file.url) ? file.url : undefined;
    if (popup) {
      writePopupState(
        popup,
        `Opening ${file.name}…`,
        hasAnnotations
          ? 'Preparing your PDF with saved annotations. This usually takes a few seconds.'
          : 'Loading your PDF in this tab…',
        fallbackUrl,
      );
    }

    busy.current = true; setNote('');
    let timeoutId = 0;
    try {
      const { buildPdfBlob, saveBlob } = await import('./PdfReader');
      const blob = await new Promise<Blob>((resolve, reject) => {
        timeoutId = window.setTimeout(() => reject(new Error('Preparing the PDF took too long. Please try again.')), 45_000);
        buildPdfBlob(file.url, file.name, allowMarks).then(resolve, reject);
      });
      if (mode === 'download') saveBlob(blob, file.name);
      else if (popup && !popup.closed) {
        const url = URL.createObjectURL(blob);
        popup.location.replace(url);
        setTimeout(() => URL.revokeObjectURL(url), 10 * 60_000);
      } else if (!popup) {
        const url = URL.createObjectURL(blob);
        window.open(url, '_blank', 'noopener,noreferrer');
        setTimeout(() => URL.revokeObjectURL(url), 10 * 60_000);
      }
    } catch (e) {
      const message = e instanceof Error ? e.message : 'The PDF could not be prepared. Please try again.';
      if (popup && !popup.closed) {
        writePopupState(popup, 'Could not open PDF', message, fallbackUrl, true);
      }
      setNote(message);
    } finally {
      window.clearTimeout(timeoutId);
      busy.current = false;
    }
  };

  if (!file) return null;
  const type = mimeFor(file.name, file.mime);
  const isImg = type.startsWith('image/'), isPdf = type === 'application/pdf', isText = type === 'text/plain';
  const canShow = isImg || isPdf || isText;
  return (
    <div
      className={`fv${fullTab ? ' fv--full' : ''}`}
      role="dialog"
      aria-modal="true"
      aria-label={'Viewing ' + file.name}
      onMouseDown={e => { if (e.target === e.currentTarget) closeViewer(); }}
    >
      <div className="fv__panel">
        <div className="fv__bar">
          <b className="fv__name" title={file.name}>{file.name}</b>
          <button
            type="button"
            className="pill alt sm fv__expand"
            aria-pressed={fullTab}
            title={fullTab ? 'Switch to smaller window' : 'Expand to full tab'}
            onClick={() => setFullTab(v => !v)}
          >
            {fullTab ? '⤡ Window' : '⤢ Full tab'}
          </button>
          {isPdf ? <>
            <button type="button" className="pill sm" onClick={() => exportPdf('download')}>⬇ Download</button>
            <button type="button" className="pill alt sm" onClick={() => exportPdf('tab')}>↗ New tab</button>
          </> : <>
            <a className="pill sm" href={src || file.url} download={file.name}>⬇ Download</a>
            <a className="pill alt sm" href={file.url} target="_blank" rel="noopener noreferrer">↗ New tab</a>
          </>}
          <button className="fv__x" aria-label="Close viewer" onClick={closeViewer}>✕</button>
        </div>
        {note && <p className="err" role="alert" style={{ margin: 0, padding: '8px 14px' }}>{note}</p>}
        <div className="fv__body">
          {state === 'ready' && canShow && isImg && <img className="fv__img" src={src} alt={file.name} />}
          {state === 'ready' && isPdf && (
<React.Suspense fallback={<p className="fv__msg" role="status">Loading PDF viewer<Dots /></p>}>
  <PdfReader
    src={src || file.url}
    fileName={file.name}
    canEdit={Boolean(file.canEdit)}
    startEditing={file.edit}
  />
</React.Suspense>
          )}
          {state === 'ready' && canShow && !isImg && !isPdf && <iframe className="fv__frame" src={src} title={file.name} />}
          {state === 'ready' && !canShow && (
            <div className="fv__msg c"><div style={{ fontSize: 54 }}>📄</div><p>This file type cannot be previewed in the browser.</p>
              <a className="pill" href={src || file.url} download={file.name}>⬇ Download {file.name}</a></div>
          )}
        </div>
      </div>
    </div>
  );
}

/** Dialog: Escape closes it, screen readers announce it, and the close button is labelled. */
export function Modal({ onClose, label, children }: { onClose: () => void; label: string; children: React.ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="modal">
      <div className="mbox" role="dialog" aria-modal="true" aria-label={label}>
        <button className="ci" aria-label="Close" onClick={onClose}>‹</button>
        {children}
      </div>
    </div>
  );
}

/* ---- Shared theme-aligned confirmation popup (replaces browser window.confirm) ---- */
export type ConfirmOptions = {
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
};

type ConfirmRequest = ConfirmOptions & { resolve: (ok: boolean) => void };
const CONFIRM_EVENT = 'sp:confirm-modal';

export function askConfirm(options: ConfirmOptions): Promise<boolean> {
  return new Promise((resolve) => {
    window.dispatchEvent(new CustomEvent<ConfirmRequest>(CONFIRM_EVENT, { detail: { ...options, resolve } }));
  });
}

export function ConfirmModalHost() {
  const [req, setReq] = useState<ConfirmRequest | null>(null);

  useEffect(() => {
    const onReq = (e: Event) => {
      const detail = (e as CustomEvent<ConfirmRequest>).detail;
      if (detail) setReq(detail);
    };
    window.addEventListener(CONFIRM_EVENT, onReq);
    return () => window.removeEventListener(CONFIRM_EVENT, onReq);
  }, []);

  const answer = (ok: boolean) => {
    const current = req;
    setReq(null);
    current?.resolve(ok);
  };

  useEffect(() => {
    if (!req) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        answer(false);
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [req]);

  if (!req) return null;
  return createPortal(
    <div
      className="modal sp-confirm-overlay"
      onClick={(e) => {
        if (e.target === e.currentTarget) answer(false);
      }}
    >
      <div className="mbox sp-confirm-box" role="alertdialog" aria-modal="true" aria-label={req.title}>
        <div className="sp-confirm-head">
          <span className="sp-confirm-spacer" />
          <h3>{req.title}</h3>
          <button type="button" className="sp-confirm-close" aria-label="Close" onClick={() => answer(false)}>
            ×
          </button>
        </div>
        <p className="sp-confirm-msg">{req.message}</p>
        <div className="sp-confirm-acts">
          <button type="button" className="sp-confirm-btn" onClick={() => answer(false)}>
            {req.cancelLabel || 'Cancel'}
          </button>
          <button
            type="button"
            autoFocus
            className={`sp-confirm-btn ${req.danger ? 'sp-confirm-btn--danger' : 'sp-confirm-btn--primary'}`}
            onClick={() => answer(true)}
          >
            {req.confirmLabel || 'Confirm'}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

/* ---- Copyright reminder (risk R10): nobody attaches a file without confirming they may share it ---- */
export const SHARE_CONFIRM = 'Do you have the right to share this file? Do not upload pirated or copyrighted material you may not distribute. Reported files are removed and accounts can be suspended.';
export const ShareConsent = ({ checked, onChange }: { checked: boolean; onChange: (v: boolean) => void }) => (
  <label className="consent"><input type="checkbox" checked={checked} onChange={e => onChange(e.target.checked)} />
    <span>I have the right to share this file. It is not pirated or copyrighted material I may not distribute.</span></label>
);

/* ---- Which of my requests are still open? Keeps "Requested ✓" correct even after a page reload ---- */
export const REQ_LABEL: Record<string, string> = { pending: 'Requested ✓', accepted: 'Accepted ✓', sent: 'File received ✓' };
export function useRequestStatus() {
  const [rows] = useLoad('/requests?dir=from');
  const [local, setLocal] = useState<Record<string, string>>({});
  const open = new Map<string, string>();
  L(rows).forEach(x => { if (REQ_LABEL[x.status]) open.set(x.resource_id + ':' + x.peer_id, x.status); });
  return {
    statusOf: (resourceId: number, ownerId: string): string | undefined => local[resourceId + ':' + ownerId] ?? open.get(resourceId + ':' + ownerId),
    mark: (resourceId: number, ownerId: string) => setLocal(s => ({ ...s, [resourceId + ':' + ownerId]: 'pending' })),
  };
}

/** "Needs your attention" strip: only appears when something is waiting for the student. */
export function SharingStatus() {
  const [o] = useLoad('/sharing/overview');
  if (!o || Array.isArray(o)) return null;
  const n = (v: number, one: string, many: string) => `${v} ${v === 1 ? one : many}`;
  const items = [
    o.incoming_pending > 0 && n(o.incoming_pending, 'request is waiting for your reply', 'requests are waiting for your reply'),
    o.awaiting_my_file > 0 && n(o.awaiting_my_file, 'accepted request is waiting for your file', 'accepted requests are waiting for your file'),
    o.to_rate > 0 && n(o.to_rate, 'received file to save and rate', 'received files to save and rate'),
    o.outgoing_open > 0 && n(o.outgoing_open, 'request you sent is still open', 'requests you sent are still open'),
  ].filter(Boolean) as string[];
  if (!items.length) return null;
  return (
    <div className="card rs-status">
      <b>Needs your attention</b>
      {items.map(t => <span key={t} className="rs-chip">{t}</span>)}
      <Link className="pill sm" to="/messages">Open Messages</Link>
    </div>
  );
}