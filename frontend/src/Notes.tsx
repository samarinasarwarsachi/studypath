import { pdfToNote } from './pdfToNote';
import { openNotePdf } from './notePdf';
// PATH: StudyPath/frontend/src/Notes.tsx
import React, { useMemo, useState } from 'react';
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { api, useLoad, validateMultipartFile } from './api';
import { ActionMenu, Dropdown, type DropdownOption } from './Dropdown';
import {
  FolderGlyph,
  descendantIds,
  flattenFolders,
  folderAccent,
  pathOf,
  type Folder,
  type FolderView,
} from './Folders';
import { Icon } from './icons';
import { MultipartUploadStatus, useMultipartUpload } from './MultipartUploadControl';
import {
  Err,
  L,
  LoadError,
  Modal,
  Okay,
  msgOf,
  openNoteFile,
  prefetchNoteFile,
} from './shared';
import './resources.css';
import './folders.css';
import './books.css';
import './notes.css';

type NoteFolder = Folder & {
  title?: string;
  notes?: number;
  created_at?: string;
};

type NoteItem = {
  id: number;
  collection_id: number;
  collection: string;
  title: string;
  lecture_no: number | null;
  paper: 'plain' | 'grid' | 'graph' | string;
  color: string;
  preview?: string;
  thumb?: string | null;
  has_file: boolean;
  file_id: number | null;
  file_status: 'ready' | 'quarantined' | null;
  file_mime: string | null;
  file_name: string | null;
  is_favorite: boolean;
  created_at: string;
  updated_at: string;
};

type Filter = 'all' | 'fav';
type Sort = 'added' | 'title';
type Dragged = { t: 'note' | 'folder'; id: number };

const VIEW_KEY = 'studypath:notes-view';
const SORT_OPTIONS: DropdownOption[] = [
  { value: 'added', label: 'Recently added' },
  { value: 'title', label: 'Title A–Z' },
];

const readSavedView = (): FolderView => {
  try {
    return localStorage.getItem(VIEW_KEY) === 'list' ? 'list' : 'grid';
  } catch {
    return 'grid';
  }
};

const shortDate = (iso?: string) => {
  if (!iso) return '—';
  const d = new Date(iso);
  return isNaN(d.getTime())
    ? '—'
    : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
};

const paperTintHex = (c?: string) =>
  c === 'peach' ? '#fdd8a8' : c === 'blue' ? '#8fd3f6' : c === 'white' ? '#ffffff' : c || '#ffffff';

const paperLabel = (p?: string) =>
  p === 'grid' ? 'Grid' : p === 'graph' ? 'Graph' : 'Plain';

function paperStyle(p: string, c: string): React.CSSProperties {
  const bg = paperTintHex(c);
  const img =
    p === 'grid'
      ? 'linear-gradient(#bfe0e0 1px,transparent 1px),linear-gradient(90deg,#bfe0e0 1px,transparent 1px)'
      : p === 'graph'
        ? 'linear-gradient(#e6b8c0 1px,transparent 1px),linear-gradient(90deg,#e6b8c0 1px,transparent 1px)'
        : 'none';
  return {
    backgroundColor: bg,
    backgroundImage: img,
    backgroundSize: p === 'grid' ? '16px 16px' : '6px 6px',
  };
}

const isPdfFile = (file: File) => {
  const nameOk = /\.pdf$/i.test(file.name);
  const mimeOk = !file.type || file.type === 'application/pdf' || file.type === 'application/octet-stream';
  return nameOk && mimeOk;
};

/* ---------- Glyphs ---------- */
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

/* ---------- Scoped drag-and-drop for Notes folders & items ---------- */
const NOTES_DRAG = 'application/x-studypath-notes-drag';
const DRAGGING_CLASS = 'sp-dragging';
let activeDrag: Dragged | null = null;
const endDrag = () => {
  activeDrag = null;
  document.body.classList.remove(DRAGGING_CLASS);
};
if (typeof window !== 'undefined') {
  window.addEventListener('dragend', endDrag, true);
  window.addEventListener('drop', () => {
    setTimeout(endDrag, 0);
  }, true);
}

const isNoteDrag = (e: React.DragEvent) =>
  activeDrag !== null || Array.from(e.dataTransfer.types).includes(NOTES_DRAG);

const noteDragProps = (d: Dragged) => ({
  draggable: true,
  onDragStart: (e: React.DragEvent) => {
    e.dataTransfer.setData(NOTES_DRAG, JSON.stringify(d));
    e.dataTransfer.effectAllowed = 'move';
    activeDrag = d;
    setTimeout(() => {
      if (activeDrag) document.body.classList.add(DRAGGING_CLASS);
    }, 0);
  },
  onDragEnd: endDrag,
});

function useNoteDropTarget(onDrop: (d: Dragged) => void) {
  const [over, setOver] = useState(false);
  const accept = (e: React.DragEvent) => {
    if (isNoteDrag(e)) {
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
          const raw = e.dataTransfer.getData(NOTES_DRAG);
          if (raw) d = JSON.parse(raw) as Dragged;
        } catch {
          /* fallback to activeDrag */
        }
        if (d) onDrop(d);
        endDrag();
      },
    },
  };
}

/* ---------- Folder Dialog (Create / Create Subfolder / Edit) ---------- */
function NoteFolderDialog({
  folder,
  parentId,
  parentName,
  folders,
  notes,
  onClose,
  onDone,
}: {
  folder?: NoteFolder;
  parentId: number | null;
  parentName?: string;
  folders: NoteFolder[];
  notes: NoteItem[];
  onClose: () => void;
  onDone: () => void;
}) {
  const [name, setName] = useState(folder?.name ?? '');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  const insideNotes = folder ? notes.filter(n => n.collection_id === folder.id) : [];
  const subfoldersCount = folder ? folders.filter(f => f.parent_id === folder.id).length : 0;

  const heading = folder
    ? 'Edit Folder'
    : parentId !== null
      ? 'Create Subfolder'
      : 'Create A New Folder';

  const save = async () => {
    const clean = name.trim().replace(/\s+/g, ' ');
    if (!clean) return setErr('Folder name is required.');
    setBusy(true);
    setErr('');
    try {
      if (folder) {
        await api('/notes/collections/id/' + folder.id, {
          method: 'PATCH',
          body: { name: clean },
        });
      } else {
        await api('/notes/collections', {
          method: 'POST',
          body: { name: clean, parent_id: parentId },
        });
      }
      onDone();
      onClose();
    } catch (e) {
      setErr(msgOf(e));
      setBusy(false);
    }
  };

  return (
    <Modal onClose={onClose} label={heading}>
      <h3>{heading}</h3>
      {!folder && parentId !== null && parentName && (
        <small className="c fd-hint">Inside folder: <b>{parentName}</b></small>
      )}
      <label className="fd-lbl" htmlFor="nt-folder-name">Folder Name</label>
      <input
        id="nt-folder-name"
        autoFocus
        value={name}
        maxLength={80}
        placeholder={parentId !== null ? 'e.g. Week 1, Lab Notes' : 'e.g. CSE 3109, Calculus'}
        onChange={e => setName(e.target.value)}
        onKeyDown={e => {
          if (e.key === 'Enter') void save();
        }}
      />
      {folder && (
        <>
          <label className="fd-lbl">Inside this folder</label>
          <div className="fd-contents">
            <b>
              {insideNotes.length} note{insideNotes.length === 1 ? '' : 's'}
              {subfoldersCount > 0 ? ` · ${subfoldersCount} subfolder${subfoldersCount === 1 ? '' : 's'}` : ''}
            </b>
            {insideNotes.length > 0 ? (
              <ol className="fd-list">
                {insideNotes.map(n => (
                  <li key={n.id} title={n.title}>{n.title || 'Untitled'}</li>
                ))}
              </ol>
            ) : (
              <small>No notes directly in this folder yet.</small>
            )}
          </div>
        </>
      )}
      <Err e={err} />
      <div className="nt-modal-acts">
        <button type="button" className="pill alt" onClick={onClose} disabled={busy}>
          Cancel
        </button>
        <button type="button" className="pill" onClick={() => { void save(); }} disabled={busy}>
          {busy ? 'Saving…' : folder ? 'Save Folder' : parentId !== null ? 'Create Subfolder' : 'Create Folder'}
        </button>
      </div>
    </Modal>
  );
}

/* ---------- Upload PDF Note Modal (strictly PDF only — no photos or other types) ---------- */
function UploadPdfModal({
  folder,
  onClose,
  onDone,
}: {
  folder: NoteFolder;
  onClose: () => void;
  onDone: () => void;
}) {
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);
  const multipart = useMultipartUpload();

  const handleFile = async (file?: File) => {
    if (!file || busy || multipart.busy) return;
    if (!isPdfFile(file)) {
      setErr('Only PDF files (.pdf) are allowed. Photos and other document formats cannot be uploaded.');
      return;
    }
    setErr('');
    setBusy(true);
    try {
      if (file.size > 20 * 1024 * 1024) {
        validateMultipartFile(file, 'lecture_notes');
        const uploaded = await multipart.upload(file, 'lecture_notes');
        await api('/notes/upload', {
          method: 'POST',
          body: { file_id: uploaded.fileId, collection_id: folder.id },
        });
      } else {
        const form = new FormData();
        form.append('file', file);
        form.append('collection_id', String(folder.id));
        await api('/notes/upload', { method: 'POST', form });
      }
      onDone();
      onClose();
    } catch (e) {
      setErr(msgOf(e));
      setBusy(false);
    }
  };

  return (
    <Modal onClose={() => { if (!busy && !multipart.busy) onClose(); }} label="Upload PDF Note">
      <h3>Upload PDF Note</h3>
      <small className="c fd-hint">Saving into: <b>{folder.name}</b></small>

      <div
        className={`nt-upload-zone${over ? ' over' : ''}`}
        onDragOver={e => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={e => {
          e.preventDefault();
          setOver(false);
          void handleFile(e.dataTransfer.files?.[0]);
        }}
      >
        <Icon n="note" s={34} />
        <b>Drag and drop your PDF note here</b>
        <small>PDF files only (.pdf) · Photos and other formats are not supported</small>
        <label className="pill sm">
          {busy ? 'Uploading…' : 'Choose PDF File'}
          <input
            type="file"
            hidden
            accept="application/pdf,.pdf"
            disabled={busy || multipart.busy}
            onChange={e => {
              void handleFile(e.target.files?.[0]);
              e.currentTarget.value = '';
            }}
          />
        </label>
      </div>

      <MultipartUploadStatus
        progress={multipart.progress}
        paused={multipart.paused}
        onPause={multipart.pause}
        onResume={multipart.resume}
        onCancel={() => {
          void multipart
            .cancel()
            .catch(e => setErr(msgOf(e)));
        }}
      />
      <Err e={err} />
    </Modal>
  );
}

/* ---------- Create New Paper Note Modal (inside folder) ---------- */
function CreatePaperNoteModal({
  folder,
  onClose,
  onDone,
}: {
  folder: NoteFolder;
  onClose: () => void;
  onDone: () => void;
}) {
  const navigate = useNavigate();
  const [title, setTitle] = useState('');
  const [paper, setPaper] = useState<'plain' | 'grid' | 'graph'>('plain');
  const [color, setColor] = useState<'white' | 'peach' | 'blue'>('white');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  const create = async () => {
    setBusy(true);
    setErr('');
    try {
      const note = await api<{ id: number }>('/notes', {
        method: 'POST',
        body: {
          collection_id: folder.id,
          paper,
          color,
          ...(title.trim() ? { title: title.trim() } : {}),
        },
      });
      onDone();
      onClose();
      navigate('/notes/edit/' + note.id);
    } catch (e) {
      setErr(msgOf(e));
      setBusy(false);
    }
  };

  return (
    <Modal onClose={onClose} label="Create New Note">
      <h3>Create New Note</h3>
      <small className="c fd-hint">Inside folder: <b>{folder.name}</b></small>

      <label className="fd-lbl" htmlFor="nt-note-title">Note Title (optional)</label>
      <input
        id="nt-note-title"
        autoFocus
        maxLength={150}
        placeholder="Leave blank for automatic Lecture numbering…"
        value={title}
        onChange={e => setTitle(e.target.value)}
        onKeyDown={e => {
          if (e.key === 'Enter') void create();
        }}
      />

      <label className="fd-lbl" style={{ marginBottom: 8 }}>Paper Layout</label>
      <div className="nt-paper-grid">
        {(['plain', 'grid', 'graph'] as const).map(t => (
          <button
            key={t}
            type="button"
            className={`nt-paper-opt${paper === t ? ' on' : ''}`}
            onClick={() => setPaper(t)}
          >
            <span className="nt-paper-swatch" style={paperStyle(t, color)}>
              {paper === t ? '✓' : ''}
            </span>
            <span>{paperLabel(t)}</span>
          </button>
        ))}
      </div>

      <label className="fd-lbl" style={{ marginBottom: 8 }}>Paper Tint</label>
      <div className="nt-tint-row">
        {([
          ['white', '#ffffff', 'White'],
          ['peach', '#fdd8a8', 'Peach'],
          ['blue', '#8fd3f6', 'Blue'],
        ] as const).map(([key, hex, label]) => (
          <button
            key={key}
            type="button"
            title={label}
            aria-label={`${label} paper`}
            className={`nt-tint-btn${color === key ? ' on' : ''}`}
            style={{ background: hex }}
            onClick={() => setColor(key)}
          >
            {color === key ? '✓' : ''}
          </button>
        ))}
      </div>

      <Err e={err} />
      <div className="nt-modal-acts">
        <button type="button" className="pill alt" onClick={onClose} disabled={busy}>
          Cancel
        </button>
        <button type="button" className="pill" onClick={() => { void create(); }} disabled={busy}>
          {busy ? 'Creating…' : 'Create Note'}
        </button>
      </div>
    </Modal>
  );
}

/* ---------- Rename / Move Modals for Notes ---------- */
function RenameNoteModal({
  note,
  onClose,
  onDone,
}: {
  note: NoteItem;
  onClose: () => void;
  onDone: () => void;
}) {
  const [title, setTitle] = useState(note.title);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  const save = async () => {
    const clean = title.trim();
    if (!clean) return setErr('Title is required.');
    if (clean === note.title) return onClose();
    setBusy(true);
    setErr('');
    try {
      await api('/notes/' + note.id, { method: 'PATCH', body: { title: clean } });
      onDone();
      onClose();
    } catch (e) {
      setErr(msgOf(e));
      setBusy(false);
    }
  };

  return (
    <Modal onClose={onClose} label="Rename note">
      <h3>Rename Note</h3>
      <label className="fd-lbl" htmlFor="nt-rename">Title</label>
      <input
        id="nt-rename"
        autoFocus
        maxLength={150}
        value={title}
        onChange={e => setTitle(e.target.value)}
        onKeyDown={e => {
          if (e.key === 'Enter') void save();
        }}
      />
      <Err e={err} />
      <div className="nt-modal-acts">
        <button type="button" className="pill alt" onClick={onClose} disabled={busy}>Cancel</button>
        <button type="button" className="pill" onClick={() => { void save(); }} disabled={busy}>
          {busy ? 'Saving…' : 'Save'}
        </button>
      </div>
    </Modal>
  );
}

function MoveNoteModal({
  note,
  folders,
  onClose,
  onDone,
}: {
  note: NoteItem;
  folders: NoteFolder[];
  onClose: () => void;
  onDone: () => void;
}) {
  const [targetId, setTargetId] = useState<string>(String(note.collection_id));
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  const options = useMemo<DropdownOption[]>(
    () =>
      flattenFolders(folders).map(f => ({
        value: String(f.id),
        label: f.name,
        indent: f.depth,
      })),
    [folders],
  );

  const save = async () => {
    const id = Number(targetId);
    if (!Number.isFinite(id) || id === note.collection_id) return onClose();
    setBusy(true);
    setErr('');
    try {
      await api('/notes/' + note.id, { method: 'PATCH', body: { collection_id: id } });
      onDone();
      onClose();
    } catch (e) {
      setErr(msgOf(e));
      setBusy(false);
    }
  };

  return (
    <Modal onClose={onClose} label="Move note to folder">
      <h3>Move Note</h3>
      <p className="fd-confirm-copy">Choose a destination folder for <b>{note.title}</b>:</p>
      <Dropdown
        label="Destination folder"
        value={targetId}
        options={options}
        onChange={setTargetId}
      />
      <Err e={err} />
      <div className="nt-modal-acts">
        <button type="button" className="pill alt" onClick={onClose} disabled={busy}>Cancel</button>
        <button type="button" className="pill" onClick={() => { void save(); }} disabled={busy}>
          {busy ? 'Moving…' : 'Move Note'}
        </button>
      </div>
    </Modal>
  );
}

/* ---------- Breadcrumbs & Folder Tiles / Rows ---------- */
function NoteCrumb({
  label,
  current,
  onOpen,
  onDrop,
}: {
  label: string;
  current: boolean;
  onOpen: () => void;
  onDrop: (d: Dragged) => void;
}) {
  const dt = useNoteDropTarget(onDrop);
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

function FolderTile({
  f,
  summary,
  onOpen,
  onEdit,
  onDelete,
  onDrop,
}: {
  f: NoteFolder;
  summary: string;
  onOpen: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onDrop: (d: Dragged) => void;
}) {
  const dt = useNoteDropTarget(onDrop);
  const accent = folderAccent(f.name);
  return (
    <div
      className={'fd-tile' + (dt.over ? ' over' : '')}
      {...noteDragProps({ t: 'folder', id: f.id })}
      {...dt.props}
    >
      <button
        type="button"
        className="fd-tile__open"
        onClick={onOpen}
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
      <div className="fd-menu" onClick={e => e.stopPropagation()}>
        <ActionMenu
          name={f.name}
          actions={[
            { label: 'Edit', onClick: onEdit },
            { label: 'Delete', onClick: onDelete, danger: true },
          ]}
        />
      </div>
    </div>
  );
}

function FolderRow({
  f,
  summary,
  onOpen,
  onEdit,
  onDelete,
  onDrop,
}: {
  f: NoteFolder;
  summary: string;
  onOpen: () => void;
  onEdit: () => void;
  onDelete: () => void;
  onDrop: (d: Dragged) => void;
}) {
  const dt = useNoteDropTarget(onDrop);
  const accent = folderAccent(f.name);
  return (
    <tr
      className={'fd-tr' + (dt.over ? ' over' : '')}
      {...noteDragProps({ t: 'folder', id: f.id })}
      {...dt.props}
    >
      <td className="fd-td-name">
        <button type="button" className="fd-row-open" onClick={onOpen}>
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
              { label: 'Edit', onClick: onEdit },
              { label: 'Delete', onClick: onDelete, danger: true },
            ]}
          />
        </div>
      </td>
    </tr>
  );
}

/* ---------- Note Card (Grid View) & Note Row (List View) ---------- */
// First page of an uploaded PDF, drawn only when its card scrolls into view
const pdfCovers = new Map<number, string>();

function PdfCover({ noteId, title }: { noteId: number; title: string }) {
  const box = React.useRef<HTMLDivElement>(null);
  const [src, setSrc] = React.useState(pdfCovers.get(noteId) ?? '');

  React.useEffect(() => {
    if (src || !box.current) return;
    let gone = false;
    const draw = async () => {
      const [pdfjs, file] = await Promise.all([
        import('pdfjs-dist'),
        api<{ url: string }>(`/notes/${noteId}/file`),
      ]);
      pdfjs.GlobalWorkerOptions.workerSrc =
        new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url).toString();
      const task = pdfjs.getDocument({ url: file.url, rangeChunkSize: 1 << 18, disableAutoFetch: true, disableStream: true });
      try {
        const page = await (await task.promise).getPage(1);
        const viewport = page.getViewport({ scale: 320 / page.getViewport({ scale: 1 }).width });
        const canvas = document.createElement('canvas');
        canvas.width = viewport.width;
        canvas.height = viewport.height;
        await page.render({ canvasContext: canvas.getContext('2d')!, viewport }).promise;
        const image = canvas.toDataURL('image/jpeg', 0.75);
        pdfCovers.set(noteId, image);
        if (!gone) setSrc(image);
      } finally {
        void task.destroy();
      }
    };
    const watcher = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      watcher.disconnect();
      draw().catch(e => console.warn('Could not draw the PDF cover', e));
    });
    watcher.observe(box.current);
    return () => { gone = true; watcher.disconnect(); };
  }, [noteId, src]);

  return src
    ? <img className="nt-thumb" src={src} alt={`First page of ${title}`} />
    : <div ref={box} className="nt-thumb" />;
}

function NoteCard({
  n,
  where,
  onOpenFolder,
  onOpen,
  onRead,
  onWritePdf,
  onFav,
  onRename,
  onMove,
  onDelete,
}: {
  n: NoteItem;
  where: string;
  onOpenFolder?: () => void;
  onOpen: () => void;
  onRead: () => void;
  onWritePdf: () => void;
  onFav: () => void;
  onRename: () => void;
  onMove: () => void;
  onDelete: () => void;
}) {
  const isPdf = n.has_file;
  const pdfReady = isPdf && n.file_status === 'ready';

    return (
    <article
      className="bk-card nt-card"
      {...noteDragProps({ t: 'note', id: n.id })}
      onMouseEnter={pdfReady ? () => prefetchNoteFile(n.id) : undefined}
      onClick={onOpen}
    >
      <div className="bk-card__top">
        <span
          className={'bk-card__icon' + (!isPdf || pdfReady ? ' ready' : '')}
          aria-hidden="true"
        >
          {isPdf ? <DocGlyph size={20} /> : <Icon n="note" s={19} />}
        </span>

        <div className="bk-card__info">
          <button
            type="button"
            className="bk-card__title bk-card__open"
            title={n.title}
            onClick={e => {
              e.stopPropagation();
              onOpen();
            }}
          >
            {n.title}
          </button>

          <span className="bk-card__meta">
            {isPdf ? (
              <span className={'bk-card__pill' + (pdfReady ? ' ready' : '')}>
                {pdfReady ? 'PDF' : 'Unavailable'}
              </span>
            ) : (
              <>
                <span className="bk-card__pill ready">{paperLabel(n.paper)}</span>
                <span
                  className="nt-paper-dot"
                  style={{ background: paperTintHex(n.color) }}
                  aria-hidden="true"
                />
              </>
            )}

            {where && onOpenFolder ? (
              <button
                type="button"
                className="fd-where"
                onClick={e => {
                  e.stopPropagation();
                  onOpenFolder();
                }}
                title={`Open folder ${where}`}
              >
                {where}
              </button>
            ) : (
              <span>{shortDate(n.created_at || n.updated_at)}</span>
            )}
          </span>

          {pdfReady && <PdfCover noteId={n.id} title={n.title} />}
          {!isPdf && n.thumb && (
            <img className="nt-thumb" src={n.thumb} alt={`First page of ${n.title}`} />
          )}
          {!isPdf && !n.thumb && n.preview && (
            <p className="nt-card-preview">{n.preview}</p>
          )}
          {pdfReady && (
            <div className="nt-modes" onClick={e => e.stopPropagation()}>
              <button type="button" className="pill sm" onClick={onOpen}>Read</button>
              <button type="button" className="pill alt sm" onClick={onWritePdf}>Write</button>
            </div>
          )}
          {!isPdf && (
            <div className="nt-modes" onClick={e => e.stopPropagation()}>
              <button type="button" className="pill sm" onClick={onRead}>Read</button>
              <button type="button" className="pill alt sm" onClick={onOpen}>Write</button>
            </div>
          )}
        </div>

        <div className="bk-card__top-actions" onClick={e => e.stopPropagation()}>
          <button
            type="button"
            className={'bk-star' + (n.is_favorite ? ' on' : '')}
            aria-pressed={n.is_favorite}
            aria-label="Favourite"
            title={n.is_favorite ? 'Remove favourite' : 'Add to favourites'}
            onClick={onFav}
          >
            {n.is_favorite ? '★' : '☆'}
          </button>
          <ActionMenu
            name={n.title}
            actions={[
              {
                label: isPdf ? (pdfReady ? 'Open & read PDF' : 'File details') : 'Write',
                onClick: onOpen,
              },
              ...(isPdf ? [] : [{ label: 'Read', onClick: onRead }]),
              { label: 'Rename', onClick: onRename },
              { label: 'Move to folder', onClick: onMove },
              { label: 'Delete', onClick: onDelete, danger: true },
            ]}
          />
        </div>
      </div>
    </article>
  );
}

function NoteRow({
  n,
  where,
  showWhere,
  onOpenFolder,
  onOpen,
  onRead,
  onFav,
  onRename,
  onMove,
  onDelete,
}: {
  n: NoteItem;
  where: string;
  showWhere: boolean;
  onOpenFolder?: () => void;
  onOpen: () => void;
  onRead: () => void;
  onFav: () => void;
  onRename: () => void;
  onMove: () => void;
  onDelete: () => void;
}) {
  const isPdf = n.has_file;
  const pdfReady = isPdf && n.file_status === 'ready';

  return (
    <tr
      className="bk-tr nt-row"
      {...noteDragProps({ t: 'note', id: n.id })}
      onMouseEnter={pdfReady ? () => prefetchNoteFile(n.id) : undefined}
      onClick={onOpen}
    >
      <td className="bk-td-name">
        <span
          className={'bk-card__icon bk-card__icon--sm' + (!isPdf || pdfReady ? ' ready' : '')}
          aria-hidden="true"
        >
          {isPdf ? <DocGlyph size={16} /> : <Icon n="note" s={15} />}
        </span>
        <button
          type="button"
          className="bk-td-title bk-td-open"
          title={n.title}
          onClick={e => {
            e.stopPropagation();
            onOpen();
          }}
        >
          {n.title}
        </button>
      </td>
      {showWhere && (
        <td className="bk-td-where">
          {onOpenFolder ? (
            <button
              type="button"
              className="fd-where"
              onClick={e => {
                e.stopPropagation();
                onOpenFolder();
              }}
            >
              {where}
            </button>
          ) : (
            where
          )}
        </td>
      )}
      <td className="bk-td-date">{shortDate(n.created_at || n.updated_at)}</td>
      <td className="bk-td-acts" onClick={e => e.stopPropagation()}>
        <div className="bk-row-acts">
          <button
            type="button"
            className={'bk-star' + (n.is_favorite ? ' on' : '')}
            aria-pressed={n.is_favorite}
            aria-label="Favourite"
            onClick={onFav}
          >
            {n.is_favorite ? '★' : '☆'}
          </button>
          <ActionMenu
            name={n.title}
            actions={[
              {
                label: isPdf ? (pdfReady ? 'Open & read PDF' : 'File details') : 'Write',
                onClick: onOpen,
              },
              ...(isPdf ? [] : [{ label: 'Read', onClick: onRead }]),
              { label: 'Rename', onClick: onRename },
              { label: 'Move to folder', onClick: onMove },
              { label: 'Delete', onClick: onDelete, danger: true },
            ]}
          />
        </div>
      </td>
    </tr>
  );
}

/* ---------- Main Notes Page ---------- */
export function Notes() {
    const navigate = useNavigate();
  const location = useLocation();
  const [searchParams, setSearchParams] = useSearchParams();
  const [rawFolders, rlFolders, foldersErr] = useLoad('/notes/collections');
  const [rawNotes, rlNotes, notesErr] = useLoad('/notes');

  const rawFolderParam = searchParams.get('folder');
  const cur = rawFolderParam && /^\d+$/.test(rawFolderParam) ? Number(rawFolderParam) : null;
  const lq = searchParams.get('q') ?? '';
  const filter: Filter = searchParams.get('filter') === 'fav' ? 'fav' : 'all';

  const setCur = (next: number | null) => {
    setSearchParams(prev => {
      const p = new URLSearchParams(prev);
      if (next === null) p.delete('folder');
      else p.set('folder', String(next));
      return p;
    });
  };
  const setLq = (next: string) => {
    setSearchParams(
      prev => {
        const p = new URLSearchParams(prev);
        if (next) p.set('q', next);
        else p.delete('q');
        return p;
      },
      { replace: true },
    );
  };
  const setFilter = (next: Filter) => {
    setSearchParams(
      prev => {
        const p = new URLSearchParams(prev);
        if (next === 'fav') p.set('filter', 'fav');
        else p.delete('filter');
        return p;
      },
      { replace: true },
    );
  };

  const [lsort, setLsort] = useState<Sort>('added');
  const [view, setView] = useState<FolderView>(readSavedView);
  const [msg, setMsg] = useState('');
  const [notice, setNotice] = useState('');

  // Dialogs
  const [folderDialog, setFolderDialog] = useState<{ folder?: NoteFolder; parentId?: number | null } | null>(null);
  const [confirmDelFolder, setConfirmDelFolder] = useState<NoteFolder | null>(null);
  const [deletingFolder, setDeletingFolder] = useState(false);

  const [uploadOpen, setUploadOpen] = useState(false);
  const [createNoteOpen, setCreateNoteOpen] = useState(false);
  const [renamingNote, setRenamingNote] = useState<NoteItem | null>(null);
  const [movingNote, setMovingNote] = useState<NoteItem | null>(null);
  const [confirmDelNote, setConfirmDelNote] = useState<NoteItem | null>(null);
  const [deletingNote, setDeletingNote] = useState(false);

  const folders: NoteFolder[] = useMemo(() => L(rawFolders), [rawFolders]);
  const notes: NoteItem[] = useMemo(() => L(rawNotes), [rawNotes]);
  const loading = rawFolders === null || rawNotes === null;

  const folderMap = useMemo(
    () => new Map(folders.map(f => [f.id, f] as [number, NoteFolder])),
    [folders],
  );
  const curId = cur !== null && folderMap.has(cur) ? cur : null;
  const curFolder = curId !== null ? folderMap.get(curId) ?? null : null;
  const trail = useMemo(() => pathOf(folderMap, curId), [folderMap, curId]);

  const counts = useMemo(() => {
    const m = new Map<number, { notes: number; subfolders: number }>();
    const at = (id: number) => {
      let c = m.get(id);
      if (!c) {
        c = { notes: 0, subfolders: 0 };
        m.set(id, c);
      }
      return c;
    };
    folders.forEach(f => {
      if (f.parent_id !== null) at(f.parent_id).subfolders += 1;
    });
    notes.forEach(n => {
      let p: number | null = n.collection_id;
      let guard = 0;
      while (p !== null && p !== undefined && guard++ < 20) {
        at(p).notes += 1;
        p = folderMap.get(p)?.parent_id ?? null;
      }
    });
    return m;
  }, [folders, notes, folderMap]);

  const summaryFor = (f: NoteFolder) => {
    const c = counts.get(f.id) ?? { notes: 0, subfolders: 0 };
    return [
      `${c.notes} note${c.notes === 1 ? '' : 's'}`,
      c.subfolders > 0 ? `${c.subfolders} subfolder${c.subfolders === 1 ? '' : 's'}` : '',
    ].filter(Boolean).join(' · ');
  };

  const whereOf = (folderId: number) =>
    pathOf(folderMap, folderId).map(f => f.name).join(' / ');

  const refresh = () => {
    rlFolders();
    rlNotes();
  };

  const changeView = (next: FolderView) => {
    setView(next);
    try {
      localStorage.setItem(VIEW_KEY, next);
    } catch {
      /* ignore */
    }
  };

    const searching = !!(lq.trim() || filter !== 'all');
  const clearFilters = () => {
    setSearchParams(
      prev => {
        const p = new URLSearchParams(prev);
        p.delete('q');
        p.delete('filter');
        return p;
      },
      { replace: true },
    );
  };
  const openFolderFromSearch = (folderId: number) => {
    setSearchParams(prev => {
      const p = new URLSearchParams(prev);
      p.delete('q');
      p.delete('filter');
      p.set('folder', String(folderId));
      return p;
    });
  };

  const scope = useMemo(
    () => (curId === null ? null : new Set([curId, ...descendantIds(folders, curId)])),
    [folders, curId],
  );
  const scopedNotes = scope ? notes.filter(n => scope.has(n.collection_id)) : notes;
  const favCount = scopedNotes.filter(n => n.is_favorite).length;
  const chipCount = (id: Filter) => (loading ? '–' : id === 'all' ? scopedNotes.length : favCount);

  const shownNotes = useMemo(() => {
    const q = lq.trim().toLowerCase();
    const list = notes.filter(
      n =>
        (!scope || scope.has(n.collection_id)) &&
        (!q ||
          [n.title, n.collection, n.preview].filter(Boolean).join(' ').toLowerCase().includes(q)) &&
        (filter === 'all' || n.is_favorite),
    );
    return list.sort((a, b) =>
      lsort === 'title'
        ? a.title.localeCompare(b.title)
        : new Date(b.created_at || b.updated_at).getTime() -
          new Date(a.created_at || a.updated_at).getTime(),
    );
  }, [notes, lq, filter, lsort, scope]);

  const visibleFolders = useMemo(() => {
    const q = lq.trim().toLowerCase();
    const list = searching
      ? q
        ? folders.filter(
            f => f.id !== curId && (!scope || scope.has(f.id)) && f.name.toLowerCase().includes(q),
          )
        : []
      : folders.filter(f => (f.parent_id ?? null) === curId);
    return [...list].sort((a, b) => a.name.localeCompare(b.name));
  }, [folders, lq, searching, curId, scope]);

  const inFolder = curId !== null && !searching;
  const visibleNotes = searching
    ? shownNotes
    : inFolder
      ? shownNotes.filter(n => n.collection_id === curId)
      : [];

  const handleDropOnTarget = (targetId: number | null) => async (d: Dragged) => {
    setMsg('');
    if (d.t === 'note') {
      if (targetId === null) return;
      const n = notes.find(x => x.id === d.id);
      if (!n || n.collection_id === targetId) return;
      try {
        await api('/notes/' + d.id, { method: 'PATCH', body: { collection_id: targetId } });
        refresh();
      } catch (e) {
        setMsg(msgOf(e));
      }
      return;
    }
    const f = folderMap.get(d.id);
    if (!f || (f.parent_id ?? null) === targetId) return;
    if (targetId !== null && (targetId === d.id || descendantIds(folders, d.id).has(targetId))) {
      setMsg('A folder cannot be moved into itself or one of its own subfolders.');
      return;
    }
    try {
      await api('/notes/collections/id/' + d.id, { method: 'PATCH', body: { parent_id: targetId } });
      refresh();
    } catch (e) {
      setMsg(msgOf(e));
    }
  };

  const readNote = async (n: NoteItem) => {
    setMsg('');
    try {
      if (!(await openNotePdf(n.id, n.title))) {
        navigate('/notes/edit/' + n.id, { state: { autoRead: true } });
      }
    } catch (e) {
      setMsg(msgOf(e));
    }
  };

  const converting = React.useRef(false);
  const writePdf = async (n: NoteItem) => {
    if (converting.current) return;
    const title = `${n.title} (editable)`.slice(0, 150);
    const existing = notes.find(x => !x.has_file && x.title === title && x.collection_id === n.collection_id);
    if (existing) { navigate('/notes/edit/' + existing.id); return; }
    converting.current = true;
    setMsg('');
    try {
      navigate('/notes/edit/' + (await pdfToNote(n.id, title, n.collection_id)));
    } catch (e) {
      setMsg(msgOf(e));
    } finally {
      converting.current = false;
    }
  };

  const openNote = (n: NoteItem) => {
    setMsg('');
    if (n.has_file) {
      if (n.file_status === 'ready') {
        void openNoteFile(n.id).catch(e => setMsg(msgOf(e)));
      } else {
        setMsg('This PDF file is currently unavailable.');
      }
      return;
    }
    navigate('/notes/edit/' + n.id, {
      state: { from: `${location.pathname}${location.search}` },
    });
  };

  const toggleFav = async (n: NoteItem) => {
    try {
      await api('/notes/' + n.id, {
        method: 'PATCH',
        body: { is_favorite: !n.is_favorite },
      });
      setMsg('');
      rlNotes();
    } catch (e) {
      setMsg(msgOf(e));
    }
  };

  const removeFolderNow = async () => {
    if (!confirmDelFolder || deletingFolder) return;
    setDeletingFolder(true);
    setMsg('');
    try {
      await api('/notes/collections/id/' + confirmDelFolder.id, { method: 'DELETE' });
      if (curId !== null && (curId === confirmDelFolder.id || descendantIds(folders, confirmDelFolder.id).has(curId))) {
        setCur(confirmDelFolder.parent_id ?? null);
      }
      setConfirmDelFolder(null);
      refresh();
    } catch (e) {
      setMsg(msgOf(e));
    } finally {
      setDeletingFolder(false);
    }
  };

  const removeNoteNow = async () => {
    if (!confirmDelNote || deletingNote) return;
    setDeletingNote(true);
    setMsg('');
    try {
      await api('/notes/' + confirmDelNote.id, { method: 'DELETE' });
      setConfirmDelNote(null);
      refresh();
    } catch (e) {
      setMsg(msgOf(e));
    } finally {
      setDeletingNote(false);
    }
  };

  const folderIsEmpty = inFolder && !loading && visibleNotes.length === 0 && visibleFolders.length === 0;

  return (
    <div className="nt-page">
      {/* Header */}
      {curFolder ? (
        <div className="page-hero fd-hero">
          <div className="fd-hero__lead">
            <span
              className="fd-icon fd-icon--lg"
              style={{
                color: folderAccent(curFolder.name),
                background: `color-mix(in srgb, ${folderAccent(curFolder.name)} 16%, transparent)`,
              }}
              aria-hidden="true"
            >
              <FolderGlyph size={24} />
            </span>
            <div className="page-hero__info">
              <h1>{curFolder.name}</h1>
              <p>{summaryFor(curFolder)}</p>
            </div>
          </div>
          <div className="fd-hero__acts">
            <button type="button" className="pill sm" onClick={() => setUploadOpen(true)}>
              Upload PDF
            </button>
            <button type="button" className="pill sm alt" onClick={() => setCreateNoteOpen(true)}>
              Create New Note
            </button>
            <button
              type="button"
              className="pill sm alt"
              onClick={() => setFolderDialog({ parentId: curFolder.id })}
            >
              Create Subfolder
            </button>
            
          </div>
        </div>
      ) : (
        <div className="page-head">
          <h1>My Study Notes</h1>
          <p>Organise folders by subject, create study notes, or upload PDFs to read anytime.</p>
        </div>
      )}

      <Err e={msg} />
      <Okay text={notice} />

      {/* Search + All / Favourites + Recently added + Grid / List view toolbar */}
      <div className="bk-toolbar nt-toolbar">
        {curId !== null && (
          <button
            type="button"
            className="pill sm nt-back-btn"
            onClick={() => {
              // go up one level, like any Back button
              const parent = folderMap.get(curId)?.parent_id ?? null;
              setSearchParams(prev => {
                const p = new URLSearchParams(prev);
                p.delete('q');
                p.delete('filter');
                if (parent === null) p.delete('folder');
                else p.set('folder', String(parent));
                return p;
              });
            }}
          >
            Back
          </button>
        )}
        <div className="search bk-search">
          <input
            aria-label={curId === null ? 'Search all folders and notes' : 'Search in this folder'}
            value={lq}
            placeholder={curId === null ? 'Search all folders and notes…' : 'Search in this folder…'}
            onChange={e => setLq(e.target.value)}
          />
          {lq ? (
            <button
              type="button"
              className="search-clear"
              aria-label="Clear search"
              onClick={() => setLq('')}
            >
              ×
            </button>
          ) : (
            <span aria-hidden="true"><Icon n="search" s={17} /></span>
          )}
        </div>

        <div className="bk-toolbar__controls">
          <div className="bk-seg" role="group" aria-label="Filter notes">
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
            <button
              type="button"
              className={view === 'grid' ? 'on' : ''}
              aria-pressed={view === 'grid'}
              title="Grid view"
              onClick={() => changeView('grid')}
            >
              <GridGlyph /><span>Grid</span>
            </button>
            <button
              type="button"
              className={view === 'list' ? 'on' : ''}
              aria-pressed={view === 'list'}
              title="List view"
              onClick={() => changeView('list')}
            >
              <ListGlyph /><span>List</span>
            </button>
          </div>
        </div>

        {curId === null && !searching && (
          <button type="button" className="pill nt-new-folder" onClick={() => setFolderDialog({ parentId: null })}>
            Create New Folder
          </button>
        )}
      </div>

      {/* Breadcrumbs */}
      {searching ? (
        <div className="fd-search" role="status">
          {curId === null ? 'Search results across all folders' : 'Search results in this folder'} · <button type="button" className="x" onClick={clearFilters}>Clear</button>
        </div>
      ) : curId !== null && (
        <nav className="fd-crumbs" aria-label="Folder path">
          <NoteCrumb
            label="My Study Notes"
            current={curId === null}
            onOpen={() => setCur(null)}
            onDrop={handleDropOnTarget(null)}
          />
          {trail.map(f => (
            <React.Fragment key={f.id}>
              <span aria-hidden="true">›</span>
              <NoteCrumb
                label={f.name}
                current={f.id === curId}
                onOpen={() => setCur(f.id)}
                onDrop={handleDropOnTarget(f.id)}
              />
            </React.Fragment>
          ))}
        </nav>
      )}

      <LoadError e={foldersErr || notesErr} onRetry={refresh} />
      {loading && <p className="c" role="status">Loading your study notes…</p>}

      {/* Section 1: Folders */}
      {visibleFolders.length > 0 && (
        <section className="fd-section" aria-label={inFolder ? 'Subfolders' : 'Folders'}>
          <div className="fd-section__head">
            <h2 className="fd-section__title">{inFolder ? 'Subfolders' : 'Folders'}</h2>
            <span className="fd-section__count">
              {visibleFolders.length} folder{visibleFolders.length === 1 ? '' : 's'}
            </span>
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
                  {visibleFolders.map(f => (
                    <FolderRow
                      key={f.id}
                      f={f}
                      summary={summaryFor(f)}
                      onOpen={() => setCur(f.id)}
                      onEdit={() => setFolderDialog({ folder: f, parentId: f.parent_id })}
                      onDelete={() => setConfirmDelFolder(f)}
                      onDrop={handleDropOnTarget(f.id)}
                    />
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="fd-grid">
              {visibleFolders.map(f => (
                <FolderTile
                  key={f.id}
                  f={f}
                  summary={summaryFor(f)}
                  onOpen={() => setCur(f.id)}
                  onEdit={() => setFolderDialog({ folder: f, parentId: f.parent_id })}
                  onDelete={() => setConfirmDelFolder(f)}
                  onDrop={handleDropOnTarget(f.id)}
                />
              ))}
            </div>
          )}
        </section>
      )}

      {/* Root empty state (no duplicate Create button since centered CTA is right above) */}
      {!loading && !foldersErr && !searching && !inFolder && folders.length === 0 && (
        <div className="card bk-empty">
          <h3>No folders yet</h3>
          <p>
            Click &ldquo;Create A New Folder&rdquo; above to organize a subject, then open it to upload
            PDFs, create study notes, or add subfolders.
          </p>
        </div>
      )}

      {/* Inside folder empty state */}
      {folderIsEmpty && (
        <div className="card fd-empty">
          <h3>This folder is empty</h3>
          <p>Upload a PDF, create a new study note, or add a subfolder.</p>
          <div className="nt-empty-acts">
            <button type="button" className="pill sm" onClick={() => setUploadOpen(true)}>
              Upload PDF
            </button>
            <button type="button" className="pill sm alt" onClick={() => setCreateNoteOpen(true)}>
              Create New Note
            </button>
            <button
              type="button"
              className="pill sm alt"
              onClick={() => setFolderDialog({ parentId: curId })}
            >
              Create Subfolder
            </button>
          </div>
        </div>
      )}

      {searching && visibleNotes.length === 0 && visibleFolders.length === 0 && (
        <p className="c">No notes or folders match these filters.</p>
      )}

      {/* Section 2: Notes */}
      {!loading && visibleNotes.length > 0 && (
        <section className="fd-section" aria-label="Notes">
          <div className="fd-section__head">
            <h2 className="fd-section__title">Notes</h2>
            <span className="fd-section__count">
              {visibleNotes.length} note{visibleNotes.length === 1 ? '' : 's'}
            </span>
          </div>

                    {view === 'grid' ? (
            <div className="bk-grid nt-grid">
              {visibleNotes.map(n => (
                <NoteCard
                  key={n.id}
                  n={n}
                  where={searching ? whereOf(n.collection_id) || n.collection : ''}
                  onOpenFolder={
                    searching
                      ? () => openFolderFromSearch(n.collection_id)
                      : undefined
                  }
                  onOpen={() => openNote(n)}
                  onRead={() => void readNote(n)}
                  onWritePdf={() => void writePdf(n)}
                  onFav={() => { void toggleFav(n); }}
                  onRename={() => setRenamingNote(n)}
                  onMove={() => setMovingNote(n)}
                  onDelete={() => setConfirmDelNote(n)}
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
                  {visibleNotes.map(n => (
                    <NoteRow
                      key={n.id}
                      n={n}
                      showWhere={searching}
                      where={searching ? whereOf(n.collection_id) || n.collection : ''}
                      onOpenFolder={
                        searching
                          ? () => openFolderFromSearch(n.collection_id)
                          : undefined
                      }
                      onOpen={() => openNote(n)}
                      onRead={() => void readNote(n)}
                      onFav={() => { void toggleFav(n); }}
                      onRename={() => setRenamingNote(n)}
                      onMove={() => setMovingNote(n)}
                      onDelete={() => setConfirmDelNote(n)}
                    />
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {/* Modals */}
      {folderDialog && (
        <NoteFolderDialog
          key={folderDialog.folder?.id ?? `new-${folderDialog.parentId ?? 'root'}`}
          folder={folderDialog.folder}
          parentId={folderDialog.parentId ?? null}
          parentName={folderDialog.parentId ? folderMap.get(folderDialog.parentId)?.name : undefined}
          folders={folders}
          notes={notes}
          onClose={() => setFolderDialog(null)}
          onDone={refresh}
        />
      )}

      {uploadOpen && curFolder && (
        <UploadPdfModal
          folder={curFolder}
          onClose={() => setUploadOpen(false)}
          onDone={() => {
            setNotice('PDF note uploaded.');
            refresh();
          }}
        />
      )}

      {createNoteOpen && curFolder && (
        <CreatePaperNoteModal
          folder={curFolder}
          onClose={() => setCreateNoteOpen(false)}
          onDone={refresh}
        />
      )}

      {renamingNote && (
        <RenameNoteModal
          key={renamingNote.id}
          note={renamingNote}
          onClose={() => setRenamingNote(null)}
          onDone={refresh}
        />
      )}

      {movingNote && (
        <MoveNoteModal
          key={movingNote.id}
          note={movingNote}
          folders={folders}
          onClose={() => setMovingNote(null)}
          onDone={refresh}
        />
      )}

      {confirmDelFolder && (
        <Modal
          onClose={() => !deletingFolder && setConfirmDelFolder(null)}
          label={`Delete folder ${confirmDelFolder.name}`}
        >
          <h3>Delete &ldquo;{confirmDelFolder.name}&rdquo;?</h3>
          <p className="fd-confirm-copy">
            This permanently deletes this folder and everything inside it ({summaryFor(confirmDelFolder)}). This cannot be undone.
          </p>
          <div className="fd-confirm-acts">
            <button
              type="button"
              className="pill alt"
              disabled={deletingFolder}
              onClick={() => setConfirmDelFolder(null)}
            >
              Cancel
            </button>
            <button
              type="button"
              className="pill fd-danger-btn"
              disabled={deletingFolder}
              onClick={() => { void removeFolderNow(); }}
            >
              {deletingFolder ? 'Deleting…' : 'Delete Folder'}
            </button>
          </div>
        </Modal>
      )}

      {confirmDelNote && (
        <Modal
          onClose={() => !deletingNote && setConfirmDelNote(null)}
          label={`Delete note ${confirmDelNote.title}`}
        >
          <h3>Delete &ldquo;{confirmDelNote.title}&rdquo;?</h3>
          <p className="fd-confirm-copy">
            Are you sure you want to delete this note? This cannot be undone.
          </p>
          <div className="fd-confirm-acts">
            <button
              type="button"
              className="pill alt"
              disabled={deletingNote}
              onClick={() => setConfirmDelNote(null)}
            >
              Cancel
            </button>
            <button
              type="button"
              className="pill fd-danger-btn"
              disabled={deletingNote}
              onClick={() => { void removeNoteNow(); }}
            >
              {deletingNote ? 'Deleting…' : 'Delete Note'}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}