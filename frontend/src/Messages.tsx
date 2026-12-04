import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import { api, useLoad, validateMultipartFile, type MultipartCategory } from './api';
import { MultipartUploadStatus, useMultipartUpload } from './MultipartUploadControl';
import { Err, L, REQ_LABEL, TierBadge, extOfName, mimeFor, msgOf, useRequestStatus, viewFile } from './shared';
import './messages.css';

/* =====================================================================================
   Messages  (two panes: conversations / requests on the left, the open chat on the right)
   Routes: /messages  and  /messages/:uid
   ===================================================================================== */

const IMAGE_EXT = ['png', 'jpg', 'jpeg', 'gif', 'webp'];

const ago = (d: string | number | Date) => {
  const m = Math.max(0, Math.round((Date.now() - new Date(d).getTime()) / 6e4));
  return m < 1 ? 'now' : m < 60 ? m + 'm' : m < 1440 ? Math.round(m / 60) + 'h' : m < 10080 ? Math.round(m / 1440) + 'd' : new Date(d).toLocaleDateString();
};
const timeOf = (d: string) => new Date(d).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const dayKey = (d: string) => new Date(d).toDateString();
const dayLabel = (d: string) => {
  const t = new Date(d), now = new Date(), y = new Date(); y.setDate(now.getDate() - 1);
  if (t.toDateString() === now.toDateString()) return 'Today';
  if (t.toDateString() === y.toDateString()) return 'Yesterday';
  return t.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short', year: t.getFullYear() === now.getFullYear() ? undefined : 'numeric' });
};

const Avatar = ({ n, size = 46 }: { n?: string; size?: number }) => (
  <div className="av" style={{ width: size, height: size, fontSize: Math.round(size * 0.4) }} aria-hidden="true">
    {(n || '?').slice(0, 2).replace(/^./, c => c.toUpperCase())}
  </div>
);

/* ---- what a shared message is: decides which options the receiver sees ---- */
type ShareKind = 'book' | 'note' | 'paper';
const SHARE_LABEL: Record<ShareKind, string> = { book: '📕 Book · PDF', note: '📝 Notes', paper: '🔬 Research paper · read only' };
const isPdfName = (n?: string) => extOfName(n) === 'pdf';
const stripPdf = (n?: string) => String(n || '').replace(/\.pdf$/i, '');

/** Card shown inside a bubble for a shared PDF / text note.
 *  Book  -> Read + Save to Books      Notes -> Read + Save to Notes      Research paper -> Read only (nothing else) */
function ShareBox({ m, mine }: { m: any; mine: boolean }) {
  const nav = useNavigate();
  const kind = m.share_kind as ShareKind, name: string = m.attachment_name || '', hasFile = !!m.attachment_name;
  const [open, setOpen] = useState(false), [busy, setBusy] = useState(false), [err, setErr] = useState('');
  const [done, setDone] = useState<null | { to: 'book' | 'note'; collection?: string }>(null);
  const [title, setTitle] = useState(stripPdf(name)), [author, setAuthor] = useState(''), [collection, setCollection] = useState('Shared Notes');

  const read = () => m.attachment && viewFile({ url: m.attachment, name: name || 'File', mime: 'application/pdf' });
  const save = async () => {
    setBusy(true); setErr('');
    try {
      const body = kind === 'book' ? { title: title.trim(), author: author.trim() } : { title: title.trim(), collection: collection.trim() };
      await api('/messages/' + m.id + '/save', { method: 'POST', body });
      setDone({ to: kind === 'book' ? 'book' : 'note', collection: collection.trim() || 'Shared Notes' }); setOpen(false);
    } catch (e) { setErr(msgOf(e)); }
    setBusy(false);
  };

  return (
    <div className={'share share--' + kind}>
      <div className="share__top"><b>{SHARE_LABEL[kind]}</b>{hasFile && <span className="share__file">{name}</span>}</div>
      {kind === 'paper' && <small className="share__ro">🔒 Read only. It cannot be saved, downloaded or changed.</small>}
      <div className="share__acts">
        {hasFile && !m.sending && <button className="pill sm" onClick={read} disabled={!m.attachment}>📖 Read</button>}
        {!mine && !m.sending && kind === 'book' && !done && <button className="pill alt sm" onClick={() => setOpen(o => !o)}>📚 Save to Books</button>}
        {!mine && !m.sending && kind === 'note' && !done && <button className="pill alt sm" onClick={() => setOpen(o => !o)}>✍️ Save to Notes</button>}
        {done && <>
          <span className="share__ok">✓ Saved to {done.to === 'book' ? 'Books' : `Notes (${done.collection})`}</span>
          <button className="pill alt sm" onClick={() => nav(done.to === 'book' ? '/books' : '/notes')}>Open {done.to === 'book' ? 'Books' : 'Notes'}</button></>}
      </div>
      {open && !done && (
        <div className="share__form">
          <label>{kind === 'book' ? 'Book title' : 'Note title'}<input value={title} maxLength={kind === 'book' ? 300 : 150} onChange={e => setTitle(e.target.value)} placeholder={kind === 'book' ? 'Book title' : 'Note title (optional)'} /></label>
          {kind === 'book'
            ? <label>Author (optional)<input value={author} maxLength={300} onChange={e => setAuthor(e.target.value)} placeholder="Author" /></label>
            : <label>Notes collection<input value={collection} maxLength={30} onChange={e => setCollection(e.target.value)} placeholder="e.g. CSE 3109" /></label>}
          <Err e={err} />
          <div className="share__acts">
            <button className="pill sm" disabled={busy || (kind === 'book' && !title.trim())} onClick={save}>{busy ? 'Saving…' : kind === 'book' ? 'Save to Books' : 'Save to Notes'}</button>
            <button className="pill alt sm" onClick={() => setOpen(false)}>Cancel</button>
          </div>
        </div>
      )}
    </div>
  );
}

/** Shown under a file that was sent to answer MY request: I rate it right / wrong. The server scores it and updates the sender's tier. */
function RateBar({ m, onRated, flash }: { m: any; onRated: () => void; flash: (kind: 'ok' | 'err', text: string) => void }) {
  const [busy, setBusy] = useState(false), [done, setDone] = useState<null | 'right' | 'wrong'>(null);
  if (!m.request_id) return null;
  const given: string | null = done || m.request_rating || null;
  if (given) return <small className={'rate rate--done ' + given}>{given === 'right' ? '👍 You rated this: right resource' : '👎 You rated this: wrong resource'}</small>;
  if (!m.can_rate) return null;
  const rate = async (right: boolean) => {
    if (!window.confirm(right ? 'Mark this file as the RIGHT resource? You cannot undo this.' : 'Mark this file as the WRONG resource? You cannot undo this.')) return;
    setBusy(true);
    try {
      await api('/requests/' + m.request_id + '/rate', { method: 'POST', body: { right } });
      setDone(right ? 'right' : 'wrong'); flash('ok', 'Thanks, your rating was saved'); onRated();
    } catch (e) { flash('err', msgOf(e)); }
    setBusy(false);
  };
  return (
    <div className="rate">
      <small>Was this the resource you asked for?</small>
      <div className="share__acts">
        <button className="pill sm" disabled={busy} onClick={() => rate(true)}>👍 Right resource</button>
        <button className="pill alt sm" disabled={busy} onClick={() => rate(false)}>👎 Wrong resource</button>
      </div>
    </div>
  );
}

const STATUS_LABEL: Record<string, string> = {
  pending: 'Pending', accepted: 'Accepted', sent: 'File sent', fulfilled: 'Completed', rejected: 'Declined', cancelled: 'Cancelled', canceled: 'Cancelled', expired: 'Expired',
};
const OPEN_STATUS = ['pending', 'accepted', 'sent'];
const statusLabel = (s: string) => STATUS_LABEL[s] || (s ? s[0].toUpperCase() + s.slice(1) : '');

/* ------------------------------------------------------------------ chat pane */
function Thread({ me, uid, name, onBack, onChanged, flash }: {
  me: any; uid: string; name: string; onBack: () => void; onChanged: () => void; flash: (kind: 'ok' | 'err', text: string) => void;
}) {
  const nav = useNavigate();
  const [msgs, reload] = useLoad('/messages/' + uid);
  const [text, setText] = useState(''), [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false), [err, setErr] = useState(''), [pending, setPending] = useState<any[]>([]);
  const multipart = useMultipartUpload();
  const [menu, setMenu] = useState(false), [kind, setKind] = useState<ShareKind | null>(null), [shareMenu, setShareMenu] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null), pickKind = useRef<ShareKind | null>(null); // ONE hidden file picker, reused for every share option
  const boxRef = useRef<HTMLDivElement>(null), taRef = useRef<HTMLTextAreaElement>(null), stick = useRef(true);

  useEffect(() => { const i = setInterval(reload, 4000); return () => clearInterval(i); }, [uid]);
  useEffect(() => {
    setText(''); setFile(null); setKind(null); setErr(''); setPending([]); setMenu(false); setShareMenu(false); stick.current = true;
    const t = setTimeout(onChanged, 700); // opening a chat marks it as read on the server; refresh the unread dots
    return () => clearTimeout(t);
  }, [uid]);

  const list: any[] = useMemo(() => [...L(msgs), ...pending], [msgs, pending]);
  useEffect(() => {
    const b = boxRef.current;
    if (b && stick.current) b.scrollTop = b.scrollHeight;
  }, [list.length, uid]);
  const onScroll = () => { const b = boxRef.current; if (b) stick.current = b.scrollHeight - b.scrollTop - b.clientHeight < 90; };

  const grow = () => { const t = taRef.current; if (t) { t.style.height = 'auto'; t.style.height = Math.min(t.scrollHeight, 150) + 'px'; } };

  const send = async () => {
    const body = text.trim(), f = file, k = kind;
    if ((!body && !f) || busy) return;
    if (k && f && !isPdfName(f.name)) { setErr('Books, notes and research papers must be shared as a PDF.'); return; }
    if ((k === 'book' || k === 'paper') && !f) { setErr('Choose a PDF to share.'); return; }
    setBusy(true); setErr('');
    const tmp = { id: 'tmp-' + Date.now(), sender_id: me?.id, body, created_at: new Date().toISOString(), attachment_name: f?.name, share_kind: k, sending: true };
    setPending(p => [...p, tmp]); stick.current = true; setText(''); setFile(null); setKind(null);
    requestAnimationFrame(grow);
    try {
      if (f) {
        if (f.size > 20 * 1024 * 1024) {
          const category: MultipartCategory = k === 'paper' ? 'paper'
            : k === 'note' ? 'lecture_notes'
            : k === 'book' ? 'textbook'
            : /\.zip$/i.test(f.name) ? 'source_archive'
            : /\.(pptx?)$/i.test(f.name) ? 'presentation'
            : /^image\//.test(f.type) ? 'image'
            : /^video\//.test(f.type) ? 'video'
            : 'lecture_notes';
          validateMultipartFile(f, category);
          const uploaded = await multipart.upload(f, category);
          await api('/messages/' + uid, {
            method: 'POST',
            body: { body, ...(k ? { share_kind: k } : {}), file_id: uploaded.fileId },
          });
        } else {
          const form = new FormData();
          form.append('file', f);
          if (body) form.append('body', body);
          if (k) form.append('share_kind', k);
          await api('/messages/' + uid, { method: 'POST', form });
        }
      }
      else await api('/messages/' + uid, { method: 'POST', body: k ? { body, share_kind: k } : { body } });
      await reload();
      setPending(p => p.filter(x => x.id !== tmp.id));
      onChanged();
    } catch (e) {
      setPending(p => p.filter(x => x.id !== tmp.id)); setText(body); setFile(f); setKind(k); setErr(msgOf(e));
    }
    setBusy(false);
  };

  // k = 'book' | 'note' | 'paper' -> PDF only;  k = null -> any image / file
  const choose = (k: ShareKind | null) => {
    pickKind.current = k; setShareMenu(false);
    const el = fileRef.current; if (!el) return;
    el.accept = k ? 'application/pdf,.pdf' : '';
    el.click();
  };
  const onFileChosen = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0]; e.target.value = ''; if (!f) return;
    const k = pickKind.current;
    if (k && !isPdfName(f.name)) { setErr('Please choose a PDF file.'); return; }
    setErr(''); setFile(f); setKind(k);
  };
  const shareText = () => { setShareMenu(false); setFile(null); setKind('note'); setErr(''); taRef.current?.focus(); };
  const clearShare = () => { setFile(null); setKind(null); };

  const block = async () => {
    setMenu(false);
    if (!window.confirm(`Block ${name}? You will no longer be able to message each other.`)) return;
    try { await api('/blocks/' + uid, { method: 'POST' }); flash('ok', `${name} is blocked. You can unblock them in Settings.`); onChanged(); nav('/messages'); }
    catch (e) { flash('err', msgOf(e)); }
  };

  const attachment = (m: any) => {
    if (m.sending && m.attachment_name) return <div className="bub__file">📎 {m.attachment_name} <small>sending…</small></div>;
    if (!m.attachment) return m.attachment_name ? <div className="bub__file">📎 {m.attachment_name} <small>unavailable</small></div> : null;
    const nm = m.attachment_name || 'Attachment', ext = extOfName(nm);
    if (IMAGE_EXT.includes(ext)) {
      return <img className="bub__img" src={m.attachment} alt={nm} loading="lazy" onClick={() => viewFile({ url: m.attachment, name: nm, mime: mimeFor(nm) })} />;
    }
    return (
      <button className="bub__file" onClick={() => viewFile({ url: m.attachment, name: nm, mime: mimeFor(nm) })}>
        <span>{ext === 'pdf' ? '📕' : '📎'}</span><span className="bub__fname">{nm}</span><small>View</small>
      </button>
    );
  };

  let lastDay = '';
  return (
    <>
      <header className="thread__head">
        <button className="thread__back ci" aria-label="Back to conversations" onClick={onBack}>‹</button>
        <Avatar n={name} size={44} />
        <div className="thread__who"><b>{name}</b><small>Study partner</small></div>
        <div className="thread__menu">
          <button className="pill alt sm" aria-haspopup="menu" aria-expanded={menu} onClick={() => setMenu(m => !m)}>⋯ More</button>
          {menu && <div className="thread__pop" role="menu"><button role="menuitem" onClick={block}>🚫 Block {name}</button></div>}
        </div>
      </header>

      <div className="thread__body" ref={boxRef} onScroll={onScroll}>
        {msgs === null && <p className="c thread__hint">Loading messages…</p>}
        {msgs !== null && list.length === 0 && (
          <div className="thread__empty"><div>👋</div><b>Say hello to {name}</b><p>Ask about a book, share a paper, or arrange a study session.</p></div>
        )}
        {list.map((m, i) => {
          const mine = m.sender_id === me?.id, k = dayKey(m.created_at), showDay = k !== lastDay; lastDay = k;
          const prev = list[i - 1], grouped = !showDay && prev && prev.sender_id === m.sender_id;
          return (
            <React.Fragment key={m.id}>
              {showDay && <div className="daysep"><span>{dayLabel(m.created_at)}</span></div>}
              <div className={'bub' + (mine ? ' me' : '') + (grouped ? ' grouped' : '') + (m.sending ? ' sending' : '')}>
                {m.share_kind ? <ShareBox m={m} mine={mine} /> : attachment(m)}
                {m.body && <div className="bub__text">{m.body}</div>}
                {!mine && <RateBar m={m} onRated={() => { reload(); onChanged(); }} flash={flash} />}
                <small className="bub__time">{timeOf(m.created_at)}{mine && (m.sending ? ' · sending' : ' · ✓')}</small>
              </div>
            </React.Fragment>
          );
        })}
      </div>

      <footer className="composer">
        <Err e={err} />
        <MultipartUploadStatus progress={multipart.progress} paused={multipart.paused} onPause={multipart.pause} onResume={multipart.resume} onCancel={() => { void multipart.cancel().catch(e => setErr(msgOf(e))); }} />
        {(file || kind) && (
          <div className={'composer__file' + (kind ? ' share--' + kind : '')}>
            <span>{kind ? SHARE_LABEL[kind].split(' · ')[0] + ' ' : '📎 '}{file ? file.name : 'Text note (the receiver can save it to Notes)'}</span>
            {file && <small>{(file.size / 1024 / 1024).toFixed(2)} MB</small>}
            <button aria-label="Remove attachment" onClick={clearShare}>✕</button>
          </div>
        )}
        <div className="composer__row">
          <div className="composer__share">
            <button className="composer__attach" aria-haspopup="menu" aria-expanded={shareMenu} title="Share a PDF, text or file" onClick={() => setShareMenu(o => !o)}>＋</button>
            {shareMenu && (
              <div className="composer__pop" role="menu">
                <div className="composer__poph">Share a PDF</div>
                <button role="menuitem" onClick={() => choose('book')}>📕 Book <small>receiver can save to Books</small></button>
                <button role="menuitem" onClick={() => choose('note')}>📝 Notes <small>receiver can save to Notes</small></button>
                <button role="menuitem" onClick={() => choose('paper')}>🔬 Research paper <small>read only</small></button>
                <div className="composer__poph">Share text</div>
                <button role="menuitem" onClick={shareText}>✍️ Text note <small>receiver can save to Notes</small></button>
                <div className="composer__poph">Other</div>
                <button role="menuitem" onClick={() => choose(null)}>🖼️ Image / other file</button>
              </div>
            )}
            <input ref={fileRef} type="file" hidden style={{ display: 'none' }} onChange={onFileChosen} />
          </div>
          <textarea ref={taRef} rows={1} value={text} maxLength={4000}
            placeholder={kind === 'note' && !file ? 'Write the text note to share…' : `Message ${name}…  (Enter to send, Shift+Enter for a new line)`}
            onChange={e => { setText(e.target.value); grow(); }}
            onKeyDown={e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } }} />
          <button className="pill" disabled={busy || (!text.trim() && !file)} onClick={send}>Send ➤</button>
        </div>
      </footer>
    </>
  );
}

/* ------------------------------------------------------------------ main page */
type Holder = { resource_id: number; owner_id: string; title: string; author: string; username: string; tier: string; kind: 'book' | 'paper'; field?: string | null };

export function Messages({ me }: { me: any }) {
  const { uid } = useParams(), nav = useNavigate(), { state } = useLocation() as { state: any };
  const [tab, setTab] = useState<'chats' | 'requests'>('chats'), [dir, setDir] = useState<'to' | 'from'>('to'), [flt, setFlt] = useState<'all' | 'open' | 'done'>('all');
  const [inbox, reloadInbox] = useLoad('/inbox'), [toMe, rt] = useLoad('/requests?dir=to'), [fromMe, rf] = useLoad('/requests?dir=from');
  const [conns] = useLoad('/connections');
  const reqs = useRequestStatus();
  const [q, setQ] = useState(''), [holders, setHolders] = useState<Holder[]>([]), [searching, setSearching] = useState(false);
  const [note, setNote] = useState<{ k: 'ok' | 'err'; t: string } | null>(null), [busyId, setBusyId] = useState<number | string | null>(null);
  const searchRef = useRef<HTMLInputElement>(null), noteTimer = useRef<any>(null), names = useRef<Record<string, string>>({});

  const flash = (k: 'ok' | 'err', t: string) => { setNote({ k, t }); clearTimeout(noteTimer.current); noteTimer.current = setTimeout(() => setNote(null), 4500); };
  const refreshAll = () => { reloadInbox(); rt(); rf(); };
  useEffect(() => { const i = setInterval(refreshAll, 8000); return () => { clearInterval(i); clearTimeout(noteTimer.current); }; }, []);

  // Search by BOOK / RESEARCH PAPER topic: finds members who hold a matching book or paper (title, author, journal, DOI or field).
  useEffect(() => {
    const s = q.trim();
    if (s.length < 2) { setHolders([]); setSearching(false); return; }
    let live = true; setSearching(true);
    const t = setTimeout(async () => {
      try {
        const look = (kind: 'book' | 'paper'): Promise<any[]> => api('/items/search?' + new URLSearchParams({ kind, q: s }).toString()).then(r => L(r).map(x => ({ ...x, kind }))).catch((): any[] => []);
        const [b, p] = await Promise.all([look('book'), look('paper')]);
        if (live) setHolders([...b, ...p] as Holder[]);
      } finally { if (live) setSearching(false); }
    }, 300);
    return () => { live = false; clearTimeout(t); };
  }, [q]);

  const chats = L(inbox).map(c => ({ ...c, unread: !!c.unread && c.partner_id !== uid }));
  // "Connected" = people I already chat with + people I have an accepted / completed request with. Never strangers.
  const contactMap = new Map<string, { id: string; username: string; chat?: any }>();
  chats.forEach(c => contactMap.set(c.partner_id, { id: c.partner_id, username: c.username, chat: c }));
  L(conns).forEach(c => { if (!contactMap.has(c.id)) contactMap.set(c.id, { id: c.id, username: c.username }); });
  const contacts = [...contactMap.values()];
  contacts.forEach(c => { names.current[c.id] = c.username; });
  holders.forEach(h => { names.current[h.owner_id] = h.username; });
  if (uid && state?.name) names.current[uid] = state.name;
  const activeName = uid ? names.current[uid] || 'Conversation' : '';

  const term = q.trim().toLowerCase();
  const matchedContacts = contacts.filter(c => String(c.username).toLowerCase().includes(term));
  const chatOnly = contacts.filter(c => !c.chat); // connected, but no message yet
  const unreadCount = chats.filter(c => c.unread).length;

  // group the book / paper matches by the member who holds them
  const owners = useMemo(() => {
    const m = new Map<string, { owner_id: string; username: string; tier: string; items: Holder[] }>();
    holders.forEach(h => { const e = m.get(h.owner_id) ?? { owner_id: h.owner_id, username: h.username, tier: h.tier, items: [] }; e.items.push(h); m.set(h.owner_id, e); });
    return [...m.values()];
  }, [holders]);

  const toList = L(toMe), fromList = L(fromMe);
  const needsMe = toList.filter(x => x.status === 'pending' || x.status === 'accepted').length + fromList.filter(x => x.status === 'sent').length;
  const reqList = (dir === 'to' ? toList : fromList).filter(x => flt === 'all' || (flt === 'open' ? OPEN_STATUS.includes(x.status) : !OPEN_STATUS.includes(x.status)));

  const openChat = (id: string, name: string) => { setQ(''); nav('/messages/' + id, { state: { name } }); };

  /* ---- request actions ---- */
  const run = async (id: number | string, job: () => Promise<unknown>, ok: string) => {
    setBusyId(id);
    try { await job(); flash('ok', ok); rt(); rf(); } catch (e) { flash('err', msgOf(e)); }
    setBusyId(null);
  };
  const act = (id: number | string, action: string, ok: string) => run(id, () => api('/requests/' + id, { method: 'PATCH', body: { action } }), ok);
  const sendFile = (id: number | string, ev: React.ChangeEvent<HTMLInputElement>) => {
    const f = ev.target.files?.[0]; ev.target.value = ''; if (!f) return;
    const form = new FormData(); form.append('file', f);
    run(id, () => api(`/requests/${id}/send`, { method: 'POST', form }), 'File sent');
  };
  const sendSaved = (id: number | string) => run(id, () => api(`/requests/${id}/send`, { method: 'POST' }), 'Your saved file was sent');
  const saveCopy = (id: number | string) => run(id, () => api(`/requests/${id}/save`, { method: 'POST' }), 'Saved to your collection');
  const requestItem = (h: Holder) => run('h' + h.kind + h.resource_id + h.owner_id,
    async () => { await api('/requests', { method: 'POST', body: { resource_id: h.resource_id, owner_id: h.owner_id } }); reqs.mark(h.resource_id, h.owner_id); },
    `Request sent to ${h.username}. Track it under Requests.`);

  const renderReq = (x: any) => {
    const off = busyId === x.id, mine = dir === 'to';
    return (
      <article className="req" key={x.id}>
        <div className="req__top">
          <Avatar n={x.username} size={40} />
          <div className="req__main">
            <div className="req__line"><b>{x.username}</b><small>{ago(x.created_at)}</small></div>
            <div className="req__title">{x.kind === 'book' ? '📖' : '📄'} {x.title}</div>
          </div>
          <span className={'chip s-' + x.status}>{statusLabel(x.status)}</span>
        </div>
        <p className="req__hint">
          {mine && x.status === 'pending' && `${x.username} is asking you to share this ${x.kind === 'book' ? 'book' : 'paper'}.`}
          {mine && x.status === 'accepted' && 'You accepted. Now send the file.'}
          {mine && x.status === 'sent' && 'File delivered. Waiting for their rating.'}
          {!mine && x.status === 'pending' && `Waiting for ${x.username} to reply.`}
          {!mine && x.status === 'accepted' && `${x.username} accepted. The file is on its way.`}
          {!mine && x.status === 'sent' && 'You received the file. Save it, then rate it in the chat.'}
          {!OPEN_STATUS.includes(x.status) && (x.rating ? `Rated: ${String(x.rating).replace(/_/g, ' ')}.` : 'This request is closed.')}
        </p>
        <div className="req__actions">
          {mine && x.status === 'pending' && <>
            <button className="pill sm" disabled={off} onClick={() => act(x.id, 'accept', 'Request accepted')}>Accept</button>
            <button className="pill alt sm" disabled={off} onClick={() => act(x.id, 'reject', 'Request declined')}>Reject</button></>}
          {mine && x.status === 'accepted' && <>
            {x.has_stored_file && <button className="pill sm" disabled={off} onClick={() => sendSaved(x.id)}>Send my saved file</button>}
            <label className={'pill sm' + (x.has_stored_file ? ' alt' : '')}>{x.has_stored_file ? 'Send a different file' : 'Send file'}<input type="file" hidden style={{ display: 'none' }} onChange={ev => sendFile(x.id, ev)} /></label></>}
          {!mine && (x.status === 'pending' || x.status === 'accepted') && <button className="pill alt sm" disabled={off} onClick={() => act(x.id, 'cancel', 'Request cancelled')}>Cancel request</button>}
          {!mine && x.status === 'sent' && <>
            <button className="pill sm" disabled={off} onClick={() => saveCopy(x.id)}>Save</button>
            <button className="pill sm" onClick={() => openChat(x.peer_id, x.username)}>⭐ Rate in chat</button></>}
          <button className="pill alt sm" onClick={() => openChat(x.peer_id, x.username)}>💬 Message</button>
        </div>
      </article>
    );
  };

  const contactRow = (c: { id: string; username: string; chat?: any }) => (
    <button key={c.id} className={'crow' + (c.id === uid ? ' on' : '') + (c.chat?.unread ? ' unread' : '')} onClick={() => openChat(c.id, c.username)}>
      <Avatar n={c.username} />
      <div className="crow__m">
        <div className="crow__l"><b>{c.username}</b>{c.chat && <small>{ago(c.chat.created_at)}</small>}</div>
        <div className="crow__p">{c.chat
          ? (c.chat.share_kind ? SHARE_LABEL[c.chat.share_kind as ShareKind].split(' · ')[0] + ' Shared ' + (c.chat.attachment ? 'a PDF' : 'a text note') : c.chat.attachment ? '📎 Sent an attachment' : c.chat.body)
          : 'Connected · tap to message'}</div>
      </div>
      {c.chat?.unread && <i className="dot" aria-label="Unread" />}
    </button>
  );

  return (
    <div className="msgs-wrap">
      <div className="msgs-head">
        <h1>Messages</h1>
        <div className="msgs-stats">
          <span className="chip">{contacts.length} connection{contacts.length === 1 ? '' : 's'}</span>
          {unreadCount > 0 && <span className="chip s-pending">{unreadCount} unread</span>}
          {needsMe > 0 && <span className="chip s-accepted">{needsMe} request{needsMe === 1 ? '' : 's'} need you</span>}
        </div>
      </div>

      {note && <div className={'toast ' + note.k} role="status">{note.t}</div>}

      <section className={'msgs' + (uid ? ' has-thread' : '')}>
        {/* ---------------- left column ---------------- */}
        <aside className="msgs__list">
          <div className="msgs__search">
            <span aria-hidden="true">🔍</span>
            <input ref={searchRef} value={q} placeholder="Search a connection, or a book / paper topic" onChange={e => { setQ(e.target.value); setTab('chats'); }} aria-label="Search connections, books and research papers" />
            {q && <button aria-label="Clear search" onClick={() => setQ('')}>✕</button>}
          </div>

          <div className="msgs__tabs" role="tablist">
            <button role="tab" aria-selected={tab === 'chats'} className={tab === 'chats' ? 'on' : ''} onClick={() => setTab('chats')}>
              💬 Inbox{unreadCount > 0 && <b>{unreadCount}</b>}
            </button>
            <button role="tab" aria-selected={tab === 'requests'} className={tab === 'requests' ? 'on' : ''} onClick={() => setTab('requests')}>
              📚 Requests{needsMe > 0 && <b>{needsMe}</b>}
            </button>
          </div>

          <div className="msgs__scroll">
            {tab === 'chats' && <>
              {term ? <>
                {/* 1) connected people whose username matches */}
                <div className="grp">
                  <div className="grp__t">Your connections</div>
                  {matchedContacts.length === 0 && <p className="grp__e">No connection matches “{q.trim()}”.</p>}
                  {matchedContacts.map(contactRow)}
                </div>
                {/* 2) members who have a book / research paper matching the search */}
                {term.length >= 2 && (
                  <div className="grp">
                    <div className="grp__t">{searching ? 'Searching books & papers…' : `Members who have “${q.trim()}”`}</div>
                    {!searching && owners.length === 0 && <p className="grp__e">No member with sharing enabled has a matching book or research paper.</p>}
                    {owners.map(o => (
                      <div className="hold" key={o.owner_id}>
                        <div className="hold__top"><Avatar n={o.username} size={38} /><b>{o.username}</b><TierBadge name={o.tier} />
                          {contactMap.has(o.owner_id) && <button className="pill alt sm" style={{ margin: 0 }} onClick={() => openChat(o.owner_id, o.username)}>💬</button>}
                        </div>
                        <div className="hold__items">
                          {o.items.map(h => {
                            const st = reqs.statusOf(h.resource_id, h.owner_id), key = 'h' + h.kind + h.resource_id + h.owner_id;
                            return (
                              <div className="hold__item" key={key}>
                                <span title={h.title}>{h.kind === 'book' ? '📖' : '📄'} {h.title}</span>
                                <button className="pill sm" disabled={!!st || busyId === key} onClick={() => requestItem(h)}>{st ? REQ_LABEL[st] : 'Request'}</button>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </> : <>
                {inbox === null && <p className="grp__e">Loading…</p>}
                {inbox !== null && contacts.length === 0 && (
                  <div className="empty"><div>💬</div><b>No connections yet</b><p>Search a book or research paper topic to find members who have it, and send a request. Once they accept, you can message each other.</p>
                    <button className="pill sm" onClick={() => searchRef.current?.focus()}>Search books &amp; papers</button></div>
                )}
                {chats.map(c => contactRow({ id: c.partner_id, username: c.username, chat: c }))}
                {chatOnly.length > 0 && <div className="grp"><div className="grp__t">Connected members</div>{chatOnly.map(contactRow)}</div>}
              </>}
            </>}

            {tab === 'requests' && <>
              <div className="cap2">
                <button className={dir === 'to' ? 'on' : ''} onClick={() => setDir('to')}>To me <b>{toList.filter(x => x.status === 'pending' || x.status === 'accepted').length || ''}</b></button>
                <button className={dir === 'from' ? 'on' : ''} onClick={() => setDir('from')}>From me <b>{fromList.filter(x => x.status === 'sent').length || ''}</b></button>
              </div>
              <div className="filters">
                {([['all', 'All'], ['open', 'Open'], ['done', 'Closed']] as const).map(([k, l]) => <button key={k} className={flt === k ? 'on' : ''} onClick={() => setFlt(k)}>{l}</button>)}
              </div>
              {(dir === 'to' ? toMe : fromMe) === null && <p className="grp__e">Loading…</p>}
              {reqList.length === 0 && (dir === 'to' ? toMe : fromMe) !== null && (
                <div className="empty"><div>📭</div><b>Nothing here</b><p>{dir === 'to' ? 'When someone asks for a book or paper you hold, it appears here.' : 'Search a book or paper topic above to find members who have it, then send a request.'}</p></div>
              )}
              {reqList.map(renderReq)}
            </>}
          </div>
        </aside>

        {/* ---------------- right column ---------------- */}
        <main className="msgs__main">
          {uid ? (
            <Thread key={uid} me={me} uid={uid} name={activeName} onBack={() => nav('/messages')} onChanged={refreshAll} flash={flash} />
          ) : (
            <div className="welcome">
              <div className="welcome__art">✈️</div>
              <h2>Your study conversations</h2>
              <p>Pick a connection on the left, or search a book or research paper topic to find members who have it.</p>
              <div className="welcome__cards">
                <div><b>{contacts.length}</b><span>Connections</span></div>
                <div><b>{unreadCount}</b><span>Unread</span></div>
                <div><b>{needsMe}</b><span>Requests need you</span></div>
              </div>
              <div className="welcome__btns">
                <button className="pill" onClick={() => { setTab('chats'); searchRef.current?.focus(); }}>🔍 Search books &amp; papers</button>
                <button className="pill alt" onClick={() => setTab('requests')}>📚 View requests</button>
              </div>
              <ul className="welcome__tips">
                <li>Search by username to find people you are already connected with.</li>
                <li>Search a book or paper topic to see which members have it, then send a request.</li>
                <li>Share PDFs as Book, Notes or Research paper, or send a text note, with the ＋ button.</li>
              </ul>
            </div>
          )}
        </main>
      </section>
    </div>
  );
}