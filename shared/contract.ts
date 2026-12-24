/**
 * FlowShift shared contract.
 *
 * Everything the gateway, the dummy upstream services, the UI and the tests
 * must agree on lives here: service names, versions, fault kinds, the resilience
 * policy per upstream, URL shapes and the wire types of the order API.
 *
 * Imports inside shared/, server/ and api/ use explicit `.js` extensions so the
 * same files run unchanged in Node ESM (Vercel functions) and in Vite.
 */

export const SERVICES = ['users', 'inventory', 'payments'] as const;
export type ServiceName = (typeof SERVICES)[number];

/** Which implementation of an upstream the gateway talks to. */
export const VERSIONS = ['legacy', 'new'] as const;
export type Version = (typeof VERSIONS)[number];

/** Path segment used for each version in upstream URLs. */
export const VERSION_PATH: Record<Version, 'v1' | 'v2'> = { legacy: 'v1', new: 'v2' };

/**
 * Faults that can be injected into an upstream's primary operation.
 * - none: healthy
 * - latency: slow, but still inside the gateway's timeout budget
 * - timeout: never answers inside the budget (gateway aborts the call)
 * - error500 / error503: upstream returns that HTTP status
 * - malformed: 200 OK with a body that fails schema validation
 * - flaky: first attempt answers 503, every later attempt succeeds
 * - business: a domain rejection (users: 404 not found, inventory: 409 out of
 *   stock, payments: 402 declined). Never retried.
 */
export const FAULTS = [
  'none',
  'latency',
  'timeout',
  'error500',
  'error503',
  'malformed',
  'flaky',
  'business',
] as const;
export type Fault = (typeof FAULTS)[number];

export type Operation = 'getUser' | 'reserve' | 'charge' | 'release';

/** Primary operation of each upstream. Faults only ever apply to these. */
export const PRIMARY_OP: Record<ServiceName, Exclude<Operation, 'release'>> = {
  users: 'getUser',
  inventory: 'reserve',
  payments: 'charge',
};

export interface ServicePolicy {
  service: ServiceName;
  label: string;
  /** Critical: a failure fails the order. Non-critical: fall back and degrade. */
  critical: boolean;
  /** Safe to call again with the same input (so retries are allowed). */
  idempotent: boolean;
  /** Per-attempt timeout budget, before TIME_SCALE. */
  timeoutMs: number;
  /** Extra attempts after the first one, for retryable failures only. */
  maxRetries: number;
  /** Wait before retry n (1-based) = backoffMs * n. No jitter, so runs are reproducible. */
  backoffMs: number;
  /** Simulated processing time of the healthy upstream, per version. */
  baseLatencyMs: Record<Version, number>;
  /** Extra delay added by the `latency` fault. base + this stays at or under half of timeoutMs, so it never races the timeout. */
  latencyFaultMs: number;
  /** How long the `timeout` fault sleeps (always longer than timeoutMs). */
  hangMs: number;
  /** HTTP status the upstream uses for the `business` fault. */
  businessStatus: 404 | 409 | 402;
}

export const POLICIES: Record<ServiceName, ServicePolicy> = {
  users: {
    service: 'users',
    label: 'Users',
    critical: false,
    idempotent: true,
    timeoutMs: 800,
    maxRetries: 1,
    backoffMs: 100,
    baseLatencyMs: { legacy: 120, new: 40 },
    latencyFaultMs: 280,
    hangMs: 2500,
    businessStatus: 404,
  },
  inventory: {
    service: 'inventory',
    label: 'Inventory',
    critical: true,
    idempotent: true, // reservations are keyed by a deterministic reservation id
    timeoutMs: 800,
    maxRetries: 2,
    backoffMs: 100,
    baseLatencyMs: { legacy: 150, new: 50 },
    latencyFaultMs: 250,
    hangMs: 2500,
    businessStatus: 409,
  },
  payments: {
    service: 'payments',
    label: 'Payments',
    critical: true,
    idempotent: false, // charging twice is worse than failing once
    timeoutMs: 1500,
    maxRetries: 0,
    backoffMs: 0,
    baseLatencyMs: { legacy: 250, new: 90 },
    latencyFaultMs: 450,
    hangMs: 3500,
    businessStatus: 402,
  },
};

/** Failure kinds the gateway retries (when the policy allows retries at all). */
export const RETRYABLE: ReadonlySet<AttemptOutcome> = new Set<AttemptOutcome>([
  'timeout',
  'http_500',
  'http_503',
  'malformed',
]);

/** What one upstream attempt looked like from the gateway's side. */
export type AttemptOutcome =
  | 'ok'
  | 'timeout'
  | 'http_500'
  | 'http_503'
  | 'malformed'
  | 'business_error';

export interface Scenario {
  routing: Record<ServiceName, Version>;
  faults: Record<ServiceName, Fault>;
}

export interface OrderRequest {
  userId: string;
  sku: string;
  quantity: number;
}

// ---------------------------------------------------------------- HTTP wire

/** Request headers the gateway understands (all lower-case). */
export const HEADERS = {
  route: (s: ServiceName) => `x-route-${s}` as const, // legacy | new
  fault: (s: ServiceName) => `x-fault-${s}` as const, // a Fault
  trace: 'x-flowshift-trace', // "1" adds `_trace` to the response body
  /** Sent by the gateway to an upstream. */
  upstreamFault: 'x-fault',
  upstreamAttempt: 'x-attempt',
  requestId: 'x-request-id',
  degraded: 'x-degraded',
  retryAfter: 'retry-after',
} as const;

export const ORDER_ENDPOINT = '/api/orders';

/** Upstream URL paths (relative to the deployment origin). */
export const UPSTREAM_PATHS = {
  getUser: (v: Version, userId: string) =>
    `/svc/users/${VERSION_PATH[v]}/users/${encodeURIComponent(userId)}`,
  reserve: (v: Version) => `/svc/inventory/${VERSION_PATH[v]}/reservations`,
  release: (v: Version, reservationId: string) =>
    `/svc/inventory/${VERSION_PATH[v]}/reservations/${encodeURIComponent(reservationId)}`,
  charge: (v: Version) => `/svc/payments/${VERSION_PATH[v]}/charges`,
} as const;

export type Tier = 'gold' | 'standard';

export interface OrderSuccess {
  orderId: string;
  status: 'confirmed';
  user: { id: string; name: string; tier: Tier };
  item: { sku: string; quantity: number; unitPrice: number };
  /** Cents. Gold tier gets 10% off (rounded down to the cent). */
  total: number;
  currency: 'USD';
  reservationId: string;
  paymentId: string;
  /** Non-critical upstreams that failed and were replaced by a fallback. */
  degraded: ServiceName[];
}

export const ERROR_CODES = [
  'INVALID_REQUEST',
  'RATE_LIMITED',
  'USER_NOT_FOUND',
  'OUT_OF_STOCK',
  'INVENTORY_TIMEOUT',
  'INVENTORY_UNAVAILABLE',
  'INVENTORY_ERROR',
  'INVENTORY_BAD_RESPONSE',
  'PAYMENT_DECLINED',
  'PAYMENT_STATUS_UNKNOWN',
  'PAYMENTS_UNAVAILABLE',
  'PAYMENTS_ERROR',
] as const;
export type ErrorCode = (typeof ERROR_CODES)[number];

export interface ErrorBody {
  error: {
    code: ErrorCode;
    message: string;
    /** Upstream that caused it, if any. */
    service?: ServiceName;
    /** True when the client may safely retry the same request later. */
    retryable: boolean;
    /** Inventory reservation was released (saga compensation ran). */
    compensated?: boolean;
    /** Payment outcome unknown: reservation kept, order flagged for reconciliation. */
    reconcile?: boolean;
    requestId: string;
  };
}

// ---------------------------------------------------------------- trace

export interface Span {
  id: string;
  service: ServiceName;
  op: Operation;
  version: Version;
  /** 1-based attempt number for this operation. */
  attempt: number;
  method: 'GET' | 'POST' | 'DELETE';
  path: string;
  /** Milliseconds since the gateway received the request. */
  startMs: number;
  durationMs: number;
  outcome: AttemptOutcome;
  /** HTTP status the upstream returned; absent on timeout. */
  httpStatus?: number;
}

export interface Trace {
  requestId: string;
  totalMs: number;
  spans: Span[];
  /** Human-readable decisions, in order (e.g. "users failed → fallback to guest profile"). */
  decisions: string[];
}

export type OrderResponseBody = (OrderSuccess | ErrorBody) & { _trace?: Trace };

// ---------------------------------------------------------------- data

/** Known users. Any other id gets a deterministic standard-tier profile. */
export const USERS: Record<string, { name: string; tier: Tier }> = {
  u_100: { name: 'Asha Rao', tier: 'gold' },
  u_200: { name: 'Kabir Mehta', tier: 'standard' },
  u_300: { name: 'Lena Fischer', tier: 'gold' },
};

/** Catalogue prices in cents. Unknown SKUs cost DEFAULT_PRICE. */
export const CATALOG: Record<string, number> = {
  'SKU-HOODIE': 4999,
  'SKU-MUG': 1499,
  'SKU-KEYBOARD': 8999,
};
export const DEFAULT_PRICE = 2500;

export const GUEST_PROFILE = { name: 'Guest', tier: 'standard' as Tier };

export function priceFor(sku: string): number {
  // Own keys only: ids like "constructor" or "__proto__" must not hit Object.prototype.
  return Object.hasOwn(CATALOG, sku) ? (CATALOG[sku] ?? DEFAULT_PRICE) : DEFAULT_PRICE;
}

export function profileFor(userId: string): { name: string; tier: Tier } {
  const known = Object.hasOwn(USERS, userId) ? USERS[userId] : undefined;
  return known ?? { name: `Customer ${userId}`, tier: 'standard' };
}

export function totalFor(unitPrice: number, quantity: number, tier: Tier): number {
  const gross = unitPrice * quantity;
  return tier === 'gold' ? Math.floor((gross * 90) / 100) : gross;
}

/** Small deterministic hash (FNV-1a, 32-bit) → 8 hex chars. Same input, same id, any version. */
export function stableId(prefix: string, ...parts: string[]): string {
  let h = 0x811c9dc5;
  for (const ch of parts.join('|')) {
    h ^= ch.codePointAt(0) ?? 0;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `${prefix}_${h.toString(16).padStart(8, '0')}`;
}

export function reservationIdFor(req: OrderRequest): string {
  return stableId('res', req.userId, req.sku, String(req.quantity));
}
export function paymentIdFor(req: OrderRequest): string {
  return stableId('pay', req.userId, req.sku, String(req.quantity));
}
export function orderIdFor(req: OrderRequest): string {
  return stableId('ord', req.userId, req.sku, String(req.quantity));
}

export const DEFAULT_REQUEST: OrderRequest = { userId: 'u_100', sku: 'SKU-HOODIE', quantity: 2 };

export function healthyScenario(version: Version = 'legacy'): Scenario {
  return {
    routing: { users: version, inventory: version, payments: version },
    faults: { users: 'none', inventory: 'none', payments: 'none' },
  };
}

/** Multiplier applied to every simulated delay and timeout (tests use a small value). */
export function timeScale(): number {
  const raw = typeof process !== 'undefined' ? process.env.TIME_SCALE : undefined;
  const n = raw === undefined || raw === '' ? 1 : Number(raw);
  return Number.isFinite(n) && n > 0 ? n : 1;
}
