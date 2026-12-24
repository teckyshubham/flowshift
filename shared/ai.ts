/**
 * Wire contract of the AI features (POST /api/ai).
 *
 * Two tasks, both powered by the Gemini API and both double-checked:
 * - detect:  pasted API code / OpenAPI / cURL / prose → the request flow and the
 *            expected client response for every upstream failure. The AI output
 *            is then re-checked by deterministic rules (server/ai/validate.ts).
 * - explain: a FlowShift run (scenario, trace, actual vs expected) → a plain
 *            English explanation for a non-expert.
 *
 * Everything here is shared by the serverless function and the browser, so it
 * only depends on zod and the shared contract.
 */
import { z } from 'zod';
import { FAULTS, SERVICES, VERSIONS } from './contract.js';

// ---------------------------------------------------------------- limits

export const DETECT_INPUT_MAX = 20_000;
/** Upper bound for the serialised `run` sent to the explain task. */
export const EXPLAIN_RUN_MAX_CHARS = 40_000;
/** Upper bound for any raw request body to /api/ai. */
export const AI_BODY_MAX_BYTES = 128 * 1024;

// ---------------------------------------------------------------- detect

export const HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'] as const;
export const STEP_KINDS = ['http', 'database', 'queue', 'cache', 'other'] as const;
export const FAILURE_KINDS = ['timeout', 'server_error', 'unavailable', 'malformed', 'business_rejection'] as const;
export const CLIENT_ACTIONS = ['retry', 'retry_after', 'do_not_retry', 'reconcile'] as const;

export type StepKind = (typeof STEP_KINDS)[number];
export type FailureKind = (typeof FAILURE_KINDS)[number];
export type ClientAction = (typeof CLIENT_ACTIONS)[number];

const text = (max: number) => z.string().trim().min(1).max(max);

export const DetectRequestSchema = z.object({
  task: z.literal('detect'),
  input: z.string().max(DETECT_INPUT_MAX).refine((s) => s.trim().length > 0, 'input must not be empty'),
});
export type DetectRequest = z.infer<typeof DetectRequestSchema>;

/** Models sometimes answer "post" or "Get": accept any case, store upper case. */
const methodSchema = z
  .string()
  .transform((s) => s.trim().toUpperCase())
  .pipe(z.enum(HTTP_METHODS));

export const DetectStepSchema = z.object({
  id: text(64),
  name: text(120),
  kind: z.enum(STEP_KINDS),
  method: z.string().trim().max(16).optional(),
  target: text(300),
  critical: z.boolean(),
  idempotent: z.boolean(),
  timeoutMs: z.number().int().min(0).max(600_000),
  retries: z.number().int().min(0).max(10),
  fallback: z.string().trim().max(300).optional(),
});
export type DetectStep = z.infer<typeof DetectStepSchema>;

export const DetectFailureSchema = z.object({
  stepId: text(64),
  failure: z.enum(FAILURE_KINDS),
  expectedStatus: z.number().int().min(100).max(599),
  expectedCode: text(80),
  gatewayAction: text(400),
  clientAction: z.enum(CLIENT_ACTIONS),
  compensation: z.string().trim().max(400).optional(),
});
export type DetectFailure = z.infer<typeof DetectFailureSchema>;

export const DetectResultSchema = z.object({
  apiName: text(120),
  entrypoint: z.object({ method: methodSchema, path: text(300) }),
  steps: z.array(DetectStepSchema).min(1).max(25),
  failures: z.array(DetectFailureSchema).max(150),
  summary: text(1500),
  risks: z.array(text(400)).max(20),
});
export type DetectResult = z.infer<typeof DetectResultSchema>;

/** One deterministic rule outcome on an AI detect result. */
export interface ValidationCheck {
  id: string;
  level: 'error' | 'warning' | 'ok';
  message: string;
  stepId?: string;
}

export interface DetectResponse {
  result: DetectResult;
  checks: ValidationCheck[];
  /** 0–100, see server/ai/validate.ts for the formula. */
  score: number;
  model: string;
}

// ---------------------------------------------------------------- explain

const service = z.enum(SERVICES);
const version = z.enum(VERSIONS);
const fault = z.enum(FAULTS);
const outcome = z.enum(['ok', 'timeout', 'http_500', 'http_503', 'malformed', 'business_error']);
const op = z.enum(['getUser', 'reserve', 'charge', 'release']);

const SpanSchema = z.object({
  service,
  op,
  version,
  attempt: z.number().int().min(1).max(20),
  method: z.string().max(10),
  path: z.string().max(300),
  startMs: z.number().min(0),
  durationMs: z.number().min(0),
  outcome,
  httpStatus: z.number().int().optional(),
});

/**
 * The subset of shared/run.ts `RunResult` the explain task needs. Unknown keys
 * are stripped; the serialised size is capped so a client cannot send a novel.
 */
export const ExplainRunSchema = z
  .object({
    scenario: z.object({
      routing: z.object({ users: version, inventory: version, payments: version }),
      faults: z.object({ users: fault, inventory: fault, payments: fault }),
    }),
    request: z.object({
      userId: z.string().max(100),
      sku: z.string().max(100),
      quantity: z.number().int(),
    }),
    status: z.number().int().min(100).max(599),
    body: z.unknown(),
    trace: z.object({
      requestId: z.string().max(100),
      totalMs: z.number().min(0),
      spans: z.array(SpanSchema).max(40),
      decisions: z.array(z.string().max(500)).max(40),
    }),
    expected: z.object({
      status: z.number().int(),
      code: z.string().max(80).optional(),
      retryable: z.boolean().optional(),
      compensated: z.boolean(),
      reconcile: z.boolean(),
      degraded: z.array(service),
      retryAfter: z.string().max(20).optional(),
      total: z.number().optional(),
      calls: z
        .array(z.object({ service, op, version, attempt: z.number().int(), outcome }))
        .max(40),
      explanation: z.array(z.string().max(500)).max(40),
    }),
    comparison: z.object({ match: z.boolean(), mismatches: z.array(z.string().max(500)).max(40) }),
  })
  .refine((run) => JSON.stringify(run).length <= EXPLAIN_RUN_MAX_CHARS, {
    message: `run is too large (max ${EXPLAIN_RUN_MAX_CHARS} characters)`,
  });
export type ExplainRun = z.infer<typeof ExplainRunSchema>;

export const ExplainRequestSchema = z.object({ task: z.literal('explain'), run: ExplainRunSchema });
export type ExplainRequest = z.infer<typeof ExplainRequestSchema>;

export const ExplainResultSchema = z.object({
  headline: text(200),
  rootCause: text(1200),
  whatTheClientSees: text(1200),
  whyThisIsCorrect: text(1500),
  suggestedFixes: z.array(text(400)).max(8),
  migrationNote: text(1200),
});
export type ExplainResult = z.infer<typeof ExplainResultSchema>;

export interface ExplainResponse {
  result: ExplainResult;
  model: string;
}

export const AiRequestSchema = z.discriminatedUnion('task', [DetectRequestSchema, ExplainRequestSchema]);
export type AiRequest = z.infer<typeof AiRequestSchema>;

// ---------------------------------------------------------------- errors

export const AI_ERROR_CODES = [
  'AI_NOT_CONFIGURED',
  'AI_BAD_INPUT',
  'AI_RATE_LIMITED',
  'AI_UPSTREAM_ERROR',
  'AI_BAD_OUTPUT',
  'AI_TIMEOUT',
] as const;
export type AiErrorCode = (typeof AI_ERROR_CODES)[number];

/** HTTP status /api/ai answers with for each error code. */
export const AI_ERROR_STATUS: Record<AiErrorCode, number> = {
  AI_NOT_CONFIGURED: 503,
  AI_BAD_INPUT: 400,
  AI_RATE_LIMITED: 429,
  AI_UPSTREAM_ERROR: 502,
  AI_BAD_OUTPUT: 502,
  AI_TIMEOUT: 504,
};

export const AiErrorBodySchema = z.object({
  error: z.object({
    code: z.enum(AI_ERROR_CODES),
    message: z.string(),
    retryAfterSeconds: z.number().int().min(0).optional(),
  }),
});
export type AiErrorBody = z.infer<typeof AiErrorBodySchema>;
export type AiErrorInfo = AiErrorBody['error'];
