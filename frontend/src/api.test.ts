import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, logout, MAX_FILE_BYTES, SESSION_CLEARED_EVENT, streamAi, validateUploadFileSize } from './api';
import { CATEGORY_LIMITS, validateMultipartFile } from './multipartUpload';

describe('multipart category limits', () => {
  it('uses existing 500 MiB video and 200 MiB textbook boundaries', () => {
    expect(CATEGORY_LIMITS.video).toBe(500 * 1024 * 1024);
    expect(CATEGORY_LIMITS.textbook).toBe(200 * 1024 * 1024);
  });

  it('rejects files above the category limit', () => {
    expect(() => validateMultipartFile({
      name: 'large-image.png',
      size: CATEGORY_LIMITS.image + 1,
      type: 'image/png',
    }, 'image')).toThrow(/15 MiB image limit/);
  });
});

describe('canonical upload size limit', () => {
  it('accepts exactly 500 MiB', () => {
    expect(MAX_FILE_BYTES).toBe(500 * 1024 * 1024);
    expect(() => validateUploadFileSize({
      name: 'exact.pdf',
      size: MAX_FILE_BYTES,
    })).not.toThrow();
  });

  it('rejects one byte above 500 MiB', () => {
    expect(() => validateUploadFileSize({
      name: 'too-large.pdf',
      size: MAX_FILE_BYTES + 1,
    })).toThrow(/500 MiB limit/);
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('api request deduplication', () => {
  it('shares an in-flight GET for the same path and session', async () => {
    vi.stubGlobal('localStorage', { token: 'test-token' });
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ value: 1 })));
    vi.stubGlobal('fetch', fetchMock);

    const [first, second] = await Promise.all([
      api<{ value: number }>('/deduplicated-test'),
      api<{ value: number }>('/deduplicated-test'),
    ]);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(first).toEqual({ value: 1 });
    expect(second).toEqual({ value: 1 });
  });
});

describe('logout', () => {
  it('clears local auth state and notifies the app without waiting for the server', async () => {
    const values = new Map([
      ['token', 'access-token'],
      ['refresh', 'refresh-token'],
    ]);
    vi.stubGlobal('localStorage', {
      get token() { return values.get('token'); },
      removeItem: vi.fn((key: string) => values.delete(key)),
    });
    const dispatchEvent = vi.fn();
    vi.stubGlobal('window', { dispatchEvent });
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})));

    await logout();

    expect(values.has('token')).toBe(false);
    expect(values.has('refresh')).toBe(false);
    expect(dispatchEvent).toHaveBeenCalledWith(
      expect.objectContaining({ type: SESSION_CLEARED_EVENT })
    );
  });
});

describe('AI SSE delivery', () => {
  it('delivers the first event before the response stream completes', async () => {
    vi.stubGlobal('localStorage', { token: 'test-token' });
    const encoder = new TextEncoder();
    let controller: ReadableStreamDefaultController<Uint8Array>;
    vi.stubGlobal('fetch', vi.fn(async () => new Response(new ReadableStream({
      start(streamController) {
        controller = streamController;
        streamController.enqueue(encoder.encode('event: delta\ndata: {"text":"first"}\n\n'));
      },
    }))));

    let receivedResponse = false;
    let resolveFirst!: (text: string) => void;
    const firstChunk = new Promise<string>(resolve => { resolveFirst = resolve; });
    const request = streamAi(
      {},
      resolveFirst,
      new AbortController().signal,
      false,
      'test-request-id',
      status => { receivedResponse = status === 200; },
    );

    expect(await firstChunk).toBe('first');
    expect(receivedResponse).toBe(true);
    controller!.enqueue(encoder.encode('event: done\ndata: {}\n\n'));
    controller!.close();
    await request;
  });
});
