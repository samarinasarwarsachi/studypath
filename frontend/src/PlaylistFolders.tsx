// Student-named folders of saved playlists: the "Add to Collection" dialog and the collection list.
import React, { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { api } from "./api";
import { PlaylistCards } from "./PlaylistRow";
import { Modal } from "./shared";
import { FolderGlyph } from "./Folders";
import { Dropdown } from "./Dropdown";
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

/** Folder tiles side by side (same look as Books); a folder's playlists show only after opening it. */
export function CollectionFolders() {
  const { folders, error } = useFolders();
  const [params, setParams] = useSearchParams();
  if (error) return <p className="err">{error}</p>;
  if (!folders) return <p role="status">Loading your collection…</p>;

  if (!folders.length)
    return (
      <div className="card c">
        <p>Your collection is empty. Open a playlist and choose “+ Add to Collection”.</p>
      </div>
    );

  const open = folders.find((f) => String(f.id) === params.get("collection"));
  const go = (id: number | null) => {
    const next = new URLSearchParams(params);
    if (id === null) next.delete("collection");
    else next.set("collection", String(id));
    setParams(next);
    window.scrollTo(0, 0);
  };

  if (open)
    return (
      <>
        <div className="page-hero fd-hero">
          <div className="fd-hero__lead">
            <button type="button" className="fd-hero__back" onClick={() => go(null)}>← Back</button>
            <span className="fd-icon fd-icon--lg collection-icon" aria-hidden="true"><FolderGlyph size={24} /></span>
            <div className="page-hero__info">
              <h1>{open.name}</h1>
              <p>{open.playlists.length} playlist{open.playlists.length === 1 ? "" : "s"}</p>
            </div>
          </div>
        </div>
        {open.playlists.length ? <PlaylistCards list={open.playlists} /> : <p>No playlists in this folder.</p>}
      </>
    );

  return (
    <div className="fd-section">
      <div className="fd-grid">
        {folders.map((f) => (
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
    </div>
  );
}
