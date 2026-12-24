import {
  HEADERS,
  ORDER_ENDPOINT,
  SERVICES,
  type OrderRequest,
  type OrderResponseBody,
  type Scenario,
  type Trace,
} from '../../shared/contract.js';
import { compare, predict } from '../../shared/expected.js';
import type { RunResult } from '../../shared/run.js';

export type ApiErrorKind = 'network' | 'bad-response';

export class ApiError extends Error {
  readonly kind: ApiErrorKind;
  readonly status: number | undefined;
  constructor(kind: ApiErrorKind, message: string, status?: number) {
    super(message);
    this.name = 'ApiError';
    this.kind = kind;
    this.status = status;
  }
}

export function requestHeaders(scenario: Scenario): Record<string, string> {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: 'application/json',
    [HEADERS.trace]: '1',
  };
  for (const s of SERVICES) {
    headers[HEADERS.route(s)] = scenario.routing[s];
    headers[HEADERS.fault(s)] = scenario.faults[s];
  }
  return headers;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** Minimal structural check: either an order or an error envelope. */
function isOrderBody(v: unknown): v is OrderResponseBody {
  if (!isObject(v)) return false;
  if ('error' in v) return isObject(v.error) && typeof v.error.code === 'string';
  return typeof v.orderId === 'string' && Array.isArray(v.degraded);
}

function now(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

/**
 * Send one order through the gateway, then check the real response against
 * the offline prediction for the same scenario.
 */
export async function runOrder(
  scenario: Scenario,
  request: OrderRequest,
  signal?: AbortSignal,
): Promise<RunResult> {
  const started = now();
  let res: Response;
  try {
    res = await fetch(ORDER_ENDPOINT, {
      method: 'POST',
      headers: requestHeaders(scenario),
      body: JSON.stringify(request),
      ...(signal === undefined ? {} : { signal }),
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    throw new ApiError(
      'network',
      `Could not reach the FlowShift API (${ORDER_ENDPOINT}). Is the backend running?`,
    );
  }

  let raw: unknown;
  try {
    raw = await res.json();
  } catch {
    throw new ApiError('bad-response', `The API answered ${res.status} without a JSON body.`, res.status);
  }
  const roundTripMs = Math.round(now() - started);
  if (!isOrderBody(raw)) {
    throw new ApiError('bad-response', `The API answered ${res.status} with an unexpected body.`, res.status);
  }

  const headers: Record<string, string> = {};
  res.headers.forEach((value, key) => {
    headers[key.toLowerCase()] = value;
  });

  const expected = predict(scenario, request);
  const comparison = compare(expected, { status: res.status, headers, body: raw });

  const { _trace, ...body } = raw;
  const trace: Trace = _trace ?? {
    requestId: headers[HEADERS.requestId] ?? '',
    totalMs: roundTripMs,
    spans: [],
    decisions: [],
  };

  return {
    scenario,
    request,
    status: res.status,
    headers,
    body: body as OrderResponseBody,
    trace,
    expected,
    comparison,
    roundTripMs,
    ranAt: new Date().toISOString(),
  };
}

/** Run `fn` over `items` with at most `limit` in flight; results keep input order. */
export async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const i = next++;
      results[i] = await fn(items[i] as T, i);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker));
  return results;
}
