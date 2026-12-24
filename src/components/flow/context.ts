import { createContext, useContext, useSyncExternalStore } from 'react';
import { Playhead } from '../../lib/playhead.js';
import type { ReplayPlan } from '../../lib/timeline.js';

export type CanvasMode = 'expected' | 'run' | 'preview';

export interface FlowContextValue {
  playhead: Playhead;
  plan: ReplayPlan | undefined;
  mode: CanvasMode;
}

export const FlowContext = createContext<FlowContextValue>({
  playhead: new Playhead(),
  plan: undefined,
  mode: 'expected',
});

export function useFlow(): FlowContextValue {
  return useContext(FlowContext);
}

/** Current replay time (Infinity when idle). */
export function usePlayheadTime(): number {
  const { playhead } = useFlow();
  return useSyncExternalStore(playhead.subscribe, playhead.getTime, playhead.getTime);
}
