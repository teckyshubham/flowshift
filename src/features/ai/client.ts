/** Browser helper for POST /api/ai. Never throws for HTTP/network problems; only rethrows aborts. */
import type { z } from 'zod';
import {
  AiErrorBodySchema,
  type AiErrorInfo,
  type DetectResponse,
  type ExplainResponse,
  type ExplainRunSchema,
} from '../../../shared/ai.js';
import type { RunResult } from '../../../shared/run.js';

export const AI_ENDPOINT = '/api/ai';

export type AiCallResult<T> = { ok: true; data: T } | { ok: false; error: AiErrorInfo };

type ExplainRunInput = z.input<typeof ExplainRunSchema>;

/** Only the fields the explain task accepts (keeps the payload small). */
export function toExplainRun(run: RunResult): ExplainRunInput {
  return {
    scenario: run.scenario,
    request: run.request,
    status: run.status,
    body: run.body,
    trace: run.trace,
    expected: run.expected,
    comparison: run.comparison,
  };
}

export async function postAi<T>(
  body: { task: 'detect'; input: string } | { task: 'explain'; run: ExplainRunInput },
  signal?: AbortSignal,
  fetchImpl: typeof fetch = fetch,
): Promise<AiCallResult<T>> {
  let res: Response;
  try {
    res = await fetchImpl(AI_ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      ...(signal ? { signal } : {}),
    });
  } catch (err) {
    if (signal?.aborted) throw err;
    return { ok: false, error: { code: 'AI_UPSTREAM_ERROR', message: 'Could not reach the AI service. Check your connection and try again.' } };
  }

  let payload: unknown;
  try {
    payload = await res.json();
  } catch (err) {
    if (signal?.aborted) throw err;
    payload = undefined;
  }

  if (res.ok && payload !== null && typeof payload === 'object' && 'result' in payload) {
    return { ok: true, data: payload as T };
  }
  const parsed = AiErrorBodySchema.safeParse(payload);
  if (parsed.success) return { ok: false, error: parsed.data.error };
  return {
    ok: false,
    error: {
      code: 'AI_UPSTREAM_ERROR',
      message:
        res.status === 404
          ? 'The AI endpoint (/api/ai) was not found on this server.'
          : `The AI service answered unexpectedly (HTTP ${res.status}).`,
    },
  };
}

export const detectFlow = (input: string, signal?: AbortSignal, fetchImpl?: typeof fetch) =>
  postAi<DetectResponse>({ task: 'detect', input }, signal, fetchImpl);

export const explainRun = (run: RunResult, signal?: AbortSignal, fetchImpl?: typeof fetch) =>
  postAi<ExplainResponse>({ task: 'explain', run: toExplainRun(run) }, signal, fetchImpl);
