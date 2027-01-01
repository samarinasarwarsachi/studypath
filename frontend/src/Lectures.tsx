import React, { useEffect, useRef, useState } from "react";
import { api } from "./api";
import Discussion from "./Discussion";
import { Dots } from "./Dots";
import "./lectures.css";

type Lecture = { video_id: string; title: string; completed: boolean; position_seconds: number };

let youtubeApi: Promise<any> | undefined;
const loadYouTube = () =>
  (youtubeApi ??= new Promise((resolve, reject) => {
    const w = window as any;
    if (w.YT?.Player) return resolve(w.YT);
    w.onYouTubeIframeAPIReady = () => resolve(w.YT);
    const script = document.createElement("script");
    script.src = "https://www.youtube.com/iframe_api";
    script.onerror = () => { youtubeApi = undefined; script.remove(); reject(new Error("failed")); };
    document.head.appendChild(script);
  }));

export default function Lectures({
  playlistId,
  onCount,
  search,
  video,
  question,
  comment,
  target,
}: {
  playlistId: number;
  onCount?: (count: number) => void;
  /** Opened from a search: list only its matching videos. */
  search?: string | null;
  /** Opened from a link: show this lecture and this question. */
  video?: string | null;
  question?: number | null;
  /** Opened from a notification: show this comment. */
  comment?: number | null;
  /** Opened from My Activity: the answer or reply to show, e.g. "answer-12". */
  target?: string | null;
}) {
  const [list, setList] = useState<Lecture[] | null>(null);
  const [current, setCurrent] = useState<string | null>(null);
  const [error, setError] = useState("");
  const box = useRef<HTMLDivElement>(null);
  const items = useRef<Lecture[]>([]);
  items.current = list ?? [];

  useEffect(() => {
    let active = true;
    setList(null); setCurrent(null); setError("");
    void loadYouTube().catch(() => {}); // the player loads together with the list
    api(`/playlists/${playlistId}/lectures${search ? "?search=" + encodeURIComponent(search) : ""}`)
      .then((r: any) => {
        if (!active) return;
        setList(r.lectures);
        setCurrent(r.lectures.some((l: Lecture) => l.video_id === video) ? video! : r.resume);
        onCount?.(Array.isArray(r.lectures) ? r.lectures.length : 0);
      })
      .catch((e: any) => active && setError(e.message));
    return () => { active = false; };
  }, [playlistId, onCount, search]);

  useEffect(() => {
    if (video && items.current.some((l) => l.video_id === video)) setCurrent(video);
  }, [video]);

  const save = (videoId: string, change: { completed?: boolean; position_seconds?: number }) => {
    setList((old) => old && old.map((l) => (l.video_id === videoId ? { ...l, ...change } : l)));
    api(`/playlists/${playlistId}/lectures/${encodeURIComponent(videoId)}/progress`, { method: "PUT", body: change })
      .catch((e: any) => setError("Progress was not saved. " + e.message));
  };

  useEffect(() => {
    if (!current || !box.current) return;
    let player: any, timer: number | undefined, gone = false;
    const host = box.current.appendChild(document.createElement("div"));
    const position = () => Math.floor(player?.getCurrentTime?.() ?? 0);
    const remember = () => { const s = position(); if (s > 5) save(current, { position_seconds: s }); };
    loadYouTube()
      .then((YT) => {
        if (gone) return;
        const lecture = items.current.find((l) => l.video_id === current);
        player = new YT.Player(host, {
          host: "https://www.youtube-nocookie.com",
          videoId: current,
          width: "100%",
          height: "100%",
          playerVars: { start: lecture && !lecture.completed ? lecture.position_seconds : 0, rel: 0, playsinline: 1 },
          events: {
            onStateChange: (e: any) => {
              window.clearInterval(timer);
              if (e.data === YT.PlayerState.PLAYING) {
                save(current, {});
                timer = window.setInterval(remember, 20000);
              }
              else if (e.data === YT.PlayerState.PAUSED) remember();
              else if (e.data === YT.PlayerState.ENDED) save(current, { completed: true, position_seconds: 0 });
            },
          },
        });
      })
      .catch(() => setError("The video player could not load. Check your connection and reload."));
    return () => {
      gone = true;
      window.clearInterval(timer);
      player?.destroy?.();
      box.current?.replaceChildren();
    };
  }, [current, playlistId]);

  if (error && !list) return <p className="err">{error}</p>;
  if (!list) return <p role="status">Loading lectures<Dots /></p>;
  if (!list.length) return <p>No playable lectures in this playlist. Choose another one.</p>;

  const index = list.findIndex((l) => l.video_id === current);
  const lecture = list[index];

  return (
    <section className="lectures">
            {/* Left column: transparent box aligned to video + title + buttons on the right */}
      <div className="lectures__side">
        <div className="lectures__side-box">
          <ol>
            {list.map((l, idx) => (
              <li key={l.video_id}>
                <button aria-current={l.video_id === current} onClick={() => setCurrent(l.video_id)}>
                  <span className="lectures__check" aria-label={l.completed ? "Completed" : undefined}>
                    {l.completed ? "✓" : ""}
                  </span>
                  <img
                    className="lectures__thumb"
                    src={`https://i.ytimg.com/vi/${encodeURIComponent(l.video_id)}/mqdefault.jpg`}
                    alt=""
                    loading="lazy"
                    onError={(e) => { e.currentTarget.style.display = "none"; }}
                  />
                  <span className="lectures__name">{idx + 1}. {l.title}</span>
                </button>
              </li>
            ))}
          </ol>
        </div>
      </div>

      {/* Right column: smaller YouTube player + lecture controls */}
      <div className="lectures__main">
        <div className="lectures__player" ref={box} />
        {lecture && <h3>{lecture.title}</h3>}
        {error && <p className="err">{error}</p>}
        <div className="lectures__actions">
          {index > 0 && <button className="pill alt sm" onClick={() => setCurrent(list[index - 1].video_id)}>Previous</button>}
          {lecture && (
            <button className="pill sm" onClick={() => save(lecture.video_id, { completed: !lecture.completed })}>
              {lecture.completed ? "Mark as not completed" : "Mark as completed"}
            </button>
          )}
          {index >= 0 && index < list.length - 1 && <button className="pill alt sm" onClick={() => setCurrent(list[index + 1].video_id)}>Next</button>}
        </div>
      </div>

      {current && (
        <div className="lectures__talk">
          <Discussion key={current} playlistId={playlistId} videoId={current} focus={question} commentFocus={comment} target={target} />
        </div>
      )}
      <small className="lectures__legal">
        Videos and playlist details come from YouTube. <a href="https://www.youtube.com/t/terms" target="_blank" rel="noreferrer">YouTube Terms</a> and{" "}
        <a href="https://policies.google.com/privacy" target="_blank" rel="noreferrer">Google Privacy Policy</a> apply.
      </small>
    </section>
  );
}