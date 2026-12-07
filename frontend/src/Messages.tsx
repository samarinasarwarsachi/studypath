import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import {
  api,
  useLoad,
  validateMultipartFile,
  type MultipartCategory,
} from "./api";
import {
  MultipartUploadStatus,
  useMultipartUpload,
} from "./MultipartUploadControl";
import {
  Err,
  L,
  Modal,
  REQ_LABEL,
  Reliability,
  TierBadge,
  extOfName,
  mimeFor,
  msgOf,
  useRequestStatus,
  viewFile,
} from "./shared";
import "./messages.css";

/* =====================================================================================
   Messages  (two panes: chats / requests on the left, the open chat on the right)
   Routes: /messages  and  /messages/:uid

   How it works
   1. Find a member by WHAT THEY HAVE (a book name, a research topic, a paper), not by username.
      Only members whose profile is open (resource sharing on) are listed.
   2. Press "Message" to send them a MESSAGE REQUEST (one short message, optionally with a file or one of your notes).
   3. They see it under Requests > Received and can Accept or Decline. After they accept, both can chat,
      and share PDFs, files and personal notes.

   Backend (unchanged): backend/src/routes/messages.ts
   ===================================================================================== */

const IMAGE_EXT = ["png", "jpg", "jpeg", "gif", "webp"];
const REQUEST_MAX = 500; // characters in a message request (the server enforces the same limit)

const ago = (d: string | number | Date) => {
  const m = Math.max(0, Math.round((Date.now() - new Date(d).getTime()) / 6e4));
  return m < 1
    ? "now"
    : m < 60
      ? m + "m"
      : m < 1440
        ? Math.round(m / 60) + "h"
        : m < 10080
          ? Math.round(m / 1440) + "d"
          : new Date(d).toLocaleDateString();
};
const timeOf = (d: string) =>
  new Date(d).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
const dayKey = (d: string) => new Date(d).toDateString();
const dayLabel = (d: string) => {
  const t = new Date(d),
    now = new Date(),
    y = new Date();
  y.setDate(now.getDate() - 1);
  if (t.toDateString() === now.toDateString()) return "Today";
  if (t.toDateString() === y.toDateString()) return "Yesterday";
  return t.toLocaleDateString([], {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: t.getFullYear() === now.getFullYear() ? undefined : "numeric",
  });
};

/* ---- small inline icons for the controls ---- */
const ICONS: Record<string, string> = {
  search:
    "M11 4a7 7 0 1 0 4.2 12.6l4.1 4.1 1.4-1.4-4.1-4.1A7 7 0 0 0 11 4Zm0 2a5 5 0 1 1 0 10 5 5 0 0 1 0-10Z",
  plus: "M11 5h2v6h6v2h-6v6h-2v-6H5v-2h6V5Z",
  send: "M3.4 20.4 21 12 3.4 3.6 3.3 10l12.6 2-12.6 2 .1 6.4Z",
  more: "M6 10.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3Zm6 0a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3Zm6 0a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3Z",
  back: "M14.7 5.3 8 12l6.7 6.7 1.4-1.4L10.8 12l5.3-5.3-1.4-1.4Z",
  close:
    "M6.4 5 12 10.6 17.6 5 19 6.4 13.4 12 19 17.6 17.6 19 12 13.4 6.4 19 5 17.6 10.6 12 5 6.4 6.4 5Z",
};
const Ic = ({ n, s = 20 }: { n: string; s?: number }) => (
  <svg
    width={s}
    height={s}
    viewBox="0 0 24 24"
    fill="currentColor"
    aria-hidden="true"
  >
    <path d={ICONS[n]} />
  </svg>
);

const Avatar = ({ n, size = 44 }: { n?: string; size?: number }) => (
  <div
    className="av"
    style={{ width: size, height: size, fontSize: Math.round(size * 0.4) }}
    aria-hidden="true"
  >
    {(n || "?").slice(0, 2).replace(/^./, (c) => c.toUpperCase())}
  </div>
);

/** Closes a popup menu when the user clicks outside it or presses Escape. */
function useDismiss(open: boolean, onClose: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("mousedown", down);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("mousedown", down);
      document.removeEventListener("keydown", key);
    };
  }, [open]);
  return ref;
}

/* ---- Messenger-style helpers ------------------------------------------------------------------------- */

/** True on phones / tablets (touch keyboard): there, Enter makes a new line and the round button sends, like Messenger. */
const isTouchDevice = () =>
  typeof window !== "undefined" &&
  !!window.matchMedia &&
  window.matchMedia("(pointer: coarse)").matches;

/** Keeps the open chat exactly as tall as the visible area, so when the on-screen keyboard opens the message box rides
 *  on top of the keyboard (like Messenger) instead of being hidden behind it. Sets --m-vh / --m-vt on <html>. */
function useKeyboardInset(active: boolean) {
  useLayoutEffect(() => {
    const vv = window.visualViewport;
    const root = document.documentElement;
    if (!active || !vv) return;
    const sync = () => {
      root.style.setProperty("--m-vh", Math.round(vv.height) + "px");
      root.style.setProperty("--m-vt", Math.round(vv.offsetTop) + "px");
    };
    sync();
    vv.addEventListener("resize", sync);
    vv.addEventListener("scroll", sync);
    return () => {
      vv.removeEventListener("resize", sync);
      vv.removeEventListener("scroll", sync);
      root.style.removeProperty("--m-vh");
      root.style.removeProperty("--m-vt");
    };
  }, [active]);
}

/** A fresh signed link for a file that was sent in the chat. Links expire after about 15 minutes,
 *  so anything that opens a file asks for a new one instead of trusting the link that was loaded earlier. */
async function freshAttachmentLink(m: any): Promise<string> {
  if (m.attachment_file_id) {
    try {
      const r = await api<{ url?: string }>(
        "/storage/files/" + m.attachment_file_id + "/download",
      );
      if (r?.url) return r.url;
    } catch {
      /* fall back to the link that came with the message */
    }
  }
  return m.attachment;
}

/** Open a chat file in the in-app viewer (PDF reader with highlights / pen / text boxes, image viewer ...). */
async function openAttachment(m: any, flash?: (k: "ok" | "err", t: string) => void) {
  const name = m.attachment_name || "File";
  try {
    const url = await freshAttachmentLink(m);
    if (!url) throw new Error("The file is not available.");
    viewFile({ url, name, mime: mimeFor(name, m.attachment_mime) });
  } catch (e) {
    flash?.("err", msgOf(e));
  }
}

/* Images in a chat are downloaded ONCE and then shown from memory. (Before, every 4-second refresh produced a new signed
   link for every picture, so the browser re-downloaded them all the time; sooner or later one request failed and the
   picture turned into a broken icon.) */
const imageCache = new Map<string, string>(); // file id -> blob: URL, kept for the whole session
const imageJobs = new Map<string, Promise<string>>();
function loadChatImage(key: string, m: any): Promise<string> {
  const hit = imageCache.get(key);
  if (hit) return Promise.resolve(hit);
  const running = imageJobs.get(key);
  if (running) return running;
  const job = (async () => {
    let url: string = m.attachment;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await fetch(url);
        if (!res.ok) throw new Error("HTTP " + res.status);
        const obj = URL.createObjectURL(await res.blob());
        imageCache.set(key, obj);
        return obj;
      } catch {
        await new Promise((ok) => setTimeout(ok, 700 * (attempt + 1)));
        url = await freshAttachmentLink(m); // the old link may have expired: ask for a new one
      }
    }
    throw new Error("Image could not be loaded");
  })().finally(() => imageJobs.delete(key));
  imageJobs.set(key, job);
  return job;
}

function ChatImage({ m, onOpen }: { m: any; onOpen: () => void }) {
  const key = String(m.attachment_file_id ?? "m" + m.id);
  const [src, setSrc] = useState<string>(imageCache.get(key) || "");
  const [failed, setFailed] = useState(false);
  const first = useRef<string>(m.attachment); // never changes, so the picture is not reloaded by every refresh
  const load = () => {
    setFailed(false);
    loadChatImage(key, m)
      .then(setSrc)
      .catch(() => {
        setSrc("");
        setFailed(true);
      });
  };
  useEffect(() => {
    if (!imageCache.has(key)) load();
    else setSrc(imageCache.get(key)!);
  }, [key]);
  if (failed)
    return (
      <button className="m-bub__file" onClick={load}>
        <span>🖼️</span>
        <span className="m-bub__fname">{m.attachment_name || "Image"}</span>
        <small>Tap to retry</small>
      </button>
    );
  return src ? (
    <img
      className="m-bub__img"
      src={src}
      alt={m.attachment_name || "Image"}
      onClick={onOpen}
      onError={() => {
        imageCache.delete(key);
        load();
      }}
    />
  ) : (
    <div className="m-bub__img m-bub__img--wait" aria-label="Loading picture" />
  );
}

/** Messenger puts a small time label between messages that are far apart in time. */
const GAP_MS = 15 * 60 * 1000;
const clock = (d: string) =>
  new Date(d).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const stamp = (d: string) => `${dayLabel(d)}, ${clock(d)}`;

/* ---- what a shared message is: decides which options the receiver sees ---- */
type ShareKind = "book" | "note" | "paper";
const SHARE_LABEL: Record<ShareKind, string> = {
  book: "📕 Book · PDF",
  note: "📝 Notes",
  paper: "🔬 Research paper · read only",
};
const SHARE_ICON: Record<ShareKind, string> = {
  book: "📕",
  note: "📝",
  paper: "🔬",
};
const isPdfName = (n?: string) => extOfName(n) === "pdf";
const stripPdf = (n?: string) => String(n || "").replace(/\.pdf$/i, "");

/** One-line preview of a message (used in the chat list and in request cards). */
const previewOf = (x: any): string =>
  x.share_kind
    ? x.share_kind === "note" && !x.attachment
      ? "📝 Shared a note"
      : `${SHARE_ICON[x.share_kind as ShareKind]} Shared ${
          x.share_kind === "book"
            ? "a book"
            : x.share_kind === "paper"
              ? "a research paper"
              : "a PDF note"
        }`
    : x.attachment
      ? "📎 Sent an attachment"
      : x.body || "";

/** Card shown inside a bubble for a shared PDF / note.
 *  Book  -> Read + Save to Books      Notes -> Read + Save to Notes      Research paper -> Read only (nothing else) */
function ShareBox({ m, mine }: { m: any; mine: boolean }) {
  const nav = useNavigate();
  const kind = m.share_kind as ShareKind,
    name: string = m.attachment_name || "",
    hasFile = !!m.attachment_name;
  const isText = kind === "note" && !hasFile; // a written note travels as text
  const firstLine = String(m.body || "")
    .split("\n")[0]
    .slice(0, 150);
  const [open, setOpen] = useState(false),
    [busy, setBusy] = useState(false),
    [err, setErr] = useState(""),
    [more, setMore] = useState(false);
  const [done, setDone] = useState<null | {
    to: "book" | "note";
    collection?: string;
  }>(null);
  const [title, setTitle] = useState(isText ? firstLine : stripPdf(name)),
    [author, setAuthor] = useState(""),
    [collection, setCollection] = useState("Shared Notes");

  const read = () => openAttachment({ ...m, attachment_mime: "application/pdf" });
  const save = async () => {
    setBusy(true);
    setErr("");
    try {
      const body =
        kind === "book"
          ? { title: title.trim(), author: author.trim() }
          : { title: title.trim(), collection: collection.trim() };
      await api("/messages/" + m.id + "/save", { method: "POST", body });
      setDone({
        to: kind === "book" ? "book" : "note",
        collection: collection.trim() || "Shared Notes",
      });
      setOpen(false);
    } catch (e) {
      setErr(msgOf(e));
    }
    setBusy(false);
  };

  return (
    <div className={"m-share m-share--" + kind}>
      <div className="m-share__top">
        <b>{isText ? "📝 Personal note" : SHARE_LABEL[kind]}</b>
        {hasFile && <span className="m-share__file">{name}</span>}
      </div>
      {isText && m.body && (
        <>
          <div className={"m-share__preview" + (more ? " open" : "")}>
            {m.body}
          </div>
          {String(m.body).length > 220 && (
            <button
              className="m-share__more"
              onClick={() => setMore((x) => !x)}
            >
              {more ? "Show less" : "Show the whole note"}
            </button>
          )}
        </>
      )}
      {kind === "paper" && (
        <small className="m-share__ro">
          🔒 Read only. It cannot be saved, downloaded or changed.
        </small>
      )}
      <div className="m-share__acts">
        {hasFile && !m.sending && (
          <button className="pill sm" onClick={read} disabled={!m.attachment}>
            📖 Read
          </button>
        )}
        {!mine && !m.sending && kind === "book" && !done && (
          <button className="pill alt sm" onClick={() => setOpen((o) => !o)}>
            📚 Save to Books
          </button>
        )}
        {!mine && !m.sending && kind === "note" && !done && (
          <button className="pill alt sm" onClick={() => setOpen((o) => !o)}>
            ✍️ Save to Notes
          </button>
        )}
        {done && (
          <>
            <span className="m-share__ok">
              ✓ Saved to{" "}
              {done.to === "book" ? "Books" : `Notes (${done.collection})`}
            </span>
            <button
              className="pill alt sm"
              onClick={() => nav(done.to === "book" ? "/books" : "/notes")}
            >
              Open {done.to === "book" ? "Books" : "Notes"}
            </button>
          </>
        )}
      </div>
      {open && !done && (
        <div className="m-share__form">
          <label>
            {kind === "book" ? "Book title" : "Note title"}
            <input
              value={title}
              maxLength={kind === "book" ? 300 : 150}
              onChange={(e) => setTitle(e.target.value)}
              placeholder={
                kind === "book" ? "Book title" : "Note title (optional)"
              }
            />
          </label>
          {kind === "book" ? (
            <label>
              Author (optional)
              <input
                value={author}
                maxLength={300}
                onChange={(e) => setAuthor(e.target.value)}
                placeholder="Author"
              />
            </label>
          ) : (
            <label>
              Notes collection
              <input
                value={collection}
                maxLength={30}
                onChange={(e) => setCollection(e.target.value)}
                placeholder="e.g. CSE 3109"
              />
            </label>
          )}
          <Err e={err} />
          <div className="m-share__acts">
            <button
              className="pill sm"
              disabled={busy || (kind === "book" && !title.trim())}
              onClick={save}
            >
              {busy
                ? "Saving…"
                : kind === "book"
                  ? "Save to Books"
                  : "Save to Notes"}
            </button>
            <button className="pill alt sm" onClick={() => setOpen(false)}>
              Cancel
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/** Shown under a file that was sent to answer MY request: I rate it right / wrong. The server scores it and updates the sender's tier. */
function RateBar({
  m,
  onRated,
  flash,
}: {
  m: any;
  onRated: () => void;
  flash: (kind: "ok" | "err", text: string) => void;
}) {
  const [busy, setBusy] = useState(false),
    [done, setDone] = useState<null | "right" | "wrong">(null);
  if (!m.request_id) return null;
  const given: string | null = done || m.request_rating || null;
  if (given)
    return (
      <small className={"m-rate m-rate--done " + given}>
        {given === "right"
          ? "👍 You rated this: right resource"
          : "👎 You rated this: wrong resource"}
      </small>
    );
  if (!m.can_rate) return null;
  const rate = async (right: boolean) => {
    if (
      !window.confirm(
        right
          ? "Mark this file as the RIGHT resource? You cannot undo this."
          : "Mark this file as the WRONG resource? You cannot undo this.",
      )
    )
      return;
    setBusy(true);
    try {
      await api("/requests/" + m.request_id + "/rate", {
        method: "POST",
        body: { right },
      });
      setDone(right ? "right" : "wrong");
      flash("ok", "Thanks, your rating was saved");
      onRated();
    } catch (e) {
      flash("err", msgOf(e));
    }
    setBusy(false);
  };
  return (
    <div className="m-rate">
      <small>Was this the resource you asked for?</small>
      <div className="m-share__acts">
        <button className="pill sm" disabled={busy} onClick={() => rate(true)}>
          👍 Right resource
        </button>
        <button
          className="pill alt sm"
          disabled={busy}
          onClick={() => rate(false)}
        >
          👎 Wrong resource
        </button>
      </div>
    </div>
  );
}

/** Pick one of MY OWN notes to share in the chat. */
function NotePicker({
  onClose,
  onPick,
  onDevice,
}: {
  onClose: () => void;
  onPick: (note: any) => Promise<void>;
  onDevice: () => void;
}) {
  const [notes] = useLoad("/notes");
  const [q, setQ] = useState(""),
    [busyId, setBusyId] = useState<number | null>(null);
  const list = L(notes).filter(
    (n) =>
      !q.trim() ||
      `${n.title} ${n.collection}`
        .toLowerCase()
        .includes(q.trim().toLowerCase()),
  );
  const pick = async (n: any) => {
    setBusyId(n.id);
    try {
      await onPick(n);
    } finally {
      setBusyId(null);
    }
  };
  return (
    <Modal onClose={onClose} label="Share one of your notes">
      <h3>Share one of your notes</h3>
      <button className="pill alt sm m-device" onClick={onDevice}>
        📁 Choose a PDF from this device
      </button>
      <small className="c fd-hint">
        Or pick one of your notes. A written note is sent as text. An uploaded
        PDF note is sent as the PDF. Your original note is not changed.
      </small>
      <input
        value={q}
        placeholder="Search your notes"
        aria-label="Search your notes"
        onChange={(e) => setQ(e.target.value)}
      />
      <div className="m-pick">
        {notes === null && <p className="c">Loading your notes…</p>}
        {notes !== null && list.length === 0 && (
          <p className="c">
            {L(notes).length === 0
              ? "You have no notes yet. Create one in Notes first."
              : "No note matches."}
          </p>
        )}
        {list.map((n) => (
          <div className="m-pick__row" key={n.id}>
            <div className="m-pick__main">
              <b title={n.title}>
                {n.has_file ? "📕" : "📝"} {n.title}
              </b>
              <small>
                {n.collection}
                {n.preview ? " · " + n.preview : ""}
              </small>
            </div>
            <button
              className="pill sm"
              disabled={busyId !== null}
              onClick={() => pick(n)}
            >
              {busyId === n.id ? "Sharing…" : "Share"}
            </button>
          </div>
        ))}
      </div>
    </Modal>
  );
}

/** Pick a Book or Research paper from MY OWN library (only items that have a PDF stored), or choose a PDF from this device. */
function LibraryPicker({
  kind,
  onClose,
  onPick,
  onDevice,
}: {
  kind: "book" | "paper";
  onClose: () => void;
  onPick: (item: any) => Promise<void>;
  onDevice: () => void;
}) {
  const [items] = useLoad("/items?kind=" + kind);
  const [q, setQ] = useState(""),
    [busyId, setBusyId] = useState<number | null>(null);
  const all = L(items);
  const ready = all.filter((x) => x.has_file && x.file_status === "ready");
  const list = ready.filter(
    (x) =>
      !q.trim() ||
      `${x.title} ${x.author || ""}`.toLowerCase().includes(q.trim().toLowerCase()),
  );
  const noun = kind === "book" ? "book" : "research paper";
  const pick = async (x: any) => {
    setBusyId(x.id);
    try {
      await onPick(x);
    } finally {
      setBusyId(null);
    }
  };
  return (
    <Modal onClose={onClose} label={`Share a ${noun}`}>
      <h3>{kind === "book" ? "Share a book" : "Share a research paper"}</h3>
      <button className="pill alt sm m-device" onClick={onDevice}>
        📁 Choose a PDF from this device
      </button>
      <small className="c fd-hint">
        Or share one from your own library. {kind === "paper" ? "The receiver can only read it." : "The receiver can read it and save it to their Books."}
      </small>
      <input
        value={q}
        placeholder={kind === "book" ? "Search your books" : "Search your papers"}
        aria-label="Search your library"
        onChange={(e) => setQ(e.target.value)}
      />
      <div className="m-pick">
        {items === null && <p className="c">Loading your library…</p>}
        {items !== null && ready.length === 0 && (
          <p className="c">
            {all.length === 0
              ? `You have no ${noun}s yet.`
              : `None of your ${noun}s has a PDF stored yet. Open it in ${kind === "book" ? "Books" : "Research"} and upload the PDF first.`}
          </p>
        )}
        {items !== null && ready.length > 0 && list.length === 0 && (
          <p className="c">Nothing matches.</p>
        )}
        {list.map((x) => (
          <div className="m-pick__row" key={x.id}>
            <div className="m-pick__main">
              <b title={x.title}>
                {kind === "book" ? "📕" : "🔬"} {x.title}
              </b>
              <small>{[x.author, x.field, x.year].filter(Boolean).join(" · ") || "PDF"}</small>
            </div>
            <button
              className="pill sm"
              disabled={busyId !== null}
              onClick={() => pick(x)}
            >
              {busyId === x.id ? "Sharing…" : "Share"}
            </button>
          </div>
        ))}
      </div>
    </Modal>
  );
}

const STATUS_LABEL: Record<string, string> = {
  pending: "Pending",
  accepted: "Accepted",
  sent: "File sent",
  fulfilled: "Completed",
  rejected: "Declined",
  declined: "Not accepted",
  cancelled: "Cancelled",
  canceled: "Cancelled",
  expired: "Expired",
};
const OPEN_STATUS = ["pending", "accepted", "sent"];
const statusLabel = (s: string) =>
  STATUS_LABEL[s] || (s ? s[0].toUpperCase() + s.slice(1) : "");

type ConvState = {
  status: "none" | "pending" | "accepted" | "declined";
  i_started: boolean;
  connected: boolean;
};

/** A compact status strip at the top of a chat (request sent / wants to connect / declined ...). */
function Notice({
  tone,
  title,
  text,
  children,
}: {
  tone: "info" | "ask" | "no";
  title: string;
  text: string;
  children?: React.ReactNode;
}) {
  return (
    <div className={"m-notice m-notice--" + tone}>
      <div className="m-notice__t">
        <b>{title}</b>
        <small>{text}</small>
      </div>
      {children && <div className="m-notice__a">{children}</div>}
    </div>
  );
}

/* ------------------------------------------------------------------ chat pane */
function Thread({
  me,
  uid,
  name,
  onBack,
  onChanged,
  flash,
}: {
  me: any;
  uid: string;
  name: string;
  onBack: () => void;
  onChanged: () => void;
  flash: (kind: "ok" | "err", text: string) => void;
}) {
  const nav = useNavigate();
  const [msgs, reload] = useLoad("/messages/" + uid),
    [convRaw, reloadConv] = useLoad("/conversations/" + uid);
  const [text, setText] = useState(""),
    [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false),
    [err, setErr] = useState(""),
    [pending, setPending] = useState<any[]>([]);
  const multipart = useMultipartUpload();
  const [menu, setMenu] = useState(false),
    [kind, setKind] = useState<ShareKind | null>(null),
    [shareMenu, setShareMenu] = useState(false),
    [picking, setPicking] = useState(false),
    [lib, setLib] = useState<null | "book" | "paper">(null); // "share a book / paper from my library" window
  const fileRef = useRef<HTMLInputElement>(null),
    pickKind = useRef<ShareKind | null>(null); // ONE hidden file picker, reused for every share option
  const boxRef = useRef<HTMLDivElement>(null),
    taRef = useRef<HTMLTextAreaElement>(null),
    stick = useRef(true);
  const menuRef = useDismiss(menu, () => setMenu(false)),
    shareRef = useDismiss(shareMenu, () => setShareMenu(false));

  // convRaw is null while loading and [] if the request failed (then the server still enforces the rules)
  const cs: ConvState | null =
    convRaw === null
      ? null
      : Array.isArray(convRaw)
        ? { status: "accepted", i_started: false, connected: false }
        : convRaw;
  const isNew = cs?.status === "none"; // first message = message request
  const waiting = cs?.status === "pending" && cs.i_started; // I sent a request, they have not answered
  const askedMe = cs?.status === "pending" && !cs.i_started; // they sent me a request
  const iWasDeclined = cs?.status === "declined" && cs.i_started;
  const iDeclined = cs?.status === "declined" && !cs.i_started;
  const canWrite = !!cs && (cs.status === "accepted" || cs.status === "none");
  const limit = isNew ? REQUEST_MAX : 4000;

  const refreshThread = async () => {
    await Promise.all([reload(), reloadConv()]);
    onChanged();
  };

  // Poll for new messages every 4 s, but only while this browser tab is visible.
  useEffect(() => {
    const i = setInterval(() => {
      if (document.hidden) return;
      reload();
      reloadConv();
    }, 4000);
    return () => clearInterval(i);
  }, [uid]);
  useEffect(() => {
    setText("");
    setFile(null);
    setKind(null);
    setErr("");
    setPending([]);
    setMenu(false);
    setShareMenu(false);
    setPicking(false);
    setLib(null);
    stick.current = true;
    const t = setTimeout(onChanged, 700); // opening a chat marks it as read on the server; refresh the unread dots
    return () => clearTimeout(t);
  }, [uid]);

  const list: any[] = useMemo(() => [...L(msgs), ...pending], [msgs, pending]);
  useEffect(() => {
    const b = boxRef.current;
    if (b && stick.current) b.scrollTop = b.scrollHeight;
  }, [list.length, uid]);
  const onScroll = () => {
    const b = boxRef.current;
    if (b) stick.current = b.scrollHeight - b.scrollTop - b.clientHeight < 90;
  };

  const grow = () => {
    const t = taRef.current;
    if (t) {
      t.style.height = "auto";
      t.style.height = Math.min(t.scrollHeight, 150) + "px";
    }
  };

  const send = async () => {
    const body = text.trim(),
      f = file,
      k = kind;
    if ((!body && !f) || busy || !canWrite) return;
    if (k && f && !isPdfName(f.name)) {
      setErr("Books, notes and research papers must be shared as a PDF.");
      return;
    }
    if ((k === "book" || k === "paper") && !f) {
      setErr("Choose a PDF to share.");
      return;
    }
    setBusy(true);
    setErr("");
    const tmp = {
      id: "tmp-" + Date.now(),
      sender_id: me?.id,
      body,
      created_at: new Date().toISOString(),
      attachment_name: f?.name,
      share_kind: k,
      sending: true,
    };
    setPending((p) => [...p, tmp]);
    stick.current = true;
    setText("");
    setFile(null);
    setKind(null);
    requestAnimationFrame(grow);
    try {
      if (f) {
        if (f.size > 20 * 1024 * 1024) {
          // big file: multipart upload straight to storage, then attach it to the message by file_id
          const category: MultipartCategory =
            k === "paper"
              ? "paper"
              : k === "note"
                ? "lecture_notes"
                : k === "book"
                  ? "textbook"
                  : /\.zip$/i.test(f.name)
                    ? "source_archive"
                    : /\.(pptx?)$/i.test(f.name)
                      ? "presentation"
                      : /^image\//.test(f.type)
                        ? "image"
                        : /^video\//.test(f.type)
                          ? "video"
                          : "lecture_notes";
          validateMultipartFile(f, category);
          const uploaded = await multipart.upload(f, category);
          await api("/messages/" + uid, {
            method: "POST",
            body: {
              body,
              ...(k ? { share_kind: k } : {}),
              file_id: uploaded.fileId,
            },
          });
        } else {
          // small file: sent together with the message as multipart/form-data
          const form = new FormData();
          form.append("file", f);
          if (body) form.append("body", body);
          if (k) form.append("share_kind", k);
          await api("/messages/" + uid, { method: "POST", form });
        }
      } else
        await api("/messages/" + uid, {
          method: "POST",
          body: k ? { body, share_kind: k } : { body },
        });
      await refreshThread();
      setPending((p) => p.filter((x) => x.id !== tmp.id));
      if (isNew)
        flash(
          "ok",
          `Message request sent to ${name}. You can chat once they accept.`,
        );
    } catch (e) {
      setPending((p) => p.filter((x) => x.id !== tmp.id));
      setText(body);
      setFile(f);
      setKind(k);
      setErr(msgOf(e));
    }
    setBusy(false);
  };

  // share one of my own notes (the text in the box becomes the caption)
  const shareNote = async (n: any) => {
    setErr("");
    try {
      await api(`/messages/${uid}/share-note`, {
        method: "POST",
        body: { note_id: n.id, body: text.trim() },
      });
      setText("");
      setPicking(false);
      stick.current = true;
      requestAnimationFrame(grow);
      await refreshThread();
      if (isNew)
        flash(
          "ok",
          `Message request sent to ${name}. You can chat once they accept.`,
        );
    } catch (e) {
      setPicking(false);
      setErr(msgOf(e));
    }
  };

  // share a book / research paper that is already in MY library (no upload needed)
  const shareItem = async (item: any) => {
    setErr("");
    try {
      await api(`/messages/${uid}/share-item`, {
        method: "POST",
        body: { resource_id: item.id, body: text.trim() },
      });
      setText("");
      setLib(null);
      stick.current = true;
      requestAnimationFrame(grow);
      await refreshThread();
      if (isNew)
        flash(
          "ok",
          `Message request sent to ${name}. You can chat once they accept.`,
        );
    } catch (e) {
      setLib(null);
      setErr(msgOf(e));
    }
  };

  const answer = async (action: "accept" | "decline" | "cancel") => {
    if (
      action === "decline" &&
      !window.confirm(
        `Decline the message request from ${name}? They will not be able to message you again unless you write to them.`,
      )
    )
      return;
    if (
      action === "cancel" &&
      !window.confirm(
        "Cancel your message request? The message will be deleted.",
      )
    )
      return;
    try {
      await api("/message-requests/" + uid, {
        method: "PATCH",
        body: { action },
      });
      flash(
        "ok",
        action === "accept"
          ? `You accepted ${name}. You can reply now.`
          : action === "decline"
            ? "Request declined"
            : "Request cancelled",
      );
      if (action === "cancel") {
        onChanged();
        nav("/messages");
        return;
      }
      await refreshThread();
    } catch (e) {
      flash("err", msgOf(e));
    }
  };

  // k = 'book' | 'note' | 'paper' -> PDF only;  k = null -> any image / file
  const choose = (k: ShareKind | null) => {
    pickKind.current = k;
    setShareMenu(false);
    setLib(null);
    setPicking(false);
    const el = fileRef.current;
    if (!el) return;
    el.accept = k ? "application/pdf,.pdf" : "";
    el.click();
  };
  const onFileChosen = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = "";
    if (!f) return;
    const k = pickKind.current;
    if (k && !isPdfName(f.name)) {
      setErr("Please choose a PDF file.");
      return;
    }
    setErr("");
    setFile(f);
    setKind(k);
  };
  const shareText = () => {
    setShareMenu(false);
    setFile(null);
    setKind("note");
    setErr("");
    taRef.current?.focus();
  };
  const clearShare = () => {
    setFile(null);
    setKind(null);
  };

  const block = async () => {
    setMenu(false);
    if (
      !window.confirm(
        `Block ${name}? You will no longer be able to message each other.`,
      )
    )
      return;
    try {
      await api("/blocks/" + uid, { method: "POST" });
      flash("ok", `${name} is blocked. You can unblock them in Settings.`);
      onChanged();
      nav("/messages");
    } catch (e) {
      flash("err", msgOf(e));
    }
  };

  const attachment = (m: any) => {
    if (m.sending && m.attachment_name)
      return (
        <div className="m-bub__file">
          📎 {m.attachment_name} <small>sending…</small>
        </div>
      );
    if (!m.attachment)
      return m.attachment_name ? (
        <div className="m-bub__file">
          📎 {m.attachment_name} <small>unavailable</small>
        </div>
      ) : null;
    const nm = m.attachment_name || "Attachment",
      ext = extOfName(nm);
    if (IMAGE_EXT.includes(ext)) {
      return <ChatImage m={m} onOpen={() => openAttachment(m, flash)} />;
    }
    return (
      <button className="m-bub__file" onClick={() => openAttachment(m, flash)}>
        <span>{ext === "pdf" ? "📕" : "📎"}</span>
        <span className="m-bub__fname">{nm}</span>
        <small>{ext === "pdf" ? "Read" : "View"}</small>
      </button>
    );
  };

  const shareItems: Array<
    | "sep"
    | { icon: string; title: string; sub: string; run: () => void }
  > = [
    {
      icon: "📕",
      title: "Book (PDF)",
      sub: "From my Books or this device",
      run: () => {
        setShareMenu(false);
        setLib("book");
      },
    },
    {
      icon: "🔬",
      title: "Research paper (PDF)",
      sub: "From my Research or this device · read only",
      run: () => {
        setShareMenu(false);
        setLib("paper");
      },
    },
    {
      icon: "📒",
      title: "Notes",
      sub: "One of my notes, or a PDF from this device",
      run: () => {
        setShareMenu(false);
        setPicking(true);
      },
    },
    {
      icon: "✍️",
      title: "Write a text note",
      sub: "Receiver can save it to Notes",
      run: shareText,
    },
    "sep",
    {
      icon: "🖼️",
      title: "Photo or other file",
      sub: "Sent as a normal attachment",
      run: () => choose(null),
    },
  ];

  let lastDay = "";
  return (
    <>
      <header className="m-thread__head">
        <button
          className="m-iconbtn m-thread__back"
          aria-label="Back to conversations"
          onClick={onBack}
        >
          <Ic n="back" />
        </button>
        <Avatar n={name} size={42} />
        <div className="m-thread__who">
          <b>{name}</b>
          <small>
            {waiting
              ? "Message request sent"
              : askedMe
                ? "Wants to connect with you"
                : isNew
                  ? "New message request"
                  : "Study partner"}
          </small>
        </div>
        <div className="m-pop" ref={menuRef}>
          <button
            className="m-iconbtn"
            aria-label="More options"
            aria-haspopup="menu"
            aria-expanded={menu}
            onClick={() => setMenu((m) => !m)}
          >
            <Ic n="more" />
          </button>
          {menu && (
            <div className="m-menu m-menu--down" role="menu">
              <button
                className="m-menu__item m-menu__item--danger"
                role="menuitem"
                onClick={block}
              >
                <span className="m-menu__ic">🚫</span>
                <span className="m-menu__tx">
                  <b>Block {name}</b>
                  <small>You will not be able to message each other</small>
                </span>
              </button>
            </div>
          )}
        </div>
      </header>

      {isNew && (
        <Notice
          tone="info"
          title={`Send ${name} a message request`}
          text="They can accept or decline. Once they accept you can chat and share files and notes. You can attach one file or note to your request."
        />
      )}
      {waiting && (
        <Notice
          tone="info"
          title="Request sent"
          text={`Waiting for ${name} to accept. You can write again once they do.`}
        >
          <button className="pill alt sm" onClick={() => answer("cancel")}>
            Cancel request
          </button>
        </Notice>
      )}
      {askedMe && (
        <Notice
          tone="ask"
          title={`${name} wants to connect with you`}
          text="Accept to reply and share files or notes. Decline if you do not know them."
        >
          <button className="pill sm" onClick={() => answer("accept")}>
            ✓ Accept
          </button>
          <button className="pill alt sm" onClick={() => answer("decline")}>
            Decline
          </button>
        </Notice>
      )}
      {iWasDeclined && (
        <Notice
          tone="no"
          title="Not accepted"
          text={`${name} did not accept your message request, so you cannot send more messages.`}
        />
      )}
      {iDeclined && (
        <Notice
          tone="no"
          title="You declined this request"
          text="Changed your mind? Accept it to start chatting."
        >
          <button className="pill sm" onClick={() => answer("accept")}>
            ✓ Accept
          </button>
        </Notice>
      )}

      <div className="m-thread__body" ref={boxRef} onScroll={onScroll}>
        {msgs === null && <p className="c m-thread__hint">Loading messages…</p>}
        {msgs !== null && list.length === 0 && (
          <div className="m-thread__empty">
            <div>👋</div>
            <b>
              {isNew ? `Introduce yourself to ${name}` : `Say hello to ${name}`}
            </b>
            <p>
              {isNew
                ? "Say who you are and what you are looking for, for example the book or research topic you found them through."
                : "Ask about a book, share a paper, or arrange a study session."}
            </p>
          </div>
        )}
        {list.map((m, i) => {
          const mine = m.sender_id === me?.id,
            prev = list[i - 1],
            next = list[i + 1];
          const newDay = !prev || dayKey(prev.created_at) !== dayKey(m.created_at);
          const farFromPrev =
            !prev ||
            new Date(m.created_at).getTime() - new Date(prev.created_at).getTime() > GAP_MS;
          const near = (a: any, b: any) =>
            !!a &&
            !!b &&
            a.sender_id === b.sender_id &&
            dayKey(a.created_at) === dayKey(b.created_at) &&
            Math.abs(new Date(b.created_at).getTime() - new Date(a.created_at).getTime()) <= GAP_MS;
          const withPrev = near(prev, m) && !farFromPrev,
            withNext = near(m, next);
          const isLastOfMine =
            mine && !list.slice(i + 1).some((x) => x.sender_id === me?.id);
          const textNote = m.share_kind === "note" && !m.attachment_name; // its text is shown inside the note card
          return (
            <React.Fragment key={m.id}>
              {farFromPrev && (
                <div className="m-daysep">
                  <span>{newDay ? stamp(m.created_at) : clock(m.created_at)}</span>
                </div>
              )}
              <div
                className={
                  "m-bub" +
                  (mine ? " me" : "") +
                  (withPrev ? " g-prev" : "") +
                  (withNext ? " g-next" : "") +
                  (m.sending ? " sending" : "") +
                  (m.share_kind || m.attachment ? " rich" : "")
                }
                title={new Date(m.created_at).toLocaleString()}
              >
                {m.share_kind ? <ShareBox m={m} mine={mine} /> : attachment(m)}
                {m.body && !textNote && (
                  <div className="m-bub__text">{m.body}</div>
                )}
                {!mine && (
                  <RateBar
                    m={m}
                    onRated={() => {
                      reload();
                      onChanged();
                    }}
                    flash={flash}
                  />
                )}
              </div>
              {isLastOfMine && (
                <small className="m-status">
                  {m.sending ? "Sending…" : "✓ Sent · " + clock(m.created_at)}
                </small>
              )}
            </React.Fragment>
          );
        })}
      </div>

      {canWrite ? (
        <footer className="m-composer">
          <Err e={err} />
          <MultipartUploadStatus
            progress={multipart.progress}
            paused={multipart.paused}
            onPause={multipart.pause}
            onResume={multipart.resume}
            onCancel={() => {
              void multipart.cancel().catch((e) => setErr(msgOf(e)));
            }}
          />
          {(file || kind) && (
            <div className={"m-attached" + (kind ? " m-share--" + kind : "")}>
              <span>
                {kind ? SHARE_LABEL[kind].split(" · ")[0] + " " : "📎 "}
                {file
                  ? file.name
                  : "Text note (the receiver can save it to Notes)"}
              </span>
              {file && <small>{(file.size / 1024 / 1024).toFixed(2)} MB</small>}
              <button aria-label="Remove attachment" onClick={clearShare}>
                <Ic n="close" s={16} />
              </button>
            </div>
          )}
          <div className="m-composer__box">
            <div className="m-pop" ref={shareRef}>
              <button
                className="m-iconbtn m-iconbtn--plus"
                aria-haspopup="menu"
                aria-expanded={shareMenu}
                aria-label="Share a file or one of your notes"
                title="Share a file or one of your notes"
                onClick={() => setShareMenu((o) => !o)}
              >
                <Ic n="plus" s={24} />
              </button>
              {shareMenu && (
                <div className="m-menu m-menu--up" role="menu">
                  {shareItems.map((it, i) =>
                    it === "sep" ? (
                      <div className="m-menu__sep" key={"s" + i} />
                    ) : (
                      <button
                        key={it.title}
                        className="m-menu__item"
                        role="menuitem"
                        onClick={it.run}
                      >
                        <span className="m-menu__ic">{it.icon}</span>
                        <span className="m-menu__tx">
                          <b>{it.title}</b>
                          <small>{it.sub}</small>
                        </span>
                      </button>
                    ),
                  )}
                </div>
              )}
              <input
                ref={fileRef}
                type="file"
                hidden
                style={{ display: "none" }}
                onChange={onFileChosen}
              />
            </div>
            <div className="m-field">
              <textarea
                ref={taRef}
                rows={1}
                value={text}
                maxLength={limit}
                enterKeyHint="send"
                autoComplete="off"
                autoCorrect="on"
                autoCapitalize="sentences"
                spellCheck
                aria-label={`Message ${name}`}
                placeholder={
                  isNew
                    ? `Write a short request to ${name}…`
                    : kind === "note" && !file
                      ? "Write the text note to share…"
                      : "Aa"
                }
                onChange={(e) => {
                  setText(e.target.value);
                  grow();
                }}
                onFocus={() => {
                  // when the keyboard opens, keep the newest message in view (like Messenger)
                  stick.current = true;
                  setTimeout(() => {
                    const b = boxRef.current;
                    if (b) b.scrollTop = b.scrollHeight;
                  }, 250);
                }}
                onKeyDown={(e) => {
                  // computer: Enter sends, Shift+Enter = new line.  phone / tablet: Enter = new line, the round button sends.
                  if (
                    e.key === "Enter" &&
                    !e.shiftKey &&
                    !e.nativeEvent.isComposing &&
                    !isTouchDevice()
                  ) {
                    e.preventDefault();
                    send();
                  }
                }}
              />
            </div>
            <button
              className="m-send"
              aria-label={isNew ? "Send request" : "Send message"}
              title={isNew ? "Send request" : "Send"}
              disabled={busy || (!text.trim() && !file)}
              onMouseDown={(e) => e.preventDefault()} // keep the keyboard open when the button is pressed
              onClick={send}
            >
              <Ic n="send" s={20} />
            </button>
          </div>
          {isNew && (
            <small className="m-composer__hint">
              {`${text.length}/${REQUEST_MAX} · only one message until ${name} accepts`}
            </small>
          )}
        </footer>
      ) : (
        <footer className="m-composer m-composer--locked">
          {cs === null
            ? "Loading…"
            : askedMe
              ? `Accept ${name}'s request above to reply.`
              : waiting
                ? `Waiting for ${name} to accept your request.`
                : iDeclined
                  ? "Accept the request above to chat."
                  : "You cannot send messages in this conversation."}
        </footer>
      )}

      {picking && (
        <NotePicker
          onClose={() => setPicking(false)}
          onPick={shareNote}
          onDevice={() => choose("note")}
        />
      )}
      {lib && (
        <LibraryPicker
          kind={lib}
          onClose={() => setLib(null)}
          onPick={shareItem}
          onDevice={() => choose(lib)}
        />
      )}
    </>
  );
}

/* ------------------------------------------------------------------ main page */
type Holder = {
  resource_id: number;
  owner_id: string;
  title: string;
  author: string;
  username: string;
  tier: string;
  kind: "book" | "paper";
  field?: string | null;
  publication_name?: string | null;
  year?: number | null;
  rated_count?: number;
  accuracy_pct?: number | null;
};

/** One row of the Requests list: a message request ("dm") or a book / paper file request ("file"). */
type ReqRow = {
  key: string;
  kind: "dm" | "file";
  open: boolean;
  at: string;
  x: any;
};

const STEPS: Array<[string, string, string]> = [
  ["🔍", "Search", "Type a book, paper or research topic to find members who have it."],
  ["✉️", "Send a request", "Introduce yourself in one short message. They accept or decline."],
  ["💬", "Chat and share", "Once accepted, chat and share PDFs, files and your notes."],
];

export function Messages({ me }: { me: any }) {
  const { uid } = useParams(),
    nav = useNavigate(),
    { state } = useLocation() as { state: any };
  const [tab, setTab] = useState<"chats" | "requests">("chats"),
    [dir, setDir] = useState<"to" | "from">("to"),
    [showClosed, setShowClosed] = useState(false);
  useKeyboardInset(!!uid); // the open chat follows the on-screen keyboard
  const [inbox, reloadInbox] = useLoad("/inbox"),
    [toMe, rt] = useLoad("/requests?dir=to"),
    [fromMe, rf] = useLoad("/requests?dir=from");
  const [dmTo, rdt] = useLoad("/message-requests?dir=to"),
    [dmFrom, rdf] = useLoad("/message-requests?dir=from");
  const [conns] = useLoad("/connections");
  const reqs = useRequestStatus();
  const [q, setQ] = useState(""),
    [kindF, setKindF] = useState<"all" | "book" | "paper">("all");
  const [holders, setHolders] = useState<Holder[]>([]),
    [searching, setSearching] = useState(false);
  const [note, setNote] = useState<{ k: "ok" | "err"; t: string } | null>(null),
    [busyId, setBusyId] = useState<number | string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null),
    noteTimer = useRef<any>(null),
    names = useRef<Record<string, string>>({});

  const flash = (k: "ok" | "err", t: string) => {
    setNote({ k, t });
    clearTimeout(noteTimer.current);
    noteTimer.current = setTimeout(() => setNote(null), 4500);
  };
  const refreshAll = () => {
    reloadInbox();
    rt();
    rf();
    rdt();
    rdf();
  };
  useEffect(() => {
    const i = setInterval(() => {
      if (!document.hidden) refreshAll();
    }, 8000);
    return () => {
      clearInterval(i);
      clearTimeout(noteTimer.current);
    };
  }, []);

  // Search by CONTENT, not by username: finds members (profile open / sharing on) who hold a matching book or research paper
  // (title, author, journal, DOI, field or keyword).
  const term = q.trim();
  useEffect(() => {
    if (term.length < 2) {
      setHolders([]);
      setSearching(false);
      return;
    }
    let live = true;
    setSearching(true);
    const t = setTimeout(async () => {
      try {
        const look = (kind: "book" | "paper"): Promise<any[]> =>
          api(
            "/items/search?" +
              new URLSearchParams({ kind, q: term }).toString(),
          )
            .then((r) => L(r).map((x) => ({ ...x, kind })))
            .catch((): any[] => []);
        const [b, p] = await Promise.all([
          kindF === "paper" ? Promise.resolve([]) : look("book"),
          kindF === "book" ? Promise.resolve([]) : look("paper"),
        ]);
        if (live) setHolders([...b, ...p] as Holder[]);
      } finally {
        if (live) setSearching(false);
      }
    }, 300);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [term, kindF]);

  const chats = L(inbox).map((c) => ({
    ...c,
    unread: !!c.unread && c.partner_id !== uid,
  }));
  // "Connected" = people I already chat with (accepted) + people I have an accepted / completed file request with.
  const contactMap = new Map<
    string,
    { id: string; username: string; chat?: any }
  >();
  chats.forEach((c) =>
    contactMap.set(c.partner_id, {
      id: c.partner_id,
      username: c.username,
      chat: c,
    }),
  );
  L(conns).forEach((c) => {
    if (!contactMap.has(c.id))
      contactMap.set(c.id, { id: c.id, username: c.username });
  });
  const contacts = [...contactMap.values()];
  contacts.forEach((c) => {
    names.current[c.id] = c.username;
  });
  holders.forEach((h) => {
    names.current[h.owner_id] = h.username;
  });
  L(dmTo)
    .concat(L(dmFrom))
    .forEach((x) => {
      names.current[x.peer_id] = x.username;
    });
  if (uid && state?.name) names.current[uid] = state.name;
  const activeName = uid ? names.current[uid] || "Conversation" : "";

  const chatOnly = contacts.filter((c) => !c.chat); // connected, but no message yet
  const unreadCount = chats.filter((c) => c.unread).length;

  // group the book / paper matches by the member who holds them
  const owners = useMemo(() => {
    const m = new Map<
      string,
      {
        owner_id: string;
        username: string;
        tier: string;
        rated: number;
        pct: number | null;
        items: Holder[];
      }
    >();
    holders.forEach((h) => {
      const e = m.get(h.owner_id) ?? {
        owner_id: h.owner_id,
        username: h.username,
        tier: h.tier,
        rated: h.rated_count ?? 0,
        pct: h.accuracy_pct ?? null,
        items: [],
      };
      e.items.push(h);
      m.set(h.owner_id, e);
    });
    return [...m.values()];
  }, [holders]);

  const toList = L(toMe),
    fromList = L(fromMe),
    dmToList = L(dmTo),
    dmFromList = L(dmFrom);
  const toCount =
    dmToList.length +
    toList.filter((x) => x.status === "pending" || x.status === "accepted")
      .length;
  const fromCount = fromList.filter((x) => x.status === "sent").length;
  const needsMe = toCount + fromCount;

  // ONE list for message requests and file requests: open ones first, finished ones tucked away under "Closed".
  const allRows: ReqRow[] = [
    ...(dir === "to" ? dmToList : dmFromList).map(
      (x): ReqRow => ({
        key: "dm" + x.peer_id,
        kind: "dm",
        open: x.status === "pending",
        at: x.created_at,
        x,
      }),
    ),
    ...(dir === "to" ? toList : fromList).map(
      (x): ReqRow => ({
        key: "f" + x.id,
        kind: "file",
        open: OPEN_STATUS.includes(x.status),
        at: x.created_at,
        x,
      }),
    ),
  ].sort((a, b) => +new Date(b.at) - +new Date(a.at));
  const openRows = allRows.filter((r) => r.open),
    closedRows = allRows.filter((r) => !r.open);
  const reqLoading = (dir === "to" ? dmTo : dmFrom) === null || (dir === "to" ? toMe : fromMe) === null;

  const openChat = (id: string, name: string) => {
    setQ("");
    nav("/messages/" + id, { state: { name } });
  };

  /* ---- shared runner for request actions ---- */
  const run = async (
    id: number | string,
    job: () => Promise<unknown>,
    ok: string,
  ) => {
    setBusyId(id);
    try {
      await job();
      flash("ok", ok);
      refreshAll();
    } catch (e) {
      flash("err", msgOf(e));
    }
    setBusyId(null);
  };

  /* ---- message request actions ---- */
  const answerDm = (x: any, action: "accept" | "decline" | "cancel") =>
    run(
      "dm" + x.peer_id,
      () =>
        api("/message-requests/" + x.peer_id, {
          method: "PATCH",
          body: { action },
        }),
      action === "accept"
        ? `You accepted ${x.username}. You can reply now.`
        : action === "decline"
          ? "Request declined"
          : "Request cancelled",
    ).then(() => {
      if (action === "accept") openChat(x.peer_id, x.username);
    });

  /* ---- file request actions ---- */
  const act = (id: number | string, action: string, ok: string) =>
    run(
      id,
      () => api("/requests/" + id, { method: "PATCH", body: { action } }),
      ok,
    );
  const sendFile = (
    id: number | string,
    ev: React.ChangeEvent<HTMLInputElement>,
  ) => {
    const f = ev.target.files?.[0];
    ev.target.value = "";
    if (!f) return;
    const form = new FormData();
    form.append("file", f);
    run(
      id,
      () => api(`/requests/${id}/send`, { method: "POST", form }),
      "File sent",
    );
  };
  const sendSaved = (id: number | string) =>
    run(
      id,
      () => api(`/requests/${id}/send`, { method: "POST" }),
      "Your saved file was sent",
    );
  const saveCopy = (id: number | string) =>
    run(
      id,
      () => api(`/requests/${id}/save`, { method: "POST" }),
      "Saved to your collection",
    );
  const requestItem = (h: Holder) =>
    run(
      "h" + h.kind + h.resource_id + h.owner_id,
      async () => {
        await api("/requests", {
          method: "POST",
          body: { resource_id: h.resource_id, owner_id: h.owner_id },
        });
        reqs.mark(h.resource_id, h.owner_id);
      },
      `File request sent to ${h.username}. Track it under Requests.`,
    );

  /* ---- one open message request ---- */
  const renderDm = (x: any) => {
    const off = busyId === "dm" + x.peer_id,
      received = dir === "to";
    return (
      <article className="m-req" key={"dm" + x.peer_id}>
        <div className="m-req__top">
          <Avatar n={x.username} size={38} />
          <div className="m-req__main">
            <div className="m-req__line">
              <b>{x.username}</b>
              <small>{ago(x.created_at)}</small>
            </div>
            <div className="m-req__title">💬 {previewOf(x)}</div>
          </div>
        </div>
        <div className="m-req__meta">
          <span className="chip s-pending">
            {received ? "Message request" : "Waiting for reply"}
          </span>
        </div>
        <div className="m-req__actions">
          {received ? (
            <>
              <button
                className="pill sm"
                disabled={off}
                onClick={() => answerDm(x, "accept")}
              >
                Accept
              </button>
              <button
                className="pill alt sm"
                disabled={off}
                onClick={() => answerDm(x, "decline")}
              >
                Decline
              </button>
              <button
                className="m-link"
                onClick={() => openChat(x.peer_id, x.username)}
              >
                Read message
              </button>
            </>
          ) : (
            <>
              <button
                className="pill alt sm"
                disabled={off}
                onClick={() => answerDm(x, "cancel")}
              >
                Cancel request
              </button>
              <button
                className="m-link"
                onClick={() => openChat(x.peer_id, x.username)}
              >
                Open
              </button>
            </>
          )}
        </div>
      </article>
    );
  };

  /* ---- one open file request (book / research paper) ---- */
  const renderReq = (x: any) => {
    const off = busyId === x.id,
      received = dir === "to";
    const hint = received
      ? x.status === "pending"
        ? `Asking you to share this ${x.kind === "book" ? "book" : "paper"}.`
        : x.status === "accepted"
          ? "You accepted. Now send the file."
          : "File delivered. Waiting for their rating."
      : x.status === "pending"
        ? `Waiting for ${x.username} to reply.`
        : x.status === "accepted"
          ? `${x.username} accepted. The file is on its way.`
          : "You received the file. Save it, then rate it in the chat.";
    return (
      <article className="m-req" key={"f" + x.id}>
        <div className="m-req__top">
          <Avatar n={x.username} size={38} />
          <div className="m-req__main">
            <div className="m-req__line">
              <b>{x.username}</b>
              <small>{ago(x.created_at)}</small>
            </div>
            <div className="m-req__title" title={x.title}>
              {x.kind === "book" ? "📖" : "📄"} {x.title}
            </div>
          </div>
        </div>
        <div className="m-req__meta">
          <span className={"chip s-" + x.status}>{statusLabel(x.status)}</span>
          <span className="m-req__hint">{hint}</span>
        </div>
        <div className="m-req__actions">
          {received && x.status === "pending" && (
            <>
              <button
                className="pill sm"
                disabled={off}
                onClick={() => act(x.id, "accept", "Request accepted")}
              >
                Accept
              </button>
              <button
                className="pill alt sm"
                disabled={off}
                onClick={() => act(x.id, "reject", "Request declined")}
              >
                Reject
              </button>
            </>
          )}
          {received && x.status === "accepted" && (
            <>
              {x.has_stored_file && (
                <button
                  className="pill sm"
                  disabled={off}
                  onClick={() => sendSaved(x.id)}
                >
                  Send my saved file
                </button>
              )}
              <label className={"pill sm" + (x.has_stored_file ? " alt" : "")}>
                {x.has_stored_file ? "Send a different file" : "Send file"}
                <input
                  type="file"
                  hidden
                  style={{ display: "none" }}
                  onChange={(ev) => sendFile(x.id, ev)}
                />
              </label>
            </>
          )}
          {!received && (x.status === "pending" || x.status === "accepted") && (
            <button
              className="pill alt sm"
              disabled={off}
              onClick={() => act(x.id, "cancel", "Request cancelled")}
            >
              Cancel request
            </button>
          )}
          {!received && x.status === "sent" && (
            <>
              <button
                className="pill sm"
                disabled={off}
                onClick={() => saveCopy(x.id)}
              >
                Save
              </button>
              <button
                className="pill alt sm"
                onClick={() => openChat(x.peer_id, x.username)}
              >
                ⭐ Rate in chat
              </button>
            </>
          )}
          <button
            className="m-link"
            onClick={() => openChat(x.peer_id, x.username)}
          >
            💬 Message
          </button>
        </div>
      </article>
    );
  };

  /* ---- one finished request: a single quiet line ---- */
  const renderClosed = (r: ReqRow) => {
    const x = r.x;
    const label =
      r.kind === "dm"
        ? "Not accepted"
        : x.rating
          ? "Rated " + String(x.rating).replace(/_/g, " ")
          : statusLabel(x.status);
    const title =
      r.kind === "dm"
        ? previewOf(x)
        : (x.kind === "book" ? "📖 " : "📄 ") + x.title;
    return (
      <button
        key={r.key}
        className="m-closed"
        onClick={() => openChat(x.peer_id, x.username)}
      >
        <Avatar n={x.username} size={30} />
        <span className="m-closed__t">
          <b>{x.username}</b>
          <small>{title}</small>
        </span>
        <span
          className={
            "chip s-" +
            (r.kind === "dm" || x.status === "rejected" ? "declined" : x.status)
          }
        >
          {label}
        </span>
      </button>
    );
  };

  const contactRow = (c: { id: string; username: string; chat?: any }) => (
    <button
      key={c.id}
      className={
        "m-crow" + (c.id === uid ? " on" : "") + (c.chat?.unread ? " unread" : "")
      }
      aria-current={c.id === uid ? "true" : undefined}
      onClick={() => openChat(c.id, c.username)}
    >
      <Avatar n={c.username} />
      <div className="m-crow__m">
        <div className="m-crow__l">
          <b>{c.username}</b>
          {c.chat && <small>{ago(c.chat.created_at)}</small>}
        </div>
        <div className="m-crow__p">
          {c.chat
            ? (c.chat.mine ? "You: " : "") + previewOf(c.chat)
            : "Connected · tap to message"}
        </div>
      </div>
      {c.chat?.unread && <i className="dot" aria-label="Unread" />}
    </button>
  );

  const itemMeta = (h: Holder) =>
    [h.author, h.field, h.publication_name, h.year].filter(Boolean).join(" · ");

  const focusSearch = () => {
    setTab("chats");
    searchRef.current?.focus();
  };

  return (
    <div className="m-wrap">
      <div className="m-head">
        <h1>Messages</h1>
        <div className="m-head__stats">
          <span className="chip">
            {contacts.length} connection{contacts.length === 1 ? "" : "s"}
          </span>
          {unreadCount > 0 && (
            <span className="chip s-pending">{unreadCount} unread</span>
          )}
        </div>
      </div>

      {note && (
        <div className={"m-toast " + note.k} role="status">
          {note.t}
        </div>
      )}

      <section className={"m-grid" + (uid ? " has-thread" : "")}>
        {/* ---------------- left column ---------------- */}
        <aside className="m-side">
          <div className="m-search">
            <Ic n="search" s={18} />
            <input
              ref={searchRef}
              value={q}
              placeholder="Find members by book, paper or topic"
              onChange={(e) => {
                setQ(e.target.value);
                setTab("chats");
              }}
              aria-label="Find members by the books and research papers they have"
            />
            {q && (
              <button aria-label="Clear search" onClick={() => setQ("")}>
                <Ic n="close" s={16} />
              </button>
            )}
          </div>

          {term ? (
            /* ---- search mode: only the results are shown ---- */
            <>
              <div className="m-kinds" role="group" aria-label="What to search">
                {(
                  [
                    ["all", "All"],
                    ["book", "📖 Books"],
                    ["paper", "📄 Papers"],
                  ] as const
                ).map(([k, l]) => (
                  <button
                    key={k}
                    aria-pressed={kindF === k}
                    className={kindF === k ? "on" : ""}
                    onClick={() => setKindF(k)}
                  >
                    {l}
                  </button>
                ))}
              </div>
              <div className="m-scroll">
                <div className="m-label">
                  {term.length < 2
                    ? "Keep typing…"
                    : searching
                      ? "Searching books and papers…"
                      : `Members who have “${term}”`}
                </div>
                {term.length >= 2 && !searching && owners.length === 0 && (
                  <p className="m-note">
                    No member with an open profile has a matching{" "}
                    {kindF === "book"
                      ? "book"
                      : kindF === "paper"
                        ? "research paper"
                        : "book or research paper"}
                    . Try another title, author, topic or keyword.
                  </p>
                )}
                {owners.map((o) => (
                  <div className="m-hold" key={o.owner_id}>
                    <div className="m-hold__top">
                      <Avatar n={o.username} size={38} />
                      <div className="m-hold__who">
                        <b>{o.username}</b>
                        <span>
                          <TierBadge name={o.tier} />
                          <Reliability pct={o.pct} rated={o.rated} />
                        </span>
                      </div>
                      <button
                        className="pill sm"
                        title={
                          contactMap.has(o.owner_id)
                            ? "Open chat"
                            : "Send a message request"
                        }
                        onClick={() => openChat(o.owner_id, o.username)}
                      >
                        {contactMap.has(o.owner_id) ? "💬 Chat" : "✉️ Message"}
                      </button>
                    </div>
                    <div className="m-hold__items">
                      {o.items.map((h) => {
                        const st = reqs.statusOf(h.resource_id, h.owner_id),
                          key = "h" + h.kind + h.resource_id + h.owner_id;
                        return (
                          <div className="m-hold__item" key={key}>
                            <div className="m-hold__what" title={h.title}>
                              <span>
                                {h.kind === "book" ? "📖" : "📄"} {h.title}
                              </span>
                              {itemMeta(h) && <small>{itemMeta(h)}</small>}
                            </div>
                            <button
                              className="pill alt sm"
                              disabled={!!st || busyId === key}
                              onClick={() => requestItem(h)}
                            >
                              {st ? REQ_LABEL[st] : "Request file"}
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            </>
          ) : (
            <>
              <div className="m-tabs" role="tablist">
                <button
                  role="tab"
                  aria-selected={tab === "chats"}
                  className={tab === "chats" ? "on" : ""}
                  onClick={() => setTab("chats")}
                >
                  Chats{unreadCount > 0 && <b>{unreadCount}</b>}
                </button>
                <button
                  role="tab"
                  aria-selected={tab === "requests"}
                  className={tab === "requests" ? "on" : ""}
                  onClick={() => setTab("requests")}
                >
                  Requests{needsMe > 0 && <b>{needsMe}</b>}
                </button>
              </div>

              <div className="m-scroll">
                {tab === "chats" && (
                  <>
                    {inbox === null && <p className="m-note">Loading…</p>}
                    {inbox !== null && contacts.length === 0 && (
                      <div className="empty">
                        <div>💬</div>
                        <b>No chats yet</b>
                        <p>
                          Search for a book or topic above to find members, then
                          send a message request.
                        </p>
                        <button className="pill sm" onClick={focusSearch}>
                          Find members
                        </button>
                      </div>
                    )}
                    {chats.map((c) =>
                      contactRow({
                        id: c.partner_id,
                        username: c.username,
                        chat: c,
                      }),
                    )}
                    {chatOnly.length > 0 && (
                      <>
                        <div className="m-label">Connected members</div>
                        {chatOnly.map(contactRow)}
                      </>
                    )}
                  </>
                )}

                {tab === "requests" && (
                  <>
                    <div className="m-seg">
                      <button
                        className={dir === "to" ? "on" : ""}
                        onClick={() => setDir("to")}
                      >
                        Received{toCount > 0 && <b>{toCount}</b>}
                      </button>
                      <button
                        className={dir === "from" ? "on" : ""}
                        onClick={() => setDir("from")}
                      >
                        Sent{fromCount > 0 && <b>{fromCount}</b>}
                      </button>
                    </div>

                    {reqLoading && <p className="m-note">Loading…</p>}
                    {!reqLoading && allRows.length === 0 && (
                      <div className="empty">
                        <div>📭</div>
                        <b>
                          {dir === "to" ? "Nothing waiting for you" : "No requests sent"}
                        </b>
                        <p>
                          {dir === "to"
                            ? "Message requests and requests for your books and papers show up here."
                            : "Find a member by book or topic to send a message or file request."}
                        </p>
                        {dir === "from" && (
                          <button className="pill sm" onClick={focusSearch}>
                            Find members
                          </button>
                        )}
                      </div>
                    )}
                    {openRows.map((r) =>
                      r.kind === "dm" ? renderDm(r.x) : renderReq(r.x),
                    )}
                    {closedRows.length > 0 && (
                      <>
                        <button
                          className="m-fold"
                          aria-expanded={showClosed}
                          onClick={() => setShowClosed((s) => !s)}
                        >
                          <span>Closed ({closedRows.length})</span>
                          <span aria-hidden="true">{showClosed ? "▴" : "▾"}</span>
                        </button>
                        {showClosed && closedRows.map(renderClosed)}
                      </>
                    )}
                  </>
                )}
              </div>
            </>
          )}
        </aside>

        {/* ---------------- right column ---------------- */}
        <main className="m-main">
          {uid ? (
            <Thread
              key={uid}
              me={me}
              uid={uid}
              name={activeName}
              onBack={() => nav("/messages")}
              onChanged={refreshAll}
              flash={flash}
            />
          ) : (
            <div className="m-welcome">
              <div className="m-welcome__art">✈️</div>
              <h2>Your study conversations</h2>
              <p>Find classmates through the books and papers they have.</p>
              {needsMe > 0 && (
                <button
                  className="m-welcome__alert"
                  onClick={() => {
                    setDir(toCount > 0 ? "to" : "from");
                    setTab("requests");
                  }}
                >
                  <b>
                    {needsMe} request{needsMe === 1 ? "" : "s"} need
                    {needsMe === 1 ? "s" : ""} you
                  </b>
                  <span>Review →</span>
                </button>
              )}
              <ol className="m-steps">
                {STEPS.map(([ic, t, d], i) => (
                  <li key={t}>
                    <span className="m-steps__n">{i + 1}</span>
                    <span className="m-steps__ic" aria-hidden="true">
                      {ic}
                    </span>
                    <b>{t}</b>
                    <small>{d}</small>
                  </li>
                ))}
              </ol>
              <button className="pill" onClick={focusSearch}>
                🔍 Find members
              </button>
              <small className="m-welcome__foot">
                Only members whose profile is open (resource sharing on) can be
                found. Usernames are not searchable.
              </small>
            </div>
          )}
        </main>
      </section>
    </div>
  );
}