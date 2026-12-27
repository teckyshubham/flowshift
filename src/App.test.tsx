// @vitest-environment jsdom
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { OrderRequest, Scenario } from '../shared/contract.js';
import type { RunResult } from '../shared/run.js';
import { App } from './App.js';
import { fakeRun } from './testing/fixtures.js';

vi.mock('./features/ai', () => ({
  AiDetectView: () => <h1>AI detect view</h1>,
  AiExplainButton: ({ run }: { run: RunResult }) => <button type="button">Explain {run.status}</button>,
}));
// The canvas is covered by its own test; keep App tests about wiring.
vi.mock('./components/flow/FlowCanvas.js', () => ({
  FlowCanvas: ({ run }: { run: RunResult | undefined }) => <div data-testid="canvas">{run ? `run ${run.status}` : 'expected'}</div>,
}));

const runner = vi.fn(async (s: Scenario, r: OrderRequest) => fakeRun(s, r));

beforeEach(() => {
  runner.mockClear();
  window.history.replaceState(null, '', '/');
  localStorage.clear();
  delete document.documentElement.dataset.theme;
});
afterEach(() => vi.restoreAllMocks());

describe('App', () => {
  it('has landmarks and starts on the Flow tab with a prediction', () => {
    render(<App runner={runner} />);
    expect(screen.getByRole('link', { name: 'FlowShift home' }).closest('header')).toHaveAttribute('role', 'banner');
    expect(screen.getByRole('main')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Flow' })).toHaveAttribute('aria-selected', 'true');
    expect(document.getElementById('app-panel-flow')).toHaveAttribute('aria-labelledby', 'app-tab-flow');
    expect(screen.getByText(/this is what the client will get/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /GitHub/ })).toHaveAttribute('href', 'https://github.com/teckyshubham/flowshift');
  });

  it('moves between tabs with the keyboard (roving tabindex)', async () => {
    const user = userEvent.setup();
    render(<App runner={runner} />);
    const flow = screen.getByRole('tab', { name: 'Flow' });
    expect(flow).toHaveAttribute('tabindex', '0');
    expect(screen.getByRole('tab', { name: 'Failure matrix' })).toHaveAttribute('tabindex', '-1');
    flow.focus();
    await user.keyboard('{ArrowRight}');
    const matrix = screen.getByRole('tab', { name: 'Failure matrix' });
    expect(matrix).toHaveFocus();
    expect(matrix).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('heading', { name: 'Failure matrix' })).toBeInTheDocument();
    await user.keyboard('{End}');
    expect(screen.getByRole('heading', { name: 'AI detect view' })).toBeInTheDocument();
    await user.keyboard('{ArrowRight}');
    expect(screen.getByRole('tab', { name: 'Flow' })).toHaveFocus();
    await user.keyboard('{ArrowLeft}{ArrowLeft}');
    expect(screen.getByRole('heading', { name: 'Parity check' })).toBeInTheDocument();
    expect(window.location.hash).toContain('t=parity');
  });

  it('toggles and persists the theme', async () => {
    const user = userEvent.setup();
    render(<App runner={runner} />);
    expect(document.documentElement.dataset.theme).toBe('light');
    await user.click(screen.getByRole('button', { name: 'Switch to dark theme' }));
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(localStorage.getItem('flowshift.theme')).toBe('dark');
    await user.click(screen.getByRole('button', { name: 'Switch to light theme' }));
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(localStorage.getItem('flowshift.theme')).toBe('light');
  });

  it('survives a storage failure', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied');
    });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('denied');
    });
    render(<App runner={runner} />);
    expect(document.documentElement.dataset.theme).toBe('light');
  });

  it('restores the scenario from the URL and keeps the hash in sync', async () => {
    window.history.replaceState(null, '', '/#t=flow&r=nln&f=none.timeout.none&u=u_200&k=SKU-MUG&q=3');
    const user = userEvent.setup();
    render(<App runner={runner} />);
    expect(screen.getByRole('radio', { name: 'Users: New v2' })).toBeChecked();
    expect(screen.getByRole('radio', { name: 'Inventory: Timeout' })).toBeChecked();
    expect(screen.getByLabelText('Product')).toHaveValue('SKU-MUG');
    expect(screen.getByText('INVENTORY_TIMEOUT')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Happy path' }));
    expect(window.location.hash).toBe('#t=flow&r=nln&f=none.none.none&u=u_200&k=SKU-MUG&q=3');
  });

  it('reacts to a pasted link (hashchange)', async () => {
    render(<App runner={runner} />);
    act(() => {
      window.history.replaceState(null, '', '/#t=matrix&r=lll&f=none.none.none&u=u_100&k=SKU-HOODIE&q=2');
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    expect(await screen.findByRole('heading', { name: 'Failure matrix' })).toBeInTheDocument();
  });

  it('sends with Ctrl/⌘+Enter and shows the verified result', async () => {
    const user = userEvent.setup();
    render(<App runner={runner} />);
    await user.keyboard('{Control>}{Enter}{/Control}');
    await waitFor(() => expect(screen.getByText('Matches expected contract')).toBeInTheDocument());
    expect(runner).toHaveBeenCalledOnce();
    expect(screen.getByTestId('canvas')).toHaveTextContent('run 201');
    // Changing the scenario makes the run stale: back to the prediction.
    await user.click(screen.getByRole('button', { name: 'Payment timeout' }));
    expect(screen.getByText(/this is what the client will get/)).toBeInTheDocument();
    expect(screen.getByText('Scenario changed since the last run.')).toBeInTheDocument();
  });

  it('opens a failure-matrix row in the Flow tab and runs it', async () => {
    const user = userEvent.setup();
    render(<App runner={runner} />);
    await user.click(screen.getByRole('tab', { name: 'Failure matrix' }));
    await user.click(screen.getByRole('button', { name: 'Open Payments Card declined in Flow and run it' }));
    expect(screen.getByRole('tab', { name: 'Flow' })).toHaveAttribute('aria-selected', 'true');
    await waitFor(() => expect(screen.getByTestId('canvas')).toHaveTextContent('run 402'));
    expect(runner.mock.calls[0]?.[0].faults).toEqual({ users: 'none', inventory: 'none', payments: 'business' });
    expect(screen.getByRole('radio', { name: 'Payments: Card declined' })).toBeChecked();
  });

  it('shows network errors in the inspector', async () => {
    runner.mockRejectedValueOnce(new Error('Could not reach the FlowShift API'));
    const user = userEvent.setup();
    render(<App runner={runner} />);
    await user.click(screen.getByRole('button', { name: /Send request/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Request failed. Could not reach the FlowShift API');
    expect(screen.getByRole('status')).toHaveTextContent('Could not reach the FlowShift API');
  });
});
