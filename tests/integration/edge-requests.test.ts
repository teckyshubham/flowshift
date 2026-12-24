/**
 * Regression tests from the independent review: unusual but allowed ids that
 * collide with Object.prototype keys, and invalid input. The real gateway and
 * the oracle must agree on all of them, on every routing.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HEADERS, ORDER_ENDPOINT, SERVICES, VERSIONS, healthyScenario, type OrderResponseBody, type Scenario } from '../../shared/contract.js';
import { compare, predict } from '../../shared/expected.js';
import { startServer } from '../../scripts/dev-api.js';
import { POST } from '../../api/orders.js';

let server: { url: string; close(): Promise<void> };
let saved: string | undefined;
beforeAll(async () => {
  saved = process.env.TIME_SCALE;
  process.env.TIME_SCALE = '0.5';
  server = await startServer(0);
});
afterAll(async () => {
  await server.close();
  if (saved === undefined) delete process.env.TIME_SCALE;
  else process.env.TIME_SCALE = saved;
});

async function post(scenario: Scenario, body: unknown) {
  const headers: Record<string, string> = { 'content-type': 'application/json', [HEADERS.trace]: '1' };
  for (const s of SERVICES) {
    headers[HEADERS.route(s)] = scenario.routing[s];
    headers[HEADERS.fault(s)] = scenario.faults[s];
  }
  const res = await fetch(server.url + ORDER_ENDPOINT, { method: 'POST', headers, body: JSON.stringify(body) });
  return { status: res.status, headers: Object.fromEntries(res.headers.entries()), body: (await res.json()) as OrderResponseBody };
}

const TRICKY = [
  { userId: '__proto__', sku: 'SKU-MUG', quantity: 1 },
  { userId: 'toString', sku: 'SKU-MUG', quantity: 1 },
  { userId: 'valueOf', sku: 'constructor', quantity: 2 },
  { userId: 'u_100', sku: 'toString', quantity: 1 },
  { userId: 'u_100', sku: 'hasOwnProperty', quantity: 3 },
  // invalid → 400 on both sides
  { userId: '', sku: 'SKU-MUG', quantity: 1 },
  { userId: 'u 1', sku: 'SKU-MUG', quantity: 1 },
  { userId: 'a.b', sku: 'SKU-MUG', quantity: 1 },
  { userId: 'u_100', sku: '', quantity: 1 },
  { userId: 'u_100', sku: 'SKU-MUG', quantity: 0 },
  { userId: 'u_100', sku: 'SKU-MUG', quantity: 100 },
  { userId: 'u_100', sku: 'SKU-MUG', quantity: 1.5 },
];

describe('edge-case requests: gateway agrees with the oracle', () => {
  for (const v of VERSIONS) {
    it.each(TRICKY)(`${v}: %o`, async (req) => {
      const scenario = healthyScenario(v);
      const actual = await post(scenario, req);
      const result = compare(predict(scenario, req), actual);
      expect(result.mismatches).toEqual([]);
    });
  }
  it('invalid input is predicted as 400 with no upstream calls', () => {
    const r = predict(healthyScenario(), { userId: 'a.b', sku: 'x', quantity: 1 });
    expect(r).toMatchObject({ status: 400, code: 'INVALID_REQUEST', retryable: false, calls: [] });
  });
});

describe('order API rate limit', () => {
  it('answers 429 with Retry-After once an IP exceeds the limit', async () => {
    const make = () =>
      new Request('http://x/api/orders', { method: 'POST', headers: { 'x-forwarded-for': '203.0.113.9' }, body: 'not json' });
    let last: Response | undefined;
    for (let i = 0; i < 121; i++) last = await POST(make());
    expect(last?.status).toBe(429);
    expect(last?.headers.get('retry-after')).toMatch(/^\d+$/);
    const other = await POST(new Request('http://x/api/orders', { method: 'POST', headers: { 'x-forwarded-for': '203.0.113.10' }, body: 'not json' }));
    expect(other.status).toBe(400);
  });
});
