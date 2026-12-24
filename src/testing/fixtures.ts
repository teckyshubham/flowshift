/** Test helpers: a fake gateway that answers exactly what the oracle predicts. */
import {
  HEADERS,
  orderIdFor,
  paymentIdFor,
  priceFor,
  profileFor,
  reservationIdFor,
  GUEST_PROFILE,
  type OrderRequest,
  type OrderResponseBody,
  type Scenario,
} from '../../shared/contract.js';
import { compare, predict, type ExpectedResult } from '../../shared/expected.js';
import type { RunResult } from '../../shared/run.js';
import { simulateTrace } from '../lib/timeline.js';

export function fakeResponse(scenario: Scenario, request: OrderRequest, requestId = 'req_test') {
  const expected = predict(scenario, request);
  const trace = { ...simulateTrace(scenario, request, expected), requestId };
  const headers: Record<string, string> = { 'content-type': 'application/json', [HEADERS.requestId]: requestId };
  if (expected.retryAfter !== undefined) headers[HEADERS.retryAfter] = expected.retryAfter;
  let body: OrderResponseBody;
  if (expected.status === 201) {
    const profile = expected.degraded.includes('users') ? GUEST_PROFILE : profileFor(request.userId);
    body = {
      orderId: orderIdFor(request),
      status: 'confirmed',
      user: { id: request.userId, name: profile.name, tier: profile.tier },
      item: { sku: request.sku, quantity: request.quantity, unitPrice: priceFor(request.sku) },
      total: expected.total ?? 0,
      currency: 'USD',
      reservationId: reservationIdFor(request),
      paymentId: paymentIdFor(request),
      degraded: expected.degraded,
      _trace: trace,
    };
    if (expected.degraded.length > 0) headers[HEADERS.degraded] = expected.degraded.join(',');
  } else {
    body = {
      error: {
        code: expected.code ?? 'INVALID_REQUEST',
        message: expected.explanation.at(-1) ?? 'failed',
        retryable: expected.retryable ?? false,
        ...(expected.compensated ? { compensated: true } : {}),
        ...(expected.reconcile ? { reconcile: true } : {}),
        requestId,
      },
      _trace: trace,
    };
  }
  return { status: expected.status, headers, body, expected };
}

/** A RunResult as runOrder would produce it; `tamper` lets a test break the response. */
export function fakeRun(
  scenario: Scenario,
  request: OrderRequest,
  tamper?: (r: { status: number; headers: Record<string, string>; body: OrderResponseBody }) => void,
): RunResult {
  const r = fakeResponse(scenario, request);
  tamper?.(r);
  const expected: ExpectedResult = r.expected;
  const comparison = compare(expected, r);
  const { _trace, ...body } = r.body;
  return {
    scenario,
    request,
    status: r.status,
    headers: r.headers,
    body: body as OrderResponseBody,
    trace: _trace ?? { requestId: '', totalMs: 0, spans: [], decisions: [] },
    expected,
    comparison,
    roundTripMs: 42,
    ranAt: '2026-12-24T10:00:00.000Z',
  };
}
