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

/** YYYY-MM-DD in the browser's own time zone. */
const isoDay = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;

const daysAgo = (count: number) => {
  const date = new Date();
  date.setDate(date.getDate() - count);
  return isoDay(date);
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

  const preset = (start: string) => { setFrom(start); setTo(start ? isoDay(new Date()) : ""); };
  const days = new Map<string, Item[]>();
  for (const item of page?.items ?? []) {
    const key = new Date(item.created_at).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" });
    days.set(key, [...(days.get(key) ?? []), item]);
  }

  return (
    <section className="card activity" aria-label="My Activity">
      <header className="activity__head">
        <h2>My Activity</h2>
        {page && <small>{page.total} item{page.total === 1 ? "" : "s"}</small>}
      </header>

      <div className="activity__filters">
        <div className="activity__tabs" role="group" aria-label="Type">
          {TABS.map(([value, label]) => (
            <button key={value} type="button" aria-pressed={type === value} onClick={() => setType(value)}>{label}</button>
          ))}
        </div>
        <div className="activity__dates">
          <label>From <input type="date" value={from} max={to || undefined} onChange={(e) => setFrom(e.target.value)} /></label>
          <label>To <input type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} /></label>
          <button type="button" className="activity__quick" onClick={() => preset(daysAgo(6))}>Last 7 days</button>
          <button type="button" className="activity__quick" onClick={() => preset(daysAgo(29))}>Last 30 days</button>
          {(from || to) && <button type="button" className="activity__quick" onClick={() => preset("")}>Clear</button>}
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
                      {new Date(item.created_at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}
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
