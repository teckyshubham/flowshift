import { describe, expect, it } from 'vitest';
import { DEFAULT_REQUEST, healthyScenario, type Scenario, type Trace } from '../../shared/contract.js';
import { allFaultCombinations, predict } from '../../shared/expected.js';
import {
  activePackets,
  buildReplay,
  cubicPath,
  easeInOut,
  isServiceActive,
  pointOnCubic,
  retriedSpanIds,
  simulateTrace,
} from './timeline.js';

const scenario = (faults: Partial<Scenario['faults']>): Scenario => ({
  ...healthyScenario(),
  faults: { ...healthyScenario().faults, ...faults },
});
/** Index that fails the test instead of returning undefined. */
function at<T>(xs: readonly T[], i: number): T {
  const x = i < 0 ? xs[xs.length + i] : xs[i];
  if (x === undefined) throw new Error(`no element at ${i}`);
  return x;
}
const traceFor = (s: Scenario): Trace => simulateTrace(s, DEFAULT_REQUEST, predict(s, DEFAULT_REQUEST));

describe('simulateTrace', () => {
  it('produces exactly the predicted call sequence for all 512 fault combinations', () => {
    for (const faults of allFaultCombinations()) {
      const s: Scenario = { routing: healthyScenario().routing, faults };
      const expected = predict(s, DEFAULT_REQUEST);
      const trace = simulateTrace(s, DEFAULT_REQUEST, expected);
      expect(trace.spans.map((x) => `${x.service}.${x.op}#${x.attempt}=${x.outcome}`)).toEqual(
        expected.calls.map((c) => `${c.service}.${c.op}#${c.attempt}=${c.outcome}`),
      );
      // Spans never overlap: the gateway calls upstreams one after another.
      trace.spans.forEach((span, i) => {
        const next = trace.spans[i + 1];
        if (next) expect(next.startMs).toBeGreaterThanOrEqual(span.startMs + span.durationMs);
      });
    }
  });

  it('uses the policy timeout for timeouts and adds backoff between retries', () => {
    const t = traceFor(scenario({ inventory: 'timeout' }));
    const inv = t.spans.filter((s) => s.service === 'inventory');
    expect(inv.map((s) => s.durationMs)).toEqual([800, 800, 800]);
    expect(at(inv, 1).startMs - (at(inv, 0).startMs + at(inv, 0).durationMs)).toBeGreaterThanOrEqual(100);
    expect(inv.every((s) => s.httpStatus === undefined)).toBe(true);
  });
});

describe('buildReplay', () => {
  it('fits any trace into roughly 2–4 seconds', () => {
    for (const faults of allFaultCombinations()) {
      const plan = buildReplay(traceFor({ routing: healthyScenario().routing, faults }), 'ok');
      expect(plan.durationMs).toBeGreaterThanOrEqual(1500);
      expect(plan.durationMs).toBeLessThanOrEqual(4200);
    }
  });

  it('keeps the real order of events (monotonic time warp)', () => {
    const trace = traceFor(scenario({ users: 'flaky', payments: 'business' }));
    const plan = buildReplay(trace, 'danger');
    // Each span window starts after the previous one ended, in trace order.
    for (let i = 1; i < plan.windows.length; i++) {
      expect(at(plan.windows, i).from).toBeGreaterThanOrEqual(at(plan.windows, i - 1).to);
    }
    expect(plan.windows.map((w) => w.spanId)).toEqual(trace.spans.map((s) => s.id));
    for (const p of plan.packets) expect(p.end).toBeGreaterThan(p.start);
  });

  it('starts with the client request and ends with the response in the final tone', () => {
    const plan = buildReplay(traceFor(scenario({})), 'warn');
    const first = at(plan.packets, 0);
    const last = at(plan.packets, -1);
    expect(first).toMatchObject({ edge: 'client', direction: 'forward', start: 0 });
    expect(last).toMatchObject({ edge: 'client', direction: 'back', tone: 'warn', end: plan.durationMs });
    expect(last.start).toBe(plan.responseAt);
  });

  it('gives each span an outbound and a return packet, coloured by outcome', () => {
    const plan = buildReplay(traceFor(scenario({ users: 'flaky' })), 'ok');
    const users = plan.packets.filter((p) => p.edge === 'users');
    expect(users.map((p) => `${p.direction}:${p.kind}:${p.tone}`)).toEqual([
      'forward:request:neutral',
      'back:response:warn', // failed, then retried
      'forward:request:neutral',
      'back:response:ok',
    ]);
    expect(plan.windows.filter((w) => w.service === 'users').map((w) => w.retried)).toEqual([true, false]);
  });

  it('marks timeouts and saga compensation', () => {
    const timeout = buildReplay(traceFor(scenario({ payments: 'timeout' })), 'danger');
    expect(timeout.packets.find((p) => p.edge === 'payments' && p.direction === 'back')?.kind).toBe('timeout');

    const declined = buildReplay(traceFor(scenario({ payments: 'business' })), 'danger');
    const comp = declined.packets.filter((p) => p.kind === 'compensate');
    expect(comp).toHaveLength(2);
    expect(comp.every((p) => p.edge === 'inventory' && p.tone === 'compensate')).toBe(true);
  });

  it('handles an empty trace', () => {
    const plan = buildReplay({ requestId: 'x', totalMs: 0, spans: [], decisions: [] }, 'neutral');
    expect(plan.packets).toHaveLength(2);
    expect(plan.windows).toEqual([]);
  });

  it('reports packets in flight and active services', () => {
    const plan = buildReplay(traceFor(scenario({})), 'ok');
    expect(activePackets(plan, 10).map((a) => a.packet.id)).toEqual(['client-req']);
    expect(at(activePackets(plan, 10), 0).progress).toBeCloseTo(10 / 450);
    const w = at(plan.windows.filter((x) => x.service === 'inventory'), 0);
    const mid = (w.from + w.to) / 2;
    expect(isServiceActive(plan, 'inventory', mid)).toBe(true);
    expect(isServiceActive(plan, 'users', mid)).toBe(false);
    expect(activePackets(plan, plan.durationMs + 1)).toEqual([]);
  });
});

describe('retriedSpanIds', () => {
  it('flags only failed attempts that were followed by another attempt', () => {
    const t = traceFor(scenario({ inventory: 'error500' }));
    const retried = retriedSpanIds(t.spans);
    const inv = t.spans.filter((s) => s.service === 'inventory');
    expect(inv.map((s) => retried.has(s.id))).toEqual([true, true, false]);
  });
});

describe('geometry', () => {
  const s = { x: 0, y: 0 };
  const t = { x: 200, y: 100 };
  it('hits both endpoints and stays inside the bounding box', () => {
    expect(pointOnCubic(s, t, 0)).toEqual(s);
    expect(pointOnCubic(s, t, 1)).toEqual(t);
    for (let u = 0; u <= 1; u += 0.1) {
      const p = pointOnCubic(s, t, u);
      expect(p.x).toBeGreaterThanOrEqual(0);
      expect(p.x).toBeLessThanOrEqual(200);
      expect(p.y).toBeGreaterThanOrEqual(0);
      expect(p.y).toBeLessThanOrEqual(100);
    }
    expect(pointOnCubic(s, t, 0.5)).toEqual({ x: 100, y: 50 });
  });

  it('bends vertically for mostly vertical edges', () => {
    expect(cubicPath({ x: 10, y: 0 }, { x: 10, y: 100 })).toBe('M 10,0 C 10,50 10,50 10,100');
    expect(cubicPath(s, t)).toBe('M 0,0 C 100,0 100,100 200,100');
  });

  it('eases from 0 to 1 monotonically', () => {
    expect(easeInOut(0)).toBe(0);
    expect(easeInOut(1)).toBe(1);
    expect(easeInOut(0.5)).toBeCloseTo(0.5);
    let prev = 0;
    for (let u = 0; u <= 1; u += 0.05) {
      const v = easeInOut(u);
      expect(v).toBeGreaterThanOrEqual(prev);
      prev = v;
    }
  });
});
