import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_REQUEST,
  POLICIES,
  orderIdFor,
  paymentIdFor,
  reservationIdFor,
  type ErrorBody,
  type OrderSuccess,
  type ServiceName,
  type Trace,
} from '../shared/contract.js';
import {
  chargeRequest,
  parsePayment,
  parseRelease,
  parseReservation,
  parseUser,
  reserveRequest,
} from './adapters.js';
import { classifyStatus, handleOrder, parseOrderRequest, parseScenario } from './gateway.js';
import { handleUpstream } from './upstream.js';
import { ChargeRequestV1, ChargeRequestV2, ReserveRequestV1, ReserveRequestV2 } from '../shared/shapes.js';

/** Large enough that healthy upstream latency stays far from every timeout even on a loaded machine. */
const SCALE = 0.25;
const ms = (unscaled: number): number => unscaled * SCALE;
const ORIGIN = 'http://gateway.test';

type Body = (OrderSuccess | ErrorBody) & { _trace?: Trace };

/** fetch that serves the real upstream handler in-process and, like real fetch, rejects once aborted. */
const inProcess: typeof fetch = async (input, init) => {
  const res = await handleUpstream(new Request(input as string, init));
  if (init?.signal?.aborted) throw new DOMException('This operation was aborted', 'AbortError');
  return res;
};

interface Recorded {
  url: string;
  method: string;
  headers: Headers;
  body: unknown;
}

/** Wrap a fetch so each call is recorded; `override` may replace the answer for a matching call. */
function recording(override?: (r: Recorded, signal: AbortSignal | undefined) => Promise<Response> | Response | undefined) {
  const calls: Recorded[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const rec: Recorded = {
      url: String(input),
      method: init?.method ?? 'GET',
      headers: new Headers(init?.headers),
      body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : undefined,
    };
    calls.push(rec);
    const replaced = await override?.(rec, init?.signal ?? undefined);
    return replaced ?? inProcess(input, init);
  };
  return { calls, fetchImpl };
}

async function order(
  opts: {
    body?: unknown;
    rawBody?: string;
    headers?: Record<string, string>;
    method?: string;
    fetchImpl?: typeof fetch;
    upstreamBase?: string;
    trace?: boolean;
  } = {},
): Promise<{ status: number; body: Body; headers: Headers }> {
  const method = opts.method ?? 'POST';
  const headers: Record<string, string> = { 'content-type': 'application/json', ...opts.headers };
  if (opts.trace !== false) headers['x-flowshift-trace'] = '1';
  const payload = opts.rawBody ?? JSON.stringify(opts.body ?? DEFAULT_REQUEST);
  const res = await handleOrder(
    new Request(`${ORIGIN}/api/orders`, { method, headers, ...(method === 'GET' ? {} : { body: payload }) }),
    {
      fetchImpl: opts.fetchImpl ?? inProcess,
      ...(opts.upstreamBase === undefined ? { upstreamBase: ORIGIN } : { upstreamBase: opts.upstreamBase }),
    },
  );
  return { status: res.status, body: (await res.json()) as Body, headers: res.headers };
}

const err = (b: Body) => (b as ErrorBody).error;
const ok = (b: Body) => b as OrderSuccess & { _trace?: Trace };
/** Element at i, failing the test (instead of a non-null assertion) when absent. */
function at<T>(items: readonly T[] | undefined, i: number): T {
  const v = items?.[i];
  if (v === undefined) throw new Error(`no element at index ${i}`);
  return v;
}
const spanKeys = (b: Body) => (b._trace?.spans ?? []).map((s) => `${s.service}.${s.op}#${s.attempt}=${s.outcome}`);
const faults = (f: Partial<Record<ServiceName, string>>) =>
  Object.fromEntries(Object.entries(f).map(([s, v]) => [`x-fault-${s}`, v]));

let saved: string | undefined;
beforeEach(() => {
  saved = process.env.TIME_SCALE;
  process.env.TIME_SCALE = String(SCALE);
});
afterEach(() => {
  if (saved === undefined) delete process.env.TIME_SCALE;
  else process.env.TIME_SCALE = saved;
});

// ---------------------------------------------------------------- pure parts

describe('parseOrderRequest', () => {
  it('accepts a valid order', () => {
    expect(parseOrderRequest({ userId: 'u_1-A', sku: 'X', quantity: 99 })).toEqual({
      ok: true,
      value: { userId: 'u_1-A', sku: 'X', quantity: 99 },
    });
  });
  it.each([
    [{ userId: '', sku: 'X', quantity: 1 }],
    [{ userId: 'a b', sku: 'X', quantity: 1 }],
    [{ userId: 'a/b', sku: 'X', quantity: 1 }],
    [{ userId: 'x'.repeat(65), sku: 'X', quantity: 1 }],
    [{ userId: 'u', sku: '', quantity: 1 }],
    [{ userId: 'u', sku: 'x'.repeat(65), quantity: 1 }],
    [{ userId: 'u', sku: 'X', quantity: 0 }],
    [{ userId: 'u', sku: 'X', quantity: 100 }],
    [{ userId: 'u', sku: 'X', quantity: 1.5 }],
    [{ userId: 'u', sku: 'X', quantity: '2' }],
    [{ userId: 'u', sku: 'X' }],
    [null],
    [[1, 2]],
  ])('rejects %j', (input) => {
    const r = parseOrderRequest(input);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.message).toMatch(/^Invalid order request\./);
  });
});

describe('parseScenario', () => {
  it('defaults to all legacy and no faults', () => {
    expect(parseScenario(new Headers())).toEqual({
      ok: true,
      value: {
        routing: { users: 'legacy', inventory: 'legacy', payments: 'legacy' },
        faults: { users: 'none', inventory: 'none', payments: 'none' },
      },
    });
  });
  it('reads routes and faults per service', () => {
    const r = parseScenario(new Headers({ 'x-route-payments': 'new', 'x-fault-inventory': 'flaky' }));
    expect(r).toMatchObject({ ok: true, value: { routing: { payments: 'new' }, faults: { inventory: 'flaky' } } });
  });
  it('rejects unknown values', () => {
    expect(parseScenario(new Headers({ 'x-route-users': 'v3' })).ok).toBe(false);
    expect(parseScenario(new Headers({ 'x-fault-users': 'boom' })).ok).toBe(false);
  });
});

describe('classifyStatus', () => {
  it.each<[ServiceName, number, string]>([
    ['users', 200, 'ok'],
    ['users', 204, 'ok'],
    ['users', 404, 'business_error'],
    ['inventory', 409, 'business_error'],
    ['payments', 402, 'business_error'],
    ['inventory', 404, 'malformed'], // not inventory's business status
    ['users', 409, 'malformed'],
    ['payments', 418, 'malformed'],
    ['payments', 302, 'malformed'],
    ['users', 503, 'http_503'],
    ['users', 500, 'http_500'],
    ['users', 502, 'http_500'],
    ['users', 504, 'http_500'],
  ])('%s %i → %s', (service, status, outcome) => {
    expect(classifyStatus(service, status)).toBe(outcome);
  });
});

describe('adapters', () => {
  it('build each version\'s request dialect', () => {
    expect(ReserveRequestV1.safeParse(reserveRequest('legacy', 'S', 2, 'r')).success).toBe(true);
    expect(ReserveRequestV2.safeParse(reserveRequest('new', 'S', 2, 'r')).success).toBe(true);
    expect(ChargeRequestV1.safeParse(chargeRequest('legacy', 'u', 10, 'p')).success).toBe(true);
    expect(ChargeRequestV2.safeParse(chargeRequest('new', 'u', 10, 'p')).success).toBe(true);
  });
  it('normalise v1 and v2 answers to the same shape', () => {
    expect(parseUser('legacy', { user_id: 'u', full_name: 'N', loyalty_tier: 'GOLD' }, 'u')).toEqual({ id: 'u', name: 'N', tier: 'gold' });
    expect(parseUser('new', { id: 'u', name: 'N', tier: 'gold' }, 'u')).toEqual({ id: 'u', name: 'N', tier: 'gold' });
    expect(parseReservation('legacy', { reservation_id: 'r', unit_price_cents: '1499' }, 'r')).toEqual({ reservationId: 'r', unitPrice: 1499 });
    expect(parseReservation('new', { reservationId: 'r', unitPrice: { amount: 1499, currency: 'USD' } }, 'r')).toEqual({ reservationId: 'r', unitPrice: 1499 });
    expect(parsePayment('legacy', { txn_id: 'p', state: 'CAPTURED' }, 'p')).toEqual({ paymentId: 'p' });
    expect(parsePayment('new', { paymentId: 'p', status: 'succeeded' }, 'p')).toEqual({ paymentId: 'p' });
    expect(parseRelease('new', {})).toBe(true);
  });
  it('reject the other dialect, mismatched ids and junk', () => {
    expect(parseUser('legacy', { id: 'u', name: 'N', tier: 'gold' }, 'u')).toBeUndefined();
    expect(parseUser('new', { id: 'other', name: 'N', tier: 'gold' }, 'u')).toBeUndefined();
    expect(parseReservation('legacy', { reservation_id: 'r', unit_price_cents: 1499 }, 'r')).toBeUndefined();
    expect(parseReservation('new', { reservationId: 'x', unitPrice: { amount: 1, currency: 'USD' } }, 'r')).toBeUndefined();
    expect(parsePayment('new', { paymentId: 'p', status: 'pending' }, 'p')).toBeUndefined();
    expect(parsePayment('legacy', { txn_id: 'q', state: 'CAPTURED' }, 'p')).toBeUndefined();
    expect(parseRelease('legacy', null)).toBeUndefined();
  });
});

// ---------------------------------------------------------------- HTTP surface

describe('handleOrder: request validation', () => {
  it('405s non-POST with an Allow header', async () => {
    const r = await order({ method: 'GET' });
    expect(r.status).toBe(405);
    expect(r.headers.get('allow')).toBe('POST');
    expect(err(r.body).code).toBe('INVALID_REQUEST');
  });
  it('400s invalid JSON, invalid bodies and invalid headers', async () => {
    for (const r of [
      await order({ rawBody: '{oops' }),
      await order({ body: { userId: 'u', sku: 'X', quantity: 0 } }),
      await order({ headers: { 'x-route-users': 'v2' } }),
      await order({ headers: { 'x-fault-payments': 'meteor' } }),
    ]) {
      expect(r.status).toBe(400);
      expect(err(r.body)).toMatchObject({ code: 'INVALID_REQUEST', retryable: false });
      expect(err(r.body).message.length).toBeGreaterThan(10);
      // Rejected before any upstream call: the trace (when asked for) has no spans.
      expect(r.body._trace?.spans ?? []).toEqual([]);
    }
  });
});

describe('handleOrder: happy path', () => {
  it.each(['legacy', 'new'] as const)('confirms the order end to end (%s)', async (v) => {
    const routes = { 'x-route-users': v, 'x-route-inventory': v, 'x-route-payments': v };
    const r = await order({ headers: routes });
    expect(r.status).toBe(201);
    const b = ok(r.body);
    expect(b).toMatchObject({
      orderId: orderIdFor(DEFAULT_REQUEST),
      status: 'confirmed',
      user: { id: 'u_100', name: 'Asha Rao', tier: 'gold' },
      item: { sku: 'SKU-HOODIE', quantity: 2, unitPrice: 4999 },
      total: 8998, // 2 × 4999 = 9998, gold −10% = 8998.2 → 8998
      currency: 'USD',
      reservationId: reservationIdFor(DEFAULT_REQUEST),
      paymentId: paymentIdFor(DEFAULT_REQUEST),
      degraded: [],
    });
    expect(r.headers.get('x-request-id')).toMatch(/^req_/);
    expect(r.headers.get('cache-control')).toBe('no-store');
    expect(r.headers.get('content-type')).toContain('application/json');
    expect(r.headers.get('x-degraded')).toBeNull();
    expect(b._trace?.requestId).toBe(r.headers.get('x-request-id'));
    expect(spanKeys(r.body)).toEqual(['users.getUser#1=ok', 'inventory.reserve#1=ok', 'payments.charge#1=ok']);
    const spans = b._trace?.spans ?? [];
    expect(spans.map((s) => s.method)).toEqual(['GET', 'POST', 'POST']);
    expect(spans.every((s) => s.httpStatus === 200 && s.version === v)).toBe(true);
    // Spans are sequential and measured for real.
    for (let i = 1; i < spans.length; i++) {
      const prev = at(spans, i - 1);
      expect(at(spans, i).startMs).toBeGreaterThanOrEqual(prev.startMs + prev.durationMs - 0.2);
    }
    expect(at(spans, 2).durationMs).toBeGreaterThanOrEqual(POLICIES.payments.baseLatencyMs[v] * SCALE - 1);
  });

  it('omits _trace unless asked', async () => {
    const r = await order({ trace: false });
    expect(r.status).toBe(201);
    expect(r.body._trace).toBeUndefined();
  });

  it('sends the agreed headers, ids and amount to upstreams in each dialect', async () => {
    const { calls, fetchImpl } = recording();
    await order({
      fetchImpl,
      headers: { 'x-route-inventory': 'new', 'x-fault-users': 'latency' },
      body: { userId: 'u_200', sku: 'SKU-MUG', quantity: 3 },
    });
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      `GET ${ORIGIN}/svc/users/v1/users/u_200`,
      `POST ${ORIGIN}/svc/inventory/v2/reservations`,
      `POST ${ORIGIN}/svc/payments/v1/charges`,
    ]);
    const req = { userId: 'u_200', sku: 'SKU-MUG', quantity: 3 };
    expect(at(calls, 0).headers.get('x-fault')).toBe('latency');
    expect(at(calls, 1).headers.get('x-fault')).toBe('none');
    expect(calls.every((c) => c.headers.get('x-attempt') === '1')).toBe(true);
    expect(new Set(calls.map((c) => c.headers.get('x-request-id'))).size).toBe(1);
    expect(at(calls, 1).body).toEqual({ sku: 'SKU-MUG', quantity: 3, reservationId: reservationIdFor(req) });
    expect(at(calls, 2).body).toEqual({ customer: 'u_200', amount_cents: 4497, txn_ref: paymentIdFor(req) });
  });
});

// ---------------------------------------------------------------- failure handling

describe('handleOrder: users (non-critical)', () => {
  it('404 USER_NOT_FOUND on business error, no retry, nothing else called', async () => {
    const r = await order({ headers: faults({ users: 'business' }) });
    expect(r.status).toBe(404);
    expect(err(r.body)).toMatchObject({ code: 'USER_NOT_FOUND', service: 'users', retryable: false });
    expect(err(r.body).compensated).toBeUndefined();
    expect(spanKeys(r.body)).toEqual(['users.getUser#1=business_error']);
  });

  it.each(['timeout', 'error500', 'error503', 'malformed'])('%s → retry once, then guest profile and degraded', async (fault) => {
    const r = await order({ headers: faults({ users: fault }) });
    expect(r.status).toBe(201);
    const b = ok(r.body);
    expect(b.user).toEqual({ id: 'u_100', name: 'Guest', tier: 'standard' });
    expect(b.total).toBe(9998); // no gold discount
    expect(b.degraded).toEqual(['users']);
    expect(r.headers.get('x-degraded')).toBe('users');
    expect(spanKeys(r.body).filter((k) => k.startsWith('users'))).toHaveLength(2);
    expect(b._trace?.decisions).toContain('users failed → fallback to guest profile (no loyalty discount)');
  });

  it('flaky → succeeds on the retry, not degraded', async () => {
    const r = await order({ headers: faults({ users: 'flaky' }) });
    expect(r.status).toBe(201);
    expect(ok(r.body).degraded).toEqual([]);
    expect(spanKeys(r.body).slice(0, 2)).toEqual(['users.getUser#1=http_503', 'users.getUser#2=ok']);
  });
});

describe('handleOrder: inventory (critical)', () => {
  it.each([
    ['business', 409, 'OUT_OF_STOCK', false, 1],
    ['timeout', 504, 'INVENTORY_TIMEOUT', true, 3],
    ['error503', 503, 'INVENTORY_UNAVAILABLE', true, 3],
    ['error500', 502, 'INVENTORY_ERROR', true, 3],
    ['malformed', 502, 'INVENTORY_BAD_RESPONSE', true, 3],
  ] as const)('%s → %i %s', async (fault, status, code, retryable, attempts) => {
    const r = await order({ headers: faults({ inventory: fault }) });
    expect(r.status).toBe(status);
    expect(err(r.body)).toMatchObject({ code, service: 'inventory', retryable });
    expect(err(r.body).compensated).toBeUndefined();
    expect(err(r.body).reconcile).toBeUndefined();
    expect(r.headers.get('retry-after')).toBe(fault === 'error503' ? '30' : null);
    const inv = spanKeys(r.body).filter((k) => k.startsWith('inventory'));
    expect(inv).toHaveLength(attempts);
    expect(spanKeys(r.body).some((k) => k.startsWith('payments'))).toBe(false);
  });

  it('waits backoff × retry number × TIME_SCALE before each retry', async () => {
    const r = await order({ headers: faults({ inventory: 'error500' }) });
    const spans = (r.body._trace?.spans ?? []).filter((s) => s.service === 'inventory');
    expect(spans.map((s) => s.attempt)).toEqual([1, 2, 3]);
    for (let i = 1; i < spans.length; i++) {
      const gap = at(spans, i).startMs - (at(spans, i - 1).startMs + at(spans, i - 1).durationMs);
      const wait = POLICIES.inventory.backoffMs * i * SCALE;
      expect(gap).toBeGreaterThanOrEqual(wait - 1);
      expect(gap).toBeLessThan(wait + 150); // loose: only proves we do not wait for something else
    }
    expect(r.body._trace?.decisions.slice(0, 2)).toEqual([
      `inventory attempt 1 returned 500 → retry in ${ms(100)} ms`,
      `inventory attempt 2 returned 500 → retry in ${ms(200)} ms`,
    ]);
  });

  it('timeouts are enforced by the gateway, not the upstream', async () => {
    const r = await order({ headers: faults({ inventory: 'timeout' }) });
    const spans = (r.body._trace?.spans ?? []).filter((s) => s.service === 'inventory');
    for (const s of spans) {
      expect(s.httpStatus).toBeUndefined();
      expect(s.durationMs).toBeGreaterThanOrEqual(POLICIES.inventory.timeoutMs * SCALE - 1);
      expect(s.durationMs).toBeLessThan(POLICIES.inventory.hangMs * SCALE);
    }
    expect(r.body._trace?.decisions[0]).toBe(`inventory attempt 1 timed out after ${ms(800)} ms → retry in ${ms(100)} ms`);
  });
});

describe('handleOrder: payments (critical, never retried)', () => {
  it.each([
    ['business', 402, 'PAYMENT_DECLINED', false, true, false],
    ['error503', 503, 'PAYMENTS_UNAVAILABLE', true, true, false],
    ['flaky', 503, 'PAYMENTS_UNAVAILABLE', true, true, false],
    ['error500', 502, 'PAYMENTS_ERROR', true, true, false],
    ['timeout', 504, 'PAYMENT_STATUS_UNKNOWN', false, false, true],
    ['malformed', 502, 'PAYMENT_STATUS_UNKNOWN', false, false, true],
  ] as const)('%s → %i %s', async (fault, status, code, retryable, compensated, reconcile) => {
    const { calls, fetchImpl } = recording();
    const r = await order({ fetchImpl, headers: { ...faults({ payments: fault }), 'x-route-inventory': 'new' } });
    expect(r.status).toBe(status);
    expect(err(r.body)).toMatchObject({ code, service: 'payments', retryable, compensated, reconcile });
    expect(r.headers.get('retry-after')).toBe(status === 503 ? '30' : null);
    expect(calls.filter((c) => c.url.includes('/payments/'))).toHaveLength(1);
    const releases = calls.filter((c) => c.method === 'DELETE');
    expect(releases.map((c) => c.url)).toEqual(
      compensated ? [`${ORIGIN}/svc/inventory/v2/reservations/${reservationIdFor(DEFAULT_REQUEST)}`] : [],
    );
    if (compensated) {
      expect(spanKeys(r.body).at(-1)).toBe('inventory.release#1=ok');
      expect(at(releases, 0).headers.get('x-fault')).toBeNull();
      expect(r.body._trace?.decisions).toContain('payment failed → release reservation');
    }
  });

  it('reports compensated:false when the release itself fails', async () => {
    const { fetchImpl } = recording((rec) => (rec.method === 'DELETE' ? new Response('{}', { status: 500 }) : undefined));
    const r = await order({ fetchImpl, headers: faults({ payments: 'business' }) });
    expect(r.status).toBe(402);
    expect(err(r.body)).toMatchObject({ compensated: false, reconcile: false });
    expect(spanKeys(r.body).at(-1)).toBe('inventory.release#1=http_500');
  });
});

describe('handleOrder: attempt classification with a fake upstream', () => {
  /** Replace the inventory reserve answer; everything else is the real upstream. */
  const inventoryAnswers = (make: (signal: AbortSignal | undefined) => Promise<Response> | Response) =>
    recording((rec, signal) => (rec.url.endsWith('/reservations') && rec.method === 'POST' ? make(signal) : undefined));

  it.each([
    ['418 teapot', () => new Response('{}', { status: 418 }), 'malformed', 502, 'INVENTORY_BAD_RESPONSE'],
    ['non-JSON 200', () => new Response('<html>hi</html>', { status: 200 }), 'malformed', 502, 'INVENTORY_BAD_RESPONSE'],
    ['schema-invalid 200', () => Response.json({ reservationId: 1 }), 'malformed', 502, 'INVENTORY_BAD_RESPONSE'],
    ['wrong reservation id', () => Response.json({ reservation_id: 'res_other', unit_price_cents: '1' }), 'malformed', 502, 'INVENTORY_BAD_RESPONSE'],
    ['500', () => new Response('', { status: 500 }), 'http_500', 502, 'INVENTORY_ERROR'],
    ['502', () => new Response('', { status: 502 }), 'http_500', 502, 'INVENTORY_ERROR'],
    ['503', () => new Response('', { status: 503 }), 'http_503', 503, 'INVENTORY_UNAVAILABLE'],
    ['network error', () => Promise.reject(new TypeError('fetch failed')), 'timeout', 504, 'INVENTORY_TIMEOUT'],
  ] as const)('%s → %s', async (_label, make, outcome, status, code) => {
    const { calls, fetchImpl } = inventoryAnswers(make);
    const r = await order({ fetchImpl });
    expect(r.status).toBe(status);
    expect(err(r.body).code).toBe(code);
    expect(spanKeys(r.body).filter((k) => k.startsWith('inventory'))).toEqual([1, 2, 3].map((n) => `inventory.reserve#${n}=${outcome}`));
    expect(calls.filter((c) => c.url.endsWith('/reservations')).map((c) => c.headers.get('x-attempt'))).toEqual(['1', '2', '3']);
  });

  it('aborts a hanging upstream at the timeout budget', async () => {
    const hang = (signal: AbortSignal | undefined) =>
      new Promise<Response>((_resolve, reject) => {
        signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      });
    const { fetchImpl } = inventoryAnswers(hang);
    const t = performance.now();
    const r = await order({ fetchImpl });
    const elapsed = performance.now() - t;
    expect(r.status).toBe(504);
    // 3 timeouts + 2 backoffs, plus the healthy users call.
    const floor = ms(3 * 800 + 100 + 200);
    expect(elapsed).toBeGreaterThanOrEqual(floor);
    expect(elapsed).toBeLessThan(floor + ms(2500)); // well below even one full upstream hang
  });

  it('a body that stalls past the deadline counts as a timeout', async () => {
    const stalled = (signal: AbortSignal | undefined) =>
      new Response(
        new ReadableStream({
          start(controller) {
            signal?.addEventListener('abort', () => controller.error(new DOMException('aborted', 'AbortError')));
          },
        }),
        { status: 200 },
      );
    const { fetchImpl } = inventoryAnswers(stalled);
    const r = await order({ fetchImpl });
    expect(r.status).toBe(504);
    expect(spanKeys(r.body).filter((k) => k.startsWith('inventory'))).toHaveLength(3);
  });
});

describe('handleOrder: upstream base URL', () => {
  const firstUrl = async (opts: { upstreamBase?: string }) => {
    const { calls, fetchImpl } = recording();
    const res = await handleOrder(
      new Request('https://flowshift.example/api/orders', { method: 'POST', body: JSON.stringify(DEFAULT_REQUEST) }),
      { fetchImpl, ...opts },
    );
    expect(res.status).toBe(201);
    return at(calls, 0).url;
  };
  afterEach(() => {
    delete process.env.UPSTREAM_BASE_URL;
  });

  it('prefers the option, then UPSTREAM_BASE_URL, then the request origin', async () => {
    process.env.UPSTREAM_BASE_URL = 'http://env.example/';
    expect(await firstUrl({ upstreamBase: 'http://opt.example/' })).toBe('http://opt.example/svc/users/v1/users/u_100');
    expect(await firstUrl({})).toBe('http://env.example/svc/users/v1/users/u_100');
    delete process.env.UPSTREAM_BASE_URL;
    expect(await firstUrl({})).toBe('https://flowshift.example/svc/users/v1/users/u_100');
  });
});
