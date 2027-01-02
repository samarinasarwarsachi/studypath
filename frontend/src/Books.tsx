// PATH: StudyPath/frontend/src/Books.tsx
import React, { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, useLoad, validateMultipartFile } from './api';
import { ActionMenu, Dropdown, type DropdownOption } from './Dropdown';
import { useMultipartUpload } from './MultipartUploadControl';
import { RenameItem, deleteItem } from './ResourceCard';
import { FolderPicker, emptyPick, pickReady, resolveFolder } from './FolderPicker';
import { Err, L, LoadError, Modal, Okay, SHARE_CONFIRM, ShareConsent, askConfirm, msgOf, openMyFile, prefetchMyFile } from './shared';
import { Crumbs, ExternalDropDestination, FolderGlyph, FolderHero, FolderTiles, dragProps, pathOf, useFolderBrowser, type Browser, type FolderView } from './Folders';
import { Dots } from './Dots';
import { Icon } from './icons';
import './resources.css';
import './research.css';
import './books.css';
import './notes.css';
import PdfCover from './PdfCover';

/* Books hub: unified Drive-style folders & files experience.
   - Grid | List view toggle works on BOTH Folders (root & nested) and Files.
   - Every toolbar control shares an exact 40px height for crisp horizontal alignment.
   - Folder tiles and File cards share the exact same minmax(260px, 1fr) grid width, 14px radius, and 42px icon tile.
   - Adding a book = choosing its file; title is derived from filename. */

type Book = {
  id: number;
  title: string;
  author: string;
  has_file: boolean;
  file_id: number | string | null;
  file_status: 'ready' | 'quarantined' | null;
  added_at: string;
  notes: string | null;
  tags: string[];
  is_favorite: boolean;
  folder_id: number | null;
};
type Filter = 'all' | 'fav';
type Sort = 'added' | 'title' | 'author';

const VIEW_KEY = 'studypath:books-view';
const SORT_OPTIONS: DropdownOption[] = [
  { value: 'added', label: 'Recently added' },
  { value: 'title', label: 'Title A–Z' },
  { value: 'author', label: 'Author A–Z' },
];

const readSavedView = (): FolderView => {
  try { return localStorage.getItem(VIEW_KEY) === 'list' ? 'list' : 'grid'; } catch { return 'grid'; }
};

const titleFromFile = (name: string) =>
  name.replace(/\.[^./\\]+$/, '').replace(/\s+/g, ' ').trim().slice(0, 300) || 'Untitled book';

const shortDate = (iso: string) => {
  const d = new Date(iso);
  return isNaN(d.getTime()) ? '—' : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
};

const DocGlyph = ({ size = 20 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M14 2H7a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7l-5-5Z" />
    <path d="M14 2v5h5M9 13h6M9 17h4" />
  </svg>
);

const GridGlyph = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" aria-hidden="true">
    <rect x="3" y="3" width="7" height="7" rx="1.5" />
    <rect x="14" y="3" width="7" height="7" rx="1.5" />
    <rect x="3" y="14" width="7" height="7" rx="1.5" />
    <rect x="14" y="14" width="7" height="7" rx="1.5" />
  </svg>
);

const ListGlyph = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" aria-hidden="true">
    <path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01" />
  </svg>
);

/* ---------- Details modal ---------- */
function BookModal({ b, onClose, onChanged }: { b: Book; onClose: () => void; onChanged: () => void }) {
  const [pick, setPick] = useState(emptyPick(b.folder_id));
  const [notes, setNotes] = useState(b.notes ?? '');
  const [hasFile, setHasFile] = useState(b.has_file);
  const [fileStatus, setFileStatus] = useState(b.file_status);
  const [fileId, setFileId] = useState(b.file_id);
  const [status, setStatus] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const multipart = useMultipartUpload();

  const save = async () => {
    if (pick.isNew && !pick.name.trim()) {
      setMsg('Enter a name for the new folder.');
      return;
    }
    setBusy(true);
    setMsg('');
    try {
      const folder_id = pickReady(pick) ? await resolveFolder(pick) : b.folder_id;
      await api('/items/' + b.id, { method: 'PATCH', body: { notes, folder_id } });
      onChanged();
      onClose();
    } catch (e) { setMsg(msgOf(e)); }
    setBusy(false);
  };

  const attach = async (file?: File) => {
    if (!file) return;
    if (!(await askConfirm({
      title: 'Share this file?',
      message: SHARE_CONFIRM,
      confirmLabel: 'I have the right',
    }))) return;
    setBusy(true);
    try {
      if (file.size > 20 * 1024 * 1024) {
        validateMultipartFile(file, 'textbook');
        const uploaded = await multipart.upload(file, 'textbook');
        const attached = await api<{ fileId: number | string; file_status: Book['file_status'] }>(`/items/${b.id}/file`, { method: 'POST', body: { file_id: uploaded.fileId } });
        setFileId(attached.fileId);
        setFileStatus(attached.file_status);
      } else {
        const form = new FormData();
        form.append('file', file);
        const attached = await api<{ fileId: number | string; file_status: Book['file_status'] }>(`/items/${b.id}/file`, { method: 'POST', form });
        setFileId(attached.fileId);
        setFileStatus(attached.file_status);
      }
      setHasFile(true);
      setMsg('');
      setStatus('');
      onChanged();
    } catch (e) {
      setMsg(msgOf(e));
    } finally {
      setBusy(false);
    }
  };

  const read = async () => {
    try { await openMyFile(b.id); setMsg(''); } catch (e) { setMsg(msgOf(e)); }
  };

  const deleteFile = async () => {
    if (!fileId) return;
    if (hasFile && !(await askConfirm({
      title: 'Delete file permanently?',
      message: 'This stored file will be deleted permanently. This cannot be undone.',
      confirmLabel: 'Delete file',
      danger: true,
    }))) return;
    setBusy(true);
    setMsg('');
    setStatus('');
    try {
      if (hasFile) {
        await api(`/items/${b.id}/file`, { method: 'DELETE' });
        setHasFile(false);
        setFileStatus(null);
      }
      const deletion = await api<{ state: 'pending' | 'completed' }>(`/storage/files/${fileId}`, { method: 'DELETE' });
      if (deletion.state === 'completed') {
        setFileId(null);
        setStatus('File permanently deleted.');
      } else {
        setStatus('File deletion is queued and will complete shortly.');
      }
      onChanged();
    } catch (e) { setMsg(msgOf(e)); }
    finally { setBusy(false); }
  };

  return (
    <Modal onClose={onClose} label={b.title}>
      <h3>{b.title}</h3>
      {b.author && <p className="c"><small>{b.author}</small></p>}

      <label className="lbl">Folder</label>
      <FolderPicker value={pick} onChange={setPick} />

      <label className="lbl" htmlFor="bk-notes">My notes (private)</label>
      <textarea
        id="bk-notes"
        rows={4}
        value={notes}
        maxLength={4000}
        placeholder="Chapters to revise, page numbers, questions…"
        onChange={e => setNotes(e.target.value)}
      />

      <label className="lbl">Book file</label>
      <div className="rp-chips">
        {hasFile ? (
          <>
            <span className={`badge${fileStatus === 'ready' ? ' ready' : ''}`}>
              {fileStatus === 'ready' ? 'File available. You can send it in one tap.' : fileStatus === 'quarantined' ? 'Legacy file unavailable' : 'File unavailable'}
            </span>
            {fileStatus === 'ready' && <button className="pill sm" onClick={read}>Open &amp; read</button>}
            {fileId && <button className="pill alt sm" disabled={busy} onClick={() => { void deleteFile(); }}>Delete file</button>}
          </>
        ) : fileId ? (
          <button className="pill alt sm" disabled={busy} onClick={() => { void deleteFile(); }}>Delete file</button>
        ) : (
          <label className="resource-file-picker">
            Choose file
            <input type="file" hidden disabled={busy} onChange={e => { void attach(e.target.files?.[0]); e.target.value = ''; }} />
          </label>
        )}
      </div>

      <Err e={msg} />
      {status && <p role="status">{status}</p>}

      <div className="bk-footer">
        <button
          className="pill"
          disabled={busy || multipart.busy || (pick.isNew && !pick.name.trim())}
          onClick={save}
        >
          {busy || multipart.busy ? <span>Saving<Dots /></span> : 'Save changes'}
        </button>
      </div>
    </Modal>
  );
}

/* ---------- Add a book modal ---------- */
function AddBook({ br, initialFile, initialFolderId, initialConsent = false, initialAutoCreate = false, onClose, onDone }: {
  br: Browser; initialFile?: File | null; initialFolderId?: number | null; initialConsent?: boolean; initialAutoCreate?: boolean; onClose: () => void; onDone: (note?: string) => void;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [agreed, setAgreed] = useState(false);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [createdId, setCreatedId] = useState<number | null>(null);
  const multipart = useMultipartUpload();
  const folderId = initialFolderId === undefined ? br.curId : initialFolderId;
  const autoSubmitted = React.useRef(false);

  React.useEffect(() => {
    if (initialFile) { setFile(initialFile); setAgreed(initialConsent); }
  }, [initialFile, initialConsent]);

  const create = async () => {
    setErr('');
    if (!file) return setErr(createdId ? 'Select the same file again to retry.' : 'Choose the book file first.');
    if (!agreed) return setErr('Please confirm that you have the right to share the file');
    setBusy(true);
    try {
      const made = createdId
        ? { id: createdId }
        : await api<{ id: number }>('/items', {
            method: 'POST',
            body: { kind: 'book', title: titleFromFile(file.name), folder_id: folderId },
          });
      if (!createdId) setCreatedId(made.id);
      try {
        if (file.size > 20 * 1024 * 1024) {
          validateMultipartFile(file, 'textbook');
          const uploaded = await multipart.upload(file, 'textbook');
          await api(`/items/${made.id}/file`, { method: 'POST', body: { file_id: uploaded.fileId } });
        } else {
          const form = new FormData();
          form.append('file', file);
          await api(`/items/${made.id}/file`, { method: 'POST', form });
        }
      } catch (e) {
        const note = 'Book created, but its attachment was not saved: ' + msgOf(e);
        setErr(`${note} Check your backend storage/log error and retry, or remove the draft book below.`);
        onDone(note);
        setBusy(false);
        return;
      }
      onDone();
      onClose();
    } catch (e) { setErr(msgOf(e)); }
    setBusy(false);
  };

  React.useEffect(() => {
    if (initialAutoCreate && file && agreed && !busy && !createdId && !autoSubmitted.current) {
      autoSubmitted.current = true;
      void create();
    }
  }, [initialAutoCreate, file, agreed, busy, createdId]);

  const removeDraft = async () => {
    if (!createdId || busy) return;
    setBusy(true);
    try {
      await api('/items/' + createdId, { method: 'DELETE' });
      onDone();
      onClose();
    } catch (e) {
      setErr(msgOf(e));
      setBusy(false);
    }
  };

  return (
    <Modal onClose={onClose} label="Add a book">
      <h3>Add a book</h3>
      <small className="c fd-hint">Saving into: {folderId === null ? br.rootLabel : pathOf(br.map, folderId).map(x => x.name).join(' › ') || br.rootLabel}</small>
      <div className="resource-file-row">
        <label className="resource-file-picker">
          Choose file
          <input type="file" onChange={e => { setFile(e.target.files?.[0] ?? null); setAgreed(false); e.currentTarget.value = ''; }} />
        </label>
        <span className="resource-file-name">{file?.name || 'No file chosen'}</span>
      </div>
      {file && <small className="c fd-hint">Book title: <b>{titleFromFile(file.name)}</b></small>}
      {file && <ShareConsent checked={agreed} onChange={setAgreed} />}
      {busy && multipart.progress && (
        <div className="c" role="status">
          <progress value={multipart.progress.percent} max={100} style={{ width: '100%', height: 14, accentColor: 'var(--pill)' }} />
          <small>{multipart.progress.percent >= 100 ? 'Saving your book, please wait…' : `${Math.floor(multipart.progress.percent)}% · ${(multipart.progress.bytesUploaded / 1048576).toFixed(1)} / ${(multipart.progress.totalBytes / 1048576).toFixed(1)} MB. Keep this page open.`}</small>
        </div>
      )}
      <Err e={err} />
      <div className="bk-modal-acts">
        <button className="pill" disabled={busy || !file} onClick={create}>
          {busy ? <span>Saving<Dots /></span> : createdId ? 'Retry attachment' : 'Add book'}
        </button>
        {createdId && (
          <button type="button" className="pill alt" disabled={busy} onClick={() => { void removeDraft(); }}>
            Remove draft book
          </button>
        )}
      </div>
    </Modal>
  );
}

/* ---------- Compact unified Book card (Grid view — matches Folder tile scale & width) ---------- */
function BookCard({ b, where, onFav, onRead, onDetails, onEdit, onDelete }: {
  b: Book; where: string; onFav: () => void; onRead: () => Promise<void>;
  onDetails: () => void; onEdit: () => void; onDelete: () => void;
}) {
  const ready = b.has_file && b.file_status === 'ready';
  return (
    <article
      className="bk-card nt-card"
      {...dragProps({ t: 'item', id: b.id })}
      onMouseEnter={ready ? () => prefetchMyFile(b.id) : undefined}
      onClick={ready ? () => { void onRead(); } : undefined}
    >
      <div className="bk-card__top">
        <span className={'bk-card__icon' + (ready ? ' ready' : '')} aria-hidden="true">
          <DocGlyph size={20} />
        </span>
        <div className="bk-card__info">
          {ready ? (
            <button type="button" className="bk-card__title bk-card__open" title={b.title} onClick={e => { e.stopPropagation(); void onRead(); }}>{b.title}</button>
          ) : (
            <b className="bk-card__title" title={b.title}>{b.title}</b>
          )}
          <span className="bk-card__meta">
            <span className={'bk-card__pill' + (ready ? ' ready' : '')}>{ready ? 'PDF' : 'No file'}</span>
            {where
              ? <span className="bk-card__where" title={where}>{where}</span>
              : <span>{shortDate(b.added_at)}</span>}
          </span>
          {ready ? (
            <>
              <PdfCover path={`/items/${b.id}/file`} version={String(b.file_id)} title={b.title} />
              <div className="nt-modes">
                <button type="button" className="pill sm" onClick={e => { e.stopPropagation(); void onRead(); }}>Read</button>
              </div>
            </>
          ) : (
            <div className="nt-thumb bk-nofile">No file</div>
          )}
        </div>
        <div className="bk-card__top-actions" onClick={e => e.stopPropagation()}>
          <button
            type="button"
            className={'bk-star' + (b.is_favorite ? ' on' : '')}
            aria-pressed={b.is_favorite}
            aria-label="Favourite"
            title={b.is_favorite ? 'Remove favourite' : 'Add to favourites'}
            onClick={onFav}
          >
            {b.is_favorite ? '★' : '☆'}
          </button>
          <ActionMenu
            name={b.title}
            actions={[
              { label: 'Details', onClick: onDetails },
              { label: 'Edit name', onClick: onEdit },
              { label: 'Delete', onClick: onDelete, danger: true },
            ]}
          />
        </div>
      </div>
    </article>
  );
}

/* ---------- Book row (List view) ---------- */
function BookRow({ b, where, showWhere, onFav, onRead, onDetails, onEdit, onDelete }: {
  b: Book; where: string; showWhere: boolean; onFav: () => void; onRead: () => Promise<void>;
  onDetails: () => void; onEdit: () => void; onDelete: () => void;
}) {
  const ready = b.has_file && b.file_status === 'ready';
  return (
    <tr className="bk-tr" {...dragProps({ t: 'item', id: b.id })}>
      <td className="bk-td-name">
        <span className={'bk-card__icon bk-card__icon--sm' + (ready ? ' ready' : '')} aria-hidden="true">
          <DocGlyph size={16} />
        </span>
        {ready ? (
          <button type="button" className="bk-td-title bk-td-open" title={b.title} onClick={() => { void onRead(); }}>{b.title}</button>
        ) : (
          <span className="bk-td-title" title={b.title}>{b.title}</span>
        )}
      </td>
      {showWhere && <td className="bk-td-where">{where}</td>}
      <td className="bk-td-date">{shortDate(b.added_at)}</td>
      <td className="bk-td-acts">
        <div className="bk-row-acts">
          <button
            type="button"
            className={'bk-star' + (b.is_favorite ? ' on' : '')}
            aria-pressed={b.is_favorite}
            aria-label="Favourite"
            onClick={onFav}
          >
            {b.is_favorite ? '★' : '☆'}
          </button>
          <ActionMenu
            name={b.title}
            actions={[
              { label: 'Details', onClick: onDetails },
              { label: 'Edit name', onClick: onEdit },
              { label: 'Delete', onClick: onDelete, danger: true },
            ]}
          />
        </div>
      </td>
    </tr>
  );
}

/* ---------- The page ---------- */
export function Books(_props: { me?: any }) {
  const [mine, rl, loadErr] = useLoad('/items?kind=book');
  const [lq, setLq] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [lsort, setLsort] = useState<Sort>('added');
  const [view, setView] = useState<FolderView>(readSavedView);
  const [adding, setAdding] = useState(false);
  const [open, setOpen] = useState<Book | null>(null);
  const [renaming, setRenaming] = useState<Book | null>(null);
  const [msg, setMsg] = useState('');
  const [notice, setNotice] = useState<React.ReactNode>('');
  const [droppedFile, setDroppedFile] = useState<File | null>(null);
  const [dropPrompt, setDropPrompt] = useState(false);
  const [droppedFolderId, setDroppedFolderId] = useState<number | null>(null);
  const [droppedAutoCreate, setDroppedAutoCreate] = useState(false);
  const droppedMultipart = useMultipartUpload();

  const changeView = (next: FolderView) => {
    setView(next);
    try { localStorage.setItem(VIEW_KEY, next); } catch { /* ignore */ }
  };

  const books: Book[] = useMemo(() => L(mine), [mine]);
  const br = useFolderBrowser('book', 'My Books', books, rl);
  const loading = mine === null || !br.loaded;

  const [searchParams, setSearchParams] = useSearchParams();
  const unsortedOpen = searchParams.get('unsorted') === '1';
  const setUnsortedOpen = (nextOpen: boolean) => {
    setSearchParams(prev => {
      const next = new URLSearchParams(prev);
      if (nextOpen) {
        next.set('unsorted', '1');
        next.delete('folder');
      } else {
        next.delete('unsorted');
      }
      return next;
    });
  };
  const unfiled = books.filter(b => b.folder_id === null);
  const atRoot = br.curId === null;
  const inUnsorted = unsortedOpen && atRoot && unfiled.length > 0;
  // current folder + everything inside it; null means the whole library
  const scope = useMemo(() => {
    if (br.curId === null) return null;
    const ids = new Set<number>([br.curId]);
    for (let grew = true; grew;) {
      grew = false;
      for (const f of br.folders) {
        if (f.parent_id !== null && ids.has(f.parent_id) && !ids.has(f.id)) { ids.add(f.id); grew = true; }
      }
    }
    return ids;
  }, [br.folders, br.curId]);
  const scopedBooks = books.filter(b =>
    inUnsorted ? b.folder_id === null : !scope || (b.folder_id !== null && scope.has(b.folder_id)));
  const favCount = scopedBooks.filter(b => b.is_favorite).length;

  const searching = !!(lq.trim() || filter !== 'all');
  const clearFilters = () => { setLq(''); setFilter('all'); };
  React.useEffect(() => { clearFilters(); }, [br.curId, unsortedOpen]); // a new folder starts with an empty search
  const shown = useMemo(() => {
    const q = lq.trim().toLowerCase();
    const list = scopedBooks.filter(b =>
      (!q || [b.title, b.author].filter(Boolean).join(' ').toLowerCase().includes(q))
      && (filter === 'all' || b.is_favorite));
    return list.sort((a, b) =>
      lsort === 'title' ? a.title.localeCompare(b.title)
        : lsort === 'author' ? (a.author || '\uffff').localeCompare(b.author || '\uffff')
          : new Date(b.added_at).getTime() - new Date(a.added_at).getTime());
  }, [books, scope, inUnsorted, lq, filter, lsort]);

  const visible = searching ? shown : atRoot && !inUnsorted ? [] : shown.filter(b => (b.folder_id ?? null) === br.curId);
  const tiles = inUnsorted ? [] : br.visibleFolders(lq, searching)
    .filter(f => !searching || !scope || (f.id !== br.curId && scope.has(f.id)));

  const patch = async (b: Book, body: Record<string, unknown>) => {
    try { await api('/items/' + b.id, { method: 'PATCH', body }); setMsg(''); rl(); } catch (e) { setMsg(msgOf(e)); }
  };
  const remove = async (b: Book) => {
    try { if (await deleteItem(b)) { setMsg(''); br.refresh(); } } catch (e) { setMsg(msgOf(e)); }
  };
  const chipCount = (id: Filter) => (loading ? '–' : id === 'all' ? scopedBooks.length : favCount);

  const inFolder = br.curId !== null && !searching;
  const folderIsEmpty = inFolder && !loading && visible.length === 0 && tiles.length === 0;
  const showFilesSection = !loading && visible.length > 0;

  const onFileDrop = (e: React.DragEvent<HTMLDivElement>) => {
    const file = e.dataTransfer.files?.[0];
    if (!file) return;
    e.preventDefault();
    setDroppedFile(file);
    setDroppedFolderId(inFolder ? br.curId : null);
    setDroppedAutoCreate(false);
    setDropPrompt(true);
  };

  const uploadDroppedBook = async (folderId: number) => {
    if (!droppedFile) return;
    setDropPrompt(false);
    setMsg('');
    setNotice(<>Uploading dropped book<Dots /></>);
    let createdId: number | null = null;
    try {
      const made = await api<{ id: number }>('/items', {
        method: 'POST',
        body: { kind: 'book', title: titleFromFile(droppedFile.name), folder_id: folderId },
      });
      createdId = made.id;
      if (droppedFile.size > 20 * 1024 * 1024) {
        validateMultipartFile(droppedFile, 'textbook');
        const uploaded = await droppedMultipart.upload(droppedFile, 'textbook');
        await api(`/items/${made.id}/file`, { method: 'POST', body: { file_id: uploaded.fileId } });
      } else {
        const form = new FormData();
        form.append('file', droppedFile);
        await api(`/items/${made.id}/file`, { method: 'POST', form });
      }
      setNotice('Book uploaded.');
      setDroppedFile(null);
      rl();
    } catch (error) {
      if (createdId) {
        try { await api(`/items/${createdId}`, { method: 'DELETE' }); } catch { /* best-effort draft cleanup */ }
      }
      setNotice('');
      setMsg(msgOf(error));
    }
  };

  return (
    <div
      className="bk-page"
      onDragOver={e => { if (Array.from(e.dataTransfer.types).includes('Files')) e.preventDefault(); }}
      onDrop={onFileDrop}
    >
      {inUnsorted ? (
        <div className="page-hero fd-hero">
          <div className="fd-hero__lead">
            <span className="fd-icon fd-icon--lg fd-icon--muted" aria-hidden="true">
              <FolderGlyph size={24} />
            </span>
            <div className="page-hero__info">
              <h1>Unsorted</h1>
              <p>{unfiled.length} book{unfiled.length === 1 ? '' : 's'} without a folder · Open Details to move into a folder.</p>
            </div>
          </div>
        </div>
      ) : br.curId === null ? (
        <div className="page-head">
          <h1>Books</h1>
          <p>Organise subjects into folders, then open a folder to add and read your PDFs.</p>
        </div>
      ) : (
        <FolderHero
          br={br}
          plain
          actions={
            <>
              <button type="button" className="pill sm" onClick={() => setAdding(true)}>Add book</button>
              <button type="button" className="pill sm alt" onClick={br.openNew}>Create Subfolder</button>
            </>
          }
        />
      )}

      <Err e={msg} />
      <Okay text={notice} />

      {/* Clean aligned 40px toolbar */}
      <div className="bk-toolbar nt-toolbar">
        {(br.curId !== null || inUnsorted) && (
          <button
            type="button"
            className="pill sm nt-back-btn"
            onClick={() => {
              if (inUnsorted) setUnsortedOpen(false);
              else br.open(br.trail.length > 1 ? br.trail[br.trail.length - 2].id : null);
            }}
          >
            Back
          </button>
        )}
        <div className="search bk-search">
          <input
            aria-label="Filter your books"
            value={lq}
            placeholder={br.curId === null && !inUnsorted ? 'Search all folders and books…' : 'Search in this folder…'}
            onChange={e => setLq(e.target.value)}
          />
          {lq ? (
            <button type="button" className="search-clear" aria-label="Clear search" onClick={() => setLq('')}>×</button>
          ) : (
            <span aria-hidden="true"><Icon n="search" s={17} /></span>
          )}
        </div>

        <div className="bk-toolbar__controls">
          <div className="bk-seg" role="group" aria-label="Filter books">
            {([['all', 'All'], ['fav', 'Favourites']] as const).map(([id, label]) => (
              <button
                key={id}
                type="button"
                aria-pressed={filter === id}
                className={filter === id ? 'on' : ''}
                onClick={() => setFilter(id)}
              >
                {label}<i>{chipCount(id)}</i>
              </button>
            ))}
          </div>

          <Dropdown
            variant="pill"
            className="bk-sort"
            label="Sort"
            value={lsort}
            options={SORT_OPTIONS}
            onChange={v => setLsort(v as Sort)}
          />

          <div className="bk-view" role="group" aria-label="View mode">
            <button type="button" className={view === 'grid' ? 'on' : ''} aria-pressed={view === 'grid'} title="Grid view" onClick={() => changeView('grid')}>
              <GridGlyph /><span>Grid</span>
            </button>
            <button type="button" className={view === 'list' ? 'on' : ''} aria-pressed={view === 'list'} title="List view" onClick={() => changeView('list')}>
              <ListGlyph /><span>List</span>
            </button>
          </div>
        </div>

        {br.curId === null && !inUnsorted && !searching && (
          <button type="button" className="pill nt-new-folder" onClick={br.openNew}>Create New Folder</button>
        )}
      </div>

      {/* Breadcrumbs */}
      {searching ? (
        <div className="fd-search" role="status">
          {br.curId === null && !inUnsorted ? 'Search results across all folders' : 'Search results in this folder'} · <button className="x" onClick={clearFilters}>Clear</button>
        </div>
      ) : inUnsorted ? (
        <div className="fd-crumbs">
          <button className="fd-crumb" onClick={() => setUnsortedOpen(false)}>My Books</button>
          <span aria-hidden="true">›</span>
          <button className="fd-crumb cur">Unsorted</button>
        </div>
      ) : br.curId !== null && (
        <Crumbs br={br} />
      )}

      <LoadError e={loadErr || br.loadError} onRetry={() => { rl(); br.reloadFolders(); }} />
      {loading ? (
        <p className="c" role="status">Loading your shelf<Dots /></p>
      ) : (
        <>
      {/* Section 1: Folders (Grid OR List) */}
      <FolderTiles
        br={br}
        list={tiles}
        view={view}
        sectionLabel={br.curId === null ? 'Folders' : 'Subfolders'}
        extra={!searching && atRoot && !inUnsorted && unfiled.length > 0 && (
          <div className="fd-tile fd-tile--muted">
            <button
              type="button"
              className="fd-tile__open"
              onClick={() => setUnsortedOpen(true)}
              aria-label="Open Unsorted"
            >
              <span className="fd-icon fd-icon--muted" aria-hidden="true">
                <FolderGlyph size={20} />
              </span>
              <span className="fd-meta">
                <b className="fd-name">Unsorted</b>
                <span className="fd-count">{unfiled.length} book{unfiled.length === 1 ? '' : 's'}</span>
              </span>
            </button>
            <div className="fd-menu" onClick={e => e.stopPropagation()}>
              <ActionMenu
                name="Unsorted"
                actions={[{ label: 'Open', onClick: () => setUnsortedOpen(true) }]}
              />
            </div>
          </div>
        )}
        extraRow={!searching && atRoot && !inUnsorted && unfiled.length > 0 && (
          <tr className="fd-tr">
            <td className="fd-td-name">
              <button type="button" className="fd-row-open" onClick={() => setUnsortedOpen(true)}>
                <span className="fd-icon fd-icon--sm fd-icon--muted" aria-hidden="true">
                  <FolderGlyph size={17} />
                </span>
                <b className="fd-row-title">Unsorted</b>
              </button>
            </td>
            <td className="fd-td-count">{unfiled.length} book{unfiled.length === 1 ? '' : 's'}</td>
            <td className="fd-td-acts">
              <div className="fd-row-acts">
                <ActionMenu
                  name="Unsorted"
                  actions={[{ label: 'Open', onClick: () => setUnsortedOpen(true) }]}
                />
              </div>
            </td>
          </tr>
        )}
      />

      {/* Empty states */}
      {!loading && !loadErr && books.length === 0 && br.folders.length === 0 && (
        <div className="card bk-empty">
          <h3>No folders yet</h3>
          <p>Create a folder for each subject, then open it and add your PDFs.</p>
          <button className="pill" onClick={br.openNew}>+ New folder</button>
        </div>
      )}

      {folderIsEmpty && (
        <div className="card fd-empty">
          <h3>This folder is empty</h3>
          <p>Add a PDF here, or drag books and folders into it.</p>
          <button className="pill" onClick={() => setAdding(true)}>+ Add book</button>
        </div>
      )}

      {searching && visible.length === 0 && tiles.length === 0 && books.length > 0 && (
        <p className="c">No books match these filters.</p>
      )}

      {/* Section 2: Files (Grid OR List) */}
      {showFilesSection && (
        <section className="fd-section" aria-label="Books">
          <div className="fd-section__head">
            <h2 className="fd-section__title">Books</h2>
            <span className="fd-section__count">{visible.length} item{visible.length === 1 ? '' : 's'}</span>
          </div>

          {view === 'grid' ? (
            <div className="bk-grid nt-grid">
              {visible.map(b => (
                <BookCard
                  key={b.id}
                  b={b}
                  where={searching ? br.where(b.folder_id) || 'Unsorted' : ''}
                  onFav={() => { void patch(b, { is_favorite: !b.is_favorite }); }}
                  onRead={() => openMyFile(b.id).catch(e => setMsg(msgOf(e)))}
                  onDetails={() => setOpen(b)}
                  onEdit={() => setRenaming(b)}
                  onDelete={() => { void remove(b); }}
                />
              ))}
            </div>
          ) : (
            <div className="bk-table-wrap">
              <table className={`bk-table${searching ? ' bk-table--search' : ''}`}>
                <colgroup>
                  <col className="bk-col-name" />
                  {searching && <col className="bk-col-folder" />}
                  <col className="bk-col-added" />
                  <col className="bk-col-actions" />
                </colgroup>
                <thead>
                  <tr>
                    <th>Name</th>
                    {searching && <th>Folder</th>}
                    <th>Added</th>
                    <th className="bk-th-acts">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {visible.map(b => (
                    <BookRow
                      key={b.id}
                      b={b}
                      showWhere={searching}
                      where={searching ? br.where(b.folder_id) || 'Unsorted' : ''}
                      onFav={() => { void patch(b, { is_favorite: !b.is_favorite }); }}
                      onRead={() => openMyFile(b.id).catch(e => setMsg(msgOf(e)))}
                      onDetails={() => setOpen(b)}
                      onEdit={() => setRenaming(b)}
                      onDelete={() => { void remove(b); }}
                    />
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
        </>
      )}

      {dropPrompt && droppedFile && (
        <ExternalDropDestination
          br={br}
          fileName={droppedFile.name}
          noun="book"
          initialFolderId={droppedFolderId}
          onClose={() => { setDropPrompt(false); setDroppedFile(null); }}
          onChoose={folderId => { void uploadDroppedBook(folderId); }}
        />
      )}
      {adding && (
        <AddBook
          br={br}
          onClose={() => setAdding(false)}
          onDone={note => { setNotice(note ?? ''); setMsg(''); rl(); }}
        />
      )}
      {renaming && (
        <RenameItem
          key={renaming.id}
          id={renaming.id}
          title={renaming.title}
          noun="book"
          onClose={() => setRenaming(null)}
          onDone={br.refresh}
        />
      )}
      {open && (
        <BookModal
          key={open.id}
          b={open}
          onClose={() => setOpen(null)}
          onChanged={br.refresh}
        />
      )}
    </div>
  );
}