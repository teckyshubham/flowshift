/**
 * Minimal Gemini client: one structured-JSON call, validated with zod, with a
 * single self-repair attempt. Plain `fetch`, no SDK.
 *
 * Uses the Interactions API, verified live on 2026-12-24:
 * - `POST /v1beta/interactions` on https://generativelanguage.googleapis.com,
 *   header `x-goog-api-key`. New-style AI Studio keys (prefix "AQ.") get 404 on
 *   the older `models/{m}:generateContent`, but work here.
 * - Body: `model`, `input` (string or user_input / model_output steps),
 *   `system_instruction`, `generation_config` (`thinking_level`,
 *   `max_output_tokens`), `response_format: { type: "text", mime_type:
 *   "application/json", schema }`, `store: false` (stateless).
 * - Answer text: `steps[type == "model_output"].content[].text`; `status` must
 *   be "completed".
 * Sources: aistudio.google.com/docs/interactions,
 * aistudio.google.com/api-reference/interactions-api,
 * aistudio.google.com/docs/structured-output, aistudio.google.com/docs/rate-limits.
 *
 * Free-tier models are often "experiencing high demand" (503) or quota-limited
 * (429), so the client moves on to the next model on 404/429/5xx or when one
 * attempt is too slow, inside one overall time budget.
 *
 * Security: the API key is only ever placed in the request header. Every error
 * message that could contain upstream text is passed through `redact()`.
 */
import type { z } from 'zod';
import type { AiErrorCode } from '../../shared/ai.js';

export const GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';
/** Free tier, fast (≈3–5 s) and good at structured output in live tests. */
export const DEFAULT_MODEL = 'gemini-3.5-flash-lite';
/** Tried in order when a model is missing, busy, rate-limited or too slow. */
export const FALLBACK_MODELS = ['gemini-3.1-flash-lite', 'gemini-4-helium', 'gemini-3.8-flash', 'gemini-3.6-flash'] as const;
export const DEFAULT_TIMEOUT_MS = 25_000;
/** One model gets at most this long before the next one is tried. */
export const ATTEMPT_TIMEOUT_MS = 12_000;
export const MAX_OUTPUT_TOKENS = 8192;
export const THINKING_LEVEL = 'low';

export class AiError extends Error {
  readonly code: AiErrorCode;
  readonly retryAfterSeconds: number | undefined;
  constructor(code: AiErrorCode, message: string, retryAfterSeconds?: number) {
    super(message);
    this.name = 'AiError';
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export interface GenerateJsonOptions<T> {
  system: string;
  prompt: string;
  schema: z.ZodType<T>;
  jsonSchema: Record<string, unknown>;
  apiKey: string;
  /** Preferred model; the fallbacks are tried after it on 404. */
  model?: string | undefined;
  fetchImpl?: typeof fetch;
  /** Overall budget for every HTTP call this function makes. */
  timeoutMs?: number;
}

export interface GenerateJsonResult<T> {
  data: T;
  /** The model that produced `data`. */
  model: string;
}

type Step = { type: 'user_input' | 'model_output'; content: Array<{ type: 'text'; text: string }> };
const step = (type: Step['type'], text: string): Step => ({ type, content: [{ type: 'text', text }] });

/** Why a model was skipped in favour of the next one. */
type Skip = { skip: 'not_found' | 'rate_limited' | 'busy' | 'slow'; retryAfter?: number | undefined; detail: string };
const isSkip = (v: string | Skip): v is Skip => typeof v !== 'string';

/** Preferred model first, then the fallbacks, without duplicates. */
export function modelChain(preferred?: string): string[] {
  const first = preferred?.trim() || DEFAULT_MODEL;
  return [...new Set([first, DEFAULT_MODEL, ...FALLBACK_MODELS])];
}

export async function generateJson<T>(opts: GenerateJsonOptions<T>): Promise<GenerateJsonResult<T>> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const redact = (s: string) => (opts.apiKey ? s.split(opts.apiKey).join('[redacted]') : s);
  const budgetMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const deadline = Date.now() + budgetMs;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), budgetMs);

  try {
    const input: Step[] = [step('user_input', opts.prompt)];
    const skipped: Skip[] = [];

    for (const model of modelChain(opts.model)) {
      if (Date.now() >= deadline - 500) break;
      const first = await call(model, input);
      if (isSkip(first)) {
        skipped.push(first);
        continue;
      }
      const parsed = parseAndValidate(first, opts.schema);
      if (parsed.ok) return { data: parsed.data, model };

      // One repair round: show the model its own answer and what was wrong.
      const repairInput: Step[] = [
        ...input,
        step('model_output', first.slice(0, 30_000)),
        step(
          'user_input',
          'Your previous answer was rejected by the validator:\n' +
            parsed.errors.map((e) => `- ${e}`).join('\n') +
            '\nReturn the complete corrected JSON object only, matching the schema exactly. No prose, no markdown fences.',
        ),
      ];
      const second = await call(model, repairInput);
      if (isSkip(second)) throw new AiError('AI_UPSTREAM_ERROR', redact(`Gemini model "${model}" stopped answering during the repair attempt.`));
      const repaired = parseAndValidate(second, opts.schema);
      if (repaired.ok) return { data: repaired.data, model };
      throw new AiError(
        'AI_BAD_OUTPUT',
        redact(`The AI answer did not match the expected format, even after one repair attempt (${repaired.errors.slice(0, 3).join('; ')}).`),
      );
    }

    // Every model was skipped (or the budget ran out): report the most useful reason.
    const limited = skipped.find((s) => s.skip === 'rate_limited');
    if (limited) {
      throw new AiError('AI_RATE_LIMITED', 'The free Gemini quota is used up for now. Please wait a moment and try again.', limited.retryAfter);
    }
    if (skipped.length > 0 && skipped.every((s) => s.skip === 'not_found')) {
      throw new AiError(
        'AI_UPSTREAM_ERROR',
        `None of the Gemini models is available to this API key. Set GEMINI_MODEL to a model listed at aistudio.google.com.`,
      );
    }
    if (skipped.some((s) => s.skip === 'busy')) {
      throw new AiError('AI_UPSTREAM_ERROR', 'Gemini is experiencing high demand right now. Please try again in a minute.');
    }
    throw new AiError('AI_TIMEOUT', `Gemini did not answer within ${Math.round(budgetMs / 1000)}s.`);
  } catch (err) {
    if (err instanceof AiError) throw err;
    if (controller.signal.aborted) {
      throw new AiError('AI_TIMEOUT', `Gemini did not answer within ${Math.round(budgetMs / 1000)}s.`);
    }
    const detail = err instanceof Error ? err.message : String(err);
    throw new AiError('AI_UPSTREAM_ERROR', redact(`Could not reach Gemini: ${detail}`));
  } finally {
    clearTimeout(timer);
  }

  /** One HTTP round trip: the answer text, or why this model should be skipped. */
  async function call(model: string, input: Step[]): Promise<string | Skip> {
    const attempt = new AbortController();
    const onAbort = () => attempt.abort();
    controller.signal.addEventListener('abort', onAbort, { once: true });
    const attemptTimer = setTimeout(() => attempt.abort(), Math.min(ATTEMPT_TIMEOUT_MS, Math.max(0, deadline - Date.now())));
    let res: Response;
    let raw: string;
    try {
      res = await fetchImpl(`${GEMINI_BASE_URL}/interactions`, {
        method: 'POST',
        signal: attempt.signal,
        headers: { 'content-type': 'application/json', 'x-goog-api-key': opts.apiKey },
        body: JSON.stringify({
          model,
          store: false,
          system_instruction: opts.system,
          input,
          generation_config: { thinking_level: THINKING_LEVEL, max_output_tokens: MAX_OUTPUT_TOKENS },
          response_format: { type: 'text', mime_type: 'application/json', schema: opts.jsonSchema },
        }),
      });
      raw = await res.text();
    } catch (err) {
      if (attempt.signal.aborted && !controller.signal.aborted) return { skip: 'slow', detail: `${model} was too slow` };
      throw err;
    } finally {
      clearTimeout(attemptTimer);
      controller.signal.removeEventListener('abort', onAbort);
    }

    let payload: unknown;
    try {
      payload = raw ? JSON.parse(raw) : undefined;
    } catch {
      payload = undefined;
    }

    if (res.status === 404) return { skip: 'not_found', detail: errorMessage(payload) };
    if (res.status === 429) {
      return { skip: 'rate_limited', retryAfter: retryAfterSeconds(res.headers.get('retry-after'), payload), detail: errorMessage(payload) };
    }
    if (res.status >= 500) return { skip: 'busy', detail: errorMessage(payload) };
    if (!res.ok) {
      const upstream = errorMessage(payload);
      const hint =
        res.status === 400 && /api key/i.test(upstream)
          ? 'Gemini rejected the API key. Check GEMINI_API_KEY.'
          : res.status === 401 || res.status === 403
            ? 'Gemini refused the request (check GEMINI_API_KEY and that the Gemini API is enabled for it).'
            : `Gemini answered HTTP ${res.status}.`;
      throw new AiError('AI_UPSTREAM_ERROR', redact(upstream ? `${hint} ${upstream}` : hint));
    }
    return extractText(payload);
  }
}

/** Text of the model_output steps (thought steps skipped). */
function extractText(payload: unknown): string {
  const p = payload as
    | { status?: string; steps?: Array<{ type?: string; content?: Array<{ type?: string; text?: unknown }> }> }
    | undefined;
  const text = (p?.steps ?? [])
    .filter((s) => s.type === 'model_output')
    .flatMap((s) => s.content ?? [])
    .filter((c) => typeof c.text === 'string')
    .map((c) => c.text as string)
    .join('');
  if (!text.trim()) {
    throw new AiError('AI_BAD_OUTPUT', `Gemini returned an empty answer (status: ${p?.status ?? 'unknown'}).`);
  }
  if (p?.status !== undefined && p.status !== 'completed') {
    throw new AiError('AI_BAD_OUTPUT', `Gemini did not finish its answer (status: ${p.status}).`);
  }
  return text;
}

type Parsed<T> = { ok: true; data: T } | { ok: false; errors: string[] };

/** Parse model text as JSON (tolerating ```json fences), drop nulls, validate. */
export function parseAndValidate<T>(text: string, schema: z.ZodType<T>): Parsed<T> {
  let value: unknown;
  try {
    value = JSON.parse(stripFences(text));
  } catch (err) {
    return { ok: false, errors: [`not valid JSON: ${err instanceof Error ? err.message : String(err)}`] };
  }
  const result = schema.safeParse(dropNulls(value));
  if (result.success) return { ok: true, data: result.data };
  return {
    ok: false,
    errors: result.error.issues.slice(0, 20).map((i) => `${i.path.length ? i.path.join('.') : '(root)'}: ${i.message}`),
  };
}

function stripFences(text: string): string {
  const t = text.trim();
  const m = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(t);
  return m?.[1] ?? t;
}

/** Models sometimes send `null` for optional fields; treat that as absent. */
export function dropNulls(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(dropNulls);
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) if (v !== null) out[k] = dropNulls(v);
    return out;
  }
  return value;
}

function errorMessage(payload: unknown): string {
  const msg = (payload as { error?: { message?: unknown } } | undefined)?.error?.message;
  return typeof msg === 'string' ? msg.slice(0, 300) : '';
}

/** Seconds to wait, from a Retry-After header or a google.rpc.RetryInfo detail. */
export function retryAfterSeconds(header: string | null, payload: unknown): number | undefined {
  if (header !== null && /^\d+$/.test(header.trim())) return Number(header.trim());
  const details = (payload as { error?: { details?: unknown } } | undefined)?.error?.details;
  if (!Array.isArray(details)) return undefined;
  for (const d of details) {
    const delay = (d as { retryDelay?: unknown } | null)?.retryDelay;
    if (typeof delay === 'string') {
      const m = /^(\d+(?:\.\d+)?)s$/.exec(delay.trim());
      if (m?.[1] !== undefined) return Math.ceil(Number(m[1]));
    }
  }
  return undefined;
}
