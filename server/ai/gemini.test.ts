import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  ATTEMPT_TIMEOUT_MS,
  AiError,
  DEFAULT_MODEL,
  FALLBACK_MODELS,
  GEMINI_BASE_URL,
  dropNulls,
  generateJson,
  modelChain,
  parseAndValidate,
  retryAfterSeconds,
} from './gemini.js';

const KEY = 'AIzaSy-TEST-SECRET-KEY-123';
const schema = z.object({ answer: z.string(), n: z.number().int(), note: z.string().optional() });
const jsonSchema = { type: 'object', properties: { answer: { type: 'string' } } };

function geminiOk(text: string): Response {
  return new Response(
    JSON.stringify({
      object: 'interaction',
      status: 'completed',
      steps: [{ type: 'thought', signature: 'x' }, { type: 'model_output', content: [{ type: 'text', text }] }],
    }),
    {
      status: 200,
      headers: { 'content-type': 'application/json' },
    },
  );
}
function geminiError(status: number, message: string, details?: unknown[], headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify({ error: { code: status, message, status: 'X', ...(details ? { details } : {}) } }), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

type FetchArgs = [string, RequestInit];
function mockFetch(...responses: Array<Response | Error>) {
  const fn = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
  for (const r of responses) {
    if (r instanceof Error) fn.mockRejectedValueOnce(r);
    else fn.mockResolvedValueOnce(r);
  }
  return fn;
}
const base = (fetchImpl: ReturnType<typeof mockFetch>, extra: Partial<Parameters<typeof generateJson>[0]> = {}) =>
  generateJson({
    system: 'SYS',
    prompt: 'PROMPT',
    schema,
    jsonSchema,
    apiKey: KEY,
    fetchImpl: fetchImpl as unknown as typeof fetch,
    ...extra,
  });
interface SentBody {
  model: string;
  store: boolean;
  system_instruction: unknown;
  input: Array<{ type: string; content: Array<{ type: string; text: string }> }>;
  generation_config: { thinking_level: string; max_output_tokens: number };
  response_format: { type: string; mime_type: string; schema: unknown };
}
const textOf = (b: SentBody, i: number) => b.input[i]?.content[0]?.text;
const modelsCalled = (f: ReturnType<typeof mockFetch>) => f.mock.calls.map((c) => bodyOf(c as FetchArgs).model);
const all = (make: () => Response) => modelChain().map(make);
const bodyOf = (call: FetchArgs | undefined) => JSON.parse(String(call?.[1].body)) as SentBody;

async function catchAi(p: Promise<unknown>): Promise<AiError> {
  try {
    await p;
  } catch (err) {
    expect(err).toBeInstanceOf(AiError);
    return err as AiError;
  }
  throw new Error('expected rejection');
}

describe('generateJson request shape', () => {
  it('POSTs to the Interactions API with the key header and JSON mode', async () => {
    const f = mockFetch(geminiOk('{"answer":"hi","n":1}'));
    const out = await base(f);
    expect(out).toEqual({ data: { answer: 'hi', n: 1 }, model: DEFAULT_MODEL });

    const [url, init] = f.mock.calls[0] as FetchArgs;
    expect(url).toBe(`${GEMINI_BASE_URL}/interactions`);
    expect(url).not.toContain(KEY);
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>)['x-goog-api-key']).toBe(KEY);
    expect(init.signal).toBeInstanceOf(AbortSignal);
    const body = bodyOf([url, init]);
    expect(body.model).toBe(DEFAULT_MODEL);
    expect(body.store).toBe(false);
    expect(body.system_instruction).toBe('SYS');
    expect(body.input).toEqual([{ type: 'user_input', content: [{ type: 'text', text: 'PROMPT' }] }]);
    expect(body.response_format).toEqual({ type: 'text', mime_type: 'application/json', schema: jsonSchema });
    expect(body.generation_config.thinking_level).toBe('low');
  });

  it('uses the requested model first', async () => {
    const f = mockFetch(geminiOk('{"answer":"a","n":2}'));
    const out = await base(f, { model: 'gemini-custom' });
    expect(out.model).toBe('gemini-custom');
    expect(modelsCalled(f)).toEqual(['gemini-custom']);
  });

  it('accepts fenced JSON, drops nulls and skips thought steps', async () => {
    const res = new Response(
      JSON.stringify({
        status: 'completed',
        steps: [
          { type: 'thought', content: [{ type: 'text', text: 'thinking…' }] },
          { type: 'model_output', content: [{ type: 'text', text: '```json\n{"answer":"x","n":3,"note":null}\n```' }] },
        ],
      }),
      { status: 200 },
    );
    const out = await base(mockFetch(res));
    expect(out.data).toEqual({ answer: 'x', n: 3 });
  });
});

describe('repair', () => {
  it('invalid JSON → one repair call with the errors → success', async () => {
    const f = mockFetch(geminiOk('{"answer": "x", "n": '), geminiOk('{"answer":"fixed","n":4}'));
    const out = await base(f);
    expect(out.data).toEqual({ answer: 'fixed', n: 4 });
    expect(f).toHaveBeenCalledTimes(2);
    const repair = bodyOf(f.mock.calls[1] as FetchArgs);
    expect(repair.input.map((s) => s.type)).toEqual(['user_input', 'model_output', 'user_input']);
    expect(textOf(repair, 1)).toBe('{"answer": "x", "n": ');
    expect(textOf(repair, 2)).toMatch(/rejected by the validator/);
    expect(textOf(repair, 2)).toMatch(/not valid JSON/);
  });

  it('schema violation → repair message names the bad field', async () => {
    const f = mockFetch(geminiOk('{"answer":"x","n":"three"}'), geminiOk('{"answer":"x","n":3}'));
    await base(f);
    const repair = bodyOf(f.mock.calls[1] as FetchArgs);
    expect(textOf(repair, 2)).toMatch(/- n: /);
  });

  it('repair also invalid → AI_BAD_OUTPUT, no third call', async () => {
    const f = mockFetch(geminiOk('nope'), geminiOk('{"answer":1}'));
    const err = await catchAi(base(f));
    expect(err.code).toBe('AI_BAD_OUTPUT');
    expect(f).toHaveBeenCalledTimes(2);
  });

  it('no output / unfinished interaction → AI_BAD_OUTPUT', async () => {
    const empty = new Response(JSON.stringify({ status: 'failed', steps: [] }), { status: 200 });
    const err = await catchAi(base(mockFetch(empty)));
    expect(err.code).toBe('AI_BAD_OUTPUT');
    expect(err.message).toContain('failed');
    const cut = new Response(
      JSON.stringify({ status: 'incomplete', steps: [{ type: 'model_output', content: [{ type: 'text', text: '{"answer":"x","n":1}' }] }] }),
      { status: 200 },
    );
    expect((await catchAi(base(mockFetch(cut)))).message).toContain('incomplete');
  });
});

describe('upstream errors', () => {
  it('429 on one model → the next model answers', async () => {
    const f = mockFetch(geminiError(429, 'quota'), geminiOk('{"answer":"ok","n":1}'));
    const out = await base(f);
    expect(out.model).toBe(modelChain()[1]);
  });

  it('429 on every model → AI_RATE_LIMITED with retryAfterSeconds from RetryInfo', async () => {
    const f = mockFetch(
      ...all(() => geminiError(429, 'Resource exhausted', [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '17.2s' }])),
    );
    const err = await catchAi(base(f));
    expect(err.code).toBe('AI_RATE_LIMITED');
    expect(err.retryAfterSeconds).toBe(18);
    expect(f).toHaveBeenCalledTimes(modelChain().length);
  });

  it('429 with Retry-After header', async () => {
    const err = await catchAi(base(mockFetch(...all(() => geminiError(429, 'slow down', undefined, { 'retry-after': '7' })))));
    expect(err.retryAfterSeconds).toBe(7);
  });

  it('503 "high demand" → falls back; all busy → AI_UPSTREAM_ERROR saying so', async () => {
    const f = mockFetch(geminiError(503, 'high demand'), geminiError(500, 'oops'), geminiOk('{"answer":"ok","n":1}'));
    expect((await base(f)).model).toBe(modelChain()[2]);
    const err = await catchAi(base(mockFetch(...all(() => geminiError(503, 'high demand')))));
    expect(err.code).toBe('AI_UPSTREAM_ERROR');
    expect(err.message).toMatch(/high demand/);
  });

  it('a slow model is abandoned for the next one within the overall budget', async () => {
    vi.useFakeTimers();
    try {
      const f = vi.fn((_url: string, init: RequestInit) =>
        f.mock.calls.length === 1
          ? new Promise<Response>((_, reject) => init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))))
          : Promise.resolve(geminiOk('{"answer":"ok","n":1}')),
      );
      const p = generateJson({ system: 's', prompt: 'p', schema, jsonSchema, apiKey: KEY, fetchImpl: f as unknown as typeof fetch });
      await vi.advanceTimersByTimeAsync(ATTEMPT_TIMEOUT_MS + 10);
      const out = await p;
      expect(out.model).toBe(modelChain()[1]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('400 bad key → AI_UPSTREAM_ERROR with a hint', async () => {
    const err = await catchAi(base(mockFetch(geminiError(400, 'API key not valid. Please pass a valid API key.'))));
    expect(err.code).toBe('AI_UPSTREAM_ERROR');
    expect(err.message).toMatch(/GEMINI_API_KEY/);
  });

  it('network failure → AI_UPSTREAM_ERROR', async () => {
    const err = await catchAi(base(mockFetch(new TypeError('fetch failed'))));
    expect(err.code).toBe('AI_UPSTREAM_ERROR');
  });

  it('timeout aborts the call → AI_TIMEOUT', async () => {
    const hanging = vi.fn((_url: string, init: RequestInit) =>
      new Promise<Response>((_, reject) => {
        init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      }),
    );
    const err = await catchAi(
      generateJson({ system: 's', prompt: 'p', schema, jsonSchema, apiKey: KEY, fetchImpl: hanging as unknown as typeof fetch, timeoutMs: 30 }),
    );
    expect(err.code).toBe('AI_TIMEOUT');
  });

  it('404 model → falls back through the list', async () => {
    const f = mockFetch(geminiError(404, 'model not found'), geminiError(404, 'model not found'), geminiOk('{"answer":"ok","n":1}'));
    const out = await base(f);
    const chain = modelChain();
    expect(out.model).toBe(chain[2]);
    expect(modelsCalled(f)).toEqual(chain.slice(0, 3));
  });

  it('every model 404 → AI_UPSTREAM_ERROR mentioning GEMINI_MODEL', async () => {
    const chain = modelChain('gemini-gone');
    const f = mockFetch(...chain.map(() => geminiError(404, 'not found')));
    const err = await catchAi(base(f, { model: 'gemini-gone' }));
    expect(err.code).toBe('AI_UPSTREAM_ERROR');
    expect(err.message).toMatch(/GEMINI_MODEL/);
    expect(f).toHaveBeenCalledTimes(chain.length);
  });

  it('never leaks the key, even if upstream echoes it', async () => {
    const cases = [
      geminiError(400, `API key ${KEY} not valid`),
      geminiError(403, `denied for ${KEY}`),
      new TypeError(`connect failed ${KEY}`),
    ];
    for (const c of cases) {
      const err = await catchAi(base(mockFetch(c)));
      expect(err.message).not.toContain(KEY);
      expect(JSON.stringify(err)).not.toContain(KEY);
    }
  });
});

describe('helpers', () => {
  it('modelChain de-duplicates and keeps order', () => {
    expect(modelChain()).toEqual([DEFAULT_MODEL, ...FALLBACK_MODELS]);
    expect(modelChain('  ')).toEqual([DEFAULT_MODEL, ...FALLBACK_MODELS]);
    expect(modelChain(FALLBACK_MODELS[1])).toEqual([FALLBACK_MODELS[1], DEFAULT_MODEL, ...FALLBACK_MODELS.filter((m) => m !== FALLBACK_MODELS[1])]);
  });
  it('retryAfterSeconds', () => {
    expect(retryAfterSeconds('12', undefined)).toBe(12);
    expect(retryAfterSeconds(null, { error: { details: [{ retryDelay: '3s' }] } })).toBe(3);
    expect(retryAfterSeconds('Wed, 21 Oct 2026 07:28:00 GMT', {})).toBeUndefined();
    expect(retryAfterSeconds(null, { error: { details: 'x' } })).toBeUndefined();
  });
  it('dropNulls', () => {
    expect(dropNulls({ a: null, b: [{ c: null, d: 1 }], e: 'x' })).toEqual({ b: [{ d: 1 }], e: 'x' });
  });
  it('parseAndValidate reports paths', () => {
    const r = parseAndValidate('{"answer":2,"n":1}', schema);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors[0]).toMatch(/^answer:/);
  });
});
