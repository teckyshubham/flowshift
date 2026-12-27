/** What each canvas node/edge should show, derived from the prediction and (optionally) a real trace. */
import { PRIMARY_OP, type AttemptOutcome, type Scenario, type ServiceName, type Trace } from '../../shared/contract.js';
import type { ExpectedResult } from '../../shared/expected.js';
import { retriedSpanIds } from './timeline.js';

export interface AttemptView {
  attempt: number;
  outcome: AttemptOutcome;
  /** Failed and followed by another attempt. */
  retried: boolean;
  durationMs?: number;
  httpStatus?: number;
  spanId?: string;
}

export interface ServiceView {
  service: ServiceName;
  /** The gateway calls this upstream at all. */
  called: boolean;
  attempts: AttemptView[];
  /** Saga compensation: a release call was made to this upstream. */
  released: boolean;
  releaseSpanId?: string;
  /** Final verdict of the primary op. */
  final?: AttemptOutcome;
  /** Total time spent on this upstream including retries, ms (trace only). */
  totalMs?: number;
}

export function serviceViewFromExpected(service: ServiceName, expected: ExpectedResult): ServiceView {
  const primary = expected.calls.filter((c) => c.service === service && c.op === PRIMARY_OP[service]);
  const attempts: AttemptView[] = primary.map((c, i) => ({
    attempt: c.attempt,
    outcome: c.outcome,
    retried: c.outcome !== 'ok' && i < primary.length - 1,
  }));
  const last = attempts.at(-1);
  return {
    service,
    called: attempts.length > 0,
    attempts,
    released: expected.calls.some((c) => c.service === service && c.op === 'release'),
    ...(last === undefined ? {} : { final: last.outcome }),
  };
}

export function serviceViewFromTrace(service: ServiceName, trace: Trace): ServiceView {
  const retried = retriedSpanIds(trace.spans);
  const primary = trace.spans
    .filter((s) => s.service === service && s.op === PRIMARY_OP[service])
    .sort((a, b) => a.attempt - b.attempt);
  const attempts: AttemptView[] = primary.map((s) => ({
    attempt: s.attempt,
    outcome: s.outcome,
    retried: retried.has(s.id),
    durationMs: s.durationMs,
    ...(s.httpStatus === undefined ? {} : { httpStatus: s.httpStatus }),
    spanId: s.id,
  }));
  const release = trace.spans.find((s) => s.service === service && s.op === 'release');
  const first = primary[0];
  const lastSpan = primary.at(-1);
  return {
    service,
    called: primary.length > 0,
    attempts,
    released: release !== undefined,
    ...(release === undefined ? {} : { releaseSpanId: release.id }),
    ...(lastSpan === undefined ? {} : { final: lastSpan.outcome }),
    ...(first === undefined || lastSpan === undefined
      ? {}
      : { totalMs: Math.round(lastSpan.startMs + lastSpan.durationMs - first.startMs) }),
  };
}

/**
 * Visual verdict for a service node once its attempts are shown.
 * A non-critical upstream that failed for a technical reason was replaced by a
 * fallback (the order degraded, it did not fail), so it reads as a warning.
 */
export function nodeVerdict(view: ServiceView, critical: boolean): 'ok' | 'degraded' | 'failed' | undefined {
  if (view.final === undefined) return undefined;
  if (view.final === 'ok') return 'ok';
  if (!critical && view.final !== 'business_error') return 'degraded';
  return 'failed';
}

/** Does the run's scenario still match what is on screen? */
export function routeLabel(scenario: Scenario, service: ServiceName): string {
  return scenario.routing[service] === 'new' ? 'v2' : 'v1';
}
