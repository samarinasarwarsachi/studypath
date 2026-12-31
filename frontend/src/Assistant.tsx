import React, { FormEvent, KeyboardEvent, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import remarkMath from 'remark-math';
import rehypeKatex from 'rehype-katex';
import 'katex/dist/katex.min.css';
import { prepareMarkdown } from './markdown';
import './assistant.css';
import { Dots } from './Dots';
import { api, streamAi } from './api';

type TeachingMode = 'learn' | 'hint' | 'code' | 'practice';
type Prefs = {
  explanationLevel: 'beginner' | 'intermediate' | 'advanced';
  responseStyle: 'step_by_step' | 'examples' | 'concise';
  preferredLanguage: 'English' | 'Bangla' | 'Auto';
};

const MODES: { id: TeachingMode; label: string; hint: string }[] = [
  { id: 'learn', label: 'Learn', hint: 'Detailed explanations with examples' },
  { id: 'hint', label: 'Hint', hint: 'Progressive hints, no instant answer' },
  { id: 'code', label: 'Code', hint: 'Explain code line by line' },
  { id: 'practice', label: 'Practice', hint: 'One question at a time' },
];

type Conversation = {
  id: number;
  title: string;
  teaching_mode?: TeachingMode;
  created_at: string;
  updated_at: string;
};

type ChatMessage = {
  id?: number;
  role: 'user' | 'assistant';
  content: string;
  created_at?: string;
};

type Props = { me: any };
type GroupName = 'Today' | 'Yesterday' | 'Previous 7 Days' | 'Previous 30 Days' | 'Older';

const STOPPED = '\n\n---\n*⏹ You stopped this answer before it finished.*';
const GROUPS: GroupName[] = ['Today', 'Yesterday', 'Previous 7 Days', 'Previous 30 Days', 'Older'];
const SUGGESTIONS = [
  'Explain a difficult concept in simple terms',
  'Help me make a study plan for this week',
  'Quiz me on a topic I am learning',
  'Show me a worked example',
];

const Icon = ({ name, size = 18 }: { name: string; size?: number }) => {
  const paths: Record<string, React.ReactNode> = {
    menu: <g strokeWidth="2"><rect x="3" y="3" width="18" height="18" rx="4" /><path d="M9 3v18" /></g>,
    chevron: <><path d="m6 9 6 6 6-6" /></>,
    plus: <><path d="M12 5v14M5 12h14" /></>,
    search: <><circle cx="11" cy="11" r="7" /><path d="m20 20-4-4" /></>,
    more: <><circle cx="5" cy="12" r="1" /><circle cx="12" cy="12" r="1" /><circle cx="19" cy="12" r="1" /></>,
    edit: <><path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L8 18l-4 1 1-4Z" /></>,
    trash: <><path d="M3 6h18M8 6V4h8v2m3 0-1 14H6L5 6m4 4v6m6-6v6" /></>,
    close: <><path d="m18 6-12 12M6 6l12 12" /></>,
    send: <><path d="m22 2-7 20-4-9-9-4Z" /><path d="M22 2 11 13" /></>,
    book: <><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v17H6.5A2.5 2.5 0 0 1 4 17.5z" /><path d="M4 17.5A2.5 2.5 0 0 1 6.5 15H20M8 7h8" /></>,
    assistant: <><path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z" /><path d="M19 16l.7 1.8 1.8.7-1.8.7L19 21l-.7-1.8-1.8-.7 1.8-.7z" /></>,};
  return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">{paths[name]}</svg>;
};

/** Greeting for the student's local time. */
function greetingFor(hour: number) {
  if (hour >= 5 && hour < 12) return 'Good morning';
  if (hour >= 12 && hour < 17) return 'Good afternoon';
  if (hour >= 17 && hour < 22) return 'Good evening';
  return 'Studying late';
}

/** Checked every minute, so the greeting changes by itself while the page stays open. */
function Greeting({ me }: { me: any }) {
  const [greeting, setGreeting] = useState(() => greetingFor(new Date().getHours()));
  useEffect(() => {
    const timer = setInterval(() => setGreeting(greetingFor(new Date().getHours())), 60_000);
    return () => clearInterval(timer);
  }, []);
  const name = String(me?.full_name || me?.username || '').trim().split(/\s+/)[0];
  return <h1>{greeting}{name && `, ${name}`}{greeting === 'Studying late' && '?'}</h1>;
}

/** True while the on-screen keyboard of a phone or tablet covers part of the page. Meanwhile <html> has the class
 *  ai-keyboard and the visible area in --ai-vh / --ai-vt, so the writing bar sits right on top of the keyboard. */
function useMobileKeyboard() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport || !window.matchMedia?.('(pointer: coarse)').matches) return;
    const root = document.documentElement;
    let width = window.innerWidth;
    let full = 0; // the tallest visible area at this width, which is the page without a keyboard
    const check = () => {
      if (window.innerWidth !== width) { width = window.innerWidth; full = 0; } // rotated
      const visible = viewport.height * viewport.scale; // pinch zoom is not a keyboard
      full = Math.max(full, window.innerHeight, visible);
      const covered = full - visible > 150; // more than the browser's own address bar
      root.style.setProperty('--ai-vh', `${Math.round(visible)}px`);
      root.style.setProperty('--ai-vt', `${Math.round(viewport.offsetTop)}px`);
      root.classList.toggle('ai-keyboard', covered);
      setOpen(covered);
    };
    check();
    viewport.addEventListener('resize', check);
    viewport.addEventListener('scroll', check);
    window.addEventListener('resize', check);
    return () => {
      viewport.removeEventListener('resize', check);
      viewport.removeEventListener('scroll', check);
      window.removeEventListener('resize', check);
      root.classList.remove('ai-keyboard');
      root.style.removeProperty('--ai-vh');
      root.style.removeProperty('--ai-vt');
    };
  }, []);
  return open;
}

function groupFor(dateValue: string): GroupName {
  const date = new Date(dateValue);
  const now = new Date();
  const day = (value: Date) => new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
  const daysAgo = Math.floor((day(now) - day(date)) / 86_400_000);
  if (daysAgo <= 0) return 'Today';
  if (daysAgo === 1) return 'Yesterday';
  if (daysAgo < 7) return 'Previous 7 Days';
  if (daysAgo < 30) return 'Previous 30 Days';
  return 'Older';
}

function HistorySidebar({
  me,
  conversations,
  selectedId,
  collapsed,
  mobileOpen,
  loading,
  error,
  onReload,
  onNewChat,
  onSelect,
  onRename,
  onDelete,
  onClearHistory,
  onToggle,
  onCloseMobile,
}: {
  me: any;
  conversations: Conversation[];
  selectedId: number | null;
  collapsed: boolean;
  mobileOpen: boolean;
  loading: boolean;
  error: string;
  onReload: () => void;
  onNewChat: () => void;
  onSelect: (id: number) => void;
  onRename: (conversation: Conversation) => void;
  onDelete: (conversation: Conversation) => void;
  onClearHistory: () => void;
  onToggle: () => void;
  onCloseMobile: () => void;
}) {
  const [search, setSearch] = useState('');
  const [menuId, setMenuId] = useState<number | null>(null);
  const filtered = useMemo(() => {
    const term = search.trim().toLocaleLowerCase();
    return conversations.filter(c => !term || c.title.toLocaleLowerCase().includes(term));
  }, [conversations, search]);
  const grouped = useMemo(() => GROUPS.map(name => ({
    name,
    conversations: filtered.filter(c => groupFor(c.updated_at || c.created_at) === name),
  })).filter(group => group.conversations.length), [filtered]);

  const select = (id: number) => {
    setMenuId(null);
    onSelect(id);
    onCloseMobile();
  };

  return (
    <>
      {mobileOpen && <button className="assistant-scrim" aria-label="Close chat history" onClick={onCloseMobile} />}
      <aside className={`assistant-sidebar${collapsed ? ' is-collapsed' : ''}${mobileOpen ? ' is-mobile-open' : ''}`}>
        <div className="assistant-sidebar-top">
                    {!collapsed && <div className="assistant-brand">
            <span className="assistant-brand-mark"><Icon name="assistant" size={20} /></span>
            <strong>Your Study Assistant</strong>
          </div>}
          <button className="assistant-icon-button assistant-collapse" onClick={onToggle} aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}>
            <Icon name="menu" />
          </button>
        </div>

        <div className="assistant-sidebar-actions">
          <button className="assistant-new-chat" onClick={onNewChat} title="New chat">
            <Icon name="plus" />{!collapsed && <span>New chat</span>}
          </button>
          {!collapsed && <label className="assistant-search">
            <Icon name="search" />
            <input value={search} onChange={event => setSearch(event.target.value)} placeholder="Search chats" aria-label="Search conversations" />
            {search && <button type="button" aria-label="Clear search" onClick={() => setSearch('')}><Icon name="close" size={15} /></button>}
          </label>}
        </div>

        {!collapsed && <div className="assistant-history" aria-label="Conversation history">
          {loading && <p className="assistant-sidebar-note">Loading conversations<Dots /></p>}
          {!loading && error && <div className="assistant-sidebar-error">{error}<button onClick={onReload}>Retry</button></div>}
          {!loading && !error && !conversations.length && <p className="assistant-sidebar-note">Your conversations will appear here.</p>}
          {!loading && !error && conversations.length > 0 && !filtered.length && <p className="assistant-sidebar-note">No conversations match “{search}”.</p>}
          {grouped.map(group => <section className="assistant-history-group" key={group.name}>
            <h2>{group.name}</h2>
            {group.conversations.map(conversation => <div key={conversation.id} className={`assistant-history-row${selectedId === conversation.id ? ' is-selected' : ''}`}>
              <button className="assistant-history-select" onClick={() => select(conversation.id)} title={conversation.title}>
                <span>{conversation.title}</span>
              </button>
              <button className="assistant-icon-button assistant-more" aria-label={`Conversation options for ${conversation.title}`} aria-expanded={menuId === conversation.id} onClick={() => setMenuId(menuId === conversation.id ? null : conversation.id)}>
                <Icon name="more" size={17} />
              </button>
              {menuId === conversation.id && <div className="assistant-context-menu">
                <button onClick={() => { setMenuId(null); onRename(conversation); }}><Icon name="edit" size={15} />Rename</button>
                <button className="is-danger" onClick={() => { setMenuId(null); onDelete(conversation); }}><Icon name="trash" size={15} />Delete</button>
              </div>}
            </div>)}
          </section>)}
        </div>}

                <div className="assistant-sidebar-footer">
          {!collapsed && <button className="assistant-clear-history" onClick={onClearHistory} disabled={!conversations.length}>Clear history</button>}
        </div>
      </aside>
    </>
  );
}

function MessageBody({ message }: { message: ChatMessage }) {
  return <ReactMarkdown
    disallowedElements={['img']}
    remarkPlugins={[remarkGfm, remarkMath]}
    rehypePlugins={[[rehypeKatex, { throwOnError: false, strict: 'ignore' }]]}
    components={{
      a: ({ children, ...props }) => <a {...props} target="_blank" rel="noreferrer">{children}</a>,
      pre: ({ children }) => <pre className="assistant-code-block">{children}</pre>,
      code: ({ children, className, ...props }) => <code className={className} {...props}>{children}</code>,
    }}
  >{prepareMarkdown(message.content)}</ReactMarkdown>;
}

function RenameDialog({ conversation, onCancel, onSave }: {
  conversation: Conversation;
  onCancel: () => void;
  onSave: (title: string) => Promise<void>;
}) {
  const [title, setTitle] = useState(conversation.title);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!title.trim()) { setError('Enter a conversation title.'); return; }
    setSaving(true); setError('');
    try { await onSave(title.trim()); }
    catch (e) { setError(e.message); setSaving(false); }
  };
  return createPortal(<div className="assistant-dialog-backdrop" onMouseDown={event => event.target === event.currentTarget && !saving && onCancel()}>
    <form className="assistant-dialog" onSubmit={submit}>
      <h2>Rename conversation</h2>
      <label htmlFor="assistant-rename-title">Conversation title</label>
      <input id="assistant-rename-title" autoFocus maxLength={80} value={title} onChange={event => setTitle(event.target.value)} />
      {error && <p className="assistant-inline-error">{error}</p>}
      <div className="assistant-dialog-actions">
        <button type="button" className="assistant-secondary-button" onClick={onCancel} disabled={saving}>Cancel</button>
        <button type="submit" className="assistant-primary-button" disabled={saving}>{saving ? <span>Saving<Dots /></span> : 'Save'}</button>
      </div>
    </form>
  </div>, document.body);
}

/** Small popup that replaces the browser's window.confirm for destructive actions. */
function ConfirmDialog({ title, message, confirmLabel, onConfirm, onCancel }: {
  title: string;
  message: string;
  confirmLabel: string;
  onConfirm: () => Promise<void> | void;
  onCancel: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const run = async () => {
    setBusy(true);
    try { await onConfirm(); } finally { setBusy(false); }
  };
  return createPortal(<div className="assistant-dialog-backdrop" onMouseDown={event => event.target === event.currentTarget && !busy && onCancel()}>
    <div className="assistant-dialog assistant-confirm" role="alertdialog" aria-label={title}>
      <h2>{title}</h2>
      <p className="assistant-confirm-text">{message}</p>
      <div className="assistant-dialog-actions">
        <button type="button" className="assistant-secondary-button" autoFocus onClick={onCancel} disabled={busy}>Cancel</button>
        <button type="button" className="assistant-danger-button" onClick={() => { void run(); }} disabled={busy}>{busy ? <span>Deleting<Dots /></span> : confirmLabel}</button>
      </div>
    </div>
  </div>, document.body);
}

/** "Modes" beside the message box: opens the list of teaching modes and shows the selected one. */
function ModePicker({ mode, disabled, onMode }: { mode: TeachingMode; disabled: boolean; onMode: (mode: TeachingMode) => void }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const current = MODES.find(m => m.id === mode)!;
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => { if (!box.current?.contains(event.target as Node)) setOpen(false); };
    const escape = (event: globalThis.KeyboardEvent) => { if (event.key === 'Escape') setOpen(false); };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);
  return <div className="assistant-modes" ref={box}>
    <button type="button" className="assistant-mode-prefs" aria-expanded={open} aria-controls="assistant-mode-list" onClick={() => setOpen(value => !value)}>Modes<Icon name="chevron" size={14} /></button>
    <span className="assistant-mode-hint">{current.label}: {current.hint.charAt(0).toLowerCase() + current.hint.slice(1)}</span>
    {open && <div id="assistant-mode-list" className="assistant-mode-list" role="radiogroup" aria-label="Teaching mode">
      {MODES.map(m => <button key={m.id} type="button" role="radio" aria-checked={mode === m.id} title={m.hint} disabled={disabled}
        className={`assistant-mode-chip${mode === m.id ? ' is-active' : ''}`} onClick={() => { onMode(m.id); setOpen(false); }}>{m.label}</button>)}
    </div>}
  </div>;
}

/** The student's saved learning preferences (explanation level, answer style, reply language). Own row only (server-side). */
function PreferencesDialog({ onClose }: { onClose: () => void }) {
  const [prefs, setPrefs] = useState<Prefs | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { api<Prefs>('/ai/preferences').then(setPrefs).catch(e => setError(e.message || 'Could not load preferences.')); }, []);
  const save = async (action: () => Promise<Prefs>) => {
    setBusy(true); setError('');
    try { setPrefs(await action()); onClose(); } catch (e) { setError(e.message || 'Could not save preferences.'); setBusy(false); }
  };
  const field = <K extends keyof Prefs>(key: K, label: string, options: [Prefs[K], string][]) => <label className="assistant-pref-field">
    <span>{label}</span>
    <select value={prefs?.[key]} disabled={!prefs || busy} onChange={event => setPrefs(current => current && { ...current, [key]: event.target.value as Prefs[K] })}>
      {options.map(([value, text]) => <option key={value} value={value}>{text}</option>)}
    </select>
  </label>;
  return createPortal(<div className="assistant-dialog-backdrop" onMouseDown={event => event.target === event.currentTarget && !busy && onClose()}>
    <div className="assistant-dialog" role="dialog" aria-label="Learning preferences">
      <h2>Learning preferences</h2>
      {field('explanationLevel', 'Explanation level', [['beginner', 'Beginner'], ['intermediate', 'Intermediate'], ['advanced', 'Advanced']])}
      {field('responseStyle', 'Answer style', [['step_by_step', 'Step by step'], ['examples', 'Examples first'], ['concise', 'Concise']])}
      {field('preferredLanguage', 'Reply language', [['Auto', 'Same as my message'], ['English', 'English'], ['Bangla', 'বাংলা (Bangla)']])}
      {error && <p className="assistant-inline-error">{error}</p>}
      <div className="assistant-dialog-actions">
        <button type="button" className="assistant-secondary-button" disabled={busy} onClick={() => { void save(() => api<Prefs>('/ai/preferences', { method: 'DELETE' })); }}>Reset to default</button>
        <button type="button" className="assistant-secondary-button" disabled={busy} onClick={onClose}>Cancel</button>
        <button type="button" className="assistant-primary-button" disabled={!prefs || busy} onClick={() => { void save(() => api<Prefs>('/ai/preferences', { method: 'PUT', body: prefs })); }}>Save</button>
      </div>
    </div>
  </div>, document.body);
}

export default function Assistant({ me }: Props) {
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [input, setInput] = useState('');
  const [loadingList, setLoadingList] = useState(true);
  const [loadingChat, setLoadingChat] = useState(false);
  const [sending, setSending] = useState(false);
  const [usageError, setUsageError] = useState('');
  const [listError, setListError] = useState('');
  const [chatError, setChatError] = useState('');
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [renameTarget, setRenameTarget] = useState<Conversation | null>(null);
  const [confirmTarget, setConfirmTarget] = useState<
    { kind: 'one'; conversation: Conversation } | { kind: 'all' } | null
  >(null);
  const [actionError, setActionError] = useState('');
  const [slow, setSlow] = useState(false);
  const [mode, setMode] = useState<TeachingMode>('learn');
  const [showPrefs, setShowPrefs] = useState(false);
  const keyboardOpen = useMobileKeyboard();
  const [showPrivacy, setShowPrivacy] = useState(() => {
  try { return localStorage.getItem('privacyNoticeSeen') !== '1'; } catch { return true; }
});
const dismissPrivacy = () => {
  try { localStorage.setItem('privacyNoticeSeen', '1'); } catch { /* storage blocked: it will just show again */ }
  setShowPrivacy(false);
};
  const activeRequest = useRef(0);
  const selectedRef = useRef<number | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const [maxChars, setMaxChars] = useState(4000);
  const [usage, setUsage] = useState<{
    remaining: number;
    limit: number;
    resets_at?: string;
  } | null>(null);

  const updateSelection = (id: number | null) => {
    activeRequest.current++;
    selectedRef.current = id;
    setSelectedId(id);
  };

  const loadConversations = async () => {
    setLoadingList(true); setListError('');
    try { setConversations(await api<Conversation[]>('/ai/conversations')); }
    catch (error) { setListError(error.message || 'Could not load conversation history.'); }
    finally { setLoadingList(false); }
  };

  const loadUsage = async () => {
    try {
      const current = await api('/ai/usage');
      setUsage({ remaining: current.remaining, limit: current.limit, resets_at: current.resets_at });
      setMaxChars(current.max_question_chars ?? 4000);
      setUsageError('');
    } catch (error) {
      setUsageError(error.message || 'Usage unavailable');
    }
  };

  useEffect(() => { void loadConversations(); void loadUsage(); }, []);
  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTo({ top: scrollRef.current.scrollHeight, behavior: sending ? 'auto' : 'smooth' });
  }, [messages, sending]);
  // When the keyboard makes the chat shorter, the newest message stays in view.
  useEffect(() => {
    const box = scrollRef.current;
    if (!box || typeof ResizeObserver === 'undefined') return;
    let height = box.clientHeight;
    const observer = new ResizeObserver(() => {
      const wasAtEnd = box.scrollHeight - box.scrollTop - height < 40;
      if (box.clientHeight < height && wasAtEnd && box.querySelector('.assistant-message')) box.scrollTop = box.scrollHeight;
      height = box.clientHeight;
    });
    observer.observe(box);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    setSlow(false);
    if (!sending) return;
    const timer = setTimeout(() => setSlow(true), 10_000); // the backend may be retrying a busy provider
    return () => clearTimeout(timer);
  }, [sending]);
  useEffect(() => {
    if (!input && composerRef.current) composerRef.current.style.height = 'auto';
  }, [input]);
  useEffect(() => {
    if (!loadingChat && !sending && selectedId === null) composerRef.current?.focus();
  }, [selectedId, loadingChat, sending]);

  const startNewChat = () => {
    updateSelection(null);
    setMessages([]);
    setInput('');
    setChatError('');
    setActionError('');
    setMobileOpen(false);
  };

  const selectConversation = async (id: number) => {
    const requestId = activeRequest.current + 1;
    activeRequest.current = requestId;
    selectedRef.current = id;
    setSelectedId(id);
    setMessages([]);
    setInput('');
    setChatError('');
    setActionError('');
    setLoadingChat(true);
    try {
      const conversation = await api(`/ai/conversations/${id}`);
      if (activeRequest.current !== requestId) return;
      setMessages(conversation.messages);
      if (conversation.teaching_mode) setMode(conversation.teaching_mode); // the mode this chat was last used in
    } catch (error) {
      if (activeRequest.current === requestId) setChatError(error.message || 'Could not load this conversation.');
    } finally {
      if (activeRequest.current === requestId) setLoadingChat(false);
    }
  };

  const syncAfterStop = async (conversationId: number | null, requestId: number) => {
    try {
      const list = await api<Conversation[]>('/ai/conversations');
      setConversations(list);
      if (conversationId === null && activeRequest.current === requestId && selectedRef.current === null && list[0]) {
        selectedRef.current = list[0].id;
        setSelectedId(list[0].id);
      }
    } catch { /* the next reload will retry */ }
  };

  const send = async () => {
    const question = input.trim();
    if (!question || sending || loadingChat || usage?.remaining === 0) return;
    const traceId = globalThis.crypto?.randomUUID?.() || `ai-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const submittedAt = performance.now();
    const submittedWallTime = new Date().toISOString();
    const perfEnabled = import.meta.env.DEV || (() => {
      try { return localStorage.getItem('studypath_ai_perf') === '1'; } catch { return false; }
    })();
    let responseHeadersMs: number | undefined;
    let visibleTokenMs: number | undefined;
    let perfLogged = false;
    const logPerf = (outcome: string) => {
      if (!perfEnabled || perfLogged) return;
      perfLogged = true;
      console.info('[ai-perf-client]', JSON.stringify({
        request_id: traceId,
        submitted_at: submittedWallTime,
        response_headers_ms: responseHeadersMs,
        visible_ttft_ms: visibleTokenMs,
        total_ms: Math.round(performance.now() - submittedAt),
        outcome,
      }));
    };
    const requestId = activeRequest.current;
    const conversationId = selectedRef.current;
    const still = () => activeRequest.current === requestId && selectedRef.current === conversationId;
    const controller = new AbortController();
    abortRef.current = controller;
    let started = false;
    setSending(true); setInput(''); setChatError('');
    if (still()) setMessages(current => [...current, { role: 'user', content: question }]);
    try {
      const result = await streamAi(
        { question, mode, ...(conversationId === null ? {} : { conversation_id: conversationId }) },
        text => {
          if (visibleTokenMs === undefined) visibleTokenMs = performance.now() - submittedAt;
          if (!still()) return;
          const first = !started;
          started = true;
          setMessages(current => first
            ? [...current, { role: 'assistant', content: text }]
            : [...current.slice(0, -1), { ...current[current.length - 1], content: current[current.length - 1].content + text }]);
        },
        controller.signal,
        false,
        traceId,
        (_status, durationMs) => { responseHeadersMs = durationMs; },
      );
      logPerf('complete');
      const visible = still();
      setConversations(current => {
        const existing = current.filter(c => c.id !== result.conversation_id);
        return [{
          id: result.conversation_id,
          title: result.title || current.find(c => c.id === result.conversation_id)?.title || question.slice(0, 80),
          created_at: current.find(c => c.id === result.conversation_id)?.created_at || new Date().toISOString(),
          updated_at: new Date().toISOString(),
        }, ...existing];
      });
      if (visible) {
        if (conversationId === null) {
          selectedRef.current = result.conversation_id;
          setSelectedId(result.conversation_id);
        }
        setMessages(current => started
          ? [...current.slice(0, -1), { role: 'assistant', content: result.answer }]
          : [...current, { role: 'assistant', content: result.answer }]);
      }
      setUsage({ remaining: result.remaining, limit: result.limit, resets_at: result.resets_at });
      setUsageError('');
    } catch (error) {
      logPerf(controller.signal.aborted ? 'cancelled' : 'error');
      if (controller.signal.aborted) {
        if (still()) {
          if (started) setMessages(current => [...current.slice(0, -1), { ...current[current.length - 1], content: current[current.length - 1].content + STOPPED }]);
          else { setMessages(current => current.slice(0, -1)); setInput(current => current || question); }
        }
        setTimeout(() => { void syncAfterStop(conversationId, requestId); void loadUsage(); }, 1000);
      } else {
        if (still()) {
          setChatError(error instanceof TypeError ? 'Could not reach StudyPath. Check your connection and try again.' : error.message || 'Your message could not be sent. Please try again.');
          setMessages(current => current.slice(0, current.length - (started ? 2 : 1)));
          setInput(current => current || question);
        }
        void loadUsage();
      }
    } finally {
      abortRef.current = null;
      setSending(false);
      void loadConversations();
    }
  };

  const renameConversation = async (title: string) => {
    if (!renameTarget) return;
    const renamed = await api<Conversation>(`/ai/conversations/${renameTarget.id}`, { method: 'PATCH', body: { title } });
    setConversations(current => current.map(conversation => conversation.id === renamed.id ? renamed : conversation));
    setRenameTarget(null);
  };

  const deleteConversation = async (conversation: Conversation) => {
    setActionError('');
    try {
      await api(`/ai/conversations/${conversation.id}`, { method: 'DELETE' });
      setConversations(current => current.filter(item => item.id !== conversation.id));
      if (selectedRef.current === conversation.id) startNewChat();
    } catch (error) { setActionError(error.message || 'Could not delete this conversation.'); }
  };

  const clearHistory = async () => {
    setActionError('');
    try {
      // CHANGED LINE (was: await api('/ai/conversation', { method: 'DELETE' });)
      await api('/ai/conversations', { method: 'DELETE', body: { confirm: true } });
      setConversations([]);
      startNewChat();
    } catch (error) { setActionError(error.message || 'Could not clear conversation history.'); }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      void send();
    }
  };

  const selectedConversation = conversations.find(conversation => conversation.id === selectedId);

  return <div className={`assistant-layout${collapsed ? ' sidebar-collapsed' : ''}`}>
    <HistorySidebar
      me={me}
      conversations={conversations}
      selectedId={selectedId}
      collapsed={collapsed && !mobileOpen}
      mobileOpen={mobileOpen}
      loading={loadingList}
      error={listError}
      onReload={() => { void loadConversations(); }}
      onNewChat={startNewChat}
      onSelect={id => { void selectConversation(id); }}
      onRename={conversation => { setRenameTarget(conversation); setActionError(''); }}
      onDelete={conversation => setConfirmTarget({ kind: 'one', conversation })}
      onClearHistory={() => setConfirmTarget({ kind: 'all' })}
      onToggle={() => setCollapsed(value => !value)}
      onCloseMobile={() => setMobileOpen(false)}
    />

    <main className="assistant-main">
      <header className="assistant-mobile-header">
        <button className="assistant-icon-button" aria-label="Open chat history" onClick={() => setMobileOpen(true)}><Icon name="menu" /></button>
        <strong>{selectedConversation?.title || 'Study Assistant'}</strong>
        <button className="assistant-icon-button" aria-label="Start a new chat" onClick={startNewChat}><Icon name="plus" /></button>
      </header>

      <div className="assistant-topbar">
        <span className="assistant-topbar-title">{selectedConversation?.title || 'Study Assistant'}</span>
        <span className="assistant-quota">{usage
          ? (usage.remaining === 0 && usage.resets_at
              ? `Limit reached. Resets at ${new Date(usage.resets_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
              : '')
          : usageError || 'AI study partner'}</span>
      </div>

      <div className="assistant-messages" ref={scrollRef}>
        {loadingChat && <div className="assistant-state">Loading conversation<Dots /></div>}
        {!loadingChat && chatError && <div className="assistant-state assistant-state-error" role="alert">{chatError}</div>}
        {!loadingChat && !messages.length && !chatError && <div className="assistant-welcome">
                    <span className="assistant-welcome-mark"><Icon name="assistant" size={26} /></span>
          <Greeting me={me} />
          <p>Ask a question, explore an idea, or make a plan for your next study session.</p>
          <div className="assistant-suggestions">
            {SUGGESTIONS.map(prompt => <button key={prompt} onClick={() => { setInput(prompt); composerRef.current?.focus(); }}>{prompt}<span>↗</span></button>)}
          </div>
        </div>}
        {!loadingChat && messages.map((message, index) => <article key={message.id ?? `${selectedId ?? 'new'}-${index}`} className={`assistant-message ${message.role === 'user' ? 'from-user' : 'from-assistant'}`}>
          {message.role === 'assistant' && <span className="assistant-message-mark"><Icon name="assistant" size={16} /></span>}
          <div className="assistant-message-content"><MessageBody message={message} /></div>
        </article>)}
        {sending && messages[messages.length - 1]?.role !== 'assistant' && <article className="assistant-message from-assistant">
          <span className="assistant-message-mark"><Icon name="assistant" size={16} /></span>
          <div className="assistant-message-content">{slow ? <>Still working<Dots /> the response is taking longer than usual.</> : <>Thinking<Dots /></>}</div>
        </article>}
        {actionError && <div className="assistant-toast-error" role="alert">{actionError}<button onClick={() => setActionError('')} aria-label="Dismiss error"><Icon name="close" size={15} /></button></div>}
      </div>

      <footer className="assistant-composer-area">
        {chatError && !loadingChat && <p className="assistant-send-error" role="alert">{chatError}</p>}
        {showPrivacy && <div className="assistant-privacy-note" role="note">
  <span>Don’t share personal information. Chats are processed by Google’s free API and may be reviewed.</span>
  <button type="button" onClick={dismissPrivacy}>Got it</button>
</div>}
        {usage && usage.remaining > 0 && usage.remaining <= 3 && <p className="assistant-usage-warning" role="status">{usage.remaining} {usage.remaining === 1 ? 'text' : 'texts'} left</p>}
        <div className="assistant-mode-bar">
          <ModePicker mode={mode} disabled={sending} onMode={setMode} />
          <button type="button" className="assistant-mode-prefs" onClick={() => setShowPrefs(true)}>Preferences</button>
        </div>
        <div className="assistant-composer">
          <textarea
            ref={composerRef}
            value={input}
            onKeyDown={onKeyDown}
            placeholder="Message Study Assistant"
            aria-label="Message Study Assistant"
            maxLength={maxChars}
            rows={1}
            disabled={loadingChat}
            onChange={event => {
              setInput(event.target.value);
              event.target.style.height = 'auto';
              event.target.style.height = `${Math.min(event.target.scrollHeight, 180)}px`;
            }}
          />
          {sending
            ? <button className="assistant-send-button" onClick={() => abortRef.current?.abort()} aria-label="Stop generating" title="Stop"><Icon name="close" size={17} /></button>
            : <button className="assistant-send-button" onClick={() => { void send(); }} disabled={!input.trim() || loadingChat || usage?.remaining === 0} aria-label="Send message" title="Send message"><Icon name="send" size={17} /></button>}
        </div>
        {!keyboardOpen && <p className="assistant-disclaimer">StudyPath AI can make mistakes.<span> Don’t share personal information: chats are processed by Google and may be reviewed.</span></p>}
      </footer>
    </main>

    {showPrefs && <PreferencesDialog onClose={() => setShowPrefs(false)} />}
    {renameTarget && <RenameDialog conversation={renameTarget} onCancel={() => setRenameTarget(null)} onSave={renameConversation} />}
    {confirmTarget && <ConfirmDialog
      title={confirmTarget.kind === 'one' ? 'Delete conversation?' : 'Clear all history?'}
      message={confirmTarget.kind === 'one'
        ? `“${confirmTarget.conversation.title}” and all its messages will be permanently deleted.`
        : 'All of your Study Assistant conversations will be permanently deleted.'}
      confirmLabel={confirmTarget.kind === 'one' ? 'Delete' : 'Clear all'}
      onCancel={() => setConfirmTarget(null)}
      onConfirm={async () => {
        if (confirmTarget.kind === 'one') await deleteConversation(confirmTarget.conversation);
        else await clearHistory();
        setConfirmTarget(null);
      }}
    />}
  </div>;
}