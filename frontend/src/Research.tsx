import React, { useMemo, useState } from 'react';
import { api, useLoad, validateMultipartFile } from './api';
import { acceptDoi, apa, bibtex, bibtexAll, cleanDoi, lookupDoi } from './citation';
import { Err, L, LoadError, Modal, Okay, SHARE_CONFIRM, ShareConsent, SharingStatus, msgOf, openMyFile, tagList } from './shared';
import { BackButton, Crumbs, FolderHero, FolderSelect, FolderTiles, LocationChip, dragProps, useFolderBrowser, type Browser } from './Folders';
import './resources.css';
import './research.css';
import { MultipartUploadStatus, useMultipartUpload } from './MultipartUploadControl';

/* Research hub: personal paper library only (favourites, tags, notes, citations, saved file), organised in Drive-style folders. No reading-status tracking, no stats tiles, no Discover tab. */

type Paper = {
  id: number; title: string; author: string; field: string | null; publication_name: string | null; year: number | null; doi: string | null;
  has_file: boolean; file_id: number | string | null; file_status: 'ready' | 'quarantined' | null; added_at: string; notes: string | null; tags: string[]; is_favorite: boolean; folder_id: number | null;
};

const thisYear = new Date().getFullYear();

const metaLine = (p: { author: string; year: number | null; publication_name: string | null }) =>
  [p.author || 'Unknown author', p.year, p.publication_name].filter(Boolean).join(' · ');
const DoiLink = ({ doi }: { doi: string | null }) => !doi ? null : cleanDoi(doi)
  ? <a className="doi" href={'https://doi.org/' + doi} target="_blank" rel="noreferrer">DOI ↗</a>
  : <span className="doi" title="Dummy DOI (no link)">DOI: {doi}</span>;

/* ---------- One paper in my library ---------- */
function PaperCard({ p, where, onOpen, onRead, onPatch }: { p: Paper; where?: React.ReactNode; onOpen: () => void; onRead: () => void; onPatch: (body: Record<string, unknown>) => void }) {
  return (
    <div className="rp card" {...dragProps({ t: 'item', id: p.id })}>
      <div className="rp-main">
        <div className="rp-title"><b>{p.title}</b></div>
        <div className="rp-meta">{metaLine(p)}</div>
        <div className="rp-chips">
          {where}
          {p.field && <span className="badge field">{p.field}</span>}
          {p.has_file && <span className={`badge${p.file_status === 'ready' ? ' ready' : ''}`}>
            {p.file_status === 'ready' ? '📎 File available' : p.file_status === 'quarantined' ? '📎 Legacy file unavailable' : '📎 File unavailable'}
          </span>}
          {p.tags.map(t => <span key={t} className="tag">#{t}</span>)}
          <DoiLink doi={p.doi} />
        </div>
      </div>
      <div className="rp-side">
        <button className={'star' + (p.is_favorite ? ' on' : '')} aria-pressed={p.is_favorite} aria-label={p.is_favorite ? 'Remove from favourites' : 'Add to favourites'} title={p.is_favorite ? 'Remove from favourites' : 'Add to favourites'} onClick={() => onPatch({ is_favorite: !p.is_favorite })}>{p.is_favorite ? '★' : '☆'}</button>
        {p.has_file && p.file_status === 'ready' && <button className="pill sm" onClick={onRead} aria-label={`Open and read ${p.title}`}>📖 Open &amp; read</button>}
        <button className="pill alt sm" onClick={onOpen}>Details</button>
      </div>
    </div>
  );
}

/* ---------- Details: notes, tags, citation, file ---------- */
function PaperModal({ p, br, onClose, onChanged }: { p: Paper; br: Browser; onClose: () => void; onChanged: () => void }) {
  const [fav, setFav] = useState(p.is_favorite), [folderId, setFolderId] = useState<number | null>(p.folder_id);
  const [notes, setNotes] = useState(p.notes ?? ''), [tagsText, setTagsText] = useState(p.tags.join(', '));
  const [style, setStyle] = useState<'apa' | 'bib'>('apa'), [hasFile, setHasFile] = useState(p.has_file);
  const [fileStatus, setFileStatus] = useState(p.file_status);
  const [fileId, setFileId] = useState(p.file_id);
  const [msg, setMsg] = useState(''), [ok, setOk] = useState(''), [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const multipart = useMultipartUpload();
  const citation = style === 'apa' ? apa(p) : bibtex(p);

  const save = async () => {
    setBusy(true); setMsg('');
    try {
      await api('/items/' + p.id, { method: 'PATCH', body: { is_favorite: fav, notes, tags: tagList(tagsText), folder_id: folderId } });
      onChanged(); onClose();
    } catch (e) { setMsg(msgOf(e)); }
    setBusy(false);
  };
  const copy = async () => {
    try { await navigator.clipboard.writeText(citation); setMsg(''); setOk('Citation copied ✓'); setTimeout(() => setOk(''), 1800); }
    catch { setOk(''); setMsg('Could not copy. Select the text and copy it by hand.'); }
  };
  const attach = async (file?: File) => {
    if (!file) return;
    if (!window.confirm(SHARE_CONFIRM)) return;
    try {
      if (file.size > 20 * 1024 * 1024) {
        validateMultipartFile(file, 'paper');
        const uploaded = await multipart.upload(file, 'paper');
        const attached = await api<{ fileId: number | string; file_status: Paper['file_status'] }>(`/items/${p.id}/file`, { method: 'POST', body: { file_id: uploaded.fileId } });
        setFileId(attached.fileId);
        setFileStatus(attached.file_status);
      } else {
        const form = new FormData(); form.append('file', file);
        const attached = await api<{ fileId: number | string; file_status: Paper['file_status'] }>(`/items/${p.id}/file`, { method: 'POST', form });
        setFileId(attached.fileId);
        setFileStatus(attached.file_status);
      }
      setHasFile(true); setMsg(''); setStatus(''); onChanged();
    } catch (e) { setMsg(msgOf(e)); }
  };
  const read = async () => { try { await openMyFile(p.id); setMsg(''); } catch (e) { setMsg(msgOf(e)); } };
  const detach = async () => { try { await api(`/items/${p.id}/file`, { method: 'DELETE' }); setHasFile(false); setFileStatus(null); setFileId(null); onChanged(); } catch (e) { setMsg(msgOf(e)); } };
  const deleteFile = async () => {
    if (!fileId) return;
    if (hasFile && !window.confirm('Permanently delete this stored file? This cannot be undone.')) return;
    setBusy(true); setMsg(''); setStatus('');
    try {
      if (hasFile) {
        await api(`/items/${p.id}/file`, { method: 'DELETE' });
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
    if (!window.confirm('Remove this paper from your library?')) return;
    try { await api('/items/' + p.id, { method: 'DELETE' }); onChanged(); onClose(); } catch (e) { setMsg(msgOf(e)); }
  };

  return (
    <Modal onClose={onClose} label={p.title}>
      <h3>{p.title}</h3>
      <p className="c"><small>{metaLine(p)}</small></p>
      <div className="rp-chips" style={{ justifyContent: 'center' }}>{p.field && <span className="badge field">{p.field}</span>}<DoiLink doi={p.doi} /></div>

      <button className={'pill' + (fav ? '' : ' alt')} aria-pressed={fav} onClick={() => setFav(!fav)}>{fav ? '★ Favourite' : '☆ Favourite'}</button>

      <label className="lbl">Folder</label>
      <FolderSelect folders={br.folders} value={folderId} onChange={setFolderId} rootLabel={br.rootLabel} label="Folder" />

      <label className="lbl">Keywords (comma separated, max 8)</label>
      <input value={tagsText} placeholder="transformers, survey, thesis" onChange={e => setTagsText(e.target.value)} />
      <label className="lbl">My notes (private)</label>
      <textarea rows={5} value={notes} maxLength={4000} placeholder="Key ideas, questions, page numbers…" onChange={e => setNotes(e.target.value)} />

      <label className="lbl">Cite this paper</label>
      <div className="cap"><button className={style === 'apa' ? 'on' : ''} onClick={() => setStyle('apa')}>APA</button><button className={style === 'bib' ? 'on' : ''} onClick={() => setStyle('bib')}>BibTeX</button></div>
      <pre className="cite">{citation}</pre>
      <button className="pill alt sm" onClick={copy}>Copy citation</button>
      <Okay text={ok} />

      <label className="lbl">File for sharing</label>
      <div className="rp-chips">
        {hasFile ? (
          <>
            <span className={`badge${fileStatus === 'ready' ? ' ready' : ''}`}>
              {fileStatus === 'ready' ? '📎 File available. You can send it in one tap.' : fileStatus === 'quarantined' ? '📎 Legacy file unavailable' : '📎 File unavailable'}
            </span>
            {fileStatus === 'ready' && <button className="pill sm" onClick={read}>📖 Open &amp; read</button>}
            <button className="x" onClick={detach}>✕ remove file</button>
            {fileId && <button className="pill alt sm" disabled={busy} onClick={() => { void deleteFile(); }}>Delete file permanently</button>}
          </>
        ) : fileId ? (
          <button className="pill alt sm" disabled={busy} onClick={() => { void deleteFile(); }}>Check deletion</button>
        ) : (
          <label className="resource-file-picker">Choose file<input type="file" hidden onChange={e => { attach(e.target.files?.[0]); e.currentTarget.value = ''; }} /></label>
        )}
      </div>
      <MultipartUploadStatus progress={multipart.progress} paused={multipart.paused} onPause={multipart.pause} onResume={multipart.resume} onCancel={() => { void multipart.cancel().catch(e => setMsg(msgOf(e))); }} />

      <Err e={msg} />
      {status && <p role="status">{status}</p>}
      <button className="pill" style={{ width: '100%' }} disabled={busy || multipart.busy} onClick={save}>{busy ? 'Saving…' : 'Save changes'}</button>
      <button className="pill alt" style={{ width: '100%' }} onClick={remove}>Remove from my library</button>
    </Modal>
  );
}

/* ---------- Add a paper (with DOI auto-fill) ---------- */
function AddPaper({ fields, br, onClose, onDone }: { fields: string[]; br: Browser; onClose: () => void; onDone: (note?: string) => void }) {
  const [f, setF] = useState({ doi: '', title: '', author: '', year: '', field: '', publication_name: '', tags: '' });
  const [file, setFile] = useState<File | null>(null), [agreed, setAgreed] = useState(false), [err, setErr] = useState(''), [busy, setBusy] = useState(false), [looking, setLooking] = useState(false), [hint, setHint] = useState('');
  const [createdId, setCreatedId] = useState<number | null>(null);
  const multipart = useMultipartUpload();
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });

  const autofill = async () => {
    setErr(''); setHint(''); setLooking(true);
    try {
      const d = await lookupDoi(f.doi);
      setF(cur => ({ ...cur, doi: d.doi, title: d.title || cur.title, author: d.author || cur.author, year: d.year ? String(d.year) : cur.year, publication_name: d.publication_name || cur.publication_name }));
      setHint('Details filled in from the DOI. Please check them.');
    } catch (e) { setErr(msgOf(e)); }
    setLooking(false);
  };

  const create = async () => {
    setErr('');
    const title = f.title.trim(), year = f.year.trim(), doi = f.doi.trim();
    if (!createdId && !title) return setErr('Title is required');
    if (!createdId && year && (!/^\d{4}$/.test(year) || +year < 1800 || +year > thisYear + 1)) return setErr('Year must be 4 digits, for example 2023');
    if (!createdId && doi && !acceptDoi(doi)) return setErr('DOI must be 3-200 characters without spaces (real, like 10.1145/3292500.3330701, or dummy, like DUMMY-001)');
    if (file && !agreed) return setErr('Please confirm that you have the right to share the file');
    setBusy(true);
    try {
      const made = createdId ? { id: createdId } : await api('/items', { method: 'POST', body: {
        kind: 'paper', title, author: f.author, field: f.field, publication_name: f.publication_name,
        year: year ? +year : undefined, doi: doi || undefined, tags: tagList(f.tags), folder_id: br.curId,
      } });
      if (!createdId) setCreatedId(made.id);
      if (file) {
        try {
          if (file.size > 20 * 1024 * 1024) {
            validateMultipartFile(file, 'paper');
            const uploaded = await multipart.upload(file, 'paper');
            await api(`/items/${made.id}/file`, { method: 'POST', body: { file_id: uploaded.fileId } });
          } else {
            const form = new FormData(); form.append('file', file);
            await api(`/items/${made.id}/file`, { method: 'POST', form });
          }
        } catch (e) {
          const note = 'Paper created, but its attachment was not saved: ' + msgOf(e);
          setErr(`${note} Select the same file and retry; it will resume without creating another paper.`);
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
    <Modal onClose={onClose} label="Add a paper">
      <h3>Add a paper</h3>
      <small className="c fd-hint">Saving into: {['📚 ' + br.rootLabel, ...br.trail.map(x => x.name)].join(' › ')}</small>
      <label className="lbl">DOI (optional)</label>
      <div className="row"><input value={f.doi} placeholder="Real (10.1145/3292500.3330701) or dummy (DUMMY-001)" onChange={set('doi')} /><button className="pill sm" disabled={!f.doi.trim() || looking} onClick={autofill}>{looking ? '…' : 'Auto-fill'}</button></div>
      {hint && <small className="c" style={{ display: 'block' }}>{hint}</small>}
      <input placeholder="Title *" value={f.title} onChange={set('title')} />
      <input placeholder="Authors (separate with ;  e.g. Vaswani, A.; Shazeer, N.)" value={f.author} onChange={set('author')} />
      <div className="mrow"><input placeholder="Year" inputMode="numeric" maxLength={4} value={f.year} onChange={set('year')} /><input placeholder="Journal / conference" value={f.publication_name} onChange={set('publication_name')} /></div>
      <input placeholder="Field (AI/ML, Cyber Security…)" list="rh-fields" value={f.field} onChange={set('field')} />
      <datalist id="rh-fields">{fields.map(x => <option key={x} value={x} />)}</datalist>
      <label className="lbl" htmlFor="paper-keywords">Keywords (comma separated, max 8)</label>
      <input id="paper-keywords" placeholder="transformers, survey, thesis" value={f.tags} onChange={set('tags')} />
      <div className="resource-file-row">
        <span>📎 Attach the paper file (optional):</span>
        <label className="resource-file-picker">Choose file<input type="file" onChange={e => { setFile(e.target.files?.[0] ?? null); setAgreed(false); e.currentTarget.value = ''; }} /></label>
        <span className="resource-file-name">{file?.name || 'No file chosen'}</span>
      </div>
      {file && <ShareConsent checked={agreed} onChange={setAgreed} />}
      <MultipartUploadStatus progress={multipart.progress} paused={multipart.paused} onPause={multipart.pause} onResume={multipart.resume} onCancel={() => { void multipart.cancel().catch(e => setErr(msgOf(e))); }} />
      <Err e={err} />
      <button className="pill" style={{ width: '100%' }} disabled={busy} onClick={create}>{busy ? 'Saving…' : createdId ? 'Retry attachment' : 'Add paper'}</button>
    </Modal>
  );
}

/* ---------- The page ---------- */
export function Research(_props: { me?: any }) {
  const [mine, rl, loadErr] = useLoad('/items?kind=paper'), [fieldRows] = useLoad('/research-fields');
  const [lq, setLq] = useState(''), [lfield, setLfield] = useState(''), [lyear, setLyear] = useState(''), [ljournal, setLjournal] = useState(''), [onlyFav, setOnlyFav] = useState(false);
  const [lsort, setLsort] = useState<'added' | 'title' | 'newest' | 'oldest'>('added');
  const [adding, setAdding] = useState(false), [open, setOpen] = useState<Paper | null>(null), [msg, setMsg] = useState('');

  const papers: Paper[] = useMemo(() => L(mine), [mine]);
  const br = useFolderBrowser('paper', 'My Research Papers', papers, rl);
  const loading = mine === null; // useLoad starts at null: show "Loading" instead of flashing an empty library
  const allFields: string[] = useMemo(() => L(fieldRows).map((x: { name: string }) => x.name), [fieldRows]);
  const libFields = [...new Set(papers.map(p => p.field || 'General'))].sort();
  const years = [...new Set(papers.flatMap(p => p.year === null ? [] : [p.year]))].sort((a, b) => b - a);
  const journals = [...new Set(papers.flatMap(p => p.publication_name?.trim() ? [p.publication_name.trim()] : []))].sort((a, b) => a.localeCompare(b));
  const favCount = papers.filter(p => p.is_favorite).length;

  const searching = !!(lq.trim() || lfield || lyear || ljournal || onlyFav); // filters look across every folder, like searching in Google Drive
  const clearFilters = () => { setLq(''); setLfield(''); setLyear(''); setLjournal(''); setOnlyFav(false); };
  const shown = useMemo(() => {
    const q = lq.trim().toLowerCase();
    const list = papers.filter(p =>
      (!q || [p.title, p.author, p.publication_name, p.field, p.doi, p.year?.toString(), ...p.tags].filter(Boolean).join(' ').toLowerCase().includes(q))
      && (!lfield || (p.field || 'General') === lfield)
      && (!lyear || String(p.year ?? '') === lyear)
      && (!ljournal || p.publication_name?.trim() === ljournal)
      && (!onlyFav || p.is_favorite));
    const yr = (p: Paper, empty: number) => p.year ?? empty;
    return list.sort((a, b) =>
      lsort === 'title' ? a.title.localeCompare(b.title)
        : lsort === 'newest' ? yr(b, -1) - yr(a, -1)
          : lsort === 'oldest' ? yr(a, 9999) - yr(b, 9999)
            : new Date(b.added_at).getTime() - new Date(a.added_at).getTime());
  }, [papers, lq, lfield, lyear, ljournal, onlyFav, lsort]);
  const visible = searching ? shown : shown.filter(p => (p.folder_id ?? null) === br.curId); // otherwise only what is in the open folder
  const tiles = br.visibleFolders(lq, searching);
  const exportList = searching ? shown : shown.filter(p => br.within(p.folder_id)); // this folder and everything below it

  const patch = async (p: Paper, body: Record<string, unknown>) => { try { await api('/items/' + p.id, { method: 'PATCH', body }); rl(); } catch (e) { setMsg(msgOf(e)); } };
  const exportBib = () => {
    const url = URL.createObjectURL(new Blob([bibtexAll(exportList)], { type: 'text/plain' }));
    const a = document.createElement('a'); a.href = url; a.download = 'studypath-library.bib'; a.click(); URL.revokeObjectURL(url);
  };

  return (
    <div>
      <BackButton br={br} />
            {br.curId === null || searching ? (
        <div className="page-hero fd-hero">
          <div className="page-hero__info">
            <h1>Research Hub</h1>
            <p>Organise your papers in folders, cite in one click, and read your saved files.</p>
          </div>
        </div>
      ) : <FolderHero br={br} />}
      <SharingStatus />
      <Err e={msg} />

      <div className="toolbar">
        <div className="search"><input aria-label="Filter your library" value={lq} placeholder="Search title, author, keywords, journal, year or DOI" onChange={e => setLq(e.target.value)} /><span aria-hidden="true">🔍</span></div>
        <select className="rh-year" aria-label="Filter by year" value={lyear} onChange={e => setLyear(e.target.value)}>
          <option value="">Any year</option>{years.map(year => <option key={year} value={year}>{year}</option>)}
        </select>
        <select className="rh-journal" aria-label="Filter by journal or conference" value={ljournal} onChange={e => setLjournal(e.target.value)}>
          <option value="">Any journal / conference</option>{journals.map(journal => <option key={journal} value={journal}>{journal}</option>)}
        </select>
        <select className="rh-sort" value={lsort} aria-label="Sort" onChange={e => setLsort(e.target.value as typeof lsort)}>
          <option value="added">Recently added</option><option value="title">Title A–Z</option><option value="newest">Year: newest</option><option value="oldest">Year: oldest</option>
        </select>
        <button className="pill sm" onClick={() => setAdding(true)}>＋ Add paper</button>
        <button className="pill alt sm" onClick={br.openNew}>📁 New folder</button>
        <button className="pill alt sm" disabled={!exportList.length} title="Download the papers in this folder (and its subfolders), or the search results, as a BibTeX file" onClick={exportBib}>⬇ Export .bib</button>
      </div>

      <div className="chips">
        <button aria-pressed={!onlyFav} className={'chip' + (!onlyFav ? ' on' : '')} onClick={() => setOnlyFav(false)}>All<i>{loading ? '–' : papers.length}</i></button>
        <button aria-pressed={onlyFav} className={'chip' + (onlyFav ? ' on' : '')} onClick={() => setOnlyFav(true)}>★ Favourites<i>{loading ? '–' : favCount}</i></button>
      </div>
      {libFields.length > 1 && <div className="chips">
        <button className={'chip' + (!lfield ? ' on' : '')} onClick={() => setLfield('')}>All fields</button>
        {libFields.map(x => <button key={x} className={'chip' + (lfield === x ? ' on' : '')} onClick={() => setLfield(lfield === x ? '' : x)}>{x}</button>)}
      </div>}

      {searching ? <div className="fd-search" role="status">Search results from all folders · <button className="x" onClick={clearFilters}>✕ clear</button></div> : <Crumbs br={br} />}
      <LoadError e={loadErr || br.loadError} onRetry={() => { rl(); br.reloadFolders(); }} />
      {loading && <p className="c" role="status">Loading your library…</p>}
      <FolderTiles br={br} list={tiles} />
      {!loading && !loadErr && papers.length === 0 && br.folders.length === 0 && <div className="card empty"><h3>Your library is empty</h3><p>Add a paper by hand, or paste its DOI and let StudyPath fill in the details. Make folders to keep similar papers together.</p><button className="pill" onClick={() => setAdding(true)}>＋ Add your first paper</button> <button className="pill alt" onClick={br.openNew}>📁 New folder</button></div>}
      {!loading && !searching && br.curId !== null && visible.length === 0 && tiles.length === 0 && <div className="card fd-empty"><h3>This folder is empty</h3><p>Add a paper here, or drag papers and folders into it.</p></div>}
      {searching && visible.length === 0 && tiles.length === 0 && papers.length > 0 && <p className="c">No papers match these filters.</p>}
      {visible.map(p => <PaperCard key={p.id} p={p}
        where={searching ? <LocationChip br={br} id={p.folder_id} onOpen={() => { clearFilters(); br.open(p.folder_id); }} /> : undefined}
        onOpen={() => setOpen(p)} onRead={() => openMyFile(p.id).catch(e => setMsg(msgOf(e)))} onPatch={body => patch(p, body)} />)}

      {adding && <AddPaper fields={allFields} br={br} onClose={() => setAdding(false)} onDone={note => { setMsg(note ?? ''); rl(); }} />}
      {open && <PaperModal key={open.id} p={open} br={br} onClose={() => setOpen(null)} onChanged={br.refresh} />}
    </div>
  );
}