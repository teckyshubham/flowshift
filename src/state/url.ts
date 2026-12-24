/**
 * Shareable state in the URL hash, e.g.
 *   #t=flow&r=lnl&f=none.flaky.none&u=u_100&k=SKU-HOODIE&q=2
 * r: routing per upstream (l = legacy, n = new), f: faults in SERVICES order.
 */
import { FAULTS, SERVICES, type Fault, type Version } from '../../shared/contract.js';
import { initialState, sanitizeRequest, type AppState } from './scenario.js';

export const TABS = ['flow', 'matrix', 'parity', 'ai'] as const;
export type TabId = (typeof TABS)[number];

export function encodeHash(state: AppState, tab: TabId): string {
  const p = new URLSearchParams();
  p.set('t', tab);
  p.set('r', SERVICES.map((s) => (state.scenario.routing[s] === 'new' ? 'n' : 'l')).join(''));
  p.set('f', SERVICES.map((s) => state.scenario.faults[s]).join('.'));
  p.set('u', state.request.userId);
  p.set('k', state.request.sku);
  p.set('q', String(state.request.quantity));
  return `#${p.toString()}`;
}

const isFault = (v: string): v is Fault => (FAULTS as readonly string[]).includes(v);
const isTab = (v: string): v is TabId => (TABS as readonly string[]).includes(v);

/** Parse a hash; anything missing or invalid falls back to the defaults. */
export function decodeHash(hash: string): { state: AppState; tab: TabId } {
  const p = new URLSearchParams(hash.replace(/^#/, ''));
  const base = initialState;
  const routing = { ...base.scenario.routing };
  const faults = { ...base.scenario.faults };

  const r = p.get('r');
  if (r !== null && /^[ln]{3}$/.test(r)) {
    SERVICES.forEach((s, i) => {
      routing[s] = (r[i] === 'n' ? 'new' : 'legacy') satisfies Version;
    });
  }
  const f = p.get('f')?.split('.');
  if (f !== undefined && f.length === SERVICES.length) {
    SERVICES.forEach((s, i) => {
      const v = f[i];
      if (v !== undefined && isFault(v)) faults[s] = v;
    });
  }
  const userId = p.get('u');
  const sku = p.get('k');
  const q = Number(p.get('q'));
  const request = sanitizeRequest({
    userId: userId !== null && userId.trim() !== '' ? userId.trim() : base.request.userId,
    sku: sku !== null && sku.trim() !== '' ? sku.trim() : base.request.sku,
    quantity: p.has('q') && Number.isFinite(q) && q > 0 ? q : base.request.quantity,
  });
  const t = p.get('t');
  return { state: { scenario: { routing, faults }, request }, tab: t !== null && isTab(t) ? t : 'flow' };
}
