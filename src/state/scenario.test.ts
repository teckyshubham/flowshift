import { describe, expect, it } from 'vitest';
import { DEFAULT_REQUEST, healthyScenario } from '../../shared/contract.js';
import { initialState, matchPreset, migratedCount, PRESETS, reducer, sanitizeRequest } from './scenario.js';

describe('scenario reducer', () => {
  it('starts all legacy, healthy, with the default request', () => {
    expect(initialState.scenario).toEqual(healthyScenario('legacy'));
    expect(initialState.request).toEqual(DEFAULT_REQUEST);
  });

  it('switches one upstream version without touching the others', () => {
    const s = reducer(initialState, { type: 'setVersion', service: 'inventory', version: 'new' });
    expect(s.scenario.routing).toEqual({ users: 'legacy', inventory: 'new', payments: 'legacy' });
    expect(initialState.scenario.routing.inventory).toBe('legacy'); // immutable
    expect(migratedCount(s.scenario)).toBe(1);
  });

  it('injects a fault', () => {
    const s = reducer(initialState, { type: 'setFault', service: 'payments', fault: 'timeout' });
    expect(s.scenario.faults).toEqual({ users: 'none', inventory: 'none', payments: 'timeout' });
  });

  it('migrates everything at once', () => {
    const s = reducer(initialState, { type: 'migrateAll', version: 'new' });
    expect(migratedCount(s.scenario)).toBe(3);
    expect(reducer(s, { type: 'migrateAll', version: 'legacy' }).scenario.routing).toEqual(initialState.scenario.routing);
  });

  it('presets set faults and keep the current migration state', () => {
    const migrated = reducer(initialState, { type: 'setVersion', service: 'users', version: 'new' });
    const s = reducer(migrated, { type: 'applyPreset', id: 'inventory-outage' });
    expect(s.scenario.faults).toEqual({ users: 'none', inventory: 'error503', payments: 'none' });
    expect(s.scenario.routing.users).toBe('new');
  });

  it('"Fully migrated" moves every upstream to v2 and heals them', () => {
    const faulty = reducer(initialState, { type: 'setFault', service: 'users', fault: 'error500' });
    const s = reducer(faulty, { type: 'applyPreset', id: 'fully-migrated' });
    expect(s.scenario).toEqual(healthyScenario('new'));
  });

  it('every preset is recognised by matchPreset after being applied', () => {
    for (const p of PRESETS) {
      const s = reducer(initialState, { type: 'applyPreset', id: p.id });
      expect(matchPreset(s.scenario)).toBe(p.id);
    }
    const custom = reducer(initialState, { type: 'setFault', service: 'users', fault: 'malformed' });
    expect(matchPreset(custom.scenario)).toBeUndefined();
  });

  it('clamps and rounds the quantity, trims ids', () => {
    expect(sanitizeRequest({ userId: 'u', sku: 's', quantity: 0 }).quantity).toBe(1);
    expect(sanitizeRequest({ userId: 'u', sku: 's', quantity: 1000 }).quantity).toBe(99);
    expect(sanitizeRequest({ userId: 'u', sku: 's', quantity: 2.6 }).quantity).toBe(3);
    expect(sanitizeRequest({ userId: 'u', sku: 's', quantity: Number.NaN }).quantity).toBe(1);
    expect(sanitizeRequest({ userId: 'x'.repeat(100), sku: 's', quantity: 1 }).userId).toHaveLength(64);
    const s = reducer(initialState, { type: 'setRequest', patch: { quantity: -5, sku: 'SKU-MUG' } });
    expect(s.request).toEqual({ userId: 'u_100', sku: 'SKU-MUG', quantity: 1 });
  });
});
