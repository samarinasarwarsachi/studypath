import { useEffect, useState } from "react";
import type { Editor } from "@tiptap/react";
import { findMatches, setFind } from "./noteFind";

export default function NoteFindBox({ editor }: { editor: Editor }) {
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const [, refresh] = useState(0);

  // keep the count correct while the note is being edited
  useEffect(() => {
    const onUpdate = () => refresh((n) => n + 1);
    editor.on("update", onUpdate);
    return () => { editor.off("update", onUpdate); };
  }, [editor]);

  const total = findMatches(editor.state.doc, query).length;
  const current = total ? Math.min(index, total - 1) : 0;

  const show = (q: string, i: number) => {
    const count = findMatches(editor.state.doc, q).length;
    const next = count ? (i + count) % count : 0;
    setQuery(q);
    setIndex(next);
    setFind(editor.view, q, next);
  };

  // fixed width: the count and buttons are always there, so nothing moves
  return (
    <div className="ne-find-box">
      <input value={query} placeholder="Search in note" aria-label="Search in note"
        onChange={(e) => show(e.target.value, 0)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.nativeEvent.isComposing) { e.preventDefault(); show(query, current + (e.shiftKey ? -1 : 1)); }
          if (e.key === "Escape") show("", 0);
        }} />
      <small aria-live="polite">{query ? `${total ? current + 1 : 0}/${total}` : ""}</small>
      <button type="button" title="Previous match" aria-label="Previous match" disabled={!total} onClick={() => show(query, current - 1)}>‹</button>
      <button type="button" title="Next match" aria-label="Next match" disabled={!total} onClick={() => show(query, current + 1)}>›</button>
      <button type="button" title="Clear search" aria-label="Clear search" disabled={!query} onClick={() => show("", 0)}>✕</button>
    </div>
  );
}