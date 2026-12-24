import { FAULTS, POLICIES, VERSIONS, type Fault, type ServiceName, type Version } from '../../shared/contract.js';
import { faultMeta, SERVICE_BLURB, VERSION_LABEL } from '../lib/labels.js';
import { Icon } from './Icons.js';
import { Badge } from './StatusPill.js';

interface ServiceCardProps {
  service: ServiceName;
  version: Version;
  fault: Fault;
  onVersion: (v: Version) => void;
  onFault: (f: Fault) => void;
}

const SHORT: Partial<Record<Fault, string>> = { error500: '500', error503: '503', flaky: 'Flaky' };

export function ServiceCard({ service, version, fault, onVersion, onFault }: ServiceCardProps) {
  const policy = POLICIES[service];
  const meta = faultMeta(fault, service);
  return (
    <section className={`svc-card svc-card--${version}${fault === 'none' ? '' : ' svc-card--faulty'}`} aria-labelledby={`svc-${service}-title`}>
      <header className="svc-card__head">
        <span className={`svc-card__icon svc-card__icon--${version}`}>
          <Icon name={service} size={16} />
        </span>
        <div className="svc-card__titles">
          <h3 id={`svc-${service}-title`} className="svc-card__title">{policy.label}</h3>
          <p className="svc-card__blurb">{SERVICE_BLURB[service]}</p>
        </div>
        <fieldset className="segmented" aria-label={`${policy.label} version`}>
          <legend className="sr-only">{policy.label} version</legend>
          {VERSIONS.map((v) => (
            <label key={v} className={`segmented__opt segmented__opt--${v}${v === version ? ' is-on' : ''}`} title={VERSION_LABEL[v].long}>
              <input
                type="radio"
                className="sr-only"
                name={`version-${service}`}
                value={v}
                checked={v === version}
                onChange={() => onVersion(v)}
                aria-label={`${policy.label}: ${VERSION_LABEL[v].long}`}
              />
              <span>{VERSION_LABEL[v].short}</span>
              <span className="segmented__long">{v === 'legacy' ? 'Legacy' : 'New'}</span>
            </label>
          ))}
        </fieldset>
      </header>

      <div className="svc-card__badges">
        <Badge tone={policy.critical ? 'danger' : 'neutral'} title={policy.critical ? 'A failure fails the order' : 'A failure falls back and degrades'}>
          {policy.critical ? 'Critical' : 'Non-critical'}
        </Badge>
        <Badge tone="neutral" title={policy.idempotent ? 'Safe to call twice, so failures are retried' : 'Not idempotent: never retried'}>
          <Icon name="retry" size={11} /> {policy.maxRetries === 0 ? 'No retries' : `${policy.maxRetries} ${policy.maxRetries === 1 ? 'retry' : 'retries'}`}
        </Badge>
        <Badge tone="neutral" title="Per-attempt timeout budget">
          <Icon name="clock" size={11} /> {policy.timeoutMs} ms
        </Badge>
      </div>

      <fieldset className="chips" aria-describedby={`svc-${service}-hint`}>
        <legend className="chips__legend">Inject fault</legend>
        {FAULTS.map((f) => {
          const m = faultMeta(f, service);
          const on = f === fault;
          return (
            <label key={f} className={`chip chip--${f === 'none' ? 'ok' : f === 'latency' || f === 'flaky' ? 'warn' : 'danger'}${on ? ' is-on' : ''}`} title={m.hint}>
              <input
                type="radio"
                className="sr-only"
                name={`fault-${service}`}
                value={f}
                checked={on}
                onChange={() => onFault(f)}
                aria-label={`${policy.label}: ${m.label}`}
              />
              {SHORT[f] ?? m.label}
            </label>
          );
        })}
      </fieldset>
      <p id={`svc-${service}-hint`} className={`svc-card__hint${fault === 'none' ? '' : ' is-faulty'}`}>
        <Icon name={fault === 'none' ? 'check' : 'bolt'} size={12} />
        <span>
          <strong>{meta.label}.</strong> {meta.hint}
        </span>
      </p>
    </section>
  );
}
