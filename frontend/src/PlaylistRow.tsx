import React, { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "./api";
import "./lectures.css";

export const views = (n: any) =>
  n ? new Intl.NumberFormat("en", { notation: "compact" }).format(Number(n)) + " views on first lecture" : "";

function Card({ p }: { p: any }) {
  // A saved course without a playlist yet still gets a card.
  return (
    <Link className="card" to={p.id ? `/courses/${p.course_id}?playlist=${p.id}` : `/courses/${p.course_id}`}>
      {p.thumbnail_url && <img src={p.thumbnail_url} alt="" />}
      <b>{p.title || p.course_title}</b>
      <small>{p.creator}</small>
      <small>{views(p.view_count)}</small>
    </Link>
  );
}

const cards = (list: any[]) => list.map((p) => <Card key={p.id || "course-" + p.course_id} p={p} />);

export function PlaylistCards({ list }: { list: any[] }) {
  return <div className="book-row">{cards(list)}</div>;
}

/** As many cards as fit on one line, then an arrow to the full list. */
export function OneRow({ list, more }: { list: any[]; more: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const measure = () => setWidth(box.current?.clientWidth ?? 0);
    measure();
    const watcher = new ResizeObserver(measure);
    if (box.current) watcher.observe(box.current);
    return () => watcher.disconnect();
  }, []);
  // 200px per card plus a 14px gap; keep room for the arrow when not everything fits.
  const all = Math.floor((width + 14) / 214);
  const fit = list.length <= all ? list.length : Math.max(1, Math.floor((width - 96) / 214));
  return (
    <div className="one-row book-row" ref={box}>
      {cards(list.slice(0, fit))}
      {list.length > fit && (
        <Link className="one-row__more" to={more} aria-label="See more">
          See more →
        </Link>
      )}
    </div>
  );
}

/** Always asks the server again: on opening the page and on returning to the tab. */
export function BookRow({ full = false }: { full?: boolean }) {
  const [data, setData] = useState<any>(null);
  useEffect(() => {
    let gone = false, timer: number | undefined, busy = false;
    const load = (retries: number) => {
      busy = true;
      api("/book-playlists")
        .then((r: any) => { busy = false; if (!gone) setData(r); })
        .catch(() => {
          busy = false;
          // The first search for a new book can be slow; the server keeps working, so ask again.
          if (gone) return;
          if (retries > 0) timer = window.setTimeout(() => load(retries - 1), 5000);
          else setData({ book: null, playlists: [] });
        });
    };
    const back = () => document.visibilityState === "visible" && !busy && load(0);
    load(3);
    document.addEventListener("visibilitychange", back);
    return () => { gone = true; window.clearTimeout(timer); document.removeEventListener("visibilitychange", back); };
  }, []);

  if (!data) return <p role="status">Looking for playlists about your latest book…</p>;
  if (data.message) return <p>Playlists for “{data.book}” are not available: {data.message}</p>;
  if (!data.playlists?.length) return null;
  return (
    <>
      <h2>Because you saved “{data.book}”</h2>
      {full ? <PlaylistCards list={data.playlists} /> : <OneRow list={data.playlists} more="/courses?see=book" />}
    </>
  );
}
