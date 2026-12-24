import { describe, expect, it } from 'vitest';
import type { DetectFailure, DetectResult, DetectStep } from '../../shared/ai.js';
import { ERROR_PENALTY, RULES, WARNING_PENALTY, scoreFor, validateDetect } from './validate.js';

const step = (s: Partial<DetectStep> & Pick<DetectStep, 'id'>): DetectStep => ({
  name: s.id,
  kind: 'http',
  target: `${s.id}-svc`,
  critical: true,
  idempotent: true,
  timeoutMs: 800,
  retries: 1,
  ...s,
});
const fail = (f: Partial<DetectFailure> & Pick<DetectFailure, 'stepId' | 'failure'>): DetectFailure => ({
  expectedStatus: 502,
  expectedCode: 'X_ERROR',
  gatewayAction: 'abort',
  clientAction: 'retry',
  ...f,
});

/** A checkout flow that follows every rule (mirrors FlowShift's own gateway). */
function good(): DetectResult {
  return {
    apiName: 'Checkout',
    entrypoint: { method: 'POST', path: '/api/orders' },
    steps: [
      step({ id: 'users', critical: false, fallback: 'guest profile' }),
      step({ id: 'reserve', retries: 2 }),
      step({ id: 'charge', idempotent: false, retries: 0, timeoutMs: 1500 }),
    ],
    failures: [
      fail({ stepId: 'users', failure: 'timeout', expectedStatus: 201, expectedCode: 'DEGRADED_USERS', clientAction: 'do_not_retry' }),
      fail({ stepId: 'users', failure: 'business_rejection', expectedStatus: 404, expectedCode: 'USER_NOT_FOUND', clientAction: 'do_not_retry' }),
      fail({ stepId: 'reserve', failure: 'timeout', expectedStatus: 504, expectedCode: 'INVENTORY_TIMEOUT' }),
      fail({ stepId: 'reserve', failure: 'unavailable', expectedStatus: 503, clientAction: 'retry_after' }),
      fail({ stepId: 'reserve', failure: 'server_error', expectedStatus: 502 }),
      fail({ stepId: 'reserve', failure: 'business_rejection', expectedStatus: 409, clientAction: 'do_not_retry' }),
      fail({ stepId: 'charge', failure: 'timeout', expectedStatus: 504, clientAction: 'reconcile' }),
      fail({ stepId: 'charge', failure: 'unavailable', expectedStatus: 503, clientAction: 'retry_after', compensation: 'release stock' }),
      fail({ stepId: 'charge', failure: 'business_rejection', expectedStatus: 402, clientAction: 'do_not_retry', compensation: 'release stock' }),
    ],
    summary: 's',
    risks: [],
  };
}

const ids = (r: DetectResult, level?: 'error' | 'warning' | 'ok') =>
  validateDetect(r).checks.filter((c) => (level ? c.level === level : c.level !== 'ok')).map((c) => c.id);

describe('validateDetect', () => {
  it('a correct flow scores 100 with one ok per rule', () => {
    const { checks, score } = validateDetect(good());
    expect(score).toBe(100);
    expect(checks.every((c) => c.level === 'ok')).toBe(true);
    expect(checks.map((c) => c.id).sort()).toEqual(Object.values(RULES).sort());
  });

  it('duplicate step ids → error', () => {
    const r = good();
    r.steps.push(step({ id: 'reserve', name: 'Reserve again' }));
    r.failures.push(fail({ stepId: 'reserve', failure: 'malformed' }));
    const c = validateDetect(r).checks.find((x) => x.id === RULES.uniqueIds);
    expect(c).toMatchObject({ level: 'error', stepId: 'reserve' });
  });

  it('failure pointing at an unknown step → error, and other rules skip it', () => {
    const r = good();
    r.failures.push(fail({ stepId: 'ghost', failure: 'timeout', expectedStatus: 200 }));
    expect(ids(r)).toEqual([RULES.failureStep]);
  });

  it('non-idempotent step retried → error', () => {
    const r = good();
    r.steps[2] = step({ id: 'charge', idempotent: false, retries: 2 });
    expect(ids(r, 'error')).toEqual([RULES.retryNonIdempotent]);
    r.steps[2] = step({ id: 'charge', idempotent: false, retries: 0 });
    expect(ids(r)).toEqual([]);
  });

  it('critical failure mapped to 2xx → error (202 + reconcile allowed)', () => {
    const r = good();
    r.failures.push(fail({ stepId: 'reserve', failure: 'malformed', expectedStatus: 200, clientAction: 'do_not_retry' }));
    expect(ids(r, 'error')).toEqual([RULES.critical2xx]);

    const ok = good();
    ok.failures[6] = fail({ stepId: 'charge', failure: 'timeout', expectedStatus: 202, clientAction: 'reconcile' });
    expect(ids(ok)).toEqual([]);

    const notReconcile = good();
    notReconcile.failures[6] = fail({ stepId: 'charge', failure: 'timeout', expectedStatus: 202, clientAction: 'do_not_retry' });
    expect(ids(notReconcile, 'error')).toEqual([RULES.critical2xx]);
  });

  it('timeout not 504 → warning; 504, 202+reconcile and degraded non-critical pass', () => {
    const r = good();
    r.failures[2] = fail({ stepId: 'reserve', failure: 'timeout', expectedStatus: 502 });
    expect(ids(r)).toEqual([RULES.timeoutStatus]);
    // non-critical degrade with 2xx does not trigger the timeout rule
    expect(ids(good())).toEqual([]);
  });

  it("'unavailable' 503 without retry_after → warning", () => {
    const r = good();
    r.failures[3] = fail({ stepId: 'reserve', failure: 'unavailable', expectedStatus: 503, clientAction: 'retry' });
    expect(ids(r)).toEqual([RULES.unavailableRetryAfter]);
    // 'unavailable' mapped to something else is not this rule's business
    r.failures[3] = fail({ stepId: 'reserve', failure: 'unavailable', expectedStatus: 502, clientAction: 'retry' });
    expect(ids(r)).not.toContain(RULES.unavailableRetryAfter);
  });

  it('business rejection with retry / retry_after → error', () => {
    for (const clientAction of ['retry', 'retry_after'] as const) {
      const r = good();
      r.failures[5] = fail({ stepId: 'reserve', failure: 'business_rejection', expectedStatus: 409, clientAction });
      expect(ids(r)).toEqual([RULES.businessNoRetry]);
    }
  });

  it('critical step with no failure rows → warning', () => {
    const r = good();
    r.failures = r.failures.filter((f) => f.stepId !== 'reserve');
    const c = validateDetect(r).checks.filter((x) => x.level !== 'ok');
    expect(c).toEqual([expect.objectContaining({ id: RULES.criticalCovered, level: 'warning', stepId: 'reserve' })]);
  });

  it('non-critical step whose failure is 5xx → warning (could degrade)', () => {
    const r = good();
    r.failures.push(fail({ stepId: 'users', failure: 'server_error', expectedStatus: 502 }));
    expect(ids(r)).toEqual([RULES.nonCriticalDegrades]);
  });

  it('failure after an earlier non-idempotent side effect needs compensation or reconcile', () => {
    const r = good();
    r.steps.push(step({ id: 'email', critical: true }));
    r.failures.push(fail({ stepId: 'email', failure: 'server_error', expectedStatus: 502 }));
    expect(ids(r)).toEqual([RULES.sagaCompensation]);

    const compensated = good();
    compensated.steps.push(step({ id: 'email' }));
    compensated.failures.push(fail({ stepId: 'email', failure: 'server_error', compensation: 'refund charge' }));
    expect(ids(compensated)).toEqual([]);

    const reconciled = good();
    reconciled.steps.push(step({ id: 'email' }));
    reconciled.failures.push(fail({ stepId: 'email', failure: 'malformed', clientAction: 'reconcile' }));
    expect(ids(reconciled)).toEqual([]);
  });

  it('a failure ON the non-idempotent step itself is not a saga problem', () => {
    const r = good();
    r.failures.push(fail({ stepId: 'charge', failure: 'server_error', expectedStatus: 502, clientAction: 'do_not_retry' }));
    expect(ids(r)).toEqual([]);
  });

  it('ok entries only for rules with no findings', () => {
    const r = good();
    r.failures[2] = fail({ stepId: 'reserve', failure: 'timeout', expectedStatus: 500 });
    const checks = validateDetect(r).checks;
    expect(checks.find((c) => c.id === RULES.timeoutStatus)?.level).toBe('warning');
    expect(checks.filter((c) => c.id === RULES.timeoutStatus)).toHaveLength(1);
    expect(checks.filter((c) => c.level === 'ok')).toHaveLength(Object.keys(RULES).length - 1);
    // problems first, then oks
    expect(checks[0]?.level).toBe('warning');
  });
});

describe('score', () => {
  it('100 − 15/error − 4/warning, clamped', () => {
    expect(scoreFor([])).toBe(100);
    expect(scoreFor([{ level: 'ok' }, { level: 'warning' }, { level: 'warning' }])).toBe(100 - 2 * WARNING_PENALTY);
    expect(scoreFor([{ level: 'error' }, { level: 'warning' }])).toBe(100 - ERROR_PENALTY - WARNING_PENALTY);
    expect(scoreFor(Array.from({ length: 10 }, () => ({ level: 'error' as const })))).toBe(0);
  });

  it('validateDetect score matches its own checks', () => {
    const r = good();
    r.steps[2] = step({ id: 'charge', idempotent: false, retries: 1 }); // error
    r.failures[2] = fail({ stepId: 'reserve', failure: 'timeout', expectedStatus: 502 }); // warning
    const { checks, score } = validateDetect(r);
    expect(score).toBe(100 - ERROR_PENALTY - WARNING_PENALTY);
    expect(score).toBe(scoreFor(checks));
  });
});
