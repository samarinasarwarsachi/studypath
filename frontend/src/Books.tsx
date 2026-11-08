import React, { useMemo, useState } from 'react';
import { api, useLoad } from './api';
import { Err, FILTERS, L, LoadError, Modal, SHARE_CONFIRM, STATUS, ShareConsent, SharingStatus, msgOf, openMyFile, tagList, type Status } from './shared';
import { Crumbs, FolderSelect, FolderTiles, LocationChip, dragProps, useFolderBrowser, type Browser } from './Folders';
import './resources.css';
import './books.css';

/* Books hub: my personal shelf (reading status, favourites, tags, private notes, saved file), organised in Drive-style folders.
   Finding books held by other members and sending requests happens in Messages. */

type Book = {
  id: number; title: string; author: string; reading_status: Status; has_file: boolean; added_at: string;
  notes: string | null; tags: string[]; is_favorite: boolean; folder_id: number | null;
};
type Filter = typeof FILTERS[number][0];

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
          {b.has_file && <span className="bk-badge ready">📎 File saved</span>}
          {b.tags.map(t => <span key={t} className="bk-tag">#{t}</span>)}
        </div>
        <select aria-label={`Reading status of ${b.title}`} value={b.reading_status} onChange={e => onPatch({ reading_status: e.target.value })}>
          {STATUS.map(s => <option key={s.id} value={s.id}>{s.label}</option>)}
        </select>
        {b.has_file && <button className="pill sm" onClick={onRead} aria-label={`Open and read ${b.title}`}>📖 Open &amp; read</button>}
        <button className="pill alt sm" onClick={onOpen}>Details</button>
      </div>
    </div>
  );
}

/* ---------- Details: status, folder, tags, notes, file ---------- */
function BookModal({ b, br, onClose, onChanged }: { b: Book; br: Browser; onClose: () => void; onChanged: () => void }) {
  const [fav, setFav] = useState(b.is_favorite), [status, setStatus] = useState<Status>(b.reading_status), [folderId, setFolderId] = useState<number | null>(b.folder_id);
  const [notes, setNotes] = useState(b.notes ?? ''), [tagsText, setTagsText] = useState(b.tags.join(', ')), [hasFile, setHasFile] = useState(b.has_file);
  const [msg, setMsg] = useState(''), [busy, setBusy] = useState(false);

  const save = async () => {
    setBusy(true); setMsg('');
    try {
      await api('/items/' + b.id, { method: 'PATCH', body: { is_favorite: fav, reading_status: status, notes, tags: tagList(tagsText), folder_id: folderId } });
      onChanged(); onClose();
    } catch (e) { setMsg(msgOf(e)); }
    setBusy(false);
  };
  const attach = async (file?: File) => {
    if (!file) return;
    if (!window.confirm(SHARE_CONFIRM)) return;
    const form = new FormData(); form.append('file', file);
    try { await api(`/items/${b.id}/file`, { method: 'POST', form }); setHasFile(true); setMsg(''); onChanged(); } catch (e) { setMsg(msgOf(e)); }
  };
  const read = async () => { try { await openMyFile(b.id); setMsg(''); } catch (e) { setMsg(msgOf(e)); } };
  const detach = async () => { try { await api(`/items/${b.id}/file`, { method: 'DELETE' }); setHasFile(false); onChanged(); } catch (e) { setMsg(msgOf(e)); } };
  const remove = async () => {
    if (!window.confirm('Remove this book from your shelf?')) return;
    try { await api('/items/' + b.id, { method: 'DELETE' }); onChanged(); onClose(); } catch (e) { setMsg(msgOf(e)); }
  };

  return (
    <Modal onClose={onClose} label={b.title}>
      <h3>{b.title}</h3>
      <p className="c"><small>{b.author || 'Unknown author'}</small></p>

      <button className={'pill' + (fav ? '' : ' alt')} aria-pressed={fav} onClick={() => setFav(!fav)}>{fav ? '★ Favourite' : '☆ Favourite'}</button>

      <label className="bk-lbl" htmlFor="bk-status">Reading status</label>
      <select id="bk-status" value={status} onChange={e => setStatus(e.target.value as Status)}>
        {STATUS.map(s => <option key={s.id} value={s.id}>{s.label}</option>)}
      </select>

      <label className="bk-lbl">Folder</label>
      <FolderSelect folders={br.folders} value={folderId} onChange={setFolderId} rootLabel={br.rootLabel} label="Folder" />

      <label className="bk-lbl" htmlFor="bk-tags">Tags (comma separated, max 8)</label>
      <input id="bk-tags" value={tagsText} placeholder="algorithms, semester 3, exam" onChange={e => setTagsText(e.target.value)} />
      <label className="bk-lbl" htmlFor="bk-notes">My notes (private)</label>
      <textarea id="bk-notes" rows={5} value={notes} maxLength={4000} placeholder="Chapters to revise, page numbers, questions…" onChange={e => setNotes(e.target.value)} />

      <label className="bk-lbl">File for sharing</label>
      <div className="bk-fileline">
        {hasFile
          ? <><span className="bk-badge ready">📎 File saved. You can send it in one tap.</span><button className="pill sm" onClick={read}>📖 Open &amp; read</button><button className="x" onClick={detach}>✕ remove file</button></>
          : <label className="pill alt sm">📎 Attach file<input type="file" hidden onChange={e => { attach(e.target.files?.[0]); e.target.value = ''; }} /></label>}
      </div>

      <Err e={msg} />
      <button className="pill" style={{ width: '100%' }} disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save changes'}</button>
      <button className="pill alt" style={{ width: '100%' }} onClick={remove}>Remove from my shelf</button>
    </Modal>
  );
}

/* ---------- Add a book ---------- */
function AddBook({ br, onClose, onDone }: { br: Browser; onClose: () => void; onDone: (note?: string) => void }) {
  const [f, setF] = useState({ title: '', author: '', tags: '' });
  const [file, setFile] = useState<File | null>(null), [agreed, setAgreed] = useState(false), [err, setErr] = useState(''), [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });

  const create = async () => {
    setErr('');
    const title = f.title.trim();
    if (!title) return setErr('Title is required');
    if (file && !agreed) return setErr('Please confirm that you have the right to share the file');
    setBusy(true);
    try {
      const made = await api('/items', { method: 'POST', body: { kind: 'book', title, author: f.author, tags: tagList(f.tags), folder_id: br.curId } });
      let note: string | undefined;
      if (file) {
        const form = new FormData(); form.append('file', file);
        try { await api(`/items/${made.id}/file`, { method: 'POST', form }); } catch (e) { note = 'Book added, but the file was not saved: ' + msgOf(e); }
      }
      onDone(note); onClose();
    } catch (e) { setErr(msgOf(e)); }
    setBusy(false);
  };

  return (
    <Modal onClose={onClose} label="Add a book">
      <h3>Add a book</h3>
      <small className="c fd-hint">Saving into: {['📚 ' + br.rootLabel, ...br.trail.map(x => x.name)].join(' › ')}</small>
      <input placeholder="Title *" aria-label="Book title" value={f.title} onChange={set('title')} />
      <input placeholder="Author" aria-label="Author" value={f.author} onChange={set('author')} />
      <input placeholder="Tags (comma separated)" aria-label="Tags" value={f.tags} onChange={set('tags')} />
      <label className="bk-fileline" style={{ margin: '8px 0' }}>📎 Attach the book file (optional): <input type="file" onChange={e => { setFile(e.target.files?.[0] ?? null); setAgreed(false); }} /></label>
      {file && <ShareConsent checked={agreed} onChange={setAgreed} />}
      <Err e={err} />
      <button className="pill" style={{ width: '100%' }} disabled={busy} onClick={create}>{busy ? 'Adding…' : 'Add book'}</button>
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

  const count = (s: Status) => books.filter(b => b.reading_status === s).length;
  const favCount = books.filter(b => b.is_favorite).length;

  const searching = !!(lq.trim() || filter !== 'all'); // filters look across every folder, like searching in Google Drive
  const clearFilters = () => { setLq(''); setFilter('all'); };
  const shown = useMemo(() => {
    const q = lq.trim().toLowerCase();
    const list = books.filter(b =>
      (!q || [b.title, b.author, ...b.tags].filter(Boolean).join(' ').toLowerCase().includes(q))
      && (filter === 'all' || (filter === 'fav' ? b.is_favorite : b.reading_status === filter)));
    return list.sort((a, b) =>
      lsort === 'title' ? a.title.localeCompare(b.title)
        : lsort === 'author' ? (a.author || '\uffff').localeCompare(b.author || '\uffff')
          : new Date(b.added_at).getTime() - new Date(a.added_at).getTime());
  }, [books, lq, filter, lsort]);
  const visible = searching ? shown : shown.filter(b => (b.folder_id ?? null) === br.curId); // otherwise only what is in the open folder
  const tiles = br.visibleFolders(lq, searching);

  const patch = async (b: Book, body: Record<string, unknown>) => { try { await api('/items/' + b.id, { method: 'PATCH', body }); setMsg(''); rl(); } catch (e) { setMsg(msgOf(e)); } };
  const chipCount = (id: Filter) => loading ? '–' : id === 'all' ? books.length : id === 'fav' ? favCount : count(id as Status);

  return (
    <div>
      <h1>📖 Books</h1>
      <p className="bk-sub">Keep your books on a shelf, sort them into folders and track what you have read. To find a book other members share, search in Messages.</p>
      <SharingStatus />
      <Err e={msg} />

      <div className="bk-toolbar">
        <div className="search"><input aria-label="Filter your books" value={lq} placeholder="Filter by title, author or tag" onChange={e => setLq(e.target.value)} /><span aria-hidden="true">🔍</span></div>
        <select value={lsort} aria-label="Sort" onChange={e => setLsort(e.target.value as typeof lsort)}>
          <option value="added">Recently added</option><option value="title">Title A–Z</option><option value="author">Author A–Z</option>
        </select>
        <button className="pill sm" onClick={() => setAdding(true)}>＋ Add book</button>
        <button className="pill alt sm" onClick={br.openNew}>📁 New folder</button>
      </div>

      <div className="bk-chips">
        {FILTERS.map(([id, label]) => (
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