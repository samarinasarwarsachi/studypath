import React, { useEffect, useState } from 'react';
import { Routes, Route, NavLink, Navigate, Link } from 'react-router-dom';
import { api, logout } from './api';
import { getSupabaseClient, isSupabaseConfigured } from './authClient';
import * as P from './Pages.tsx';
import { applyTheme, getSavedThemeId } from './themes';

const PRIMARY_LINKS = [
  ['/', '🏠', 'Home'],
  ['/courses', '🎓', 'Courses'],
  ['/notes', '📝', 'Notes'],
  ['/books', '📖', 'Books'],
  ['/research', '💻', 'Research'],
];

export default function App() {
  const [me, setMe] = useState<any>(null), [authed, setAuthed] = useState(!!localStorage.token), [unread, setUnread] = useState(0);
  const [authReady, setAuthReady] = useState(!!localStorage.token), [authError, setAuthError] = useState('');

  // Preload and apply theme immediately
  useEffect(() => {
    const saved = getSavedThemeId();
    applyTheme(saved);
  }, []);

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
        const profile = await api('/me');
        if (!active) return;
        setMe(profile);
        setAuthed(true);
      } catch (error: any) {
        localStorage.removeItem('token');
        localStorage.removeItem('refresh');
        if (isSupabaseConfigured) {
          try {
            const { error: signOutError } = await getSupabaseClient().auth.signOut({ scope: 'local' });
            if (signOutError) console.error('[auth] Could not clear failed Google session', signOutError);
          } catch (signOutError) {
            console.error('[auth] Could not clear failed Google session', signOutError);
          }
        }
        if (active) setAuthError(error.message || 'Could not complete Google sign-in.');
      } finally {
        if (active) setAuthReady(true);
      }
    };
    restoreOAuthSession();
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!authed) return;
    api('/me').then(u => {
      setMe(u);
      const savedTheme = getSavedThemeId();
      // Keep saved custom palette, or fall back to user profile theme
      applyTheme(savedTheme || u.theme || 'ocean');
    }).catch(() => {});
    const poll = () => api('/notifications').then((n: any[]) => setUnread(n.filter((x: any) => !x.read).length)).catch(() => {});
    poll(); const i = setInterval(poll, 15000); return () => clearInterval(i);
  }, [authed]);

  if (!authReady) return <div className="authpage"><div className="authin"><p className="c">Finishing sign-in…</p></div></div>;
  if (!authed) return <div className="authpage"><div className="authin"><P.Auth authError={authError} onLogin={() => setAuthed(true)} /></div></div>;

  const R = (path: string, el: React.ReactNode) => <Route path={path} element={el} />;
  const links = me?.role === 'admin' ? [...PRIMARY_LINKS, ['/admin', '🛡️', 'Admin']] : PRIMARY_LINKS;
  return (
    <div className="app">
      {/* Top Header Bar with User identity, Utilities & Logout */}
      <header className="topbar">
        <Link to="/profile" className="topbar__user" title="View Profile">
          <div className="topbar__avatar">👤</div>
          <span className="topbar__name">{me?.username || 'Kitty'}</span>
        </Link>

        <nav className="topbar__nav" aria-label="Quick utility navigation">
          <NavLink to="/messages" className={({ isActive }) => (isActive ? 'active' : '')} title="Messages" aria-label="Messages">
            <span>💬</span>
          </NavLink>
          <NavLink to="/assistant" className={({ isActive }) => (isActive ? 'active' : '')} title="Assistant" aria-label="Assistant">
            <span>🤖</span>
          </NavLink>
          <NavLink to="/settings" className={({ isActive }) => (isActive ? 'active' : '')} title="Settings" aria-label="Settings">
            <span>⚙️</span>
          </NavLink>
          <NavLink to="/notifications" className={({ isActive }) => (isActive ? 'active' : '')} title="Notifications" aria-label="Notifications">
            <span>🔔</span>
            {unread > 0 && <b className="topbar__badge">{unread}</b>}
          </NavLink>
        </nav>

        <button className="topbar__logout" onClick={logout} title="Sign Out" aria-label="Sign Out">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
            <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
            <polyline points="16 17 21 12 16 7" />
            <line x1="21" y1="12" x2="9" y2="12" />
          </svg>
        </button>
      </header>

      <main className="main">
        <div className="page">
          <Routes>
            {R('/', <P.Home me={me} />)}{R('/profile', <P.Profile me={me} setMe={setMe} />)}{R('/notifications', <P.Notifications />)}
            {R('/courses', <P.Courses />)}{R('/courses/:id', <P.Course />)}{R('/questions/:id', <P.Question />)}
            {R('/notes', <P.Notes />)}{R('/notes/:name', <P.Collection />)}
            {R('/books', <P.Items kind="book" />)}{R('/research', <P.Items kind="paper" />)}
            {R('/messages', <P.Messages />)}{R('/chat/:uid', <P.Chat me={me} />)}{R('/assistant', <P.Assistant />)}
            {R('/settings', <P.Settings setMe={setMe} />)}{R('/admin', <P.Admin />)}{R('*', <Navigate to="/" />)}
          </Routes>
        </div>
      </main>

      {/* Modern 5-Item Quick Panel Floating Dock */}
      <nav className="dock" aria-label="Main navigation">
        {links.map(([to, icon, label]) => (
          <NavLink key={to} to={to} end={to === '/'} className={({ isActive }) => (isActive ? 'active' : '')} title={label} aria-label={label}>
            <span>{icon}</span>
          </NavLink>
        ))}
      </nav>
    </div>
  );
}