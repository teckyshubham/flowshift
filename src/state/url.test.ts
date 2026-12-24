import { describe, expect, it } from 'vitest';
import { FAULTS, SERVICES, VERSIONS, type Fault } from '../../shared/contract.js';
import { initialState, type AppState } from './scenario.js';
import { decodeHash, encodeHash, TABS } from './url.js';

describe('URL hash state', () => {
  it('round-trips every routing × fault combination for each service', () => {
    for (const service of SERVICES)
      for (const version of VERSIONS)
        for (const fault of FAULTS) {
          const state: AppState = {
            scenario: {
              routing: { ...initialState.scenario.routing, [service]: version },
              faults: { ...initialState.scenario.faults, [service]: fault },
            },
            request: { userId: 'u 9/&=x', sku: 'SKU-MUG', quantity: 7 },
          };
          for (const tab of TABS) {
            const decoded = decodeHash(encodeHash(state, tab));
            expect(decoded.state).toEqual(state);
            expect(decoded.tab).toBe(tab);
          }
        }
  });

  it('produces a compact, readable hash', () => {
    const hash = encodeHash(initialState, 'flow');
    expect(hash).toBe('#t=flow&r=lll&f=none.none.none&u=u_100&k=SKU-HOODIE&q=2');
  });

  it('falls back to defaults for missing or invalid values', () => {
    expect(decodeHash('')).toEqual({ state: initialState, tab: 'flow' });
    const d = decodeHash('#t=nope&r=xyz&f=none.boom.timeout&q=-3&u=%20');
    expect(d.tab).toBe('flow');
    expect(d.state.scenario.routing).toEqual(initialState.scenario.routing);
    expect(d.state.scenario.faults).toEqual({ users: 'none', inventory: 'none', payments: 'timeout' as Fault });
    expect(d.state.request).toEqual(initialState.request);
  });

  it('ignores a fault list of the wrong length', () => {
    expect(decodeHash('#f=timeout.timeout').state.scenario.faults).toEqual(initialState.scenario.faults);
  });
});
