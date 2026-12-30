// Google-Docs style right-click menu for tables, plus cell shading.
import { Fragment, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import type { Editor } from "@tiptap/react";
import TableCell from "@tiptap/extension-table-cell";
import TableHeader from "@tiptap/extension-table-header";

const shading = {
  backgroundColor: {
    default: null as string | null,
    parseHTML: (el: HTMLElement) => el.style.backgroundColor || null,
    renderHTML: (attrs: Record<string, string | null>) =>
      attrs.backgroundColor ? { style: `background-color: ${attrs.backgroundColor}` } : {},
  },
};
export const ShadedCell = TableCell.extend({
  addAttributes() { return { ...this.parent?.(), ...shading }; },
});
export const ShadedHeader = TableHeader.extend({
  addAttributes() { return { ...this.parent?.(), ...shading }; },
});

const ACTIONS = [
  ["+  Insert row above", "addRowBefore"],
  ["+  Insert row below", "addRowAfter"],
  ["+  Insert column left", "addColumnBefore"],
  ["+  Insert column right", "addColumnAfter"],
  ["🗑  Delete row", "deleteRow"],
  ["🗑  Delete column", "deleteColumn"],
  ["🗑  Delete table", "deleteTable"],
  ["Merge cells", "mergeCells"],
  ["Unmerge cells", "splitCell"],
  ["Header row on/off", "toggleHeaderRow"],
] as const;
const GROUP_STARTS: string[] = ["deleteRow", "mergeCells"];
const COLORS = [null, "#fff2cc", "#d9ead3", "#cfe2f3", "#f4cccc", "#d9d9d9"];

export default function NoteTableMenu({ editor }: { editor: Editor }) {
  const [at, setAt] = useState<{ x: number; y: number } | null>(null);

  useEffect(() => {
    const dom = editor.view.dom;
    const open = (e: MouseEvent) => {
      const cell = (e.target as HTMLElement).closest("td, th");
      if (!cell || !editor.isEditable) return;
      e.preventDefault();
      // keep a multi-cell selection (needed for merge); otherwise move the cursor here
      if (!cell.classList.contains("selectedCell")) {
        const hit = editor.view.posAtCoords({ left: e.clientX, top: e.clientY });
        if (hit) editor.commands.setTextSelection(hit.pos);
      }
      setAt({
        x: Math.min(e.clientX, window.innerWidth - 220),
        y: Math.max(8, Math.min(e.clientY, window.innerHeight - 420)),
      });
    };
    const close = (e: Event) => {
      if (!(e.target as HTMLElement).closest?.(".ne-tmenu")) setAt(null);
    };
    dom.addEventListener("contextmenu", open);
    document.addEventListener("mousedown", close);
    document.addEventListener("scroll", close, true);
    return () => {
      dom.removeEventListener("contextmenu", open);
      document.removeEventListener("mousedown", close);
      document.removeEventListener("scroll", close, true);
    };
  }, [editor]);

  const [hover, setHover] = useState<{ cell: HTMLElement; row: DOMRect; col: DOMRect; table: DOMRect } | null>(null);

  useEffect(() => {
    const move = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      if (target.closest?.(".ne-tplus")) return;
      const cell = target.closest?.("td, th") as HTMLElement | null;
      const table = cell?.closest("table");
      if (cell && table && editor.view.dom.contains(cell) && editor.isEditable) {
        setHover({ cell, row: cell.parentElement!.getBoundingClientRect(),
          col: cell.getBoundingClientRect(), table: table.getBoundingClientRect() });
      } else {
        // keep the buttons while the mouse travels from the table to them
        setHover((h) => h && e.clientX > h.table.left - 30 && e.clientX < h.table.right &&
          e.clientY > h.table.top - 30 && e.clientY < h.table.bottom ? h : null);
      }
    };
    const hide = () => setHover(null);
    document.addEventListener("mousemove", move);
    document.addEventListener("scroll", hide, true);
    document.addEventListener("keydown", hide);
    return () => {
      document.removeEventListener("mousemove", move);
      document.removeEventListener("scroll", hide, true);
      document.removeEventListener("keydown", hide);
    };
  }, [editor]);

  const addAfter = (command: "addRowAfter" | "addColumnAfter") => {
    if (hover?.cell.isConnected) {
      editor.chain().focus().setTextSelection(editor.view.posAtDOM(hover.cell, 0) + 1)[command]().run();
    }
    setHover(null);
  };

  // delete bar: shown under the table that holds the cursor
  const [bar, setBar] = useState<{ x: number; y: number } | null>(null);

  useEffect(() => {
    const place = () => {
      if (editor.isDestroyed || !editor.isEditable || !editor.isActive("table")) return setBar(null);
      const node = editor.view.domAtPos(editor.state.selection.from).node;
      const el = node instanceof Element ? node : node.parentElement;
      const rect = el?.closest("table")?.getBoundingClientRect();
      if (!rect) return setBar(null);
      setBar({
        x: Math.max(8, Math.min(rect.left, window.innerWidth - 360)),
        y: Math.max(8, Math.min(rect.bottom + 8, window.innerHeight - 48)),
      });
    };
    const later = () => requestAnimationFrame(place); // wait for page breaks to settle
    editor.on("transaction", later);
    document.addEventListener("scroll", later, true);
    window.addEventListener("resize", later);
    return () => {
      editor.off("transaction", later);
      document.removeEventListener("scroll", later, true);
      window.removeEventListener("resize", later);
    };
  }, [editor]);

  return createPortal(
    <>
      {hover && !at && (
        <>
          <button type="button" className="ne-tplus" title="Insert row below"
            style={{ left: hover.table.left - 24, top: hover.row.top + hover.row.height / 2 - 10 }}
            onMouseDown={(e) => e.preventDefault()} onClick={() => addAfter("addRowAfter")}>+</button>
          <button type="button" className="ne-tplus" title="Insert column right"
            style={{ left: hover.col.left + hover.col.width / 2 - 10, top: hover.table.top - 24 }}
            onMouseDown={(e) => e.preventDefault()} onClick={() => addAfter("addColumnAfter")}>+</button>
        </>
      )}
      {bar && !at && (
        <div className="ne-tbar" style={{ left: bar.x, top: bar.y }} onMouseDown={(e) => e.preventDefault()}>
          {([["Delete row", "deleteRow"], ["Delete column", "deleteColumn"], ["Delete table", "deleteTable"]] as const)
            .map(([label, command]) => (
              <button key={command} type="button" onClick={() => editor.chain().focus()[command]().run()}>
                🗑 {label}
              </button>
            ))}
        </div>
      )}
      {at && (
    <div className="ne-tmenu" style={{ left: at.x, top: at.y }} onMouseDown={(e) => e.preventDefault()}>
      {ACTIONS.map(([label, command]) => (
        <Fragment key={command}>
          {GROUP_STARTS.includes(command) && <hr />}
          <button type="button" disabled={!editor.can()[command]()}
            onClick={() => { editor.chain().focus()[command]().run(); setAt(null); }}>
            {label}
          </button>
        </Fragment>
      ))}
      <hr />
      <div className="ne-tmenu-colors">
        {COLORS.map((color) => (
          <button key={color ?? "none"} type="button" title={color ? "Cell colour" : "No colour"}
            style={{ background: color ?? "#fff" }}
            onClick={() => { editor.chain().focus().setCellAttribute("backgroundColor", color).run(); setAt(null); }}>
            {color ? "" : "✕"}
          </button>
        ))}
      </div>
    </div>
      )}
    </>, document.body);
}
