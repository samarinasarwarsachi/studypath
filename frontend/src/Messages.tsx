import React, { useEffect, useMemo, useRef, useState } from "react";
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
   Messages  (two panes: conversations / requests on the left, the open chat on the right)
   Routes: /messages  and  /messages/:uid

   How it works
   1. Find a member by WHAT THEY HAVE (a book name, a research topic, a paper), not by username.
      Only members whose profile is open (resource sharing on) are listed.
   2. Press "Message" to send them a MESSAGE REQUEST (one short message, optionally with a file or one of your notes).
   3. They see it under Requests > To me and can Accept or Decline. After they accept, both can chat,
      and share PDFs, files and personal notes.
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

const Avatar = ({ n, size = 46 }: { n?: string; size?: number }) => (
  <div
    className="av"
    style={{ width: size, height: size, fontSize: Math.round(size * 0.4) }}
    aria-hidden="true"
  >
    {(n || "?").slice(0, 2).replace(/^./, (c) => c.toUpperCase())}
  </div>
);

/* ---- what a shared message is: decides which options the receiver sees ---- */
type ShareKind = "book" | "note" | "paper";
const SHARE_LABEL: Record<ShareKind, string> = {
  book: "📕 Book · PDF",
  note: "📝 Notes",
  paper: "🔬 Research paper · read only",
};
const isPdfName = (n?: string) => extOfName(n) === "pdf";
const stripPdf = (n?: string) => String(n || "").replace(/\.pdf$/i, "");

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

  const read = () =>
    m.attachment &&
    viewFile({
      url: m.attachment,
      name: name || "File",
      mime: "application/pdf",
    });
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
    <div className={"share share--" + kind}>
      <div className="share__top">
        <b>{isText ? "📝 Personal note" : SHARE_LABEL[kind]}</b>
        {hasFile && <span className="share__file">{name}</span>}
      </div>
      {isText && m.body && (
        <>
          <div className={"share__preview" + (more ? " open" : "")}>
            {m.body}
          </div>
          {String(m.body).length > 220 && (
            <button className="share__more" onClick={() => setMore((x) => !x)}>
              {more ? "Show less" : "Show the whole note"}
            </button>
          )}
        </>
      )}
      {kind === "paper" && (
        <small className="share__ro">
          🔒 Read only. It cannot be saved, downloaded or changed.
        </small>
      )}
      <div className="share__acts">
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
            <span className="share__ok">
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
        <div className="share__form">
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
          <div className="share__acts">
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
      <small className={"rate rate--done " + given}>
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
    <div className="rate">
      <small>Was this the resource you asked for?</small>
      <div className="share__acts">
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
}: {
  onClose: () => void;
  onPick: (note: any) => Promise<void>;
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
      <small className="c fd-hint">
        A written note is sent as text. An uploaded PDF note is sent as the PDF.
        Your original note is not changed.
      </small>
      <input
        value={q}
        placeholder="Search your notes"
        aria-label="Search your notes"
        onChange={(e) => setQ(e.target.value)}
      />
      <div className="pick">
        {notes === null && <p className="c">Loading your notes…</p>}
        {notes !== null && list.length === 0 && (
          <p className="c">
            {L(notes).length === 0
              ? "You have no notes yet. Create one in Notes first."
              : "No note matches."}
          </p>
        )}
        {list.map((n) => (
          <div className="pick__row" key={n.id}>
            <div className="pick__main">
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
    [picking, setPicking] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null),
    pickKind = useRef<ShareKind | null>(null); // ONE hidden file picker, reused for every share option
  const boxRef = useRef<HTMLDivElement>(null),
    taRef = useRef<HTMLTextAreaElement>(null),
    stick = useRef(true);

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

  useEffect(() => {
    const i = setInterval(() => {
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
        <div className="bub__file">
          📎 {m.attachment_name} <small>sending…</small>
        </div>
      );
    if (!m.attachment)
      return m.attachment_name ? (
        <div className="bub__file">
          📎 {m.attachment_name} <small>unavailable</small>
        </div>
      ) : null;
    const nm = m.attachment_name || "Attachment",
      ext = extOfName(nm);
    if (IMAGE_EXT.includes(ext)) {
      return (
        <img
          className="bub__img"
          src={m.attachment}
          alt={nm}
          loading="lazy"
          onClick={() =>
            viewFile({ url: m.attachment, name: nm, mime: mimeFor(nm) })
          }
        />
      );
    }
    return (
      <button
        className="bub__file"
        onClick={() =>
          viewFile({ url: m.attachment, name: nm, mime: mimeFor(nm) })
        }
      >
        <span>{ext === "pdf" ? "📕" : "📎"}</span>
        <span className="bub__fname">{nm}</span>
        <small>View</small>
      </button>
    );
  };

  let lastDay = "";
  return (
    <>
      <header className="thread__head">
        <button
          className="thread__back ci"
          aria-label="Back to conversations"
          onClick={onBack}
        >
          ‹
        </button>
        <Avatar n={name} size={44} />
        <div className="thread__who">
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
        <div className="thread__menu">
          <button
            className="pill alt sm"
            aria-haspopup="menu"
            aria-expanded={menu}
            onClick={() => setMenu((m) => !m)}
          >
            ⋯ More
          </button>
          {menu && (
            <div className="thread__pop" role="menu">
              <button role="menuitem" onClick={block}>
                🚫 Block {name}
              </button>
            </div>
          )}
        </div>
      </header>

      {isNew && (
        <div className="dmbanner">
          <div>
            <b>Send {name} a message request</b>
            <small>
              They will see it under Requests and can accept or decline. Once
              they accept you can chat and share files and notes. You can attach
              one file or note to your request.
            </small>
          </div>
        </div>
      )}
      {waiting && (
        <div className="dmbanner">
          <div>
            <b>Request sent</b>
            <small>
              Waiting for {name} to accept. You can write again once they do.
            </small>
          </div>
          <div className="dmbanner__acts">
            <button className="pill alt sm" onClick={() => answer("cancel")}>
              Cancel request
            </button>
          </div>
        </div>
      )}
      {askedMe && (
        <div className="dmbanner dmbanner--ask">
          <div>
            <b>{name} wants to connect with you</b>
            <small>
              Accept to reply, share files and notes. Decline if you do not know
              them.
            </small>
          </div>
          <div className="dmbanner__acts">
            <button className="pill sm" onClick={() => answer("accept")}>
              ✓ Accept
            </button>
            <button className="pill alt sm" onClick={() => answer("decline")}>
              Decline
            </button>
          </div>
        </div>
      )}
      {iWasDeclined && (
        <div className="dmbanner dmbanner--no">
          <div>
            <b>Not accepted</b>
            <small>
              {name} did not accept your message request, so you cannot send
              more messages.
            </small>
          </div>
        </div>
      )}
      {iDeclined && (
        <div className="dmbanner dmbanner--no">
          <div>
            <b>You declined this request</b>
            <small>Changed your mind? Accept it to start chatting.</small>
          </div>
          <div className="dmbanner__acts">
            <button className="pill sm" onClick={() => answer("accept")}>
              ✓ Accept
            </button>
          </div>
        </div>
      )}

      <div className="thread__body" ref={boxRef} onScroll={onScroll}>
        {msgs === null && <p className="c thread__hint">Loading messages…</p>}
        {msgs !== null && list.length === 0 && (
          <div className="thread__empty">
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
            k = dayKey(m.created_at),
            showDay = k !== lastDay;
          lastDay = k;
          const prev = list[i - 1],
            grouped = !showDay && prev && prev.sender_id === m.sender_id;
          const textNote = m.share_kind === "note" && !m.attachment_name; // its text is shown inside the note card
          return (
            <React.Fragment key={m.id}>
              {showDay && (
                <div className="daysep">
                  <span>{dayLabel(m.created_at)}</span>
                </div>
              )}
              <div
                className={
                  "bub" +
                  (mine ? " me" : "") +
                  (grouped ? " grouped" : "") +
                  (m.sending ? " sending" : "")
                }
              >
                {m.share_kind ? <ShareBox m={m} mine={mine} /> : attachment(m)}
                {m.body && !textNote && (
                  <div className="bub__text">{m.body}</div>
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
                <small className="bub__time">
                  {timeOf(m.created_at)}
                  {mine && (m.sending ? " · sending" : " · ✓")}
                </small>
              </div>
            </React.Fragment>
          );
        })}
      </div>

      {canWrite ? (
        <footer className="composer">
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
            <div className={"composer__file" + (kind ? " share--" + kind : "")}>
              <span>
                {kind ? SHARE_LABEL[kind].split(" · ")[0] + " " : "📎 "}
                {file
                  ? file.name
                  : "Text note (the receiver can save it to Notes)"}
              </span>
              {file && <small>{(file.size / 1024 / 1024).toFixed(2)} MB</small>}
              <button aria-label="Remove attachment" onClick={clearShare}>
                ✕
              </button>
            </div>
          )}
          <div className="composer__row">
            <div className="composer__share">
              <button
                className="composer__attach"
                aria-haspopup="menu"
                aria-expanded={shareMenu}
                title="Share a file or one of your notes"
                onClick={() => setShareMenu((o) => !o)}
              >
                ＋
              </button>
              {shareMenu && (
                <div className="composer__pop" role="menu">
                  <div className="composer__poph">My notes</div>
                  <button
                    role="menuitem"
                    onClick={() => {
                      setShareMenu(false);
                      setPicking(true);
                    }}
                  >
                    📒 One of my notes{" "}
                    <small>text or PDF from your Notes</small>
                  </button>
                  <div className="composer__poph">Share a PDF</div>
                  <button role="menuitem" onClick={() => choose("book")}>
                    📕 Book <small>receiver can save to Books</small>
                  </button>
                  <button role="menuitem" onClick={() => choose("note")}>
                    📝 Notes PDF <small>receiver can save to Notes</small>
                  </button>
                  <button role="menuitem" onClick={() => choose("paper")}>
                    🔬 Research paper <small>read only</small>
                  </button>
                  <div className="composer__poph">Share text</div>
                  <button role="menuitem" onClick={shareText}>
                    ✍️ Write a text note{" "}
                    <small>receiver can save it to Notes</small>
                  </button>
                  <div className="composer__poph">Other</div>
                  <button role="menuitem" onClick={() => choose(null)}>
                    🖼️ Image / other file
                  </button>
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
            <textarea
              ref={taRef}
              rows={1}
              value={text}
              maxLength={limit}
              placeholder={
                isNew
                  ? `Write a short message request to ${name}…`
                  : kind === "note" && !file
                    ? "Write the text note to share…"
                    : `Message ${name}…  (Enter to send, Shift+Enter for a new line)`
              }
              onChange={(e) => {
                setText(e.target.value);
                grow();
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  send();
                }
              }}
            />
            <button
              className="pill"
              disabled={busy || (!text.trim() && !file)}
              onClick={send}
            >
              {isNew ? "Send request ➤" : "Send ➤"}
            </button>
          </div>
          {isNew && (
            <small className="composer__count">
              {text.length}/{REQUEST_MAX} · only one message until {name}{" "}
              accepts
            </small>
          )}
        </footer>
      ) : (
        <footer className="composer composer--locked">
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
        <NotePicker onClose={() => setPicking(false)} onPick={shareNote} />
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

export function Messages({ me }: { me: any }) {
  const { uid } = useParams(),
    nav = useNavigate(),
    { state } = useLocation() as { state: any };
  const [tab, setTab] = useState<"chats" | "requests">("chats"),
    [dir, setDir] = useState<"to" | "from">("to"),
    [flt, setFlt] = useState<"all" | "open" | "done">("all");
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
    const i = setInterval(refreshAll, 8000);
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
  const needsMe =
    dmToList.length +
    toList.filter((x) => x.status === "pending" || x.status === "accepted")
      .length +
    fromList.filter((x) => x.status === "sent").length;
  const reqList = (dir === "to" ? toList : fromList).filter(
    (x) =>
      flt === "all" ||
      (flt === "open"
        ? OPEN_STATUS.includes(x.status)
        : !OPEN_STATUS.includes(x.status)),
  );
  const dmList = (dir === "to" ? dmToList : dmFromList).filter(
    (x) =>
      flt === "all" ||
      (flt === "open" ? x.status === "pending" : x.status !== "pending"),
  );

  const openChat = (id: string, name: string) => {
    setQ("");
    nav("/messages/" + id, { state: { name } });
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

  const dmPreview = (x: any) =>
    x.share_kind
      ? x.share_kind === "note" && !x.attachment
        ? "📝 Shared a personal note"
        : SHARE_LABEL[x.share_kind as ShareKind].split(" · ")[0] +
          " Shared a file"
      : x.attachment
        ? "📎 Sent an attachment"
        : x.body;

  const renderDm = (x: any) => {
    const off = busyId === "dm" + x.peer_id,
      mine = dir === "to";
    return (
      <article className="req" key={"dm" + x.peer_id}>
        <div className="req__top">
          <Avatar n={x.username} size={40} />
          <div className="req__main">
            <div className="req__line">
              <b>{x.username}</b>
              <small>{ago(x.created_at)}</small>
            </div>
            <div className="req__title">💬 {dmPreview(x)}</div>
          </div>
          <span
            className={
              "chip s-" + (x.status === "declined" ? "declined" : "pending")
            }
          >
            {x.status === "declined"
              ? "Not accepted"
              : mine
                ? "Wants to connect"
                : "Waiting"}
          </span>
        </div>
        <p className="req__hint">
          {mine &&
            `${x.username} sent you a message request. Accept to reply and share files or notes.`}
          {!mine &&
            x.status === "pending" &&
            `Waiting for ${x.username} to accept your message request.`}
          {!mine &&
            x.status === "declined" &&
            `${x.username} did not accept your message request.`}
        </p>
        <div className="req__actions">
          {mine && (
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
            </>
          )}
          {!mine && x.status === "pending" && (
            <button
              className="pill alt sm"
              disabled={off}
              onClick={() => answerDm(x, "cancel")}
            >
              Cancel request
            </button>
          )}
          <button
            className="pill alt sm"
            onClick={() => openChat(x.peer_id, x.username)}
          >
            👁 {mine ? "Read message" : "Open"}
          </button>
        </div>
      </article>
    );
  };

  const renderReq = (x: any) => {
    const off = busyId === x.id,
      mine = dir === "to";
    return (
      <article className="req" key={x.id}>
        <div className="req__top">
          <Avatar n={x.username} size={40} />
          <div className="req__main">
            <div className="req__line">
              <b>{x.username}</b>
              <small>{ago(x.created_at)}</small>
            </div>
            <div className="req__title">
              {x.kind === "book" ? "📖" : "📄"} {x.title}
            </div>
          </div>
          <span className={"chip s-" + x.status}>{statusLabel(x.status)}</span>
        </div>
        <p className="req__hint">
          {mine &&
            x.status === "pending" &&
            `${x.username} is asking you to share this ${x.kind === "book" ? "book" : "paper"}.`}
          {mine &&
            x.status === "accepted" &&
            "You accepted. Now send the file."}
          {mine &&
            x.status === "sent" &&
            "File delivered. Waiting for their rating."}
          {!mine &&
            x.status === "pending" &&
            `Waiting for ${x.username} to reply.`}
          {!mine &&
            x.status === "accepted" &&
            `${x.username} accepted. The file is on its way.`}
          {!mine &&
            x.status === "sent" &&
            "You received the file. Save it, then rate it in the chat."}
          {!OPEN_STATUS.includes(x.status) &&
            (x.rating
              ? `Rated: ${String(x.rating).replace(/_/g, " ")}.`
              : "This request is closed.")}
        </p>
        <div className="req__actions">
          {mine && x.status === "pending" && (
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
          {mine && x.status === "accepted" && (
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
          {!mine && (x.status === "pending" || x.status === "accepted") && (
            <button
              className="pill alt sm"
              disabled={off}
              onClick={() => act(x.id, "cancel", "Request cancelled")}
            >
              Cancel request
            </button>
          )}
          {!mine && x.status === "sent" && (
            <>
              <button
                className="pill sm"
                disabled={off}
                onClick={() => saveCopy(x.id)}
              >
                Save
              </button>
              <button
                className="pill sm"
                onClick={() => openChat(x.peer_id, x.username)}
              >
                ⭐ Rate in chat
              </button>
            </>
          )}
          <button
            className="pill alt sm"
            onClick={() => openChat(x.peer_id, x.username)}
          >
            💬 Message
          </button>
        </div>
      </article>
    );
  };

  const contactRow = (c: { id: string; username: string; chat?: any }) => (
    <button
      key={c.id}
      className={
        "crow" + (c.id === uid ? " on" : "") + (c.chat?.unread ? " unread" : "")
      }
      onClick={() => openChat(c.id, c.username)}
    >
      <Avatar n={c.username} />
      <div className="crow__m">
        <div className="crow__l">
          <b>{c.username}</b>
          {c.chat && <small>{ago(c.chat.created_at)}</small>}
        </div>
        <div className="crow__p">
          {c.chat
            ? c.chat.share_kind
              ? SHARE_LABEL[c.chat.share_kind as ShareKind].split(" · ")[0] +
                " Shared " +
                (c.chat.attachment ? "a PDF" : "a text note")
              : c.chat.attachment
                ? "📎 Sent an attachment"
                : c.chat.body
            : "Connected · tap to message"}
        </div>
      </div>
      {c.chat?.unread && <i className="dot" aria-label="Unread" />}
    </button>
  );

  const itemMeta = (h: Holder) =>
    [h.author, h.field, h.publication_name, h.year].filter(Boolean).join(" · ");

  return (
    <div className="msgs-wrap">
      <div className="msgs-head">
        <h1>Messages</h1>
        <div className="msgs-stats">
          <span className="chip">
            {contacts.length} connection{contacts.length === 1 ? "" : "s"}
          </span>
          {unreadCount > 0 && (
            <span className="chip s-pending">{unreadCount} unread</span>
          )}
          {needsMe > 0 && (
            <span className="chip s-accepted">
              {needsMe} request{needsMe === 1 ? "" : "s"} need you
            </span>
          )}
        </div>
      </div>

      {note && (
        <div className={"toast " + note.k} role="status">
          {note.t}
        </div>
      )}

      <section className={"msgs" + (uid ? " has-thread" : "")}>
        {/* ---------------- left column ---------------- */}
        <aside className="msgs__list">
          <div className="msgs__search">
            <span aria-hidden="true">🔍</span>
            <input
              ref={searchRef}
              value={q}
              placeholder="Find members by book, paper or research topic"
              onChange={(e) => {
                setQ(e.target.value);
                setTab("chats");
              }}
              aria-label="Find members by the books and research papers they have"
            />
            {q && (
              <button aria-label="Clear search" onClick={() => setQ("")}>
                ✕
              </button>
            )}
          </div>
          {term && (
            <div className="kindchips" role="group" aria-label="What to search">
              {(
                [
                  ["all", "All"],
                  ["book", "📖 Books"],
                  ["paper", "📄 Research papers"],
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
          )}

          <div className="msgs__tabs" role="tablist">
            <button
              role="tab"
              aria-selected={tab === "chats"}
              className={tab === "chats" ? "on" : ""}
              onClick={() => setTab("chats")}
            >
              💬 Inbox{unreadCount > 0 && <b>{unreadCount}</b>}
            </button>
            <button
              role="tab"
              aria-selected={tab === "requests"}
              className={tab === "requests" ? "on" : ""}
              onClick={() => setTab("requests")}
            >
              📚 Requests{needsMe > 0 && <b>{needsMe}</b>}
            </button>
          </div>

          <div className="msgs__scroll">
            {tab === "chats" && (
              <>
                {term ? (
                  <div className="grp">
                    <div className="grp__t">
                      {term.length < 2
                        ? "Keep typing…"
                        : searching
                          ? "Searching books & papers…"
                          : `Members who have “${term}”`}
                    </div>
                    {term.length >= 2 && !searching && owners.length === 0 && (
                      <p className="grp__e">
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
                      <div className="hold" key={o.owner_id}>
                        <div className="hold__top">
                          <Avatar n={o.username} size={38} />
                          <div className="hold__who">
                            <b>{o.username}</b>
                            <span>
                              <TierBadge name={o.tier} />
                              <Reliability pct={o.pct} rated={o.rated} />
                            </span>
                          </div>
                          <button
                            className="pill sm"
                            style={{ margin: 0 }}
                            title={
                              contactMap.has(o.owner_id)
                                ? "Open chat"
                                : "Send a message request"
                            }
                            onClick={() => openChat(o.owner_id, o.username)}
                          >
                            {contactMap.has(o.owner_id)
                              ? "💬 Chat"
                              : "✉️ Message"}
                          </button>
                        </div>
                        <div className="hold__items">
                          {o.items.map((h) => {
                            const st = reqs.statusOf(h.resource_id, h.owner_id),
                              key = "h" + h.kind + h.resource_id + h.owner_id;
                            return (
                              <div className="hold__item" key={key}>
                                <div className="hold__what" title={h.title}>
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
                ) : (
                  <>
                    {inbox === null && <p className="grp__e">Loading…</p>}
                    {inbox !== null && contacts.length === 0 && (
                      <div className="empty">
                        <div>💬</div>
                        <b>No chats yet</b>
                        <p>
                          Search a book, paper or research topic to find members
                          who have it. Send them a message request, and chat
                          once they accept.
                        </p>
                        <button
                          className="pill sm"
                          onClick={() => searchRef.current?.focus()}
                        >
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
                      <div className="grp">
                        <div className="grp__t">Connected members</div>
                        {chatOnly.map(contactRow)}
                      </div>
                    )}
                  </>
                )}
              </>
            )}

            {tab === "requests" && (
              <>
                <div className="cap2">
                  <button
                    className={dir === "to" ? "on" : ""}
                    onClick={() => setDir("to")}
                  >
                    To me{" "}
                    <b>
                      {dmToList.length +
                        toList.filter(
                          (x) =>
                            x.status === "pending" || x.status === "accepted",
                        ).length || ""}
                    </b>
                  </button>
                  <button
                    className={dir === "from" ? "on" : ""}
                    onClick={() => setDir("from")}
                  >
                    From me{" "}
                    <b>
                      {fromList.filter((x) => x.status === "sent").length || ""}
                    </b>
                  </button>
                </div>
                <div className="filters">
                  {(
                    [
                      ["all", "All"],
                      ["open", "Open"],
                      ["done", "Closed"],
                    ] as const
                  ).map(([k, l]) => (
                    <button
                      key={k}
                      className={flt === k ? "on" : ""}
                      onClick={() => setFlt(k)}
                    >
                      {l}
                    </button>
                  ))}
                </div>

                <div className="grp__t">Message requests</div>
                {(dir === "to" ? dmTo : dmFrom) === null && (
                  <p className="grp__e">Loading…</p>
                )}
                {dmList.length === 0 &&
                  (dir === "to" ? dmTo : dmFrom) !== null && (
                    <p className="grp__e">
                      {dir === "to"
                        ? "No one is waiting for you to accept a message."
                        : "You have no waiting message requests. Find a member by book or topic to send one."}
                    </p>
                  )}
                {dmList.map(renderDm)}

                <div className="grp__t">File requests</div>
                {(dir === "to" ? toMe : fromMe) === null && (
                  <p className="grp__e">Loading…</p>
                )}
                {reqList.length === 0 &&
                  (dir === "to" ? toMe : fromMe) !== null && (
                    <p className="grp__e">
                      {dir === "to"
                        ? "When someone asks for a book or paper you hold, it appears here."
                        : "Search a book or paper above to find members who have it, then request the file."}
                    </p>
                  )}
                {reqList.map(renderReq)}
              </>
            )}
          </div>
        </aside>

        {/* ---------------- right column ---------------- */}
        <main className="msgs__main">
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
            <div className="welcome">
              <div className="welcome__art">✈️</div>
              <h2>Your study conversations</h2>
              <p>
                Search a book or research topic to find members who have it,
                then send them a message request.
              </p>
              <div className="welcome__cards">
                <div>
                  <b>{contacts.length}</b>
                  <span>Connections</span>
                </div>
                <div>
                  <b>{unreadCount}</b>
                  <span>Unread</span>
                </div>
                <div>
                  <b>{needsMe}</b>
                  <span>Requests need you</span>
                </div>
              </div>
              <div className="welcome__btns">
                <button
                  className="pill"
                  onClick={() => {
                    setTab("chats");
                    searchRef.current?.focus();
                  }}
                >
                  🔍 Find members
                </button>
                <button className="pill alt" onClick={() => setTab("requests")}>
                  📚 View requests
                </button>
              </div>
              <ul className="welcome__tips">
                <li>
                  Search by a book name, a paper title or a research topic.
                  Usernames are not searchable.
                </li>
                <li>
                  Only members whose profile is open (resource sharing on) can
                  be found.
                </li>
                <li>
                  Send a short message request. The other person accepts it,
                  then you can both chat.
                </li>
                <li>
                  Use the ＋ button to share files, PDFs and your own notes.
                </li>
              </ul>
            </div>
          )}
        </main>
      </section>
    </div>
  );
}
