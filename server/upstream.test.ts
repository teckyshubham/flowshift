import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  FAULTS,
  POLICIES,
  UPSTREAM_PATHS,
  VERSIONS,
  type Fault,
  type ServiceName,
  type Version,
} from '../shared/contract.js';
import {
  ChargeV1,
  ChargeV2,
  MALFORMED_BODY,
  ReserveV1,
  ReserveV2,
  UserV1,
  UserV2,
} from '../shared/shapes.js';
import { handleUpstream, matchRoute, parseAttempt, parseFault, resolveUpstreamPath } from './upstream.js';

const ORIGIN = 'http://upstream.test';
const SCALE = '0.01';

interface CallOpts {
  fault?: string;
  attempt?: string;
  body?: unknown;
  rawBody?: string;
  signal?: AbortSignal;
}

async function call(method: string, path: string, opts: CallOpts = {}): Promise<{ status: number; body: unknown; res: Response }> {
  const headers: Record<string, string> = {};
  if (opts.fault !== undefined) headers['x-fault'] = opts.fault;
  if (opts.attempt !== undefined) headers['x-attempt'] = opts.attempt;
  const body = opts.rawBody ?? (opts.body === undefined ? undefined : JSON.stringify(opts.body));
  const res = await handleUpstream(
    new Request(`${ORIGIN}${path}`, {
      method,
      headers,
      ...(body === undefined ? {} : { body }),
      ...(opts.signal === undefined ? {} : { signal: opts.signal }),
    }),
  );
  const text = await res.text();
  return { status: res.status, body: text === '' ? undefined : (JSON.parse(text) as unknown), res };
}

const reserveBody = (v: Version, sku = 'SKU-MUG', rid = 'res_abc') =>
  v === 'legacy' ? { sku_code: sku, qty: 2, reservation_id: rid } : { sku, quantity: 2, reservationId: rid };
const chargeBody = (v: Version, ref = 'pay_abc') =>
  v === 'legacy'
    ? { customer: 'u_100', amount_cents: 100, txn_ref: ref }
    : { userId: 'u_100', amount: { value: 100, currency: 'USD' }, idempotencyKey: ref };

/** Primary op of each service, as a callable. */
const PRIMARY: Record<ServiceName, (v: Version, o?: CallOpts) => ReturnType<typeof call>> = {
  users: (v, o) => call('GET', UPSTREAM_PATHS.getUser(v, 'u_100'), o),
  inventory: (v, o) => call('POST', UPSTREAM_PATHS.reserve(v), { body: reserveBody(v), ...o }),
  payments: (v, o) => call('POST', UPSTREAM_PATHS.charge(v), { body: chargeBody(v), ...o }),
};

const SUCCESS_SCHEMA = {
  users: { legacy: UserV1, new: UserV2 },
  inventory: { legacy: ReserveV1, new: ReserveV2 },
  payments: { legacy: ChargeV1, new: ChargeV2 },
} as const;

let savedScale: string | undefined;
beforeEach(() => {
  savedScale = process.env.TIME_SCALE;
  process.env.TIME_SCALE = SCALE;
});
afterEach(() => {
  if (savedScale === undefined) delete process.env.TIME_SCALE;
  else process.env.TIME_SCALE = savedScale;
});

describe('routing helpers', () => {
  it('matches every route and version', () => {
    expect(matchRoute('GET', '/svc/users/v1/users/u_1')).toEqual({ op: 'getUser', service: 'users', version: 'legacy', userId: 'u_1' });
    expect(matchRoute('GET', '/svc/users/v2/users/a%20b')).toEqual({ op: 'getUser', service: 'users', version: 'new', userId: 'a b' });
    expect(matchRoute('POST', '/svc/inventory/v2/reservations')).toMatchObject({ op: 'reserve', version: 'new' });
    expect(matchRoute('DELETE', '/svc/inventory/v1/reservations/r1')).toMatchObject({ op: 'release', reservationId: 'r1' });
    expect(matchRoute('POST', '/svc/payments/v1/charges')).toMatchObject({ op: 'charge', version: 'legacy' });
  });
  it('rejects unknown paths, versions and methods', () => {
    expect(matchRoute('GET', '/svc/users/v3/users/u_1')).toBeUndefined();
    expect(matchRoute('POST', '/svc/users/v1/users/u_1')).toBeUndefined();
    expect(matchRoute('GET', '/svc/inventory/v1/reservations')).toBeUndefined();
    expect(matchRoute('GET', '/svc/users/v1/users/%E0%A4%A')).toBeUndefined();
    expect(matchRoute('GET', '/svc/nope')).toBeUndefined();
  });
  it('resolves the path from /svc or from the rewrite query param', () => {
    expect(resolveUpstreamPath(new URL('http://x/svc/users/v1/users/u'))).toBe('/svc/users/v1/users/u');
    expect(resolveUpstreamPath(new URL('http://x/api/upstream?path=users/v1/users/u'))).toBe('/svc/users/v1/users/u');
    expect(resolveUpstreamPath(new URL('http://x/api/upstream?path=/payments/v2/charges'))).toBe('/svc/payments/v2/charges');
    expect(resolveUpstreamPath(new URL('http://x/api/upstream'))).toBe('/api/upstream');
  });
  it('parses fault and attempt headers', () => {
    expect(parseFault(null)).toBe('none');
    for (const f of FAULTS) expect(parseFault(f)).toBe(f);
    expect(parseFault('explode')).toBeUndefined();
    expect(parseAttempt(null)).toBe(1);
    expect(parseAttempt('3')).toBe(3);
    expect(parseAttempt('0')).toBeUndefined();
    expect(parseAttempt('x')).toBeUndefined();
    expect(parseAttempt('-1')).toBeUndefined();
  });
});

describe('handleUpstream', () => {
  it('404s unknown routes with JSON', async () => {
    const r = await call('GET', '/svc/unknown/v1/thing');
    expect(r.status).toBe(404);
    expect(r.res.headers.get('content-type')).toContain('application/json');
  });

  it('serves the Vercel-rewritten form of a path', async () => {
    const r = await call('GET', '/api/upstream?path=users/v2/users/u_300');
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ id: 'u_300', name: 'Lena Fischer', tier: 'gold' });
  });

  describe.each(VERSIONS)('%s version', (v) => {
    it('returns deterministic data in the right dialect', async () => {
      const u = await PRIMARY.users(v);
      expect(u.body).toEqual(
        v === 'legacy'
          ? { user_id: 'u_100', full_name: 'Asha Rao', loyalty_tier: 'GOLD' }
          : { id: 'u_100', name: 'Asha Rao', tier: 'gold' },
      );
      const unknown = await call('GET', UPSTREAM_PATHS.getUser(v, 'zed'));
      expect(unknown.body).toEqual(
        v === 'legacy'
          ? { user_id: 'zed', full_name: 'Customer zed', loyalty_tier: 'STANDARD' }
          : { id: 'zed', name: 'Customer zed', tier: 'standard' },
      );
      const inv = await PRIMARY.inventory(v);
      expect(inv.body).toEqual(
        v === 'legacy'
          ? { reservation_id: 'res_abc', unit_price_cents: '1499' }
          : { reservationId: 'res_abc', unitPrice: { amount: 1499, currency: 'USD' } },
      );
      const pay = await PRIMARY.payments(v);
      expect(pay.body).toEqual(v === 'legacy' ? { txn_id: 'pay_abc', state: 'CAPTURED' } : { paymentId: 'pay_abc', status: 'succeeded' });
    });

    it('uses the default price for unknown SKUs', async () => {
      const r = await call('POST', UPSTREAM_PATHS.reserve(v), { body: reserveBody(v, 'SKU-NEW') });
      expect(JSON.stringify(r.body)).toContain('2500');
    });

    it('rejects the other version\'s dialect, bad JSON and missing bodies with 400', async () => {
      const other: Version = v === 'legacy' ? 'new' : 'legacy';
      expect((await call('POST', UPSTREAM_PATHS.reserve(v), { body: reserveBody(other) })).status).toBe(400);
      expect((await call('POST', UPSTREAM_PATHS.charge(v), { body: chargeBody(other) })).status).toBe(400);
      expect((await call('POST', UPSTREAM_PATHS.charge(v), { rawBody: '{nope' })).status).toBe(400);
      expect((await call('POST', UPSTREAM_PATHS.reserve(v))).status).toBe(400);
      const zeroQty = v === 'legacy' ? { sku_code: 'a', qty: 0, reservation_id: 'r' } : { sku: 'a', quantity: 0, reservationId: 'r' };
      expect((await call('POST', UPSTREAM_PATHS.reserve(v), { body: zeroQty })).status).toBe(400);
    });

    it('rejects invalid fault and attempt headers with 400', async () => {
      expect((await PRIMARY.users(v, { fault: 'explode' })).status).toBe(400);
      expect((await PRIMARY.users(v, { attempt: 'zero' })).status).toBe(400);
    });

    it('error bodies use the version dialect', async () => {
      const r = await PRIMARY.users(v, { fault: 'business' });
      if (v === 'legacy') expect(r.body).toEqual({ error_code: 'USER_NOT_FOUND', error_message: expect.any(String) });
      else expect(r.body).toEqual({ error: { code: 'user_not_found', message: expect.any(String) } });
    });

    const services: ServiceName[] = ['users', 'inventory', 'payments'];
    const cases: [ServiceName, Fault][] = services.flatMap((s) => FAULTS.map((f): [ServiceName, Fault] => [s, f]));
    it.each(cases)('%s with fault %s behaves as specified', async (service, fault) => {
      const r = await PRIMARY[service](v, { fault });
      const schema = SUCCESS_SCHEMA[service][v];
      switch (fault) {
        case 'none':
        case 'latency':
        case 'timeout': // eventually answers 200 (the gateway has given up by then)
          expect(r.status).toBe(200);
          expect(schema.safeParse(r.body).success).toBe(true);
          break;
        case 'error500':
          expect(r.status).toBe(500);
          break;
        case 'error503':
          expect(r.status).toBe(503);
          break;
        case 'malformed':
          expect(r.status).toBe(200);
          expect(r.body).toEqual(MALFORMED_BODY);
          expect(schema.safeParse(r.body).success).toBe(false);
          break;
        case 'flaky':
          expect(r.status).toBe(503);
          break;
        case 'business':
          expect(r.status).toBe(POLICIES[service].businessStatus);
          break;
      }
      if (r.status >= 400) expect(r.body).toBeTypeOf('object');
      expect(r.res.headers.get('content-type')).toContain('application/json');
    });

    it.each(['users', 'inventory', 'payments'] as const)('%s flaky: 503 on attempt 1, success on attempts 2+', async (s) => {
      expect((await PRIMARY[s](v, { fault: 'flaky', attempt: '1' })).status).toBe(503);
      for (const attempt of ['2', '3', '7']) {
        const r = await PRIMARY[s](v, { fault: 'flaky', attempt });
        expect(r.status).toBe(200);
        expect(SUCCESS_SCHEMA[s][v].safeParse(r.body).success).toBe(true);
      }
    });

    it('release ignores every fault (even invalid ones) and returns 200', async () => {
      for (const fault of [...FAULTS, 'explode']) {
        const r = await call('DELETE', UPSTREAM_PATHS.release(v, 'res_xyz'), { fault, attempt: '1' });
        expect(r.status).toBe(200);
        expect(r.body).toEqual(
          v === 'legacy' ? { reservation_id: 'res_xyz', released: true } : { reservationId: 'res_xyz', status: 'released' },
        );
      }
    });
  });
});

describe('simulated latency', () => {
  const timed = async (fn: () => Promise<unknown>): Promise<number> => {
    const t = performance.now();
    await fn();
    return performance.now() - t;
  };

  it('respects TIME_SCALE for base latency, latency fault and hang', async () => {
    process.env.TIME_SCALE = '0.1';
    const p = POLICIES.payments;
    const base = await timed(() => PRIMARY.payments('legacy'));
    expect(base).toBeGreaterThanOrEqual(p.baseLatencyMs.legacy * 0.1 - 1);
    expect(base).toBeLessThan(p.baseLatencyMs.legacy * 0.1 + 40);
    const slow = await timed(() => PRIMARY.payments('legacy', { fault: 'latency' }));
    expect(slow).toBeGreaterThanOrEqual((p.baseLatencyMs.legacy + p.latencyFaultMs) * 0.1 - 1);
    const hang = await timed(() => PRIMARY.users('new', { fault: 'timeout' }));
    expect(hang).toBeGreaterThanOrEqual(POLICIES.users.hangMs * 0.1 - 1);
  });

  it('new versions are faster than legacy ones', async () => {
    process.env.TIME_SCALE = '0.1';
    const legacy = await timed(() => PRIMARY.payments('legacy'));
    const fresh = await timed(() => PRIMARY.payments('new'));
    expect(fresh).toBeLessThan(legacy);
  });

  it('stops sleeping when the caller aborts', async () => {
    process.env.TIME_SCALE = '1';
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 20);
    const elapsed = await timed(() => PRIMARY.users('legacy', { fault: 'timeout', signal: controller.signal }).catch(() => undefined));
    expect(elapsed).toBeLessThan(500); // hang is 2500 ms unscaled
  });
});
