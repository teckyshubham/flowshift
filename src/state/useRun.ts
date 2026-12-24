import { useCallback, useEffect, useRef, useState } from 'react';
import type { OrderRequest, Scenario } from '../../shared/contract.js';
import type { RunResult } from '../../shared/run.js';
import { runOrder } from '../lib/api.js';

export type Runner = (scenario: Scenario, request: OrderRequest, signal?: AbortSignal) => Promise<RunResult>;

export interface RunState {
  lastRun: RunResult | undefined;
  running: boolean;
  error: string | undefined;
  send: (scenario: Scenario, request: OrderRequest) => Promise<void>;
}

/** One in-flight order at a time; a new send aborts the previous one. */
export function useRun(runner: Runner = runOrder): RunState {
  const [lastRun, setLastRun] = useState<RunResult | undefined>(undefined);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const ctrl = useRef<AbortController | null>(null);

  useEffect(() => () => ctrl.current?.abort(), []);

  const send = useCallback(
    async (scenario: Scenario, request: OrderRequest) => {
      ctrl.current?.abort();
      const ac = new AbortController();
      ctrl.current = ac;
      setRunning(true);
      setError(undefined);
      try {
        const result = await runner(scenario, request, ac.signal);
        if (!ac.signal.aborted) setLastRun(result);
      } catch (err) {
        if (ac.signal.aborted) return;
        setError(err instanceof Error ? err.message : 'Request failed');
      } finally {
        if (ctrl.current === ac) setRunning(false);
      }
    },
    [runner],
  );

  return { lastRun, running, error, send };
}
