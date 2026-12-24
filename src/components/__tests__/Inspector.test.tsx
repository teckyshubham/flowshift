// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_REQUEST, healthyScenario, type Scenario } from '../../../shared/contract.js';
import { predict } from '../../../shared/expected.js';
import type { RunResult } from '../../../shared/run.js';
import { fakeRun } from '../../testing/fixtures.js';
import { Inspector } from '../Inspector.js';

vi.mock('../../features/ai', () => ({
  AiExplainButton: ({ run }: { run: RunResult }) => <button type="button">Explain {run.status}</button>,
  AiDetectView: () => null,
}));

const outage: Scenario = { ...healthyScenario(), faults: { users: 'none', inventory: 'error503', payments: 'none' } };

function renderInspector(run: RunResult | undefined, extra: Partial<Parameters<typeof Inspector>[0]> = {}) {
  const scenario = run?.scenario ?? outage;
  return render(
    <Inspector
      scenario={scenario}
      request={DEFAULT_REQUEST}
      expected={predict(scenario, DEFAULT_REQUEST)}
      run={run}
      stale={false}
      running={false}
      error={undefined}
      onSend={() => {}}
      {...extra}
    />,
  );
}

describe('Inspector', () => {
  it('shows the prediction before the first run', () => {
    renderInspector(undefined);
    expect(screen.getByText(/this is what the client will get/)).toBeInTheDocument();
    expect(screen.getByText('INVENTORY_UNAVAILABLE')).toBeInTheDocument();
    expect(screen.getByText(/Retry after 30s/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Explain/ })).not.toBeInTheDocument();
  });

  it('shows the verification badge and AI button when the run matches', () => {
    renderInspector(fakeRun(outage, DEFAULT_REQUEST));
    expect(screen.getByText('Matches expected contract')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Explain 503' })).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Response 503 INVENTORY_UNAVAILABLE. Matches expected contract.');
  });

  it('lists every mismatch when the gateway breaks the contract', () => {
    const run = fakeRun(outage, DEFAULT_REQUEST, (r) => {
      r.status = 502;
      if ('error' in r.body) r.body.error.code = 'INVENTORY_ERROR';
      delete r.headers['retry-after'];
    });
    renderInspector(run);
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('3 mismatches with the expected contract');
    expect(alert).toHaveTextContent('status: expected 503, got 502');
    expect(alert).toHaveTextContent('error.code: expected "INVENTORY_UNAVAILABLE", got "INVENTORY_ERROR"');
    expect(alert).toHaveTextContent('retry-after header');
    expect(screen.queryByText('Matches expected contract')).not.toBeInTheDocument();
  });

  it('switches between response, timeline and decisions', async () => {
    const user = userEvent.setup();
    renderInspector(fakeRun(outage, DEFAULT_REQUEST));
    await user.click(screen.getByRole('tab', { name: 'Response' }));
    expect(screen.getByLabelText('Response body')).toHaveTextContent('"INVENTORY_UNAVAILABLE"');
    expect(screen.getByText('retry-after')).toBeInTheDocument();

    await user.click(screen.getByRole('tab', { name: 'Timeline' }));
    expect(screen.getByRole('list', { name: /Upstream calls/ }).querySelectorAll('li')).toHaveLength(4);

    await user.keyboard('{ArrowRight}');
    expect(screen.getByRole('tab', { name: 'Decisions' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('heading', { name: 'What the gateway decided' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Why (expected contract)' })).toBeInTheDocument();
    expect(screen.getAllByText(/Retry-After: 30/)).toHaveLength(2);
  });

  it('shows a request error without losing the prediction', () => {
    renderInspector(undefined, { error: 'Could not reach the FlowShift API' });
    expect(screen.getByRole('alert')).toHaveTextContent('Could not reach the FlowShift API');
    expect(screen.getByText('INVENTORY_UNAVAILABLE')).toBeInTheDocument();
  });
});
