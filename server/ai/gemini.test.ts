import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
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
  return new Response(JSON.stringify({ candidates: [{ content: { role: 'model', parts: [{ text }] }, finishReason: 'STOP' }] }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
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
  systemInstruction: unknown;
  contents: Array<{ role: string; parts: Array<{ text: string }> }>;
  generationConfig: { responseMimeType: string; responseJsonSchema: unknown; temperature: number };
}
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
  it('POSTs to generateContent with the key header and JSON mode', async () => {
    const f = mockFetch(geminiOk('{"answer":"hi","n":1}'));
    const out = await base(f);
    expect(out).toEqual({ data: { answer: 'hi', n: 1 }, model: DEFAULT_MODEL });

    const [url, init] = f.mock.calls[0] as FetchArgs;
    expect(url).toBe(`${GEMINI_BASE_URL}/models/${DEFAULT_MODEL}:generateContent`);
    expect(url).not.toContain(KEY);
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>)['x-goog-api-key']).toBe(KEY);
    expect(init.signal).toBeInstanceOf(AbortSignal);
    const body = bodyOf([url, init]);
    expect(body.systemInstruction).toEqual({ parts: [{ text: 'SYS' }] });
    expect(body.contents).toEqual([{ role: 'user', parts: [{ text: 'PROMPT' }] }]);
    expect(body.generationConfig.responseMimeType).toBe('application/json');
    expect(body.generationConfig.responseJsonSchema).toEqual(jsonSchema);
    expect(body.generationConfig.temperature).toBeLessThanOrEqual(0.3);
  });

  it('uses the requested model first', async () => {
    const f = mockFetch(geminiOk('{"answer":"a","n":2}'));
    const out = await base(f, { model: 'gemini-custom' });
    expect(out.model).toBe('gemini-custom');
    expect((f.mock.calls[0] as FetchArgs)[0]).toContain('/models/gemini-custom:generateContent');
  });

  it('accepts fenced JSON, drops nulls and skips thought parts', async () => {
    const res = new Response(
      JSON.stringify({
        candidates: [
          { content: { parts: [{ text: 'thinking…', thought: true }, { text: '```json\n{"answer":"x","n":3,"note":null}\n```' }] } },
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
    expect(repair.contents).toHaveLength(3);
    expect(repair.contents[1]).toEqual({ role: 'model', parts: [{ text: '{"answer": "x", "n": ' }] });
    expect(repair.contents[2]?.parts[0]?.text).toMatch(/rejected by the validator/);
    expect(repair.contents[2]?.parts[0]?.text).toMatch(/not valid JSON/);
  });

  it('schema violation → repair message names the bad field', async () => {
    const f = mockFetch(geminiOk('{"answer":"x","n":"three"}'), geminiOk('{"answer":"x","n":3}'));
    await base(f);
    const repair = bodyOf(f.mock.calls[1] as FetchArgs);
    expect(repair.contents[2]?.parts[0]?.text).toMatch(/- n: /);
  });

  it('repair also invalid → AI_BAD_OUTPUT, no third call', async () => {
    const f = mockFetch(geminiOk('nope'), geminiOk('{"answer":1}'));
    const err = await catchAi(base(f));
    expect(err.code).toBe('AI_BAD_OUTPUT');
    expect(f).toHaveBeenCalledTimes(2);
  });

  it('empty candidate list / safety block → AI_BAD_OUTPUT', async () => {
    const blocked = new Response(JSON.stringify({ promptFeedback: { blockReason: 'SAFETY' } }), { status: 200 });
    const err = await catchAi(base(mockFetch(blocked)));
    expect(err.code).toBe('AI_BAD_OUTPUT');
    expect(err.message).toContain('SAFETY');
    const empty = new Response(JSON.stringify({ candidates: [{ content: { parts: [] }, finishReason: 'MAX_TOKENS' }] }), { status: 200 });
    expect((await catchAi(base(mockFetch(empty)))).message).toContain('MAX_TOKENS');
  });
});

describe('upstream errors', () => {
  it('429 with RetryInfo → AI_RATE_LIMITED with retryAfterSeconds', async () => {
    const f = mockFetch(
      geminiError(429, 'Resource exhausted', [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '17.2s' }]),
    );
    const err = await catchAi(base(f));
    expect(err.code).toBe('AI_RATE_LIMITED');
    expect(err.retryAfterSeconds).toBe(18);
    expect(f).toHaveBeenCalledTimes(1);
  });

  it('429 with Retry-After header', async () => {
    const err = await catchAi(base(mockFetch(geminiError(429, 'slow down', undefined, { 'retry-after': '7' }))));
    expect(err.retryAfterSeconds).toBe(7);
  });

  it('500 → AI_UPSTREAM_ERROR', async () => {
    const err = await catchAi(base(mockFetch(geminiError(500, 'Internal error'))));
    expect(err.code).toBe('AI_UPSTREAM_ERROR');
    expect(err.message).toContain('500');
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
    expect(f.mock.calls.map((c) => (c as FetchArgs)[0].split('/models/')[1])).toEqual(chain.slice(0, 3).map((m) => `${m}:generateContent`));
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
    expect(modelChain(FALLBACK_MODELS[1])).toEqual([FALLBACK_MODELS[1], DEFAULT_MODEL, FALLBACK_MODELS[0], FALLBACK_MODELS[2]]);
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
