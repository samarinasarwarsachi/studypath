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

const penCursor = (color: string) => {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" stroke="#222" stroke-width="1.5" stroke-linejoin="round"><path fill="${color}" d="M3 21l1-5L15 5l4 4L8 20z"/><path fill="#555" d="M15 5l2-2 4 4-2 2z"/></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}") 3 21, text`;
};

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

  // Highlighter pen: pick a colour, then every selection gets highlighted
  const [pen, setPen] = useState<string | null>(null);
  useEffect(() => {
    if (!editor || !pen) return;
    const dom = editor.view.dom;
    let started = false; // true if the drag began inside the note
    const down = (e: PointerEvent) => { started = dom.contains(e.target as Node); };
    const up = () => {
      if (!started) return;
      started = false;
      window.setTimeout(() => { // wait until the editor has the final selection
        if (editor.isDestroyed || !editor.isEditable) return;
        const { empty, to } = editor.state.selection;
        if (!empty) editor.chain().setHighlight({ color: pen }).setTextSelection(to).run();
      }, 10);
    };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') setPen(null); };
    dom.style.cursor = penCursor(pen);
    document.addEventListener('pointerdown', down);
    document.addEventListener('pointerup', up);
    document.addEventListener('keydown', key);
    return () => {
      dom.style.cursor = '';
      document.removeEventListener('pointerdown', down);
      document.removeEventListener('pointerup', up);
      document.removeEventListener('keydown', key);
    };
  }, [editor, pen]);

  const pickPen = (color: string) => {
    if (pen === color) { setPen(null); return; }
    setPen(color);
    if (!editor?.state.selection.empty) editor?.chain().focus().setHighlight({ color }).run();
  };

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
              className={`ne-side-swatch ${pen === c ? 'active' : ''}`}
              style={{ backgroundColor: c }}
              onMouseDown={e => e.preventDefault()}
              onClick={() => pickPen(c)}
              aria-pressed={pen === c}
              aria-label={`Highlight ${c}`}
              title={c}
            />
          ))}
        </div>
        <button
          type="button"
          className="ne-side-clear-btn"
          onClick={() => { setPen(null); editor.chain().focus().unsetHighlight().run(); }}
          aria-label="Clear highlight"
        >
          Clear highlight
        </button>
      </div>

    </aside>
  );
}