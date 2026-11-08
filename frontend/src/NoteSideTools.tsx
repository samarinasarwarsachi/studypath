import React, { useState, useEffect, useRef } from 'react';
import type { Editor } from '@tiptap/react';

export interface NoteSideToolsProps {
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

export default function NoteSideTools({ editor }: NoteSideToolsProps) {
  const [, forceUpdate] = useState({});
  const [linkUrl, setLinkUrl] = useState('');
  const [linkError, setLinkError] = useState('');
  const linkInputRef = useRef<HTMLInputElement>(null);
  const lastSelectionRef = useRef<{ from: number; to: number } | null>(null);

  useEffect(() => {
    if (!editor) return;
    const onTx = () => forceUpdate({});
    const onSel = () => {
      forceUpdate({});
      const { from, to } = editor.state.selection;
      if (from !== to) {
        lastSelectionRef.current = { from, to };
      }
    };
    editor.on('transaction', onTx);
    editor.on('selectionUpdate', onSel);
    return () => {
      editor.off('transaction', onTx);
      editor.off('selectionUpdate', onSel);
    };
  }, [editor]);

  // Keep link input in sync with editor selection
  useEffect(() => {
    if (editor) {
      const activeHref = editor.getAttributes('link').href || '';
      setLinkUrl(activeHref);
      setLinkError('');
    }
  }, [editor?.state.selection]);

  // Ctrl/Cmd+K shortcut to focus link input in the side panel
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && (e.key === 'k' || e.key === 'K')) {
        e.preventDefault();
        linkInputRef.current?.focus();
        linkInputRef.current?.select();
      }
    };
    window.addEventListener('keydown', onKeyDown, { capture: true });
    return () => window.removeEventListener('keydown', onKeyDown, { capture: true });
  }, []);

  if (!editor) return null;

  const activeColor = editor.getAttributes('textStyle').color;
  const isLinkActive = editor.isActive('link');

  const handleApplyLink = () => {
    const trimmed = linkUrl.trim();
    if (!trimmed) {
      if (isLinkActive) {
        editor.chain().focus().unsetLink().run();
      }
      return;
    }

    let urlToTest = trimmed;
    if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
      urlToTest = 'https://' + trimmed;
    }

    try {
      const parsed = new URL(urlToTest);
      if (!['http:', 'https:', 'mailto:'].includes(parsed.protocol)) {
        setLinkError('Only http, https and mailto allowed');
        return;
      }
    } catch {
      setLinkError('Invalid URL');
      return;
    }

    const sel = lastSelectionRef.current;
    if (sel && sel.from !== sel.to) {
      editor
        .chain()
        .focus()
        .setTextSelection(sel)
        .setLink({
          href: urlToTest,
          target: '_blank',
          rel: 'noopener noreferrer',
        })
        .run();
      lastSelectionRef.current = null;
    } else if (isLinkActive) {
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
      editor
        .chain()
        .focus()
        .insertContent({
          type: 'text',
          text: urlToTest,
          marks: [{
            type: 'link',
            attrs: {
              href: urlToTest,
              target: '_blank',
              rel: 'noopener noreferrer',
            },
          }],
        })
        .run();
    }

    setLinkError('');
  };

  const handleRemoveLink = () => {
    editor.chain().focus().unsetLink().run();
    setLinkUrl('');
    setLinkError('');
  };

  return (
    <aside className="ne-side-tools" aria-label="Text styling & links panel">
      {/* Text Colour */}
      <div className="ne-side-card">
        <div className="ne-side-card-head">
          <span className="ne-side-card-title">Text Colour</span>
          {activeColor && (
            <span
              className="ne-side-swatch-indicator"
              style={{ backgroundColor: activeColor }}
              title={`Current: ${activeColor}`}
            />
          )}
        </div>
        <div className="ne-side-palette-grid">
          {TEXT_COLORS.map(c => (
            <button
              key={c}
              type="button"
              className={`ne-side-swatch ${activeColor === c ? 'active' : ''}`}
              style={{ backgroundColor: c }}
              onClick={() => editor.chain().focus().setColor(c).run()}
              aria-label={`Text color ${c}`}
              title={c}
            />
          ))}
        </div>
        <button
          type="button"
          className="ne-side-clear-btn"
          onClick={() => editor.chain().focus().unsetColor().run()}
          aria-label="Clear text colour"
        >
          Clear colour
        </button>
      </div>

      {/* Highlight Colour */}
      <div className="ne-side-card">
        <div className="ne-side-card-head">
          <span className="ne-side-card-title">Highlight</span>
        </div>
        <div className="ne-side-palette-grid">
          {HIGHLIGHT_COLORS.map(c => (
            <button
              key={c}
              type="button"
              className={`ne-side-swatch ${editor.isActive('highlight', { color: c }) ? 'active' : ''}`}
              style={{ backgroundColor: c }}
              onClick={() => editor.chain().focus().setHighlight({ color: c }).run()}
              aria-label={`Highlight ${c}`}
              title={c}
            />
          ))}
        </div>
        <button
          type="button"
          className="ne-side-clear-btn"
          onClick={() => editor.chain().focus().unsetHighlight().run()}
          aria-label="Clear highlight"
        >
          Clear highlight
        </button>
      </div>

      {/* Link */}
      <div className="ne-side-card">
        <div className="ne-side-card-head">
          <span className="ne-side-card-title">Link</span>
          {isLinkActive && <span className="ne-side-badge">Active</span>}
        </div>
        <input
          ref={linkInputRef}
          type="text"
          className="ne-side-input"
          placeholder="https://example.com"
          value={linkUrl}
          onChange={e => {
            setLinkUrl(e.target.value);
            setLinkError('');
          }}
          onKeyDown={e => {
            if (e.key === 'Enter') {
              e.preventDefault();
              handleApplyLink();
            }
          }}
          aria-label="Link URL"
        />
        {linkError && <div className="ne-side-error">{linkError}</div>}
        <div className="ne-side-btn-row">
          <button
            type="button"
            className="ne-side-btn primary"
            onClick={handleApplyLink}
            aria-label="Apply link"
          >
            Apply
          </button>
          {isLinkActive && (
            <button
              type="button"
              className="ne-side-btn danger"
              onClick={handleRemoveLink}
              aria-label="Remove link"
            >
              Remove
            </button>
          )}
        </div>
      </div>
    </aside>
  );
}
