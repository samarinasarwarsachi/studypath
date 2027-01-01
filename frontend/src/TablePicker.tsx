// "Insert table" button with a Google Docs-style grid: hover to choose columns × rows.
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Editor } from "@tiptap/react";

const COLS = 10;
const ROWS = 10;

export default function TablePicker({ editor }: { editor: Editor }) {
  const button = useRef<HTMLButtonElement>(null);
  const timer = useRef<number>(undefined);
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);
  const [size, setSize] = useState({ rows: 0, cols: 0 });
  const inTable = editor.isActive("table"); // no tables inside tables

  const open = () => {
    window.clearTimeout(timer.current);
    if (inTable || !button.current) return;
    const r = button.current.getBoundingClientRect();
    setAt({ x: Math.max(8, Math.min(r.left, window.innerWidth - 232)), y: r.bottom + 4 });
  };
  const close = () => { setAt(null); setSize({ rows: 0, cols: 0 }); };
  const closeSoon = () => { timer.current = window.setTimeout(close, 250); };

  useEffect(() => {
    const outside = (e: Event) => {
      const t = e.target as HTMLElement;
      if (!t.closest?.(".ne-tpick") && !button.current?.contains(t)) close();
    };
    document.addEventListener("pointerdown", outside);
    return () => { document.removeEventListener("pointerdown", outside); window.clearTimeout(timer.current); };
  }, []);

  return (
    <>
      <button ref={button} type="button" className={`ne-tool-btn ${inTable ? "active" : ""}`}
        aria-label="Insert table" title={inTable ? "Cursor is already in a table" : "Insert table"}
        disabled={inTable} onMouseEnter={open} onMouseLeave={closeSoon} onClick={open}>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
          <rect x="3" y="3" width="18" height="18" rx="2" />
          <path d="M3 9h18M3 15h18M9 3v18M15 3v18" />
        </svg>
      </button>
      {at && createPortal(
        <div className="ne-tpick" style={{ left: at.x, top: at.y }}
          onMouseEnter={open} onMouseLeave={closeSoon} onMouseDown={(e) => e.preventDefault()}>
          <div className="ne-tpick-grid">
            {Array.from({ length: ROWS * COLS }, (_, i) => {
              const row = Math.floor(i / COLS) + 1;
              const col = (i % COLS) + 1;
              return (
                <button key={i} type="button" aria-label={`${col} by ${row} table`}
                  className={row <= size.rows && col <= size.cols ? "on" : ""}
                  onMouseEnter={() => setSize({ rows: row, cols: col })}
                  onClick={() => {
                    editor.chain().focus().insertTable({ rows: row, cols: col, withHeaderRow: false }).run();
                    close();
                  }} />
              );
            })}
          </div>
          <div className="ne-tpick-label">{size.cols || 1} × {size.rows || 1}</div>
        </div>, document.body)}
    </>
  );
}
