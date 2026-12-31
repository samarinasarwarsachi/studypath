import { useState } from "react";
import type { Editor } from "@tiptap/react";
import { findMatches, setFind } from "./noteFind";

export default function NoteFindBox({ editor }: { editor: Editor }) {
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState(0);
  const total = findMatches(editor.state.doc, query).length;

  const show = (q: string, i: number) => {
    const count = findMatches(editor.state.doc, q).length;
    const next = count ? (i + count) % count : 0;
    setQuery(q);
    setIndex(next);
    setFind(editor.view, q, next);
  };

  return (
    <div className="ne-find-box">
      ⌕ <input value={query} placeholder="Search in note" aria-label="Search in note"
        onChange={(e) => show(e.target.value, 0)}
        onKeyDown={(e) => {
          if (e.key === "Enter") { e.preventDefault(); show(query, index + (e.shiftKey ? -1 : 1)); }
          if (e.key === "Escape") show("", 0);
        }} />
      {query && (
        <>
          <button type="button" title="Clear search" aria-label="Clear search" onClick={() => show("", 0)}>✕</button>
          <small>{total} matches</small>
          <button type="button" title="Previous match" aria-label="Previous match" disabled={!total} onClick={() => show(query, index - 1)}>‹</button>
          <button type="button" title="Next match" aria-label="Next match" disabled={!total} onClick={() => show(query, index + 1)}>›</button>
        </>
      )}
    </div>
  );
}
