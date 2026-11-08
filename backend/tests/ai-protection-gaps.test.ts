import test from 'node:test';
import assert from 'node:assert/strict';
import { config } from '../src/config.js';
import { HttpError } from '../src/middleware/errors.js';
import { askAssistant, streamAssistant, summarizeConversation } from '../src/services/ai.js';
import { costMicros } from '../src/services/ai-budget.js';

const baseConfig = {
  url: 'http://fake.test/chat',
  key: 'test-key',
  maxRetries: 0,
  retryBaseMs: 0,
  maxRetryDelayMs: 10_000,
  timeoutMs: 1000,
  streamTimeoutMs: 1000,
  maxConcurrentProviderCalls: 3,
  circuitBreakerThreshold: 100,
  circuitBreakerCooldownMs: 100,
};

const okResponse = (answer = 'ok') => new Response(
  JSON.stringify({ choices: [{ message: { content: answer } }] }),
  { status: 200 },
);
const temporary429 = (error: object = {
  status: 'RESOURCE_EXHAUSTED',
  message: 'Quota exceeded for quota metric generate_content_requests_per_minute',
}) => new Response(JSON.stringify({ error }), { status: 429 });

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

function signal() {
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of [...listeners]) listener();
  };
  const waitFor = async (predicate: () => boolean, label: string) => {
    const deadline = Date.now() + 3000;
    while (!predicate()) {
      await new Promise<void>((resolve, reject) => {
        const listener = () => { clearTimeout(timer); resolve(); };
        const timer = setTimeout(() => {
          listeners.delete(listener);
          reject(new Error(`Timed out waiting for ${label}`));
        }, Math.max(1, deadline - Date.now()));
        listeners.add(listener);
      });
    }
  };
  return { notify, waitFor };
}

function controlledSleeper() {
  const events = signal();
  const waiting: ReturnType<typeof deferred<void>>[] = [];
  const sleep = (ms: number) => {
    if (ms !== 50) return Promise.resolve();
    const gate = deferred<void>();
    waiting.push(gate);
    events.notify();
    return gate.promise.finally(() => {
      const index = waiting.indexOf(gate);
      if (index >= 0) waiting.splice(index, 1);
      events.notify();
    });
  };
  return {
    sleep,
    waiting,
    waitFor: events.waitFor,
    wakeAll() {
      for (const gate of waiting.splice(0)) gate.resolve();
      events.notify();
    },
  };
}

function controlledFetcher() {
  const events = signal();
  const gates: ReturnType<typeof deferred<Response>>[] = [];
  let active = 0;
  let maxActive = 0;
  const fetch = async () => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    const gate = deferred<Response>();
    gates.push(gate);
    events.notify();
    try { return await gate.promise; }
    finally { active -= 1; events.notify(); }
  };
  return {
    fetch: fetch as typeof globalThis.fetch,
    gates,
    get active() { return active; },
    get maxActive() { return maxActive; },
    waitFor: events.waitFor,
  };
}

function deps(fetch: typeof globalThis.fetch, configOverrides: object = {}, sleep?: (ms: number) => Promise<void>) {
  return {
    fetch,
    sleep: sleep ?? (async () => {}),
    random: () => 0,
    config: { ...baseConfig, ...configOverrides },
  };
}

function rejectsCode(promise: Promise<unknown>, code: string) {
  return assert.rejects(promise, (err: any) => err instanceof HttpError && err.code === code);
}

async function within<T>(promise: Promise<T>, label: string, ms = 3000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`Timed out waiting for ${label}`)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

test('limiter admits exactly three calls and the fourth waits for a released slot', async () => {
  const provider = controlledFetcher();
  const sleeper = controlledSleeper();
  const commonDeps = deps(provider.fetch, {}, sleeper.sleep);
  const firstThree = Array.from({ length: 3 }, (_, i) =>
    askAssistant({ question: `first-${i}` }, commonDeps));
  await provider.waitFor(() => provider.gates.length === 3, 'three active provider calls');
  assert.equal(provider.active, 3);
  assert.equal(provider.maxActive, 3);

  const fourth = askAssistant({ question: 'fourth' }, commonDeps);
  await sleeper.waitFor(() => sleeper.waiting.length === 1, 'fourth request to wait for capacity');
  assert.equal(provider.gates.length, 3, 'the waiting request must not reach the provider');

  provider.gates[0].resolve(okResponse());
  await firstThree[0];
  sleeper.wakeAll();
  await provider.waitFor(() => provider.gates.length === 4, 'fourth request to use the released slot');
  assert.equal(provider.maxActive, 3);

  provider.gates[1].resolve(okResponse());
  provider.gates[2].resolve(okResponse());
  provider.gates[3].resolve(okResponse());
  await Promise.all([...firstThree.slice(1), fourth]);
  assert.equal(provider.active, 0);
});

test('ten queued calls proceed in batches without exceeding three active provider calls', async () => {
  const provider = controlledFetcher();
  const sleeper = controlledSleeper();
  const commonDeps = deps(provider.fetch, {}, sleeper.sleep);
  const tasks = Array.from({ length: 10 }, (_, i) => askAssistant({ question: `batch-${i}` }, commonDeps));

  for (let batchStart = 0; batchStart < 10; batchStart += 3) {
    const batchEnd = Math.min(batchStart + 3, 10);
    await provider.waitFor(() => provider.gates.length === batchEnd, `provider batch ending at ${batchEnd}`);
    assert.ok(provider.active <= 3);
    if (batchStart === 0) {
      await sleeper.waitFor(() => sleeper.waiting.length >= 7, 'seven queued calls');
    } else if (batchEnd < 10) {
      await sleeper.waitFor(() => sleeper.waiting.length >= 10 - batchEnd, 'remaining calls to queue');
    }
    for (let i = batchStart; i < batchEnd; i += 1) provider.gates[i].resolve(okResponse());
    await Promise.all(tasks.slice(batchStart, batchEnd));
    sleeper.wakeAll();
  }

  await Promise.all(tasks);
  assert.equal(provider.maxActive, 3);
  assert.equal(provider.active, 0);
});

test('provider failures release slots and simultaneous failures leave the limiter usable', async () => {
  const provider = controlledFetcher();
  const sleeper = controlledSleeper();
  const commonDeps = deps(provider.fetch, {}, sleeper.sleep);
  const failures = Array.from({ length: 3 }, (_, i) =>
    askAssistant({ question: `failure-${i}` }, commonDeps));
  await provider.waitFor(() => provider.gates.length === 3, 'three failing calls');
  for (const gate of provider.gates) gate.resolve(new Response('{}', { status: 500 }));
  const outcomes = await Promise.allSettled(failures);
  assert.ok(outcomes.every(outcome => outcome.status === 'rejected'));
  assert.equal(provider.active, 0);

  const success = askAssistant({ question: 'after failures' }, commonDeps);
  await provider.waitFor(() => provider.gates.length === 4, 'a new call after simultaneous failures');
  provider.gates[3].resolve(okResponse());
  assert.equal((await success).answer, 'ok');
  assert.equal(provider.active, 0);
});

test('timed-out provider call releases its slot for a waiting request', async () => {
  let calls = 0;
  const entered = deferred<void>();
  const fetch = (async (_url: string | URL, init?: RequestInit) => {
    calls += 1;
    if (calls > 1) return okResponse();
    entered.resolve();
    return new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
    });
  }) as typeof globalThis.fetch;
  const yieldingSleep = (ms: number) => ms === 50
    ? new Promise<void>(resolve => setTimeout(resolve, 1))
    : Promise.resolve();
  const commonDeps = deps(fetch, { maxConcurrentProviderCalls: 1, timeoutMs: 30 }, yieldingSleep);

  const timedOut = askAssistant({ question: 'timeout' }, commonDeps);
  await entered.promise;
  const waiting = askAssistant({ question: 'after timeout' }, commonDeps);
  await assert.rejects(timedOut, (err: any) => err instanceof HttpError && err.code === 'PROVIDER_DOWN');
  assert.equal((await within(waiting, 'request after timeout')).answer, 'ok');
  assert.equal(calls, 2);
});

test('aborted provider fetch releases its slot for a waiting request', async () => {
  let calls = 0;
  const entered = deferred<void>();
  const fetch = (async (_url: string | URL, init?: RequestInit) => {
    calls += 1;
    if (calls > 1) return okResponse();
    entered.resolve();
    return new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
    });
  }) as typeof globalThis.fetch;
  const yieldingSleep = (ms: number) => ms === 50
    ? new Promise<void>(resolve => setTimeout(resolve, 1))
    : Promise.resolve();
  const commonDeps = deps(fetch, { maxConcurrentProviderCalls: 1 }, yieldingSleep);
  const controller = new AbortController();
  const aborted = streamAssistant({ question: 'abort' }, () => {}, controller.signal, commonDeps);
  await entered.promise;
  const waiting = askAssistant({ question: 'after abort' }, commonDeps);
  controller.abort();

  await assert.rejects(aborted, (err: any) => err instanceof HttpError && err.code === 'CANCELLED');
  assert.equal((await within(waiting, 'request after abort')).answer, 'ok');
  assert.equal(calls, 2);
});

test('retries use the concurrency limiter rather than bypassing an occupied slot', async () => {
  const retrySleep = deferred<void>();
  const firstAttemptEnteredSleep = deferred<void>();
  const retryLimiterEntered = deferred<void>();
  const retryLimiterGate = deferred<void>();
  const occupiedFetch = deferred<Response>();
  const retryStarted = deferred<void>();
  let calls = 0;
  const fetch = (async () => {
    calls += 1;
    if (calls === 1) return temporary429({ status: 'RESOURCE_EXHAUSTED', message: 'requests per minute', retryDelay: '1s' });
    if (calls === 2) return occupiedFetch.promise;
    retryStarted.resolve();
    return okResponse();
  }) as typeof globalThis.fetch;
  const sleep = (ms: number) => {
    if (ms === 1000) {
      firstAttemptEnteredSleep.resolve();
      return retrySleep.promise;
    }
    if (ms === 50) {
      retryLimiterEntered.resolve();
      return retryLimiterGate.promise;
    }
    return Promise.resolve();
  };
  const commonDeps = deps(fetch, { maxConcurrentProviderCalls: 1, maxRetries: 1 }, sleep);

  const retried = askAssistant({ question: 'retry' }, commonDeps);
  await firstAttemptEnteredSleep.promise;
  const occupying = askAssistant({ question: 'occupy slot' }, commonDeps);
  await within(new Promise<void>(resolve => {
    const check = () => {
      if (calls === 2) resolve();
      else setTimeout(check, 1);
    };
    check();
  }), 'second request to occupy the slot');
  retrySleep.resolve();
  await retryLimiterEntered.promise;
  assert.equal(calls, 2, 'retry must wait while the other request owns the only slot');

  occupiedFetch.resolve(okResponse('occupying'));
  assert.equal((await occupying).answer, 'occupying');
  retryLimiterGate.resolve();
  await retryStarted.promise;
  assert.equal((await retried).answer, 'ok');
  assert.equal(calls, 3);
});

test('background summary and chat requests share one provider concurrency slot', async () => {
  const provider = controlledFetcher();
  const sleeper = controlledSleeper();
  const commonDeps = deps(provider.fetch, { maxConcurrentProviderCalls: 1 }, sleeper.sleep);
  const summary = summarizeConversation('previous', [{ role: 'user', content: 'hello' }], commonDeps);
  await provider.waitFor(() => provider.gates.length === 1, 'summary provider call');
  const chat = askAssistant({ question: 'hello' }, commonDeps);
  await sleeper.waitFor(() => sleeper.waiting.length === 1, 'chat to wait behind summary');
  assert.equal(provider.gates.length, 1);

  provider.gates[0].resolve(new Response(JSON.stringify({
    choices: [{ message: { content: '- summary' } }],
  }), { status: 200 }));
  assert.equal((await summary).summary, '- summary');
  sleeper.wakeAll();
  await provider.waitFor(() => provider.gates.length === 2, 'chat to use released summary slot');
  provider.gates[1].resolve(okResponse());
  assert.equal((await chat).answer, 'ok');
  assert.equal(provider.maxActive, 1);
});

test('breaker ignores isolated and non-429 failures and resets after success', async t => {
  t.mock.timers.enable({ apis: ['Date'] });
  const configOverrides = { circuitBreakerThreshold: 3, circuitBreakerCooldownMs: 100 };
  let responses: Response[] = [];
  let calls = 0;
  const fetch = (async () => {
    calls += 1;
    return responses.shift() ?? okResponse();
  }) as typeof globalThis.fetch;
  const commonDeps = deps(fetch, configOverrides);

  responses = [temporary429(), new Response('{}', { status: 500 }), temporary429(), okResponse()];
  await rejectsCode(askAssistant({ question: 'one 429' }, commonDeps), 'PROVIDER_BUSY');
  await rejectsCode(askAssistant({ question: 'unrelated error' }, commonDeps), 'PROVIDER_DOWN');
  await rejectsCode(askAssistant({ question: 'second 429' }, commonDeps), 'PROVIDER_BUSY');
  assert.equal((await askAssistant({ question: 'reachable after only two 429s' }, commonDeps)).answer, 'ok');
  assert.equal(calls, 4, 'neither the isolated 429 nor the HTTP 500 should open the breaker');

  let consecutiveCalls = 0;
  const consecutiveFailureFetch = (async () => {
    consecutiveCalls += 1;
    return temporary429();
  }) as typeof globalThis.fetch;
  for (let i = 0; i < 3; i += 1) {
    await rejectsCode(askAssistant({ question: `consecutive-${i}` }, deps(consecutiveFailureFetch, configOverrides)), 'PROVIDER_BUSY');
    assert.equal(consecutiveCalls, i + 1, `${i + 1} consecutive 429(s) must reach the provider`);
  }
  await rejectsCode(askAssistant({ question: 'open circuit' }, deps(consecutiveFailureFetch, configOverrides)), 'PROVIDER_BUSY');
  assert.equal(consecutiveCalls, 3, 'requests rejected while open must not reach the provider');

  t.mock.timers.tick(101);
  const recoveryGate = deferred<Response>();
  const recoveryEntered = deferred<void>();
  let recoveryCalls = 0;
  const recoveryFetch = (async () => {
    recoveryCalls += 1;
    recoveryEntered.resolve();
    return recoveryGate.promise;
  }) as typeof globalThis.fetch;
  const recoveryDeps = deps(recoveryFetch, configOverrides);
  const recovering = askAssistant({ question: 'half-open recovery' }, recoveryDeps);
  await recoveryEntered.promise;
  await assert.rejects(
    askAssistant({ question: 'concurrent recovery' }, deps((async () => {
      recoveryCalls += 1;
      return okResponse();
    }) as typeof globalThis.fetch, configOverrides)),
    (err: any) => err instanceof HttpError && err.code === 'PROVIDER_BUSY',
  );
  assert.equal(recoveryCalls, 1, 'only one request may enter half-open recovery');
  recoveryGate.resolve(okResponse());
  assert.equal((await recovering).answer, 'ok');

  let closedCalls = 0;
  assert.equal((await askAssistant({ question: 'confirm closed' }, deps((async () => {
    closedCalls += 1;
    return okResponse();
  }) as typeof globalThis.fetch, configOverrides))).answer, 'ok');
  assert.equal(closedCalls, 1);

  for (let i = 0; i < 3; i += 1) {
    await rejectsCode(askAssistant({ question: `reopen-${i}` }, deps((async () => temporary429()) as typeof globalThis.fetch, configOverrides)), 'PROVIDER_BUSY');
  }
  t.mock.timers.tick(101);
  await assert.rejects(
    askAssistant({ question: 'failed half-open recovery' }, deps((async () => temporary429()) as typeof globalThis.fetch, configOverrides)),
    (err: any) => err instanceof HttpError && err.code === 'PROVIDER_BUSY',
  );
  let afterFailureCalls = 0;
  await assert.rejects(
    askAssistant({ question: 'still open after failed recovery' }, deps((async () => {
      afterFailureCalls += 1;
      return okResponse();
    }) as typeof globalThis.fetch, configOverrides)),
    (err: any) => err instanceof HttpError && err.code === 'PROVIDER_BUSY',
  );
  assert.equal(afterFailureCalls, 0);

  t.mock.timers.tick(101);
  const abortController = new AbortController();
  const abortEntered = deferred<void>();
  const abortRecovery = streamAssistant({ question: 'aborted recovery' }, () => {}, abortController.signal, deps((async (_url, init) => {
    abortEntered.resolve();
    return new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
    });
  }) as typeof globalThis.fetch, configOverrides));
  await abortEntered.promise;
  abortController.abort();
  await assert.rejects(abortRecovery, (err: any) => err instanceof HttpError && err.code === 'CANCELLED');

  let finalRecoveryCalls = 0;
  assert.equal((await askAssistant({ question: 'recovery after abort' }, deps((async () => {
    finalRecoveryCalls += 1;
    return okResponse();
  }) as typeof globalThis.fetch, configOverrides))).answer, 'ok');
  assert.equal(finalRecoveryCalls, 1, 'an aborted recovery must not leave the half-open guard stuck');
});

test('429 classification handles RPM, TPM, daily, unknown, and missing bodies', async () => {
  const cases: { label: string; response: Response; expected: RegExp }[] = [
    {
      label: 'RPM',
      response: temporary429({ status: 'RESOURCE_EXHAUSTED', message: 'Quota exceeded for quota metric generate_content_requests_per_minute' }),
      expected: /temporarily busy/i,
    },
    {
      label: 'TPM',
      response: temporary429({ status: 'RESOURCE_EXHAUSTED', message: 'Quota exceeded for quota metric generate_content_input_tokens_per_minute' }),
      expected: /temporarily busy/i,
    },
    {
      label: 'daily',
      response: temporary429({ status: 'RESOURCE_EXHAUSTED', message: 'Quota exceeded for quota metric generate_content_requests_per_day' }),
      expected: /daily AI request limit/i,
    },
    {
      label: 'unknown',
      response: temporary429({ status: 'RESOURCE_EXHAUSTED', message: 'Unknown quota' }),
      expected: /temporarily reached a usage limit/i,
    },
    {
      label: 'missing body',
      response: new Response(null, { status: 429 }),
      expected: /temporarily reached a usage limit/i,
    },
  ];

  for (const item of cases) {
    await assert.rejects(
      askAssistant({ question: item.label }, deps((async () => item.response) as typeof globalThis.fetch)),
      (err: any) => err instanceof HttpError && err.code === 'PROVIDER_BUSY' && item.expected.test(err.message),
    );
  }
});

test('malformed JSON in an HTTP 429 body is handled as an unknown provider quota error', async () => {
  await assert.rejects(
    askAssistant({ question: 'malformed 429' }, deps((async () =>
      new Response('{ malformed json', { status: 429 })) as typeof globalThis.fetch)),
    (err: any) => err instanceof HttpError
      && err.code === 'PROVIDER_BUSY'
      && /temporarily reached a usage limit/i.test(err.message),
  );
});

test('retry delay honors Retry-After seconds and HTTP-date formats', async () => {
  for (const [label, retryAfter, expected] of [
    ['seconds', '2', 2000],
    ['HTTP date', new Date(Date.now() + 4000).toUTCString(), undefined],
  ] as const) {
    let calls = 0;
    const delays: number[] = [];
    const response = temporary429();
    response.headers.set('Retry-After', retryAfter);
    const fetch = (async () => (++calls === 1 ? response : okResponse())) as typeof globalThis.fetch;
    const result = await askAssistant({ question: label }, deps(fetch, { maxRetries: 1 }, async ms => { delays.push(ms); }));
    assert.equal(result.answer, 'ok');
    assert.equal(calls, 2);
    if (expected !== undefined) assert.ok(delays.includes(expected), `expected delay ${expected}, got ${delays}`);
    else assert.ok(delays.some(ms => ms >= 1000 && ms <= 5000), `expected HTTP-date delay, got ${delays}`);
  }
});

test('Gemini retryDelay supports seconds and milliseconds; body delay wins over conflicting header', async () => {
  for (const [retryDelay, header, expected] of [
    ['2s', '1', 2000],
    ['500ms', '1', 500],
  ] as const) {
    let calls = 0;
    const delays: number[] = [];
    const response = temporary429({
      status: 'RESOURCE_EXHAUSTED',
      message: 'Requests per minute exceeded',
      details: [{ retryDelay }],
    });
    response.headers.set('Retry-After', header);
    const fetch = (async () => (++calls === 1 ? response : okResponse())) as typeof globalThis.fetch;
    const result = await askAssistant({ question: retryDelay }, deps(fetch, { maxRetries: 1 }, async ms => { delays.push(ms); }));
    assert.equal(result.answer, 'ok');
    assert.equal(calls, 2);
    assert.ok(delays.includes(expected), `expected body delay ${expected}, got ${delays}`);
  }
});

test('daily quota does not retry, while retry count is bounded for temporary provider failures', async () => {
  let dailyCalls = 0;
  await assert.rejects(
    askAssistant({ question: 'daily quota' }, deps((async () => {
      dailyCalls += 1;
      return temporary429({ status: 'RESOURCE_EXHAUSTED', message: 'Requests per day quota exhausted' });
    }) as typeof globalThis.fetch, { maxRetries: 4 })),
    (err: any) => err instanceof HttpError && err.code === 'PROVIDER_BUSY' && /daily AI request limit/i.test(err.message),
  );
  assert.equal(dailyCalls, 1);

  let retryCalls = 0;
  const retryDelays: number[] = [];
  await assert.rejects(
    askAssistant({ question: 'bounded retries' }, deps((async () => {
      retryCalls += 1;
      return new Response('{}', { status: 503 });
    }) as typeof globalThis.fetch, { maxRetries: 2 }, async ms => { retryDelays.push(ms); })),
    (err: any) => err instanceof HttpError && err.code === 'PROVIDER_DOWN',
  );
  assert.equal(retryCalls, 3, 'maxRetries=2 means one initial attempt plus two retries');
  assert.equal(retryDelays.length, 2);
});

test('retry attempts that meet an open circuit are blocked before another provider request', async () => {
  let calls = 0;
  await assert.rejects(
    askAssistant({ question: 'breaker retry' }, deps((async () => {
      calls += 1;
      return temporary429();
    }) as typeof globalThis.fetch, {
      maxRetries: 2,
      circuitBreakerThreshold: 1,
      circuitBreakerCooldownMs: 1000,
    }, async () => {})),
    (err: any) => err instanceof HttpError && err.code === 'PROVIDER_BUSY',
  );
  assert.equal(calls, 1, 'retry must re-check the breaker instead of reaching the provider');
});

test('cost calculation uses configured pricing and ceiling rounding for zero, normal, and large usage', () => {
  const { inputPerMTokUsd, outputPerMTokUsd, safetyFactor } = config.ai.pricing;
  const expected = (input: number, output: number) =>
    Math.ceil((input * inputPerMTokUsd + output * outputPerMTokUsd) * safetyFactor);

  assert.equal(costMicros(0, 0), 0);
  assert.equal(costMicros(0, 15), expected(0, 15));
  assert.equal(costMicros(125, 0), expected(125, 0));
  assert.equal(costMicros(12_345, 6789), expected(12_345, 6789));
  assert.equal(costMicros(10_000_000, 20_000_000), expected(10_000_000, 20_000_000));
  assert.ok(Number.isInteger(costMicros(12_345, 6789)), 'cost is rounded up to integer micro-USD');
});
