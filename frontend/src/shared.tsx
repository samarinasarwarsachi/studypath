// PATH: StudyPath/frontend/src/shared.tsx  (replace the whole file with this)
import React, { useEffect, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { api, logout, useLoad } from './api';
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
export const Okay = ({ text }: { text?: string }) => text ? <p className="okmsg" role="status">{text}</p> : null;
export const TierBadge = ({ name }: { name: string }) => <span className={'tier ' + name.toLowerCase()}>{name}</span>;

/** Trust signal next to a sharer's name: how often their files were rated right (shown only after a few ratings so one vote cannot mislead). */
export const Reliability = ({ pct, rated }: { pct: number | null; rated: number }) =>
  rated === 0 || pct === null
    ? <small className="rel-badge new" title="No rated requests yet">New sharer</small>
    : <small className={'rel-badge ' + (rated >= 3 ? (pct >= 90 ? 'high' : pct >= 60 ? 'mid' : 'low') : 'new')} title={`${pct}% of ${rated} rated file${rated === 1 ? '' : 's'} were marked right`}>
        ✓ {pct}% right · {rated} shared
      </small>;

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

export type ViewerFile = { url: string; name: string; mime?: string };
const VIEW_EVENT = 'sp:view-file';
const MIME_BY_EXT: Record<string, string> = {
  pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
  txt: 'text/plain', md: 'text/plain', csv: 'text/plain',
};
export const extOfName = (n?: string) => ((String(n || '').toLowerCase().match(/\.([a-z0-9]{1,5})$/) || [])[1]) || '';
export const mimeFor = (name?: string, mime?: string) => (mime && mime !== 'application/octet-stream' ? mime : MIME_BY_EXT[extOfName(name)] || 'application/octet-stream');

/** Show any signed file URL in the in-app viewer. */
export const viewFile = (f: ViewerFile) => window.dispatchEvent(new CustomEvent<ViewerFile>(VIEW_EVENT, { detail: f }));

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
  viewFile({ url: f.url, name: f.name || 'File', mime: f.mime });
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
export async function openNoteFile(noteId: number) {
  void import('./PdfReader').catch(() => { /* it will load again when the viewer opens */ });
  const f = await noteFileLinkOf(noteId);
  if (!f?.url) {
    noteFileLinks.delete(noteId);
    throw new Error('The file is temporarily unavailable. Please try again.');
  }
  viewFile({ url: f.url, name: f.name || 'Study Note.pdf', mime: f.mime || 'application/pdf' });
}

export function FileViewerHost() {
  const [file, setFile] = useState<ViewerFile | null>(null);
  const [src, setSrc] = useState('');          // what the viewer shows (a local blob when possible)
  const [state, setState] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle');
  const busy = React.useRef(false);                // stops a double click from starting two downloads
  const [note, setNote] = useState('');

  useEffect(() => {
    // Load the PDF viewer code while the app is idle, so the first PDF opens without waiting for it.
    const warm = () => { void import('./PdfReader').catch(() => { /* retried when a PDF is opened */ }); };
    const idle = (window as any).requestIdleCallback as undefined | ((cb: () => void) => number);
    const handle = idle ? idle(warm) : window.setTimeout(warm, 1500);
    return () => { if (idle) (window as any).cancelIdleCallback?.(handle); else window.clearTimeout(handle); };
  }, []);

  useEffect(() => {
    const on = (e: Event) => setFile((e as CustomEvent<ViewerFile>).detail);
    window.addEventListener(VIEW_EVENT, on);
    return () => window.removeEventListener(VIEW_EVENT, on);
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
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setFile(null); };
    document.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow; document.body.style.overflow = 'hidden';
    return () => { document.removeEventListener('keydown', onKey); document.body.style.overflow = prev; };
  }, [file]);

  useEffect(() => { setNote(''); busy.current = false; }, [file]);

  /** PDF: Download / New tab give the PDF WITH my highlights, pen lines and text boxes. */
  const exportPdf = async (mode: 'download' | 'tab') => {
    if (!file || busy.current) return;
    const popup = mode === 'tab' ? window.open('', '_blank') : null;   // opened now, while the click still counts
    busy.current = true; setNote('');
    try {
      const { buildPdfBlob, saveBlob } = await import('./PdfReader');
      const blob = await buildPdfBlob(file.url, file.name);
      if (mode === 'download') saveBlob(blob, file.name);
      else {
        const url = URL.createObjectURL(blob);
        if (popup) popup.location.href = url; else window.open(url, '_blank');
        setTimeout(() => URL.revokeObjectURL(url), 5 * 60_000);
      }
    } catch (e) {
      popup?.close();
      setNote(e instanceof Error ? e.message : 'The PDF could not be prepared. Please try again.');
    } finally { busy.current = false; }
  };

  if (!file) return null;
  const type = mimeFor(file.name, file.mime);
  const isImg = type.startsWith('image/'), isPdf = type === 'application/pdf', isText = type === 'text/plain';
  const canShow = isImg || isPdf || isText;
  return (
    <div className="fv" role="dialog" aria-modal="true" aria-label={'Viewing ' + file.name} onMouseDown={e => { if (e.target === e.currentTarget) setFile(null); }}>
      <div className="fv__panel">
        <div className="fv__bar">
          <b className="fv__name" title={file.name}>{file.name}</b>
          {isPdf ? <>
            <button type="button" className="pill sm" onClick={() => exportPdf('download')}>⬇ Download</button>
            <button type="button" className="pill alt sm" onClick={() => exportPdf('tab')}>↗ New tab</button>
          </> : <>
            <a className="pill sm" href={src || file.url} download={file.name}>⬇ Download</a>
            <a className="pill alt sm" href={file.url} target="_blank" rel="noopener noreferrer">↗ New tab</a>
          </>}
          <button className="fv__x" aria-label="Close viewer" onClick={() => setFile(null)}>✕</button>
        </div>
        {note && <p className="err" role="alert" style={{ margin: 0, padding: '8px 14px' }}>{note}</p>}
        <div className="fv__body">
          {state === 'ready' && canShow && isImg && <img className="fv__img" src={src} alt={file.name} />}
          {state === 'ready' && isPdf && (
            <React.Suspense fallback={<p className="fv__msg" role="status">Loading PDF viewer…</p>}>
              <PdfReader src={src || file.url} fileName={file.name} />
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