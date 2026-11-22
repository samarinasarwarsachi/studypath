import { afterEach, describe, expect, it, vi } from 'vitest';
import { api, logout, SESSION_CLEARED_EVENT, streamAi } from './api';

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
