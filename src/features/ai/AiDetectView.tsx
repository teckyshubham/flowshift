import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react';
import { DETECT_INPUT_MAX, type AiErrorInfo, type DetectResponse } from '../../../shared/ai.js';
import { detectFlow } from './client.js';
import { FlowDiagram } from './FlowDiagram.js';
import { ChecksList, ErrorCard, FailureTable, NotConfiguredCard, Skeleton } from './parts.js';
import { SAMPLES } from './samples.js';
import './ai.css';

type ViewState =
  | { kind: 'idle' }
  | { kind: 'loading' }
  | { kind: 'result'; data: DetectResponse }
  | { kind: 'error'; error: AiErrorInfo };

const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

export function AiDetectView() {
  const [input, setInput] = useState('');
  const [state, setState] = useState<ViewState>({ kind: 'idle' });
  const abortRef = useRef<AbortController | null>(null);
  const textareaId = useId();
  const counterId = useId();
  const resultsId = useId();

  useEffect(() => () => abortRef.current?.abort(), []);

  const length = input.length;
  const tooLong = length > DETECT_INPUT_MAX;
  const canSubmit = input.trim().length > 0 && !tooLong && state.kind !== 'loading';

  async function submit() {
    if (!canSubmit) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setState({ kind: 'loading' });
    try {
      const res = await detectFlow(input, controller.signal);
      if (controller.signal.aborted) return;
      setState(res.ok ? { kind: 'result', data: res.data } : { kind: 'error', error: res.error });
    } catch {
      // aborted: a newer request or unmount owns the state now
    }
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      void submit();
    }
  }

  return (
    <div className="ai-detect">
      <section className="ai-card ai-editor" aria-labelledby={`${textareaId}-title`}>
        <header className="ai-editor__head">
          <span className="ai-sparkle" aria-hidden="true">✦</span>
          <div>
            <h2 id={`${textareaId}-title`} className="ai-h2">
              Detect a flow with AI
            </h2>
            <p className="ai-muted">Paste any API and get its upstream calls and the right response for every failure.</p>
          </div>
        </header>

        <label htmlFor={textareaId} className="ai-label">
          Paste API code, an OpenAPI spec, a cURL or describe your flow in plain English
        </label>
        <textarea
          id={textareaId}
          className="ai-textarea"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={onKeyDown}
          spellCheck={false}
          placeholder={'app.post("/api/checkout", async (req, res) => {\n  const user = await users.get(id);\n  …'}
          aria-describedby={counterId}
          aria-invalid={tooLong}
        />

        <div className="ai-editor__meta">
          <div className="ai-samples" role="group" aria-label="Load an example">
            <span className="ai-small ai-muted">Try:</span>
            {SAMPLES.map((s) => (
              <button key={s.id} type="button" className="ai-sample" title={s.hint} onClick={() => setInput(s.input)}>
                {s.label}
              </button>
            ))}
          </div>
          <span id={counterId} className={`ai-counter ${tooLong ? 'is-over' : ''}`}>
            {length.toLocaleString('en-US')} / {DETECT_INPUT_MAX.toLocaleString('en-US')}
          </span>
        </div>

        <div className="ai-editor__actions">
          <button type="button" className="ai-btn ai-btn--primary" onClick={() => void submit()} disabled={!canSubmit} aria-controls={resultsId}>
            {state.kind === 'loading' ? (
              <>
                <span className="ai-spinner" aria-hidden="true" /> Detecting…
              </>
            ) : (
              <>Detect flow &amp; failures</>
            )}
          </button>
          <kbd className="ai-kbd" aria-label={isMac ? 'Command Enter' : 'Control Enter'}>
            {isMac ? '⌘' : 'Ctrl'} ↵
          </kbd>
          {input && state.kind !== 'loading' && (
            <button type="button" className="ai-btn ai-btn--ghost" onClick={() => setInput('')}>
              Clear
            </button>
          )}
        </div>
      </section>

      <div id={resultsId} className="ai-results" aria-live="polite">
        {state.kind === 'idle' && <IdleState />}
        {state.kind === 'loading' && <Skeleton label="Detecting the flow and its failure responses…" />}
        {state.kind === 'error' &&
          (state.error.code === 'AI_NOT_CONFIGURED' ? <NotConfiguredCard /> : <ErrorCard error={state.error} onRetry={() => void submit()} />)}
        {state.kind === 'result' && <DetectResultView data={state.data} />}
      </div>
    </div>
  );
}

function IdleState() {
  return (
    <section className="ai-card ai-idle">
      <svg className="ai-idle__art" viewBox="0 0 320 120" aria-hidden="true">
        <defs>
          <linearGradient id="ai-idle-g" x1="0" x2="1">
            <stop offset="0" stopColor="var(--accent)" />
            <stop offset="1" stopColor="var(--accent-2)" />
          </linearGradient>
        </defs>
        <path className="ai-idle__wire" d="M52 60 H112 M168 60 C190 60 190 26 214 26 M168 60 H214 M168 60 C190 60 190 94 214 94" />
        <rect x="12" y="44" width="40" height="32" rx="8" className="ai-idle__node" />
        <rect x="112" y="40" width="56" height="40" rx="10" className="ai-idle__node ai-idle__node--accent" />
        <rect x="214" y="12" width="88" height="28" rx="8" className="ai-idle__node" />
        <rect x="214" y="46" width="88" height="28" rx="8" className="ai-idle__node" />
        <rect x="214" y="80" width="88" height="28" rx="8" className="ai-idle__node" />
        <circle cx="140" cy="60" r="7" fill="url(#ai-idle-g)" />
      </svg>
      <h3 className="ai-h3">Your flow will appear here</h3>
      <p className="ai-muted">
        Paste code or pick an example. Gemini maps every upstream call, then FlowShift's deterministic rules double-check the
        answer: retries, timeouts, Retry-After, saga compensation.
      </p>
    </section>
  );
}

function DetectResultView({ data }: { data: DetectResponse }) {
  const { result, checks, score, model } = data;
  return (
    <div className="ai-result">
      <section className="ai-card ai-result__flow" aria-label="Detected flow">
        <header className="ai-result__head">
          <div>
            <p className="ai-eyebrow">Detected flow</p>
            <h2 className="ai-h2">{result.apiName}</h2>
          </div>
          <span className="ai-route">
            <span className="ai-method">{result.entrypoint.method}</span>
            <code>{result.entrypoint.path}</code>
          </span>
        </header>
        <FlowDiagram result={result} />
        <p className="ai-summary">{result.summary}</p>
      </section>

      <section className="ai-card" aria-labelledby="ai-failures-title">
        <h3 id="ai-failures-title" className="ai-h3">
          What the client gets when an upstream fails
        </h3>
        <FailureTable steps={result.steps} failures={result.failures} />
      </section>

      <div className="ai-result__grid">
        <section className="ai-card" aria-label="Rules check">
          <ChecksList checks={checks} score={score} />
        </section>
        <section className="ai-card" aria-labelledby="ai-risks-title">
          <h3 id="ai-risks-title" className="ai-h3">
            Migration risks
          </h3>
          {result.risks.length === 0 ? (
            <p className="ai-muted">No specific risks spotted in the input.</p>
          ) : (
            <ul className="ai-risks">
              {result.risks.map((r, i) => (
                <li key={i}>{r}</li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <footer className="ai-footer">
        <span className="ai-sparkle" aria-hidden="true">✦</span> AI-suggested · rules-validated · model: <code>{model}</code>
      </footer>
    </div>
  );
}
