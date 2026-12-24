import { describe, expect, it } from 'vitest';
import {
  DEFAULT_REQUEST,
  FAULTS,
  POLICIES,
  SERVICES,
  healthyScenario,
  stableId,
  totalFor,
  type Scenario,
} from './contract.js';
import { allFaultCombinations, compare, failureMatrix, outcomeFor, predict } from './expected.js';

const withFaults = (faults: Partial<Scenario['faults']>, version: 'legacy' | 'new' = 'legacy'): Scenario => {
  const s = healthyScenario(version);
  return { ...s, faults: { ...s.faults, ...faults } };
};
const sig = (s: Scenario) => predict(s, DEFAULT_REQUEST).calls.map((c) => `${c.service}.${c.op}#${c.attempt}=${c.outcome}`);

describe('predict — happy path', () => {
  it('confirms the order with the gold discount', () => {
    const r = predict(healthyScenario(), DEFAULT_REQUEST);
    expect(r.status).toBe(201);
    expect(r.total).toBe(Math.floor((4999 * 2 * 90) / 100)); // 8998
    expect(r.degraded).toEqual([]);
    expect(sig(healthyScenario())).toEqual(['users.getUser#1=ok', 'inventory.reserve#1=ok', 'payments.charge#1=ok']);
  });

  it('is identical for legacy and new routing apart from the version tag', () => {
    const a = predict(healthyScenario('legacy'), DEFAULT_REQUEST);
    const b = predict(healthyScenario('new'), DEFAULT_REQUEST);
    expect({ ...a, calls: a.calls.map((c) => ({ ...c, version: 'x' })) }).toEqual({
      ...b,
      calls: b.calls.map((c) => ({ ...c, version: 'x' })),
    });
  });
});

describe('predict — users (non-critical)', () => {
  it.each(['timeout', 'error500', 'error503', 'malformed'] as const)('%s → retried once, then degrade to guest', (fault) => {
    const r = predict(withFaults({ users: fault }), DEFAULT_REQUEST);
    expect(r.status).toBe(201);
    expect(r.degraded).toEqual(['users']);
    expect(r.total).toBe(4999 * 2); // no gold discount for a guest
    expect(r.calls.filter((c) => c.service === 'users')).toHaveLength(2);
  });
  it('flaky → succeeds on the retry, not degraded', () => {
    const r = predict(withFaults({ users: 'flaky' }), DEFAULT_REQUEST);
    expect(r.status).toBe(201);
    expect(r.degraded).toEqual([]);
    expect(sig(withFaults({ users: 'flaky' })).slice(0, 2)).toEqual(['users.getUser#1=http_503', 'users.getUser#2=ok']);
  });
  it('business → 404, never retried, stops the flow', () => {
    const r = predict(withFaults({ users: 'business' }), DEFAULT_REQUEST);
    expect(r).toMatchObject({ status: 404, code: 'USER_NOT_FOUND', retryable: false });
    expect(r.calls).toHaveLength(1);
  });
});

describe('predict — inventory (critical, 2 retries)', () => {
  it.each([
    ['timeout', 504, 'INVENTORY_TIMEOUT', undefined],
    ['error503', 503, 'INVENTORY_UNAVAILABLE', '30'],
    ['error500', 502, 'INVENTORY_ERROR', undefined],
    ['malformed', 502, 'INVENTORY_BAD_RESPONSE', undefined],
  ] as const)('%s → %i %s after 3 attempts, payments never called', (fault, status, code, retryAfter) => {
    const r = predict(withFaults({ inventory: fault }), DEFAULT_REQUEST);
    expect(r).toMatchObject({ status, code, retryable: true, compensated: false });
    expect(r.retryAfter).toBe(retryAfter);
    expect(r.calls.filter((c) => c.service === 'inventory')).toHaveLength(3);
    expect(r.calls.some((c) => c.service === 'payments')).toBe(false);
  });
  it('business → 409 OUT_OF_STOCK, single attempt', () => {
    expect(predict(withFaults({ inventory: 'business' }), DEFAULT_REQUEST)).toMatchObject({ status: 409, code: 'OUT_OF_STOCK' });
    expect(sig(withFaults({ inventory: 'business' }))).toHaveLength(2);
  });
});

describe('predict — payments (critical, never retried)', () => {
  it.each([
    ['business', 402, 'PAYMENT_DECLINED', true, false, false],
    ['error503', 503, 'PAYMENTS_UNAVAILABLE', true, false, true],
    ['flaky', 503, 'PAYMENTS_UNAVAILABLE', true, false, true],
    ['error500', 502, 'PAYMENTS_ERROR', true, false, true],
    ['timeout', 504, 'PAYMENT_STATUS_UNKNOWN', false, true, false],
    ['malformed', 502, 'PAYMENT_STATUS_UNKNOWN', false, true, false],
  ] as const)('%s → %i %s', (fault, status, code, compensated, reconcile, retryable) => {
    const r = predict(withFaults({ payments: fault }), DEFAULT_REQUEST);
    expect(r).toMatchObject({ status, code, compensated, reconcile, retryable });
    expect(r.calls.filter((c) => c.service === 'payments')).toHaveLength(1);
    expect(r.calls.at(-1)?.op).toBe(compensated ? 'release' : 'charge');
  });
});

describe('predict — global invariants over all 512 fault combinations × 2 routings', () => {
  const routings = [healthyScenario('legacy').routing, healthyScenario('new').routing];
  const all = routings.flatMap((routing) => allFaultCombinations().map((faults) => ({ routing, faults })));

  it('covers 1024 scenarios', () => expect(all).toHaveLength(1024));

  it.each([
    ['payments is never retried', (s: Scenario) => predict(s, DEFAULT_REQUEST).calls.filter((c) => c.op === 'charge').every((c) => c.attempt === 1)],
    ['attempts never exceed 1 + maxRetries', (s: Scenario) => predict(s, DEFAULT_REQUEST).calls.every((c) => c.op === 'release' || c.attempt <= 1 + POLICIES[c.service].maxRetries)],
    ['a release happens only after a successful reserve and a failed charge', (s: Scenario) => {
      const r = predict(s, DEFAULT_REQUEST);
      const released = r.calls.some((c) => c.op === 'release');
      const reserved = r.calls.some((c) => c.op === 'reserve' && c.outcome === 'ok');
      const charged = r.calls.some((c) => c.op === 'charge' && c.outcome === 'ok');
      return released === r.compensated && (!released || (reserved && !charged));
    }],
    ['2xx only when every critical call succeeded', (s: Scenario) => {
      const r = predict(s, DEFAULT_REQUEST);
      const okCritical = (op: string) => r.calls.some((c) => c.op === op && c.outcome === 'ok');
      return (r.status === 201) === (okCritical('reserve') && okCritical('charge'));
    }],
    ['errors always carry a code and a retryable flag; successes never do', (s: Scenario) => {
      const r = predict(s, DEFAULT_REQUEST);
      return r.status >= 400 ? r.code !== undefined && r.retryable !== undefined : r.code === undefined;
    }],
    ['reconcile and compensated are never both true', (s: Scenario) => {
      const r = predict(s, DEFAULT_REQUEST);
      return !(r.reconcile && r.compensated);
    }],
    ['every call uses the routed version', (s: Scenario) => predict(s, DEFAULT_REQUEST).calls.every((c) => c.version === s.routing[c.service])],
    ['Retry-After is present exactly on 503', (s: Scenario) => {
      const r = predict(s, DEFAULT_REQUEST);
      return (r.retryAfter !== undefined) === (r.status === 503);
    }],
  ])('%s', (_name, invariant) => {
    for (const s of all) expect(invariant(s), JSON.stringify(s)).toBe(true);
  });
});

describe('outcomeFor', () => {
  it('flaky fails only the first attempt', () => {
    expect([1, 2, 3].map((n) => outcomeFor('flaky', n))).toEqual(['http_503', 'ok', 'ok']);
  });
  it('maps every fault', () => {
    for (const f of FAULTS) expect(outcomeFor(f, 2)).toBeTypeOf('string');
  });
});

describe('failureMatrix', () => {
  it('has one row per service × fault', () => {
    const rows = failureMatrix(DEFAULT_REQUEST);
    expect(rows).toHaveLength(SERVICES.length * FAULTS.length);
    expect(rows.filter((r) => r.fault === 'none').every((r) => r.expected.status === 201)).toBe(true);
  });
});

describe('compare', () => {
  const s = healthyScenario();
  const expected = predict(s, DEFAULT_REQUEST);
  const spans = expected.calls.map((c, i) => ({
    id: String(i), ...c, method: 'GET' as const, path: '/', startMs: 0, durationMs: 1,
  }));
  const body = {
    orderId: 'ord_x', status: 'confirmed' as const,
    user: { id: 'u_100', name: 'Asha Rao', tier: 'gold' as const },
    item: { sku: 'SKU-HOODIE', quantity: 2, unitPrice: 4999 },
    total: expected.total ?? 0, currency: 'USD' as const, reservationId: 'r', paymentId: 'p', degraded: [],
    _trace: { requestId: 'req', totalMs: 1, spans, decisions: [] },
  };

  it('matches an identical response', () => {
    expect(compare(expected, { status: 201, headers: {}, body })).toEqual({ match: true, mismatches: [] });
  });
  it('reports status, total and call-sequence differences', () => {
    const r = compare(expected, {
      status: 200,
      headers: {},
      body: { ...body, total: 1, _trace: { ...body._trace, spans: spans.slice(0, 2) } },
    });
    expect(r.match).toBe(false);
    expect(r.mismatches.map((x) => x.split(':')[0])).toEqual(['status', 'total', 'upstream calls']);
  });
  it('flags a missing trace', () => {
    const { _trace: _ignored, ...noTrace } = body;
    expect(compare(expected, { status: 201, headers: {}, body: noTrace }).mismatches).toContain('trace: missing (send x-flowshift-trace: 1)');
  });
  it('checks error fields and headers case-insensitively', () => {
    const e = predict(withFaults({ inventory: 'error503' }), DEFAULT_REQUEST);
    const errBody = {
      error: { code: 'INVENTORY_UNAVAILABLE' as const, message: 'x', retryable: true, requestId: 'r' },
      _trace: { requestId: 'r', totalMs: 1, decisions: [], spans: e.calls.map((c, i) => ({ id: String(i), ...c, method: 'GET' as const, path: '/', startMs: 0, durationMs: 1 })) },
    };
    expect(compare(e, { status: 503, headers: { 'Retry-After': '30' }, body: errBody }).match).toBe(true);
    expect(compare(e, { status: 503, headers: {}, body: errBody }).mismatches[0]).toMatch(/^retry-after header/);
  });
});

describe('contract helpers', () => {
  it('stableId is deterministic and version-independent', () => {
    expect(stableId('ord', 'a', 'b')).toBe(stableId('ord', 'a', 'b'));
    expect(stableId('ord', 'a', 'b')).not.toBe(stableId('ord', 'a', 'c'));
    expect(stableId('ord', 'a')).toMatch(/^ord_[0-9a-f]{8}$/);
  });
  it('gold discount rounds down to the cent', () => {
    expect(totalFor(1499, 1, 'gold')).toBe(1349);
    expect(totalFor(1499, 1, 'standard')).toBe(1499);
  });
});
