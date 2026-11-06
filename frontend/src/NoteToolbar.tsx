import React, { useState, useEffect, useRef } from 'react';
import type { Editor } from '@tiptap/react';

export interface NoteToolbarProps {
  editor: Editor | null;
}

const TEXT_COLORS = [
  '#000000', '#374151', '#4b5563', '#6b7280',
  '#dc2626', '#ea580c', '#d97706', '#16a34a',
  '#0284c7', '#2563eb', '#7c3aed', '#db2777',
];

const HIGHLIGHT_COLORS = [
  '#fef08a', '#bbf7d0', '#bfdbfe', '#fecaca',
  '#e9d5ff', '#fed7aa', '#cffafe', '#f1f5f9',
];

export default function NoteToolbar({ editor }: NoteToolbarProps) {
  const [, forceUpdate] = useState({});
  const [colorOpen, setColorOpen] = useState(false);
  const [highlightOpen, setHighlightOpen] = useState(false);
  const [linkOpen, setLinkOpen] = useState(false);
  const [linkUrl, setLinkUrl] = useState('');
  const [linkError, setLinkError] = useState('');
  const [selectedTextPreview, setSelectedTextPreview] = useState('');
  const [fontSizeInput, setFontSizeInput] = useState<string>('16');

  const colorAnchorRef = useRef<HTMLDivElement>(null);
  const highlightAnchorRef = useRef<HTMLDivElement>(null);
  const linkAnchorRef = useRef<HTMLDivElement>(null);
  const linkInputRef = useRef<HTMLInputElement>(null);
  const savedRangeRef = useRef<{ from: number; to: number } | null>(null);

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

  // Click outside to close popovers
  useEffect(() => {
    if (!colorOpen && !highlightOpen && !linkOpen) return;
    const onDocClick = (e: MouseEvent) => {
      const target = e.target as Node;
      if (colorOpen && colorAnchorRef.current && !colorAnchorRef.current.contains(target)) {
        setColorOpen(false);
      }
      if (highlightOpen && highlightAnchorRef.current && !highlightAnchorRef.current.contains(target)) {
        setHighlightOpen(false);
      }
      if (linkOpen && linkAnchorRef.current && !linkAnchorRef.current.contains(target)) {
        setLinkOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setColorOpen(false);
        setHighlightOpen(false);
        setLinkOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [colorOpen, highlightOpen, linkOpen]);

  const openLinkDialog = () => {
    if (!editor) return;
    const { from, to } = editor.state.selection;
    savedRangeRef.current = { from, to };
    const selText = editor.state.doc.textBetween(from, to, ' ').trim();
    setSelectedTextPreview(selText);

    const activeHref = editor.getAttributes('link').href || '';
    if (activeHref) {
      setLinkUrl(activeHref);
    } else if (selText && /^(https?:\/\/|www\.)/i.test(selText)) {
      setLinkUrl(selText);
    } else {
      setLinkUrl('');
    }
    setLinkError('');
    setLinkOpen(true);
    setColorOpen(false);
    setHighlightOpen(false);
  };

  // Global Ctrl/Cmd+K shortcut for link popover
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && (e.key === 'k' || e.key === 'K')) {
        e.preventDefault();
        if (linkOpen) {
          setLinkOpen(false);
        } else {
          openLinkDialog();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown, { capture: true });
    return () => window.removeEventListener('keydown', onKeyDown, { capture: true });
  }, [linkOpen, editor]);

  // When link popover opens, focus input
  useEffect(() => {
    if (linkOpen) {
      setTimeout(() => {
        linkInputRef.current?.focus();
        linkInputRef.current?.select();
      }, 50);
    }
  }, [linkOpen]);

  if (!editor) {
    return <div className="ne-toolbar" role="toolbar" aria-label="Editor toolbar" />;
  }

  // Heading / block level
  const currentBlock =
    editor.isActive('heading', { level: 1 }) ? 'h1' :
    editor.isActive('heading', { level: 2 }) ? 'h2' :
    editor.isActive('heading', { level: 3 }) ? 'h3' :
    'p';

  const handleBlockChange = (e: React.ChangeEvent<HTMLSelectElement>) => {
    const val = e.target.value;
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

  const canIndent = editor.can().sinkListItem('listItem') || editor.can().sinkListItem('taskItem');
  const canOutdent = editor.can().liftListItem('listItem') || editor.can().liftListItem('taskItem');

  const handleIndent = () => {
    if (editor.can().sinkListItem('listItem')) {
      editor.chain().focus().sinkListItem('listItem').run();
    } else if (editor.can().sinkListItem('taskItem')) {
      editor.chain().focus().sinkListItem('taskItem').run();
    }
  };

  const handleOutdent = () => {
    if (editor.can().liftListItem('listItem')) {
      editor.chain().focus().liftListItem('listItem').run();
    } else if (editor.can().liftListItem('taskItem')) {
      editor.chain().focus().liftListItem('taskItem').run();
    }
  };

  const handleApplyLink = () => {
    const trimmed = linkUrl.trim();
    if (!trimmed) {
      if (editor.isActive('link')) {
        editor.chain().focus().unsetLink().run();
      }
      setLinkOpen(false);
      return;
    }

    let urlToTest = trimmed;
    if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
      urlToTest = 'https://' + trimmed;
    }

    try {
      const parsed = new URL(urlToTest);
      if (!['http:', 'https:', 'mailto:'].includes(parsed.protocol)) {
        setLinkError('Only http, https and mailto links are allowed');
        return;
      }
    } catch {
      setLinkError('Invalid URL');
      return;
    }

    const range = savedRangeRef.current;
    if (range && range.from !== range.to) {
      // User selected text: convert selected text into a link (Google Docs style)
      editor
        .chain()
        .focus()
        .setTextSelection(range)
        .setLink({
          href: urlToTest,
          target: '_blank',
          rel: 'noopener noreferrer',
        })
        .run();
    } else if (editor.isActive('link')) {
      // Cursor is on existing link: update it
      editor
        .chain()
        .focus()
        .extendMarkRange('link')
        .setLink({
          href: urlToTest,
          target: '_blank',
          rel: 'noopener noreferrer',
        })
        .run();
    } else {
      // No text selected: insert clickable URL
      editor
        .chain()
        .focus()
        .insertContent({
          type: 'text',
          text: urlToTest,
          marks: [
            {
              type: 'link',
              attrs: {
                href: urlToTest,
                target: '_blank',
                rel: 'noopener noreferrer',
              },
            },
          ],
        })
        .run();
    }

    setLinkOpen(false);
  };

  const handleRemoveLink = () => {
    editor.chain().focus().unsetLink().run();
    setLinkOpen(false);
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

      {/* Text Colour */}
      <div className="ne-popover-anchor" ref={colorAnchorRef}>
        <button
          type="button"
          className={`ne-tool-btn ${editor.getAttributes('textStyle').color ? 'active' : ''}`}
          onClick={() => { setColorOpen(v => !v); setHighlightOpen(false); setLinkOpen(false); }}
          aria-label="Text colour"
          title="Text colour"
          aria-haspopup="dialog"
          aria-expanded={colorOpen}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="m4 16 7-13 7 13" />
            <path d="M6 12h10" />
            <line x1="3" y1="20" x2="19" y2="20" strokeWidth="3" />
          </svg>
        </button>
        {colorOpen && (
          <div className="ne-palette-popover" role="dialog" aria-label="Text colour palette">
            <div className="ne-palette-grid">
              {TEXT_COLORS.map(c => (
                <button
                  key={c}
                  type="button"
                  className="ne-swatch-btn"
                  style={{ backgroundColor: c }}
                  onClick={() => {
                    editor.chain().focus().setColor(c).run();
                    setColorOpen(false);
                  }}
                  aria-label={`Color ${c}`}
                />
              ))}
            </div>
            <button
              type="button"
              className="ne-palette-clear-btn"
              onClick={() => {
                editor.chain().focus().unsetColor().run();
                setColorOpen(false);
              }}
              aria-label="Clear text colour"
            >
              Clear colour
            </button>
          </div>
        )}
      </div>

      {/* Highlight Colour */}
      <div className="ne-popover-anchor" ref={highlightAnchorRef}>
        <button
          type="button"
          className={`ne-tool-btn ${editor.isActive('highlight') ? 'active' : ''}`}
          onClick={() => { setHighlightOpen(v => !v); setColorOpen(false); setLinkOpen(false); }}
          aria-label="Highlight colour"
          title="Highlight colour"
          aria-haspopup="dialog"
          aria-expanded={highlightOpen}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="m9 11-6 6v3h3l6-6" />
            <path d="m22 12-4.6 4.6a2 2 0 0 1-2.8 0l-5.2-5.2a2 2 0 0 1 0-2.8L14 4" />
          </svg>
        </button>
        {highlightOpen && (
          <div className="ne-palette-popover" role="dialog" aria-label="Highlight colour palette">
            <div className="ne-palette-grid">
              {HIGHLIGHT_COLORS.map(c => (
                <button
                  key={c}
                  type="button"
                  className="ne-swatch-btn"
                  style={{ backgroundColor: c }}
                  onClick={() => {
                    editor.chain().focus().setHighlight({ color: c }).run();
                    setHighlightOpen(false);
                  }}
                  aria-label={`Highlight ${c}`}
                />
              ))}
            </div>
            <button
              type="button"
              className="ne-palette-clear-btn"
              onClick={() => {
                editor.chain().focus().unsetHighlight().run();
                setHighlightOpen(false);
              }}
              aria-label="Clear highlight colour"
            >
              Clear highlight
            </button>
          </div>
        )}
      </div>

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

      {/* Indent */}
      <button
        type="button"
        className="ne-tool-btn"
        onClick={handleIndent}
        disabled={!canIndent}
        aria-label="Indent"
        title="Indent"
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <line x1="3" y1="6" x2="21" y2="6" />
          <line x1="11" y1="12" x2="21" y2="12" />
          <line x1="11" y1="18" x2="21" y2="18" />
          <polyline points="3 10 7 14 3 18" />
        </svg>
      </button>

      {/* Outdent */}
      <button
        type="button"
        className="ne-tool-btn"
        onClick={handleOutdent}
        disabled={!canOutdent}
        aria-label="Outdent"
        title="Outdent"
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <line x1="3" y1="6" x2="21" y2="6" />
          <line x1="11" y1="12" x2="21" y2="12" />
          <line x1="11" y1="18" x2="21" y2="18" />
          <polyline points="7 10 3 14 7 18" />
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

      {/* Link (Google Docs style) */}
      <div className="ne-popover-anchor" ref={linkAnchorRef}>
        <button
          type="button"
          className={`ne-tool-btn ${editor.isActive('link') ? 'active' : ''}`}
          onMouseDown={e => e.preventDefault()}
          onClick={() => {
            if (linkOpen) {
              setLinkOpen(false);
            } else {
              openLinkDialog();
            }
          }}
          aria-label="Link"
          title="Link (Ctrl+K)"
          aria-haspopup="dialog"
          aria-expanded={linkOpen}
          aria-pressed={editor.isActive('link')}
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
            <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
          </svg>
        </button>
        {linkOpen && (
          <div className="ne-link-popover" role="dialog" aria-label="Link settings">
            <div className="ne-link-popover-title">
              {editor.isActive('link') ? 'Edit Link' : 'Add Link'}
            </div>

            {selectedTextPreview && !editor.isActive('link') && (
              <div className="ne-link-target-text" title={selectedTextPreview}>
                <span className="ne-link-target-label">Text:</span>{' '}
                <span className="ne-link-target-val">“{selectedTextPreview}”</span>
              </div>
            )}

            {editor.isActive('link') && editor.getAttributes('link').href && (
              <div className="ne-link-preview-row">
                <a
                  href={editor.getAttributes('link').href}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="ne-link-preview-anchor"
                  title="Open link in new tab"
                >
                  {editor.getAttributes('link').href} ↗
                </a>
              </div>
            )}

            <div className="ne-link-input-row">
              <input
                ref={linkInputRef}
                type="text"
                className="ne-link-input"
                placeholder="Paste or type a link (https://...)"
                value={linkUrl}
                onChange={e => { setLinkUrl(e.target.value); setLinkError(''); }}
                onKeyDown={e => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleApplyLink();
                  } else if (e.key === 'Escape') {
                    e.preventDefault();
                    setLinkOpen(false);
                  }
                }}
                aria-label="Link URL"
              />
            </div>
            {linkError && <div className="ne-link-error">{linkError}</div>}
            <div className="ne-link-actions">
              {editor.isActive('link') && (
                <button
                  type="button"
                  className="ne-link-btn danger"
                  onClick={handleRemoveLink}
                  aria-label="Remove link"
                >
                  Remove
                </button>
              )}
              <button
                type="button"
                className="ne-link-btn"
                onClick={() => setLinkOpen(false)}
                aria-label="Cancel link"
              >
                Cancel
              </button>
              <button
                type="button"
                className="ne-link-btn primary"
                onClick={handleApplyLink}
                aria-label="Apply link"
              >
                Apply
              </button>
            </div>
          </div>
        )}
      </div>

      <div className="ne-toolbar-sep" role="separator" />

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

      {/* Contextual Table Bar: shown whenever cursor is inside a table */}
      {editor.isActive('table') && (
        <div className="ne-table-context-bar" role="toolbar" aria-label="Table options">
          <span className="ne-table-tag">Table:</span>

          <div className="ne-table-group">
            <button
              type="button"
              className="ne-table-btn"
              onClick={() => editor.chain().focus().addRowBefore().run()}
              title="Add row above"
              aria-label="Add row above"
            >
              + Row Above
            </button>
            <button
              type="button"
              className="ne-table-btn"
              onClick={() => editor.chain().focus().addRowAfter().run()}
              title="Add row below"
              aria-label="Add row below"
            >
              + Row Below
            </button>
            <button
              type="button"
              className="ne-table-btn danger"
              onClick={() => editor.chain().focus().deleteRow().run()}
              title="Delete row"
              aria-label="Delete row"
            >
              Delete Row
            </button>
          </div>

          <div className="ne-toolbar-sep" role="separator" />

          <div className="ne-table-group">
            <button
              type="button"
              className="ne-table-btn"
              onClick={() => editor.chain().focus().addColumnBefore().run()}
              title="Add column left"
              aria-label="Add column left"
            >
              + Col Left
            </button>
            <button
              type="button"
              className="ne-table-btn"
              onClick={() => editor.chain().focus().addColumnAfter().run()}
              title="Add column right"
              aria-label="Add column right"
            >
              + Col Right
            </button>
            <button
              type="button"
              className="ne-table-btn danger"
              onClick={() => editor.chain().focus().deleteColumn().run()}
              title="Delete column"
              aria-label="Delete column"
            >
              Delete Col
            </button>
          </div>

          <div className="ne-toolbar-sep" role="separator" />

          <div className="ne-table-group">
            <button
              type="button"
              className="ne-table-btn"
              onClick={() => editor.chain().focus().toggleHeaderRow().run()}
              title="Toggle header row"
              aria-label="Toggle header row"
            >
              Header Row
            </button>
            <button
              type="button"
              className="ne-table-btn danger"
              onClick={() => editor.chain().focus().deleteTable().run()}
              title="Delete table"
              aria-label="Delete table"
            >
              Delete Table
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
