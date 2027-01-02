// Student-named folders of saved playlists: the "Add to Collection" dialog and the collection list.
import React, { useEffect, useLayoutEffect, useState } from "react";
import { createPortal } from "react-dom";
import { Link, useSearchParams } from "react-router-dom";
import { api, peek, remember } from "./api";
import { Dots } from "./Dots";
import { Card } from "./PlaylistRow";
import { Icon } from "./icons";
import { Modal } from "./shared";
import { FolderGlyph } from "./Folders";
import { ActionMenu, Dropdown } from "./Dropdown";
import "./books.css";
import "./playlist-folders.css";

type Folder = { id: number; name: string; playlists: any[] };
const NEW = "new";

// Starts from the folders already loaded, so coming back shows them at once; they are refreshed in the background.
function useFolders() {
  const [folders, setFolders] = useState<Folder[] | null>(() => peek("/playlist-folders") ?? null);
  const [error, setError] = useState("");
  const load = () =>
    api("/playlist-folders")
      .then((r: any) => { remember("/playlist-folders", r); setFolders(r); setError(""); })
      .catch((e: any) => setError(e.message));
  useEffect(() => { void load(); }, []);
  return { folders, error, setError, load };
}

/** Body of the dialog; the page wraps it in its usual Modal. */
export function SaveToFolder({
  playlistId,
  search,
  onClose,
  onChanged,
}: {
  playlistId: number;
  /** Opened from a search: saved under this name, with only its matching videos. */
  search?: string | null;
  onClose: () => void;
  onChanged: (message: string) => void;
}) {
  const { folders, error, setError, load } = useFolders();
  const [choice, setChoice] = useState<number | typeof NEW | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);

  const inside = (f: Folder) => f.playlists.find((p) => Number(p.id) === Number(playlistId));
  // The whole playlist can be replaced by the one from this search.
  const holds = (f: Folder) => !!inside(f) && !(search && !inside(f).search);
  const label = (f: Folder) =>
    holds(f) ? `${f.name} (already saved${inside(f).search ? ` as “${inside(f).search}”` : ""})`
      : inside(f) ? `${f.name} (replaces the whole playlist)` : f.name;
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
      await api(`/playlist-folders/${folder.id}/playlists/${playlistId}`, { method: "PUT", body: { search: search || undefined } });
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
          ...(folders ?? []).map((f) => ({ value: String(f.id), label: label(f) })),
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
        {busy ? <span>Saving<Dots /></span> : "Save to Courses"}
      </button>{" "}
      <button type="button" className="pill alt sm" onClick={onClose}>Cancel</button>
    </>
  );
}

/** "+ Add to Collection", or "Remove" (after a Yes/No question) once the playlist is saved. */
export function CollectionButton({
  playlistId,
  playlistTitle,
  search,
  removeSlot,
  onChanged,
}: {
  playlistId: number;
  playlistTitle: string;
  search?: string | null;
  /** Where "Remove Playlist" is shown; "Add to Collection" stays where this component is. */
  removeSlot: HTMLElement | null;
  onChanged: (message: string) => void;
}) {
  const { folders, error, setError, load } = useFolders();
  const [dialog, setDialog] = useState<"save" | "remove" | null>(null);
  const [busy, setBusy] = useState(false);

  if (error && !folders) return <p className="err">{error}</p>;
  if (!folders) return null;

  const name = (search ?? "").toLowerCase();
  const savedIn = folders.filter((f) => f.playlists.some((p) => Number(p.id) === Number(playlistId) && (p.search ?? "").toLowerCase() === name));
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
      {savedIn.length ? removeSlot && createPortal(
        <button type="button" className="pill sm" onClick={() => setDialog("remove")}>Remove Playlist</button>,
        removeSlot,
      ) : (
        <button type="button" className="pill sm" onClick={() => setDialog("save")}>+ Add to Collection</button>
      )}

      {/* Drawn on the page itself: inside the blurred heading box a popup is cut off instead of centred on the screen. */}
      {dialog === "save" && createPortal(
        <Modal onClose={close} label="Save to Courses">
          <SaveToFolder
            playlistId={playlistId}
            search={search}
            onClose={close}
            onChanged={(message) => { void load(); onChanged(message); }}
          />
        </Modal>,
        document.body,
      )}

      {dialog === "remove" && createPortal(
        <Modal onClose={close} label="Remove from collection">
          <h3>Remove from {names}?</h3>
          <p>“{playlistTitle}” will be removed.</p>
          {error && <p className="err" role="alert">{error}</p>}
          <div className="remove-acts">
            <button type="button" className="pill danger sm" disabled={busy} onClick={() => void remove()}>Yes</button>
            <button type="button" className="pill alt sm" disabled={busy} onClick={close}>No</button>
          </div>
        </Modal>,
        document.body,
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
  const [removing, setRemoving] = useState<any>(null);
  const [busy, setBusy] = useState(false);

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

  const closeRemove = () => { setRemoving(null); setError(""); };
  const remove = async () => {
    setBusy(true);
    try {
      await api(`/playlist-folders/${folder.id}/playlists/${removing.id}`, { method: "DELETE" });
      await reload();
      closeRemove();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="page-hero fd-hero">
        <div className="fd-hero__lead">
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

      <div className="bk-toolbar collection-bar">
        <button type="button" className="pill sm nt-back-btn" onClick={onBack}>Back</button>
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

      {error && !removing && <p className="err" role="alert">{error}</p>}
      {shown.length ? (
        <div className="book-row">
          {shown.map((p) => (
            <div key={p.id} className="collection-card">
              <Card p={p} />
              <button type="button" className={`bk-star${p.is_favorite ? " on" : ""}`} aria-pressed={!!p.is_favorite}
                aria-label={p.is_favorite ? "Remove from favourites" : "Add to favourites"} onClick={() => void star(p)}>
                {p.is_favorite ? "★" : "☆"}
              </button>
              <div className="collection-card__menu">
                <ActionMenu name={p.title} actions={[{ label: "Remove", danger: true, onClick: () => setRemoving(p) }]} />
              </div>
            </div>
          ))}
        </div>
      ) : (
        <p>{needle ? "No matching playlists." : filter === "fav" ? "No favourites yet." : "No playlists in this folder."}</p>
      )}

      {removing && (
        <Modal onClose={closeRemove} label="Remove from folder">
          <h3>Remove from “{folder.name}”?</h3>
          <p>“{removing.title}” will be removed from this folder.</p>
          {error && <p className="err" role="alert">{error}</p>}
          <div className="remove-acts">
            <button type="button" className="pill danger sm" disabled={busy} onClick={() => void remove()}>Yes</button>
            <button type="button" className="pill alt sm" disabled={busy} onClick={closeRemove}>No</button>
          </div>
        </Modal>
      )}
    </>
  );
}

// Already loaded lists, so coming back to a folder does not load them again.
const explored = new Map<string, { playlists: any[]; at: number }>();
const EXPLORED_MS = 30 * 60 * 1000;

/** Playlists that fit the folder, each with a button to add it. The server chooses them from its name or its content. */
function ExploreFolder({ folder, reload, onBack }: { folder: Folder; reload: () => Promise<unknown>; onBack: () => void }) {
  const key = `${folder.id}|${folder.name}`;
  const loaded = explored.get(key);
  const [found, setFound] = useState<any[] | null>(loaded && Date.now() - loaded.at < EXPLORED_MS ? loaded.playlists : null);
  const [ready, setReady] = useState(true);
  const [error, setError] = useState("");
  const [adding, setAdding] = useState<number | null>(null);

  useEffect(() => {
    if (found) return;
    let active = true;
    api<{ ready: boolean; playlists: any[] }>(`/playlist-folders/${folder.id}/explore`)
      .then((r) => {
        if (r.playlists.length) explored.set(key, { playlists: r.playlists, at: Date.now() });
        if (active) { setReady(r.ready); setFound(r.playlists); }
      })
      .catch((e: any) => { if (active) { setError(e.message); setFound([]); } });
    return () => { active = false; };
  }, [key]);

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
          <div className="page-hero__info">
            <h1>{folder.name}</h1>
          </div>
        </div>
      </div>

      <div className="bk-toolbar collection-bar">
        <button type="button" className="pill sm nt-back-btn" onClick={onBack}>Back</button>
      </div>

      {error && <p className="err" role="alert">{error}</p>}
      {!found ? (
        <p role="status">Finding playlists<Dots /></p>
      ) : (
        <div className="book-row">
          {found.map((p) => {
            const added = folder.playlists.some((x) => Number(x.id) === Number(p.id));
            return (
              <div key={p.id} className="explore-card">
                <Card p={p} />
                <button type="button" className={`pill sm${added ? " alt" : ""}`} disabled={added || adding !== null} onClick={() => void add(p)}>
                  {added ? "✓ Added" : adding === p.id ? <span>Adding<Dots /></span> : "+ Add"}
                </button>
              </div>
            );
          })}
          {!found.length && !error && (
            <p>
              {!ready ? "No playlists to show yet. Please try again later."
                : folder.playlists.length ? "No more playlists found for this folder."
                  : "Save a playlist in this folder first, and similar ones will appear here."}
            </p>
          )}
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

  if (error && !folders) return titled(<p className="err">{error}</p>);
  if (!folders) return titled(<p role="status">Loading your collection<Dots /></p>);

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