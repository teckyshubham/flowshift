import { describe, expect, it } from 'vitest';
import { DEFAULT_REQUEST, FAULTS, POLICIES, SERVICES, healthyScenario, type Scenario } from '../../shared/contract.js';
import { predict } from '../../shared/expected.js';
import { nodeVerdict, serviceViewFromExpected } from './flowModel.js';

const scenario = (faults: Partial<Scenario['faults']>): Scenario => {
  const s = healthyScenario();
  return { ...s, faults: { ...s.faults, ...faults } };
};

describe('nodeVerdict', () => {
  it('a failed non-critical upstream that fell back is degraded, not failed', () => {
    for (const fault of ['timeout', 'error500', 'error503', 'malformed'] as const) {
      const view = serviceViewFromExpected('users', predict(scenario({ users: fault }), DEFAULT_REQUEST));
      expect(nodeVerdict(view, POLICIES.users.critical)).toBe('degraded');
    }
  });
  it('a business rejection on a non-critical upstream still fails the order', () => {
    const view = serviceViewFromExpected('users', predict(scenario({ users: 'business' }), DEFAULT_REQUEST));
    expect(nodeVerdict(view, false)).toBe('failed');
  });
  it('flaky that recovers is ok; not called is undefined', () => {
    expect(nodeVerdict(serviceViewFromExpected('users', predict(scenario({ users: 'flaky' }), DEFAULT_REQUEST)), false)).toBe('ok');
    expect(nodeVerdict(serviceViewFromExpected('payments', predict(scenario({ inventory: 'business' }), DEFAULT_REQUEST)), true)).toBeUndefined();
  });
  it('agrees with the oracle: degraded exactly when the response lists the service as degraded', () => {
    for (const service of SERVICES) {
      for (const fault of FAULTS) {
        const expected = predict(scenario({ [service]: fault }), DEFAULT_REQUEST);
        const verdict = nodeVerdict(serviceViewFromExpected(service, expected), POLICIES[service].critical);
        expect(verdict === 'degraded', `${service}/${fault}`).toBe(expected.degraded.includes(service));
      }
    }
  });
});
