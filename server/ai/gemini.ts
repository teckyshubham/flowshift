/**
 * Minimal Gemini client: one structured-JSON call, validated with zod, with a
 * single self-repair attempt. Plain `fetch`, no SDK.
 *
 * API facts verified on 2026-12-24 against the official docs (ai.google.dev now
 * 301-redirects to aistudio.google.com/docs):
 * - https://aistudio.google.com/api-reference/generate-content
 *     `POST /v1beta/models/{model}:generateContent` on
 *     https://generativelanguage.googleapis.com; `systemInstruction`;
 *     `generationConfig.responseMimeType: "application/json"` together with
 *     `generationConfig.responseJsonSchema` ("Use responseJsonSchema rather
 *     than [responseSchema]"). `temperature` is silently ignored on Gemini 3.6
 *     Flash and newer, so sending it is harmless for older fallbacks.
 * - https://aistudio.google.com/docs/text-generation and
 *   https://aistudio.google.com/docs/structured-output
 *     auth header `x-goog-api-key: $GEMINI_API_KEY`. (The docs now lead with the
 *     newer Interactions API; generateContent is still the documented, stable
 *     v1beta endpoint and is what we use.)
 * - https://aistudio.google.com/docs/models and https://aistudio.google.com/docs/pricing
 *     free-tier text models: gemini-helium, gemini-4-hydrogen, gemini-3.8-flash,
 *     gemini-3.6-flash, gemini-3.5-flash-lite, gemini-3.1-flash-lite,
 *     gemini-3-flash-preview, gemini-2.5-flash-lite. gemini-2.5-flash is
 *     deprecated (routes to 3.5-flash-lite); gemini-2.0-flash is shut down.
 * - https://aistudio.google.com/docs/rate-limits
 *     quota errors are `429 RESOURCE_EXHAUSTED`; Google returns the retry hint
 *     as a `google.rpc.RetryInfo` detail (`retryDelay: "17s"`), we also honour a
 *     `Retry-After` header if present.
 *
 * Security: the API key is only ever placed in the request header. Every error
 * message that could contain upstream text is passed through `redact()`.
 */
import type { z } from 'zod';
import type { AiErrorCode } from '../../shared/ai.js';

export const GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';
/** Stable, free-tier, Flash-class: fast and good at structured output. */
export const DEFAULT_MODEL = 'gemini-3.8-flash';
/** Tried in order when a model answers 404 (renamed, retired, not enabled). */
export const FALLBACK_MODELS = ['gemini-3.6-flash', 'gemini-3.5-flash-lite', 'gemini-2.5-flash-lite'] as const;
export const DEFAULT_TIMEOUT_MS = 25_000;
export const TEMPERATURE = 0.2;
export const MAX_OUTPUT_TOKENS = 8192;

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

interface Content {
  role: 'user' | 'model';
  parts: Array<{ text: string }>;
}

/** Preferred model first, then the fallbacks, without duplicates. */
export function modelChain(preferred?: string): string[] {
  const first = preferred?.trim() || DEFAULT_MODEL;
  return [...new Set([first, DEFAULT_MODEL, ...FALLBACK_MODELS])];
}

export async function generateJson<T>(opts: GenerateJsonOptions<T>): Promise<GenerateJsonResult<T>> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const redact = (s: string) => (opts.apiKey ? s.split(opts.apiKey).join('[redacted]') : s);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs ?? DEFAULT_TIMEOUT_MS);

  try {
    const contents: Content[] = [{ role: 'user', parts: [{ text: opts.prompt }] }];
    const models = modelChain(opts.model);
    let lastNotFound = '';

    for (const model of models) {
      const first = await call(model, contents);
      if (first === 'not_found') {
        lastNotFound = model;
        continue;
      }
      const parsed = parseAndValidate(first, opts.schema);
      if (parsed.ok) return { data: parsed.data, model };

      // One repair round: show the model its own answer and what was wrong.
      const repairContents: Content[] = [
        ...contents,
        { role: 'model', parts: [{ text: first.slice(0, 30_000) }] },
        {
          role: 'user',
          parts: [
            {
              text:
                'Your previous answer was rejected by the validator:\n' +
                parsed.errors.map((e) => `- ${e}`).join('\n') +
                '\nReturn the complete corrected JSON object only, matching the schema exactly. No prose, no markdown fences.',
            },
          ],
        },
      ];
      const second = await call(model, repairContents);
      if (second === 'not_found') throw new AiError('AI_UPSTREAM_ERROR', `Gemini model "${model}" became unavailable.`);
      const repaired = parseAndValidate(second, opts.schema);
      if (repaired.ok) return { data: repaired.data, model };
      throw new AiError(
        'AI_BAD_OUTPUT',
        redact(`The AI answer did not match the expected format, even after one repair attempt (${repaired.errors.slice(0, 3).join('; ')}).`),
      );
    }
    throw new AiError(
      'AI_UPSTREAM_ERROR',
      `None of the Gemini models is available to this API key (last tried "${lastNotFound}"). Set GEMINI_MODEL to a model listed at aistudio.google.com.`,
    );
  } catch (err) {
    if (err instanceof AiError) throw err;
    if (controller.signal.aborted) {
      throw new AiError('AI_TIMEOUT', `Gemini did not answer within ${Math.round((opts.timeoutMs ?? DEFAULT_TIMEOUT_MS) / 1000)}s.`);
    }
    const detail = err instanceof Error ? err.message : String(err);
    throw new AiError('AI_UPSTREAM_ERROR', redact(`Could not reach Gemini: ${detail}`));
  } finally {
    clearTimeout(timer);
  }

  /** One HTTP round trip. Returns the answer text, or 'not_found' for a 404. */
  async function call(model: string, contents: Content[]): Promise<string | 'not_found'> {
    const url = `${GEMINI_BASE_URL}/models/${encodeURIComponent(model)}:generateContent`;
    const res = await fetchImpl(url, {
      method: 'POST',
      signal: controller.signal,
      headers: { 'content-type': 'application/json', 'x-goog-api-key': opts.apiKey },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: opts.system }] },
        contents,
        generationConfig: {
          temperature: TEMPERATURE,
          maxOutputTokens: MAX_OUTPUT_TOKENS,
          responseMimeType: 'application/json',
          responseJsonSchema: opts.jsonSchema,
        },
      }),
    });

    const raw = await res.text();
    let payload: unknown;
    try {
      payload = raw ? JSON.parse(raw) : undefined;
    } catch {
      payload = undefined;
    }

    if (res.status === 404) return 'not_found';
    if (res.status === 429) {
      throw new AiError(
        'AI_RATE_LIMITED',
        'The free Gemini quota is used up for now. Please wait a moment and try again.',
        retryAfterSeconds(res.headers.get('retry-after'), payload),
      );
    }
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

/** Concatenated text of the first candidate (thought parts skipped). */
function extractText(payload: unknown): string {
  const p = payload as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: unknown; thought?: unknown }> }; finishReason?: string }>;
    promptFeedback?: { blockReason?: string };
  } | undefined;
  const candidate = p?.candidates?.[0];
  if (!candidate) {
    const reason = p?.promptFeedback?.blockReason;
    throw new AiError('AI_BAD_OUTPUT', reason ? `Gemini declined the request (${reason}).` : 'Gemini returned no answer.');
  }
  const text = (candidate.content?.parts ?? [])
    .filter((part) => part.thought !== true && typeof part.text === 'string')
    .map((part) => part.text as string)
    .join('');
  if (!text.trim()) {
    throw new AiError('AI_BAD_OUTPUT', `Gemini returned an empty answer (${candidate.finishReason ?? 'no reason given'}).`);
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
