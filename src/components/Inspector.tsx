import { useMemo, useState, type ReactNode } from 'react';
import { HEADERS, POLICIES, type OrderRequest, type Scenario } from '../../shared/contract.js';
import type { ExpectedResult } from '../../shared/expected.js';
import type { RunResult } from '../../shared/run.js';
import { AiExplainButton } from '../features/ai';
import { codeOf, formatCents, formatMs } from '../lib/format.js';
import { clientAction, clientActionLabel, OP_LABEL, VERSION_LABEL } from '../lib/labels.js';
import { simulateTrace } from '../lib/timeline.js';
import { Icon } from './Icons.js';
import { JsonView } from './JsonView.js';
import { Badge, StatusPill } from './StatusPill.js';
import { Tabs, type TabItem } from './Tabs.js';
import { TimelineView } from './TimelineView.js';

type InspectorTab = 'compare' | 'response' | 'timeline' | 'decisions';
const TABS: readonly TabItem<InspectorTab>[] = [
  { id: 'compare', label: 'Expected vs Actual' },
  { id: 'response', label: 'Response' },
  { id: 'timeline', label: 'Timeline' },
  { id: 'decisions', label: 'Decisions' },
];

interface InspectorProps {
  scenario: Scenario;
  request: OrderRequest;
  expected: ExpectedResult;
  /** Latest run, only when it matches the scenario on screen. */
  run: RunResult | undefined;
  /** A run exists but the scenario changed since. */
  stale: boolean;
  running: boolean;
  error: string | undefined;
  onSend: () => void;
}

type Cell = string | number | boolean | undefined | string[];

function show(v: Cell): string {
  if (v === undefined) return '—';
  if (Array.isArray(v)) return v.length === 0 ? '[]' : v.join(', ');
  // Let long codes like PAYMENT_STATUS_UNKNOWN wrap at underscores, not mid-word.
  return String(v).replaceAll('_', '_\u200b');
}

interface Row {
  label: string;
  expected: Cell;
  actual?: Cell;
}

function rowsFor(expected: ExpectedResult, run: RunResult | undefined): Row[] {
  const rows: Row[] = [
    { label: 'HTTP status', expected: expected.status },
    { label: 'Error code', expected: expected.code },
    { label: 'Retryable', expected: expected.retryable },
    { label: 'Compensated', expected: expected.compensated },
    { label: 'Reconcile', expected: expected.reconcile },
    { label: 'Degraded', expected: expected.degraded },
    { label: 'Retry-After', expected: expected.retryAfter },
    { label: 'Total', expected: expected.total === undefined ? undefined : formatCents(expected.total) },
  ];
  if (run === undefined) return rows;
  const b = run.body;
  const err = 'error' in b ? b.error : undefined;
  const actual: Cell[] = [
    run.status,
    err?.code,
    err?.retryable,
    err === undefined ? false : (err.compensated ?? false),
    err === undefined ? false : (err.reconcile ?? false),
    'error' in b ? [] : b.degraded,
    run.headers[HEADERS.retryAfter],
    'error' in b ? undefined : formatCents(b.total),
  ];
  return rows.map((r, i) => ({ ...r, actual: actual[i] }));
}

function CallList({ calls }: { calls: { key: string; label: string; tone: string; detail: string }[] }) {
  if (calls.length === 0) return <span className="muted">No calls</span>;
  return (
    <ol className="calls">
      {calls.map((c) => (
        <li key={c.key} className={`call call--${c.tone}`}>
          <Icon name={c.tone === 'ok' ? 'check' : c.tone === 'compensate' ? 'undo' : c.tone === 'warn' ? 'retry' : 'x'} size={11} />
          <span className="call__label">{c.label}</span>
          <span className="call__detail">{c.detail}</span>
        </li>
      ))}
    </ol>
  );
}

function Story({ title, items, icon }: { title: string; items: string[]; icon: ReactNode }) {
  return (
    <section className="story">
      <h3 className="story__title">
        {icon} {title}
      </h3>
      {items.length === 0 ? (
        <p className="muted">Nothing recorded.</p>
      ) : (
        <ol className="story__list">
          {items.map((d, i) => (
            <li key={i}>
              <span className="story__n" aria-hidden="true">
                {i + 1}
              </span>
              <span>{d}</span>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

export function Inspector({ scenario, request, expected, run, stale, running, error, onSend }: InspectorProps) {
  const [tab, setTab] = useState<InspectorTab>('compare');
  const simulated = useMemo(() => simulateTrace(scenario, request, expected), [scenario, request, expected]);
  const rows = rowsFor(expected, run);
  const action = clientAction(expected);

  const expCalls = expected.calls.map((c, i) => ({
    key: `e${i}`,
    label: `${POLICIES[c.service].label} · ${OP_LABEL[c.op]}${c.attempt > 1 ? ` #${c.attempt}` : ''}`,
    tone: c.op === 'release' ? 'compensate' : c.outcome === 'ok' ? 'ok' : i < expected.calls.length - 1 && expected.calls[i + 1]?.op === c.op ? 'warn' : 'danger',
    detail: `${VERSION_LABEL[c.version].short} · ${c.outcome.replace('_', ' ')}`,
  }));
  const actCalls =
    run?.trace.spans.map((s, i, all) => ({
      key: s.id,
      label: `${POLICIES[s.service].label} · ${OP_LABEL[s.op]}${s.attempt > 1 ? ` #${s.attempt}` : ''}`,
      tone: s.op === 'release' ? 'compensate' : s.outcome === 'ok' ? 'ok' : all[i + 1]?.op === s.op ? 'warn' : 'danger',
      detail: `${VERSION_LABEL[s.version].short} · ${formatMs(s.durationMs)}`,
    })) ?? [];

  const status = run?.status ?? expected.status;
  const code = run !== undefined ? codeOf(run.body) : (expected.code ?? (expected.degraded.length > 0 ? 'CREATED · DEGRADED' : 'CREATED'));
  const degraded = run !== undefined ? !('error' in run.body) && run.body.degraded.length > 0 : expected.degraded.length > 0;
  const announcement = running
    ? 'Sending request'
    : run !== undefined
      ? `Response ${run.status} ${codeOf(run.body)}. ${run.comparison.match ? 'Matches expected contract.' : `${run.comparison.mismatches.length} mismatches with the expected contract.`}`
      : error ?? '';

  return (
    <aside className="panel inspector" aria-label="Response inspector">
      <div className="sr-only" aria-live="polite" role="status">
        {announcement}
      </div>
      <header className="insp__head">
        <div className="insp__eyebrow">
          {run !== undefined ? (
            <>
              <span className="live-dot" aria-hidden="true" /> Actual response · {formatMs(run.roundTripMs)} round trip
            </>
          ) : (
            <>
              <Icon name="sparkle" size={12} /> Prediction · this is what the client will get
            </>
          )}
        </div>
        <div className="insp__status">
          <StatusPill status={status} code={code} degraded={degraded} size="lg" />
          {run !== undefined && <AiExplainButton run={run} />}
        </div>
        {run !== undefined ? (
          run.comparison.match ? (
            <div className="verify verify--ok">
              <Icon name="shield" size={15} /> Matches expected contract
              <span className="verify__sub">status, headers, body flags and all {run.trace.spans.length} upstream calls</span>
            </div>
          ) : (
            <div className="verify verify--bad" role="alert">
              <div className="verify__title">
                <Icon name="alert" size={15} /> {run.comparison.mismatches.length} mismatch
                {run.comparison.mismatches.length === 1 ? '' : 'es'} with the expected contract
              </div>
              <ul className="verify__list">
                {run.comparison.mismatches.map((m) => (
                  <li key={m}>{m}</li>
                ))}
              </ul>
            </div>
          )
        ) : (
          <div className="insp__cta">
            <span className={`action action--${action}`}>
              <Icon name={action === 'none' ? 'check' : action === 'dont-retry' ? 'x' : action === 'reconcile' ? 'alert' : 'retry'} size={12} />
              Client should: {clientActionLabel(action, expected.retryAfter)}
            </span>
            {stale && <span className="muted small">Scenario changed since the last run.</span>}
          </div>
        )}
      </header>

      {error !== undefined && (
        <div className="error-card" role="alert">
          <Icon name="alert" size={16} />
          <div>
            <strong>Request failed.</strong> {error}
            <div className="small muted">The prediction below still works offline. Start the API with <code>npm run dev</code>.</div>
          </div>
        </div>
      )}

      <Tabs items={TABS} value={tab} onChange={setTab} label="Inspector sections" idPrefix="insp" variant="secondary" />
      <div className="insp__body" role="tabpanel" id={`insp-panel-${tab}`} aria-labelledby={`insp-tab-${tab}`} tabIndex={0}>
        {tab === 'compare' && (
          <div className="compare">
            <table className="ctable">
              <thead>
                <tr>
                  <th scope="col">Field</th>
                  <th scope="col">Expected</th>
                  <th scope="col">Actual</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const has = run !== undefined;
                  const ok = has && show(r.expected) === show(r.actual);
                  return (
                    <tr key={r.label} className={has ? (ok ? 'is-ok' : 'is-bad') : ''}>
                      <th scope="row">{r.label}</th>
                      <td className="mono">{show(r.expected)}</td>
                      <td className="mono">
                        {has ? (
                          <span className="ctable__actual">
                            <Icon name={ok ? 'check' : 'x'} size={11} title={ok ? 'matches' : 'differs'} />
                            {show(r.actual)}
                          </span>
                        ) : (
                          <span className="muted">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <div className="seq">
              <div className="seq__col">
                <h3 className="seq__title">Expected calls</h3>
                <CallList calls={expCalls} />
              </div>
              <div className="seq__col">
                <h3 className="seq__title">Actual calls</h3>
                {run !== undefined ? (
                  <CallList calls={actCalls} />
                ) : (
                  <button type="button" className="btn-soft" onClick={onSend} disabled={running}>
                    <Icon name="send" size={13} /> Send to verify
                  </button>
                )}
              </div>
            </div>
          </div>
        )}
        {tab === 'response' &&
          (run !== undefined ? (
            <div className="response">
              <div className="response__line mono">
                HTTP/1.1 <strong>{run.status}</strong>
              </div>
              <dl className="headers">
                {Object.entries(run.headers)
                  .filter(([k]) => k.startsWith('x-') || k === 'retry-after' || k === 'content-type')
                  .map(([k, v]) => (
                    <div key={k} className="headers__row">
                      <dt className="mono">{k}</dt>
                      <dd className="mono">{v}</dd>
                    </div>
                  ))}
              </dl>
              <JsonView value={run.body} label="Response body" copyable />
            </div>
          ) : (
            <div className="empty">
              <Icon name="send" size={20} />
              <p>Send the request to see the real body and headers.</p>
              <button type="button" className="btn-soft" onClick={onSend} disabled={running}>
                Send request
              </button>
            </div>
          ))}
        {tab === 'timeline' &&
          (run !== undefined ? <TimelineView trace={run.trace} /> : <TimelineView trace={simulated} simulated />)}
        {tab === 'decisions' && (
          <div className="stories">
            {run !== undefined && (
              <Story title="What the gateway decided" items={run.trace.decisions} icon={<Icon name="gateway" size={14} />} />
            )}
            <Story title="Why (expected contract)" items={expected.explanation} icon={<Icon name="sparkle" size={14} />} />
          </div>
        )}
      </div>
      {run !== undefined && (
        <footer className="insp__foot small muted">
          Request id <code>{run.trace.requestId || run.headers[HEADERS.requestId] || '—'}</code> · {new Date(run.ranAt).toLocaleTimeString()}
          {stale && <Badge tone="warn">stale</Badge>}
        </footer>
      )}
    </aside>
  );
}
