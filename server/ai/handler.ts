/**
 * POST /api/ai — Vercel Web handler for the two Gemini-backed tasks.
 *
 *   { task: 'detect', input }  → { result, checks, score, model }
 *   { task: 'explain', run }   → { result, model }
 *   errors                     → { error: { code, message, retryAfterSeconds? } }
 *
 * Order of checks: method → rate limit → key configured → body. The key check
 * comes before the body so the UI learns "not configured" on its first call.
 */
import {
  AI_BODY_MAX_BYTES,
  AI_ERROR_STATUS,
  AiRequestSchema,
  DetectResultSchema,
  ExplainResultSchema,
  type AiErrorBody,
  type AiErrorCode,
  type DetectResponse,
  type ExplainResponse,
} from '../../shared/ai.js';
import { AiError, generateJson, type GenerateJsonOptions, type GenerateJsonResult } from './gemini.js';
import { DETECT_SYSTEM, EXPLAIN_SYSTEM, buildDetectPrompt, buildExplainPrompt } from './prompts.js';
import { DETECT_JSON_SCHEMA, EXPLAIN_JSON_SCHEMA } from './schemas.js';
import { validateDetect } from './validate.js';

export const RATE_LIMIT = 20;
export const RATE_WINDOW_MS = 60_000;

const HEADERS: Record<string, string> = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
};

function json(status: number, body: unknown, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...HEADERS, ...extra } });
}

export function errorResponse(code: AiErrorCode, message: string, retryAfterSeconds?: number): Response {
  const body: AiErrorBody = {
    error: retryAfterSeconds === undefined ? { code, message } : { code, message, retryAfterSeconds },
  };
  return json(
    AI_ERROR_STATUS[code],
    body,
    retryAfterSeconds === undefined ? {} : { 'retry-after': String(retryAfterSeconds) },
  );
}

/**
 * Sliding-window limiter, in memory. Best effort only: each serverless
 * instance has its own map, which is fine for protecting a free quota.
 */
export function createRateLimiter(limit = RATE_LIMIT, windowMs = RATE_WINDOW_MS) {
  const hits = new Map<string, number[]>();
  return {
    /** Records a hit; returns seconds to wait if over the limit, else 0. */
    hit(key: string, now: number): number {
      const recent = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
      if (recent.length >= limit) {
        hits.set(key, recent);
        const oldest = recent[0] ?? now;
        return Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
      }
      recent.push(now);
      hits.set(key, recent);
      if (hits.size > 5000) {
        for (const [k, v] of hits) if (v.every((t) => now - t >= windowMs)) hits.delete(k);
      }
      return 0;
    },
  };
}

export function clientIp(request: Request): string {
  const forwarded = request.headers.get('x-forwarded-for');
  const first = forwarded?.split(',')[0]?.trim();
  return first || request.headers.get('x-real-ip')?.trim() || 'unknown';
}

type Generate = <T>(opts: GenerateJsonOptions<T>) => Promise<GenerateJsonResult<T>>;

export interface AiHandlerDeps {
  env: Record<string, string | undefined>;
  generate: Generate;
  limiter: ReturnType<typeof createRateLimiter>;
  now: () => number;
}

const defaultLimiter = createRateLimiter();

export function createAiHandler(overrides: Partial<AiHandlerDeps> = {}) {
  const deps: AiHandlerDeps = {
    env: overrides.env ?? process.env,
    generate: overrides.generate ?? generateJson,
    limiter: overrides.limiter ?? defaultLimiter,
    now: overrides.now ?? Date.now,
  };

  return async function handle(request: Request): Promise<Response> {
    if (request.method !== 'POST') {
      return json(405, { error: { code: 'AI_BAD_INPUT', message: 'Use POST.' } }, { allow: 'POST' });
    }

    const wait = deps.limiter.hit(clientIp(request), deps.now());
    if (wait > 0) {
      return errorResponse('AI_RATE_LIMITED', `Too many AI requests. Try again in ${wait}s.`, wait);
    }

    const apiKey = deps.env.GEMINI_API_KEY?.trim();
    if (!apiKey) {
      return errorResponse(
        'AI_NOT_CONFIGURED',
        'AI features are not configured yet. The site owner needs a free Gemini API key from https://aistudio.google.com/apikey, ' +
          'added as the GEMINI_API_KEY environment variable (Vercel → Project → Settings → Environment Variables), then a redeploy.',
      );
    }

    const raw = await request.text();
    if (raw.length > AI_BODY_MAX_BYTES) return errorResponse('AI_BAD_INPUT', 'Request body is too large.');
    let body: unknown;
    try {
      body = JSON.parse(raw);
    } catch {
      return errorResponse('AI_BAD_INPUT', 'Request body must be JSON.');
    }
    const parsed = AiRequestSchema.safeParse(body);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const where = issue && issue.path.length > 0 ? `${issue.path.join('.')}: ` : '';
      return errorResponse('AI_BAD_INPUT', `Invalid request. ${where}${issue?.message ?? ''}`.trim());
    }

    const model = deps.env.GEMINI_MODEL?.trim() || undefined;
    try {
      if (parsed.data.task === 'detect') {
        const { data, model: used } = await deps.generate({
          system: DETECT_SYSTEM,
          prompt: buildDetectPrompt(parsed.data.input),
          schema: DetectResultSchema,
          jsonSchema: DETECT_JSON_SCHEMA,
          apiKey,
          model,
        });
        const { checks, score } = validateDetect(data);
        const out: DetectResponse = { result: data, checks, score, model: used };
        return json(200, out);
      }
      const { data, model: used } = await deps.generate({
        system: EXPLAIN_SYSTEM,
        prompt: buildExplainPrompt(parsed.data.run),
        schema: ExplainResultSchema,
        jsonSchema: EXPLAIN_JSON_SCHEMA,
        apiKey,
        model,
      });
      const out: ExplainResponse = { result: data, model: used };
      return json(200, out);
    } catch (err) {
      if (err instanceof AiError) return errorResponse(err.code, err.message, err.retryAfterSeconds);
      // Never echo unknown errors: they could carry request details.
      return errorResponse('AI_UPSTREAM_ERROR', 'Unexpected error while calling the AI service.');
    }
  };
}

const handler = createAiHandler();

export function POST(request: Request): Promise<Response> {
  return handler(request);
}

export function GET(): Response {
  return json(405, { error: { code: 'AI_BAD_INPUT', message: 'Use POST.' } }, { allow: 'POST' });
}
