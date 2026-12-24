import {
  Background,
  BackgroundVariant,
  Panel,
  ReactFlow,
  ReactFlowProvider,
  useNodesInitialized,
  useReactFlow,
  type Edge,
  type Node,
} from '@xyflow/react';
import '@xyflow/react/dist/base.css';
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { POLICIES, SERVICES, type OrderRequest, type Scenario, type ServiceName } from '../../../shared/contract.js';
import type { ExpectedResult } from '../../../shared/expected.js';
import type { RunResult } from '../../../shared/run.js';
import { codeOf } from '../../lib/format.js';
import { serviceViewFromExpected, serviceViewFromTrace, type ServiceView } from '../../lib/flowModel.js';
import { statusTone, type Tone } from '../../lib/labels.js';
import { Playhead } from '../../lib/playhead.js';
import { buildReplay, simulateTrace } from '../../lib/timeline.js';
import type { Theme } from '../../lib/theme.js';
import { Icon } from '../Icons.js';
import { FlowContext, type CanvasMode, type FlowContextValue } from './context.js';
import { nodeTypes, type ClientNodeT, type GatewayNodeT, type ServiceNodeT } from './nodes.js';
import { edgeTypes, type PacketEdgeT } from './PacketEdge.js';

interface FlowCanvasProps {
  scenario: Scenario;
  request: OrderRequest;
  expected: ExpectedResult;
  /** The latest run, only when it matches the scenario on screen. */
  run: RunResult | undefined;
  /** Bump to replay the current run. */
  replayKey: number;
  onReplay: () => void;
  theme: Theme;
}

const POS: Record<'client' | 'gateway' | ServiceName, { x: number; y: number }> = {
  client: { x: 10, y: 0 },
  gateway: { x: 0, y: 236 },
  users: { x: 300, y: 40 },
  inventory: { x: 300, y: 236 },
  payments: { x: 300, y: 432 },
};

/** Room for the overlay panels (mode badge, legend). Pixels in React Flow 13. */
const FIT_PADDING = { top: 60, bottom: 64, left: 20, right: 24 };

/** Runs we've already animated, so switching tabs doesn't replay them. */
const animated = new WeakSet<RunResult>();

function serviceTone(service: ServiceName, view: ServiceView): Tone {
  if (!view.called || view.final === undefined) return 'neutral';
  if (view.final === 'ok') return view.attempts.length > 1 ? 'warn' : 'ok';
  return POLICIES[service].critical || view.final === 'business_error' ? 'danger' : 'warn';
}

function edgeNote(view: ServiceView): string | undefined {
  if (!view.called) return 'not called';
  const n = view.attempts.length;
  if (n > 1) return `↻ ${n} attempts`;
  return undefined;
}

function CanvasInner({ scenario, request, expected, run, replayKey, onReplay, theme }: FlowCanvasProps) {
  const playhead = useMemo(() => new Playhead(), []);
  const [preview, setPreview] = useState<{ key: string; n: number } | null>(null);
  const scenarioKey = JSON.stringify([scenario, request]);
  const previewActive = run === undefined && preview !== null && preview.key === scenarioKey;
  const mode: CanvasMode = run !== undefined ? 'run' : previewActive ? 'preview' : 'expected';

  const trace = useMemo(
    () => (run !== undefined ? run.trace : mode === 'preview' ? simulateTrace(scenario, request, expected) : undefined),
    [run, mode, scenario, request, expected],
  );
  const finalStatus = run?.status ?? expected.status;
  const finalDegraded = run !== undefined ? 'error' in run.body ? false : run.body.degraded.length > 0 : expected.degraded.length > 0;
  const finalTone = statusTone(finalStatus, finalDegraded);
  const plan = useMemo(() => (trace === undefined ? undefined : buildReplay(trace, finalTone)), [trace, finalTone]);

  // Animate a fresh run once; replay on demand.
  useEffect(() => {
    if (run === undefined || plan === undefined || animated.has(run)) return;
    animated.add(run);
    playhead.play(plan.durationMs);
  }, [run, plan, playhead]);
  const lastReplay = useRef(replayKey);
  useEffect(() => {
    if (replayKey === lastReplay.current) return;
    lastReplay.current = replayKey;
    if (plan !== undefined) playhead.play(plan.durationMs);
  }, [replayKey, plan, playhead]);
  const lastPreview = useRef(0);
  useEffect(() => {
    if (preview === null || preview.n === lastPreview.current || plan === undefined || mode !== 'preview') return;
    lastPreview.current = preview.n;
    playhead.play(plan.durationMs);
  }, [preview, plan, mode, playhead]);
  useEffect(() => () => playhead.stop(false), [playhead]);

  const t = useSyncExternalStore(playhead.subscribe, playhead.getTime, playhead.getTime);
  const playing = Number.isFinite(t);

  const views = useMemo(() => {
    const out = {} as Record<ServiceName, ServiceView>;
    for (const s of SERVICES) {
      out[s] =
        trace !== undefined && trace.spans.length > 0
          ? serviceViewFromTrace(s, trace)
          : serviceViewFromExpected(s, expected);
    }
    return out;
  }, [trace, expected]);

  const nodes = useMemo<Node[]>(() => {
    const body = run?.body;
    const client: ClientNodeT = {
      id: 'client',
      type: 'client',
      position: POS.client,
      data: {
        request,
        status: finalStatus,
        code: run !== undefined ? codeOf(body) : (expected.code ?? (expected.degraded.length > 0 ? 'CREATED · DEGRADED' : 'CREATED')),
        degraded: finalDegraded,
        ...(run === undefined ? {} : { roundTripMs: run.roundTripMs }),
      },
    };
    const gateway: GatewayNodeT = {
      id: 'gateway',
      type: 'gateway',
      position: POS.gateway,
      data: trace === undefined ? {} : { totalMs: trace.totalMs, requestId: trace.requestId },
    };
    const services: ServiceNodeT[] = SERVICES.map((s) => ({
      id: s,
      type: 'service',
      position: POS[s],
      data: { service: s, version: scenario.routing[s], fault: scenario.faults[s], view: views[s] },
    }));
    return [client, gateway, ...services];
  }, [run, request, finalStatus, finalDegraded, expected, trace, scenario, views]);

  const edges = useMemo<Edge[]>(() => {
    const clientEdge: PacketEdgeT = {
      id: 'e-client',
      source: 'client',
      target: 'gateway',
      type: 'packet',
      data: { key: 'client', called: true, finalTone, compensated: false },
    };
    const svc: PacketEdgeT[] = SERVICES.map((s) => {
      const note = edgeNote(views[s]);
      return {
        id: `e-${s}`,
        source: 'gateway',
        target: s,
        type: 'packet',
        data: {
          key: s,
          called: views[s].called,
          finalTone: serviceTone(s, views[s]),
          compensated: views[s].released,
          ...(note === undefined ? {} : { note }),
        },
      };
    });
    return [clientEdge, ...svc];
  }, [views, finalTone]);

  const ctx = useMemo<FlowContextValue>(() => ({ playhead, plan, mode }), [playhead, plan, mode]);
  const rf = useReactFlow();
  const initialized = useNodesInitialized();
  const wrap = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!initialized) return;
    void rf.fitView({ padding: FIT_PADDING, duration: 0 });
    const el = wrap.current;
    if (el === null || typeof ResizeObserver === 'undefined') return;
    let frame = 0;
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => void rf.fitView({ padding: FIT_PADDING, duration: 0 }));
    });
    ro.observe(el);
    return () => {
      cancelAnimationFrame(frame);
      ro.disconnect();
    };
  }, [rf, initialized]);

  const modeLabel =
    mode === 'expected' ? 'Expected flow' : mode === 'preview' ? 'Simulated replay of the prediction' : 'Live trace';

  return (
    <FlowContext.Provider value={ctx}>
      <div className={`canvas canvas--${mode}`} ref={wrap}>
        <ReactFlow
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          forceColorMode={theme}
          fitView
          fitViewOptions={{ padding: FIT_PADDING }}
          minZoom={0.3}
          maxZoom={1.8}
          nodesDraggable={false}
          nodesConnectable={false}
          elementsSelectable={false}
          nodesFocusable={false}
          edgesFocusable={false}
          zoomOnScroll={false}
          zoomOnDoubleClick={false}
          preventScrolling={false}
          proOptions={{ hideAttribution: true }}
          aria-label="Request flow diagram"
        >
          <Background variant={BackgroundVariant.Dots} gap={22} size={1.3} color="var(--bg-grid-strong)" />
          <Panel position="top-left">
            <div className={`canvas__mode canvas__mode--${mode}`}>
              <span className="canvas__mode-dot" aria-hidden="true" />
              {modeLabel}
              {playing && <span className="canvas__playing"> · replaying</span>}
            </div>
          </Panel>
          <Panel position="top-right">
            <div className="canvas__actions">
              {run !== undefined ? (
                <button type="button" className="btn-ghost" onClick={onReplay} disabled={playing}>
                  <Icon name="replay" size={14} /> Replay
                </button>
              ) : (
                <button
                  type="button"
                  className="btn-ghost"
                  disabled={playing}
                  onClick={() => setPreview((p) => ({ key: scenarioKey, n: (p?.n ?? 0) + 1 }))}
                  title="Animate the predicted flow using each upstream's typical latency"
                >
                  <Icon name="play" size={13} /> Preview flow
                </button>
              )}
            </div>
          </Panel>
          <Panel position="bottom-left">
            <ul className="legend" aria-label="Legend">
              <li><span className="legend__sw legend__sw--ok" />OK</li>
              <li><span className="legend__sw legend__sw--warn" />Retry / degraded</li>
              <li><span className="legend__sw legend__sw--danger" />Failure</li>
              <li><span className="legend__sw legend__sw--compensate legend__sw--dashed" />Compensation</li>
            </ul>
          </Panel>
          <Panel position="bottom-right">
            <div className="zoom" role="group" aria-label="Zoom">
              <button type="button" className="zoom__btn" aria-label="Zoom in" onClick={() => void rf.zoomIn()}>+</button>
              <button type="button" className="zoom__btn" aria-label="Zoom out" onClick={() => void rf.zoomOut()}>−</button>
              <button type="button" className="zoom__btn" aria-label="Fit to view" onClick={() => void rf.fitView({ padding: FIT_PADDING, duration: 250 })}>
                ⤢
              </button>
            </div>
          </Panel>
        </ReactFlow>
      </div>
    </FlowContext.Provider>
  );
}

export function FlowCanvas(props: FlowCanvasProps) {
  return (
    <ReactFlowProvider>
      <CanvasInner {...props} />
    </ReactFlowProvider>
  );
}
