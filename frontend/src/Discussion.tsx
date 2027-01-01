import { Link } from "react-router-dom";
import React, { useEffect, useRef, useState } from "react";
import { Dots } from "./Dots";
import { api } from "./api";
import { Dropdown, type DropdownOption } from "./Dropdown";
import { Icon } from "./icons";

const QA_STATUS_OPTIONS: DropdownOption[] = [
  { value: "all", label: "All" },
  { value: "answered", label: "Answered" },
  { value: "unanswered", label: "Unanswered" },
];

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

const VOTE_KEY = "studypath:comment-votes";
function readCommentVote(id: number): 1 | -1 | 0 {
  try {
    const map = JSON.parse(localStorage.getItem(VOTE_KEY) || "{}");
    return map[id] === 1 || map[id] === -1 ? map[id] : 0;
  } catch {
    return 0;
  }
}
function saveCommentVote(id: number, vote: 1 | -1 | 0) {
  try {
    const map = JSON.parse(localStorage.getItem(VOTE_KEY) || "{}");
    if (vote === 0) delete map[id];
    else map[id] = vote;
    localStorage.setItem(VOTE_KEY, JSON.stringify(map));
  } catch { /* ignore storage errors */ }
}

const ThumbSvg = ({ down = false }: { down?: boolean }) => (
  <svg
    width="15"
    height="15"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.9"
    strokeLinecap="round"
    strokeLinejoin="round"
    style={down ? { transform: "scaleY(-1) scaleX(-1)" } : undefined}
    aria-hidden="true"
  >
    <path d="M7 10v12" />
    <path d="M15 5.88 14 10h5.83a2 2 0 0 1 1.92 2.56l-2.33 8A2 2 0 0 1 17.5 22H4a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2h2.76a2 2 0 0 0 1.79-1.11L12 2a3.13 3.13 0 0 1 3 3.88Z" />
  </svg>
);

const ChevronSvg = ({ up = false }: { up?: boolean }) => (
  <svg
    width="14"
    height="14"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2.2"
    strokeLinecap="round"
    strokeLinejoin="round"
    style={up ? { transform: "rotate(180deg)" } : undefined}
    aria-hidden="true"
  >
    <path d="m6 9 6 6 6-6" />
  </svg>
);

/** One comment, question or answer: avatar, name, time, text and a ⋮ menu. */
function Item({
  item,
  onEdit,
  onDelete,
  votes,
  replyText,
  onReply,
  smallAvatar,
  showStem,
  children,
}: {
  item: any;
  onEdit: (body: string) => Promise<unknown>;
  onDelete: () => Promise<unknown>;
  /** undefined: comment votes kept in this browser; null: no thumbs. */
  votes?: { mine: number; likes: number; set: (vote: number) => Promise<unknown> } | null;
  replyText: string;
  /** Missing: no reply button. */
  onReply?: () => void;
  smallAvatar?: boolean;
  showStem?: boolean;
  children?: React.ReactNode;
}) {
  const [menu, setMenu] = useState(false);
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [localVote, setVote] = useState<1 | -1 | 0>(() => (votes === undefined ? readCommentVote(item.id) : 0));
  const vote = votes ? votes.mine : localVote;
  const [imgBroken, setImgBroken] = useState(false);

  useEffect(() => {
    setImgBroken(false);
  }, [item.avatar_url]);

  const toggleVote = (dir: 1 | -1) => {
    const next: 1 | -1 | 0 = vote === dir ? 0 : dir;
    if (votes) { votes.set(next).catch((e: any) => setError(e.message)); return; }
    setVote(next);
    saveCommentVote(item.id, next);
  };

  const likeCount = votes ? votes.likes : vote === 1 ? 1 : 0;
  const run = (job: Promise<unknown>) =>
    job.then(() => { setDraft(null); setError(""); }).catch((e: any) => setError(e.message));

  const mentionMatch = /^(@\S+)([\s\S]*)$/.exec(String(item.body || ""));

   return (
    <div className="talk__item">
      <div className={`talk__avatar-col${smallAvatar ? " is-sm" : ""}`} aria-hidden="true">
        <span className={`talk__avatar${smallAvatar ? " is-sm" : ""}`}>
          {item.avatar_url && !imgBroken ? (
            <img
              src={item.avatar_url}
              alt=""
              onError={() => setImgBroken(true)}
            />
          ) : (
            String(item.username).charAt(0).toUpperCase()
          )}
        </span>
        {showStem && <span className="talk__stem" />}
      </div>
      <div className="talk__body">
        <div className="talk__meta">
          <Link className="talk__user" to={`/users/${encodeURIComponent(item.username)}`}><b>@{item.username}</b></Link>{" "}
          <small>{ago(item.created_at)}{item.edited_at ? " (edited)" : ""}</small>
        </div>
        {draft === null ? (
          <p>
            {mentionMatch ? (
              <>
                <span className="talk__mention">{mentionMatch[1]}</span>
                {mentionMatch[2]}
              </>
            ) : (
              item.body
            )}
          </p>
        ) : (
          <>
            <textarea rows={2} value={draft} aria-label="Edit text" onChange={(e) => setDraft(e.target.value)}
              onKeyDown={onEnter(() => { if (draft.trim()) run(onEdit(draft.trim())); })} />
            <button className="pill sm" disabled={!draft.trim()} onClick={() => run(onEdit(draft.trim()))}>Save</button>{" "}
            <button className="pill alt sm" onClick={() => setDraft(null)}>Cancel</button>
          </>
        )}
        {error && <p className="err">{error}</p>}
          <div className="talk__yt-acts">
            {votes !== null && (<>
            <button
              type="button"
              className={`talk__yt-btn${vote === 1 ? " is-on" : ""}`}
              aria-label="Like"
              aria-pressed={vote === 1}
              onClick={() => toggleVote(1)}
            >
              <ThumbSvg />
              {likeCount > 0 && <span>{likeCount}</span>}
            </button>
            <button
              type="button"
              className={`talk__yt-btn${vote === -1 ? " is-on" : ""}`}
              aria-label="Dislike"
              aria-pressed={vote === -1}
              onClick={() => toggleVote(-1)}
            >
              <ThumbSvg down />
            </button>
            </>)}
            {onReply && (
              <button type="button" className="talk__yt-rep" onClick={onReply}>
                {replyText}
              </button>
            )}
          </div>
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

function Composer({
  label,
  action,
  initialText = "",
  autoFocus = false,
  onPost,
  onCancel,
}: {
  label: string;
  action: string;
  initialText?: string;
  autoFocus?: boolean;
  onPost: (body: string) => Promise<unknown>;
  onCancel?: () => void;
}) {
  const [text, setText] = useState(initialText);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!autoFocus || !inputRef.current) return;
    const el = inputRef.current;
    el.focus();
    const end = el.value.length;
    el.setSelectionRange(end, end);
  }, [autoFocus]);

  const post = () => {
    if (!text.trim() || busy) return;
    setBusy(true); setError("");
    onPost(text.trim()).then(() => setText("")).catch((e: any) => setError(e.message)).finally(() => setBusy(false));
  };
  return (
    <div className="talk__composer">
      <div className="talk__box">
        <textarea
          ref={inputRef}
          rows={2}
          placeholder={label}
          aria-label={label}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onEnter(post)}
        />
        <div className="talk__box-acts">
          <button
            type="button"
            className="pill alt sm"
            disabled={busy || (!text && !onCancel)}
            onClick={() => {
              setText("");
              setError("");
              onCancel?.();
            }}
          >
            Cancel
          </button>
          <button
            type="button"
            className="pill sm"
            disabled={busy || !text.trim()}
            onClick={post}
          >
            {busy ? <span>Posting<Dots /></span> : action}
          </button>
        </div>
      </div>
      {error && <p className="err" role="alert">{error}</p>}
    </div>
  );
}

const withoutAvatars = (list: any[]) => JSON.stringify(list, (key, value) => (key === "avatar_url" ? undefined : value));

/** refreshMs: also ask again on this interval, so other students' posts appear without a reload. */
function useList(path: string, refreshMs?: number) {
  const [list, setList] = useState<any[]>([]);
  const [error, setError] = useState("");
  const latest = useRef(path);
  latest.current = path;
  // A slow answer to an older search must not replace a newer one.
  const load = () => api(latest.current).then((r: any) => {
    if (latest.current === path) { setList(r); setError(""); }
  }).catch((e: any) => setError(e.message));
  useEffect(() => { load(); }, [path]);
  useEffect(() => {
    if (!refreshMs) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState !== "visible") return;
      api(path).then((r: any) => {
        // Avatar links can differ on every request; keep the old list unless something else changed.
        if (latest.current === path) setList((old) => (withoutAvatars(old) === withoutAvatars(r) ? old : r));
      }).catch(() => {});
    }, refreshMs);
    return () => window.clearInterval(timer);
  }, [path, refreshMs]);
  const send = (url: string, method: string, body?: object) =>
    api(url, { method, body }).then(async (r: any) => { await load(); return r; });
  return { list, error, send };
}

const countComments = (nodes: any[]): number =>
  nodes.reduce((sum, c) => sum + 1 + countComments(c.replies || []), 0);

type Kind = "comment" | "question" | "answer" | "reply";
type Send = (url: string, method: string, body?: object) => Promise<any>;

const childrenOf = (kind: Kind, node: any): any[] => (kind === "question" ? node.answers : node.replies) || [];
const holds = (node: any, id: number): boolean =>
  (node.replies || []).some((c: any) => Number(c.id) === id || holds(c, id));

/** Whether the linked answer or reply (for example "reply-7") is somewhere below this node. */
const leadsTo = (kind: Kind, node: any, target: string): boolean =>
  childrenOf(kind, node).some((c: any) => {
    const next: Kind = kind === "question" ? "answer" : "reply";
    return `${next}-${c.id}` === target || leadsTo(next, c, target);
  });

const childKind: Record<Kind, Kind> = { comment: "comment", question: "answer", answer: "reply", reply: "reply" };

/** One thread. Comments and Q&A share it, so they look and behave the same. */
function ThreadNode({
  kind, node, depth, path, send, activeReply, setActiveReply, answerId, note, onReplyPosted, focused = false, commentFocus, target,
}: {
  focused?: boolean;
  target?: string | null;
  commentFocus?: number | null;
  kind: Kind;
  node: any;
  depth: number;
  path: string;
  send: Send;
  activeReply: string | null;
  setActiveReply: (key: string | null) => void;
  answerId?: number;
  note?: React.ReactNode;
  onReplyPosted?: () => void;
}) {
  // Also open a thread that has the linked comment somewhere under it.
  const leadsToFocus = !!commentFocus && holds(node, commentFocus);
  const [expanded, setExpanded] = useState(focused || leadsToFocus || (!!target && leadsTo(kind, node, target)));
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!focused) return;
    setExpanded(true);
    // Wait for the player and lists above to take their height.
    const timer = window.setTimeout(() => box.current?.scrollIntoView({ behavior: "smooth", block: "center" }), 600);
    return () => window.clearTimeout(timer);
  }, [focused]);
  useEffect(() => { if (leadsToFocus) setExpanded(true); }, [commentFocus]);
  const replies = childrenOf(kind, node);
  const count = kind === "comment" && depth === 0 ? countComments(replies) : replies.length;
  const noun = kind === "question" ? "answer" : "reply";
  const nouns = kind === "question" ? "answers" : "replies";
  const key = `${kind}-${node.id}`;
  const isReplying = activeReply === key;
  const ownAnswer = kind === "answer" ? node.id : answerId;

  const url = {
    comment: `/video-comments/${node.id}`,
    question: `/video-questions/${node.id}`,
    answer: `/answers/${node.id}`,
    reply: `/answer-replies/${node.id}`,
  }[kind];
  const post = (body: string) =>
    kind === "comment" ? send(path, "POST", { body, parent_id: node.id })
    : kind === "question" ? send(`/questions/${node.id}/answers`, "POST", { body })
    : send(`/answers/${ownAnswer}/replies`, "POST", { body, parent_id: kind === "reply" ? node.id : null });

  const showReplies = replies.length > 0 && (depth > 0 || expanded);

  return (
    <div ref={box} className={`talk__thread${focused ? " is-focused" : ""}`}>
      <Item
        item={node}
        smallAvatar={depth > 0}
        showStem={replies.length > 0}
        replyText={kind === "question" ? "Answer" : "Reply"}
        onReply={kind === "question" && node.mine ? undefined : () => setActiveReply(isReplying ? null : key)}
        onEdit={(body) => send(url, "PATCH", { body })}
        onDelete={() => send(kind === "question" ? `/questions/${node.id}` : url, "DELETE")}
        votes={
          kind === "comment" ? undefined
          : kind === "question"
            ? { mine: node.my_vote, likes: node.likes, set: (vote) => send(`/video-questions/${node.id}/vote`, "PUT", { vote }) }
            : null
        }
      >
        {note}
        {kind === "answer" && (
          <div className="talk__rating">
            <small>{node.ratings ? `★ ${node.rating} of 3 (${node.ratings})` : "Not rated yet"}</small>
            {!node.mine && [1, 2, 3].map((n) => (
              <button key={n} aria-label={`Rate ${n} of 3`} aria-pressed={node.my_rating === n}
                onClick={() => send(`/answers/${node.id}/rating`, "PUT", { rating: n }).catch(() => {})}>{n}★</button>
            ))}
          </div>
        )}
        {isReplying && (
          <div className="talk__yt-replybox">
            <Composer
              label={kind === "question" ? "Add an answer…" : depth > 0 ? `Reply to @${node.username}…` : "Add a reply…"}
              action={kind === "question" ? "Answer" : "Reply"}
              initialText={depth > 0 ? `@${node.username} ` : ""}
              autoFocus
              onCancel={() => setActiveReply(null)}
              onPost={(body) =>
                post(body).then(() => {
                  setActiveReply(null);
                  if (depth === 0) setExpanded(true);
                  onReplyPosted?.();
                })
              }
            />
          </div>
        )}
      </Item>

      {depth === 0 && replies.length > 0 && !expanded && (
        <div className="talk__children">
          <div className="talk__thread-row is-toggle">
            <span className="talk__elbow" aria-hidden="true" />
            <button type="button" className="talk__yt-toggle" onClick={() => setExpanded(true)}>
              <span>{count} {count === 1 ? noun : nouns}</span>
              <ChevronSvg />
            </button>
          </div>
        </div>
      )}

      {showReplies && (
        <div className={`talk__children${depth > 0 ? " is-nested" : ""}`}>
          {replies.map((child) => (
            <div key={child.id} className="talk__thread-row">
              <span className="talk__elbow is-mid" aria-hidden="true" />
              <ThreadNode
                kind={childKind[kind]}
                node={child}
                depth={depth + 1}
                path={path}
                send={send}
                activeReply={activeReply}
                setActiveReply={setActiveReply}
                answerId={ownAnswer}
                commentFocus={commentFocus}
                target={target}
                focused={(childKind[kind] === "comment" && Number(child.id) === commentFocus) || `${childKind[kind]}-${child.id}` === target}
                onReplyPosted={() => {
                  if (depth === 0) setExpanded(true);
                  onReplyPosted?.();
                }}
              />
            </div>
          ))}
          {depth === 0 && (
            <div className="talk__thread-row is-toggle">
              <span className="talk__elbow" aria-hidden="true" />
              <button type="button" className="talk__yt-toggle" onClick={() => setExpanded(false)}>
                <span>Hide {nouns}</span>
                <ChevronSvg up />
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function Comments({ videoId, playlistId, focus }: { videoId: string; playlistId: number; focus?: number | null }) {
  const path = `/videos/${encodeURIComponent(videoId)}/comments`;
  const { list, error, send: request } = useList(focus ? `${path}?focus=${focus}` : path, 5000);
  // The server notes the playlist so a reply notification can link back to it.
  const send: Send = (url, method, body) => request(url, method, url === path ? { ...body, playlist_id: playlistId } : body);
  const [activeReply, setActiveReply] = useState<string | null>(null);
  const total = countComments(list);
  return (
    <div className="talk__panel">
      <h3>Comments {total}</h3>
      <Composer label="Add a comment…" action="Post" onPost={(body) => send(path, "POST", { body })} />
      {error && <p className="err">{error}</p>}
      <div className="talk__scroll" tabIndex={0} aria-label="Comments">
        {!list.length && <p className="talk__empty">No comments yet.</p>}
        {list.map((c) => (
          <ThreadNode key={c.id} kind="comment" node={c} depth={0} path={path} send={send}
            focused={Number(c.id) === focus} commentFocus={focus}
            activeReply={activeReply} setActiveReply={setActiveReply} />
        ))}
      </div>
    </div>
  );
}

function Questions({ playlistId, videoId, focus, target }: { playlistId: number; videoId: string; focus?: number | null; target?: string | null }) {
  const base = `/playlists/${playlistId}/videos/${encodeURIComponent(videoId)}/questions`;
  const [typed, setTyped] = useState("");
  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("all");
  const [activeReply, setActiveReply] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  useEffect(() => {
    const timer = window.setTimeout(() => setSearch(typed.trim()), 300);
    return () => window.clearTimeout(timer);
  }, [typed]);
  const { list, error, send } = useList(`${base}?q=${encodeURIComponent(search)}&status=${status}${focus ? `&focus=${focus}` : ""}`, 5000);
  return (
    <div className="talk__panel">
      <h3>Q&amp;A</h3>
      <div className="talk__filters">
        <div className="talk__search">
          <Icon n="search" s={16} />
          <input
            type="text"
            placeholder="Search questions in this course…"
            aria-label="Search questions"
            maxLength={200}
            value={typed}
            onChange={(e) => setTyped(e.target.value)}
          />
          {typed && (
            <button
              type="button"
              className="search-clear"
              aria-label="Clear search"
              onClick={() => setTyped("")}
            >
              ×
            </button>
          )}
        </div>
                <Dropdown
          variant="pill"
          className="talk__dd"
          label="Show questions"
          value={status}
          options={QA_STATUS_OPTIONS}
          onChange={setStatus}
        />
      </div>
      <Composer label="Ask a question about this lecture…" action="Ask"
        onPost={(body) => send(base, "POST", { body }).then((r: any) =>
          setNotice(r.pending ? "Your question will appear after it is checked. You will be notified if it is not accepted." : ""))} />
      {notice && <p role="status">{notice}</p>}
      {error && <p className="err">{error}</p>}
      <div className="talk__scroll" tabIndex={0} aria-label="Questions and answers">
        {!list.length && (
          <p className="talk__empty">
            {search ? "No matching questions." : status === "all" ? "No questions yet." : `No ${status} questions.`}
          </p>
        )}
        {list.map((q) => (
          <ThreadNode key={q.id} kind="question" node={q} depth={0} focused={!target && Number(q.id) === focus} target={target} path={base} send={send}
            activeReply={activeReply} setActiveReply={setActiveReply}
            note={search && !q.this_lecture ? <small>From another lecture in this course</small> : null} />
        ))}
      </div>
    </div>
  );
}

export default function Discussion({ playlistId, videoId, focus, commentFocus, target }: { playlistId: number; videoId: string; focus?: number | null; commentFocus?: number | null; target?: string | null }) {
  return (
    <div className="talk">
      <Comments videoId={videoId} playlistId={playlistId} focus={commentFocus} />
      <Questions playlistId={playlistId} videoId={videoId} focus={focus} target={target} />
    </div>
  );
}