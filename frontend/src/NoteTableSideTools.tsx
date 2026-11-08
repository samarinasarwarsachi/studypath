import React, { useState, useEffect } from 'react';
import type { Editor } from '@tiptap/react';

export interface NoteTableSideToolsProps {
  editor: Editor | null;
}

export default function NoteTableSideTools({ editor }: NoteTableSideToolsProps) {
  const [, forceUpdate] = useState({});

  // Re-render when editor transaction or selection updates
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

  if (!editor || !editor.isActive('table')) {
    return null;
  }

  return (
    <aside className="ne-table-side-tools" aria-label="Table controls panel">
      <div className="ne-side-card">
        <div className="ne-side-card-head">
          <span className="ne-side-card-title">Table Tools</span>
          <span className="ne-side-badge">Editing</span>
        </div>

        {/* Rows controls */}
        <div className="ne-table-side-section">
          <span className="ne-table-side-subhead">Rows</span>
          <div className="ne-table-side-btn-grid">
            <button
              type="button"
              className="ne-side-btn"
              onClick={() => editor.chain().focus().addRowBefore().run()}
              title="Add row above"
            >
              + Row Above
            </button>
            <button
              type="button"
              className="ne-side-btn"
              onClick={() => editor.chain().focus().addRowAfter().run()}
              title="Add row below"
            >
              + Row Below
            </button>
            <button
              type="button"
              className="ne-side-btn danger"
              onClick={() => editor.chain().focus().deleteRow().run()}
              title="Delete row"
            >
              Delete Row
            </button>
          </div>
        </div>

        {/* Columns controls */}
        <div className="ne-table-side-section">
          <span className="ne-table-side-subhead">Columns</span>
          <div className="ne-table-side-btn-grid">
            <button
              type="button"
              className="ne-side-btn"
              onClick={() => editor.chain().focus().addColumnBefore().run()}
              title="Add column to the left"
            >
              + Col Left
            </button>
            <button
              type="button"
              className="ne-side-btn"
              onClick={() => editor.chain().focus().addColumnAfter().run()}
              title="Add column to the right"
            >
              + Col Right
            </button>
            <button
              type="button"
              className="ne-side-btn danger"
              onClick={() => editor.chain().focus().deleteColumn().run()}
              title="Delete column"
            >
              Delete Col
            </button>
          </div>
        </div>

        {/* Table structure controls */}
        <div className="ne-table-side-section">
          <span className="ne-table-side-subhead">Structure</span>
          <div className="ne-table-side-btn-grid">
            <button
              type="button"
              className="ne-side-btn"
              onClick={() => editor.chain().focus().toggleHeaderRow().run()}
              title="Toggle header row"
            >
              Header Row
            </button>
            <button
              type="button"
              className="ne-side-btn danger"
              onClick={() => editor.chain().focus().deleteTable().run()}
              title="Delete table"
            >
              Delete Table
            </button>
          </div>
        </div>
      </div>
    </aside>
  );
}
