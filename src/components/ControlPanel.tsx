import type { Dispatch } from 'react';
import { SERVICES } from '../../shared/contract.js';
import { matchPreset, migratedCount, PRESETS, type Action, type AppState } from '../state/scenario.js';
import { Icon } from './Icons.js';
import { RequestForm } from './RequestForm.js';
import { ServiceCard } from './ServiceCard.js';

interface ControlPanelProps {
  state: AppState;
  dispatch: Dispatch<Action>;
  onSend: () => void;
  running: boolean;
}

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

export function ControlPanel({ state, dispatch, onSend, running }: ControlPanelProps) {
  const { scenario, request } = state;
  const migrated = migratedCount(scenario);
  const active = matchPreset(scenario);
  return (
    <aside className="panel controls" aria-label="Scenario controls">
      <div className="controls__scroll">
        <section className="block" aria-labelledby="presets-title">
          <h2 id="presets-title" className="block__title">Scenarios</h2>
          <div className="presets">
            {PRESETS.map((p) => (
              <button
                key={p.id}
                type="button"
                className={`preset preset--${p.tone}${active === p.id ? ' is-on' : ''}`}
                aria-pressed={active === p.id}
                title={p.blurb}
                onClick={() => dispatch({ type: 'applyPreset', id: p.id })}
              >
                <span className="preset__dot" aria-hidden="true" />
                <span className="preset__name">{p.name}</span>
              </button>
            ))}
          </div>
        </section>

        <section className="block migration" aria-labelledby="migration-title">
          <div className="migration__head">
            <h2 id="migration-title" className="block__title">Migration progress</h2>
            <span className="migration__count">
              <strong>{migrated}</strong>/3 on v2
            </span>
          </div>
          <div
            className="migration__bar"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={3}
            aria-valuenow={migrated}
            aria-label="Upstreams migrated to v2"
          >
            {SERVICES.map((s) => (
              <span key={s} className={`migration__seg${scenario.routing[s] === 'new' ? ' is-new' : ''}`} />
            ))}
          </div>
          <div className="migration__actions">
            <button type="button" className="link-btn link-btn--legacy" onClick={() => dispatch({ type: 'migrateAll', version: 'legacy' })}>
              All on v1
            </button>
            <button type="button" className="link-btn link-btn--new" onClick={() => dispatch({ type: 'migrateAll', version: 'new' })}>
              Migrate all to v2 <Icon name="arrow" size={12} />
            </button>
          </div>
        </section>

        <section className="block" aria-labelledby="upstreams-title">
          <h2 id="upstreams-title" className="block__title">Upstream services</h2>
          <div className="svc-list">
            {SERVICES.map((s) => (
              <ServiceCard
                key={s}
                service={s}
                version={scenario.routing[s]}
                fault={scenario.faults[s]}
                onVersion={(version) => dispatch({ type: 'setVersion', service: s, version })}
                onFault={(fault) => dispatch({ type: 'setFault', service: s, fault })}
              />
            ))}
          </div>
        </section>

        <section className="block" aria-labelledby="request-title">
          <h2 id="request-title" className="block__title">Request · POST /api/orders</h2>
          <RequestForm request={request} onChange={(patch) => dispatch({ type: 'setRequest', patch })} />
        </section>
      </div>
      <div className="controls__footer">
        <button type="button" className="btn-primary" onClick={onSend} disabled={running} aria-busy={running}>
          {running ? <span className="spinner" aria-hidden="true" /> : <Icon name="send" size={16} />}
          <span>{running ? 'Sending…' : 'Send request'}</span>
          <kbd className="kbd" aria-label={isMac ? 'Command Enter' : 'Control Enter'}>
            {isMac ? '⌘' : 'Ctrl'} ↵
          </kbd>
        </button>
      </div>
    </aside>
  );
}
