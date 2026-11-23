import React, {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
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
import {
  cleanRecoveryUrl as stripRecoveryUrl,
  createRecoveryMarker,
  getRecoveryUrlState,
  isRecoveryMarkerValid,
  LEGACY_RECOVERY_KEY,
  RECOVERY_SESSION_KEY,
} from "./authRecovery";
import { SIGNUP_OTP_SESSION_KEY } from "./authOtp";

const P = {
  Auth: lazy(() =>
    import("./Pages.tsx").then(({ Auth }) => ({ default: Auth })),
  ),
  Home: lazy(() =>
    import("./Pages.tsx").then(({ Home }) => ({ default: Home })),
  ),
  Profile: lazy(() =>
    import("./Pages.tsx").then(({ Profile }) => ({ default: Profile })),
  ),
  Notifications: lazy(() =>
    import("./Pages.tsx").then(({ Notifications }) => ({
      default: Notifications,
    })),
  ),
  Courses: lazy(() =>
    import("./Pages.tsx").then(({ Courses }) => ({ default: Courses })),
  ),
  Course: lazy(() =>
    import("./Pages.tsx").then(({ Course }) => ({ default: Course })),
  ),
  Question: lazy(() =>
    import("./Pages.tsx").then(({ Question }) => ({ default: Question })),
  ),
  Notes: lazy(() =>
    import("./Pages.tsx").then(({ Notes }) => ({ default: Notes })),
  ),
  Collection: lazy(() =>
    import("./Pages.tsx").then(({ Collection }) => ({ default: Collection })),
  ),
  Settings: lazy(() =>
    import("./Pages.tsx").then(({ Settings }) => ({ default: Settings })),
  ),
  Admin: lazy(() =>
    import("./Pages.tsx").then(({ Admin }) => ({ default: Admin })),
  ),
};
const NoteEditor = lazy(() => import("./NoteEditor.tsx"));
const Books = lazy(() =>
  import("./Books.tsx").then(({ Books }) => ({ default: Books })),
);
const Research = lazy(() =>
  import("./Research.tsx").then(({ Research }) => ({ default: Research })),
);
const Messages = lazy(() =>
  import("./Messages.tsx").then(({ Messages }) => ({ default: Messages })),
);
const Assistant = lazy(() => import("./Assistant.tsx"));
const preloadedModules = new Set<string>();

const PASSWORD_RECOVERY_ERROR =
  "This password reset link is invalid or expired. Request a new reset email.";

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
  void loadModule().catch((error) => {
    preloadedModules.delete(moduleName);
    console.error(`Failed to preload ${moduleName} route`, error);
  });
}

function preloadRouteFromEvent(event: React.SyntheticEvent<HTMLDivElement>) {
  if (!(event.target instanceof Element)) return;
  const link = event.target.closest("a[href]");
  if (
    !(link instanceof HTMLAnchorElement) ||
    link.origin !== window.location.origin
  )
    return;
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
  <svg
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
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
      ? [
          ...PRIMARY_LINKS,
          ["/admin", "🛡️", "Admin"] as [string, string, string],
        ]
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
              {me?.avatar_url ? <img src={me.avatar_url} alt="" /> : "👤"}
            </div>
            <span className="topbar__name">{me?.username || "Kitty"}</span>
          </Link>

          <nav className="topbar__nav" aria-label="Quick utility navigation">
            <NavLink
              to="/messages"
              className={({ isActive }) => (isActive ? "active" : "")}
              title="Messages"
              aria-label="Messages"
            >
              <MessageIcon />
              {dmCount > 0 && <b className="topbar__badge">{dmCount}</b>}
            </NavLink>

            <NavLink
              to="/assistant"
              className={({ isActive }) => (isActive ? "active" : "")}
              title="Assistant"
              aria-label="Assistant"
            >
              <span>🤖</span>
            </NavLink>

            <NavLink
              to="/settings"
              className={({ isActive }) => (isActive ? "active" : "")}
              title="Settings"
              aria-label="Settings"
            >
              <span>⚙️</span>
            </NavLink>

            <NavLink
              to="/notifications"
              className={({ isActive }) => (isActive ? "active" : "")}
              title="Notifications"
              aria-label="Notifications"
            >
              <span>🔔</span>
              {unread > 0 && <b className="topbar__badge">{unread}</b>}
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
              className={({ isActive }) => (isActive ? "active" : "")}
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
  const initialRecoveryUrl = getRecoveryUrlState(
    window.location.search,
    window.location.hash,
  );
  const hasRecoveryMarker = !!sessionStorage.getItem(RECOVERY_SESSION_KEY);
  const waitingForAuthCallback =
    initialRecoveryUrl.hasCallback ||
    initialRecoveryUrl.hasError ||
    hasRecoveryMarker;
  const [me, setMe] = useState<any>(null);
  const [authed, setAuthed] = useState(
    !waitingForAuthCallback && !!localStorage.token,
  );
  const [unread, setUnread] = useState(0);
  const [dmCount, setDmCount] = useState(0);
  const [authReady, setAuthReady] = useState(
    !waitingForAuthCallback && !!localStorage.token,
  );
  const [authError, setAuthError] = useState("");
  const [profileLoading, setProfileLoading] = useState(!!localStorage.token);
  const [profileError, setProfileError] = useState("");
  const [recoveryPending, setRecoveryPending] = useState(false);
  const [recoveryError, setRecoveryError] = useState("");
  const recoveryCancelled = useRef(false);
  const recoveryEventUserId = useRef("");

  useEffect(() => {
    let savedTheme: string | null = null;
    try {
      savedTheme = localStorage.getItem("studypath_theme");
    } catch {
      return;
    }

    if (savedTheme) applyTheme(getSavedThemeId());
  }, []);

  const cleanRecoveryUrl = useCallback(() => {
    const clean = stripRecoveryUrl(new URL(window.location.href));
    if (
      `${window.location.pathname}${window.location.search}${window.location.hash}` !==
      clean
    ) {
      navigate(clean, { replace: true });
    }
  }, [navigate]);

  const clearRecoveryState = useCallback(
    (redirect = false) => {
      recoveryCancelled.current = true;
      recoveryEventUserId.current = "";
      sessionStorage.removeItem(RECOVERY_SESSION_KEY);
      localStorage.removeItem(LEGACY_RECOVERY_KEY);
      if (redirect) sessionStorage.removeItem(SIGNUP_OTP_SESSION_KEY);
      setRecoveryPending(false);
      setRecoveryError("");
      setAuthError("");
      if (redirect) navigate("/", { replace: true });
      else cleanRecoveryUrl();
    },
    [cleanRecoveryUrl, navigate],
  );

  useEffect(() => {
    if (authed) preloadRoute("/");
  }, [authed]);

  useEffect(() => {
    if (
      initialRecoveryUrl.isRecovery &&
      !initialRecoveryUrl.hasCallback &&
      !initialRecoveryUrl.hasError &&
      !hasRecoveryMarker
    ) {
      cleanRecoveryUrl();
    }
  }, []);

  useEffect(() => {
    const handleSessionCleared = () => {
      clearRecoveryState(true);
      setAuthed(false);
      setMe(null);
      setUnread(0);
      setDmCount(0);
      setAuthError("");
      setProfileError("");
      setProfileLoading(false);
      setAuthReady(true);
    };
    window.addEventListener(SESSION_CLEARED_EVENT, handleSessionCleared);
    const handleStorage = (event: StorageEvent) => {
      if (event.key === "token" && event.newValue === null) {
        handleSessionCleared();
      }
    };
    window.addEventListener("storage", handleStorage);
    let authChannel: BroadcastChannel | null = null;
    if (typeof BroadcastChannel !== "undefined") {
      authChannel = new BroadcastChannel("studypath-auth");
      authChannel.onmessage = (event) => {
        if (event.data?.type === "logout") handleSessionCleared();
      };
    }
    return () => {
      window.removeEventListener(SESSION_CLEARED_EVENT, handleSessionCleared);
      window.removeEventListener("storage", handleStorage);
      authChannel?.close();
    };
  }, [clearRecoveryState]);

  useEffect(() => {
    if (!isSupabaseConfigured) return;
    const {
      data: { subscription },
    } = getSupabaseClient().auth.onAuthStateChange((event, session) => {
      if (event === "SIGNED_OUT") {
        clearRecoveryState(true);
        setAuthed(false);
        setMe(null);
        setUnread(0);
        setDmCount(0);
        setAuthError("");
        setProfileLoading(false);
        setAuthReady(true);
        return;
      }
      if (
        event !== "PASSWORD_RECOVERY" ||
        !session ||
        recoveryCancelled.current
      )
        return;

      recoveryEventUserId.current = session.user.id;
      const sessionExpiresAt =
        (session.expires_at || Math.floor(Date.now() / 1000) + 900) * 1000;
      sessionStorage.setItem(
        RECOVERY_SESSION_KEY,
        createRecoveryMarker(session.user.id, sessionExpiresAt),
      );
      localStorage.removeItem("token");
      localStorage.removeItem("refresh");
      setAuthError("");
      setRecoveryError("");
      setAuthed(false);
      setMe(null);
      setRecoveryPending(true);
      setAuthReady(true);
      cleanRecoveryUrl();
    });
    return () => subscription.unsubscribe();
  }, [clearRecoveryState, cleanRecoveryUrl]);

  // Restore a verified recovery session or a normal OAuth session.
  useEffect(() => {
    if (authReady) return;

    let active = true;
    const urlState = getRecoveryUrlState(
      window.location.search,
      window.location.hash,
    );
    if (urlState.hasCallback) recoveryCancelled.current = false;
    localStorage.removeItem(LEGACY_RECOVERY_KEY);

    if (urlState.hasError) {
      recoveryCancelled.current = true;
      sessionStorage.removeItem(RECOVERY_SESSION_KEY);
      setAuthed(false);
      setMe(null);
      setRecoveryPending(true);
      setRecoveryError(PASSWORD_RECOVERY_ERROR);
      cleanRecoveryUrl();
      setAuthReady(true);
      return () => {
        active = false;
      };
    }

    const restoreOAuthSession = async () => {
      try {
        if (!isSupabaseConfigured) return;

        const { data, error } = await getSupabaseClient().auth.getSession();

        if (error) throw error;
        const session = data.session;
        const markerIsValid =
          !!session &&
          isRecoveryMarkerValid(
            sessionStorage.getItem(RECOVERY_SESSION_KEY),
            session.user.id,
          );
        const recoveryCallbackWasConfirmed =
          !!session &&
          urlState.hasCallback &&
          recoveryEventUserId.current === session.user.id;

        if (
          session &&
          (markerIsValid || recoveryCallbackWasConfirmed) &&
          !recoveryCancelled.current
        ) {
          const expiresAt =
            (session.expires_at || Math.floor(Date.now() / 1000) + 900) * 1000;
          sessionStorage.setItem(
            RECOVERY_SESSION_KEY,
            createRecoveryMarker(session.user.id, expiresAt),
          );
          localStorage.removeItem("token");
          localStorage.removeItem("refresh");
          if (active) {
            setAuthed(false);
            setMe(null);
            setRecoveryError("");
            setRecoveryPending(true);
            cleanRecoveryUrl();
          }
          return;
        }
        sessionStorage.removeItem(RECOVERY_SESSION_KEY);
        if (urlState.hasCallback) {
          if (active) {
            setAuthed(false);
            setMe(null);
            setRecoveryPending(true);
            setRecoveryError(PASSWORD_RECOVERY_ERROR);
            cleanRecoveryUrl();
          }
          return;
        }
        if (!session) {
          if (active && urlState.isRecovery) cleanRecoveryUrl();
          return;
        }

        localStorage.token = session.access_token;
        localStorage.refresh = session.refresh_token;

        const profile = await api("/me");

        if (!active) return;

        setMe(profile);
        syncUserTheme(profile.theme);
        setAuthed(true);
      } catch (error) {
        if (urlState.hasCallback) {
          if (active) {
            setRecoveryPending(true);
            setRecoveryError(PASSWORD_RECOVERY_ERROR);
            cleanRecoveryUrl();
          }
          return;
        }
        if (urlState.isRecovery) {
          if (active) cleanRecoveryUrl();
          return;
        }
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
                signOutError.name,
              );
            }
          } catch (signOutError) {
            console.error(
              "[auth] Could not clear failed Google session",
              signOutError instanceof Error
                ? signOutError.name
                : "UnknownError",
            );
          }
        }

        if (active) {
          setAuthError("Could not complete Google sign-in.");
        }
      } finally {
        if (active) setAuthReady(true);
      }
    };

    restoreOAuthSession();

    return () => {
      active = false;
    };
  }, [authReady, cleanRecoveryUrl]);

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
          setProfileError(error?.message || "Could not load your profile.");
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
        .then((n: any[]) => setUnread(n.filter((x: any) => !x.read).length))
        .catch(() => {});

    // Unread chats + message requests waiting for my answer (the badge on the message icon).
    const pollDm = () =>
      Promise.all([api("/inbox"), api("/message-requests?dir=to")])
        .then(([inbox, requests]: any[]) =>
          setDmCount(
            (Array.isArray(inbox)
              ? inbox.filter((c: any) => c.unread).length
              : 0) + (Array.isArray(requests) ? requests.length : 0),
          ),
        )
        .catch(() => {});

    poll();
    pollDm();

    const i = setInterval(() => {
      poll();
      pollDm();
    }, 15000);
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
      setProfileError(error?.message || "Could not load your profile.");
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
            <P.Auth
              authError={authError}
              recoveryError={recoveryError}
              onLogin={() => setAuthed(true)}
              onRecoveryEnd={() => clearRecoveryState()}
              initialAuthMode={recoveryPending ? "reset-link" : undefined}
            />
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

              <button className="pill" onClick={retryProfile}>
                Try again
              </button>

              <button className="pill alt" onClick={logout}>
                Sign out
              </button>
            </>
          ) : (
            <p className="c">Loading your StudyPath profile…</p>
          )}
        </div>
      </div>
    );
  }

  return <Shell me={me} setMe={setMe} unread={unread} dmCount={dmCount} />;
}
