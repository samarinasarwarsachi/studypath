// PATH: StudyPath/frontend/src/Folders.tsx  (replace the whole file with this)
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, useLoad } from './api';
import { Err, L, Modal, msgOf } from './shared';
import './folders.css';
import { Dropdown, type DropdownOption } from './Dropdown';

/* Drive-style folders for Books and Research papers. Written once here and used by both pages.
   - Folders are private, can sit inside each other, and hold only books (Books page) or only papers (Research page).
   - Open a folder by clicking it, go back with the path bar at the top.
   - Move things by dragging a book / paper / folder onto a folder or onto a name in the path bar,
     or (touch screens, keyboard) with the "Folder" list in Details and "Location" when editing a folder.
   - Deleting a folder never deletes books or papers: they move up one level. */

export type Kind = 'book' | 'paper';
export type Folder = { id: number; parent_id: number | null; name: string };
type Dragged = { t: 'item' | 'folder'; id: number };
type Held = { id: number; folder_id: number | null; title?: string };

/* ---------- Pure helpers ---------- */

/** Folders from the top level down to the given folder, e.g. [Algorithms, Semester 3]. */
export const pathOf = (map: Map<number, Folder>, id: number | null): Folder[] => {
  const out: Folder[] = [];
  let cur = id === null ? undefined : map.get(id);
  for (let guard = 0; cur && guard < 20; guard++) { out.unshift(cur); cur = cur.parent_id === null ? undefined : map.get(cur.parent_id); }
  return out;
};

/** Every folder inside a folder, at any depth (the folder itself is not included). */
export const descendantIds = (folders: Folder[], id: number): Set<number> => {
  const kids = new Map<number, number[]>();
  folders.forEach(f => { if (f.parent_id !== null) kids.set(f.parent_id, [...(kids.get(f.parent_id) ?? []), f.id]); });
  const out = new Set<number>(), stack = [id];
  while (stack.length) for (const k of kids.get(stack.pop() as number) ?? []) if (!out.has(k)) { out.add(k); stack.push(k); }
  return out;
};

/** All folders in tree order with their depth, for indented lists. */
export const flattenFolders = (folders: Folder[]): { id: number; depth: number; name: string }[] => {
  const kids = new Map<number | null, Folder[]>();
  folders.forEach(f => kids.set(f.parent_id, [...(kids.get(f.parent_id) ?? []), f]));
  const out: { id: number; depth: number; name: string }[] = [], seen = new Set<number>();
  const walk = (parent: number | null, depth: number) => [...(kids.get(parent) ?? [])]
    .sort((a, b) => a.name.localeCompare(b.name))
    .forEach(f => { if (seen.has(f.id)) return; seen.add(f.id); out.push({ id: f.id, depth, name: f.name }); walk(f.id, depth + 1); });
  walk(null, 0);
  return out;
};

/* ---------- Folder look: same coloured cover + initials as a book card ---------- */
const COVERS: [string, string][] = [['#3b8aa5', '#2b5f86'], ['#8e5ea2', '#5b3a78'], ['#d1693b', '#a14a22'], ['#2e9d5b', '#1f6f40'], ['#c2547a', '#8d3355'], ['#4f6bd8', '#33479a']];
const hashOf = (s: string) => { let h = 0; for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0; return h; };
export const coverStyle = (name: string): React.CSSProperties => { const [a, b] = COVERS[hashOf(name) % COVERS.length]; return { background: `linear-gradient(135deg, ${a}, ${b})` }; };
export const initials = (name: string) => name.split(/\s+/).filter(Boolean).slice(0, 2).map(w => Array.from(w)[0]).join('').toUpperCase() || '📁';

/* ---------- Drag and drop ---------- */

const DRAG = 'application/x-studypath-drag';
const DRAGGING_CLASS = 'sp-dragging';
/** What is being dragged right now. Kept here as well as in the browser's dataTransfer, because some browsers hide
 *  custom data during dragover and the card that was dragged is removed from the page as soon as it is dropped. */
let activeDrag: Dragged | null = null;
const endDrag = () => { activeDrag = null; document.body.classList.remove(DRAGGING_CLASS); };
if (typeof window !== 'undefined') {
  window.addEventListener('dragend', endDrag, true);
  window.addEventListener('drop', () => { setTimeout(endDrag, 0); }, true); // after the folder's own drop handler has run
}
const isOurDrag = (e: React.DragEvent) => activeDrag !== null || Array.from(e.dataTransfer.types).includes(DRAG);

export const dragProps = (d: Dragged) => ({
  draggable: true,
  onDragStart: (e: React.DragEvent) => {
    e.dataTransfer.setData(DRAG, JSON.stringify(d));
    e.dataTransfer.effectAllowed = 'move';
    activeDrag = d;
    // While dragging, buttons inside folders must not swallow the drop (the CSS in folders.css does that). Added a moment
    // later, because changing the page inside dragstart can make the browser cancel the drag.
    setTimeout(() => { if (activeDrag) document.body.classList.add(DRAGGING_CLASS); }, 0);
  },
  onDragEnd: endDrag,
});
function useDropTarget(onDrop: (d: Dragged) => void) {
  const [over, setOver] = useState(false);
  const accept = (e: React.DragEvent) => { if (isOurDrag(e)) { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; setOver(true); } };
  return {
    over,
    props: {
      onDragEnter: accept,
      onDragOver: accept,
      onDragLeave: (e: React.DragEvent) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false); },
      onDrop: (e: React.DragEvent) => {
        e.preventDefault(); setOver(false);
        let d: Dragged | null = activeDrag;
        try { const raw = e.dataTransfer.getData(DRAG); if (raw) d = JSON.parse(raw) as Dragged; } catch { /* use activeDrag */ }
        if (d) onDrop(d);
        endDrag();
      },
    },
  };
}

/* ---------- The hook each page uses ---------- */

export function useFolderBrowser(kind: Kind, rootLabel: string, items: Held[], reloadItems: () => void) {
  const [data, reloadFolders, loadError] = useLoad('/folders?kind=' + kind);
  const folders: Folder[] = L(data);
  const map = useMemo(() => new Map(folders.map(f => [f.id, f] as [number, Folder])), [data]);
  const [cur, setCur] = useState<number | null>(null);
  const [dialog, setDialog] = useState<{ folder?: Folder } | null>(null);
  const [msg, setMsg] = useState('');

  const curId = cur !== null && map.has(cur) ? cur : null; // a deleted folder falls back to the top level
  const trail = pathOf(map, curId);
  const inside = useMemo(() => (curId === null ? null : new Set([curId, ...descendantIds(folders, curId)])), [curId, data]);

  // Per folder: books / papers inside it at any depth, and folders directly inside it.
  const counts = useMemo(() => {
    const m = new Map<number, { items: number; folders: number }>();
    const at = (id: number) => { let c = m.get(id); if (!c) { c = { items: 0, folders: 0 }; m.set(id, c); } return c; };
    folders.forEach(f => { if (f.parent_id !== null) at(f.parent_id).folders++; });
    items.forEach(i => { let c = i.folder_id, guard = 0; while (c !== null && c !== undefined && guard++ < 20) { at(c).items++; c = map.get(c)?.parent_id ?? null; } });
    return m;
  }, [data, items]);

  const refresh = () => { reloadItems(); reloadFolders(); };
  const run = async (fn: () => Promise<unknown>) => { try { await fn(); setMsg(''); refresh(); } catch (e) { setMsg(msgOf(e)); } };

  const drop = (target: number | null) => (d: Dragged) => {
    if (d.t === 'item') {
      const it = items.find(i => i.id === d.id);
      if (!it || (it.folder_id ?? null) === target) return;
      return run(() => api('/items/' + d.id, { method: 'PATCH', body: { folder_id: target } }));
    }
    const f = map.get(d.id);
    if (!f || (f.parent_id ?? null) === target) return;
    if (target !== null && (target === d.id || descendantIds(folders, d.id).has(target))) { setMsg('A folder cannot be moved into itself or one of its own subfolders.'); return; }
    return run(() => api('/folders/' + d.id, { method: 'PATCH', body: { parent_id: target } }));
  };

  const removeFolder = (f: Folder) => {
    const up = f.parent_id === null ? rootLabel : map.get(f.parent_id)?.name ?? rootLabel;
    if (!window.confirm(`Delete the folder "${f.name}"?\n\nNothing inside is deleted. Its ${kind === 'book' ? 'books' : 'papers'} and subfolders move up to "${up}".`)) return;
    run(() => api('/folders/' + f.id, { method: 'DELETE' }));
  };

  return {
    kind, rootLabel, folders, map, loaded: data !== null, loadError, reloadFolders, refresh,
    curId, trail, open: (id: number | null) => setCur(id), counts,
    msg, setMsg, dialog, openNew: () => setDialog({}), openEdit: (folder: Folder) => setDialog({ folder }), closeDialog: () => setDialog(null),
    drop, removeFolder,
    /** Books / papers sitting directly in a folder (used by the folder details dialog). */
    itemsIn: (id: number) => items.filter(i => (i.folder_id ?? null) === id),
    /** "Algorithms / Semester 3" for a folder id (empty for the top level). */
    where: (id: number | null) => pathOf(map, id).map(f => f.name).join(' / '),
    /** Is this item in the folder I am looking at, or in any folder below it? (the top level contains everything) */
    within: (folderId: number | null) => inside === null || (folderId !== null && inside.has(folderId)),
    /** Folders to show as tiles: the subfolders of the open folder, or (while searching) folders whose name matches. */
    visibleFolders: (q: string, searching: boolean): Folder[] => {
      const needle = q.trim().toLowerCase();
      const list = searching ? (needle ? folders.filter(f => f.name.toLowerCase().includes(needle)) : []) : folders.filter(f => f.parent_id === curId);
      return [...list].sort((a, b) => a.name.localeCompare(b.name));
    },
  };
}
export type Browser = ReturnType<typeof useFolderBrowser>;

/* ---------- Pieces ---------- */

/** A drop-down of the folders (indented like a tree). Used when moving a book, paper or folder.
 *  It opens under the field, shows every folder, ticks the current one, and can be opened again to change it.
 *  allowRoot=false hides the top-level entry, so an item always has to live inside a real folder. */
export function FolderSelect({ folders, value, onChange, rootLabel, exclude, label, allowRoot = true }:
  { folders: Folder[]; value: number | null; onChange: (id: number | null) => void; rootLabel: string; exclude?: Set<number>; label: string; allowRoot?: boolean }) {
  const options = useMemo<DropdownOption[]>(() => [
    ...(allowRoot ? [{ value: '', label: '📚 ' + rootLabel }] : []),
    ...flattenFolders(folders).filter(r => !exclude?.has(r.id)).map(r => ({ value: String(r.id), label: '📁 ' + r.name, indent: r.depth })),
  ], [folders, exclude, rootLabel, allowRoot]);
  return <Dropdown label={label} value={value === null ? '' : String(value)} options={options} placeholder="Choose a folder…" onChange={v => onChange(v ? Number(v) : null)} />;
}

/** Small "where is it" chip on a card (shown in search results, which look across every folder). */
export const LocationChip = ({ br, id, onOpen }: { br: Browser; id: number | null; onOpen: () => void }) => (
  <button className="fd-where" onClick={onOpen} title="Open this folder">{id === null ? '📚 ' + br.rootLabel : '📁 ' + br.where(id)}</button>
);

function Crumb({ label, current, onOpen, onDrop }: { label: string; current: boolean; onOpen: () => void; onDrop: (d: Dragged) => void }) {
  const dt = useDropTarget(onDrop);
  // The wrapper is the drop target (not the button), because browsers do not always deliver drops to a <button>.
  return (
    <div className={'fd-crumbwrap' + (dt.over ? ' over' : '')} {...dt.props}>
      <button className={'fd-crumb' + (current ? ' cur' : '')} aria-current={current ? 'page' : undefined} onClick={onOpen}>{label}</button>
    </div>
  );
}

/** "My Books › Algorithms › Semester 3". Every name opens that folder and accepts dropped items. */
export function Crumbs({ br }: { br: Browser }) {
  return (
    <nav className="fd-crumbs" aria-label="Folder path">
      <Crumb label={'📚 ' + br.rootLabel} current={br.curId === null} onOpen={() => br.open(null)} onDrop={br.drop(null)} />
      {br.trail.map(f => (
        <React.Fragment key={f.id}>
          <span aria-hidden="true">›</span>
          <Crumb label={f.name} current={f.id === br.curId} onOpen={() => br.open(f.id)} onDrop={br.drop(f.id)} />
        </React.Fragment>
      ))}
    </nav>
  );
}

function FolderTile({ br, f }: { br: Browser; f: Folder }) {
  const dt = useDropTarget(br.drop(f.id));
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menuOpen) return;
    const closeOutside = (event: Event) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) setMenuOpen(false);
    };
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === 'Escape') setMenuOpen(false); };
    document.addEventListener('mousedown', closeOutside);
    document.addEventListener('touchstart', closeOutside);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('mousedown', closeOutside);
      document.removeEventListener('touchstart', closeOutside);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [menuOpen]);

  const c = br.counts.get(f.id) ?? { items: 0, folders: 0 };
  const noun = br.kind === 'book' ? 'book' : 'paper';
  const summary = [
    `${c.items} ${noun}${c.items === 1 ? '' : 's'}`,
    c.folders > 0 ? `${c.folders} folder${c.folders === 1 ? '' : 's'}` : '',
  ].filter(Boolean).join(' · ');

  return (
    <div className={'fd-tile' + (dt.over ? ' over' : '')} {...dragProps({ t: 'folder', id: f.id })} {...dt.props}>
      <button className="fd-cover" style={coverStyle(f.name)} onClick={() => br.open(f.id)} aria-label={`Open folder ${f.name}`}>
        <span className="fd-initials" aria-hidden="true">{initials(f.name)}</span>
        <span className="fd-badge" aria-hidden="true">📁 Folder</span>
      </button>
      <div className="fd-menu" ref={menuRef} onClick={e => { e.preventDefault(); e.stopPropagation(); }}>
        <button type="button" className="fd-menu-trigger" aria-label={`More options for ${f.name}`} aria-haspopup="menu" aria-expanded={menuOpen}
          onClick={() => setMenuOpen(open => !open)}>⋯</button>
        {menuOpen && <div className="fd-menu-pop" role="menu">
          <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); br.openEdit(f); }}>Edit</button>
          <button type="button" role="menuitem" className="danger" onClick={() => { setMenuOpen(false); br.removeFolder(f); }}>Delete</button>
        </div>}
      </div>
      <div className="fd-body">
        <b className="fd-name" title={f.name}>{f.name}</b>
        <span className="fd-count">{summary}</span>
        <button className="pill sm" onClick={() => br.open(f.id)} aria-label={`Open folder ${f.name}`}>📂 Open folder</button>
        <button className="pill alt sm" onClick={() => br.openEdit(f)}>Details</button>
      </div>
    </div>
  );
}

/** Round "‹" button at the top of the page, like the Notes folder page.
 *  Inside a folder it goes up one level; at the top level it goes back to the previous page. */
export function BackButton({ br }: { br: Browser }) {
  const nav = useNavigate();
  const parent = br.trail.length > 1 ? br.trail[br.trail.length - 2].id : null;
  const inFolder = br.curId !== null;
  const label = inFolder ? 'Back to the folder above' : 'Go back';
  return <button type="button" className="ci fd-backbtn" aria-label={label} title={label} onClick={() => (inFolder ? br.open(parent) : nav(-1))}>‹</button>;
}

/** Header card shown inside a folder (same idea as the Notes collection page). */
export function FolderHero({ br }: { br: Browser }) {
  const f = br.curId === null ? undefined : br.map.get(br.curId);
  if (!f) return null;
  const c = br.counts.get(f.id) ?? { items: 0, folders: 0 };
  const noun = br.kind === 'book' ? 'book' : 'paper';
  return (
    <div className="page-hero fd-hero">
      <div className="page-hero__info">
        <h1><span>📁</span> {f.name}</h1>
        <p>{c.items} {noun}{c.items === 1 ? '' : 's'} in this folder{c.folders > 0 ? ` · ${c.folders} subfolder${c.folders === 1 ? '' : 's'}` : ''}</p>
      </div>
      <button type="button" className="pill sm alt" onClick={() => br.openEdit(f)}><span>✏️</span> Edit folder</button>
    </div>
  );
}

/** New folder / edit folder dialog.
 *  New folder: just a name. It is created inside the folder you are looking at (or at the top level).
 *  Edit folder: rename, move, and see which books / papers are inside. */
function FolderDialog({ br }: { br: Browser }) {
  const f = br.dialog?.folder;
  const [name, setName] = useState(f?.name ?? ''), [parent, setParent] = useState<number | null>(f ? f.parent_id : br.curId);
  const [err, setErr] = useState(''), [busy, setBusy] = useState(false);
  const exclude = useMemo(() => (f ? new Set([f.id, ...descendantIds(br.folders, f.id)]) : undefined), []);
  const noun = br.kind === 'book' ? 'book' : 'paper';
  const inside = f ? br.itemsIn(f.id) : [];
  const subfolders = f ? (br.counts.get(f.id)?.folders ?? 0) : 0;

  const save = async () => {
    const clean = name.trim().replace(/\s+/g, ' ');
    if (!clean) return setErr('Folder name is required');
    setBusy(true); setErr('');
    try {
      if (f) await api('/folders/' + f.id, { method: 'PATCH', body: { name: clean, parent_id: parent } });
      else await api('/folders', { method: 'POST', body: { kind: br.kind, name: clean, parent_id: parent } });
      br.refresh();
      br.closeDialog();
    } catch (e) { setErr(msgOf(e)); }
    setBusy(false);
  };

  return (
    <Modal onClose={br.closeDialog} label={f ? 'Edit folder' : 'New folder'}>
      <h3>{f ? 'Edit folder' : 'New folder'}</h3>
      <label className="fd-lbl">Name</label>
      <input autoFocus value={name} maxLength={80} placeholder={br.kind === 'book' ? 'e.g. Algorithms, Semester 3' : 'e.g. Transformers, Thesis reading'} aria-label="Folder name"
        onChange={e => setName(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') save(); }} />
      {f && (
        <>
          <label className="fd-lbl">Location</label>
          <FolderSelect folders={br.folders} value={parent} onChange={setParent} rootLabel="Top level" exclude={exclude} label="Move folder to" />
          <label className="fd-lbl">Inside this folder</label>
          <div className="fd-contents">
            <b>{inside.length} {noun}{inside.length === 1 ? '' : 's'}{subfolders > 0 ? ` · ${subfolders} subfolder${subfolders === 1 ? '' : 's'}` : ''}</b>
            {inside.length > 0
              ? <ol className="fd-list">{inside.map(i => <li key={i.id} title={i.title}>{i.title || 'Untitled'}</li>)}</ol>
              : <small>Nothing in this folder yet.</small>}
          </div>
        </>
      )}
      <Err e={err} />
      <button className="pill" style={{ width: '100%' }} disabled={busy} onClick={save}>{busy ? 'Saving…' : f ? 'Save folder' : 'Create folder'}</button>
    </Modal>
  );
}

/** The folder tiles, the message line for folder actions, and the dialog. Put it under <Crumbs />. */
export function FolderTiles({ br, list }: { br: Browser; list: Folder[] }) {
  return (
    <>
      <Err e={br.msg} />
      {list.length > 0 && <div className="fd-grid">{list.map(f => <FolderTile key={f.id} br={br} f={f} />)}</div>}
      {br.dialog && <FolderDialog key={br.dialog.folder?.id ?? 'new'} br={br} />}
    </>
  );
}