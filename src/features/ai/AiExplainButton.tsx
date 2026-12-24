import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import type { AiErrorInfo, ExplainResponse } from '../../../shared/ai.js';
import type { RunResult } from '../../../shared/run.js';
import { explainRun } from './client.js';
import { ErrorCard, NotConfiguredCard, Skeleton, StatusPill } from './parts.js';
import './ai.css';

type ExplainState =
  | { kind: 'loading' }
  | { kind: 'result'; data: ExplainResponse }
  | { kind: 'error'; error: AiErrorInfo };

const FOCUSABLE = 'a[href], button:not([disabled]), textarea, input, select, [tabindex]:not([tabindex="-1"])';

export function AiExplainButton({ run }: { run: RunResult }) {
  const [open, setOpen] = useState(false);
  // The explanation belongs to one run; a different run means a fresh request.
  const [cache, setCache] = useState<{ run: RunResult; state: ExplainState } | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const abortRef = useRef<AbortController | null>(null);

  const load = useCallback((target: RunResult) => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setCache({ run: target, state: { kind: 'loading' } });
    explainRun(target, controller.signal).then(
      (res) => {
        if (controller.signal.aborted) return;
        setCache({ run: target, state: res.ok ? { kind: 'result', data: res.data } : { kind: 'error', error: res.error } });
      },
      () => undefined, // aborted
    );
  }, []);

  useEffect(() => () => abortRef.current?.abort(), []);

  function openDrawer() {
    setOpen(true);
    const current = cache?.run === run ? cache.state : undefined;
    if (current === undefined || current.kind === 'error') load(run);
  }

  const close = useCallback(() => {
    setOpen(false);
    abortRef.current?.abort();
    setCache((c) => (c && c.state.kind === 'loading' ? null : c));
    triggerRef.current?.focus();
  }, []);

  const state: ExplainState = cache?.run === run ? cache.state : { kind: 'loading' };

  return (
    <>
      <button ref={triggerRef} type="button" className="ai-btn ai-btn--explain" onClick={openDrawer} aria-haspopup="dialog" aria-expanded={open}>
        <span aria-hidden="true">✨</span> Explain with AI
      </button>
      {open && <ExplainDrawer run={run} state={state} onClose={close} onRetry={() => load(run)} />}
    </>
  );
}

function ExplainDrawer({
  run,
  state,
  onClose,
  onRetry,
}: {
  run: RunResult;
  state: ExplainState;
  onClose: () => void;
  onRetry: () => void;
}) {
  const titleId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    closeRef.current?.focus();
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prev;
    };
  }, [onClose]);

  function trapFocus(e: ReactKeyboardEvent<HTMLDivElement>) {
    if (e.key !== 'Tab' || !panelRef.current) return;
    const items = [...panelRef.current.querySelectorAll<HTMLElement>(FOCUSABLE)];
    const first = items[0];
    const last = items[items.length - 1];
    if (!first || !last) return;
    if (e.shiftKey && document.activeElement === first) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && document.activeElement === last) {
      e.preventDefault();
      first.focus();
    }
  }

  const code = 'error' in run.body ? run.body.error.code : run.status < 300 ? 'CREATED' : '';

  return createPortal(
    <div className="ai-drawer-layer">
      <div className="ai-drawer-backdrop" onClick={onClose} aria-hidden="true" />
      <div
        ref={panelRef}
        className="ai-drawer"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        onKeyDown={trapFocus}
      >
        <header className="ai-drawer__head">
          <div>
            <p className="ai-eyebrow">
              <span aria-hidden="true">✨</span> AI explanation
            </p>
            <h2 id={titleId} className="ai-h2">
              Why did this run answer <StatusPill status={run.status} />
              {code && <code className="ai-code ai-drawer__code">{code}</code>}?
            </h2>
          </div>
          <button ref={closeRef} type="button" className="ai-iconbtn" onClick={onClose} aria-label="Close explanation">
            <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
              <path d="M6 6l12 12M18 6L6 18" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
            </svg>
          </button>
        </header>

        <div className="ai-drawer__body" aria-live="polite">
          {state.kind === 'loading' && <Skeleton label="Asking the AI to explain this run…" />}
          {state.kind === 'error' &&
            (state.error.code === 'AI_NOT_CONFIGURED' ? <NotConfiguredCard compact /> : <ErrorCard error={state.error} onRetry={onRetry} />)}
          {state.kind === 'result' && <Explanation data={state.data} matched={run.comparison.match} />}
        </div>
      </div>
    </div>,
    document.body,
  );
}

function Explanation({ data, matched }: { data: ExplainResponse; matched: boolean }) {
  const r = data.result;
  return (
    <article className="ai-explain">
      <p className={`ai-explain__headline ${matched ? '' : 'is-mismatch'}`}>{r.headline}</p>
      <Section title="Root cause" body={r.rootCause} />
      <Section title="What the client sees" body={r.whatTheClientSees} />
      <Section title={matched ? 'Why this is correct' : 'Why this is not what we expected'} body={r.whyThisIsCorrect} />
      {r.suggestedFixes.length > 0 && (
        <section className="ai-explain__section">
          <h3 className="ai-h3">Suggested fixes</h3>
          <ol className="ai-fixes">
            {r.suggestedFixes.map((f, i) => (
              <li key={i}>{f}</li>
            ))}
          </ol>
        </section>
      )}
      <section className="ai-explain__section ai-explain__note">
        <h3 className="ai-h3">Migration note</h3>
        <p>{r.migrationNote}</p>
      </section>
      <footer className="ai-footer">
        <span className="ai-sparkle" aria-hidden="true">✦</span> AI-generated · model: <code>{data.model}</code>
      </footer>
    </article>
  );
}

function Section({ title, body }: { title: string; body: string }) {
  return (
    <section className="ai-explain__section">
      <h3 className="ai-h3">{title}</h3>
      <p>{body}</p>
    </section>
  );
}
