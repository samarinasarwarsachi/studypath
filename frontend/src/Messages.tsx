import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useLocation, useNavigate, useParams } from "react-router-dom";
import { FolderPicker, emptyPick, pickReady, resolveFolder } from "./FolderPicker";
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
import "./chat-extras.css";
import "./messenger-dm.css";
import { Icon, type IconName } from "./icons";
import { EmojiPicker } from "./EmojiPicker";
import { GifPicker, type Gif } from "./GifPicker";
import { VoiceBubble, VoiceRecorderBar, useVoiceRecorder } from "./Voice";
import { MessagesWelcome } from "./MessagesWelcome";
import { gifBody, gifUrlOf, isEmojiOnly, isVoiceName } from "./chatMedia";
import { CHAT_READ_EVENT, isUnread, markChatRead } from "./chatRead";
import { getChatTheme } from "./chatThemes";
import {
  ChatEmojiModal,
  ChatInfoPanel,
  DisappearingModal,
  MuteModal,
  NicknamesModal,
  PinnedMessagesModal,
  ProfileModal,
  ReportModal,
  RestrictModal,
  ThemePickerModal,
  VerifyE2eeModal,
  type ActiveModal,
  type ConversationSettings,
  type InfoSubView,
  type PinnedMessage,
} from "./ChatInfoPanel";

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

const QUICK_REACTIONS = ["\u2764\uFE0F", "\u{1F602}", "\u{1F62E}", "\u{1F622}", "\u{1F620}", "\u{1F44D}"];
const IMAGE_EXT = ["png", "jpg", "jpeg", "gif", "webp"];
const REQUEST_MAX = 500; // characters in a message request (the server enforces the same limit)

const MOBILE_IMAGE_ACCEPT =
  "image/jpeg,image/png,image/jpg,image/*,.jpg,.jpeg,.png,.gif,.webp";

function normalizeMobileImageFile(file: File): File {
  const name = String(file.name || "");
  const ext = extOfName(name);
  let type = file.type || "";
  if (type === "image/jpg") type = "image/jpeg";

  const inferred =
    type === "image/jpeg" || ext === "jpg" || ext === "jpeg" ? "jpg" :
    type === "image/png" || ext === "png" ? "png" :
    "";
  if (!inferred) return file;
  type = inferred === "png" ? "image/png" : "image/jpeg";

  // Some mobile browsers return gallery photos with no/incorrect extension.
  // Give the upload a real supported name and MIME instead of rejecting it as an unknown file.
  const supportedExt =
    (inferred === "jpg" && (ext === "jpg" || ext === "jpeg")) ||
    (inferred === "png" && ext === "png");
  if (supportedExt && file.type === type) return file;

  const base = name.replace(/\.[^.]+$/, "").replace(/[^\w.-]+/g, "-") || "image";
  return new File([file], supportedExt ? name : `${base}.${inferred}`, {
    type,
    lastModified: file.lastModified,
  });
}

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
  reply: "M10 9V5l-7 7 7 7v-4c5 0 8 1.5 11 5-1-6-4-11-11-11Z",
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
function useDismiss(
  open: boolean,
  onClose: () => void,
  additionalRef?: React.RefObject<HTMLElement>,
) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent | TouchEvent) => {
      const target = e.target as Node;
      if (
        !ref.current?.contains(target) &&
        !additionalRef?.current?.contains(target)
      )
        onClose();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("mousedown", down);
    document.addEventListener("touchstart", down);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("mousedown", down);
      document.removeEventListener("touchstart", down);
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
async function openAttachment(m: any, flash?: (k: "ok" | "err", t: string) => void, canEdit = false) {
  const name = m.attachment_name || "File";
  try {
    const url = await freshAttachmentLink(m);
    if (!url) throw new Error("The file is not available.");
    viewFile({ url, name, mime: mimeFor(name, m.attachment_mime), canEdit });
  } catch (e) {
    flash?.("err", msgOf(e));
  }
}

async function downloadAttachment(
  m: any,
  flash?: (k: "ok" | "err", t: string) => void,
) {
  try {
    const url = await freshAttachmentLink(m);
    if (!url) throw new Error("The file is not available.");
    const name = m.attachment_name || "file";
    const response = await fetch(url);
    if (!response.ok) throw new Error("The file could not be downloaded.");
    const blob = await response.blob();
    const objectUrl = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = objectUrl;
    link.download = name;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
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
        <Icon n="image" s={18} />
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
  book: "Book",
  note: "Notes",
  paper: "Research paper",
};
const isPdfName = (n?: string) => extOfName(n) === "pdf";
const stripPdf = (n?: string) => String(n || "").replace(/\.pdf$/i, "");

/** One-line preview of a message (used in the chat list and in request cards). */
const previewOf = (x: any): string => {
  const base = (() => {
    if (x.share_kind) {
      if (x.share_kind === "note" && !x.attachment) return "Shared a note";
      return (
        "Shared " +
        (x.share_kind === "book"
          ? "a book"
          : x.share_kind === "paper"
            ? "a research paper"
            : "a PDF note")
      );
    }
    if (gifUrlOf(x.body)) return "Sent a GIF";
    if (x.attachment)
      return /^audio\//.test(x.attachment_mime || "")
        ? "Sent a voice message"
        : "Sent an attachment";
    return x.body || "";
  })();
  return x.mine && base ? `You: ${base}` : base;
};

/** Card shown inside a bubble for a shared PDF / note.
 *  Book / paper -> Read + Save to personal collection + Download      Notes -> Read + Save to Notes */
function ShareBox({ m, mine, meId, onSaved }: { m: any; mine: boolean; meId: string; onSaved: () => void }) {
  const kind = m.share_kind as ShareKind,
    name: string = m.attachment_name || "",
    hasFile = !!m.attachment_name;
  const isText = kind === "note" && !hasFile;
  const firstLine = String(m.body || "").split("\n")[0].slice(0, 150);
  const [open, setOpen] = useState(false),
    [busy, setBusy] = useState(false),
    [err, setErr] = useState(""),
    [more, setMore] = useState(false);
  const [title, setTitle] = useState(isText ? firstLine : stripPdf(name)),
    [collection, setCollection] = useState("Shared Notes");
  const [pick, setPick] = useState(emptyPick()),
    [toast, setToast] = useState(false),
    [opening, setOpening] = useState(false);
  const noteKey = `studypath:saved-note:${meId}:${m.id}`;
  const savedTo =
    kind === "book" && m.saved_to_books
      ? "Books"
      : kind === "paper" && m.saved_to_papers
        ? "Research Hub"
        : kind === "note" && (m.saved_to_notes || (isText && localStorage.getItem(noteKey)))
          ? "Notes"
        : null;
  const toastTimer = useRef<number | null>(null);
  useEffect(() => () => { if (toastTimer.current) window.clearTimeout(toastTimer.current); }, []);
  const canEdit = Boolean(m.saved_to_books || m.saved_to_papers || m.saved_to_notes);
  const read = async () => {
    setOpening(true);
    setErr("");
    await openAttachment({ ...m, attachment_mime: "application/pdf" }, (_k, text) => setErr(text), canEdit);
    setOpening(false);
  };
  const save = async () => {
    setBusy(true);
    setErr("");
    try {
      if (kind === "book" || kind === "paper") {
        const folder_id = await resolveFolder(pick, kind);
        setPick(emptyPick(folder_id)); // a retry must not create the same folder twice
        await api<{ id: number }>("/messages/" + m.id + "/save", { method: "POST", body: { folder_id } });
        setToast(kind === "book");
        if (kind === "book") {
          if (toastTimer.current) window.clearTimeout(toastTimer.current);
          toastTimer.current = window.setTimeout(() => setToast(false), 1000);
        }
      } else {
        await api("/messages/" + m.id + "/save", { method: "POST", body: { title: title.trim(), collection: collection.trim() } });
        localStorage.setItem(noteKey, "1");
      }
      setOpen(false);
      onSaved();
    } catch (e) {
      setErr(msgOf(e));
    }
    setBusy(false);
  };

  return (
    <div className={"m-share m-share--" + kind}>
      <div className="m-share__top">
        <b>{isText ? "Personal note" : SHARE_LABEL[kind]}</b>
        {hasFile && <span className="m-share__file">{name}</span>}
      </div>
      {isText && m.body && (
        <>
          <div className={"m-share__preview" + (more ? " open" : "")}>{m.body}</div>
          {String(m.body).length > 220 && (
            <button className="m-share__more" onClick={() => setMore((x) => !x)}>
              {more ? "Show less" : "Show the whole note"}
            </button>
          )}
        </>
      )}
      <div className="m-share__acts">
        {hasFile && !m.sending && (
          <button className="pill sm" onClick={read} disabled={!m.attachment || opening}>{opening ? "Opening…" : "Read"}</button>
        )}
        {hasFile && !m.sending && (
          <button className="pill alt sm" onClick={() => void downloadAttachment(m)}>Download</button>
        )}
        {!mine && !m.sending && (kind === "book" || kind === "paper" || kind === "note") && (
          <button
            className="pill alt sm"
            disabled={!!savedTo}
            onClick={() => setOpen((o) => !o)}
          >
            {savedTo
              ? `Saved to ${savedTo}`
              : `Save to ${kind === "book" ? "Books" : kind === "paper" ? "Research Hub" : "Notes"}`}
          </button>
        )}
      </div>
      {!open && <Err e={err} />}
      {toast && createPortal(<div className="m-share-save-toast" role="status">Saved to Books</div>, document.body)}
      {open && (kind === "book" || kind === "paper") &&
        createPortal(
          <Modal onClose={() => setOpen(false)} label={kind === "book" ? "Save book to Books" : "Save paper to Research Hub"}>
            <h3>{kind === "book" ? "Save to Books" : "Save to Research Hub"}</h3>
            <FolderPicker value={pick} onChange={setPick} kind={kind} />
            <Err e={err} />
            <div className="m-share__acts">
              <button className="pill sm" disabled={busy || !pickReady(pick)} onClick={save}>
                {busy ? "Saving…" : kind === "book" ? "Save to Books" : "Save to Research Hub"}
              </button>
              <button className="pill alt sm" onClick={() => setOpen(false)}>Cancel</button>
            </div>
          </Modal>,
          document.body,
        )}
      {open && kind === "note" && (
        <div className="m-share__form">
          <label>
            Note title
            <input value={title} maxLength={150} onChange={(e) => setTitle(e.target.value)} placeholder="Note title (optional)" />
          </label>
          <label>
            Notes collection
            <input value={collection} maxLength={30} onChange={(e) => setCollection(e.target.value)} placeholder="e.g. CSE 3109" />
          </label>
          <Err e={err} />
          <div className="m-share__acts">
            <button className="pill sm" disabled={busy} onClick={save}>
              {busy ? "Saving…" : "Save to Notes"}
            </button>
            <button className="pill alt sm" onClick={() => setOpen(false)}>Cancel</button>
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
          ? "You rated this: right resource"
          : "You rated this: wrong resource"}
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
          Right resource
        </button>
        <button
          className="pill alt sm"
          disabled={busy}
          onClick={() => rate(false)}
        >
          Wrong resource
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
        Choose a PDF from this device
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
                {n.title}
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
        Choose a PDF from this device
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
                {x.title}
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
const statusLabel = (s: string) =>
  STATUS_LABEL[s] || (s ? s[0].toUpperCase() + s.slice(1) : "");
const deliveryLabel = (state?: string) =>
  state === "seen" ? "Seen" : state === "delivered" ? "Delivered" : "Sent";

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
  contacts,
  infoOpen,
  onToggleInfo,
  onBack,
  onChanged,
  flash,
  targetMessageId,
}: {
  me: any;
  uid: string;
  name: string;
  contacts: { id: string; username: string }[];
  infoOpen: boolean;
  onToggleInfo: (open: boolean) => void;
  onBack: () => void;
  onChanged: () => void;
  flash: (kind: "ok" | "err", text: string) => void;
  targetMessageId: string | null;
}) {
  const nav = useNavigate();
  const [msgs, reload, messagesLoadError] = useLoad("/messages/" + uid),
    [convRaw, reloadConv] = useLoad("/conversations/" + uid);
  const [text, setText] = useState(""),
    [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false),
    [err, setErr] = useState(""),
    [pending, setPending] = useState<any[]>([]),
    [replyTo, setReplyTo] = useState<any | null>(null),
    [messageMenuId, setMessageMenuId] = useState<string | null>(null),
    [messageMenuPosition, setMessageMenuPosition] = useState({ top: 0, left: 0 }),
    [reactMenuId, setReactMenuId] = useState<string | null>(null),
    [reactMoreOpen, setReactMoreOpen] = useState(false),
    [reactMenuPos, setReactMenuPos] = useState({ top: 0, left: 0 }),
    [localReactions, setLocalReactions] = useState<Record<string, Array<{ user_id: string; emoji: string }>>>({}),
    [activeMessageActionsId, setActiveMessageActionsId] = useState<string | null>(null),
    [forwardMessage, setForwardMessage] = useState<any | null>(null),
    [forwardQuery, setForwardQuery] = useState(""),
    [forwardBusy, setForwardBusy] = useState(false),
    [forwardErr, setForwardErr] = useState(""),
    [copyToast, setCopyToast] = useState(false),
    [draggingFile, setDraggingFile] = useState(false),
    [infoSubView, setInfoSubView] = useState<InfoSubView>("main"),
    [activeModal, setActiveModal] = useState<ActiveModal>(null),
    [highlightId, setHighlightId] = useState<string | null>(null),
    [pinnedVersion, setPinnedVersion] = useState(0);
  const [editing, setEditing] = useState<null | { id: number }>(null);
  const multipart = useMultipartUpload();
  const [kind, setKind] = useState<ShareKind | null>(null),
    [shareMenu, setShareMenu] = useState(false),
    [picking, setPicking] = useState(false),
    [lib, setLib] = useState<null | "book" | "paper">(null); // "share a book / paper from my library" window
  const fileRef = useRef<HTMLInputElement>(null),
    pickKind = useRef<ShareKind | null>(null); // ONE hidden file picker, reused for every share option
  const boxRef = useRef<HTMLDivElement>(null),
    taRef = useRef<HTMLTextAreaElement>(null),
    copyToastTimer = useRef<any>(null),
    highlightTimer = useRef<any>(null),
    messageMenuAnchorRef = useRef<HTMLButtonElement>(null),
    messageMenuPortalRef = useRef<HTMLDivElement>(null),
    reactAnchorRef = useRef<HTMLButtonElement>(null),
    reactPortalRef = useRef<HTMLDivElement>(null),
    stableKeysRef = useRef<Map<string, string>>(new Map()),
    stick = useRef(true);
  const shareRef = useDismiss(shareMenu, () => setShareMenu(false)),
    reactMenuRef = useDismiss(
      !!reactMenuId,
      () => {
        setReactMenuId(null);
        setReactMoreOpen(false);
        setActiveMessageActionsId(null);
      },
      reactPortalRef,
    ),
    messageMenuRef = useDismiss(
      !!messageMenuId,
      () => {
        setMessageMenuId(null);
        setActiveMessageActionsId(null);
      },
      messageMenuPortalRef,
    );
  const [emojiOpen, setEmojiOpen] = useState(false),
    [gifOpen, setGifOpen] = useState(false);
  const emojiRef = useDismiss(emojiOpen, () => setEmojiOpen(false)),
    gifRef = useDismiss(gifOpen, () => setGifOpen(false));
  const voice = useVoiceRecorder(() => {
    void sendVoice();
  });

  useLayoutEffect(() => {
    if (!messageMenuId) return;
    const positionMenu = () => {
      const anchor = messageMenuAnchorRef.current;
      const menu = messageMenuPortalRef.current;
      if (!anchor || !menu) return;
      const anchorRect = anchor.getBoundingClientRect();
      const vv = window.visualViewport;
      const vh = vv?.height ?? window.innerHeight;
      const vt = vv?.offsetTop ?? 0;
      const vw = vv?.width ?? window.innerWidth;
      const vl = vv?.offsetLeft ?? 0;
      if (
        anchorRect.bottom < vt + 8 ||
        anchorRect.top > vt + vh - 8
      ) {
        setMessageMenuId(null);
        return;
      }
      const menuRect = menu.getBoundingClientRect();
      const topAbove = anchorRect.top - menuRect.height - 8;
      const top = Math.max(
        vt + 8,
        topAbove >= vt + 8
          ? topAbove
          : Math.min(anchorRect.bottom + 8, vt + vh - menuRect.height - 8),
      );
      const preferredLeft = anchorRect.left > vl + vw / 2
        ? anchorRect.right - menuRect.width
        : anchorRect.left;
      const left = Math.max(
        vl + 8,
        Math.min(preferredLeft, vl + vw - menuRect.width - 8),
      );
      setMessageMenuPosition((current) =>
        current.top === top && current.left === left
          ? current
          : { top, left },
      );
    };
    positionMenu();
    window.addEventListener("resize", positionMenu);
    window.addEventListener("scroll", positionMenu, true);
    window.visualViewport?.addEventListener("resize", positionMenu);
    window.visualViewport?.addEventListener("scroll", positionMenu);
    return () => {
      window.removeEventListener("resize", positionMenu);
      window.removeEventListener("scroll", positionMenu, true);
      window.visualViewport?.removeEventListener("resize", positionMenu);
      window.visualViewport?.removeEventListener("scroll", positionMenu);
    };
  }, [messageMenuId]);

  useLayoutEffect(() => {
    if (!reactMenuId) return;
    const positionReact = () => {
      const anchor = reactAnchorRef.current;
      const pop = reactPortalRef.current;
      if (!anchor || !pop) return;
      const ar = anchor.getBoundingClientRect();
      const vv = window.visualViewport;
      const vh = vv?.height ?? window.innerHeight;
      const vt = vv?.offsetTop ?? 0;
      const vw = vv?.width ?? window.innerWidth;
      const vl = vv?.offsetLeft ?? 0;
      if (ar.bottom < vt + 8 || ar.top > vt + vh - 8) {
        setReactMenuId(null);
        setReactMoreOpen(false);
        return;
      }
      const pr = pop.getBoundingClientRect();
      const topAbove = ar.top - pr.height - 8;
      const top = Math.max(
        vt + 8,
        topAbove >= vt + 8 ? topAbove : Math.min(ar.bottom + 8, vt + vh - pr.height - 8),
      );
      const centered = ar.left + ar.width / 2 - pr.width / 2;
      const left = Math.max(vl + 8, Math.min(centered, vl + vw - pr.width - 8));
      setReactMenuPos((cur) => (cur.top === top && cur.left === left ? cur : { top, left }));
    };
    positionReact();
    window.addEventListener("resize", positionReact);
    window.addEventListener("scroll", positionReact, true);
    return () => {
      window.removeEventListener("resize", positionReact);
      window.removeEventListener("scroll", positionReact, true);
    };
  }, [reactMenuId, reactMoreOpen]);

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

  const settings: ConversationSettings = useMemo(() => {
    const raw = (!Array.isArray(convRaw) && convRaw?.settings) || {};
    return {
      theme_id: raw.theme_id || "default",
      quick_emoji: raw.quick_emoji || null,
      nickname_me: raw.nickname_me || null,
      nickname_other: raw.nickname_other || null,
      my_name: raw.my_name || me?.username || "You",
      other_name: raw.other_name || name,
      muted_until: raw.muted_until || null,
      is_muted: !!raw.is_muted,
      allow_sharing: raw.allow_sharing !== false,
      disappearing_seconds: raw.disappearing_seconds || null,
      read_receipts: raw.read_receipts !== false,
      is_restricted: !!raw.is_restricted,
      e2ee_verified_at: raw.e2ee_verified_at || null,
      safety_numbers: Array.isArray(raw.safety_numbers) ? raw.safety_numbers : null,
    };
  }, [convRaw, me?.username, name]);
  const displayName = settings.nickname_other || name;
  const pinnedCount: number = !Array.isArray(convRaw) && convRaw?.pinned_count ? Number(convRaw.pinned_count) : 0;
  const latestPinned: PinnedMessage | null = !Array.isArray(convRaw) && convRaw?.latest_pinned ? convRaw.latest_pinned : null;
  const chatTheme = getChatTheme(settings.theme_id);
  const isCustomTheme = chatTheme.id !== "default";
  const isDarkWall = chatTheme.id === "glow_pup" || chatTheme.id === "odyssey";
  const statusText = waiting
    ? "Message request sent"
    : askedMe
      ? "Wants to connect with you"
      : isNew
        ? "New message request"
        : settings.disappearing_seconds === 86400
          ? "Disappearing messages: 24h"
          : "Study partner";

  const themeStyle = isCustomTheme
    ? ({
        "--ct-head": chatTheme.headerBg,
        "--ct-head-ink": chatTheme.headerText,
        "--ct-wall": chatTheme.wallpaper,
        "--ct-wall-size": chatTheme.bgSize || "cover",
        "--ct-wall-repeat": chatTheme.bgRepeat || "no-repeat",
        "--ct-out": chatTheme.outgoing,
        "--ct-out-ink": chatTheme.outgoingText,
        "--ct-in": chatTheme.incoming,
        "--ct-in-ink": chatTheme.incomingText,
        "--ct-comp": chatTheme.composerBg,
        "--ct-accent": chatTheme.accent,
      } as React.CSSProperties)
    : undefined;

  const updateSettings = async (patch: Record<string, any>) => {
    try {
      await api(`/conversations/${uid}/settings`, { method: "PATCH", body: patch });
      await reloadConv();
      onChanged();
    } catch (e) {
      flash("err", msgOf(e));
    }
  };

  const toggleReaction = async (message: any, emoji: string) => {
    const key = String(message.id);
    const current: Array<{ user_id: string; emoji: string }> =
      localReactions[key] ?? (Array.isArray(message.reactions) ? message.reactions : []);
    const mineReact = current.find((r) => r.user_id === me?.id);
    const next = mineReact?.emoji === emoji
      ? current.filter((r) => r.user_id !== me?.id)
      : [...current.filter((r) => r.user_id !== me?.id), { user_id: me?.id, emoji }];
    setLocalReactions((prev) => ({ ...prev, [key]: next }));
    setReactMenuId(null);
    setReactMoreOpen(false);
    setActiveMessageActionsId(null);
    try {
      const res = await api<{ reactions?: Array<{ user_id: string; emoji: string }> }>(
        `/messages/${message.id}/reaction`,
        { method: "PUT", body: { emoji } },
      );
      if (Array.isArray(res?.reactions)) {
        setLocalReactions((prev) => ({ ...prev, [key]: res.reactions! }));
      }
    } catch (e) {
      setLocalReactions((prev) => {
        const copy = { ...prev };
        delete copy[key];
        return copy;
      });
      flash("err", msgOf(e));
    }
  };

  const togglePin = async (messageId: number | string, pin: boolean) => {
    setMessageMenuId(null);
    setActiveMessageActionsId(null);
    try {
      await api(`/messages/${messageId}/pin`, { method: "PATCH", body: { pinned: pin } });
      setPinnedVersion((v) => v + 1);
      await refreshThread();
      flash("ok", pin ? "Message pinned" : "Message unpinned");
    } catch (e) {
      flash("err", msgOf(e));
    }
  };

  const jumpToMessage = (id: number | string) => {
    const key = String(id);
    if (window.innerWidth < 1180) onToggleInfo(false);
    requestAnimationFrame(() => {
      const container = boxRef.current;
      if (!container) return;
      const el = container.querySelector(`[data-msg-id="${CSS.escape(key)}"]`) as HTMLElement | null;
      if (!el) {
        flash("err", "This message is older than the currently loaded messages.");
        return;
      }
      stick.current = false;
      el.scrollIntoView({ behavior: "smooth", block: "center" });
      setHighlightId(key);
      clearTimeout(highlightTimer.current);
      highlightTimer.current = setTimeout(() => setHighlightId(null), 1700);
    });
  };

  const refreshThread = async () => {
    await Promise.all([reload(), reloadConv()]);
    onChanged();
  };

  // Poll for new messages every 4 s while this tab is visible, and at once when I come back to it
  // (fetching the chat is what tells the sender that I have seen it).
  useEffect(() => {
    const poll = () => {
      if (document.hidden) return;
      reload();
      reloadConv();
    };
    const i = setInterval(poll, 4000);
    window.addEventListener("focus", poll);
    document.addEventListener("visibilitychange", poll);
    return () => {
      clearInterval(i);
      window.removeEventListener("focus", poll);
      document.removeEventListener("visibilitychange", poll);
    };
  }, [uid]);
  useEffect(() => {
    setText("");
    setFile(null);
    setKind(null);
    setReplyTo(null);
    setEditing(null);
    setErr("");
    setPending([]);
    setInfoSubView("main");
    setActiveModal(null);
    setMessageMenuId(null);
    setReactMenuId(null);
    setReactMoreOpen(false);
    setLocalReactions({});
    setActiveMessageActionsId(null);
    stableKeysRef.current.clear();
    setForwardMessage(null);
    setShareMenu(false);
    setPicking(false);
    setLib(null);
    stick.current = true;
    // Wait until the thread fetch marks the chat read on the server, then refresh inbox/badges.
    let active = true;
    void reload().finally(() => { if (active) onChanged(); });
    return () => {
      active = false;
      clearTimeout(copyToastTimer.current);
      clearTimeout(highlightTimer.current);
    };
  }, [uid]);

  const list: any[] = useMemo(() => {
    const server = L(msgs);
    if (!pending.length) return server;
    const serverIds = new Set(server.map((x) => String(x.id)));
    const visiblePending = pending.filter(
      (p) => !p.serverId || !serverIds.has(String(p.serverId)),
    );
    return visiblePending.length ? [...server, ...visiblePending] : server;
  }, [msgs, pending]);
  const focusedTargetRef = useRef("");
  useEffect(() => {
    if (!targetMessageId || focusedTargetRef.current === targetMessageId) return;
    if (!list.some((message) => String(message.id) === targetMessageId)) return;
    focusedTargetRef.current = targetMessageId;
    jumpToMessage(targetMessageId);
  }, [list, targetMessageId]);
  const lastId = list.length
    ? (list[list.length - 1].client_key ||
        stableKeysRef.current.get(String(list[list.length - 1].id)) ||
        list[list.length - 1].id)
    : null;
  const prevUidRef = useRef(uid);
  useLayoutEffect(() => {
    if (prevUidRef.current !== uid) {
      prevUidRef.current = uid;
      stick.current = true;
    }
    const b = boxRef.current;
    if (b && stick.current) b.scrollTop = b.scrollHeight;
  }, [lastId, list.length, uid]);
  // Pictures, GIFs and cards get their height after they appear: stay on the newest message while they load.
  useEffect(() => {
    const b = boxRef.current;
    if (!b) return;
    const pin = () => {
      if (stick.current) b.scrollTop = b.scrollHeight;
    };
    const resize = new ResizeObserver(pin);
    resize.observe(b);
    const changes = new MutationObserver(pin);
    changes.observe(b, { childList: true, subtree: true });
    b.addEventListener("load", pin, true);
    return () => {
      resize.disconnect();
      changes.disconnect();
      b.removeEventListener("load", pin, true);
    };
  }, [uid]);
  // The newest message from the other person is on screen: clear its dot and badge now.
  const serverMsgs = L(msgs);
  const lastServerId = serverMsgs.length ? serverMsgs[serverMsgs.length - 1].id : null;
  const lastReceived = [...serverMsgs].reverse().find((x) => x.sender_id !== me?.id)?.created_at;
  const lastSeenRef = useRef<string | null>(null);
  useEffect(() => {
    if (lastReceived && me?.id) markChatRead(me.id, uid, lastReceived);
    const latestKey = lastServerId === null ? null : `${uid}:${lastServerId}`;
    if (latestKey && lastSeenRef.current && lastSeenRef.current !== latestKey) {
      onChanged();
    }
    lastSeenRef.current = latestKey;
  }, [lastReceived, lastServerId, uid, me?.id]);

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

  const startEdit = (m: any) => {
    setMessageMenuId(null);
    setActiveMessageActionsId(null);
    setReplyTo(null);
    setFile(null);
    setKind(null);
    setErr("");
    setEditing({ id: m.id });
    setText(m.body || "");
    requestAnimationFrame(() => {
      taRef.current?.focus();
      grow();
    });
  };
  const cancelEdit = () => {
    setEditing(null);
    setText("");
    requestAnimationFrame(grow);
  };
  const saveEdit = async () => {
    const body = text.trim();
    if (!editing || !body || busy) return;
    setBusy(true);
    setErr("");
    try {
      await api(`/messages/${editing.id}`, { method: "PATCH", body: { body } });
      cancelEdit();
      await refreshThread();
    } catch (e) {
      setErr(msgOf(e));
    }
    setBusy(false);
  };

  const send = async () => {
    if (editing) return saveEdit();
    const body = text.trim(),
      f = file,
      k = kind,
      reply = replyTo;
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
    const tmpKey = "tmp-" + Date.now() + "-" + Math.random().toString(36).slice(2, 6);
    const tmp = {
      id: tmpKey,
      client_key: tmpKey,
      sender_id: me?.id,
      body,
      created_at: new Date().toISOString(),
      attachment_name: f?.name,
      share_kind: k,
      reply_to: reply
        ? {
            id: reply.id,
            sender_id: reply.sender_id,
            body: reply.body,
            is_removed: reply.is_removed,
            username: reply.sender_id === me?.id ? (settings.nickname_me || me?.username || "You") : displayName,
            share_kind: reply.share_kind,
            attachment_name: reply.attachment_name,
          }
        : null,
      sending: true,
    };
    setPending((p) => [...p, tmp]);
    stick.current = true;
    setText("");
    setFile(null);
    setKind(null);
    setReplyTo(null);
    requestAnimationFrame(grow);
    try {
      let created: any = null;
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
          created = await api("/messages/" + uid, {
            method: "POST",
            body: {
              body,
              ...(k ? { share_kind: k } : {}),
              ...(reply ? { reply_to_id: reply.id } : {}),
              file_id: uploaded.fileId,
            },
          });
        } else {
          // small file: sent together with the message as multipart/form-data
          const form = new FormData();
          form.append("file", f);
          if (body) form.append("body", body);
          if (k) form.append("share_kind", k);
          if (reply) form.append("reply_to_id", String(reply.id));
          created = await api("/messages/" + uid, { method: "POST", form });
        }
      } else
        created = await api("/messages/" + uid, {
          method: "POST",
          body: { body, ...(k ? { share_kind: k } : {}), ...(reply ? { reply_to_id: reply.id } : {}) },
        });
      if (created?.id != null) {
        stableKeysRef.current.set(String(created.id), tmp.id);
        setPending((p) =>
          p.map((x) =>
            x.id === tmp.id
              ? {
                  ...x,
                  sending: false,
                  serverId: created.id,
                  delivery_state: "sent",
                  created_at: created.created_at || x.created_at,
                  attachment: created.attachment ?? x.attachment,
                  attachment_name: created.attachment_name ?? x.attachment_name,
                }
              : x,
          ),
        );
      }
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
      setReplyTo(reply);
      setErr(msgOf(e));
    }
    setBusy(false);
  };

  /* ---- Messenger-style extras: emoji, GIF, thumbs-up and voice messages ---- */
  const addEmoji = (emoji: string) => {
    const t = taRef.current;
    const at = t?.selectionStart ?? text.length,
      to = t?.selectionEnd ?? at;
    setText((text.slice(0, at) + emoji + text.slice(to)).slice(0, limit));
    requestAnimationFrame(() => {
      if (!t) return;
      t.focus();
      const p = at + emoji.length;
      t.setSelectionRange(p, p);
      grow();
    });
  };

  // sends a ready-made text (a GIF or a thumbs-up) straight away
  const sendQuick = async (body: string) => {
    if (busy || !canWrite) return;
    const reply = replyTo;
    setErr("");
    setBusy(true);
    const tmpKey = "tmp-" + Date.now() + "-" + Math.random().toString(36).slice(2, 6);
    const tmp = {
      id: tmpKey,
      client_key: tmpKey,
      sender_id: me?.id,
      body,
      created_at: new Date().toISOString(),
      reply_to: reply
        ? {
            id: reply.id,
            sender_id: reply.sender_id,
            body: reply.body,
            is_removed: reply.is_removed,
            username: reply.sender_id === me?.id ? (settings.nickname_me || me?.username || "You") : displayName,
            share_kind: reply.share_kind,
            attachment_name: reply.attachment_name,
          }
        : null,
      sending: true,
    };
    setPending((p) => [...p, tmp]);
    setReplyTo(null);
    stick.current = true;
    try {
      const created: any = await api("/messages/" + uid, {
        method: "POST",
        body: { body, ...(reply ? { reply_to_id: reply.id } : {}) },
      });
      if (created?.id != null) {
        stableKeysRef.current.set(String(created.id), tmp.id);
        setPending((p) =>
          p.map((x) =>
            x.id === tmp.id
              ? {
                  ...x,
                  sending: false,
                  serverId: created.id,
                  delivery_state: "sent",
                  created_at: created.created_at || x.created_at,
                }
              : x,
          ),
        );
      }
      await refreshThread();
    } catch (e) {
      setReplyTo(reply);
      setErr(msgOf(e));
    }
    setPending((p) => p.filter((x) => x.id !== tmp.id));
    setBusy(false);
  };
  const sendGif = (g: Gif) => {
    setGifOpen(false);
    void sendQuick(gifBody(g.url));
  };

  const startVoice = async () => {
    setErr("");
    setEmojiOpen(false);
    setGifOpen(false);
    try {
      await voice.start();
    } catch (e: any) {
      setErr(e?.message || "The microphone could not be started.");
    }
  };
  const sendVoice = async () => {
    if (!voice.recording) return;
    const rec = await voice.stop();
    if (!rec) {
      setErr("That recording was too short. Hold on a little longer and try again.");
      return;
    }
    if (busy || !canWrite) return;
    const reply = replyTo;
    setBusy(true);
    const tmpKey = "tmp-" + Date.now() + "-" + Math.random().toString(36).slice(2, 6);
    const tmp = {
      id: tmpKey,
      client_key: tmpKey,
      sender_id: me?.id,
      body: "",
      created_at: new Date().toISOString(),
      attachment_name: rec.file.name,
      sending: true,
    };
    setPending((p) => [...p, tmp]);
    setReplyTo(null);
    stick.current = true;
    try {
      const form = new FormData();
      form.append("file", rec.file);
      if (reply) form.append("reply_to_id", String(reply.id));
      const created: any = await api("/messages/" + uid, { method: "POST", form });
      if (created?.id != null) {
        stableKeysRef.current.set(String(created.id), tmp.id);
        setPending((p) =>
          p.map((x) =>
            x.id === tmp.id
              ? {
                  ...x,
                  sending: false,
                  serverId: created.id,
                  delivery_state: "sent",
                  created_at: created.created_at || x.created_at,
                  attachment: created.attachment ?? x.attachment,
                  attachment_name: created.attachment_name ?? x.attachment_name,
                }
              : x,
          ),
        );
      }
      await refreshThread();
    } catch (e) {
      setReplyTo(reply);
      setErr(msgOf(e));
    }
    setPending((p) => p.filter((x) => x.id !== tmp.id));
    setBusy(false);
  };

  const unsend = async (message: any) => {
    if (!window.confirm("Unsend this message?")) return;
    try {
      await api(`/messages/${message.id}`, { method: "DELETE" });
      if (String(replyTo?.id) === String(message.id)) setReplyTo(null);
      if (editing?.id === message.id) cancelEdit();
      await refreshThread();
    } catch (e) {
      // "Not found" from the router means the running API is older than this page.
      const text = msgOf(e);
      setErr(text === "Not found" ? "Unsend is not available: restart or redeploy the backend." : text);
    }
  };
  const copyMessage = async (message: any) => {
    const value = gifUrlOf(message.body) || message.body || message.attachment_name ||
      (message.share_kind ? `Shared ${message.share_kind}` : "");
    setMessageMenuId(null);
    setActiveMessageActionsId(null);
    if (!value) {
      flash("err", "This message has no text to copy.");
      return;
    }
    try {
      await navigator.clipboard.writeText(value);
      setCopyToast(true);
      clearTimeout(copyToastTimer.current);
      copyToastTimer.current = setTimeout(() => setCopyToast(false), 1000);
    } catch {
      flash("err", "Could not copy this message.");
    }
  };
  const forwardTo = async (contact: { id: string; username: string }) => {
    if (!forwardMessage || forwardBusy) return;
    setForwardBusy(true);
    setForwardErr("");
    try {
      await api(`/messages/${contact.id}`, {
        method: "POST",
        body: {
          body: forwardMessage.body || "",
          ...(forwardMessage.attachment_file_id != null
            ? { file_id: forwardMessage.attachment_file_id }
            : {}),
          ...(forwardMessage.share_kind
            ? { share_kind: forwardMessage.share_kind }
            : {}),
        },
      });
      setForwardMessage(null);
      setForwardQuery("");
      onChanged();
      flash("ok", `Forwarded to ${contact.username}`);
    } catch (e) {
      setForwardErr(msgOf(e));
    } finally {
      setForwardBusy(false);
    }
  };
  const forwardContacts = contacts.filter((contact) =>
    contact.id !== uid &&
    contact.username.toLowerCase().includes(forwardQuery.trim().toLowerCase()),
  );
  const isFileDrag = (e: React.DragEvent<HTMLElement>) =>
    Array.from(e.dataTransfer.types).includes("Files");
  const handleFileDragEnter = (e: React.DragEvent<HTMLElement>) => {
    if (!isFileDrag(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
    setDraggingFile(true);
  };
  const handleFileDragOver = (e: React.DragEvent<HTMLElement>) => {
    if (!isFileDrag(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
  };
  const handleFileDragLeave = (e: React.DragEvent<HTMLElement>) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null))
      setDraggingFile(false);
  };
  const handleFileDrop = (e: React.DragEvent<HTMLElement>) => {
    const dropped = e.dataTransfer.files?.[0];
    if (!isFileDrag(e) && !dropped) return;
    e.preventDefault();
    setDraggingFile(false);
    if (!dropped) return;
    pickKind.current = null;
    setFile(dropped);
    setKind(null);
    setErr("");
  };

  // share one of my own notes (the text in the box becomes the caption)
  const shareNote = async (n: any) => {
    setErr("");
    try {
      await api(`/messages/${uid}/share-note`, {
        method: "POST",
        body: { note_id: n.id, body: text.trim(), ...(replyTo ? { reply_to_id: replyTo.id } : {}) },
      });
      setText("");
      setReplyTo(null);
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
        body: { resource_id: item.id, body: text.trim(), ...(replyTo ? { reply_to_id: replyTo.id } : {}) },
      });
      setText("");
      setReplyTo(null);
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
    el.accept = k
      ? "application/pdf,.pdf"
      : `${MOBILE_IMAGE_ACCEPT},.pdf,.txt,.md,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.csv,.zip`;
    el.click();
  };
  const onFileChosen = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    e.target.value = "";
    if (!f) return;
    const k = pickKind.current;
    pickKind.current = null;
    if (k && !isPdfName(f.name)) {
      setErr("Please choose a PDF file.");
      return;
    }
    const normalized = normalizeMobileImageFile(f);
    setErr("");
    setFile(normalized);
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
    if (
      !window.confirm(
        `Block ${displayName}? You will no longer be able to message each other.`,
      )
    )
      return;
    try {
      await api("/blocks/" + uid, { method: "POST" });
      flash("ok", `${displayName} is blocked. You can unblock them in Settings.`);
      onChanged();
      nav("/messages");
    } catch (e) {
      flash("err", msgOf(e));
    }
  };

  const attachment = (m: any, mine: boolean) => {
    if (m.sending && isVoiceName(m.attachment_name))
      return (
        <div className="m-bub__file">
          <Icon n="mic" s={16} /> Sending voice message…
        </div>
      );
    if (m.sending && m.attachment_name)
      return (
        <div className="m-bub__file">
          <Icon n="clip" s={16} /> {m.attachment_name} <small>sending…</small>
        </div>
      );
    if (!m.attachment)
      return m.attachment_name ? (
        <div className="m-bub__file">
          <Icon n="clip" s={16} /> {m.attachment_name} <small>unavailable</small>
        </div>
      ) : null;
    if (isVoiceName(m.attachment_name))
      return (
        <VoiceBubble
          id={String(m.attachment_file_id ?? "m" + m.id)}
          name={m.attachment_name}
          mine={mine}
          getUrl={() => freshAttachmentLink(m)}
        />
      );
    const nm = m.attachment_name || "Attachment",
      ext = extOfName(nm);
    if (IMAGE_EXT.includes(ext)) {
      return <ChatImage m={m} onOpen={() => openAttachment(m, flash)} />;
    }
    const canEdit = Boolean(m.saved_to_books || m.saved_to_papers || m.saved_to_notes);
    return (
      <button className="m-bub__file" onClick={() => openAttachment(m, flash, canEdit)}>
        <Icon n={ext === "pdf" ? "book" : "clip"} s={18} />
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
      icon: "book",
      title: "Book (PDF)",
      sub: "From my Books or this device",
      run: () => {
        setShareMenu(false);
        setLib("book");
      },
    },
    {
      icon: "flask",
      title: "Research paper (PDF)",
      sub: "From my Research or this device · read only",
      run: () => {
        setShareMenu(false);
        setLib("paper");
      },
    },
    {
      icon: "note",
      title: "Notes",
      sub: "One of my notes, or a PDF from this device",
      run: () => {
        setShareMenu(false);
        setPicking(true);
      },
    },
    {
      icon: "pen",
      title: "Write a text note",
      sub: "Receiver can save it to Notes",
      run: shareText,
    },
    "sep",
    {
      icon: "image",
      title: "Photo or other file",
      sub: "Sent as a normal attachment",
      run: () => choose(null),
    },
  ];

  let lastDay = "";
  return (
    <>
    <main className="m-main">
    <div
      className={"m-thread" + (isCustomTheme ? " m-thread--themed" : "")}
      style={themeStyle}
      data-dark-wall={isDarkWall ? "true" : undefined}
      onDragEnter={canWrite ? handleFileDragEnter : undefined}
      onDragOver={canWrite ? handleFileDragOver : undefined}
      onDragLeave={canWrite ? handleFileDragLeave : undefined}
      onDrop={canWrite ? handleFileDrop : undefined}
    >
      {copyToast && <div className="m-copy-toast" role="status">Copied</div>}
      <header className="m-thread__head">
        <button
          className="m-iconbtn m-thread__back"
          aria-label="Back to conversations"
          onClick={onBack}
        >
          <Ic n="back" />
        </button>
        <Avatar n={displayName} size={42} />
        <div className="m-thread__who">
          <b>{displayName}</b>
          <small>{statusText}</small>
        </div>
        <div className="m-head-info">
          <button
            type="button"
            className={"m-iconbtn" + (infoOpen ? " is-active" : "")}
            aria-label="Conversation information"
            aria-pressed={infoOpen}
            title="Chat info"
            onClick={() => onToggleInfo(!infoOpen)}
          >
            <Icon n="info" s={22} />
          </button>
        </div>
      </header>

      {latestPinned && (
        <button
          type="button"
          className="m-pinbar"
          onClick={() => setActiveModal("pinned")}
          aria-label="View pinned messages"
        >
          <span className="m-pinbar__ic">
            <Icon n="pin" s={16} />
          </span>
          <span className="m-pinbar__tx">
            <b>{latestPinned.sender_id === me?.id ? "You" : latestPinned.sender_name}</b>
            <span>
              {latestPinned.body ||
                latestPinned.attachment_name ||
                (latestPinned.share_kind ? `Shared ${latestPinned.share_kind}` : "Pinned message")}
            </span>
          </span>
          <span className="m-pinbar__chev">
            <Icon n="down" s={18} />
          </span>
        </button>
      )}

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
            Accept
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
            Accept
          </button>
        </Notice>
      )}

      <div
        className={"m-thread__body" + (draggingFile ? " m-thread__body--dragging" : "")}
        ref={boxRef}
        onScroll={onScroll}
        onClick={(e) => {
          if (e.target === e.currentTarget && activeMessageActionsId && !messageMenuId) {
            setActiveMessageActionsId(null);
          }
        }}
      >
        {msgs === null && <p className="c m-thread__hint">Loading messages…</p>}
        {msgs !== null && messagesLoadError && (
          <div className="m-thread__empty">
            <b>Couldn't load this conversation.</b>
            <p>{messagesLoadError}</p>
            <button className="pill alt sm" onClick={() => void reload()}>
              Retry
            </button>
          </div>
        )}
        {msgs !== null && !messagesLoadError && list.length === 0 && (
          <div className="m-thread__empty">
            <div>
              <Icon n="chat" s={40} />
            </div>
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
            mine &&
            !m.is_removed &&
            !list.slice(i + 1).some((x) => x.sender_id === me?.id && !x.is_removed);
          const textNote = m.share_kind === "note" && !m.attachment_name; // its text is shown inside the note card
          const gif = gifUrlOf(m.body);
          const emojiOnly =
            !gif && !m.share_kind && !m.attachment_name && isEmojiOnly(m.body);
          const reactions: Array<{ user_id: string; emoji: string }> =
            !m.is_removed
              ? (localReactions[String(m.id)] ?? (Array.isArray(m.reactions) ? m.reactions : []))
              : [];
          const myReaction = reactions.find((r) => r.user_id === me?.id)?.emoji || null;
          const reactionGroups = Object.entries(
            reactions.reduce<Record<string, { count: number; mine: boolean }>>((acc, r) => {
              const cur = acc[r.emoji] || { count: 0, mine: false };
              acc[r.emoji] = { count: cur.count + 1, mine: cur.mine || r.user_id === me?.id };
              return acc;
            }, {}),
          );
          return (
            <React.Fragment key={m.client_key || stableKeysRef.current.get(String(m.id)) || m.id}>
              {farFromPrev && (
                <div className="m-daysep">
                  <span>{newDay ? stamp(m.created_at) : clock(m.created_at)}</span>
                </div>
              )}
              <div
                data-msg-id={String(m.id)}
                className={
                  "m-bub" +
                  (mine ? " me" : "") +
                  (withPrev ? " g-prev" : "") +
                  (withNext ? " g-next" : "") +
                  (m.sending ? " sending" : "") +
                  (m.share_kind || m.attachment || m.attachment_name || gif ? " rich" : "") +
                  (gif ? " m-bub--gif" : "") +
                  (emojiOnly ? " m-bub--emoji" : "") +
                  (reactionGroups.length > 0 ? " m-bub--has-reacts" : "") +
                  (highlightId === String(m.id) ? " m-bub--highlight" : "") +
                  (activeMessageActionsId === String(m.id) || messageMenuId === String(m.id) || reactMenuId === String(m.id)
                    ? " m-bub--actions-active"
                    : "")
                }
                onClick={(e) => {
                  if (m.is_removed || m.sending) return;
                  if ((e.target as Element).closest('button, a, input, textarea, [role="menu"]')) return;
                  setActiveMessageActionsId((cur) => (cur === String(m.id) ? null : String(m.id)));
                }}
              >
                {m.is_removed ? (
                  <div className="m-bub__removed">{mine ? "You unsent a message" : "This message was unsent"}</div>
                ) : (
                <>
                {m.reply_to && (
                  <div className="m-bub__reply">
                    <b>{m.reply_to.username || (m.reply_to.sender_id === me?.id ? "You" : name)}</b>
                    <span>{m.reply_to.is_removed ? "Message unsent" : m.reply_to.body || m.reply_to.attachment_name || (m.reply_to.share_kind ? `Shared ${m.reply_to.share_kind}` : "Message")}</span>
                  </div>
                )}
                {gif ? (
                  <img
                    className="m-bub__gif"
                    src={gif}
                    alt="GIF"
                    loading="lazy"
                    onError={(e) => ((e.currentTarget.style.display = "none"))}
                  />
                ) : m.share_kind ? (
                  <ShareBox m={m} mine={mine} meId={me?.id} onSaved={() => void reload()} />
                ) : (
                  attachment(m, mine)
                )}
                {m.body && !textNote && !gif && (
                  <div className="m-bub__text">{m.body}</div>
                )}
                {(m.pinned_at || m.edited_at) && !m.is_removed && (
                  <div className="m-bub__meta-tags">
                    {m.pinned_at && (
                      <span className="m-bub__pin-tag">
                        <Icon n="pin" s={11} /> Pinned
                      </span>
                    )}
                    {m.edited_at && <span>Edited</span>}
                  </div>
                )}
                {!mine && !m.is_removed && (
                  <>
                    {!m.share_kind && (
                      <RequestFileSave requestId={m.request_id} inLibrary={!!m.saved_to_books} flash={flash} />
                    )}
                    <RateBar
                      m={m}
                      onRated={() => {
                        reload();
                        onChanged();
                      }}
                      flash={flash}
                    />
                  </>
                )}
                </>
                )}
                {reactionGroups.length > 0 && (
                  <div className="m-bub__reacts" role="group" aria-label="Message reactions">
                    {reactionGroups.map(([emoji, meta]) => (
                      <button
                        key={emoji}
                        type="button"
                        className={"m-react-pill" + (meta.mine ? " is-mine" : "")}
                        title={meta.mine ? "Click to remove your reaction" : `React with ${emoji}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          void toggleReaction(m, emoji);
                        }}
                      >
                        <span>{emoji}</span>
                        {meta.count > 1 && <b>{meta.count}</b>}
                      </button>
                    ))}
                  </div>
                )}
                {!m.is_removed && !m.sending && (
                  <div
                    className="m-bub__actions"
                    ref={
                      messageMenuId === String(m.id)
                        ? messageMenuRef
                        : reactMenuId === String(m.id)
                          ? reactMenuRef
                          : undefined
                    }
                  >
                    <button
                      type="button"
                      className="m-bub__more"
                      aria-label="More message actions"
                      aria-haspopup="menu"
                      aria-expanded={messageMenuId === String(m.id)}
                      onClick={(event) => {
                        event.stopPropagation();
                        setReactMenuId(null);
                        setReactMoreOpen(false);
                        if (messageMenuId === String(m.id)) {
                          setMessageMenuId(null);
                          return;
                        }
                        messageMenuAnchorRef.current = event.currentTarget;
                        setActiveMessageActionsId(String(m.id));
                        setMessageMenuId(String(m.id));
                      }}
                    >
                      <Ic n="more" s={18} />
                    </button>
                    <button
                      type="button"
                      className="m-bub__more"
                      aria-label="Reply to message"
                      title="Reply"
                      onClick={() => {
                        setMessageMenuId(null);
                        setReactMenuId(null);
                        setReactMoreOpen(false);
                        setActiveMessageActionsId(null);
                        if (editing) cancelEdit();
                        setReplyTo(m);
                        taRef.current?.focus();
                      }}
                    >
                      <Ic n="reply" s={17} />
                    </button>
                    <button
                      type="button"
                      className="m-bub__more"
                      aria-label="React to message"
                      aria-haspopup="dialog"
                      aria-expanded={reactMenuId === String(m.id)}
                      title="React"
                      onClick={(event) => {
                        event.stopPropagation();
                        setMessageMenuId(null);
                        if (reactMenuId === String(m.id)) {
                          setReactMenuId(null);
                          setReactMoreOpen(false);
                          return;
                        }
                        reactAnchorRef.current = event.currentTarget;
                        setReactMoreOpen(false);
                        setActiveMessageActionsId(String(m.id));
                        setReactMenuId(String(m.id));
                      }}
                    >
                      <Icon n="smile" s={18} />
                    </button>
                    {reactMenuId === String(m.id) &&
                      createPortal(
                        <div
                          ref={reactPortalRef}
                          className="m-react-pop"
                          role="dialog"
                          aria-label="Choose a reaction"
                          style={{ top: reactMenuPos.top, left: reactMenuPos.left }}
                        >
                          {reactMoreOpen ? (
                            <EmojiPicker onPick={(emoji) => void toggleReaction(m, emoji)} />
                          ) : (
                            <div className="m-react-bar">
                              {QUICK_REACTIONS.map((emoji) => (
                                <button
                                  key={emoji}
                                  type="button"
                                  className={"m-react-opt" + (myReaction === emoji ? " on" : "")}
                                  aria-label={`React with ${emoji}`}
                                  onClick={() => void toggleReaction(m, emoji)}
                                >
                                  {emoji}
                                </button>
                              ))}
                              <button
                                type="button"
                                className="m-react-opt m-react-opt--plus"
                                aria-label="More emojis"
                                onClick={() => setReactMoreOpen(true)}
                              >
                                <Ic n="plus" s={18} />
                              </button>
                            </div>
                          )}
                        </div>,
                        document.body,
                      )}
                    {messageMenuId === String(m.id) &&
                      createPortal(
                      <div
                        ref={messageMenuPortalRef}
                        className="m-message-menu"
                        role="menu"
                        aria-label="Message actions"
                        style={{
                          top: messageMenuPosition.top,
                          left: messageMenuPosition.left,
                        }}
                      >
                        <button type="button" role="menuitem" onClick={() => void copyMessage(m)}>
                          <Icon n="copy" s={16} />
                          Copy
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setMessageMenuId(null);
                            setActiveMessageActionsId(null);
                            if (!settings.allow_sharing) {
                              flash("err", "Message sharing is turned off for this conversation.");
                              return;
                            }
                            setForwardMessage(m);
                            setForwardQuery("");
                            setForwardErr("");
                          }}
                        >
                          <Icon n="forward" s={16} />
                          Forward
                        </button>
                        {mine && canWrite && !gif && !isVoiceName(m.attachment_name) && (
                          <button type="button" role="menuitem" onClick={() => startEdit(m)}>
                            <Icon n="pen" s={16} />
                            Edit
                          </button>
                        )}
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => void togglePin(m.id, !m.pinned_at)}
                        >
                          <Icon n="pin" s={16} />
                          {m.pinned_at ? "Unpin" : "Pin"}
                        </button>
                        {mine && (
                          <button
                            type="button"
                            role="menuitem"
                            className="m-message-menu__danger m-message-menu__unsend"
                            onClick={() => {
                              setMessageMenuId(null);
                              setActiveMessageActionsId(null);
                              void unsend(m);
                            }}
                          >
                            <Icon n="trash" s={16} />
                            Unsend
                          </button>
                        )}
                      </div>,
                      document.body,
                      )
                    }
                  </div>
                )}
              </div>
              {isLastOfMine && !m.is_removed && (
                <small className="m-status">
                  {m.sending
                    ? "Sending…"
                    : deliveryLabel(m.delivery_state) + " · " + clock(m.created_at)}
                </small>
              )}
              {!isLastOfMine && activeMessageActionsId === String(m.id) && !m.is_removed && (
                <small className="m-status">{dayLabel(m.created_at) + " · " + clock(m.created_at)}</small>
              )}
            </React.Fragment>
          );
        })}
      </div>

      {canWrite ? (
        <footer
          className={"m-composer" + (draggingFile ? " m-composer--dragging" : "")}
        >
          {draggingFile && <div className="m-composer__drop-hint">Drop to attach this file</div>}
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
                {kind ? SHARE_LABEL[kind].split(" · ")[0] + ": " : ""}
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
          {editing && (
            <div className="m-reply-preview">
              <span><b>Editing message</b><small>Change the text, then press send</small></span>
              <button type="button" aria-label="Cancel editing" onClick={cancelEdit}><Ic n="close" s={16} /></button>
            </div>
          )}
          {replyTo && (
            <div className="m-reply-preview">
              <span><b>Replying to {replyTo.sender_id === me?.id ? "yourself" : name}</b>
                <small>{replyTo.body || replyTo.attachment_name || (replyTo.share_kind ? `Shared ${replyTo.share_kind}` : "Message")}</small>
              </span>
              <button type="button" aria-label="Cancel reply" onClick={() => setReplyTo(null)}><Ic n="close" s={16} /></button>
            </div>
          )}
          {voice.recording ? (
            <VoiceRecorderBar
              seconds={voice.seconds}
              levels={voice.levels}
              onCancel={voice.cancel}
              onSend={sendVoice}
            />
          ) : (
            <div className={"m-composer__box" + (editing ? " m-composer__box--editing" : "")}>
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
                        <span className="m-menu__ic">
                          <Icon n={it.icon as IconName} s={18} />
                        </span>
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
                accept={`${MOBILE_IMAGE_ACCEPT},.pdf,.txt,.md,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.csv,.zip`}
                hidden
                style={{ display: "none" }}
                onChange={onFileChosen}
              />
            </div>
              {!isNew && (
                <>
                  <button
                    className="m-iconbtn m-iconbtn--tool"
                    aria-label="Record a voice message"
                    title="Voice message"
                    onClick={startVoice}
                  >
                    <Icon n="mic" s={22} />
                  </button>
                  <div className="m-pop" ref={gifRef}>
                    <button
                      className="m-iconbtn m-iconbtn--tool"
                      aria-label="Choose a GIF"
                      aria-haspopup="dialog"
                      aria-expanded={gifOpen}
                      title="GIF"
                      onClick={() => {
                        setGifOpen((o) => !o);
                        setEmojiOpen(false);
                      }}
                    >
                      <Icon n="gif" s={26} />
                    </button>
                    {gifOpen && (
                      <div className="m-panel m-panel--up">
                        <GifPicker onPick={sendGif} />
                      </div>
                    )}
                  </div>
                </>
              )}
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
                  if (e.key === "Escape" && editing) {
                    cancelEdit();
                    return;
                  }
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
              <div className="m-pop" ref={emojiRef}>
                <button
                  className="m-iconbtn m-iconbtn--tool m-iconbtn--in"
                  aria-label="Insert an emoji"
                  aria-haspopup="dialog"
                  aria-expanded={emojiOpen}
                  title="Emoji"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    setEmojiOpen((o) => !o);
                    setGifOpen(false);
                  }}
                >
                  <Icon n="smile" s={22} />
                </button>
                {emojiOpen && (
                  <div className="m-panel m-panel--up m-panel--right">
                    <EmojiPicker onPick={addEmoji} />
                  </div>
                )}
              </div>
            </div>
            {!isNew && !editing && !text.trim() && !file ? (
              <button
                className="m-send m-send--like"
                aria-label={`Send ${settings.quick_emoji || "a thumbs up"}`}
                title={`Send ${settings.quick_emoji || "a thumbs up"}`}
                disabled={busy}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => sendQuick(settings.quick_emoji || "\u{1F44D}")}
              >
                {settings.quick_emoji ? (
                  <span className="m-send__emoji">{settings.quick_emoji}</span>
                ) : (
                  <Icon n="thumb" s={22} />
                )}
              </button>
            ) : (
              <button
                className="m-send"
                aria-label={isNew ? "Send request" : "Send message"}
                title={isNew ? "Send request" : "Send"}
                disabled={busy || (!text.trim() && !file)}
                onMouseDown={(e) => e.preventDefault()} // keep the keyboard open when the button is pressed
                onClick={send}
              >
                <Icon n="send" s={20} />
              </button>
            )}
          </div>
          )}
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
      {forwardMessage && (
        <Modal
          onClose={() => {
            if (!forwardBusy) setForwardMessage(null);
          }}
          label="Forward message"
        >
          <h3>Forward message</h3>
          <p className="m-forward__hint">Choose a connection to send this message to.</p>
          <div className="m-forward__preview">
            {gifUrlOf(forwardMessage.body)
              ? "GIF"
              : forwardMessage.body || forwardMessage.attachment_name ||
                (forwardMessage.share_kind ? `Shared ${forwardMessage.share_kind}` : "Message")}
          </div>
          <input
            className="m-forward__search"
            type="search"
            value={forwardQuery}
            onChange={(event) => setForwardQuery(event.target.value)}
            placeholder="Search connections"
            aria-label="Search connections to forward to"
          />
          <Err e={forwardErr} />
          <div className="m-forward__list">
            {forwardContacts.length ? forwardContacts.map((contact) => (
              <button
                key={contact.id}
                type="button"
                className="m-forward__contact"
                disabled={forwardBusy}
                onClick={() => void forwardTo(contact)}
              >
                <Avatar n={contact.username} size={36} />
                <span>{contact.username}</span>
                <small>{forwardBusy ? "Sending…" : "Forward"}</small>
              </button>
            )) : (
              <p className="m-forward__empty">
                {contacts.length > 1 ? "No matching connections." : "No other connections to forward to."}
              </p>
            )}
          </div>
        </Modal>
      )}
      <PinnedMessagesModal
        open={activeModal === "pinned"}
        uid={uid}
        meId={me?.id}
        pinnedVersion={pinnedVersion}
        onClose={() => setActiveModal(null)}
        onJump={jumpToMessage}
        onUnpin={(id) => togglePin(id, false)}
      />
      <ThemePickerModal
        open={activeModal === "theme"}
        currentThemeId={settings.theme_id}
        onClose={() => setActiveModal(null)}
        onSelect={(theme_id) => updateSettings({ theme_id })}
      />
      <ChatEmojiModal
        open={activeModal === "emoji"}
        currentEmoji={settings.quick_emoji}
        onClose={() => setActiveModal(null)}
        onSelect={(quick_emoji) => updateSettings({ quick_emoji })}
      />
      <NicknamesModal
        open={activeModal === "nicknames"}
        settings={settings}
        onClose={() => setActiveModal(null)}
        onSave={(patch) => updateSettings(patch)}
      />
      <MuteModal
        open={activeModal === "mute"}
        isMuted={settings.is_muted}
        onClose={() => setActiveModal(null)}
        onSave={(muted_until) => updateSettings({ muted_until })}
      />
      <DisappearingModal
        open={activeModal === "disappearing"}
        currentSeconds={settings.disappearing_seconds}
        onClose={() => setActiveModal(null)}
        onSave={(disappearing_seconds) => updateSettings({ disappearing_seconds })}
      />
      <VerifyE2eeModal
        open={activeModal === "verify"}
        verifiedAt={settings.e2ee_verified_at}
        safetyNumbers={settings.safety_numbers}
        onClose={() => setActiveModal(null)}
        onVerify={() => updateSettings({ verify_e2ee: true })}
      />
      <RestrictModal
        open={activeModal === "restrict"}
        displayName={displayName}
        isRestricted={settings.is_restricted}
        onClose={() => setActiveModal(null)}
        onToggle={(is_restricted) => updateSettings({ is_restricted })}
      />
      <ReportModal
        open={activeModal === "report"}
        uid={uid}
        displayName={displayName}
        onClose={() => setActiveModal(null)}
        flash={flash}
      />
      <ProfileModal
        open={activeModal === "profile"}
        displayName={displayName}
        username={name}
        statusText={statusText}
        onClose={() => setActiveModal(null)}
      />
    </div>
    </main>
    {infoOpen && (
      <ChatInfoPanel
        uid={uid}
        displayName={displayName}
        statusText={statusText}
        settings={settings}
        pinnedCount={pinnedCount}
        subView={infoSubView}
        onChangeSubView={setInfoSubView}
        onClose={() => onToggleInfo(false)}
        onOpenModal={setActiveModal}
        onUpdateSettings={updateSettings}
        onBlock={block}
        onJumpToMessage={jumpToMessage}
        flash={flash}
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

function RequestFileSave({
  requestId,
  inLibrary,
  flash,
}: {
  requestId?: number | string;
  inLibrary: boolean;
  flash: (kind: "ok" | "err", text: string) => void;
}) {
  const [busy, setBusy] = useState(false),
    [saved, setSaved] = useState(false);
  if (!requestId) return null;
  const save = async () => {
    setBusy(true);
    try {
      await api(`/requests/${requestId}/save`, { method: "POST" });
      setSaved(true);
      flash("ok", "Saved to your collection");
    } catch (e) {
      flash("err", msgOf(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="m-rate">
      <button className="pill alt sm" disabled={busy || saved || inLibrary} onClick={save}>
        {saved || inLibrary ? "Saved" : busy ? "Saving…" : "Save to my collection"}
      </button>
    </div>
  );
}

/** One row of the Requests list: a message request ("dm") or a book / paper file request ("file"). */
type ReqRow = {
  key: string;
  kind: "dm" | "file";
  at: string;
  x: any;
};

export function Messages({ me }: { me: any }) {
  const { uid } = useParams(),
    nav = useNavigate(),
    { state, search } = useLocation() as { state: any; search: string };
  const targetMessageId = new URLSearchParams(search).get("message_id");
  const [tab, setTab] = useState<"chats" | "requests">("chats"),
    [dir, setDir] = useState<"to" | "from">("to");
  useKeyboardInset(!!uid); // the open chat follows the on-screen keyboard
  const [inbox, reloadInbox] = useLoad("/inbox"),
    [toMe, rt] = useLoad("/requests?dir=to"),
    [fromMe, rf] = useLoad("/requests?dir=from");
  const [dmTo, rdt] = useLoad("/message-requests?dir=to"),
    [dmFrom, rdf] = useLoad("/message-requests?dir=from");
  const [conns] = useLoad("/connections");
  const reqs = useRequestStatus();
  const [q, setQ] = useState(""),
    [kindF, setKindF] = useState<"all" | "book" | "paper">("all"),
    [infoOpen, setInfoOpen] = useState<boolean>(() =>
      typeof window !== "undefined" ? window.innerWidth >= 1180 : true,
    ),
    [showRestricted, setShowRestricted] = useState(false);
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
    window.dispatchEvent(new Event(CHAT_READ_EVENT));
  };
  useEffect(() => {
    const refreshIfVisible = () => { if (!document.hidden) refreshAll(); };
    const i = setInterval(refreshIfVisible, 8000);
    window.addEventListener("focus", refreshIfVisible);
    document.addEventListener("visibilitychange", refreshIfVisible);
    return () => {
      clearInterval(i);
      window.removeEventListener("focus", refreshIfVisible);
      document.removeEventListener("visibilitychange", refreshIfVisible);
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
    unread: c.partner_id !== uid && isUnread(me?.id, c),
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
  const activeChats = chats.filter((c) => !c.is_restricted);
  const restrictedChats = chats.filter((c) => !!c.is_restricted);
  const unreadCount = activeChats.filter((c) => c.unread && !c.is_muted).length;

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
  // An accepted file request stays listed until the file has actually been sent.
  const isOpenFile = (x: any) => x.status === "pending" || x.status === "accepted";
  const toCount =
    dmToList.filter((x) => x.status === "pending").length +
    toList.filter(isOpenFile).length;
  const fromCount =
    dmFromList.filter((x) => x.status === "pending").length +
    fromList.filter((x) => x.status === "pending").length;
  const needsMe = toCount + fromCount;

  // Unfinished requests only. Accepted message requests and sent files continue in chats.
  const allRows: ReqRow[] = [
    ...(dir === "to" ? dmToList : dmFromList)
      .filter((x) => x.status === "pending")
      .map(
        (x): ReqRow => ({
          key: "dm" + x.peer_id,
          kind: "dm",
          at: x.created_at,
          x,
        }),
      ),
    ...(dir === "to" ? toList : fromList)
      .filter(isOpenFile)
      .map(
        (x): ReqRow => ({
          key: "f" + x.id,
          kind: "file",
          at: x.created_at,
          x,
        }),
      ),
  ].sort((a, b) => +new Date(b.at) - +new Date(a.at));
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
  // Accepting sends my stored file (the server does both). With no stored file, the row stays so I can upload one.
  const acceptFile = async (x: any) => {
    setBusyId(x.id);
    try {
      const r = await api<{ sent?: boolean }>("/requests/" + x.id, { method: "PATCH", body: { action: "accept" } });
      flash("ok", r.sent ? `File sent to ${x.username}` : "Accepted. Now press Send file.");
      refreshAll();
      if (r.sent) openChat(x.peer_id, x.username);
    } catch (e) {
      flash("err", msgOf(e));
    }
    setBusyId(null);
  };
  const sendFile = (
    id: number | string,
    ev: React.ChangeEvent<HTMLInputElement>,
  ) => {
    const selected = ev.target.files?.[0];
    ev.target.value = "";
    if (!selected) return;
    const f = normalizeMobileImageFile(selected);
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
            <div className="m-req__title">{previewOf(x)}</div>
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
              {x.title}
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
                onClick={() => acceptFile(x)}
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
                  accept={`${MOBILE_IMAGE_ACCEPT},.pdf,.txt,.md,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.csv,.zip`}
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
                Rate in chat
              </button>
            </>
          )}
          <button
            className="m-link"
            onClick={() => openChat(x.peer_id, x.username)}
          >
            Message
          </button>
        </div>
      </article>
    );
  };

  const contactRow = (c: { id: string; username: string; chat?: any }) => {
    const label = c.chat?.nickname_other || c.username;
    return (
    <button
      key={c.id}
      className={
        "m-crow" + (c.id === uid ? " on" : "") + (c.chat?.unread && !c.chat?.is_muted ? " unread" : "")
      }
      aria-current={c.id === uid ? "true" : undefined}
      onClick={() => openChat(c.id, c.username)}
    >
      <Avatar n={label} />
      <div className="m-crow__m">
        <div className="m-crow__l">
          <b>{label}</b>
          {c.chat && <small>{ago(c.chat.created_at)}</small>}
        </div>
        <div className="m-crow__p">
          {c.chat ? previewOf(c.chat) : "Connected · tap to message"}
        </div>
      </div>
      {c.chat?.is_muted && (
        <span className="m-crow__mute" aria-label="Muted" title="Muted">
          <Icon n="bellOff" s={15} />
        </span>
      )}
      {c.chat?.unread && !c.chat?.is_muted && <i className="dot" aria-label="Unread" />}
    </button>
    );
  };

  const itemMeta = (h: Holder) =>
    [h.author, h.field, h.publication_name, h.year].filter(Boolean).join(" · ");

  const focusSearch = () => {
    setTab("chats");
    searchRef.current?.focus();
  };

  return (
    <div className="m-wrap">
      {note && (
        <div className={"m-toast " + note.k} role="status">
          {note.t}
        </div>
      )}

      <section className={"m-grid" + (uid ? " has-thread" : "") + (uid && infoOpen ? " has-info" : "")}>
        {/* ---------------- left column ---------------- */}
        <aside className="m-side">
          <div className="m-side-title">
            <h1>Chats</h1>
            {unreadCount > 0 && <span className="chip s-pending">{unreadCount} unread</span>}
          </div>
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
                    ["book", "Books"],
                    ["paper", "Papers"],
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
                        {contactMap.has(o.owner_id) ? "Chat" : "Message"}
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
                                {h.title}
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
                        <div className="empty__ic">
                          <Icon n="chat" s={40} />
                        </div>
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
                    {activeChats.map((c) =>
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
                    {restrictedChats.length > 0 && (
                      <>
                        <button
                          type="button"
                          className="m-restricted-fold"
                          onClick={() => setShowRestricted((x) => !x)}
                        >
                          <span>Restricted ({restrictedChats.length})</span>
                          <Icon n={showRestricted ? "down" : "right"} s={16} />
                        </button>
                        {showRestricted &&
                          restrictedChats.map((c) =>
                            contactRow({
                              id: c.partner_id,
                              username: c.username,
                              chat: c,
                            }),
                          )}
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
                        <div className="empty__ic">
                          <Icon n="inbox" s={40} />
                        </div>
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
                    {allRows.map((r) =>
                      r.kind === "dm" ? renderDm(r.x) : renderReq(r.x),
                    )}
                  </>
                )}
              </div>
            </>
          )}
        </aside>

        {/* ---------------- right column ---------------- */}
        {uid ? (
          <Thread
            key={uid}
            me={me}
            uid={uid}
            name={activeName}
            contacts={contacts}
            infoOpen={infoOpen}
            onToggleInfo={setInfoOpen}
            onBack={() => nav("/messages")}
            onChanged={refreshAll}
            flash={flash}
            targetMessageId={targetMessageId}
          />
        ) : (
          <main className="m-main">
            <MessagesWelcome
              received={needsMe}
              onReview={() => {
                setDir(toCount > 0 ? "to" : "from");
                setTab("requests");
              }}
            />
          </main>
        )}
      </section>
    </div>
  );
}
