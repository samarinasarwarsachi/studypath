// PATH: StudyPath/frontend/src/Books.tsx  (replace the whole file with this)
import React, { useMemo, useState } from 'react';
import { api, useLoad, validateMultipartFile } from './api';
import { Dropdown, type DropdownOption } from './Dropdown';
import { useMultipartUpload } from './MultipartUploadControl';
import { ResourceCard, RenameItem, deleteItem } from './ResourceCard';
import { Err, L, LoadError, Modal, SHARE_CONFIRM, ShareConsent, msgOf, openMyFile } from './shared';
import { Crumbs, FolderHero, FolderSelect, FolderTiles, LocationChip, useFolderBrowser, type Browser } from './Folders';
import { Icon } from './icons';
import './resources.css';
import './research.css'; // the card, toolbar and chips are the same as the Research page
import './books.css';

/* Books hub: my personal shelf (favourites, private notes, saved file), organised in Drive-style folders.
   - A book always lives inside a folder: you make folders first, then add books from inside a folder.
   - Adding a book = choosing its file. The title is the file's name.
   - The books are shown with the SAME card as the research papers (ResourceCard), so both pages look alike.
   Finding books held by other members and sending requests happens in Messages. */

type Book = {
  id: number; title: string; author: string; has_file: boolean; file_id: number | string | null; file_status: 'ready' | 'quarantined' | null; added_at: string;
  notes: string | null; tags: string[]; is_favorite: boolean; folder_id: number | null;
};
type Filter = 'all' | 'fav';
type Sort = 'added' | 'title' | 'author';
const SORT_OPTIONS: DropdownOption[] = [{ value: 'added', label: 'Recently added' }, { value: 'title', label: 'Title A–Z' }, { value: 'author', label: 'Author A–Z' }];

/** The book's title is the name of the file that was chosen, without ".pdf". */
const titleFromFile = (name: string) => name.replace(/\.[^./\\]+$/, '').replace(/\s+/g, ' ').trim().slice(0, 300) || 'Untitled book';
const addedOn = (iso: string) => { const d = new Date(iso); return isNaN(d.getTime()) ? '' : 'Added ' + d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }); };
const metaLine = (b: Book) => [b.author, addedOn(b.added_at)].filter(Boolean).join(' · ');

/* ---------- Details: folder, notes, file ---------- */
function BookModal({ b, br, onClose, onChanged }: { b: Book; br: Browser; onClose: () => void; onChanged: () => void }) {
  const [folderId, setFolderId] = useState<number | null>(b.folder_id);
  const [notes, setNotes] = useState(b.notes ?? ''), [hasFile, setHasFile] = useState(b.has_file);
  const [fileStatus, setFileStatus] = useState(b.file_status);
  const [fileId, setFileId] = useState(b.file_id);
  const [status, setStatus] = useState('');
  const [msg, setMsg] = useState(''), [busy, setBusy] = useState(false);
  const multipart = useMultipartUpload();

  const save = async () => {
    setBusy(true); setMsg('');
    try {
      await api('/items/' + b.id, { method: 'PATCH', body: { notes, folder_id: folderId } });
      onChanged(); onClose();
    } catch (e) { setMsg(msgOf(e)); }
    setBusy(false);
  };
  const attach = async (file?: File) => {
    if (!file) return;
    if (!window.confirm(SHARE_CONFIRM)) return;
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
  const read = async () => { try { await openMyFile(b.id); setMsg(''); } catch (e) { setMsg(msgOf(e)); } };
  /* Only used by "Check deletion" (a file whose deletion was queued). Deleting a book is done from the ⋯ menu on its card. */
  const deleteFile = async () => {
    if (!fileId) return;
    if (hasFile && !window.confirm('Delete this file permanently? This cannot be undone.')) return;
    setBusy(true); setMsg(''); setStatus('');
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
        setStatus('File deletion is queued. Use Check deletion to confirm completion.');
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
      <FolderSelect folders={br.folders} value={folderId} onChange={setFolderId} rootLabel={br.rootLabel} label="Folder" allowRoot={false} />

      <label className="lbl" htmlFor="bk-notes">My notes (private)</label>
      <textarea id="bk-notes" rows={4} value={notes} maxLength={4000} placeholder="Chapters to revise, page numbers, questions…" onChange={e => setNotes(e.target.value)} />

      <label className="lbl">Book file</label>
      <div className="rp-chips">
        {hasFile ? (
          <>
            <span className={`badge${fileStatus === 'ready' ? ' ready' : ''}`}>
              {fileStatus === 'ready' ? 'File available. You can send it in one tap.' : fileStatus === 'quarantined' ? 'Legacy file unavailable' : 'File unavailable'}
            </span>
            {fileStatus === 'ready' && <button className="pill sm" onClick={read}>Open &amp; read</button>}
          </>
        ) : fileId ? (
          <button className="pill alt sm" disabled={busy} onClick={() => { void deleteFile(); }}>Check deletion</button>
        ) : (
          <label className="resource-file-picker">Choose file<input type="file" hidden disabled={busy} onChange={e => { attach(e.target.files?.[0]); e.target.value = ''; }} /></label>
        )}
      </div>

      <Err e={msg} />
      {status && <p role="status">{status}</p>}

      {/* Always visible at the bottom-right of the dialog, so there is no need to scroll to save. */}
      <div className="bk-footer">
        <button className="pill" disabled={busy || multipart.busy} onClick={save}>{busy || multipart.busy ? 'Saving…' : 'Save changes'}</button>
      </div>
    </Modal>
  );
}

/* ---------- Add a book: just choose the file ---------- */
function AddBook({ br, initialFile, onClose, onDone }: { br: Browser; initialFile?: File | null; onClose: () => void; onDone: (note?: string) => void }) {
  const [file, setFile] = useState<File | null>(null), [agreed, setAgreed] = useState(false), [err, setErr] = useState(''), [busy, setBusy] = useState(false);
  const [createdId, setCreatedId] = useState<number | null>(null);
  const multipart = useMultipartUpload();
  React.useEffect(() => { if (initialFile) { setFile(initialFile); setAgreed(false); } }, [initialFile]);

  const create = async () => {
    setErr('');
    if (!file) return setErr(createdId ? 'Select the same file again to retry.' : 'Choose the book file first.');
    if (!agreed) return setErr('Please confirm that you have the right to share the file');
    setBusy(true);
    try {
      const made = createdId
        ? { id: createdId }
        : await api('/items', { method: 'POST', body: { kind: 'book', title: titleFromFile(file.name), folder_id: br.curId } });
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
        setErr(`${note} Select the same file and retry; it will resume without creating another book.`);
        onDone(note);
        setBusy(false);
        return;
      }
      onDone(); onClose();
    } catch (e) { setErr(msgOf(e)); }
    setBusy(false);
  };

  return (
    <Modal onClose={onClose} label="Add a book">
      <h3>Add a book</h3>
      <small className="c fd-hint">Saving into: {br.trail.map(x => x.name).join(' › ')}</small>
      <div className="resource-file-row">
        <label className="resource-file-picker">Choose file<input type="file" onChange={e => { setFile(e.target.files?.[0] ?? null); setAgreed(false); e.currentTarget.value = ''; }} /></label>
        <span className="resource-file-name">{file?.name || 'No file chosen'}</span>
      </div>
      {file && <small className="c fd-hint">Book title: <b>{titleFromFile(file.name)}</b></small>}
      {file && <ShareConsent checked={agreed} onChange={setAgreed} />}
      <Err e={err} />
      <button className="pill" style={{ width: '100%' }} disabled={busy || !file} onClick={create}>{busy ? 'Saving…' : createdId ? 'Retry attachment' : 'Add book'}</button>
    </Modal>
  );
}

/* ---------- The page ---------- */
export function Books(_props: { me?: any }) {
  const [mine, rl, loadErr] = useLoad('/items?kind=book');
  const [lq, setLq] = useState(''), [filter, setFilter] = useState<Filter>('all');
  const [lsort, setLsort] = useState<Sort>('added');
  const [adding, setAdding] = useState(false), [open, setOpen] = useState<Book | null>(null), [renaming, setRenaming] = useState<Book | null>(null), [msg, setMsg] = useState('');
  const [droppedFile, setDroppedFile] = useState<File | null>(null);

  const books: Book[] = useMemo(() => L(mine), [mine]);
  const br = useFolderBrowser('book', 'My Books', books, rl);
  const loading = mine === null; // useLoad starts at null: show "Loading" instead of flashing an empty shelf

  const favCount = books.filter(b => b.is_favorite).length;

  const searching = !!(lq.trim() || filter !== 'all'); // filters look across every folder, like searching in Google Drive
  const clearFilters = () => { setLq(''); setFilter('all'); };
  const shown = useMemo(() => {
    const q = lq.trim().toLowerCase();
    const list = books.filter(b =>
      (!q || [b.title, b.author].filter(Boolean).join(' ').toLowerCase().includes(q))
      && (filter === 'all' || b.is_favorite));
    return list.sort((a, b) =>
      lsort === 'title' ? a.title.localeCompare(b.title)
        : lsort === 'author' ? (a.author || '\uffff').localeCompare(b.author || '\uffff')
          : new Date(b.added_at).getTime() - new Date(a.added_at).getTime());
  }, [books, lq, filter, lsort]);
  const visible = searching ? shown : shown.filter(b => (b.folder_id ?? null) === br.curId); // otherwise only what is in the open folder
  const tiles = br.visibleFolders(lq, searching);

  const patch = async (b: Book, body: Record<string, unknown>) => { try { await api('/items/' + b.id, { method: 'PATCH', body }); setMsg(''); rl(); } catch (e) { setMsg(msgOf(e)); } };
  const remove = async (b: Book) => { try { if (await deleteItem(b)) { setMsg(''); br.refresh(); } } catch (e) { setMsg(msgOf(e)); } };
  const chipCount = (id: Filter) => loading ? '–' : id === 'all' ? books.length : favCount;

  const inFolder = br.curId !== null && !searching;      // books can only be added from inside a folder
  const folderIsEmpty = inFolder && !loading && visible.length === 0 && tiles.length === 0;
  const onFileDrop = (e: React.DragEvent<HTMLDivElement>) => {
    const file = e.dataTransfer.files?.[0];
    if (!file) return;
    e.preventDefault();
    setDroppedFile(file);
    setAdding(true);
  };

  return (
    <div onDragOver={e => { if (Array.from(e.dataTransfer.types).includes('Files')) e.preventDefault(); }} onDrop={onFileDrop}>
      {br.curId === null || searching ? (
        <div className="page-head">
          <h1>Books</h1>
          <p>Make a folder for each subject, then add your books inside it. To find a book other members share, search in Messages.</p>
        </div>
      ) : <FolderHero br={br} />}
      <Err e={msg} />

      <div className="toolbar">
        <div className="search"><input aria-label="Filter your books" value={lq} placeholder="Filter by title" onChange={e => setLq(e.target.value)} /><span aria-hidden="true"><Icon n="search" s={18} /></span></div>
        <Dropdown variant="pill" label="Sort" value={lsort} options={SORT_OPTIONS} onChange={v => setLsort(v as Sort)} />
        {inFolder && <button className="pill sm" onClick={() => setAdding(true)}>Add book</button>}
        <button className="pill alt sm" onClick={br.openNew}>New folder</button>
      </div>

      <div className="chips">
        {([['all', 'All'], ['fav', 'Favourites']] as const).map(([id, label]) => (
          <button key={id} aria-pressed={filter === id} className={'chip' + (filter === id ? ' on' : '')} onClick={() => setFilter(id)}>{label}<i>{chipCount(id)}</i></button>
        ))}
      </div>

      {searching ? <div className="fd-search" role="status">Search results from all folders · <button className="x" onClick={clearFilters}>Clear</button></div> : <Crumbs br={br} />}
      <LoadError e={loadErr || br.loadError} onRetry={() => { rl(); br.reloadFolders(); }} />
      {loading && <p className="c" role="status">Loading your shelf…</p>}
      <FolderTiles br={br} list={tiles} />

      {!loading && !loadErr && books.length === 0 && br.folders.length === 0 && (
        <div className="card bk-empty"><h3>No folders yet</h3><p>Create a folder first (for example one for each subject), then open it and add your books.</p>
          <button className="pill" onClick={br.openNew}>New folder</button></div>
      )}

      {folderIsEmpty && (
        <div className="card fd-empty">
          <h3>This folder is empty</h3>
          <p>Add a book here, or drag books and folders into it.</p>
          <button className="pill" onClick={() => setAdding(true)}>Add book</button>
        </div>
      )}
      {searching && visible.length === 0 && tiles.length === 0 && books.length > 0 && <p className="c">No books match these filters.</p>}

      {visible.map(b => <ResourceCard key={b.id} id={b.id} title={b.title} meta={metaLine(b)}
        where={searching ? <LocationChip br={br} id={b.folder_id} onOpen={() => { clearFilters(); br.open(b.folder_id); }} /> : undefined}
        hasFile={b.has_file} fileStatus={b.file_status} favourite={b.is_favorite}
        onFavourite={() => patch(b, { is_favorite: !b.is_favorite })} onRead={() => openMyFile(b.id).catch(e => setMsg(msgOf(e)))}
        onDetails={() => setOpen(b)} onEdit={() => setRenaming(b)} onDelete={() => { void remove(b); }} />)}

      {adding && <AddBook key={droppedFile?.name ?? 'manual'} br={br} initialFile={droppedFile} onClose={() => { setAdding(false); setDroppedFile(null); }} onDone={note => { setMsg(note ?? ''); rl(); }} />}
      {renaming && <RenameItem key={renaming.id} id={renaming.id} title={renaming.title} noun="book" onClose={() => setRenaming(null)} onDone={br.refresh} />}
      {open && <BookModal key={open.id} b={open} br={br} onClose={() => setOpen(null)} onChanged={br.refresh} />}
    </div>
  );
}