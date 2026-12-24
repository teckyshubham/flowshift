/** Test fixtures for the AI feature (not imported by app code). */
import type { DetectResponse, ExplainResponse } from '../../../shared/ai.js';
import { DEFAULT_REQUEST, type Scenario } from '../../../shared/contract.js';
import { predict } from '../../../shared/expected.js';
import type { RunResult } from '../../../shared/run.js';

export const DETECT_RESPONSE: DetectResponse = {
  result: {
    apiName: 'Checkout API',
    entrypoint: { method: 'POST', path: '/api/checkout' },
    steps: [
      { id: 'get_user', name: 'Get user', kind: 'http', method: 'GET', target: 'users-svc /v1/users/{id}', critical: false, idempotent: true, timeoutMs: 800, retries: 1, fallback: 'guest profile' },
      { id: 'reserve', name: 'Reserve stock', kind: 'http', method: 'POST', target: 'inventory-svc /v1/reservations', critical: true, idempotent: true, timeoutMs: 800, retries: 2 },
      { id: 'charge', name: 'Charge card', kind: 'http', method: 'POST', target: 'payments-svc /v1/charges', critical: true, idempotent: false, timeoutMs: 3000, retries: 0 },
    ],
    failures: [
      { stepId: 'get_user', failure: 'timeout', expectedStatus: 201, expectedCode: 'DEGRADED_GET_USER', gatewayAction: 'Use guest profile', clientAction: 'do_not_retry' },
      { stepId: 'reserve', failure: 'unavailable', expectedStatus: 503, expectedCode: 'RESERVE_UNAVAILABLE', gatewayAction: 'Retry twice then fail', clientAction: 'retry_after' },
      { stepId: 'charge', failure: 'timeout', expectedStatus: 504, expectedCode: 'CHARGE_STATUS_UNKNOWN', gatewayAction: 'Do not retry; flag for reconciliation', clientAction: 'reconcile' },
      { stepId: 'charge', failure: 'business_rejection', expectedStatus: 402, expectedCode: 'PAYMENT_DECLINED', gatewayAction: 'Fail', clientAction: 'do_not_retry', compensation: 'release stock reservation' },
    ],
    summary: 'Checkout reserves stock and charges the card; the profile is optional.',
    risks: ['Charge is retried 3 times without an idempotency key.'],
  },
  checks: [
    { id: 'saga-compensation', level: 'warning', message: 'Reserve stock fails after a side effect.', stepId: 'reserve' },
    { id: 'unique-step-ids', level: 'ok', message: 'Every step id is unique.' },
  ],
  score: 96,
  model: 'gemini-3.8-flash',
};

export const EXPLAIN_RESPONSE: ExplainResponse = {
  result: {
    headline: 'Payments timed out, so the order is waiting for reconciliation',
    rootCause: 'Payments did not answer within 1500 ms.',
    whatTheClientSees: '504 PAYMENT_STATUS_UNKNOWN. Do not retry.',
    whyThisIsCorrect: 'A charge is not idempotent; retrying could charge twice.',
    suggestedFixes: ['Add an idempotency key to charges', 'Alert on reconciliation backlog'],
    migrationNote: 'The new payments service uses idempotencyKey; make sure the gateway sends it.',
  },
  model: 'gemini-3.8-flash',
};

export function sampleRun(): RunResult {
  const scenario: Scenario = {
    routing: { users: 'legacy', inventory: 'legacy', payments: 'new' },
    faults: { users: 'none', inventory: 'none', payments: 'timeout' },
  };
  const expected = predict(scenario, DEFAULT_REQUEST);
  return {
    scenario,
    request: DEFAULT_REQUEST,
    status: 504,
    headers: {},
    body: { error: { code: 'PAYMENT_STATUS_UNKNOWN', message: 'unknown', retryable: false, reconcile: true, requestId: 'req_1' } },
    trace: { requestId: 'req_1', totalMs: 1700, spans: [], decisions: [] },
    expected,
    comparison: { match: true, mismatches: [] },
    roundTripMs: 1710,
    ranAt: '2026-12-24T00:00:00Z',
  };
}

export function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}
