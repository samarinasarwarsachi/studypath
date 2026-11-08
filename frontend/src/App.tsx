import React, { useEffect, useState } from 'react';
import { Routes, Route, NavLink, Navigate, useParams } from 'react-router-dom';
import { api } from './api';
import { getSupabaseClient, isSupabaseConfigured } from './authClient';
import * as P from './Pages.tsx';
import { Books } from './Books.tsx';
import { Research } from './Research.tsx';
import { Messages } from './Messages.tsx';
import { FileViewerHost, PageBar } from './shared';

// Old chat links (/chat/:uid) now open inside the two-pane Messages page.
const ChatRedirect = () => { const { uid } = useParams(); return <Navigate to={'/messages/' + uid} replace />; };

const LINKS = [
  ['/', '🏠', 'Home'], ['/courses', '🎓', 'Courses'], ['/notes', '✍️', 'Notes'], ['/books', '📖', 'Books'],
  ['/research', '⏱️', 'Research'], ['/messages', '✈️', 'Messages'], ['/assistant', '🤖', 'Assistant'],
  ['/notifications', '🔔', 'Alerts'], ['/profile', '👤', 'Profile'], ['/settings', '⚙️', 'Settings'],
];

export default function App() {
  const [me, setMe] = useState(null), [authed, setAuthed] = useState(!!localStorage.token), [unread, setUnread] = useState(0);
  const [authReady, setAuthReady] = useState(!!localStorage.token), [authError, setAuthError] = useState('');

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
      } catch (error) {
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
    api('/me').then(u => { setMe(u); document.body.dataset.theme = u.theme; }).catch(() => {});
    const poll = () => api('/notifications').then((n: any[]) => setUnread(n.filter((x: any) => !x.read).length)).catch(() => {});
    poll(); const i = setInterval(poll, 15000); return () => clearInterval(i);
  }, [authed]);

  if (!authReady) return <div className="authpage"><div className="authin"><p className="c">Finishing sign-in…</p></div></div>;
  if (!authed) return <div className="authpage"><div className="authin"><P.Auth authError={authError} onLogin={() => setAuthed(true)} /></div></div>;

  const R = (path: string, el: React.ReactNode) => <Route path={path} element={el} />;
  const links = me?.role === 'admin' ? [...LINKS, ['/admin', '🛡️', 'Admin']] : LINKS;
  return (
    <div className="app">
      <main className="main">
        <div className="page">
          <PageBar />
          <Routes>
            {R('/', <P.Home me={me} />)}{R('/profile', <P.Profile me={me} setMe={setMe} />)}{R('/notifications', <P.Notifications />)}
            {R('/courses', <P.Courses />)}{R('/courses/:id', <P.Course />)}{R('/questions/:id', <P.Question />)}
            {R('/notes', <P.Notes />)}{R('/notes/:name', <P.Collection />)}
            {R('/books', <Books me={me} />)}{R('/research', <Research me={me} />)}
            {R('/messages/:uid?', <Messages me={me} />)}{R('/chat/:uid', <ChatRedirect />)}{R('/assistant', <P.Assistant />)}{R('/settings', <P.Settings setMe={setMe} />)}{R('/admin', <P.Admin />)}{R('*', <Navigate to="/" />)}
          </Routes>
        </div>
      </main>

      <FileViewerHost />

      <nav className="dock" aria-label="Main navigation">
        {links.map(([to, icon, label]) => (
          <NavLink key={to} to={to} end={to === '/'} className={({ isActive }) => (isActive ? 'active' : '')}>
            <span>{icon}</span>{label}{to === '/notifications' && unread > 0 && <b>{unread}</b>}
          </NavLink>
        ))}
      </nav>
    </div>
  );
}