import { describe, expect, it, vi } from 'vitest';
import { buildFlowGraph, edgeLabel } from './graph.js';
import { postAi, toExplainRun } from './client.js';
import { DETECT_RESPONSE, jsonResponse, sampleRun } from './fixtures.js';

describe('buildFlowGraph', () => {
  const { nodes, edges } = buildFlowGraph(DETECT_RESPONSE.result);

  it('Client → entry → steps in order, laid out left to right', () => {
    expect(nodes.map((n) => n.data.label)).toEqual(['Client', 'POST /api/checkout', 'Get user', 'Reserve stock', 'Charge card']);
    const xs = nodes.map((n) => n.position.x);
    expect([...xs].sort((a, b) => a - b)).toEqual(xs);
    expect(new Set(xs).size).toBe(xs.length);
    expect(edges.map((e) => `${e.source}>${e.target}`)).toEqual(['client>entry', 'entry>step-0', 'step-0>step-1', 'step-1>step-2']);
  });

  it('TB layout (phones) stacks the same graph top to bottom', () => {
    const tb = buildFlowGraph(DETECT_RESPONSE.result, 'TB');
    const ys = tb.nodes.map((n) => n.position.y);
    expect([...ys].sort((a, b) => a - b)).toEqual(ys);
    expect(new Set(ys).size).toBe(ys.length);
    expect(tb.nodes.every((n) => n.data.direction === 'TB')).toBe(true);
    expect(tb.edges).toEqual(edges);
  });

  it('edges carry timeout/retry labels and criticality classes', () => {
    expect(edges[1]?.label).toBe('800 ms · 1 retry');
    expect(edges[2]?.label).toBe('800 ms · 2 retries');
    expect(edges[3]?.label).toBe('3000 ms · no retry');
    expect(edges[1]?.className).toContain('ai-edge--optional');
    expect(edges[3]?.className).toContain('ai-edge--critical');
  });

  it('step nodes know their failure count', () => {
    const step = nodes.find((n) => n.id === 'step-2');
    expect(step?.type).toBe('aiStep');
    expect(step?.type === 'aiStep' && step.data.failureCount).toBe(2);
  });

  it('edgeLabel', () => {
    const [first] = DETECT_RESPONSE.result.steps;
    if (!first) throw new Error('fixture has no steps');
    expect(edgeLabel({ ...first, timeoutMs: 100, retries: 0 })).toBe('100 ms · no retry');
  });
});

describe('client', () => {
  it('toExplainRun keeps only the accepted fields', () => {
    expect(Object.keys(toExplainRun(sampleRun())).sort()).toEqual(['body', 'comparison', 'expected', 'request', 'scenario', 'status', 'trace']);
  });

  it('postAi: success, typed error, odd answer, rethrows aborts', async () => {
    const f = vi.fn<typeof fetch>();
    f.mockResolvedValueOnce(jsonResponse(200, DETECT_RESPONSE));
    expect(await postAi({ task: 'detect', input: 'x' }, undefined, f)).toEqual({ ok: true, data: DETECT_RESPONSE });

    f.mockResolvedValueOnce(jsonResponse(400, { error: { code: 'AI_BAD_INPUT', message: 'bad' } }));
    expect(await postAi({ task: 'detect', input: 'x' }, undefined, f)).toEqual({ ok: false, error: { code: 'AI_BAD_INPUT', message: 'bad' } });

    f.mockResolvedValueOnce(jsonResponse(500, { what: 'ever' }));
    const odd = await postAi({ task: 'detect', input: 'x' }, undefined, f);
    expect(odd.ok === false && odd.error.code).toBe('AI_UPSTREAM_ERROR');

    const controller = new AbortController();
    controller.abort();
    f.mockRejectedValueOnce(new DOMException('aborted', 'AbortError'));
    await expect(postAi({ task: 'detect', input: 'x' }, controller.signal, f)).rejects.toThrow('aborted');
  });
});
