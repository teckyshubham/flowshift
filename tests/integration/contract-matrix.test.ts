/**
 * Double validation: the real gateway (real HTTP, real timeouts, real retries)
 * against the independent oracle in shared/expected.ts, for every combination
 * of upstream faults on both all-legacy and all-new routing, plus every mixed
 * routing. Also proves migration parity: legacy and new give the client the
 * exact same answer for the same faults.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  DEFAULT_REQUEST,
  HEADERS,
  ORDER_ENDPOINT,
  SERVICES,
  VERSIONS,
  type OrderRequest,
  type OrderResponseBody,
  type Scenario,
  type Version,
} from '../../shared/contract.js';
import { allFaultCombinations, compare, predict } from '../../shared/expected.js';
import { startServer } from '../../scripts/dev-api.js';

/**
 * The tightest race in the matrix is a healthy-but-slow upstream vs. the
 * gateway timeout: margin = (timeout − base − latency fault) × TIME_SCALE.
 * At 0.1 that is 40 ms, and OS scheduling stalls of 100-250 ms were measured
 * on a heavily loaded host (load average > 100), flipping healthy calls into
 * timeouts; even at load ~20, 0.1 with 8 in flight saw 100 ms stalls. 0.5 gives
 * a 200 ms margin. The work is I/O-bound (sleeps), so 16 requests in flight
 * keep the file fast while event-loop lag stays far below that margin.
 */
const TIME_SCALE = process.env.MATRIX_TIME_SCALE ?? '0.5';
const CONCURRENCY = 16;
/** Per-test budget: one 512-request sweep takes ~20 s at the defaults. */
const MATRIX_TIMEOUT_MS = 90_000;

interface Actual {
  status: number;
  headers: Record<string, string>;
  body: OrderResponseBody;
}

let server: { url: string; close(): Promise<void> };
let savedScale: string | undefined;

beforeAll(async () => {
  savedScale = process.env.TIME_SCALE;
  process.env.TIME_SCALE = TIME_SCALE;
  server = await startServer(0);
  // Warm up: the first requests pay for JIT and connection setup, which is not what we are testing.
  for (const v of VERSIONS) {
    await post({ routing: uniform(v), faults: { users: 'none', inventory: 'none', payments: 'business' } }, DEFAULT_REQUEST);
  }
});

afterAll(async () => {
  await server.close();
  if (savedScale === undefined) delete process.env.TIME_SCALE;
  else process.env.TIME_SCALE = savedScale;
});

async function post(scenario: Scenario, request: OrderRequest): Promise<Actual> {
  const headers: Record<string, string> = { 'content-type': 'application/json', [HEADERS.trace]: '1' };
  for (const s of SERVICES) {
    headers[HEADERS.route(s)] = scenario.routing[s];
    headers[HEADERS.fault(s)] = scenario.faults[s];
  }
  const res = await fetch(`${server.url}${ORDER_ENDPOINT}`, { method: 'POST', headers, body: JSON.stringify(request) });
  const out: Record<string, string> = {};
  res.headers.forEach((v, k) => {
    out[k] = v;
  });
  return { status: res.status, headers: out, body: (await res.json()) as OrderResponseBody };
}

/** Run tasks with at most `limit` in flight; results keep input order. */
async function pool<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

const uniform = (v: Version): Scenario['routing'] => ({ users: v, inventory: v, payments: v });

/** Every routing where the services are not all on the same version (2³ − 2 = 6) plus the 2 uniform ones = 8. */
function allRoutings(): Scenario['routing'][] {
  const out: Scenario['routing'][] = [];
  for (const users of VERSIONS) for (const inventory of VERSIONS) for (const payments of VERSIONS) out.push({ users, inventory, payments });
  return out;
}

/** Fault sets that together exercise every branch of the flow. */
const REPRESENTATIVE_FAULTS: Scenario['faults'][] = [
  { users: 'none', inventory: 'none', payments: 'none' },
  { users: 'timeout', inventory: 'flaky', payments: 'none' },
  { users: 'malformed', inventory: 'latency', payments: 'error503' },
  { users: 'flaky', inventory: 'none', payments: 'business' },
  { users: 'latency', inventory: 'none', payments: 'timeout' },
  { users: 'none', inventory: 'error500', payments: 'none' },
  { users: 'business', inventory: 'none', payments: 'none' },
];

/** Client-visible answer without per-request noise (request id, trace). */
function normalise(a: Actual): unknown {
  const body = { ...(a.body as unknown as Record<string, unknown>) };
  delete body._trace;
  if ('error' in body) {
    const error = { ...(body.error as Record<string, unknown>) };
    delete error.requestId;
    return { status: a.status, retryAfter: a.headers['retry-after'], body: { error } };
  }
  return { status: a.status, retryAfter: a.headers['retry-after'], degraded: a.headers['x-degraded'], body };
}

function report(failures: string[]): string {
  return `${failures.length} mismatch(es):\n${failures.slice(0, 40).join('\n')}`;
}

describe('gateway vs oracle: full contract matrix', () => {
  const combos = allFaultCombinations();
  const results = new Map<Version, Actual[]>();

  it.each(VERSIONS)(`all 512 fault combinations agree with the oracle (all %s)`, async (version) => {
    expect(combos).toHaveLength(512);
    const routing = uniform(version);
    const failures: string[] = [];
    const actuals = await pool(combos, CONCURRENCY, async (faults) => {
      const scenario: Scenario = { routing, faults };
      const actual = await post(scenario, DEFAULT_REQUEST);
      const cmp = compare(predict(scenario, DEFAULT_REQUEST), actual);
      if (!cmp.match) failures.push(`[${version}] ${JSON.stringify(faults)}\n    ${cmp.mismatches.join('\n    ')}`);
      return actual;
    });
    results.set(version, actuals);
    expect(failures, report(failures)).toEqual([]);
  }, MATRIX_TIMEOUT_MS);

  it('legacy and new give the client the identical answer for every fault combination (migration parity)', () => {
    const legacy = results.get('legacy');
    const fresh = results.get('new');
    expect(legacy).toHaveLength(512);
    expect(fresh).toHaveLength(512);
    const diffs: string[] = [];
    combos.forEach((faults, i) => {
      const a = JSON.stringify(normalise(legacy?.[i] as Actual));
      const b = JSON.stringify(normalise(fresh?.[i] as Actual));
      if (a !== b) diffs.push(`${JSON.stringify(faults)}\n    legacy: ${a}\n    new:    ${b}`);
    });
    expect(diffs, report(diffs)).toEqual([]);
  });

  it('every one of the 8 routings (incl. 6 mixed) agrees with the oracle on representative fault sets', async () => {
    const routings = allRoutings();
    expect(routings).toHaveLength(8);
    const scenarios = routings.flatMap((routing) => REPRESENTATIVE_FAULTS.map((faults): Scenario => ({ routing, faults })));
    const requests: OrderRequest[] = [DEFAULT_REQUEST, { userId: 'u_200', sku: 'SKU-KEYBOARD', quantity: 1 }];
    const failures: string[] = [];
    await pool(
      scenarios.flatMap((s) => requests.map((r) => [s, r] as const)),
      CONCURRENCY,
      async ([scenario, request]) => {
        const actual = await post(scenario, request);
        const cmp = compare(predict(scenario, request), actual);
        if (!cmp.match) failures.push(`${JSON.stringify(scenario)} ${JSON.stringify(request)}\n    ${cmp.mismatches.join('\n    ')}`);
        // Spans must report the version each service was routed to.
        for (const span of actual.body._trace?.spans ?? []) {
          if (span.version !== scenario.routing[span.service]) failures.push(`span ${span.id} on wrong version`);
        }
      },
    );
    expect(failures, report(failures)).toEqual([]);
  }, MATRIX_TIMEOUT_MS);
});
