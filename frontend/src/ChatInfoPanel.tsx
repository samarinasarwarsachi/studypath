import React, { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { api } from "./api";
import { CHAT_THEMES, getChatTheme } from "./chatThemes";
import { Icon } from "./icons";
import { Err, L, Modal, extOfName, mimeFor, msgOf, viewFile } from "./shared";

export type ConversationSettings = {
  theme_id: string;
  quick_emoji: string | null;
  nickname_me: string | null;
  nickname_other: string | null;
  my_name: string;
  other_name: string;
  muted_until: string | null;
  is_muted: boolean;
  allow_sharing: boolean;
  disappearing_seconds: number | null;
  read_receipts: boolean;
  is_restricted: boolean;
  e2ee_verified_at: string | null;
  safety_numbers: string[] | null;
};

export type PinnedMessage = {
  id: number | string;
  sender_id: string;
  sender_name: string;
  body?: string | null;
  share_kind?: string | null;
  attachment_name?: string | null;
  created_at: string;
  pinned_at: string;
  pinned_by_name?: string | null;
};

export type InfoSubView = "main" | "media" | "files" | "search" | "permissions" | "receipts";

export type ActiveModal =
  | null
  | "pinned"
  | "theme"
  | "emoji"
  | "nicknames"
  | "mute"
  | "disappearing"
  | "verify"
  | "restrict"
  | "report"
  | "profile";

const DEFAULT_EMOJI = "\u{1F44D}";

const EMOJI_BANK: Array<{ label: string; list: string[] }> = [
  {
    label: "Recently used",
    list: ["\u{1F602}", "\u{1F923}", "\u{1F604}", "\u{2764}\u{FE0F}", "\u{1F44D}", "\u{1F525}", "\u{1F389}", "\u{1F64F}"],
  },
  {
    label: "Smileys & people",
    list: [
      "\u{1F600}", "\u{1F603}", "\u{1F604}", "\u{1F601}", "\u{1F606}", "\u{1F605}", "\u{1F923}", "\u{1F602}",
      "\u{1F642}", "\u{1F60A}", "\u{1F607}", "\u{1F970}", "\u{1F60D}", "\u{1F929}", "\u{1F618}", "\u{1F617}",
      "\u{1F60B}", "\u{1F61C}", "\u{1F914}", "\u{1F917}", "\u{1F92D}", "\u{1F60E}", "\u{1F913}", "\u{1F973}",
      "\u{1F62D}", "\u{1F622}", "\u{1F631}", "\u{1F624}", "\u{1F621}", "\u{1F44D}", "\u{1F44E}", "\u{1F44F}",
      "\u{1F64C}", "\u{1FAF6}", "\u{1F4AA}", "\u{270C}\u{FE0F}", "\u{1F91E}", "\u{1F44B}", "\u{1F91D}", "\u{1F64F}",
    ],
  },
  {
    label: "Symbols & study",
    list: [
      "\u{2764}\u{FE0F}", "\u{1F9E1}", "\u{1F49B}", "\u{1F49A}", "\u{1F499}", "\u{1F49C}", "\u{1F5A4}", "\u{1F90D}",
      "\u{1F4AF}", "\u{2728}", "\u{2B50}", "\u{1F31F}", "\u{1F4AB}", "\u{26A1}", "\u{1F4A1}", "\u{1F4DA}",
      "\u{1F4DD}", "\u{1F393}", "\u{1F9E0}", "\u{1F3AF}", "\u{2705}", "\u{1F338}", "\u{1F33B}", "\u{1F43F}\u{FE0F}",
      "\u{1F431}", "\u{1F436}", "\u{1F98B}", "\u{2615}", "\u{1F355}", "\u{1F381}", "\u{1F388}", "\u{1F680}",
    ],
  },
];

const REPORT_REASONS = [
  "Harassment",
  "Suicide or self-injury",
  "Pretending to be someone else",
  "Violence or dangerous organisations",
  "Nudity or sexual activity",
  "Selling or promoting restricted items",
  "Scam or fraud",
  "Other",
];

const RECENT_CHAT_EMOJI_KEY = "sp-recent-chat-emoji";
const readRecentEmoji = (): string[] => {
  try {
    const raw = JSON.parse(localStorage.getItem(RECENT_CHAT_EMOJI_KEY) || "[]");
    return Array.isArray(raw) ? raw.slice(0, 8) : [];
  } catch {
    return [];
  }
};

const saveRecentEmoji = (emoji: string) => {
  const next = [emoji, ...readRecentEmoji().filter((x) => x !== emoji)].slice(0, 8);
  try {
    localStorage.setItem(RECENT_CHAT_EMOJI_KEY, JSON.stringify(next));
  } catch {
    /* ignore */
  }
};

const formatBytes = (bytes?: number) => {
  const b = Number(bytes || 0);
  if (b <= 0) return "";
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(2)} KB`;
  return `${(b / (1024 * 1024)).toFixed(2)} MB`;
};

const formatMonth = (iso: string) =>
  new Date(iso).toLocaleDateString([], { month: "long", year: new Date(iso).getFullYear() === new Date().getFullYear() ? undefined : "numeric" });

const formatVerifiedAt = (iso?: string | null) => {
  if (!iso) return "";
  const d = new Date(iso);
  const now = new Date();
  const time = d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  if (d.toDateString() === now.toDateString()) return `Today at ${time}`;
  return `${d.toLocaleDateString([], { day: "numeric", month: "short" })} at ${time}`;
};

const formatShortDate = (iso: string) =>
  new Date(iso).toLocaleDateString([], { day: "numeric", month: "short" });

const BigAvatar = ({ n, size = 72 }: { n?: string; size?: number }) => (
  <div
    className="av"
    style={{ width: size, height: size, fontSize: Math.round(size * 0.38), flex: "none" }}
    aria-hidden="true"
  >
    {(n || "?").slice(0, 2).replace(/^./, (c) => c.toUpperCase())}
  </div>
);

const CloseBtn = ({ onClick, label = "Close" }: { onClick: () => void; label?: string }) => (
  <button type="button" className="m-modal-close" aria-label={label} onClick={onClick}>
    <Icon n="x" s={18} />
  </button>
);

const highlightText = (text: string, query: string) => {
  const q = query.trim();
  if (!q) return text;
  const idx = text.toLowerCase().indexOf(q.toLowerCase());
  if (idx < 0) return text;
  return (
    <>
      {text.slice(0, idx)}
      <mark>{text.slice(idx, idx + q.length)}</mark>
      {text.slice(idx + q.length)}
    </>
  );
};

/* ================================================================== Modals */

export function PinnedMessagesModal({
  open,
  uid,
  meId,
  pinnedVersion,
  onClose,
  onJump,
  onUnpin,
}: {
  open: boolean;
  uid: string;
  meId: string;
  pinnedVersion: number;
  onClose: () => void;
  onJump: (id: number | string) => void;
  onUnpin: (id: number | string) => Promise<void>;
}) {
  const [items, setItems] = useState<PinnedMessage[] | null>(null);
  const [err, setErr] = useState("");
  const [busyId, setBusyId] = useState<string | number | null>(null);

  const load = async () => {
    setErr("");
    try {
      const data = await api<PinnedMessage[]>(`/conversations/${uid}/pinned`);
      setItems(L(data));
    } catch (e) {
      setErr(msgOf(e));
      setItems([]);
    }
  };

  useEffect(() => {
    if (open) void load();
  }, [open, uid, pinnedVersion]);

  if (!open) return null;
  return createPortal(
    <Modal onClose={onClose} label="Pinned messages">
      <div className="m-modal-head">
        <span className="m-modal-head__spacer" />
        <h3>Pinned messages</h3>
        <CloseBtn onClick={onClose} />
      </div>
      <Err e={err} />
      {items === null && <p className="c">Loading pinned messages…</p>}
      {items !== null && items.length === 0 && (
        <p className="c m-modal-note" style={{ textAlign: "center", padding: "18px 0" }}>
          No pinned messages yet. Click the three dots on any message and choose Pin.
        </p>
      )}
      {items && items.length > 0 && (
        <div className="m-pinned-list">
          {items.map((m) => (
            <div className="m-pinned-card" key={m.id}>
              <div className="m-pinned-card__top">
                <b>{m.sender_id === meId ? "You" : m.sender_name}</b>
                <span>{formatShortDate(m.created_at)}</span>
              </div>
              <div className="m-pinned-card__body">
                {m.body || m.attachment_name || (m.share_kind ? `Shared ${m.share_kind}` : "Message")}
              </div>
              <div className="m-pinned-card__acts">
                <button
                  type="button"
                  className="pill alt sm"
                  onClick={() => {
                    onClose();
                    onJump(m.id);
                  }}
                >
                  Jump to message
                </button>
                <button
                  type="button"
                  className="pill alt sm"
                  disabled={busyId === m.id}
                  onClick={async () => {
                    setBusyId(m.id);
                    await onUnpin(m.id);
                    await load();
                    setBusyId(null);
                  }}
                >
                  Unpin
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </Modal>,
    document.body,
  );
}

export function ThemePickerModal({
  open,
  currentThemeId,
  onClose,
  onSelect,
}: {
  open: boolean;
  currentThemeId: string;
  onClose: () => void;
  onSelect: (themeId: string) => Promise<void>;
}) {
  const [selected, setSelected] = useState(currentThemeId || "default");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) setSelected(currentThemeId || "default");
  }, [open, currentThemeId]);

  if (!open) return null;
  const theme = getChatTheme(selected);
  const unchanged = selected === (currentThemeId || "default");

  return createPortal(
    <Modal onClose={onClose} label="Preview and select theme">
      <div className="m-modal-head">
        <span className="m-modal-head__spacer" />
        <h3>Preview and select theme</h3>
        <CloseBtn onClick={onClose} />
      </div>
      <div className="m-theme-grid">
        <div className="m-theme-list" role="listbox" aria-label="Chat themes">
          {CHAT_THEMES.map((t) => (
            <button
              key={t.id}
              type="button"
              role="option"
              aria-selected={selected === t.id}
              className={"m-theme-item" + (selected === t.id ? " on" : "")}
              onClick={() => setSelected(t.id)}
            >
              <span className="m-theme-dot" style={{ background: t.swatch }} />
              <span className="m-theme-meta">
                <b>{t.name}</b>
                <small>{t.subtitle}</small>
              </span>
              {selected === t.id && (
                <span className="m-theme-check">
                  <Icon n="check" s={18} />
                </span>
              )}
            </button>
          ))}
        </div>
        <div
          className="m-theme-preview"
          style={{
            background: theme.wallpaper,
            backgroundSize: theme.bgSize || "cover",
            backgroundRepeat: theme.bgRepeat || "no-repeat",
            backgroundPosition: "center",
          }}
        >
          <div className="m-theme-pb-stack">
            <div
              className="m-theme-pb m-theme-pb--out m-theme-pb--top"
              style={{ background: theme.outgoing, color: theme.outgoingText }}
            >
              There are many themes to choose from and they're all a little different.
            </div>
            <div
              className="m-theme-pb m-theme-pb--out m-theme-pb--bot"
              style={{ background: theme.outgoing, color: theme.outgoingText }}
            >
              You'll see the messages that you send to other people in this colour.
            </div>
          </div>
          <div
            className="m-theme-pb m-theme-pb--in"
            style={{ background: theme.incoming, color: theme.incomingText }}
          >
            And messages from your friends will look like this.
          </div>
          <span className="m-theme-ptime">14:32</span>
          <div
            className="m-theme-pb m-theme-pb--out"
            style={{ background: theme.outgoing, color: theme.outgoingText }}
          >
            Click Select to select this theme.
          </div>
        </div>
      </div>
      <div className="m-modal-acts">
        <button type="button" className="m-modal-btn" onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          className="m-modal-btn m-modal-btn--primary"
          disabled={busy || unchanged}
          onClick={async () => {
            setBusy(true);
            await onSelect(selected);
            setBusy(false);
            onClose();
          }}
        >
          {busy ? "Saving…" : "Select"}
        </button>
      </div>
    </Modal>,
    document.body,
  );
}

export function ChatEmojiModal({
  open,
  currentEmoji,
  onClose,
  onSelect,
}: {
  open: boolean;
  currentEmoji: string | null;
  onClose: () => void;
  onSelect: (emoji: string | null) => Promise<void>;
}) {
  const [q, setQ] = useState("");
  const [busy, setBusy] = useState(false);
  const recent = useMemo(() => (open ? readRecentEmoji() : []), [open]);

  if (!open) return null;
  const shown = currentEmoji || DEFAULT_EMOJI;
  const pick = async (emoji: string | null) => {
    setBusy(true);
    if (emoji) saveRecentEmoji(emoji);
    await onSelect(emoji);
    setBusy(false);
    onClose();
  };

  return createPortal(
    <Modal onClose={onClose} label="Emoji">
      <div className="m-modal-head">
        <span className="m-modal-head__spacer" />
        <h3>Emoji</h3>
        <CloseBtn onClick={onClose} />
      </div>
      <div className="m-emo-cur">
        <div className="m-emo-cur__left">
          <small>Current emoji</small>
          <span className="m-emo-cur__val">{shown}</span>
        </div>
        {currentEmoji && (
          <button type="button" className="pill alt sm" disabled={busy} onClick={() => void pick(null)}>
            <Icon n="x" s={14} /> Remove
          </button>
        )}
      </div>
      <div className="m-emo-search">
        <Icon n="search" s={16} />
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Search emoji"
          aria-label="Search emoji"
        />
      </div>
      <div className="m-emo-scroll" style={{ maxHeight: 290, overflowY: "auto" }}>
        {!q.trim() && recent.length > 0 && (
          <>
            <div className="m-emoji__label">Recently used</div>
            <div className="m-emo-grid">
              {recent.map((e) => (
                <button key={"rec" + e} type="button" disabled={busy} onClick={() => void pick(e)}>
                  {e}
                </button>
              ))}
            </div>
          </>
        )}
        {EMOJI_BANK.filter((s) => !q.trim() || s.label.toLowerCase().includes(q.trim().toLowerCase())).map((section) => (
          <React.Fragment key={section.label}>
            <div className="m-emoji__label">{section.label}</div>
            <div className="m-emo-grid">
              {section.list.map((e, i) => (
                <button key={section.label + i} type="button" disabled={busy} onClick={() => void pick(e)}>
                  {e}
                </button>
              ))}
            </div>
          </React.Fragment>
        ))}
      </div>
    </Modal>,
    document.body,
  );
}

export function NicknamesModal({
  open,
  settings,
  onClose,
  onSave,
}: {
  open: boolean;
  settings: ConversationSettings;
  onClose: () => void;
  onSave: (patch: { nickname_me?: string | null; nickname_other?: string | null }) => Promise<void>;
}) {
  const [editing, setEditing] = useState<"me" | "other" | null>(null);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) {
      setEditing(null);
      setDraft("");
    }
  }, [open]);

  if (!open) return null;

  const start = (who: "me" | "other") => {
    setEditing(who);
    setDraft((who === "me" ? settings.nickname_me : settings.nickname_other) || "");
  };

  const commit = async (who: "me" | "other") => {
    setBusy(true);
    const val = draft.trim() || null;
    await onSave(who === "me" ? { nickname_me: val } : { nickname_other: val });
    setBusy(false);
    setEditing(null);
  };

  const row = (who: "me" | "other", realName: string, nick: string | null) => (
    <div className="m-nick-row" key={who}>
      <BigAvatar n={realName} size={42} />
      <div className="m-nick-tx">
        {editing === who ? (
          <input
            autoFocus
            className="m-nick-input"
            maxLength={60}
            value={draft}
            placeholder={realName}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void commit(who);
              if (e.key === "Escape") setEditing(null);
            }}
          />
        ) : (
          <>
            <b>{nick || realName}</b>
            <small>{nick ? realName : "Set nickname"}</small>
          </>
        )}
      </div>
      {editing === who ? (
        <button
          type="button"
          className="m-modal-close"
          aria-label="Save nickname"
          disabled={busy}
          onClick={() => void commit(who)}
        >
          <Icon n="check" s={18} />
        </button>
      ) : (
        <button type="button" className="m-modal-close" aria-label={`Edit nickname for ${realName}`} onClick={() => start(who)}>
          <Icon n="pen" s={16} />
        </button>
      )}
    </div>
  );

  return createPortal(
    <Modal onClose={onClose} label="Nicknames">
      <div className="m-modal-head">
        <span className="m-modal-head__spacer" />
        <h3>Nicknames</h3>
        <CloseBtn onClick={onClose} />
      </div>
      <div className="m-nick-list">
        {row("me", settings.my_name, settings.nickname_me)}
        {row("other", settings.other_name, settings.nickname_other)}
      </div>
    </Modal>,
    document.body,
  );
}

const MUTE_OPTIONS: Array<{ id: string; label: string; ms: number | null }> = [
  { id: "15m", label: "For 15 minutes", ms: 15 * 60 * 1000 },
  { id: "1h", label: "For 1 hour", ms: 60 * 60 * 1000 },
  { id: "8h", label: "For 8 hours", ms: 8 * 60 * 60 * 1000 },
  { id: "24h", label: "For 24 hours", ms: 24 * 60 * 60 * 1000 },
  { id: "forever", label: "Until I turn it back on", ms: null },
];

export function MuteModal({
  open,
  isMuted,
  onClose,
  onSave,
}: {
  open: boolean;
  isMuted: boolean;
  onClose: () => void;
  onSave: (mutedUntil: string | null) => Promise<void>;
}) {
  const [choice, setChoice] = useState("15m");
  const [busy, setBusy] = useState(false);

  if (!open) return null;

  const confirmMute = async () => {
    setBusy(true);
    const opt = MUTE_OPTIONS.find((o) => o.id === choice) || MUTE_OPTIONS[0];
    const until = opt.ms === null ? "9999-12-31T23:59:59.000Z" : new Date(Date.now() + opt.ms).toISOString();
    await onSave(until);
    setBusy(false);
    onClose();
  };

  return createPortal(
    <Modal onClose={onClose} label="Mute conversation">
      <div className="m-modal-head">
        <span className="m-modal-head__spacer" />
        <h3>Mute conversation</h3>
        <CloseBtn onClick={onClose} />
      </div>
      {isMuted ? (
        <>
          <p className="m-modal-note" style={{ textAlign: "center", padding: "8px 0 12px" }}>
            Notifications for this conversation are currently muted.
          </p>
          <div className="m-modal-acts">
            <button type="button" className="m-modal-btn" onClick={onClose}>
              Cancel
            </button>
            <button
              type="button"
              className="m-modal-btn m-modal-btn--primary"
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                await onSave(null);
                setBusy(false);
                onClose();
              }}
            >
              Unmute
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="m-radio-list" role="radiogroup" aria-label="Mute duration">
            {MUTE_OPTIONS.map((o) => (
              <label className="m-radio-row" key={o.id}>
                <input
                  type="radio"
                  name="mute_duration"
                  checked={choice === o.id}
                  onChange={() => setChoice(o.id)}
                />
                <span>{o.label}</span>
              </label>
            ))}
          </div>
          <p className="m-modal-note">
            Chat windows will stay closed and you won't get push notifications on your devices.
          </p>
          <div className="m-modal-acts">
            <button type="button" className="m-modal-btn" onClick={onClose}>
              Cancel
            </button>
            <button
              type="button"
              className="m-modal-btn m-modal-btn--primary"
              disabled={busy}
              onClick={() => void confirmMute()}
            >
              {busy ? "Muting…" : "Mute"}
            </button>
          </div>
        </>
      )}
    </Modal>,
    document.body,
  );
}

export function DisappearingModal({
  open,
  currentSeconds,
  onClose,
  onSave,
}: {
  open: boolean;
  currentSeconds: number | null;
  onClose: () => void;
  onSave: (seconds: number | null) => Promise<void>;
}) {
  const [val, setVal] = useState<string>(currentSeconds === 86400 ? "86400" : "off");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) setVal(currentSeconds === 86400 ? "86400" : "off");
  }, [open, currentSeconds]);

  if (!open) return null;
  const unchanged = (val === "86400" ? 86400 : null) === (currentSeconds || null);

  return createPortal(
    <Modal onClose={onClose} label="Disappearing messages">
      <div className="m-modal-head">
        <span className="m-modal-head__spacer" />
        <h3>Disappearing messages</h3>
        <CloseBtn onClick={onClose} />
      </div>
      <p className="m-modal-note" style={{ textAlign: "center", marginBottom: 8 }}>
        When disappearing messages are on, new messages will disappear for everyone in the chat after a set time.
      </p>
      <div className="m-radio-list" role="radiogroup" aria-label="Disappearing messages timer">
        <label className="m-radio-row">
          <input type="radio" name="disappearing" checked={val === "off"} onChange={() => setVal("off")} />
          <span>Off</span>
        </label>
        <label className="m-radio-row">
          <input type="radio" name="disappearing" checked={val === "86400"} onChange={() => setVal("86400")} />
          <span>24 hours</span>
        </label>
      </div>
      <div className="m-modal-acts">
        <button type="button" className="m-modal-btn" onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          className="m-modal-btn m-modal-btn--primary"
          disabled={busy || unchanged}
          onClick={async () => {
            setBusy(true);
            await onSave(val === "86400" ? 86400 : null);
            setBusy(false);
            onClose();
          }}
        >
          {busy ? "Saving…" : "Done"}
        </button>
      </div>
    </Modal>,
    document.body,
  );
}

export function VerifyE2eeModal({
  open,
  verifiedAt,
  safetyNumbers,
  onClose,
  onVerify,
}: {
  open: boolean;
  verifiedAt: string | null;
  safetyNumbers: string[] | null;
  onClose: () => void;
  onVerify: () => Promise<void>;
}) {
  const [showKeys, setShowKeys] = useState(false);
  const [busy, setBusy] = useState(false);

  if (!open) return null;

  return createPortal(
    <Modal onClose={onClose} label="Verify end-to-end encryption">
      <div className="m-modal-head">
        <span className="m-modal-head__spacer" />
        <h3>Verify end-to-end encryption</h3>
        <CloseBtn onClick={onClose} />
      </div>
      <div className="m-e2ee-center">
        <div className="m-e2ee-check">
          <Icon n="check" s={28} />
        </div>
        <b style={{ fontSize: 16 }}>
          {verifiedAt ? "End-to-end encryption was verified" : "Ready to verify encryption"}
        </b>
        {verifiedAt && <small style={{ opacity: 0.7 }}>{formatVerifiedAt(verifiedAt)}</small>}
        <button
          type="button"
          className="m-e2ee-link"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            await onVerify();
            setBusy(false);
          }}
        >
          {busy ? "Verifying…" : verifiedAt ? "Verify again" : "Verify now"}
        </button>
      </div>
      <button type="button" className="m-e2ee-compare" onClick={() => setShowKeys((x) => !x)}>
        <span>Compare keys</span>
        <Icon n={showKeys ? "down" : "right"} s={18} />
      </button>
      {showKeys && (
        <div className="m-e2ee-keys">
          {(safetyNumbers || ["-----", "-----", "-----", "-----", "-----", "-----"]).map((num, idx) => (
            <span key={idx}>{num}</span>
          ))}
        </div>
      )}
      <p className="m-modal-note">
        You can compare these conversation key numbers with your study partner to confirm this chat matches on both devices.
      </p>
    </Modal>,
    document.body,
  );
}

export function RestrictModal({
  open,
  displayName,
  isRestricted,
  onClose,
  onToggle,
}: {
  open: boolean;
  displayName: string;
  isRestricted: boolean;
  onClose: () => void;
  onToggle: (restricted: boolean) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  if (!open) return null;

  return createPortal(
    <Modal onClose={onClose} label={isRestricted ? `Unrestrict ${displayName}` : `Restrict ${displayName}`}>
      <div className="m-modal-head">
        <span className="m-modal-head__spacer" />
        <span />
        <CloseBtn onClick={onClose} />
      </div>
      <div className="m-restrict-hero">
        <BigAvatar n={displayName} size={66} />
        <h3>
          {isRestricted
            ? `Unrestrict ${displayName}?`
            : `See less of ${displayName} without blocking them`}
        </h3>
      </div>
      <div className="m-restrict-points">
        <div className="m-restrict-pt">
          <Icon n="eyeOff" s={20} />
          <div>
            <b>Move the chat out of sight</b>
            <small>
              {isRestricted
                ? "Moves this conversation back into your main chat list."
                : "Moves the conversation out of your main inbox so you won't get message notifications."}
            </small>
          </div>
        </div>
        <div className="m-restrict-pt">
          <Icon n="chat" s={20} />
          <div>
            <b>Hide your activity</b>
            <small>
              {isRestricted
                ? "Your normal read receipt settings will apply again."
                : "They won't see when you've read messages."}
            </small>
          </div>
        </div>
        <div className="m-restrict-pt">
          <Icon n="undo" s={20} />
          <div>
            <b>Unrestrict at any time</b>
            <small>They won't be notified that you restricted them.</small>
          </div>
        </div>
      </div>
      <div className="m-modal-acts">
        <button type="button" className="m-modal-btn" onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          className="m-modal-btn m-modal-btn--primary"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            await onToggle(!isRestricted);
            setBusy(false);
            onClose();
          }}
        >
          {busy ? "Saving…" : isRestricted ? `Unrestrict ${displayName}` : `Restrict ${displayName}`}
        </button>
      </div>
    </Modal>,
    document.body,
  );
}

export function ReportModal({
  open,
  uid,
  displayName,
  onClose,
  flash,
}: {
  open: boolean;
  uid: string;
  displayName: string;
  onClose: () => void;
  flash: (k: "ok" | "err", t: string) => void;
}) {
  const [selected, setSelected] = useState<string | null>(null);
  const [details, setDetails] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  useEffect(() => {
    if (!open) {
      setSelected(null);
      setDetails("");
      setErr("");
    }
  }, [open]);

  if (!open) return null;

  const submit = async () => {
    if (!selected) return;
    setBusy(true);
    setErr("");
    try {
      const reason = details.trim() ? `${selected}: ${details.trim()}` : selected;
      await api("/reports", {
        method: "POST",
        body: { kind: "user", target_id: uid, reason: reason.slice(0, 500) },
      });
      flash("ok", "Thank you. Your report has been submitted for review.");
      onClose();
    } catch (e) {
      setErr(msgOf(e));
    } finally {
      setBusy(false);
    }
  };

  return createPortal(
    <Modal onClose={onClose} label="Report conversation">
      <div className="m-modal-head">
        {selected ? (
          <button type="button" className="m-modal-close" aria-label="Back" onClick={() => setSelected(null)}>
            <Icon n="back" s={18} />
          </button>
        ) : (
          <span className="m-modal-head__spacer" />
        )}
        <h3>{selected ? selected : "Select a problem to report"}</h3>
        <CloseBtn onClick={onClose} />
      </div>
      {!selected ? (
        <>
          <p className="m-modal-note" style={{ marginTop: 0, marginBottom: 10 }}>
            We won't let {displayName} know who reported them.
          </p>
          <div className="m-report-warn">
            <Icon n="warning" s={18} />
            <span>If someone is in immediate danger, contact your local emergency services. Don't wait.</span>
          </div>
          <div className="m-report-list">
            {REPORT_REASONS.map((reason) => (
              <button
                key={reason}
                type="button"
                className="m-report-row"
                onClick={() => setSelected(reason)}
              >
                <span>{reason}</span>
                <Icon n="right" s={18} />
              </button>
            ))}
          </div>
        </>
      ) : (
        <>
          <p className="m-modal-note" style={{ marginTop: 0 }}>
            Add any extra details that can help moderators review this report (optional).
          </p>
          <textarea
            className="m-report-ta"
            maxLength={440}
            value={details}
            onChange={(e) => setDetails(e.target.value)}
            placeholder="Describe what happened…"
          />
          <Err e={err} />
          <div className="m-modal-acts">
            <button type="button" className="m-modal-btn" onClick={() => setSelected(null)}>
              Back
            </button>
            <button
              type="button"
              className="m-modal-btn m-modal-btn--danger"
              disabled={busy}
              onClick={() => void submit()}
            >
              {busy ? "Submitting…" : "Submit report"}
            </button>
          </div>
        </>
      )}
    </Modal>,
    document.body,
  );
}

export function ProfileModal({
  open,
  displayName,
  username,
  statusText,
  onClose,
}: {
  open: boolean;
  displayName: string;
  username: string;
  statusText: string;
  onClose: () => void;
}) {
  if (!open) return null;
  return createPortal(
    <Modal onClose={onClose} label={`${displayName} profile`}>
      <div className="m-modal-head">
        <span className="m-modal-head__spacer" />
        <h3>Profile</h3>
        <CloseBtn onClick={onClose} />
      </div>
      <div className="m-profile-card">
        <BigAvatar n={displayName} size={78} />
        <h3>{displayName}</h3>
        {displayName !== username && <small style={{ opacity: 0.7 }}>@{username}</small>}
        <span className="chip s-accepted">{statusText}</span>
      </div>
    </Modal>,
    document.body,
  );
}

/* ================================================================== Right Info Panel */

export function ChatInfoPanel({
  uid,
  displayName,
  statusText,
  settings,
  pinnedCount,
  subView,
  onChangeSubView,
  onClose,
  onOpenModal,
  onUpdateSettings,
  onBlock,
  onJumpToMessage,
  flash,
}: {
  uid: string;
  displayName: string;
  statusText: string;
  settings: ConversationSettings;
  pinnedCount: number;
  subView: InfoSubView;
  onChangeSubView: (v: InfoSubView) => void;
  onClose: () => void;
  onOpenModal: (m: ActiveModal) => void;
  onUpdateSettings: (patch: Record<string, any>) => Promise<void>;
  onBlock: () => void;
  onJumpToMessage: (id: number | string) => void;
  flash: (k: "ok" | "err", t: string) => void;
}) {
  const [acc, setAcc] = useState({ info: true, custom: true, media: true, privacy: true });
  const toggle = (k: keyof typeof acc) => setAcc((p) => ({ ...p, [k]: !p[k] }));
  const theme = getChatTheme(settings.theme_id);

  // Media & Files state
  const [mediaKind, setMediaKind] = useState<"photos" | "videos">("photos");
  const [mediaData, setMediaData] = useState<{ photos: any[]; videos: any[]; files: any[] } | null>(null);
  const [mediaErr, setMediaErr] = useState("");

  useEffect(() => {
    if (subView !== "media" && subView !== "files") return;
    let alive = true;
    setMediaErr("");
    setMediaData(null);
    api<{ photos: any[]; videos: any[]; files: any[] }>(`/conversations/${uid}/media`)
      .then((res) => {
        if (alive) setMediaData(res || { photos: [], videos: [], files: [] });
      })
      .catch((e) => {
        if (alive) {
          setMediaErr(msgOf(e));
          setMediaData({ photos: [], videos: [], files: [] });
        }
      });
    return () => {
      alive = false;
    };
  }, [subView, uid]);

  // Search in conversation state
  const [searchQ, setSearchQ] = useState("");
  const [searchResults, setSearchResults] = useState<any[]>([]);
  const [searching, setSearching] = useState(false);

  useEffect(() => {
    if (subView !== "search") return;
    const term = searchQ.trim();
    if (!term) {
      setSearchResults([]);
      setSearching(false);
      return;
    }
    let alive = true;
    setSearching(true);
    const t = setTimeout(() => {
      api<any[]>(`/conversations/${uid}/search?q=${encodeURIComponent(term)}`)
        .then((res) => {
          if (alive) setSearchResults(L(res));
        })
        .catch(() => {
          if (alive) setSearchResults([]);
        })
        .finally(() => {
          if (alive) setSearching(false);
        });
    }, 220);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [subView, searchQ, uid]);

  const groupedMedia = useMemo(() => {
    if (!mediaData) return [];
    const list = mediaKind === "photos" ? mediaData.photos : mediaData.videos;
    const groups = new Map<string, any[]>();
    for (const item of list) {
      const label = formatMonth(item.created_at);
      const arr = groups.get(label) || [];
      arr.push(item);
      groups.set(label, arr);
    }
    return [...groups.entries()];
  }, [mediaData, mediaKind]);

  const openMediaItem = async (item: any) => {
    try {
      let url = item.url;
      if (item.file_id) {
        const fresh = await api<{ url?: string }>(`/storage/files/${item.file_id}/download`).catch((): { url?: string } | null => null);
        if (fresh?.url) url = fresh.url;
      }
      if (!url) throw new Error("This file is no longer available.");
      viewFile({ url, name: item.name, mime: mimeFor(item.name, item.mime_type) });
    } catch (e) {
      flash("err", msgOf(e));
    }
  };

  /* ---- Sub-view: Media and files ---- */
  if (subView === "media" || subView === "files") {
    return (
      <aside className="m-info" aria-label="Media and files">
        <div className="m-subview">
          <div className="m-subview__head">
            <button type="button" className="m-iconbtn" aria-label="Back" onClick={() => onChangeSubView("main")}>
              <Icon n="back" s={20} />
            </button>
            <h3>Media and files</h3>
            <button type="button" className="m-iconbtn" aria-label="Close panel" onClick={onClose}>
              <Icon n="x" s={18} />
            </button>
          </div>
          <div className="m-subtabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={subView === "media"}
              className={subView === "media" ? "on" : ""}
              onClick={() => onChangeSubView("media")}
            >
              Media
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={subView === "files"}
              className={subView === "files" ? "on" : ""}
              onClick={() => onChangeSubView("files")}
            >
              Files
            </button>
          </div>
          <div className="m-subview__body">
            <Err e={mediaErr} />
            {subView === "media" ? (
              <>
                <div className="m-mediapills">
                  <button
                    type="button"
                    className={mediaKind === "photos" ? "on" : ""}
                    onClick={() => setMediaKind("photos")}
                  >
                    Photos
                  </button>
                  <button
                    type="button"
                    className={mediaKind === "videos" ? "on" : ""}
                    onClick={() => setMediaKind("videos")}
                  >
                    Videos
                  </button>
                </div>
                {mediaData === null && <p className="c">Loading media…</p>}
                {mediaData !== null && groupedMedia.length === 0 && (
                  <p className="c m-modal-note" style={{ textAlign: "center" }}>
                    No shared {mediaKind} yet.
                  </p>
                )}
                {groupedMedia.map(([month, list]) => (
                  <div className="m-media-group" key={month}>
                    <h4>{month}</h4>
                    <div className="m-media-grid">
                      {list.map((it) => (
                        <button
                          key={it.message_id + "-" + it.file_id}
                          type="button"
                          className="m-media-tile"
                          title={it.name}
                          onClick={() => void openMediaItem(it)}
                        >
                          {mediaKind === "photos" ? (
                            <img src={it.url} alt={it.name} loading="lazy" />
                          ) : (
                            <>
                              <video src={it.url} muted preload="metadata" />
                              <span className="m-media-tile__play">
                                <Icon n="play" s={22} />
                              </span>
                            </>
                          )}
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </>
            ) : (
              <>
                {mediaData === null && <p className="c">Loading files…</p>}
                {mediaData !== null && mediaData.files.length === 0 && (
                  <p className="c m-modal-note" style={{ textAlign: "center" }}>
                    No shared files yet.
                  </p>
                )}
                <div className="m-files-list">
                  {mediaData?.files.map((it) => {
                    const ext = extOfName(it.name);
                    return (
                      <button
                        key={it.message_id + "-" + it.file_id}
                        type="button"
                        className="m-file-row"
                        onClick={() => void openMediaItem(it)}
                      >
                        <span className="m-file-row__ic">
                          <Icon n={ext === "pdf" ? "book" : "file"} s={22} />
                        </span>
                        <span className="m-file-row__tx">
                          <b title={it.name}>{it.name}</b>
                          <small>{formatBytes(it.size_bytes) || ext.toUpperCase() || "File"}</small>
                        </span>
                      </button>
                    );
                  })}
                </div>
              </>
            )}
          </div>
        </div>
      </aside>
    );
  }

  /* ---- Sub-view: Search in conversation ---- */
  if (subView === "search") {
    return (
      <aside className="m-info" aria-label="Search in conversation">
        <div className="m-subview">
          <div className="m-subview__head">
            <button type="button" className="m-iconbtn" aria-label="Close search" onClick={() => onChangeSubView("main")}>
              <Icon n="x" s={18} />
            </button>
            <h3>Search</h3>
          </div>
          <div className="m-insearch">
            <div className="m-insearch__box">
              <Icon n="search" s={16} />
              <input
                autoFocus
                value={searchQ}
                onChange={(e) => setSearchQ(e.target.value)}
                placeholder="Search in conversation"
                aria-label="Search in conversation"
              />
              {searchQ && (
                <button type="button" className="m-iconbtn" style={{ width: 26, height: 26 }} onClick={() => setSearchQ("")}>
                  <Icon n="x" s={14} />
                </button>
              )}
            </div>
          </div>
          <div className="m-subview__body">
            {searching && <p className="c">Searching…</p>}
            {!searching && searchQ.trim() && searchResults.length === 0 && (
              <p className="c m-modal-note" style={{ textAlign: "center" }}>
                No messages match “{searchQ.trim()}”.
              </p>
            )}
            <div className="m-insearch__res">
              {searchResults.map((r) => (
                <button
                  key={r.id}
                  type="button"
                  className="m-insearch__row"
                  onClick={() => onJumpToMessage(r.id)}
                >
                  <div className="m-insearch__top">
                    <b>{r.sender_name}</b>
                    <small>{formatShortDate(r.created_at)}</small>
                  </div>
                  <div className="m-insearch__snip">
                    {highlightText(r.body || r.attachment_name || "Attachment", searchQ)}
                  </div>
                </button>
              ))}
            </div>
          </div>
        </div>
      </aside>
    );
  }

  /* ---- Sub-view: Message permissions ---- */
  if (subView === "permissions") {
    return (
      <aside className="m-info" aria-label="Message permissions">
        <div className="m-subview">
          <div className="m-subview__head">
            <button type="button" className="m-iconbtn" aria-label="Back" onClick={() => onChangeSubView("main")}>
              <Icon n="back" s={20} />
            </button>
            <h3>Message permissions</h3>
          </div>
          <div className="m-subview__body">
            <div className="m-toggle-row">
              <div className="m-toggle-row__tx">
                <b>Allow message sharing</b>
                <small>
                  Allow participants in this chat to forward messages and shared resources to other study partners.
                </small>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={settings.allow_sharing}
                className={"m-switch" + (settings.allow_sharing ? " on" : "")}
                onClick={() => void onUpdateSettings({ allow_sharing: !settings.allow_sharing })}
              >
                <i />
              </button>
            </div>
          </div>
        </div>
      </aside>
    );
  }

  /* ---- Sub-view: Read receipts ---- */
  if (subView === "receipts") {
    return (
      <aside className="m-info" aria-label="Read receipts">
        <div className="m-subview">
          <div className="m-subview__head">
            <button type="button" className="m-iconbtn" aria-label="Back" onClick={() => onChangeSubView("main")}>
              <Icon n="back" s={20} />
            </button>
            <h3>Read receipts</h3>
          </div>
          <div className="m-subview__body">
            <div className="m-toggle-row">
              <div className="m-toggle-row__tx">
                <b>Show read receipts</b>
                <small>{displayName} will be able to see when you've read their messages.</small>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={settings.read_receipts}
                className={"m-switch" + (settings.read_receipts ? " on" : "")}
                onClick={() => void onUpdateSettings({ read_receipts: !settings.read_receipts })}
              >
                <i />
              </button>
            </div>
          </div>
        </div>
      </aside>
    );
  }

  /* ---- Main Info Panel ---- */
  return (
    <aside className="m-info" aria-label="Chat info">
      <div className="m-info__topbar">
        <button type="button" className="m-iconbtn" aria-label="Back to chat" onClick={onClose}>
          <Icon n="back" s={22} />
        </button>
        <b>Chat info</b>
        <span className="m-info__topbar-spacer" />
      </div>
      <div className="m-info__scroll">
        <div className="m-info__hero">
          <BigAvatar n={displayName} size={74} />
          <h2>{displayName}</h2>
          <span className="m-info__sub">{statusText}</span>
          <button type="button" className="m-info__e2ee" onClick={() => onOpenModal("verify")}>
            <Icon n="lock" s={13} />
            End-to-end encrypted
          </button>
          <div className="m-info__quick">
            <button type="button" className="m-info__qbtn" onClick={() => onOpenModal("profile")}>
              <span>
                <Icon n="user" s={19} />
              </span>
              Profile
            </button>
            <button
              type="button"
              className={"m-info__qbtn" + (settings.is_muted ? " on" : "")}
              onClick={() => onOpenModal("mute")}
            >
              <span>
                <Icon n={settings.is_muted ? "bellOff" : "bell"} s={19} />
              </span>
              {settings.is_muted ? "Unmute" : "Mute"}
            </button>
            <button type="button" className="m-info__qbtn" onClick={() => onChangeSubView("search")}>
              <span>
                <Icon n="search" s={19} />
              </span>
              Search
            </button>
          </div>
        </div>

        {/* 1. Chat Info */}
        <section className="m-acc">
          <button type="button" className="m-acc__head" onClick={() => toggle("info")}>
            <span>Chat Info</span>
            <Icon n={acc.info ? "down" : "right"} s={18} />
          </button>
          {acc.info && (
            <div className="m-acc__body">
              <button type="button" className="m-acc__item" onClick={() => onOpenModal("pinned")}>
                <span className="m-acc__ic">
                  <Icon n="pin" s={17} />
                </span>
                <span className="m-acc__tx">View pinned messages</span>
                {pinnedCount > 0 && <span className="m-acc__badge">{pinnedCount}</span>}
              </button>
            </div>
          )}
        </section>

        {/* 2. Customise chat */}
        <section className="m-acc">
          <button type="button" className="m-acc__head" onClick={() => toggle("custom")}>
            <span>Customise chat</span>
            <Icon n={acc.custom ? "down" : "right"} s={18} />
          </button>
          {acc.custom && (
            <div className="m-acc__body">
              <button type="button" className="m-acc__item" onClick={() => onOpenModal("theme")}>
                <span className="m-acc__ic">
                  <span className="m-acc__swatch" style={{ background: theme.swatch }} />
                </span>
                <span className="m-acc__tx">Change theme</span>
              </button>
              <button type="button" className="m-acc__item" onClick={() => onOpenModal("emoji")}>
                <span className="m-acc__ic">{settings.quick_emoji || DEFAULT_EMOJI}</span>
                <span className="m-acc__tx">Change emoji</span>
              </button>
              <button type="button" className="m-acc__item" onClick={() => onOpenModal("nicknames")}>
                <span className="m-acc__ic m-acc__ic--aa">Aa</span>
                <span className="m-acc__tx">Edit nicknames</span>
              </button>
            </div>
          )}
        </section>

        {/* 3. Media and files */}
        <section className="m-acc">
          <button type="button" className="m-acc__head" onClick={() => toggle("media")}>
            <span>Media and files</span>
            <Icon n={acc.media ? "down" : "right"} s={18} />
          </button>
          {acc.media && (
            <div className="m-acc__body">
              <button type="button" className="m-acc__item" onClick={() => onChangeSubView("media")}>
                <span className="m-acc__ic">
                  <Icon n="image" s={17} />
                </span>
                <span className="m-acc__tx">Media</span>
              </button>
              <button type="button" className="m-acc__item" onClick={() => onChangeSubView("files")}>
                <span className="m-acc__ic">
                  <Icon n="file" s={17} />
                </span>
                <span className="m-acc__tx">Files</span>
              </button>
            </div>
          )}
        </section>

        {/* 4. Privacy & support */}
        <section className="m-acc">
          <button type="button" className="m-acc__head" onClick={() => toggle("privacy")}>
            <span>Privacy &amp; support</span>
            <Icon n={acc.privacy ? "down" : "right"} s={18} />
          </button>
          {acc.privacy && (
            <div className="m-acc__body">
              <button type="button" className="m-acc__item" onClick={() => onOpenModal("mute")}>
                <span className="m-acc__ic">
                  <Icon n={settings.is_muted ? "bellOff" : "bell"} s={17} />
                </span>
                <span className="m-acc__tx">
                  Mute notifications
                  {settings.is_muted && <small>Muted</small>}
                </span>
              </button>
              <button type="button" className="m-acc__item" onClick={() => onChangeSubView("permissions")}>
                <span className="m-acc__ic">
                  <Icon n="shield" s={17} />
                </span>
                <span className="m-acc__tx">
                  Message permissions
                  {!settings.allow_sharing && <small>Sharing off</small>}
                </span>
              </button>
              <button type="button" className="m-acc__item" onClick={() => onOpenModal("disappearing")}>
                <span className="m-acc__ic">
                  <Icon n="clock" s={17} />
                </span>
                <span className="m-acc__tx">
                  Disappearing messages
                  {settings.disappearing_seconds === 86400 && <small>24 hours</small>}
                </span>
              </button>
              <button type="button" className="m-acc__item" onClick={() => onChangeSubView("receipts")}>
                <span className="m-acc__ic">
                  <Icon n={settings.read_receipts ? "eye" : "eyeOff"} s={17} />
                </span>
                <span className="m-acc__tx">
                  Read receipts
                  <small>{settings.read_receipts ? "On" : "Off"}</small>
                </span>
              </button>
              <button type="button" className="m-acc__item" onClick={() => onOpenModal("verify")}>
                <span className="m-acc__ic">
                  <Icon n="lock" s={17} />
                </span>
                <span className="m-acc__tx">Verify end-to-end encryption</span>
              </button>
              <button type="button" className="m-acc__item" onClick={() => onOpenModal("restrict")}>
                <span className="m-acc__ic">
                  <Icon n="eyeOff" s={17} />
                </span>
                <span className="m-acc__tx">
                  {settings.is_restricted ? "Unrestrict" : "Restrict"}
                </span>
              </button>
              <button type="button" className="m-acc__item m-acc__item--danger" onClick={onBlock}>
                <span className="m-acc__ic">
                  <Icon n="block" s={17} />
                </span>
                <span className="m-acc__tx">Block</span>
              </button>
              <button type="button" className="m-acc__item" onClick={() => onOpenModal("report")}>
                <span className="m-acc__ic">
                  <Icon n="warning" s={17} />
                </span>
                <span className="m-acc__tx">
                  Report
                  <small>Give feedback and report the conversation</small>
                </span>
              </button>
            </div>
          )}
        </section>
      </div>
    </aside>
  );
}
