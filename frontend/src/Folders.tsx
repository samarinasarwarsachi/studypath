// PATH: StudyPath/frontend/src/Folders.tsx
import React, { useMemo, useState } from 'react';
import { Dots } from './Dots';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { api, useLoad } from './api';
import { Err, L, Modal, msgOf } from './shared';
import './folders.css';
import { ActionMenu, Dropdown, type DropdownOption } from './Dropdown';

/* Drive-style folders for Books and Research papers. Written once here and used by both pages.
   - Supports both Grid view (spacious 260px+ horizontal tiles) and List view (aligned rows).
   - Overflow menu uses ActionMenu (portal to <body>), so it never overlaps behind sibling cards.
   - Delete confirmation opens in a clean Modal dialog.
   - Drag a book / paper / folder onto a folder or breadcrumb to move it. */

export type Kind = 'book' | 'paper';
export type Folder = { id: number; parent_id: number | null; name: string };
export type FolderView = 'grid' | 'list';
type Dragged = { t: 'item' | 'folder'; id: number };
type Held = { id: number; folder_id: number | null; title?: string };

/* ---------- Pure helpers ---------- */

export const pathOf = (map: Map<number, Folder>, id: number | null): Folder[] => {
  const out: Folder[] = [];
  let cur = id === null ? undefined : map.get(id);
  for (let guard = 0; cur && guard < 20; guard++) {
    out.unshift(cur);
    cur = cur.parent_id === null ? undefined : map.get(cur.parent_id);
  }
  return out;
};

export const descendantIds = (folders: Folder[], id: number): Set<number> => {
  const kids = new Map<number, number[]>();
  folders.forEach(f => {
    if (f.parent_id !== null) kids.set(f.parent_id, [...(kids.get(f.parent_id) ?? []), f.id]);
  });
  const out = new Set<number>();
  const stack = [id];
  while (stack.length) {
    for (const k of kids.get(stack.pop() as number) ?? []) {
      if (!out.has(k)) {
        out.add(k);
        stack.push(k);
      }
    }
  }
  return out;
};

export const flattenFolders = (folders: Folder[]): { id: number; depth: number; name: string }[] => {
  const kids = new Map<number | null, Folder[]>();
  folders.forEach(f => kids.set(f.parent_id, [...(kids.get(f.parent_id) ?? []), f]));
  const out: { id: number; depth: number; name: string }[] = [];
  const seen = new Set<number>();
  const walk = (parent: number | null, depth: number) => [...(kids.get(parent) ?? [])]
    .sort((a, b) => a.name.localeCompare(b.name))
    .forEach(f => {
      if (seen.has(f.id)) return;
      seen.add(f.id);
      out.push({ id: f.id, depth, name: f.name });
      walk(f.id, depth + 1);
    });
  walk(null, 0);
  return out;
};

/* ---------- Subtle folder accent tints ---------- */
const ACCENTS = ['#2f86a3', '#7a5aa6', '#c26a3d', '#2b8f59', '#b55078', '#4a67cf'];
const COVERS: [string, string][] = [
  ['#3b8aa5', '#2b5f86'],
  ['#8e5ea2', '#5b3a78'],
  ['#d1693b', '#a14a22'],
  ['#2e9d5b', '#1f6f40'],
  ['#c2547a', '#8d3355'],
  ['#4f6bd8', '#33479a'],
];
const hashOf = (s: string) => {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return h;
};
export const folderAccent = (name: string) => ACCENTS[hashOf(name) % ACCENTS.length];
export const coverStyle = (name: string): React.CSSProperties => {
  const [a, b] = COVERS[hashOf(name) % COVERS.length];
  return { background: `linear-gradient(135deg, ${a}, ${b})` };
};
export const initials = (name: string) =>
  name.split(/\s+/).filter(Boolean).slice(0, 2).map(w => Array.from(w)[0]).join('').toUpperCase() || 'F';

export const FolderGlyph = ({ size = 20 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
    <path d="M3 6.75A2.75 2.75 0 0 1 5.75 4h3.9c.73 0 1.43.29 1.94.8l1.16 1.15c.14.14.33.22.53.22h4.97A2.75 2.75 0 0 1 21 8.92v8.33A2.75 2.75 0 0 1 18.25 20H5.75A2.75 2.75 0 0 1 3 17.25V6.75Z" />
  </svg>
);

/* ---------- Drag and drop ---------- */

const DRAG = 'application/x-studypath-drag';
const DRAGGING_CLASS = 'sp-dragging';
let activeDrag: Dragged | null = null;
const endDrag = () => { activeDrag = null; document.body.classList.remove(DRAGGING_CLASS); };
if (typeof window !== 'undefined') {
  window.addEventListener('dragend', endDrag, true);
  window.addEventListener('drop', () => { setTimeout(endDrag, 0); }, true);
}
const isOurDrag = (e: React.DragEvent) => activeDrag !== null || Array.from(e.dataTransfer.types).includes(DRAG);

export const dragProps = (d: Dragged) => ({
  draggable: true,
  onDragStart: (e: React.DragEvent) => {
    e.dataTransfer.setData(DRAG, JSON.stringify(d));
    e.dataTransfer.effectAllowed = 'move';
    activeDrag = d;
    setTimeout(() => { if (activeDrag) document.body.classList.add(DRAGGING_CLASS); }, 0);
  },
  onDragEnd: endDrag,
});

function useDropTarget(onDrop: (d: Dragged) => void) {
  const [over, setOver] = useState(false);
  const accept = (e: React.DragEvent) => {
    if (isOurDrag(e)) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      setOver(true);
    }
  };
  return {
    over,
    props: {
      onDragEnter: accept,
      onDragOver: accept,
      onDragLeave: (e: React.DragEvent) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
      },
      onDrop: (e: React.DragEvent) => {
        e.preventDefault();
        setOver(false);
        let d: Dragged | null = activeDrag;
        try {
          const raw = e.dataTransfer.getData(DRAG);
          if (raw) d = JSON.parse(raw) as Dragged;
        } catch { /* use activeDrag */ }
        if (d) onDrop(d);
        endDrag();
      },
    },
  };
}

/* ---------- The hook each page uses ---------- */

export function useFolderBrowser(kind: Kind, rootLabel: string, items: Held[], reloadItems: () => void) {
  const [data, reloadFolders, loadError] = useLoad('/folders?kind=' + kind);
  const [searchParams, setSearchParams] = useSearchParams();
  const folders: Folder[] = L(data);
  const map = useMemo(() => new Map(folders.map(f => [f.id, f] as [number, Folder])), [data]);
  const rawFolder = searchParams.get('folder');
  const parsedFolder = rawFolder !== null && /^\d+$/.test(rawFolder) ? Number(rawFolder) : null;
  const cur = parsedFolder !== null && Number.isSafeInteger(parsedFolder) ? parsedFolder : null;
  const [dialog, setDialog] = useState<{ folder?: Folder } | null>(null);
  const [msg, setMsg] = useState('');

  const curId = cur !== null && map.has(cur) ? cur : null;
  const trail = pathOf(map, curId);
  const inside = useMemo(() => (curId === null ? null : new Set([curId, ...descendantIds(folders, curId)])), [curId, data]);

  const open = (id: number | null) => {
    setSearchParams(prev => {
      const next = new URLSearchParams(prev);
      next.delete('unsorted');
      if (id === null) next.delete('folder');
      else next.set('folder', String(id));
      return next;
    });
  };

  const counts = useMemo(() => {
    const m = new Map<number, { items: number; folders: number }>();
    const at = (id: number) => {
      let c = m.get(id);
      if (!c) { c = { items: 0, folders: 0 }; m.set(id, c); }
      return c;
    };
    folders.forEach(f => { if (f.parent_id !== null) at(f.parent_id).folders++; });
    items.forEach(i => {
      let c = i.folder_id;
      let guard = 0;
      while (c !== null && c !== undefined && guard++ < 20) {
        at(c).items++;
        c = map.get(c)?.parent_id ?? null;
      }
    });
    return m;
  }, [data, items]);

  const refresh = () => { reloadItems(); reloadFolders(); };
  const run = async (fn: () => Promise<unknown>) => {
    try { await fn(); setMsg(''); refresh(); } catch (e) { setMsg(msgOf(e)); }
  };

  const drop = (target: number | null) => (d: Dragged) => {
    if (d.t === 'item') {
      const it = items.find(i => i.id === d.id);
      if (!it || (it.folder_id ?? null) === target) return;
      return run(() => api('/items/' + d.id, { method: 'PATCH', body: { folder_id: target } }));
    }
    const f = map.get(d.id);
    if (!f || (f.parent_id ?? null) === target) return;
    if (target !== null && (target === d.id || descendantIds(folders, d.id).has(target))) {
      setMsg('A folder cannot be moved into itself or one of its own subfolders.');
      return;
    }
    return run(() => api('/folders/' + d.id, { method: 'PATCH', body: { parent_id: target } }));
  };

  const removeFolder = (f: Folder) => {
    run(() => api('/folders/' + f.id, { method: 'DELETE' }));
  };

  return {
    kind, rootLabel, folders, map, loaded: data !== null, loadError, reloadFolders, refresh,
    curId, trail, open, counts,
    msg, setMsg, dialog,
    openNew: () => setDialog({}),
    openEdit: (folder: Folder) => setDialog({ folder }),
    closeDialog: () => setDialog(null),
    drop, removeFolder,
    itemsIn: (id: number) => items.filter(i => (i.folder_id ?? null) === id),
    where: (id: number | null) => pathOf(map, id).map(f => f.name).join(' / '),
    within: (folderId: number | null) => inside === null || (folderId !== null && inside.has(folderId)),
    visibleFolders: (q: string, searching: boolean): Folder[] => {
      const needle = q.trim().toLowerCase();
      const list = searching
        ? (needle ? folders.filter(f => f.name.toLowerCase().includes(needle)) : [])
        : folders.filter(f => f.parent_id === curId);
      return [...list].sort((a, b) => a.name.localeCompare(b.name));
    },
  };
}
export type Browser = ReturnType<typeof useFolderBrowser>;

export function ExternalDropDestination({ br, fileName, noun, initialFolderId, onChoose, onClose }: {
  br: Browser;
  fileName: string;
  noun: 'book' | 'paper';
  initialFolderId?: number | null;
  onChoose: (folderId: number) => void;
  onClose: () => void;
}) {
  const [mode, setMode] = useState<'existing' | 'new'>(br.folders.length ? 'existing' : 'new');
  const [folderId, setFolderId] = useState<string>(
    initialFolderId != null && br.folders.some(folder => folder.id === initialFolderId)
      ? String(initialFolderId)
      : br.folders[0] ? String(br.folders[0].id) : '',
  );
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [consent, setConsent] = useState(false);

  const choose = async () => {
    setError('');
    if (!consent) return setError('Confirm that you have the right to share the dropped file.');
    if (mode === 'existing') {
      const id = Number(folderId);
      if (!Number.isFinite(id)) return setError('Choose an existing folder.');
      onChoose(id);
      return;
    }
    const clean = name.trim().replace(/\s+/g, ' ');
    if (!clean) return setError('Folder name is required.');
    setBusy(true);
    try {
      const folder = await api<{ id: number }>('/folders', {
        method: 'POST',
        body: { kind: br.kind, name: clean, parent_id: null },
      });
      br.reloadFolders();
      onChoose(folder.id);
    } catch (e) {
      setError(msgOf(e));
      setBusy(false);
    }
  };

  return (
    <Modal onClose={onClose} label={`Choose where to add ${fileName}`}>
      <h3>Add dropped {noun}</h3>
      <p className="c fd-drop-file">{fileName}</p>
      {br.folders.length > 0 && (
        <label className="fd-drop-option">
          <input type="radio" name="dropDestination" checked={mode === 'existing'} onChange={() => setMode('existing')} />
          <span>
            <b>Use an existing folder</b>
            <select className="fd-sel" value={folderId} onChange={e => setFolderId(e.target.value)} disabled={mode !== 'existing'}>
              {br.folders.map(folder => <option key={folder.id} value={folder.id}>{folder.name}</option>)}
            </select>
          </span>
        </label>
      )}
      <label className="fd-drop-option">
        <input type="radio" name="dropDestination" checked={mode === 'new'} onChange={() => setMode('new')} />
        <span>
          <b>Create a new folder</b>
          <input
            className="fd-drop-name"
            value={name}
            onChange={e => setName(e.target.value)}
            placeholder="Folder name"
            disabled={mode !== 'new'}
          />
        </span>
      </label>
      <label className="fd-drop-consent">
        <input type="checkbox" checked={consent} onChange={e => setConsent(e.target.checked)} />
        <span>I have the right to share this file. It is not pirated or copyrighted material I may not distribute.</span>
      </label>
      <Err e={error} />
      <div className="fd-confirm-acts">
        <button type="button" className="pill alt" onClick={onClose} disabled={busy}>Cancel</button>
        <button type="button" className="pill" onClick={() => void choose()} disabled={busy}>
          {busy ? <span>Creating<Dots /></span> : 'Continue'}
        </button>
      </div>
    </Modal>
  );
}

/* ---------- Pieces ---------- */

export function FolderSelect({ folders, value, onChange, rootLabel, exclude, label, allowRoot = true }: {
  folders: Folder[]; value: number | null; onChange: (id: number | null) => void;
  rootLabel: string; exclude?: Set<number>; label: string; allowRoot?: boolean;
}) {
  const options = useMemo<DropdownOption[]>(() => [
    ...(allowRoot ? [{ value: '', label: rootLabel }] : []),
    ...flattenFolders(folders).filter(r => !exclude?.has(r.id)).map(r => ({ value: String(r.id), label: r.name, indent: r.depth })),
  ], [folders, exclude, rootLabel, allowRoot]);
  return (
    <Dropdown
      label={label}
      value={value === null ? '' : String(value)}
      options={options}
      placeholder="Choose a folder…"
      onChange={v => onChange(v ? Number(v) : null)}
    />
  );
}

export const LocationChip = ({ br, id, onOpen }: { br: Browser; id: number | null; onOpen: () => void }) => (
  <button className="fd-where" onClick={onOpen} title="Open this folder">
    {id === null ? br.rootLabel : br.where(id)}
  </button>
);

function Crumb({ label, current, onOpen, onDrop }: {
  label: string; current: boolean; onOpen: () => void; onDrop: (d: Dragged) => void;
}) {
  const dt = useDropTarget(onDrop);
  return (
    <div className={'fd-crumbwrap' + (dt.over ? ' over' : '')} {...dt.props}>
      <button
        type="button"
        className={'fd-crumb' + (current ? ' cur' : '')}
        aria-current={current ? 'page' : undefined}
        onClick={onOpen}
      >
        {label}
      </button>
    </div>
  );
}

export function Crumbs({ br }: { br: Browser }) {
  return (
    <nav className="fd-crumbs" aria-label="Folder path">
      <Crumb label={br.rootLabel} current={br.curId === null} onOpen={() => br.open(null)} onDrop={br.drop(null)} />
      {br.trail.map(f => (
        <React.Fragment key={f.id}>
          <span aria-hidden="true">›</span>
          <Crumb label={f.name} current={f.id === br.curId} onOpen={() => br.open(f.id)} onDrop={br.drop(f.id)} />
        </React.Fragment>
      ))}
    </nav>
  );
}

function summaryFor(br: Browser, f: Folder) {
  const c = br.counts.get(f.id) ?? { items: 0, folders: 0 };
  const noun = br.kind === 'book' ? 'book' : 'paper';
  return [
    `${c.items} ${noun}${c.items === 1 ? '' : 's'}`,
    c.folders > 0 ? `${c.folders} subfolder${c.folders === 1 ? '' : 's'}` : '',
  ].filter(Boolean).join(' · ');
}

/* ---------- Grid tile ---------- */
function FolderTile({ br, f, onAskDelete }: { br: Browser; f: Folder; onAskDelete: (f: Folder) => void }) {
  const dt = useDropTarget(br.drop(f.id));
  const accent = folderAccent(f.name);
  const summary = summaryFor(br, f);

  return (
    <div
      className={'fd-tile' + (dt.over ? ' over' : '')}
      {...dragProps({ t: 'folder', id: f.id })}
      {...dt.props}
    >
      <button
        type="button"
        className="fd-tile__open"
        onClick={() => br.open(f.id)}
        aria-label={`Open folder ${f.name}`}
      >
        <span
          className="fd-icon"
          style={{ color: accent, background: `color-mix(in srgb, ${accent} 15%, transparent)` }}
          aria-hidden="true"
        >
          <FolderGlyph size={20} />
        </span>
        <span className="fd-meta">
          <b className="fd-name" title={f.name}>{f.name}</b>
          <span className="fd-count">{summary}</span>
        </span>
      </button>

      {/* Portal menu (ActionMenu) so it NEVER renders behind neighbouring folder cards */}
      <div className="fd-menu" onClick={e => e.stopPropagation()}>
        <ActionMenu
          name={f.name}
          actions={[
            { label: 'Edit / Details', onClick: () => br.openEdit(f) },
            { label: 'Delete', onClick: () => onAskDelete(f), danger: true },
          ]}
        />
      </div>
    </div>
  );
}

/* ---------- List row ---------- */
function FolderRow({ br, f, onAskDelete }: { br: Browser; f: Folder; onAskDelete: (f: Folder) => void }) {
  const dt = useDropTarget(br.drop(f.id));
  const accent = folderAccent(f.name);
  const summary = summaryFor(br, f);

  return (
    <tr
      className={'fd-tr' + (dt.over ? ' over' : '')}
      {...dragProps({ t: 'folder', id: f.id })}
      {...dt.props}
    >
      <td className="fd-td-name">
        <button type="button" className="fd-row-open" onClick={() => br.open(f.id)}>
          <span
            className="fd-icon fd-icon--sm"
            style={{ color: accent, background: `color-mix(in srgb, ${accent} 15%, transparent)` }}
            aria-hidden="true"
          >
            <FolderGlyph size={17} />
          </span>
          <b className="fd-row-title" title={f.name}>{f.name}</b>
        </button>
      </td>
      <td className="fd-td-count">{summary}</td>
      <td className="fd-td-acts" onClick={e => e.stopPropagation()}>
        <div className="fd-row-acts">
          <ActionMenu
            name={f.name}
            actions={[
              { label: 'Edit / Details', onClick: () => br.openEdit(f) },
              { label: 'Delete', onClick: () => onAskDelete(f), danger: true },
            ]}
          />
        </div>
      </td>
    </tr>
  );
}

export function BackButton({ br }: { br: Browser }) {
  const nav = useNavigate();
  const parent = br.trail.length > 1 ? br.trail[br.trail.length - 2].id : null;
  const inFolder = br.curId !== null;
  const label = inFolder ? 'Back to the folder above' : 'Go back';
  return (
    <button
      type="button"
      className="ci fd-backbtn"
      aria-label={label}
      title={label}
      onClick={() => (inFolder ? br.open(parent) : nav(-1))}
    >
      ‹
    </button>
  );
}

/** Clean header card shown inside a folder, with optional right-side action buttons. */
// plain: no Back / Edit buttons inside the banner (used by the Books page, like Notes)
export function FolderHero({
  br,
  actions,
  plain,
  hideBack = false,
  hideEdit = false,
}: {
  br: Browser;
  actions?: React.ReactNode;
  plain?: boolean;
  hideBack?: boolean;
  hideEdit?: boolean;
}) {
  const f = br.curId === null ? undefined : br.map.get(br.curId);
  if (!f) return null;
  const c = br.counts.get(f.id) ?? { items: 0, folders: 0 };
  const noun = br.kind === 'book' ? 'book' : 'paper';
  const accent = folderAccent(f.name);
  const parentId = br.trail.length > 1 ? br.trail[br.trail.length - 2].id : null;
  const backLabel = parentId === null ? `Back to ${br.rootLabel}` : 'Back to parent folder';
  return (
    <div className="page-hero fd-hero">
      <div className="fd-hero__lead">
        {!plain && !hideBack && (
          <button
            type="button"
            className="fd-hero__back"
            aria-label={backLabel}
            title={backLabel}
            onClick={() => br.open(parentId)}
          >
            ← Back
          </button>
        )}
        <span
          className="fd-icon fd-icon--lg"
          style={{ color: accent, background: `color-mix(in srgb, ${accent} 16%, transparent)` }}
          aria-hidden="true"
        >
          <FolderGlyph size={24} />
        </span>
        <div className="page-hero__info">
          <h1>{f.name}</h1>
          <p>
            {c.items} {noun}{c.items === 1 ? '' : 's'}
            {c.folders > 0 ? ` · ${c.folders} subfolder${c.folders === 1 ? '' : 's'}` : ''}
          </p>
        </div>
      </div>
      <div className="fd-hero__acts">
        {actions}
        {!plain && !hideEdit && <button type="button" className="pill sm alt" onClick={() => br.openEdit(f)}>Edit folder</button>}
      </div>
    </div>
  );
}

function FolderDialog({ br }: { br: Browser }) {
  const f = br.dialog?.folder;
  const [name, setName] = useState(f?.name ?? '');
  const [parent] = useState<number | null>(f ? f.parent_id : br.curId);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const noun = br.kind === 'book' ? 'book' : 'paper';
  const inside = f ? br.itemsIn(f.id) : [];
  const subfolders = f ? (br.counts.get(f.id)?.folders ?? 0) : 0;
  const directSubfolders = f
    ? br.folders.filter(folder => folder.parent_id === f.id).sort((a, b) => a.name.localeCompare(b.name))
    : [];

  const save = async () => {
    const clean = name.trim().replace(/\s+/g, ' ');
    if (!clean) return setErr('Folder name is required');
    setBusy(true);
    setErr('');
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
      <input
        autoFocus
        value={name}
        maxLength={80}
        placeholder={br.kind === 'book' ? 'e.g. Algorithms, Semester 3' : 'e.g. Transformers, Thesis reading'}
        aria-label="Folder name"
        onChange={e => setName(e.target.value)}
        onKeyDown={e => { if (e.key === 'Enter') void save(); }}
      />
      {f && (
        <>
          <label className="fd-lbl">Inside this folder</label>
          <div className="fd-contents">
            <b>
              {inside.length} {noun}{inside.length === 1 ? '' : 's'}
              {subfolders > 0 ? ` · ${subfolders} subfolder${subfolders === 1 ? '' : 's'}` : ''}
            </b>
            {inside.length > 0 || directSubfolders.length > 0
              ? (
                <ol className="fd-list">
                  {inside.map(i => <li key={`item-${i.id}`} title={i.title}>{i.title || 'Untitled'}</li>)}
                  {directSubfolders.map(folder => (
                    <li key={`folder-${folder.id}`} className="fd-list__subfolder" title={folder.name}>
                      <span>Subfolder:</span> {folder.name}
                      <small>
                        {(br.counts.get(folder.id)?.items ?? 0)} {noun}{(br.counts.get(folder.id)?.items ?? 0) === 1 ? '' : 's'}
                        {(br.counts.get(folder.id)?.folders ?? 0) > 0
                          ? ` · ${(br.counts.get(folder.id)?.folders ?? 0)} subfolder${(br.counts.get(folder.id)?.folders ?? 0) === 1 ? '' : 's'}`
                          : ''}
                      </small>
                    </li>
                  ))}
                </ol>
              )
              : <small>Nothing in this folder yet.</small>}
          </div>
        </>
      )}
      <Err e={err} />
      <button className="pill" style={{ width: '100%' }} disabled={busy} onClick={save}>
        {busy ? <span>Saving<Dots /></span> : f ? 'Save folder' : 'Create folder'}
      </button>
    </Modal>
  );
}

/** "Folders" section rendered above files; supports both Grid tiles and List table rows. */
export function FolderTiles({ br, list, extra, extraRow, view = 'grid', sectionLabel = 'Folders' }: {
  br: Browser;
  list: Folder[];
  extra?: React.ReactNode;
  extraRow?: React.ReactNode;
  view?: FolderView;
  sectionLabel?: string;
}) {
  const [confirming, setConfirming] = useState<Folder | null>(null);
  const hasContent = list.length > 0 || (view === 'list' ? !!extraRow : !!extra);
  const totalCount = list.length + ((view === 'list' ? extraRow : extra) ? 1 : 0);

  return (
    <>
      <Err e={br.msg} />
      {hasContent && (
        <section className="fd-section" aria-label={sectionLabel}>
          <div className="fd-section__head">
            <h2 className="fd-section__title">{sectionLabel}</h2>
            <span className="fd-section__count">{totalCount} folder{totalCount === 1 ? '' : 's'}</span>
          </div>

          {view === 'list' ? (
            <div className="fd-table-wrap">
              <table className="fd-table">
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Contents</th>
                    <th className="fd-th-acts">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {list.map(f => <FolderRow key={f.id} br={br} f={f} onAskDelete={setConfirming} />)}
                  {extraRow}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="fd-grid">
              {list.map(f => <FolderTile key={f.id} br={br} f={f} onAskDelete={setConfirming} />)}
              {extra}
            </div>
          )}
        </section>
      )}

      {br.dialog && <FolderDialog key={br.dialog.folder?.id ?? 'new'} br={br} />}

      {confirming && (
        <Modal onClose={() => setConfirming(null)} label={`Delete folder ${confirming.name}`}>
          <h3>Delete “{confirming.name}”?</h3>
          <p className="c fd-confirm-copy">
            Your {br.kind === 'book' ? 'books' : 'papers'} and subfolders inside it stay safe and move up one level.
          </p>
          <div className="fd-confirm-acts">
            <button type="button" className="pill alt" onClick={() => setConfirming(null)}>Cancel</button>
            <button
              type="button"
              className="pill fd-danger-btn"
              onClick={() => {
                const target = confirming;
                setConfirming(null);
                br.removeFolder(target);
              }}
            >
              Delete folder
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}