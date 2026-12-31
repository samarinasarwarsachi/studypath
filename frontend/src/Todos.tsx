// PATH: StudyPath/frontend/src/Todos.tsx
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Dots } from './Dots';
import { api, useLoad } from './api';
import { ActionMenu, Dropdown, type DropdownOption } from './Dropdown';
import { Err, L, LoadError, Modal, Okay, msgOf } from './shared';
import './todos.css';

type Priority = 'low' | 'medium' | 'high';
type SidebarView = 'today' | 'upcoming' | 'overdue' | 'personal' | 'all' | 'completed';
type TaskSort = 'due' | 'priority' | 'recent';
type ScheduleMode = 'personal' | 'scheduled' | 'daily';

type TodoCategory = {
  id: number;
  name: string;
  color: string;
  total_tasks?: number;
  done_tasks?: number;
};

type TodoTask = {
  id: number;
  text: string;
  title?: string;
  description: string;
  done: boolean;
  day: string;
  daily_reset: boolean;
  category_id: number | null;
  category_name: string | null;
  category_color: string | null;
  priority: Priority;
  due_date: string | null;
  due_time: string | null;
  due_at: string | null;
  reminder_enabled: boolean;
  reminder_offset_minutes: number | null;
  remind_email: boolean;
  remind_at: string | null;
  reminder_sent_at: string | null;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
  user_today?: string;
};

const CAT_COLORS = [
  '#2f86a3',
  '#2b8f59',
  '#7a5aa6',
  '#c26a3d',
  '#d97706',
  '#b55078',
  '#4a67cf',
  '#dc2626',
];

const SORT_OPTIONS: DropdownOption[] = [
  { value: 'due', label: 'Due soonest' },
  { value: 'priority', label: 'Priority (High–Low)' },
  { value: 'recent', label: 'Recently added' },
];

const PRIORITY_OPTIONS: DropdownOption[] = [
  { value: 'all', label: 'All priorities' },
  { value: 'high', label: 'High priority' },
  { value: 'medium', label: 'Medium priority' },
  { value: 'low', label: 'Low priority' },
];

const REMINDER_PRESETS = [
  { minutes: 10, label: '10 min before' },
  { minutes: 30, label: '30 min before' },
  { minutes: 60, label: '1 hour before' },
  { minutes: 1440, label: '1 day before' },
];

const PRIORITY_WEIGHT: Record<Priority, number> = { high: 3, medium: 2, low: 1 };

function localTodayIso() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function formatHeaderToday(iso: string) {
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  return dt.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
}

function formatDateLabel(iso: string | null, todayIso: string) {
  if (!iso) return '';
  if (iso === todayIso) return 'Today';
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  const [ty, tm, td] = todayIso.split('-').map(Number);
  const tomorrow = new Date(ty, tm - 1, td + 1);
  const yesterday = new Date(ty, tm - 1, td - 1);
  if (dt.getFullYear() === tomorrow.getFullYear() && dt.getMonth() === tomorrow.getMonth() && dt.getDate() === tomorrow.getDate()) {
    return 'Tomorrow';
  }
  if (dt.getFullYear() === yesterday.getFullYear() && dt.getMonth() === yesterday.getMonth() && dt.getDate() === yesterday.getDate()) {
    return 'Yesterday';
  }
  return dt.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

function formatTime12(hhmm: string | null) {
  if (!hhmm) return '';
  const [hStr, mStr] = hhmm.split(':');
  const h = Number(hStr);
  const m = Number(mStr);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return hhmm;
  const suffix = h >= 12 ? 'PM' : 'AM';
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${String(m).padStart(2, '0')} ${suffix}`;
}

function formatOffsetLabel(minutes: number | null) {
  if (!minutes) return '30 min before';
  if (minutes % 1440 === 0) {
    const d = minutes / 1440;
    return `${d} day${d === 1 ? '' : 's'} before`;
  }
  if (minutes % 60 === 0) {
    const h = minutes / 60;
    return `${h} hour${h === 1 ? '' : 's'} before`;
  }
  return `${minutes}m before`;
}

function formatDateTimeStamp(iso: string | null) {
  if (!iso) return '—';
  const d = new Date(iso);
  return isNaN(d.getTime())
    ? '—'
    : d.toLocaleString(undefined, {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
      });
}

function isTaskOverdue(t: TodoTask, todayIso: string): boolean {
  if (t.done || !t.due_date) return false;
  if (t.due_at) return new Date(t.due_at).getTime() < Date.now();
  return t.due_date < todayIso;
}

function isTaskForToday(t: TodoTask, todayIso: string): boolean {
  return t.due_date === todayIso || (t.daily_reset && !t.due_date);
}

/* ---------- Add / Edit Task Modal ---------- */
function TaskFormModal({
  task,
  initialTitle = '',
  initialCategoryId = null,
  initialMode = 'personal',
  categories,
  userEmail,
  todayIso,
  onClose,
  onSaved,
  onCategoryAdded,
}: {
  task?: TodoTask | null;
  initialTitle?: string;
  initialCategoryId?: number | null;
  initialMode?: ScheduleMode;
  categories: TodoCategory[];
  userEmail?: string;
  todayIso: string;
  onClose: () => void;
  onSaved: (msg: string, created?: TodoTask) => void;
  onCategoryAdded: () => void;
}) {
  const editing = !!task;
  const startMode: ScheduleMode = task
    ? task.due_date
      ? 'scheduled'
      : task.daily_reset
        ? 'daily'
        : 'personal'
    : initialMode;

  const [title, setTitle] = useState(task?.text ?? initialTitle);
  const [description, setDescription] = useState(task?.description ?? '');
  const [categoryId, setCategoryId] = useState<string>(
    task?.category_id
      ? String(task.category_id)
      : initialCategoryId
        ? String(initialCategoryId)
        : '',
  );
  const [priority, setPriority] = useState<Priority>(task?.priority ?? 'medium');
  const [mode, setMode] = useState<ScheduleMode>(startMode);
  const [dueDate, setDueDate] = useState(task?.due_date ?? todayIso);
  const [dueTime, setDueTime] = useState(task?.due_time ?? '');

  // Reminder settings
  const [remEnabled, setRemEnabled] = useState(Boolean(task?.reminder_enabled));
  const initialOffset = task?.reminder_offset_minutes ?? 30;
  const isPreset = REMINDER_PRESETS.some(p => p.minutes === initialOffset);
  const [customOffsetOpen, setCustomOffsetOpen] = useState(!isPreset);
  const [offsetVal, setOffsetVal] = useState<number>(() => {
    if (initialOffset % 1440 === 0 && !isPreset) return initialOffset / 1440;
    if (initialOffset % 60 === 0 && !isPreset) return initialOffset / 60;
    return initialOffset;
  });
  const [offsetUnit, setOffsetUnit] = useState<'min' | 'hr' | 'day'>(() => {
    if (initialOffset % 1440 === 0 && !isPreset) return 'day';
    if (initialOffset % 60 === 0 && !isPreset) return 'hr';
    return 'min';
  });
  const [remindEmail, setRemindEmail] = useState(Boolean(task?.remind_email));

  // Inline quick category creation
  const [newCatOpen, setNewCatOpen] = useState(false);
  const [newCatName, setNewCatName] = useState('');
  const [newCatBusy, setNewCatBusy] = useState(false);

  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  const computedOffsetMinutes = useMemo(() => {
    const raw = Number(offsetVal);
    if (!Number.isFinite(raw) || raw < 1) return 30;
    const mult = offsetUnit === 'day' ? 1440 : offsetUnit === 'hr' ? 60 : 1;
    return Math.min(10080, Math.round(raw * mult));
  }, [offsetVal, offsetUnit]);

  const catOptions: DropdownOption[] = useMemo(
    () => [
      { value: '', label: 'No category' },
      ...categories.map(c => ({ value: String(c.id), label: c.name })),
    ],
    [categories],
  );

  const createInlineCategory = async () => {
    const clean = newCatName.trim();
    if (!clean || newCatBusy) return;
    setNewCatBusy(true);
    setErr('');
    try {
      const created = await api<TodoCategory>('/todos/categories', {
        method: 'POST',
        body: { name: clean, color: CAT_COLORS[categories.length % CAT_COLORS.length] },
      });
      setCategoryId(String(created.id));
      setNewCatName('');
      setNewCatOpen(false);
      onCategoryAdded();
    } catch (e) {
      setErr(msgOf(e));
    } finally {
      setNewCatBusy(false);
    }
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanTitle = title.trim();
    if (!cleanTitle) return setErr('Please enter a task title.');
    if (mode === 'scheduled' && !dueDate) return setErr('Please pick a date for a scheduled task.');

    setBusy(true);
    setErr('');
    try {
      const payload = {
        text: cleanTitle,
        description: description.trim() || null,
        category_id: categoryId ? Number(categoryId) : null,
        priority,
        daily_reset: mode === 'daily',
        due_date: mode === 'scheduled' ? dueDate : null,
        due_time: mode === 'scheduled' && dueTime ? dueTime : null,
        reminder_enabled: mode === 'scheduled' && remEnabled,
        reminder_offset_minutes: mode === 'scheduled' && remEnabled ? computedOffsetMinutes : null,
        remind_email: mode === 'scheduled' && remEnabled ? remindEmail : false,
      };
      if (editing && task) {
        const updated = await api<TodoTask>('/todos/' + task.id, { method: 'PUT', body: payload });
        onSaved('Task updated.', updated);
      } else {
        const created = await api<TodoTask>('/todos', { method: 'POST', body: payload });
        onSaved('Task added.', created);
      }
      onClose();
    } catch (error) {
      setErr(msgOf(error));
      setBusy(false);
    }
  };

  return (
    <Modal onClose={onClose} label={editing ? 'Edit task' : 'Add task'}>
      <h3>{editing ? 'Edit Task' : 'Task Details & Schedule'}</h3>
      <form onSubmit={e => { void submit(e); }}>
        <div className="td-field">
          <label htmlFor="td-title">Task</label>
          <input
            id="td-title"
            autoFocus
            maxLength={300}
            placeholder="e.g. Probability problem set 4"
            value={title}
            onChange={e => setTitle(e.target.value)}
          />
        </div>

        <div className="td-field">
          <label htmlFor="td-desc">Notes (optional)</label>
          <textarea
            id="td-desc"
            rows={2}
            maxLength={2000}
            placeholder="Questions 1–12, page 88…"
            value={description}
            onChange={e => setDescription(e.target.value)}
          />
        </div>

        <div className="td-grid2">
          <div>
            <span className="td-lbl">Category</span>
            <div className="td-cat-inline">
              <Dropdown
                label="Category"
                value={categoryId}
                options={catOptions}
                onChange={setCategoryId}
              />
              <button
                type="button"
                className="pill alt sm"
                onClick={() => setNewCatOpen(v => !v)}
                title="Create new category"
              >
                {newCatOpen ? '×' : '+'}
              </button>
            </div>
          </div>

          <div>
            <span className="td-lbl">Priority</span>
            <Dropdown
              label="Priority"
              value={priority}
              options={[
                { value: 'low', label: 'Low' },
                { value: 'medium', label: 'Medium' },
                { value: 'high', label: 'High' },
              ]}
              onChange={v => setPriority(v as Priority)}
            />
          </div>
        </div>

        {newCatOpen && (
          <div className="td-field">
            <div className="td-cat-inline">
              <input
                placeholder="New category name (e.g. CSE 3109)…"
                maxLength={40}
                value={newCatName}
                onChange={e => setNewCatName(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void createInlineCategory();
                  }
                }}
              />
              <button
                type="button"
                className="pill sm"
                disabled={newCatBusy || !newCatName.trim()}
                onClick={() => { void createInlineCategory(); }}
              >
                Add
              </button>
            </div>
          </div>
        )}

        <div className="td-field">
          <span className="td-lbl">When?</span>
          <div className="td-mode-row">
            <button
              type="button"
              className={`td-mode-btn${mode === 'personal' ? ' on' : ''}`}
              onClick={() => setMode('personal')}
            >
              Personal
              <small>No deadline</small>
            </button>
            <button
              type="button"
              className={`td-mode-btn${mode === 'scheduled' ? ' on' : ''}`}
              onClick={() => {
                setMode('scheduled');
                if (!dueDate) setDueDate(todayIso);
              }}
            >
              Scheduled
              <small>Date &amp; time</small>
            </button>
            <button
              type="button"
              className={`td-mode-btn${mode === 'daily' ? ' on' : ''}`}
              onClick={() => setMode('daily')}
            >
              Today only
              <small>Clears at 12 AM</small>
            </button>
          </div>
        </div>

        {mode === 'scheduled' && (
          <>
            <div className="td-grid2">
              <div className="td-field" style={{ marginTop: 0 }}>
                <label htmlFor="td-date">Date</label>
                <input
                  id="td-date"
                  type="date"
                  value={dueDate}
                  onChange={e => setDueDate(e.target.value)}
                />
              </div>
              <div className="td-field" style={{ marginTop: 0 }}>
                <label htmlFor="td-time">Time (optional)</label>
                <input
                  id="td-time"
                  type="time"
                  value={dueTime}
                  onChange={e => setDueTime(e.target.value)}
                />
              </div>
            </div>

            <div className="td-rem-box">
              <label className="td-switch">
                <input
                  type="checkbox"
                  checked={remEnabled}
                  onChange={e => setRemEnabled(e.target.checked)}
                />
                <span>Remind me before this task</span>
              </label>

              {remEnabled && (
                <>
                  {!dueTime && (
                    <small style={{ color: 'var(--ink2)' }}>
                      No exact time chosen — defaults to 9:00 AM on that date.
                    </small>
                  )}

                  <div>
                    <span className="td-lbl">How long before?</span>
                    <div className="td-presets">
                      {REMINDER_PRESETS.map(p => (
                        <button
                          key={p.minutes}
                          type="button"
                          className={`td-preset${!customOffsetOpen && offsetVal === p.minutes && offsetUnit === 'min' ? ' on' : ''}`}
                          onClick={() => {
                            setCustomOffsetOpen(false);
                            setOffsetUnit('min');
                            setOffsetVal(p.minutes);
                          }}
                        >
                          {p.label}
                        </button>
                      ))}
                      <button
                        type="button"
                        className={`td-preset${customOffsetOpen ? ' on' : ''}`}
                        onClick={() => setCustomOffsetOpen(true)}
                      >
                        Custom
                      </button>
                    </div>
                  </div>

                  {customOffsetOpen && (
                    <div className="td-custom-off">
                      <input
                        type="number"
                        min={1}
                        max={offsetUnit === 'day' ? 7 : offsetUnit === 'hr' ? 168 : 10080}
                        aria-label="Custom reminder lead time"
                        value={offsetVal}
                        onChange={e => setOffsetVal(Math.max(1, Number(e.target.value) || 1))}
                      />
                      <select
                        aria-label="Reminder unit"
                        value={offsetUnit}
                        onChange={e => setOffsetUnit(e.target.value as 'min' | 'hr' | 'day')}
                      >
                        <option value="min">Minutes before</option>
                        <option value="hr">Hours before</option>
                        <option value="day">Days before</option>
                      </select>
                    </div>
                  )}

                  <div className="td-channel-box">
                    <span className="td-lbl" style={{ marginBottom: 2 }}>
                      Do you want this notification in your email too?
                    </span>
                    <label className="td-channel-opt">
                      <input
                        type="radio"
                        name="remindChannel"
                        checked={!remindEmail}
                        onChange={() => setRemindEmail(false)}
                      />
                      <span>
                        <b>Notifications only</b>
                        <small>Shows in your StudyPath notification bell</small>
                      </span>
                    </label>
                    <label className="td-channel-opt">
                      <input
                        type="radio"
                        name="remindChannel"
                        checked={remindEmail}
                        onChange={() => setRemindEmail(true)}
                      />
                      <span>
                        <b>Notifications + Email me</b>
                        <small>
                          Sends to Notifications and emails
                          {userEmail ? ` ${userEmail}` : ' you'}
                        </small>
                      </span>
                    </label>
                  </div>
                </>
              )}
            </div>
          </>
        )}

        <Err e={err} />
        <div className="td-modal-acts">
          <button type="button" className="pill alt" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="submit" className="pill" disabled={busy}>
            {busy ? <span>Saving<Dots /></span> : editing ? 'Save Changes' : 'Add Task'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

/* ---------- Task Details Modal ---------- */
function TaskDetailsModal({
  task,
  todayIso,
  onClose,
  onToggle,
  onEdit,
  onDelete,
}: {
  task: TodoTask;
  todayIso: string;
  onClose: () => void;
  onToggle: () => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const overdue = isTaskOverdue(task, todayIso);
  return (
    <Modal onClose={onClose} label={`Details for ${task.text}`}>
      <div className="td-detail-head">
        <div>
          <h3>{task.text}</h3>
          <div className="td-meta" style={{ marginTop: 8 }}>
            <span className={`td-chip${task.priority === 'high' ? ' td-chip--high' : task.priority === 'low' ? ' td-chip--low' : ''}`}>
              {task.priority.charAt(0).toUpperCase() + task.priority.slice(1)} priority
            </span>
            {task.category_name && (
              <span className="td-chip">
                <i className="td-chip__dot" style={{ background: task.category_color || '#2f86a3' }} />
                {task.category_name}
              </span>
            )}
            <span className={`td-chip${overdue ? ' td-chip--overdue' : ''}`}>
              {task.done ? 'Completed' : overdue ? 'Overdue' : 'Pending'}
            </span>
          </div>
        </div>
      </div>

      {task.description && <div className="td-detail-desc">{task.description}</div>}

      <div className="td-detail-rows">
        <div className="td-detail-cell">
          <small>Schedule</small>
          <b>
            {task.due_date
              ? `${formatDateLabel(task.due_date, todayIso)}${task.due_time ? ` · ${formatTime12(task.due_time)}` : ' (Any time)'}`
              : task.daily_reset
                ? 'Today only (Clears at 12 AM)'
                : 'Personal (No deadline)'}
          </b>
        </div>

        <div className="td-detail-cell">
          <small>Reminder</small>
          <b>
            {!task.reminder_enabled
              ? 'Off'
              : `${formatOffsetLabel(task.reminder_offset_minutes)} · ${
                  task.remind_email ? 'Notifications + Email' : 'Notifications only'
                }`}
          </b>
        </div>

        <div className="td-detail-cell">
          <small>Created</small>
          <b>{formatDateTimeStamp(task.created_at)}</b>
        </div>

        <div className="td-detail-cell">
          <small>{task.done ? 'Completed' : 'Reminder Status'}</small>
          <b>
            {task.done
              ? formatDateTimeStamp(task.completed_at)
              : !task.reminder_enabled
                ? '—'
                : task.reminder_sent_at
                  ? `Sent ${formatDateTimeStamp(task.reminder_sent_at)}`
                  : `Scheduled for ${formatDateTimeStamp(task.remind_at)}`}
          </b>
        </div>
      </div>

      <div className="td-modal-acts">
        <button type="button" className="pill alt" onClick={onEdit}>
          Edit
        </button>
        <button type="button" className="pill danger" onClick={onDelete}>
          Delete
        </button>
        <button type="button" className="pill" onClick={onToggle}>
          {task.done ? 'Mark Pending' : 'Mark Complete'}
        </button>
      </div>
    </Modal>
  );
}

/* ---------- Task Categories Modal ---------- */
function CategoriesModal({
  categories,
  onClose,
  onChanged,
}: {
  categories: TodoCategory[];
  onClose: () => void;
  onChanged: () => void;
}) {
  const [name, setName] = useState('');
  const [color, setColor] = useState(CAT_COLORS[0]);
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editName, setEditName] = useState('');
  const [editColor, setEditColor] = useState(CAT_COLORS[0]);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  const createCat = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = name.trim();
    if (!clean || busy) return;
    setBusy(true);
    setErr('');
    try {
      await api('/todos/categories', { method: 'POST', body: { name: clean, color } });
      setName('');
      setColor(CAT_COLORS[(categories.length + 1) % CAT_COLORS.length]);
      onChanged();
    } catch (error) {
      setErr(msgOf(error));
    } finally {
      setBusy(false);
    }
  };

  const saveEdit = async (id: number) => {
    const clean = editName.trim();
    if (!clean || busy) return;
    setBusy(true);
    setErr('');
    try {
      await api('/todos/categories/' + id, {
        method: 'PATCH',
        body: { name: clean, color: editColor },
      });
      setEditingId(null);
      onChanged();
    } catch (error) {
      setErr(msgOf(error));
    } finally {
      setBusy(false);
    }
  };

  const removeCat = async (c: TodoCategory) => {
    if (!window.confirm(`Delete category "${c.name}"? Tasks in it will stay uncategorized.`)) return;
    setBusy(true);
    setErr('');
    try {
      await api('/todos/categories/' + c.id, { method: 'DELETE' });
      onChanged();
    } catch (error) {
      setErr(msgOf(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal onClose={onClose} label="Manage task categories">
      <h3>Manage Categories</h3>
      <form onSubmit={e => { void createCat(e); }}>
        <div className="td-field">
          <label htmlFor="td-cat-new">New Category</label>
          <div className="td-cat-inline">
            <input
              id="td-cat-new"
              maxLength={40}
              placeholder="e.g. CSE 3109, Assignments, Personal…"
              value={name}
              onChange={e => setName(e.target.value)}
            />
            <button type="submit" className="pill sm" disabled={busy || !name.trim()}>
              Add
            </button>
          </div>
        </div>
        <div className="td-field">
          <span className="td-lbl">Accent Colour</span>
          <div className="td-cat-swatches">
            {CAT_COLORS.map(hex => (
              <button
                key={hex}
                type="button"
                className={`td-swatch${color === hex ? ' on' : ''}`}
                style={{ background: hex }}
                aria-label={`Color ${hex}`}
                onClick={() => setColor(hex)}
              />
            ))}
          </div>
        </div>
      </form>

      <Err e={err} />

      <div className="td-cat-list">
        {categories.length === 0 ? (
          <p className="c" style={{ color: 'var(--ink2)', fontSize: 13 }}>
            No categories yet. Add one above to organize your tasks!
          </p>
        ) : (
          categories.map(c => (
            <div key={c.id} className="td-cat-row">
              {editingId === c.id ? (
                <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div className="td-cat-inline">
                    <input
                      autoFocus
                      maxLength={40}
                      value={editName}
                      onChange={e => setEditName(e.target.value)}
                    />
                    <button type="button" className="pill sm" disabled={busy} onClick={() => { void saveEdit(c.id); }}>
                      Save
                    </button>
                    <button type="button" className="pill alt sm" onClick={() => setEditingId(null)}>
                      Cancel
                    </button>
                  </div>
                  <div className="td-cat-swatches">
                    {CAT_COLORS.map(hex => (
                      <button
                        key={hex}
                        type="button"
                        className={`td-swatch${editColor === hex ? ' on' : ''}`}
                        style={{ background: hex }}
                        onClick={() => setEditColor(hex)}
                      />
                    ))}
                  </div>
                </div>
              ) : (
                <>
                  <span className="td-chip__dot" style={{ background: c.color }} />
                  <b style={{ flex: 1, fontSize: 14 }}>{c.name}</b>
                  <small style={{ color: 'var(--ink2)' }}>
                    {c.done_tasks ?? 0}/{c.total_tasks ?? 0}
                  </small>
                  <button
                    type="button"
                    className="x"
                    title="Edit category"
                    onClick={() => {
                      setEditingId(c.id);
                      setEditName(c.name);
                      setEditColor(c.color);
                    }}
                  >
                    ✎
                  </button>
                  <button
                    type="button"
                    className="x"
                    title="Delete category"
                    onClick={() => { void removeCat(c); }}
                  >
                    ✕
                  </button>
                </>
              )}
            </div>
          ))
        )}
      </div>

      <div className="td-modal-acts">
        <button type="button" className="pill alt" onClick={onClose}>
          Done
        </button>
      </div>
    </Modal>
  );
}

/* ---------- Single Pill Task Row ---------- */
function TaskRow({
  task,
  todayIso,
  onToggle,
  onOpen,
  onEdit,
  onDelete,
}: {
  task: TodoTask;
  todayIso: string;
  onToggle: () => void;
  onOpen: () => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const overdue = isTaskOverdue(task, todayIso);
  const dueBadge = task.due_date
    ? `${formatDateLabel(task.due_date, todayIso)}${task.due_time ? ` · ${formatTime12(task.due_time)}` : ''}`
    : null;

  return (
    <div className={`td-row${task.done ? ' is-done' : ''}`} onClick={onOpen}>
      <button
        type="button"
        className={`td-check${task.done ? ' is-checked' : ''}`}
        aria-label={task.done ? `Mark "${task.text}" pending` : `Mark "${task.text}" complete`}
        aria-pressed={task.done}
        onClick={e => {
          e.stopPropagation();
          onToggle();
        }}
      >
        {task.done ? '✓' : ''}
      </button>

      <div className="td-row__body">
        <span className="td-title">{task.text}</span>
        {task.description && <p className="td-desc">{task.description}</p>}
      </div>

      <div className="td-row__right">
        {task.category_name && (
          <span className="td-chip">
            <i className="td-chip__dot" style={{ background: task.category_color || '#2f86a3' }} />
            {task.category_name}
          </span>
        )}

        {task.priority !== 'medium' && (
          <span className={`td-chip td-chip--${task.priority}`}>
            {task.priority === 'high' ? 'High' : 'Low'}
          </span>
        )}

        {task.due_date ? (
          <span className={`td-chip${overdue ? ' td-chip--overdue' : task.reminder_enabled ? ' td-chip--rem' : ''}`}>
            {task.reminder_enabled ? '🔔 ' : ''}
            {dueBadge}
            {task.reminder_enabled && task.remind_email ? ' · Email' : ''}
          </span>
        ) : task.daily_reset ? (
          <span className="td-chip">Today only</span>
        ) : (
          <span className="td-chip">Personal</span>
        )}

        <div className="td-row__acts" onClick={e => e.stopPropagation()}>
          <ActionMenu
            name={task.text}
            actions={[
              { label: 'Task details', onClick: onOpen },
              { label: 'Edit task', onClick: onEdit },
              { label: task.done ? 'Mark pending' : 'Mark complete', onClick: onToggle },
              { label: 'Delete', onClick: onDelete, danger: true },
            ]}
          />
        </div>
      </div>
    </div>
  );
}

/* ---------- Main To-Do List Page ---------- */
export function Todos({ me }: { me?: any }) {
  const [rawTasks, rlTasks, tasksErr] = useLoad('/todos');
  const [rawCats, rlCats, catsErr] = useLoad('/todos/categories');

  const [view, setView] = useState<SidebarView>('today');
  const [selectedCatId, setSelectedCatId] = useState<number | null>(null);
  const [prioFilter, setPrioFilter] = useState<string>('all');
  const [sort, setSort] = useState<TaskSort>('due');
  const [q, setQ] = useState('');

  const [filterOpen, setFilterOpen] = useState(false);
  const filterRef = useRef<HTMLDivElement>(null);

  const [msg, setMsg] = useState('');
  const [notice, setNotice] = useState('');

  const [formModal, setFormModal] = useState<{
    open: boolean;
    task?: TodoTask | null;
    initialTitle?: string;
    initialMode?: ScheduleMode;
  }>({ open: false });
  const [detailTask, setDetailTask] = useState<TodoTask | null>(null);
  const [catsOpen, setCatsOpen] = useState(false);

  const tasks: TodoTask[] = useMemo(() => L(rawTasks), [rawTasks]);
  const categories: TodoCategory[] = useMemo(() => L(rawCats), [rawCats]);
  const todayIso = useMemo(() => tasks.find(t => t.user_today)?.user_today || localTodayIso(), [tasks]);
  const loading = rawTasks === null || rawCats === null;

  useEffect(() => {
    const id = setInterval(() => {
      rlTasks();
      rlCats();
    }, 60_000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    if (!filterOpen) return;
    const onDown = (e: MouseEvent) => {
      if (filterRef.current && !filterRef.current.contains(e.target as Node)) {
        setFilterOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setFilterOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [filterOpen]);

  const refreshAll = () => {
    rlTasks();
    rlCats();
  };

  const counts = useMemo(() => {
    const overdue = tasks.filter(t => isTaskOverdue(t, todayIso));
    const todayOpen = tasks.filter(t => !t.done && isTaskForToday(t, todayIso));
    const upcoming = tasks.filter(t => !t.done && Boolean(t.due_date && t.due_date > todayIso));
    const personal = tasks.filter(t => !t.done && !t.due_date && !t.daily_reset);
    const completed = tasks.filter(t => t.done);
    return {
      todayBadge: todayOpen.length + overdue.length,
      upcoming: upcoming.length,
      overdue: overdue.length,
      personal: personal.length,
      all: tasks.length,
      completed: completed.length,
    };
  }, [tasks, todayIso]);

  const activeCategory = useMemo(
    () => (selectedCatId !== null ? categories.find(c => c.id === selectedCatId) ?? null : null),
    [categories, selectedCatId],
  );

  // Filter & sort helper
  const filteredTasks = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const list = tasks.filter(t => {
      if (needle && !`${t.text} ${t.description} ${t.category_name || ''}`.toLowerCase().includes(needle)) {
        return false;
      }
      if (prioFilter !== 'all' && t.priority !== prioFilter) return false;
      if (selectedCatId !== null) return t.category_id === selectedCatId;

      if (view === 'today') {
        const doneToday = t.done && isTaskForToday(t, todayIso);
        return isTaskOverdue(t, todayIso) || isTaskForToday(t, todayIso) || doneToday;
      }
      if (view === 'upcoming') return !t.done && Boolean(t.due_date && t.due_date > todayIso);
      if (view === 'overdue') return isTaskOverdue(t, todayIso);
      if (view === 'personal') return !t.due_date && !t.daily_reset;
      if (view === 'completed') return t.done;
      return true;
    });

    return [...list].sort((a, b) => {
      if (a.done !== b.done) return a.done ? 1 : -1;
      if (sort === 'priority') {
        const diff = PRIORITY_WEIGHT[b.priority] - PRIORITY_WEIGHT[a.priority];
        if (diff !== 0) return diff;
      }
      if (sort === 'recent') {
        return new Date(b.created_at).getTime() - new Date(a.created_at).getTime();
      }
      if (a.due_date && !b.due_date) return -1;
      if (!a.due_date && b.due_date) return 1;
      if (a.due_date && b.due_date && a.due_date !== b.due_date) {
        return a.due_date.localeCompare(b.due_date);
      }
      if (a.due_time && b.due_time && a.due_time !== b.due_time) {
        return a.due_time.localeCompare(b.due_time);
      }
      return b.id - a.id;
    });
  }, [tasks, q, prioFilter, selectedCatId, view, sort, todayIso]);

  // Group rows cleanly into Overdue / Today / Upcoming / Personal / Completed sections
  const sections = useMemo(() => {
    const overdue: TodoTask[] = [];
    const todayList: TodoTask[] = [];
    const upcomingList: TodoTask[] = [];
    const personalList: TodoTask[] = [];
    const completedList: TodoTask[] = [];

    for (const t of filteredTasks) {
      if (t.done) {
        completedList.push(t);
      } else if (isTaskOverdue(t, todayIso)) {
        overdue.push(t);
      } else if (isTaskForToday(t, todayIso)) {
        todayList.push(t);
      } else if (t.due_date && t.due_date > todayIso) {
        upcomingList.push(t);
      } else {
        personalList.push(t);
      }
    }

    const out: { key: string; label: string; isOverdue?: boolean; items: TodoTask[] }[] = [];
    if (overdue.length) out.push({ key: 'overdue', label: 'Overdue', isOverdue: true, items: overdue });
    if (todayList.length) out.push({ key: 'today', label: 'Today', items: todayList });
    if (upcomingList.length) out.push({ key: 'upcoming', label: 'Upcoming', items: upcomingList });
    if (personalList.length) out.push({ key: 'personal', label: 'Personal', items: personalList });
    if (completedList.length) out.push({ key: 'completed', label: 'Completed', items: completedList });
    return out;
  }, [filteredTasks, todayIso]);

  // Header summary & progress bar for whatever view or category is currently active
  const headerInfo = useMemo(() => {
    if (activeCategory) {
      const done = filteredTasks.filter(t => t.done).length;
      const total = filteredTasks.length;
      return {
        title: activeCategory.name,
        color: activeCategory.color,
        sub: `${done} of ${total} done`,
        pct: total ? Math.round((done / total) * 100) : 0,
      };
    }

    const doneCount = filteredTasks.filter(t => t.done).length;
    const totalCount = filteredTasks.length;
    const pct = totalCount ? Math.round((doneCount / totalCount) * 100) : 0;

    if (view === 'today') {
      return {
        title: 'Today',
        sub: `${formatHeaderToday(todayIso)} · ${doneCount} of ${totalCount} done`,
        pct,
      };
    }
    if (view === 'upcoming') {
      return {
        title: 'Upcoming',
        sub: `${totalCount} scheduled task${totalCount === 1 ? '' : 's'} ahead`,
        pct: totalCount ? 0 : 0,
      };
    }
    if (view === 'overdue') {
      return {
        title: 'Overdue',
        sub: totalCount ? `${totalCount} task${totalCount === 1 ? '' : 's'} past due` : 'Nothing overdue — great job!',
        pct: 0,
      };
    }
    if (view === 'personal') {
      return {
        title: 'Personal',
        sub: `${doneCount} of ${totalCount} flexible tasks done · no deadlines`,
        pct,
      };
    }
    if (view === 'completed') {
      return {
        title: 'Completed',
        sub: `${totalCount} task${totalCount === 1 ? '' : 's'} finished`,
        pct: totalCount ? 100 : 0,
      };
    }
    return {
      title: 'All tasks',
      sub: `Overall progress · ${doneCount} of ${totalCount} done`,
      pct,
    };
  }, [activeCategory, filteredTasks, view, todayIso]);

  const toggleDone = async (task: TodoTask) => {
    setMsg('');
    try {
      const updated = await api<TodoTask>('/todos/' + task.id, {
        method: 'PATCH',
        body: { done: !task.done },
      });
      if (detailTask?.id === task.id) setDetailTask(updated);
      refreshAll();
    } catch (error) {
      setMsg(msgOf(error));
    }
  };

  const deleteTask = async (task: TodoTask) => {
    if (!window.confirm(`Delete "${task.text}"?`)) return;
    setMsg('');
    try {
      await api('/todos/' + task.id, { method: 'DELETE' });
      if (detailTask?.id === task.id) setDetailTask(null);
      setNotice('Task deleted.');
      refreshAll();
    } catch (error) {
      setMsg(msgOf(error));
    }
  };

  const navItems: { id: SidebarView; label: string; count: number }[] = [
    { id: 'today', label: 'Today', count: counts.todayBadge },
    { id: 'upcoming', label: 'Upcoming', count: counts.upcoming },
    { id: 'overdue', label: 'Overdue', count: counts.overdue },
    { id: 'personal', label: 'Personal', count: counts.personal },
    { id: 'all', label: 'All tasks', count: counts.all },
    { id: 'completed', label: 'Completed', count: counts.completed },
  ];

  const hasFilters = prioFilter !== 'all' || sort !== 'due';

  return (
    <div className="td-page">
      <div className="td-shell">
        {/* Left Sidebar Card */}
        <aside className="td-sidebar" aria-label="Task views and categories">
          <div className="td-side-title">
            <h2>To-Do</h2>
          </div>
          <div className="td-nav">
            {navItems.map(item => (
              <button
                key={item.id}
                type="button"
                className={`td-nav-item${selectedCatId === null && view === item.id ? ' on' : ''}`}
                onClick={() => {
                  setSelectedCatId(null);
                  setView(item.id);
                }}
              >
                <span>{item.label}</span>
                <span className="td-nav-count">{loading ? '–' : item.count}</span>
              </button>
            ))}
          </div>

          <div className="td-side-sep" />

          <div className="td-cat-section">
            <p className="td-side-head">Categories</p>
            <div className="td-cat-nav">
              {categories.length === 0 ? (
                <p className="td-cat-empty">No categories yet</p>
              ) : (
                categories.map(cat => (
                  <button
                    key={cat.id}
                    type="button"
                    className={`td-cat-item${selectedCatId === cat.id ? ' on' : ''}`}
                    onClick={() =>
                      setSelectedCatId(prev => (prev === cat.id ? null : cat.id))
                    }
                  >
                    <span className="td-cat-item__left">
                      <span className="td-chip__dot" style={{ background: cat.color }} />
                      <span className="td-cat-item__name">{cat.name}</span>
                    </span>
                    <span className="td-cat-item__ratio">
                      {cat.done_tasks ?? 0}/{cat.total_tasks ?? 0}
                    </span>
                  </button>
                ))
              )}
            </div>
          </div>

          <button
            type="button"
            className="pill alt sm td-manage-btn"
            onClick={() => setCatsOpen(true)}
          >
            Manage categories
          </button>
        </aside>

        {/* Right Main Column */}
        <section className="td-maincol" aria-label="Task workspace">
          <header className="td-header">
            <div className="td-header__title">
              <h1>
                {headerInfo.color && (
                  <span className="td-chip__dot" style={{ width: 12, height: 12, background: headerInfo.color }} />
                )}
                <span>{headerInfo.title}</span>
              </h1>
              <p className="td-header__sub">{headerInfo.sub}</p>
            </div>

            <div className="td-header__controls">
              <div className="td-search-pill">
                <input
                  aria-label="Search tasks"
                  placeholder="Search tasks"
                  value={q}
                  onChange={e => setQ(e.target.value)}
                />
                {q && (
                  <button
                    type="button"
                    className="search-clear"
                    aria-label="Clear search"
                    onClick={() => setQ('')}
                  >
                    ×
                  </button>
                )}
              </div>

              <div className="td-filter-wrap" ref={filterRef}>
                <button
                  type="button"
                  className={`td-filter-btn${hasFilters || filterOpen ? ' is-active' : ''}`}
                  aria-expanded={filterOpen}
                  onClick={() => setFilterOpen(o => !o)}
                >
                  {hasFilters && <span className="td-filter-dot" aria-hidden="true" />}
                  <span>Filter &amp; sort ▾</span>
                </button>

                {filterOpen && (
                  <div className="td-filter-pop" role="dialog" aria-label="Filter and sort options">
                    <div>
                      <span className="td-lbl">Priority</span>
                      <Dropdown
                        label="Priority"
                        value={prioFilter}
                        options={PRIORITY_OPTIONS}
                        onChange={setPrioFilter}
                      />
                    </div>
                    <div>
                      <span className="td-lbl">Sort by</span>
                      <Dropdown
                        label="Sort by"
                        value={sort}
                        options={SORT_OPTIONS}
                        onChange={v => setSort(v as TaskSort)}
                      />
                    </div>
                    <div className="td-filter-pop__foot">
                      <button
                        type="button"
                        className="x"
                        onClick={() => {
                          setPrioFilter('all');
                          setSort('due');
                        }}
                      >
                        Reset
                      </button>
                      <button type="button" className="pill sm" onClick={() => setFilterOpen(false)}>
                        Done
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </header>

          {/* Thin progress bar */}
          <div className="td-progress" aria-label={`Progress ${headerInfo.pct}%`}>
            <div className="td-progress__fill" style={{ width: `${headerInfo.pct}%` }} />
          </div>

          <Err e={msg} />
          <Okay text={notice} />

                   {/* Primary Create Button */}
          <div className="td-action-bar">
            <button
              type="button"
              className="pill td-create-btn"
              onClick={() =>
                setFormModal({
                  open: true,
                  task: null,
                  initialMode: view === 'upcoming' || view === 'today' ? 'scheduled' : 'personal',
                })
              }
            >
              Create A New Schedule
            </button>
          </div>

          <LoadError e={tasksErr || catsErr} onRetry={refreshAll} />
          {loading && <p className="c" role="status">Loading your tasks<Dots /></p>}

          {/* Grouped Task List */}
          {!loading && sections.length === 0 ? (
            <div className="td-empty">
              <h3>{tasks.length === 0 ? 'Nothing on your list yet' : 'No tasks in this view'}</h3>
              <p>
                {tasks.length === 0
                  ? 'Click Create A New Schedule above to add a personal task or a scheduled task with reminders.'
                  : 'Create a new schedule above or switch views from the sidebar.'}
              </p>
              <button
                type="button"
                className="pill td-create-btn"
                onClick={() =>
                  setFormModal({
                    open: true,
                    task: null,
                    initialMode: view === 'upcoming' || view === 'today' ? 'scheduled' : 'personal',
                  })
                }
              >
                Create A New Schedule
              </button>
            </div>
          ) : (
            <div className="td-groups">
              {sections.map(sec => (
                <div key={sec.key}>
                  <h2 className={`td-group__title${sec.isOverdue ? ' is-overdue' : ''}`}>
                    {sec.label}
                  </h2>
                  <div className="td-list">
                    {sec.items.map(task => (
                      <TaskRow
                        key={task.id}
                        task={task}
                        todayIso={todayIso}
                        onToggle={() => { void toggleDone(task); }}
                        onOpen={() => setDetailTask(task)}
                        onEdit={() => setFormModal({ open: true, task })}
                        onDelete={() => { void deleteTask(task); }}
                      />
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}

          
        </section>
      </div>

      {/* Modals */}
      {formModal.open && (
        <TaskFormModal
          key={formModal.task?.id ?? 'new'}
          task={formModal.task}
          initialCategoryId={selectedCatId}
          initialMode={formModal.initialMode}
          categories={categories}
          userEmail={me?.email}
          todayIso={todayIso}
          onClose={() => setFormModal({ open: false })}
          onSaved={(txt, savedTask) => {
            setNotice(txt);
            if (savedTask && !formModal.task && selectedCatId === null) {
              if (!savedTask.due_date && !savedTask.daily_reset && view !== 'personal' && view !== 'all') {
                setView('personal');
              } else if (savedTask.due_date && savedTask.due_date > todayIso && view !== 'upcoming' && view !== 'all') {
                setView('upcoming');
              }
            }
            refreshAll();
          }}
          onCategoryAdded={rlCats}
        />
      )}

      {detailTask && (
        <TaskDetailsModal
          task={detailTask}
          todayIso={todayIso}
          onClose={() => setDetailTask(null)}
          onToggle={() => { void toggleDone(detailTask); }}
          onEdit={() => {
            const target = detailTask;
            setDetailTask(null);
            setFormModal({ open: true, task: target });
          }}
          onDelete={() => { void deleteTask(detailTask); }}
        />
      )}

      {catsOpen && (
        <CategoriesModal
          categories={categories}
          onClose={() => setCatsOpen(false)}
          onChanged={refreshAll}
        />
      )}
    </div>
  );
}