/**
 * Pure layout: DetectResult → React Flow nodes/edges in call order.
 * 'LR' (left → right) on wide screens, 'TB' (top → bottom) on phones.
 */
import type { Edge, Node } from '@xyflow/react';
import type { DetectResult, DetectStep } from '../../../shared/ai.js';

export const COLUMN_GAP = 320;
export const ROW_GAP = 130;
export type FlowDirection = 'LR' | 'TB';

export type ClientNodeData = { label: string; direction: FlowDirection };
export type EntryNodeData = { label: string; method: string; path: string; direction: FlowDirection };
export type StepNodeData = { label: string; step: DetectStep; order: number; failureCount: number; direction: FlowDirection };

export type AiNode =
  | Node<ClientNodeData, 'aiClient'>
  | Node<EntryNodeData, 'aiEntry'>
  | Node<StepNodeData, 'aiStep'>;

export function edgeLabel(step: DetectStep): string {
  const retries = step.retries === 0 ? 'no retry' : `${step.retries} ${step.retries === 1 ? 'retry' : 'retries'}`;
  return `${step.timeoutMs} ms · ${retries}`;
}

export function buildFlowGraph(result: DetectResult, direction: FlowDirection = 'LR'): { nodes: AiNode[]; edges: Edge[] } {
  const lr = direction === 'LR';
  const nodes: AiNode[] = [
    { id: 'client', type: 'aiClient', position: lr ? { x: 0, y: 18 } : { x: 60, y: 0 }, data: { label: 'Client', direction } },
    {
      id: 'entry',
      type: 'aiEntry',
      position: lr ? { x: 140, y: 6 } : { x: 30, y: ROW_GAP * 0.8 },
      data: { label: `${result.entrypoint.method} ${result.entrypoint.path}`, ...result.entrypoint, direction },
    },
  ];
  const edges: Edge[] = [
    { id: 'e-client-entry', source: 'client', target: 'entry', animated: true, className: 'ai-edge ai-edge--entry' },
  ];

  let prev = 'entry';
  result.steps.forEach((step, i) => {
    const id = `step-${i}`;
    nodes.push({
      id,
      type: 'aiStep',
      position: lr ? { x: 150 + COLUMN_GAP + i * COLUMN_GAP, y: 0 } : { x: 0, y: ROW_GAP * (2 + i) },
      data: {
        direction,
        label: step.name,
        step,
        order: i + 1,
        failureCount: result.failures.filter((f) => f.stepId === step.id).length,
      },
    });
    edges.push({
      id: `e-${prev}-${id}`,
      source: prev,
      target: id,
      label: edgeLabel(step),
      animated: step.critical,
      className: step.critical ? 'ai-edge ai-edge--critical' : 'ai-edge ai-edge--optional',
    });
    prev = id;
  });
  return { nodes, edges };
}
