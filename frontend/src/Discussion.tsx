import React, { useEffect, useRef, useState } from "react";
import { api } from "./api";

// Enter posts; Shift+Enter starts a new line.
const onEnter = (submit: () => void) => (e: React.KeyboardEvent) => {
  if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
  e.preventDefault();
  submit();
};

const ago = (date: string) => {
  const s = Math.max(0, (Date.now() - new Date(date).getTime()) / 1000);
  for (const [size, unit] of [[31536000, "year"], [2592000, "month"], [86400, "day"], [3600, "hour"], [60, "minute"]] as const)
    if (s >= size) { const n = Math.floor(s / size); return `${n} ${unit}${n > 1 ? "s" : ""} ago`; }
  return "just now";
};

/** One comment, question or answer: avatar, name, time, text and a ⋮ menu. */
function Item({ item, onEdit, onDelete, children }: {
  item: any; onEdit: (body: string) => Promise<unknown>; onDelete: () => Promise<unknown>; children?: React.ReactNode;
}) {
  const [menu, setMenu] = useState(false);
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState("");
  const run = (job: Promise<unknown>) => job.then(() => { setDraft(null); setError(""); }).catch((e: any) => setError(e.message));
  return (
    <div className="talk__item">
      <span className="talk__avatar" aria-hidden="true">{String(item.username).charAt(0).toUpperCase()}</span>
      <div className="talk__body">
        <b>{item.username}</b> <small>{ago(item.created_at)}{item.edited_at ? " (edited)" : ""}</small>
        {draft === null ? (
          <p>{item.body}</p>
        ) : (
          <>
            <textarea rows={2} value={draft} aria-label="Edit text" onChange={(e) => setDraft(e.target.value)}
              onKeyDown={onEnter(() => { if (draft.trim()) run(onEdit(draft.trim())); })} />
            <button className="pill sm" disabled={!draft.trim()} onClick={() => run(onEdit(draft.trim()))}>Save</button>{" "}
            <button className="pill alt sm" onClick={() => setDraft(null)}>Cancel</button>
          </>
        )}
        {error && <p className="err">{error}</p>}
        {children}
      </div>
      {(item.mine || item.can_delete) && (
        <div className="talk__menu" onBlur={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setMenu(false)}>
          <button aria-label="More options" aria-expanded={menu} onClick={(e) => { e.currentTarget.focus(); setMenu(!menu); }}>⋮</button>
          {menu && (
            <div>
              {item.mine && <button onClick={() => { setDraft(item.body); setMenu(false); }}>Edit</button>}
              <button onClick={() => { setMenu(false); run(onDelete()); }}>Delete</button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function Composer({ label, action, onPost }: { label: string; action: string; onPost: (body: string) => Promise<unknown> }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const post = () => {
    if (!text.trim() || busy) return;
    setBusy(true); setError("");
    onPost(text.trim()).then(() => setText("")).catch((e: any) => setError(e.message)).finally(() => setBusy(false));
  };
  return (
    <div className="talk__composer">
      <textarea rows={2} placeholder={label} aria-label={label} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={onEnter(post)} />
      <button type="button" className="pill sm" disabled={busy || !text.trim()} onClick={post}>{busy ? "Posting…" : action}</button>
      {error && <p className="err" role="alert">{error}</p>}
    </div>
  );
}

function useList(path: string) {
  const [list, setList] = useState<any[]>([]);
  const [error, setError] = useState("");
  const latest = useRef(path);
  latest.current = path;
  // A slow answer to an older search must not replace a newer one.
  const load = () => api(latest.current).then((r: any) => {
    if (latest.current === path) { setList(r); setError(""); }
  }).catch((e: any) => setError(e.message));
  useEffect(() => { load(); }, [path]);
  const send = (url: string, method: string, body?: object) =>
    api(url, { method, body }).then(async (r: any) => { await load(); return r; });
  return { list, error, send };
}

function Thread({ comment, path, send }: { comment: any; path: string; send: (url: string, method: string, body?: object) => Promise<any> }) {
  const [replying, setReplying] = useState(false);
  const actions = (c: any) => ({
    onEdit: (body: string) => send(`/video-comments/${c.id}`, "PATCH", { body }),
    onDelete: () => send(`/video-comments/${c.id}`, "DELETE"),
  });
  return (
    <Item item={comment} {...actions(comment)}>
      <button className="talk__reply" onClick={() => setReplying(!replying)}>{replying ? "Cancel reply" : "Reply"}</button>
      <div className="talk__answers">
        {comment.replies.map((r: any) => <Item key={r.id} item={r} {...actions(r)} />)}
        {replying && (
          <Composer label="Add a reply…" action="Reply"
            onPost={(body) => send(path, "POST", { body, parent_id: comment.id }).then(() => setReplying(false))} />
        )}
      </div>
    </Item>
  );
}

function Comments({ videoId }: { videoId: string }) {
  const path = `/videos/${encodeURIComponent(videoId)}/comments`;
  const { list, error, send } = useList(path);
  return (
    <div className="talk__panel">
      <h3>{list.reduce((n, c) => n + 1 + c.replies.length, 0)} Comments</h3>
      <Composer label="Add a comment…" action="Comment" onPost={(body) => send(path, "POST", { body })} />
      {error && <p className="err">{error}</p>}
      <div className="talk__scroll" tabIndex={0} aria-label="Comments">
        {list.map((c) => <Thread key={c.id} comment={c} path={path} send={send} />)}
      </div>
    </div>
  );
}

function Questions({ playlistId, videoId }: { playlistId: number; videoId: string }) {
  const base = `/playlists/${playlistId}/videos/${encodeURIComponent(videoId)}/questions`;
  const [typed, setTyped] = useState("");
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("all");
  const [answering, setAnswering] = useState<number | null>(null);
  const [notice, setNotice] = useState("");
  useEffect(() => {
    const timer = window.setTimeout(() => setSearch(typed.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [typed]);
  const { list, error, send } = useList(`${base}?q=${encodeURIComponent(search)}&status=${status}`);
  return (
    <div className="talk__panel">
      <h3>Q&amp;A</h3>
      <div className="talk__filters">
        <input type="search" placeholder="Search questions in this course…" aria-label="Search questions" maxLength={200}
          value={typed} onChange={(e) => setTyped(e.target.value)} />
        <select aria-label="Show questions" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="all">All</option>
          <option value="answered">Answered</option>
          <option value="unanswered">Unanswered</option>
        </select>
      </div>
      <Composer label="Ask a question about this lecture…" action="Ask"
        onPost={(body) => send(base, "POST", { body }).then((r: any) =>
          setNotice(r.pending ? "Your question will appear after it is checked. You will be notified if it is not accepted." : ""))} />
      {notice && <p role="status">{notice}</p>}
      {error && <p className="err">{error}</p>}
      <div className="talk__scroll" tabIndex={0} aria-label="Questions and answers">
        {!list.length && <p>{search ? "No matching questions." : status === "all" ? "No questions yet." : `No ${status} questions.`}</p>}
        {list.map((q) => (
          <Item key={q.id} item={q}
            onEdit={(body) => send(`/video-questions/${q.id}`, "PATCH", { body })}
            onDelete={() => send(`/questions/${q.id}`, "DELETE")}>
            {search && !q.this_lecture && <small>From another lecture in this course</small>}
            <button className="talk__reply" onClick={() => setAnswering(answering === q.id ? null : q.id)}>
              {answering === q.id ? "Cancel" : "Answer"}
            </button>
            <div className="talk__answers">
              {answering === q.id && (
                <Composer label="Add an answer…" action="Answer"
                  onPost={(body) => send(`/questions/${q.id}/answers`, "POST", { body }).then(() => setAnswering(null))} />
              )}
              {q.answers.map((a: any) => (
                <Item key={a.id} item={a}
                  onEdit={(body) => send(`/answers/${a.id}`, "PATCH", { body })}
                  onDelete={() => send(`/answers/${a.id}`, "DELETE")}>
                  <div className="talk__rating">
                    <small>{a.ratings ? `★ ${a.rating} of 3 (${a.ratings})` : "Not rated yet"}</small>
                    {!a.mine && [1, 2, 3].map((n) => (
                      <button key={n} aria-label={`Rate ${n} of 3`} aria-pressed={a.my_rating === n}
                        onClick={() => send(`/answers/${a.id}/rating`, "PUT", { rating: n }).catch(() => {})}>{n}★</button>
                    ))}
                  </div>
                </Item>
              ))}
            </div>
          </Item>
        ))}
      </div>
    </div>
  );
}

export default function Discussion({ playlistId, videoId }: { playlistId: number; videoId: string }) {
  return (
    <div className="talk">
      <Comments videoId={videoId} />
      <Questions playlistId={playlistId} videoId={videoId} />
    </div>
  );
}
