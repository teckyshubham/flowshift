/**
 * "AI-suggested, rules-validated": deterministic checks on a Gemini detect
 * result. Pure and synchronous; the same rules the system prompt asks the model
 * to follow, so the model never grades itself.
 *
 * Score = 100 − 15 × errors − 4 × warnings, clamped to 0..100.
 */
import type { DetectFailure, DetectResult, DetectStep, ValidationCheck } from '../../shared/ai.js';

export const ERROR_PENALTY = 15;
export const WARNING_PENALTY = 4;

export const RULES = {
  uniqueIds: 'unique-step-ids',
  failureStep: 'failure-step-exists',
  retryNonIdempotent: 'no-retry-non-idempotent',
  critical2xx: 'critical-not-2xx',
  timeoutStatus: 'timeout-maps-to-504',
  unavailableRetryAfter: 'unavailable-retry-after',
  businessNoRetry: 'business-rejection-no-retry',
  criticalCovered: 'critical-step-covered',
  nonCriticalDegrades: 'non-critical-degrades',
  sagaCompensation: 'saga-compensation',
} as const;

const OK_MESSAGES: Record<(typeof RULES)[keyof typeof RULES], string> = {
  'unique-step-ids': 'Every step id is unique.',
  'failure-step-exists': 'Every failure row points at a known step.',
  'no-retry-non-idempotent': 'No non-idempotent call is retried.',
  'critical-not-2xx': 'No critical failure is reported to the client as success.',
  'timeout-maps-to-504': 'Timeouts map to 504 (or 202 + reconcile).',
  'unavailable-retry-after': 'Unavailable upstreams tell the client when to retry.',
  'business-rejection-no-retry': 'Business rejections are never retried.',
  'critical-step-covered': 'Every critical step has its failures mapped.',
  'non-critical-degrades': 'Non-critical steps degrade instead of failing the request.',
  'saga-compensation': 'Earlier side effects are compensated or reconciled.',
};

const isRetryAction = (a: DetectFailure['clientAction']) => a === 'retry' || a === 'retry_after';
const isAcceptedReconcile = (f: DetectFailure) => f.expectedStatus === 202 && f.clientAction === 'reconcile';

export function validateDetect(result: DetectResult): { checks: ValidationCheck[]; score: number } {
  const problems: ValidationCheck[] = [];
  const add = (level: 'error' | 'warning', id: string, message: string, stepId?: string) =>
    problems.push(stepId === undefined ? { id, level, message } : { id, level, message, stepId });

  const steps = result.steps;
  const index = new Map<string, number>();
  const byId = new Map<string, DetectStep>();

  // 1. unique step ids
  const seen = new Set<string>();
  steps.forEach((s, i) => {
    if (seen.has(s.id)) add('error', RULES.uniqueIds, `Step id "${s.id}" is used more than once.`, s.id);
    seen.add(s.id);
    if (!index.has(s.id)) {
      index.set(s.id, i);
      byId.set(s.id, s);
    }
  });

  // 2. non-idempotent steps must not be retried
  for (const s of steps) {
    if (!s.idempotent && s.retries > 0) {
      add(
        'error',
        RULES.retryNonIdempotent,
        `"${s.name}" is not idempotent but is retried ${s.retries}×: a retry can repeat the side effect (e.g. charge twice). Set retries to 0 or add an idempotency key.`,
        s.id,
      );
    }
  }

  // 3. per-failure rules
  for (const f of result.failures) {
    const step = byId.get(f.stepId);
    if (step === undefined) {
      add('error', RULES.failureStep, `A "${f.failure}" row points at unknown step "${f.stepId}".`, f.stepId);
      continue;
    }
    const where = `"${step.name}" ${f.failure.replace('_', ' ')}`;
    const is2xx = f.expectedStatus >= 200 && f.expectedStatus < 300;

    if (step.critical && is2xx && !isAcceptedReconcile(f)) {
      add('error', RULES.critical2xx, `${where} → ${f.expectedStatus}: a critical step failed but the client is told it succeeded.`, step.id);
    }
    if (f.failure === 'timeout' && f.expectedStatus !== 504 && !isAcceptedReconcile(f) && !(!step.critical && is2xx)) {
      add('warning', RULES.timeoutStatus, `${where} → ${f.expectedStatus}: a gateway timeout is usually 504 (or 202 + reconcile when the outcome is unknown).`, step.id);
    }
    if (f.failure === 'unavailable' && f.expectedStatus === 503 && f.clientAction !== 'retry_after') {
      add('warning', RULES.unavailableRetryAfter, `${where} → 503 without a Retry-After hint: tell the client when to come back.`, step.id);
    }
    if (f.failure === 'business_rejection' && isRetryAction(f.clientAction)) {
      add('error', RULES.businessNoRetry, `${where}: a business rejection gives the same answer on retry; the client action should be do_not_retry.`, step.id);
    }
    if (!step.critical && f.expectedStatus >= 500) {
      add('warning', RULES.nonCriticalDegrades, `${where} → ${f.expectedStatus}: "${step.name}" is non-critical, so it could degrade (use a fallback) instead of failing the request.`, step.id);
    }
    if (f.expectedStatus >= 400 && !f.compensation && f.clientAction !== 'reconcile') {
      const i = index.get(step.id) ?? 0;
      const earlier = steps.slice(0, i).find((s) => !s.idempotent);
      if (earlier) {
        add('warning', RULES.sagaCompensation, `${where} fails the request after "${earlier.name}" already had a side effect, with no compensation and no reconcile.`, step.id);
      }
    }
  }

  // 4. every critical step has failure rows
  const covered = new Set(result.failures.map((f) => f.stepId));
  for (const s of steps) {
    if (s.critical && !covered.has(s.id)) {
      add('warning', RULES.criticalCovered, `Critical step "${s.name}" has no failure rows: what does the client get when it fails?`, s.id);
    }
  }

  const failedRules = new Set(problems.map((p) => p.id));
  const oks: ValidationCheck[] = Object.values(RULES)
    .filter((id) => !failedRules.has(id))
    .map((id) => ({ id, level: 'ok', message: OK_MESSAGES[id] }));

  return { checks: [...problems, ...oks], score: scoreFor(problems) };
}

export function scoreFor(checks: readonly Pick<ValidationCheck, 'level'>[]): number {
  const errors = checks.filter((c) => c.level === 'error').length;
  const warnings = checks.filter((c) => c.level === 'warning').length;
  return Math.max(0, Math.min(100, 100 - ERROR_PENALTY * errors - WARNING_PENALTY * warnings));
}
