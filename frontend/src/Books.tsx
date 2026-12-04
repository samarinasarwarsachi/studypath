import React, { useMemo, useState } from 'react';
import { api, useLoad, validateMultipartFile } from './api';
import { MultipartUploadStatus, useMultipartUpload } from './MultipartUploadControl';
import { Err, L, LoadError, Modal, SHARE_CONFIRM, ShareConsent, SharingStatus, msgOf, openMyFile, tagList } from './shared';
import { BackButton, Crumbs, FolderHero, FolderSelect, FolderTiles, LocationChip, dragProps, useFolderBrowser, type Browser } from './Folders';
import './resources.css';
import './books.css';

/* Books hub: my personal shelf (reading status, favourites, tags, private notes, saved file), organised in Drive-style folders.
   Finding books held by other members and sending requests happens in Messages. */

type Book = {
  id: number; title: string; author: string; has_file: boolean; file_id: number | string | null; file_status: 'ready' | 'quarantined' | null; added_at: string;
  notes: string | null; tags: string[]; is_favorite: boolean; folder_id: number | null;
};
type Filter = 'all' | 'fav';

/* ---------- Cover (no image needed: a colour and the title's initials) ---------- */
const COVERS: [string, string][] = [['#3b8aa5', '#2b5f86'], ['#8e5ea2', '#5b3a78'], ['#d1693b', '#a14a22'], ['#2e9d5b', '#1f6f40'], ['#c2547a', '#8d3355'], ['#4f6bd8', '#33479a']];
const hashOf = (s: string) => { let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0; return h; };
const coverStyle = (title: string): React.CSSProperties => { const [a, b] = COVERS[hashOf(title) % COVERS.length]; return { background: `linear-gradient(135deg, ${a}, ${b})` }; };
const initials = (title: string) => title.split(/\s+/).filter(Boolean).slice(0, 2).map(w => Array.from(w)[0]).join('').toUpperCase() || '📖';

/* ---------- One book on my shelf ---------- */
function BookCard({ b, where, onOpen, onRead, onPatch }: {
  b: Book; where?: React.ReactNode; onOpen: () => void; onRead: () => void; onPatch: (body: Record<string, unknown>) => void;
}) {
  return (
    <div className="bk-card" {...dragProps({ t: 'item', id: b.id })}>
      <div className="bk-cover" style={coverStyle(b.title)} aria-hidden="true">{initials(b.title)}</div>
      <button className={'bk-star' + (b.is_favorite ? ' on' : '')} aria-pressed={b.is_favorite}
        aria-label={b.is_favorite ? 'Remove from favourites' : 'Add to favourites'} title={b.is_favorite ? 'Remove from favourites' : 'Add to favourites'}
        onClick={() => onPatch({ is_favorite: !b.is_favorite })}>{b.is_favorite ? '★' : '☆'}</button>
      <div className="bk-body">
        <b className="bk-title">{b.title}</b>
        <span className="bk-author">{b.author || 'Unknown author'}</span>
        <div className="bk-tags">
          {where}
          {b.has_file && <span className={`bk-badge${b.file_status === 'ready' ? ' ready' : ''}`}>
            {b.file_status === 'ready' ? '📎 File available' : b.file_status === 'quarantined' ? '📎 Legacy file unavailable' : '📎 File unavailable'}
          </span>}
          {b.tags.map(t => <span key={t} className="bk-tag">#{t}</span>)}
        </div>
        {b.has_file && b.file_status === 'ready' && <button className="pill sm" onClick={onRead} aria-label={`Open and read ${b.title}`}>📖 Open &amp; read</button>}
        <button className="pill alt sm" onClick={onOpen}>Details</button>
      </div>
    </div>
  );
}

/* ---------- Details: folder, tags, notes, file ---------- */
function BookModal({ b, br, onClose, onChanged }: { b: Book; br: Browser; onClose: () => void; onChanged: () => void }) {
  const [fav, setFav] = useState(b.is_favorite), [folderId, setFolderId] = useState<number | null>(b.folder_id);
  const [notes, setNotes] = useState(b.notes ?? ''), [tagsText, setTagsText] = useState(b.tags.join(', ')), [hasFile, setHasFile] = useState(b.has_file);
  const [fileStatus, setFileStatus] = useState(b.file_status);
  const [fileId, setFileId] = useState(b.file_id);
  const [status, setStatus] = useState('');
  const [msg, setMsg] = useState(''), [busy, setBusy] = useState(false);
  const multipart = useMultipartUpload();

  const save = async () => {
    setBusy(true); setMsg('');
    try {
      await api('/items/' + b.id, { method: 'PATCH', body: { is_favorite: fav, notes, tags: tagList(tagsText), folder_id: folderId } });
      onChanged(); onClose();
    } catch (e) { setMsg(msgOf(e)); }
    setBusy(false);
  };
  const attach = async (file?: File) => {
    if (!file) return;
    if (!window.confirm(SHARE_CONFIRM)) return;
    try {
      if (file.size > 20 * 1024 * 1024) {
        validateMultipartFile(file, 'textbook');
        setBusy(true);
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
  const detach = async () => { try { await api(`/items/${b.id}/file`, { method: 'DELETE' }); setHasFile(false); setFileStatus(null); setFileId(null); onChanged(); } catch (e) { setMsg(msgOf(e)); } };
  const deleteFile = async () => {
    if (!fileId) return;
    if (hasFile && !window.confirm('Permanently delete this stored file? This cannot be undone.')) return;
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
  const remove = async () => {
    if (!window.confirm('Remove this book from your shelf?')) return;
    try { await api('/items/' + b.id, { method: 'DELETE' }); onChanged(); onClose(); } catch (e) { setMsg(msgOf(e)); }
  };

  return (
    <Modal onClose={onClose} label={b.title}>
      <h3>{b.title}</h3>
      <p className="c"><small>{b.author || 'Unknown author'}</small></p>

      <button className={'pill' + (fav ? '' : ' alt')} aria-pressed={fav} onClick={() => setFav(!fav)}>{fav ? '★ Favourite' : '☆ Favourite'}</button>

      <label className="bk-lbl">Folder</label>
      <FolderSelect folders={br.folders} value={folderId} onChange={setFolderId} rootLabel={br.rootLabel} label="Folder" />

      <label className="bk-lbl" htmlFor="bk-tags">Tags (comma separated, max 8)</label>
      <input id="bk-tags" value={tagsText} placeholder="algorithms, semester 3, exam" onChange={e => setTagsText(e.target.value)} />
      <label className="bk-lbl" htmlFor="bk-notes">My notes (private)</label>
      <textarea id="bk-notes" rows={5} value={notes} maxLength={4000} placeholder="Chapters to revise, page numbers, questions…" onChange={e => setNotes(e.target.value)} />

      <label className="bk-lbl">File for sharing</label>
      <div className="bk-fileline">
        {hasFile ? (
          <>
            <span className={`bk-badge${fileStatus === 'ready' ? ' ready' : ''}`}>
              {fileStatus === 'ready' ? '📎 File available. You can send it in one tap.' : fileStatus === 'quarantined' ? '📎 Legacy file unavailable' : '📎 File unavailable'}
            </span>
            {fileStatus === 'ready' && <button className="pill sm" onClick={read}>📖 Open &amp; read</button>}
            <button className="x" onClick={detach}>✕ remove file</button>
            {fileId && <button className="pill alt sm" disabled={busy} onClick={() => { void deleteFile(); }}>Delete file permanently</button>}
          </>
        ) : fileId ? (
          <button className="pill alt sm" disabled={busy} onClick={() => { void deleteFile(); }}>Check deletion</button>
        ) : (
          <label className="resource-file-picker">Choose file<input type="file" hidden onChange={e => { attach(e.target.files?.[0]); e.target.value = ''; }} /></label>
        )}
      </div>
      <MultipartUploadStatus progress={multipart.progress} paused={multipart.paused} onPause={multipart.pause} onResume={multipart.resume} onCancel={() => { void multipart.cancel().catch(e => setMsg(msgOf(e))); }} />

      <Err e={msg} />
      {status && <p role="status">{status}</p>}
      <button className="pill" style={{ width: '100%' }} disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save changes'}</button>
      <button className="pill alt" style={{ width: '100%' }} onClick={remove}>Remove from my shelf</button>
    </Modal>
  );
}

/* ---------- Add a book ---------- */
function AddBook({ br, onClose, onDone }: { br: Browser; onClose: () => void; onDone: (note?: string) => void }) {
  const [f, setF] = useState({ title: '', tags: '' });
  const [file, setFile] = useState<File | null>(null), [agreed, setAgreed] = useState(false), [err, setErr] = useState(''), [busy, setBusy] = useState(false);
  const [createdId, setCreatedId] = useState<number | null>(null);
  const multipart = useMultipartUpload();
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });

  const create = async () => {
    setErr('');
    const title = f.title.trim();
    if (!createdId && !title) return setErr('Title is required');
    if (file && !agreed) return setErr('Please confirm that you have the right to share the file');
    setBusy(true);
    try {
      const made = createdId
        ? { id: createdId }
        : await api('/items', { method: 'POST', body: { kind: 'book', title, tags: tagList(f.tags), folder_id: br.curId } });
      if (!createdId) setCreatedId(made.id);
      if (file) {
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
      }
      onDone(); onClose();
    } catch (e) { setErr(msgOf(e)); }
    setBusy(false);
  };

  return (
    <Modal onClose={onClose} label="Add a book">
      <h3>Add a book</h3>
      <small className="c fd-hint">Saving into: {['📚 ' + br.rootLabel, ...br.trail.map(x => x.name)].join(' › ')}</small>
      <input placeholder="Title *" aria-label="Book title" value={f.title} onChange={set('title')} />
      <input placeholder="Tags (comma separated)" aria-label="Tags" value={f.tags} onChange={set('tags')} />
      <div className="resource-file-row">
        <span>📎 Attach the book file (optional):</span>
        <label className="resource-file-picker">Choose file<input type="file" onChange={e => { setFile(e.target.files?.[0] ?? null); setAgreed(false); e.currentTarget.value = ''; }} /></label>
        <span className="resource-file-name">{file?.name || 'No file chosen'}</span>
      </div>
      {file && <ShareConsent checked={agreed} onChange={setAgreed} />}
      <MultipartUploadStatus progress={multipart.progress} paused={multipart.paused} onPause={multipart.pause} onResume={multipart.resume} onCancel={() => { void multipart.cancel().catch(e => setErr(msgOf(e))); }} />
      <Err e={err} />
      <button className="pill" style={{ width: '100%' }} disabled={busy} onClick={create}>{busy ? 'Saving…' : createdId ? 'Retry attachment' : 'Add book'}</button>
    </Modal>
  );
}

/* ---------- The page ---------- */
export function Books(_props: { me?: any }) {
  const [mine, rl, loadErr] = useLoad('/items?kind=book');
  const [lq, setLq] = useState(''), [filter, setFilter] = useState<Filter>('all');
  const [lsort, setLsort] = useState<'added' | 'title' | 'author'>('added');
  const [adding, setAdding] = useState(false), [open, setOpen] = useState<Book | null>(null), [msg, setMsg] = useState('');

  const books: Book[] = useMemo(() => L(mine), [mine]);
  const br = useFolderBrowser('book', 'My Books', books, rl);
  const loading = mine === null; // useLoad starts at null: show "Loading" instead of flashing an empty shelf

  const favCount = books.filter(b => b.is_favorite).length;

  const searching = !!(lq.trim() || filter !== 'all'); // filters look across every folder, like searching in Google Drive
  const clearFilters = () => { setLq(''); setFilter('all'); };
  const shown = useMemo(() => {
    const q = lq.trim().toLowerCase();
    const list = books.filter(b =>
      (!q || [b.title, b.author, ...b.tags].filter(Boolean).join(' ').toLowerCase().includes(q))
      && (filter === 'all' || b.is_favorite));
    return list.sort((a, b) =>
      lsort === 'title' ? a.title.localeCompare(b.title)
        : lsort === 'author' ? (a.author || '\uffff').localeCompare(b.author || '\uffff')
          : new Date(b.added_at).getTime() - new Date(a.added_at).getTime());
  }, [books, lq, filter, lsort]);
  const visible = searching ? shown : shown.filter(b => (b.folder_id ?? null) === br.curId); // otherwise only what is in the open folder
  const tiles = br.visibleFolders(lq, searching);

  const patch = async (b: Book, body: Record<string, unknown>) => { try { await api('/items/' + b.id, { method: 'PATCH', body }); setMsg(''); rl(); } catch (e) { setMsg(msgOf(e)); } };
  const chipCount = (id: Filter) => loading ? '–' : id === 'all' ? books.length : favCount;

  return (
    <div>
      <BackButton br={br} />
            {br.curId === null || searching ? (
        <div className="page-hero fd-hero">
          <div className="page-hero__info">
            <h1>Books</h1>
            <p>Keep your books on a shelf, sort them into folders, and track what you have read. To find a book other members share, search in Messages.</p>
          </div>
        </div>
      ) : <FolderHero br={br} />}
      <SharingStatus />
      <Err e={msg} />

      <div className="bk-toolbar">
        <div className="search"><input aria-label="Filter your books" value={lq} placeholder="Filter by title" onChange={e => setLq(e.target.value)} /><span aria-hidden="true">🔍</span></div>
        <select value={lsort} aria-label="Sort" onChange={e => setLsort(e.target.value as typeof lsort)}>
          <option value="added">Recently added</option><option value="title">Title A–Z</option><option value="author">Author A–Z</option>
        </select>
        <button className="pill sm" onClick={() => setAdding(true)}>＋ Add book</button>
        <button className="pill alt sm" onClick={br.openNew}>📁 New folder</button>
      </div>

      <div className="bk-chips">
        {([['all', 'All'], ['fav', '★ Favourites']] as const).map(([id, label]) => (
          <button key={id} aria-pressed={filter === id} className={'bk-chip' + (filter === id ? ' on' : '')} onClick={() => setFilter(id)}>{label}<i>{chipCount(id)}</i></button>
        ))}
      </div>

      {searching ? <div className="fd-search" role="status">Search results from all folders · <button className="x" onClick={clearFilters}>✕ clear</button></div> : <Crumbs br={br} />}
      <LoadError e={loadErr || br.loadError} onRetry={() => { rl(); br.reloadFolders(); }} />
      {loading && <p className="c" role="status">Loading your shelf…</p>}
      <FolderTiles br={br} list={tiles} />

      {!loading && !loadErr && books.length === 0 && br.folders.length === 0 && (
        <div className="card bk-empty"><h3>Your shelf is empty</h3><p>Add a book you own, attach its file if you want to share it, and make folders to keep subjects together.</p>
          <button className="pill" onClick={() => setAdding(true)}>＋ Add your first book</button> <button className="pill alt" onClick={br.openNew}>📁 New folder</button></div>
      )}
      {!loading && !searching && br.curId !== null && visible.length === 0 && tiles.length === 0 && (
        <div className="card fd-empty"><h3>This folder is empty</h3><p>Add a book here, or drag books and folders into it.</p></div>
      )}
      {searching && visible.length === 0 && tiles.length === 0 && books.length > 0 && <p className="c">No books match these filters.</p>}

      {visible.length > 0 && (
        <div className="bk-shelf">
          {visible.map(b => <BookCard key={b.id} b={b}
            where={searching ? <LocationChip br={br} id={b.folder_id} onOpen={() => { clearFilters(); br.open(b.folder_id); }} /> : undefined}
            onOpen={() => setOpen(b)} onRead={() => openMyFile(b.id).catch(e => setMsg(msgOf(e)))} onPatch={body => patch(b, body)} />)}
        </div>
      )}

      {adding && <AddBook br={br} onClose={() => setAdding(false)} onDone={note => { setMsg(note ?? ''); rl(); }} />}
      {open && <BookModal key={open.id} b={open} br={br} onClose={() => setOpen(null)} onChanged={br.refresh} />}
    </div>
  );
}