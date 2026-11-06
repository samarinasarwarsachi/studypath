import React, { useEffect, useState } from "react";
import { Routes, Route, NavLink, Navigate } from "react-router-dom";
import { api, logout } from "./api";
import { getSupabaseClient, isSupabaseConfigured } from "./authClient";
import * as P from "./Pages.tsx";
import { applyTheme, getSavedThemeId } from "./themes";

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
const LINKS = [
  ["/", "🏠", "Home"],
  ["/courses", "🎓", "Courses"],
  ["/notes", "✍️", "Notes"],
  ["/books", "📖", "Books"],
  ["/research", "⏱️", "Research"],
  ["/messages", "✈️", "Messages"],
  ["/assistant", "🤖", "Assistant"],
  ["/notifications", "🔔", "Alerts"],
  ["/profile", "👤", "Profile"],
  ["/settings", "⚙️", "Settings"],
];

export default function App() {
  const [me, setMe] = useState(null),
    [authed, setAuthed] = useState(!!localStorage.token),
    [unread, setUnread] = useState(0);
  const [authReady, setAuthReady] = useState(!!localStorage.token),
    [authError, setAuthError] = useState("");
  const [profileLoading, setProfileLoading] = useState(!!localStorage.token),
    [profileError, setProfileError] = useState("");

  useEffect(() => {
    if (authReady) return;
    let active = true;
    const restoreOAuthSession = async () => {
      try {
        if (!isSupabaseConfigured) return;
        const { data, error } = await getSupabaseClient().auth.getSession();
        if (error) throw error;
        if (!data.session) return;

        localStorage.token = data.session.access_token;
        localStorage.refresh = data.session.refresh_token;
        const profile = await api("/me");
        if (!active) return;
        setMe(profile);
        syncUserTheme(profile.theme);
        setAuthed(true);
      } catch (error) {
        localStorage.removeItem("token");
        localStorage.removeItem("refresh");
        if (isSupabaseConfigured) {
          try {
            const { error: signOutError } =
              await getSupabaseClient().auth.signOut({ scope: "local" });
            if (signOutError)
              console.error(
                "[auth] Could not clear failed Google session",
                signOutError,
              );
          } catch (signOutError) {
            console.error(
              "[auth] Could not clear failed Google session",
              signOutError,
            );
          }
        }
        if (active)
          setAuthError(error.message || "Could not complete Google sign-in.");
      } finally {
        if (active) setAuthReady(true);
      }
    };
    restoreOAuthSession();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!authed) return;
    const poll = () =>
      api("/notifications")
        .then((n: any[]) => setUnread(n.filter((x: any) => !x.read).length))
        .catch(() => {});
    poll();
    const i = setInterval(poll, 15000);
    return () => clearInterval(i);
  }, [authed]);

  useEffect(() => {
    if (!authed) return;
    let active = true;
    setProfileLoading(true);
    setProfileError("");
    api("/me")
      .then((profile) => {
        if (!active) return;
        setMe(profile);
        syncUserTheme(profile.theme);
      })
      .catch((error) => {
        if (active)
          setProfileError(error.message || "Could not load your profile.");
      })
      .finally(() => {
        if (active) setProfileLoading(false);
      });
    return () => {
      active = false;
    };
  }, [authed]);

  const retryProfile = async () => {
    setProfileLoading(true);
    setProfileError("");
    try {
      const profile = await api("/me");
      setMe(profile);
      syncUserTheme(profile.theme);
    } catch (error) {
      setProfileError(error.message || "Could not load your profile.");
    } finally {
      setProfileLoading(false);
    }
  };

  if (!authReady)
    return (
      <div className="authpage">
        <div className="authin">
          <p className="c">Finishing sign-in…</p>
        </div>
      </div>
    );
  if (!authed)
    return (
      <div className="authpage">
        <div className="authin">
          <P.Auth authError={authError} onLogin={() => setAuthed(true)} />
        </div>
      </div>
    );
  if (!me || profileLoading)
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

  const R = (path: string, el: React.ReactNode) => (
    <Route path={path} element={el} />
  );
  const links =
    me?.role === "admin" ? [...LINKS, ["/admin", "🛡️", "Admin"]] : LINKS;
  return (
    <div className="app">
      <main className="main">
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
            {R("/books", <P.Items kind="book" />)}
            {R("/research", <P.Items kind="paper" />)}
            {R("/messages", <P.Messages />)}
            {R("/chat/:uid", <P.Chat me={me} />)}
            {R("/assistant", <P.Assistant />)}
            {R("/settings", <P.Settings setMe={setMe} />)}
            {R("/admin", <P.Admin />)}
            {R("*", <Navigate to="/" />)}
          </Routes>
        </div>
      </main>

      <nav className="dock" aria-label="Main navigation">
        {links.map(([to, icon, label]) => (
          <NavLink
            key={to}
            to={to}
            end={to === "/"}
            className={({ isActive }) => (isActive ? "active" : "")}
          >
            <span>{icon}</span>
            {label}
            {to === "/notifications" && unread > 0 && <b>{unread}</b>}
          </NavLink>
        ))}
      </nav>
    </div>
  );
}
