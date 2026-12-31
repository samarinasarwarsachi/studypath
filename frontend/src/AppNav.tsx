import React, { useEffect, useRef, useState } from "react";
import { Dots } from "./Dots";
import { Link, NavLink, useLocation } from "react-router-dom";
import "./appnav.css";
import lampImg from "./assets/lamp_final.png";

/* ---------- tiny line-icon set (same look on every OS, unlike emoji) ---------- */
const PATHS: Record<string, string[]> = {
  menu: ["M3 6h18", "M3 12h18", "M3 18h18"],
  close: ["M6 6l12 12", "M18 6L6 18"],
  home: ["M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"],
  courses: ["M22 10 12 5 2 10l10 5 10-5z", "M6 12v5c3 2 9 2 12 0v-5"],
  notes: [
    "M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z",
    "M14 3v5h5",
    "M9 13h6",
    "M9 17h6",
  ],
  books: [
    "M2 4h6a4 4 0 0 1 4 4v13a3 3 0 0 0-3-3H2z",
    "M22 4h-6a4 4 0 0 0-4 4v13a3 3 0 0 1 3-3h7z",
  ],
  research: [
    "M9 3h6",
    "M10 3v6L4.5 19a1.5 1.5 0 0 0 1.3 2.2h12.4a1.5 1.5 0 0 0 1.3-2.2L14 9V3",
    "M7.5 14h9",
  ],
  messages: [
    "M21 11.5a8.4 8.4 0 0 1-9 8.4 9 9 0 0 1-3.6-.8L3 21l1.9-5.1A8.4 8.4 0 0 1 3.5 11.5 8.5 8.5 0 0 1 12 3a8.5 8.5 0 0 1 9 8.5Z",
    "M8 10.5h8",
    "M8 14h5",
  ],
  assistant: [
    "M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z",
    "M19 16l.7 1.8 1.8.7-1.8.7L19 21l-.7-1.8-1.8-.7 1.8-.7z",
  ],
  bell: ["M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9", "M13.7 21a2 2 0 0 1-3.4 0"],
  settings: [
    "M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z",
    "M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0z",
  ],
  admin: ["M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z"],
    logout: [
    "M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4",
    "M16 17l5-5-5-5",
    "M21 12H9",
  ],
  profile: [
    "M20 21v-2a4 4 0 0 0-4-4H8a4 4 0 0 0-4 4v2",
    "M12 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8z",
  ],
  todo: [
    "M9 6h11",
    "M9 12h11",
    "M9 18h11",
    "M3.5 6l1.5 1.5L7.5 5",
    "M3.5 12l1.5 1.5L7.5 10.5",
    "M3.5 18l1.5 1.5L7.5 16.5",
  ],
};

function Icon({ name }: { name: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {(PATHS[name] || []).map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  );
}

type Item = { to: string; icon: string; label: string; badge?: number };

export default function AppNav({
  me,
  unread,
  dmCount,
  onLogout,
  onAvatarError,
}: {
  me: any;
  unread: number;
  dmCount: number;
  onLogout: () => void;
  onAvatarError?: (failedUrl: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [logoutOpen, setLogoutOpen] = useState(false);
  const [logoutBusy, setLogoutBusy] = useState(false);
  const location = useLocation();
  const closeRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLButtonElement>(null);

  /* close whenever the page changes */
  useEffect(() => {
    setOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    if (!logoutOpen) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !logoutBusy) setLogoutOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [logoutOpen, logoutBusy]);

  const confirmLogout = async () => {
    if (logoutBusy) return;
    setLogoutBusy(true);
    await onLogout();
  };

    /* Esc closes, lock background scroll, and focus moves in/out like a proper dialog */
  useEffect(() => {
    if (!open) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        menuRef.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    closeRef.current?.focus();
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener("keydown", onKey);
    };
  }, [open]);

   const study: Item[] = [
    { to: "/", icon: "home", label: "Home" },
    { to: "/courses", icon: "courses", label: "Courses" },
    { to: "/notes", icon: "notes", label: "Notes" },
    { to: "/todos", icon: "todo", label: "To-Do List" },
    { to: "/books", icon: "books", label: "Books" },
    { to: "/research", icon: "research", label: "Research" },
  ];

  const connect: Item[] = [
    { to: "/assistant", icon: "assistant", label: "AI Assistant" },
    { to: "/messages", icon: "messages", label: "Chats", badge: dmCount },
    { to: "/notifications", icon: "bell", label: "Notifications", badge: unread },
  ];

  const account: Item[] = [
    { to: "/profile", icon: "profile", label: "My Profile" },
    { to: "/settings", icon: "settings", label: "Settings" },
    ...(me?.role === "admin"
      ? [{ to: "/admin", icon: "admin", label: "Admin" }]
      : []),
  ];

  const totalBadge = unread + dmCount;

  const renderItem = (it: Item) => (
    <NavLink
      key={it.to}
      to={it.to}
      end={it.to === "/"}
      className={({ isActive }) => `appnav__item${isActive ? " active" : ""}`}
    >
      <Icon name={it.icon} />
      <span className="appnav__label">{it.label}</span>
      {!!it.badge && it.badge > 0 && (
        <b className="appnav__badge">{it.badge > 99 ? "99+" : it.badge}</b>
      )}
    </NavLink>
  );

   return (
    <>
      <header className="appbar">
        <button
          ref={menuRef}
          type="button"
          className="appbar__menu"
          onClick={() => setOpen(true)}
          aria-label="Open menu"
          aria-expanded={open}
          aria-controls="appnav-drawer"
        >
          <Icon name="menu" />
          {totalBadge > 0 && <i className="appbar__dot" aria-hidden="true" />}
        </button>

        <Link to="/" className="appbar__brand">
          StudyPath
        </Link>

        <div className="appbar__actions">
          <Link
            to="/notifications"
            className="appbar__icon"
            title="Notifications"
            aria-label="Notifications"
          >
            <Icon name="bell" />
            {unread > 0 && (
              <b className="appbar__badge">{unread > 99 ? "99+" : unread}</b>
            )}
          </Link>

          <Link to="/profile" className="appbar__avatar" title="View profile">
            {me?.avatar_url ? (
              <img src={me.avatar_url} alt="" onError={() => onAvatarError?.(me.avatar_url)} />
            ) : (
              <span>{(me?.username || "S").slice(0, 1).toUpperCase()}</span>
            )}
          </Link>

          <button
            type="button"
            className="appbar__icon appbar__logout"
            onClick={() => setLogoutOpen(true)}
            title="Sign out"
            aria-label="Sign out"
          >
            <Icon name="logout" />
          </button>
        </div>
      </header>

      <div
        className={`appnav__backdrop${open ? " is-open" : ""}`}
        onClick={() => setOpen(false)}
        aria-hidden="true"
      />

      <aside
        id="appnav-drawer"
        className={`appnav${open ? " is-open" : ""}`}
        aria-label="Main menu"
      >
        <div className="appnav__top">
          <Link to="/" className="appnav__brand">
                        <span className="appnav__logo">
              <img src={lampImg} alt="" />
            </span>
            <span>
              <strong>StudyPath</strong>
              <small>Learn smarter</small>
            </span>
          </Link>
          <button
            ref={closeRef}
            type="button"
            className="appnav__close"
            onClick={() => setOpen(false)}
            aria-label="Close menu"
          >
            <Icon name="close" />
          </button>
        </div>

        <nav className="appnav__scroll">
          <p className="appnav__group">Study</p>
          {study.map(renderItem)}

          <p className="appnav__group">Connect</p>
          {connect.map(renderItem)}

          <p className="appnav__group">Account</p>
          {account.map(renderItem)}
        </nav>

        <div className="appnav__footer">
          <Link to="/profile" className="appnav__profile">
            <span className="appnav__avatar">
              {me?.avatar_url ? (
                <img src={me.avatar_url} alt="" onError={() => onAvatarError?.(me.avatar_url)} />
              ) : (
                (me?.username || "S").slice(0, 1).toUpperCase()
              )}
            </span>
            <span className="appnav__who">
              <strong>{me?.username || "Student"}</strong>
              <small>{me?.email || "StudyPath account"}</small>
            </span>
          </Link>
          <button
            type="button"
            className="appnav__logout"
            onClick={() => setLogoutOpen(true)}
            title="Sign out"
            aria-label="Sign out"
          >
            <Icon name="logout" />
          </button>
        </div>
      </aside>
      {logoutOpen && (
        <div
          className="appnav-confirm-backdrop"
          role="presentation"
          onMouseDown={event => {
            if (event.target === event.currentTarget && !logoutBusy) setLogoutOpen(false);
          }}
        >
          <div className="appnav-confirm" role="alertdialog" aria-modal="true" aria-labelledby="logout-title">
            <h2 id="logout-title">Log out of StudyPath?</h2>
            <p>You will need to sign in again to access your account.</p>
            <div className="appnav-confirm__actions">
              <button type="button" className="appnav-confirm__cancel" onClick={() => setLogoutOpen(false)} disabled={logoutBusy}>
                Cancel
              </button>
              <button type="button" className="appnav-confirm__logout" onClick={confirmLogout} disabled={logoutBusy}>
                {logoutBusy ? <span>Signing out<Dots /></span> : "Log out"}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
