import React, { useState, useEffect } from 'react';
import type { Editor } from '@tiptap/react';

export interface NoteSideToolsProps {
  editor: Editor | null;
}

const TEXT_COLORS = [
  '#000000', '#6b7280', '#dc2626', '#ea580c',
  '#16a34a', '#1d4ed8', '#7c3aed', '#db2777',
];

const HIGHLIGHT_COLORS = [
  '#fef08a', '#bbf7d0', '#bfdbfe', '#fecaca',
  '#e9d5ff', '#fed7aa', '#cffafe', '#f1f5f9',
];

export default function NoteSideTools({ editor }: NoteSideToolsProps) {
  const [, forceUpdate] = useState({});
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

  if (!editor) return null;

  const activeColor = editor.getAttributes('textStyle').color;
  return (
    <aside className="ne-side-tools" aria-label="Text styling panel">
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
              disabled={editor.state.selection.empty}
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

    </aside>
  );
}