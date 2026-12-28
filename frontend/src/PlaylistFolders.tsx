// Student-named folders of saved playlists: the "Add to Collection" dialog and the collection list.
import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { api } from "./api";
import { Card } from "./PlaylistRow";
import { Icon } from "./icons";
import { Modal } from "./shared";
import { FolderGlyph } from "./Folders";
import { Dropdown } from "./Dropdown";
import "./books.css";
import "./playlist-folders.css";

type Folder = { id: number; name: string; playlists: any[] };
const NEW = "new";

function useFolders() {
  const [folders, setFolders] = useState<Folder[] | null>(null);
  const [error, setError] = useState("");
  const load = () =>
    api("/playlist-folders")
      .then((r: any) => { setFolders(r); setError(""); })
      .catch((e: any) => setError(e.message));
  useEffect(() => { void load(); }, []);
  return { folders, error, setError, load };
}

/** Body of the dialog; the page wraps it in its usual Modal. */
export function SaveToFolder({
  playlistId,
  onClose,
  onChanged,
}: {
  playlistId: number;
  onClose: () => void;
  onChanged: (message: string) => void;
}) {
  const { folders, error, setError, load } = useFolders();
  const [choice, setChoice] = useState<number | typeof NEW | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);

  const holds = (f: Folder) => f.playlists.some((p) => Number(p.id) === Number(playlistId));
  const picked = folders?.find((f) => f.id === choice);
  const ready = choice === NEW ? !!name.trim() : !!picked && !holds(picked);

  const pick = (next: number | typeof NEW) => {
    setChoice(next);
    setError("");
  };

  const save = async () => {
    if (!ready || busy) return;
    setBusy(true);
    setError("");
    try {
      let folder: { id: number; name: string } = picked!;
      if (choice === NEW) {
        folder = await api<{ id: number; name: string }>("/playlist-folders", { method: "POST", body: { name: name.trim() } });
        // If saving fails below, the new folder stays selected for another try.
        await load();
        setChoice(folder.id);
      }
      await api(`/playlist-folders/${folder.id}/playlists/${playlistId}`, { method: "PUT" });
      onChanged(`Saved to “${folder.name}”.`);
      onClose();
    } catch (x: any) {
      setError(x.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <h3>Save to Courses</h3>

      <Dropdown
        label="Folder"
        placeholder="Choose a folder…"
        disabled={!folders || busy}
        value={choice === null ? "" : String(choice)}
        options={[
          ...(folders ?? []).map((f) => ({ value: String(f.id), label: holds(f) ? `${f.name} (already saved)` : f.name })),
          { value: NEW, label: "+ Create new folder" },
        ]}
        onChange={(value) => pick(value === NEW ? NEW : Number(value))}
      />

      {choice === NEW && (
        <input
          autoFocus
          maxLength={60}
          placeholder="Folder name"
          aria-label="Folder name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && void save()}
        />
      )}

      {error && <p className="err" role="alert">{error}</p>}

      <button type="button" className="pill sm" disabled={!ready || busy} onClick={() => void save()}>
        {busy ? "Saving…" : "Save to Courses"}
      </button>{" "}
      <button type="button" className="pill alt sm" onClick={onClose}>Cancel</button>
    </>
  );
}

/** "+ Add to Collection", or "Remove" (after a Yes/No question) once the playlist is saved. */
export function CollectionButton({
  playlistId,
  playlistTitle,
  onChanged,
}: {
  playlistId: number;
  playlistTitle: string;
  onChanged: (message: string) => void;
}) {
  const { folders, error, setError, load } = useFolders();
  const [dialog, setDialog] = useState<"save" | "remove" | null>(null);
  const [busy, setBusy] = useState(false);

  if (error && !folders) return <p className="err">{error}</p>;
  if (!folders) return null;

  const savedIn = folders.filter((f) => f.playlists.some((p) => Number(p.id) === Number(playlistId)));
  const names = savedIn.map((f) => `“${f.name}”`).join(", ");
  const close = () => { setDialog(null); setError(""); };

  const remove = async () => {
    setBusy(true);
    try {
      for (const f of savedIn) await api(`/playlist-folders/${f.id}/playlists/${playlistId}`, { method: "DELETE" });
      await load();
      setDialog(null);
      onChanged(`Removed from ${names}.`);
    } catch (x: any) {
      setError(x.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <button type="button" className="pill sm" onClick={() => setDialog(savedIn.length ? "remove" : "save")}>
        {savedIn.length ? "Remove" : "+ Add to Collection"}
      </button>

      {dialog === "save" && (
        <Modal onClose={close} label="Save to Courses">
          <SaveToFolder
            playlistId={playlistId}
            onClose={close}
            onChanged={(message) => { void load(); onChanged(message); }}
          />
        </Modal>
      )}

      {dialog === "remove" && (
        <Modal onClose={close} label="Remove from collection">
          <h3>Remove from {names}?</h3>
          <p>“{playlistTitle}” will be removed.</p>
          {error && <p className="err" role="alert">{error}</p>}
          <button type="button" className="pill sm" disabled={busy} onClick={() => void remove()}>Yes</button>{" "}
          <button type="button" className="pill alt sm" disabled={busy} onClick={close}>No</button>
        </Modal>
      )}
    </>
  );
}

const SORTS = [
  { value: "added", label: "Recently added" },
  { value: "title", label: "Title A–Z" },
  { value: "creator", label: "Channel A–Z" },
];

/** One opened folder: the same search, All/Favourites and sort bar as Books. */
function FolderView({ folder, reload, onBack, onExplore }: { folder: Folder; reload: () => Promise<unknown>; onBack: () => void; onExplore: () => void }) {
  const [text, setText] = useState("");
  const [filter, setFilter] = useState<"all" | "fav">("all");
  const [sort, setSort] = useState("added");
  const [error, setError] = useState("");

  const all = folder.playlists;
  const favourites = all.filter((p) => p.is_favorite);
  const needle = text.trim().toLowerCase();
  let shown = (filter === "fav" ? favourites : all)
    .filter((p) => `${p.title} ${p.creator}`.toLowerCase().includes(needle));
  // The server sends the oldest first.
  if (sort === "added") shown = [...shown].reverse();
  else shown = [...shown].sort((a, b) => String(a[sort]).localeCompare(String(b[sort])));

  const star = (p: any) =>
    api(`/playlist-folders/${folder.id}/playlists/${p.id}`, { method: "PATCH", body: { favorite: !p.is_favorite } })
      .then(() => { setError(""); return reload(); })
      .catch((e: any) => setError(e.message));

  return (
    <>
      <div className="page-hero fd-hero">
        <div className="fd-hero__lead">
          <button type="button" className="fd-hero__back" onClick={onBack}>← Back</button>
          <span className="fd-icon fd-icon--lg collection-icon" aria-hidden="true"><FolderGlyph size={24} /></span>
          <div className="page-hero__info">
            <h1>{folder.name}</h1>
            <p>{all.length} playlist{all.length === 1 ? "" : "s"}</p>
          </div>
        </div>
        <div className="fd-hero__acts">
          <button type="button" className="pill sm" onClick={onExplore}>+ Explore more courses</button>
        </div>
      </div>

      <div className="bk-toolbar">
        <div className="search bk-search">
          <input aria-label="Filter playlists in this folder" placeholder="Search playlists in this folder…" value={text} onChange={(e) => setText(e.target.value)} />
          {text ? (
            <button type="button" className="search-clear" aria-label="Clear search" onClick={() => setText("")}>×</button>
          ) : (
            <span aria-hidden="true"><Icon n="search" s={17} /></span>
          )}
        </div>
        <div className="bk-toolbar__controls">
          <div className="bk-seg" role="group" aria-label="Filter playlists">
            <button type="button" aria-pressed={filter === "all"} className={filter === "all" ? "on" : ""} onClick={() => setFilter("all")}>All<i>{all.length}</i></button>
            <button type="button" aria-pressed={filter === "fav"} className={filter === "fav" ? "on" : ""} onClick={() => setFilter("fav")}>Favourites<i>{favourites.length}</i></button>
          </div>
          <Dropdown variant="pill" className="bk-sort" label="Sort" value={sort} options={SORTS} onChange={setSort} />
        </div>
      </div>

      {error && <p className="err" role="alert">{error}</p>}
      {shown.length ? (
        <div className="book-row">
          {shown.map((p) => (
            <div key={p.id} className="collection-card">
              <Card p={p} />
              <button type="button" className={`bk-star${p.is_favorite ? " on" : ""}`} aria-pressed={!!p.is_favorite}
                aria-label={p.is_favorite ? "Remove from favourites" : "Add to favourites"} onClick={() => void star(p)}>
                {p.is_favorite ? "★" : "☆"}
              </button>
            </div>
          ))}
        </div>
      ) : (
        <p>{needle ? "No matching playlists." : filter === "fav" ? "No favourites yet." : "No playlists in this folder."}</p>
      )}
    </>
  );
}

/** Playlists matching the folder's name, each with a button to add it to this folder. */
function ExploreFolder({ folder, reload, onBack }: { folder: Folder; reload: () => Promise<unknown>; onBack: () => void }) {
  const [text, setText] = useState(folder.name);
  const [term, setTerm] = useState(folder.name);
  const [found, setFound] = useState<any[] | null>(null);
  const [error, setError] = useState("");
  const [adding, setAdding] = useState<number | null>(null);
  const asked = useRef("");

  useEffect(() => {
    // Ask once per term: a new subject uses one of the student's daily searches.
    if (asked.current === term) return;
    asked.current = term;
    setFound(null);
    setError("");
    (async () => {
      const r = await api<{ courseId: number; topic?: string | null }>("/courses/discover", { method: "POST", body: { q: term } });
      const course = await api<{ playlists?: any[] }>("/courses/" + r.courseId);
      const list = (course.playlists ?? [])
        .filter((p) => !p.unavailable && p.youtube_playlist_id && (r.topic ? p.topics?.includes(r.topic) : p.is_main !== false))
        .map((p) => ({ ...p, course_id: r.courseId }));
      if (asked.current === term) setFound(list);
    })().catch((e: any) => { if (asked.current === term) { setError(e.message); setFound([]); } });
  }, [term]);

  const add = async (p: any) => {
    setAdding(p.id);
    try {
      await api(`/playlist-folders/${folder.id}/playlists/${p.id}`, { method: "PUT" });
      await reload();
      setError("");
    } catch (e: any) {
      setError(e.message);
    } finally {
      setAdding(null);
    }
  };

  return (
    <>
      <div className="page-hero fd-hero">
        <div className="fd-hero__lead">
          <button type="button" className="fd-hero__back" onClick={onBack}>← Back</button>
          <div className="page-hero__info">
            <h1>Explore more courses</h1>
            <p>Add playlists to “{folder.name}”</p>
          </div>
        </div>
      </div>

      <form className="bk-toolbar" onSubmit={(e) => { e.preventDefault(); if (text.trim()) setTerm(text.trim()); }}>
        <div className="search bk-search">
          <input aria-label="Subject" value={text} onChange={(e) => setText(e.target.value)} />
          <span aria-hidden="true"><Icon n="search" s={17} /></span>
        </div>
      </form>

      {error && <p className="err" role="alert">{error}</p>}
      {!found ? (
        <p role="status">Finding playlists for “{term}”…</p>
      ) : (
        <div className="book-row">
          {found.map((p) => {
            const added = folder.playlists.some((x) => Number(x.id) === Number(p.id));
            return (
              <div key={p.id} className="explore-card">
                <Card p={p} />
                <button type="button" className={`pill sm${added ? " alt" : ""}`} disabled={added || adding !== null} onClick={() => void add(p)}>
                  {added ? "✓ Added" : adding === p.id ? "Adding…" : "+ Add"}
                </button>
              </div>
            );
          })}
          {!found.length && !error && <p>No playlists found for “{term}”.</p>}
        </div>
      )}
    </>
  );
}

/** Folder tiles side by side (same look as Books); a folder's playlists show only after opening it. */
export function CollectionFolders({ oneRow = false }: { oneRow?: boolean }) {
  const { folders, error, load } = useFolders();
  const [params, setParams] = useSearchParams();
  const [grid, setGrid] = useState<HTMLDivElement | null>(null);
  const [columns, setColumns] = useState(0);
  // With oneRow, count how many tiles the grid fits on one line, again whenever it resizes.
  useLayoutEffect(() => {
    if (!oneRow || !grid) return;
    const measure = () => setColumns(getComputedStyle(grid).gridTemplateColumns.split(" ").length);
    measure();
    const watcher = new ResizeObserver(measure);
    watcher.observe(grid);
    return () => watcher.disconnect();
  }, [oneRow, grid]);

  // The one-line version draws its own heading, so "See all" can sit beside it.
  const titled = (body: React.ReactNode, more = false) =>
    !oneRow ? (
      <>{body}</>
    ) : (
      <>
        {more ? (
          <div className="courses-sec-head">
            <h2>My Personal Collection</h2>
            <Link className="pill alt sm" to="/courses?see=saved">See all</Link>
          </div>
        ) : (
          <h2>My Personal Collection</h2>
        )}
        {body}
      </>
    );

  if (error) return titled(<p className="err">{error}</p>);
  if (!folders) return titled(<p role="status">Loading your collection…</p>);

  if (!folders.length)
    return titled(
      <div className="card c">
        <p>Your collection is empty. Open a playlist and choose “+ Add to Collection”.</p>
      </div>
    );

  const open = folders.find((f) => String(f.id) === params.get("collection"));
  const go = (id: number | null, explore = false) => {
    const next = new URLSearchParams(params);
    if (id === null) next.delete("collection");
    else next.set("collection", String(id));
    if (explore) next.set("explore", "1");
    else next.delete("explore");
    setParams(next);
    window.scrollTo(0, 0);
  };

  if (open && params.get("explore"))
    return <ExploreFolder key={open.id} folder={open} reload={load} onBack={() => go(open.id)} />;
  if (open)
    return <FolderView key={open.id} folder={open} reload={load} onBack={() => go(null)} onExplore={() => go(open.id, true)} />;

  const shown = oneRow && columns ? folders.slice(0, columns) : folders;
  return titled(
    <div className="fd-section">
      <div className="fd-grid" ref={setGrid}>
        {shown.map((f) => (
          <div key={f.id} className="fd-tile fd-tile--muted">
            <button type="button" className="fd-tile__open" onClick={() => go(f.id)}>
              <span className="fd-icon collection-icon" aria-hidden="true"><FolderGlyph /></span>
              <span className="fd-meta">
                <span className="fd-name">{f.name}</span>
                <span className="fd-count">{f.playlists.length} playlist{f.playlists.length === 1 ? "" : "s"}</span>
              </span>
            </button>
          </div>
        ))}
      </div>
    </div>,
    shown.length < folders.length
  );
}