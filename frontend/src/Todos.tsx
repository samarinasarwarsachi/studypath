// PATH: StudyPath/frontend/src/Todos.tsx
import React, { useEffect, useMemo, useState } from 'react';
import { api, useLoad } from './api';
import { ActionMenu, Dropdown, type DropdownOption } from './Dropdown';
import { Icon } from './icons';
import { Err, L, LoadError, Modal, Okay, msgOf } from './shared';
import './resources.css';
import './books.css';
import './todos.css';

type Priority = 'low' | 'medium' | 'high';
type TaskView = 'all' | 'today' | 'upcoming' | 'personal' | 'overdue' | 'completed';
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

function formatDateLabel(iso: string | null, todayIso: string) {
  if (!iso) return '';
  if (iso === todayIso) return 'Today';
  const [y, m, d] = iso.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  const todayParts = todayIso.split('-').map(Number);
  const tomorrow = new Date(todayParts[0], todayParts[1] - 1, todayParts[2] + 1);
  if (
    dt.getFullYear() === tomorrow.getFullYear()
    && dt.getMonth() === tomorrow.getMonth()
    && dt.getDate() === tomorrow.getDate()
  ) {
    return 'Tomorrow';
  }
  return dt.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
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
  return `${minutes} min before`;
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

/* ---------- Add / Edit Task Modal ---------- */
function TaskFormModal({
  task,
  categories,
  userEmail,
  todayIso,
  onClose,
  onSaved,
  onCategoryAdded,
}: {
  task?: TodoTask | null;
  categories: TodoCategory[];
  userEmail?: string;
  todayIso: string;
  onClose: () => void;
  onSaved: (msg: string) => void;
  onCategoryAdded: () => void;
}) {
  const editing = !!task;
  const initialMode: ScheduleMode = task
    ? task.due_date
      ? 'scheduled'
      : task.daily_reset
        ? 'daily'
        : 'personal'
    : 'personal';

  const [title, setTitle] = useState(task?.text ?? '');
  const [description, setDescription] = useState(task?.description ?? '');
  const [categoryId, setCategoryId] = useState<string>(task?.category_id ? String(task.category_id) : '');
  const [priority, setPriority] = useState<Priority>(task?.priority ?? 'medium');
  const [mode, setMode] = useState<ScheduleMode>(initialMode);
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

  // Quick inline category creator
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
    if (mode === 'scheduled' && !dueDate) return setErr('Please pick a due date for a scheduled task.');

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
        await api('/todos/' + task.id, { method: 'PUT', body: payload });
        onSaved('Task updated.');
      } else {
        await api('/todos', { method: 'POST', body: payload });
        onSaved('Task added.');
      }
      onClose();
    } catch (error) {
      setErr(msgOf(error));
      setBusy(false);
    }
  };

  return (
    <Modal onClose={onClose} label={editing ? 'Edit task' : 'Add task'}>
      <h3>{editing ? 'Edit Task' : 'Add New Task'}</h3>
      <form onSubmit={e => { void submit(e); }}>
        <div className="td-field">
          <label htmlFor="td-title">Task Title</label>
          <input
            id="td-title"
            autoFocus
            maxLength={300}
            placeholder="e.g. Finish Probability Problem Set 4"
            value={title}
            onChange={e => setTitle(e.target.value)}
          />
        </div>

        <div className="td-field">
          <label htmlFor="td-desc">Details / Notes (optional)</label>
          <textarea
            id="td-desc"
            rows={3}
            maxLength={2000}
            placeholder="Topics to revise, links, page numbers…"
            value={description}
            onChange={e => setDescription(e.target.value)}
          />
        </div>

        <div className="td-grid2">
          <div>
            <span className="td-lbl">Category (optional)</span>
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
          <span className="td-lbl">Schedule Type</span>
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
              Today Only
              <small>Resets at 12 AM</small>
            </button>
          </div>
        </div>

        {mode === 'scheduled' && (
          <>
            <div className="td-grid2">
              <div className="td-field" style={{ marginTop: 0 }}>
                <label htmlFor="td-date">Due Date</label>
                <input
                  id="td-date"
                  type="date"
                  value={dueDate}
                  onChange={e => setDueDate(e.target.value)}
                />
              </div>
              <div className="td-field" style={{ marginTop: 0 }}>
                <label htmlFor="td-time">Due Time (optional)</label>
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
                <span>Send me a reminder before this task</span>
              </label>

              {remEnabled && (
                <>
                  {!dueTime && (
                    <small style={{ color: 'var(--ink2)' }}>
                      No exact time set — reminders use 9:00 AM on the due date.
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
                      Do you want this reminder in your email too?
                    </span>
                    <label className="td-channel-opt">
                      <input
                        type="radio"
                        name="remindChannel"
                        checked={!remindEmail}
                        onChange={() => setRemindEmail(false)}
                      />
                      <span>
                        <b>In-app notification only</b>
                        <small>Appears in your StudyPath Notifications bell</small>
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
                        <b>In-app notification + Email</b>
                        <small>
                          Shows in Notifications and sends an email
                          {userEmail ? ` to ${userEmail}` : ''}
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
            {busy ? 'Saving…' : editing ? 'Save Changes' : 'Create Task'}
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
            <span className={`td-chip td-chip--${task.priority}`}>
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

      {task.description && (
        <div className="td-detail-desc">{task.description}</div>
      )}

      <div className="td-detail-rows">
        <div className="td-detail-cell">
          <small>Schedule</small>
          <b>
            {task.due_date
              ? `${formatDateLabel(task.due_date, todayIso)}${task.due_time ? ` · ${formatTime12(task.due_time)}` : ' (Any time)'}`
              : task.daily_reset
                ? 'Today only (Resets at 12:00 AM)'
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
          Edit Task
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

/* ---------- Task Categories Manager Modal ---------- */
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
    if (!window.confirm(`Delete category "${c.name}"? Tasks inside it will keep their schedule and stay uncategorized.`)) return;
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
      <h3>Task Categories</h3>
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
            No categories yet. Create your first one above!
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
                  <small style={{ color: 'var(--ink2)' }}>{c.total_tasks ?? 0} tasks</small>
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

/* ---------- Daily Quick Schedule Modal ---------- */
function DailyScheduleModal({
  onClose,
  onDone,
}: {
  onClose: () => void;
  onDone: (msg: string) => void;
}) {
  const [bulk, setBulk] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const save = async () => {
    setBusy(true);
    setErr('');
    try {
      const tasks = bulk
        .split(/\r?\n/)
        .map(s => s.trim())
        .filter(Boolean);
      await api('/todos/schedule', { method: 'POST', body: { tasks } });
      onDone(tasks.length ? 'Today-only schedule saved.' : 'Today-only list cleared.');
      onClose();
    } catch (error) {
      setErr(msgOf(error));
      setBusy(false);
    }
  };

  return (
    <Modal onClose={onClose} label="Quick daily schedule">
      <h3>Today-Only Quick Schedule</h3>
      <p style={{ fontSize: 13.5, color: 'var(--ink2)', marginTop: 4 }}>
        Paste one task per line for today&apos;s quick checklist. Today-only items automatically clear at 12:00 AM, while your Personal and Scheduled tasks remain untouched.
      </p>
      <div className="td-field">
        <textarea
          rows={6}
          autoFocus
          placeholder={"Read Lecture 2 slides\nFinish OS lab exercises\nReview flashcards"}
          value={bulk}
          onChange={e => setBulk(e.target.value)}
        />
      </div>
      <Err e={err} />
      <div className="td-modal-acts">
        <button type="button" className="pill alt" onClick={onClose} disabled={busy}>
          Cancel
        </button>
        <button type="button" className="pill" onClick={() => { void save(); }} disabled={busy}>
          {busy ? 'Saving…' : 'Save Daily Schedule'}
        </button>
      </div>
    </Modal>
  );
}

/* ---------- Main To-Do List Page ---------- */
export function Todos({ me }: { me?: any }) {
  const [rawTasks, rlTasks, tasksErr] = useLoad('/todos');
  const [rawCats, rlCats, catsErr] = useLoad('/todos/categories');

  const [quickText, setQuickText] = useState('');
  const [quickBusy, setQuickBusy] = useState(false);

  const [view, setView] = useState<TaskView>('all');
  const [catFilter, setCatFilter] = useState<string>('all');
  const [prioFilter, setPrioFilter] = useState<string>('all');
  const [sort, setSort] = useState<TaskSort>('due');
  const [q, setQ] = useState('');

  const [msg, setMsg] = useState('');
  const [notice, setNotice] = useState('');

  const [formModal, setFormModal] = useState<{ open: boolean; task?: TodoTask | null }>({ open: false });
  const [detailTask, setDetailTask] = useState<TodoTask | null>(null);
  const [catsOpen, setCatsOpen] = useState(false);
  const [dailyOpen, setDailyOpen] = useState(false);

  const tasks: TodoTask[] = useMemo(() => L(rawTasks), [rawTasks]);
  const categories: TodoCategory[] = useMemo(() => L(rawCats), [rawCats]);
  const todayIso = useMemo(() => tasks.find(t => t.user_today)?.user_today || localTodayIso(), [tasks]);
  const loading = rawTasks === null || rawCats === null;

  // Refresh every minute so midnight reset and reminder "Sent" status stay fresh automatically
  useEffect(() => {
    const id = setInterval(() => {
      rlTasks();
      rlCats();
    }, 60_000);
    return () => clearInterval(id);
  }, []);

  const refreshAll = () => {
    rlTasks();
    rlCats();
  };

  // Progress & dashboard counts
  const metrics = useMemo(() => {
    const dailyTasks = tasks.filter(t => t.due_date === todayIso || (t.daily_reset && !t.due_date));
    const dailyDone = dailyTasks.filter(t => t.done).length;
    const overallDone = tasks.filter(t => t.done).length;
    const upcomingCount = tasks.filter(t => !t.done && t.due_date && t.due_date > todayIso).length;
    const overdueCount = tasks.filter(t => isTaskOverdue(t, todayIso)).length;
    const personalCount = tasks.filter(t => !t.due_date && !t.daily_reset && !t.done).length;

    return {
      dailyTotal: dailyTasks.length,
      dailyDone,
      dailyPct: dailyTasks.length ? Math.round((dailyDone / dailyTasks.length) * 100) : 0,
      overallTotal: tasks.length,
      overallDone,
      overallPct: tasks.length ? Math.round((overallDone / tasks.length) * 100) : 0,
      upcomingCount,
      overdueCount,
      personalCount,
    };
  }, [tasks, todayIso]);

  const catOptions: DropdownOption[] = useMemo(
    () => [
      { value: 'all', label: 'All categories' },
      { value: 'none', label: 'Uncategorized' },
      ...categories.map(c => ({ value: String(c.id), label: c.name })),
    ],
    [categories],
  );

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const list = tasks.filter(t => {
      if (needle && !`${t.text} ${t.description} ${t.category_name || ''}`.toLowerCase().includes(needle)) {
        return false;
      }
      if (catFilter === 'none' && t.category_id !== null) return false;
      if (catFilter !== 'all' && catFilter !== 'none' && String(t.category_id) !== catFilter) return false;
      if (prioFilter !== 'all' && t.priority !== prioFilter) return false;

      if (view === 'today') return t.due_date === todayIso || (t.daily_reset && !t.due_date);
      if (view === 'upcoming') return !t.done && Boolean(t.due_date && t.due_date > todayIso);
      if (view === 'personal') return !t.due_date && !t.daily_reset;
      if (view === 'overdue') return isTaskOverdue(t, todayIso);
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
      // Due soonest (scheduled first, then personal tasks)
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
  }, [tasks, q, catFilter, prioFilter, view, sort, todayIso]);

  const quickAdd = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = quickText.trim();
    if (!clean || quickBusy) return;
    setQuickBusy(true);
    setMsg('');
    try {
      await api('/todos', {
        method: 'POST',
        body: {
          text: clean,
          daily_reset: false,
          priority: prioFilter !== 'all' ? prioFilter : 'medium',
          category_id: catFilter !== 'all' && catFilter !== 'none' ? Number(catFilter) : null,
        },
      });
      setQuickText('');
      setNotice('Personal task added.');
      refreshAll();
    } catch (error) {
      setMsg(msgOf(error));
    } finally {
      setQuickBusy(false);
    }
  };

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

  const viewTabs: { id: TaskView; label: string; count: number }[] = [
    { id: 'all', label: 'All', count: tasks.length },
    { id: 'today', label: 'Today', count: metrics.dailyTotal },
    { id: 'upcoming', label: 'Upcoming', count: metrics.upcomingCount },
    { id: 'personal', label: 'Personal', count: tasks.filter(t => !t.due_date && !t.daily_reset).length },
    { id: 'overdue', label: 'Overdue', count: metrics.overdueCount },
    { id: 'completed', label: 'Completed', count: metrics.overallDone },
  ];

  const categoriesWithTasks = categories.filter(c => (c.total_tasks ?? 0) > 0);

  return (
    <div className="td-page">
      <div className="page-head">
        <h1>To-Do List</h1>
        <p>
          Keep flexible personal tasks, schedule study deadlines, and customize your own reminders.
        </p>
      </div>

      {/* Task Progress & Dashboard */}
      <section className="td-stats" aria-label="Task dashboard">
        <div className="td-stat">
          <div className="td-stat__top">
            <span className="td-stat__lbl">Today&apos;s Progress</span>
            <span className="td-stat__pct">{metrics.dailyPct}%</span>
          </div>
          <div className="td-stat__val">
            {metrics.dailyDone}/{metrics.dailyTotal}
          </div>
          <div className="td-bar" aria-hidden="true">
            <i style={{ width: `${metrics.dailyPct}%` }} />
          </div>
          <span className="td-stat__sub">Tasks due or planned for today</span>
        </div>

        <div className="td-stat">
          <div className="td-stat__top">
            <span className="td-stat__lbl">Overall Progress</span>
            <span className="td-stat__pct">{metrics.overallPct}%</span>
          </div>
          <div className="td-stat__val">
            {metrics.overallDone}/{metrics.overallTotal}
          </div>
          <div className="td-bar" aria-hidden="true">
            <i style={{ width: `${metrics.overallPct}%` }} />
          </div>
          <span className="td-stat__sub">All active &amp; completed tasks</span>
        </div>

        <button
          type="button"
          className={`td-stat td-stat--btn${view === 'upcoming' ? ' is-active' : ''}`}
          onClick={() => setView(v => (v === 'upcoming' ? 'all' : 'upcoming'))}
        >
          <span className="td-stat__lbl">Upcoming</span>
          <span className="td-stat__val">{metrics.upcomingCount}</span>
          <span className="td-stat__sub">Scheduled for future dates</span>
        </button>

        <button
          type="button"
          className={`td-stat td-stat--btn${view === 'overdue' ? ' is-active' : ''}`}
          onClick={() => setView(v => (v === 'overdue' ? 'all' : 'overdue'))}
        >
          <span className="td-stat__lbl">Overdue</span>
          <span className="td-stat__val" style={metrics.overdueCount > 0 ? { color: '#dc2626' } : undefined}>
            {metrics.overdueCount}
          </span>
          <span className="td-stat__sub">
            {metrics.overdueCount > 0 ? 'Needs attention' : 'All caught up!'}
          </span>
        </button>
      </section>

      <Err e={msg} />
      <Okay text={notice} />

      {/* Quick Add Bar */}
      <form className="td-quick" onSubmit={e => { void quickAdd(e); }}>
        <input
          placeholder="Quick add a personal task (no deadline required)…"
          maxLength={300}
          value={quickText}
          onChange={e => setQuickText(e.target.value)}
        />
        <div className="td-quick__acts">
          <button type="submit" className="pill sm" disabled={quickBusy || !quickText.trim()}>
            {quickBusy ? 'Adding…' : 'Quick Add'}
          </button>
          <button
            type="button"
            className="pill alt sm"
            onClick={() => setFormModal({ open: true, task: null })}
          >
            + Schedule / Details
          </button>
          <button type="button" className="pill alt sm" onClick={() => setCatsOpen(true)}>
            Categories
          </button>
          <button type="button" className="pill alt sm" onClick={() => setDailyOpen(true)}>
            Daily Schedule
          </button>
        </div>
      </form>

      {/* Tabs, Search, Category & Priority Filters */}
      <div className="td-controls">
        <div className="td-tabs" role="tablist" aria-label="Task views">
          {viewTabs.map(tab => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={view === tab.id}
              className={`td-tab${view === tab.id ? ' on' : ''}`}
              onClick={() => setView(tab.id)}
            >
              <span>{tab.label}</span>
              <i>{loading ? '–' : tab.count}</i>
            </button>
          ))}
        </div>

        <div className="td-filters">
          <div className="search bk-search">
            <input
              aria-label="Search tasks"
              placeholder="Search tasks, notes, or categories…"
              value={q}
              onChange={e => setQ(e.target.value)}
            />
            {q ? (
              <button type="button" className="search-clear" aria-label="Clear search" onClick={() => setQ('')}>
                ×
              </button>
            ) : (
              <span aria-hidden="true"><Icon n="search" s={17} /></span>
            )}
          </div>

          <div className="td-filters__right">
            <Dropdown
              variant="pill"
              className="td-dd"
              label="Category"
              value={catFilter}
              options={catOptions}
              onChange={setCatFilter}
            />
            <Dropdown
              variant="pill"
              className="td-dd"
              label="Priority"
              value={prioFilter}
              options={PRIORITY_OPTIONS}
              onChange={setPrioFilter}
            />
            <Dropdown
              variant="pill"
              className="td-dd"
              label="Sort"
              value={sort}
              options={SORT_OPTIONS}
              onChange={v => setSort(v as TaskSort)}
            />
          </div>
        </div>
      </div>

      <LoadError e={tasksErr || catsErr} onRetry={refreshAll} />
      {loading && <p className="c" role="status">Loading your tasks…</p>}

      {/* Task List */}
      {!loading && filtered.length === 0 ? (
        <div className="card td-empty">
          <h3>{tasks.length === 0 ? 'No tasks yet' : 'No matching tasks'}</h3>
          <p>
            {tasks.length === 0
              ? 'Type a quick personal task above or schedule one with a custom reminder.'
              : 'Try switching tabs or clearing your search and category filters.'}
          </p>
          {tasks.length === 0 ? (
            <button type="button" className="pill sm" onClick={() => setFormModal({ open: true, task: null })}>
              + Add Your First Task
            </button>
          ) : (
            <button
              type="button"
              className="pill alt sm"
              onClick={() => {
                setView('all');
                setCatFilter('all');
                setPrioFilter('all');
                setQ('');
              }}
            >
              Reset Filters
            </button>
          )}
        </div>
      ) : (
        <div className="td-list">
          {filtered.map(task => {
            const overdue = isTaskOverdue(task, todayIso);
            const isToday = task.due_date === todayIso;
            return (
              <div
                key={task.id}
                className={`td-row${task.done ? ' is-done' : ''}`}
                onClick={() => setDetailTask(task)}
              >
                <button
                  type="button"
                  className={`td-check${task.done ? ' is-checked' : ''}`}
                  aria-label={task.done ? `Mark "${task.text}" pending` : `Mark "${task.text}" complete`}
                  aria-pressed={task.done}
                  onClick={e => {
                    e.stopPropagation();
                    void toggleDone(task);
                  }}
                >
                  {task.done ? '✓' : ''}
                </button>

                <div className="td-main">
                  <div className="td-title">{task.text}</div>
                  {task.description && <p className="td-desc">{task.description}</p>}
                  <div className="td-meta">
                    <span className={`td-chip td-chip--${task.priority}`}>
                      {task.priority.charAt(0).toUpperCase() + task.priority.slice(1)}
                    </span>

                    {task.category_name && (
                      <span className="td-chip">
                        <i className="td-chip__dot" style={{ background: task.category_color || '#2f86a3' }} />
                        {task.category_name}
                      </span>
                    )}

                    {task.due_date ? (
                      <span className={`td-chip${overdue ? ' td-chip--overdue' : isToday ? ' td-chip--today' : ''}`}>
                        {overdue ? 'Overdue · ' : ''}
                        {formatDateLabel(task.due_date, todayIso)}
                        {task.due_time ? ` · ${formatTime12(task.due_time)}` : ''}
                      </span>
                    ) : task.daily_reset ? (
                      <span className="td-chip td-chip--today">Today only · Resets 12 AM</span>
                    ) : (
                      <span className="td-chip">Personal</span>
                    )}

                    {task.reminder_enabled && (
                      <span className="td-chip td-chip--rem">
                        {task.reminder_sent_at
                          ? '🔔 Reminder sent'
                          : `🔔 ${formatOffsetLabel(task.reminder_offset_minutes)}${task.remind_email ? ' · Email + App' : ' · App only'}`}
                      </span>
                    )}
                  </div>
                </div>

                <div className="td-acts" onClick={e => e.stopPropagation()}>
                  <ActionMenu
                    name={task.text}
                    actions={[
                      { label: 'View details', onClick: () => setDetailTask(task) },
                      { label: 'Edit task', onClick: () => setFormModal({ open: true, task }) },
                      {
                        label: task.done ? 'Mark pending' : 'Mark complete',
                        onClick: () => { void toggleDone(task); },
                      },
                      { label: 'Delete', onClick: () => { void deleteTask(task); }, danger: true },
                    ]}
                  />
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Progress by Category */}
      {categoriesWithTasks.length > 0 && (
        <section className="td-catprog" aria-label="Progress by category">
          <h3>Progress by Category</h3>
          <div className="td-catprog__grid">
            {categoriesWithTasks.map(cat => {
              const total = cat.total_tasks ?? 0;
              const done = cat.done_tasks ?? 0;
              const pct = total ? Math.round((done / total) * 100) : 0;
              return (
                <div key={cat.id} className="td-catprog__item">
                  <div className="td-catprog__head">
                    <span className="td-catprog__name">
                      <i className="td-chip__dot" style={{ background: cat.color }} />
                      {cat.name}
                    </span>
                    <span>{done}/{total} ({pct}%)</span>
                  </div>
                  <div className="td-bar" aria-hidden="true">
                    <i style={{ width: `${pct}%`, background: cat.color }} />
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Modals */}
      {formModal.open && (
        <TaskFormModal
          key={formModal.task?.id ?? 'new'}
          task={formModal.task}
          categories={categories}
          userEmail={me?.email}
          todayIso={todayIso}
          onClose={() => setFormModal({ open: false })}
          onSaved={txt => {
            setNotice(txt);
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

      {dailyOpen && (
        <DailyScheduleModal
          onClose={() => setDailyOpen(false)}
          onDone={txt => {
            setNotice(txt);
            refreshAll();
          }}
        />
      )}
    </div>
  );
}