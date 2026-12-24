import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_REQUEST, healthyScenario, type Scenario } from '../../shared/contract.js';
import { fakeResponse } from '../testing/fixtures.js';
import { ApiError, mapLimit, requestHeaders, runOrder } from './api.js';

function mockFetch(impl: (url: string, init: RequestInit) => Promise<Response>) {
  const fn = vi.fn(impl);
  vi.stubGlobal('fetch', fn);
  return fn;
}

function respond(scenario: Scenario, tamper?: (r: ReturnType<typeof fakeResponse>) => void) {
  return mockFetch(async () => {
    const r = fakeResponse(scenario, DEFAULT_REQUEST, 'req_abc');
    tamper?.(r);
    return new Response(JSON.stringify(r.body), { status: r.status, headers: r.headers });
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('requestHeaders', () => {
  it('sends routing, faults and asks for a trace', () => {
    const h = requestHeaders({
      routing: { users: 'new', inventory: 'legacy', payments: 'new' },
      faults: { users: 'flaky', inventory: 'none', payments: 'timeout' },
    });
    expect(h).toMatchObject({
      'x-route-users': 'new',
      'x-route-inventory': 'legacy',
      'x-route-payments': 'new',
      'x-fault-users': 'flaky',
      'x-fault-inventory': 'none',
      'x-fault-payments': 'timeout',
      'x-flowshift-trace': '1',
      'content-type': 'application/json',
    });
  });
});

describe('runOrder', () => {
  it('posts the order, strips _trace into trace and verifies against the prediction', async () => {
    const fetchFn = respond(healthyScenario());
    const run = await runOrder(healthyScenario(), DEFAULT_REQUEST);
    const [url, init] = fetchFn.mock.calls[0] ?? [];
    expect(url).toBe('/api/orders');
    expect(init?.method).toBe('POST');
    expect(JSON.parse(String(init?.body))).toEqual(DEFAULT_REQUEST);
    expect(run.status).toBe(201);
    expect('_trace' in run.body).toBe(false);
    expect(run.trace.requestId).toBe('req_abc');
    expect(run.trace.spans).toHaveLength(3);
    expect(run.comparison).toEqual({ match: true, mismatches: [] });
    expect(run.expected.status).toBe(201);
    expect(run.roundTripMs).toBeGreaterThanOrEqual(0);
    expect(run.headers['x-request-id']).toBe('req_abc');
    expect(Number.isNaN(Date.parse(run.ranAt))).toBe(false);
  });

  it('treats an error status as a normal result and keeps headers like Retry-After', async () => {
    const scenario: Scenario = { ...healthyScenario(), faults: { users: 'none', inventory: 'error503', payments: 'none' } };
    respond(scenario);
    const run = await runOrder(scenario, DEFAULT_REQUEST);
    expect(run.status).toBe(503);
    expect(run.headers['retry-after']).toBe('30');
    expect('error' in run.body && run.body.error.code).toBe('INVENTORY_UNAVAILABLE');
    expect(run.comparison.match).toBe(true);
  });

  it('reports mismatches when the gateway disagrees with the contract', async () => {
    const scenario: Scenario = { ...healthyScenario(), faults: { users: 'none', inventory: 'error503', payments: 'none' } };
    respond(scenario, (r) => {
      r.status = 502;
      delete r.headers['retry-after'];
    });
    const run = await runOrder(scenario, DEFAULT_REQUEST);
    expect(run.comparison.match).toBe(false);
    expect(run.comparison.mismatches).toEqual([
      'status: expected 503, got 502',
      'retry-after header: expected "30", got undefined',
    ]);
  });

  it('still returns a result when the trace is missing (and flags it)', async () => {
    respond(healthyScenario(), (r) => {
      delete r.body._trace;
    });
    const run = await runOrder(healthyScenario(), DEFAULT_REQUEST);
    expect(run.trace.spans).toEqual([]);
    expect(run.trace.requestId).toBe('req_abc');
    expect(run.comparison.mismatches).toContain('trace: missing (send x-flowshift-trace: 1)');
  });

  it('turns a network failure into a friendly ApiError', async () => {
    mockFetch(async () => {
      throw new TypeError('Failed to fetch');
    });
    const err = await runOrder(healthyScenario(), DEFAULT_REQUEST).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).kind).toBe('network');
    expect((err as ApiError).message).toMatch(/Could not reach/);
  });

  it('rejects a non-JSON body', async () => {
    mockFetch(async () => new Response('<html>502 Bad Gateway</html>', { status: 502 }));
    const err = await runOrder(healthyScenario(), DEFAULT_REQUEST).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).kind).toBe('bad-response');
    expect((err as ApiError).status).toBe(502);
  });

  it('rejects JSON that is neither an order nor an error envelope', async () => {
    mockFetch(async () => new Response(JSON.stringify({ hello: 'world' }), { status: 200 }));
    await expect(runOrder(healthyScenario(), DEFAULT_REQUEST)).rejects.toMatchObject({ kind: 'bad-response' });
  });

  it('passes the abort signal through and rethrows AbortError untouched', async () => {
    const fetchFn = mockFetch(
      (_url, init) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        }),
    );
    const ac = new AbortController();
    const p = runOrder(healthyScenario(), DEFAULT_REQUEST, ac.signal);
    ac.abort();
    await expect(p).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetchFn.mock.calls[0]?.[1].signal).toBe(ac.signal);
  });
});

describe('mapLimit', () => {
  it('keeps order and never exceeds the concurrency limit', async () => {
    let inFlight = 0;
    let peak = 0;
    const out = await mapLimit([5, 1, 4, 2, 3, 0, 6], 3, async (n, i) => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, n));
      inFlight--;
      return `${i}:${n}`;
    });
    expect(out).toEqual(['0:5', '1:1', '2:4', '3:2', '4:3', '5:0', '6:6']);
    expect(peak).toBe(3);
  });

  it('handles an empty list', async () => {
    expect(await mapLimit([], 4, async () => 1)).toEqual([]);
  });
});
