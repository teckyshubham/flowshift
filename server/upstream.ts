/**
 * The three dummy upstream services (Users, Inventory, Payments), each in a
 * legacy (v1) and a new (v2) version, behind one Web-standard handler.
 *
 * Faults are injected per request with the `x-fault` header and apply only to
 * the service's primary operation; `release` always succeeds.
 */
import {
  FAULTS,
  HEADERS,
  POLICIES,
  priceFor,
  profileFor,
  timeScale,
  type Fault,
  type ServiceName,
  type Version,
} from '../shared/contract.js';
import {
  ChargeRequestV1,
  ChargeRequestV2,
  MALFORMED_BODY,
  ReserveRequestV1,
  ReserveRequestV2,
} from '../shared/shapes.js';
import { json } from './http.js';
import { sleep } from './sleep.js';

// ---------------------------------------------------------------- routing

export type UpstreamRoute =
  | { op: 'getUser'; service: 'users'; version: Version; userId: string }
  | { op: 'reserve'; service: 'inventory'; version: Version }
  | { op: 'release'; service: 'inventory'; version: Version; reservationId: string }
  | { op: 'charge'; service: 'payments'; version: Version };

const toVersion = (seg: string): Version => (seg === 'v2' ? 'new' : 'legacy');

function decodeSegment(seg: string): string | undefined {
  try {
    return decodeURIComponent(seg);
  } catch {
    return undefined;
  }
}

/** Map method + path (e.g. `/svc/users/v1/users/u_100`) to a route, or undefined. */
export function matchRoute(method: string, path: string): UpstreamRoute | undefined {
  let m: RegExpExecArray | null;
  if (method === 'GET' && (m = /^\/svc\/users\/(v1|v2)\/users\/([^/]+)$/.exec(path))) {
    const userId = decodeSegment(m[2] ?? '');
    return userId ? { op: 'getUser', service: 'users', version: toVersion(m[1] ?? ''), userId } : undefined;
  }
  if (method === 'POST' && (m = /^\/svc\/inventory\/(v1|v2)\/reservations$/.exec(path))) {
    return { op: 'reserve', service: 'inventory', version: toVersion(m[1] ?? '') };
  }
  if (method === 'DELETE' && (m = /^\/svc\/inventory\/(v1|v2)\/reservations\/([^/]+)$/.exec(path))) {
    const reservationId = decodeSegment(m[2] ?? '');
    return reservationId
      ? { op: 'release', service: 'inventory', version: toVersion(m[1] ?? ''), reservationId }
      : undefined;
  }
  if (method === 'POST' && (m = /^\/svc\/payments\/(v1|v2)\/charges$/.exec(path))) {
    return { op: 'charge', service: 'payments', version: toVersion(m[1] ?? '') };
  }
  return undefined;
}

/**
 * The upstream path of a request: the real `/svc/...` path, or — behind the
 * Vercel rewrite `/svc/:path*` → `/api/upstream?path=:path*` — the `path` query param.
 */
export function resolveUpstreamPath(url: URL): string {
  if (url.pathname.startsWith('/svc/')) return url.pathname;
  const param = url.searchParams.get('path');
  if (param === null) return url.pathname;
  return `/svc/${param.replace(/^\/+/, '')}`;
}

// ---------------------------------------------------------------- headers

export function parseFault(raw: string | null): Fault | undefined {
  if (raw === null || raw === '') return 'none';
  return (FAULTS as readonly string[]).includes(raw) ? (raw as Fault) : undefined;
}

export function parseAttempt(raw: string | null): number | undefined {
  if (raw === null || raw === '') return 1;
  if (!/^\d{1,4}$/.test(raw)) return undefined;
  const n = Number(raw);
  return n >= 1 ? n : undefined;
}

// ---------------------------------------------------------------- bodies

const BUSINESS_ERROR: Record<ServiceName, { code: string; message: string }> = {
  users: { code: 'USER_NOT_FOUND', message: 'No user with this id.' },
  inventory: { code: 'OUT_OF_STOCK', message: 'Not enough stock for this SKU.' },
  payments: { code: 'CARD_DECLINED', message: 'The card was declined by the issuer.' },
};

/** An error body in the dialect of the given version. */
export function upstreamError(version: Version, code: string, message: string): unknown {
  return version === 'legacy'
    ? { error_code: code, error_message: message }
    : { error: { code: code.toLowerCase(), message } };
}

type PrimaryInput =
  | { op: 'getUser'; userId: string }
  | { op: 'reserve'; sku: string; reservationId: string }
  | { op: 'charge'; paymentId: string };

/** Validate a request body against the version's dialect. Undefined when it does not match. */
function parseInput(route: UpstreamRoute, body: unknown): PrimaryInput | undefined {
  switch (route.op) {
    case 'getUser':
      return { op: 'getUser', userId: route.userId };
    case 'reserve': {
      if (route.version === 'legacy') {
        const r = ReserveRequestV1.safeParse(body);
        return r.success ? { op: 'reserve', sku: r.data.sku_code, reservationId: r.data.reservation_id } : undefined;
      }
      const r = ReserveRequestV2.safeParse(body);
      return r.success ? { op: 'reserve', sku: r.data.sku, reservationId: r.data.reservationId } : undefined;
    }
    case 'charge': {
      if (route.version === 'legacy') {
        const r = ChargeRequestV1.safeParse(body);
        return r.success ? { op: 'charge', paymentId: r.data.txn_ref } : undefined;
      }
      const r = ChargeRequestV2.safeParse(body);
      return r.success ? { op: 'charge', paymentId: r.data.idempotencyKey } : undefined;
    }
    case 'release':
      return undefined;
  }
}

/** The healthy answer of a primary operation, in the version's dialect. */
export function successBody(version: Version, input: PrimaryInput): unknown {
  const legacy = version === 'legacy';
  switch (input.op) {
    case 'getUser': {
      const p = profileFor(input.userId);
      return legacy
        ? { user_id: input.userId, full_name: p.name, loyalty_tier: p.tier === 'gold' ? 'GOLD' : 'STANDARD' }
        : { id: input.userId, name: p.name, tier: p.tier };
    }
    case 'reserve': {
      const price = priceFor(input.sku);
      return legacy
        ? { reservation_id: input.reservationId, unit_price_cents: String(price) }
        : { reservationId: input.reservationId, unitPrice: { amount: price, currency: 'USD' } };
    }
    case 'charge':
      return legacy
        ? { txn_id: input.paymentId, state: 'CAPTURED' }
        : { paymentId: input.paymentId, status: 'succeeded' };
  }
}

// ---------------------------------------------------------------- handler

async function readJson(request: Request): Promise<{ ok: true; value: unknown } | { ok: false }> {
  try {
    return { ok: true, value: JSON.parse(await request.text()) as unknown };
  } catch {
    return { ok: false };
  }
}

/** Sleep for a simulated delay; false when the caller went away first. */
async function delay(ms: number, signal: AbortSignal | undefined): Promise<boolean> {
  try {
    await sleep(ms * timeScale(), signal);
    return true;
  } catch {
    return false;
  }
}

/** Response used when the client aborted mid-flight. Nobody reads it. */
const gone = (): Response => json(499, { error_code: 'CLIENT_CLOSED_REQUEST' });

async function runPrimary(
  route: Exclude<UpstreamRoute, { op: 'release' }>,
  input: PrimaryInput,
  fault: Fault,
  attempt: number,
  signal: AbortSignal | undefined,
): Promise<Response> {
  const policy = POLICIES[route.service];
  const v = route.version;
  const ok = (): Response => json(200, successBody(v, input));

  if (fault === 'timeout') {
    // Hang far past the gateway's budget; the gateway aborts long before this answers.
    return (await delay(policy.hangMs, signal)) ? ok() : gone();
  }
  const extra = fault === 'latency' ? policy.latencyFaultMs : 0;
  if (!(await delay(policy.baseLatencyMs[v] + extra, signal))) return gone();

  switch (fault) {
    case 'none':
    case 'latency':
      return ok();
    case 'error500':
      return json(500, upstreamError(v, 'INTERNAL_ERROR', `${policy.label} crashed while handling the request.`));
    case 'error503':
      return json(503, upstreamError(v, 'UNAVAILABLE', `${policy.label} is temporarily unavailable.`), {
        'retry-after': '1',
      });
    case 'malformed':
      return json(200, MALFORMED_BODY);
    case 'flaky':
      return attempt === 1
        ? json(503, upstreamError(v, 'UNAVAILABLE', `${policy.label} hiccuped; try again.`))
        : ok();
    case 'business': {
      const e = BUSINESS_ERROR[route.service];
      return json(policy.businessStatus, upstreamError(v, e.code, e.message));
    }
  }
}

/** One handler for every upstream route of every service and version. */
export async function handleUpstream(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const path = resolveUpstreamPath(url);
  const route = matchRoute(request.method.toUpperCase(), path);
  if (route === undefined) {
    return json(404, { error_code: 'NOT_FOUND', error_message: `No upstream route for ${request.method} ${path}.` });
  }
  const signal = request.signal as AbortSignal | undefined;
  const echo: Record<string, string> = { 'x-upstream': `${route.service}-${route.version === 'legacy' ? 'v1' : 'v2'}` };
  const rid = request.headers.get(HEADERS.requestId);
  if (rid !== null) echo[HEADERS.requestId] = rid;

  if (route.op === 'release') {
    // Compensation must always be possible: faults never apply here.
    if (!(await delay(POLICIES.inventory.baseLatencyMs[route.version], signal))) return gone();
    const body =
      route.version === 'legacy'
        ? { reservation_id: route.reservationId, released: true }
        : { reservationId: route.reservationId, status: 'released' };
    return withHeaders(json(200, body), echo);
  }

  const fault = parseFault(request.headers.get(HEADERS.upstreamFault));
  if (fault === undefined) {
    return withHeaders(json(400, upstreamError(route.version, 'BAD_FAULT', `Unknown ${HEADERS.upstreamFault} value.`)), echo);
  }
  const attempt = parseAttempt(request.headers.get(HEADERS.upstreamAttempt));
  if (attempt === undefined) {
    return withHeaders(
      json(400, upstreamError(route.version, 'BAD_ATTEMPT', `${HEADERS.upstreamAttempt} must be a positive integer.`)),
      echo,
    );
  }

  let body: unknown = undefined;
  if (route.op !== 'getUser') {
    const parsed = await readJson(request);
    if (!parsed.ok) return withHeaders(json(400, upstreamError(route.version, 'BAD_JSON', 'Body is not valid JSON.')), echo);
    body = parsed.value;
  }
  const input = parseInput(route, body);
  if (input === undefined) {
    return withHeaders(
      json(400, upstreamError(route.version, 'BAD_REQUEST', `Body does not match the ${route.version === 'legacy' ? 'v1' : 'v2'} schema.`)),
      echo,
    );
  }
  return withHeaders(await runPrimary(route, input, fault, attempt, signal), echo);
}

function withHeaders(res: Response, headers: Record<string, string>): Response {
  for (const [k, v] of Object.entries(headers)) res.headers.set(k, v);
  return res;
}
