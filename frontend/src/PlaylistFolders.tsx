// Student-named folders of saved playlists: the "Add to Collection" dialog and the collection list.
import React, { useEffect, useState } from "react";
import { api } from "./api";
import { OneRow, PlaylistCards } from "./PlaylistRow";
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
  const savedIn = folders?.filter(holds) ?? [];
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

  const remove = async (folder: Folder) => {
    setBusy(true);
    try {
      await api(`/playlist-folders/${folder.id}/playlists/${playlistId}`, { method: "DELETE" });
      await load();
      onChanged(`Removed from “${folder.name}”.`);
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

      {savedIn.map((f) => (
        <p key={f.id}>
          Saved in “{f.name}”{" "}
          <button type="button" className="pill alt sm" disabled={busy} onClick={() => void remove(f)}>Remove</button>
        </p>
      ))}
      {error && <p className="err" role="alert">{error}</p>}

      <button type="button" className="pill sm" disabled={!ready || busy} onClick={() => void save()}>
        {busy ? "Saving…" : "Save to Courses"}
      </button>{" "}
      <button type="button" className="pill alt sm" onClick={onClose}>Cancel</button>
    </>
  );
}

/** The student's folders, each with its saved playlists. */
export function CollectionFolders({ full = false }: { full?: boolean }) {
  const { folders, error } = useFolders();
  if (error) return <p className="err">{error}</p>;
  if (!folders) return <p role="status">Loading your collection…</p>;

  const show = (list: any[]) =>
    full ? <PlaylistCards list={list} /> : <OneRow list={list} more="/courses?see=saved" />;

  if (!folders.length)
    return (
      <div className="card c">
        <p>Your collection is empty. Open a playlist and choose “+ Add to Collection”.</p>
      </div>
    );

  return (
    <>
      {folders.map((f) => (
        <section key={f.id}>
          <h3>{f.name}</h3>
          {f.playlists.length ? show(f.playlists) : <p>No playlists in this folder.</p>}
        </section>
      ))}
    </>
  );
}
