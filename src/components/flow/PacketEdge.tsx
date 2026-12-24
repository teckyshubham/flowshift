import type { Edge, EdgeProps } from '@xyflow/react';
import type { Tone } from '../../lib/labels.js';
import { cubicPath, easeInOut, pointOnCubic, type EdgeKey, type Packet, type Point } from '../../lib/timeline.js';
import { useFlow, usePlayheadTime } from './context.js';

export type PacketEdgeData = {
  key: EdgeKey;
  /** The gateway calls this upstream at all (in the shown scenario). */
  called: boolean;
  /** Tone of the edge once everything on it has finished. */
  finalTone: Tone;
  /** Saga compensation happens on this edge. */
  compensated: boolean;
  /** Short note shown on the edge in expected mode, e.g. "↻ 3 attempts". */
  note?: string;
};
export type PacketEdgeT = Edge<PacketEdgeData, 'packet'>;

const COMP_OFFSET = 14;

function lastSettledTone(packets: Packet[], t: number): Tone | undefined {
  let tone: Tone | undefined;
  let at = -1;
  for (const p of packets) {
    if (p.direction === 'back' && p.end <= t && p.end > at) {
      tone = p.tone;
      at = p.end;
    }
  }
  return tone;
}

export function PacketEdge({ id, sourceX, sourceY, targetX, targetY, data }: EdgeProps<PacketEdgeT>) {
  const { plan, mode } = useFlow();
  const t = usePlayheadTime();
  if (data === undefined) return null;
  const s: Point = { x: sourceX, y: sourceY };
  const e: Point = { x: targetX, y: targetY };
  const cs: Point = { x: sourceX, y: sourceY + COMP_OFFSET };
  const ce: Point = { x: targetX, y: targetY + COMP_OFFSET };
  const main = cubicPath(s, e);
  const comp = cubicPath(cs, ce);

  const mine = plan?.packets.filter((p) => p.edge === data.key) ?? [];
  const playing = plan !== undefined && Number.isFinite(t);
  const hasStarted = !playing || mine.some((p) => p.start <= t);
  const tone: Tone | 'idle' =
    mode === 'expected' || !playing
      ? data.called
        ? data.finalTone
        : 'idle'
      : (lastSettledTone(mine, t) ?? (hasStarted ? 'neutral' : 'idle'));

  const inFlight = playing ? mine.filter((p) => t >= p.start && t <= p.end) : [];
  const attemptOf = (p: Packet): number =>
    plan?.windows.find((w) => w.spanId === p.spanId)?.attempt ?? 1;
  const retryPacket = inFlight.find((p) => p.kind === 'request' && attemptOf(p) > 1);
  const compVisible =
    data.compensated && (mode === 'expected' || !playing || mine.some((p) => p.kind === 'compensate' && p.start <= t));
  const mid = pointOnCubic(s, e, 0.5);

  return (
    <g className={`pedge pedge--${tone}${mode === 'expected' ? ' pedge--expected' : ''}${data.called ? '' : ' pedge--skipped'}`} data-edge={id}>
      <path d={main} className="pedge__halo" />
      <path d={main} className="pedge__line" />
      {compVisible && (
        <g className={`pedge__comp${mode === 'expected' ? ' is-ghost' : ''}`}>
          <path d={comp} />
          {(mode === 'expected' || !playing) && (
            <text x={(cs.x + ce.x) / 2} y={(cs.y + ce.y) / 2 + 20} textAnchor="middle" className="pedge__label pedge__label--comp">
              ↺ release stock
            </text>
          )}
        </g>
      )}
      {mode === 'expected' && data.note !== undefined && (
        <text x={mid.x} y={mid.y - 10} textAnchor="middle" className="pedge__label">
          {data.note}
        </text>
      )}
      {retryPacket !== undefined && (
        <text x={mid.x} y={mid.y - 12} textAnchor="middle" className="pedge__label pedge__label--retry">
          ↻ retry #{attemptOf(retryPacket) - 1}
        </text>
      )}
      {inFlight.map((p) => {
        const progress = easeInOut((t - p.start) / Math.max(1, p.end - p.start));
        const comp = p.kind === 'compensate';
        const [a, b] = comp ? [cs, ce] : [s, e];
        if (p.kind === 'timeout') {
          // The gateway gave up: a red ring expands at the gateway end of the edge.
          return (
            <g key={p.id} className="packet packet--danger">
              <circle cx={a.x} cy={a.y} r={4 + progress * 14} className="packet__ring" style={{ opacity: 1 - progress }} />
              <text x={(a.x + b.x) / 2} y={(a.y + b.y) / 2 - 12} textAnchor="middle" className="pedge__label pedge__label--danger">
                ✕ timeout
              </text>
            </g>
          );
        }
        const u = p.direction === 'forward' ? progress : 1 - progress;
        const trail = [0.08, 0.16].map((lag) => {
          const lu = p.direction === 'forward' ? Math.max(0, progress - lag) : Math.min(1, 1 - progress + lag);
          return pointOnCubic(a, b, lu);
        });
        const pt = pointOnCubic(a, b, u);
        return (
          <g key={p.id} className={`packet packet--${p.tone}`}>
            {trail.map((tp, i) => (
              <circle key={i} cx={tp.x} cy={tp.y} r={4 - i * 1.2} className="packet__trail" style={{ opacity: 0.45 - i * 0.18 }} />
            ))}
            <circle cx={pt.x} cy={pt.y} r={6.5} className="packet__core" />
          </g>
        );
      })}
    </g>
  );
}

export const edgeTypes = { packet: PacketEdge };
