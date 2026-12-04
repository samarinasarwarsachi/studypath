import { THEMES, applyTheme, getSavedThemeId } from './themes';
import type { ThemeDefinition } from './themes';
import React, { useState, useEffect, useRef } from 'react';
import { Link, useParams, useNavigate, useLocation, useSearchParams } from 'react-router-dom';
import { api, logout, useLoad, validateMultipartFile, type MultipartCategory } from './api';
import { MultipartUploadStatus, useMultipartUpload } from './MultipartUploadControl';
import { GOALS } from './content';
import Landing from './Landing';

const L = (x: any): any[] => Array.isArray(x) ? x : [];
const ago = (d: string | number | Date) => {
  const m = Math.round((Date.now() - new Date(d).getTime()) / 6e4);
  return m < 60 ? m + ' min ago' : m < 1440 ? Math.round(m / 60) + 'h ago' : Math.round(m / 1440) + 'd ago';
};
const Err = ({ e }: { e?: string }) => e ? <p className="err">{e}</p> : null;
const Back = () => { const n = useNavigate(); return <button className="ci" onClick={() => n(-1)}>‹</button>; };
const Modal = ({ onClose, children }: { onClose: () => void; children: React.ReactNode }) => (
  <div className="modal"><div className="mbox"><button className="ci" onClick={onClose}>‹</button>{children}</div></div>
);

// ⋮ dropdown menu. Place inside a position:relative parent.
type MenuItem = { label: string; icon: string; onClick: () => void; danger?: boolean };
const KebabMenu = ({ items }: { items: MenuItem[] }) => {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('mousedown', close);
    document.addEventListener('touchstart', close);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('touchstart', close);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);
  return (
    <div
      ref={ref}
      style={{ position: 'absolute', top: 8, right: 8, zIndex: 5 }}
      onClick={e => { e.preventDefault(); e.stopPropagation(); }}
    >
      <button
        type="button"
        className="pill sm alt"
        style={{ padding: '2px 10px', fontSize: 18, lineHeight: 1 }}
        aria-label="More options"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen(o => !o)}
      >
        ⋮
      </button>
      {open && (
        <div
          role="menu"
          style={{
            position: 'absolute', top: '100%', right: 0, marginTop: 6, minWidth: 150,
            background: 'var(--card, #fff)', color: 'inherit',
            border: '1px solid rgba(0,0,0,.12)', borderRadius: 12,
            boxShadow: '0 8px 24px rgba(0,0,0,.18)', padding: 6,
            display: 'flex', flexDirection: 'column', gap: 2,
          }}
        >
          {items.map(it => (
            <button
              key={it.label}
              type="button"
              role="menuitem"
              onClick={() => { setOpen(false); it.onClick(); }}
              style={{
                display: 'flex', alignItems: 'center', gap: 8, width: '100%',
                padding: '8px 10px', border: 'none', background: 'transparent',
                borderRadius: 8, cursor: 'pointer', textAlign: 'left',
                fontSize: 14, fontWeight: 600, color: it.danger ? '#d33' : 'inherit',
                borderTop: it.danger ? '1px solid rgba(0,0,0,.1)' : 'none',
              }}
            >
              <span>{it.icon}</span>{it.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
};
const ConfirmModal = ({ title, message, confirmLabel = 'Delete', busy, error, onConfirm, onClose }: {
  title: string; message: React.ReactNode; confirmLabel?: string; busy?: boolean; error?: string;
  onConfirm: () => void; onClose: () => void;
}) => (
  <Modal onClose={() => !busy && onClose()}>
    <h3>{title}</h3>
    <p style={{ fontSize: 14, opacity: 0.85, marginBottom: 12 }}>{message}</p>
    <Err e={error} />
    <div className="row2" style={{ marginTop: 20 }}>
      <button className="pill alt" onClick={onClose} disabled={busy}>Cancel</button>
      <button className="pill" style={{ background: '#d33', color: '#fff' }} onClick={onConfirm} disabled={busy}>
        {busy ? 'Deleting…' : confirmLabel}
      </button>
    </div>
  </Modal>
);
const wordCount = (s: string) => s.trim() ? s.trim().split(/\s+/).length : 0;
const Search = ({ v, set, ph, onEnter }: { v: string; set: (value: string) => void; ph: string; onEnter?: () => void }) => (
  <div className="search">
    <input value={v} placeholder={ph} onChange={e => set(e.target.value)} onKeyDown={e => e.key === 'Enter' && onEnter && onEnter()} />
    <span>🔍</span>
  </div>
);
const Tiles = ({ list, to }: { list: any; to: (item: any) => string }) => (
  <div className="grid">{L(list).map(c => <Link key={c.id || c.title} className="tile" to={to(c)}>{c.title}</Link>)}</div>
);
const Av = ({ n }: { n?: string }) => <div className="av">{(n || '?').slice(0, 2).replace(/^./, c => c.toUpperCase())}</div>;
// Goals strip (logged-in Home). Data comes from content
const Goals = () => <div className="goals">{GOALS.map((g: any) => <div key={g.id} className="goal"><span>{g.icon}</span><b>{g.label}</b></div>)}</div>;

// Your own picture: save it as src/assets/lamp.png (or .webp / .jpg / .svg) and it replaces
// the drawing below automatically. Delete the file to go back to the drawing.
const lampFiles = import.meta.glob<string>('./assets/lamp.{png,webp,jpg,jpeg,svg}', { eager: true, import: 'default' });
const lampSrc = Object.values(lampFiles)[0];
const Lamp = () => lampSrc ? <img className="lamp-img" src={lampSrc} alt="" /> : (
  <svg width="120" height="120" viewBox="0 0 120 120">
    <path d="M70 6c-22 0-36 14-36 30h72c0-16-14-30-36-30z" fill="#1d2a22" /><ellipse cx="70" cy="36" rx="30" ry="6" fill="#f2b64c" />
    <path d="M104 34V16c0-8-6-12-16-12" stroke="#1d2a22" strokeWidth="5" fill="none" /><path d="M104 34v70" stroke="#1d2a22" strokeWidth="5" />
    <rect x="88" y="104" width="30" height="6" rx="3" fill="#1d2a22" /><circle cx="52" cy="66" r="9" fill="#111" />
    <path d="M42 100c0-18 6-26 12-26s12 8 12 26z" fill="#111" /><rect x="30" y="82" width="16" height="10" rx="2" fill="#e8b84a" />
  </svg>
);

const paperStyle = (p: string, c: string) => ({
  backgroundColor: c === 'peach' ? '#fdd8a8' : c === 'blue' ? '#8fd3f6' : '#fff',
  backgroundImage: p === 'plain' ? 'none' : p === 'grid' ? 'linear-gradient(#bfe0e0 1px,transparent 1px),linear-gradient(90deg,#bfe0e0 1px,transparent 1px)' : 'linear-gradient(#e6b8c0 1px,transparent 1px),linear-gradient(90deg,#e6b8c0 1px,transparent 1px)',
  backgroundSize: p === 'grid' ? '24px 24px' : '6px 6px'
});
const COV = ['linear-gradient(#0e3b5c,#1b6a8f)', 'linear-gradient(#ff6b4a,#4b3f8f)', 'linear-gradient(#2e5a2e,#9c3b1b)', 'linear-gradient(#e8d8a8,#5a9a6a)', 'linear-gradient(#222,#a33)', '#7a5c8f'];

/* ---------- Landing / auth ---------- */
// The page lives in Landing.tsx, the sign in/up popup in AuthModal.tsx.
export const Auth = (props: Omit<React.ComponentProps<typeof Landing>, 'lamp'>) => <Landing {...props} lamp={<Lamp />} />;

/* ---------- Home ---------- */
export function Home({ me }: { me: any }) {
  const n = useNavigate(), [q, setQ] = useState(''), [pop] = useLoad('/courses');
  return (
    <div>
      <div className="hd">
        <div>
          <h1 className="big">WELCOME<br />{(me?.username || '').toUpperCase()}</h1>
          <p>{me?.bio || 'Student Bio accepted under 60 words'}</p>
        </div>
        <Lamp />
      </div>
      <div className="row2">
        <Link className="pill" to="/profile">Visit My Profile</Link>
        <Search v={q} set={setQ} ph="Search" onEnter={() => n('/courses?q=' + encodeURIComponent(q))} />
      </div>
      <h2>Popular Courses</h2><Tiles list={pop} to={c => '/courses/' + c.id} />
      <p className="c b"><Link to="/courses?all=1" style={{ color: 'inherit' }}>See All Courses</Link></p>
    </div>
  );
}

/* ---------- Profile ---------- */
export function Profile({ me, setMe }: { me: any; setMe: (profile: any) => void }) {
  const [ed, setEd] = useState(false);
  const [f, setF] = useState<{
    full_name?: string;
    username?: string;
    bio?: string;
    status?: string;
  }>({});
  const [er, setEr] = useState('');
  const [busy, setBusy] = useState(false);
  const multipart = useMultipartUpload();
  const [nt] = useLoad('/notifications');

  if (!me) return null;

  const unread = L(nt).filter(x => !x.read).length;

  const save = async () => {
    setEr('');

    if (wordCount(f.bio || '') > 60) {
      setEr('Bio must be 60 words or fewer');
      return;
    }

    if (!/^[A-Za-z0-9_.-]{3,30}$/.test(f.username || '')) {
      setEr('Username must be 3-30 characters and use letters, digits, dot, dash, or underscore');
      return;
    }

    setBusy(true);
    try {
      setMe(await api('/me', { method: 'PATCH', body: f }));
      setEd(false);
    } catch (x: any) {
      setEr(x.message);
    } finally {
      setBusy(false);
    }
  };

  const changeSharing = async (sharing: boolean) => {
    setEr('');
    try {
      setMe(await api('/me', { method: 'PATCH', body: { sharing } }));
    } catch (x: any) {
      setEr(x.message);
    }
  };

  const changeAvatar = async (file?: File) => {
    if (!file) return;

    setEr('');
    setBusy(true);
    try {
      if (file.size > 20 * 1024 * 1024) {
        validateMultipartFile(file, 'image');
        const uploaded = await multipart.upload(file, 'image');
        setMe(await api('/me/avatar', { method: 'POST', body: { file_id: uploaded.fileId } }));
      } else {
        const form = new FormData();
        form.append('file', file);
        setMe(await api('/me/avatar', { method: 'POST', form }));
      }
    } catch (x: any) {
      setEr(x.message);
    } finally {
      setBusy(false);
    }
  };

  const workspace = [
    ['Courses', '📚', '/courses', 'Browse courses and community Q&A'],
    ['Notes', '📝', '/notes', 'Organize your study notes and to-dos'],
    ['Books', '📖', '/books', 'Explore textbooks and sharing resources'],
    ['Research', '🔬', '/research', 'Explore papers and research collections'],
  ] as const;

  return (
    <div>
      <div className="card profile-hero">
        <Link to="/notifications" className="bellb profile-bell" aria-label="Notifications">
          🔔{unread > 0 && <i>{unread}</i>}
        </Link>

        <div className="avwrap profile-avatar">
          <div className="avbig">
            {me.avatar_url ? (
              <img src={me.avatar_url} alt="Profile" />
            ) : (
              <span>{(me.full_name || me.username || '?').slice(0, 1).toUpperCase()}</span>
            )}
          </div>

          <label className="pill alt sm avatar-upload">
            {busy ? 'Uploading...' : 'Change picture'}
            <input
              type="file"
              accept="image/png,image/jpeg,image/gif,image/webp"
              disabled={busy}
              onChange={e => {
                changeAvatar(e.target.files?.[0]);
                e.currentTarget.value = '';
              }}
            />
          </label>
          <MultipartUploadStatus progress={multipart.progress} paused={multipart.paused} onPause={multipart.pause} onResume={multipart.resume} onCancel={() => { void multipart.cancel().catch(e => setEr(e instanceof Error ? e.message : 'Could not cancel avatar upload')); }} />
        </div>

        <div className="profile-hero-info">
          <h1>{me.full_name || me.username}</h1>
          <p className="profile-username">@{me.username}</p>
          <p className="profile-email">{me.email}</p>

          <p className="profile-bio">
            {me.bio || 'No bio added yet. Add a short summary of your study focuses and academic goals.'}
          </p>

          <div className="profile-badges">
            <span className="badge">Status: {me.status || 'Studying'}</span>
            <span className="badge">Resource Sharing: {me.sharing ? 'Active' : 'Off'}</span>
          </div>

          <button
            className="pill sm profile-edit-btn"
            onClick={() => {
              setEr('');
              setF({
                full_name: me.full_name || '',
                username: me.username,
                bio: me.bio || '',
                status: me.status || '',
              });
              setEd(true);
            }}
          >
            ✏️ Edit Profile
          </button>
        </div>
      </div>

      <div className="card profile-sharing">
        <div>
          <b>Resource Sharing</b>
          <p>Allow students to find resources in your collection.</p>
        </div>

        <button
          className={'pill sm' + (me.sharing ? '' : ' alt')}
          aria-pressed={!!me.sharing}
          onClick={() => changeSharing(!me.sharing)}
        >
          {me.sharing ? 'Sharing on' : 'Sharing off'}
        </button>
      </div>

      <Err e={er} />

      <div className="workspace-heading">
        <h2>Workspace Hub</h2>
        <p>Quick access to your learning resources.</p>
      </div>

      <div className="grid grid2 workspace-grid">
        {workspace.map(([title, icon, to, desc]) => (
          <Link key={title} className="card workspace-card" to={to}>
            <span className="workspace-icon">{icon}</span>
            <div>
              <b>{title}</b>
              <small>{desc}</small>
            </div>
          </Link>
        ))}
      </div>

      {me.role === 'admin' && (
        <div className="profile-admin">
          <Link to="/admin" className="pill alt">Open Administrator Panel</Link>
        </div>
      )}

      {ed && (
        <Modal onClose={() => setEd(false)}>
          <h3>Edit Profile</h3>

          <label>
            Full name
            <input
              maxLength={80}
              value={f.full_name || ''}
              onChange={e => setF({ ...f, full_name: e.target.value })}
            />
          </label>

          <label>
            Username
            <input
              maxLength={30}
              value={f.username || ''}
              onChange={e => setF({ ...f, username: e.target.value })}
            />
          </label>

          <label>
            Student Bio
            <textarea
              rows={3}
              maxLength={600}
              placeholder="Tell other students about yourself"
              value={f.bio || ''}
              onChange={e => setF({ ...f, bio: e.target.value })}
            />
          </label>

          <p className="c">{wordCount(f.bio || '')}/60 words</p>

          <label>
            Study Status
            <select
              value={f.status || 'Studying'}
              onChange={e => setF({ ...f, status: e.target.value })}
            >
              <option>Studying</option>
              <option>Busy</option>
              <option>Open For Research</option>
            </select>
          </label>

          <Err e={er} />

          <div className="row">
            <button className="pill alt" disabled={busy} onClick={() => setEd(false)}>Cancel</button>
            <button className="pill" disabled={busy} onClick={save}>{busy ? 'Saving...' : 'Save Changes'}</button>
          </div>
        </Modal>
      )}
    </div>
  );
}

/* ---------- Notifications ---------- */
export function Notifications() {
  const n = useNavigate(), [ns] = useLoad('/notifications');
  useEffect(() => {
    const t = setTimeout(() => api('/notifications/read', { method: 'POST' }), 1500);
    return () => clearTimeout(t);
  }, []);

  // To-do reminders get their own icon and open the Notes page (where the To-do list lives) when clicked.
  const item = (x: any) => {
    const todo = x.type === 'todo_reset_reminder';
    return (
      <p
        key={x.id}
        onClick={todo ? () => n('/notes') : undefined}
        style={todo ? { cursor: 'pointer' } : undefined}
      >
        {todo ? '📝' : '👤'} {x.text}{todo ? ' →' : ''}
      </p>
    );
  };

  return (
    <Modal onClose={() => n(-1)}>
      <h3>Notifications</h3>
      <div className="scroll" style={{ maxHeight: 420 }}>
        <b>New</b>{L(ns).filter(x => !x.read).map(item)}
        <b>Old</b>{L(ns).filter(x => x.read).map(item)}
      </div>
    </Modal>
  );
}

/* ---------- Notes ---------- */
function Upload({ onClose, done }: { onClose: () => void; done: () => void }) {
  const [col, setCol] = useState(''), [er, setEr] = useState('');
  const multipart = useMultipartUpload();
  const up = async (file?: File) => {
    if (!file) return;
    try {
      if (file.size > 20 * 1024 * 1024) {
        validateMultipartFile(file, 'lecture_notes');
        const uploaded = await multipart.upload(file, 'lecture_notes');
        await api('/notes/upload', {
          method: 'POST',
          body: { file_id: uploaded.fileId, collection: col || 'General' },
        });
      } else {
        const form = new FormData();
        form.append('file', file);
        form.append('collection', col || 'General');
        await api('/notes/upload', { method: 'POST', form });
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
        onChange={e => setCol(e.target.value)}
      />
      <div
        className="drop"
        onDragOver={e => e.preventDefault()}
        onDrop={e => {
          e.preventDefault();
          up(e.dataTransfer.files[0]);
        }}
      >
        <span style={{ fontSize: 52 }}>☁️</span>
        <b>Drag and drop your notes or slides here</b>
        <span style={{ opacity: 0.75, fontSize: 13 }}>Supported: PDF, TXT, DOCX</span>
        <label className="pill sm" style={{ cursor: 'pointer', marginTop: 8 }}>
          📁 Browse Files from Device
          <input type="file" hidden onChange={e => { up(e.target.files?.[0]); e.currentTarget.value = ''; }} />
        </label>
      </div>
      <MultipartUploadStatus progress={multipart.progress} paused={multipart.paused} onPause={multipart.pause} onResume={multipart.resume} onCancel={() => { void multipart.cancel().catch(e => setEr(e instanceof Error ? e.message : 'Could not cancel upload')); }} />
      <Err e={er} />
    </Modal>
  );
}

function Paper({ onClose, done }: { onClose: () => void; done: () => void }) {
  const navigate = useNavigate();
  const [p, setP] = useState('plain'), [c, setC] = useState('white'), [col, setCol] = useState(''), [er, setEr] = useState(''), [busy, setBusy] = useState(false);
  const ok = async () => {
    setBusy(true);
    try {
      const note = await api<{ id: number }>('/notes', { method: 'POST', body: { collection: col || 'General', paper: p, color: c } });
      done();
      onClose();
      navigate('/notes/edit/' + note.id);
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
        onChange={e => setCol(e.target.value)}
      />

      <p style={{ fontWeight: 700, fontSize: 13, margin: '16px 0 8px' }}>Paper Grid Layout</p>
      <div className="grid">
        {['plain', 'grid', 'graph'].map(t => (
          <div key={t} className="pp">
            <div className="paper" style={paperStyle(t, c)} onClick={() => setP(t)}>
              {p === t && '✔'}
            </div>
            {t === 'plain' ? 'Plain' : t[0].toUpperCase() + t.slice(1)}
          </div>
        ))}
      </div>

      <p style={{ fontWeight: 700, fontSize: 13, margin: '16px 0 8px' }}>Paper Background Tint</p>
      <div className="dots">
        {[
          ['white', '#fff'],
          ['peach', '#fdd8a8'],
          ['blue', '#8fd3f6'],
        ].map(([n, h]) => (
          <i
            key={n}
            style={{ background: h, outline: c === n ? '3px solid var(--pill)' : 'none', outlineOffset: 2 }}
            onClick={() => setC(n)}
            title={n}
          >
            {c === n && '✔'}
          </i>
        ))}
      </div>

      <Err e={er} />
      <div className="row2" style={{ marginTop: 20 }}>
        <button className="pill alt" onClick={onClose} disabled={busy}>Cancel</button>
        <button className="pill" onClick={ok} disabled={busy}>{busy ? 'Creating…' : 'Create Note'}</button>
      </div>
    </Modal>
  );
}




function Todo({ onClose }: { onClose: () => void }) {
  const [t, setT] = useState(''), [td, rl] = useLoad('/todos');
  const [er, setEr] = useState(''), [busy, setBusy] = useState(false);
  const [showBulk, setShowBulk] = useState(false), [bulk, setBulk] = useState('');
  const [editId, setEditId] = useState<number | null>(null), [editVal, setEditVal] = useState('');

  // The list only shows "today", so re-fetch every minute: it empties by itself after 12:00 AM.
  useEffect(() => { const id = setInterval(rl, 60_000); return () => clearInterval(id); }, []);

  // One place for loading / error handling: every button goes through run().
  const run = async (fn: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true); setEr('');
    try { await fn(); await rl(); }
    catch (e) { setEr(e instanceof Error ? e.message : 'Something went wrong'); }
    finally { setBusy(false); }
  };

  const add = () => t.trim() && run(async () => {
    await api('/todos', { method: 'POST', body: { text: t.trim() } });
    setT('');
  });
  const toggle = (id: number) => run(() => api('/todos/' + id, { method: 'PATCH' }));
  const del = (id: number) => run(() => api('/todos/' + id, { method: 'DELETE' }));
  const saveEdit = () => {
    const text = editVal.trim();
    if (editId === null || !text) return setEditId(null);
    run(async () => { await api('/todos/' + editId, { method: 'PUT', body: { text } }); setEditId(null); });
  };
  const fresh = () => window.confirm("Delete all of today's tasks?") &&
    run(() => api('/todos/schedule', { method: 'POST', body: { tasks: [] } }));
  const saveSchedule = () => run(async () => {
    const tasks = bulk.split('\n').map(s => s.trim()).filter(Boolean);
    await api('/todos/schedule', { method: 'POST', body: { tasks } });
    setBulk(''); setShowBulk(false);
  });

  const total = L(td).length, done = L(td).filter(x => x.done).length;

  return (
    <Modal onClose={onClose}>
      <h3>Daily Study To-Do{total ? ` (${done}/${total})` : ''}</h3>
      <div className="scroll" style={{ maxHeight: 320 }}>
        {total ? (
          L(td).map(x => (
            <div key={x.id} className="li">
              {editId === x.id ? (
                <input
                  autoFocus
                  value={editVal}
                  maxLength={300}
                  onChange={e => setEditVal(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter') saveEdit(); if (e.key === 'Escape') setEditId(null); }}
                  onBlur={saveEdit}
                />
              ) : (
                <span
  style={{
    opacity: x.done ? 0.65 : 1,
    cursor: 'pointer',
    fontWeight: 600,
    fontSize: 15,
  }}
  onClick={() => toggle(x.id)}
>
  {x.done ? '☑' : '☐'} {x.text}
</span>
              )}
              <button className="x" title="Edit" onClick={() => { setEditId(x.id); setEditVal(x.text); }}>✎</button>
              <button className="x" title="Delete" onClick={() => del(x.id)}>✕</button>
            </div>
          ))
        ) : (
          <p className="c b" style={{ padding: '24px 0', opacity: 0.8 }}>
            Nothing on your study list for today.<br />Add a study goal below!
          </p>
        )}
      </div>

      <Err e={er} />

      <div className="row" style={{ marginTop: 12 }}>
        <input
          placeholder="New task (e.g. Finish Chapter 4 exercises)…"
          value={t}
          maxLength={300}
          onChange={e => setT(e.target.value)}
          onKeyDown={e => e.key === 'Enter' && add()}
        />
        <button className="pill sm" onClick={add} disabled={busy}>Add</button>
      </div>

      {showBulk ? (
        <>
          <textarea
            rows={5}
            style={{ width: '100%', marginTop: 12 }}
            value={bulk}
            placeholder={'One task per line, e.g.\nRead Lecture 2\nFinish OS lab'}
            onChange={e => setBulk(e.target.value)}
          />
          <p className="c" style={{ fontSize: 12, opacity: 0.7 }}>This replaces today's current list.</p>
          <div className="row" style={{ marginTop: 8 }}>
            <button className="pill alt" onClick={() => setShowBulk(false)}>Cancel</button>
            <button className="pill" onClick={saveSchedule} disabled={busy}>Save schedule</button>
          </div>
        </>
      ) : (
        <div className="row" style={{ marginTop: 14 }}>
          <button className="pill alt" onClick={() => setShowBulk(true)}>Create New Schedule</button>
          <button className="pill alt" onClick={fresh} disabled={busy}>Reset All Daily Tasks</button>
        </div>
      )}
      <p className="c" style={{ fontSize: 12, opacity: 0.7, marginTop: 8 }}>
        To-do items automatically reset at 12:00 AM
      </p>
    </Modal>
  );
}






export function Notes() {
  const [q, setQ] = useState(''), [notes, rl] = useLoad('/notes?q=' + encodeURIComponent(q), [q]), [m, setM] = useState<string | null>(null);
  const cols = [...new Set(L(notes).map(x => x.collection))] as string[];
  const [renameCol, setRenameCol] = useState<string | null>(null);
  const [renameVal, setRenameVal] = useState('');
  const [renameErr, setRenameErr] = useState('');
  const [renameBusy, setRenameBusy] = useState(false);

  const handleRenameCol = async () => {
    const trimmed = renameVal.trim();
    if (!trimmed) {
      setRenameErr('Folder name is required');
      return;
    }
    if (trimmed === renameCol) {
      setRenameCol(null);
      return;
    }
    setRenameBusy(true);
    setRenameErr('');
    try {
      await api('/notes/collections/' + encodeURIComponent(renameCol || ''), {
        method: 'PATCH',
        body: { name: trimmed },
      });
      setRenameCol(null);
      setRenameBusy(false);
      rl();
    } catch (e: any) {
      setRenameErr(e?.message || 'Failed to rename folder');
      setRenameBusy(false);
    }
  };

  const [delCol, setDelCol] = useState<string | null>(null);
  const [delBusy, setDelBusy] = useState(false);
  const [delErr, setDelErr] = useState('');

  const handleDeleteCol = async () => {
    if (!delCol) return;
    setDelBusy(true);
    setDelErr('');
    try {
      const inFolder = L(notes).filter(x => x.collection === delCol);
      await Promise.all(inFolder.map(x => api('/notes/' + x.id, { method: 'DELETE' })));
      setDelCol(null);
      rl();
    } catch (e: any) {
      setDelErr(e?.message || 'Failed to delete folder');
    } finally {
      setDelBusy(false);
    }
  };

  return (
    <div>
      <h1>My Study Notes</h1>
      <p>Organize, create, and review class notes and daily schedules</p>

      <Search v={q} set={setQ} ph="Search by note title or keyword..." />

      {q ? (
        L(notes).map(x => (
          <Link
            key={x.id}
            className="card"
            style={{ display: 'block', color: 'inherit', textDecoration: 'none' }}
            to={'/notes/' + encodeURIComponent(x.collection)}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <b>{x.title}</b>
              <span className="badge">{x.collection}</span>
            </div>
          </Link>
        ))
      ) : (
        <>
          <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 18, margin: '22px 0' }}>
            <button className="tile ic" onClick={() => setM('up')} style={{ minHeight: 140, padding: '22px 16px' }}>
              <span style={{ fontSize: 38, marginBottom: 8 }}>☁️</span>
              <span style={{ fontSize: 16, fontWeight: 800 }}>Upload A new Note</span>
            </button>
            <button className="tile ic" onClick={() => setM('paper')} style={{ minHeight: 140, padding: '22px 16px' }}>
              <span style={{ fontSize: 38, marginBottom: 8 }}>➕</span>
              <span style={{ fontSize: 16, fontWeight: 800 }}>Create A New Note</span>
            </button>
            <button className="tile ic" onClick={() => setM('todo')} style={{ minHeight: 140, padding: '22px 16px' }}>
              <span style={{ fontSize: 38, marginBottom: 8 }}>📅</span>
              <span style={{ fontSize: 16, fontWeight: 800 }}>To do list</span>
            </button>
          </div>

          <h2 style={{ textAlign: 'center', marginTop: 38, marginBottom: 20, fontSize: 26 }}>My Collection</h2>
          {cols.length ? (
            <div className="grid">
              {cols.map(c => (
                <div key={c} style={{ position: 'relative' }}>
                  <Link className="tile" to={'/notes/' + encodeURIComponent(c)}>
                    <span style={{ fontSize: 26 }}>🗂️</span>
                    <span style={{ fontWeight: 800 }}>{c}</span>
                  </Link>
                  <KebabMenu
                    items={[
                      { label: 'Rename', icon: '✏️', onClick: () => { setRenameCol(c); setRenameVal(c); setRenameErr(''); setRenameBusy(false); } },
                      { label: 'Delete', icon: '🗑️', danger: true, onClick: () => { setDelErr(''); setDelCol(c); } },
                    ]}
                  />
                </div>
              ))}
            </div>
          ) : (
            <div className="card" style={{ textAlign: 'center', padding: '36px 16px', opacity: 0.85 }}>
              <p className="b" style={{ fontSize: 16 }}>No note collections yet.</p>
              <p style={{ fontSize: 14 }}>Click "Create A New Note" or "Upload" above to begin your first notebook.</p>
            </div>
          )}
        </>
      )}

      {renameCol && (
        <Modal onClose={() => !renameBusy && setRenameCol(null)}>
          <h3>Rename Folder</h3>
          <p style={{ fontSize: 13, opacity: 0.8, marginBottom: 12 }}>
            Enter a new name for <b>"{renameCol}"</b>:
          </p>
          <input
            placeholder="Folder name (e.g. CSE 3109)"
            value={renameVal}
            onChange={e => { setRenameVal(e.target.value); setRenameErr(''); }}
            onKeyDown={e => e.key === 'Enter' && handleRenameCol()}
            maxLength={30}
            autoFocus
          />
          <Err e={renameErr} />
          <div className="row2" style={{ marginTop: 20 }}>
            <button className="pill alt" onClick={() => setRenameCol(null)} disabled={renameBusy}>Cancel</button>
            <button className="pill" onClick={handleRenameCol} disabled={renameBusy}>{renameBusy ? 'Renaming…' : 'Rename'}</button>
          </div>
        </Modal>
      )}

      {delCol && (
        <ConfirmModal
          title="Delete Folder"
          message={<>Delete <b>"{delCol}"</b> and all {L(notes).filter(x => x.collection === delCol).length} note(s) inside it? This cannot be undone.</>}
          busy={delBusy}
          error={delErr}
          onConfirm={handleDeleteCol}
          onClose={() => setDelCol(null)}
        />
      )}

      {m === 'up' && <Upload onClose={() => setM(null)} done={rl} />}
      {m === 'paper' && <Paper onClose={() => setM(null)} done={rl} />}
      {m === 'todo' && <Todo onClose={() => setM(null)} />}
    </div>
  );
}

export function Collection() {
  const { name } = useParams();
  const navigate = useNavigate();
  const [ns, rl] = useLoad('/notes?collection=' + encodeURIComponent(name || ''), [name]);
  const [allCols] = useLoad('/notes/collections');

  const [renameModal, setRenameModal] = useState(false);
  const [renameVal, setRenameVal] = useState(name || '');
  const [renameErr, setRenameErr] = useState('');
  const [renameBusy, setRenameBusy] = useState(false);

  const [moveNote, setMoveNote] = useState<any | null>(null);
  const [moveTarget, setMoveTarget] = useState(name || '');
  const [newFolderName, setNewFolderName] = useState('');
  const [moveErr, setMoveErr] = useState('');
  const [moveBusy, setMoveBusy] = useState(false);

  // The API may return plain strings or objects, so handle both shapes.
  const existingFolders: string[] = Array.from(
    new Set([
      name || '',
      ...L(allCols)
        .map((c: any) => (typeof c === 'string' ? c : c?.name || c?.collection || c?.title || c?.course_code || ''))
        .filter(Boolean),
    ])
  );

  const handleRename = async () => {
    const trimmed = renameVal.trim();
    if (!trimmed) {
      setRenameErr('Folder name is required');
      return;
    }
    if (trimmed === name) {
      setRenameModal(false);
      return;
    }
    setRenameBusy(true);
    setRenameErr('');
    try {
      await api('/notes/collections/' + encodeURIComponent(name || ''), {
        method: 'PATCH',
        body: { name: trimmed },
      });
      setRenameModal(false);
      setRenameBusy(false);
      navigate('/notes/' + encodeURIComponent(trimmed), { replace: true });
    } catch (err: any) {
      setRenameErr(err?.message || 'Failed to rename folder');
      setRenameBusy(false);
    }
  };

  const handleMove = async () => {
    const finalFolder = moveTarget === '__NEW__' ? newFolderName.trim() : moveTarget.trim();
    if (!finalFolder) {
      setMoveErr('Folder name is required');
      return;
    }
    if (finalFolder === name) {
      setMoveNote(null);
      return;
    }
    setMoveBusy(true);
    setMoveErr('');
    try {
      await api('/notes/' + moveNote.id, {
        method: 'PUT',
        body: { collection: finalFolder },
      });
      setMoveNote(null);
      setMoveBusy(false);
      rl();
    } catch (err: any) {
      setMoveErr(err?.message || 'Failed to move note');
      setMoveBusy(false);
    }
  };

  const [delNote, setDelNote] = useState<any | null>(null);
  const [delBusy, setDelBusy] = useState(false);
  const [delErr, setDelErr] = useState('');

  const handleDeleteNote = async () => {
    if (!delNote) return;
    setDelBusy(true);
    setDelErr('');
    try {
      await api('/notes/' + delNote.id, { method: 'DELETE' });
      setDelNote(null);
      rl();
    } catch (e: any) {
      setDelErr(e?.message || 'Failed to delete note');
    } finally {
      setDelBusy(false);
    }
  };

  return (
    <div>
      <Back />
      <div className="page-hero" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
        <div className="page-hero__info">
          <h1><span>📁</span> {name}</h1>
          <p>{L(ns).length} notes in this collection</p>
        </div>
        <button
          type="button"
          className="pill sm alt"
          onClick={() => {
            setRenameVal(name || '');
            setRenameErr('');
            setRenameModal(true);
          }}
          style={{ display: 'flex', alignItems: 'center', gap: 6 }}
        >
          <span>✏️</span> Rename Folder
        </button>
      </div>

      <div className="grid">
        {L(ns).map((n: any) => (
          <div key={n.id} style={{ position: 'relative' }}>
            <div
              className="pp"
              style={{ cursor: 'pointer' }}
              onClick={() => navigate('/notes/edit/' + n.id)}
            >
              <div className="paper" style={paperStyle(n.paper, n.color)} />
              <span style={{ display: 'block', marginTop: 8, fontWeight: 700 }}>{n.title}</span>
            </div>
            <KebabMenu
              items={[
                { label: 'Move', icon: '📁', onClick: () => { setMoveNote(n); setMoveTarget(name || ''); setNewFolderName(''); setMoveErr(''); } },
                { label: 'Delete', icon: '🗑️', danger: true, onClick: () => { setDelErr(''); setDelNote(n); } },
              ]}
            />
          </div>
        ))}
      </div>

      {L(ns).length === 0 && <p className="c">This folder is empty.</p>}

      {delNote && (
        <ConfirmModal
          title="Delete Note"
          message={<>Delete <b>"{delNote.title}"</b>? This cannot be undone.</>}
          busy={delBusy}
          error={delErr}
          onConfirm={handleDeleteNote}
          onClose={() => setDelNote(null)}
        />
      )}

      {renameModal && (
        <Modal onClose={() => !renameBusy && setRenameModal(false)}>
          <h3>Rename Folder</h3>
          <p style={{ fontSize: 13, opacity: 0.8, marginBottom: 12 }}>
            Enter a new name for <b>"{name}"</b>:
          </p>
          <input
            placeholder="Folder name (e.g. CSE 3109)"
            value={renameVal}
            onChange={e => { setRenameVal(e.target.value); setRenameErr(''); }}
            onKeyDown={e => e.key === 'Enter' && handleRename()}
            maxLength={30}
            autoFocus
          />
          <Err e={renameErr} />
          <div className="row2" style={{ marginTop: 20 }}>
            <button className="pill alt" onClick={() => setRenameModal(false)} disabled={renameBusy}>Cancel</button>
            <button className="pill" onClick={handleRename} disabled={renameBusy}>{renameBusy ? 'Renaming…' : 'Rename'}</button>
          </div>
        </Modal>
      )}

      {moveNote && (
        <Modal onClose={() => !moveBusy && setMoveNote(null)}>
          <h3>Move Note</h3>
          <p style={{ fontSize: 13, opacity: 0.8, marginBottom: 12 }}>
            Move <b>"{moveNote.title}"</b> to another folder:
          </p>

          <label style={{ fontSize: 13, fontWeight: 700, display: 'block', marginBottom: 6 }}>
            Destination folder:
          </label>
          <select
            value={moveTarget}
            onChange={e => setMoveTarget(e.target.value)}
            style={{ width: '100%', marginBottom: 12 }}
          >
            {existingFolders.map(fo => (
              <option key={fo} value={fo}>
                {fo} {fo === name ? '(current)' : ''}
              </option>
            ))}
            <option value="__NEW__">+ Create a new folder…</option>
          </select>

          {moveTarget === '__NEW__' && (
            <input
              placeholder="New folder name (e.g. STAT 3107)"
              value={newFolderName}
              onChange={e => { setNewFolderName(e.target.value); setMoveErr(''); }}
              onKeyDown={e => e.key === 'Enter' && handleMove()}
              maxLength={30}
              autoFocus
            />
          )}

          <Err e={moveErr} />
          <div className="row2" style={{ marginTop: 20 }}>
            <button className="pill alt" onClick={() => setMoveNote(null)} disabled={moveBusy}>Cancel</button>
            <button className="pill" onClick={handleMove} disabled={moveBusy}>{moveBusy ? 'Moving…' : 'Move Note'}</button>
          </div>
        </Modal>
      )}
    </div>
  );
}

/* ---------- Books & research ---------- */
export function Items({ kind }: { kind: 'book' | 'paper' }) {
  const book = kind === 'book';
  const [mine, rl] = useLoad('/items?kind=' + kind);
  const [q, setQ] = useState('');
  const [res, setRes] = useState<any[] | null>(null);
  const [sel, setSel] = useState<string | null>(null);
  const [add, setAdd] = useState(false);
  const [f, setF] = useState<any>({});
  const [msg, setMsg] = useState('');
  const search = () => api(`/items/search?kind=${kind}&q=${encodeURIComponent(q)}`).then(setRes);
  const del = async (id: string | number) => { await api('/items/' + id, { method: 'DELETE' }); rl(); };
  const fields = [...new Set(L(mine).map(x => x.field || 'General'))] as string[];

  return (
    <div>
      <h1>{book ? 'Search A Book' : 'Research Papers'}</h1>
      <Search v={q} set={setQ} ph={book ? 'Type a book title or author name' : "Type a research topic or publication's name"} onEnter={search} />
      {res && (res.length === 0
        ? <p className="c">No members with sharing enabled have this.</p>
        : res.map((x: any) => (
          <div key={x.resource_id + '-' + x.owner_id} className="card row">
            <span><b>{x.title}</b> {x.author}<br /><small>{x.username} · {x.tier}</small></span>
            <button
              className="pill sm"
              onClick={() => api('/requests', { method: 'POST', body: { resource_id: x.resource_id, owner_id: x.owner_id } })
                .then(() => setMsg('Request sent!'))
                .catch((e: any) => setMsg(e.message))}
            >
              Request
            </button>
          </div>
        )))}
      <Err e={msg} />
      <h2>{book ? 'My Books' : 'My Personal Collection'}</h2>
      {book ? (
        <div className="grid">
          {L(mine).map((x, i) => (
            <div key={x.id} className="pp">
              <div className="cover" style={{ background: COV[i % COV.length] }}>{x.title}</div>
              {x.title}
              <button className="x" onClick={() => del(x.id)}>✕</button>
            </div>
          ))}
          <button className="tile" onClick={() => setAdd(true)}>＋</button>
        </div>
      ) : (
        <>
          <div className="grid">
            {fields.map(t => <button key={t} className="tile" onClick={() => setSel(t)}>{t}</button>)}
            <button className="tile" onClick={() => setAdd(true)}>＋</button>
          </div>
          {sel && L(mine).filter(x => (x.field || 'General') === sel).map(x => (
            <div key={x.id} className="card row">{x.title}<button className="x" onClick={() => del(x.id)}>✕</button></div>
          ))}
        </>
      )}
      {add && (
        <Modal onClose={() => setAdd(false)}>
          <h3>Add {book ? 'a book' : 'a paper'}</h3>
          <input placeholder="Title" onChange={e => setF({ ...f, title: e.target.value })} />
          <input placeholder="Author" onChange={e => setF({ ...f, author: e.target.value })} />
          {!book && <input placeholder="Field (AI/ML, Cyber Security, Data Science…)" onChange={e => setF({ ...f, field: e.target.value })} />}
          <button
            className="pill"
            style={{ width: '100%' }}
            onClick={async () => {
              await api('/items', { method: 'POST', body: { ...f, kind } });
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
  const [sp] = useSearchParams(), [q, setQ] = useState(sp.get('q') || ''), showAll = q || sp.get('all');
  const [res] = useLoad('/courses?all=1&q=' + encodeURIComponent(q), [q]), [mine] = useLoad('/my-courses');
  return (
    <div>
      <h1>My Courses</h1>
      <Search v={q} set={setQ} ph="Type a course or playlist name" />
      {showAll && <><h2>All Courses</h2><Tiles list={res} to={c => '/courses/' + c.id} /></>}
      <h2>My Personal Collection</h2><Tiles list={mine} to={c => '/courses/' + c.id} />
    </div>
  );
}

export function Course() {
  const { id } = useParams(), [d] = useLoad('/courses/' + id), [pl, setPl] = useState<any>(null), [q, setQ] = useState('');
  const [qs, rl] = useLoad(pl ? `/playlists/${pl}/questions?q=${encodeURIComponent(q)}` : '/my-courses', [pl, q]);
  const [t, setT] = useState(''), [b, setB] = useState(''), [er, setEr] = useState(''), [all, setAll] = useState(false);
  const [questionFile, setQuestionFile] = useState<File | null>(null), [asking, setAsking] = useState(false);
  const multipart = useMultipartUpload();
  useEffect(() => { if (d?.playlists?.[0] && !pl) setPl(d.playlists[0].id); }, [d]);
  const ask = async () => {
    if (asking) return;
    setAsking(true);
    try {
      if (questionFile && questionFile.size > 20 * 1024 * 1024) {
        validateMultipartFile(questionFile, 'lecture_notes');
        const uploaded = await multipart.upload(questionFile, 'lecture_notes');
        await api(`/playlists/${pl}/questions`, { method: 'POST', body: { title: t, body: b, file_id: uploaded.fileId } });
      } else if (questionFile) {
        const form = new FormData();
        form.append('title', t);
        form.append('body', b);
        form.append('file', questionFile);
        await api(`/playlists/${pl}/questions`, { method: 'POST', form });
      } else {
        await api(`/playlists/${pl}/questions`, { method: 'POST', body: { title: t, body: b } });
      }
      setT(''); setB(''); setQuestionFile(null); setEr(''); rl();
    } catch (x: any) { setEr(x.message); }
    finally { setAsking(false); }
  };
  return (
    <div>
      <Back /><h1>Search Courses</h1>
      <div className="row2">
        <button className="pill sm" onClick={() => api('/my-courses/' + id, { method: 'POST' })}>+ My Courses</button>
        <button className="pill alt sm" onClick={() => api('/my-courses/' + id, { method: 'DELETE' })}>Remove</button>
      </div>
      <div className="grid grid2">
        {L(d?.playlists).map(p => (
          <button key={p.id} className={'tile pl' + (p.id === pl ? ' on' : '')} onClick={() => setPl(p.id)}>
            ▶<small>Playlist by<br />{p.creator || '—'}</small>
          </button>
        ))}
      </div>
      <p style={{ textAlign: 'right' }}><u>See more...</u></p>
      <div className="pill alt" style={{ cursor: 'default' }}>Search related topics</div>
      {L(d?.related).slice(0, all ? 99 : 3).map(r => <div key={r.topic} className="rel"><i />{r.topic}</div>)}
      <button className="rel" onClick={() => setAll(!all)}><i />View more....</button>
      <h2>Q&A</h2><Search v={q} set={setQ} ph="Search earlier questions" />
      {L(qs).filter(x => x.snippet !== undefined).map(x => (
        <Link key={x.id} to={'/questions/' + x.id} className="card" style={{ display: 'block', color: 'inherit', textDecoration: 'none' }}>
          <b>{x.title}</b><br />{x.snippet}<br /><small>{x.answers} answers · {x.username}</small>
        </Link>
      ))}
      <h3>Ask a question</h3>
      <input placeholder="Title" value={t} onChange={e => setT(e.target.value)} />
      <textarea rows={3} placeholder="Describe your doubt" value={b} onChange={e => setB(e.target.value)} />
      <label className="pill alt sm">Attach a document<input type="file" accept=".pdf,.txt,.md,application/pdf,text/plain,text/markdown" onChange={e => { setQuestionFile(e.target.files?.[0] ?? null); e.currentTarget.value = ''; }} /></label>
      {questionFile && <small>{questionFile.name}</small>}
      <MultipartUploadStatus progress={multipart.progress} paused={multipart.paused} onPause={multipart.pause} onResume={multipart.resume} onCancel={() => { void multipart.cancel().catch(e => setEr(e instanceof Error ? e.message : 'Could not cancel upload')); }} />
      <Err e={er} /><button className="pill" style={{ width: '100%' }} disabled={asking} onClick={ask}>{asking ? 'Sending…' : 'Ask'}</button>
    </div>
  );
}

export function Question() {
  const { id } = useParams(), [d, rl] = useLoad('/questions/' + id), [a, setA] = useState('');
  const rep = (kind: string, target_id: string | number) =>
    api('/reports', { method: 'POST', body: { kind, target_id, reason: 'inappropriate' } }).then(() => alert('Reported'));
  if (!d?.question) return null;
  return (
    <div>
      <Back /><h1>{d.question.title}</h1>
      <div className="card">
        {d.question.body}<br /><small>by {d.question.username}</small>{' '}
        <button className="pill alt sm" onClick={() => rep('question', Number(id))}>Report</button>
      </div>
      {L(d.answers).map((x: any) => (
        <div key={x.id} className="card">
          {x.body}<br /><small>{x.username}</small>{' '}
          <button className="pill alt sm" onClick={() => rep('answer', x.id)}>Report</button>
        </div>
      ))}
      <textarea rows={3} placeholder="Your answer" value={a} onChange={e => setA(e.target.value)} />
      <button
        className="pill"
        style={{ width: '100%' }}
        onClick={async () => {
          await api(`/questions/${id}/answers`, { method: 'POST', body: { body: a } });
          setA('');
          rl();
        }}
      >
        Answer
      </button>
    </div>
  );
}

/* ---------- Messages ---------- */
export function Messages() {
  const [tab, setTab] = useState('in'), [dir, setDir] = useState('to'), [inbox] = useLoad('/inbox', [tab]);
  const [to, rt] = useLoad('/requests?dir=to', [tab, dir]), [from, rf] = useLoad('/requests?dir=from', [tab, dir]);
  const [q, setQ] = useState(''), [us, setUs] = useState<any[]>([]);
  const [busyId, setBusyId] = useState<string | number | null>(null);
  const multipart = useMultipartUpload();
  const act = (id: string | number, action: string) =>
    api('/requests/' + id, { method: 'PATCH', body: { action } }).then(() => { rt(); rf(); });
  const send = async (id: string | number, kind: 'book' | 'paper', ev: React.ChangeEvent<HTMLInputElement>) => {
    const file = ev.target.files?.[0];
    ev.target.value = '';
    if (!file) return;
    setBusyId(id);
    try {
      if (file.size > 20 * 1024 * 1024) {
        const category: MultipartCategory = kind === 'book' ? 'textbook' : 'paper';
        validateMultipartFile(file, category);
        const uploaded = await multipart.upload(file, category);
        await api(`/requests/${id}/send`, { method: 'POST', body: { file_id: uploaded.fileId } });
      } else {
        const form = new FormData();
        form.append('file', file);
        await api(`/requests/${id}/send`, { method: 'POST', form });
      }
      rt();
      rf();
      alert('File sent');
    } catch (e: any) {
      alert(e.message);
    } finally {
      setBusyId(null);
    }
  };
  const rate = (id: string | number, right: boolean) => {
    if (!window.confirm(right
      ? 'Mark this file as the RIGHT resource? The sender earns points and you cannot undo this.'
      : 'Mark this file as the WRONG resource? The sender loses points and you cannot undo this.')) return;
    api(`/requests/${id}/rate`, { method: 'POST', body: { right } }).then(rf).catch((e: any) => alert(e.message));
  };
  const sendSaved = (id: string | number) =>
    api(`/requests/${id}/send`, { method: 'POST' })
      .then(() => { rt(); alert('File sent'); })
      .catch((e: any) => alert(e.message));
  const list = dir === 'to' ? L(to) : L(from);
  return (
    <div>
      <h1>Messages</h1>
      <MultipartUploadStatus
        progress={multipart.progress}
        paused={multipart.paused}
        onPause={multipart.pause}
        onResume={multipart.resume}
        onCancel={() => { void multipart.cancel().catch((e: unknown) => alert(e instanceof Error ? e.message : 'Could not cancel upload')); }}
      />
      <Search
        v={q}
        set={v => { setQ(v); if (v.length > 1) api('/users/search?q=' + encodeURIComponent(v)).then(setUs); }}
        ph="Type a username or mail address"
      />
      {q && L(us).map(u => (
        <Link key={u.id} to={'/chat/' + u.id} state={{ name: u.username }} className="card row" style={{ color: 'inherit', textDecoration: 'none' }}>
          <Av n={u.username} />{u.username}
        </Link>
      ))}
      <div className="row2">
        <button className={'pill' + (tab === 'in' ? '' : ' alt')} onClick={() => setTab('in')}>Inbox</button>
        <button className={'pill' + (tab === 'req' ? '' : ' alt')} onClick={() => setTab('req')}>Requests</button>
      </div>
      {tab === 'in' ? (
        L(inbox).map(m => (
          <Link key={m.partner_id} to={'/chat/' + m.partner_id} state={{ name: m.username }} className="row" style={{ color: 'inherit', textDecoration: 'none', margin: '14px 0' }}>
            <Av n={m.username} />
            <div style={{ flex: 1 }}>
              <div className="row"><b>{m.username}</b><b>{ago(m.created_at)}</b></div>
              <small>{m.attachment ? 'Sent an attachment' : m.body}</small>
            </div>
          </Link>
        ))
      ) : (
        <>
          <div className="cap">
            <button className={dir === 'to' ? 'on' : ''} onClick={() => setDir('to')}>To Me</button>
            <button className={dir === 'from' ? 'on' : ''} onClick={() => setDir('from')}>From Me</button>
          </div>
          {list.map(x => (
            <div key={x.id} className="row" style={{ margin: '14px 0', alignItems: 'flex-start' }}>
              <Av n={x.username} />
              <div style={{ flex: 1 }}>
                <div className="row"><b>{x.username}</b><b>{ago(x.created_at)}</b></div>
                <small>"{x.title}" · {x.status}</small><br />
                {dir === 'to' && x.status === 'pending' && (
                  <>
                    <button className="pill sm" onClick={() => act(x.id, 'accept')}>Accept</button>
                    <button className="pill alt sm" onClick={() => act(x.id, 'reject')}>Reject</button>
                  </>
                )}
                {dir === 'to' && x.status === 'accepted' && (
                  <>
                    {x.has_stored_file && (
                      <button className="pill sm" disabled={busyId === x.id || multipart.busy} onClick={() => sendSaved(x.id)}>Send my saved file</button>
                    )}
                    <label className={'pill sm' + (x.has_stored_file ? ' alt' : '')}>
                      {x.has_stored_file ? 'Send a different file' : 'Send file'}
                      <input type="file" hidden disabled={busyId === x.id || multipart.busy} onChange={ev => { void send(x.id, x.kind, ev); }} />
                    </label>
                  </>
                )}
                {dir === 'from' && (x.status === 'pending' || x.status === 'accepted') && (
                  <button className="pill sm" onClick={() => act(x.id, 'cancel')}>Cancel Request</button>
                )}
                {dir === 'from' && x.status === 'sent' && (
                  <>
                    <button
                      className="pill sm"
                      onClick={() => api(`/requests/${x.id}/save`, { method: 'POST' })
                        .then(() => alert('Saved to your collection'))
                        .catch((e: any) => alert(e.message))}
                    >
                      Save
                    </button>
                    <button className="pill sm" onClick={() => rate(x.id, true)}>Right resource</button>
                    <button className="pill alt sm" onClick={() => rate(x.id, false)}>Wrong resource</button>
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
  const { uid } = useParams(), { state } = useLocation(), [ms, rl] = useLoad('/messages/' + uid), [t, setT] = useState(''), [er, setEr] = useState('');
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
        const category: MultipartCategory = /\.zip$/i.test(file.name) ? 'source_archive'
          : /\.(pptx?)$/i.test(file.name) ? 'presentation'
            : /^video\//i.test(file.type) ? 'video'
              : 'lecture_notes';
        validateMultipartFile(file, category);
        const uploaded = await multipart.upload(file, category);
        await api('/messages/' + uid, { method: 'POST', body: { body: t, file_id: uploaded.fileId } });
      } else if (file) {
        const form = new FormData();
        form.append('file', file);
        if (t) form.append('body', t);
        await api('/messages/' + uid, { method: 'POST', form });
      } else {
        await api('/messages/' + uid, { method: 'POST', body: { body: t } });
      }
      setT(''); setEr(''); rl();
    } catch (x: any) { setEr(x.message); }
    finally { setBusy(false); }
  };
  return (
    <div>
      <div className="row">
        <Back /><Av n={state?.name} />
        <h2 style={{ flex: 1, textAlign: 'left' }}>{state?.name || 'Chat'}</h2>
        <button className="pill alt sm" onClick={() => api('/blocks/' + uid, { method: 'POST' }).then(() => alert('Blocked'))}>Block</button>
      </div>
      {L(ms).map(m => (
        <div key={m.id} className={'msg' + (m.sender_id === me?.id ? ' me' : '')}>
          {m.body}
          {m.attachment && <><br /><a href={m.attachment} target="_blank" rel="noreferrer">📎 Attachment</a></>}
          <br /><small>{new Date(m.created_at).toLocaleString()}</small>
        </div>
      ))}
      <MultipartUploadStatus
        progress={multipart.progress}
        paused={multipart.paused}
        onPause={multipart.pause}
        onResume={multipart.resume}
        onCancel={() => { void multipart.cancel().catch((x: unknown) => setEr(x instanceof Error ? x.message : 'Could not cancel upload')); }}
      />
      <Err e={er} />
      <input value={t} placeholder="Message" onChange={e => setT(e.target.value)} onKeyDown={e => e.key === 'Enter' && send()} />
      <div className="row">
        <button className="pill sm" disabled={busy || (!t.trim() && !multipart.busy)} onClick={() => send()}>Send</button>
        <label className="pill alt sm">
          📎 Attach
          <input
            type="file"
            hidden
            disabled={busy}
            onChange={ev => {
              const file = ev.target.files?.[0];
              if (!file) return;
              ev.target.value = '';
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
  const [h, setH] = useState<{ role: string; content: string }[]>([]), [t, setT] = useState(''), [busy, setBusy] = useState(false);
  const ask = async () => {
    const hist = h, question = t;
    setH([...h, { role: 'user', content: question }]);
    setBusy(true);
    setT('');
    try {
      const { answer } = await api('/ai', { method: 'POST', body: { question, history: hist } });
      setH(x => [...x, { role: 'assistant', content: answer }]);
    } catch (e: any) {
      setH(x => [...x, { role: 'assistant', content: e.message }]);
    }
    setBusy(false);
  };
  return (
    <div>
      <h1>🤖 Study Assistant</h1>
      <p className="c"><small>AI answers may be inaccurate.</small></p>
      {h.map((m, i) => <div key={i} className={'msg' + (m.role === 'user' ? ' me' : '')}>{m.content}</div>)}
      {busy && <p className="c">Thinking…</p>}
      <input value={t} placeholder="Explain Tchebysheff’s theorem…" onChange={e => setT(e.target.value)} onKeyDown={e => e.key === 'Enter' && t && !busy && ask()} />
      <div className="row">
        <button className="pill sm" disabled={busy || !t} onClick={ask}>Ask</button>
        <button className="pill alt sm" onClick={() => setH([])}>Clear</button>
      </div>
    </div>
  );
}

/* ---------- Settings ---------- */
export function Settings({ setMe }: { setMe: (profile: any) => void }) {
  const [m, setM] = useState<string | null>(null);
  const [f, setF] = useState<any>({});
  const [msg, setMsg] = useState('');
  const [bl, setBl] = useState<any[] | null>(null);
  const [cn, setCn] = useState<any[] | null>(null);
  const [listError, setListError] = useState('');
  const [listLoading, setListLoading] = useState(false);
  const [currentTheme, setCurrentTheme] = useState(getSavedThemeId());

  useEffect(() => {
    if (m !== 'blk' && m !== 'conn') return;

    setListLoading(true);
    setListError('');

    api(m === 'blk' ? '/blocks' : '/connections')
      .then((data: any) => m === 'blk' ? setBl(data) : setCn(data))
      .catch((e: any) => setListError(e.message))
      .finally(() => setListLoading(false));
  }, [m]);

  const close = () => {
    setM(null);
    setMsg('');
    setF({});
    setListError('');
  };

  const submit = (path: string) =>
    api(path, { method: 'POST', body: f })
      .then((d: any) => {
        if (path === '/me/password') {
          setMsg('Password updated, please sign in again.');
          window.setTimeout(() => logout(), 600);
          return;
        }
        setMsg(
          d?.needs_code
            ? 'A verification code was sent to the new e-mail. Enter it below to confirm.'
            : 'Updated!'
        );
      })
      .catch((e: any) => setMsg(e.message));

  const pickTheme = async (themeDef: ThemeDefinition) => {
    applyTheme(themeDef.id);
    setCurrentTheme(themeDef.id);
    setMsg('');

    try {
      const updated = await api('/me', {
        method: 'PATCH',
        body: { theme: themeDef.mode }
      });
      setMe(updated);
      setMsg('Theme updated.');
    } catch (e: any) {
      setMsg('Theme applied locally. Server preference could not be saved.');
    }
  };

  const rows = [
    ['theme', '🎨', 'Theme & Color Palette', 'Customize StudyPath colors'],
    ['pw', '🔒', 'Change Password', 'Update your login password securely'],
    ['mail', '✉️', 'Change Mail Address', 'Change or verify your registered email'],
    ['conn', '👥', 'My Connections', 'Classmates and study buddies'],
    ['blk', '🚫', 'Blocked Accounts', 'Manage blocked users'],
  ];

  return (
    <div>
      <h1>Settings & Preferences</h1>
      <p>Manage themes, account credentials, and study network preferences</p>

      <div style={{ marginTop: 20 }}>
        {rows.map(([k, icon, title, desc]) => (
          <button key={k} className="set" onClick={() => setM(k)}>
            <div className="settings-row-content">
              <span className="settings-row-icon">{icon}</span>
              <div className="settings-row-info">
                <b>{title}</b>
                <span>{desc}</span>
              </div>
            </div>
            <span>›</span>
          </button>
        ))}
      </div>

      {m && (
        <Modal onClose={close}>
          {m === 'theme' && (
            <>
              <h3>Choose Theme Palette</h3>
              <p className="theme-description">Select a comfortable color scheme for reading and focus.</p>

              <div className="theme-picker-grid">
                {THEMES.map(th => {
                  const isActive = currentTheme === th.id;

                  return (
                    <button
                      key={th.id}
                      type="button"
                      className={`theme-option ${isActive ? 'active' : ''}`}
                      onClick={() => pickTheme(th)}
                    >
                      {isActive && <span className="theme-check">✓ Active</span>}

                      <div
                        className="theme-swatch"
                        style={{ background: `linear-gradient(135deg, ${th.preview.bg1}, ${th.preview.bg2})` }}
                      >
                        <div className="theme-swatch-dot" style={{ background: th.preview.ink }} />
                        <div className="theme-swatch-dot" style={{ background: th.preview.tile }} />
                        <div className="theme-swatch-dot" style={{ background: th.preview.pill }} />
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

          {m === 'pw' && (
            <>
              <h3>Change Password</h3>
              <input
                type="password"
                autoComplete="current-password"
                placeholder="Current password"
                onChange={e => setF({ ...f, current_password: e.target.value })}
              />
              <input
                type="password"
                autoComplete="new-password"
                placeholder="New password (8+ characters, letter, number, special character)"
                onChange={e => setF({ ...f, password: e.target.value })}
              />
              <input
                type="password"
                autoComplete="new-password"
                placeholder="Confirm new password"
                onChange={e => setF({ ...f, confirm: e.target.value })}
              />
              <button className="pill" onClick={() => submit('/me/password')}>Change Password</button>
            </>
          )}

          {m === 'mail' && (
            <>
              <h3>Change Mail Address</h3>
              <input
                placeholder="Enter New Mail ID:"
                onChange={e => setF({ ...f, email: e.target.value })}
              />
              <input
                placeholder="Confirm Mail ID:"
                onChange={e => setF({ ...f, confirm: e.target.value })}
              />
              <button className="pill" onClick={() => submit('/me/email')}>Send Verification Code</button>
              <input
                placeholder="Code from the new e-mail"
                onChange={e => setF({ ...f, code: e.target.value })}
              />
              <button className="pill alt" onClick={() => submit('/me/email/confirm')}>Confirm Email Change</button>
            </>
          )}

          {m === 'conn' && (
            <>
              <h3>My Connections</h3>

              {listLoading ? (
                <p className="c">Loading connections...</p>
              ) : listError ? (
                <Err e={listError} />
              ) : L(cn).length ? (
                L(cn).map(u => (
                  <div key={u.id} className="card row">
                    <Av n={u.full_name || u.username} />
                    <div style={{ flex: 1 }}>
                      <b>{u.full_name || u.username}</b>
                      <br />
                      <small>@{u.username} · {u.status} · {u.tier}</small>
                    </div>
                  </div>
                ))
              ) : (
                <p className="c">No connections yet.</p>
              )}
            </>
          )}

          {m === 'blk' && (
            <>
              <h3>Blocked Accounts</h3>

              {listLoading ? (
                <p className="c">Loading blocked accounts...</p>
              ) : listError ? (
                <Err e={listError} />
              ) : L(bl).length ? (
                L(bl).map(u => (
                  <div key={u.id} className="card row">
                    <div>
                      <b>{u.full_name || u.username}</b>
                      <br />
                      <small>@{u.username} · {u.status}</small>
                    </div>
                    <button
                      className="pill sm"
                      onClick={async () => {
                        try {
                          await api('/blocks/' + u.id, { method: 'DELETE' });
                          setBl(L(bl).filter(x => x.id !== u.id));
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

          {msg && <p className="c">{msg}</p>}
        </Modal>
      )}
    </div>
  );
}

/* ---------- Admin ---------- */
export function Admin() {
  const [rp, rl] = useLoad('/admin/reports'), [st] = useLoad('/admin/stats'), [c, setC] = useState('');
  const act = (id: string | number, action: string) =>
    api('/admin/reports/' + id, { method: 'POST', body: { action } }).then(rl);
  return (
    <div>
      <Back /><h1>Admin</h1>
      {st?.users !== undefined && <p className="c">{st.users} users · {st.questions} questions · {st.requests} requests</p>}
      <h2>Moderation queue</h2>
      {L(rp).map(x => (
        <div key={x.id} className="card">
          {x.kind} #{x.target_id}: {x.reason}<br />
          <button className="pill sm" onClick={() => act(x.id, 'remove')}>Remove</button>
          <button className="pill alt sm" onClick={() => act(x.id, 'dismiss')}>Dismiss</button>
        </div>
      ))}
      <h2>Add course</h2>
      <input value={c} placeholder="Course title" onChange={e => setC(e.target.value)} />
      <button className="pill" onClick={() => api('/admin/courses', { method: 'POST', body: { title: c } }).then(() => setC(''))}>Add</button>
    </div>
  );
}