import { describe, expect, it } from 'vitest';
import {
  AI_ERROR_CODES,
  AI_ERROR_STATUS,
  AiErrorBodySchema,
  AiRequestSchema,
  DETECT_INPUT_MAX,
  DetectResultSchema,
  ExplainRunSchema,
} from './ai.js';
import { DEFAULT_REQUEST, healthyScenario } from './contract.js';
import { predict } from './expected.js';

const detect = {
  apiName: 'Checkout',
  entrypoint: { method: 'post', path: '/checkout' },
  steps: [{ id: 's1', name: 'Charge', kind: 'http', target: 'pay', critical: true, idempotent: false, timeoutMs: 1000, retries: 0 }],
  failures: [
    { stepId: 's1', failure: 'timeout', expectedStatus: 504, expectedCode: 'PAY_UNKNOWN', gatewayAction: 'flag', clientAction: 'reconcile' },
  ],
  summary: 'x',
  risks: [],
};

describe('shared/ai schemas', () => {
  it('detect result: normalises method case, rejects bad enums and ranges', () => {
    const ok = DetectResultSchema.parse(detect);
    expect(ok.entrypoint.method).toBe('POST');
    expect(DetectResultSchema.safeParse({ ...detect, entrypoint: { method: 'FETCH', path: '/x' } }).success).toBe(false);
    expect(DetectResultSchema.safeParse({ ...detect, steps: [] }).success).toBe(false);
    const badStep = { ...detect.steps[0], retries: -1 };
    expect(DetectResultSchema.safeParse({ ...detect, steps: [badStep] }).success).toBe(false);
    const badFailure = { ...detect.failures[0], expectedStatus: 700 };
    expect(DetectResultSchema.safeParse({ ...detect, failures: [badFailure] }).success).toBe(false);
  });

  it('detect request: 1..20000 non-blank chars', () => {
    expect(AiRequestSchema.safeParse({ task: 'detect', input: 'GET /x' }).success).toBe(true);
    expect(AiRequestSchema.safeParse({ task: 'detect', input: '' }).success).toBe(false);
    expect(AiRequestSchema.safeParse({ task: 'detect', input: ' \n ' }).success).toBe(false);
    expect(AiRequestSchema.safeParse({ task: 'detect', input: 'x'.repeat(DETECT_INPUT_MAX) }).success).toBe(true);
    expect(AiRequestSchema.safeParse({ task: 'detect', input: 'x'.repeat(DETECT_INPUT_MAX + 1) }).success).toBe(false);
  });

  it('explain run: accepts a real RunResult and strips extra fields', () => {
    const scenario = { ...healthyScenario(), faults: { users: 'none', inventory: 'none', payments: 'timeout' } } as const;
    const run = {
      scenario,
      request: DEFAULT_REQUEST,
      status: 504,
      headers: {},
      body: { error: { code: 'PAYMENT_STATUS_UNKNOWN' } },
      trace: {
        requestId: 'r',
        totalMs: 1600,
        spans: [{ id: 'a', service: 'payments', op: 'charge', version: 'legacy', attempt: 1, method: 'POST', path: '/svc', startMs: 1, durationMs: 1500, outcome: 'timeout' }],
        decisions: [],
      },
      expected: predict(scenario, DEFAULT_REQUEST),
      comparison: { match: true, mismatches: [] },
      roundTripMs: 1,
      ranAt: 'now',
    };
    const parsed = ExplainRunSchema.parse(run);
    expect(parsed).not.toHaveProperty('roundTripMs');
    expect(parsed).not.toHaveProperty('headers');
    expect(parsed.trace.spans[0]?.outcome).toBe('timeout');
    expect(ExplainRunSchema.safeParse({ ...run, body: 'x'.repeat(50_000) }).success).toBe(false);
  });

  it('every error code has an HTTP status and a valid body', () => {
    for (const code of AI_ERROR_CODES) {
      expect(AI_ERROR_STATUS[code]).toBeGreaterThanOrEqual(400);
      expect(AiErrorBodySchema.safeParse({ error: { code, message: 'm' } }).success).toBe(true);
    }
    expect(AiErrorBodySchema.safeParse({ error: { code: 'NOPE', message: 'm' } }).success).toBe(false);
  });
});
