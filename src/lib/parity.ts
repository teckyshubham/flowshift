import type { OrderResponseBody } from '../../shared/contract.js';

/** Fields that legitimately differ between two runs and are ignored by the parity check. */
export const IGNORED_PATHS = ['_trace', 'error.requestId', 'requestId'] as const;

/** Drop per-request noise so two responses can be compared field by field. */
export function normaliseBody(body: OrderResponseBody): Record<string, unknown> {
  const clone = JSON.parse(JSON.stringify(body)) as Record<string, unknown>;
  delete clone._trace;
  delete clone.requestId;
  const err = clone.error;
  if (typeof err === 'object' && err !== null) delete (err as Record<string, unknown>).requestId;
  return clone;
}

/** Flatten nested JSON into dotted paths: { a: { b: 1 } } → { "a.b": 1 }. Arrays use [i]. */
export function flatten(value: unknown, prefix = '', out: Record<string, unknown> = {}): Record<string, unknown> {
  if (Array.isArray(value)) {
    if (value.length === 0) out[prefix] = [];
    value.forEach((v, i) => flatten(v, `${prefix}[${i}]`, out));
  } else if (typeof value === 'object' && value !== null) {
    const entries = Object.entries(value);
    if (entries.length === 0 && prefix !== '') out[prefix] = {};
    for (const [k, v] of entries) flatten(v, prefix === '' ? k : `${prefix}.${k}`, out);
  } else {
    out[prefix] = value;
  }
  return out;
}

export interface FieldDiff {
  path: string;
  legacy: unknown;
  next: unknown;
  /** Present in both, value differs; or only on one side. */
  kind: 'changed' | 'only-legacy' | 'only-new';
}

export function diffBodies(legacy: OrderResponseBody, next: OrderResponseBody): FieldDiff[] {
  const a = flatten(normaliseBody(legacy));
  const b = flatten(normaliseBody(next));
  const paths = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort();
  const diffs: FieldDiff[] = [];
  for (const path of paths) {
    const inA = Object.hasOwn(a, path);
    const inB = Object.hasOwn(b, path);
    if (inA && !inB) diffs.push({ path, legacy: a[path], next: undefined, kind: 'only-legacy' });
    else if (!inA && inB) diffs.push({ path, legacy: undefined, next: b[path], kind: 'only-new' });
    else if (JSON.stringify(a[path]) !== JSON.stringify(b[path]))
      diffs.push({ path, legacy: a[path], next: b[path], kind: 'changed' });
  }
  return diffs;
}
