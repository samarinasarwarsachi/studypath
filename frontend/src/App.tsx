
import React, { useEffect, useState } from "react";
import {
  Routes,
  Route,
  NavLink,
  Navigate,
  Link,
  useLocation,
} from "react-router-dom";
import { api, logout } from "./api";
import { getSupabaseClient, isSupabaseConfigured } from "./authClient";
import * as P from "./Pages.tsx";
import NoteEditor from "./NoteEditor.tsx";
import { applyTheme, getSavedThemeId } from "./themes";
import { Books } from "./Books.tsx";
import { Research } from "./Research.tsx";
import { FileViewerHost } from "./shared";
import Assistant from "./Assistant";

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
}: {
  me: any;
  setMe: (m: any) => void;
  unread: number;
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
    >
      {!isEditor && (
        <header className="topbar">
          <Link to="/profile" className="topbar__user" title="View Profile">
            <div className="topbar__avatar">👤</div>
            <span className="topbar__name">{me?.username || "Kitty"}</span>
          </Link>

          <nav className="topbar__nav" aria-label="Quick utility navigation">
            <NavLink
              to="/messages"
              className={({ isActive }) => isActive ? "active" : ""}
              title="Messages"
              aria-label="Messages"
            >
              <span>🗪</span>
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
          <Routes>
            {R("/notes/edit/:id", <NoteEditor />)}
            {R("*", <Navigate to="/notes" />)}
          </Routes>
        ) : (
          <div className="page">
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
              {R("/messages", <P.Messages />)}
              {R("/chat/:uid", <P.Chat me={me} />)}

              {/* New AI Assistant from learning branch */}
              {R("/assistant", <Assistant me={me} />)}

              {R("/settings", <P.Settings setMe={setMe} />)}
              {R("/admin", <P.Admin />)}
              {R("*", <Navigate to="/" />)}
            </Routes>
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
  const [me, setMe] = useState<any>(null);
  const [authed, setAuthed] = useState(!!localStorage.token);
  const [unread, setUnread] = useState(0);
  const [authReady, setAuthReady] = useState(!!localStorage.token);
  const [authError, setAuthError] = useState("");
  const [profileLoading, setProfileLoading] = useState(!!localStorage.token);
  const [profileError, setProfileError] = useState("");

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
    if (!authed) return;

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
  }, [authed]);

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

    poll();

    const i = setInterval(poll, 15000);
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
          <P.Auth
            authError={authError}
            onLogin={() => setAuthed(true)}
          />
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

  return <Shell me={me} setMe={setMe} unread={unread} />;
}
