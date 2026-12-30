import React, { useState, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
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

  const [menu, setMenu] = useState<{ kind: 'text' | 'mark'; x: number; y: number } | null>(null);
  const timer = useRef<number>(undefined);
  const keep = () => window.clearTimeout(timer.current);
  const closeSoon = () => { timer.current = window.setTimeout(() => setMenu(null), 250); };
  const show = (kind: 'text' | 'mark', el: HTMLElement) => {
    keep();
    if (!editor?.isEditable) return;
    const r = el.getBoundingClientRect();
    setMenu({ kind, x: Math.max(8, Math.min(r.left, window.innerWidth - 196)), y: r.bottom + 4 });
  };

  if (!editor) return null;

  const activeColor = editor.getAttributes('textStyle').color;
  const icon = (kind: 'text' | 'mark', label: string, glyph: string, bar: string) => (
    <button type="button" className="ne-tool-btn ne-color-btn" aria-label={label} title={label}
      disabled={!editor.isEditable} onMouseDown={e => e.preventDefault()}
      onMouseEnter={e => show(kind, e.currentTarget)} onMouseLeave={closeSoon}
      onClick={e => show(kind, e.currentTarget)}>
      <span>{glyph}</span>
      <i style={{ background: bar }} />
    </button>
  );
  const isText = menu?.kind === 'text';

  return (
    <>
      {icon('text', 'Text colour', 'A', activeColor || '#000')}
      {icon('mark', 'Highlight colour', '\u{1F58D}', pen || 'transparent')}
      {menu && createPortal(
        <div className="ne-color-pop" style={{ left: menu.x, top: menu.y }}
          onMouseEnter={keep} onMouseLeave={closeSoon} onMouseDown={e => e.preventDefault()}>
          <button type="button" className="ne-color-none"
            onClick={() => {
              if (isText) editor.chain().focus().unsetColor().run();
              else { setPen(null); editor.chain().focus().unsetHighlight().run(); }
              setMenu(null);
            }}>
            {isText ? 'Default colour' : 'No highlight'}
          </button>
          <div className="ne-color-grid">
            {(isText ? TEXT_COLORS : HIGHLIGHT_COLORS).map(color => (
              <button key={color} type="button" title={color} aria-label={color}
                className={(isText ? activeColor : pen) === color ? 'active' : ''}
                style={{ background: color }}
                onClick={() => {
                  if (isText) editor.chain().focus().setColor(color).run();
                  else pickPen(color);
                  setMenu(null);
                }} />
            ))}
          </div>
        </div>, document.body)}
    </>
  );
}
