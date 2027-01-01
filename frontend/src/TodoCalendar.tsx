// PATH: StudyPath/frontend/src/TodoCalendar.tsx
import React, { useMemo, useState } from 'react';
import { api } from './api';
import { msgOf } from './shared';
import type { TodoTask } from './Todos';

// ISO 8601 layout: weeks start on Monday, Saturday and Sunday are the weekend.
const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
// Fixed-date international days (MM-DD), so they work for every year.
const DAYS: Record<string, string> = {
  '01-01': "New Year's Day", '02-21': 'Mother Language Day', '03-08': "Women's Day",
  '04-22': 'Earth Day', '05-01': 'Workers\' Day', '06-05': 'Environment Day',
  '10-05': "Teachers' Day", '12-10': 'Human Rights Day', '12-25': 'Christmas Day',
};

// Small form for a date picked on the calendar
function QuickAdd({ date, todayIso, onAdded }: { date: string; todayIso: string; onAdded: () => void }) {
  const [title, setTitle] = useState('');
  const [time, setTime] = useState('');
  const [remind, setRemind] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return setErr('Write what you want to schedule.');
    const now = new Date();
    const nowHm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
    if (date === todayIso && time && time < nowHm) return setErr('That time has already passed today.');
    setBusy(true);
    setErr('');
    try {
      await api('/todos', {
        method: 'POST',
        body: {
          text: title.trim(), description: null, daily_reset: false, due_date: date, due_time: time || null,
          reminder_enabled: remind && Boolean(time), reminder_offset_minutes: remind && time ? 30 : null,
          remind_email: false,
        },
      });
      setTitle('');
      setTime('');
      onAdded();
    } catch (error) {
      setErr(msgOf(error));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="td-quick" noValidate onSubmit={e => { void save(e); }}>
      <input aria-label="Schedule title" placeholder="Schedule something on this day…" maxLength={200}
        value={title} onChange={e => setTitle(e.target.value)} />
      <input type="time" aria-label="Time (optional)" value={time} onChange={e => setTime(e.target.value)} />
      <label>
        <input type="checkbox" checked={remind && Boolean(time)} disabled={!time}
          onChange={e => setRemind(e.target.checked)} />
        Remind 30 min before
      </label>
      <button type="submit" className="pill sm" disabled={busy}>{busy ? 'Saving…' : 'Add'}</button>
      {err && <p role="alert">{err}</p>}
    </form>
  );
}

function toIso(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function fromIso(iso: string) {
  const [y, m, d] = iso.split('-').map(Number);
  return new Date(y, m - 1, d);
}

export function TodoCalendar({
  tasks,
  todayIso,
  onAdded,
  renderTask,
}: {
  tasks: TodoTask[];
  todayIso: string;
  onAdded: () => void;
  renderTask: (task: TodoTask) => React.ReactNode;
}) {
  const [selected, setSelected] = useState(todayIso);
  const [month, setMonth] = useState(() => {
    const t = fromIso(todayIso);
    return new Date(t.getFullYear(), t.getMonth(), 1);
  });

  // Scheduled tasks sit on their due date; "Today only" tasks sit on today.
  const byDay = useMemo(() => {
    const map = new Map<string, TodoTask[]>();
    for (const t of tasks) {
      const day = t.due_date ?? (t.daily_reset ? todayIso : null);
      if (!day) continue;
      map.set(day, [...(map.get(day) ?? []), t]);
    }
    for (const list of map.values()) {
      list.sort((a, b) => (a.due_time ?? '99').localeCompare(b.due_time ?? '99'));
    }
    return map;
  }, [tasks, todayIso]);

  // 6 weeks x 7 days, starting on the Sunday on or before the 1st.
  const days = Array.from(
    { length: 42 },
    (_, i) => new Date(month.getFullYear(), month.getMonth(), 1 - ((month.getDay() + 6) % 7) + i),
  );

  const shift = (months: number) => setMonth(new Date(month.getFullYear(), month.getMonth() + months, 1));

  const pick = (d: Date) => {
    setSelected(toIso(d));
    if (d.getMonth() !== month.getMonth()) setMonth(new Date(d.getFullYear(), d.getMonth(), 1));
  };

  const goToday = () => pick(fromIso(todayIso));
  const selectedTasks = byDay.get(selected) ?? [];
  const selectedLabel = fromIso(selected).toLocaleDateString(undefined, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });

  return (
    <div>
      <div className="td-cal__card">
      <div className="td-cal__bar">
        <button type="button" className="td-cal__arrow" aria-label="Previous month" onClick={() => shift(-1)}>‹</button>
        <h1>{month.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })}</h1>
        <button type="button" className="td-cal__arrow" aria-label="Next month" onClick={() => shift(1)}>›</button>
      </div>

      <div className="td-cal__grid">
        {WEEKDAYS.map(w => (
          <div key={w} className="td-cal__dow">{w}</div>
        ))}
        {days.map(d => {
          const iso = toIso(d);
          const holiday = DAYS[iso.slice(5)];
          const count = byDay.get(iso)?.length ?? 0;
          const classes = [
            'td-cal__day',
            d.getMonth() !== month.getMonth() && 'is-outside',
            (d.getDay() === 0 || d.getDay() === 6) && 'is-weekend',
            holiday && 'is-holiday',
            iso === todayIso && 'is-today',
            iso === selected && 'is-selected',
          ]
            .filter(Boolean)
            .join(' ');
          const summary = [holiday, count ? `${count} task${count === 1 ? '' : 's'}` : '']
            .filter(Boolean)
            .join(' · ');
          return (
            <button
              key={iso}
              type="button"
              className={classes}
              title={summary || undefined}
              aria-label={`${d.toDateString()}${summary ? `, ${summary}` : ''}`}
              aria-pressed={iso === selected}
              onClick={() => pick(d)}
            >
              <span className="td-cal__num">{d.getDate()}</span>
              {holiday && <span className="td-cal__holiday">{holiday}</span>}
              {count > 0 && <span className="td-cal__count">{count}</span>}
            </button>
          );
        })}
      </div>

      <button type="button" className="td-cal__today" onClick={goToday}>Go to today</button>
      </div>

      <section className="td-cal__panel" aria-live="polite">
        <h2>{selectedLabel}</h2>
        {DAYS[selected.slice(5)] && (
          <p>
            <span className="td-chip">{DAYS[selected.slice(5)]}</span>
          </p>
        )}
        {selectedTasks.length ? (
          <div className="td-list">{selectedTasks.map(renderTask)}</div>
        ) : (
          <p className="td-header__sub">No schedule on this day.</p>
        )}
        {selected >= todayIso && <QuickAdd key={selected} date={selected} todayIso={todayIso} onAdded={onAdded} />}
      </section>
    </div>
  );
}
