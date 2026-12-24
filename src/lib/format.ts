import type { OrderResponseBody } from '../../shared/contract.js';

export function formatMs(ms: number): string {
  if (!Number.isFinite(ms)) return '—';
  if (ms >= 1000) return `${(ms / 1000).toFixed(ms >= 10000 ? 1 : 2)} s`;
  return `${Math.round(ms)} ms`;
}

export function formatCents(cents: number, currency = 'USD'): string {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(cents / 100);
}

/** Signed percentage change from `before` to `after`, e.g. "-62%". Empty when undefined. */
export function percentChange(before: number, after: number): string {
  if (!(before > 0) || !Number.isFinite(after)) return '';
  const pct = Math.round(((after - before) / before) * 100);
  return `${pct > 0 ? '+' : ''}${pct}%`;
}

/** Error code or "CREATED" for a response body. */
export function codeOf(body: OrderResponseBody | undefined): string {
  if (body === undefined) return '';
  if ('error' in body) return body.error.code;
  return body.degraded.length > 0 ? 'CREATED · DEGRADED' : 'CREATED';
}

export function pluralize(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

export function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n));
}
