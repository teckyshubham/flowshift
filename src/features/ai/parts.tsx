/** Small presentational pieces shared by the AI views. */
import { useId } from 'react';
import type { AiErrorInfo, ClientAction, DetectFailure, DetectStep, ValidationCheck } from '../../../shared/ai.js';

export function statusTone(status: number): 'ok' | 'warn' | 'danger' {
  if (status < 400) return 'ok';
  if (status < 500) return 'warn';
  return 'danger';
}

export function StatusPill({ status }: { status: number }) {
  return <span className={`ai-pill ai-pill--${statusTone(status)}`}>{status}</span>;
}

const ACTION_LABEL: Record<ClientAction, string> = {
  retry: 'Retry',
  retry_after: 'Retry after delay',
  do_not_retry: "Don't retry",
  reconcile: 'Reconcile',
};
const ACTION_TONE: Record<ClientAction, string> = {
  retry: 'accent',
  retry_after: 'accent',
  do_not_retry: 'muted',
  reconcile: 'compensate',
};

export function ActionChip({ action }: { action: ClientAction }) {
  return <span className={`ai-chip ai-chip--${ACTION_TONE[action]}`}>{ACTION_LABEL[action]}</span>;
}

const FAILURE_LABEL: Record<DetectFailure['failure'], string> = {
  timeout: 'Timeout',
  server_error: 'Server error',
  unavailable: 'Unavailable',
  malformed: 'Malformed body',
  business_rejection: 'Business rejection',
};

export function FailureTable({ steps, failures }: { steps: DetectStep[]; failures: DetectFailure[] }) {
  const name = new Map(steps.map((s) => [s.id, s.name]));
  const order = new Map(steps.map((s, i) => [s.id, i]));
  const rows = [...failures].sort((a, b) => (order.get(a.stepId) ?? 99) - (order.get(b.stepId) ?? 99));
  if (rows.length === 0) return <p className="ai-muted">No failure rows were returned.</p>;
  return (
    <div className="ai-table-wrap" tabIndex={0} role="region" aria-label="Expected response per failure">
      <table className="ai-table">
        <thead>
          <tr>
            <th scope="col">Step</th>
            <th scope="col">Failure</th>
            <th scope="col">Client gets</th>
            <th scope="col">Code</th>
            <th scope="col">Gateway does</th>
            <th scope="col">Client should</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((f, i) => (
            <tr key={`${f.stepId}-${f.failure}-${i}`}>
              <th scope="row">{name.get(f.stepId) ?? f.stepId}</th>
              <td>{FAILURE_LABEL[f.failure]}</td>
              <td>
                <StatusPill status={f.expectedStatus} />
              </td>
              <td>
                <code className="ai-code">{f.expectedCode}</code>
              </td>
              <td>
                {f.gatewayAction}
                {f.compensation && <span className="ai-compensation">↺ {f.compensation}</span>}
              </td>
              <td>
                <ActionChip action={f.clientAction} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function ScoreRing({ score }: { score: number }) {
  const r = 26;
  const c = 2 * Math.PI * r;
  const tone = score >= 85 ? 'ok' : score >= 60 ? 'warn' : 'danger';
  return (
    <div className={`ai-score ai-score--${tone}`} role="img" aria-label={`Rules check ${score} out of 100`}>
      <svg viewBox="0 0 64 64" width="64" height="64" aria-hidden="true">
        <circle className="ai-score__track" cx="32" cy="32" r={r} />
        <circle
          className="ai-score__bar"
          cx="32"
          cy="32"
          r={r}
          strokeDasharray={c}
          strokeDashoffset={c * (1 - score / 100)}
          transform="rotate(-90 32 32)"
        />
      </svg>
      <span className="ai-score__value">{score}</span>
    </div>
  );
}

const CHECK_ICON: Record<ValidationCheck['level'], string> = { ok: '✓', warning: '!', error: '✕' };

export function ChecksList({ checks, score }: { checks: ValidationCheck[]; score: number }) {
  const errors = checks.filter((c) => c.level === 'error').length;
  const warnings = checks.filter((c) => c.level === 'warning').length;
  return (
    <div className="ai-checks">
      <div className="ai-checks__head">
        <ScoreRing score={score} />
        <div>
          <h3 className="ai-h3">Rules check {score}/100</h3>
          <p className="ai-muted">
            {errors === 0 && warnings === 0
              ? 'The AI answer passed every deterministic resilience rule.'
              : `${errors} ${errors === 1 ? 'error' : 'errors'} · ${warnings} ${warnings === 1 ? 'warning' : 'warnings'} found by deterministic rules.`}
          </p>
        </div>
      </div>
      <ul className="ai-checks__list">
        {checks.map((c, i) => (
          <li key={`${c.id}-${i}`} className={`ai-check ai-check--${c.level}`}>
            <span className="ai-check__icon" aria-label={c.level}>
              {CHECK_ICON[c.level]}
            </span>
            <span>{c.message}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function Skeleton({ label }: { label: string }) {
  return (
    <div className="ai-skeleton" role="status" aria-busy="true" aria-live="polite">
      <span className="ai-sr-only">{label}</span>
      <div className="ai-shimmer ai-shimmer--title" />
      <div className="ai-skeleton__flow">
        <div className="ai-shimmer ai-shimmer--node" />
        <div className="ai-shimmer ai-shimmer--node" />
        <div className="ai-shimmer ai-shimmer--node" />
        <div className="ai-shimmer ai-shimmer--node" />
      </div>
      <div className="ai-shimmer ai-shimmer--line" />
      <div className="ai-shimmer ai-shimmer--line ai-shimmer--short" />
      <div className="ai-shimmer ai-shimmer--line" />
    </div>
  );
}

export function NotConfiguredCard({ compact = false }: { compact?: boolean }) {
  const titleId = useId();
  return (
    <section className={`ai-card ai-notconfigured ${compact ? 'is-compact' : ''}`} aria-labelledby={titleId} role="status">
      <div className="ai-notconfigured__badge" aria-hidden="true">
        <svg viewBox="0 0 24 24" width="22" height="22">
          <path d="M15 7a4 4 0 1 1-3.5 6.1L5 19.5 3.5 18 5 16.5 3.5 15 5 13.5l4.4-4.4A4 4 0 0 1 15 7z" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
        </svg>
      </div>
      <h3 id={titleId} className="ai-h3">AI isn't configured yet</h3>
      <p className="ai-muted">
        Everything else in FlowShift works. To switch on the AI features, the site owner adds a free Gemini API key:
      </p>
      <ol className="ai-steps">
        <li>
          Create a free key at{' '}
          <a href="https://aistudio.google.com/apikey" target="_blank" rel="noreferrer noopener">
            aistudio.google.com/apikey
          </a>
        </li>
        <li>
          In Vercel → Project → Settings → Environment Variables, add <code className="ai-code">GEMINI_API_KEY</code>
        </li>
        <li>Redeploy. The key stays on the server; it is never sent to the browser.</li>
      </ol>
    </section>
  );
}

export function ErrorCard({ error, onRetry }: { error: AiErrorInfo; onRetry?: () => void }) {
  const title =
    error.code === 'AI_RATE_LIMITED'
      ? 'Slow down a little'
      : error.code === 'AI_TIMEOUT'
        ? 'The AI took too long'
        : error.code === 'AI_BAD_INPUT'
          ? "That input couldn't be used"
          : error.code === 'AI_BAD_OUTPUT'
            ? 'The AI answer was not usable'
            : 'The AI service had a problem';
  return (
    <section className="ai-card ai-errorcard" role="alert">
      <h3 className="ai-h3">{title}</h3>
      <p>{error.message}</p>
      {error.retryAfterSeconds !== undefined && <p className="ai-muted">You can try again in about {error.retryAfterSeconds}s.</p>}
      <p className="ai-muted ai-small">
        Code: <code className="ai-code">{error.code}</code>
      </p>
      {onRetry && error.code !== 'AI_BAD_INPUT' && (
        <button type="button" className="ai-btn ai-btn--ghost" onClick={onRetry}>
          Try again
        </button>
      )}
    </section>
  );
}
