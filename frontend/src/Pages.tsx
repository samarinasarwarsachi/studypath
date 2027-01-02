import { THEMES, applyTheme, getSavedThemeId } from "./themes";
import type { ThemeDefinition } from "./themes";
import React, { useState, useEffect, useLayoutEffect, useRef, useMemo } from "react";
import { createPortal } from "react-dom";
import {
  Link,
  useParams, Navigate,
  useNavigate,
  useLocation,
  useSearchParams,
} from "react-router-dom";
import {
  api,
  logout,
  useLoad,
  validateMultipartFile,
  type MultipartCategory,
} from "./api";
import {
  MultipartUploadStatus,
  useMultipartUpload,
} from "./MultipartUploadControl";
import { GOALS } from "./content";
import Landing from "./Landing";
import Lectures from "./Lectures";
import { CollectionFolders, CollectionButton } from "./PlaylistFolders";
import { Dots } from "./Dots";
import { BookRow, PlaylistCards, SeeAllHead, TwoRows, views } from "./PlaylistRow";
import lampFinal from "./assets/lamp_final.png";
import { Icon } from "./icons";
import { addRecentSearch, getRecentSearches, removeRecentSearch } from "./recentSearches";
import {
  Okay,
  RECENT_READS_EVENT,
  REQ_LABEL,
  Reliability,
  getRecentReads,
  NOTIFICATIONS_READ_EVENT,
  msgOf,
  openMyFile,
  openNoteFile,
  prefetchMyFile,
  prefetchNoteFile,
  ratingLevel,
  useRequestStatus,
  type RecentReadEntry,
} from "./shared";
import { RatingCard } from "./ProfileRating";
import { MyActivity } from "./MyActivity";

const L = (x: any): any[] => (Array.isArray(x) ? x : []);
const TIME_ZONE_OPTIONS: string[] = (() => {
  try {
    const values = (Intl as any).supportedValuesOf?.("timeZone");
    return Array.isArray(values) ? values : ["Asia/Dhaka", "UTC", "America/New_York", "Europe/London"];
  } catch {
    return ["Asia/Dhaka", "UTC", "America/New_York", "Europe/London"];
  }
})();
const ago = (d: string | number | Date) => {
  const m = Math.round((Date.now() - new Date(d).getTime()) / 6e4);
  return m < 60
    ? m + " min ago"
    : m < 1440
      ? Math.round(m / 60) + "h ago"
      : Math.round(m / 1440) + "d ago";
};
const Err = ({ e }: { e?: string }) => (e ? <p className="err">{e}</p> : null);
const Back = () => {
  const n = useNavigate();
  return (
    <button className="ci" onClick={() => n(-1)}>
      ‹
    </button>
  );
};
const Modal = ({
  onClose,
  children,
}: {
  onClose: () => void;
  children: React.ReactNode;
}) => (
  <div className="modal">
    <div className="mbox">
      <button className="ci" onClick={onClose}>
        ‹
      </button>
      {children}
    </div>
  </div>
);

type MenuItem = {
  label: string;
  icon: string;
  onClick: () => void;
  danger?: boolean;
};
const KebabMenu = ({ items }: { items: MenuItem[] }) => {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => {
      if (ref.current && !ref.current.contains(e.target as Node))
        setOpen(false);
    };
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("touchstart", close);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("touchstart", close);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);
  return (
    <div
      ref={ref}
      className="kebab"
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      <button
        type="button"
        className="kebab__trigger"
        aria-label="More options"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        ⋮
      </button>
      {open && (
        <div role="menu" className="kebab__menu">
          {items.map((it) => (
            <button
              key={it.label}
              type="button"
              role="menuitem"
              className={`kebab__item${it.danger ? " is-danger" : ""}`}
              onClick={() => {
                setOpen(false);
                it.onClick();
              }}
            >
              <span>{it.icon}</span>
              {it.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
};
const ConfirmModal = ({
  title,
  message,
  confirmLabel = "Delete",
  busy,
  error,
  onConfirm,
  onClose,
}: {
  title: string;
  message: React.ReactNode;
  confirmLabel?: string;
  busy?: boolean;
  error?: string;
  onConfirm: () => void;
  onClose: () => void;
}) => (
  <Modal onClose={() => !busy && onClose()}>
    <h3>{title}</h3>
    <p style={{ fontSize: 14, color: "var(--ink2)", marginBottom: 12 }}>
      {message}
    </p>
    <Err e={error} />
    <div className="row2" style={{ marginTop: 20 }}>
      <button className="pill alt" onClick={onClose} disabled={busy}>
        Cancel
      </button>
      <button className="pill danger" onClick={onConfirm} disabled={busy}>
        {busy ? <span>Deleting<Dots /></span> : confirmLabel}
      </button>
    </div>
  </Modal>
);

const wordCount = (s: string) => (s.trim() ? s.trim().split(/\s+/).length : 0);
const Search = ({
  v,
  set,
  ph,
  onEnter,
}: {
  v: string;
  set: (value: string) => void;
  ph: string;
  onEnter?: () => void;
}) => (
  <div className="search">
    <input
      value={v}
      placeholder={ph}
      onChange={(e) => set(e.target.value)}
      onKeyDown={(e) => e.key === "Enter" && onEnter && onEnter()}
    />
    <span>🔍</span>
  </div>
);
const Tiles = ({ list, to }: { list: any; to: (item: any) => string }) => (
  <div className="grid">
    {L(list).map((c) => (
      <Link key={c.id || c.title} className="tile" to={to(c)}>
        {c.title}
      </Link>
    ))}
  </div>
);
const Av = ({ n, src, className = "" }: { n?: string; src?: string | null; className?: string }) => {
  const [broken, setBroken] = useState(false);
  useEffect(() => { setBroken(false); }, [src]);
  const label = (n || "?").trim();
  const initials = label.slice(0, 2).replace(/^./, (c) => c.toUpperCase());
  return (
    <div className={`av${className ? " " + className : ""}`}>
      {src && !broken ? (
        <img src={src} alt={label} onError={() => setBroken(true)} />
      ) : (
        initials
      )}
    </div>
  );
};

// Results already loaded: shared between Home Course search and the Courses page.
type CourseResults = { search: string; corrected_from: string | null; ready: boolean; playlists: any[]; at: number };
const courseResults = new Map<string, CourseResults>();
const COURSE_RESULTS_MS = 30 * 60 * 1000;

function formatResponseTime(seconds: number | null | undefined): string | null {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds < 0) return null;
  if (seconds < 60) return "Usually replies in < 1 min";
  const mins = Math.round(seconds / 60);
  if (mins < 60) return `Usually replies in ~${mins} min`;
  const hours = Math.round(seconds / 3600);
  if (hours < 24) return `Usually replies in ~${hours}h`;
  const days = Math.round(seconds / 86400);
  return `Usually replies in ~${days}d`;
}

type HomeOwnerItem = {
  resource_id: number;
  kind: "book" | "paper" | "note";
  owner_id: string;
  username: string;
  full_name?: string | null;
  avatar_url?: string | null;
  bio?: string | null;
  status_text?: string | null;
  tier?: string | null;
  title: string;
  author?: string | null;
  field?: string | null;
  course_code?: string | null;
  publication_name?: string | null;
  year?: number | null;
  has_file?: boolean;
  rated_count?: number | null;
  accuracy_pct?: number | null;
  response_seconds?: number | null;
  reliability_status?: string | null;
};

type HomeOwner = {
  owner_id: string;
  username: string;
  full_name: string | null;
  avatar_url: string | null;
  bio: string | null;
  status_text: string | null;
  tier: string;
  rated: number;
  pct: number | null;
  response_seconds: number | null;
  status: string | null;
  items: HomeOwnerItem[];
};

const RESOURCE_KIND_LABEL: Record<"book" | "paper" | "note", string> = {
  book: "Book",
  paper: "Paper",
  note: "Note",
};

const MEMBER_RING_R = 29;
const MEMBER_RING_C = 2 * Math.PI * MEMBER_RING_R;

function MemberDetailModal({
  owner,
  isContact,
  statusOfItem,
  busyReqKey,
  onSendRequest,
  onClose,
}: {
  owner: HomeOwner;
  isContact: boolean;
  statusOfItem: (item: HomeOwnerItem) => string | undefined;
  busyReqKey: string | null;
  onSendRequest: (item: HomeOwnerItem) => Promise<void>;
  onClose: () => void;
}) {
  const [liveProfile, setLiveProfile] = useState<any>(null);
  const [selectedIdx, setSelectedIdx] = useState(() => {
    const firstOpen = owner.items.findIndex((it) => !statusOfItem(it));
    return firstOpen >= 0 ? firstOpen : 0;
  });
  const [localMsg, setLocalMsg] = useState("");
  const [localErr, setLocalErr] = useState("");

  useEffect(() => {
    let active = true;
    setLiveProfile(null);
    api(`/users/${encodeURIComponent(owner.username)}/profile`)
      .then((p) => { if (active) setLiveProfile(p); })
      .catch(() => { /* fallback cleanly to search payload */ });
    return () => { active = false; };
  }, [owner.username]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    document.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      document.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  const displayName = liveProfile?.full_name || owner.full_name || owner.username;
  const avatarUrl = liveProfile?.avatar_url || owner.avatar_url || null;
  const bio = liveProfile?.bio ?? owner.bio ?? null;
  const memberStatus = liveProfile?.status ?? owner.status_text ?? null;
  const sharing = liveProfile?.sharing ?? true;
  const rated = Number(liveProfile?.rating?.rated ?? owner.rated ?? 0);
  const pct: number | null = liveProfile?.rating?.pct ?? owner.pct ?? null;
  const reliabilityLabel = liveProfile?.rating?.status || owner.status || null;
  const responseSeconds: number | null = liveProfile?.rating?.response_seconds ?? owner.response_seconds ?? null;

  const { key: relKey, label: relFallback } = ratingLevel(pct, rated);
  const hasPct = pct !== null && rated > 0;
  const ringVal = hasPct ? Math.max(0, Math.min(100, pct)) : 0;
  const ringOffset = MEMBER_RING_C * (1 - ringVal / 100);
  const replyText = formatResponseTime(responseSeconds);

  const selectedItem = owner.items[selectedIdx] ?? owner.items[0];
  const selectedStatus = selectedItem ? statusOfItem(selectedItem) : undefined;
  const selectedKey = selectedItem ? `h${selectedItem.kind}${selectedItem.resource_id}${selectedItem.owner_id}` : "";
  const sending = Boolean(selectedKey && busyReqKey === selectedKey);

  const handleSend = async () => {
    if (!selectedItem || selectedStatus || sending) return;
    setLocalErr("");
    setLocalMsg("");
    try {
      await onSendRequest(selectedItem);
      setLocalMsg(
        selectedItem.kind === "note"
          ? `Note request sent to ${displayName}. Check Messages to continue.`
          : `Request sent to ${displayName}. Track it under Messages > Requests.`,
      );
    } catch (err) {
      setLocalErr(msgOf(err));
    }
  };

  return createPortal(
    <div
      className="modal home-member-modal-overlay"
      role="dialog"
      aria-modal="true"
      aria-label={`${displayName} details`}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="mbox home-member-modal">
        <button
          type="button"
          className="home-member-modal__close"
          aria-label="Close"
          onClick={onClose}
        >
          <Icon n="x" s={18} />
        </button>

        <div className="home-member-modal__head">
          <Av n={displayName} src={avatarUrl} className="home-member-modal__av" />
          <div className="home-member-modal__identity">
            <h3>{displayName}</h3>
            <span className="home-member-modal__handle">@{owner.username}</span>
            <div className="home-member-modal__chips">
              {memberStatus && (
                <span className="home-member-modal__status-chip">{memberStatus}</span>
              )}
              {sharing && (
                <span className="home-member-modal__sharing-chip">Sharing enabled</span>
              )}
            </div>
          </div>
        </div>

        {bio && <p className="home-member-modal__bio">{bio}</p>}

        <div className={`home-member-modal__reliability is-${relKey === "none" ? "new" : relKey}`}>
          <div className="home-member-modal__ring" role="img" aria-label={hasPct ? `${ringVal}% reliable` : "Not rated yet"}>
            <svg viewBox="0 0 68 68" aria-hidden="true">
              <circle className="home-member-modal__ring-track" cx="34" cy="34" r={MEMBER_RING_R} />
              {hasPct && (
                <circle
                  className="home-member-modal__ring-prog"
                  cx="34"
                  cy="34"
                  r={MEMBER_RING_R}
                  strokeDasharray={MEMBER_RING_C}
                  strokeDashoffset={ringOffset}
                />
              )}
            </svg>
            <span className="home-member-modal__ring-val">{hasPct ? `${ringVal}%` : "—"}</span>
          </div>
          <div className="home-member-modal__rel-info">
            <b>{reliabilityLabel || relFallback}</b>
            <small>
              {rated === 0 ? "No rated requests yet" : `${rated} rated request${rated === 1 ? "" : "s"}`}
              {replyText ? ` · ${replyText}` : ""}
            </small>
          </div>
        </div>

        {owner.items.length > 0 && (
          <div className="home-member-modal__items">
            <div className="home-member-modal__items-head">
              <span>Matching resources ({owner.items.length})</span>
              {owner.items.length > 1 && <small>Select one to request</small>}
            </div>
            <div className="home-member-modal__items-list">
              {owner.items.map((it, idx) => {
                const st = statusOfItem(it);
                const meta = [
                  it.author,
                  it.field || it.course_code,
                  it.publication_name,
                  it.year,
                ]
                  .filter(Boolean)
                  .join(" · ");
                const active = idx === selectedIdx;
                return (
                  <button
                    key={`${it.kind}-${it.resource_id}-${idx}`}
                    type="button"
                    className={`home-member-modal__item${active ? " is-selected" : ""}${st ? " is-requested" : ""}`}
                    onClick={() => {
                      setSelectedIdx(idx);
                      setLocalErr("");
                      setLocalMsg("");
                    }}
                  >
                    <span className={`home-kind-tag is-${it.kind}`}>
                      {RESOURCE_KIND_LABEL[it.kind]}
                    </span>
                    <span className="home-member-modal__item-body">
                      <b>{it.title}</b>
                      {meta && <small>{meta}</small>}
                    </span>
                    <span className="home-member-modal__item-right">
                      {st ? (
                        <span className="home-item-pill is-done">{REQ_LABEL[st] || "Requested ✓"}</span>
                      ) : it.has_file ? (
                        <span className="home-item-pill">File ready</span>
                      ) : null}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <Okay text={localMsg} />
        <Err e={localErr} />

        <div className="home-member-modal__foot">
          <div className="home-member-modal__links">
            <Link
              className="home-member-modal__link"
              to={`/users/${encodeURIComponent(owner.username)}`}
              onClick={onClose}
            >
              View profile
            </Link>
            {isContact && (
              <Link
                className="home-member-modal__link"
                to={`/messages/${owner.owner_id}`}
                state={{ name: owner.username }}
                onClick={onClose}
              >
                Open chat
              </Link>
            )}
          </div>
          <button
            type="button"
            className="pill home-member-modal__send"
            disabled={!selectedItem || !!selectedStatus || sending}
            onClick={() => { void handleSend(); }}
          >
            {sending
              ? "Sending…"
              : selectedStatus
                ? REQ_LABEL[selectedStatus] || "Requested ✓"
                : "Send Request"}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
// Goals strip (logged-in Home). Data comes from content
const Goals = () => (
  <div className="goals">
    {GOALS.map((g: any) => (
      <div key={g.id} className="goal">
        <span>{g.icon}</span>
        <b>{g.label}</b>
      </div>
    ))}
  </div>
);

// Your own picture: save it as src/assets/lamp.png (or .webp / .jpg / .svg) and it replaces
// the drawing below automatically. Delete the file to go back to the drawing.
const lampSrc = lampFinal;
const Lamp = () =>
  lampSrc ? (
    <img className="lamp-img" src={lampSrc} alt="" />
  ) : (
    <svg width="120" height="120" viewBox="0 0 120 120">
      <path d="M70 6c-22 0-36 14-36 30h72c0-16-14-30-36-30z" fill="#1d2a22" />
      <ellipse cx="70" cy="36" rx="30" ry="6" fill="#f2b64c" />
      <path
        d="M104 34V16c0-8-6-12-16-12"
        stroke="#1d2a22"
        strokeWidth="5"
        fill="none"
      />
      <path d="M104 34v70" stroke="#1d2a22" strokeWidth="5" />
      <rect x="88" y="104" width="30" height="6" rx="3" fill="#1d2a22" />
      <circle cx="52" cy="66" r="9" fill="#111" />
      <path d="M42 100c0-18 6-26 12-26s12 8 12 26z" fill="#111" />
      <rect x="30" y="82" width="16" height="10" rx="2" fill="#e8b84a" />
    </svg>
  );

const paperStyle = (p: string, c: string) => ({
  backgroundColor:
    c === "peach" ? "#fdd8a8" : c === "blue" ? "#8fd3f6" : "#fff",
  backgroundImage:
    p === "plain"
      ? "none"
      : p === "grid"
        ? "linear-gradient(#bfe0e0 1px,transparent 1px),linear-gradient(90deg,#bfe0e0 1px,transparent 1px)"
        : "linear-gradient(#e6b8c0 1px,transparent 1px),linear-gradient(90deg,#e6b8c0 1px,transparent 1px)",
  backgroundSize: p === "grid" ? "24px 24px" : "6px 6px",
});
const COV = [
  "linear-gradient(#0e3b5c,#1b6a8f)",
  "linear-gradient(#ff6b4a,#4b3f8f)",
  "linear-gradient(#2e5a2e,#9c3b1b)",
  "linear-gradient(#e8d8a8,#5a9a6a)",
  "linear-gradient(#222,#a33)",
  "#7a5c8f",
];

/* ---------- Landing / auth ---------- */
// The page lives in Landing.tsx, the sign in/up popup in AuthModal.tsx.
export const Auth = (
  props: Omit<React.ComponentProps<typeof Landing>, "lamp">,
) => <Landing {...props} lamp={<Lamp />} />;

/* ---------- Home ---------- */
function homeLocalTodayIso() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function homeTodoTime(hhmm: string | null) {
  if (!hhmm) return "";
  const [hStr, mStr] = hhmm.split(":");
  const h = Number(hStr);
  const m = Number(mStr);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return hhmm;
  const suffix = h >= 12 ? "PM" : "AM";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${String(m).padStart(2, "0")} ${suffix}`;
}

function homeNoteDate(iso: string | null, todayIso: string) {
  if (!iso) return "";
  const dt = new Date(iso);
  if (isNaN(dt.getTime())) return "";
  const noteDay = new Date(dt.getFullYear(), dt.getMonth(), dt.getDate());
  const [ty, tm, td] = todayIso.split("-").map(Number);
  const todayDay = new Date(ty, tm - 1, td);
  const diffDays = Math.round((todayDay.getTime() - noteDay.getTime()) / 86400000);
  if (diffDays === 0) return "Today";
  if (diffDays === 1) return "Yesterday";
  if (diffDays > 1 && diffDays < 7) {
    return dt.toLocaleDateString(undefined, { weekday: "long" });
  }
  return dt.toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

export function Home({ me }: { me: any }) {
  const n = useNavigate();
  const [sp, setSp] = useSearchParams();
  const initialMode = sp.get("mode") === "course" ? "course" : "resources";
  const initialCourseQ = initialMode === "course" ? (sp.get("q") || "") : "";
  const initialCourseExact = initialMode === "course" && sp.get("exact") === "1";

  const [searchMode, setSearchMode] = useState<"resources" | "course">(initialMode);
  const [q, setQ] = useState(initialCourseQ);
  const [kindF, setKindF] = useState<"all" | "book" | "paper" | "note">("all");
  const [holders, setHolders] = useState<HomeOwnerItem[]>([]);
  const [searching, setSearching] = useState(false);
  const [busyReqKey, setBusyReqKey] = useState<string | null>(null);
  const [searchMsg, setSearchMsg] = useState("");
  const [searchErr, setSearchErr] = useState("");
  const [selectedOwnerId, setSelectedOwnerId] = useState<string | null>(null);
  const [noteReqLocal, setNoteReqLocal] = useState<Record<string, string>>({});

  // Course search state (mirrors Courses page: autocomplete, recents, cache, URL state)
  const [suggestOpen, setSuggestOpen] = useState(false);
  const [activeIdx, setActiveIdx] = useState(-1);
  const [recentCourseSearches, setRecentCourseSearches] = useState<string[]>(getRecentSearches);
  const [courseTerm, setCourseTerm] = useState("");
  const [courseBusy, setCourseBusy] = useState(false);
  const [coursePlaylists, setCoursePlaylists] = useState<any[]>([]);
  const [courseCorrectedFrom, setCourseCorrectedFrom] = useState("");
  const [courseReady, setCourseReady] = useState(true);
  const [courseErr, setCourseErr] = useState("");
  const courseSeqRef = useRef(0);
  const courseSearchedUrlRef = useRef("");
  const courseSearchWrapRef = useRef<HTMLDivElement | null>(null);

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const searchReqId = useRef(0);
  const searchTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [busyTodoId, setBusyTodoId] = useState<number | null>(null);
  const [recentReads, setRecentReads] = useState<RecentReadEntry[]>(() => getRecentReads());

  const [continueRaw] = useLoad("/continue-learning");
  const [allCoursesRaw] = useLoad("/courses?all=1");
  const [minePlaylistsRaw] = useLoad("/my-playlists");
  const [popularPlaylistsRaw] = useLoad("/popular-playlists");
  const [booksRaw] = useLoad("/items?kind=book");
  const [papersRaw] = useLoad("/items?kind=paper");
  const [todosRaw, rlTodos] = useLoad("/todos");
  const [notesRaw] = useLoad("/notes");
  const [inbox] = useLoad("/inbox");
  const [conns] = useLoad("/connections");
  const reqs = useRequestStatus();

  const displayName = me?.full_name || me?.username || "Student";
  const streak = Number(me?.streak || 0);
  const continueList = L(continueRaw);
  const latestWatch = continueList[0] ?? null;
  const allTodos = L(todosRaw);

  useEffect(() => {
    const sync = () => setRecentReads(getRecentReads());
    sync();
    window.addEventListener(RECENT_READS_EVENT, sync);
    window.addEventListener("storage", sync);
    return () => {
      window.removeEventListener(RECENT_READS_EVENT, sync);
      window.removeEventListener("storage", sync);
    };
  }, []);

  const continueReadingItems = useMemo(() => {
    const byId = new Map<number, any>();
    [...L(booksRaw), ...L(papersRaw)].forEach((item: any) => {
      if (item?.has_file) byId.set(Number(item.id), item);
    });
    const out: any[] = [];
    for (const r of recentReads) {
      const hit = byId.get(r.id);
      if (hit) out.push(hit);
      if (out.length >= 4) break;
    }
    return out;
  }, [booksRaw, papersRaw, recentReads]);

  const contactSet = useMemo(() => {
    const s = new Set<string>();
    L(inbox).forEach((c: any) => s.add(c.partner_id));
    L(conns).forEach((c: any) => s.add(c.id));
    return s;
  }, [inbox, conns]);

  const term = q.trim();

  const searchItems = async (
    searchTerm: string,
    filterKind: "all" | "book" | "paper" | "note",
  ): Promise<HomeOwnerItem[]> => {
    const look = (kind: "book" | "paper" | "note"): Promise<HomeOwnerItem[]> =>
      api(
        "/items/search?" +
          new URLSearchParams({ kind, q: searchTerm }).toString(),
      ).then((r) => L(r).map((x: any) => ({ ...x, kind })));

    const targets: ("book" | "paper" | "note")[] =
      filterKind === "all" ? ["book", "paper", "note"] : [filterKind];

    const settled = await Promise.allSettled(targets.map(look));
    const found: HomeOwnerItem[] = [];
    const failures: string[] = [];
    for (const s of settled) {
      if (s.status === "fulfilled") found.push(...s.value);
      else failures.push(msgOf(s.reason));
    }
    if (failures.length === settled.length) {
      throw new Error(failures[0] || "Could not search right now.");
    }
    return found;
  };

  // Google-style course suggestions matching the Courses page search bar
  const courseSuggestions = useMemo(() => {
    const needle = q.trim().toLowerCase();
    if (!needle) return [] as string[];
    const seen = new Set<string>();
    const pool: string[] = [];
    const pushTitle = (raw: unknown) => {
      const clean = String(raw || "").trim();
      if (!clean) return;
      const key = clean.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      pool.push(clean);
    };
    L(allCoursesRaw).forEach((c: any) => pushTitle(c.title));
    L(continueRaw).forEach((p: any) => pushTitle(p.title));
    L(minePlaylistsRaw).forEach((p: any) => {
      pushTitle(p.course_title);
      pushTitle(p.title);
    });
    L(popularPlaylistsRaw).slice(0, 8).forEach((p: any) => pushTitle(p.title));
    return pool
      .filter((t) => t.toLowerCase().includes(needle))
      .sort((a, b) => {
        const aStarts = a.toLowerCase().startsWith(needle) ? 0 : 1;
        const bStarts = b.toLowerCase().startsWith(needle) ? 0 : 1;
        if (aStarts !== bStarts) return aStarts - bStarts;
        return a.length - b.length;
      })
      .slice(0, 7);
  }, [q, allCoursesRaw, continueRaw, minePlaylistsRaw, popularPlaylistsRaw]);

  const courseOptions = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const past = recentCourseSearches
      .filter((t) => t.toLowerCase().includes(needle))
      .slice(0, needle ? 5 : 8);
    const seen = new Set(past.map((t) => t.toLowerCase()));
    return [
      ...past.map((text) => ({ text, past: true })),
      ...courseSuggestions
        .filter((t) => !seen.has(t.toLowerCase()))
        .map((text) => ({ text, past: false })),
    ].slice(0, 8);
  }, [q, recentCourseSearches, courseSuggestions]);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (courseSearchWrapRef.current && !courseSearchWrapRef.current.contains(e.target as Node)) {
        setSuggestOpen(false);
        setActiveIdx(-1);
      }
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, []);

  const runCourseSearch = async (raw: string, exact = false) => {
    const clean = raw.trim();
    if (!clean) return;
    const seq = ++courseSeqRef.current;
    const key = `${clean.toLowerCase()}|${exact}`;
    courseSearchedUrlRef.current = key;
    if (
      sp.get("mode") !== "course" ||
      sp.get("q") !== clean ||
      (sp.get("exact") === "1") !== exact
    ) {
      setSp(
        exact ? { mode: "course", q: clean, exact: "1" } : { mode: "course", q: clean },
        { replace: true },
      );
    }
    setSuggestOpen(false);
    setActiveIdx(-1);
    setCourseErr("");
    const show = (r: CourseResults) => {
      setCourseTerm(r.search);
      setCourseCorrectedFrom(r.corrected_from || "");
      setCourseReady(r.ready);
      setCoursePlaylists(L(r.playlists));
      addRecentSearch(r.search);
      setRecentCourseSearches(getRecentSearches());
    };
    const loaded = courseResults.get(key);
    if (loaded && Date.now() - loaded.at < COURSE_RESULTS_MS) {
      setCourseBusy(false);
      show(loaded);
      return;
    }
    setCourseTerm(clean);
    setCourseBusy(true);
    setCoursePlaylists([]);
    setCourseCorrectedFrom("");
    setCourseReady(true);
    try {
      const r = await api<CourseResults>("/courses/search", {
        method: "POST",
        body: { q: clean, exact },
      });
      if (r.ready) {
        const cached = { ...r, at: Date.now() };
        courseResults.set(key, cached);
        courseResults.set(`${r.search.trim().toLowerCase()}|${exact}`, cached);
      }
      if (seq !== courseSeqRef.current) return;
      show(r);
    } catch (err) {
      if (seq === courseSeqRef.current) setCourseErr(msgOf(err));
    } finally {
      if (seq === courseSeqRef.current) setCourseBusy(false);
    }
  };

  useLayoutEffect(() => {
    const termFromUrl = initialCourseQ.trim();
    if (initialMode === "course" && termFromUrl && courseSearchedUrlRef.current !== `${termFromUrl.toLowerCase()}|${initialCourseExact}`) {
      setSearchMode("course");
      setQ(initialCourseQ);
      void runCourseSearch(initialCourseQ, initialCourseExact);
    }
  }, [initialMode, initialCourseQ, initialCourseExact]);

  const switchMode = (mode: "resources" | "course") => {
    if (mode === searchMode) return;
    if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
    setSearchMode(mode);
    setSuggestOpen(false);
    setActiveIdx(-1);
    setSearchErr("");
    setSearchMsg("");
    setCourseErr("");
    setSelectedOwnerId(null);
    if (mode === "course") {
      setRecentCourseSearches(getRecentSearches());
      if (term.length >= 2 && courseTerm.toLowerCase() !== term.toLowerCase()) {
        void runCourseSearch(term);
      } else if (term && courseTerm) {
        setSp({ mode: "course", q: courseTerm }, { replace: true });
      } else {
        setSp({ mode: "course" }, { replace: true });
      }
    } else {
      courseSearchedUrlRef.current = "";
      if (sp.has("mode") || sp.has("q") || sp.has("exact")) {
        setSp({}, { replace: true });
      }
    }
    searchInputRef.current?.focus();
  };

  useEffect(() => {
    if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
    if (searchMode !== "resources" || term.length < 2) {
      searchReqId.current++;
      if (searchMode === "resources") setHolders([]);
      setSearching(false);
      return;
    }

    const reqId = ++searchReqId.current;
    setSearching(true);
    setSearchErr("");
    searchTimerRef.current = setTimeout(async () => {
      try {
        const found = await searchItems(term, kindF);
        if (reqId === searchReqId.current) setHolders(found);
      } catch (err) {
        if (reqId === searchReqId.current) {
          setHolders([]);
          setSearchErr(msgOf(err));
        }
      } finally {
        if (reqId === searchReqId.current) setSearching(false);
      }
    }, 300);

    return () => {
      if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
    };
  }, [term, kindF, searchMode]);

  const onSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
    setSearchMsg("");

    if (searchMode === "course") {
      if (!term) {
        setCourseErr("Type a course or subject to search.");
        searchInputRef.current?.focus();
        return;
      }
      await runCourseSearch(term);
      return;
    }

    if (term.length < 2) {
      setHolders([]);
      setSearchErr(
        term.length === 0
          ? "Type a book, paper, note, or topic to search."
          : "Type at least 2 characters to search.",
      );
      searchInputRef.current?.focus();
      return;
    }
    const reqId = ++searchReqId.current;
    setSearching(true);
    setSearchErr("");
    try {
      const found = await searchItems(term, kindF);
      if (reqId === searchReqId.current) setHolders(found);
    } catch (err) {
      if (reqId === searchReqId.current) {
        setHolders([]);
        setSearchErr(msgOf(err));
      }
    } finally {
      if (reqId === searchReqId.current) setSearching(false);
    }
  };

  const owners = useMemo<HomeOwner[]>(() => {
    const m = new Map<string, HomeOwner>();

    holders.forEach((h) => {
      const existing = m.get(h.owner_id);
      const entry: HomeOwner = existing ?? {
        owner_id: h.owner_id,
        username: h.username,
        full_name: h.full_name ?? null,
        avatar_url: h.avatar_url ?? null,
        bio: h.bio ?? null,
        status_text: h.status_text ?? null,
        tier: h.tier || "Bronze",
        rated: h.rated_count ?? 0,
        pct: h.accuracy_pct ?? null,
        response_seconds: h.response_seconds ?? null,
        status: h.reliability_status ?? null,
        items: [],
      };
      if (!entry.avatar_url && h.avatar_url) entry.avatar_url = h.avatar_url;
      if (!entry.full_name && h.full_name) entry.full_name = h.full_name;
      if (!entry.bio && h.bio) entry.bio = h.bio;
      if (!entry.status_text && h.status_text) entry.status_text = h.status_text;
      if (entry.response_seconds == null && h.response_seconds != null) {
        entry.response_seconds = h.response_seconds;
      }
      entry.items.push(h);
      m.set(h.owner_id, entry);
    });
    return [...m.values()];
  }, [holders]);

  const selectedOwner = useMemo(
    () => (selectedOwnerId ? owners.find((o) => o.owner_id === selectedOwnerId) ?? null : null),
    [owners, selectedOwnerId],
  );

  const statusOfItem = (h: HomeOwnerItem): string | undefined => {
    if (h.kind === "note") {
      return noteReqLocal[`${h.resource_id}:${h.owner_id}`];
    }
    return reqs.statusOf(h.resource_id, h.owner_id);
  };

  const requestItem = async (h: HomeOwnerItem) => {
    const key = `h${h.kind}${h.resource_id}${h.owner_id}`;
    if (busyReqKey === key) return;
    setBusyReqKey(key);
    setSearchErr("");
    setSearchMsg("");
    try {
      const targetName = h.full_name || h.username;
      if (h.kind === "note") {
        const body = `Hi ${targetName}, could you please share your note "${h.title}"?`;
        await api("/messages/" + h.owner_id, {
          method: "POST",
          body: { body },
        });
        setNoteReqLocal((prev) => ({
          ...prev,
          [`${h.resource_id}:${h.owner_id}`]: "pending",
        }));
        setSearchMsg(`Note request sent to ${targetName}. Check Messages to continue.`);
      } else {
        await api("/requests", {
          method: "POST",
          body: { resource_id: h.resource_id, owner_id: h.owner_id },
        });
        reqs.mark(h.resource_id, h.owner_id);
        setSearchMsg(
          `File request sent to ${targetName}. Track it under Messages > Requests.`,
        );
      }
    } finally {
      setBusyReqKey(null);
    }
  };

  const todayIso = useMemo(
    () => allTodos.find((t: any) => t.user_today)?.user_today || homeLocalTodayIso(),
    [allTodos],
  );

  const todayTodos = useMemo(() => {
    const isOverdue = (t: any) => {
      if (t.done || !t.due_date) return false;
      if (t.due_at) return new Date(t.due_at).getTime() < Date.now();
      return t.due_date < todayIso;
    };
    const isToday = (t: any) =>
      t.due_date === todayIso || (Boolean(t.daily_reset) && !t.due_date);

    return allTodos
      .filter((t: any) => isOverdue(t) || isToday(t))
      .sort((a: any, b: any) => {
        if (Boolean(a.done) !== Boolean(b.done)) return a.done ? 1 : -1;
        if (a.due_date && b.due_date && a.due_date !== b.due_date) {
          return String(a.due_date).localeCompare(String(b.due_date));
        }
        if (a.due_time && !b.due_time) return -1;
        if (!a.due_time && b.due_time) return 1;
        if (a.due_time && b.due_time && a.due_time !== b.due_time) {
          return String(a.due_time).localeCompare(String(b.due_time));
        }
        return Number(b.id) - Number(a.id);
      })
      .slice(0, 4);
  }, [allTodos, todayIso]);

  const recentNotes = useMemo(() => {
    return [...L(notesRaw)]
      .sort(
        (a: any, b: any) =>
          new Date(b.updated_at || b.created_at || 0).getTime() -
          new Date(a.updated_at || a.created_at || 0).getTime(),
      )
      .slice(0, 4);
  }, [notesRaw]);

  const toggleTodo = async (t: any) => {
    if (t.done || busyTodoId === t.id) return;
    setBusyTodoId(t.id);
    try {
      await api("/todos/" + t.id, {
        method: "PATCH",
        body: { done: true },
      });
      rlTodos();
    } catch {
      /* ignore silent inline toggle errors */
    } finally {
      setBusyTodoId(null);
    }
  };

  const openNoteFromHome = (note: any) => {
    if (note.has_file) {
      void openNoteFile(note.id).catch(() => n("/notes"));
      return;
    }
    n("/notes/edit/" + note.id, { state: { from: "/" } });
  };

  const clearSearch = () => {
    if (searchTimerRef.current) clearTimeout(searchTimerRef.current);
    searchReqId.current++;
    courseSeqRef.current++;
    courseSearchedUrlRef.current = "";
    setQ("");
    setHolders([]);
    setSearching(false);
    setSearchMsg("");
    setSearchErr("");
    setCourseTerm("");
    setCoursePlaylists([]);
    setCourseCorrectedFrom("");
    setCourseBusy(false);
    setCourseErr("");
    setSuggestOpen(false);
    setActiveIdx(-1);
    setSelectedOwnerId(null);
    if (searchMode === "course") {
      setSp({ mode: "course" }, { replace: true });
    }
    searchInputRef.current?.focus();
  };

  return (
    <div className="home-page">
      {/* Banner (unchanged features & theme palette) */}
      <section className="home-hero">
        <div className="home-hero__body">
          <h1>Welcome {displayName}</h1>
          <p>
            {me?.bio ||
              "Pick up where you left off — explore courses, organize notes, and keep your study flow steady."}
          </p>
          <div className="home-hero__meta">
            <span className="home-streak">
              🔥{" "}
              {streak > 0 ? `${streak}-day streak` : "Start your streak today"}
            </span>
            <Link className="pill alt sm" to="/profile">
              Visit My Profile
            </Link>
          </div>
        </div>
        <div className="home-hero__art" aria-hidden="true">
          <span className="home-hero__cone" />
          <Lamp />
        </div>
      </section>

      {/* Search bar with Resources / Course toggle */}
      <div className="home-search-bar">
        <div className="home-mode-toggle" role="tablist" aria-label="Search mode">
          <button
            type="button"
            role="tab"
            aria-selected={searchMode === "resources"}
            className={searchMode === "resources" ? "on" : ""}
            onClick={() => switchMode("resources")}
          >
            Resources
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={searchMode === "course"}
            className={searchMode === "course" ? "on" : ""}
            onClick={() => switchMode("course")}
          >
            Course
          </button>
        </div>

        <div className="home-search-pill-wrap" ref={courseSearchWrapRef}>
          <form
            className="home-search-pill"
            onSubmit={(e) => {
              void onSearch(e);
            }}
          >
            <Icon n="search" s={18} />
            <input
              ref={searchInputRef}
              value={q}
              placeholder={
                searchMode === "course"
                  ? "Type any subject, for example compiler design"
                  : "Find members by book, paper, note or topic"
              }
              aria-label={
                searchMode === "course"
                  ? "Search courses and subjects"
                  : "Find members by the books, research papers and notes they have"
              }
              aria-expanded={searchMode === "course" ? suggestOpen && courseOptions.length > 0 : undefined}
              aria-autocomplete={searchMode === "course" ? "list" : undefined}
              onFocus={() => {
                if (searchMode === "course") {
                  setRecentCourseSearches(getRecentSearches());
                  setSuggestOpen(true);
                }
              }}
              onChange={(e) => {
                const val = e.target.value;
                setQ(val);
                setSearchErr("");
                setCourseErr("");
                if (searchMode === "course") {
                  setActiveIdx(-1);
                  setSuggestOpen(true);
                }
                if (!val.trim()) {
                  setSearchMsg("");
                  if (searchMode === "course") {
                    courseSeqRef.current++;
                    courseSearchedUrlRef.current = "";
                    setCourseTerm("");
                    setCoursePlaylists([]);
                    setCourseCorrectedFrom("");
                    setCourseBusy(false);
                    setSp({ mode: "course" }, { replace: true });
                  }
                }
              }}
              onKeyDown={(e) => {
                if (searchMode !== "course" || !suggestOpen || courseOptions.length === 0) return;
                if (e.key === "ArrowDown") {
                  e.preventDefault();
                  setActiveIdx((i) => (i + 1) % courseOptions.length);
                } else if (e.key === "ArrowUp") {
                  e.preventDefault();
                  setActiveIdx((i) => (i <= 0 ? courseOptions.length - 1 : i - 1));
                } else if (e.key === "Escape") {
                  setSuggestOpen(false);
                  setActiveIdx(-1);
                } else if (e.key === "Enter" && activeIdx >= 0) {
                  e.preventDefault();
                  const chosen = courseOptions[activeIdx].text;
                  setQ(chosen);
                  void runCourseSearch(chosen);
                }
              }}
            />
            {q && (
              <button
                type="button"
                className="home-search-pill__clear"
                aria-label="Clear search"
                onClick={clearSearch}
              >
                <Icon n="x" s={16} />
              </button>
            )}
            <button
              type="submit"
              className="home-search-pill__submit"
            >
              {(searchMode === "course" ? courseBusy : searching) ? "Searching…" : "Search"}
            </button>
          </form>

          {searchMode === "course" && suggestOpen && courseOptions.length > 0 && (
            <div className="courses-suggest" role="listbox" aria-label="Course suggestions">
              {courseOptions.map(({ text, past }, idx) => (
                <div key={text} className="courses-suggest__row" onMouseDown={(e) => e.preventDefault()}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={idx === activeIdx}
                    className={`courses-suggest__item${idx === activeIdx ? " is-active" : ""}`}
                    onClick={() => {
                      setQ(text);
                      void runCourseSearch(text);
                    }}
                  >
                    <Icon n={past ? "clock" : "search"} s={15} />
                    <span>{text}</span>
                  </button>
                  {past && (
                    <button
                      type="button"
                      className="search-clear"
                      aria-label={`Remove ${text} from your recent searches`}
                      onClick={() => {
                        removeRecentSearch(text);
                        setRecentCourseSearches(getRecentSearches());
                        setActiveIdx(-1);
                      }}
                    >
                      ×
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Always-visible Search Results Box */}
      <section className="home-search-results" aria-label="Search results">
        {searchMode === "course" ? (
          <div className="courses-search-res home-course-results">
            <Err e={courseErr} />
            {!courseTerm && !courseBusy ? (
              <p className="home-search-empty">
                Your course results will appear here. Search for any course or subject above.
              </p>
            ) : (
              <>
                <div className="home-search-course-head">
                  <div className="home-search-label">
                    {courseBusy
                      ? <span>Finding playlists for “{courseTerm}”<Dots /></span>
                      : `${courseCorrectedFrom ? "Showing results for" : "Search results for"} “${courseTerm}”`}
                  </div>
                  {!courseBusy && coursePlaylists.length > 0 && (
                    <span className="courses-search-count">
                      {coursePlaylists.length} playlist{coursePlaylists.length === 1 ? "" : "s"}
                    </span>
                  )}
                </div>
                {courseCorrectedFrom && !courseBusy && (
                  <p className="home-search-correction">
                    Search instead for{" "}
                    <button
                      type="button"
                      className="pill alt sm"
                      onClick={() => void runCourseSearch(courseCorrectedFrom, true)}
                    >
                      {courseCorrectedFrom}
                    </button>
                  </p>
                )}
                {!courseBusy && coursePlaylists.length > 0 ? (
                  <PlaylistCards list={coursePlaylists} />
                ) : !courseBusy && !courseErr ? (
                  <p className="home-search-empty">
                    {courseReady
                      ? `No playlists found for “${courseTerm}”.`
                      : `No saved playlists for “${courseTerm}” yet. Please try again later.`}
                  </p>
                ) : null}
              </>
            )}
          </div>
        ) : (
          <>
            <div className="home-kinds" role="group" aria-label="Filter resources">
              {(
                [
                  ["all", "All"],
                  ["book", "Books"],
                  ["paper", "Papers"],
                  ["note", "Notes"],
                ] as const
              ).map(([k, label]) => (
                <button
                  key={k}
                  type="button"
                  aria-pressed={kindF === k}
                  className={kindF === k ? "on" : ""}
                  onClick={() => setKindF(k)}
                >
                  {label}
                </button>
              ))}
            </div>

            <Okay text={searchMsg} />
            <Err e={searchErr} />

            {!term ? (
              <p className="home-search-empty">
                Your search results will appear here. Search for a book, research paper, note, or topic above.
              </p>
            ) : term.length < 2 ? (
              <div className="home-search-label">Keep typing…</div>
            ) : (
              <>
                <div className="home-search-label">
                  {searching
                    ? <span>Searching {kindF === "all" ? "books, papers and notes" : kindF === "book" ? "books" : kindF === "paper" ? "papers" : "notes"}<Dots /></span>
                    : `Members matching “${term}”`}
                </div>
                {!searching && owners.length === 0 ? (
                  <p className="home-search-empty">
                    No member with an open profile has a matching{" "}
                    {kindF === "book"
                      ? "book"
                      : kindF === "paper"
                        ? "research paper"
                        : kindF === "note"
                          ? "note"
                          : "book, research paper or note"}
                    . Try another title, author, topic or keyword.
                  </p>
                ) : (
                  <div className="home-member-grid">
                    {owners.map((o) => {
                      const ownerName = o.full_name || o.username;
                      return (
                        <div className="home-member-card" key={o.owner_id}>
                          <Av n={ownerName} src={o.avatar_url} />
                          <span className="home-member-card__name" title={ownerName}>
                            {ownerName}
                          </span>
                          <button
                            type="button"
                            className="pill alt sm home-member-card__btn"
                            onClick={() => setSelectedOwnerId(o.owner_id)}
                          >
                            Details
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}
              </>
            )}
          </>
        )}
      </section>

      {selectedOwner && (
        <MemberDetailModal
          owner={selectedOwner}
          isContact={contactSet.has(selectedOwner.owner_id)}
          statusOfItem={statusOfItem}
          busyReqKey={busyReqKey}
          onSendRequest={requestItem}
          onClose={() => setSelectedOwnerId(null)}
        />
      )}

      {/* 4-card compact dashboard row */}
      <section className="home-cards" aria-label="Study overview">
        {/* Card 1: Continue watching */}
        <div className="home-card">
          <div className="home-card__head">
            <h2>Continue watching</h2>
            <Link className="home-card__link" to="/courses">
              Courses
            </Link>
          </div>
          {latestWatch ? (
            <Link
              className="home-watch"
              to={`/courses/${latestWatch.course_id}?playlist=${latestWatch.id}`}
            >
              <div className="home-watch__thumb">
                {latestWatch.thumbnail_url && (
                  <>
                    <img src={latestWatch.thumbnail_url} alt="" />
                    <span className="home-watch__scrim" aria-hidden="true" />
                  </>
                )}
                <span className="home-watch__play" aria-hidden="true">
                  <Icon n="play" s={20} />
                </span>
              </div>
              <b className="home-watch__title">{latestWatch.title}</b>
              <span className="home-watch__sub">
                {latestWatch.creator || "Resume playlist"}
              </span>
            </Link>
          ) : (
            <Link className="home-watch" to="/courses">
              <div className="home-watch__thumb">
                <span className="home-watch__play" aria-hidden="true">
                  <Icon n="play" s={20} />
                </span>
              </div>
              <b className="home-watch__title">
                {continueRaw === null ? <span>Loading playlist<Dots /></span> : "Start watching a course"}
              </b>
              <span className="home-watch__sub">
                Browse playlists and video lectures
              </span>
            </Link>
          )}
        </div>

        {/* Card 2: Continue reading */}
        <div className="home-card">
          <div className="home-card__head">
            <h2>Continue reading</h2>
            <span className="home-card__links">
              <Link className="home-card__link" to="/books">
                Books
              </Link>
              <span className="home-card__dot" aria-hidden="true">·</span>
              <Link className="home-card__link" to="/research">
                Papers
              </Link>
            </span>
          </div>
          {booksRaw === null && papersRaw === null ? (
            <p className="home-card__empty">Loading library<Dots /></p>
          ) : continueReadingItems.length === 0 ? (
            <p className="home-card__empty">
              Books &amp; papers opened in the PDF reader appear here.
            </p>
          ) : (
            <div className="home-list">
              {continueReadingItems.map((item: any) => (
                <button
                  key={`${item.kind}-${item.id}`}
                  type="button"
                  className="home-note-row"
                  onMouseEnter={() => prefetchMyFile(item.id)}
                  onClick={() => {
                    void openMyFile(item.id).catch(() => {});
                  }}
                >
                  <Icon
                    n={item.kind === "paper" ? "flask" : "book"}
                    s={15}
                    className="home-note__icon"
                  />
                  <span className="home-note__title">{item.title}</span>
                  <span className="home-list__meta">
                    {item.kind === "paper" ? "Paper" : "Book"}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Card 3: Today's to-do */}
        <div className="home-card">
          <div className="home-card__head">
            <h2>Today&apos;s to-do</h2>
            <Link className="home-card__link" to="/todos">
              Open list
            </Link>
          </div>
          {todosRaw === null ? (
            <p className="home-card__empty">Loading tasks<Dots /></p>
          ) : todayTodos.length === 0 ? (
            <p className="home-card__empty">Nothing scheduled for today.</p>
          ) : (
            <div className="home-list">
              {todayTodos.map((t: any) => {
                const overdue =
                  !t.done &&
                  Boolean(t.due_date) &&
                  (t.due_at
                    ? new Date(t.due_at).getTime() < Date.now()
                    : t.due_date < todayIso);
                const rightLabel = t.done
                  ? "Done"
                  : overdue
                    ? "Overdue"
                    : t.due_time
                      ? homeTodoTime(t.due_time)
                      : "Today";

                return (
                  <div
                    key={t.id}
                    className={`home-todo-row${t.done ? " is-done" : ""}`}
                  >
                    <button
                      type="button"
                      className={`home-todo__check${t.done ? " is-done" : ""}`}
                      aria-label={
                        t.done
                          ? `"${t.text}" is completed`
                          : `Mark "${t.text}" complete`
                      }
                      aria-pressed={Boolean(t.done)}
                      disabled={Boolean(t.done) || busyTodoId === t.id}
                      onClick={() => {
                        void toggleTodo(t);
                      }}
                    >
                      {t.done && <Icon n="check" s={12} />}
                    </button>
                    <Link className="home-todo__text" to="/todos">
                      {t.text}
                    </Link>
                    <span
                      className={`home-list__meta${overdue ? " is-overdue" : ""}`}
                    >
                      {rightLabel}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Card 4: Recent notes */}
        <div className="home-card">
          <div className="home-card__head">
            <h2>Recent notes</h2>
            <Link className="home-card__link" to="/notes">
              All notes
            </Link>
          </div>
          {notesRaw === null ? (
            <p className="home-card__empty">Loading notes<Dots /></p>
          ) : recentNotes.length === 0 ? (
            <p className="home-card__empty">No notes created yet.</p>
          ) : (
            <div className="home-list">
              {recentNotes.map((note: any) => (
                <button
                  key={note.id}
                  type="button"
                  className="home-note-row"
                  onMouseEnter={() => {
                    if (note.has_file) prefetchNoteFile(note.id);
                  }}
                  onClick={() => openNoteFromHome(note)}
                >
                  <Icon n="note" s={15} className="home-note__icon" />
                  <span className="home-note__title">
                    {note.title || "Untitled note"}
                  </span>
                  <span className="home-list__meta">
                    {homeNoteDate(note.updated_at || note.created_at, todayIso)}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      </section>
    </div>
  );
}

/* ---------- Profile ---------- */
const TIER_MEDAL: Record<string, string> = {
  Bronze: "🥉",
  Silver: "🥈",
  Golden: "🥇",
};

export function Profile({
  me,
  setMe,
  onAvatarError,
}: {
  me: any;
  setMe: (profile: any) => void;
  onAvatarError?: (failedUrl: string) => void;
}) {
  const [ed, setEd] = useState(false);
  const [f, setF] = useState<{
    full_name?: string;
    username?: string;
    bio?: string;
    status?: string;
  }>({});
  const [er, setEr] = useState("");
  const [busy, setBusy] = useState(false);
  const multipart = useMultipartUpload();
  const [usernameAvailable, setUsernameAvailable] = useState<boolean | null>(
    null,
  );
  const [usernameChecking, setUsernameChecking] = useState(false);
  const [usernameInvalid, setUsernameInvalid] = useState(false);
  const [avatarCropSrc, setAvatarCropSrc] = useState("");
  const [failedAvatarUrl, setFailedAvatarUrl] = useState("");
  const [avatarCropFile, setAvatarCropFile] = useState<File | null>(null);
  const [avatarZoom, setAvatarZoom] = useState(1);
  const [avatarX, setAvatarX] = useState(50);
  const [avatarY, setAvatarY] = useState(50);
  const [avatarImageReady, setAvatarImageReady] = useState(false);
  const avatarCropImage = useRef<HTMLImageElement | null>(null);
  const avatarCropCanvas = useRef<HTMLCanvasElement | null>(null);
  const avatarPointers = useRef(new Map<number, { x: number; y: number }>());
  const avatarPinch = useRef<{ distance: number; zoom: number } | null>(null);

  useEffect(() => {
    if (!avatarCropSrc) return;
    return () => URL.revokeObjectURL(avatarCropSrc);
  }, [avatarCropSrc]);

  const [rating, reloadRating, ratingError] = useLoad("/me/rating", [], true);
  const [myCourses] = useLoad("/my-courses");
  const [myBooks] = useLoad("/items?kind=book");
  const [myPapers] = useLoad("/items?kind=paper");
  const [myNotes] = useLoad("/notes");
  useEffect(() => {
    if (!ed || !me) {
      setUsernameAvailable(null);
      setUsernameChecking(false);
      return;
    }

    const username = (f.username || "").trim();

    // নিজের বর্তমান username হলে available
    if (username === me.username) {
      setUsernameAvailable(true);
      setUsernameChecking(false);
      return;
    }

    // Validate before sending API request
    if (!/^[A-Za-z0-9_.-]{3,30}$/.test(username)) {
      setUsernameAvailable(null);
      setUsernameChecking(false);
      return;
    }

    let cancelled = false;

    setUsernameAvailable(null);
    setUsernameChecking(true);

    const timer = window.setTimeout(async () => {
      try {
        const result = await api(
          `/me/username-availability?username=${encodeURIComponent(username)}`,
        );

        if (!cancelled) {
          setUsernameAvailable(result.available);
        }
      } catch {
        if (!cancelled) {
          setUsernameAvailable(null);
        }
      } finally {
        if (!cancelled) {
          setUsernameChecking(false);
        }
      }
    }, 500);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [ed, f.username, me?.username]);
  if (!me) return null;

  const save = async () => {
    setEr("");

    const username = (f.username || "").trim();

    if (wordCount(f.bio || "") > 60) {
      setEr("Bio must be 60 words or fewer");
      return;
    }

    if (!/^[A-Za-z0-9_.-]{3,30}$/.test(username)) {
      setEr(
        "Username must be 3-30 characters and use letters, digits, dot, dash, or underscore",
      );
      return;
    }
    if (username !== me.username && usernameAvailable !== true) {
      setEr(
        usernameAvailable === false
          ? "Username already taken"
          : "Please wait until username availability is checked",
      );
      return;
    }

    if (
      f.status !== "Open For Research" &&
      f.status !== "Not Open For Research"
    ) {
      setEr("Please select a valid study status");
      return;
    }

    setBusy(true);

    try {
      const updated = await api("/me", {
        method: "PATCH",
        body: {
          ...f,
          username,
        },
      });

      setMe({ ...me, ...updated });
      setEd(false);
    } catch (x: any) {
      setEr(x.message || "Could not update profile");
    } finally {
      setBusy(false);
    }
  };

  const changeSharing = async (sharing: boolean) => {
    setEr("");

    try {
      const updated = await api("/me", { method: "PATCH", body: { sharing } });
      setMe({ ...me, ...updated });
    } catch (x: any) {
      setEr(x.message);
    }
  };

  const changeAvatar = async (file?: File) => {
    if (!file) return false;
    setEr("");
    setBusy(true);
    try {
      if (file.size > 20 * 1024 * 1024) {
        validateMultipartFile(file, "image");
        const uploaded = await multipart.upload(file, "image");
        const updated = await api("/me/avatar", { method: "POST", body: { file_id: uploaded.fileId } });
        setMe({ ...me, ...updated });
      } else {
        const form = new FormData();
        form.append("file", file);
        const updated = await api("/me/avatar", { method: "POST", form });
        setMe({ ...me, ...updated });
      }
      return true;
    } catch (x: any) { setEr(x.message); }
    finally { setBusy(false); }
    return false;
  };

  const drawAvatarCrop = (canvas: HTMLCanvasElement, image: HTMLImageElement, size: number) => {
    const scale = Math.max(size / image.naturalWidth, size / image.naturalHeight) * avatarZoom;
    const width = image.naturalWidth * scale;
    const height = image.naturalHeight * scale;
    const context = canvas.getContext("2d");
    if (!context) return;
    canvas.width = size;
    canvas.height = size;
    context.clearRect(0, 0, size, size);
    context.imageSmoothingEnabled = true;
    context.imageSmoothingQuality = "high";
    context.drawImage(image, (size - width) * avatarX / 100, (size - height) * avatarY / 100, width, height);
  };

  useEffect(() => {
    if (!avatarImageReady || !avatarCropImage.current || !avatarCropCanvas.current) return;
    drawAvatarCrop(avatarCropCanvas.current, avatarCropImage.current, 280);
  }, [avatarImageReady, avatarCropSrc, avatarZoom, avatarX, avatarY]);

  const confirmAvatarCrop = async () => {
    const image = avatarCropImage.current;
    if (!image || !image.naturalWidth || !avatarCropFile || busy) return;
    const canvas = document.createElement("canvas");
    drawAvatarCrop(canvas, image, 640);
    const outputType = avatarCropFile.type === "image/png" ? "image/png" : avatarCropFile.type === "image/webp" ? "image/webp" : "image/jpeg";
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, outputType, 0.94));
    if (!blob) { setEr("Could not prepare the cropped image"); return; }
    const extension = outputType === "image/png" ? "png" : outputType === "image/webp" ? "webp" : "jpg";
    const cropped = new File([blob], `profile-picture.${extension}`, { type: outputType });
    try { validateMultipartFile(cropped, "image"); }
    catch (error) { setEr(error instanceof Error ? error.message : "The cropped image is too large"); return; }
    if (await changeAvatar(cropped)) {
      setAvatarCropSrc("");
      setAvatarCropFile(null);
      setAvatarImageReady(false);
    }
  };

  const discardAvatarCrop = () => {
    if (busy) return;
    setAvatarCropSrc("");
    setAvatarCropFile(null);
    setAvatarImageReady(false);
    avatarPointers.current.clear();
    avatarPinch.current = null;
  };

  const selectAvatarFile = (file?: File) => {
    if (!file) return;
    const extension = file.name.toLowerCase().split(".").pop();
    const validType = ["image/jpeg", "image/jpg", "image/png", "image/webp"].includes(file.type.toLowerCase());
    const validExtension = ["jpg", "jpeg", "png", "webp"].includes(extension || "");
    if (!validType || !validExtension) {
      setEr("Choose a JPG, JPEG, PNG, or WEBP image.");
      return;
    }
    if (!file.size || file.size > 20 * 1024 * 1024) {
      setEr("Choose an image smaller than 20 MB.");
      return;
    }
    setEr("");
    setAvatarCropFile(file);
    setAvatarImageReady(false);
    setAvatarZoom(1);
    setAvatarX(50);
    setAvatarY(50);
    setAvatarCropSrc(URL.createObjectURL(file));
  };

  const streak = Number(me.streak || 0);
  const streakBest = Number(me.streak_best ?? streak);
  const streakWeek = Array.isArray(me.streak_week) && me.streak_week.length === 7
    ? me.streak_week.map((active: unknown) => !!active)
    : null;
  const totalLibraryItems =
    L(myCourses).length + L(myBooks).length + L(myPapers).length + L(myNotes).length;
  const library = [
    {
      title: "My Courses",
      to: "/courses",
      count: `${L(myCourses).length} course${L(myCourses).length === 1 ? "" : "s"}`,
      paths: ["M22 10 12 5 2 10l10 5 10-5z", "M6 12v5c3 2 9 2 12 0v-5"],
    },
    {
      title: "My Books",
      to: "/books",
      count: `${L(myBooks).length} book${L(myBooks).length === 1 ? "" : "s"}`,
      paths: [
        "M2 4h6a4 4 0 0 1 4 4v13a3 3 0 0 0-3-3H2z",
        "M22 4h-6a4 4 0 0 0-4 4v13a3 3 0 0 1 3-3h7z",
      ],
    },
    {
      title: "Research Papers",
      to: "/research",
      count: `${L(myPapers).length} paper${L(myPapers).length === 1 ? "" : "s"}`,
      paths: [
        "M9 3h6",
        "M10 3v6L4.5 19a1.5 1.5 0 0 0 1.3 2.2h12.4a1.5 1.5 0 0 0 1.3-2.2L14 9V3",
        "M7.5 14h9",
      ],
    },
    {
      title: "My Notes",
      to: "/notes",
      count: `${L(myNotes).length} note${L(myNotes).length === 1 ? "" : "s"}`,
      paths: [
        "M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z",
        "M14 3v5h5",
        "M9 13h6",
        "M9 17h6",
      ],
    },
  ];

  return (
    <div className="profile-view">
      <div className="profile-top">
        <div className="profile-left">
          <div className="card profile-hero profile-hero--own">
            <div className="profile-hero__head">
              <div className="profile-avatar">
                <div className="avbig">
                  {me.avatar_url && failedAvatarUrl !== me.avatar_url ? (
                    <img
                      src={me.avatar_url}
                      alt="Profile"
                      onError={() => {
                        setFailedAvatarUrl(me.avatar_url);
                        onAvatarError?.(me.avatar_url);
                      }}
                    />
                  ) : (
                    <span>{(me.full_name || me.username || "?").slice(0, 1).toUpperCase()}</span>
                  )}
                </div>
                <label className="profile-avatar-camera avatar-upload" aria-label={busy ? "Uploading profile photo" : "Change profile photo"}>
                  {busy ? <Dots /> : (
                    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M4 7h3l2-2h6l2 2h3v12H4z" />
                      <circle cx="12" cy="13" r="3" />
                    </svg>
                  )}
                  <input
                    type="file"
                    accept=".jpg,.jpeg,.png,.webp,image/jpeg,image/png,image/webp"
                    disabled={busy}
                    onChange={(e) => {
                      selectAvatarFile(e.target.files?.[0]);
                      e.currentTarget.value = "";
                    }}
                  />
                </label>
                <MultipartUploadStatus
                  progress={multipart.progress}
                  paused={multipart.paused}
                  onPause={multipart.pause}
                  onResume={multipart.resume}
                  onCancel={() => {
                    void multipart.cancel().catch((e) =>
                      setEr(e instanceof Error ? e.message : "Could not cancel avatar upload"),
                    );
                  }}
                />
              </div>

              <div className="profile-hero__identity">
                <h1>{me.full_name || me.username}</h1>
                <p className="profile-handle-row">
                  <span className="profile-username">@{me.username}</span>
                  {me.email && (
                    <>
                      <span className="profile-meta-dot" aria-hidden="true">·</span>
                      <span className="profile-email">{me.email}</span>
                    </>
                  )}
                </p>
              </div>

              <button
                type="button"
                className="profile-edit-btn"
                onClick={() => {
                  setEr("");
                  setF({
                    full_name: me.full_name || "",
                    username: me.username || "",
                    bio: me.bio || "",
                    status: me.status === "Open For Research" ? "Open For Research" : "Not Open For Research",
                  });
                  setEd(true);
                }}
              >
                Edit Profile
              </button>
            </div>

            <p className="profile-bio">
              {me.bio || "No bio added yet. Add a short summary of your study focuses and academic goals."}
            </p>

            <div className="profile-actions-row">
              <span className={`profile-chip${me.status === "Open For Research" ? " is-research" : ""}`}>
                {me.status || "Studying"}
              </span>
              <button
                type="button"
                role="switch"
                aria-checked={!!me.sharing}
                aria-label={`Resource sharing is ${me.sharing ? "on" : "off"}. Click to turn it ${me.sharing ? "off" : "on"}.`}
                title={`Click to turn sharing ${me.sharing ? "off" : "on"}`}
                className={`profile-chip profile-share-chip${me.sharing ? " is-on" : ""}`}
                onClick={() => changeSharing(!me.sharing)}
              >
                <span>Sharing</span>
                <span className="profile-share-state">{me.sharing ? "ON" : "OFF"}</span>
                <span className="profile-switch-track" aria-hidden="true"><i /></span>
              </button>
            </div>
          </div>

          <div className="card profile-streak">
            <div className="profile-streak__summary">
              <span className="profile-streak__flame" aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M12 22c4 0 7-3 7-7 0-4.5-3.5-7.5-5-11-.5 2-2 3.5-3 4-.2-1.8-1-3.5-2.5-5C7.5 6.5 5 10 5 15c0 4 3 7 7 7Z" />
                  <path d="M12 22c1.7 0 3-1.3 3-3 0-1.8-1.3-3-3-5-1.7 2-3 3.2-3 5 0 1.7 1.3 3 3 3Z" />
                </svg>
              </span>
              <div>
                <b>{streak} day{streak === 1 ? "" : "s"}</b>
                <span>Current streak</span>
              </div>
            </div>
            <div className="profile-streak__week" aria-label={streakWeek ? "Weekly study activity" : "Weekly activity unavailable"}>
              {["M","T","W","T","F","S","S"].map((label, index) => (
                <span key={`${label}-${index}`} className={streakWeek?.[index] ? "is-active" : ""}>
                  <i />
                  <small>{label}</small>
                </span>
              ))}
            </div>
            {streakWeek
              ? <small className="profile-streak__best">Best: {streakBest} day{streakBest === 1 ? "" : "s"}</small>
              : <small className="profile-streak__best">Weekly history unavailable · Best: {streakBest} day{streakBest === 1 ? "" : "s"}</small>}
          </div>
        </div>

        <RatingCard rating={rating} error={ratingError} onRetry={() => void reloadRating()} />
      </div>

      <Err e={er} />

      <section className="profile-library">
        <div className="profile-library__head">
          <h2>My Library</h2>
          <span className="profile-count-pill">
            {totalLibraryItems} item{totalLibraryItems === 1 ? "" : "s"}
          </span>
        </div>
        <div className="profile-lib-grid">
          {library.map((item) => (
            <Link key={item.to} className="profile-lib-card" to={item.to}>
              <span className="profile-lib-icon" aria-hidden="true">
                <svg
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.9"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  {item.paths.map((d) => (
                    <path key={d} d={d} />
                  ))}
                </svg>
              </span>
              <span className="profile-lib-meta">
                <b>{item.title}</b>
                <small>{item.count}</small>
              </span>
              <span className="profile-lib-go" aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="m9 6 6 6-6 6" />
                </svg>
              </span>
            </Link>
          ))}
        </div>
      </section>

      <MyActivity />

      {me.role === "admin" && (
        <div className="profile-admin">
          <Link to="/admin" className="pill alt">
            Open Administrator Panel
          </Link>
        </div>
      )}

      {avatarCropSrc && (
        <Modal onClose={discardAvatarCrop}>
          <h3>Choose profile picture</h3>
          <p>Drag the photo, or pinch to zoom, and position it inside the circle.</p>
          <div className="avatar-crop-window">
            <canvas
              ref={avatarCropCanvas}
              className="avatar-crop-preview"
              aria-label="Live circular profile picture crop preview"
              onPointerDown={event => {
                event.currentTarget.setPointerCapture(event.pointerId);
                avatarPointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
                if (avatarPointers.current.size === 2) {
                  const [a, b] = [...avatarPointers.current.values()];
                  avatarPinch.current = { distance: Math.hypot(a.x - b.x, a.y - b.y), zoom: avatarZoom };
                }
              }}
              onPointerMove={event => {
                const previous = avatarPointers.current.get(event.pointerId);
                if (!previous) return;
                const point = { x: event.clientX, y: event.clientY };
                avatarPointers.current.set(event.pointerId, point);
                if (avatarPointers.current.size > 1 && avatarPinch.current) {
                  const [a, b] = [...avatarPointers.current.values()];
                  const distance = Math.hypot(a.x - b.x, a.y - b.y);
                  if (avatarPinch.current.distance > 0) setAvatarZoom(Math.max(1, Math.min(3, avatarPinch.current.zoom * distance / avatarPinch.current.distance)));
                } else {
                  const image = avatarCropImage.current;
                  if (!image?.naturalWidth) return;
                  const previewSize = 280 / event.currentTarget.getBoundingClientRect().width;
                  const dx = (point.x - previous.x) * previewSize;
                  const dy = (point.y - previous.y) * previewSize;
                  const scale = Math.max(280 / image.naturalWidth, 280 / image.naturalHeight) * avatarZoom;
                  const width = image.naturalWidth * scale;
                  const height = image.naturalHeight * scale;
                  if (width > 280) setAvatarX(value => Math.max(0, Math.min(100, value + dx * 100 / (280 - width))));
                  if (height > 280) setAvatarY(value => Math.max(0, Math.min(100, value + dy * 100 / (280 - height))));
                }
              }}
              onPointerUp={event => {
                avatarPointers.current.delete(event.pointerId);
                if (avatarPointers.current.size < 2) avatarPinch.current = null;
              }}
              onPointerCancel={event => {
                avatarPointers.current.delete(event.pointerId);
                avatarPinch.current = null;
              }}
              onWheel={event => {
                event.preventDefault();
                setAvatarZoom(value => Math.max(1, Math.min(3, value - event.deltaY * 0.002)));
              }}
            />
            <div className="avatar-crop-dimmer" aria-hidden="true" />
            <div className="avatar-crop-circle" aria-hidden="true" />
            <img
              ref={avatarCropImage}
              src={avatarCropSrc}
              alt=""
              aria-hidden="true"
              className="avatar-crop-source"
              onLoad={event => {
                const image = event.currentTarget;
                if (image.naturalWidth * image.naturalHeight > 50_000_000) {
                  setEr("This image is too large to crop. Choose an image under 50 megapixels.");
                  return;
                }
                setAvatarImageReady(true);
              }}
              onError={() => setEr("This image could not be opened. Choose a JPG, JPEG, PNG, or WEBP image.")}
            />
          </div>
          <div className="avatar-crop-zoom" aria-label="Zoom controls">
            <button type="button" className="pill alt sm" aria-label="Zoom out" disabled={avatarZoom <= 1} onClick={() => setAvatarZoom(value => Math.max(1, value - 0.15))}>−</button>
            <input type="range" aria-label="Zoom" min="1" max="3" step="0.01" value={avatarZoom} onChange={e => setAvatarZoom(Number(e.target.value))} />
            <button type="button" className="pill alt sm" aria-label="Zoom in" disabled={avatarZoom >= 3} onClick={() => setAvatarZoom(value => Math.min(3, value + 0.15))}>+</button>
          </div>
          <Err e={er} />
          <div className="row2" style={{ marginTop: 16 }}>
            <button type="button" className="pill alt" disabled={busy} onClick={discardAvatarCrop}>Cancel</button>
            <button type="button" className="pill alt" disabled={busy} onClick={() => { setAvatarZoom(1); setAvatarX(50); setAvatarY(50); }}>Reset</button>
            <button type="button" className="pill" disabled={busy || !avatarImageReady} onClick={() => void confirmAvatarCrop()}>{busy ? <span>Uploading<Dots /></span> : "Save Photo"}</button>
          </div>
        </Modal>
      )}

      {ed && (
        <Modal onClose={() => setEd(false)}>
          <div
            className="profile-edit-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="profile-edit-title"
          >
            <header className="profile-edit-header">
              <div className="profile-edit-mark" aria-hidden="true">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <circle cx="12" cy="8" r="3.5" />
                  <path d="M5 20a7 7 0 0 1 14 0" />
                </svg>
              </div>
              <div className="profile-edit-heading">
                <span className="profile-edit-eyebrow">PROFILE SETTINGS</span>
                <h2 id="profile-edit-title">Edit your profile</h2>
                <p>Make it easier for your study community to know you.</p>
              </div>
              <button
                type="button"
                className="profile-edit-close"
                aria-label="Close edit profile"
                onClick={() => setEd(false)}
              >
                ×
              </button>
            </header>

            <div className="profile-edit-fields">
              <label className="profile-edit-field">
                <span>Full name</span>
                <input
                  type="text"
                  maxLength={80}
                  autoComplete="name"
                  placeholder="Enter your full name"
                  value={f.full_name || ""}
                  onChange={(e) =>
                    setF((prev) => ({ ...prev, full_name: e.target.value }))
                  }
                />
              </label>

              <label className="profile-edit-field">
                <span>Username</span>
                <div className="profile-edit-input-wrap">
                  <span className="profile-edit-at" aria-hidden="true">@</span>
                  <input
                    type="text"
                    minLength={3}
                    maxLength={30}
                    autoComplete="username"
                    placeholder="Choose a username"
                    value={f.username || ""}
                    onChange={(e) => {
                      setF((prev) => ({ ...prev, username: e.target.value }));
                      setUsernameInvalid(/[^A-Za-z0-9_.-]/.test(e.target.value));
                    }}
                  />
                </div>
                {usernameInvalid && (
                  <small className="username-feedback taken">
                    Use letters, numbers, dot, dash or underscore.
                  </small>
                )}
                {f.username && f.username.length < 3 && (
                  <small className="username-feedback taken">At least 3 characters.</small>
                )}
                {usernameChecking && (
                  <small className="username-feedback checking">
                    Checking availability<Dots />
                  </small>
                )}
                {!usernameChecking && usernameAvailable === true && (
                  <small className="username-feedback available">Username available</small>
                )}
                {!usernameChecking && usernameAvailable === false && (
                  <small className="username-feedback taken">Username already taken</small>
                )}
              </label>

              <label className="profile-edit-field profile-edit-field--wide">
                <span>About you</span>
                <textarea
                  rows={4}
                  maxLength={600}
                  placeholder="Share your study interests and academic goals"
                  value={f.bio || ""}
                  onChange={(e) =>
                    setF((prev) => ({ ...prev, bio: e.target.value }))
                  }
                />
                <small className="profile-edit-hint profile-edit-word-count">
                  {wordCount(f.bio || "")}/60 words
                </small>
              </label>

              <label className="profile-edit-field profile-edit-field--wide">
                <span>Study status</span>
                <select
                  value={
                    f.status === "Open For Research"
                      ? "Open For Research"
                      : "Not Open For Research"
                  }
                  onChange={(e) =>
                    setF((prev) => ({ ...prev, status: e.target.value }))
                  }
                >
                  <option value="Open For Research">Open for research</option>
                  <option value="Not Open For Research">Not open for research</option>
                </select>
                <small className="profile-edit-hint">
                  Let other students know if you are open to collaborating.
                </small>
              </label>
            </div>

            <Err e={er} />

            <footer className="profile-edit-actions">
              <button
                type="button"
                className="profile-edit-cancel"
                disabled={busy}
                onClick={() => setEd(false)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="profile-edit-save"
                disabled={busy || usernameChecking}
                aria-busy={busy}
                onClick={save}
              >
                {busy
                  ? <span>Saving<Dots /></span>
                  : usernameChecking
                    ? <span>Checking<Dots /></span>
                    : "Save changes"}
              </button>
            </footer>
          </div>
        </Modal>
      )}
    </div>
  );
}

//notifications
export function Notifications() {
  const n = useNavigate(),
    [ns, rl] = useLoad("/notifications");

  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    api("/notifications/read", { method: "POST" })
      .then(() => {
        window.dispatchEvent(new Event(NOTIFICATIONS_READ_EVENT));
        if (active) rl();
      })
      .catch(() => {});
    return () => { active = false; };
  }, []);

  const list = L(ns);

  const unreadList = list.filter((x) => !x.read);

  const readList = list.filter((x) => x.read);

  const markAllRead = async () => {
    setBusy(true);

    try {
      await api("/notifications/read", { method: "POST" });

      window.dispatchEvent(new Event(NOTIFICATIONS_READ_EVENT));
      rl();
    } finally {
      setBusy(false);
    }
  };

    const targetOf = (x: any) => {
    if (x.type === "todo_reset_reminder" || x.type === "todo_task_reminder") return "/todos";

    if (x.question_id) return "/questions/" + x.question_id;

    if (x.comment_id && x.course_id) {
      return `/courses/${x.course_id}?playlist=${x.playlist_id}&video=${encodeURIComponent(x.video_id)}&comment=${x.comment_id}`;
    }

    if (x.actor_id && x.message_id) {
      return `/messages/${x.actor_id}?message_id=${encodeURIComponent(x.message_id)}`;
    }

    if (x.actor_id && x.request_id) return "/messages/" + x.actor_id;

    if (x.request_id || x.message_id) return "/messages";

    return null;
  };

  const renderRow = (x: any, unread: boolean) => {
    const target = targetOf(x);

    const icon =
      x.type === "todo_task_reminder"
        ? "⏰"
        : x.type === "todo_reset_reminder"
          ? "📝"
          : x.question_id
            ? "💬"
            : "🔔";

    return (
      <button
        key={x.id}
        type="button"
        className={`notif-row${unread ? " is-unread" : ""}${target ? " is-clickable" : ""}`}
        onClick={target ? () => {
          void api("/notifications/read", { method: "POST", body: { ids: [x.id] } })
            .catch(() => {})
            .finally(() => {
              window.dispatchEvent(new Event(NOTIFICATIONS_READ_EVENT));
              n(
                target,
                x.actor_username ? { state: { name: x.actor_username } } : undefined,
              );
            });
        } : undefined}
        disabled={!target}
      >
        {unread && <span className="notif-row__dot" aria-hidden="true" />}

        <span className="notif-row__icon" aria-hidden="true">
          {icon}
        </span>

        <span className="notif-row__body">{x.text}</span>

        {x.created_at && (
          <span className="notif-row__time">{ago(x.created_at)}</span>
        )}
      </button>
    );
  };

  return (
    <div>
      <div className="page-head">
        <h1>Notifications</h1>

        <p>
          {unreadList.length
            ? `${unreadList.length} unread update${unreadList.length === 1 ? "" : "s"}`
            : "You are all caught up."}
        </p>

        {unreadList.length > 0 && (
          <div className="page-hero__actions">
            <button
              className="pill alt sm"
              disabled={busy}
              onClick={markAllRead}
            >
              {busy ? <span>Marking<Dots /></span> : "Mark all read"}
            </button>
          </div>
        )}
      </div>

      {ns === null ? (
        <p className="c">Loading notifications<Dots /></p>
      ) : list.length === 0 ? (
        <div className="card c" style={{ padding: "34px 18px" }}>
          <p className="b" style={{ margin: "0 0 4px" }}>
            No notifications yet
          </p>

          <p style={{ margin: 0, color: "var(--ink2)" }}>
            Updates from study reminders, Q&A, and resource requests will appear
            here.
          </p>
        </div>
      ) : (
        <>
          {unreadList.length > 0 && (
            <section className="notif-section">
              <h2 className="notif-section__title">New</h2>

              {unreadList.map((x) => renderRow(x, true))}
            </section>
          )}

          {readList.length > 0 && (
            <section className="notif-section">
              <h2 className="notif-section__title">Earlier</h2>

              {readList.map((x) => renderRow(x, false))}
            </section>
          )}
        </>
      )}
    </div>
  );
}

/* ---------- Notes ---------- */
function Upload({ onClose, done }: { onClose: () => void; done: () => void }) {
  const [col, setCol] = useState(""),
    [er, setEr] = useState("");
  const multipart = useMultipartUpload();
  const up = async (file?: File) => {
    if (!file) return;
    try {
      if (file.size > 20 * 1024 * 1024) {
        validateMultipartFile(file, "lecture_notes");
        const uploaded = await multipart.upload(file, "lecture_notes");
        await api("/notes/upload", {
          method: "POST",
          body: { file_id: uploaded.fileId, collection: col || "General" },
        });
      } else {
        const form = new FormData();
        form.append("file", file);
        form.append("collection", col || "General");
        await api("/notes/upload", { method: "POST", form });
      }
      done();
      onClose();
    } catch (x: any) {
      setEr(x.message);
    }
  };

  return (
    <Modal onClose={onClose}>
      <h3>Upload Study Document</h3>
      <input
        placeholder="Course / Collection name (e.g. CSE 3109)"
        value={col}
        onChange={(e) => setCol(e.target.value)}
      />
      <div
        className="drop"
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          up(e.dataTransfer.files[0]);
        }}
      >
        <span style={{ fontSize: 52 }}>☁️</span>
        <b>Drag and drop your notes or slides here</b>
        <span style={{ opacity: 0.75, fontSize: 13 }}>
          Supported: PDF, TXT, DOCX
        </span>
        <label className="pill sm" style={{ cursor: "pointer", marginTop: 8 }}>
          📁 Browse Files from Device
          <input
            type="file"
            hidden
            onChange={(e) => {
              up(e.target.files?.[0]);
              e.currentTarget.value = "";
            }}
          />
        </label>
      </div>
      <MultipartUploadStatus
        progress={multipart.progress}
        paused={multipart.paused}
        onPause={multipart.pause}
        onResume={multipart.resume}
        onCancel={() => {
          void multipart
            .cancel()
            .catch((e) =>
              setEr(e instanceof Error ? e.message : "Could not cancel upload"),
            );
        }}
      />
      <Err e={er} />
    </Modal>
  );
}

function Paper({ onClose, done }: { onClose: () => void; done: () => void }) {
  const navigate = useNavigate();
  const [p, setP] = useState("plain"),
    [c, setC] = useState("white"),
    [col, setCol] = useState(""),
    [er, setEr] = useState(""),
    [busy, setBusy] = useState(false);
  const ok = async () => {
    setBusy(true);
    try {
      const note = await api<{ id: number }>("/notes", {
        method: "POST",
        body: { collection: col || "General", paper: p, color: c },
      });
      done();
      onClose();
      navigate("/notes/edit/" + note.id);
    } catch (x: any) {
      setEr(x.message);
      setBusy(false);
    }
  };

  return (
    <Modal onClose={onClose}>
      <h3>Create A New Note</h3>
      <input
        placeholder="Course collection (e.g. CSE 3109)"
        value={col}
        onChange={(e) => setCol(e.target.value)}
      />

      <p style={{ fontWeight: 700, fontSize: 13, margin: "16px 0 8px" }}>
        Paper Grid Layout
      </p>
      <div className="grid">
        {["plain", "grid", "graph"].map((t) => (
          <div key={t} className="pp">
            <div
              className="paper"
              style={paperStyle(t, c)}
              onClick={() => setP(t)}
            >
              {p === t && "✔"}
            </div>
            {t === "plain" ? "Plain" : t[0].toUpperCase() + t.slice(1)}
          </div>
        ))}
      </div>

      <p style={{ fontWeight: 700, fontSize: 13, margin: "16px 0 8px" }}>
        Paper Background Tint
      </p>
      <div className="dots">
        {[
          ["white", "#fff"],
          ["peach", "#fdd8a8"],
          ["blue", "#8fd3f6"],
        ].map(([n, h]) => (
          <i
            key={n}
            style={{
              background: h,
              outline: c === n ? "3px solid var(--pill)" : "none",
              outlineOffset: 2,
            }}
            onClick={() => setC(n)}
            title={n}
          >
            {c === n && "✔"}
          </i>
        ))}
      </div>

      <Err e={er} />
      <div className="row2" style={{ marginTop: 20 }}>
        <button className="pill alt" onClick={onClose} disabled={busy}>
          Cancel
        </button>
        <button className="pill" onClick={ok} disabled={busy}>
          {busy ? <span>Creating<Dots /></span> : "Create Note"}
        </button>
      </div>
    </Modal>
  );
}

export function Notes() {
  const [q, setQ] = useState(""),
    [notes, rl] = useLoad("/notes?q=" + encodeURIComponent(q), [q]),
    [m, setM] = useState<string | null>(null);
  const cols = [...new Set(L(notes).map((x) => x.collection))] as string[];
  const [renameCol, setRenameCol] = useState<string | null>(null);
  const [renameVal, setRenameVal] = useState("");
  const [renameErr, setRenameErr] = useState("");
  const [renameBusy, setRenameBusy] = useState(false);
  const handleRenameCol = async () => {
    const trimmed = renameVal.trim();
    if (!trimmed) {
      setRenameErr("Folder name is required");
      return;
    }
    if (trimmed === renameCol) {
      setRenameCol(null);
      return;
    }
    setRenameBusy(true);
    setRenameErr("");
    try {
      await api("/notes/collections/" + encodeURIComponent(renameCol || ""), {
        method: "PATCH",
        body: { name: trimmed },
      });
      setRenameCol(null);
      setRenameBusy(false);
      rl();
    } catch (e: any) {
      setRenameErr(e?.message || "Failed to rename folder");
      setRenameBusy(false);
    }
  };
  const [delCol, setDelCol] = useState<string | null>(null);
  const [delBusy, setDelBusy] = useState(false);
  const [delErr, setDelErr] = useState("");
  const handleDeleteCol = async () => {
    if (!delCol) return;
    setDelBusy(true);
    setDelErr("");
    try {
      const inFolder = L(notes).filter((x) => x.collection === delCol);
      await Promise.all(
        inFolder.map((x) => api("/notes/" + x.id, { method: "DELETE" })),
      );
      setDelCol(null);
      rl();
    } catch (e: any) {
      setDelErr(e?.message || "Failed to delete folder");
    } finally {
      setDelBusy(false);
    }
  };
  return (
    <div>
      <div className="page-head">
        <h1>My Study Notes</h1>
        <p>Organize, create, and review class notes and daily schedules.</p>
      </div>
      <Search v={q} set={setQ} ph="Search by note title or keyword…" />
      {q ? (
        L(notes).length ? (
          L(notes).map((x) => (
            <Link
              key={x.id}
              className="card"
              to={"/notes/" + encodeURIComponent(x.collection)}
            >
              <div className="row">
                <b>{x.title}</b>
                <span className="badge">{x.collection}</span>
              </div>
            </Link>
          ))
        ) : (
          <div className="card c">
            <p style={{ margin: 0, color: "var(--ink2)" }}>
              No notes match "{q}".
            </p>
          </div>
        )
      ) : (
        <>
          <div className="notes-actions">
            <button className="notes-action" onClick={() => setM("up")}>
              <span className="notes-action__icon" aria-hidden="true">
                ☁️
              </span>
              <span className="notes-action__text">
                <strong>Upload a Note</strong>
                <small>Import PDF, TXT, or DOCX</small>
              </span>
            </button>
            <button className="notes-action" onClick={() => setM("paper")}>
              <span className="notes-action__icon" aria-hidden="true">
                ➕
              </span>
              <span className="notes-action__text">
                <strong>Create a Note</strong>
                <small>Start a blank or grid notebook</small>
              </span>
            </button>
            
          </div>
          <div className="section-head">
            <h2>My Collections</h2>
          </div>
          {cols.length ? (
            <div className="grid">
              {cols.map((c) => (
                <div key={c} style={{ position: "relative" }}>
                  <Link className="tile" to={"/notes/" + encodeURIComponent(c)}>
                    <span style={{ fontWeight: 800 }}>{c}</span>
                  </Link>
                  <KebabMenu
                    items={[
                      {
                        label: "Rename",
                        icon: "✏️",
                        onClick: () => {
                          setRenameCol(c);
                          setRenameVal(c);
                          setRenameErr("");
                          setRenameBusy(false);
                        },
                      },
                      {
                        label: "Delete",
                        icon: "🗑️",
                        danger: true,
                        onClick: () => {
                          setDelErr("");
                          setDelCol(c);
                        },
                      },
                    ]}
                  />
                </div>
              ))}
            </div>
          ) : (
            <div className="card c" style={{ padding: "36px 16px" }}>
              <p className="b" style={{ fontSize: 16, margin: "0 0 4px" }}>
                No note collections yet.
              </p>
              <p style={{ fontSize: 14, color: "var(--ink2)", margin: 0 }}>
                Click "Create a Note" or "Upload a Note" above to begin your
                first notebook.
              </p>
            </div>
          )}
        </>
      )}
      {renameCol && (
        <Modal onClose={() => !renameBusy && setRenameCol(null)}>
          <h3>Rename Folder</h3>
          <p style={{ fontSize: 13, color: "var(--ink2)", marginBottom: 12 }}>
            Enter a new name for <b>"{renameCol}"</b>:
          </p>
          <input
            placeholder="Folder name (e.g. CSE 3109)"
            value={renameVal}
            onChange={(e) => {
              setRenameVal(e.target.value);
              setRenameErr("");
            }}
            onKeyDown={(e) => e.key === "Enter" && handleRenameCol()}
            maxLength={30}
            autoFocus
          />
          <Err e={renameErr} />
          <div className="row2" style={{ marginTop: 20 }}>
            <button
              className="pill alt"
              onClick={() => setRenameCol(null)}
              disabled={renameBusy}
            >
              Cancel
            </button>
            <button
              className="pill"
              onClick={handleRenameCol}
              disabled={renameBusy}
            >
              {renameBusy ? <span>Renaming<Dots /></span> : "Rename"}
            </button>
          </div>
        </Modal>
      )}
      {delCol && (
        <ConfirmModal
          title="Delete Folder"
          message={
            <>
              Delete <b>"{delCol}"</b> and all{" "}
              {L(notes).filter((x) => x.collection === delCol).length} note(s)
              inside it? This cannot be undone.
            </>
          }
          busy={delBusy}
          error={delErr}
          onConfirm={handleDeleteCol}
          onClose={() => setDelCol(null)}
        />
      )}
      {m === "up" && <Upload onClose={() => setM(null)} done={rl} />}
      {m === "paper" && <Paper onClose={() => setM(null)} done={rl} />}
    </div>
  );
}
export function Collection() {
  const { name } = useParams();
  const navigate = useNavigate();
  const [ns, rl] = useLoad(
    "/notes?collection=" + encodeURIComponent(name || ""),
    [name],
  );
  const [allCols] = useLoad("/notes/collections");
  const [renameModal, setRenameModal] = useState(false);
  const [renameVal, setRenameVal] = useState(name || "");
  const [renameErr, setRenameErr] = useState("");
  const [renameBusy, setRenameBusy] = useState(false);
  const [moveNote, setMoveNote] = useState<any | null>(null);
  const [moveTarget, setMoveTarget] = useState(name || "");
  const [newFolderName, setNewFolderName] = useState("");
  const [moveErr, setMoveErr] = useState("");
  const [moveBusy, setMoveBusy] = useState(false);
  // The API may return plain strings or objects, so handle both shapes.
  const existingFolders: string[] = Array.from(
    new Set([
      name || "",
      ...L(allCols)
        .map((c: any) =>
          typeof c === "string"
            ? c
            : c?.name || c?.collection || c?.title || c?.course_code || "",
        )
        .filter(Boolean),
    ]),
  );
  const handleRename = async () => {
    const trimmed = renameVal.trim();
    if (!trimmed) {
      setRenameErr("Folder name is required");
      return;
    }
    if (trimmed === name) {
      setRenameModal(false);
      return;
    }
    setRenameBusy(true);
    setRenameErr("");
    try {
      await api("/notes/collections/" + encodeURIComponent(name || ""), {
        method: "PATCH",
        body: { name: trimmed },
      });
      setRenameModal(false);
      setRenameBusy(false);
      navigate("/notes/" + encodeURIComponent(trimmed), { replace: true });
    } catch (err: any) {
      setRenameErr(err?.message || "Failed to rename folder");
      setRenameBusy(false);
    }
  };
  const handleMove = async () => {
    const finalFolder =
      moveTarget === "__NEW__" ? newFolderName.trim() : moveTarget.trim();
    if (!finalFolder) {
      setMoveErr("Folder name is required");
      return;
    }
    if (finalFolder === name) {
      setMoveNote(null);
      return;
    }
    setMoveBusy(true);
    setMoveErr("");
    try {
      await api("/notes/" + moveNote.id, {
        method: "PUT",
        body: { collection: finalFolder },
      });
      setMoveNote(null);
      setMoveBusy(false);
      rl();
    } catch (err: any) {
      setMoveErr(err?.message || "Failed to move note");
      setMoveBusy(false);
    }
  };
  const [delNote, setDelNote] = useState<any | null>(null);
  const [delBusy, setDelBusy] = useState(false);
  const [delErr, setDelErr] = useState("");
  const handleDeleteNote = async () => {
    if (!delNote) return;
    setDelBusy(true);
    setDelErr("");
    try {
      await api("/notes/" + delNote.id, { method: "DELETE" });
      setDelNote(null);
      rl();
    } catch (e: any) {
      setDelErr(e?.message || "Failed to delete note");
    } finally {
      setDelBusy(false);
    }
  };
  return (
    <div>
      <div className="page-hero">
        <div className="page-hero__info">
          <h1>{name}</h1>
          <p>
            {L(ns).length} note{L(ns).length === 1 ? "" : "s"} in this
            collection
          </p>
        </div>
        <div className="page-hero__actions">
          <button
            type="button"
            className="pill sm alt"
            onClick={() => {
              setRenameVal(name || "");
              setRenameErr("");
              setRenameModal(true);
            }}
          >
            Rename Folder
          </button>
          <Back />
        </div>
      </div>
      {L(ns).length ? (
        <div className="grid">
          {L(ns).map((n: any) => (
            <div key={n.id} className="note-card">
              <div
                className="pp"
                style={{ cursor: "pointer" }}
                onClick={() => navigate("/notes/edit/" + n.id)}
              >
                <div className="paper" style={paperStyle(n.paper, n.color)} />
                <span
                  style={{ display: "block", marginTop: 10, fontWeight: 700 }}
                >
                  {n.title}
                </span>
              </div>
              <KebabMenu
                items={[
                  {
                    label: "Move",
                    icon: "📁",
                    onClick: () => {
                      setMoveNote(n);
                      setMoveTarget(name || "");
                      setNewFolderName("");
                      setMoveErr("");
                    },
                  },
                  {
                    label: "Delete",
                    icon: "🗑️",
                    danger: true,
                    onClick: () => {
                      setDelErr("");
                      setDelNote(n);
                    },
                  },
                ]}
              />
            </div>
          ))}
        </div>
      ) : (
        <div className="card c">
          <p style={{ margin: 0, color: "var(--ink2)" }}>
            This folder is empty.
          </p>
        </div>
      )}
      {delNote && (
        <ConfirmModal
          title="Delete Note"
          message={
            <>
              Delete <b>"{delNote.title}"</b>? This cannot be undone.
            </>
          }
          busy={delBusy}
          error={delErr}
          onConfirm={handleDeleteNote}
          onClose={() => setDelNote(null)}
        />
      )}
      {renameModal && (
        <Modal onClose={() => !renameBusy && setRenameModal(false)}>
          <h3>Rename Folder</h3>
          <p style={{ fontSize: 13, color: "var(--ink2)", marginBottom: 12 }}>
            Enter a new name for <b>"{name}"</b>:
          </p>
          <input
            placeholder="Folder name (e.g. CSE 3109)"
            value={renameVal}
            onChange={(e) => {
              setRenameVal(e.target.value);
              setRenameErr("");
            }}
            onKeyDown={(e) => e.key === "Enter" && handleRename()}
            maxLength={30}
            autoFocus
          />
          <Err e={renameErr} />
          <div className="row2" style={{ marginTop: 20 }}>
            <button
              className="pill alt"
              onClick={() => setRenameModal(false)}
              disabled={renameBusy}
            >
              Cancel
            </button>
            <button
              className="pill"
              onClick={handleRename}
              disabled={renameBusy}
            >
              {renameBusy ? <span>Renaming<Dots /></span> : "Rename"}
            </button>
          </div>
        </Modal>
      )}
      {moveNote && (
        <Modal onClose={() => !moveBusy && setMoveNote(null)}>
          <h3>Move Note</h3>
          <p style={{ fontSize: 13, color: "var(--ink2)", marginBottom: 12 }}>
            Move <b>"{moveNote.title}"</b> to another folder:
          </p>
          <label
            style={{
              fontSize: 13,
              fontWeight: 700,
              display: "block",
              marginBottom: 6,
            }}
          >
            Destination folder:
          </label>
          <select
            value={moveTarget}
            onChange={(e) => setMoveTarget(e.target.value)}
            style={{ width: "100%", marginBottom: 12 }}
          >
            {existingFolders.map((fo) => (
              <option key={fo} value={fo}>
                {fo} {fo === name ? "(current)" : ""}
              </option>
            ))}
            <option value="__NEW__">+ Create a new folder…</option>
          </select>
          {moveTarget === "__NEW__" && (
            <input
              placeholder="New folder name (e.g. STAT 3107)"
              value={newFolderName}
              onChange={(e) => {
                setNewFolderName(e.target.value);
                setMoveErr("");
              }}
              onKeyDown={(e) => e.key === "Enter" && handleMove()}
              maxLength={30}
              autoFocus
            />
          )}
          <Err e={moveErr} />
          <div className="row2" style={{ marginTop: 20 }}>
            <button
              className="pill alt"
              onClick={() => setMoveNote(null)}
              disabled={moveBusy}
            >
              Cancel
            </button>
            <button className="pill" onClick={handleMove} disabled={moveBusy}>
              {moveBusy ? <span>Moving<Dots /></span> : "Move Note"}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}

/* ---------- Books & research ---------- */
export function Items({ kind }: { kind: "book" | "paper" }) {
  const book = kind === "book";
  const [mine, rl] = useLoad("/items?kind=" + kind);
  const [q, setQ] = useState("");
  const [res, setRes] = useState<any[] | null>(null);
  const [sel, setSel] = useState<string | null>(null);
  const [add, setAdd] = useState(false);
  const [f, setF] = useState<any>({});
  const [msg, setMsg] = useState("");
  const search = () =>
    api(`/items/search?kind=${kind}&q=${encodeURIComponent(q)}`).then(setRes);
  const del = async (id: string | number) => {
    await api("/items/" + id, { method: "DELETE" });
    rl();
  };
  const fields = [
    ...new Set(L(mine).map((x) => x.field || "General")),
  ] as string[];

  return (
    <div>
      <h1>{book ? "Search A Book" : "Research Papers"}</h1>
      <Search
        v={q}
        set={setQ}
        ph={
          book
            ? "Type a book title or author name"
            : "Type a research topic or publication's name"
        }
        onEnter={search}
      />
      {res &&
        (res.length === 0 ? (
          <p className="c">No members with sharing enabled have this.</p>
        ) : (
          res.map((x: any) => (
            <div key={x.resource_id + "-" + x.owner_id} className="card row">
              <span>
                <b>{x.title}</b> {x.author}
                <br />
                <small>
                  {x.username}
                </small>
              </span>
              <button
                className="pill sm"
                onClick={() =>
                  api("/requests", {
                    method: "POST",
                    body: { resource_id: x.resource_id, owner_id: x.owner_id },
                  })
                    .then(() => setMsg("Request sent!"))
                    .catch((e: any) => setMsg(e.message))
                }
              >
                Request
              </button>
            </div>
          ))
        ))}
      <Err e={msg} />
      <h2>{book ? "My Books" : "My Personal Collection"}</h2>
      {book ? (
        <div className="grid">
          {L(mine).map((x, i) => (
            <div key={x.id} className="pp">
              <div
                className="cover"
                style={{ background: COV[i % COV.length] }}
              >
                {x.title}
              </div>
              {x.title}
              <button className="x" onClick={() => del(x.id)}>
                ✕
              </button>
            </div>
          ))}
          <button className="tile" onClick={() => setAdd(true)}>
            ＋
          </button>
        </div>
      ) : (
        <>
          <div className="grid">
            {fields.map((t) => (
              <button key={t} className="tile" onClick={() => setSel(t)}>
                {t}
              </button>
            ))}
            <button className="tile" onClick={() => setAdd(true)}>
              ＋
            </button>
          </div>
          {sel &&
            L(mine)
              .filter((x) => (x.field || "General") === sel)
              .map((x) => (
                <div key={x.id} className="card row">
                  {x.title}
                  <button className="x" onClick={() => del(x.id)}>
                    ✕
                  </button>
                </div>
              ))}
        </>
      )}
      {add && (
        <Modal onClose={() => setAdd(false)}>
          <h3>Add {book ? "a book" : "a paper"}</h3>
          <input
            placeholder="Title"
            onChange={(e) => setF({ ...f, title: e.target.value })}
          />
          <input
            placeholder="Author"
            onChange={(e) => setF({ ...f, author: e.target.value })}
          />
          {!book && (
            <input
              placeholder="Field (AI/ML, Cyber Security, Data Science…)"
              onChange={(e) => setF({ ...f, field: e.target.value })}
            />
          )}
          <button
            className="pill"
            style={{ width: "100%" }}
            onClick={async () => {
              await api("/items", { method: "POST", body: { ...f, kind } });
              setAdd(false);
              setF({});
              rl();
            }}
          >
            Add
          </button>
        </Modal>
      )}
    </div>
  );
}

function AllPlaylists({ title, path }: { title: string; path: string }) {
  const [all] = useLoad(path);
  return (
    <>
      <SeeAllHead title={title} />
      {all ? <PlaylistCards list={L(all)} /> : <p role="status">Loading playlists<Dots /></p>}
    </>
  );
}

// Results already loaded: going back to them, or repeating a search, does not load them again.
// (CourseResults, courseResults, COURSE_RESULTS_MS are defined near the top of this file so Home shares them.)

export function Courses() {
  const navigate = useNavigate();
  const [sp, setSp] = useSearchParams();
  const initialQ = sp.get("q") || "";
  const initialExact = sp.get("exact") === "1";
  // Opened with "Choose another playlist": Back returns to that playlist. A new search clears it.
  const fromPlaylist = !!useLocation().state?.fromPlaylist;
  const [q, setQ] = useState(initialQ);
  const [suggestOpen, setSuggestOpen] = useState(false);
  const [activeIdx, setActiveIdx] = useState(-1);

  const [searchedTerm, setSearchedTerm] = useState("");
  const [searchBusy, setSearchBusy] = useState(false);
  const [searchPlaylists, setSearchPlaylists] = useState<any[]>([]);
  const [findError, setFindError] = useState("");
  const [correctedFrom, setCorrectedFrom] = useState("");
  const [searchReady, setSearchReady] = useState(true);

  const searchWrapRef = useRef<HTMLDivElement>(null);
  const searchSeqRef = useRef(0);
  const searchedUrlRef = useRef("");
  const [recent, setRecent] = useState<string[]>(getRecentSearches);

  const [allCourses] = useLoad("/courses?all=1");
  const [mine] = useLoad("/my-playlists");
  const [started] = useLoad("/continue-learning");
  const [popular] = useLoad("/popular-playlists");

  // Google-style text suggestions built purely from cached courses & playlists
  const suggestions = useMemo(() => {
    const needle = q.trim().toLowerCase();
    if (!needle) return [] as string[];

    const seen = new Set<string>();
    const pool: string[] = [];
    const pushTitle = (raw: unknown) => {
      const clean = String(raw || "").trim();
      if (!clean) return;
      const key = clean.toLowerCase();
      if (seen.has(key)) return;
      seen.add(key);
      pool.push(clean);
    };

    L(allCourses).forEach((c: any) => pushTitle(c.title));
    L(started).forEach((p: any) => pushTitle(p.title));
    L(mine).forEach((p: any) => {
      pushTitle(p.course_title);
      pushTitle(p.title);
    });
    L(popular).slice(0, 8).forEach((p: any) => pushTitle(p.title));

    return pool
      .filter((t) => t.toLowerCase().includes(needle))
      .sort((a, b) => {
        const aStarts = a.toLowerCase().startsWith(needle) ? 0 : 1;
        const bStarts = b.toLowerCase().startsWith(needle) ? 0 : 1;
        if (aStarts !== bStarts) return aStarts - bStarts;
        return a.length - b.length;
      })
      .slice(0, 7);
  }, [q, allCourses, started, mine, popular]);

  // Previous searches come first, like on YouTube; an empty bar shows only them.
  const options = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const past = recent.filter((t) => t.toLowerCase().includes(needle)).slice(0, needle ? 5 : 8);
    const seen = new Set(past.map((t) => t.toLowerCase()));
    return [
      ...past.map((text) => ({ text, past: true })),
      ...suggestions.filter((t) => !seen.has(t.toLowerCase())).map((text) => ({ text, past: false })),
    ].slice(0, 8);
  }, [q, recent, suggestions]);

  useEffect(() => {
    const onDown = (e: MouseEvent) => {
      if (searchWrapRef.current && !searchWrapRef.current.contains(e.target as Node)) {
        setSuggestOpen(false);
        setActiveIdx(-1);
      }
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, []);

  const runCourseSearch = async (raw: string, exact = false) => {
    const term = raw.trim();
    if (!term) return;
    const seq = ++searchSeqRef.current;
    // The address keeps the search, so Back from a playlist returns to these results.
    const key = `${term.toLowerCase()}|${exact}`;
    searchedUrlRef.current = key;
    if (sp.get("q") !== term || (sp.get("exact") === "1") !== exact) setSp(exact ? { q: term, exact: "1" } : { q: term }, { replace: true });

    setSuggestOpen(false);
    setActiveIdx(-1);
    setFindError("");
    const show = (r: CourseResults) => {
      setSearchedTerm(r.search);
      setCorrectedFrom(r.corrected_from || "");
      setSearchReady(r.ready);
      setSearchPlaylists(L(r.playlists));
      addRecentSearch(r.search);
      setRecent(getRecentSearches());
    };
    const loaded = courseResults.get(key);
    if (loaded && Date.now() - loaded.at < COURSE_RESULTS_MS) {
      setSearchBusy(false);
      show(loaded);
      return;
    }
    setSearchedTerm(term);
    setSearchBusy(true);
    setSearchPlaylists([]);
    setCorrectedFrom("");
    setSearchReady(true);

    try {
      const r = await api<CourseResults>("/courses/search", {
        method: "POST",
        body: { q: term, exact },
      });
      if (r.ready) {
        const cached = { ...r, at: Date.now() };
        courseResults.set(key, cached);
        courseResults.set(`${r.search.trim().toLowerCase()}|${exact}`, cached);
      }
      if (seq !== searchSeqRef.current) return;
      show(r);
    } catch (x: any) {
      if (seq === searchSeqRef.current) {
        setFindError(x?.message || "Search failed");
      }
    } finally {
      if (seq === searchSeqRef.current) {
        setSearchBusy(false);
      }
    }
  };

  const clearSearch = () => {
    searchSeqRef.current++;
    searchedUrlRef.current = "";
    setSp({}, { replace: true });
    setSearchBusy(false);
    setSearchedTerm("");
    setSearchPlaylists([]);
    setCorrectedFrom("");
    setFindError("");
  };

  // Before the first paint, so results that are already loaded appear at once.
  useLayoutEffect(() => {
    const term = initialQ.trim();
    if (term && searchedUrlRef.current !== `${term.toLowerCase()}|${initialExact}`) {
      setQ(initialQ);
      void runCourseSearch(initialQ, initialExact);
    }
  }, [initialQ, initialExact]);

  // An opened collection folder gets the whole page, like a folder in Books.
  if (sp.get("collection"))
    return (
      <div className="courses-page">
        <CollectionFolders />
      </div>
    );

  const see = sp.get("see");
  if (see === "saved" || see === "book" || see === "popular" || see === "watching")
    return (
      <div className="courses-page">
        {see === "book" ? (
          <BookRow full />
        ) : see === "popular" ? (
          <AllPlaylists key={see} title="Popular playlists" path="/popular-playlists?all=1" />
        ) : see === "watching" ? (
          <AllPlaylists key={see} title="Continue watching" path="/continue-learning?all=1" />
        ) : (
          <>
            <SeeAllHead title="My Personal Collection" />
            <CollectionFolders />
          </>
        )}
      </div>
    );

  return (
    <div className="courses-page">
      <div className="page-head">
        <h1>Courses</h1>
        <p>
          Browse courses, explore video playlists, and save favorites to your
          collection.
        </p>
      </div>

      {/* Google-style cached autocomplete search bar */}
      <div className="courses-search-wrap" ref={searchWrapRef}>
        <form
          className="search courses-search-form"
          onSubmit={(e) => {
            e.preventDefault();
            void runCourseSearch(q);
          }}
        >
          <input
            value={q}
            placeholder="Type any subject, for example compiler design"
            aria-label="Search courses and subjects"
            aria-expanded={suggestOpen && options.length > 0}
            aria-autocomplete="list"
            onFocus={() => setSuggestOpen(true)}
            onChange={(e) => {
              const val = e.target.value;
              setQ(val);
              setActiveIdx(-1);
              setSuggestOpen(true);
              if (!val.trim()) clearSearch();
            }}
            onKeyDown={(e) => {
              if (!suggestOpen || options.length === 0) return;
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setActiveIdx((i) => (i + 1) % options.length);
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setActiveIdx((i) => (i <= 0 ? options.length - 1 : i - 1));
              } else if (e.key === "Escape") {
                setSuggestOpen(false);
                setActiveIdx(-1);
              } else if (e.key === "Enter" && activeIdx >= 0) {
                e.preventDefault();
                const chosen = options[activeIdx].text;
                setQ(chosen);
                void runCourseSearch(chosen);
              }
            }}
          />
          {q ? (
            <button
              type="button"
              className="search-clear"
              aria-label="Clear search"
              onClick={() => {
                setQ("");
                setActiveIdx(-1);
                setSuggestOpen(false);
                clearSearch();
              }}
            >
              ×
            </button>
          ) : (
            <span>🔍</span>
          )}
        </form>

        {suggestOpen && options.length > 0 && (
          <div className="courses-suggest" role="listbox" aria-label="Course suggestions">
            {options.map(({ text, past }, idx) => (
              <div key={text} className="courses-suggest__row" onMouseDown={(e) => e.preventDefault()}>
                <button
                  type="button"
                  role="option"
                  aria-selected={idx === activeIdx}
                  className={`courses-suggest__item${idx === activeIdx ? " is-active" : ""}`}
                  onClick={() => {
                    setQ(text);
                    void runCourseSearch(text);
                  }}
                >
                  <Icon n={past ? "clock" : "search"} s={15} />
                  <span>{text}</span>
                </button>
                {past && (
                  <button
                    type="button"
                    className="search-clear"
                    aria-label={`Remove ${text} from your recent searches`}
                    onClick={() => {
                      removeRecentSearch(text);
                      setRecent(getRecentSearches());
                      setActiveIdx(-1);
                    }}
                  >
                    ×
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* A search takes over the page; clearing it brings the other sections back */}
      {searchedTerm ? (
        <section className="courses-search-res" aria-label="Search results">
          <div className="courses-sec-head">
            <h2>{correctedFrom ? "Showing results for" : "Search results for"} “{searchedTerm}”</h2>
            {!searchBusy && searchPlaylists.length > 0 && (
              <span className="courses-search-count">
                {searchPlaylists.length} playlist{searchPlaylists.length === 1 ? "" : "s"}
              </span>
            )}
          </div>
          {fromPlaylist && (
            <div className="playlist-nav-acts">
              <button type="button" className="pill sm nt-back-btn" onClick={() => navigate(-1)}>
                Back
              </button>
            </div>
          )}
          {correctedFrom && (
            <p className="courses-search-status">
              Search instead for{" "}
              <button type="button" className="pill alt sm" onClick={() => void runCourseSearch(correctedFrom, true)}>
                {correctedFrom}
              </button>
            </p>
          )}
          <Err e={findError} />
          {searchBusy ? (
            <p className="courses-search-status" role="status">
              Finding playlists for “{searchedTerm}”<Dots />
            </p>
          ) : searchPlaylists.length > 0 ? (
            <PlaylistCards list={searchPlaylists} />
          ) : !findError ? (
            <p className="courses-search-status">
              {searchReady
                ? `No playlists found for “${searchedTerm}”.`
                : `No saved playlists for “${searchedTerm}” yet. Please try again later.`}
            </p>
          ) : null}
        </section>
      ) : (
        <>
          {/* 1. My Personal Collection */}
          <CollectionFolders oneRow />

          {/* 2. Continue watching */}
          <div className="courses-sec-head">
            <h2>Continue watching</h2>
            {L(started).length > 0 && (
              <Link className="pill alt sm" to="/courses?see=watching">
                See all
              </Link>
            )}
          </div>
          {L(started).length > 0 ? (
            <TwoRows list={L(started)} />
          ) : (
            <div className="card c">
              <p style={{ margin: 0, color: "var(--ink2)" }}>
                Playlists you start watching will appear here.
              </p>
            </div>
          )}

          {/* 3. Because you saved */}
          <BookRow />

          {/* 4. Popular playlists */}
          {L(popular).length > 0 && (
            <>
              <div className="courses-sec-head">
                <h2>Popular playlists</h2>
                <Link className="pill alt sm" to="/courses?see=popular">
                  See all
                </Link>
              </div>
              <TwoRows list={L(popular)} />
            </>
          )}
        </>
      )}
    </div>
  );
}

export function Course() {
  const { id } = useParams(),
    navigate = useNavigate(),
    [params, setParams] = useSearchParams(),
    [d, reload] = useLoad("/courses/" + id),
    [pl, setPl] = useState<any>(null),
    [videoCount, setVideoCount] = useState<number | null>(null),
    [q, setQ] = useState("");
  const [qs, rl] = useLoad(
    pl
      ? `/playlists/${pl}/questions?q=${encodeURIComponent(q)}`
      : "/my-courses",
    [pl, q],
  );

  const [t, setT] = useState(""),
    [b, setB] = useState(""),
    [er, setEr] = useState(""),
    [all, setAll] = useState(false);

  const [questionFile, setQuestionFile] = useState<File | null>(null);
  const [courseMsg, setCourseMsg] = useState("");
  const [asking, setAsking] = useState(false);
  const multipart = useMultipartUpload();

  // The folder shows the course's own playlists; each topic searched inside it has its own list.
  const topic = params.get("topic");
  // Opened from a search: the heading is the search text and only its matching videos are listed.
  const search = params.get("search");
  const [removeSlot, setRemoveSlot] = useState<HTMLElement | null>(null);
  // The clicked card already describes the playlist, so its videos load without waiting for the course.
  const { state } = useLocation();
  const clicked = state?.playlist;
  // "Choose another playlist" notes the address of the playlist it was pressed in, so Back can return to it.
  const cameFrom: string | undefined = state?.cameFrom;
  const waiting = String(d?.course?.id) !== id && clicked && clicked.id === Number(params.get("playlist"));
  const topics = [...new Set<string>(L(d?.playlists).flatMap((p) => p.topics ?? []))].sort();
  const hasVideos = L(d?.playlists).some((p) => p.youtube_playlist_id && p.is_main);
  const show = (next: { topic?: string | null; playlist?: number }, from = cameFrom) => {
    const q: Record<string, string> = {};
    if (next.topic) q.topic = next.topic;
    if (next.playlist) q.playlist = String(next.playlist);
    setCourseMsg("");
    setParams(q, { replace: true, state: next.playlist ? undefined : { cameFrom: from } });
  };
  // Placeholder search links are hidden once real playlists exist.
  // The 12 most viewed, plus any the student has watched or has open.
  const playlists = (waiting
    ? [{ ...clicked, title: clicked.playlist_title || clicked.title, youtube_playlist_id: clicked.youtube_playlist_id || "clicked" }]
    : L(d?.playlists))
    .filter((p) => !hasVideos || !/youtube\.com\/results/.test(p.url))
    .filter((p) => (topic ? p.topics?.includes(topic) : p.is_main !== false) || p.id === Number(params.get("playlist")))
    .filter((p, i) => i < 12 || p.watched_at || p.id === Number(params.get("playlist")));
  const selected = playlists.find((p) => p.id === pl);
  const [finding, setFinding] = useState(false);
  const findPlaylists = () => {
    setFinding(true);
    setCourseMsg("");
    api("/courses/discover", { method: "POST", body: { q: d.course.title } })
      .then(() => { setPl(null); return reload(); })
      .catch((x: any) => setCourseMsg(x.message))
      .finally(() => setFinding(false));
  };

   // Nothing opens by itself: only a playlist the student picked (kept in the address).
  useEffect(() => {
    const wanted = Number(params.get("playlist"));
    const nextPl = playlists.some((x) => x.id === wanted) ? wanted : null;
    setPl(nextPl);
    if (!nextPl) setVideoCount(null);
  }, [d, id, params]);
  const lastWatched = playlists.reduce((a: any, x: any) => (x.watched_at && (!a || x.watched_at > a.watched_at) ? x : a), null);

  // An older course with fewer playlists is topped up once, in the background.
  const toppedUp = useRef("");
  useEffect(() => {
    if (String(d?.course?.id) !== id || !d.needs_more || !hasVideos || search || toppedUp.current === id) return;
    toppedUp.current = id!;
    api("/courses/discover", { method: "POST", body: { q: d.course.title } }).then(reload).catch(() => {});
  }, [d, id]);

  // A course that has no playlists yet gets them as soon as it is opened.
  const searched = useRef("");
  useEffect(() => {
    if (String(d?.course?.id) !== id || hasVideos || search || searched.current === id) return;
    searched.current = id!;
    findPlaylists();
  }, [d, id]);

  const open = !!selected?.youtube_playlist_id && !selected.unavailable;
  const player = useRef<HTMLDivElement>(null);
  const choose = (playlistId: number) => {
    show({ topic, playlist: playlistId });
    player.current?.scrollIntoView({ behavior: "smooth" });
  };

  const ask = async () => {
    if (!pl || asking) return;

    setAsking(true);
    setEr("");

    try {
      if (questionFile && questionFile.size > 20 * 1024 * 1024) {
        validateMultipartFile(questionFile, "lecture_notes");

        const uploaded = await multipart.upload(questionFile, "lecture_notes");

        await api(`/playlists/${pl}/questions`, {
          method: "POST",
          body: {
            title: t,
            body: b,
            file_id: uploaded.fileId,
          },
        });
      } else if (questionFile) {
        const form = new FormData();
        form.append("title", t);
        form.append("body", b);
        form.append("file", questionFile);

        await api(`/playlists/${pl}/questions`, {
          method: "POST",
          form,
        });
      } else {
        await api(`/playlists/${pl}/questions`, {
          method: "POST",
          body: { title: t, body: b },
        });
      }

      setT("");
      setB("");
      setQuestionFile(null);
      setEr("");
      rl();
    } catch (x: any) {
      setEr(x.message);
    } finally {
      setAsking(false);
    }
  };

    const related = L(d?.related);
  const questions = L(qs).filter((x) => x.snippet !== undefined);
  const totalVideos = videoCount ?? selected?.lesson_count ?? null;

  return (
    <div className="courses-page">
      <div className="page-hero">
        <div className="fd-hero__lead">
          <div className="page-hero__info">
            <h1>{open ? search || selected.title : d?.course?.title || "Course"}</h1>
            <p>
              {open
                ? totalVideos !== null
                  ? `${totalVideos} ${totalVideos === 1 ? "video" : "videos"}`
                  : "Playlist videos"
                : d?.course?.description ||
                  "Select a playlist to explore Q&A and related study topics."}
            </p>
            {open && search && <p>From the YouTube playlist “{selected.title}” by {selected.creator}</p>}
          </div>
        </div>

        <div className="page-hero__actions">
          {open && (
            <CollectionButton key={selected.id} playlistId={selected.id} playlistTitle={search || selected.title} search={search} removeSlot={removeSlot} onChanged={setCourseMsg} />
          )}
        </div>
      </div>

      {open && (
        <div className="playlist-nav-acts">
          <button type="button" className="pill sm nt-back-btn" onClick={() => navigate(-1)}>
            Back
          </button>
          <button
            type="button"
            className="pill alt sm"
            onClick={() => search ? navigate(`/courses?q=${encodeURIComponent(search)}&exact=1`, { state: { fromPlaylist: true } }) : show({ topic }, params.toString())}
          >
            Choose another playlist
          </button>
          <span ref={setRemoveSlot} style={{ display: "contents" }} />
        </div>
      )}

      {courseMsg && (
        <p className="okmsg" role="status">
          {courseMsg}
        </p>
      )}

      <div ref={player} style={{ scrollMarginTop: 90 }}>
        {open && (
          <>
            <Lectures
              key={selected.id}
              playlistId={selected.id}
              onCount={setVideoCount}
              search={search}
              video={params.get("video")}
              question={Number(params.get("question")) || null}
              comment={Number(params.get("comment")) || null}
              target={params.get("reply") ? `reply-${params.get("reply")}` : params.get("answer") ? `answer-${params.get("answer")}` : null}
            />
          </>
        )}
      </div>

      {!open && (
        <>
      {(cameFrom || topics.length > 0) && (
        <div className="playlist-nav-acts">
          {cameFrom && (
            <button type="button" className="pill sm nt-back-btn" onClick={() => setParams(cameFrom, { replace: true })}>
              Back
            </button>
          )}
          {topics.length > 0 && (<>
          <b>Topics: </b>
          <button className={topic ? "pill alt sm" : "pill sm"} onClick={() => show({})}>Whole course</button>
          {topics.map((t) => (
            <button key={t} className={topic === t ? "pill sm" : "pill alt sm"} style={{ textTransform: "capitalize" }} onClick={() => show({ topic: t })}>
              {t}
            </button>
          ))}
          </>)}
        </div>
      )}
      <h2 style={{ textTransform: topic ? "capitalize" : undefined }}>
        {topic ? `${d?.course?.title} › ${topic}` : "Choose a playlist"}
      </h2>

      {d?.course && !hasVideos && (
        <button className="pill sm" disabled={finding} onClick={findPlaylists}>
          {finding ? <>Finding playlists<Dots /></> : "Find playlists on YouTube"}
        </button>
      )}

      {playlists.length ? (
        <div className="playlist-grid playlist-grid--small">
          {playlists.map((p) => (
            <div
              key={p.id}
              role="button"
              tabIndex={0}
              className={"playlist-card" + (p.id === pl ? " on" : "")}
              onClick={() => choose(p.id)}
              onKeyDown={(e) =>
                (e.key === "Enter" || e.key === " ") && choose(p.id)
              }
            >
              <div className="playlist-card__top">
                <span>▶ {p.id === pl ? "Selected" : p.id === lastWatched?.id ? "Last watched" : "Playlist"}</span>
                {p.lesson_count ? <span>{p.lesson_count} lessons</span> : null}
              </div>

              {p.thumbnail_url && <img src={p.thumbnail_url} alt="" style={{ width: "100%", borderRadius: 8 }} />}
              <b>{p.title || "Course Playlist"}</b>
              {p.description && <small>{p.description.slice(0, 120)}</small>}
              {p.unavailable && <small>No longer available on YouTube</small>}

              <small style={{ color: "var(--ink2)" }}>
                by {p.creator || "Instructor"}
              </small>

{p.view_count ? <small>{views(p.view_count)}</small> : null}
            </div>
          ))}
        </div>
      ) : (
        <div className="card c">
          <p style={{ margin: 0, color: "var(--ink2)" }}>
            No playlists available yet.
          </p>
        </div>
      )}

      {related.length > 0 && (
        <>
          <div className="section-head">
            <h2>Related Topics</h2>

            {related.length > 3 && (
              <button className="pill alt sm" onClick={() => setAll(!all)}>
                {all ? "Show less" : `View all (${related.length})`}
              </button>
            )}
          </div>

          <div className="topic-chips">
            {related.slice(0, all ? related.length : 3).map((r) => (
              <span key={r.topic} className="topic-chip">
                {r.topic}
              </span>
            ))}
          </div>
        </>
      )}

      {pl && (
        <>
      <h2>Q&amp;A</h2>

      <Search v={q} set={setQ} ph="Search earlier questions…" />

      {questions.length ? (
        questions.map((x) => (
          <Link key={x.id} to={"/questions/" + x.id} className="card">
            <b style={{ fontSize: 16 }}>{x.title}</b>

            <p
              style={{ margin: "6px 0 0", color: "var(--ink2)", fontSize: 14 }}
            >
              {x.snippet}
            </p>

            <div className="qa-meta">
              <span>Asked by {x.username}</span>
              <span className="badge">
                {x.answers} answer{x.answers === 1 ? "" : "s"}
              </span>
            </div>
          </Link>
        ))
      ) : (
        <div className="card c">
          <p style={{ margin: 0, color: "var(--ink2)" }}>
            No questions yet for this playlist. Ask the first one below!
          </p>
        </div>
      )}

      <div className="card" style={{ marginTop: 18 }}>
        <h3 style={{ marginTop: 0 }}>Ask a Question</h3>

        <input
          placeholder="Question title"
          value={t}
          onChange={(e) => setT(e.target.value)}
        />

        <textarea
          rows={3}
          placeholder="Describe your doubt…"
          value={b}
          onChange={(e) => setB(e.target.value)}
        />

        <label className="pill alt sm">
          Attach a document
          <input
            type="file"
            accept=".pdf,.txt,.md,application/pdf,text/plain,text/markdown"
            onChange={(e) => {
              setQuestionFile(e.target.files?.[0] ?? null);
              e.currentTarget.value = "";
            }}
          />
        </label>

        {questionFile && <small>{questionFile.name}</small>}

        <MultipartUploadStatus
          progress={multipart.progress}
          paused={multipart.paused}
          onPause={multipart.pause}
          onResume={multipart.resume}
          onCancel={() => {
            void multipart
              .cancel()
              .catch((e) =>
                setEr(
                  e instanceof Error ? e.message : "Could not cancel upload",
                ),
              );
          }}
        />

        <Err e={er} />

        <button
          className="pill"
          style={{ width: "100%" }}
          disabled={asking || !t.trim() || !b.trim() || !pl}
          onClick={ask}
        >
          {asking ? "Posting…" : "Post Question"}
        </button>
      </div>
        </>
      )}
        </>
      )}
    </div>
  );
}

/** Old question links (e.g. notifications) open the lecture where the question was asked. */
export function Question() {
  const { id } = useParams(),
    [d] = useLoad("/questions/" + id);
  const q = d?.question;
  if (!q) return <p role="status">Opening the question…</p>;
  const video = q.video_id ? `&video=${encodeURIComponent(q.video_id)}` : "";
  return <Navigate replace to={`/courses/${q.course_id}?playlist=${q.playlist_id}${video}&question=${q.id}`} />;
}

export function Messages() {
  const [tab, setTab] = useState("in"),
    [dir, setDir] = useState("to"),
    [inbox] = useLoad("/inbox", [tab]);
  const [to, rt] = useLoad("/requests?dir=to", [tab, dir]),
    [from, rf] = useLoad("/requests?dir=from", [tab, dir]);
  const [q, setQ] = useState(""),
    [us, setUs] = useState<any[]>([]);
  const [busyId, setBusyId] = useState<string | number | null>(null);
  const multipart = useMultipartUpload();
  const act = (id: string | number, action: string) =>
    api("/requests/" + id, { method: "PATCH", body: { action } }).then(() => {
      rt();
      rf();
    });
  const send = async (
    id: string | number,
    kind: "book" | "paper",
    ev: React.ChangeEvent<HTMLInputElement>,
  ) => {
    const file = ev.target.files?.[0];
    ev.target.value = "";
    if (!file) return;
    setBusyId(id);
    try {
      if (file.size > 20 * 1024 * 1024) {
        const category: MultipartCategory =
          kind === "book" ? "textbook" : "paper";
        validateMultipartFile(file, category);
        const uploaded = await multipart.upload(file, category);
        await api(`/requests/${id}/send`, {
          method: "POST",
          body: { file_id: uploaded.fileId },
        });
      } else {
        const form = new FormData();
        form.append("file", file);
        await api(`/requests/${id}/send`, { method: "POST", form });
      }
      rt();
      rf();
      alert("File sent");
    } catch (e: any) {
      alert(e.message);
    } finally {
      setBusyId(null);
    }
  };
  const rate = (id: string | number, right: boolean) => {
    if (
      !window.confirm(
        right
          ? "Mark this file as the RIGHT resource? The sender earns points and you cannot undo this."
          : "Mark this file as the WRONG resource? The sender loses points and you cannot undo this.",
      )
    )
      return;
    api(`/requests/${id}/rate`, { method: "POST", body: { right } })
      .then(rf)
      .catch((e: any) => alert(e.message));
  };
  const sendSaved = (id: string | number) =>
    api(`/requests/${id}/send`, { method: "POST" })
      .then(() => {
        rt();
        alert("File sent");
      })
      .catch((e: any) => alert(e.message));
  const list = dir === "to" ? L(to) : L(from);
  return (
    <div>
      <h1>Messages</h1>
      <MultipartUploadStatus
        progress={multipart.progress}
        paused={multipart.paused}
        onPause={multipart.pause}
        onResume={multipart.resume}
        onCancel={() => {
          void multipart
            .cancel()
            .catch((e: unknown) =>
              alert(e instanceof Error ? e.message : "Could not cancel upload"),
            );
        }}
      />
      <Search
        v={q}
        set={(v) => {
          setQ(v);
          if (v.length > 1)
            api("/users/search?q=" + encodeURIComponent(v)).then(setUs);
        }}
        ph="Type a username or mail address"
      />
      {q &&
        L(us).map((u) => (
          <Link
            key={u.id}
            to={"/chat/" + u.id}
            state={{ name: u.username }}
            className="card row"
            style={{ color: "inherit", textDecoration: "none" }}
          >
            <Av n={u.username} />
            {u.username}
          </Link>
        ))}
      <div className="row2">
        <button
          className={"pill" + (tab === "in" ? "" : " alt")}
          onClick={() => setTab("in")}
        >
          Inbox
        </button>
        <button
          className={"pill" + (tab === "req" ? "" : " alt")}
          onClick={() => setTab("req")}
        >
          Requests
        </button>
      </div>
      {tab === "in" ? (
        L(inbox).map((m) => (
          <Link
            key={m.partner_id}
            to={"/chat/" + m.partner_id}
            state={{ name: m.username }}
            className="row"
            style={{
              color: "inherit",
              textDecoration: "none",
              margin: "14px 0",
            }}
          >
            <Av n={m.username} />
            <div style={{ flex: 1 }}>
              <div className="row">
                <b>{m.username}</b>
                <b>{ago(m.created_at)}</b>
              </div>
              <small>{m.attachment ? "Sent an attachment" : m.body}</small>
            </div>
          </Link>
        ))
      ) : (
        <>
          <div className="cap">
            <button
              className={dir === "to" ? "on" : ""}
              onClick={() => setDir("to")}
            >
              To Me
            </button>
            <button
              className={dir === "from" ? "on" : ""}
              onClick={() => setDir("from")}
            >
              From Me
            </button>
          </div>
          {list.map((x) => (
            <div
              key={x.id}
              className="row"
              style={{ margin: "14px 0", alignItems: "flex-start" }}
            >
              <Av n={x.username} />
              <div style={{ flex: 1 }}>
                <div className="row">
                  <b>{x.username}</b>
                  <b>{ago(x.created_at)}</b>
                </div>
                <small>
                  "{x.title}" · {x.status}
                </small>
                <br />
                {dir === "to" && x.status === "pending" && (
                  <>
                    <button
                      className="pill sm"
                      onClick={() => act(x.id, "accept")}
                    >
                      Accept
                    </button>
                    <button
                      className="pill alt sm"
                      onClick={() => act(x.id, "reject")}
                    >
                      Reject
                    </button>
                  </>
                )}
                {dir === "to" && x.status === "accepted" && (
                  <>
                    {x.has_stored_file && (
                      <button
                        className="pill sm"
                        disabled={busyId === x.id || multipart.busy}
                        onClick={() => sendSaved(x.id)}
                      >
                        Send my saved file
                      </button>
                    )}
                    <label
                      className={"pill sm" + (x.has_stored_file ? " alt" : "")}
                    >
                      {x.has_stored_file
                        ? "Send a different file"
                        : "Send file"}
                      <input
                        type="file"
                        hidden
                        disabled={busyId === x.id || multipart.busy}
                        onChange={(ev) => {
                          void send(x.id, x.kind, ev);
                        }}
                      />
                    </label>
                  </>
                )}
                {dir === "from" &&
                  (x.status === "pending" || x.status === "accepted") && (
                    <button
                      className="pill sm"
                      onClick={() => act(x.id, "cancel")}
                    >
                      Cancel Request
                    </button>
                  )}
                {dir === "from" && x.status === "sent" && (
                  <>
                    <button
                      className="pill sm"
                      onClick={() =>
                        api(`/requests/${x.id}/save`, { method: "POST" })
                          .then(() => alert("Saved to your collection"))
                          .catch((e: any) => alert(e.message))
                      }
                    >
                      Save
                    </button>
                    <button
                      className="pill sm"
                      onClick={() => rate(x.id, true)}
                    >
                      Right resource
                    </button>
                    <button
                      className="pill alt sm"
                      onClick={() => rate(x.id, false)}
                    >
                      Wrong resource
                    </button>
                  </>
                )}
              </div>
            </div>
          ))}
        </>
      )}
    </div>
  );
}

export function Chat({ me }: { me: any }) {
  const { uid } = useParams(),
    { state } = useLocation(),
    [ms, rl] = useLoad("/messages/" + uid),
    [t, setT] = useState(""),
    [er, setEr] = useState("");
  const [busy, setBusy] = useState(false);
  const multipart = useMultipartUpload();
  useEffect(() => {
    const i = setInterval(rl, 4000);
    return () => clearInterval(i);
  }, [uid]);
  const send = async (file?: File) => {
    if (busy) return;
    setBusy(true);
    try {
      if (file && file.size > 20 * 1024 * 1024) {
        const category: MultipartCategory = /\.zip$/i.test(file.name)
          ? "source_archive"
          : /\.(pptx?)$/i.test(file.name)
            ? "presentation"
            : /^video\//i.test(file.type)
              ? "video"
              : "lecture_notes";
        validateMultipartFile(file, category);
        const uploaded = await multipart.upload(file, category);
        await api("/messages/" + uid, {
          method: "POST",
          body: { body: t, file_id: uploaded.fileId },
        });
      } else if (file) {
        const form = new FormData();
        form.append("file", file);
        if (t) form.append("body", t);
        await api("/messages/" + uid, { method: "POST", form });
      } else {
        await api("/messages/" + uid, { method: "POST", body: { body: t } });
      }
      setT("");
      setEr("");
      rl();
    } catch (x: any) {
      setEr(x.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div>
      <div className="row">
        <Back />
        <Av n={state?.name} />
        <h2 style={{ flex: 1, textAlign: "left" }}>{state?.name || "Chat"}</h2>
        <button
          className="pill alt sm"
          onClick={() =>
            api("/blocks/" + uid, { method: "POST" }).then(() =>
              alert("Blocked"),
            )
          }
        >
          Block
        </button>
      </div>
      {L(ms).map((m) => (
        <div
          key={m.id}
          className={"msg" + (m.sender_id === me?.id ? " me" : "")}
        >
          {m.body}
          {m.attachment && (
            <>
              <br />
              <a href={m.attachment} target="_blank" rel="noreferrer">
                📎 Attachment
              </a>
            </>
          )}
          <br />
          <small>{new Date(m.created_at).toLocaleString()}</small>
        </div>
      ))}
      <MultipartUploadStatus
        progress={multipart.progress}
        paused={multipart.paused}
        onPause={multipart.pause}
        onResume={multipart.resume}
        onCancel={() => {
          void multipart
            .cancel()
            .catch((x: unknown) =>
              setEr(x instanceof Error ? x.message : "Could not cancel upload"),
            );
        }}
      />
      <Err e={er} />
      <input
        value={t}
        placeholder="Message"
        onChange={(e) => setT(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && send()}
      />
      <div className="row">
        <button
          className="pill sm"
          disabled={busy || (!t.trim() && !multipart.busy)}
          onClick={() => send()}
        >
          Send
        </button>
        <label className="pill alt sm">
          📎 Attach
          <input
            type="file"
            hidden
            disabled={busy}
            onChange={(ev) => {
              const file = ev.target.files?.[0];
              if (!file) return;
              ev.target.value = "";
              void send(file);
            }}
          />
        </label>
      </div>
    </div>
  );
}

/* ---------- AI assistant ---------- */
export function Assistant() {
  const [h, setH] = useState<{ role: string; content: string }[]>([]),
    [t, setT] = useState(""),
    [busy, setBusy] = useState(false);
  const ask = async () => {
    const hist = h,
      question = t;
    setH([...h, { role: "user", content: question }]);
    setBusy(true);
    setT("");
    try {
      const { answer } = await api("/ai", {
        method: "POST",
        body: { question, history: hist },
      });
      setH((x) => [...x, { role: "assistant", content: answer }]);
    } catch (e: any) {
      setH((x) => [...x, { role: "assistant", content: e.message }]);
    }
    setBusy(false);
  };
  return (
    <div>
      <h1>🤖 Study Assistant</h1>
      <p className="c">
        <small>AI answers may be inaccurate.</small>
      </p>
      {h.map((m, i) => (
        <div key={i} className={"msg" + (m.role === "user" ? " me" : "")}>
          {m.content}
        </div>
      ))}
      {busy && <p className="c">Thinking<Dots /></p>}
      <input
        value={t}
        placeholder="Explain Tchebysheff’s theorem…"
        onChange={(e) => setT(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && t && !busy && ask()}
      />
      <div className="row">
        <button className="pill sm" disabled={busy || !t} onClick={ask}>
          Ask
        </button>
        <button className="pill alt sm" onClick={() => setH([])}>
          Clear
        </button>
      </div>
    </div>
  );
}

/* ---------- Settings ---------- */

export function Settings({ me, setMe }: { me: any; setMe: (profile: any) => void }) {
  const [m, setM] = useState<string | null>(null);

  const [f, setF] = useState<any>({});

  const [msg, setMsg] = useState("");

  const [err, setErr] = useState("");

  const [bl, setBl] = useState<any[] | null>(null);

  const [cn, setCn] = useState<any[] | null>(null);

  const [listError, setListError] = useState("");

  const [listLoading, setListLoading] = useState(false);

  const [currentTheme, setCurrentTheme] = useState(getSavedThemeId());
  const [timezoneDraft, setTimezoneDraft] = useState(me?.timezone || "Asia/Dhaka");
  const [timezoneSaving, setTimezoneSaving] = useState(false);

  useEffect(() => {
    if (m !== "blk" && m !== "conn") return;

    setListLoading(true);

    setListError("");

    api(m === "blk" ? "/blocks" : "/connections")
      .then((data: any) => (m === "blk" ? setBl(data) : setCn(data)))

      .catch((e: any) => setListError(e.message))

      .finally(() => setListLoading(false));
  }, [m]);

  const close = () => {
    setM(null);

    setMsg("");

    setErr("");

    setF({});

    setListError("");
  };

  const submit = (path: string) => {
    setMsg("");

    setErr("");

    return api(path, { method: "POST", body: f })
      .then((d: any) => {
        if (path === "/me/password") {
          setMsg("Password updated, please sign in again.");

          window.setTimeout(() => logout(), 600);

          return;
        }

        setMsg(
          d?.needs_code
            ? "A verification code was sent to the new e-mail. Enter it below to confirm."
            : "Updated!",
        );
      })

      .catch((e: any) => setErr(e.message));
  };

  const pickTheme = async (themeDef: ThemeDefinition) => {
    applyTheme(themeDef.id);

    setCurrentTheme(themeDef.id);

    setMsg("");

    setErr("");

    try {
      const updated = await api("/me", {
        method: "PATCH",

        body: { theme: themeDef.mode },
      });

      setMe(updated);

      setMsg("Theme updated.");
    } catch {
      setMsg("Theme applied locally. Server preference could not be saved.");
    }
  };

  const saveTimezone = async () => {
    if (!timezoneDraft || timezoneSaving) return;
    setTimezoneSaving(true);
    setMsg("");
    setErr("");
    try {
      const updated = await api("/me", { method: "PATCH", body: { timezone: timezoneDraft } });
      setMe(updated);
      setMsg(`Timezone set to ${updated.timezone}.`);
    } catch (e: any) {
      setErr(e?.message || "Could not update timezone.");
    } finally {
      setTimezoneSaving(false);
    }
  };

  const rows = [
    ["timezone", "◷", "Timezone", `Streak day starts in ${me?.timezone || "Asia/Dhaka"}`],

    ["theme", "🎨", "Theme & Color Palette", "Customize StudyPath colors"],

    ["pw", "🔒", "Change Password", "Update your login password securely"],

    [
      "mail",
      "✉️",
      "Change Mail Address",
      "Change or verify your registered email",
    ],

    ["conn", "👥", "My Connections", "Classmates and study buddies"],

    ["blk", "🚫", "Blocked Accounts", "Manage blocked users"],
  ];

  return (
    <div>
      <div className="page-head">
        <h1>Settings & Preferences</h1>

        <p>
          Manage themes, account credentials, and study network preferences.
        </p>
      </div>

      <div>
        {rows.map(([k, icon, title, desc]) => (
          <button key={k} className="set" onClick={() => {
            if (k === "timezone") setTimezoneDraft(me?.timezone || "Asia/Dhaka");
            setMsg("");
            setErr("");
            setM(k);
          }}>
            <div className="settings-row-content">
              <span className="settings-row-icon">{icon}</span>

              <div className="settings-row-info">
                <b>{title}</b>

                <span>{desc}</span>
              </div>
            </div>

            <span aria-hidden="true">›</span>
          </button>
        ))}
      </div>

      {m && (
        <Modal onClose={close}>
          {m === "timezone" && (
            <>
              <h3>Timezone preference</h3>
              <p>Streak days and daily tasks use your saved local timezone.</p>
              <label className="settings-timezone-field">
                Timezone
                <select value={timezoneDraft} onChange={e => setTimezoneDraft(e.target.value)}>
                  {Array.from(new Set([me?.timezone || "Asia/Dhaka", "UTC", ...TIME_ZONE_OPTIONS])).map(zone => (
                    <option key={zone} value={zone}>{zone}</option>
                  ))}
                </select>
              </label>
              <button type="button" className="pill" disabled={timezoneSaving || timezoneDraft === me?.timezone} onClick={() => void saveTimezone()}>
                {timezoneSaving ? <span>Saving<Dots /></span> : "Save timezone"}
              </button>
            </>
          )}

          {m === "theme" && (
            <>
              <h3>Choose Theme Palette</h3>

              <p className="theme-description">
                Select a comfortable color scheme for reading and focus.
              </p>

              <div className="theme-picker-grid">
                {THEMES.map((th) => {
                  const isActive = currentTheme === th.id;

                  return (
                    <button
                      key={th.id}
                      type="button"
                      className={`theme-option ${isActive ? "active" : ""}`}
                      onClick={() => pickTheme(th)}
                    >
                      {isActive && (
                        <span className="theme-check">✓ Active</span>
                      )}

                      <div
                        className="theme-swatch"
                        style={{
                          background: `linear-gradient(135deg, ${th.preview.bg1}, ${th.preview.bg2})`,
                        }}
                      >
                        <div
                          className="theme-swatch-dot"
                          style={{ background: th.preview.ink }}
                        />

                        <div
                          className="theme-swatch-dot"
                          style={{ background: th.preview.tile }}
                        />

                        <div
                          className="theme-swatch-dot"
                          style={{ background: th.preview.pill }}
                        />
                      </div>

                      <div className="theme-info">
                        <b>{th.name}</b>

                        <small>{th.tagline}</small>
                      </div>
                    </button>
                  );
                })}
              </div>
            </>
          )}

          {m === "pw" && (
            <>
              <h3>Change Password</h3>

              <input
                type="password"
                autoComplete="current-password"
                placeholder="Current password"
                onChange={(e) =>
                  setF({ ...f, current_password: e.target.value })
                }
              />

              <input
                type="password"
                autoComplete="new-password"
                placeholder="New password (8+ characters, letter, number, special character)"
                onChange={(e) => setF({ ...f, password: e.target.value })}
              />

              <input
                type="password"
                autoComplete="new-password"
                placeholder="Confirm new password"
                onChange={(e) => setF({ ...f, confirm: e.target.value })}
              />

              <button
                className="pill"
                style={{ width: "100%" }}
                onClick={() => submit("/me/password")}
              >
                Change Password
              </button>
            </>
          )}

          {m === "mail" && (
            <>
              <h3>Change Mail Address</h3>

              <input
                placeholder="New email address"
                onChange={(e) => setF({ ...f, email: e.target.value })}
              />

              <input
                placeholder="Confirm new email address"
                onChange={(e) => setF({ ...f, confirm: e.target.value })}
              />

              <button
                className="pill"
                style={{ width: "100%" }}
                onClick={() => submit("/me/email")}
              >
                Send Verification Code
              </button>

              <input
                placeholder="Verification code from the new email"
                onChange={(e) => setF({ ...f, code: e.target.value })}
              />

              <button
                className="pill alt"
                style={{ width: "100%" }}
                onClick={() => submit("/me/email/confirm")}
              >
                Confirm Email Change
              </button>
            </>
          )}

          {m === "conn" && (
            <>
              <h3>My Connections</h3>

              {listLoading ? (
                <p className="c">Loading connections<Dots /></p>
              ) : listError ? (
                <Err e={listError} />
              ) : L(cn).length ? (
                L(cn).map((u) => (
                  <div key={u.id} className="card row">
                    <Av n={u.full_name || u.username} />

                    <div style={{ flex: 1 }}>
                      <b>{u.full_name || u.username}</b>

                      <br />

                      <small>
                        @{u.username} · {u.status}
                      </small>
                    </div>
                  </div>
                ))
              ) : (
                <p className="c">No connections yet.</p>
              )}
            </>
          )}

          {m === "blk" && (
            <>
              <h3>Blocked Accounts</h3>

              {listLoading ? (
                <p className="c">Loading blocked accounts<Dots /></p>
              ) : listError ? (
                <Err e={listError} />
              ) : L(bl).length ? (
                L(bl).map((u) => (
                  <div key={u.id} className="card row">
                    <div>
                      <b>{u.full_name || u.username}</b>

                      <br />

                      <small>
                        @{u.username} · {u.status}
                      </small>
                    </div>

                    <button
                      className="pill sm"
                      onClick={async () => {
                        try {
                          await api("/blocks/" + u.id, { method: "DELETE" });

                          setBl(L(bl).filter((x) => x.id !== u.id));
                        } catch (e: any) {
                          setListError(e.message);
                        }
                      }}
                    >
                      Unblock
                    </button>
                  </div>
                ))
              ) : (
                <p className="c">No blocked accounts.</p>
              )}
            </>
          )}

          <Err e={err} />

          {msg && (
            <p className="okmsg" role="status">
              {msg}
            </p>
          )}
        </Modal>
      )}
    </div>
  );
}

/* ---------- Admin ---------- */

export function Admin() {
  const [rp, rl] = useLoad("/admin/reports"),
    [st] = useLoad("/admin/stats");

  const [c, setC] = useState(""),
    [msg, setMsg] = useState(""),
    [err, setErr] = useState("");

  const act = (id: string | number, action: string) => {
    setMsg("");

    setErr("");

    api("/admin/reports/" + id, { method: "POST", body: { action } })
      .then(() => {
        setMsg(
          `Report #${id} ${action === "remove" ? "removed" : "dismissed"}.`,
        );

        rl();
      })

      .catch((e: any) => setErr(e?.message || "Action failed"));
  };

  const addCourse = () => {
    const title = c.trim();

    if (!title) return;

    setMsg("");

    setErr("");

    api("/admin/courses", { method: "POST", body: { title } })
      .then(() => {
        setC("");

        setMsg(`Added course "${title}".`);
      })

      .catch((e: any) => setErr(e?.message || "Could not add course"));
  };

  return (
    <div>
      <div className="page-hero">
        <div className="page-hero__info">
          <h1>Administrator Panel</h1>

          <p>Review moderation reports and add courses to StudyPath.</p>
        </div>

        <Back />
      </div>

      {st?.users !== undefined && (
        <div className="admin-stats">
          <div className="card admin-stat">
            <b>{st.users}</b>

            <span>Users</span>
          </div>

          <div className="card admin-stat">
            <b>{st.questions}</b>

            <span>Questions</span>
          </div>

          <div className="card admin-stat">
            <b>{st.requests}</b>

            <span>Requests</span>
          </div>
        </div>
      )}

      <Err e={err} />

      {msg && (
        <p className="okmsg" role="status">
          {msg}
        </p>
      )}

      <h2>Moderation Queue</h2>

      {L(rp).length ? (
        L(rp).map((x) => (
          <div key={x.id} className="card">
            <b>
              {x.kind} #{x.target_id}
            </b>

            <p style={{ margin: "4px 0 0", opacity: 0.85 }}>{x.reason}</p>

            <div className="admin-actions">
              <button
                className="pill danger sm"
                onClick={() => act(x.id, "remove")}
              >
                Remove
              </button>

              <button
                className="pill alt sm"
                onClick={() => act(x.id, "dismiss")}
              >
                Dismiss
              </button>
            </div>
          </div>
        ))
      ) : (
        <div className="card c">
          <p style={{ margin: 0, opacity: 0.8 }}>
            No pending reports in the moderation queue.
          </p>
        </div>
      )}

      <h2>Add Course</h2>

      <div className="card">
        <div className="row">
          <input
            value={c}
            placeholder="Course title (e.g. Data Structures & Algorithms)"
            onChange={(e) => setC(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && addCourse()}
          />

          <button className="pill" disabled={!c.trim()} onClick={addCourse}>
            Add
          </button>
        </div>
      </div>
    </div>
  );
}