// Google-Docs column resize: dragging a border changes only the two columns beside it.
import { Extension } from "@tiptap/core";
import { Plugin } from "@tiptap/pm/state";
import { TableMap } from "@tiptap/pm/tables";
import type { EditorView } from "@tiptap/pm/view";

const MIN = 40;
const MAX = 650; // page width minus margins

function borderAt(view: EditorView, e: MouseEvent) {
  const cell = (e.target as HTMLElement).closest?.("td, th");
  if (!cell || !view.editable) return null;
  const r = cell.getBoundingClientRect();
  const right = Math.abs(e.clientX - r.right) < 6;
  if (!right && Math.abs(e.clientX - r.left) >= 6) return null;
  const $pos = view.state.doc.resolve(view.posAtDOM(cell, 0));
  for (let depth = $pos.depth; depth > 0; depth--) {
    const role = $pos.node(depth).type.spec.tableRole;
    if (role !== "cell" && role !== "header_cell") continue;
    const table = $pos.node(depth - 2);
    const start = $pos.start(depth - 2);
    const map = TableMap.get(table);
    const rect = map.findCell($pos.before(depth) - start);
    const col = right ? rect.right - 1 : rect.left - 1;
    return col < 0 ? null : { col, table, start, map };
  }
  return null;
}

function drag(view: EditorView, e: MouseEvent, hit: NonNullable<ReturnType<typeof borderAt>>) {
  const { col, table, start, map } = hit;
  const tableEl = (view.nodeDOM(start - 1) as HTMLElement).querySelector("table")
    ?? (view.nodeDOM(start - 1) as HTMLElement);
  const scale = view.dom.getBoundingClientRect().width / view.dom.offsetWidth || 1;
  const total = tableEl.getBoundingClientRect().width / scale;

  // current width of every column, measured from a cell that spans only that column
  const widths = Array.from({ length: map.width }, (_, c) => {
    for (let row = 0; row < map.height; row++) {
      const pos = map.map[row * map.width + c];
      if (table.nodeAt(pos)!.attrs.colspan === 1) {
        return (view.nodeDOM(start + pos) as HTMLElement).getBoundingClientRect().width / scale;
      }
    }
    return total / map.width;
  });

  const last = col === map.width - 1;
  const limit = (x: number) => {
    const max = last ? Math.max(0, MAX - total) : widths[col + 1] - MIN;
    return Math.max(MIN - widths[col], Math.min((x - e.clientX) / scale, max));
  };

  // like Google Docs: a guide line follows the mouse, the table changes on release
  const box = tableEl.getBoundingClientRect();
  const guide = document.body.appendChild(document.createElement("div"));
  guide.className = "ne-col-guide";
  Object.assign(guide.style, { left: `${e.clientX}px`, top: `${box.top}px`, height: `${box.height}px` });
  const move = (ev: MouseEvent) => { guide.style.left = `${e.clientX + limit(ev.clientX) * scale}px`; };
  const up = (ev: MouseEvent) => {
    document.removeEventListener("mousemove", move);
    document.removeEventListener("mouseup", up);
    guide.remove();
    const delta = limit(ev.clientX);
    if (!delta || view.isDestroyed || view.state.doc.nodeAt(start - 1) !== table) return;
    const next = widths.slice();
    next[col] += delta;
    if (!last) next[col + 1] -= delta;
    const tr = view.state.tr;
    new Set(map.map).forEach((pos) => {
      const r = map.findCell(pos);
      tr.setNodeMarkup(start + pos, null, {
        ...table.nodeAt(pos)!.attrs,
        colwidth: next.slice(r.left, r.right).map(Math.round),
      });
    });
    view.dispatch(tr);
  };
  document.addEventListener("mousemove", move);
  document.addEventListener("mouseup", up);
}

export const TableResize = Extension.create({
  name: "docsTableResize",
  priority: 1000, // runs before the built-in resizing, which would shift the other columns
  addProseMirrorPlugins: () => [new Plugin({
    props: {
      handleDOMEvents: {
        mousemove: (view, e) => {
          view.dom.toggleAttribute("data-col-resize", !!borderAt(view, e)); // never touch the pen cursor
          return true;
        },
        mousedown: (view, e) => {
          const hit = e.button === 0 ? borderAt(view, e) : null;
          if (!hit) return false;
          e.preventDefault();
          drag(view, e, hit);
          return true;
        },
      },
    },
  })],
});
