// PATH: StudyPath/frontend/src/TodoCalendar.tsx
import React, { useMemo, useState } from 'react';
import { HOLIDAYS, HOLIDAY_YEARS } from './holidays';
import type { TodoTask } from './Todos';

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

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
  onAdd,
  renderTask,
}: {
  tasks: TodoTask[];
  todayIso: string;
  onAdd: (date: string) => void;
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
    (_, i) => new Date(month.getFullYear(), month.getMonth(), 1 - month.getDay() + i),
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
      <div className="td-cal__bar">
        <h1>{month.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</h1>
        <div className="td-cal__nav">
          <button type="button" className="pill alt sm" aria-label="Previous year" onClick={() => shift(-12)}>«</button>
          <button type="button" className="pill alt sm" aria-label="Previous month" onClick={() => shift(-1)}>‹</button>
          <button type="button" className="pill alt sm" onClick={goToday}>Today</button>
          <button type="button" className="pill alt sm" aria-label="Next month" onClick={() => shift(1)}>›</button>
          <button type="button" className="pill alt sm" aria-label="Next year" onClick={() => shift(12)}>»</button>
        </div>
      </div>

      <div className="td-cal__grid">
        {WEEKDAYS.map(w => (
          <div key={w} className="td-cal__dow">{w}</div>
        ))}
        {days.map(d => {
          const iso = toIso(d);
          const holiday = HOLIDAYS[iso];
          const count = byDay.get(iso)?.length ?? 0;
          const classes = [
            'td-cal__day',
            d.getMonth() !== month.getMonth() && 'is-outside',
            (d.getDay() === 5 || d.getDay() === 6) && 'is-weekend',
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

      <p className="td-cal__note">
        {HOLIDAY_YEARS.includes(month.getFullYear())
          ? 'Bangladesh public holidays. * depends on moon sighting. Friday and Saturday are weekends.'
          : `Holidays for ${month.getFullYear()} have not been added yet.`}
      </p>

      <section className="td-cal__panel" aria-live="polite">
        <h2>{selectedLabel}</h2>
        {HOLIDAYS[selected] && (
          <p>
            <span className="td-chip td-chip--overdue">Holiday: {HOLIDAYS[selected]}</span>
          </p>
        )}
        {selectedTasks.length ? (
          <div className="td-list">{selectedTasks.map(renderTask)}</div>
        ) : (
          <p className="td-header__sub">No schedule on this day.</p>
        )}
        {selected >= todayIso && (
          <div className="td-action-bar" style={{ marginTop: 12 }}>
            <button type="button" className="pill td-create-btn" onClick={() => onAdd(selected)}>
              Add schedule on this day
            </button>
          </div>
        )}
      </section>
    </div>
  );
}
