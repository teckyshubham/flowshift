import {
  POLICIES,
  type AttemptOutcome,
  type ErrorCode,
  type Fault,
  type Operation,
  type ServiceName,
  type Version,
} from '../../shared/contract.js';

export interface FaultMeta {
  label: string;
  /** One-line explanation, used as a tooltip. */
  hint: string;
}

const BUSINESS_LABEL: Record<ServiceName, string> = {
  users: 'Not found',
  inventory: 'Out of stock',
  payments: 'Card declined',
};

const BUSINESS_HINT: Record<ServiceName, string> = {
  users: 'Users answers 404: this user does not exist. Never retried.',
  inventory: 'Inventory answers 409: not enough stock. Never retried.',
  payments: 'Payments answers 402: the card was declined. Never retried.',
};

export function faultMeta(fault: Fault, service: ServiceName): FaultMeta {
  switch (fault) {
    case 'none':
      return { label: 'Healthy', hint: 'Answers normally.' };
    case 'latency':
      return { label: 'Slow', hint: 'Answers late, but still inside the timeout budget.' };
    case 'timeout':
      return {
        label: 'Timeout',
        hint: `Never answers in time. The gateway gives up after ${POLICIES[service].timeoutMs} ms.`,
      };
    case 'error500':
      return { label: '500 Error', hint: 'Returns HTTP 500 Internal Server Error.' };
    case 'error503':
      return { label: '503 Unavailable', hint: 'Returns HTTP 503 Service Unavailable.' };
    case 'malformed':
      return { label: 'Malformed body', hint: 'Returns 200 OK with a body that fails schema validation.' };
    case 'flaky':
      return { label: 'Flaky (fails once)', hint: 'First attempt returns 503, every retry succeeds.' };
    case 'business':
      return { label: BUSINESS_LABEL[service], hint: BUSINESS_HINT[service] };
  }
}

export const VERSION_LABEL: Record<Version, { short: string; long: string }> = {
  legacy: { short: 'v1', long: 'Legacy v1' },
  new: { short: 'v2', long: 'New v2' },
};

export const OP_LABEL: Record<Operation, string> = {
  getUser: 'GET profile',
  reserve: 'Reserve stock',
  charge: 'Charge card',
  release: 'Release stock',
};

export const SERVICE_BLURB: Record<ServiceName, string> = {
  users: 'Profile & loyalty tier',
  inventory: 'Stock reservations',
  payments: 'Card charges',
};

export const OUTCOME_LABEL: Record<AttemptOutcome, string> = {
  ok: 'OK',
  timeout: 'Timed out',
  http_500: 'HTTP 500',
  http_503: 'HTTP 503',
  malformed: 'Malformed',
  business_error: 'Rejected',
};

export type Tone = 'ok' | 'warn' | 'danger' | 'compensate' | 'neutral';

export function outcomeTone(outcome: AttemptOutcome): Tone {
  if (outcome === 'ok') return 'ok';
  if (outcome === 'business_error') return 'danger';
  return 'danger';
}

/** Tone for an HTTP status as seen by the client. */
export function statusTone(status: number, degraded = false): Tone {
  if (status === 0) return 'neutral';
  if (status >= 200 && status < 300) return degraded ? 'warn' : 'ok';
  if (status === 503 || status === 504) return 'warn';
  return 'danger';
}

export const STATUS_TEXT: Record<number, string> = {
  201: 'Created',
  402: 'Payment Required',
  404: 'Not Found',
  409: 'Conflict',
  502: 'Bad Gateway',
  503: 'Service Unavailable',
  504: 'Gateway Timeout',
};

export type ClientAction = 'none' | 'retry' | 'retry-after' | 'dont-retry' | 'reconcile';

export function clientAction(e: {
  status: number;
  retryable?: boolean;
  retryAfter?: string;
  reconcile: boolean;
}): ClientAction {
  if (e.status >= 200 && e.status < 300) return 'none';
  if (e.reconcile) return 'reconcile';
  if (e.retryAfter !== undefined) return 'retry-after';
  if (e.retryable === true) return 'retry';
  return 'dont-retry';
}

export function clientActionLabel(action: ClientAction, retryAfter?: string): string {
  switch (action) {
    case 'none':
      return 'Show confirmation';
    case 'retry':
      return 'Retry with backoff';
    case 'retry-after':
      return `Retry after ${retryAfter ?? '30'}s`;
    case 'dont-retry':
      return "Don't retry";
    case 'reconcile':
      return 'Reconcile, never blind-retry';
  }
}

export const ERROR_CODE_HINT: Partial<Record<ErrorCode, string>> = {
  USER_NOT_FOUND: 'Unknown user',
  OUT_OF_STOCK: 'Nothing reserved',
  INVENTORY_TIMEOUT: 'Inventory too slow',
  INVENTORY_UNAVAILABLE: 'Inventory down',
  INVENTORY_ERROR: 'Inventory crashed',
  INVENTORY_BAD_RESPONSE: 'Inventory sent garbage',
  PAYMENT_DECLINED: 'Card declined',
  PAYMENT_STATUS_UNKNOWN: 'Charge may have happened',
  PAYMENTS_UNAVAILABLE: 'Payments down',
  PAYMENTS_ERROR: 'Payments crashed',
};

export const PRIMARY_OP_LABEL: Record<ServiceName, string> = {
  users: OP_LABEL.getUser,
  inventory: OP_LABEL.reserve,
  payments: OP_LABEL.charge,
};
