import React, { lazy, Suspense, useEffect, useState } from "react";
import {
  Routes,
  Route,
  NavLink,
  Navigate,
  Link,
  useLocation,
  useNavigate,
  useParams,
} from "react-router-dom";
import { api, logout, SESSION_CLEARED_EVENT } from "./api";
import { getSupabaseClient, isSupabaseConfigured } from "./authClient";
import { applyTheme, getSavedThemeId } from "./themes";
import { FileViewerHost } from "./shared";

const P = {
  Auth: lazy(() => import("./Pages.tsx").then(({ Auth }) => ({ default: Auth }))),
  Home: lazy(() => import("./Pages.tsx").then(({ Home }) => ({ default: Home }))),
  Profile: lazy(() => import("./Pages.tsx").then(({ Profile }) => ({ default: Profile }))),
  Notifications: lazy(() => import("./Pages.tsx").then(({ Notifications }) => ({ default: Notifications }))),
  Courses: lazy(() => import("./Pages.tsx").then(({ Courses }) => ({ default: Courses }))),
  Course: lazy(() => import("./Pages.tsx").then(({ Course }) => ({ default: Course }))),
  Question: lazy(() => import("./Pages.tsx").then(({ Question }) => ({ default: Question }))),
  Notes: lazy(() => import("./Pages.tsx").then(({ Notes }) => ({ default: Notes }))),
  Collection: lazy(() => import("./Pages.tsx").then(({ Collection }) => ({ default: Collection }))),
  Settings: lazy(() => import("./Pages.tsx").then(({ Settings }) => ({ default: Settings }))),
  Admin: lazy(() => import("./Pages.tsx").then(({ Admin }) => ({ default: Admin }))),
};
const NoteEditor = lazy(() => import("./NoteEditor.tsx"));
const Books = lazy(() => import("./Books.tsx").then(({ Books }) => ({ default: Books })));
const Research = lazy(() => import("./Research.tsx").then(({ Research }) => ({ default: Research })));
const Messages = lazy(() => import("./Messages.tsx").then(({ Messages }) => ({ default: Messages })));
const Assistant = lazy(() => import("./Assistant.tsx"));
const preloadedModules = new Set<string>();

function preloadRoute(path: string) {
  let moduleName = "pages";
  let loadModule: () => Promise<unknown> = () => import("./Pages.tsx");

  if (path.startsWith("/notes/edit/")) {
    moduleName = "note-editor";
    loadModule = () => import("./NoteEditor.tsx");
  } else if (path === "/books") {
    moduleName = "books";
    loadModule = () => import("./Books.tsx");
  } else if (path === "/research") {
    moduleName = "research";
    loadModule = () => import("./Research.tsx");
  } else if (path.startsWith("/messages")) {
    moduleName = "messages";
    loadModule = () => import("./Messages.tsx");
  } else if (path === "/assistant") {
    moduleName = "assistant";
    loadModule = () => import("./Assistant.tsx");
  }

  if (preloadedModules.has(moduleName)) return;
  preloadedModules.add(moduleName);
  void loadModule().catch(error => {
    preloadedModules.delete(moduleName);
    console.error(`Failed to preload ${moduleName} route`, error);
  });
}

function preloadRouteFromEvent(event: React.SyntheticEvent<HTMLDivElement>) {
  if (!(event.target instanceof Element)) return;
  const link = event.target.closest("a[href]");
  if (!(link instanceof HTMLAnchorElement) || link.origin !== window.location.origin) return;
  preloadRoute(new URL(link.href).pathname);
}

const PageLoading = () => (
  <div className="page-loading" role="status">
    <span className="page-loading__spinner" aria-hidden="true" />
    Loading page…
  </div>
);

function syncUserTheme(profileTheme?: string) {
  let hasSavedTheme = false;

  try {
    hasSavedTheme = !!localStorage.getItem("studypath_theme");
  } catch {}

  const themeId = hasSavedTheme
    ? getSavedThemeId()
    : profileTheme === "dark"
      ? "dark"
      : "ocean";

  applyTheme(themeId);
}

/* Old /chat/:uid links open the new Messages page. */
function ChatRedirect() {
  const { uid } = useParams();
  const { state } = useLocation();
  return <Navigate to={"/messages/" + uid} state={state} replace />;
}

/* The speech-bubble icon is drawn as SVG: the old text glyph did not render on macOS and showed an empty box. */
const MessageIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M21 11.5a8.4 8.4 0 0 1-9 8.4 9 9 0 0 1-3.6-.8L3 21l1.9-5.1A8.4 8.4 0 0 1 3.5 11.5 8.5 8.5 0 0 1 12 3a8.5 8.5 0 0 1 9 8.5Z" />
    <path d="M8 10.5h8M8 14h5" />
  </svg>
);

const PRIMARY_LINKS: [string, string, string][] = [
  ["/", "🏠", "Home"],
  ["/courses", "🎓", "Courses"],
  ["/notes", "📝", "Notes"],
  ["/books", "📖", "Books"],
  ["/research", "💻", "Research"],
];

function Shell({
  me,
  setMe,
  unread,
  dmCount,
}: {
  me: any;
  setMe: (m: any) => void;
  unread: number;
  dmCount: number;
}) {
  const location = useLocation();
  const isEditor = location.pathname.startsWith("/notes/edit/");

  const links =
    me?.role === "admin"
      ? [...PRIMARY_LINKS, ["/admin", "🛡️", "Admin"] as [string, string, string]]
      : PRIMARY_LINKS;

  const R = (path: string, el: React.ReactNode) => (
    <Route path={path} element={el} />
  );

  return (
    <div
      className={`app${location.pathname === "/assistant" ? " assistant-active" : ""}`}
      onPointerOver={preloadRouteFromEvent}
      onFocusCapture={preloadRouteFromEvent}
    >
      {!isEditor && (
        <header className="topbar">
          <Link to="/profile" className="topbar__user" title="View Profile">
            <div className="topbar__avatar">
              {me?.avatar_url ? (
                <img src={me.avatar_url} alt="" />
              ) : (
                "👤"
              )}
            </div>
            <span className="topbar__name">{me?.username || "Kitty"}</span>
          </Link>

          <nav className="topbar__nav" aria-label="Quick utility navigation">
            <NavLink
              to="/messages"
              className={({ isActive }) => isActive ? "active" : ""}
              title="Messages"
              aria-label="Messages"
            >
              <MessageIcon />
              {dmCount > 0 && (
                <b className="topbar__badge">{dmCount}</b>
              )}
            </NavLink>

            <NavLink
              to="/assistant"
              className={({ isActive }) => isActive ? "active" : ""}
              title="Assistant"
              aria-label="Assistant"
            >
              <span>🤖</span>
            </NavLink>

            <NavLink
              to="/settings"
              className={({ isActive }) => isActive ? "active" : ""}
              title="Settings"
              aria-label="Settings"
            >
              <span>⚙️</span>
            </NavLink>

            <NavLink
              to="/notifications"
              className={({ isActive }) => isActive ? "active" : ""}
              title="Notifications"
              aria-label="Notifications"
            >
              <span>🔔</span>
              {unread > 0 && (
                <b className="topbar__badge">{unread}</b>
              )}
            </NavLink>
          </nav>

          <button
            className="topbar__logout"
            onClick={logout}
            title="Sign Out"
            aria-label="Sign Out"
          >
            <svg
              width="20"
              height="20"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.4"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
              <polyline points="16 17 21 12 16 7" />
              <line x1="21" y1="12" x2="9" y2="12" />
            </svg>
          </button>
        </header>
      )}

      <main className={isEditor ? undefined : "main"}>
        {isEditor ? (
          <Suspense fallback={<PageLoading />}>
            <Routes>
              {R("/notes/edit/:id", <NoteEditor />)}
              {R("*", <Navigate to="/notes" />)}
            </Routes>
          </Suspense>
        ) : (
          <div className="page">
            <Suspense fallback={<PageLoading />}>
              <Routes>
                {R("/", <P.Home me={me} />)}
                {R("/profile", <P.Profile me={me} setMe={setMe} />)}
                {R("/notifications", <P.Notifications />)}
                {R("/courses", <P.Courses />)}
                {R("/courses/:id", <P.Course />)}
                {R("/questions/:id", <P.Question />)}
                {R("/notes", <P.Notes />)}
                {R("/notes/:name", <P.Collection />)}

                {/* Books and Research features from the current branch */}
                {R("/books", <Books me={me} />)}
                {R("/research", <Research me={me} />)}

                {/* Existing messaging features */}
                {R("/messages", <Messages me={me} />)}
                {R("/messages/:uid", <Messages me={me} />)}
                {R("/chat/:uid", <ChatRedirect />)}

                {/* New AI Assistant from learning branch */}
                {R("/assistant", <Assistant me={me} />)}

                {R("/settings", <P.Settings setMe={setMe} />)}
                {R("/admin", <P.Admin />)}
                {R("*", <Navigate to="/" />)}
              </Routes>
            </Suspense>
          </div>
        )}
      </main>

      {!isEditor && (
        <nav className="dock" aria-label="Main navigation">
          {links.map(([to, icon, label]) => (
            <NavLink
              key={to}
              to={to}
              end={to === "/"}
              className={({ isActive }) => isActive ? "active" : ""}
              title={label}
              aria-label={label}
            >
              <span>{icon}</span>
            </NavLink>
          ))}
        </nav>
      )}

      <FileViewerHost />
    </div>
  );
}

export default function App() {
  const navigate = useNavigate();
  const [me, setMe] = useState<any>(null);
  const [authed, setAuthed] = useState(!!localStorage.token);
  const [unread, setUnread] = useState(0);
  const [dmCount, setDmCount] = useState(0);
  const [authReady, setAuthReady] = useState(!!localStorage.token);
  const [authError, setAuthError] = useState("");
  const [profileLoading, setProfileLoading] = useState(!!localStorage.token);
  const [profileError, setProfileError] = useState("");

  useEffect(() => {
    if (authed) preloadRoute("/");
  }, [authed]);

  useEffect(() => {
    const handleSessionCleared = () => {
      setAuthed(false);
      setMe(null);
      setUnread(0);
      setDmCount(0);
      setAuthError("");
      setProfileError("");
      setProfileLoading(false);
      setAuthReady(true);
      navigate("/", { replace: true });
    };

    window.addEventListener(SESSION_CLEARED_EVENT, handleSessionCleared);
    return () => window.removeEventListener(SESSION_CLEARED_EVENT, handleSessionCleared);
  }, [navigate]);

  // Restore Google/OAuth session when no saved token exists.
  useEffect(() => {
    if (authReady) return;

    let active = true;

    const restoreOAuthSession = async () => {
      try {
        if (!isSupabaseConfigured) return;

        const { data, error } =
          await getSupabaseClient().auth.getSession();

        if (error) throw error;
        if (!data.session) return;

        localStorage.token = data.session.access_token;
        localStorage.refresh = data.session.refresh_token;

        const profile = await api("/me");

        if (!active) return;

        setMe(profile);
        syncUserTheme(profile.theme);
        setAuthed(true);
      } catch (error: any) {
        localStorage.removeItem("token");
        localStorage.removeItem("refresh");

        if (isSupabaseConfigured) {
          try {
            const { error: signOutError } =
              await getSupabaseClient().auth.signOut({
                scope: "local",
              });

            if (signOutError) {
              console.error(
                "[auth] Could not clear failed Google session",
                signOutError
              );
            }
          } catch (signOutError) {
            console.error(
              "[auth] Could not clear failed Google session",
              signOutError
            );
          }
        }

        if (active) {
          setAuthError(
            error?.message || "Could not complete Google sign-in."
          );
        }
      } finally {
        if (active) setAuthReady(true);
      }
    };

    restoreOAuthSession();

    return () => {
      active = false;
    };
  }, []);

  // Load profile after sign-in.
  useEffect(() => {
    if (!authed || me) return;

    let active = true;
    setProfileLoading(true);
    setProfileError("");

    api("/me")
      .then((profile: any) => {
        if (!active) return;

        setMe(profile);
        syncUserTheme(profile.theme);
      })
      .catch((error: any) => {
        if (active) {
          setProfileError(
            error?.message || "Could not load your profile."
          );
        }
      })
      .finally(() => {
        if (active) setProfileLoading(false);
      });

    return () => {
      active = false;
    };
  }, [authed, me]);

  // Poll unread notifications.
  useEffect(() => {
    if (!authed) return;

    const poll = () =>
      api("/notifications")
        .then((n: any[]) =>
          setUnread(
            n.filter((x: any) => !x.read).length
          )
        )
        .catch(() => {});

    // Unread chats + message requests waiting for my answer (the badge on the message icon).
    const pollDm = () =>
      Promise.all([api("/inbox"), api("/message-requests?dir=to")])
        .then(([inbox, requests]: any[]) =>
          setDmCount(
            (Array.isArray(inbox) ? inbox.filter((c: any) => c.unread).length : 0) +
              (Array.isArray(requests) ? requests.length : 0)
          )
        )
        .catch(() => {});

    poll();
    pollDm();

    const i = setInterval(() => { poll(); pollDm(); }, 15000);
    return () => clearInterval(i);
  }, [authed]);

  const retryProfile = async () => {
    setProfileLoading(true);
    setProfileError("");

    try {
      const profile = await api("/me");
      setMe(profile);
      syncUserTheme(profile.theme);
    } catch (error: any) {
      setProfileError(
        error?.message || "Could not load your profile."
      );
    } finally {
      setProfileLoading(false);
    }
  };

  if (!authReady) {
    return (
      <div className="authpage">
        <div className="authin">
          <p className="c">Finishing sign-in…</p>
        </div>
      </div>
    );
  }

  if (!authed) {
    return (
      <div className="authpage">
        <div className="authin">
          <Suspense fallback={<PageLoading />}>
            <P.Auth authError={authError} onLogin={() => setAuthed(true)} />
          </Suspense>
        </div>
      </div>
    );
  }

  if (!me || profileLoading) {
    return (
      <div className="authpage">
        <div className="authin">
          {profileError ? (
            <>
              <p className="err">
                Your profile could not be loaded: {profileError}
              </p>

              <button
                className="pill"
                onClick={retryProfile}
              >
                Try again
              </button>

              <button
                className="pill alt"
                onClick={logout}
              >
                Sign out
              </button>
            </>
          ) : (
            <p className="c">
              Loading your StudyPath profile…
            </p>
          )}
        </div>
      </div>
    );
  }

  return <Shell me={me} setMe={setMe} unread={unread} dmCount={dmCount} />;
}