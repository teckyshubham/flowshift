import { useMemo, useState } from 'react';
import { POLICIES, SERVICES, type OrderRequest, type Scenario, type Version } from '../../shared/contract.js';
import { predict } from '../../shared/expected.js';
import type { RunResult } from '../../shared/run.js';
import { UPSTREAM_EXAMPLES } from '../../shared/shapes.js';
import { codeOf, formatMs, percentChange } from '../lib/format.js';
import { faultMeta } from '../lib/labels.js';
import { diffBodies, type FieldDiff } from '../lib/parity.js';
import { Icon } from './Icons.js';
import { JsonView } from './JsonView.js';
import { StatusPill } from './StatusPill.js';

type Runner = (scenario: Scenario, request: OrderRequest, signal?: AbortSignal) => Promise<RunResult>;

interface ParityViewProps {
  faults: Scenario['faults'];
  request: OrderRequest;
  runner: Runner;
}

const allOn = (v: Version, faults: Scenario['faults']): Scenario => ({
  routing: { users: v, inventory: v, payments: v },
  faults: { ...faults },
});

interface ParityResult {
  key: string;
  legacy: RunResult;
  next: RunResult;
  diffs: FieldDiff[];
}

export function ParityView({ faults, request, runner }: ParityViewProps) {
  const [result, setResult] = useState<ParityResult | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const key = JSON.stringify([faults, request]);
  const current = result?.key === key ? result : null;

  const predicted = useMemo(() => {
    const a = predict(allOn('legacy', faults), request);
    const b = predict(allOn('new', faults), request);
    return { a, b, same: a.status === b.status && a.code === b.code && a.compensated === b.compensated && a.reconcile === b.reconcile };
  }, [faults, request]);

  const run = async () => {
    setRunning(true);
    setError(null);
    try {
      const [legacy, next] = await Promise.all([runner(allOn('legacy', faults), request), runner(allOn('new', faults), request)]);
      setResult({ key, legacy, next, diffs: diffBodies(legacy.body, next.body) });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Parity check failed');
    } finally {
      setRunning(false);
    }
  };

  const statusSame = current !== null && current.legacy.status === current.next.status;
  const safe = current !== null && statusSame && current.diffs.length === 0;
  const activeFaults = SERVICES.filter((s) => faults[s] !== 'none');

  return (
    <section className="page parity" aria-labelledby="parity-title">
      <header className="page__head">
        <div>
          <h1 id="parity-title" className="page__title">Parity check</h1>
          <p className="page__lede">
            Same request, same faults ({activeFaults.length === 0 ? 'all healthy' : activeFaults.map((s) => `${POLICIES[s].label}: ${faultMeta(faults[s], s).label}`).join(', ')}),
            sent once with every upstream on <span className="ver ver--legacy">Legacy v1</span> and once on <span className="ver ver--new">New v2</span>.
            The client must not be able to tell the difference.
          </p>
        </div>
        <div className="page__actions">
          <button type="button" className="btn-primary btn-primary--sm" onClick={() => void run()} disabled={running}>
            {running ? <span className="spinner" aria-hidden="true" /> : <Icon name="parity" size={15} />}
            {running ? 'Comparing…' : 'Run parity check'}
          </button>
        </div>
      </header>

      <div aria-live="polite">
        {error !== null && (
          <div className="error-card" role="alert">
            <Icon name="alert" size={16} />
            <div>
              <strong>Could not run the check.</strong> {error}
            </div>
          </div>
        )}
        {current !== null ? (
          <div className={`verdict ${safe ? 'verdict--ok' : 'verdict--bad'}`}>
            <Icon name={safe ? 'shield' : 'alert'} size={28} />
            <div>
              <div className="verdict__title">{safe ? 'Safe to migrate — responses identical' : 'Not identical — review the differences'}</div>
              <div className="verdict__sub">
                {safe
                  ? 'Status, error contract and every body field match after ignoring request ids and traces.'
                  : `${current.diffs.length} field ${current.diffs.length === 1 ? 'difference' : 'differences'}${statusSame ? '' : ', status differs'}.`}
              </div>
            </div>
          </div>
        ) : (
          <div className={`verdict verdict--pending`}>
            <Icon name="sparkle" size={24} />
            <div>
              <div className="verdict__title">
                Predicted:{' '}
                {predicted.same
                  ? `identical responses (${predicted.a.status}${predicted.a.code === undefined ? '' : ` ${predicted.a.code}`} on both)`
                  : `responses differ (${predicted.a.status} vs ${predicted.b.status})`}
              </div>
              <div className="verdict__sub">Run the check to confirm it against the live services.</div>
            </div>
          </div>
        )}
      </div>

      {current !== null && (
        <>
          <div className="parity__cols">
            {(['legacy', 'next'] as const).map((side) => {
              const r = current[side];
              const other = current[side === 'legacy' ? 'next' : 'legacy'];
              const isNew = side === 'next';
              return (
                <article key={side} className={`pcard pcard--${isNew ? 'new' : 'legacy'}`}>
                  <header className="pcard__head">
                    <span className={`ver ver--${isNew ? 'new' : 'legacy'}`}>{isNew ? 'All on New v2' : 'All on Legacy v1'}</span>
                    {r.comparison.match ? (
                      <span className="check check--ok"><Icon name="check" size={12} /> matches contract</span>
                    ) : (
                      <span className="check check--bad"><Icon name="x" size={12} /> {r.comparison.mismatches.length} mismatches</span>
                    )}
                  </header>
                  <StatusPill status={r.status} code={codeOf(r.body)} degraded={!('error' in r.body) && r.body.degraded.length > 0} size="md" />
                  <dl className="pcard__stats">
                    <div>
                      <dt>Gateway time</dt>
                      <dd>
                        {formatMs(r.trace.totalMs)}
                        {isNew && other.trace.totalMs > 0 && (
                          <span className={`delta ${r.trace.totalMs <= other.trace.totalMs ? 'delta--good' : 'delta--bad'}`}>
                            {percentChange(other.trace.totalMs, r.trace.totalMs)}
                          </span>
                        )}
                      </dd>
                    </div>
                    <div>
                      <dt>Round trip</dt>
                      <dd>{formatMs(r.roundTripMs)}</dd>
                    </div>
                    <div>
                      <dt>Upstream calls</dt>
                      <dd>{r.trace.spans.length}</dd>
                    </div>
                  </dl>
                  <JsonView value={r.body} label={`${isNew ? 'New' : 'Legacy'} response body`} compact />
                </article>
              );
            })}
          </div>
          {current.diffs.length > 0 && (
            <div className="table-wrap">
              <table className="dtable">
                <caption>Field-level differences (ignoring request ids and traces)</caption>
                <thead>
                  <tr>
                    <th scope="col">Field</th>
                    <th scope="col">Legacy v1</th>
                    <th scope="col">New v2</th>
                  </tr>
                </thead>
                <tbody>
                  {current.diffs.map((d) => (
                    <tr key={d.path}>
                      <th scope="row" className="mono">{d.path}</th>
                      <td className="mono">{d.kind === 'only-new' ? <span className="muted">missing</span> : JSON.stringify(d.legacy)}</td>
                      <td className="mono">{d.kind === 'only-legacy' ? <span className="muted">missing</span> : JSON.stringify(d.next)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}

      <section className="dialects" aria-labelledby="dialects-title">
        <h2 id="dialects-title" className="section-title">What the adapters translate</h2>
        <p className="page__lede">
          Legacy and new upstreams speak different dialects. The gateway&apos;s adapters normalise both into one order contract, so the client never notices the switch.
        </p>
        <div className="dialects__grid">
          {SERVICES.map((s) => (
            <article key={s} className="dialect">
              <header className="dialect__head">
                <Icon name={s} size={15} /> {POLICIES[s].label}
              </header>
              <div className="dialect__pair">
                <div>
                  <span className="ver ver--legacy">v1 Legacy</span>
                  <JsonView value={UPSTREAM_EXAMPLES[s].legacy} label={`${POLICIES[s].label} legacy payload`} compact />
                </div>
                <span className="dialect__arrow" aria-hidden="true">
                  <Icon name="parity" size={16} />
                </span>
                <div>
                  <span className="ver ver--new">v2 New</span>
                  <JsonView value={UPSTREAM_EXAMPLES[s].new} label={`${POLICIES[s].label} new payload`} compact />
                </div>
              </div>
            </article>
          ))}
        </div>
      </section>
    </section>
  );
}
