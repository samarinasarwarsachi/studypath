import React from 'react';
import { api, useLoad } from './api';
import { Dropdown } from './Dropdown';
import { flattenFolders, type Folder } from './Folders';
import { L } from './shared';

export type Pick = { id: number | null; name: string; isNew: boolean };
export const emptyPick = (id: number | null = null): Pick => ({ id, name: '', isNew: false });
export const pickReady = (p: Pick) => (p.isNew ? !!p.name.trim() : p.id !== null);

/** Gives the folder id, creating the folder first when "new folder" was chosen. */
export async function resolveFolder(p: Pick, kind: "book" | "paper" = "book"): Promise<number> {
  if (!p.isNew) return p.id as number;
  const made = await api<{ id: number }>('/folders', { method: 'POST', body: { kind, name: p.name.trim(), parent_id: null } });
  return Number(made.id);
}

export function FolderPicker({ value, onChange, kind = "book" }: { value: Pick; onChange: (p: Pick) => void; kind?: "book" | "paper" }) {
  const [data] = useLoad(`/folders?kind=${kind}`);
  const folders: Folder[] = L(data);
  const options = [
    ...flattenFolders(folders).map(f => ({ value: String(f.id), label: f.name, indent: f.depth })),
    { value: 'new', label: '+ Create new folder' },
  ];
  return (
    <>
      <Dropdown label="Folder" placeholder="Choose a folder…" options={options}
        value={value.isNew ? 'new' : value.id === null ? '' : String(value.id)}
        onChange={v => onChange(v === 'new' ? { id: null, name: '', isNew: true } : emptyPick(Number(v)))} />
      {value.isNew && <input autoFocus maxLength={80} placeholder="New folder name" aria-label="New folder name"
        value={value.name} onChange={e => onChange({ ...value, name: e.target.value })} />}
    </>
  );
}