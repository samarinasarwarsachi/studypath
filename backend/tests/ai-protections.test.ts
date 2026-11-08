import test from 'node:test';
import assert from 'node:assert/strict';
import { HttpError } from '../src/middleware/errors.js';
import { askAssistant, summarizeConversation } from '../src/services/ai.js';

const baseConfig = {
  url: 'http://fake.test/chat',
  key: 'k',
  maxRetries: 0,
  timeoutMs: 1000,
  streamTimeoutMs: 1000,
  maxConcurrentProviderCalls: 3,
  circuitBreakerThreshold: 3,
  circuitBreakerCooldownMs: 25,
};

const okJson = () => new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), { status: 200 });

test('concurrency limiter caps active provider calls at 3', async () => {
  let active = 0;
  let maxActive = 0;
  const fetcher = async () => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    await new Promise(resolve => setTimeout(resolve, 80));
    active -= 1;
    return okJson();
  };

  const results = await Promise.all(Array.from({ length: 4 }, (_, i) => askAssistant({ question: `q${i}` }, {
    fetch: fetcher as typeof fetch,
    config: baseConfig,
  })));

  assert.equal(results.length, 4);
  assert.equal(results.every(r => r.answer === 'ok'), true);
  assert.ok(maxActive <= 3, `expected maxActive <= 3, got ${maxActive}`);
});

test('background summary requests use the same provider protections', async () => {
  let active = 0;
  let maxActive = 0;
  const fetcher = async (_url: string | URL, init?: RequestInit) => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    await new Promise(resolve => setTimeout(resolve, 60));
    active -= 1;
    const body = typeof init?.body === 'string' ? init.body : '';
    const isSummary = body.includes('PREVIOUS SUMMARY:');
    return new Response(JSON.stringify({ choices: [{ message: { content: isSummary ? 'summary' : 'ok' } }] }), { status: 200 });
  };

  const [assistantReply, summaryReply] = await Promise.all([
    askAssistant({ question: 'alpha' }, { fetch: fetcher as typeof fetch, config: { ...baseConfig, maxConcurrentProviderCalls: 2 } }),
    summarizeConversation('previous summary', [{ role: 'user', content: 'hello' }], {
      fetch: fetcher as typeof fetch,
      config: { ...baseConfig, maxConcurrentProviderCalls: 2 },
    }),
  ]);

  assert.equal(assistantReply.answer, 'ok');
  assert.equal(summaryReply.summary, 'summary');
  assert.ok(maxActive <= 2, `expected maxActive <= 2, got ${maxActive}`);
});

test('circuit breaker opens after three 429s and recovers after cooldown', async () => {
  let fetchCount = 0;
  const on429 = async () => {
    fetchCount += 1;
    return new Response(JSON.stringify({ error: { status: 'RESOURCE_EXHAUSTED', message: 'Quota exceeded for quota metric generate_content_requests_per_minute' } }), { status: 429 });
  };

  for (let i = 0; i < 3; i += 1) {
    await assert.rejects(
      () => askAssistant({ question: `r${i}` }, { fetch: on429 as typeof fetch, config: baseConfig }),
      (err: any) => err instanceof HttpError && err.code === 'PROVIDER_BUSY' && /temporarily busy/i.test(err.message),
    );
  }

  assert.equal(fetchCount, 3, 'three 429s should have reached Gemini');

  await assert.rejects(
    () => askAssistant({ question: 'blocked' }, { fetch: on429 as typeof fetch, config: baseConfig }),
    (err: any) => err instanceof HttpError && err.code === 'PROVIDER_BUSY' && /temporarily busy/i.test(err.message),
  );
  assert.equal(fetchCount, 3, 'the blocked request should not reach Gemini while the circuit is open');

  await new Promise(resolve => setTimeout(resolve, 60));

  let successCalls = 0;
  const successFetch = async () => {
    successCalls += 1;
    return okJson();
  };

  const reply = await askAssistant({ question: 'recovery' }, { fetch: successFetch as typeof fetch, config: baseConfig });
  assert.equal(reply.answer, 'ok');
  assert.equal(successCalls, 1);
});

test('429 classification distinguishes temporary, daily, and unknown quota exhaustion', async () => {
  const cases = [
    {
      label: 'temporary rpm',
      body: { error: { status: 'RESOURCE_EXHAUSTED', message: 'Quota exceeded for quota metric generate_content_requests_per_minute' } },
      expected: /temporarily busy/i,
    },
    {
      label: 'daily quota',
      body: { error: { status: 'RESOURCE_EXHAUSTED', message: 'Quota exceeded for quota metric generate_content_requests_per_day' } },
      expected: /daily AI request limit|daily quota resets/i,
    },
    {
      label: 'unknown quota',
      body: { error: { status: 'RESOURCE_EXHAUSTED', message: 'Unknown quota' } },
      expected: /temporarily reached a usage limit|try again later/i,
    },
  ];

  for (const { label, body, expected } of cases) {
    await assert.rejects(
      () => askAssistant({ question: label }, {
        fetch: async () => new Response(JSON.stringify(body), { status: 429 }),
        config: baseConfig,
      }),
      (err: any) => err instanceof HttpError && err.code === 'PROVIDER_BUSY' && expected.test(err.message),
    );
  }
});
