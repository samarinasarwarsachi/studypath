import React, { useState, useEffect } from 'react';
import { Link, useParams, useNavigate, useLocation, useSearchParams } from 'react-router-dom';
import { api, useLoad, logout } from './api';
import { GOALS } from './content.ts';
import Landing from './Landing.tsx';
import { THEMES, applyTheme, getSavedThemeId, ThemeDefinition } from './themes.ts';

const L = (x: any): any[] => Array.isArray(x) ? x : [];
const ago = (d: string | number | Date) => {
  const m = Math.round((Date.now() - new Date(d).getTime()) / 6e4);
  return m < 60 ? m + 'm ago' : m < 1440 ? Math.round(m / 60) + 'h ago' : Math.round(m / 1440) + 'd ago';
};
const Err = ({ e }: { e?: string }) => e ? <p className="err">{e}</p> : null;

const Back = () => {
  const n = useNavigate();
  return <button className="ci" style={{ marginBottom: 14 }} onClick={() => n(-1)} aria-label="Go back">‹</button>;
};

const Modal = ({ onClose, title, children }: { onClose: () => void; title?: React.ReactNode; children: React.ReactNode }) => (
  <div className="modal" onClick={e => { if (e.target === e.currentTarget) onClose(); }}>
    <div className="mbox">
      <button className="ci" style={{ position: 'absolute', top: 22, right: 22 }} onClick={onClose} aria-label="Close">✕</button>
      {title && <div className="mbox-head"><h3>{title}</h3></div>}
      {children}
    </div>
  </div>
);

const Search = ({ v, set, ph, onEnter }: { v: string; set: (value: string) => void; ph: string; onEnter?: () => void }) => (
  <div className="search">
    <span style={{ marginRight: 10, opacity: 0.75 }}>🔍</span>
    <input
      value={v}
      placeholder={ph}
      onChange={e => set(e.target.value)}
      onKeyDown={e => e.key === 'Enter' && onEnter && onEnter()}
    />
    {v && (
      <button type="button" className="x" onClick={() => set('')} aria-label="Clear search">✕</button>
    )}
  </div>
);

const Tiles = ({ list, to }: { list: any; to: (item: any) => string }) => (
  <div className="grid">
    {L(list).map(c => (
      <Link key={c.id || c.title} className="tile" to={to(c)}>
        <span style={{ fontSize: 26 }}>🗂️</span>
        <span style={{ fontWeight: 800 }}>{c.title}</span>
      </Link>
    ))}
  </div>
);

const Av = ({ n }: { n?: string }) => (
  <div className="av">{(n || '?').slice(0, 2).replace(/^./, c => c.toUpperCase())}</div>
);

// Goals strip (logged-in Home). Data comes from content.ts
const Goals = () => (
  <div className="goals">
    {GOALS.map(g => (
      <div key={g.id} className="goal">
        <span>{g.icon}</span>
        <b>{g.label}</b>
      </div>
    ))}
  </div>
);

// Lamp artwork for logged-in view
const lampFiles = import.meta.glob<string>('./assets/lamp_final.{png,webp,jpg,jpeg,svg}', { eager: true, import: 'default' });
const lampSrc = Object.values(lampFiles)[0];
const Lamp = () => lampSrc ? (
  <img className="lamp-img" src={lampSrc} alt="StudyPath Lamp" />
) : (
  <svg width="120" height="120" viewBox="0 0 120 120" aria-hidden="true">
    <path d="M70 6c-22 0-36 14-36 30h72c0-16-14-30-36-30z" fill="#1d2a22" />
    <ellipse cx="70" cy="36" rx="30" ry="6" fill="#f2b64c" />
    <path d="M104 34V16c0-8-6-12-16-12" stroke="#1d2a22" strokeWidth="5" fill="none" />
    <path d="M104 34v70" stroke="#1d2a22" strokeWidth="5" />
    <rect x="88" y="104" width="30" height="6" rx="3" fill="#1d2a22" />
    <circle cx="52" cy="66" r="9" fill="#111" />
    <path d="M42 100c0-18 6-26 12-26s12 8 12 26z" fill="#111" />
    <rect x="30" y="82" width="16" height="10" rx="2" fill="#e8b84a" />
  </svg>
);

const paperStyle = (p: string, c: string) => ({
  backgroundColor: c === 'peach' ? '#fdd8a8' : c === 'blue' ? '#8fd3f6' : '#fff',
  backgroundImage: p === 'plain'
    ? 'none'
    : p === 'grid'
      ? 'linear-gradient(#bfe0e0 1px,transparent 1px),linear-gradient(90deg,#bfe0e0 1px,transparent 1px)'
      : 'linear-gradient(#e6b8c0 1px,transparent 1px),linear-gradient(90deg,#e6b8c0 1px,transparent 1px)',
  backgroundSize: p === 'grid' ? '24px 24px' : '6px 6px',
});

const COV = [
  'linear-gradient(135deg,#0e3b5c,#1b6a8f)',
  'linear-gradient(135deg,#ff6b4a,#4b3f8f)',
  'linear-gradient(135deg,#2e5a2e,#9c3b1b)',
  'linear-gradient(135deg,#e8d8a8,#5a9a6a)',
  'linear-gradient(135deg,#222,#a33)',
  'linear-gradient(135deg,#543864,#ff6363)',
];

/* ---------- Landing / auth ---------- */
export const Auth = (props: Omit<React.ComponentProps<typeof Landing>, 'lamp'>) => (
  <Landing {...props} lamp={<Lamp />} />
);

/* ---------- Home ---------- */
export function Home({ me }: { me: any }) {
  const n = useNavigate(), [q, setQ] = useState(''), [pop] = useLoad('/courses'), [mine] = useLoad('/my-courses');
  return (
    <div>
      {/* Modern Dashboard Hero Card matching Image 3 */}
      <div className="hd">
        <div>
          <h1 className="big" style={{ margin: '6px 0' }}>
            WELCOME<br />{(me?.username || 'STUDENT').toUpperCase()}
          </h1>
          <p style={{ maxWidth: 500, opacity: 0.9, fontSize: 15 }}>
            {me?.bio || 'Study is not for me, But I want a lot of money'}
          </p>
          <div style={{ display: 'flex', gap: 10, marginTop: 14, flexWrap: 'wrap' }}>
            <span className="badge" style={{ background: 'rgba(239, 68, 68, 0.14)', color: '#ef4444' }}>
              🔥 {me?.streak || 0} Day Streak
            </span>
            <span className="badge">⭐ {me?.tier || 'Bronze'} Tier</span>
            <span className="badge">📚 {L(mine).length} Enrolled Courses</span>
          </div>
        </div>
        <div className="avwrap" style={{ minWidth: 'auto', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 10 }}>
          <div className="avbig" style={{ margin: 0 }}>👤</div>
          <Link to="/profile" className="pill sm" style={{ textDecoration: 'none' }}>
            View My Profile
          </Link>
        </div>
      </div>

      {/* Quick Search with Filter button matching Image 3 */}
      <div style={{ display: 'flex', gap: 14, alignItems: 'center', margin: '20px 0 10px' }}>
        <div style={{ flex: 1 }}>
          <Search
            v={q}
            set={setQ}
            ph="Search across all courses, topics, or subjects…"
            onEnter={() => n('/courses?q=' + encodeURIComponent(q))}
          />
        </div>
        <Link className="pill alt" to="/courses?all=1" style={{ flexShrink: 0, textDecoration: 'none' }}>
          Filter
        </Link>
      </div>

      {/* Search status placeholder matching Image 3 */}
      {!q && (
        <div style={{ textAlign: 'center', padding: '24px 16px', opacity: 0.7, fontWeight: 700, fontSize: 18 }}>
          Your Search will appear here
        </div>
      )}

      {/* Popular Courses Section */}
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', margin: '20px 0 16px', flexWrap: 'wrap', gap: 10 }}>
        <div>
          <h2 style={{ margin: 0 }}>Popular Courses</h2>
          <small style={{ opacity: 0.8 }}>Featured courses trending among your peers</small>
        </div>
        <Link to="/courses?all=1" className="pill alt sm" style={{ textDecoration: 'none' }}>
          Browse All Courses
        </Link>
      </div>

      <Tiles list={pop} to={c => '/courses/' + c.id} />
    </div>
  );
}

/* ---------- Profile ---------- */
export function Profile({ me, setMe }: { me: any; setMe: (profile: any) => void }) {
  const [ed, setEd] = useState(false);
  const [f, setF] = useState<{ bio?: string; status?: string; sharing?: boolean }>({});
  const [er, setEr] = useState('');
  const [nt] = useLoad('/notifications');

  if (!me) return null;
  const unread = L(nt).filter(x => !x.read).length;
  const save = async () => {
    try {
      setMe(await api('/me', { method: 'PATCH', body: f }));
      setEd(false);
    } catch (x: any) {
      setEr(x.message);
    }
  };

  return (
    <div>
      {/* Horizontal Profile Hero Card matching Image 2 */}
      <div className="hd" style={{ alignItems: 'center' }}>
        <div style={{ flex: 1, minWidth: 260 }}>
          <h1 className="big" style={{ margin: '0 0 8px', fontSize: 36 }}>{me.username}</h1>
          <p style={{ maxWidth: 520, margin: '0 0 16px', opacity: 0.9, fontSize: 15 }}>
            {me.bio || 'Study is not for me, But I want a lot of money'}
          </p>

          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <span className="badge" style={{ background: 'rgba(239, 68, 68, 0.15)', color: '#ef4444' }}>
              🔥 Streak: {me.streak || 0}d
            </span>
            <span className="badge">
              🟢 Status: {me.status || 'Active'}
            </span>
            <span className="badge">
              ⭐ {me.tier || 'Bronze'}
            </span>
            {me.sharing && (
              <span className="badge" style={{ background: 'rgba(16, 185, 129, 0.16)', color: '#10b981' }}>
                🤝 Sharing
              </span>
            )}
          </div>
        </div>

        <div className="avwrap" style={{ minWidth: 'auto', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 12 }}>
          <div className="avbig" style={{ margin: 0 }}>👤</div>
          <button
            className="pill sm"
            onClick={() => {
              setF({ bio: me.bio, status: me.status, sharing: me.sharing });
              setEd(true);
            }}
          >
            Edit profile
          </button>
        </div>
      </div>

      {/* Quick Access Dashboard Grid matching Image 2 */}
      <h2 style={{ textAlign: 'center', marginTop: 36, marginBottom: 20, fontSize: 26 }}>Workspace Hub</h2>
      <div className="grid grid2">
        {([
          ['Courses', '🎓', '/courses', 'Browse enrolled courses and community Q&A'],
          ['Notes', '✍️', '/notes', 'Organize study notes, papers & to-dos'],
          ['Books', '📖', '/books', 'Access textbook sharing & requests'],
          ['Research', '💻', '/research', 'Explore papers & research collections'],
        ] as const).map(([t, i, to, desc]) => (
          <Link key={t} className="card" to={to} style={{ padding: '26px 22px', textDecoration: 'none' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 18 }}>
              <span style={{ fontSize: 38 }}>{i}</span>
              <div>
                <b style={{ fontSize: 20, display: 'block', marginBottom: 4 }}>{t}</b>
                <small style={{ opacity: 0.8, fontSize: 13 }}>{desc}</small>
              </div>
            </div>
          </Link>
        ))}
      </div>

      {me.role === 'admin' && (
        <div style={{ textAlign: 'center', margin: '28px 0' }}>
          <Link to="/admin" className="pill alt">🛡️ Open Administrator Panel</Link>
        </div>
      )}

      {ed && (
        <Modal onClose={() => setEd(false)}>
          <h3>Edit Profile</h3>
          <label style={{ fontWeight: 700, fontSize: 13, opacity: 0.85, display: 'block', marginTop: 14 }}>Student Bio</label>
          <textarea
            rows={3}
            placeholder="Student bio (under 60 words)"
            value={f.bio || ''}
            onChange={e => setF({ ...f, bio: e.target.value })}
          />

          <label style={{ fontWeight: 700, fontSize: 13, opacity: 0.85, display: 'block', marginTop: 14 }}>Study Status</label>
          <select value={f.status} onChange={e => setF({ ...f, status: e.target.value })}>
            <option>Open For Research</option>
            <option>Busy</option>
            <option>Studying</option>
          </select>

          <label style={{ display: 'flex', alignItems: 'center', gap: 10, margin: '18px 0', cursor: 'pointer', fontWeight: 600 }}>
            <input
              type="checkbox"
              checked={!!f.sharing}
              onChange={e => setF({ ...f, sharing: e.target.checked })}
            />
            Enable peer-to-peer resource sharing with classmates
          </label>

          <Err e={er} />
          <button className="pill" style={{ width: '100%', marginTop: 12 }} onClick={save}>
            Save Changes
          </button>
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

  const list = L(ns);
  const unread = list.filter(x => !x.read);
  const read = list.filter(x => x.read);

  return (
    <Modal onClose={() => n(-1)}>
      <h3>Notifications Center</h3>
      <div className="scroll" style={{ maxHeight: 460 }}>
        <b style={{ display: 'block', margin: '8px 0 6px', fontSize: 13, opacity: 0.75 }}>
          NEW ({unread.length})
        </b>
        {unread.length > 0 ? (
          unread.map(x => (
            <div key={x.id} className="card" style={{ padding: '12px 16px', margin: '8px 0', borderLeft: '4px solid var(--pill)' }}>
              👤 {x.text}
            </div>
          ))
        ) : (
          <p style={{ opacity: 0.65, fontSize: 13, padding: '4px 0' }}>No unread alerts.</p>
        )}

        <b style={{ display: 'block', margin: '20px 0 6px', fontSize: 13, opacity: 0.75 }}>
          EARLIER ALERTS
        </b>
        {read.length > 0 ? (
          read.map(x => (
            <div key={x.id} className="li" style={{ opacity: 0.78, padding: '10px 4px' }}>
              <span>👤 {x.text}</span>
            </div>
          ))
        ) : (
          <p style={{ opacity: 0.65, fontSize: 13, padding: '4px 0' }}>No earlier notifications.</p>
        )}
      </div>
    </Modal>
  );
}

/* ---------- Notes ---------- */
function Upload({ onClose, done }: { onClose: () => void; done: () => void }) {
  const [col, setCol] = useState(''), [er, setEr] = useState('');
  const up = async (file?: File) => {
    if (!file) return;
    const form = new FormData();
    form.append('file', file);
    form.append('collection', col || 'General');
    try {
      await api('/notes/upload', { method: 'POST', form });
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
          <input type="file" hidden onChange={e => up(e.target.files?.[0])} />
        </label>
      </div>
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
  const add = async () => {
    if (t.trim()) {
      await api('/todos', { method: 'POST', body: { text: t.trim() } });
      setT('');
      rl();
    }
  };
  const fresh = async () => {
    await Promise.all(L(td).map(x => api('/todos/' + x.id, { method: 'DELETE' })));
    rl();
  };

  return (
    <Modal onClose={onClose}>
      <h3>Daily Study To-Do</h3>
      <div className="scroll" style={{ maxHeight: 320 }}>
        {L(td).length ? (
          L(td).map(x => (
            <div key={x.id} className="li">
              <span
                style={{
                  textDecoration: x.done ? 'line-through' : '',
                  opacity: x.done ? 0.6 : 1,
                  cursor: 'pointer',
                  fontWeight: 600,
                  fontSize: 15,
                }}
                onClick={async () => {
                  await api('/todos/' + x.id, { method: 'PATCH' });
                  rl();
                }}
              >
                {x.done ? '☑' : '☐'} {x.text}
              </span>
              <button
                className="x"
                onClick={async () => {
                  await api('/todos/' + x.id, { method: 'DELETE' });
                  rl();
                }}
              >
                ✕
              </button>
            </div>
          ))
        ) : (
          <p className="c b" style={{ padding: '24px 0', opacity: 0.8 }}>
            Nothing on your study list for today.<br />Add a study goal below!
          </p>
        )}
      </div>

      <div className="row" style={{ marginTop: 12 }}>
        <input
          placeholder="New task (e.g. Finish Chapter 4 exercises)…"
          value={t}
          onChange={e => setT(e.target.value)}
          onKeyDown={e => e.key === 'Enter' && add()}
        />
        <button className="pill sm" onClick={add}>Add</button>
      </div>

      <button className="pill alt" style={{ width: '100%', marginTop: 14 }} onClick={fresh}>
        Reset All Daily Tasks
      </button>
      <p className="c" style={{ fontSize: 12, opacity: 0.7, marginTop: 8 }}>
        To-do items automatically reset at 12:00 AM
      </p>
    </Modal>
  );
}

export function Notes() {
  const [q, setQ] = useState(''), [notes, rl] = useLoad('/notes?q=' + encodeURIComponent(q), [q]), [m, setM] = useState<string | null>(null);
  const cols = [...new Set(L(notes).map(x => x.collection))];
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
      rl();
    } catch (e: any) {
      setRenameErr(e?.message || 'Failed to rename folder');
      setRenameBusy(false);
    }
  };

  return (
    <div>
      {/* Clean Header matching Image 1 */}
      <div className="page-hero">
        <div className="page-hero__info">
          <h1>My Study Notes</h1>
          <p>Organize, create, and review class notes and daily schedules</p>
        </div>
      </div>

      <Search v={q} set={setQ} ph="Search by note title or keyword…" />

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
          {/* 3 Action Cards matching Image 1 */}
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

          <h2 style={{ textAlign: 'center', marginTop: 38, marginBottom: 20, fontSize: 26 }}>Course Collection</h2>
          {cols.length ? (
            <div className="grid">
              {cols.map(c => (
                <div key={c} style={{ position: 'relative' }}>
                  <Link className="tile" to={'/notes/' + encodeURIComponent(c)}>
                    <span style={{ fontSize: 26 }}>🗂️</span>
                    <span style={{ fontWeight: 800 }}>{c}</span>
                  </Link>
                  <button
                    type="button"
                    className="pill sm alt"
                    style={{
                      position: 'absolute',
                      top: 10,
                      right: 10,
                      padding: '2px 8px',
                      fontSize: 11,
                      zIndex: 2,
                    }}
                    onClick={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      setRenameCol(c);
                      setRenameVal(c);
                      setRenameErr('');
                      setRenameBusy(false);
                    }}
                    title={`Rename folder "${c}"`}
                  >
                    Rename
                  </button>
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

  const existingFolders = Array.from(
    new Set([
      name || '',
      ...L(allCols).map((c: any) => c.title || c.course_code || '').filter(Boolean),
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
      rl();
    } catch (err: any) {
      setMoveErr(err?.message || 'Failed to move note');
      setMoveBusy(false);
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
          <div
            key={n.id}
            style={{ position: 'relative' }}
          >
            <div
              className="pp"
              style={{ cursor: 'pointer' }}
              onClick={() => navigate('/notes/edit/' + n.id)}
            >
              <div className="paper" style={paperStyle(n.paper, n.color)} />
              <span style={{ display: 'block', marginTop: 8, fontWeight: 700 }}>{n.title}</span>
            </div>
            <button
              type="button"
              className="pill sm alt"
              style={{
                position: 'absolute',
                top: 10,
                right: 10,
                padding: '2px 8px',
                fontSize: 11,
                zIndex: 2,
              }}
              onClick={(e) => {
                e.stopPropagation();
                setMoveNote(n);
                setMoveTarget(name || '');
                setNewFolderName('');
                setMoveErr('');
              }}
              title={`Move "${n.title}" to another folder`}
            >
              📁 Move
            </button>
          </div>
        ))}
      </div>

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
            {existingFolders.map(f => (
              <option key={f} value={f}>
                {f} {f === name ? '(current)' : ''}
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
  const [res, setRes] = useState<any>(null);
  const [sel, setSel] = useState<string | null>(null);
  const [add, setAdd] = useState(false);
  const [f, setF] = useState<any>({});
  const [msg, setMsg] = useState('');

  const search = () => api(`/items/search?kind=${kind}&q=${encodeURIComponent(q)}`).then(setRes);
  const del = async (id: string | number) => {
    await api('/items/' + id, { method: 'DELETE' });
    rl();
  };
  const fields = [...new Set(L(mine).map(x => x.field || 'General'))];

  return (
    <div>
      <div className="page-hero">
        <div className="page-hero__info">
          <h1>{book ? 'Books & Library' : 'Research Publications'}</h1>
          <p>{book ? 'Find, lend, and exchange textbooks with classmates' : 'Explore research papers across academic topics'}</p>
        </div>
        <div className="page-hero__actions">
         
        </div>
      </div>

      <Search
        v={q}
        set={setQ}
        ph={book ? 'Search textbook titles or authors…' : "Search research topics or authors…"}
        onEnter={search}
      />

      {res && (
        <div style={{ margin: '16px 0' }}>
          {res.length === 0 ? (
            <p className="c" style={{ opacity: 0.8 }}>No peer members currently sharing this item.</p>
          ) : (
            res.map((x: any) => (
              <div key={x.resource_id + x.owner_id} className="card row">
                <div>
                  <b>{x.title}</b> · <span>{x.author}</span><br />
                  <small style={{ opacity: 0.75 }}>Available from @{x.username} · {x.tier} Member</small>
                </div>
                <button
                  className="pill sm"
                  onClick={() =>
                    api('/requests', { method: 'POST', body: { resource_id: x.resource_id, owner_id: x.owner_id } })
                      .then(() => setMsg('Request sent successfully!'))
                      .catch(e => setMsg(e.message))
                  }
                >
                  Request Copy
                </button>
              </div>
            ))
          )}
        </div>
      )}
      <Err e={msg} />

      <h2 style={{ marginTop: 28, marginBottom: 16 }}>{book ? 'My Bookshelf' : 'My Publications'}</h2>

      {book ? (
        <div className="grid">
          {L(mine).map((x, i) => (
            <div key={x.id} className="pp">
              <div className="cover" style={{ background: COV[i % COV.length] }}>
                <div>
                  <div style={{ fontSize: 16, fontWeight: 800 }}>{x.title}</div>
                  <small style={{ opacity: 0.9, fontWeight: 500 }}>{x.author || 'Author Unknown'}</small>
                </div>
              </div>
              <div className="row" style={{ marginTop: 8, justifyContent: 'center' }}>
                <span style={{ fontSize: 13, fontWeight: 700 }}>{x.title}</span>
                <button className="x" onClick={() => del(x.id)} title="Delete">✕</button>
              </div>
            </div>
          ))}
          <button className="tile" style={{ minHeight: 200, fontSize: 32 }} onClick={() => setAdd(true)}>
            ＋<small style={{ fontSize: 13 }}>Add New Textbook</small>
          </button>
        </div>
      ) : (
        <>
          <div className="grid">
            {fields.map(t => (
              <button
                key={t}
                className={`tile ${sel === t ? 'pl on' : ''}`}
                onClick={() => setSel(sel === t ? null : t)}
              >
                🔬 <span>{t}</span>
              </button>
            ))}
            <button className="tile" onClick={() => setAdd(true)}>
              ＋<small>Add Paper</small>
            </button>
          </div>

          {sel && (
            <div style={{ marginTop: 20 }}>
              <h3>Field: {sel}</h3>
              {L(mine)
                .filter(x => (x.field || 'General') === sel)
                .map(x => (
                  <div key={x.id} className="card row">
                    <div>
                      <b>{x.title}</b>
                      {x.author && <span style={{ opacity: 0.8, marginLeft: 8 }}>by {x.author}</span>}
                    </div>
                    <button className="x" onClick={() => del(x.id)}>✕</button>
                  </div>
                ))}
            </div>
          )}
        </>
      )}

      {add && (
        <Modal onClose={() => setAdd(false)}>
          <h3>Add {book ? 'Textbook' : 'Research Paper'}</h3>
          <input
            placeholder="Title"
            value={f.title || ''}
            onChange={e => setF({ ...f, title: e.target.value })}
          />
          <input
            placeholder="Author / Publisher"
            value={f.author || ''}
            onChange={e => setF({ ...f, author: e.target.value })}
          />
          {!book && (
            <input
              placeholder="Field (AI/ML, Data Structures, Cyber Security…)"
              value={f.field || ''}
              onChange={e => setF({ ...f, field: e.target.value })}
            />
          )}
          <button
            className="pill"
            style={{ width: '100%', marginTop: 14 }}
            onClick={async () => {
              await api('/items', { method: 'POST', body: { ...f, kind } });
              setAdd(false);
              setF({});
              rl();
            }}
          >
            Add To Collection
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
      <div className="page-hero">
        <div className="page-hero__info">
          <h1>Courses Directory</h1>
          <p>Explore syllabi, curated playlist guides, and student discussions</p>
        </div>
      </div>

      <Search v={q} set={setQ} ph="Search courses by name or department code…" />

      {showAll && (
        <>
          <h2>All Available Courses</h2>
          <Tiles list={res} to={c => '/courses/' + c.id} />
        </>
      )}

      <h2 style={{ marginTop: 28, marginBottom: 14 }}>My Enrolled Courses</h2>
      {L(mine).length ? (
        <Tiles list={mine} to={c => '/courses/' + c.id} />
      ) : (
        <div className="card" style={{ textAlign: 'center', padding: '36px 16px' }}>
          <p className="b" style={{ fontSize: 16 }}>You haven’t enrolled in any courses yet.</p>
          <p style={{ fontSize: 14, opacity: 0.85 }}>Search above or click any course below to join and access playlists.</p>
        </div>
      )}
    </div>
  );
}

export function Course() {
  const { id } = useParams(), [d] = useLoad('/courses/' + id), [pl, setPl] = useState<any>(null), [q, setQ] = useState('');
  const [qs, rl] = useLoad(pl ? `/playlists/${pl}/questions?q=${encodeURIComponent(q)}` : '/my-courses', [pl, q]);
  const [t, setT] = useState(''), [b, setB] = useState(''), [er, setEr] = useState(''), [all, setAll] = useState(false);

  useEffect(() => {
    if (d?.playlists?.[0] && !pl) setPl(d.playlists[0].id);
  }, [d]);

  const ask = async () => {
    try {
      await api(`/playlists/${pl}/questions`, { method: 'POST', body: { title: t, body: b } });
      setT('');
      setB('');
      setEr('');
      rl();
    } catch (x: any) {
      setEr(x.message);
    }
  };

  return (
    <div>
      <Back />
      <div className="page-hero">
        <div className="page-hero__info">
          <h1><span>🎓</span> Course #{id}</h1>
          <p>Verified learning playlist and collaborative question feed</p>
        </div>
        <div className="page-hero__actions">
          <button className="pill sm" onClick={() => api('/my-courses/' + id, { method: 'POST' }).then(() => alert('Course added to your enrollment!'))}>
            + Enroll In Course
          </button>
          <button className="pill alt sm" onClick={() => api('/my-courses/' + id, { method: 'DELETE' }).then(() => alert('Course removed.'))}>
            Drop Course
          </button>
        </div>
      </div>

      <h2 style={{ marginTop: 20 }}>Video Playlists</h2>
      <div className="grid grid2">
        {L(d?.playlists).map(p => (
          <button
            key={p.id}
            className={'tile pl' + (p.id === pl ? ' on' : '')}
            onClick={() => setPl(p.id)}
          >
            ▶<small>Playlist by<br />{p.creator || 'Verified Educator'}</small>
          </button>
        ))}
      </div>

      <div style={{ margin: '26px 0 14px' }}>
        <span className="badge" style={{ marginBottom: 12 }}>Key Topics & Prerequisites</span>
        {L(d?.related).slice(0, all ? 99 : 3).map(r => (
          <div key={r.topic} className="rel">
            <i />{r.topic}
          </div>
        ))}
        {L(d?.related).length > 3 && (
          <button className="pill alt sm" style={{ marginTop: 8 }} onClick={() => setAll(!all)}>
            {all ? 'Show Less' : 'View More Topics…'}
          </button>
        )}
      </div>

      <h2>💬 Discussion & Q&A</h2>
      <Search v={q} set={setQ} ph="Search previous questions in this playlist…" />

      {L(qs).filter(x => x.snippet !== undefined).map(x => (
        <Link
          key={x.id}
          to={'/questions/' + x.id}
          className="card"
          style={{ display: 'block', color: 'inherit', textDecoration: 'none' }}
        >
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
            <b style={{ fontSize: 16 }}>{x.title}</b>
            <span className="badge">💬 {x.answers || 0} answers</span>
          </div>
          <p style={{ margin: '8px 0', opacity: 0.88, fontSize: 14 }}>{x.snippet}</p>
          <small style={{ opacity: 0.7 }}>Asked by @{x.username}</small>
        </Link>
      ))}

      <div className="card" style={{ marginTop: 26, padding: '24px' }}>
        <h3>Ask a Doubt or Question</h3>
        <input placeholder="Brief title of your question…" value={t} onChange={e => setT(e.target.value)} />
        <textarea rows={3} placeholder="Provide details on where you are stuck…" value={b} onChange={e => setB(e.target.value)} />
        <Err e={er} />
        <button className="pill" style={{ marginTop: 12 }} onClick={ask}>Submit Question</button>
      </div>
    </div>
  );
}

export function Question() {
  const { id } = useParams(), [d, rl] = useLoad('/questions/' + id), [a, setA] = useState('');
  const rep = (kind: string, target_id: string | number) =>
    api('/reports', { method: 'POST', body: { kind, target_id, reason: 'inappropriate' } }).then(() => alert('Report submitted for moderation.'));

  if (!d?.question) return null;
  return (
    <div>
      <Back />
      <div className="card" style={{ padding: '28px' }}>
        <h1 style={{ marginTop: 0, fontSize: 26 }}>{d.question.title}</h1>
        <p style={{ fontSize: 16, lineHeight: 1.6 }}>{d.question.body}</p>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 18 }}>
          <span className="badge">Posted by @{d.question.username}</span>
          <button className="pill alt sm" onClick={() => rep('question', +id!)}>🚩 Report</button>
        </div>
      </div>

      <h2 style={{ marginTop: 32 }}>Community Answers ({d.answers?.length || 0})</h2>
      {d.answers?.map((x: any) => (
        <div key={x.id} className="card" style={{ padding: '20px 24px' }}>
          <p style={{ fontSize: 15, lineHeight: 1.6 }}>{x.body}</p>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 14 }}>
            <span className="badge">Answered by @{x.username}</span>
            <button className="pill alt sm" onClick={() => rep('answer', x.id)}>🚩 Report</button>
          </div>
        </div>
      ))}

      <div className="card" style={{ marginTop: 26, padding: '24px' }}>
        <h3>Contribute Your Answer</h3>
        <textarea rows={4} placeholder="Write a clear, helpful response…" value={a} onChange={e => setA(e.target.value)} />
        <button
          className="pill"
          style={{ width: '100%', marginTop: 14 }}
          onClick={async () => {
            if (!a.trim()) return;
            await api(`/questions/${id}/answers`, { method: 'POST', body: { body: a } });
            setA('');
            rl();
          }}
        >
          Post Answer
        </button>
      </div>
    </div>
  );
}

/* ---------- Messages ---------- */
export function Messages() {
  const [tab, setTab] = useState('in'), [dir, setDir] = useState('to'), [inbox] = useLoad('/inbox', [tab]);
  const [to, rt] = useLoad('/requests?dir=to', [tab, dir]), [from, rf] = useLoad('/requests?dir=from', [tab, dir]), [q, setQ] = useState(''), [us, setUs] = useState<any[]>([]);

  const act = (id: string | number, action: string) =>
    api('/requests/' + id, { method: 'PATCH', body: { action } }).then(() => { rt(); rf(); });

  const send = (id: string | number, ev: React.ChangeEvent<HTMLInputElement>) => {
    const file = ev.target.files?.[0];
    if (!file) return;
    const form = new FormData();
    form.append('file', file);
    api(`/requests/${id}/send`, { method: 'POST', form }).then(() => { rt(); alert('File sent successfully!'); }).catch(e => alert(e.message));
  };

  const list = dir === 'to' ? L(to) : L(from);

  return (
    <div>
      <div className="page-hero">
        <div className="page-hero__info">
          <h1>Student Messages</h1>
          <p>Collaborate with classmates and exchange study resources</p>
        </div>
      </div>

      <Search
        v={q}
        set={v => {
          setQ(v);
          if (v.length > 1) api('/users/search?q=' + encodeURIComponent(v)).then(setUs);
        }}
        ph="Search classmates by username or email…"
      />

      {q && L(us).map(u => (
        <Link
          key={u.id}
          to={'/chat/' + u.id}
          state={{ name: u.username }}
          className="card row"
          style={{ color: 'inherit', textDecoration: 'none' }}
        >
          <Av n={u.username} />
          <div style={{ flex: 1 }}>
            <b>{u.username}</b>
            <div style={{ fontSize: 12, opacity: 0.75 }}>Click to open direct chat</div>
          </div>
          <span>💬</span>
        </Link>
      ))}

      <div className="row2" style={{ maxWidth: 440, margin: '20px 0' }}>
        <button className={'pill' + (tab === 'in' ? '' : ' alt')} onClick={() => setTab('in')}>Conversations</button>
        <button className={'pill' + (tab === 'req' ? '' : ' alt')} onClick={() => setTab('req')}>Resource Requests</button>
      </div>

      {tab === 'in' ? (
        L(inbox).length ? (
          L(inbox).map(m => (
            <Link
              key={m.partner_id}
              to={'/chat/' + m.partner_id}
              state={{ name: m.username }}
              className="card row"
              style={{ color: 'inherit', textDecoration: 'none', margin: '14px 0' }}
            >
              <Av n={m.username} />
              <div style={{ flex: 1 }}>
                <div className="row">
                  <b>{m.username}</b>
                  <small style={{ opacity: 0.75 }}>{ago(m.created_at)}</small>
                </div>
                <small style={{ opacity: 0.85 }}>{m.attachment ? '📎 Sent an attachment' : m.body}</small>
              </div>
            </Link>
          ))
        ) : (
          <div className="card" style={{ textAlign: 'center', padding: '36px 16px', opacity: 0.85 }}>
            <p className="b" style={{ fontSize: 16 }}>No active chats.</p>
            <p style={{ fontSize: 14 }}>Search for a classmate above to start sharing notes or discussions.</p>
          </div>
        )
      ) : (
        <>
          <div className="cap">
            <button className={dir === 'to' ? 'on' : ''} onClick={() => setDir('to')}>Received Requests</button>
            <button className={dir === 'from' ? 'on' : ''} onClick={() => setDir('from')}>Sent Requests</button>
          </div>

          {list.length ? (
            list.map(x => (
              <div key={x.id} className="card row" style={{ margin: '14px 0', alignItems: 'flex-start' }}>
                <Av n={x.username} />
                <div style={{ flex: 1 }}>
                  <div className="row">
                    <b>{x.username}</b>
                    <small style={{ opacity: 0.75 }}>{ago(x.created_at)}</small>
                  </div>
                  <div style={{ margin: '6px 0' }}>
                    <span>Resource: <b>"{x.title}"</b></span> · <span className="badge">{x.status}</span>
                  </div>
                  <div style={{ marginTop: 10 }}>
                    {dir === 'to' && x.status === 'pending' && (
                      <>
                        <button className="pill sm" onClick={() => act(x.id, 'accept')}>Accept</button>
                        <button className="pill alt sm" onClick={() => act(x.id, 'reject')}>Decline</button>
                      </>
                    )}
                    {dir === 'to' && x.status === 'accepted' && (
                      <label className="pill sm" style={{ cursor: 'pointer' }}>
                        📤 Upload & Send File
                        <input type="file" hidden onChange={ev => send(x.id, ev)} />
                      </label>
                    )}
                    {dir === 'from' && x.status === 'pending' && (
                      <button className="pill sm" onClick={() => act(x.id, 'cancel')}>Cancel Request</button>
                    )}
                    {dir === 'from' && x.status === 'sent' && (
                      <>
                        <button className="pill sm" onClick={() => api(`/requests/${x.id}/save`, { method: 'POST' }).then(() => alert('Saved to library!'))}>
                          📥 Save to Library
                        </button>
                        <button className="pill sm" onClick={() => api(`/requests/${x.id}/rate`, { method: 'POST', body: { right: true } }).then(rf)}>
                          👍 Right resource
                        </button>
                        <button className="pill alt sm" onClick={() => api(`/requests/${x.id}/rate`, { method: 'POST', body: { right: false } }).then(rf)}>
                          👎 Wrong resource
                        </button>
                      </>
                    )}
                  </div>
                </div>
              </div>
            ))
          ) : (
            <p className="c" style={{ padding: '28px 0', opacity: 0.8 }}>No resource requests found.</p>
          )}
        </>
      )}
    </div>
  );
}

export function Chat({ me }: { me: any }) {
  const { uid } = useParams(), { state } = useLocation(), [ms, rl] = useLoad('/messages/' + uid), [t, setT] = useState(''), [er, setEr] = useState('');
  useEffect(() => {
    const i = setInterval(rl, 4000);
    return () => clearInterval(i);
  }, [uid]);

  const send = async (form?: FormData) => {
    try {
      await api('/messages/' + uid, { method: 'POST', ...(form ? { form } : { body: { body: t } }) });
      setT('');
      setEr('');
      rl();
    } catch (x: any) {
      setEr(x.message);
    }
  };

  return (
    <div>
      <div className="card row" style={{ marginBottom: 16 }}>
        <Back />
        <Av n={state?.name} />
        <h2 style={{ flex: 1, margin: 0, textAlign: 'left' }}>{state?.name || 'Direct Chat'}</h2>
        <button className="pill alt sm" onClick={() => api('/blocks/' + uid, { method: 'POST' }).then(() => alert('User blocked.'))}>
          🛡️ Block
        </button>
      </div>

      <div style={{ minHeight: 320, margin: '16px 0' }}>
        {L(ms).map(m => (
          <div key={m.id} className={'msg' + (m.sender_id === me?.id ? ' me' : '')}>
            <div>{m.body}</div>
            {m.attachment && (
              <div style={{ marginTop: 6 }}>
                <a href={m.attachment} target="_blank" rel="noreferrer" style={{ textDecoration: 'underline' }}>
                  📎 Attached File
                </a>
              </div>
            )}
            <small style={{ display: 'block', fontSize: 11, opacity: 0.75, marginTop: 4 }}>
              {new Date(m.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
            </small>
          </div>
        ))}
      </div>

      <Err e={er} />
      <input
        value={t}
        placeholder="Type a message…"
        onChange={e => setT(e.target.value)}
        onKeyDown={e => e.key === 'Enter' && t.trim() && send()}
      />
      <div className="row" style={{ marginTop: 10 }}>
        <button className="pill sm" onClick={() => send()}>Send Message</button>
        <label className="pill alt sm" style={{ cursor: 'pointer' }}>
          📎 Attach File
          <input
            type="file"
            hidden
            onChange={ev => {
              const file = ev.target.files?.[0];
              if (!file) return;
              const f = new FormData();
              f.append('file', file);
              send(f);
            }}
          />
        </label>
      </div>
    </div>
  );
}

/* ---------- AI assistant ---------- */
export function Assistant() {
  const [h, setH] = useState<{ role: string; content: string }[]>([]);
  const [t, setT] = useState('');
  const [busy, setBusy] = useState(false);

  const ask = async (customPrompt?: string) => {
    const question = (customPrompt || t).trim();
    if (!question) return;
    const hist = h;
    setH([...h, { role: 'user', content: question }]);
    setBusy(true);
    setT('');
    try {
      const { answer } = await api('/ai', { method: 'POST', body: { question, history: hist } });
      setH(x => [...x, { role: 'assistant', content: answer }]);
    } catch (e: any) {
      setH(x => [...x, { role: 'assistant', content: e.message || 'Could not connect to AI service.' }]);
    }
    setBusy(false);
  };

  const samplePrompts = [
    'Explain Big-O notation with simple code examples',
    'How to create an effective study schedule for finals week',
    'Summarize how ACID transactions work in databases',
  ];

  return (
    <div>
      <div className="page-hero">
        <div className="page-hero__info">
          <h1>AI Study Assistant</h1>
          <p>Get instant concept explanations, paper summaries, and exam prep</p>
        </div>
        <div className="page-hero__actions">
          <span className="badge" style={{ background: 'rgba(16, 185, 129, 0.16)', color: '#10b981' }}>● Online AI</span>
        </div>
      </div>

      {h.length === 0 && (
        <div style={{ margin: '20px 0', display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          {samplePrompts.map(p => (
            <button key={p} type="button" className="pill alt sm" onClick={() => ask(p)}>
              💡 {p}
            </button>
          ))}
        </div>
      )}

      <div style={{ minHeight: 240, margin: '16px 0' }}>
        {h.map((m, i) => (
          <div key={i} className={'msg' + (m.role === 'user' ? ' me' : '')}>
            {m.role === 'assistant' && (
              <div style={{ fontSize: 11, fontWeight: 800, marginBottom: 4, opacity: 0.75 }}>
                🤖 STUDY ASSISTANT
              </div>
            )}
            <div style={{ whiteSpace: 'pre-wrap', lineHeight: 1.55 }}>{m.content}</div>
          </div>
        ))}
        {busy && (
          <div className="msg" style={{ opacity: 0.85 }}>
            🤖 <i>Thinking and formulating solution…</i>
          </div>
        )}
      </div>

      <input
        value={t}
        placeholder="Ask anything about formulas, theorems, or coding problems…"
        onChange={e => setT(e.target.value)}
        onKeyDown={e => e.key === 'Enter' && t.trim() && !busy && ask()}
      />
      <div className="row" style={{ marginTop: 10 }}>
        <button className="pill sm" disabled={busy || !t.trim()} onClick={() => ask()}>Ask Question</button>
        <button className="pill alt sm" onClick={() => setH([])}>Clear Conversation</button>
      </div>
    </div>
  );
}

/* ---------- Settings ---------- */
export function Settings({ setMe }: { setMe: (profile: any) => void }) {
  const [m, setM] = useState<string | null>(null);
  const [f, setF] = useState<any>({});
  const [msg, setMsg] = useState('');
  const [bl, rb] = useLoad('/blocks');
  const [cn] = useLoad('/connections');
  const [currentTheme, setCurrentTheme] = useState(getSavedThemeId());

  const close = () => {
    setM(null);
    setMsg('');
    setF({});
  };

  const submit = (path: string) =>
    api(path, { method: 'POST', body: f })
      .then(d => setMsg(d?.needs_code ? 'A verification code was sent to your email. Enter it below to confirm.' : 'Settings updated!'))
      .catch(e => setMsg(e.message));

  const pickTheme = async (themeDef: ThemeDefinition) => {
    applyTheme(themeDef.id);
    setCurrentTheme(themeDef.id);
    try {
      const updated = await api('/me', { method: 'PATCH', body: { theme: themeDef.mode } });
      setMe(updated);
    } catch {}
  };

  const rows = [
    ['theme', '🎨', 'Theme & Color Palette', 'Customize StudyPath colors for comfortable reading'],
    ['pw', '🔒', 'Change Password', 'Update your login password securely'],
    ['mail', '✉️', 'Change Mail Address', 'Change or verify your registered email ID'],
    ['conn', '👥', 'My Connections', 'Classmates and study buddies in your network'],
    ['blk', '🛡️', 'Blocked Accounts', 'Manage restricted or blocked users'],
  ];

  return (
    <div>
      <div className="page-hero">
        <div className="page-hero__info">
          <h1>Settings & Preferences</h1>
          <p>Manage themes, account credentials, and study network preferences</p>
        </div>
      </div>

      <div style={{ marginTop: 20 }}>
        {rows.map(([k, icon, title, desc]) => (
          <button key={k} className="set" onClick={() => setM(k)}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
              <span style={{ fontSize: 26 }}>{icon}</span>
              <div style={{ textAlign: 'left' }}>
                <b style={{ display: 'block', fontSize: 16 }}>{title}</b>
                <span style={{ fontSize: 13, opacity: 0.75, fontWeight: 500 }}>{desc}</span>
              </div>
            </div>
            <span>➤</span>
          </button>
        ))}
      </div>

      {/*
      <button className="pill alt" style={{ width: '100%', marginTop: 32 }} onClick={logout}>
        🚪 Log out of StudyPath
      </button>

      */}

      {m && (
        <Modal onClose={close}>
          {m === 'theme' && (
            <>
              <h3>Choose Theme Palette</h3>
              <p style={{ textAlign: 'center', opacity: 0.85, fontSize: 14, margin: '4px 0 16px' }}>
                Select a comfortable color scheme tailored for reading and focus.
              </p>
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
                        style={{
                          background: `linear-gradient(135deg, ${th.preview.bg1}, ${th.preview.bg2})`,
                        }}
                      >
                        <div className="theme-swatch-dot" style={{ background: th.preview.ink }} title="Text color" />
                        <div className="theme-swatch-dot" style={{ background: th.preview.tile }} title="Tile color" />
                        <div className="theme-swatch-dot" style={{ background: th.preview.pill }} title="Accent color" />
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
                placeholder="Enter new password…"
                onChange={e => setF({ ...f, password: e.target.value })}
              />
              <input
                type="password"
                placeholder="Confirm new password…"
                onChange={e => setF({ ...f, confirm: e.target.value })}
              />
              <button className="pill" style={{ width: '100%', marginTop: 12 }} onClick={() => submit('/me/password')}>
                Update Password
              </button>
            </>
          )}

          {m === 'mail' && (
            <>
              <h3>Change Mail Address</h3>
              <input
                placeholder="Enter new email address…"
                onChange={e => setF({ ...f, email: e.target.value })}
              />
              <input
                placeholder="Confirm new email address…"
                onChange={e => setF({ ...f, confirm: e.target.value })}
              />
              <button className="pill" style={{ width: '100%', marginTop: 10 }} onClick={() => submit('/me/email')}>
                Send Verification Code
              </button>
              <input
                placeholder="Enter 6-digit verification code…"
                style={{ marginTop: 14 }}
                onChange={e => setF({ ...f, code: e.target.value })}
              />
              <button className="pill alt" style={{ width: '100%', marginTop: 8 }} onClick={() => submit('/me/email/confirm')}>
                Confirm Email Change
              </button>
            </>
          )}

          {m === 'conn' && (
            <>
              <h3>My Connections</h3>
              {L(cn).length ? (
                L(cn).map(u => (
                  <div key={u.id} className="card row">
                    <Av n={u.username} />
                    <b>{u.username}</b>
                  </div>
                ))
              ) : (
                <p className="c" style={{ opacity: 0.8, padding: '16px 0' }}>No connections yet.</p>
              )}
            </>
          )}

          {m === 'blk' && (
            <>
              <h3>Blocked Accounts</h3>
              {L(bl).length ? (
                L(bl).map(u => (
                  <div key={u.id} className="card row">
                    <b>{u.username}</b>
                    <button
                      className="pill sm"
                      onClick={async () => {
                        await api('/blocks/' + u.id, { method: 'DELETE' });
                        rb();
                      }}
                    >
                      Unblock
                    </button>
                  </div>
                ))
              ) : (
                <p className="c" style={{ opacity: 0.8, padding: '16px 0' }}>No blocked accounts.</p>
              )}
            </>
          )}

          <Err e={msg} />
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
      <Back />
      <div className="page-hero">
        <div className="page-hero__info">
          <h1><span>🛡️</span> Admin Moderation Panel</h1>
          <p>System overview, content moderation queue, and course provisioning</p>
        </div>
      </div>

      {st?.users !== undefined && (
        <div className="grid" style={{ margin: '20px 0' }}>
          <div className="card" style={{ textAlign: 'center', padding: '24px' }}>
            <span style={{ fontSize: 36 }}>👥</span>
            <h3 style={{ fontSize: 28, margin: '8px 0' }}>{st.users}</h3>
            <small style={{ opacity: 0.8 }}>Registered Students</small>
          </div>
          <div className="card" style={{ textAlign: 'center', padding: '24px' }}>
            <span style={{ fontSize: 36 }}>❓</span>
            <h3 style={{ fontSize: 28, margin: '8px 0' }}>{st.questions}</h3>
            <small style={{ opacity: 0.8 }}>Questions In Q&A</small>
          </div>
          <div className="card" style={{ textAlign: 'center', padding: '24px' }}>
            <span style={{ fontSize: 36 }}>📦</span>
            <h3 style={{ fontSize: 28, margin: '8px 0' }}>{st.requests}</h3>
            <small style={{ opacity: 0.8 }}>Exchanged Resources</small>
          </div>
        </div>
      )}

      <h2>Moderation Queue</h2>
      {L(rp).length ? (
        L(rp).map(x => (
          <div key={x.id} className="card row">
            <div>
              <span className="badge" style={{ marginBottom: 4 }}>{x.kind} #{x.target_id}</span>
              <div>Reason: <b>{x.reason}</b></div>
            </div>
            <div>
              <button className="pill sm" onClick={() => act(x.id, 'remove')}>Remove</button>
              <button className="pill alt sm" onClick={() => act(x.id, 'dismiss')}>Dismiss</button>
            </div>
          </div>
        ))
      ) : (
        <p style={{ opacity: 0.8 }}>Queue is clear. No reports pending.</p>
      )}

      <h2 style={{ marginTop: 28 }}>Add Course</h2>
      <div className="row">
        <input value={c} placeholder="Course title (e.g. Distributed Systems)…" onChange={e => setC(e.target.value)} />
        <button
          className="pill sm"
          onClick={() => {
            if (!c.trim()) return;
            api('/admin/courses', { method: 'POST', body: { title: c.trim() } }).then(() => setC(''));
          }}
        >
          Add Course
        </button>
      </div>
    </div>
  );
}
