import { describe, expect, it } from 'vitest';
import { DEFAULT_REQUEST, healthyScenario, type OrderResponseBody } from '../../shared/contract.js';
import { allFaultCombinations } from '../../shared/expected.js';
import { fakeResponse } from '../testing/fixtures.js';
import { tokenizeJson } from './json.js';
import { diffBodies, flatten, normaliseBody } from './parity.js';

describe('parity', () => {
  it('ignores _trace and request ids', () => {
    const a = fakeResponse({ ...healthyScenario(), faults: { users: 'none', inventory: 'timeout', payments: 'none' } }, DEFAULT_REQUEST, 'req_1');
    const n = normaliseBody(a.body);
    expect(n).not.toHaveProperty('_trace');
    expect(n).toEqual({ error: expect.not.objectContaining({ requestId: expect.anything() }) });
  });

  it('finds no difference between legacy and new for every fault combination (ids are deterministic)', () => {
    for (const faults of allFaultCombinations()) {
      const legacy = fakeResponse({ routing: healthyScenario('legacy').routing, faults }, DEFAULT_REQUEST, 'req_a');
      const next = fakeResponse({ routing: healthyScenario('new').routing, faults }, DEFAULT_REQUEST, 'req_b');
      expect(diffBodies(legacy.body, next.body)).toEqual([]);
    }
  });

  it('reports changed, missing and added fields by path', () => {
    const a = fakeResponse(healthyScenario(), DEFAULT_REQUEST).body as OrderResponseBody & { total: number };
    const b = JSON.parse(JSON.stringify(a)) as Record<string, unknown> & { item: { unitPrice: number } };
    b.item.unitPrice = 1;
    delete b.paymentId;
    b.extra = true;
    expect(diffBodies(a, b as unknown as OrderResponseBody)).toEqual([
      { path: 'extra', legacy: undefined, next: true, kind: 'only-new' },
      { path: 'item.unitPrice', legacy: 4999, next: 1, kind: 'changed' },
      { path: 'paymentId', legacy: 'pay_e3e8dd7e', next: undefined, kind: 'only-legacy' },
    ]);
  });

  it('flattens nested values with dotted paths', () => {
    expect(flatten({ a: { b: 1, c: [2, { d: 3 }] }, e: [], f: {} })).toEqual({
      'a.b': 1,
      'a.c[0]': 2,
      'a.c[1].d': 3,
      e: [],
      f: {},
    });
  });
});

describe('tokenizeJson', () => {
  it('colours keys, strings, numbers and literals and loses no text', () => {
    const value = { name: 'a "q"', n: -1.5e3, ok: true, none: null, list: [1] };
    const tokens = tokenizeJson(value);
    expect(tokens.map((t) => t.text).join('')).toBe(JSON.stringify(value, null, 2));
    const kinds = (k: string) => tokens.filter((t) => t.kind === k).map((t) => t.text);
    expect(kinds('key')).toEqual(['"name"', '"n"', '"ok"', '"none"', '"list"']);
    expect(kinds('string')).toEqual(['"a \\"q\\""']);
    expect(kinds('number')).toEqual(['-1500', '1']);
    expect(kinds('boolean')).toEqual(['true']);
    expect(kinds('null')).toEqual(['null']);
  });
});
