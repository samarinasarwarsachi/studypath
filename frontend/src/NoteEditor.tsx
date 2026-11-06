/**
 * NoteEditor.tsx — full-page Tiptap editor for /notes/edit/:id
 *
 * Features:
 *  • Back button
 *  • Editable title input
 *  • Sticky Toolbar with formatting controls
 *  • Tiptap StarterKit + Underline + TextStyle + Color + Highlight + TextAlign + FontSize + Placeholder
 *  • Loading skeleton + error/404 state
 *  • Autosave: debounce 1 500 ms, PUT /notes/:id {title, content}
 *  • Save status: Saving… / Saved / Failed – Retry
 *  • Warn on tab close when dirty
 *  • Legacy plain-text: wrap lines in <p>
 */

import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useEditor, EditorContent } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Placeholder from '@tiptap/extension-placeholder';
import Underline from '@tiptap/extension-underline';
import { TextStyle } from '@tiptap/extension-text-style';
import Color from '@tiptap/extension-color';
import Highlight from '@tiptap/extension-highlight';
import TextAlign from '@tiptap/extension-text-align';
import Link from '@tiptap/extension-link';
import TaskList from '@tiptap/extension-task-list';
import TaskItem from '@tiptap/extension-task-item';
import { Table } from '@tiptap/extension-table';
import TableRow from '@tiptap/extension-table-row';
import TableHeader from '@tiptap/extension-table-header';
import TableCell from '@tiptap/extension-table-cell';
import { Extension } from '@tiptap/core';
import NoteToolbar from './NoteToolbar';
import NoteSideTools from './NoteSideTools';
import { api } from './api';

// ─── Custom FontSize extension built on TextStyle ───────────────────────────

export const FontSize = Extension.create({
  name: 'fontSize',

  addOptions() {
    return {
      types: ['textStyle'],
    };
  },

  addGlobalAttributes() {
    return [
      {
        types: this.options.types,
        attributes: {
          fontSize: {
            default: null,
            parseHTML: element => element.style.fontSize || null,
            renderHTML: attributes => {
              if (!attributes.fontSize) {
                return {};
              }
              return {
                style: `font-size: ${attributes.fontSize}`,
              };
            },
          },
        },
      },
    ];
  },

  addCommands() {
    return {
      setFontSize: (fontSize: string) => ({ chain }: any) => {
        return chain().setMark('textStyle', { fontSize }).run();
      },
      unsetFontSize: () => ({ chain }: any) => {
        return chain().setMark('textStyle', { fontSize: null }).removeEmptyTextStyle().run();
      },
    };
  },
});

// ─── Types ───────────────────────────────────────────────────────────────────

interface NoteData {
  id: number;
  title: string;
  content: string;
  paper: string;
  color: string;
  collection: string;
  file_url?: string;
  file_name?: string;
}

type SaveStatus = 'idle' | 'saving' | 'saved' | 'error';

// ─── Helpers ─────────────────────────────────────────────────────────────────

/** paper background CSS matching the existing paperStyle() in Pages.tsx */
function paperStyle(p: string, c: string): React.CSSProperties {
  const bg =
    c === 'peach' ? '#fdd8a8' :
    c === 'blue'  ? '#8fd3f6' :
    '#fff';
  const img =
    p === 'grid'
      ? 'linear-gradient(#bfe0e0 1px,transparent 1px),linear-gradient(90deg,#bfe0e0 1px,transparent 1px)'
      : p === 'graph'
        ? 'linear-gradient(#e6b8c0 1px,transparent 1px),linear-gradient(90deg,#e6b8c0 1px,transparent 1px)'
        : 'none';
  return {
    backgroundColor: bg,
    backgroundImage: img,
    backgroundSize: p === 'grid' ? '24px 24px' : '6px 6px',
  };
}

/**
 * If the stored content contains no HTML tags, treat it as legacy plain text
 * and wrap each line in <p> so the editor can display it properly.
 */
function normalizeLegacy(raw: string): string {
  if (!raw) return '';
  if (/^\s*<[a-zA-Z]/.test(raw)) return raw;
  return raw
    .split('\n')
    .map(line =>
      `<p>${line
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;') || '<br/>'}</p>`,
    )
    .join('');
}

// ─── Skeleton ────────────────────────────────────────────────────────────────

function Skeleton() {
  return (
    <div className="ne-skeleton" aria-busy="true" aria-label="Loading note…">
      <div className="ne-skel-line" style={{ width: '50%', height: 28, maxWidth: 360 }} />
      <div className="ne-skel-line" style={{ width: '100%', height: 18, maxWidth: 780 }} />
      <div className="ne-skel-line" style={{ width: '86%', height: 18, maxWidth: 670 }} />
      <div className="ne-skel-line" style={{ width: '72%', height: 18, maxWidth: 560 }} />
      <div className="ne-skel-line" style={{ width: '91%', height: 18, maxWidth: 710 }} />
      <div className="ne-skel-line" style={{ width: '60%', height: 18, maxWidth: 470 }} />
    </div>
  );
}

// ─── Main component ───────────────────────────────────────────────────────────

export default function NoteEditor() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();

  // ── data state ────────────────────────────────────────────────────────────
  const [note, setNote] = useState<NoteData | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  // ── editable fields ───────────────────────────────────────────────────────
  const [title, setTitle] = useState('');

  // ── save state ────────────────────────────────────────────────────────────
  const [saveStatus, setSaveStatus] = useState<SaveStatus>('idle');
  const [isDirty, setIsDirty] = useState(false);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // We track these to avoid a save when nothing actually changed
  const lastSavedHtml = useRef('');
  const lastSavedTitle = useRef('');

  // Keep title in a ref so the autosave closure always gets the current value
  const titleRef = useRef(title);
  useEffect(() => { titleRef.current = title; }, [title]);

  // ── Tiptap editor ─────────────────────────────────────────────────────────
  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        heading: {
          levels: [1, 2, 3],
        },
        link: false,
        underline: false,
      }),
      Placeholder.configure({
        placeholder: 'Start writing your note here…',
      }),
      Underline,
      TextStyle,
      Color,
      Highlight.configure({
        multicolor: true,
      }),
      TextAlign.configure({
        types: ['heading', 'paragraph'],
      }),
      FontSize,
      Link.configure({
        openOnClick: false,
        HTMLAttributes: {
          rel: 'noopener noreferrer',
          target: '_blank',
        },
        validate: href => /^(https?:\/\/|mailto:)/i.test(href),
      }),
      TaskList,
      TaskItem.configure({
        nested: true,
      }),
      Table.configure({
        resizable: true,
      }),
      TableRow,
      TableHeader,
      TableCell,
    ],
    content: '',
    immediatelyRender: true,
    shouldRerenderOnTransaction: false,
    onUpdate: () => {
      markDirty();
    },
  });

  // ── autosave logic ────────────────────────────────────────────────────────

  const doSave = useCallback(async () => {
    if (!id || !editor) return;
    const html = editor.getHTML();
    const t = titleRef.current;
    // Skip if nothing actually changed
    if (html === lastSavedHtml.current && t === lastSavedTitle.current) {
      setSaveStatus('saved');
      return;
    }
    setSaveStatus('saving');
    try {
      await api(`/notes/${id}`, { method: 'PUT', body: { title: t, content: html } });
      lastSavedHtml.current = html;
      lastSavedTitle.current = t;
      setSaveStatus('saved');
      setIsDirty(false);
    } catch {
      setSaveStatus('error');
      // Do NOT discard edits; they stay in the editor
    }
  }, [id, editor]);

  const markDirty = useCallback(() => {
    setIsDirty(true);
    setSaveStatus('idle');
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(doSave, 1500);
  }, [doSave]);

  // Also trigger autosave when title changes
  const handleTitleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setTitle(e.target.value);
    markDirty();
  };

  // ── Ctrl+S manual save ────────────────────────────────────────────────────
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 's') {
        e.preventDefault();
        if (saveTimer.current) clearTimeout(saveTimer.current);
        doSave();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [doSave]);

  // ── beforeunload guard ────────────────────────────────────────────────────
  useEffect(() => {
    const onUnload = (e: BeforeUnloadEvent) => {
      if (isDirty) {
        e.preventDefault();
        e.returnValue = '';
      }
    };
    window.addEventListener('beforeunload', onUnload);
    return () => window.removeEventListener('beforeunload', onUnload);
  }, [isDirty]);

  // ── cleanup timer ─────────────────────────────────────────────────────────
  useEffect(() => () => { if (saveTimer.current) clearTimeout(saveTimer.current); }, []);

  // ── load note ─────────────────────────────────────────────────────────────
  useEffect(() => {
    if (!id) return;
    setLoading(true);
    setLoadError('');

    api<NoteData>(`/notes/${id}`)
      .then(data => {
        setNote(data);
        setTitle(data.title ?? '');
        titleRef.current = data.title ?? '';
        lastSavedTitle.current = data.title ?? '';

        const html = normalizeLegacy(data.content ?? '');
        // Set editor content only if editor is already mounted
        if (editor) {
          editor.commands.setContent(html, { emitUpdate: false });
          lastSavedHtml.current = editor.getHTML();
        } else {
          // Store for when editor mounts
          pendingContent.current = html;
        }
        setIsDirty(false);
        setSaveStatus('idle');
      })
      .catch((err: Error) => setLoadError(err.message || 'Failed to load note'))
      .finally(() => setLoading(false));
  }, [id]); // editor intentionally excluded; handled below

  // Pending content to inject once the editor mounts
  const pendingContent = useRef<string | null>(null);
  useEffect(() => {
    if (editor && pendingContent.current !== null) {
      editor.commands.setContent(pendingContent.current, { emitUpdate: false });
      lastSavedHtml.current = editor.getHTML();
      pendingContent.current = null;
    }
  }, [editor]);

  // ── back navigation ───────────────────────────────────────────────────────
  const goBack = () => {
    if (isDirty) {
      if (!window.confirm('You have unsaved changes. Leave without saving?')) return;
    }
    navigate(-1);
  };

  // ── render: loading ───────────────────────────────────────────────────────
  if (loading) {
    return (
      <div className="ne-page">
        <div className="ne-header">
          <button type="button" className="ne-back-btn" onClick={() => navigate(-1)} aria-label="Go back">
            ‹
          </button>
        </div>
        <Skeleton />
      </div>
    );
  }

  // ── render: error / 404 ───────────────────────────────────────────────────
  if (loadError) {
    return (
      <div className="ne-page">
        <div className="ne-header">
          <button type="button" className="ne-back-btn" onClick={() => navigate(-1)} aria-label="Go back">
            ‹
          </button>
        </div>
        <div className="ne-error-state">
          <span style={{ fontSize: 52 }}>⚠️</span>
          <h2 style={{ margin: 0, color: 'var(--ink)' }}>Couldn't load this note</h2>
          <p style={{ opacity: 0.8, color: 'var(--ink)' }}>{loadError}</p>
          <button className="pill" onClick={() => navigate(-1)}>← Go Back</button>
        </div>
      </div>
    );
  }

  // ── render: uploaded-file note ────────────────────────────────────────────
  if (note?.file_url) {
    return (
      <div className="ne-page">
        <div className="ne-header">
          <button type="button" className="ne-back-btn" onClick={goBack} aria-label="Go back">‹</button>
          <span style={{ fontWeight: 800, fontSize: 17, color: 'var(--ink)', flex: 1 }}>{note.title}</span>
        </div>
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 16 }}>
          <span style={{ fontSize: 56 }}>📄</span>
          <p style={{ fontWeight: 700, fontSize: 17, color: 'var(--ink)' }}>{note.file_name ?? 'Attached document'}</p>
          <a href={note.file_url} target="_blank" rel="noreferrer" className="pill">
            Open Attached Document
          </a>
        </div>
      </div>
    );
  }

  // ── render: editor ────────────────────────────────────────────────────────
  return (
    <div className="ne-page">
      {/* Header */}
      <div className="ne-header">
        <button type="button" className="ne-back-btn" onClick={goBack} aria-label="Go back">‹</button>

        <input
          type="text"
          className="ne-title-input"
          value={title}
          onChange={handleTitleChange}
          placeholder="Untitled Note"
          aria-label="Note title"
          maxLength={150}
        />

        {/* Save status */}
        {saveStatus !== 'idle' && (
          <span
            className={`ne-save-status ${saveStatus}`}
            onClick={saveStatus === 'error' ? doSave : undefined}
            role={saveStatus === 'error' ? 'button' : undefined}
            title={saveStatus === 'error' ? 'Click to retry saving' : undefined}
          >
            {saveStatus === 'saving' && '● Saving…'}
            {saveStatus === 'saved'  && '✓ Saved'}
            {saveStatus === 'error'  && '⚠ Failed – Retry'}
          </span>
        )}
      </div>

      {/* Sticky Toolbar */}
      <NoteToolbar editor={editor} />

      {/* Editor body */}
      <div className="ne-body">
        <div className="ne-layout">
          <div
            className="ne-paper"
            style={paperStyle(note?.paper ?? 'plain', note?.color ?? 'white')}
          >
            <EditorContent editor={editor} />
          </div>
          <NoteSideTools editor={editor} />
        </div>
      </div>
    </div>
  );
}
