import { Handle, Position, type Node, type NodeProps } from '@xyflow/react';
import { POLICIES, type Fault, type OrderRequest, type ServiceName, type Version } from '../../../shared/contract.js';
import { formatMs } from '../../lib/format.js';
import type { ServiceView, AttemptView } from '../../lib/flowModel.js';
import { faultMeta, OP_LABEL, OUTCOME_LABEL, PRIMARY_OP_LABEL, VERSION_LABEL } from '../../lib/labels.js';
import { isGatewayActive, isServiceActive } from '../../lib/timeline.js';
import { Icon } from '../Icons.js';
import { nodeVerdict } from '../../lib/flowModel.js';
import { StatusPill } from '../StatusPill.js';
import { useFlow, usePlayheadTime } from './context.js';

export type ClientNodeData = {
  request: OrderRequest;
  status?: number;
  code?: string;
  degraded: boolean;
  roundTripMs?: number;
};
export type GatewayNodeData = { totalMs?: number; requestId?: string };
export type ServiceNodeData = {
  service: ServiceName;
  version: Version;
  fault: Fault;
  view: ServiceView;
};

export type ClientNodeT = Node<ClientNodeData, 'client'>;
export type GatewayNodeT = Node<GatewayNodeData, 'gateway'>;
export type ServiceNodeT = Node<ServiceNodeData, 'service'>;

export function ClientNode({ data }: NodeProps<ClientNodeT>) {
  const { plan, mode } = useFlow();
  const t = usePlayheadTime();
  const done = plan === undefined || t >= plan.durationMs;
  const sending = plan !== undefined && t < (plan.packets[0]?.end ?? 0);
  return (
    <div className={`fnode fnode--client${sending ? ' is-active' : ''}`}>
      <div className="fnode__head">
        <span className="fnode__icon"><Icon name="client" size={15} /></span>
        <span className="fnode__title">Client</span>
      </div>
      <code className="fnode__path">POST /api/orders</code>
      <div className="fnode__meta">
        {data.request.userId} · {data.request.sku.replace('SKU-', '').toLowerCase()} × {data.request.quantity}
      </div>
      <div className="fnode__result" aria-hidden={!done}>
        {mode !== 'expected' && done && data.status !== undefined ? (
          <StatusPill status={data.status} code={data.code} degraded={data.degraded} size="sm" />
        ) : mode === 'expected' ? (
          <span className="fnode__hint">Waiting to send</span>
        ) : (
          <span className="fnode__hint">Waiting for response…</span>
        )}
      </div>
      <Handle type="source" position={Position.Bottom} isConnectable={false} />
    </div>
  );
}

export function GatewayNode({ data }: NodeProps<GatewayNodeT>) {
  const { plan, mode } = useFlow();
  const t = usePlayheadTime();
  const active = plan !== undefined && isGatewayActive(plan, t);
  return (
    <div className={`fnode fnode--gateway${active ? ' is-active' : ''}`}>
      <Handle type="target" position={Position.Top} isConnectable={false} />
      <div className="fnode__head">
        <span className="fnode__icon fnode__icon--accent"><Icon name="gateway" size={15} /></span>
        <span className="fnode__title">API Gateway</span>
      </div>
      <ul className="fnode__caps" aria-label="Gateway responsibilities">
        <li>Adapters v1 ⇄ v2</li>
        <li>Retries · timeouts</li>
        <li>Fallback · saga</li>
      </ul>
      <div className="fnode__meta">
        {mode === 'expected'
          ? 'Expected flow shown'
          : plan !== undefined && Number.isFinite(t) && t < (plan.packets[0]?.end ?? 0)
            ? 'Receiving request…'
            : active
            ? 'Orchestrating…'
            : data.totalMs !== undefined
              ? `${mode === 'preview' ? '≈ ' : ''}${formatMs(data.totalMs)} in gateway`
              : ''}
      </div>
      <Handle type="source" position={Position.Right} isConnectable={false} />
    </div>
  );
}

function AttemptDot({ a, ghost }: { a: AttemptView; ghost: boolean }) {
  const kind = a.outcome === 'ok' ? 'ok' : a.retried ? 'retry' : 'fail';
  const icon = kind === 'ok' ? 'check' : kind === 'retry' ? 'retry' : 'x';
  const label = `Attempt ${a.attempt}: ${OUTCOME_LABEL[a.outcome]}${a.durationMs === undefined ? '' : ` in ${formatMs(a.durationMs)}`}${a.retried ? ', retried' : ''}`;
  return (
    <li className={`dot dot--${kind}${ghost ? ' dot--ghost' : ''}`} title={label} aria-label={label}>
      <Icon name={icon} size={10} />
      <span className="dot__n">{a.attempt}</span>
    </li>
  );
}

export function ServiceNode({ data }: NodeProps<ServiceNodeT>) {
  const { plan, mode } = useFlow();
  const t = usePlayheadTime();
  const { service, version, fault, view } = data;
  const policy = POLICIES[service];
  const active = plan !== undefined && isServiceActive(plan, service, t);
  const revealed = (spanId: string | undefined): boolean => {
    if (plan === undefined || spanId === undefined || !Number.isFinite(t)) return true;
    const w = plan.windows.find((x) => x.spanId === spanId);
    return w === undefined || t >= w.to;
  };
  const shown = view.attempts.filter((a) => revealed(a.spanId));
  const ghost = mode === 'expected';
  const releasedShown = view.released && revealed(view.releaseSpanId);
  const allRevealed = shown.length === view.attempts.length;
  const fm = faultMeta(fault, service);
  const verdict = nodeVerdict(view, policy.critical);
  return (
    <div
      className={`fnode fnode--service fnode--${version}${active ? ' is-active' : ''}${view.called ? '' : ' is-skipped'}${
        allRevealed && mode !== 'expected' && verdict !== undefined && verdict !== 'ok' ? ` is-${verdict}` : ''
      }`}
    >
      <Handle type="target" position={Position.Left} isConnectable={false} />
      <div className="fnode__head">
        <span className={`fnode__icon fnode__icon--${version}`}><Icon name={service} size={15} /></span>
        <span className="fnode__title">{policy.label}</span>
        <span className={`fnode__crit${policy.critical ? ' is-critical' : ''}`}>{policy.critical ? 'Critical' : 'Non-critical'}</span>
      </div>
      <div className="lanes" role="group" aria-label={`${policy.label} routed to ${VERSION_LABEL[version].long}`}>
        {(['legacy', 'new'] as const).map((v) => (
          <div key={v} className={`lane lane--${v}${v === version ? ' is-routed' : ''}`}>
            <span className="lane__tag">{VERSION_LABEL[v].short}</span>
            <span className="lane__name">{v === 'legacy' ? 'Legacy' : 'New'}</span>
            {v === version && <span className="lane__live" aria-label="routed">●</span>}
          </div>
        ))}
      </div>
      <div className={`fnode__fault${fault === 'none' ? '' : ' is-faulty'}`} title={fm.hint}>
        <Icon name={fault === 'none' ? 'check' : 'bolt'} size={11} />
        {fault === 'none' ? 'Healthy' : fm.label}
        <span className="fnode__op">{PRIMARY_OP_LABEL[service]}</span>
      </div>
      <div className="fnode__attempts">
        {!view.called ? (
          <span className="fnode__hint">Not called</span>
        ) : (
          <>
            <ul className="dots" aria-label={ghost ? 'Expected attempts' : 'Attempts'}>
              {shown.map((a) => (
                <AttemptDot key={a.attempt} a={a} ghost={ghost} />
              ))}
              {releasedShown && (
                <li className={`dot dot--compensate${ghost ? ' dot--ghost' : ''}`} title={OP_LABEL.release} aria-label={OP_LABEL.release}>
                  <Icon name="undo" size={10} />
                </li>
              )}
            </ul>
            <span className="fnode__lat">
              {ghost ? 'expected' : allRevealed && view.totalMs !== undefined ? `${mode === 'preview' ? '≈ ' : ''}${formatMs(view.totalMs)}` : active ? '…' : ''}
            </span>
          </>
        )}
      </div>
    </div>
  );
}

export const nodeTypes = { client: ClientNode, gateway: GatewayNode, service: ServiceNode };
