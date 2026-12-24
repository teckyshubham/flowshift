import type { Trace } from '../../shared/contract.js';
import { formatMs } from '../lib/format.js';
import { OP_LABEL, OUTCOME_LABEL, VERSION_LABEL } from '../lib/labels.js';
import { retriedSpanIds } from '../lib/timeline.js';
import { Icon } from './Icons.js';

interface TimelineViewProps {
  trace: Trace;
  simulated?: boolean;
}

function niceStep(total: number): number {
  const raw = total / 4;
  const pow = 10 ** Math.floor(Math.log10(Math.max(1, raw)));
  for (const m of [1, 2, 2.5, 5, 10]) if (raw <= m * pow) return m * pow;
  return 10 * pow;
}

export function TimelineView({ trace, simulated = false }: TimelineViewProps) {
  const spans = [...trace.spans].sort((a, b) => a.startMs - b.startMs);
  const total = Math.max(1, trace.totalMs, ...spans.map((s) => s.startMs + s.durationMs));
  const step = niceStep(total);
  const ticks: number[] = [];
  for (let v = 0; v <= total + 0.001; v += step) ticks.push(v);
  const retried = retriedSpanIds(spans);
  if (spans.length === 0) return <p className="empty">No upstream calls were traced.</p>;
  return (
    <div className="waterfall">
      {simulated && (
        <p className="note">
          <Icon name="info" size={13} /> Simulated from each upstream&apos;s typical latency. Send the request to see the real trace.
        </p>
      )}
      <div className="waterfall__scale" aria-hidden="true">
        {ticks.map((v) => (
          <span key={v} style={{ left: `${(v / total) * 100}%` }}>
            {formatMs(v)}
          </span>
        ))}
      </div>
      <ol className="waterfall__rows" aria-label={`Upstream calls, ${formatMs(total)} total`}>
        {spans.map((s) => {
          const kind = s.op === 'release' ? 'compensate' : s.outcome === 'ok' ? 'ok' : retried.has(s.id) ? 'warn' : 'danger';
          const left = (s.startMs / total) * 100;
          const width = Math.max(0.8, (s.durationMs / total) * 100);
          return (
            <li key={s.id} className="wf-row">
              <div className="wf-row__label">
                <span className={`wf-row__svc wf-row__svc--${s.version}`}>{VERSION_LABEL[s.version].short}</span>
                <span className="wf-row__name">
                  {OP_LABEL[s.op]}
                  {s.attempt > 1 && <span className="wf-row__attempt">#{s.attempt}</span>}
                </span>
              </div>
              <div className="wf-row__track">
                {ticks.map((v) => (
                  <span key={v} className="wf-row__grid" style={{ left: `${(v / total) * 100}%` }} aria-hidden="true" />
                ))}
                <span
                  className={`wf-bar wf-bar--${kind}${s.outcome === 'timeout' ? ' wf-bar--timeout' : ''}`}
                  style={{ left: `${left}%`, width: `${width}%` }}
                  title={`${s.method} ${s.path}`}
                />
              </div>
              <div className={`wf-row__out wf-row__out--${kind}`}>
                <Icon name={kind === 'ok' ? 'check' : kind === 'warn' ? 'retry' : kind === 'compensate' ? 'undo' : 'x'} size={11} />
                <span>{s.httpStatus !== undefined && s.outcome !== 'ok' ? s.httpStatus : OUTCOME_LABEL[s.outcome]}</span>
                <span className="wf-row__ms">{formatMs(s.durationMs)}</span>
              </div>
            </li>
          );
        })}
      </ol>
    </div>
  );
}
