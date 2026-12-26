import { THEMES, applyTheme, getSavedThemeId } from "./themes";
import type { ThemeDefinition } from "./themes";
import React, { useState, useEffect, useRef } from "react";
import {
  Link,
  useParams,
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
import { BookRow, OneRow, PlaylistCards, views } from "./PlaylistRow";
import lampFinal from "./assets/lamp_final.png";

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
        {busy ? "Deleting…" : confirmLabel}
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
const Av = ({ n }: { n?: string }) => (
  <div className="av">
    {(n || "?").slice(0, 2).replace(/^./, (c) => c.toUpperCase())}
  </div>
);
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
const FLOW_STEPS = [
  {
    to: "/courses",
    label: "Find a course",
    sub: "Browse playlists & Q&A",
    paths: ["M22 10 12 5 2 10l10 5 10-5z", "M6 12v5c3 2 9 2 12 0v-5"],
  },
  {
    to: "/notes",
    label: "Organize notes",
    sub: "Notebooks & daily to-dos",
    paths: [
      "M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z",
      "M14 3v5h5",
      "M9 13h6",
      "M9 17h6",
    ],
  },
  {
    to: "/assistant",
    label: "Ask the AI",
    sub: "Explain a topic fast",
    center: true,
    paths: [
      "M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z",
      "M19 16l.7 1.8 1.8.7-1.8.7L19 21l-.7-1.8-1.8-.7 1.8-.7z",
    ],
  },
  {
    to: "/books",
    label: "Build your shelf",
    sub: "Save books & papers",
    paths: [
      "M2 4h6a4 4 0 0 1 4 4v13a3 3 0 0 0-3-3H2z",
      "M22 4h-6a4 4 0 0 0-4 4v13a3 3 0 0 1 3-3h7z",
    ],
  },
  {
    to: "/messages",
    label: "Study together",
    sub: "Chat & request resources",
    paths: [
      "M21 11.5a8.4 8.4 0 0 1-9 8.4 9 9 0 0 1-3.6-.8L3 21l1.9-5.1A8.4 8.4 0 0 1 3.5 11.5 8.5 8.5 0 0 1 12 3a8.5 8.5 0 0 1 9 8.5Z",
      "M8 10.5h8",
      "M8 14h5",
    ],
  },
];

export function Home({ me }: { me: any }) {
  const n = useNavigate();
  const [q, setQ] = useState("");
  const [pop] = useLoad("/courses");
  const [mine] = useLoad("/my-courses");

  const displayName = me?.full_name || me?.username || "Student";
  const streak = Number(me?.streak || 0);
  const myCourses = L(mine);
  const featured = (myCourses.length ? myCourses : L(pop)).slice(0, 4);
  const coursesTitle = "Course Progress";

  const onSearch = (e: React.FormEvent) => {
    e.preventDefault();
    n("/courses?q=" + encodeURIComponent(q));
  };

  return (
    <div>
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

      <section className="home-sec">
        <div className="home-sec__head">
          <h2 className="home-sec__title">How To Get Started</h2>
        </div>
        <div className="home-flow">
          <div className="home-flow__track">
            {FLOW_STEPS.map((s) => (
              <Link
                key={s.to}
                to={s.to}
                className={`home-flow__step${s.center ? " is-center" : ""}`}
              >
                <span className="home-flow__dot" aria-hidden="true">
                  <svg
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    {s.paths.map((d) => (
                      <path key={d} d={d} />
                    ))}
                  </svg>
                </span>
                <span className="home-flow__label">{s.label}</span>
                <span className="home-flow__sub">{s.sub}</span>
              </Link>
            ))}
          </div>
        </div>
      </section>

      <section className="home-sec">
        <div className="home-sec__head">
          <h2 className="home-sec__title">{coursesTitle}</h2>
          <Link
            className="pill alt sm"
            to={myCourses.length ? "/courses" : "/courses?all=1"}
          >
            See all
          </Link>
        </div>
        {featured.length ? (
          <div className="home-courses">
            {featured.map((c: any) => (
              <Link key={c.id} className="home-course" to={"/courses/" + c.id}>
                <span className="home-course__tag">
                  {c.category || "Course"}
                </span>
                <div>
                  <div className="home-course__title">{c.title}</div>
                  <div className="home-course__desc">
                    {c.description || "Explore playlists, topics, and Q&A →"}
                  </div>
                </div>
              </Link>
            ))}
          </div>
        ) : (
          <div className="card c">
            <p style={{ margin: 0, color: "var(--ink2)" }}>
              Courses will appear here once loaded.
            </p>
          </div>
        )}
      </section>

      <section className="home-sec">
        <div className="home-sec__head">
          <h2 className="home-sec__title">Search</h2>
        </div>
        <form className="home-search" onSubmit={onSearch}>
          <span className="home-search__icon" aria-hidden="true">
            🔍
          </span>
          <input
            value={q}
            placeholder="Search courses, playlists, or topics…"
            aria-label="Search courses"
            onChange={(e) => setQ(e.target.value)}
          />
          <button type="submit" className="pill sm">
            Search
          </button>
        </form>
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
}: {
  me: any;
  setMe: (profile: any) => void;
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

  const [mem, refreshMembership, membershipError] = useLoad("/membership", [], true);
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

      setMe(updated);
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
      setMe(await api("/me", { method: "PATCH", body: { sharing } }));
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
        setMe(await api("/me/avatar", { method: "POST", body: { file_id: uploaded.fileId } }));
      } else {
        const form = new FormData();
        form.append("file", file);
        setMe(await api("/me/avatar", { method: "POST", form }));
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

  const tier = mem?.tier || me.tier || "Bronze";
  const points = Number(mem?.points ?? me.points ?? 0);
  const progress = mem?.progress;
  const tiers = L(mem?.tiers).length
    ? L(mem?.tiers)
    : [
        { name: "Bronze", min_points: 0 },
        { name: "Silver", min_points: 50 },
        { name: "Golden", min_points: 150 },
      ];
  const membershipLoaded = !!mem && !Array.isArray(mem) && typeof mem === "object";
  const rightCount = membershipLoaded ? Number(mem?.stats?.right_count ?? 0) : null;
  const wrongCount = membershipLoaded ? Number(mem?.stats?.wrong_count ?? 0) : null;
  const ratedTotal = rightCount === null || wrongCount === null ? null : rightCount + wrongCount;
  const rightRate =
    ratedTotal !== null && ratedTotal > 0 ? `${Math.round((rightCount! / ratedTotal) * 100)}%` : "—";
  const streak = Number(me.streak || 0);
  const streakBest = Number(me.streak_best ?? streak);
  const rankValue = membershipLoaded && Number.isFinite(Number(mem.rank)) ? `#${mem.rank}` : "—";
  const pointsValue = Number(mem?.points ?? me.points ?? 0);
  const membershipErrorMessage = membershipError
    ? membershipLoaded
      ? "Showing saved membership metrics. The latest refresh failed."
      : "Membership metrics could not be loaded."
    : "";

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
    <div>
      <div className="profile-top">
        <div className="card profile-hero">
          <div className="profile-avatar">
            <div className="avbig">
              {me.avatar_url ? (
                <img src={me.avatar_url} alt="Profile" />
              ) : (
                <span>
                  {(me.full_name || me.username || "?")
                    .slice(0, 1)
                    .toUpperCase()}
                </span>
              )}
            </div>

            <label className="pill alt sm avatar-upload">
              {busy ? "Uploading..." : "Change Photo"}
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
                void multipart
                  .cancel()
                  .catch((e) =>
                    setEr(
                      e instanceof Error
                        ? e.message
                        : "Could not cancel avatar upload",
                    ),
                  );
              }}
            />
          </div>

          <div className="profile-hero-info">
            <h1>{me.full_name || me.username}</h1>
            <p className="profile-username">@{me.username}</p>
            <p className="profile-email">{me.email}</p>

            <p className="profile-bio">
              {me.bio ||
                "No bio added yet. Add a short summary of your study focuses and academic goals."}
            </p>

            <div className="profile-actions-row">
              <span className="profile-chip">{me.status || "Studying"}</span>
              <button type="button" role="switch" aria-checked={!!me.sharing} aria-label={`Resource sharing is ${me.sharing ? "on" : "off"}. Click to turn it ${me.sharing ? "off" : "on"}.`} title={`Click to turn sharing ${me.sharing ? "off" : "on"}`} className={`profile-chip profile-share-chip${me.sharing ? " is-on" : ""}`} onClick={() => changeSharing(!me.sharing)}>
                <span>Sharing</span>
                <span className="profile-share-state">{me.sharing ? "ON" : "OFF"}</span>
                <span className="profile-switch-track" aria-hidden="true"><i /></span>
              </button>
              <button
                type="button"
                className="pill sm"
                onClick={() => {
                  setEr("");
                  setF({
                    full_name: me.full_name || "",
                    username: me.username || "",
                    bio: me.bio || "",
                    status:
                      me.status === "Open For Research"
                        ? "Open For Research"
                        : "Not Open For Research",
                  });
                  setEd(true);
                }}
              >
                Edit Profile
              </button>
            </div>
          </div>
        </div>

        <div className="profile-tier-card">
          <div className="profile-tier-head">
            <span className="profile-tier-medal" aria-hidden="true">
              {TIER_MEDAL[tier] || "🏅"}
            </span>
            <div>
              <h2>{tier} member</h2>
              <p>
                {points} point{points === 1 ? "" : "s"}
                {progress?.next
                  ? ` · ${progress.pointsToNext} to ${progress.next}`
                  : " · Top tier"}
              </p>
            </div>
          </div>

          <div className="profile-tier-bar" aria-label="Tier progress">
            <i style={{ width: `${progress?.percent ?? 0}%` }} />
          </div>

          <div className="profile-tier-steps">
            {tiers.map((t: any) => (
              <span key={t.name} className={t.name === tier ? "is-cur" : ""}>
                {t.name} · {t.min_points}
              </span>
            ))}
          </div>
        </div>
      </div>

      <Err e={er} />

      <div className="profile-stats">
        <div className="card profile-stat">
          <b>{rankValue}</b>
          <span>Community rank</span>
          {!membershipLoaded && !membershipError && <small className="profile-stat-note">Loading...</small>}
        </div>
        <div className="card profile-stat">
          <b>{pointsValue}</b>
          <span>Membership points</span>
        </div>
        <div className="card profile-stat">
          <b>{ratedTotal === null ? String.fromCharCode(0x2014) : ratedTotal}</b>
          <span>Rated shares</span>
          <small className="profile-stat-note">
            {ratedTotal === null ? membershipError ? "Unavailable" : "Loading..." : ratedTotal === 0 ? "No ratings yet. Since last admin rank reset." : "Since last admin rank reset."}
          </small>
        </div>
        <div className="card profile-stat">
          <b>{rightRate}</b>
          <span>Right-resource rate</span>
          <small className="profile-stat-note">
            {ratedTotal === null ? membershipError ? "Unavailable" : "Loading..." : ratedTotal === 0 ? "No ratings yet. Since last admin rank reset." : "Since last admin rank reset."}
          </small>
        </div>
        <div className="card profile-stat profile-streak-stat">
          <b>{streak} day{streak === 1 ? "" : "s"}</b>
          <span>Current streak</span>
          <small className="profile-stat-note">Best: {streakBest} day{streakBest === 1 ? "" : "s"}</small>
        </div>
      </div>
      {membershipErrorMessage && (
        <div className="profile-metrics-status" role={membershipLoaded ? "status" : "alert"}>
          <span>{membershipErrorMessage}</span>
          <button type="button" className="am__link" onClick={() => void refreshMembership()}>Retry</button>
        </div>
      )}

      <section className="profile-library">
        <h2>My Library</h2>
        <div className="profile-lib-grid">
          {library.map((item) => (
            <Link key={item.to} className="profile-lib-card" to={item.to}>
              <span className="profile-lib-icon" aria-hidden="true">
                <svg
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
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
            </Link>
          ))}
        </div>
      </section>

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
            <button type="button" className="pill" disabled={busy || !avatarImageReady} onClick={() => void confirmAvatarCrop()}>{busy ? "Uploading..." : "Save Photo"}</button>
          </div>
        </Modal>
      )}

      {ed && (
        <Modal onClose={() => setEd(false)}>
          <h3>Edit Profile</h3>

          <label>
            Full name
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
          <label className="profile-field">
  Username

  <input
    type="text"
    minLength={3}
    maxLength={30}
    autoComplete="username"
    placeholder="Enter username"
    value={f.username || ''}
    onChange={e => {
      setF(prev => ({
        ...prev,
        username: e.target.value,
      }));
      setUsernameInvalid(/[^A-Za-z0-9_.-]/.test(e.target.value));
    }}
  />

  {usernameInvalid && <small className="username-feedback taken">Invalid character. Use letters, numbers, dot, dash or underscore.</small>}

  <small className="username-hint">
    3–30 characters. Letters, numbers, dot, dash and underscore only.
  </small>

  {usernameChecking && (
    <small className="username-feedback checking">
      Checking availability...
    </small>
  )}

  {!usernameChecking && usernameAvailable === true && (
    <small className="username-feedback available">
      ✓ Username available
    </small>
  )}

  {!usernameChecking && usernameAvailable === false && (
    <small className="username-feedback taken">
      ✕ Username already taken
    </small>
  )}
</label>
<label className="profile-field">
  Student Bio

  <textarea
    rows={3}
    maxLength={600}
    placeholder="Tell other students about yourself"
    value={f.bio || ''}
    onChange={e =>
      setF(prev => ({
        ...prev,
        bio: e.target.value,
      }))
    }
  />
</label>

          <p className="c">{wordCount(f.bio || "")}/60 words</p>

          <label>
            Study Status
            <select
              value={
                f.status === "Open For Research"
                  ? "Open For Research"
                  : "Not Open For Research"
              }
              onChange={(e) =>
                setF((prev) => ({
                  ...prev,
                  status: e.target.value,
                }))
              }
            >
              <option value="Open For Research">Open For Research</option>
              <option value="Not Open For Research">
                Not Open For Research
              </option>
            </select>
          </label>

          <Err e={er} />

          <div className="row2" style={{ marginTop: 18 }}>
            <button
              className="pill alt"
              disabled={busy}
              onClick={() => setEd(false)}
            >
              Cancel
            </button>
            <button
              className="pill"
              disabled={busy || usernameChecking}
              onClick={save}
            >
              {busy
                ? "Saving..."
                : usernameChecking
                  ? "Checking..."
                  : "Save Changes"}
            </button>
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
    const t = setTimeout(
      () => api("/notifications/read", { method: "POST" }).catch(() => {}),
      1500,
    );

    return () => clearTimeout(t);
  }, []);

  const list = L(ns);

  const unreadList = list.filter((x) => !x.read);

  const readList = list.filter((x) => x.read);

  const markAllRead = async () => {
    setBusy(true);

    try {
      await api("/notifications/read", { method: "POST" });

      rl();
    } finally {
      setBusy(false);
    }
  };

  const targetOf = (x: any) => {
    if (x.type === "todo_reset_reminder") return "/notes";

    if (x.question_id) return "/questions/" + x.question_id;

    if (x.request_id || x.message_id) return "/messages";

    return null;
  };

  const renderRow = (x: any, unread: boolean) => {
    const target = targetOf(x);

    const icon =
      x.type === "todo_reset_reminder" ? "📝" : x.question_id ? "💬" : "🔔";

    return (
      <button
        key={x.id}
        type="button"
        className={`notif-row${unread ? " is-unread" : ""}${target ? " is-clickable" : ""}`}
        onClick={target ? () => n(target) : undefined}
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
              {busy ? "Marking…" : "Mark all read"}
            </button>
          </div>
        )}
      </div>

      {ns === null ? (
        <p className="c">Loading notifications…</p>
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
          {busy ? "Creating…" : "Create Note"}
        </button>
      </div>
    </Modal>
  );
}

function Todo({ onClose }: { onClose: () => void }) {
  const [t, setT] = useState(""),
    [td, rl] = useLoad("/todos");
  const [er, setEr] = useState(""),
    [busy, setBusy] = useState(false);
  const [showBulk, setShowBulk] = useState(false),
    [bulk, setBulk] = useState("");
  const [editId, setEditId] = useState<number | null>(null),
    [editVal, setEditVal] = useState("");

  // The list only shows "today", so re-fetch every minute: it empties by itself after 12:00 AM.
  useEffect(() => {
    const id = setInterval(rl, 60_000);
    return () => clearInterval(id);
  }, []);

  // One place for loading / error handling: every button goes through run().
  const run = async (fn: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    setEr("");
    try {
      await fn();
      await rl();
    } catch (e) {
      setEr(e instanceof Error ? e.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  };

  const add = () =>
    t.trim() &&
    run(async () => {
      await api("/todos", { method: "POST", body: { text: t.trim() } });
      setT("");
    });
  const toggle = (id: number) =>
    run(() => api("/todos/" + id, { method: "PATCH" }));
  const del = (id: number) =>
    run(() => api("/todos/" + id, { method: "DELETE" }));
  const saveEdit = () => {
    const text = editVal.trim();
    if (editId === null || !text) return setEditId(null);
    run(async () => {
      await api("/todos/" + editId, { method: "PUT", body: { text } });
      setEditId(null);
    });
  };
  const fresh = () =>
    window.confirm("Delete all of today's tasks?") &&
    run(() => api("/todos/schedule", { method: "POST", body: { tasks: [] } }));
  const saveSchedule = () =>
    run(async () => {
      const tasks = bulk
        .split("\r\n")
        .map((s) => s.trim())
        .filter(Boolean);
      await api("/todos/schedule", { method: "POST", body: { tasks } });
      setBulk("");
      setShowBulk(false);
    });

  const total = L(td).length,
    done = L(td).filter((x) => x.done).length;

  return (
    <Modal onClose={onClose}>
      <h3>Daily Study To-Do{total ? ` (${done}/${total})` : ""}</h3>
      <div className="scroll" style={{ maxHeight: 320 }}>
        {total ? (
          L(td).map((x) => (
            <div key={x.id} className="li">
              {editId === x.id ? (
                <input
                  autoFocus
                  value={editVal}
                  maxLength={300}
                  onChange={(e) => setEditVal(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") saveEdit();
                    if (e.key === "Escape") setEditId(null);
                  }}
                  onBlur={saveEdit}
                />
              ) : (
                <span
                  style={{
                    opacity: x.done ? 0.65 : 1,
                    cursor: "pointer",
                    fontWeight: 600,
                    fontSize: 15,
                  }}
                  onClick={() => toggle(x.id)}
                >
                  {x.done ? "☑" : "☐"} {x.text}
                </span>
              )}
              <button
                className="x"
                title="Edit"
                onClick={() => {
                  setEditId(x.id);
                  setEditVal(x.text);
                }}
              >
                ✎
              </button>
              <button className="x" title="Delete" onClick={() => del(x.id)}>
                ✕
              </button>
            </div>
          ))
        ) : (
          <p className="c b" style={{ padding: "24px 0", opacity: 0.8 }}>
            Nothing on your study list for today.
            <br />
            Add a study goal below!
          </p>
        )}
      </div>

      <Err e={er} />

      <div className="row" style={{ marginTop: 12 }}>
        <input
          placeholder="New task (e.g. Finish Chapter 4 exercises)…"
          value={t}
          maxLength={300}
          onChange={(e) => setT(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && add()}
        />
        <button className="pill sm" onClick={add} disabled={busy}>
          Add
        </button>
      </div>

      {showBulk ? (
        <>
          <textarea
            rows={5}
            style={{ width: "100%", marginTop: 12 }}
            value={bulk}
            placeholder={
              "One task per line, e.g.\r\nRead Lecture 2\r\nFinish OS lab"
            }
            onChange={(e) => setBulk(e.target.value)}
          />
          <p className="c" style={{ fontSize: 12, opacity: 0.7 }}>
            This replaces today's current list.
          </p>
          <div className="row" style={{ marginTop: 8 }}>
            <button className="pill alt" onClick={() => setShowBulk(false)}>
              Cancel
            </button>
            <button className="pill" onClick={saveSchedule} disabled={busy}>
              Save schedule
            </button>
          </div>
        </>
      ) : (
        <div className="row" style={{ marginTop: 14 }}>
          <button className="pill alt" onClick={() => setShowBulk(true)}>
            Create New Schedule
          </button>
          <button className="pill alt" onClick={fresh} disabled={busy}>
            Reset All Daily Tasks
          </button>
        </div>
      )}
      <p className="c" style={{ fontSize: 12, opacity: 0.7, marginTop: 8 }}>
        To-do items automatically reset at 12:00 AM
      </p>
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
            <button className="notes-action" onClick={() => setM("todo")}>
              <span className="notes-action__icon" aria-hidden="true">
                📅
              </span>
              <span className="notes-action__text">
                <strong>Daily To-Do List</strong>
                <small>Plan and track today’s tasks</small>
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
              {renameBusy ? "Renaming…" : "Rename"}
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
      {m === "todo" && <Todo onClose={() => setM(null)} />}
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
              {renameBusy ? "Renaming…" : "Rename"}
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
              {moveBusy ? "Moving…" : "Move Note"}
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
                  {x.username} · {x.tier}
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

/* ---------- Courses & Q&A ---------- */
export function Courses() {
  const [sp] = useSearchParams(),
    [q, setQ] = useState(sp.get("q") || ""),
    showAll = q || sp.get("all");
  const [res] = useLoad("/courses?all=1&q=" + encodeURIComponent(q), [q]),
    [mine] = useLoad("/my-playlists"),
    [started] = useLoad("/continue-learning"),
    [popular] = useLoad("/popular-playlists");
  const navigate = useNavigate();
  const [finding, setFinding] = useState(false),
    [findError, setFindError] = useState("");
  const discover = async () => {
    if (!q.trim() || finding) return;
    setFinding(true);
    setFindError("");
    try {
      const r = await api("/courses/discover", { method: "POST", body: { q: q.trim() } });
      navigate(`/courses/${r.courseId}${r.topic ? "?topic=" + encodeURIComponent(r.topic) : ""}`);
    } catch (x: any) {
      setFindError(x.message);
    } finally {
      setFinding(false);
    }
  };
  const see = sp.get("see");
  if (see === "saved" || see === "book")
    return (
      <div>
        <Link className="pill alt sm" to="/courses">← Back to Courses</Link>
        {see === "book" ? (
          <BookRow full />
        ) : (
          <>
            <h2>My Personal Collection</h2>
            <PlaylistCards list={L(mine)} />
          </>
        )}
      </div>
    );
  return (
    <div>
      <div className="page-head">
        <h1>Courses</h1>
        <p>
          Browse courses, explore video playlists, and save favorites to your
          collection.
        </p>
      </div>
      <Search v={q} set={setQ} ph="Type any subject, for example compiler design" onEnter={discover} />
      {q.trim() && (
        <button className="pill sm" disabled={finding} onClick={discover}>
          {finding ? "Finding playlists…" : `Find “${q.trim()}” courses on YouTube`}
        </button>
      )}
      <Err e={findError} />
      {!q && (
        <>
          <h2>My Personal Collection</h2>
          {L(mine).length ? (
            <OneRow list={L(mine)} more="/courses?see=saved" />
          ) : (
            <div className="card c">
              <p style={{ margin: 0, color: "var(--ink2)" }}>
                You haven’t saved any courses yet. Search above or open a course to
                add it here.
              </p>
            </div>
          )}
        </>
      )}
      {!q && <BookRow />}
      {!showAll && L(popular).length > 0 && (
        <>
          <h2>Popular playlists</h2>
          <PlaylistCards list={L(popular)} />
        </>
      )}
      {showAll && (
        <>
          <h2>{q ? `Search Results for "${q}"` : "All Courses"}</h2>
          {L(res).length ? (
            <Tiles list={res} to={(c) => "/courses/" + c.id} />
          ) : (
            <div className="card c">
              <p style={{ margin: 0, color: "var(--ink2)" }}>
                Not in StudyPath yet. Use the button above to find it on YouTube.
              </p>
            </div>
          )}
        </>
      )}
      {L(started).length > 0 && (
        <>
          <h2>Continue learning</h2>
          <PlaylistCards list={L(started)} />
        </>
      )}
    </div>
  );
}

export function Course() {
  const { id } = useParams(),
    [params, setParams] = useSearchParams(),
    [d, reload] = useLoad("/courses/" + id),
    [pl, setPl] = useState<any>(null),
    [q, setQ] = useState("");
  const [savedCourses, reloadSaved] = useLoad("/my-courses");
  const saved = savedCourses ? L(savedCourses).some((c) => String(c.id) === id) : undefined;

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
  const topics = [...new Set<string>(L(d?.playlists).flatMap((p) => p.topics ?? []))].sort();
  const hasVideos = L(d?.playlists).some((p) => p.youtube_playlist_id && p.is_main);
  const show = (next: { topic?: string | null; playlist?: number }) => {
    const q: Record<string, string> = {};
    if (next.topic) q.topic = next.topic;
    if (next.playlist) q.playlist = String(next.playlist);
    setParams(q, { replace: true });
  };
  // Placeholder search links are hidden once real playlists exist.
  // The 12 most viewed, plus any the student has watched or has open.
  const playlists = L(d?.playlists)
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
    setPl(playlists.some((x) => x.id === wanted) ? wanted : null);
  }, [d, id, params]);
  const lastWatched = playlists.reduce((a: any, x: any) => (x.watched_at && (!a || x.watched_at > a.watched_at) ? x : a), null);

  // An older course with fewer playlists is topped up once, in the background.
  const toppedUp = useRef("");
  useEffect(() => {
    if (String(d?.course?.id) !== id || !d.needs_more || !hasVideos || toppedUp.current === id) return;
    toppedUp.current = id!;
    api("/courses/discover", { method: "POST", body: { q: d.course.title } }).then(reload).catch(() => {});
  }, [d, id]);

  // A course that has no playlists yet gets them as soon as it is opened.
  const searched = useRef("");
  useEffect(() => {
    if (String(d?.course?.id) !== id || hasVideos || searched.current === id) return;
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

  const toggleCourse = (add: boolean) => {
    setCourseMsg("");

    api("/my-courses/" + id, {
      method: add ? "POST" : "DELETE",
    })
      .then(() => {
        setCourseMsg(add ? "Added to My Courses." : "Removed from My Courses.");
        return reloadSaved();
      })
      .catch((x: any) => setEr(x.message));
  };

  const related = L(d?.related);
  const questions = L(qs).filter((x) => x.snippet !== undefined);

  return (
    <div>
      <div className="page-hero">
        <div className="page-hero__info">
          <h1>{d?.course?.title || "Course"}</h1>
          <p>
            {d?.course?.description ||
              "Select a playlist to explore Q&A and related study topics."}
          </p>
        </div>

        <div className="page-hero__actions">
          {saved === false && (
            <button className="pill sm" onClick={() => toggleCourse(true)}>
              + My Courses
            </button>
          )}
          {saved && (
            <button className="pill alt sm" onClick={() => toggleCourse(false)}>
              Remove
            </button>
          )}
          <Back />
        </div>
      </div>

      {courseMsg && (
        <p className="okmsg" role="status">
          {courseMsg}
        </p>
      )}

      <div ref={player} style={{ scrollMarginTop: 90 }}>
        {open && (
          <>
            <button className="pill alt sm" onClick={() => show({ topic })}>← Choose another playlist</button>
            <h2>{selected.title}</h2>
            <Lectures key={selected.id} playlistId={selected.id} />
          </>
        )}
      </div>

      {!open && (
        <>
      {topics.length > 0 && (
        <p>
          <b>Topics: </b>
          <button className={topic ? "pill alt sm" : "pill sm"} onClick={() => show({})}>Whole course</button>
          {topics.map((t) => (
            <button key={t} className={topic === t ? "pill sm" : "pill alt sm"} style={{ textTransform: "capitalize" }} onClick={() => show({ topic: t })}>
              {t}
            </button>
          ))}
        </p>
      )}
      <h2 style={{ textTransform: topic ? "capitalize" : undefined }}>
        {topic ? `${d?.course?.title} › ${topic}` : "Choose a playlist"}
      </h2>

      {d?.course && !hasVideos && (
        <button className="pill sm" disabled={finding} onClick={findPlaylists}>
          {finding ? "Finding playlists…" : "Find playlists on YouTube"}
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

export function Question() {
  const { id } = useParams(),
    [d, rl] = useLoad("/questions/" + id),
    [a, setA] = useState("");
  const [er, setEr] = useState(""),
    [info, setInfo] = useState(""),
    [busy, setBusy] = useState(false);
  const rep = (kind: string, target_id: string | number) => {
    setEr("");
    setInfo("");
    api("/reports", {
      method: "POST",
      body: { kind, target_id, reason: "inappropriate" },
    })
      .then(() => setInfo("Thanks — this content was reported for review."))
      .catch((e: any) => setEr(e.message));
  };
  const postAnswer = async () => {
    if (!a.trim()) return;
    setBusy(true);
    setEr("");
    try {
      await api(`/questions/${id}/answers`, {
        method: "POST",
        body: { body: a },
      });
      setA("");
      rl();
    } catch (e: any) {
      setEr(e.message);
    } finally {
      setBusy(false);
    }
  };
  if (!d?.question) return null;
  return (
    <div>
      <div className="page-hero">
        <div className="page-hero__info">
          <h1>{d.question.title}</h1>
          <p>Asked by {d.question.username}</p>
        </div>
        <div className="page-hero__actions">
          <Back />
        </div>
      </div>
      <Err e={er} />
      {info && (
        <p className="okmsg" role="status">
          {info}
        </p>
      )}
      <div className="card">
        <p style={{ margin: 0 }}>{d.question.body}</p>
        <div className="qa-meta">
          <span>Question by {d.question.username}</span>
          <button
            className="pill alt sm"
            onClick={() => rep("question", Number(id))}
          >
            Report
          </button>
        </div>
      </div>
      <h2>Answers ({L(d.answers).length})</h2>
      {L(d.answers).length ? (
        L(d.answers).map((x: any) => (
          <div key={x.id} className="card">
            <p style={{ margin: 0 }}>{x.body}</p>
            <div className="qa-meta">
              <span>Answered by {x.username}</span>
              <button
                className="pill alt sm"
                onClick={() => rep("answer", x.id)}
              >
                Report
              </button>
            </div>
          </div>
        ))
      ) : (
        <div className="card c">
          <p style={{ margin: 0, color: "var(--ink2)" }}>
            No answers yet. Share yours below!
          </p>
        </div>
      )}
      <div className="card" style={{ marginTop: 18 }}>
        <h3 style={{ marginTop: 0 }}>Your Answer</h3>
        <textarea
          rows={3}
          placeholder="Write a clear explanation…"
          value={a}
          onChange={(e) => setA(e.target.value)}
        />
        <button
          className="pill"
          style={{ width: "100%" }}
          disabled={busy || !a.trim()}
          onClick={postAnswer}
        >
          {busy ? "Submitting…" : "Submit Answer"}
        </button>
      </div>
    </div>
  );
}

/* ---------- Messages ---------- */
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
      {busy && <p className="c">Thinking…</p>}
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
                {timezoneSaving ? "Saving..." : "Save timezone"}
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
                <p className="c">Loading connections...</p>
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
                        @{u.username} · {u.status} · {u.tier}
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
                <p className="c">Loading blocked accounts...</p>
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
