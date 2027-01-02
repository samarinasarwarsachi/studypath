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
  Navigate,
  useLocation,
  useNavigate,
  useParams,
} from "react-router-dom";
import PublicProfile from "./PublicProfile";
import { CHAT_READ_EVENT, isUnread } from "./chatRead";
import { Dots } from "./Dots";
import { api, logout, prefetch, SESSION_CLEARED_EVENT } from "./api";
import lampImg from "./assets/lamp_final.png";
import { getSupabaseClient, isSupabaseConfigured } from "./authClient";
import { applyTheme, getSavedThemeId } from "./themes";
import {
  ConfirmModalHost,
  FileViewerHost,
  NOTIFICATIONS_READ_EVENT,
} from "./shared";
import AppNav from "./AppNav";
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
    import("./Notes.tsx").then(({ Notes }) => ({ default: Notes })),
  ),
  Collection: lazy(() =>
    import("./Pages.tsx").then(({ Collection }) => ({ default: Collection })),
  ),
  Todos: lazy(() =>
    import("./Todos.tsx").then(({ Todos }) => ({ default: Todos })),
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
    } else if (path === "/notes") {
    moduleName = "notes";
    loadModule = () => import("./Notes.tsx");
  } else if (path === "/todos") {
    moduleName = "todos";
    loadModule = () => import("./Todos.tsx");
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

async function fetchProfileWithRetry() {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await api("/me");
    } catch (error) {
      const detail = error as { message?: string; status?: number };
      const isNetworkFailure =
        error instanceof TypeError || /timed out/i.test(detail?.message ?? "");
      if (!isNetworkFailure || attempt >= 2) throw error;
      await new Promise((resolve) => setTimeout(resolve, 500 * (attempt + 1)));
    }
  }
}

function profileLoadErrorMessage(error: unknown) {
  const message = error instanceof Error ? error.message : "";
  if (/failed to fetch|networkerror|load failed/i.test(message)) {
    return "Could not connect to StudyPath. Check your internet connection; we'll retry when you reconnect or return to this tab.";
  }
  return message || "Could not load your profile.";
}

const PageLoading = () => (
  <div className="page-loading" role="status">
    <span className="page-loading__spinner" aria-hidden="true" />
    <span>Loading page<Dots /></span>
  </div>
);

const ProfileLoading = ({
  error,
  onRetry,
}: {
  error: string;
  onRetry: () => void;
}) => {
  const [confirmLogout, setConfirmLogout] = React.useState(false);
  const [loggingOut, setLoggingOut] = React.useState(false);

  const out = async () => {
    if (loggingOut) return;
    setLoggingOut(true);
    await logout();
  };

  return (
    <div className="profile-loading-screen" role="status" aria-live="polite">
      {error ? (
        <div className="profile-loading-card">
          <b>Could not load your profile</b>
          <p>{error}</p>
          <div className="profile-loading-actions">
            <button className="pill" onClick={onRetry}>Try again</button>
            <button className="pill alt" onClick={() => setConfirmLogout(true)}>Sign out</button>
          </div>
        </div>
      ) : (
        <div className="profile-loading-card profile-loading-card--loading">
          <div className="profile-loading-brand" aria-label="StudyPath">
            <span className="profile-loading-brand__mark" aria-hidden="true"><img src={lampImg} alt="" /></span>
            <span>StudyPath</span>
          </div>
          <span className="profile-loading-spinner" aria-hidden="true" />
          <p>Getting your profile ready<Dots /></p>
        </div>
      )}
      {confirmLogout && (
        <div className="appnav-confirm-backdrop" role="presentation" onMouseDown={event => {
          if (event.target === event.currentTarget && !loggingOut) setConfirmLogout(false);
        }}>
          <div className="appnav-confirm" role="alertdialog" aria-modal="true" aria-labelledby="profile-logout-title">
            <h2 id="profile-logout-title">Log out of StudyPath?</h2>
            <p>You will need to sign in again to access your account.</p>
            <div className="appnav-confirm__actions">
              <button type="button" className="appnav-confirm__cancel" onClick={() => setConfirmLogout(false)} disabled={loggingOut}>Cancel</button>
              <button type="button" className="appnav-confirm__logout" onClick={out} disabled={loggingOut}>
                {loggingOut ? <span>Signing out<Dots /></span> : "Log out"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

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
  const avatarRefreshes = useRef(new Set<string>());
  const isEditor = location.pathname.startsWith("/notes/edit/");
  const R = (path: string, el: React.ReactNode) => (
    <Route path={path} element={el} />
  );
  const refreshAvatar = async (failedUrl: string) => {
    if (avatarRefreshes.current.has(failedUrl)) return;
    avatarRefreshes.current.add(failedUrl);
    try {
      const profile = await api("/me");
      if (
        String(profile?.id) === String(me?.id) &&
        profile.avatar_url !== failedUrl
      ) {
        setMe(profile);
      }
    } catch {
      // Keep the text fallback visible if the profile endpoint is temporarily unavailable.
    } finally {
      avatarRefreshes.current.delete(failedUrl);
    }
  };

  return (
    <div
      className={`app${location.pathname === "/assistant" ? " assistant-active" : ""}`}
      onPointerOver={preloadRouteFromEvent}
      onFocusCapture={preloadRouteFromEvent}
    >
      {!isEditor && (
        <AppNav
          me={me}
          unread={unread}
          dmCount={dmCount}
          onLogout={logout}
          onAvatarError={refreshAvatar}
        />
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
                {R(
                  "/profile",
                  <P.Profile me={me} setMe={setMe} onAvatarError={refreshAvatar} />,
                )}
                {R("/users/:username", <PublicProfile />)}
                {R("/notifications", <P.Notifications />)}
                {R("/courses", <P.Courses />)}
                {R("/courses/:id", <P.Course />)}
                {R("/questions/:id", <P.Question />)}
                {R("/notes", <P.Notes />)}
                {R("/notes/:name", <P.Collection />)}
                {R("/todos", <P.Todos me={me} />)}

                {/* Books and Research features from the current branch */}
                {R("/books", <Books me={me} />)}
                {R("/research", <Research me={me} />)}

                {/* Existing messaging features */}
                {R("/messages", <Messages me={me} />)}
                {R("/messages/:uid", <Messages me={me} />)}
                {R("/chat/:uid", <ChatRedirect />)}

                {/* New AI Assistant from learning branch */}
                {R("/assistant", <Assistant me={me} />)}

                {R("/settings", <P.Settings me={me} setMe={setMe} />)}
                {R("/admin", <P.Admin />)}
                {R("*", <Navigate to="/" />)}
              </Routes>
            </Suspense>
          </div>
        )}
      </main>

      <FileViewerHost />
      <ConfirmModalHost />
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
    !waitingForAuthCallback && (!!localStorage.token || !isSupabaseConfigured),
  );
  const [authError, setAuthError] = useState("");
  const [profileLoading, setProfileLoading] = useState(!!localStorage.token);
  const [profileError, setProfileError] = useState("");
  const [recoveryPending, setRecoveryPending] = useState(false);
  const [recoveryError, setRecoveryError] = useState("");
  const profileRetryInFlight = useRef(false);
  const recoveryCancelled = useRef(false);
  const recoveryEventUserId = useRef("");
  const meIdRef = useRef("");
  const authedRef = useRef(false);

  // Sync synchronously during render so auth listeners never read a stale user/auth flag.
  meIdRef.current = me?.id ? String(me.id) : "";
  authedRef.current = authed;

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
      if (event === "TOKEN_REFRESHED" && session && !recoveryCancelled.current) {
        if (localStorage.token) {
          localStorage.token = session.access_token;
          localStorage.refresh = session.refresh_token;
        }
        return;
      }
      if (event === "SIGNED_IN" && session && !recoveryCancelled.current) {
        const sessionUserId = session.user.id.toLowerCase();
        const sameLoadedUser =
          Boolean(meIdRef.current) &&
          meIdRef.current.toLowerCase() === sessionUserId;
        let samePendingTokenUser = false;
        if (!sameLoadedUser && authedRef.current && localStorage.token) {
          try {
            const payload = JSON.parse(
              atob(
                String(localStorage.token)
                  .split(".")[1]
                  .replace(/-/g, "+")
                  .replace(/_/g, "/"),
              ),
            );
            samePendingTokenUser =
              typeof payload?.sub === "string" &&
              payload.sub.toLowerCase() === sessionUserId;
          } catch {
            samePendingTokenUser = false;
          }
        }
        localStorage.token = session.access_token;
        localStorage.refresh = session.refresh_token;
        // Supabase re-emits SIGNED_IN when a minimized/backgrounded tab becomes visible again.
        // Keep the current screen and all open state mounted for the same user.
        if (sameLoadedUser || samePendingTokenUser) {
          return;
        }
        setAuthError("");
        setProfileError("");
        setProfileLoading(true);
        setMe(null);
        setAuthed(true);
        setAuthReady(true);
        return;
      }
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
        if (!active) return;
        setMe(null);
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

    fetchProfileWithRetry()
      .then((profile: any) => {
        if (!active) return;

        setMe(profile);
        syncUserTheme(profile.theme);
        prefetch(
          "/inbox",
          "/connections",
          "/items?kind=book",
          "/folders?kind=book",
          "/items?kind=paper",
          "/folders?kind=paper",
          "/playlist-folders",
        );
      })
      .catch((error: any) => {
        if (active) {
          setProfileError(profileLoadErrorMessage(error));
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

    const poll = () => {
      if (document.hidden) return;
      api<{ count: number }>("/notifications/unread-count")
        .then((result) => setUnread(Number(result?.count || 0)))
        .catch(() => {});
    };

    window.addEventListener(NOTIFICATIONS_READ_EVENT, poll);

    // Unread chats + message requests waiting for my answer (the badge on the message icon).
    const pollDm = () => {
      if (document.hidden) return;
      const openPartner = window.location.pathname.match(/^\/messages\/([^/]+)/)?.[1] || '';
      Promise.all([api("/inbox"), api("/message-requests?dir=to")])
        .then(([inbox, requests]: any[]) =>
          setDmCount(
            (Array.isArray(inbox)
              ? inbox.filter((c: any) => c.partner_id !== openPartner && !c.is_restricted && !c.is_muted && isUnread(me?.id, c)).length
              : 0) + (Array.isArray(requests) ? requests.length : 0),
          ),
        )
        .catch(() => {});
    };

    poll();
    pollDm();

    window.addEventListener(CHAT_READ_EVENT, pollDm);
    const resumeVisible = () => {
      if (document.hidden) return;
      poll();
      pollDm();
    };
    document.addEventListener("visibilitychange", resumeVisible);
    window.addEventListener("focus", resumeVisible);
    const i = setInterval(() => {
      poll();
      pollDm();
    }, 25000);
    return () => {
      clearInterval(i);
      window.removeEventListener(CHAT_READ_EVENT, pollDm);
      window.removeEventListener(NOTIFICATIONS_READ_EVENT, poll);
      document.removeEventListener("visibilitychange", resumeVisible);
      window.removeEventListener("focus", resumeVisible);
    };
  }, [authed, me?.id]);

  const retryProfile = useCallback(async () => {
    if (profileRetryInFlight.current) return;
    profileRetryInFlight.current = true;
    setProfileLoading(true);
    setProfileError("");

    try {
      const profile = await fetchProfileWithRetry();
      setMe(profile);
      syncUserTheme(profile.theme);
    } catch (error) {
      setProfileError(profileLoadErrorMessage(error));
    } finally {
      profileRetryInFlight.current = false;
      setProfileLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!authed || me || !profileError) return;

    const retryWhenAvailable = () => {
      if (!navigator.onLine || document.visibilityState === "hidden") return;
      void retryProfile();
    };
    window.addEventListener("online", retryWhenAvailable);
    window.addEventListener("focus", retryWhenAvailable);
    document.addEventListener("visibilitychange", retryWhenAvailable);
    return () => {
      window.removeEventListener("online", retryWhenAvailable);
      window.removeEventListener("focus", retryWhenAvailable);
      document.removeEventListener("visibilitychange", retryWhenAvailable);
    };
  }, [authed, me, profileError, retryProfile]);

  if (!authReady) {
    return (
      <div className="authpage">
        <div className="authin">
          <p className="c">Finishing sign-in<Dots /></p>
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
        <ProfileLoading error={profileError} onRetry={retryProfile} />
      </div>
    );
  }

  return <Shell me={me} setMe={setMe} unread={unread} dmCount={dmCount} />;
}