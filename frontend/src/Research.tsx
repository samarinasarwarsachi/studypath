// PATH: StudyPath/frontend/src/Research.tsx
import React, { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, useLoad, validateMultipartFile } from './api';
import { apa, bibtex, cleanDoi } from './citation';
import { guessPaper } from './paperMeta';
import { ActionMenu, Dropdown, FieldCombobox, type DropdownOption, type FieldGroup } from './Dropdown';
import { mergeFieldGroups } from './researchFields';
import { RenameItem, deleteItem } from './ResourceCard';
import { Err, L, LoadError, Modal, Okay, SHARE_CONFIRM, ShareConsent, askConfirm, msgOf, openMyFile, prefetchMyFile, tagList } from './shared';
import { Crumbs, ExternalDropDestination, FolderGlyph, FolderHero, FolderSelect, FolderTiles, dragProps, pathOf, useFolderBrowser, type Browser, type FolderView } from './Folders';
import { Dots } from './Dots';
import { Icon } from './icons';
import './resources.css';
import './research.css';
import './books.css';
import './notes.css';
import PdfCover from './PdfCover';
import { useMultipartUpload } from './MultipartUploadControl';

/* Research hub: unified Drive-style folders & files experience matching Books.tsx.
   - Grid | List view toggle works on BOTH Folders (root & nested) and Files.
   - Every toolbar control shares an exact 40px height for crisp horizontal alignment.
   - Folder tiles and Paper cards share the exact same minmax(260px, 1fr) grid width, 14px radius, and 42px icon tile.
   - Keeps personal paper library features: favourites, tags, notes, citations, Search by, DOI links, saved file. */

type Paper = {
  id: number;
  title: string;
  author: string;
  field: string | null;
  publication_name: string | null;
  year: number | null;
  doi: string | null;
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
type Sort = 'added' | 'title' | 'year';

const VIEW_KEY = 'studypath:research-view';
const SORT_OPTIONS: DropdownOption[] = [
  { value: 'added', label: 'Recently added' },
  { value: 'title', label: 'Title A–Z' },
  { value: 'year', label: 'Year (newest)' },
];

const readSavedView = (): FolderView => {
  try { return localStorage.getItem(VIEW_KEY) === 'list' ? 'list' : 'grid'; } catch { return 'grid'; }
};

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

const thisYear = new Date().getFullYear();

/* The one search bar: pick what it should look at. "All" is the universal search. */
type SearchBy = 'all' | 'title' | 'author' | 'keywords' | 'year' | 'journal' | 'recent';
const SEARCH_BY: { id: SearchBy; label: string; hint: string }[] = [
  { id: 'all', label: 'All', hint: 'Search folders, title, author, keywords, journal, year or DOI' },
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
    if (!(await askConfirm({
      title: 'Share this file?',
      message: SHARE_CONFIRM,
      confirmLabel: 'I have the right',
    }))) return;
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
  const deleteFile = async () => {
    if (!fileId) return;
    if (hasFile && !(await askConfirm({
      title: 'Delete stored file?',
      message: 'Permanently delete this stored file? This cannot be undone.',
      confirmLabel: 'Delete file',
      danger: true,
    }))) return;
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
        setStatus('File deletion is queued and will complete shortly.');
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

      <label className="lbl" htmlFor="rp-keywords">Keywords (comma separated, max 8)</label>
      <input id="rp-keywords" value={tagsText} placeholder="transformers, survey, thesis" onChange={e => setTagsText(e.target.value)} />
      <label className="lbl" htmlFor="rp-notes">My notes (private)</label>
      <textarea id="rp-notes" rows={4} value={notes} maxLength={4000} placeholder="Key ideas, questions, page numbers…" onChange={e => setNotes(e.target.value)} />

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
            {fileId && <button className="pill alt sm" disabled={busy} onClick={() => { void deleteFile(); }}>Delete file</button>}
          </>
        ) : fileId ? (
          <button className="pill alt sm" disabled={busy} onClick={() => { void deleteFile(); }}>Delete file</button>
        ) : (
          <label className="resource-file-picker">Choose file<input type="file" hidden disabled={busy} onChange={e => { attach(e.target.files?.[0]); e.currentTarget.value = ''; }} /></label>
        )}
        </div>

      <Err e={msg} />
      {status && <p role="status">{status}</p>}

      <div className="bk-footer">
        <button className="pill" disabled={busy || multipart.busy} onClick={save}>
          {busy || multipart.busy ? <span>Saving<Dots /></span> : 'Save changes'}
        </button>
      </div>
    </Modal>
  );
}

/* ---------- Add a paper: choose the file first, StudyPath reads title, authors and year from it ---------- */
function AddPaper({ groups, br, initialFile, initialFolderId, onClose, onDone }: {
  groups: FieldGroup[]; br: Browser; initialFile?: File | null; initialFolderId?: number | null; onClose: () => void; onDone: (note?: string) => void;
}) {
  const [f, setF] = useState({ title: '', author: '', year: '', venue: '' as '' | 'Journal' | 'Conference', field: '', tags: '', doi: '' });
  const [file, setFile] = useState<File | null>(null), [agreed, setAgreed] = useState(false), [err, setErr] = useState(''), [busy, setBusy] = useState(false), [reading, setReading] = useState(false), [hint, setHint] = useState('');
  const [createdId, setCreatedId] = useState<number | null>(null);
  const multipart = useMultipartUpload();
  const folderId = initialFolderId === undefined ? br.curId : initialFolderId;
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value });

  /* Choosing the file fills Title, Authors, Year and Journal / Conference. The DOI is made by the server when the paper is saved. */
  const pickFile = async (picked: File | null) => {
    setFile(picked); setAgreed(false); setErr(''); setHint('');
    if (!picked) return;
    setReading(true); // the Add button waits for this quietly (no message), so the form is never saved half-filled
    const g = await guessPaper(picked);
    setF(cur => ({ ...cur,
      title: g.title || cur.title,
      author: g.author || cur.author,
      year: g.year ? String(g.year) : cur.year,
      venue: g.venueType || cur.venue,
      doi: g.doi || cur.doi,
    }));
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
        year: year ? +year : undefined, tags: tagList(f.tags), folder_id: folderId, doi: cleanDoi(f.doi) || undefined,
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
      <small className="c fd-hint">Saving into: {folderId === null ? br.rootLabel : [br.rootLabel, ...pathOf(br.map, folderId).map(x => x.name)].join(' › ')}</small>

      <div className="resource-file-row">
        {file
          ? <span className="resource-file-name">{file.name}</span>
          : (
            <>
              <span>Upload the paper (PDF):</span>
              <label className="resource-file-picker">Choose file<input type="file" accept="application/pdf,.pdf" onChange={e => { const picked = e.target.files?.[0] ?? null; e.currentTarget.value = ''; void pickFile(picked); }} /></label>
            </>
          )}
      </div>
      {hint && !reading && <small className="c fd-hint">{hint}</small>}

      <label className="lbl" htmlFor="paper-doi">DOI</label>
      <input id="paper-doi" value={f.doi} onChange={e => setF(cur => ({ ...cur, doi: e.target.value }))} placeholder="Optional — enter DOI or DOI URL" />
      <input placeholder="Title *" aria-label="Title" value={f.title} onChange={set('title')} />
      <input placeholder="Author(s), separate with ;  e.g. Vaswani, A.; Shazeer, N." aria-label="Authors" value={f.author} onChange={set('author')} />
      <div className="mrow">
        <input placeholder="Year" aria-label="Year" inputMode="numeric" maxLength={4} value={f.year} onChange={set('year')} />
        <Dropdown label="Journal or conference" value={f.venue} options={VENUE_OPTIONS} placeholder="Journal / Conference *" onChange={v => setF({ ...f, venue: v as 'Journal' | 'Conference' })} />
      </div>
      <FieldCombobox label="Field" value={f.field} groups={groups} placeholder="Field (choose from the list or type your own)" onChange={v => setF(cur => ({ ...cur, field: v }))} />
      <label className="lbl" htmlFor="paper-keywords">Keywords (comma separated, max 8)</label>
      <input id="paper-keywords" placeholder="transformers, survey, thesis" value={f.tags} onChange={set('tags')} />
      {file && <ShareConsent checked={agreed} onChange={setAgreed} />}

      <Err e={err} />
      <div className="bk-modal-acts">
        <button className="pill" disabled={busy || reading} onClick={create}>
          {busy ? <span>Saving<Dots /></span> : createdId ? 'Retry attachment' : 'Add paper'}
        </button>
      </div>
    </Modal>
  );
}

/* ---------- Compact unified Paper card (Grid view — matches Folder tile & Book card scale/width) ---------- */
function PaperCard({ p, where, onFav, onRead, onDetails, onEdit, onDelete }: {
  p: Paper; where: string; onFav: () => void; onRead: () => Promise<void>;
  onDetails: () => void; onEdit: () => void; onDelete: () => void;
}) {
  const ready = p.has_file && p.file_status === 'ready';
  const pillLabel = ready ? 'PDF' : p.file_status === 'quarantined' ? 'Legacy' : 'No file';
  const hasKeywords = p.tags.length > 0;

  return (
    <article
      className="bk-card nt-card"
      {...dragProps({ t: 'item', id: p.id })}
      onMouseEnter={ready ? () => prefetchMyFile(p.id) : undefined}
      onClick={ready ? () => { void onRead(); } : undefined}
    >
      <div className="bk-card__top">
        <span className={'bk-card__icon' + (ready ? ' ready' : '')} aria-hidden="true">
            <DocGlyph size={20} />
        </span>
        <div className="bk-card__info">
            {ready ? (
              <button type="button" className="bk-card__title bk-card__open" title={p.title} onClick={e => { e.stopPropagation(); void onRead(); }}>{p.title}</button>
            ) : (
              <b className="bk-card__title" title={p.title}>{p.title}</b>
            )}
            <span className="bk-card__meta">
              <span className={'bk-card__pill' + (ready ? ' ready' : '')}>{pillLabel}</span>
              {where
                ? <span className="bk-card__where" title={where}>{where}</span>
                : <span>{shortDate(p.added_at)}</span>}
            </span>
            {ready ? (
              <>
                <PdfCover path={`/items/${p.id}/file`} version={String(p.file_id)} title={p.title} />
                <div className="nt-modes">
                  {hasKeywords && (
                    <div className="rh-card__chips" title={p.tags.join(', ')}>
                      {p.tags.map(t => <span key={t} className="tag">#{t}</span>)}
                    </div>
                  )}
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
              className={'bk-star' + (p.is_favorite ? ' on' : '')}
              aria-pressed={p.is_favorite}
              aria-label="Favourite"
              title={p.is_favorite ? 'Remove favourite' : 'Add to favourites'}
              onClick={onFav}
            >
              {p.is_favorite ? '★' : '☆'}
            </button>
            <ActionMenu
              name={p.title}
              actions={[
                { label: 'Details', onClick: onDetails },
                { label: 'Edit name', onClick: onEdit },
                { label: 'Delete', onClick: onDelete, danger: true },
              ]}
            />
          </div>
      </div>

      {!ready && hasKeywords && (
        <div className="rh-card__chips">
          {p.tags.map(t => <span key={t} className="tag">#{t}</span>)}
        </div>
      )}
    </article>
  );
}

/* ---------- Paper row (List view — matches BookRow & FolderRow) ---------- */
function PaperRow({ p, where, showWhere, onFav, onRead, onDetails, onEdit, onDelete }: {
  p: Paper; where: string; showWhere: boolean; onFav: () => void; onRead: () => Promise<void>;
  onDetails: () => void; onEdit: () => void; onDelete: () => void;
}) {
  const ready = p.has_file && p.file_status === 'ready';
  const meta = metaLine(p);

  return (
    <tr className="bk-tr" {...dragProps({ t: 'item', id: p.id })}>
      <td className="bk-td-name">
        <span className={'bk-card__icon bk-card__icon--sm' + (ready ? ' ready' : '')} aria-hidden="true">
          <DocGlyph size={16} />
        </span>
        <div className="rh-td-text">
          {ready ? (
            <button type="button" className="bk-td-title bk-td-open" title={p.title} onClick={() => { void onRead(); }}>{p.title}</button>
          ) : (
            <span className="bk-td-title" title={p.title}>{p.title}</span>
          )}
          <span className="rh-td-sub" title={meta}>{meta}</span>
        </div>
      </td>
      {showWhere && <td className="bk-td-where">{where}</td>}
      <td className="bk-td-date">{shortDate(p.added_at)}</td>
      <td className="bk-td-acts">
        <div className="bk-row-acts">
          <button
            type="button"
            className={'bk-star' + (p.is_favorite ? ' on' : '')}
            aria-pressed={p.is_favorite}
            aria-label="Favourite"
            onClick={onFav}
          >
            {p.is_favorite ? '★' : '☆'}
          </button>
          <ActionMenu
            name={p.title}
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
export function Research(_props: { me?: any }) {
  const [mine, rl, loadErr] = useLoad('/items?kind=paper');
  const [fieldRows] = useLoad('/research-fields');
  const [lq, setLq] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [lsort, setLsort] = useState<Sort>('added');
  const [view, setView] = useState<FolderView>(readSavedView);
  const [by, setBy] = useState<SearchBy>('all');
  const [adding, setAdding] = useState(false);
  const [open, setOpen] = useState<Paper | null>(null);
  const [renaming, setRenaming] = useState<Paper | null>(null);
  const [msg, setMsg] = useState('');
  const [droppedFile, setDroppedFile] = useState<File | null>(null);
  const [dropPrompt, setDropPrompt] = useState(false);
  const [droppedFolderId, setDroppedFolderId] = useState<number | null>(null);

  const changeView = (next: FolderView) => {
    setView(next);
    try { localStorage.setItem(VIEW_KEY, next); } catch { /* ignore */ }
  };

  const papers: Paper[] = useMemo(() => L(mine), [mine]);
  const br = useFolderBrowser('paper', 'My Research Papers', papers, rl);
  const loading = mine === null || !br.loaded;
  const fieldGroups = useMemo(() => mergeFieldGroups(L(fieldRows).map((x: { name: string }) => x.name)), [fieldRows]);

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
  const unfiled = papers.filter(p => p.folder_id === null);
  const atRoot = br.curId === null;
  const inUnsorted = unsortedOpen && atRoot && unfiled.length > 0;
  const scope = useMemo(() => {
    if (br.curId === null) return null;
    const ids = new Set<number>([br.curId]);
    for (let grew = true; grew;) {
      grew = false;
      for (const f of br.folders) {
        if (f.parent_id !== null && ids.has(f.parent_id) && !ids.has(f.id)) {
          ids.add(f.id);
          grew = true;
        }
      }
    }
    return ids;
  }, [br.folders, br.curId]);
  const scopedPapers = papers.filter(p =>
    inUnsorted ? p.folder_id === null : !scope || (p.folder_id !== null && scope.has(p.folder_id)));
  const favCount = scopedPapers.filter(p => p.is_favorite).length;

  const searching = !!(lq.trim() || by === 'recent' || filter !== 'all');
  const clearFilters = () => { setLq(''); setBy('all'); setFilter('all'); };
  React.useEffect(() => { clearFilters(); }, [br.curId, unsortedOpen]);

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
    let list = scopedPapers.filter(p =>
      (!q || haystack(p).toLowerCase().includes(q))
      && (filter === 'all' || p.is_favorite));
    list.sort((a, b) => new Date(b.added_at).getTime() - new Date(a.added_at).getTime());
    if (by === 'recent' && !q) list = list.slice(0, 10);
    if (lsort === 'title') list.sort((a, b) => a.title.localeCompare(b.title));
    else if (lsort === 'year') list.sort((a, b) => (b.year ?? -1) - (a.year ?? -1) || new Date(b.added_at).getTime() - new Date(a.added_at).getTime());
    return list;
  }, [scopedPapers, lq, by, filter, lsort]);

  const visible = searching ? shown : atRoot && !inUnsorted ? [] : shown.filter(p => (p.folder_id ?? null) === br.curId);
  const tiles = inUnsorted ? [] : br.visibleFolders(lq, searching)
    .filter(f => !searching || !scope || (f.id !== br.curId && scope.has(f.id)));

  const patch = async (p: Paper, body: Record<string, unknown>) => {
    try { await api('/items/' + p.id, { method: 'PATCH', body }); setMsg(''); rl(); } catch (e) { setMsg(msgOf(e)); }
  };
  const remove = async (p: Paper) => {
    try { if (await deleteItem(p)) { setMsg(''); br.refresh(); } } catch (e) { setMsg(msgOf(e)); }
  };
  const chipCount = (id: Filter) => (loading ? '–' : id === 'all' ? scopedPapers.length : favCount);

  const inFolder = br.curId !== null && !searching;
  const folderIsEmpty = inFolder && !loading && visible.length === 0 && tiles.length === 0;
  const showFilesSection = !loading && visible.length > 0;
  const parentId = br.trail.length > 1 ? br.trail[br.trail.length - 2].id : null;
  const parentLabel = parentId === null ? 'Back to My Research Papers' : 'Back to parent folder';

  const onFileDrop = (e: React.DragEvent<HTMLDivElement>) => {
    const file = e.dataTransfer.files?.[0];
    if (!file) return;
    e.preventDefault();
    if (!/\.pdf$/i.test(file.name)) {
      setMsg('Research papers must be PDF files.');
      return;
    }
    if (!inFolder) {
      setDroppedFile(file);
      setDroppedFolderId(null);
      setDropPrompt(true);
      return;
    }
    setDroppedFile(file);
    setDroppedFolderId(null);
    setAdding(true);
  };

  return (
    <div
      className="bk-page"
      onDragOver={e => { if (Array.from(e.dataTransfer.types).includes('Files')) e.preventDefault(); }}
      onDrop={onFileDrop}
    >
      {/* Unified Header with primary actions on the right */}
      {inUnsorted && !searching ? (
        <div className="page-hero fd-hero">
          <div className="fd-hero__lead">
            <button
              type="button"
              className="fd-hero__back"
              aria-label="Back to folders"
              title="Back to folders"
              onClick={() => setUnsortedOpen(false)}
            >
              ← Back
            </button>
            <span className="fd-icon fd-icon--lg fd-icon--muted" aria-hidden="true">
              <FolderGlyph size={24} />
            </span>
            <div className="page-hero__info">
              <h1>Unsorted</h1>
              <p>{unfiled.length} paper{unfiled.length === 1 ? '' : 's'} without a folder · Open Details to move into a folder.</p>
            </div>
          </div>
        </div>
      ) : br.curId === null ? (
        <div className="page-head">
          <h1>Research</h1>
          <p>Organise papers into folders, cite in one click, and read your saved PDFs.</p>
        </div>
      ) : (
        <FolderHero
          br={br}
          hideBack
          hideEdit
          actions={
            <>
              <button type="button" className="pill sm" onClick={() => setAdding(true)}>Add paper</button>
              <button type="button" className="pill sm alt" onClick={br.openNew}>Create Subfolder</button>
            </>
          }
        />
      )}

      <Err e={msg} />

      {/* Clean aligned 40px toolbar */}
      <div className={`bk-toolbar nt-toolbar${br.curId === null && !searching && !inUnsorted ? ' rh-toolbar--root' : ''}${br.curId !== null ? ' rh-toolbar--folder' : ''}`}>
        {br.curId !== null && (
          <button
            type="button"
            className="pill sm nt-back-btn"
            aria-label={parentLabel}
            title={parentLabel}
            onClick={() => br.open(parentId)}
          >
            Back
          </button>
        )}
        <div className="search bk-search rh-searchbar">
          <Dropdown variant="bare" label="Search by" value={by} options={SEARCH_OPTIONS} onChange={v => setBy(v as SearchBy)} />
          <input
            aria-label="Search your library"
            value={lq}
            inputMode={by === 'year' ? 'numeric' : undefined}
            placeholder={SEARCH_BY.find(o => o.id === by)?.hint}
            onChange={e => setLq(e.target.value)}
          />
          {lq ? (
            <button type="button" className="search-clear" aria-label="Clear search" onClick={() => setLq('')}>×</button>
          ) : (
            <span aria-hidden="true"><Icon n="search" s={17} /></span>
          )}
        </div>

        <div className="bk-toolbar__controls">
          <div className="bk-seg" role="group" aria-label="Filter papers">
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

        {br.curId === null && !searching && !inUnsorted && (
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
          <button className="fd-crumb" onClick={() => setUnsortedOpen(false)}>My Research Papers</button>
          <span aria-hidden="true">›</span>
          <button className="fd-crumb cur">Unsorted</button>
        </div>
      ) : br.curId !== null && (
        <Crumbs br={br} />
      )}

      <LoadError e={loadErr || br.loadError} onRetry={() => { rl(); br.reloadFolders(); }} />
      {loading ? (
        <p className="c" role="status">Loading your library<Dots /></p>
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
                <span className="fd-count">{unfiled.length} paper{unfiled.length === 1 ? '' : 's'}</span>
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
            <td className="fd-td-count">{unfiled.length} paper{unfiled.length === 1 ? '' : 's'}</td>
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
      {!loading && !loadErr && papers.length === 0 && br.folders.length === 0 && (
        <div className="card bk-empty">
          <h3>No folders yet</h3>
          <p>Create a folder for each subject, then open it and add your papers. StudyPath fills in the title, authors and year from the file.</p>
          <button type="button" className="pill" onClick={br.openNew}>+ New folder</button>
        </div>
      )}

      {folderIsEmpty && (
        <div className="card fd-empty">
          <h3>This folder is empty</h3>
          <p>Add a PDF here, or drag papers and folders into it.</p>
          <button type="button" className="pill" onClick={() => setAdding(true)}>+ Add paper</button>
        </div>
      )}

      {searching && visible.length === 0 && tiles.length === 0 && papers.length > 0 && (
        <p className="c">No papers match these filters.</p>
      )}

      {/* Section 2: Files (Grid OR List) */}
      {showFilesSection && (
        <section className="fd-section" aria-label="Files">
          <div className="fd-section__head">
            <h2 className="fd-section__title">Files</h2>
            <span className="fd-section__count">{visible.length} item{visible.length === 1 ? '' : 's'}</span>
          </div>

          {view === 'grid' ? (
            <div className="bk-grid nt-grid">
              {visible.map(p => (
                <PaperCard
                  key={p.id}
                  p={p}
                  where={searching ? br.where(p.folder_id) || 'Unsorted' : ''}
                  onFav={() => { void patch(p, { is_favorite: !p.is_favorite }); }}
                  onRead={() => openMyFile(p.id).catch(e => setMsg(msgOf(e)))}
                  onDetails={() => setOpen(p)}
                  onEdit={() => setRenaming(p)}
                  onDelete={() => { void remove(p); }}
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
                  {visible.map(p => (
                    <PaperRow
                      key={p.id}
                      p={p}
                      showWhere={searching}
                      where={searching ? br.where(p.folder_id) || 'Unsorted' : ''}
                      onFav={() => { void patch(p, { is_favorite: !p.is_favorite }); }}
                      onRead={() => openMyFile(p.id).catch(e => setMsg(msgOf(e)))}
                      onDetails={() => setOpen(p)}
                      onEdit={() => setRenaming(p)}
                      onDelete={() => { void remove(p); }}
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
          noun="paper"
          onClose={() => { setDropPrompt(false); setDroppedFile(null); }}
          onChoose={folderId => {
            setDroppedFolderId(folderId);
            setDropPrompt(false);
            setAdding(true);
          }}
        />
      )}

      {adding && (
        <AddPaper
          key={`${droppedFile?.name ?? 'manual'}-${droppedFolderId ?? br.curId ?? 'root'}`}
          groups={fieldGroups}
          br={br}
          initialFile={droppedFile}
          initialFolderId={droppedFolderId !== null ? droppedFolderId : br.curId}
          onClose={() => { setAdding(false); setDroppedFile(null); setDroppedFolderId(null); }}
          onDone={note => { setMsg(note ?? ''); rl(); }}
        />
      )}
      {renaming && (
        <RenameItem
          key={renaming.id}
          id={renaming.id}
          title={renaming.title}
          noun="paper"
          onClose={() => setRenaming(null)}
          onDone={br.refresh}
        />
      )}
      {open && (
        <PaperModal
          key={open.id}
          p={open}
          br={br}
          onClose={() => setOpen(null)}
          onChanged={br.refresh}
        />
      )}
    </div>
  );
}
