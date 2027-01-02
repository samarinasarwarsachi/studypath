// Google-Docs style pages: inserts spacers so no line crosses a page edge.
import { Extension } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import { TableMap } from "@tiptap/pm/tables";

export const PAGE = { width: 794, height: 1123, margin: 72, gap: 24 }; // A4 at 96 dpi
const STEP = PAGE.height + PAGE.gap;
const CONTENT = PAGE.height - PAGE.margin * 2;
const key = new PluginKey<DecorationSet>("pages");

function layout(view: EditorView) {
  const frame = view.dom.getBoundingClientRect();
  const base = frame.top;
  const scale = frame.width / view.dom.offsetWidth || 1; // editor zoom
  const decos: Decoration[] = [];
  let page = 0;
  let shift = 0; // total spacer height added above the current position
  const limit = () => page * STEP + CONTENT;
  const breakAt = (pos: number, y: number) => {
    const h = (page + 1) * STEP - (y + shift);
    decos.push(Decoration.widget(pos, () => {
      const el = document.createElement("span");
      el.className = "ne-page-spacer";
      el.style.height = `${h}px`;
      return el;
    }, { side: -1, key: `pg-${pos}-${h}` }));
    shift += h;
    page++;
  };

  // A spacer between two table rows has to be a row itself.
  const breakRow = (pos: number, y: number, cols: number) => {
    const h = (page + 1) * STEP - (y + shift);
    decos.push(Decoration.widget(pos, () => {
      const tr = document.createElement("tr");
      tr.className = "ne-page-row";
      const td = tr.appendChild(document.createElement("td"));
      td.colSpan = cols;
      td.style.height = `${h}px`;
      return tr;
    }, { side: -1, key: `pgr-${pos}-${h}-${cols}` }));
    shift += h;
    page++;
  };

  let quote = { pos: -1, top: 0 };
  // if the first line of a quote moves to the next page, the whole quote moves with it
  const breakBlock = (pos: number, top: number) =>
    pos === quote.pos + 1 ? breakAt(quote.pos, quote.top) : breakAt(pos, top);

  view.state.doc.descendants((node, pos) => {
    if (node.type.name === "blockquote") {
      const el = view.nodeDOM(pos) as HTMLElement;
      quote = { pos, top: (el.getBoundingClientRect().top - base) / scale };
    }
    if (node.type.name === "table") {
      // group rows joined by vertically merged cells, then move a whole group to the next page
      const groups: { pos: number; top: number; bottom: number }[] = [];
      let spanEnd = 0;
      node.forEach((row, offset, i) => {
        const rowPos = pos + 1 + offset;
        const rect = (view.nodeDOM(rowPos) as HTMLElement).getBoundingClientRect();
        if (i >= spanEnd) groups.push({ pos: rowPos, top: (rect.top - base) / scale, bottom: (rect.bottom - base) / scale });
        else groups[groups.length - 1].bottom = (rect.bottom - base) / scale;
        row.forEach((cell) => { spanEnd = Math.max(spanEnd, i + cell.attrs.rowspan); });
      });
      const cols = TableMap.get(node).width;
      groups.forEach((g, i) => {
        if (g.bottom + shift > limit() && g.top + shift > page * STEP) {
          if (i) breakRow(g.pos, g.top, cols);
          else breakAt(pos, g.top);
        }
        while (g.bottom + shift > limit()) page++; // a row taller than one page
      });
      return false;
    }
    const unit = node.isTextblock || node.isAtom;
    if (!unit) return true; // lists, quotes: look inside
    const dom = view.nodeDOM(pos) as HTMLElement | null;
    if (!dom?.getBoundingClientRect) return false;
    const rect = dom.getBoundingClientRect();
    const top = (rect.top - base) / scale;
    const bottom = (rect.bottom - base) / scale;

    if (node.isTextblock && node.content.size) {
      let from = pos + 1;
      const end = pos + node.nodeSize - 1;
      while (bottom + shift > limit()) {
        // only the box padding overflows, every line of text fits: do not split
        if ((view.coordsAtPos(end, -1).bottom - base) / scale + shift <= limit()) break;
        let lo = from;
        let hi = end;
        while (lo < hi) { // first position on the line that overflows
          const mid = (lo + hi) >> 1;
          if ((view.coordsAtPos(mid, 1).bottom - base) / scale + shift > limit()) hi = mid;
          else lo = mid + 1;
        }
        const lineTop = (view.coordsAtPos(lo, 1).top - base) / scale;
        if (lo === pos + 1 || lineTop - top < 8) {
          if (top + shift <= page * STEP) { page++; continue; }
          breakBlock(pos, top);
        } else if (lo > from) breakAt(lo, lineTop);
        else { page++; continue; }
        from = lo;
      }
    } else if (bottom + shift > limit()) {
      if (top + shift > page * STEP) breakBlock(pos, top);
      while (bottom + shift > limit()) page++; // taller than one page
    }
    return false;
  });
  return { decos, pages: page + 1 };
}

// Code blocks and quotes that continue on the next page: hide the part of the box
// that would cover the page margins and the gap, so it looks cut at each page.
function cutBoxes(view: EditorView) {
  const frame = view.dom.getBoundingClientRect();
  const scale = frame.width / view.dom.offsetWidth || 1;
  const decos: Decoration[] = [];
  view.state.doc.descendants((node, pos) => {
    if (node.type.name !== "codeBlock" && node.type.name !== "blockquote") return true;
    const rect = (view.nodeDOM(pos) as HTMLElement).getBoundingClientRect();
    const top = (rect.top - frame.top) / scale;
    const bottom = (rect.bottom - frame.top) / scale;
    const stops: string[] = [];
    for (let p = Math.max(0, Math.floor(top / STEP)); p * STEP + CONTENT + 20 < bottom; p++) {
      const from = p * STEP + CONTENT + 20 - top;
      const to = (p + 1) * STEP - 14 - top;
      if (to <= 0) continue;
      stops.push(`#000 ${from}px`, `transparent ${from}px`, `transparent ${to}px`, `#000 ${to}px`);
    }
    if (stops.length) {
      const mask = `linear-gradient(to bottom, ${stops.join(", ")})`;
      decos.push(Decoration.node(pos, pos + node.nodeSize, { style: `-webkit-mask-image: ${mask}; mask-image: ${mask}` }));
    }
    return true;
  });
  return decos;
}

export const Pagination = Extension.create<{ onPages: (n: number) => void }>({
  name: "pagination",
  addOptions: () => ({ onPages: () => {} }),
  addProseMirrorPlugins() {
    const { onPages } = this.options;
    return [new Plugin({
      key,
      state: {
        init: () => DecorationSet.empty,
        apply: (tr, set) => tr.getMeta(key) ?? set.map(tr.mapping, tr.doc),
      },
      props: { decorations: (state) => key.getState(state) },
      view(view) {
        let frame = 0;
        const run = () => {
          cancelAnimationFrame(frame);
          frame = requestAnimationFrame(() => {
            if (view.isDestroyed || view.composing) return;
            const scroller = view.dom.closest(".ne-body");
            const scroll = scroller?.scrollTop ?? 0;
            view.dispatch(view.state.tr.setMeta(key, DecorationSet.empty));
            const { decos, pages } = layout(view);
            view.dispatch(view.state.tr.setMeta(key, DecorationSet.create(view.state.doc, [...decos]))); // copy: create() empties the array
            const cuts = cutBoxes(view); // measured after the spacers are in place
            if (cuts.length) view.dispatch(view.state.tr.setMeta(key, DecorationSet.create(view.state.doc, [...decos, ...cuts])));
            if (scroller) scroller.scrollTop = scroll;
            onPages(pages);
          });
        };
        view.dom.addEventListener("load", run, true); // images finished loading
        void document.fonts?.ready.then(run);
        run();
        return {
          update: (v, prev) => { if (!prev.doc.eq(v.state.doc)) run(); },
          destroy: () => { cancelAnimationFrame(frame); view.dom.removeEventListener("load", run, true); },
        };
      },
    })];
  },
});