import { useCallback, useEffect, useMemo, useReducer, useState } from 'react';
import type { Scenario } from '../shared/contract.js';
import { predict } from '../shared/expected.js';
import { ControlPanel } from './components/ControlPanel.js';
import { FlowCanvas } from './components/flow/FlowCanvas.js';
import { Inspector } from './components/Inspector.js';
import { MatrixView } from './components/MatrixView.js';
import { ParityView } from './components/ParityView.js';
import { TopBar } from './components/TopBar.js';
import { AiDetectView } from './features/ai';
import { runOrder } from './lib/api.js';
import { applyTheme, readStoredTheme, storeTheme, type Theme } from './lib/theme.js';
import { reducer, sameRequest, sameScenario } from './state/scenario.js';
import { decodeHash, encodeHash, type TabId } from './state/url.js';
import { useRun, type Runner } from './state/useRun.js';

interface AppProps {
  /** Injected in tests; defaults to the real API client. */
  runner?: Runner;
}

function readHash(): string {
  return typeof window === 'undefined' ? '' : window.location.hash;
}

export function App({ runner = runOrder }: AppProps) {
  const [initial] = useState(() => decodeHash(readHash()));
  const [state, dispatch] = useReducer(reducer, initial.state);
  const [tab, setTab] = useState<TabId>(initial.tab);
  const [theme, setTheme] = useState<Theme>(readStoredTheme);
  const [replayKey, setReplayKey] = useState(0);
  const { lastRun, running, error, send } = useRun(runner);

  const expected = useMemo(() => predict(state.scenario, state.request), [state.scenario, state.request]);
  const runMatches =
    lastRun !== undefined && sameScenario(lastRun.scenario, state.scenario) && sameRequest(lastRun.request, state.request);
  const run = runMatches ? lastRun : undefined;

  // Theme
  useEffect(() => {
    applyTheme(theme);
    storeTheme(theme);
  }, [theme]);

  // State → URL hash (replace, so the back button isn't spammed).
  useEffect(() => {
    const next = encodeHash(state, tab);
    if (window.location.hash !== next) window.history.replaceState(null, '', next);
  }, [state, tab]);

  // URL hash → state, when someone pastes or edits a link.
  useEffect(() => {
    const onHash = () => {
      const decoded = decodeHash(window.location.hash);
      dispatch({ type: 'load', state: decoded.state });
      setTab(decoded.tab);
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  const sendCurrent = useCallback(() => {
    void send(state.scenario, state.request);
  }, [send, state.scenario, state.request]);

  // ⌘/Ctrl + Enter sends from anywhere on the Flow tab.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (tab === 'flow' && e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !running) {
        e.preventDefault();
        sendCurrent();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [tab, running, sendCurrent]);

  const openScenario = useCallback(
    (scenario: Scenario) => {
      dispatch({ type: 'load', state: { scenario, request: state.request } });
      setTab('flow');
      void send(scenario, state.request);
    },
    [send, state.request],
  );

  return (
    <div className="app">
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <TopBar tab={tab} onTab={setTab} theme={theme} onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))} />
      <main id="main" className="main" tabIndex={-1}>
        <div role="tabpanel" id={`app-panel-${tab}`} aria-labelledby={`app-tab-${tab}`} className="tabpanel">
          {tab === 'flow' && (
            <div className="flow-layout">
              <ControlPanel state={state} dispatch={dispatch} onSend={sendCurrent} running={running} />
              <section className="panel canvas-panel" aria-label="Request flow">
                <FlowCanvas
                  scenario={state.scenario}
                  request={state.request}
                  expected={expected}
                  run={run}
                  replayKey={replayKey}
                  onReplay={() => setReplayKey((k) => k + 1)}
                  theme={theme}
                />
              </section>
              <Inspector
                scenario={state.scenario}
                request={state.request}
                expected={expected}
                run={run}
                stale={lastRun !== undefined && !runMatches}
                running={running}
                error={error}
                onSend={sendCurrent}
              />
            </div>
          )}
          {tab === 'matrix' && (
            <MatrixView request={state.request} routing={state.scenario.routing} runner={runner} onOpen={openScenario} />
          )}
          {tab === 'parity' && <ParityView faults={state.scenario.faults} request={state.request} runner={runner} />}
          {tab === 'ai' && (
            <div className="page page--wide">
              <AiDetectView />
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
