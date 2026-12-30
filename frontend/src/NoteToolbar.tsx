import React, { useState, useEffect, useRef } from 'react';
import type { Editor } from '@tiptap/react';

export interface NoteToolbarProps {
  editor: Editor | null;
  /** Called with image File objects chosen by the user (file picker, drag, paste). */
  onImageUpload?: (files: File[]) => void;
  /** Inserts the signed-in user's existing profile photo by file ID. */
  onInsertProfilePhoto?: () => void;
}

export default function NoteToolbar({ editor, onImageUpload, onInsertProfilePhoto }: NoteToolbarProps) {
  const [, forceUpdate] = useState({});
  const [fontSizeInput, setFontSizeInput] = useState<string>('16');
  const imgInputRef = useRef<HTMLInputElement>(null);

  // Re-render toolbar when editor state/selection changes
  useEffect(() => {
    if (!editor) return;
    const onTx = () => forceUpdate({});
    editor.on('transaction', onTx);
    editor.on('selectionUpdate', onTx);
    return () => {
      editor.off('transaction', onTx);
      editor.off('selectionUpdate', onTx);
    };
  }, [editor]);

  // Sync font size input with selection
  useEffect(() => {
    if (!editor) return;
    const raw = editor.getAttributes('textStyle').fontSize || '';
    const m = String(raw).match(/\d+/);
    setFontSizeInput(m ? m[0] : (raw === 'small' ? '12' : raw === 'large' ? '24' : '16'));
  }, [editor?.state.selection]);

  if (!editor) {
    return <div className="ne-toolbar" role="toolbar" aria-label="Editor toolbar" />;
  }

  // Heading / block level
  // Sizes used when a "heading" is applied to only part of a line
  const INLINE_SIZES: Record<string, string> = { h1: '32px', h2: '24px', h3: '20px' };
  const inlineLevel = Object.keys(INLINE_SIZES).find(
    key => INLINE_SIZES[key] === editor.getAttributes('textStyle').fontSize
  );

  const currentBlock =
    editor.isActive('heading', { level: 1 }) ? 'h1' :
    editor.isActive('heading', { level: 2 }) ? 'h2' :
    editor.isActive('heading', { level: 3 }) ? 'h3' :
    inlineLevel && editor.isActive('bold') ? inlineLevel :
    'p';

  const handleBlockChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const val = e.target.value;
    const { empty, from, to, $from, $to } = editor.state.selection;
    const partOfLine =
      !empty &&
      $from.parent.type.name === 'paragraph' &&
      $from.sameParent($to) &&
      (from > $from.start() || to < $from.end());

    if (partOfLine) {
      if (val === 'p') editor.chain().focus().unsetFontSize().unsetBold().run();
      else editor.chain().focus().setFontSize(INLINE_SIZES[val]).setBold().run();
      return;
    }

    if (val === 'h1') editor.chain().focus().toggleHeading({ level: 1 }).run();
    else if (val === 'h2') editor.chain().focus().toggleHeading({ level: 2 }).run();
    else if (val === 'h3') editor.chain().focus().toggleHeading({ level: 3 }).run();
    else editor.chain().focus().setParagraph().run();
  };

  // Font size stepper handlers: decrease/increase by 1, or type any number
  const applyFontSizeNumber = (valStr: string) => {
    let val = parseInt(valStr.trim(), 10);
    if (isNaN(val) || val < 6) val = 6;
    if (val > 120) val = 120;
    setFontSizeInput(String(val));
    if (val === 16) {
      editor.chain().focus().unsetFontSize().run();
    } else {
      editor.chain().focus().setFontSize(`${val}px`).run();
    }
  };

  const handleFontSizeMinus = () => {
    const current = parseInt(fontSizeInput, 10) || 16;
    const next = Math.max(6, current - 1);
    applyFontSizeNumber(String(next));
  };

  const handleFontSizePlus = () => {
    const current = parseInt(fontSizeInput, 10) || 16;
    const next = Math.min(120, current + 1);
    applyFontSizeNumber(String(next));
  };

  return (
    <div className="ne-toolbar-container">
      <div className="ne-toolbar" role="toolbar" aria-label="Editor toolbar">
        {/* Undo */}
        <button
          type="button"
          className="ne-tool-btn"
          onClick={() => editor.chain().focus().undo().run()}
          disabled={!editor.can().undo()}
          aria-label="Undo"
          title="Undo (Ctrl+Z)"
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M3 7v6h6" />
            <path d="M21 17a9 9 0 0 0-9-9 9 9 0 0 0-6 2.3L3 13" />
          </svg>
        </button>

        {/* Redo */}
        <button
          type="button"
          className="ne-tool-btn"
          onClick={() => editor.chain().focus().redo().run()}
          disabled={!editor.can().redo()}
          aria-label="Redo"
          title="Redo (Ctrl+Shift+Z)"
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M21 7v6h-6" />
            <path d="M3 17a9 9 0 0 1 9-9 9 9 0 0 1 6 2.3l3 2.7" />
          </svg>
        </button>

        <div className="ne-toolbar-sep" role="separator" />

        {/* Block dropdown */}
        <select
          className="ne-toolbar-select"
          value={currentBlock}
          onChange={handleBlockChange}
          aria-label="Block type"
          title="Block type"
        >
          <option value="p">Normal</option>
          <option value="h1">Heading 1</option>
          <option value="h2">Heading 2</option>
          <option value="h3">Heading 3</option>
        </select>

        <div className="ne-toolbar-sep" role="separator" />

        {/* Bold */}
        <button
          type="button"
          className={`ne-tool-btn ${editor.isActive('bold') ? 'active' : ''}`}
          onClick={() => editor.chain().focus().toggleBold().run()}
          aria-label="Bold"
          title="Bold (Ctrl+B)"
          aria-pressed={editor.isActive('bold')}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M6 4h8a4 4 0 0 1 4 4 4 4 0 0 1-4 4H6z" />
            <path d="M6 12h9a4 4 0 0 1 4 4 4 4 0 0 1-4 4H6z" />
          </svg>
        </button>

        {/* Italic */}
        <button
          type="button"
          className={`ne-tool-btn ${editor.isActive('italic') ? 'active' : ''}`}
          onClick={() => editor.chain().focus().toggleItalic().run()}
          aria-label="Italic"
          title="Italic (Ctrl+I)"
          aria-pressed={editor.isActive('italic')}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <line x1="19" y1="4" x2="10" y2="4" />
            <line x1="14" y1="20" x2="5" y2="20" />
            <line x1="15" y1="4" x2="9" y2="20" />
          </svg>
        </button>

        {/* Underline */}
        <button
          type="button"
          className={`ne-tool-btn ${editor.isActive('underline') ? 'active' : ''}`}
          onClick={() => editor.chain().focus().toggleUnderline().run()}
          aria-label="Underline"
          title="Underline (Ctrl+U)"
          aria-pressed={editor.isActive('underline')}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M6 3v7a6 6 0 0 0 12 0V3" />
            <line x1="4" y1="21" x2="20" y2="21" />
          </svg>
        </button>

        {/* Strikethrough */}
        <button
          type="button"
          className={`ne-tool-btn ${editor.isActive('strike') ? 'active' : ''}`}
          onClick={() => editor.chain().focus().toggleStrike().run()}
          aria-label="Strikethrough"
          title="Strikethrough"
          aria-pressed={editor.isActive('strike')}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M16 4H9a3 3 0 0 0-2.83 4" />
            <path d="M14 12a4 4 0 0 1 0 8H6" />
            <line x1="4" y1="12" x2="20" y2="12" />
          </svg>
        </button>

        <div className="ne-toolbar-sep" role="separator" />

        {/* Font Size Stepper: normal editor style with editable number and - / + buttons */}
        <div className="ne-fontsize-stepper" role="group" aria-label="Font size">
          <button
            type="button"
            className="ne-fontsize-btn"
            onClick={handleFontSizeMinus}
            aria-label="Decrease font size"
            title="Decrease font size by 1"
          >
            −
          </button>
          <input
            type="text"
            className="ne-fontsize-input"
            value={fontSizeInput}
            onChange={e => setFontSizeInput(e.target.value)}
            onKeyDown={e => {
              if (e.key === 'Enter') {
                e.preventDefault();
                applyFontSizeNumber(fontSizeInput);
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                handleFontSizePlus();
              } else if (e.key === 'ArrowDown') {
                e.preventDefault();
                handleFontSizeMinus();
              }
            }}
            onBlur={() => applyFontSizeNumber(fontSizeInput)}
            aria-label="Font size"
            title="Font size (type a number and press Enter)"
          />
          <button
            type="button"
            className="ne-fontsize-btn"
            onClick={handleFontSizePlus}
            aria-label="Increase font size"
            title="Increase font size by 1"
          >
            +
          </button>
        </div>

        <div className="ne-toolbar-sep" role="separator" />

        {/* Text Align: left, centre, right, justify */}
        <button
          type="button"
          className={`ne-tool-btn ${editor.isActive({ textAlign: 'left' }) ? 'active' : ''}`}
          onClick={() => editor.chain().focus().setTextAlign('left').run()}
          aria-label="Align left"
          title="Align left"
          aria-pressed={editor.isActive({ textAlign: 'left' })}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <line x1="21" y1="6" x2="3" y2="6" />
            <line x1="15" y1="12" x2="3" y2="12" />
            <line x1="17" y1="18" x2="3" y2="18" />
          </svg>
        </button>

        <button
          type="button"
          className={`ne-tool-btn ${editor.isActive({ textAlign: 'center' }) ? 'active' : ''}`}
          onClick={() => editor.chain().focus().setTextAlign('center').run()}
          aria-label="Align centre"
          title="Align centre"
          aria-pressed={editor.isActive({ textAlign: 'center' })}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <line x1="18" y1="6" x2="6" y2="6" />
            <line x1="21" y1="12" x2="3" y2="12" />
            <line x1="18" y1="18" x2="6" y2="18" />
          </svg>
        </button>

        <button
          type="button"
          className={`ne-tool-btn ${editor.isActive({ textAlign: 'right' }) ? 'active' : ''}`}
          onClick={() => editor.chain().focus().setTextAlign('right').run()}
          aria-label="Align right"
          title="Align right"
          aria-pressed={editor.isActive({ textAlign: 'right' })}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <line x1="21" y1="6" x2="3" y2="6" />
            <line x1="21" y1="12" x2="9" y2="12" />
            <line x1="21" y1="18" x2="7" y2="18" />
          </svg>
        </button>

        <button
          type="button"
          className={`ne-tool-btn ${editor.isActive({ textAlign: 'justify' }) ? 'active' : ''}`}
          onClick={() => editor.chain().focus().setTextAlign('justify').run()}
          aria-label="Justify"
          title="Justify"
          aria-pressed={editor.isActive({ textAlign: 'justify' })}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <line x1="3" y1="6" x2="21" y2="6" />
            <line x1="3" y1="10" x2="21" y2="10" />
            <line x1="3" y1="14" x2="21" y2="14" />
            <line x1="3" y1="18" x2="21" y2="18" />
          </svg>
        </button>

        <div className="ne-toolbar-sep" role="separator" />

        {/* Bullet List */}
        <button
          type="button"
          className={`ne-tool-btn ${editor.isActive('bulletList') ? 'active' : ''}`}
          onClick={() => editor.chain().focus().toggleBulletList().run()}
          aria-label="Bullet list"
          title="Bullet list"
          aria-pressed={editor.isActive('bulletList')}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <line x1="9" y1="6" x2="20" y2="6" />
            <line x1="9" y1="12" x2="20" y2="12" />
            <line x1="9" y1="18" x2="20" y2="18" />
            <circle cx="4" cy="6" r="2" fill="currentColor" stroke="none" />
            <circle cx="4" cy="12" r="2" fill="currentColor" stroke="none" />
            <circle cx="4" cy="18" r="2" fill="currentColor" stroke="none" />
          </svg>
        </button>

        {/* Ordered List */}
        <button
          type="button"
          className={`ne-tool-btn ${editor.isActive('orderedList') ? 'active' : ''}`}
          onClick={() => editor.chain().focus().toggleOrderedList().run()}
          aria-label="Numbered list"
          title="Numbered list"
          aria-pressed={editor.isActive('orderedList')}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <line x1="10" y1="6" x2="21" y2="6" />
            <line x1="10" y1="12" x2="21" y2="12" />
            <line x1="10" y1="18" x2="21" y2="18" />
            <path d="M4 6h1v4" />
            <path d="M4 10h2" />
            <path d="M6 18H4c0-1 2-2 2-3s-1-1.5-2-1" />
          </svg>
        </button>

        {/* Task List */}
        <button
          type="button"
          className={`ne-tool-btn ${editor.isActive('taskList') ? 'active' : ''}`}
          onClick={() => editor.chain().focus().toggleTaskList().run()}
          aria-label="Task list"
          title="Task list"
          aria-pressed={editor.isActive('taskList')}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <rect x="3" y="5" width="6" height="6" rx="1" />
            <path d="m5 8 1 1 2-2" />
            <line x1="13" y1="8" x2="21" y2="8" />
            <rect x="3" y="14" width="6" height="6" rx="1" />
            <line x1="13" y1="17" x2="21" y2="17" />
          </svg>
        </button>

        <div className="ne-toolbar-sep" role="separator" />

        {/* Blockquote */}
        <button
          type="button"
          className={`ne-tool-btn ${editor.isActive('blockquote') ? 'active' : ''}`}
          onClick={() => editor.chain().focus().toggleBlockquote().run()}
          aria-label="Blockquote"
          title="Blockquote"
          aria-pressed={editor.isActive('blockquote')}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M3 21c3 0 7-1 7-8V5c0-1.25-.75-2-2-2H4c-1.25 0-2 .75-2 2v6c0 1.25.75 2 2 2h4c0 4-2 6-5 7z" />
            <path d="M15 21c3 0 7-1 7-8V5c0-1.25-.75-2-2-2h-4c-1.25 0-2 .75-2 2v6c0 1.25.75 2 2 2h4c0 4-2 6-5 7z" />
          </svg>
        </button>

        {/* Horizontal Rule */}
        <button
          type="button"
          className="ne-tool-btn"
          onClick={() => editor.chain().focus().setHorizontalRule().run()}
          aria-label="Horizontal rule"
          title="Horizontal rule"
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <line x1="3" y1="12" x2="21" y2="12" strokeWidth="3" />
          </svg>
        </button>

        {/* Inline Code */}
        <button
          type="button"
          className={`ne-tool-btn ${editor.isActive('code') ? 'active' : ''}`}
          onClick={() => editor.chain().focus().toggleCode().run()}
          aria-label="Inline code"
          title="Inline code"
          aria-pressed={editor.isActive('code')}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <polyline points="16 18 22 12 16 6" />
            <polyline points="8 6 2 12 8 18" />
          </svg>
        </button>

        {/* Code Block */}
        <button
          type="button"
          className={`ne-tool-btn ${editor.isActive('codeBlock') ? 'active' : ''}`}
          onClick={() => editor.chain().focus().toggleCodeBlock().run()}
          aria-label="Code block"
          title="Code block"
          aria-pressed={editor.isActive('codeBlock')}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <rect x="2" y="4" width="20" height="16" rx="2" />
            <path d="m8 10-2 2 2 2" />
            <path d="m16 10 2 2-2 2" />
            <line x1="12" y1="9" x2="11" y2="15" />
          </svg>
        </button>

        {/* Table (inserts 3x3 table with header row) */}
        <button
          type="button"
          className={`ne-tool-btn ${editor.isActive('table') ? 'active' : ''}`}
          onClick={() => {
            editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run();
          }}
          aria-label="Insert table"
          title="Insert 3x3 table with header row"
          aria-pressed={editor.isActive('table')}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <rect x="3" y="3" width="18" height="18" rx="2" />
            <path d="M3 9h18" />
            <path d="M3 15h18" />
            <path d="M9 3v18" />
            <path d="M15 3v18" />
          </svg>
        </button>

        <div className="ne-toolbar-sep" role="separator" />

        {/* Insert Image (file picker; drag-drop and paste are handled by NoteEditor) */}
        {onImageUpload && (
          <>
            {/* Hidden file input */}
            <input
              ref={imgInputRef}
              type="file"
              accept="image/png,image/jpeg,image/gif,image/webp"
              multiple
              style={{ display: 'none' }}
              aria-hidden="true"
              tabIndex={-1}
              onChange={e => {
                const files = [...(e.target.files ?? [])];
                if (files.length) onImageUpload(files);
                // Reset so the same file can be re-selected if needed
                e.target.value = '';
              }}
            />
            <button
              type="button"
              className="ne-tool-btn"
              onClick={() => imgInputRef.current?.click()}
              aria-label="Insert image"
              title="Insert image (PNG / JPEG / GIF / WebP, max 15 MiB)"
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <rect x="3" y="3" width="18" height="18" rx="2"/>
                <circle cx="8.5" cy="8.5" r="1.5"/>
                <polyline points="21 15 16 10 5 21"/>
              </svg>
            </button>
          </>
        )}
        {onInsertProfilePhoto && (
          <button
            type="button"
            className="ne-tool-btn"
            onClick={onInsertProfilePhoto}
            aria-label="Insert profile photo"
            title="Insert your existing profile photo into this note"
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <circle cx="12" cy="8" r="4" />
              <path d="M5 21a7 7 0 0 1 14 0" />
            </svg>
          </button>
        )}

        {/* Clear Formatting */}
        <button
          type="button"
          className="ne-tool-btn"
          onClick={() => {
            editor
              .chain()
              .focus()
              .clearNodes()
              .unsetAllMarks()
              .unsetColor()
              .unsetHighlight()
              .unsetFontSize()
              .unsetLink()
              .run();
          }}
          aria-label="Clear formatting"
          title="Clear formatting"
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M4 7h16" />
            <path d="M10 7v13" />
            <path d="m15 15 5 5m0-5-5 5" />
          </svg>
        </button>
      </div>
    </div>
  );
}
