import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "./api";
import { Dots } from "./Dots";
import { visitSeconds } from "./visit";
import "./lectures.css";

export const views = (n: any) =>
  n ? new Intl.NumberFormat("en", { notation: "compact" }).format(Number(n)) + " views on first lecture" : "";

export function Card({ p }: { p: any }) {
  // A saved course without a playlist yet still gets a card.
  return (
    <Link className="card" to={p.id ? `/courses/${p.course_id}?playlist=${p.id}${p.search ? "&search=" + encodeURIComponent(p.search) : ""}` : `/courses/${p.course_id}`} state={p.id ? { playlist: p } : undefined}>
      {p.thumbnail_url && <img src={p.thumbnail_url} alt="" loading="lazy" />}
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

/** The first two lines of cards, for any screen width. */
export function TwoRows({ list }: { list: any[] }) {
  const box = useRef<HTMLDivElement>(null);
  const [columns, setColumns] = useState(1);
  useLayoutEffect(() => {
    if (!box.current) return;
    const measure = () => box.current && setColumns(getComputedStyle(box.current).gridTemplateColumns.split(" ").length);
    measure();
    const watcher = new ResizeObserver(measure);
    watcher.observe(box.current);
    return () => watcher.disconnect();
  }, []);
  return <div className="book-row" ref={box}>{cards(list.slice(0, columns * 2))}</div>;
}

/** As many cards as fit on one line, optionally with a trailing link. */
export function OneRow({
  list,
  more,
  hideMore = false,
}: {
  list: any[];
  more: string;
  hideMore?: boolean;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const measure = () => setWidth(box.current?.clientWidth ?? 0);
    measure();
    const watcher = new ResizeObserver(measure);
    if (box.current) watcher.observe(box.current);
    return () => watcher.disconnect();
  }, []);
  // 200px per card plus a 14px gap; reserve room for trailing "See more" only when shown.
  const all = Math.floor((width + 14) / 214);
  const fit = hideMore
    ? Math.max(1, all)
    : list.length <= all
      ? list.length
      : Math.max(1, Math.floor((width - 96) / 214));
  return (
    <div className="one-row book-row" ref={box}>
      {cards(list.slice(0, fit))}
      {!hideMore && list.length > fit && (
        <Link className="one-row__more" to={more} aria-label="See more">
          See more →
        </Link>
      )}
    </div>
  );
}

/** Top of a "See all" page: the heading in the middle, the way back on the next line. */
export const SeeAllHead = ({ title }: { title: string }) => (
  <div className="see-all-head">
    <h1>{title}</h1>
    <Link className="pill alt sm" to="/courses">← Back to Courses</Link>
  </div>
);

/** Only for a book added during this visit. Always asks the server again: on opening the page and on returning to the tab. */
export function BookRow({ full = false }: { full?: boolean }) {
  const [data, setData] = useState<any>(null);
  useEffect(() => {
    let gone = false, timer: number | undefined, busy = false;
    const load = (retries: number) => {
      busy = true;
      api(`/book-playlists?within=${visitSeconds()}`)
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

  const head = full && <SeeAllHead title={data?.book ? `Because you saved “${data.book}”` : "Because you saved"} />;
  if (!data) return full ? <>{head}<p role="status">Looking for playlists about your latest book<Dots /></p></> : null;
  if (data.message) return <>{head}<p>Playlists for “{data.book}” are not available: {data.message}</p></>;
  if (!data.playlists?.length) return full ? <>{head}<p>Add a book to see playlists about it here.</p></> : null;
  return (
    <>
      {head || (
        <div className="courses-sec-head">
          <h2>Because you saved “{data.book}”</h2>
          <Link className="pill alt sm" to="/courses?see=book">
            See all
          </Link>
        </div>
      )}
      {full ? (
        <PlaylistCards list={data.playlists} />
      ) : (
        <OneRow list={data.playlists} more="/courses?see=book" hideMore />
      )}
    </>
  );
}