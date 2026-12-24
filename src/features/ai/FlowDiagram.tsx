import { useMemo, useSyncExternalStore } from 'react';
import { Background, Handle, Position, ReactFlow, type NodeProps, type NodeTypes } from '@xyflow/react';
import '@xyflow/react/dist/base.css';
import type { DetectResult, StepKind } from '../../../shared/ai.js';
import { ROW_GAP, buildFlowGraph, type AiNode, type FlowDirection } from './graph.js';

const KIND_ICON: Record<StepKind, string> = {
  http: 'M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18M12 3a9 9 0 1 1 0 18a9 9 0 0 1 0-18',
  database: 'M4 6c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3zm0 0v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3',
  queue: 'M4 7h16M4 12h16M4 17h10',
  cache: 'M13 2 4 14h7l-1 8 9-12h-7z',
  other: 'M12 8a4 4 0 1 1 0 8a4 4 0 0 1 0-8z',
};

export function KindIcon({ kind }: { kind: StepKind }) {
  return (
    <svg className="ai-kind-icon" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true">
      <path d={KIND_ICON[kind]} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

const inPos = (d: FlowDirection) => (d === 'LR' ? Position.Left : Position.Top);
const outPos = (d: FlowDirection) => (d === 'LR' ? Position.Right : Position.Bottom);

function ClientNode({ data }: NodeProps<Extract<AiNode, { type: 'aiClient' }>>) {
  return (
    <div className="ai-node ai-node--client">
      <span className="ai-node__avatar" aria-hidden="true">
        <svg viewBox="0 0 24 24" width="18" height="18">
          <path d="M5 4h14v12H5zM9 20h6M12 16v4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
        </svg>
      </span>
      {data.label}
      <Handle type="source" position={outPos(data.direction)} isConnectable={false} />
    </div>
  );
}

function EntryNode({ data }: NodeProps<Extract<AiNode, { type: 'aiEntry' }>>) {
  return (
    <div className="ai-node ai-node--entry">
      <Handle type="target" position={inPos(data.direction)} isConnectable={false} />
      <span className="ai-node__eyebrow">Entry endpoint</span>
      <span className="ai-node__route">
        <span className="ai-method">{data.method}</span>
        <code>{data.path}</code>
      </span>
      <Handle type="source" position={outPos(data.direction)} isConnectable={false} />
    </div>
  );
}

function StepNode({ data }: NodeProps<Extract<AiNode, { type: 'aiStep' }>>) {
  const { step } = data;
  return (
    <div className={`ai-node ai-node--step ${step.critical ? 'is-critical' : 'is-optional'}`}>
      <Handle type="target" position={inPos(data.direction)} isConnectable={false} />
      <div className="ai-node__head">
        <span className="ai-node__order">{data.order}</span>
        <KindIcon kind={step.kind} />
        <strong className="ai-node__name">{step.name}</strong>
      </div>
      <code className="ai-node__target" title={step.target}>
        {step.method ? `${step.method} ` : ''}
        {step.target}
      </code>
      <div className="ai-node__tags">
        <span className={`ai-tag ${step.critical ? 'ai-tag--danger' : 'ai-tag--ok'}`}>{step.critical ? 'Critical' : 'Can degrade'}</span>
        {!step.idempotent && <span className="ai-tag ai-tag--warn">Not idempotent</span>}
      </div>
      <Handle type="source" position={outPos(data.direction)} isConnectable={false} />
    </div>
  );
}

const nodeTypes: NodeTypes = { aiClient: ClientNode, aiEntry: EntryNode, aiStep: StepNode };

const NARROW_QUERY = '(max-width: 640px)';
function subscribeNarrow(onChange: () => void): () => void {
  if (typeof window === 'undefined' || !window.matchMedia) return () => undefined;
  const mql = window.matchMedia(NARROW_QUERY);
  mql.addEventListener('change', onChange);
  return () => mql.removeEventListener('change', onChange);
}
const isNarrow = () => typeof window !== 'undefined' && !!window.matchMedia && window.matchMedia(NARROW_QUERY).matches;

export function FlowDiagram({ result }: { result: DetectResult }) {
  const narrow = useSyncExternalStore(subscribeNarrow, isNarrow, () => false);
  const direction: FlowDirection = narrow ? 'TB' : 'LR';
  const { nodes, edges } = useMemo(() => buildFlowGraph(result, direction), [result, direction]);
  return (
    <>
      <div
        key={direction}
        className={`ai-flow ai-flow--${direction}`}
        style={narrow ? { height: ROW_GAP * (result.steps.length + 2) + 24 } : undefined}
        role="img"
        aria-label={`Request flow: client calls ${result.entrypoint.method} ${result.entrypoint.path}, then ${result.steps
          .map((s) => `${s.name} (${s.critical ? 'critical' : 'non-critical'})`)
          .join(', then ')}.`}
      >
        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          fitView
          fitViewOptions={{ padding: narrow ? 0.06 : 0.16, maxZoom: 1 }}
          minZoom={0.25}
          maxZoom={1.5}
          panOnDrag={!narrow}
          zoomOnPinch={!narrow}
          zoomOnDoubleClick={false}
          nodesDraggable={false}
          nodesConnectable={false}
          elementsSelectable={false}
          panOnScroll={false}
          zoomOnScroll={false}
          preventScrolling={false}
        >
          <Background gap={22} size={1} />
        </ReactFlow>
      </div>
      <ul className="ai-legend" aria-hidden="true">
        <li>
          <span className="ai-legend__dot ai-legend__dot--danger" />
          Critical · failure fails the request
        </li>
        <li>
          <span className="ai-legend__dot ai-legend__dot--ok" />
          Can degrade · fallback
        </li>
        <li>
          <span className="ai-legend__dot ai-legend__dot--warn" />
          Not idempotent · never retried
        </li>
        <li>
          <span className="ai-legend__edge" />
          Edge label: timeout · retries
        </li>
      </ul>
    </>
  );
}
