import {
  DEFAULT_REQUEST,
  SERVICES,
  healthyScenario,
  type Fault,
  type OrderRequest,
  type Scenario,
  type ServiceName,
  type Version,
} from '../../shared/contract.js';

export interface AppState {
  scenario: Scenario;
  request: OrderRequest;
}

export type Action =
  | { type: 'setVersion'; service: ServiceName; version: Version }
  | { type: 'setFault'; service: ServiceName; fault: Fault }
  | { type: 'applyPreset'; id: PresetId }
  | { type: 'migrateAll'; version: Version }
  | { type: 'setRequest'; patch: Partial<OrderRequest> }
  | { type: 'load'; state: AppState };

export type PresetId =
  | 'happy'
  | 'flaky-users'
  | 'users-down'
  | 'inventory-outage'
  | 'payment-declined'
  | 'payment-timeout'
  | 'fully-migrated';

export interface Preset {
  id: PresetId;
  name: string;
  /** What the viewer should notice. */
  blurb: string;
  faults: Scenario['faults'];
  /** When set, the preset also changes routing; otherwise the current migration state is kept. */
  routing?: Scenario['routing'];
  tone: 'ok' | 'warn' | 'danger' | 'compensate' | 'new';
}

const healthy = (): Scenario['faults'] => ({ users: 'none', inventory: 'none', payments: 'none' });

export const PRESETS: readonly Preset[] = [
  { id: 'happy', name: 'Happy path', blurb: 'Every upstream answers. 201 Created.', faults: healthy(), tone: 'ok' },
  {
    id: 'flaky-users',
    name: 'Flaky users',
    blurb: 'First call fails with 503, the retry saves it.',
    faults: { ...healthy(), users: 'flaky' },
    tone: 'warn',
  },
  {
    id: 'users-down',
    name: 'Users down',
    blurb: 'Non-critical: falls back to a guest profile. Degraded 201.',
    faults: { ...healthy(), users: 'error503' },
    tone: 'warn',
  },
  {
    id: 'inventory-outage',
    name: 'Inventory outage',
    blurb: 'Retried twice, then 503 with Retry-After: 30.',
    faults: { ...healthy(), inventory: 'error503' },
    tone: 'danger',
  },
  {
    id: 'payment-declined',
    name: 'Payment declined',
    blurb: 'Saga compensation releases the reserved stock. 402.',
    faults: { ...healthy(), payments: 'business' },
    tone: 'compensate',
  },
  {
    id: 'payment-timeout',
    name: 'Payment timeout',
    blurb: 'Charge status unknown: keep stock, reconcile. 504.',
    faults: { ...healthy(), payments: 'timeout' },
    tone: 'danger',
  },
  {
    id: 'fully-migrated',
    name: 'Fully migrated',
    blurb: 'All three upstreams on v2, healthy.',
    faults: healthy(),
    routing: { users: 'new', inventory: 'new', payments: 'new' },
    tone: 'new',
  },
];

export function presetById(id: PresetId): Preset {
  const p = PRESETS.find((x) => x.id === id);
  if (p === undefined) throw new Error(`Unknown preset ${id}`);
  return p;
}

/** The preset the scenario currently equals, if any ("Fully migrated" wins over "Happy path" when all-new). */
export function matchPreset(scenario: Scenario): PresetId | undefined {
  const sameFaults = (f: Scenario['faults']) => SERVICES.every((s) => f[s] === scenario.faults[s]);
  const allNew = SERVICES.every((s) => scenario.routing[s] === 'new');
  if (allNew && sameFaults(healthy())) return 'fully-migrated';
  return PRESETS.find((p) => p.routing === undefined && sameFaults(p.faults))?.id;
}

export const initialState: AppState = { scenario: healthyScenario('legacy'), request: { ...DEFAULT_REQUEST } };

export function reducer(state: AppState, action: Action): AppState {
  switch (action.type) {
    case 'setVersion':
      return {
        ...state,
        scenario: { ...state.scenario, routing: { ...state.scenario.routing, [action.service]: action.version } },
      };
    case 'setFault':
      return {
        ...state,
        scenario: { ...state.scenario, faults: { ...state.scenario.faults, [action.service]: action.fault } },
      };
    case 'applyPreset': {
      const p = presetById(action.id);
      return {
        ...state,
        scenario: { routing: { ...(p.routing ?? state.scenario.routing) }, faults: { ...p.faults } },
      };
    }
    case 'migrateAll':
      return {
        ...state,
        scenario: {
          ...state.scenario,
          routing: { users: action.version, inventory: action.version, payments: action.version },
        },
      };
    case 'setRequest':
      return { ...state, request: sanitizeRequest({ ...state.request, ...action.patch }) };
    case 'load':
      return action.state;
  }
}

export function sanitizeRequest(r: OrderRequest): OrderRequest {
  const q = Math.round(Number(r.quantity));
  return {
    userId: r.userId.slice(0, 64),
    sku: r.sku.slice(0, 64),
    quantity: Number.isFinite(q) ? Math.min(99, Math.max(1, q)) : 1,
  };
}

export function migratedCount(scenario: Scenario): number {
  return SERVICES.filter((s) => scenario.routing[s] === 'new').length;
}

export function sameScenario(a: Scenario, b: Scenario): boolean {
  return SERVICES.every((s) => a.routing[s] === b.routing[s] && a.faults[s] === b.faults[s]);
}

export function sameRequest(a: OrderRequest, b: OrderRequest): boolean {
  return a.userId === b.userId && a.sku === b.sku && a.quantity === b.quantity;
}
