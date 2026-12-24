/**
 * Trace → animation maths. Pure functions only, so they are easy to test.
 *
 * The replay maps the real trace timeline (ms since the gateway received the
 * request) onto an animation timeline of roughly 2–4 seconds. Real time is
 * scaled linearly, and at every span boundary (a call leaving the gateway or
 * an answer coming back) a short "travel" block is inserted so the packet has
 * time to visibly move along its edge. The warp is monotonic, so the order of
 * events in the replay is exactly the order in the trace.
 */
import {
  POLICIES,
  PRIMARY_OP,
  type Operation,
  type Scenario,
  type ServiceName,
  type Span,
  type Trace,
  UPSTREAM_PATHS,
  type OrderRequest,
  reservationIdFor,
} from '../../shared/contract.js';
import type { ExpectedResult } from '../../shared/expected.js';
import type { Tone } from './labels.js';

export type EdgeKey = 'client' | ServiceName;
export type PacketKind = 'request' | 'response' | 'compensate' | 'timeout';

export interface Packet {
  id: string;
  edge: EdgeKey;
  /** forward = away from the client side (client→gateway, gateway→service). */
  direction: 'forward' | 'back';
  kind: PacketKind;
  tone: Tone;
  /** Animation ms. */
  start: number;
  end: number;
  /** Span this packet belongs to (absent for the client legs). */
  spanId?: string;
}

export interface SpanWindow {
  spanId: string;
  service: ServiceName;
  op: Operation;
  attempt: number;
  outcome: Span['outcome'];
  /** The call leaves the gateway. */
  from: number;
  /** The answer (or the timeout) is back at the gateway. */
  to: number;
  /** This attempt failed and another attempt of the same op follows. */
  retried: boolean;
}

export interface ReplayPlan {
  durationMs: number;
  packets: Packet[];
  windows: SpanWindow[];
  /** When the gateway starts sending the response to the client. */
  responseAt: number;
}

export interface ReplayOptions {
  leadMs?: number;
  tailMs?: number;
  /** Budget for all travel blocks together. */
  travelBudgetMs?: number;
  /** Budget for the scaled real time. */
  realBudgetMs?: number;
}

const DEFAULTS = { leadMs: 450, tailMs: 450, travelBudgetMs: 1800, realBudgetMs: 900 } as const;

/** Spans that failed and were followed by another attempt of the same op. */
export function retriedSpanIds(spans: readonly Span[]): Set<string> {
  const out = new Set<string>();
  for (const s of spans) {
    if (s.outcome === 'ok') continue;
    if (spans.some((o) => o.service === s.service && o.op === s.op && o.attempt === s.attempt + 1)) {
      out.add(s.id);
    }
  }
  return out;
}

export function buildReplay(trace: Trace, finalTone: Tone, options: ReplayOptions = {}): ReplayPlan {
  const leadMs = options.leadMs ?? DEFAULTS.leadMs;
  const tailMs = options.tailMs ?? DEFAULTS.tailMs;
  const spans = [...trace.spans].sort((a, b) => a.startMs - b.startMs || a.id.localeCompare(b.id));

  // Boundaries: every span start and end. Ends sort before starts at the same instant.
  interface Boundary {
    t: number;
    span: Span;
    end: boolean;
  }
  const boundaries: Boundary[] = [];
  for (const span of spans) {
    boundaries.push({ t: span.startMs, span, end: false });
    boundaries.push({ t: span.startMs + span.durationMs, span, end: true });
  }
  boundaries.sort((a, b) => a.t - b.t || Number(b.end) - Number(a.end));

  const realEnd = Math.max(1, trace.totalMs, ...spans.map((s) => s.startMs + s.durationMs));
  const scale = Math.min(3, (options.realBudgetMs ?? DEFAULTS.realBudgetMs) / realEnd);
  const travel =
    boundaries.length === 0
      ? 0
      : Math.min(300, Math.max(120, (options.travelBudgetMs ?? DEFAULTS.travelBudgetMs) / boundaries.length));

  const retried = retriedSpanIds(spans);
  const packets: Packet[] = [
    { id: 'client-req', edge: 'client', direction: 'forward', kind: 'request', tone: 'neutral', start: 0, end: leadMs },
  ];
  const windowFrom = new Map<string, number>();
  const windows: SpanWindow[] = [];

  boundaries.forEach((b, i) => {
    const at = leadMs + b.t * scale + travel * i;
    const span = b.span;
    const isRelease = span.op === 'release';
    if (!b.end) {
      windowFrom.set(span.id, at);
      packets.push({
        id: `${span.id}-out`,
        edge: span.service,
        direction: 'forward',
        kind: isRelease ? 'compensate' : 'request',
        tone: isRelease ? 'compensate' : 'neutral',
        start: at,
        end: at + travel,
        spanId: span.id,
      });
      return;
    }
    const tone: Tone = isRelease
      ? 'compensate'
      : span.outcome === 'ok'
        ? 'ok'
        : retried.has(span.id)
          ? 'warn'
          : 'danger';
    packets.push({
      id: `${span.id}-back`,
      edge: span.service,
      direction: 'back',
      kind: span.outcome === 'timeout' ? 'timeout' : isRelease ? 'compensate' : 'response',
      tone,
      start: at,
      end: at + travel,
      spanId: span.id,
    });
    windows.push({
      spanId: span.id,
      service: span.service,
      op: span.op,
      attempt: span.attempt,
      outcome: span.outcome,
      from: windowFrom.get(span.id) ?? at,
      to: at + travel,
      retried: retried.has(span.id),
    });
  });

  const responseAt = leadMs + realEnd * scale + travel * boundaries.length;
  packets.push({
    id: 'client-res',
    edge: 'client',
    direction: 'back',
    kind: 'response',
    tone: finalTone,
    start: responseAt,
    end: responseAt + tailMs,
  });
  windows.sort((a, b) => a.from - b.from);
  return { durationMs: responseAt + tailMs, packets, windows, responseAt };
}

/** Packets in flight at animation time t, with their progress 0..1. */
export function activePackets(plan: ReplayPlan, t: number): { packet: Packet; progress: number }[] {
  const out: { packet: Packet; progress: number }[] = [];
  for (const packet of plan.packets) {
    if (t >= packet.start && t <= packet.end) {
      const len = packet.end - packet.start;
      out.push({ packet, progress: len <= 0 ? 1 : (t - packet.start) / len });
    }
  }
  return out;
}

/** Is any call to this service in flight at time t? */
export function isServiceActive(plan: ReplayPlan, service: ServiceName, t: number): boolean {
  return plan.windows.some((w) => w.service === service && t >= w.from && t <= w.to);
}

export function isGatewayActive(plan: ReplayPlan, t: number): boolean {
  const first = plan.packets[0];
  return first !== undefined && t >= first.end && t <= plan.responseAt + 60;
}

// ---------------------------------------------------------------- simulation

/**
 * Build a plausible trace from a prediction, using each upstream's policy
 * latencies. Used to preview the expected flow before (or without) the API.
 */
export function simulateTrace(scenario: Scenario, request: OrderRequest, expected: ExpectedResult): Trace {
  const spans: Span[] = [];
  let t = 2;
  let prev: { service: ServiceName; op: Operation } | undefined;
  for (const call of expected.calls) {
    const policy = POLICIES[call.service];
    if (prev !== undefined && prev.service === call.service && prev.op === call.op && call.attempt > 1) {
      t += policy.backoffMs * (call.attempt - 1);
    }
    const base = policy.baseLatencyMs[call.version];
    const isPrimary = call.op === PRIMARY_OP[call.service];
    let duration = base;
    if (call.outcome === 'timeout') duration = policy.timeoutMs;
    else if (isPrimary && scenario.faults[call.service] === 'latency') duration = base + policy.latencyFaultMs;
    else if (call.outcome !== 'ok') duration = Math.round(base * 0.6);
    const path = pathFor(call.op, call.version, request);
    spans.push({
      id: `sim-${spans.length + 1}`,
      service: call.service,
      op: call.op,
      version: call.version,
      attempt: call.attempt,
      method: call.op === 'getUser' ? 'GET' : call.op === 'release' ? 'DELETE' : 'POST',
      path,
      startMs: t,
      durationMs: duration,
      outcome: call.outcome,
      ...(call.outcome === 'timeout' ? {} : { httpStatus: statusForOutcome(call.outcome, call.service) }),
    });
    t += duration + 1;
    prev = { service: call.service, op: call.op };
  }
  return { requestId: 'predicted', totalMs: t + 1, spans, decisions: [...expected.explanation] };
}

function pathFor(op: Operation, version: Span['version'], request: OrderRequest): string {
  switch (op) {
    case 'getUser':
      return UPSTREAM_PATHS.getUser(version, request.userId);
    case 'reserve':
      return UPSTREAM_PATHS.reserve(version);
    case 'charge':
      return UPSTREAM_PATHS.charge(version);
    case 'release':
      return UPSTREAM_PATHS.release(version, reservationIdFor(request));
  }
}

function statusForOutcome(outcome: Span['outcome'], service: ServiceName): number {
  switch (outcome) {
    case 'ok':
    case 'malformed':
      return 200;
    case 'http_500':
      return 500;
    case 'http_503':
      return 503;
    case 'business_error':
      return POLICIES[service].businessStatus;
    case 'timeout':
      return 0;
  }
}

// ---------------------------------------------------------------- geometry

export interface Point {
  x: number;
  y: number;
}

/** Control points of a cubic bezier from s to t (horizontal, or vertical when the edge is mostly vertical). */
export function cubicControls(s: Point, t: Point): [Point, Point, Point, Point] {
  if (Math.abs(t.y - s.y) > Math.abs(t.x - s.x)) {
    // Mostly vertical edge (client → gateway): bend along y.
    const dy = Math.max(24, Math.abs(t.y - s.y) * 0.5) * Math.sign(t.y - s.y || 1);
    return [s, { x: s.x, y: s.y + dy }, { x: t.x, y: t.y - dy }, t];
  }
  const dx = Math.max(40, Math.abs(t.x - s.x) * 0.5);
  return [s, { x: s.x + dx, y: s.y }, { x: t.x - dx, y: t.y }, t];
}

export function cubicPath(s: Point, t: Point): string {
  const [p0, p1, p2, p3] = cubicControls(s, t);
  return `M ${p0.x},${p0.y} C ${p1.x},${p1.y} ${p2.x},${p2.y} ${p3.x},${p3.y}`;
}

export function pointOnCubic(s: Point, t: Point, u: number): Point {
  const [p0, p1, p2, p3] = cubicControls(s, t);
  const k = Math.min(1, Math.max(0, u));
  const m = 1 - k;
  const a = m * m * m;
  const b = 3 * m * m * k;
  const c = 3 * m * k * k;
  const d = k * k * k;
  return {
    x: a * p0.x + b * p1.x + c * p2.x + d * p3.x,
    y: a * p0.y + b * p1.y + c * p2.y + d * p3.y,
  };
}

/** Ease in-out, so packets accelerate and settle. */
export function easeInOut(u: number): number {
  const k = Math.min(1, Math.max(0, u));
  const cubic = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
  // Half linear so packets don't linger at the endpoints, hidden under the nodes.
  return (k + cubic) / 2;
}
