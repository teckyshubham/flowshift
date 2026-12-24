import { useMemo, useRef, useState } from 'react';
import { POLICIES, SERVICES, type OrderRequest, type Scenario } from '../../shared/contract.js';
import { failureMatrix, type ExpectedResult, type MatrixRow } from '../../shared/expected.js';
import type { RunResult } from '../../shared/run.js';
import { mapLimit } from '../lib/api.js';
import { formatMs } from '../lib/format.js';
import { clientAction, clientActionLabel, faultMeta, VERSION_LABEL, type ClientAction } from '../lib/labels.js';
import { Icon, type IconName } from './Icons.js';
import { StatusPill } from './StatusPill.js';

type Runner = (scenario: Scenario, request: OrderRequest, signal?: AbortSignal) => Promise<RunResult>;

interface MatrixViewProps {
  request: OrderRequest;
  routing: Scenario['routing'];
  runner: Runner;
  onOpen: (scenario: Scenario) => void;
  concurrency?: number;
}

type Verdict = { state: 'pending' } | { state: 'done'; match: boolean; ms: number; mismatches: string[] } | { state: 'error'; message: string };

export function scenarioForRow(row: MatrixRow, routing: Scenario['routing']): Scenario {
  return {
    routing: { ...routing },
    faults: { users: 'none', inventory: 'none', payments: 'none', [row.service]: row.fault },
  };
}

interface Step {
  icon: IconName;
  text: string;
  tone: 'ok' | 'warn' | 'danger' | 'compensate' | 'neutral';
}

/** What the gateway does, in short steps, derived from the prediction. */
export function gatewaySteps(row: MatrixRow): Step[] {
  const e: ExpectedResult = row.expected;
  const steps: Step[] = [];
  const attempts = e.calls.filter((c) => c.service === row.service && c.op !== 'release').length;
  if (attempts > 1) steps.push({ icon: 'retry', text: `Retried ×${attempts - 1}`, tone: 'warn' });
  if (e.degraded.length > 0) steps.push({ icon: 'users', text: 'Fallback: guest profile', tone: 'warn' });
  if (e.compensated) steps.push({ icon: 'undo', text: 'Saga: release stock', tone: 'compensate' });
  if (e.reconcile) steps.push({ icon: 'alert', text: 'Flag for reconciliation', tone: 'danger' });
  if (e.status >= 400 && steps.length === 0) steps.push({ icon: 'x', text: 'Fail fast, no retry', tone: 'danger' });
  if (steps.length === 0) steps.push({ icon: 'check', text: 'Pass through', tone: 'ok' });
  return steps;
}

const ACTION_ICON: Record<ClientAction, IconName> = {
  none: 'check',
  retry: 'retry',
  'retry-after': 'clock',
  'dont-retry': 'x',
  reconcile: 'alert',
};

export function MatrixView({ request, routing, runner, onOpen, concurrency = 4 }: MatrixViewProps) {
  const rows = useMemo(() => failureMatrix(request, routing), [request, routing]);
  const key = (r: MatrixRow) => `${r.service}:${r.fault}`;
  const [verdicts, setVerdicts] = useState<Record<string, Verdict>>({});
  const [running, setRunning] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const ctxKey = JSON.stringify([request, routing]);
  const [verifiedFor, setVerifiedFor] = useState<string | null>(null);
  const current = verifiedFor === ctxKey ? verdicts : {};

  const verifyAll = async () => {
    abort.current?.abort();
    const ac = new AbortController();
    abort.current = ac;
    setRunning(true);
    setVerifiedFor(ctxKey);
    setVerdicts(Object.fromEntries(rows.map((r) => [key(r), { state: 'pending' } as Verdict])));
    await mapLimit(rows, concurrency, async (row) => {
      if (ac.signal.aborted) return;
      let v: Verdict;
      try {
        const res = await runner(scenarioForRow(row, routing), request, ac.signal);
        v = { state: 'done', match: res.comparison.match, ms: res.roundTripMs, mismatches: res.comparison.mismatches };
      } catch (err) {
        if (ac.signal.aborted) return;
        v = { state: 'error', message: err instanceof Error ? err.message : 'Request failed' };
      }
      setVerdicts((prev) => ({ ...prev, [key(row)]: v }));
    });
    if (!ac.signal.aborted) setRunning(false);
  };

  const done = Object.values(current).filter((v) => v.state !== 'pending');
  const passed = done.filter((v) => v.state === 'done' && v.match).length;
  const failed = done.length - passed;
  const total = rows.length;
  const allDone = done.length === total && total > 0;

  return (
    <section className="page matrix" aria-labelledby="matrix-title">
      <header className="page__head">
        <div>
          <h1 id="matrix-title" className="page__title">Failure matrix</h1>
          <p className="page__lede">
            Every upstream × every fault, with the others healthy. This is the contract the client can rely on while you migrate.
            Routing: {SERVICES.map((s) => `${POLICIES[s].label} ${VERSION_LABEL[routing[s]].short}`).join(' · ')}.
          </p>
        </div>
        <div className="page__actions">
          {Object.keys(current).length > 0 && (
            <div
              className={`summary${allDone ? (failed === 0 ? ' summary--ok' : ' summary--bad') : ''}`}
              role="status"
              aria-live="polite"
            >
              {allDone ? (
                failed === 0 ? (
                  <>
                    <Icon name="shield" size={15} /> {passed}/{total} verified
                  </>
                ) : (
                  <>
                    <Icon name="alert" size={15} /> {passed}/{total} verified · {failed} failed
                  </>
                )
              ) : (
                <>
                  <span className="spinner spinner--sm" aria-hidden="true" /> {done.length}/{total} checked
                </>
              )}
              <span className="summary__bar" aria-hidden="true">
                <span style={{ width: `${(done.length / Math.max(1, total)) * 100}%` }} />
              </span>
            </div>
          )}
          <button type="button" className="btn-primary btn-primary--sm" onClick={() => void verifyAll()} disabled={running}>
            {running ? <span className="spinner" aria-hidden="true" /> : <Icon name="shield" size={15} />}
            {running ? 'Verifying…' : `Verify all ${total} against live API`}
          </button>
        </div>
      </header>

      <div className="table-wrap">
        <table className="mtable">
          <caption className="sr-only">Expected client response for each upstream fault. Select a row to open it in the Flow view.</caption>
          <thead>
            <tr>
              <th scope="col">Upstream fault</th>
              <th scope="col">Client gets</th>
              <th scope="col">Gateway does</th>
              <th scope="col">Client should</th>
              <th scope="col">Live check</th>
              <th scope="col"><span className="sr-only">Open</span></th>
            </tr>
          </thead>
          {SERVICES.map((service) => (
            <tbody key={service}>
              <tr className="mtable__group">
                <th scope="rowgroup" colSpan={6}>
                  <span className="mtable__svc">
                    <Icon name={service} size={14} /> {POLICIES[service].label}
                    <span className={`mtable__crit${POLICIES[service].critical ? ' is-critical' : ''}`}>
                      {POLICIES[service].critical ? 'Critical' : 'Non-critical'}
                    </span>
                    <span className={`ver ver--${routing[service]}`}>{VERSION_LABEL[routing[service]].long}</span>
                  </span>
                </th>
              </tr>
              {rows
                .filter((r) => r.service === service)
                .map((r) => {
                  const fm = faultMeta(r.fault, r.service);
                  const action = clientAction(r.expected);
                  const v = current[key(r)];
                  const open = () => onOpen(scenarioForRow(r, routing));
                  return (
                    <tr key={key(r)} className="mtable__row" onClick={open}>
                      <th scope="row">
                        <span className={`fault-tag${r.fault === 'none' ? ' fault-tag--ok' : ''}`} title={fm.hint}>
                          <Icon name={r.fault === 'none' ? 'check' : 'bolt'} size={12} />
                          {fm.label}
                        </span>
                      </th>
                      <td>
                        <StatusPill status={r.expected.status} code={r.expected.code ?? (r.expected.degraded.length > 0 ? 'DEGRADED' : 'CREATED')} degraded={r.expected.degraded.length > 0} size="sm" />
                      </td>
                      <td>
                        <ul className="steps">
                          {gatewaySteps(r).map((s) => (
                            <li key={s.text} className={`step step--${s.tone}`}>
                              <Icon name={s.icon} size={11} /> {s.text}
                            </li>
                          ))}
                        </ul>
                      </td>
                      <td>
                        <span className={`action action--${action}`}>
                          <Icon name={ACTION_ICON[action]} size={12} /> {clientActionLabel(action, r.expected.retryAfter)}
                        </span>
                      </td>
                      <td>
                        {v === undefined ? (
                          <span className="muted">—</span>
                        ) : v.state === 'pending' ? (
                          <span className="muted"><span className="spinner spinner--sm" aria-hidden="true" /> checking</span>
                        ) : v.state === 'error' ? (
                          <span className="check check--bad" title={v.message}>
                            <Icon name="x" size={12} /> error
                          </span>
                        ) : (
                          <span className={`check ${v.match ? 'check--ok' : 'check--bad'}`} title={v.mismatches.join('\n')}>
                            <Icon name={v.match ? 'check' : 'x'} size={12} /> {v.match ? 'verified' : 'mismatch'}
                            <span className="check__ms">{formatMs(v.ms)}</span>
                          </span>
                        )}
                      </td>
                      <td className="mtable__open">
                        <button
                          type="button"
                          className="icon-btn icon-btn--sm"
                          aria-label={`Open ${POLICIES[r.service].label} ${fm.label} in Flow and run it`}
                          onClick={(e) => {
                            e.stopPropagation();
                            open();
                          }}
                        >
                          <Icon name="arrow" size={14} />
                        </button>
                      </td>
                    </tr>
                  );
                })}
            </tbody>
          ))}
        </table>
      </div>
    </section>
  );
}
