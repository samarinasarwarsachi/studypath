import React, { useEffect, useState } from 'react';
import { Routes, Route, NavLink, Navigate } from 'react-router-dom';
import { api } from './api';
import * as P from './Pages.jsx';

const LINKS = [
  ['/', '🏠', 'Home'], ['/courses', '🎓', 'Courses'], ['/notes', '✍️', 'Notes'], ['/books', '📖', 'Books'],
  ['/research', '⏱️', 'Research'], ['/messages', '✈️', 'Messages'], ['/assistant', '🤖', 'Assistant'],
  ['/notifications', '🔔', 'Alerts'], ['/profile', '👤', 'Profile'], ['/settings', '⚙️', 'Settings'],
];

export default function App() {
  const [me, setMe] = useState(null), [authed, setAuthed] = useState(!!localStorage.token), [unread, setUnread] = useState(0);
  useEffect(() => {
    if (!authed) return;
    api('/me').then(u => { setMe(u); document.body.dataset.theme = u.theme; }).catch(() => {});
    const poll = () => api('/notifications').then(n => setUnread(n.filter(x => !x.read).length)).catch(() => {});
    poll(); const i = setInterval(poll, 15000); return () => clearInterval(i);
  }, [authed]);

  if (!authed) return <div className="authpage"><div className="authin"><P.Auth onLogin={() => setAuthed(true)} /></div></div>;

  const R = (path, el) => <Route path={path} element={el} />;
  const links = me?.role === 'admin' ? [...LINKS, ['/admin', '🛡️', 'Admin']] : LINKS;
  return (
    <div className="app">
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