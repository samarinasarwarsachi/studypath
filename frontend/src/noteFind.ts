// "Find in note" highlighting, plus the spinner slot for an uploading image.
import { Extension } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import type { Node } from "@tiptap/pm/model";

type Find = { query: string; index: number };
export const findKey = new PluginKey<Find>("noteFind");

export function findMatches(doc: Node, query: string) {
  const q = query.toLowerCase();
  const out: { from: number; to: number }[] = [];
  if (!q) return out;
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    const text = node.textBetween(0, node.content.size, "", "\ufffc").toLowerCase();
    for (let i = text.indexOf(q); i >= 0; i = text.indexOf(q, i + q.length)) {
      out.push({ from: pos + 1 + i, to: pos + 1 + i + q.length });
    }
    return false;
  });
  return out;
}

export function setFind(view: EditorView, query: string, index: number) {
  view.dispatch(view.state.tr.setMeta(findKey, { query, index }));
  // scroll to the highlighted match itself, not its surrounding block
  view.dom.querySelector(".ne-find-active")?.scrollIntoView({ block: "center" });
}

export const NoteFind = Extension.create({
  name: "noteFind",
  addProseMirrorPlugins: () => [new Plugin<Find>({
    key: findKey,
    state: {
      init: () => ({ query: "", index: 0 }),
      apply: (tr, value) => tr.getMeta(findKey) ?? value,
    },
    props: {
      decorations(state) {
        const { query, index } = findKey.getState(state)!;
        const decos = findMatches(state.doc, query).map((m, i) =>
          Decoration.inline(m.from, m.to, { class: i === index ? "ne-find ne-find-active" : "ne-find" }));
        state.doc.descendants((node, pos) => {
          if (node.type.name === "paragraph" && node.textContent === "Uploading image…") {
            decos.push(Decoration.node(pos, pos + node.nodeSize, { class: "ne-uploading-slot" }));
          }
        });
        return DecorationSet.create(state.doc, decos);
      },
    },
  })],
});