/**
 * JSON Schemas sent to Gemini as `generationConfig.responseJsonSchema`.
 *
 * They mirror the zod schemas in shared/ai.ts (the zod side is the one that is
 * enforced; schemas.test.ts keeps the two in step). Hand-written rather than
 * generated so they stay inside the JSON Schema subset Gemini accepts and so
 * every field carries a description the model can use.
 *
 * Deliberately NO numeric ranges or array length limits here: Gemini compiles
 * the schema into a decoding grammar and rejects ("too many states") schemas
 * with long array limits. All limits are enforced by zod after the answer.
 */
import { CLIENT_ACTIONS, FAILURE_KINDS, HTTP_METHODS, STEP_KINDS } from '../../shared/ai.js';

type JsonSchema = Record<string, unknown>;

const str = (description: string): JsonSchema => ({ type: 'string', description });
const bool = (description: string): JsonSchema => ({ type: 'boolean', description });
const int = (description: string, minimum: number, maximum: number): JsonSchema => ({
  type: 'integer',
  description: `${description} (${minimum}–${maximum})`,
});
const strings = (description: string, maxItems: number): JsonSchema => ({
  type: 'array',
  description: `${description} At most ${maxItems}.`,
  items: { type: 'string' },
});

export const DETECT_JSON_SCHEMA: JsonSchema = {
  type: 'object',
  properties: {
    apiName: str('Short human name of the API or flow, e.g. "Checkout API".'),
    entrypoint: {
      type: 'object',
      description: 'The endpoint the client calls.',
      properties: {
        method: { type: 'string', enum: [...HTTP_METHODS] },
        path: str('Path of the entry endpoint, e.g. /api/checkout.'),
      },
      required: ['method', 'path'],
    },
    steps: {
      type: 'array',
      description: 'Every downstream call the entry endpoint makes, in execution order (1 to 25 steps).',
      items: {
        type: 'object',
        properties: {
          id: str('Unique snake_case id, e.g. "charge_payment".'),
          name: str('Short display name, e.g. "Charge card".'),
          kind: { type: 'string', enum: [...STEP_KINDS] },
          method: str('HTTP method or operation, e.g. POST or SELECT. Omit if unknown.'),
          target: str('Service and path/resource called, e.g. "payments-svc POST /charges".'),
          critical: bool('true if the request cannot succeed without this step.'),
          idempotent: bool('true if repeating the call with the same input is safe.'),
          timeoutMs: int('Per-attempt timeout in ms (recommend one if the source has none).', 0, 600000),
          retries: int('Retry attempts after the first one. Must be 0 when not idempotent.', 0, 10),
          fallback: str('What to use when a non-critical step fails. Omit for critical steps.'),
        },
        required: ['id', 'name', 'kind', 'target', 'critical', 'idempotent', 'timeoutMs', 'retries'],
      },
    },
    failures: {
      type: 'array',
      description: 'For every step, one row per relevant failure type (at most 150 rows).',
      items: {
        type: 'object',
        properties: {
          stepId: str('id of the step that fails.'),
          failure: { type: 'string', enum: [...FAILURE_KINDS] },
          expectedStatus: int('HTTP status the client should receive.', 100, 599),
          expectedCode: str('Machine-readable UPPER_SNAKE error code, e.g. PAYMENT_STATUS_UNKNOWN.'),
          gatewayAction: str('What the API/gateway does, e.g. "Abort after 1 attempt, release stock".'),
          clientAction: { type: 'string', enum: [...CLIENT_ACTIONS] },
          compensation: str('Undo of earlier side effects (saga), if any. Omit if none.'),
        },
        required: ['stepId', 'failure', 'expectedStatus', 'expectedCode', 'gatewayAction', 'clientAction'],
      },
    },
    summary: str('2-4 sentence plain-English summary of the flow and its resilience.'),
    risks: strings('Concrete migration / resilience risks found in the input.', 20),
  },
  required: ['apiName', 'entrypoint', 'steps', 'failures', 'summary', 'risks'],
};

export const EXPLAIN_JSON_SCHEMA: JsonSchema = {
  type: 'object',
  properties: {
    headline: str('One sentence, max ~15 words, saying what happened.'),
    rootCause: str('Which upstream did what, in plain English.'),
    whatTheClientSees: str('The status code, error code and what it means for the caller.'),
    whyThisIsCorrect: str('Why the gateway answered this way (or why it was wrong, if actual != expected).'),
    suggestedFixes: strings('Concrete, actionable fixes or checks, most important first.', 8),
    migrationNote: str('What to watch for when moving this upstream from legacy to new.'),
  },
  required: ['headline', 'rootCause', 'whatTheClientSees', 'whyThisIsCorrect', 'suggestedFixes', 'migrationNote'],
};
