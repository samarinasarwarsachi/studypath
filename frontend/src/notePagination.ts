// Google-Docs style pages: inserts spacers so no line crosses a page edge.
import { Extension } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";

export const PAGE = { width: 794, height: 1123, margin: 72, gap: 24 }; // A4 at 96 dpi
const STEP = PAGE.height + PAGE.gap;
const CONTENT = PAGE.height - PAGE.margin * 2;
const key = new PluginKey<DecorationSet>("pages");

function layout(view: EditorView) {
  const base = view.dom.getBoundingClientRect().top;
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

  view.state.doc.descendants((node, pos) => {
    const unit = node.isTextblock || node.isAtom || node.type.name === "table";
    if (!unit) return true; // lists, quotes: look inside
    const dom = view.nodeDOM(pos) as HTMLElement | null;
    if (!dom?.getBoundingClientRect) return false;
    const rect = dom.getBoundingClientRect();
    const top = rect.top - base;
    const bottom = rect.bottom - base;

    if (node.isTextblock && node.content.size) {
      let from = pos + 1;
      while (bottom + shift > limit()) {
        let lo = from;
        let hi = pos + node.nodeSize - 1;
        while (lo < hi) { // first position on the line that overflows
          const mid = (lo + hi) >> 1;
          if (view.coordsAtPos(mid, 1).bottom - base + shift > limit()) hi = mid;
          else lo = mid + 1;
        }
        const lineTop = view.coordsAtPos(lo, 1).top - base;
        if (lineTop - top < 8) {
          if (top + shift <= page * STEP) { page++; continue; }
          breakAt(pos, top);
        } else if (lo > from) breakAt(lo, lineTop);
        else { page++; continue; }
        from = lo;
      }
    } else if (bottom + shift > limit()) {
      if (top + shift > page * STEP) breakAt(pos, top);
      while (bottom + shift > limit()) page++; // taller than one page
    }
    return false;
  });
  return { decos, pages: page + 1 };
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
            view.dispatch(view.state.tr.setMeta(key, DecorationSet.create(view.state.doc, decos)));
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
