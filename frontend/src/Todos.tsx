// PATH: StudyPath/frontend/src/Todos.tsx
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Dots } from './Dots';
import { api, useLoad } from './api';
import { Dropdown, type DropdownOption } from './Dropdown';
import { Icon } from './icons';
import { Err, L, LoadError, Modal, Okay, msgOf } from './shared';
import { TodoCalendar } from './TodoCalendar';
import { DatePicker, TimePicker } from './Pickers';
import './books.css'; // same search bar + sort dropdown look as the Notes page
import './todos.css';

type SidebarView = 'today' | 'upcoming' | 'overdue' | 'personal' | 'all' | 'completed' | 'calendar';
type TaskSort = 'due' | 'recent';
type ScheduleMode = 'personal' | 'scheduled' | 'daily';

export type TodoTask = {
  id: number;
  text: string;
  title?: string;
  description: string;
  done: boolean;
  day: string;
  daily_reset: boolean;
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

const SORT_OPTIONS: DropdownOption[] = [
  { value: 'recent', label: 'Recently added' },
  { value: 'due', label: 'Due soon' },
];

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

function localTimeHm() {
  const d = new Date();
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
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
  initialMode = 'personal',
  initialDate,
  minimal = false,
  userEmail,
  todayIso,
  onClose,
  onSaved,
}: {
  task?: TodoTask | null;
  initialTitle?: string;
  initialMode?: ScheduleMode;
  initialDate?: string;
  minimal?: boolean; // from the calendar: the day and type are already chosen
  userEmail?: string;
  todayIso: string;
  onClose: () => void;
  onSaved: (msg: string, created?: TodoTask) => void;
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
  const [mode, setMode] = useState<ScheduleMode>(startMode);
  const [dueDate, setDueDate] = useState(task?.due_date ?? initialDate ?? todayIso);
  const [dueTime, setDueTime] = useState(task?.due_time ?? '');

  // Reminder: an empty box means no reminder
  const saved = task?.reminder_enabled ? task.reminder_offset_minutes ?? 30 : 0;
  const savedUnit = saved && saved % 1440 === 0 ? 'day' : saved && saved % 60 === 0 ? 'hr' : 'min';
  const UNIT_MINUTES = { min: 1, hr: 60, day: 1440 };
  const [offsetVal, setOffsetVal] = useState(saved ? String(saved / UNIT_MINUTES[savedUnit]) : '');
  const [offsetUnit, setOffsetUnit] = useState<'min' | 'hr' | 'day'>(savedUnit);
  const [remindEmail, setRemindEmail] = useState(Boolean(task?.remind_email));

  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  const offsetMinutes = Number(offsetVal) * UNIT_MINUTES[offsetUnit];
  const remEnabled = offsetMinutes >= 1;

  // the reminder moment must still be ahead of us, or it would never be sent
  const reminderChanged = !task || dueDate !== task.due_date || dueTime !== (task.due_time ?? '') || offsetMinutes !== saved;
  const reminderProblem = mode !== 'scheduled' || !remEnabled
    ? ''
    : offsetMinutes > 10080
      ? 'A reminder can be at most 7 days before.'
      : reminderChanged && dueDate && new Date(`${dueDate}T${dueTime || '00:00'}`).getTime() - offsetMinutes * 60000 <= Date.now()
        ? `That reminder time has already passed. Use a shorter time or a later schedule.${dueTime ? '' : ' (With no time, it counts from 12:00 AM at the start of that day.)'}`
        : '';

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanTitle = title.trim();
    if (!cleanTitle) return setErr('Please enter a task title.');
    if (mode === 'scheduled' && !dueDate) return setErr('Please pick a date for a scheduled task.');
    // Only check a date/time that is new or changed, so an overdue task can still be renamed.
    const scheduleEdited = !task || dueDate !== task.due_date || dueTime !== (task.due_time ?? '');
    if (mode === 'scheduled' && scheduleEdited) {
      if (dueDate < todayIso) return setErr('You cannot pick a past date. Choose today or a future date.');
      if (dueDate === todayIso && dueTime && dueTime < localTimeHm()) {
        return setErr('That time has already passed today. Choose a later time.');
      }
    }

    if (mode === 'scheduled') {
      if (!remEnabled) return setErr('Fill in how long before you want to be reminded.');
      if (reminderProblem) return setErr(reminderProblem);
    }

    setBusy(true);
    setErr('');
    try {
      const payload = {
        text: cleanTitle,
        description: description.trim() || null,
        daily_reset: mode === 'daily',
        due_date: mode === 'scheduled' ? dueDate : null,
        due_time: mode === 'scheduled' && dueTime ? dueTime : null,
        reminder_enabled: mode === 'scheduled' && remEnabled,
        reminder_offset_minutes: mode === 'scheduled' && remEnabled ? offsetMinutes : null,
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
      <h3 className="td-head">{editing ? 'Edit Task' : minimal ? 'New Schedule' : 'Task Details & Schedule'}</h3>
      <form noValidate onSubmit={e => { void submit(e); }}>
        <div className="td-field">
          <label htmlFor="td-title">{minimal ? 'Title' : 'Task'}</label>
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
          <label htmlFor="td-desc">Description (optional)</label>
          <textarea
            id="td-desc"
            rows={4}
            maxLength={2000}
            placeholder="Questions 1–12, page 88…"
            value={description}
            onChange={e => setDescription(e.target.value)}
          />
        </div>

        {!minimal && (
        <div className="td-field">
          <span className="td-lbl">Choose a schedule type</span>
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
        )}

        {mode === 'scheduled' && (
          <>
            <div className="td-grid2">
              {!minimal && (
              <div className="td-field" style={{ marginTop: 0 }}>
                <label htmlFor="td-date">Date</label>
                <DatePicker id="td-date" min={todayIso} value={dueDate} onChange={setDueDate} />
              </div>
              )}
              <div className="td-field" style={{ marginTop: 0 }}>
                <label htmlFor="td-time">Time (optional)</label>
                <TimePicker id="td-time" value={dueTime} onChange={setDueTime} />
              </div>
            </div>

            <div className="td-rem-box">
              <div>
                <label className="td-lbl" htmlFor="td-before">Remind before</label>
                <div className="td-custom-off">
                  <input
                    id="td-before"
                    inputMode="numeric"
                    placeholder="e.g. 30"
                    value={offsetVal}
                    onChange={e => setOffsetVal(e.target.value.replace(/\D/g, '').slice(0, 5))}
                  />
                  <Dropdown
                    label="Reminder unit"
                    value={offsetUnit}
                    options={[
                      { value: 'min', label: 'Minutes before' },
                      { value: 'hr', label: 'Hours before' },
                      { value: 'day', label: 'Days before' },
                    ]}
                    onChange={v => setOffsetUnit(v as 'min' | 'hr' | 'day')}
                  />
                </div>
                {reminderProblem ? (
                  <small className="td-warn" role="alert">{reminderProblem}</small>
                ) : !dueTime && remEnabled ? (
                  <small style={{ color: 'var(--ink2)' }}>No time chosen, so it counts back from 12:00 AM at the start of that day.</small>
                ) : null}
              </div>

                  <div className="td-channel-box">
                    <span className="td-lbl td-pref">Set your preference</span>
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
  onComplete,
  onEdit,
  onDelete,
}: {
  task: TodoTask;
  todayIso: string;
  onClose: () => void;
  onComplete: () => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  return (
    <Modal onClose={onClose} label={`Details for ${task.text}`}>
      <h3 className="td-head">{task.text}</h3>

      <span className="td-lbl">Description</span>
      <div className="td-detail-desc" tabIndex={0}>{task.description || 'No description'}</div>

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
          <b className="td-rem-lines">
            <span>{task.reminder_enabled ? 'Notification' : 'Off'}</span>
            <span>{task.reminder_enabled && task.remind_email ? 'Email' : '\u00a0'}</span>
          </b>
        </div>

        <div className="td-detail-cell">
          <small>Created</small>
          <b>{formatDateTimeStamp(task.created_at)}</b>
        </div>

        <div className="td-detail-cell">
          <small>{task.done ? 'Completed' : 'Reminder at'}</small>
          <b>
            {task.done
              ? formatDateTimeStamp(task.completed_at)
              : formatDateTimeStamp(task.reminder_enabled ? task.remind_at : null)}
          </b>
        </div>
      </div>

      <div className="td-modal-acts">
        {!task.done && (
          <button type="button" className="pill alt" onClick={onEdit}>
            Edit
          </button>
        )}
        <button type="button" className="pill danger" onClick={onDelete}>
          Delete
        </button>
        {!task.done && (
          <button type="button" className="pill" onClick={onComplete}>
            Mark Complete
          </button>
        )}
      </div>
    </Modal>
  );
}

/* ---------- Single Pill Task Row ---------- */
function TaskRow({
  task,
  todayIso,
  onComplete,
  onOpen,
}: {
  task: TodoTask;
  todayIso: string;
  onComplete: () => void;
  onOpen: () => void;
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
        aria-label={task.done ? `"${task.text}" is completed` : `Mark "${task.text}" complete`}
        aria-pressed={task.done}
        disabled={task.done}
        onClick={e => {
          e.stopPropagation();
          onComplete();
        }}
      >
        {task.done ? '✓' : ''}
      </button>

      <div className="td-row__body">
        <span className="td-title">{task.text}</span>
        {task.description && <p className="td-desc">{task.description}</p>}
      </div>

      <div className="td-row__right">
        {task.due_date ? (
          <span className={`td-chip${overdue ? ' td-chip--overdue' : ''}`}>{dueBadge}</span>
        ) : task.daily_reset ? (
          <span className="td-chip">Today only</span>
        ) : (
          <span className="td-chip">Personal</span>
        )}

      </div>
    </div>
  );
}

/* ---------- Main To-Do List Page ---------- */
export function Todos({ me }: { me?: any }) {
  const [rawTasks, rlTasks, tasksErr] = useLoad('/todos');

  const [view, setView] = useState<SidebarView>('today');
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
    initialDate?: string;
    minimal?: boolean;
  }>({ open: false });
  const [detailTask, setDetailTask] = useState<TodoTask | null>(null);

  const tasks: TodoTask[] = useMemo(() => L(rawTasks), [rawTasks]);
  const todayIso = useMemo(() => tasks.find(t => t.user_today)?.user_today || localTodayIso(), [tasks]);
  const loading = rawTasks === null;

  useEffect(() => {
    const id = setInterval(() => {
      rlTasks();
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

  // Filter & sort helper
  const filteredTasks = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const list = tasks.filter(t => {
      if (needle && !`${t.text} ${t.description}`.toLowerCase().includes(needle)) {
        return false;
      }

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
  }, [tasks, q, view, sort, todayIso]);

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

  // Header summary & progress bar for whatever view is currently active
  const headerInfo = useMemo(() => {
    const doneCount = filteredTasks.filter(t => t.done).length;
    const totalCount = filteredTasks.length;
    const pct = totalCount ? Math.round((doneCount / totalCount) * 100) : 0;

    if (view === 'today') {
      return {
        title: 'Today',
        sub: formatHeaderToday(todayIso),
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
        sub: 'Flexible tasks · no deadlines',
        pct,
      };
    }
    if (view === 'completed') {
      return {
        title: 'Completed',
        sub: `${totalCount} task${totalCount === 1 ? '' : 's'} finished · removed 24 hours after completion`,
        pct: totalCount ? 100 : 0,
      };
    }
    return {
      title: 'All tasks',
      sub: '',
      pct,
    };
  }, [filteredTasks, view, todayIso]);

  const [confirmTask, setConfirmTask] = useState<TodoTask | null>(null);

  const completeTask = async (task: TodoTask) => {
    if (task.done) return;
    setMsg('');
    try {
      const updated = await api<TodoTask>('/todos/' + task.id, {
        method: 'PATCH',
        body: { done: true },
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

  const hasFilters = sort !== 'due';

  const openCreate = (date?: string) =>
    setFormModal({
      open: true,
      task: null,
      initialDate: date,
      initialMode: view === 'personal' || view === 'all' || view === 'completed' || view === 'overdue' ? 'personal' : 'scheduled',
    });

  return (
    <div className="td-page">
      <div className="td-shell">
        {/* Left Sidebar Card */}
        <aside className="td-sidebar" aria-label="Task views">
          <div className="td-side-title">
            <h2>To-Do</h2>
          </div>
          <div className="td-nav">
            {navItems.map(item => (
              <button
                key={item.id}
                type="button"
                className={`td-nav-item${view === item.id ? ' on' : ''}`}
                onClick={() => setView(item.id)}
              >
                <span>{item.label}</span>
                <span className="td-nav-count">{loading ? '–' : item.count}</span>
              </button>
            ))}
          </div>

          <div className="td-side-sep" />

          <div className="td-nav">
            <button
              type="button"
              className={`td-nav-item${view === 'calendar' ? ' on' : ''}`}
              onClick={() => setView('calendar')}
            >
              <span>My Calendar</span>
              <span aria-hidden="true">📅</span>
            </button>
          </div>
        </aside>

        {/* Right Main Column */}
        <section className="td-maincol" aria-label="Task workspace">
          {view !== 'calendar' && (
            <>
            <header className="td-header">
              <div className="td-header__title">
                <h1>
                  <span>{headerInfo.title}</span>
                </h1>
                <p className="td-header__sub">{headerInfo.sub}</p>
              </div>

              <div className="td-header__controls">
                <button type="button" className="pill td-create-btn" onClick={() => openCreate()}>
                  Create A New Schedule
                </button>
                <div className="search bk-search">
                  <input
                    aria-label="Search tasks"
                    placeholder="Search tasks…"
                    value={q}
                    onChange={e => setQ(e.target.value)}
                  />
                  {q ? (
                    <button
                      type="button"
                      className="search-clear"
                      aria-label="Clear search"
                      onClick={() => setQ('')}
                    >
                      ×
                    </button>
                  ) : (
                    <span aria-hidden="true"><Icon n="search" s={17} /></span>
                  )}
                </div>

                <Dropdown
                  variant="pill"
                  className="bk-sort"
                  label="Sort tasks"
                  value={sort}
                  options={SORT_OPTIONS}
                  onChange={v => setSort(v as TaskSort)}
                />
              </div>
            </header>

            </>
          )}

          <Err e={msg} />
          <Okay text={notice} onDone={() => setNotice('')} />

          <LoadError e={tasksErr} onRetry={refreshAll} />
          {loading && <p className="c" role="status">Loading your tasks<Dots /></p>}

          {view === 'calendar' ? (
            <TodoCalendar
              tasks={tasks}
              todayIso={todayIso}
              onCreate={date => setFormModal({ open: true, task: null, initialDate: date, initialMode: 'scheduled', minimal: true })}
              renderTask={task => (
                <TaskRow
                  key={task.id}
                  task={task}
                  todayIso={todayIso}
                  onComplete={() => setConfirmTask(task)}
                  onOpen={() => setDetailTask(task)}
                />
              )}
            />
          ) : (
            <>
            {/* Grouped Task List */}
            {!loading && sections.length === 0 ? (
              <div className="td-empty-wrap">
              <div className="td-empty">
                <h3>{tasks.length === 0 ? 'Nothing on your list yet' : 'No tasks in this view'}</h3>
                <p>
                  {tasks.length === 0
                    ? 'Click Create A New Schedule above to add a personal task or a scheduled task with reminders.'
                    : 'Create a new schedule or switch views from the sidebar.'}
                </p>
              </div>
              </div>
            ) : (
              <div className="td-groups">
                {sections.map(sec => (
                  <div key={sec.key}>
                    {(view === 'all' || view === 'completed') && (
                      <h2 className={`td-group__title${sec.isOverdue ? ' is-overdue' : ''}`}>{sec.label}</h2>
                    )}
                    <div className="td-list">
                      {sec.items.map(task => (
                        <TaskRow
                          key={task.id}
                          task={task}
                          todayIso={todayIso}
                          onComplete={() => setConfirmTask(task)}
                          onOpen={() => setDetailTask(task)}
                        />
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
            </>
          )}
        </section>
      </div>

      {/* Modals */}
      {formModal.open && (
        <TaskFormModal
          key={formModal.task?.id ?? 'new'}
          task={formModal.task}
          initialMode={formModal.initialMode}
          initialDate={formModal.initialDate}
          minimal={formModal.minimal}
          userEmail={me?.email}
          todayIso={todayIso}
          onClose={() => setFormModal({ open: false })}
          onSaved={(txt, savedTask) => {
            setNotice(txt);
            if (savedTask && view !== 'calendar') {
              const due = savedTask.due_date;
              setQ('');
              setView(
                savedTask.done ? 'completed'
                  : !due ? (savedTask.daily_reset ? 'today' : 'personal')
                  : due > todayIso ? 'upcoming'
                  : due < todayIso ? 'overdue'
                  : 'today',
              );
            }
            refreshAll();
          }}
        />
      )}

      {detailTask && (
        <TaskDetailsModal
          task={detailTask}
          todayIso={todayIso}
          onClose={() => setDetailTask(null)}
          onComplete={() => setConfirmTask(detailTask)}
          onEdit={() => {
            const target = detailTask;
            setDetailTask(null);
            setFormModal({ open: true, task: target });
          }}
          onDelete={() => { void deleteTask(detailTask); }}
        />
      )}

      {confirmTask && (
        <Modal onClose={() => setConfirmTask(null)} label="Confirm completion">
          <h3>Mark as completed?</h3>
          <p className="td-confirm">Are you sure you finished “{confirmTask.text}”?</p>
          <div className="td-modal-acts">
            <button type="button" className="pill alt" onClick={() => setConfirmTask(null)}>No</button>
            <button type="button" className="pill" onClick={() => { void completeTask(confirmTask); setConfirmTask(null); }}>Yes</button>
          </div>
        </Modal>
      )}
    </div>
  );
}