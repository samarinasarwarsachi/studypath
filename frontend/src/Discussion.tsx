import React, { useEffect, useRef, useState } from "react";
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
  ytActions,
  onReply,
  smallAvatar,
  showStem,
  children,
}: {
  item: any;
  onEdit: (body: string) => Promise<unknown>;
  onDelete: () => Promise<unknown>;
  ytActions?: boolean;
  onReply?: () => void;
  smallAvatar?: boolean;
  showStem?: boolean;
  children?: React.ReactNode;
}) {
  const [menu, setMenu] = useState(false);
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState("");
      const [vote, setVote] = useState<1 | -1 | 0>(() => (ytActions ? readCommentVote(item.id) : 0));
  const [imgBroken, setImgBroken] = useState(false);

  useEffect(() => {
    setImgBroken(false);
  }, [item.avatar_url]);

  const toggleVote = (dir: 1 | -1) => {
    const next: 1 | -1 | 0 = vote === dir ? 0 : dir;
    setVote(next);
    saveCommentVote(item.id, next);
  };

  const likeCount = (Number(item.likes) || 0) + (vote === 1 ? 1 : 0);
  const run = (job: Promise<unknown>) =>
    job.then(() => { setDraft(null); setError(""); }).catch((e: any) => setError(e.message));

  const mentionMatch = ytActions ? /^(@\S+)([\s\S]*)$/.exec(String(item.body || "")) : null;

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
          <b>{ytActions ? `@${item.username}` : item.username}</b>{" "}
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
        {ytActions && (
          <div className="talk__yt-acts">
            <button
              type="button"
              className={`talk__yt-btn${vote === 1 ? " is-on" : ""}`}
              aria-label="Like comment"
              aria-pressed={vote === 1}
              onClick={() => toggleVote(1)}
            >
              <ThumbSvg />
              {likeCount > 0 && <span>{likeCount}</span>}
            </button>
            <button
              type="button"
              className={`talk__yt-btn${vote === -1 ? " is-on" : ""}`}
              aria-label="Dislike comment"
              aria-pressed={vote === -1}
              onClick={() => toggleVote(-1)}
            >
              <ThumbSvg down />
            </button>
            {onReply && (
              <button type="button" className="talk__yt-rep" onClick={onReply}>
                Reply
              </button>
            )}
          </div>
        )}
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
            {busy ? "Posting…" : action}
          </button>
        </div>
      </div>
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

const countComments = (nodes: any[]): number =>
  nodes.reduce((sum, c) => sum + 1 + countComments(c.replies || []), 0);

function CommentNode({
  node,
  depth,
  path,
  send,
  activeReplyId,
  setActiveReplyId,
  onReplyPosted,
}: {
  node: any;
  depth: number;
  path: string;
  send: (url: string, method: string, body?: object) => Promise<any>;
  activeReplyId: number | null;
  setActiveReplyId: (id: number | null) => void;
  onReplyPosted?: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const replies: any[] = node.replies || [];
  const descendantCount = depth === 0 ? countComments(replies) : replies.length;
  const isReplying = activeReplyId === node.id;

  const actions = (c: any) => ({
    onEdit: (body: string) => send(`/video-comments/${c.id}`, "PATCH", { body }),
    onDelete: () => send(`/video-comments/${c.id}`, "DELETE"),
  });

  // Top-level shows stem when it has replies (collapsed toggle or expanded list);
  // nested levels show stem directly to their own nested replies.
  const hasVisibleChildren = replies.length > 0;
  const showExpandedReplies = replies.length > 0 && (depth > 0 || expanded);

  return (
    <div className="talk__thread">
      <Item
        item={node}
        ytActions
        smallAvatar={depth > 0}
        showStem={hasVisibleChildren}
        onReply={() => setActiveReplyId(isReplying ? null : node.id)}
        {...actions(node)}
      >
        {isReplying && (
          <div className="talk__yt-replybox">
            <Composer
              key={`reply-${node.id}`}
              label={depth > 0 ? `Reply to @${node.username}…` : "Add a reply…"}
              action="Reply"
              initialText={depth > 0 ? `@${node.username} ` : ""}
              autoFocus
              onCancel={() => setActiveReplyId(null)}
              onPost={(body) =>
                send(path, "POST", { body, parent_id: node.id }).then(() => {
                  setActiveReplyId(null);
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
            <button
              type="button"
              className="talk__yt-toggle"
              onClick={() => setExpanded(true)}
            >
              <span>{descendantCount} {descendantCount === 1 ? "reply" : "replies"}</span>
              <ChevronSvg />
            </button>
          </div>
        </div>
      )}

      {showExpandedReplies && (
        <div className={`talk__children${depth > 0 ? " is-nested" : ""}`}>
          {replies.map((child) => (
            <div key={child.id} className="talk__thread-row">
              <span className="talk__elbow is-mid" aria-hidden="true" />
              <CommentNode
                node={child}
                depth={depth + 1}
                path={path}
                send={send}
                activeReplyId={activeReplyId}
                setActiveReplyId={setActiveReplyId}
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
              <button
                type="button"
                className="talk__yt-toggle"
                onClick={() => setExpanded(false)}
              >
                <span>Hide replies</span>
                <ChevronSvg up />
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function Comments({ videoId }: { videoId: string }) {
  const path = `/videos/${encodeURIComponent(videoId)}/comments`;
  const { list, error, send } = useList(path);
  const [activeReplyId, setActiveReplyId] = useState<number | null>(null);
  const total = countComments(list);
  return (
    <div className="talk__panel">
      <h3>Comments {total}</h3>
      <Composer label="Add a comment…" action="Post" onPost={(body) => send(path, "POST", { body })} />
      {error && <p className="err">{error}</p>}
      <div className="talk__scroll" tabIndex={0} aria-label="Comments">
        {!list.length && <p className="talk__empty">No comments yet.</p>}
        {list.map((c) => (
          <CommentNode
            key={c.id}
            node={c}
            depth={0}
            path={path}
            send={send}
            activeReplyId={activeReplyId}
            setActiveReplyId={setActiveReplyId}
          />
        ))}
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