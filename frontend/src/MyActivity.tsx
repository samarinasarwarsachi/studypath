import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "./api";
import { Dots } from "./Dots";
import "./profile.css";

type Item = {
  type: "comment" | "question" | "answer" | "reply";
  question_id: number | null;
  id: number;
  body: string;
  created_at: string;
  video_id: string | null;
  playlist_id: number | null;
  course_id: number | null;
  course_title: string | null;
  video_title: string | null;
  is_reply: boolean;
  pending: boolean;
};
type Page = { items: Item[]; total: number; next_offset: number | null };

const TABS = [["all", "All"], ["comment", "Comments"], ["question", "Questions"], ["answer", "Answers"]] as const;

const dhakaParts = (date = new Date()) => {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Dhaka",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const value = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value || "";
  return { year: Number(value("year")), month: Number(value("month")), day: Number(value("day")) };
};

/** YYYY-MM-DD in Asia/Dhaka, for date inputs and quick presets. */
const dhakaIsoDay = (date = new Date()) => {
  const { year, month, day } = dhakaParts(date);
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
};

const daysAgoDhaka = (count: number) => {
  const { year, month, day } = dhakaParts();
  const shifted = new Date(Date.UTC(year, month - 1, day - count));
  return `${shifted.getUTCFullYear()}-${String(shifted.getUTCMonth() + 1).padStart(2, "0")}-${String(shifted.getUTCDate()).padStart(2, "0")}`;
};

const linkTo = (item: Item) => {
  if (!item.course_id || !item.playlist_id) return null;
  const params = new URLSearchParams({ playlist: String(item.playlist_id) });
  if (item.video_id) params.set("video", item.video_id);
  if (!item.pending) {
    // An answer or a reply to one is shown inside its question.
    if (item.question_id) params.set("question", String(item.question_id));
    if (item.type !== "question") params.set(item.type, String(item.id));
  }
  return `/courses/${item.course_id}?${params}`;
};

export function MyActivity() {
  const [type, setType] = useState<(typeof TABS)[number][0]>("all");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [page, setPage] = useState<Page | null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const request = useRef(0);
  const invalid = !!from && !!to && from > to;

  const load = useCallback((offset: number) => {
    const mine = ++request.current;
    const params = new URLSearchParams({ type, offset: String(offset) });
    if (from) params.set("from", from);
    if (to) params.set("to", to);
    setBusy(true);
    setError("");
    api(`/me/activity?${params}`)
      .then((next: Page) => {
        if (mine !== request.current) return; // an older filter answered late
        setPage((old) => (offset && old ? { ...next, items: [...old.items, ...next.items] } : next));
      })
      .catch((e: any) => mine === request.current && setError(e.message))
      .finally(() => mine === request.current && setBusy(false));
  }, [type, from, to]);

  useEffect(() => {
    setPage(null);
    if (invalid) { request.current++; setBusy(false); setError(""); return; }
    load(0);
  }, [load, invalid]);

  const preset = (start: string) => { setFrom(start); setTo(start ? dhakaIsoDay() : ""); };
  const todayDhaka = dhakaIsoDay();
  const is7Days = from === daysAgoDhaka(6) && to === todayDhaka;
  const is30Days = from === daysAgoDhaka(29) && to === todayDhaka;
  const days = new Map<string, Item[]>();
  for (const item of page?.items ?? []) {
    const key = new Intl.DateTimeFormat("en-GB", {
      day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Dhaka",
    }).format(new Date(item.created_at));
    days.set(key, [...(days.get(key) ?? []), item]);
  }

  return (
    <section className="card activity" aria-label="My Activity">
      <header className="activity__head">
        <h2>My Activity</h2>
        {page && <span className="profile-count-pill">{page.total} item{page.total === 1 ? "" : "s"}</span>}
      </header>

      <div className="activity__filters">
        <div className="activity__tabs" role="group" aria-label="Type">
          {TABS.map(([value, label]) => (
            <button key={value} type="button" aria-pressed={type === value} onClick={() => setType(value)}>{label}</button>
          ))}
        </div>
        <div className="activity__dates">
          <label className="activity__datebox">
            <span>From</span>
            <input type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} />
          </label>
          <label className="activity__datebox">
            <span>To</span>
            <input type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} />
          </label>
          <button type="button" className={`activity__quick${is7Days ? " is-active" : ""}`} onClick={() => preset(daysAgoDhaka(6))}>Last 7 days</button>
          <button type="button" className={`activity__quick${is30Days ? " is-active" : ""}`} onClick={() => preset(daysAgoDhaka(29))}>Last 30 days</button>
          {(from || to) && <button type="button" className="activity__quick activity__clear" onClick={() => preset("")}>Clear</button>}
        </div>
      </div>

      {invalid && <p className="err" role="alert">"From" date must not be after "To" date.</p>}
      {error && (
        <p className="err" role="alert">
          {error} <button type="button" className="pill sm" onClick={() => load(page?.next_offset ?? 0)}>Retry</button>
        </p>
      )}
      {!busy && !error && page && page.items.length === 0 && (
        <p className="activity__empty">
          {from || to ? "Nothing in this date range." : "Your lecture comments, questions and answers will show up here."}
        </p>
      )}

      {[...days].map(([date, items]) => (
        <div key={date} className="activity__day">
          <h3>{date}</h3>
          <ul>
            {items.map((item) => {
              const to = linkTo(item);
              const content = (
                <>
                  <span className={`activity__tag is-${item.type}`}>
                    {item.type === "question" ? "Question" : item.type === "answer" ? "Answer" : item.is_reply ? "Reply" : "Comment"}
                  </span>
                  <span className="activity__main">
                    <b>{item.body}</b>
                    <small>
                      {[item.course_title, item.video_title].filter(Boolean).join(" › ") || "Lecture no longer available"}
                      {" · "}
                      {new Intl.DateTimeFormat([], {
                        hour: "numeric", minute: "2-digit", timeZone: "Asia/Dhaka",
                      }).format(new Date(item.created_at))}
                      {item.pending && " · Waiting to be checked"}
                    </small>
                  </span>
                  {to && <span className="activity__go">See details →</span>}
                </>
              );
              return (
                <li key={`${item.type}-${item.id}`}>
                  {to ? <Link to={to} className="activity__row">{content}</Link> : <div className="activity__row">{content}</div>}
                </li>
              );
            })}
          </ul>
        </div>
      ))}

      {busy && <p className="activity__empty" role="status">Loading<Dots /></p>}
      {!busy && !error && page?.next_offset != null && (
        <button type="button" className="pill alt sm activity__more" onClick={() => load(page.next_offset!)}>Load more</button>
      )}
    </section>
  );
}
