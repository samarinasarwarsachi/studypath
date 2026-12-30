import { describe, expect, it, vi } from 'vitest';
import type { Editor } from '@tiptap/core';
import {
  noteImageStateMessage,
  resolveNoteImageUrl,
  updateNoteImageNodes,
} from './noteImageProcessing';

describe('note image URL resolution', () => {
  it('uses an available-on-upload URL without polling', async () => {
    const fetchStatus = vi.fn(async () => ({ state: 'available' as const, url: '/signed-image' }));
    await expect(resolveNoteImageUrl(fetchStatus)).resolves.toEqual({
      state: 'available',
      url: '/signed-image',
    });
    expect(fetchStatus).toHaveBeenCalledTimes(1);
  });

  it('fails closed for legacy unavailable images without polling', async () => {
    const fetchStatus = vi.fn(async () => ({ state: 'unavailable' as const }));
    await expect(resolveNoteImageUrl(fetchStatus)).resolves.toEqual({ state: 'unavailable' });
    expect(fetchStatus).toHaveBeenCalledTimes(1);
    expect(noteImageStateMessage('unavailable', 'diagram.png')).toContain('unavailable');
  });

  it('retries transient signed URL failures before returning an error', async () => {
    const fetchStatus = vi.fn(async () => {
      throw new Error('request failed');
    });
    await expect(resolveNoteImageUrl(fetchStatus, { intervalMs: 0 })).resolves.toEqual({ state: 'error' });
    expect(fetchStatus).toHaveBeenCalledTimes(3);
  });

  it('recovers when a later signed URL request succeeds', async () => {
    const fetchStatus = vi.fn()
      .mockRejectedValueOnce(new Error('temporary failure'))
      .mockResolvedValueOnce({ state: 'available' as const, url: '/signed-image' });
    await expect(resolveNoteImageUrl(fetchStatus, { intervalMs: 0 })).resolves.toEqual({
      state: 'available',
      url: '/signed-image',
    });
    expect(fetchStatus).toHaveBeenCalledTimes(2);
  });

  it('cancels status resolution when the editor is closed', async () => {
    const controller = new AbortController();
    controller.abort();
    const fetchStatus = vi.fn(async () => ({ state: 'available' as const, url: '/signed-image' }));
    await expect(resolveNoteImageUrl(fetchStatus, { signal: controller.signal })).resolves.toEqual({
      state: 'cancelled',
    });
    expect(fetchStatus).not.toHaveBeenCalled();
  });
});

describe('note image node updates', () => {
  it('updates the existing node by file ID and preserves attributes', () => {
    const updated: Array<{ position: number; attrs: Record<string, unknown> }> = [];
    const transaction = {
      setNodeMarkup(position: number, _type: unknown, attrs: Record<string, unknown>) {
        updated.push({ position, attrs });
        return this;
      },
      setMeta() {
        return this;
      },
    };
    const editor = {
      isDestroyed: false,
      state: {
        doc: {
          descendants(callback: (node: { type: { name: string }; attrs: Record<string, unknown> }, position: number) => void) {
            callback({ type: { name: 'noteImage' }, attrs: {
              'data-file-id': '88',
              src: null,
              alt: 'diagram',
              align: 'right',
              width: 320,
              title: 'Figure',
            } }, 7);
          },
        },
        tr: transaction,
      },
      view: { dispatch() {} },
    } as unknown as Editor;

    expect(updateNoteImageNodes(editor, '88', {
      src: '/fresh-signed-image',
      scanState: 'available',
    })).toBe(true);
    expect(updated[0].attrs).toMatchObject({
      'data-file-id': '88',
      src: '/fresh-signed-image',
      alt: 'diagram',
      align: 'right',
      width: 320,
      title: 'Figure',
      scanState: 'available',
    });
  });
});
