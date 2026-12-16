// PATH: StudyPath/frontend/src/Research.tsx  (replace the whole file with this)
import React, { useMemo, useState } from 'react';
import { api, useLoad, validateMultipartFile } from './api';
import { apa, bibtex, bibtexAll, cleanDoi } from './citation';
import { guessPaper } from './paperMeta';
import { Dropdown, FieldCombobox, type DropdownOption, type FieldGroup } from './Dropdown';
import { mergeFieldGroups } from './researchFields';
import { ResourceCard, RenameItem, deleteItem } from './ResourceCard';
import { Err, L, LoadError, Modal, Okay, SHARE_CONFIRM, ShareConsent, msgOf, openMyFile, tagList } from './shared';
import { Crumbs, FolderHero, FolderSelect, FolderTiles, LocationChip, useFolderBrowser, type Browser } from './Folders';
import { Icon } from './icons';
import './resources.css';
import './research.css';
import { useMultipartUpload } from './MultipartUploadControl';

/* Research hub: personal paper library only (favourites, tags, notes, citations, saved file), organised in Drive-style folders. No reading-status tracking, no stats tiles, no Discover tab. */

type Paper = {
  id: number; title: string; author: string; field: string | null; publication_name: string | null; year: number | null; doi: string | null;
  has_file: boolean; file_id: number | string | null; file_status: 'ready' | 'quarantined' | null; added_at: string; notes: string | null; tags: string[]; is_favorite: boolean; folder_id: number | null;
};

const thisYear = new Date().getFullYear();

/* The one search bar: pick what it should look at. "All" is the universal search. */
type SearchBy = 'all' | 'title' | 'author' | 'keywords' | 'year' | 'journal' | 'recent';
const SEARCH_BY: { id: SearchBy; label: string; hint: string }[] = [
  { id: 'all', label: 'All', hint: 'Search title, author, keywords, journal, year or DOI' },
  { id: 'title', label: 'Title', hint: 'Search by title' },
  { id: 'author', label: 'Author', hint: 'Search by author name' },
  { id: 'keywords', label: 'Keywords', hint: 'Search by keyword' },
  { id: 'year', label: 'Year', hint: 'Search by year, e.g. 2023' },
  { id: 'journal', label: 'Journal / Conference', hint: 'Type Journal or Conference' },
  { id: 'recent', label: 'Recently added', hint: 'Latest papers first. Type to narrow them down' },
];
const SEARCH_OPTIONS: DropdownOption[] = SEARCH_BY.map(o => ({ value: o.id, label: o.label }));
const VENUE_OPTIONS: DropdownOption[] = [{ value: 'Journal', label: 'Journal' }, { value: 'Conference', label: 'Conference' }];

const metaLine = (p: { author: string; year: number | null; publication_name: string | null }) =>
  [p.author || 'Unknown author', p.year, p.publication_name].filter(Boolean).join(' · ');
// DOIs made by StudyPath itself (10.5555/sp.…) are not registered at doi.org, so they are shown as text, not as a link that would give "not found".
const isOwnDoi = (doi: string) => /^10\.5555\/sp\./i.test(doi);
const DoiLink = ({ doi }: { doi: string | null }) => !doi ? null : cleanDoi(doi) && !isOwnDoi(doi)
  ? <a className="doi" href={'https://doi.org/' + doi} target="_blank" rel="noreferrer">DOI ↗</a>
  : <span className="doi" title={isOwnDoi(doi) ? 'DOI made by StudyPath (not registered at doi.org)' : 'Dummy DOI (no link)'}>DOI: {doi}</span>;

/* ---------- Details: notes, tags, citation, file ---------- */
function PaperModal({ p, br, onClose, onChanged }: { p: Paper; br: Browser; onClose: () => void; onChanged: () => void }) {
  const [folderId, setFolderId] = useState<number | null>(p.folder_id);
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
      await api('/items/' + p.id, { method: 'PATCH', body: { notes, tags: tagList(tagsText), folder_id: folderId } });
      onChanged(); onClose();
    } catch (e) { setMsg(msgOf(e)); }
    setBusy(false);
  };
  const copy = async () => {
    try { await navigator.clipboard.writeText(citation); setMsg(''); setOk('Citation copied'); setTimeout(() => setOk(''), 1800); }
    catch { setOk(''); setMsg('Could not copy. Select the text and copy it by hand.'); }
  };
  const attach = async (file?: File) => {
    if (!file) return;
    if (!window.confirm(SHARE_CONFIRM)) return;
    setBusy(true);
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
    finally { setBusy(false); }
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

  return (
    <Modal onClose={onClose} label={p.title}>
      <h3>{p.title}</h3>
      <p className="c"><small>{metaLine(p)}</small></p>
      <div className="rp-chips" style={{ justifyContent: 'center' }}>{p.field && <span className="badge field">{p.field}</span>}<DoiLink doi={p.doi} /></div>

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
              {fileStatus === 'ready' ? 'File available. You can send it in one tap.' : fileStatus === 'quarantined' ? 'Legacy file unavailable' : 'File unavailable'}
            </span>
            {fileStatus === 'ready' && <button className="pill sm" onClick={read}>Open &amp; read</button>}
            <button className="x" onClick={detach}>Remove file</button>
            {fileId && <button className="pill alt sm" disabled={busy} onClick={() => { void deleteFile(); }}>Delete file permanently</button>}
          </>
        ) : fileId ? (
          <button className="pill alt sm" disabled={busy} onClick={() => { void deleteFile(); }}>Check deletion</button>
        ) : (
          <label className="resource-file-picker">Choose file<input type="file" hidden disabled={busy} onChange={e => { attach(e.target.files?.[0]); e.currentTarget.value = ''; }} /></label>
        )}
      </div>

      <Err e={msg} />
      {status && <p role="status">{status}</p>}
      <button className="pill" style={{ width: '100%' }} disabled={busy || multipart.busy} onClick={save}>{busy || multipart.busy ? 'Saving…' : 'Save changes'}</button>
    </Modal>
  );
}

/* ---------- Add a paper: choose the file first, StudyPath reads title, authors and year from it ---------- */
function AddPaper({ groups, br, initialFile, onClose, onDone }: { groups: FieldGroup[]; br: Browser; initialFile?: File | null; onClose: () => void; onDone: (note?: string) => void }) {
  const [f, setF] = useState({ title: '', author: '', year: '', venue: '' as '' | 'Journal' | 'Conference', field: '', tags: '' });
  const [file, setFile] = useState<File | null>(null), [agreed, setAgreed] = useState(false), [err, setErr] = useState(''), [busy, setBusy] = useState(false), [reading, setReading] = useState(false), [hint, setHint] = useState('');
  const [createdId, setCreatedId] = useState<number | null>(null);
  const multipart = useMultipartUpload();
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });

  /* Choosing the file fills Title, Authors, Year and Journal / Conference. The DOI is made by the server when the paper is saved. */
  const pickFile = async (picked: File | null) => {
    setFile(picked); setAgreed(false); setErr(''); setHint('');
    if (!picked) return;
    setReading(true); // the Add button waits for this quietly (no message), so the form is never saved half-filled
    const g = await guessPaper(picked);
    setF(cur => ({ ...cur, title: g.title || cur.title, author: g.author || cur.author, year: g.year ? String(g.year) : cur.year, venue: g.venueType || cur.venue }));
    setHint(g.title ? 'Title, authors and year were read from the paper. Please check them.' : 'Could not read details from this file. Please type them in.');
    setReading(false);
  };
  React.useEffect(() => { if (initialFile) void pickFile(initialFile); }, [initialFile]);

  const create = async () => {
    setErr('');
    const title = f.title.trim(), year = f.year.trim();
    if (!createdId && !title) return setErr('Title is required');
    if (!createdId && year && (!/^\d{4}$/.test(year) || +year < 1800 || +year > thisYear + 1)) return setErr('Year must be 4 digits, for example 2023');
    if (!createdId && !f.venue) return setErr('Choose Journal or Conference');
    if (file && !agreed) return setErr('Please confirm that you have the right to share the file');
    setBusy(true);
    try {
      const made = createdId ? { id: createdId } : await api('/items', { method: 'POST', body: {
        kind: 'paper', title, author: f.author, field: f.field.trim(), publication_name: f.venue,
        year: year ? +year : undefined, tags: tagList(f.tags), folder_id: br.curId, // no DOI sent: the server generates a unique one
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
      <small className="c fd-hint">Saving into: {[br.rootLabel, ...br.trail.map(x => x.name)].join(' › ')}</small>

      <div className="resource-file-row">
        <span>Upload the paper (PDF):</span>
        <label className="resource-file-picker">Choose file<input type="file" accept="application/pdf,.pdf" onChange={e => { const picked = e.target.files?.[0] ?? null; e.currentTarget.value = ''; void pickFile(picked); }} /></label>
        <span className="resource-file-name">{file?.name || 'No file chosen'}</span>
      </div>
      {file && <ShareConsent checked={agreed} onChange={setAgreed} />}
      {hint && !reading && <small className="c" style={{ display: 'block' }}>{hint}</small>}

      <label className="lbl" htmlFor="paper-doi">DOI</label>
      <input id="paper-doi" className="rh-doi-auto" value="" readOnly disabled placeholder="Generated automatically when you add the paper" />
      <input placeholder="Title *" aria-label="Title" value={f.title} onChange={set('title')} />
      <input placeholder="Author(s), separate with ;  e.g. Vaswani, A.; Shazeer, N." aria-label="Authors" value={f.author} onChange={set('author')} />
      <div className="mrow">
        <input placeholder="Year" aria-label="Year" inputMode="numeric" maxLength={4} value={f.year} onChange={set('year')} />
        <Dropdown label="Journal or conference" value={f.venue} options={VENUE_OPTIONS} placeholder="Journal / Conference *" onChange={v => setF({ ...f, venue: v as 'Journal' | 'Conference' })} />
      </div>
      <FieldCombobox label="Field" value={f.field} groups={groups} placeholder="Field (choose from the list or type your own)" onChange={v => setF(cur => ({ ...cur, field: v }))} />
      <label className="lbl" htmlFor="paper-keywords">Keywords (comma separated, max 8)</label>
      <input id="paper-keywords" placeholder="transformers, survey, thesis" value={f.tags} onChange={set('tags')} />

      <Err e={err} />
      <button className="pill" style={{ width: '100%' }} disabled={busy || reading} onClick={create}>{busy ? 'Saving…' : createdId ? 'Retry attachment' : 'Add paper'}</button>
    </Modal>
  );
}

/* ---------- The page ---------- */
export function Research(_props: { me?: any }) {
  const [mine, rl, loadErr] = useLoad('/items?kind=paper'), [fieldRows] = useLoad('/research-fields');
  const [lq, setLq] = useState(''), [onlyFav, setOnlyFav] = useState(false);
  const [by, setBy] = useState<SearchBy>('all'); // what the search bar looks at
  const [adding, setAdding] = useState(false), [open, setOpen] = useState<Paper | null>(null), [renaming, setRenaming] = useState<Paper | null>(null), [msg, setMsg] = useState('');
  const [droppedFile, setDroppedFile] = useState<File | null>(null);

  const papers: Paper[] = useMemo(() => L(mine), [mine]);
  const br = useFolderBrowser('paper', 'My Research Papers', papers, rl);
  const loading = mine === null; // useLoad starts at null: show "Loading" instead of flashing an empty library
  const fieldGroups = useMemo(() => mergeFieldGroups(L(fieldRows).map((x: { name: string }) => x.name)), [fieldRows]);
  const favCount = papers.filter(p => p.is_favorite).length;

  const searching = !!(lq.trim() || by === 'recent' || onlyFav); // filters look across every folder, like searching in Google Drive
  const clearFilters = () => { setLq(''); setBy('all'); setOnlyFav(false); };
  const shown = useMemo(() => {
    const q = lq.trim().toLowerCase();
    const haystack = (p: Paper): string => {
      switch (by) {
        case 'title': return p.title;
        case 'author': return p.author;
        case 'keywords': return p.tags.join(' ');
        case 'year': return p.year?.toString() ?? '';
        case 'journal': return p.publication_name ?? '';
        default: return [p.title, p.author, p.publication_name, p.field, p.doi, p.year?.toString(), ...p.tags].filter(Boolean).join(' ');
      }
    };
    const list = papers.filter(p => (!q || haystack(p).toLowerCase().includes(q)) && (!onlyFav || p.is_favorite));
    list.sort((a, b) => new Date(b.added_at).getTime() - new Date(a.added_at).getTime()); // newest added first, always
    return by === 'recent' && !q ? list.slice(0, 10) : list; // "Recently added" with nothing typed = the 10 latest papers
  }, [papers, lq, by, onlyFav]);
  const visible = searching ? shown : shown.filter(p => (p.folder_id ?? null) === br.curId); // otherwise only what is in the open folder
  const tiles = br.visibleFolders(lq, searching);
  const exportList = searching ? shown : shown.filter(p => br.within(p.folder_id)); // this folder and everything below it

  const patch = async (p: Paper, body: Record<string, unknown>) => { try { await api('/items/' + p.id, { method: 'PATCH', body }); rl(); } catch (e) { setMsg(msgOf(e)); } };
  const remove = async (p: Paper) => { try { if (await deleteItem(p)) { setMsg(''); br.refresh(); } } catch (e) { setMsg(msgOf(e)); } };
  const exportBib = () => {
    const url = URL.createObjectURL(new Blob([bibtexAll(exportList)], { type: 'text/plain' }));
    const a = document.createElement('a'); a.href = url; a.download = 'studypath-library.bib'; a.click(); URL.revokeObjectURL(url);
  };
  const onFileDrop = (e: React.DragEvent<HTMLDivElement>) => {
    const file = e.dataTransfer.files?.[0];
    if (!file) return;
    e.preventDefault();
    if (!/\.pdf$/i.test(file.name)) {
      setMsg('Research papers must be PDF files.');
      return;
    }
    setDroppedFile(file);
    setAdding(true);
  };

  return (
    <div onDragOver={e => { if (Array.from(e.dataTransfer.types).includes('Files')) e.preventDefault(); }} onDrop={onFileDrop}>
      {br.curId === null || searching ? (
        <div className="page-head">
          <h1>Research Hub</h1>
          <p>Organise your papers in folders, cite in one click, and read your saved files.</p>
        </div>
      ) : <FolderHero br={br} />}
      <Err e={msg} />

      <div className="toolbar">
        <div className="search rh-searchbar">
          <Dropdown variant="bare" label="Search by" value={by} options={SEARCH_OPTIONS} onChange={v => setBy(v as SearchBy)} />
          <input aria-label="Search your library" value={lq} inputMode={by === 'year' ? 'numeric' : undefined} placeholder={SEARCH_BY.find(o => o.id === by)?.hint} onChange={e => setLq(e.target.value)} />
          <span aria-hidden="true"><Icon n="search" s={18} /></span>
        </div>
        {br.curId !== null && <button className="pill sm" onClick={() => setAdding(true)}>Add paper</button>}
        <button className="pill alt sm" onClick={br.openNew}>New folder</button>
        <button className="pill alt sm" disabled={!exportList.length} title="Download the papers in this folder (and its subfolders), or the search results, as a BibTeX file" onClick={exportBib}>⬇ Export .bib</button>
      </div>

      <div className="chips">
        <button aria-pressed={!onlyFav} className={'chip' + (!onlyFav ? ' on' : '')} onClick={() => setOnlyFav(false)}>All<i>{loading ? '–' : papers.length}</i></button>
        <button aria-pressed={onlyFav} className={'chip' + (onlyFav ? ' on' : '')} onClick={() => setOnlyFav(true)}>Favourites<i>{loading ? '–' : favCount}</i></button>
      </div>

      {searching ? <div className="fd-search" role="status">Search results from all folders · <button className="x" onClick={clearFilters}>Clear</button></div> : <Crumbs br={br} />}
      <LoadError e={loadErr || br.loadError} onRetry={() => { rl(); br.reloadFolders(); }} />
      {loading && <p className="c" role="status">Loading your library…</p>}
      <FolderTiles br={br} list={tiles} />
      {!loading && !loadErr && papers.length === 0 && br.folders.length === 0 && <div className="card empty"><h3>Your library is empty</h3><p>Make a folder for each subject, then open it and add your papers. StudyPath fills in the title, authors and year from the file.</p><button className="pill" onClick={br.openNew}>Create your first folder</button></div>}
      {!loading && !searching && br.curId !== null && visible.length === 0 && tiles.length === 0 && <div className="card fd-empty"><h3>This folder is empty</h3><p>Add a paper here, or drag papers and folders into it.</p></div>}
      {searching && visible.length === 0 && tiles.length === 0 && papers.length > 0 && <p className="c">No papers match these filters.</p>}
      {visible.map(p => <ResourceCard key={p.id} id={p.id} title={p.title} meta={metaLine(p)}
        where={searching ? <LocationChip br={br} id={p.folder_id} onOpen={() => { clearFilters(); br.open(p.folder_id); }} /> : undefined}
        chips={<>{p.field && <span className="badge field">{p.field}</span>}{p.tags.map(t => <span key={t} className="tag">#{t}</span>)}<DoiLink doi={p.doi} /></>}
        hasFile={p.has_file} fileStatus={p.file_status} favourite={p.is_favorite}
        onFavourite={() => patch(p, { is_favorite: !p.is_favorite })} onRead={() => openMyFile(p.id).catch(e => setMsg(msgOf(e)))}
        onDetails={() => setOpen(p)} onEdit={() => setRenaming(p)} onDelete={() => { void remove(p); }} />)}

      {adding && <AddPaper key={droppedFile?.name ?? 'manual'} groups={fieldGroups} br={br} initialFile={droppedFile} onClose={() => { setAdding(false); setDroppedFile(null); }} onDone={note => { setMsg(note ?? ''); rl(); }} />}
      {renaming && <RenameItem key={renaming.id} id={renaming.id} title={renaming.title} noun="paper" onClose={() => setRenaming(null)} onDone={br.refresh} />}
      {open && <PaperModal key={open.id} p={open} br={br} onClose={() => setOpen(null)} onChanged={br.refresh} />}
    </div>
  );
}