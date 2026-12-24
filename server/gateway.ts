/**
 * The order API execution engine.
 *
 * Runs one order through Users → Inventory → Payments with real HTTP calls,
 * per-attempt timeouts, retries with linear backoff, a guest-profile fallback
 * for the non-critical Users service and saga compensation (release the stock
 * reservation) when a payment definitely did not go through.
 *
 * Deliberately does NOT import shared/expected.ts: that oracle is an
 * independent implementation of the same rules, and tests prove both agree.
 */
import { z } from 'zod';
import {
  FAULTS,
  GUEST_PROFILE,
  HEADERS,
  POLICIES,
  RETRYABLE,
  SERVICES,
  UPSTREAM_PATHS,
  VERSIONS,
  orderIdFor,
  paymentIdFor,
  reservationIdFor,
  timeScale,
  totalFor,
  type AttemptOutcome,
  type ErrorBody,
  type ErrorCode,
  type Fault,
  type Operation,
  type OrderRequest,
  type OrderSuccess,
  type Scenario,
  type ServiceName,
  type Span,
  type Trace,
  type Version,
} from '../shared/contract.js';
import {
  chargeRequest,
  parsePayment,
  parseRelease,
  parseReservation,
  parseUser,
  reserveRequest,
  type Profile,
} from './adapters.js';
import { json, newRequestId } from './http.js';
import { sleep } from './sleep.js';

export interface GatewayOptions {
  upstreamBase?: string;
  fetchImpl?: typeof fetch;
}

export const RETRY_AFTER_SECONDS = '30';

// ---------------------------------------------------------------- validation

export const OrderRequestSchema = z.object({
  userId: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[A-Za-z0-9_-]+$/, 'userId may only contain letters, digits, "_" and "-"'),
  sku: z.string().min(1).max(64),
  quantity: z.number().int().min(1).max(99),
});

export type Parsed<T> = { ok: true; value: T } | { ok: false; message: string };

export function parseOrderRequest(data: unknown): Parsed<OrderRequest> {
  const r = OrderRequestSchema.safeParse(data);
  if (r.success) return { ok: true, value: r.data };
  const issue = r.error.issues[0];
  const where = issue && issue.path.length > 0 ? `${issue.path.join('.')}: ` : '';
  return { ok: false, message: `Invalid order request. ${where}${issue?.message ?? 'bad input'}` };
}

/** Read routing and injected faults from the `x-route-*` / `x-fault-*` headers. */
export function parseScenario(headers: Headers): Parsed<Scenario> {
  const routing = {} as Record<ServiceName, Version>;
  const faults = {} as Record<ServiceName, Fault>;
  for (const s of SERVICES) {
    const route = headers.get(HEADERS.route(s))?.trim() ?? '';
    const fault = headers.get(HEADERS.fault(s))?.trim() ?? '';
    if (route !== '' && !(VERSIONS as readonly string[]).includes(route)) {
      return { ok: false, message: `${HEADERS.route(s)} must be one of ${VERSIONS.join(', ')}.` };
    }
    if (fault !== '' && !(FAULTS as readonly string[]).includes(fault)) {
      return { ok: false, message: `${HEADERS.fault(s)} must be one of ${FAULTS.join(', ')}.` };
    }
    routing[s] = route === '' ? 'legacy' : (route as Version);
    faults[s] = fault === '' ? 'none' : (fault as Fault);
  }
  return { ok: true, value: { routing, faults } };
}

// ---------------------------------------------------------------- classification

/** Classify an upstream HTTP status. 2xx is 'ok' pending body validation. */
export function classifyStatus(service: ServiceName, status: number): AttemptOutcome {
  if (status >= 200 && status < 300) return 'ok';
  if (status === POLICIES[service].businessStatus) return 'business_error';
  if (status === 503) return 'http_503';
  if (status >= 500 && status < 600) return 'http_500';
  return 'malformed';
}

const OUTCOME_WORDS: Record<AttemptOutcome, string> = {
  ok: 'answered OK',
  timeout: 'timed out',
  http_500: 'returned 500',
  http_503: 'returned 503',
  malformed: 'returned an unusable answer',
  business_error: 'rejected the request',
};

// ---------------------------------------------------------------- upstream calls

interface Ctx {
  base: string;
  fetchImpl: typeof fetch;
  requestId: string;
  t0: number;
  scale: number;
  spans: Span[];
  decisions: string[];
}

interface CallSpec<T> {
  service: ServiceName;
  op: Operation;
  version: Version;
  method: Span['method'];
  path: string;
  body?: unknown;
  /** Fault forwarded to the upstream (primary operations only). */
  fault?: Fault;
  /** Validate and normalise a 2xx JSON body; undefined means malformed. */
  parse: (data: unknown) => T | undefined;
}

interface CallResult<T> {
  outcome: AttemptOutcome;
  value?: T;
  attempts: number;
}

const round1 = (ms: number): number => Math.round(ms * 10) / 10;
const fmtMs = (ms: number): string => `${Math.round(ms)} ms`;

/** One HTTP attempt, bounded by the service's timeout, recorded as a span. */
async function attemptOnce<T>(ctx: Ctx, spec: CallSpec<T>, attempt: number): Promise<{ outcome: AttemptOutcome; value?: T }> {
  const budget = POLICIES[spec.service].timeoutMs * ctx.scale;
  const controller = new AbortController();
  let settled = false;
  const timer = setTimeout(() => {
    // If this process was stalled (GC, CPU starvation) the timer fires late and a
    // reply that arrived during the stall is already waiting in the socket. Give
    // pending I/O one turn before aborting so we do not blame the upstream for our lag.
    setImmediate(() => {
      if (!settled) controller.abort();
    });
  }, budget);
  const start = performance.now();
  const headers: Record<string, string> = {
    accept: 'application/json',
    [HEADERS.upstreamAttempt]: String(attempt),
    [HEADERS.requestId]: ctx.requestId,
  };
  if (spec.fault !== undefined) headers[HEADERS.upstreamFault] = spec.fault;
  if (spec.body !== undefined) headers['content-type'] = 'application/json';

  let outcome: AttemptOutcome;
  let httpStatus: number | undefined;
  let value: T | undefined;
  try {
    const res = await ctx.fetchImpl(`${ctx.base}${spec.path}`, {
      method: spec.method,
      headers,
      ...(spec.body === undefined ? {} : { body: JSON.stringify(spec.body) }),
      signal: controller.signal,
    });
    httpStatus = res.status;
    outcome = classifyStatus(spec.service, res.status);
    const text = await res.text(); // still under the same deadline
    if (controller.signal.aborted) throw new DOMException('Deadline exceeded', 'TimeoutError');
    if (outcome === 'ok') {
      value = parseJson(text, spec.parse);
      if (value === undefined) outcome = 'malformed';
    }
  } catch {
    // Aborted by our deadline, or the connection failed: either way no usable
    // answer arrived and we cannot know whether the upstream acted on it.
    outcome = 'timeout';
    httpStatus = undefined;
  } finally {
    settled = true;
    clearTimeout(timer);
  }
  const end = performance.now();
  ctx.spans.push({
    id: `${spec.service}.${spec.op}#${attempt}`,
    service: spec.service,
    op: spec.op,
    version: spec.version,
    attempt,
    method: spec.method,
    path: spec.path,
    startMs: round1(start - ctx.t0),
    durationMs: round1(end - start),
    outcome,
    ...(httpStatus === undefined ? {} : { httpStatus }),
  });
  return value === undefined ? { outcome } : { outcome, value };
}

function parseJson<T>(text: string, parse: (data: unknown) => T | undefined): T | undefined {
  try {
    return parse(JSON.parse(text) as unknown);
  } catch {
    return undefined;
  }
}

/** Call an upstream, retrying retryable failures as its policy allows. */
async function callWithRetry<T>(ctx: Ctx, spec: CallSpec<T>): Promise<CallResult<T>> {
  const policy = POLICIES[spec.service];
  const maxAttempts = 1 + policy.maxRetries;
  for (let attempt = 1; ; attempt++) {
    const r = await attemptOnce(ctx, spec, attempt);
    const retryable = r.outcome !== 'ok' && RETRYABLE.has(r.outcome);
    if (!retryable || attempt >= maxAttempts) {
      if (r.outcome !== 'ok') {
        const why = retryable
          ? policy.maxRetries === 0
            ? '→ no retry (not safe to repeat)'
            : `→ giving up after ${attempt} attempts`
          : '→ not retryable';
        ctx.decisions.push(`${spec.service} attempt ${attempt} ${describeAttempt(ctx, spec.service, r.outcome)} ${why}`);
      }
      return { ...r, attempts: attempt };
    }
    const wait = policy.backoffMs * attempt * ctx.scale;
    ctx.decisions.push(
      `${spec.service} attempt ${attempt} ${describeAttempt(ctx, spec.service, r.outcome)} → retry in ${fmtMs(wait)}`,
    );
    await sleep(wait);
  }
}

function describeAttempt(ctx: Ctx, service: ServiceName, outcome: AttemptOutcome): string {
  return outcome === 'timeout'
    ? `timed out after ${fmtMs(POLICIES[service].timeoutMs * ctx.scale)}`
    : OUTCOME_WORDS[outcome];
}

// ---------------------------------------------------------------- responses

interface Failure {
  status: number;
  code: ErrorCode;
  message: string;
  service?: ServiceName;
  retryable: boolean;
  /** Present only for payment-step failures. */
  saga?: { compensated: boolean; reconcile: boolean };
  retryAfter?: boolean;
}

function baseHeaders(requestId: string): Record<string, string> {
  return { [HEADERS.requestId]: requestId };
}

function errorResponse(f: Failure, requestId: string, trace?: Trace): Response {
  const body: ErrorBody & { _trace?: Trace } = {
    error: {
      code: f.code,
      message: f.message,
      ...(f.service === undefined ? {} : { service: f.service }),
      retryable: f.retryable,
      ...(f.saga ?? {}),
      requestId,
    },
    ...(trace === undefined ? {} : { _trace: trace }),
  };
  const headers = baseHeaders(requestId);
  if (f.retryAfter) headers[HEADERS.retryAfter] = RETRY_AFTER_SECONDS;
  return json(f.status, body, headers);
}

const INVENTORY_FAILURES: Record<Exclude<AttemptOutcome, 'ok'>, Omit<Failure, 'service'>> = {
  business_error: {
    status: 409,
    code: 'OUT_OF_STOCK',
    message: 'This item is out of stock. Nothing was reserved.',
    retryable: false,
  },
  timeout: {
    status: 504,
    code: 'INVENTORY_TIMEOUT',
    message: 'Inventory did not answer in time. No order was placed; you can retry.',
    retryable: true,
  },
  http_503: {
    status: 503,
    code: 'INVENTORY_UNAVAILABLE',
    message: 'Inventory is temporarily unavailable. No order was placed; retry later.',
    retryable: true,
    retryAfter: true,
  },
  http_500: {
    status: 502,
    code: 'INVENTORY_ERROR',
    message: 'Inventory failed while reserving stock. No order was placed; you can retry.',
    retryable: true,
  },
  malformed: {
    status: 502,
    code: 'INVENTORY_BAD_RESPONSE',
    message: 'Inventory sent an answer we could not read. No order was placed; you can retry.',
    retryable: true,
  },
};

/** Payment failures. `release` says whether the reservation must be released (saga compensation). */
const PAYMENT_FAILURES: Record<Exclude<AttemptOutcome, 'ok'>, Omit<Failure, 'service' | 'saga'> & { release: boolean }> = {
  business_error: {
    status: 402,
    code: 'PAYMENT_DECLINED',
    message: 'The payment was declined. The reserved stock was released.',
    retryable: false,
    release: true,
  },
  http_503: {
    status: 503,
    code: 'PAYMENTS_UNAVAILABLE',
    message: 'Payments is temporarily unavailable; you were not charged. Retry later.',
    retryable: true,
    retryAfter: true,
    release: true,
  },
  http_500: {
    status: 502,
    code: 'PAYMENTS_ERROR',
    message: 'Payments failed before charging; you were not charged. You can retry.',
    retryable: true,
    release: true,
  },
  timeout: {
    status: 504,
    code: 'PAYMENT_STATUS_UNKNOWN',
    message: 'We could not confirm the payment. Do not retry: the order is being reconciled.',
    retryable: false,
    release: false,
  },
  malformed: {
    status: 502,
    code: 'PAYMENT_STATUS_UNKNOWN',
    message: 'Payments sent an answer we could not read. Do not retry: the order is being reconciled.',
    retryable: false,
    release: false,
  },
};

// ---------------------------------------------------------------- the flow

type FlowResult = { ok: true; body: OrderSuccess } | { ok: false; failure: Failure };

async function runOrder(ctx: Ctx, req: OrderRequest, scenario: Scenario): Promise<FlowResult> {
  const { routing, faults } = scenario;

  // 1. Users — non-critical: any failure except "not found" falls back to a guest.
  const users = await callWithRetry<Profile>(ctx, {
    service: 'users',
    op: 'getUser',
    version: routing.users,
    method: 'GET',
    path: UPSTREAM_PATHS.getUser(routing.users, req.userId),
    fault: faults.users,
    parse: (d) => parseUser(routing.users, d, req.userId),
  });
  if (users.outcome === 'business_error') {
    ctx.decisions.push('users said the user does not exist → 404 USER_NOT_FOUND, stop');
    return {
      ok: false,
      failure: {
        status: 404,
        code: 'USER_NOT_FOUND',
        message: `No user with id "${req.userId}".`,
        service: 'users',
        retryable: false,
      },
    };
  }
  const degraded: ServiceName[] = [];
  let profile: Profile;
  if (users.outcome === 'ok' && users.value !== undefined) {
    profile = users.value;
  } else {
    profile = { id: req.userId, ...GUEST_PROFILE };
    degraded.push('users');
    ctx.decisions.push('users failed → fallback to guest profile (no loyalty discount)');
  }

  // 2. Inventory — critical, idempotent (deterministic reservation id).
  const reservationId = reservationIdFor(req);
  const inv = await callWithRetry(ctx, {
    service: 'inventory',
    op: 'reserve',
    version: routing.inventory,
    method: 'POST',
    path: UPSTREAM_PATHS.reserve(routing.inventory),
    body: reserveRequest(routing.inventory, req.sku, req.quantity, reservationId),
    fault: faults.inventory,
    parse: (d) => parseReservation(routing.inventory, d, reservationId),
  });
  if (inv.outcome !== 'ok' || inv.value === undefined) {
    const f = INVENTORY_FAILURES[inv.outcome === 'ok' ? 'malformed' : inv.outcome];
    ctx.decisions.push(`inventory is critical → ${f.status} ${f.code}`);
    return { ok: false, failure: { ...f, service: 'inventory' } };
  }
  const unitPrice = inv.value.unitPrice;
  const total = totalFor(unitPrice, req.quantity, profile.tier);

  // 3. Payments — critical, NOT idempotent: exactly one attempt.
  const paymentId = paymentIdFor(req);
  const pay = await callWithRetry(ctx, {
    service: 'payments',
    op: 'charge',
    version: routing.payments,
    method: 'POST',
    path: UPSTREAM_PATHS.charge(routing.payments),
    body: chargeRequest(routing.payments, req.userId, total, paymentId),
    fault: faults.payments,
    parse: (d) => parsePayment(routing.payments, d, paymentId),
  });
  if (pay.outcome !== 'ok' || pay.value === undefined) {
    const { release, ...f } = PAYMENT_FAILURES[pay.outcome === 'ok' ? 'malformed' : pay.outcome];
    let compensated = false;
    if (release) {
      ctx.decisions.push('payment failed → release reservation');
      compensated = await releaseReservation(ctx, routing.inventory, reservationId);
    } else {
      ctx.decisions.push('payment outcome unknown → keep reservation, flag order for reconciliation');
    }
    ctx.decisions.push(`→ ${f.status} ${f.code}`);
    return {
      ok: false,
      failure: { ...f, service: 'payments', saga: { compensated, reconcile: !release } },
    };
  }

  ctx.decisions.push(
    degraded.length > 0 ? 'all critical steps succeeded → 201 Created (degraded: users)' : 'all steps succeeded → 201 Created',
  );
  return {
    ok: true,
    body: {
      orderId: orderIdFor(req),
      status: 'confirmed',
      user: { id: req.userId, name: profile.name, tier: profile.tier },
      item: { sku: req.sku, quantity: req.quantity, unitPrice },
      total,
      currency: 'USD',
      reservationId: inv.value.reservationId,
      paymentId: pay.value.paymentId,
      degraded,
    },
  };
}

/** Saga compensation: one release call. True when the reservation was released. */
async function releaseReservation(ctx: Ctx, version: Version, reservationId: string): Promise<boolean> {
  const r = await attemptOnce(ctx, {
    service: 'inventory',
    op: 'release',
    version,
    method: 'DELETE',
    path: UPSTREAM_PATHS.release(version, reservationId),
    parse: (d) => parseRelease(version, d),
  }, 1);
  if (r.outcome !== 'ok') ctx.decisions.push(`release ${OUTCOME_WORDS[r.outcome]} → reservation left for reconciliation`);
  return r.outcome === 'ok';
}

// ---------------------------------------------------------------- entry point

function resolveBase(request: Request, opts: GatewayOptions): string {
  const env = typeof process !== 'undefined' ? process.env.UPSTREAM_BASE_URL : undefined;
  const base = opts.upstreamBase ?? (env !== undefined && env !== '' ? env : new URL(request.url).origin);
  return base.replace(/\/+$/, '');
}

/** POST /api/orders */
export async function handleOrder(request: Request, opts: GatewayOptions = {}): Promise<Response> {
  const t0 = performance.now();
  const requestId = newRequestId();
  const invalid = (status: number, message: string, extra: Record<string, string> = {}): Response => {
    const res = errorResponse({ status, code: 'INVALID_REQUEST', message, retryable: false }, requestId);
    for (const [k, v] of Object.entries(extra)) res.headers.set(k, v);
    return res;
  };

  if (request.method.toUpperCase() !== 'POST') {
    return invalid(405, `Method ${request.method} not allowed. Use POST.`, { allow: 'POST' });
  }
  let raw: unknown;
  try {
    raw = JSON.parse(await request.text()) as unknown;
  } catch {
    return invalid(400, 'Body must be valid JSON.');
  }
  const order = parseOrderRequest(raw);
  if (!order.ok) return invalid(400, order.message);
  const scenario = parseScenario(request.headers);
  if (!scenario.ok) return invalid(400, scenario.message);

  const ctx: Ctx = {
    base: resolveBase(request, opts),
    fetchImpl: opts.fetchImpl ?? fetch,
    requestId,
    t0,
    scale: timeScale(),
    spans: [],
    decisions: [],
  };
  const result = await runOrder(ctx, order.value, scenario.value);

  const wantTrace = request.headers.get(HEADERS.trace) === '1';
  const trace: Trace | undefined = wantTrace
    ? { requestId, totalMs: round1(performance.now() - t0), spans: ctx.spans, decisions: ctx.decisions }
    : undefined;

  if (!result.ok) return errorResponse(result.failure, requestId, trace);
  const headers = baseHeaders(requestId);
  if (result.body.degraded.length > 0) headers[HEADERS.degraded] = result.body.degraded.join(',');
  return json(201, trace === undefined ? result.body : { ...result.body, _trace: trace }, headers);
}
