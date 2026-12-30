import type { Editor } from '@tiptap/core';

export type NoteImageUrlState = 'available' | 'unavailable';
export type NoteImageResolutionState = NoteImageUrlState | 'error' | 'cancelled';

export type NoteImageUrlResponse =
  | { state: 'available'; url: string }
  | { state: 'unavailable' };

export type NoteImageResolution =
  | { state: 'available'; url: string }
  | { state: Exclude<NoteImageResolutionState, 'available'> };

// Signed-URL requests can briefly fail while the API or storage edge is waking
// up. Retry those transport errors so a transient hiccup does not hide a saved
// image for the rest of the editor session.
export const NOTE_IMAGE_POLL_ATTEMPTS = 3;
export const NOTE_IMAGE_POLL_INTERVAL_MS = 400;

function waitForRetry(delayMs: number, signal?: AbortSignal): Promise<boolean> {
  if (signal?.aborted) return Promise.resolve(false);
  if (delayMs <= 0) return Promise.resolve(true);

  return new Promise(resolve => {
    const finish = (continuePolling: boolean) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      resolve(continuePolling);
    };
    const onAbort = () => finish(false);
    const timer = setTimeout(() => finish(true), delayMs);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export async function resolveNoteImageUrl(
  fetchStatus: () => Promise<NoteImageUrlResponse>,
  options: {
    maxAttempts?: number;
    intervalMs?: number;
    signal?: AbortSignal;
  } = {},
): Promise<NoteImageResolution> {
  const maxAttempts = Math.max(1, Math.floor(options.maxAttempts ?? NOTE_IMAGE_POLL_ATTEMPTS));
  const intervalMs = Math.max(0, options.intervalMs ?? NOTE_IMAGE_POLL_INTERVAL_MS);

  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (options.signal?.aborted) return { state: 'cancelled' };

    let response: NoteImageUrlResponse;
    try {
      response = await fetchStatus();
    } catch {
      if (attempt + 1 < maxAttempts) {
        const shouldRetry = await waitForRetry(intervalMs, options.signal);
        if (!shouldRetry) return { state: 'cancelled' };
        continue;
      }
      return { state: 'error' };
    }

    if (options.signal?.aborted) return { state: 'cancelled' };
    if (response.state === 'available') {
      return response.url.trim()
        ? { state: 'available', url: response.url }
        : { state: 'error' };
    }
    if (response.state === 'unavailable') return { state: 'unavailable' };
    return { state: 'error' };
  }

  return { state: 'unavailable' };
}

export function updateNoteImageNodes(
  editor: Editor,
  fileId: string,
  updates: Record<string, unknown>,
): boolean {
  if (editor.isDestroyed) return false;

  const matches: Array<{ position: number; attrs: Record<string, unknown> }> = [];
  editor.state.doc.descendants((node, position) => {
    if (
      node.type.name === 'noteImage'
      && String(node.attrs['data-file-id']) === fileId
    ) {
      matches.push({ position, attrs: { ...node.attrs, ...updates } });
    }
  });
  if (!matches.length) return false;

  const transaction = editor.state.tr;
  for (const match of matches) {
    transaction.setNodeMarkup(match.position, undefined, match.attrs);
  }
  transaction.setMeta('preventAutosave', true);
  editor.view.dispatch(transaction);
  return true;
}

export function noteImageStateMessage(
  state: NoteImageResolutionState,
  alt: string | null = null,
): string {
  const name = alt?.trim();
  if (state === 'unavailable') return name ? `${name} is unavailable until re-uploaded.` : 'This image is unavailable. Upload the image again.';
  if (state === 'cancelled') return 'Image status check cancelled.';
  return 'Could not check the image status. Check your connection and reload this note.';
}
