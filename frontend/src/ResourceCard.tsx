// PATH: StudyPath/frontend/src/ResourceCard.tsx  (new file)
import React, { useState } from 'react';
import { Dots } from './Dots';
import { api } from './api';
import { ActionMenu } from './Dropdown';
import { dragProps } from './Folders';
import { Err, Modal, askConfirm, msgOf, prefetchMyFile } from './shared';

/* ONE card design for both Books and Research papers, so the two pages always look the same.
   Left: title, small info line, chips.   Right: ☆ star, Open & read, Details, and the "⋯" menu (Edit / Delete). */

export type FileStatus = 'ready' | 'quarantined' | null;

export function ResourceCard({ id, title, meta, where, chips, hasFile, fileStatus, favourite, onFavourite, onRead, onDetails, onEdit, onDelete }: {
  id: number; title: string; meta?: string; where?: React.ReactNode; chips?: React.ReactNode;
  hasFile: boolean; fileStatus: FileStatus; favourite: boolean;
  onFavourite: () => void; onRead: () => void; onDetails: () => void; onEdit: () => void; onDelete: () => void;
}) {
  const ready = hasFile && fileStatus === 'ready';
  return (
    <div className="rp card" {...dragProps({ t: 'item', id })}>
      <div className="rp-main">
        <div className="rp-title"><b>{title}</b></div>
        {meta && <div className="rp-meta">{meta}</div>}
        <div className="rp-chips">
          {where}
          {hasFile && <span className={`badge${ready ? ' ready' : ''}`}>
            {ready ? '📎 File available' : fileStatus === 'quarantined' ? '📎 Legacy file unavailable' : '📎 File unavailable'}
          </span>}
          {chips}
        </div>
      </div>
      <div className="rp-side">
        <button className={'star' + (favourite ? ' on' : '')} aria-pressed={favourite} aria-label={favourite ? 'Remove from favourites' : 'Add to favourites'}
          title={favourite ? 'Remove from favourites' : 'Add to favourites'} onClick={onFavourite}>{favourite ? '★' : '☆'}</button>
        {ready && <button className="pill sm" onClick={onRead} onMouseEnter={() => prefetchMyFile(id)} onFocus={() => prefetchMyFile(id)} onTouchStart={() => prefetchMyFile(id)}
          aria-label={`Open and read ${title}`}>📖 Open &amp; read</button>}
        <button className="pill alt sm" onClick={onDetails}>Details</button>
        <ActionMenu name={title} actions={[{ label: 'Edit name', onClick: onEdit }, { label: 'Delete', onClick: onDelete, danger: true }]} />
      </div>
    </div>
  );
}

/* ---------- Edit name (my own name for a book or paper; other members still see the shared title) ---------- */
export function RenameItem({ id, title, noun, onClose, onDone }: { id: number; title: string; noun: 'book' | 'paper'; onClose: () => void; onDone: () => void }) {
  const [name, setName] = useState(title), [err, setErr] = useState(''), [busy, setBusy] = useState(false);
  const save = async () => {
    const clean = name.trim().replace(/\s+/g, ' ');
    if (!clean) return setErr('Name is required');
    if (clean === title) return onClose();
    setBusy(true); setErr('');
    try { await api('/items/' + id, { method: 'PATCH', body: { title: clean } }); onDone(); onClose(); } catch (e) { setErr(msgOf(e)); }
    setBusy(false);
  };
  return (
    <Modal onClose={onClose} label="Edit name">
      <h3>Edit name</h3>
      <input autoFocus value={name} maxLength={300} aria-label={`Name of this ${noun}`} onChange={e => setName(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') save(); }} />
      <Err e={err} />
      <button className="pill" style={{ width: '100%' }} disabled={busy} onClick={save}>{busy ? <span>Saving<Dots /></span> : 'Save name'}</button>
    </Modal>
  );
}

/** Delete from the card menu: the item goes, and so does its stored file (nothing is left behind). Returns false if the user said no. */
export async function deleteItem(it: { id: number; title: string; has_file: boolean; file_id: number | string | null }): Promise<boolean> {
  const ok = await askConfirm({
    title: `Delete "${it.title}"?`,
    message: it.file_id
      ? 'Its stored file is deleted too. This cannot be undone.'
      : 'This item will be removed from your library.',
    confirmLabel: 'Delete',
    danger: true,
  });
  if (!ok) return false;
  if (it.file_id) {
    if (it.has_file) await api(`/items/${it.id}/file`, { method: 'DELETE' });
    // A file that someone else shared with me and I could not copy is not mine to delete; unlinking it above is enough.
    try { await api(`/storage/files/${it.file_id}`, { method: 'DELETE' }); } catch { /* not my file, or already gone */ }
  }
  await api('/items/' + it.id, { method: 'DELETE' });
  return true;
}