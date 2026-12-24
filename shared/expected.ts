/**
 * The "expected behaviour" oracle.
 *
 * Given a scenario and a request, predicts — without any I/O — exactly which
 * upstream calls the gateway makes and what the client gets back. It is written
 * independently of the gateway's execution engine (server/gateway.ts): the
 * gateway runs real HTTP calls with real timeouts, and the tests check that
 * both agree for every combination of faults and versions. Two independent
 * implementations agreeing is the double validation.
 */
import {
  HEADERS,
  POLICIES,
  PRIMARY_OP,
  RETRYABLE,
  SERVICES,
  FAULTS,
  GUEST_PROFILE,
  priceFor,
  profileFor,
  totalFor,
  type AttemptOutcome,
  type ErrorBody,
  type ErrorCode,
  type Fault,
  type Operation,
  type OrderRequest,
  type OrderResponseBody,
  type Scenario,
  type ServiceName,
  type Version,
  healthyScenario,
} from './contract.js';
import { parseOrderRequest } from './request.js';

export interface ExpectedCall {
  service: ServiceName;
  op: Operation;
  version: Version;
  attempt: number;
  outcome: AttemptOutcome;
}

export interface ExpectedResult {
  status: number;
  /** Error code for non-2xx responses. */
  code?: ErrorCode;
  retryable?: boolean;
  compensated: boolean;
  reconcile: boolean;
  degraded: ServiceName[];
  /** Expected Retry-After header value, if any. */
  retryAfter?: string;
  /** Success only: expected order total in cents. */
  total?: number;
  calls: ExpectedCall[];
  /** Plain-language reasons, in order. */
  explanation: string[];
}

/** Outcome of the primary operation for a given fault on a given attempt. */
export function outcomeFor(fault: Fault, attempt: number): AttemptOutcome {
  switch (fault) {
    case 'none':
    case 'latency':
      return 'ok';
    case 'timeout':
      return 'timeout';
    case 'error500':
      return 'http_500';
    case 'error503':
      return 'http_503';
    case 'malformed':
      return 'malformed';
    case 'flaky':
      return attempt === 1 ? 'http_503' : 'ok';
    case 'business':
      return 'business_error';
  }
}

const OUTCOME_WORDS: Record<AttemptOutcome, string> = {
  ok: 'answered OK',
  timeout: 'timed out',
  http_500: 'returned 500',
  http_503: 'returned 503',
  malformed: 'returned a malformed body',
  business_error: 'rejected the request',
};

/** Run the retry policy of one upstream on paper. */
function attemptsFor(
  service: ServiceName,
  scenario: Scenario,
): { calls: ExpectedCall[]; final: AttemptOutcome } {
  const policy = POLICIES[service];
  const calls: ExpectedCall[] = [];
  const maxAttempts = 1 + policy.maxRetries;
  let final: AttemptOutcome = 'ok';
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    final = outcomeFor(scenario.faults[service], attempt);
    calls.push({
      service,
      op: PRIMARY_OP[service],
      version: scenario.routing[service],
      attempt,
      outcome: final,
    });
    if (final === 'ok' || !RETRYABLE.has(final)) break;
  }
  return { calls, final };
}

export const RETRY_AFTER_SECONDS = '30';

export function predict(scenario: Scenario, request: OrderRequest): ExpectedResult {
  const calls: ExpectedCall[] = [];
  const explanation: string[] = [];
  const degraded: ServiceName[] = [];
  const fail = (
    status: number,
    code: ErrorCode,
    retryable: boolean,
    extra: Partial<Pick<ExpectedResult, 'compensated' | 'reconcile' | 'retryAfter'>> = {},
  ): ExpectedResult => ({
    status,
    code,
    retryable,
    compensated: extra.compensated ?? false,
    reconcile: extra.reconcile ?? false,
    degraded: [],
    ...(extra.retryAfter === undefined ? {} : { retryAfter: extra.retryAfter }),
    calls,
    explanation,
  });
  const parsed = parseOrderRequest(request);
  if (!parsed.ok) {
    explanation.push(`${parsed.message} → 400 INVALID_REQUEST before any upstream is called.`);
    return fail(400, 'INVALID_REQUEST', false);
  }

  const describe = (service: ServiceName, run: { calls: ExpectedCall[]; final: AttemptOutcome }) => {
    const n = run.calls.length;
    explanation.push(
      `${POLICIES[service].label} ${OUTCOME_WORDS[run.final]}` +
        (n > 1 ? ` after ${n} attempts (${n - 1} ${n - 1 === 1 ? 'retry' : 'retries'})` : ''),
    );
  };

  // 1. Users (non-critical): a failure falls back to a guest profile.
  const users = attemptsFor('users', scenario);
  calls.push(...users.calls);
  describe('users', users);
  let profile = profileFor(request.userId);
  if (users.final === 'business_error') {
    explanation.push('Unknown user → 404 USER_NOT_FOUND. Not retried: retrying cannot change the answer.');
    return fail(404, 'USER_NOT_FOUND', false);
  }
  if (users.final !== 'ok') {
    profile = GUEST_PROFILE;
    degraded.push('users');
    explanation.push('Users is non-critical → continue with a guest profile (no loyalty discount).');
  }

  // 2. Inventory (critical, idempotent): reserve stock.
  const inventory = attemptsFor('inventory', scenario);
  calls.push(...inventory.calls);
  describe('inventory', inventory);
  switch (inventory.final) {
    case 'ok':
      break;
    case 'business_error':
      explanation.push('Out of stock → 409 OUT_OF_STOCK. Nothing was reserved, nothing to undo.');
      return fail(409, 'OUT_OF_STOCK', false);
    case 'timeout':
      explanation.push('Inventory is critical → 504 INVENTORY_TIMEOUT. Client may retry.');
      return fail(504, 'INVENTORY_TIMEOUT', true);
    case 'http_503':
      explanation.push(`Inventory is critical → 503 INVENTORY_UNAVAILABLE with Retry-After: ${RETRY_AFTER_SECONDS}.`);
      return fail(503, 'INVENTORY_UNAVAILABLE', true, { retryAfter: RETRY_AFTER_SECONDS });
    case 'http_500':
      explanation.push('Inventory is critical → 502 INVENTORY_ERROR. Client may retry.');
      return fail(502, 'INVENTORY_ERROR', true);
    case 'malformed':
      explanation.push('Inventory answer failed validation → 502 INVENTORY_BAD_RESPONSE.');
      return fail(502, 'INVENTORY_BAD_RESPONSE', true);
  }

  // 3. Payments (critical, NOT idempotent): single attempt, never retried.
  const payments = attemptsFor('payments', scenario);
  calls.push(...payments.calls);
  describe('payments', payments);
  const release = (): void => {
    calls.push({
      service: 'inventory',
      op: 'release',
      version: scenario.routing.inventory,
      attempt: 1,
      outcome: 'ok',
    });
    explanation.push('Saga compensation: the stock reservation is released.');
  };
  switch (payments.final) {
    case 'ok': {
      const total = totalFor(priceFor(request.sku), request.quantity, profile.tier);
      explanation.push(
        degraded.length > 0
          ? '201 Created, but degraded: the guest profile means no gold discount.'
          : '201 Created: every upstream answered.',
      );
      return { status: 201, compensated: false, reconcile: false, degraded, total, calls, explanation };
    }
    case 'business_error':
      release();
      explanation.push('Card declined → 402 PAYMENT_DECLINED.');
      return fail(402, 'PAYMENT_DECLINED', false, { compensated: true });
    case 'http_503':
      release();
      explanation.push(`Payments is down → 503 PAYMENTS_UNAVAILABLE with Retry-After: ${RETRY_AFTER_SECONDS}.`);
      return fail(503, 'PAYMENTS_UNAVAILABLE', true, { compensated: true, retryAfter: RETRY_AFTER_SECONDS });
    case 'http_500':
      release();
      explanation.push('Payments errored before charging → 502 PAYMENTS_ERROR.');
      return fail(502, 'PAYMENTS_ERROR', true, { compensated: true });
    case 'timeout':
      explanation.push(
        'Payment may or may not have gone through → 504 PAYMENT_STATUS_UNKNOWN. Stock is kept and the order is flagged for reconciliation; the client must not retry blindly.',
      );
      return fail(504, 'PAYMENT_STATUS_UNKNOWN', false, { reconcile: true });
    case 'malformed':
      explanation.push(
        'Payments answered but the body is unreadable → 502 PAYMENT_STATUS_UNKNOWN. Same handling as a timeout: reconcile, do not retry.',
      );
      return fail(502, 'PAYMENT_STATUS_UNKNOWN', false, { reconcile: true });
  }
}

// ---------------------------------------------------------------- comparison

export interface ComparisonResult {
  match: boolean;
  /** One line per difference, e.g. "status: expected 503, got 502". */
  mismatches: string[];
}

/** Compare a real gateway response (status, headers, body with `_trace`) against the prediction. */
export function compare(
  expected: ExpectedResult,
  actual: { status: number; headers: Record<string, string>; body: OrderResponseBody },
): ComparisonResult {
  const m: string[] = [];
  const check = (what: string, exp: unknown, got: unknown) => {
    if (JSON.stringify(exp) !== JSON.stringify(got)) {
      m.push(`${what}: expected ${JSON.stringify(exp)}, got ${JSON.stringify(got)}`);
    }
  };
  const header = (name: string): string | undefined => {
    const key = Object.keys(actual.headers).find((k) => k.toLowerCase() === name);
    return key === undefined ? undefined : actual.headers[key];
  };

  check('status', expected.status, actual.status);
  check('retry-after header', expected.retryAfter, header(HEADERS.retryAfter));

  if ('error' in actual.body) {
    const e = (actual.body as ErrorBody).error;
    check('error.code', expected.code, e.code);
    check('error.retryable', expected.retryable, e.retryable);
    check('error.compensated', expected.compensated, e.compensated ?? false);
    check('error.reconcile', expected.reconcile, e.reconcile ?? false);
  } else {
    check('error.code', expected.code, undefined);
    check('degraded', expected.degraded, actual.body.degraded);
    check('total', expected.total, actual.body.total);
    check(
      'x-degraded header',
      expected.degraded.length > 0 ? expected.degraded.join(',') : undefined,
      header(HEADERS.degraded),
    );
  }

  const trace = actual.body._trace;
  if (trace === undefined) {
    m.push('trace: missing (send x-flowshift-trace: 1)');
  } else {
    const got = trace.spans.map((s) => `${s.service}.${s.op}@${s.version}#${s.attempt}=${s.outcome}`);
    const exp = expected.calls.map((c) => `${c.service}.${c.op}@${c.version}#${c.attempt}=${c.outcome}`);
    check('upstream calls', exp, got);
  }
  return { match: m.length === 0, mismatches: m };
}

// ---------------------------------------------------------------- matrix

export interface MatrixRow {
  service: ServiceName;
  fault: Fault;
  expected: ExpectedResult;
}

/** One row per (upstream, fault) with every other upstream healthy: the migration reference sheet. */
export function failureMatrix(
  request: OrderRequest,
  routing: Scenario['routing'] = healthyScenario().routing,
): MatrixRow[] {
  const rows: MatrixRow[] = [];
  for (const service of SERVICES) {
    for (const fault of FAULTS) {
      const scenario: Scenario = {
        routing,
        faults: { users: 'none', inventory: 'none', payments: 'none', [service]: fault },
      };
      rows.push({ service, fault, expected: predict(scenario, request) });
    }
  }
  return rows;
}

/** Every combination of faults (8³ = 512) for a given routing. */
export function allFaultCombinations(): Scenario['faults'][] {
  const out: Scenario['faults'][] = [];
  for (const users of FAULTS)
    for (const inventory of FAULTS)
      for (const payments of FAULTS) out.push({ users, inventory, payments });
  return out;
}
