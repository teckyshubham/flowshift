// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_REQUEST, healthyScenario, type OrderRequest, type Scenario } from '../../../shared/contract.js';
import { fakeRun } from '../../testing/fixtures.js';
import { MatrixView } from '../MatrixView.js';

const routing = healthyScenario().routing;

describe('MatrixView', () => {
  it('renders 24 rows: 3 upstreams × 8 faults, with the expected response', () => {
    render(<MatrixView request={DEFAULT_REQUEST} routing={routing} runner={vi.fn()} onOpen={() => {}} />);
    const rows = document.querySelectorAll('tr.mtable__row');
    expect(rows).toHaveLength(24);
    expect(screen.getAllByRole('rowgroup').length).toBeGreaterThanOrEqual(4); // thead + 3 groups
    const declined = [...rows].find((r) => r.textContent?.includes('Card declined'));
    expect(declined).toHaveTextContent('402');
    expect(declined).toHaveTextContent('PAYMENT_DECLINED');
    expect(declined).toHaveTextContent('Saga: release stock');
    expect(declined).toHaveTextContent("Don't retry");
    const timeout = [...rows].filter((r) => r.textContent?.includes('Timeout'))[2];
    expect(timeout).toHaveTextContent('PAYMENT_STATUS_UNKNOWN');
    expect(timeout).toHaveTextContent('Reconcile, never blind-retry');
  });

  it('verifies every row against the API with limited concurrency', async () => {
    let inFlight = 0;
    let peak = 0;
    const runner = vi.fn(async (scenario: Scenario, request: OrderRequest) => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, 2));
      inFlight--;
      return fakeRun(scenario, request);
    });
    const user = userEvent.setup();
    render(<MatrixView request={DEFAULT_REQUEST} routing={routing} runner={runner} onOpen={() => {}} />);
    await user.click(screen.getByRole('button', { name: 'Verify all 24 against live API' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('24/24 verified'));
    expect(runner).toHaveBeenCalledTimes(24);
    expect(peak).toBeLessThanOrEqual(4);
    expect(screen.getAllByText('verified')).toHaveLength(24);
  });

  it('flags rows whose live response differs', async () => {
    const runner = vi.fn(async (scenario: Scenario, request: OrderRequest) =>
      fakeRun(scenario, request, (r) => {
        if (scenario.faults.inventory === 'timeout') r.status = 500;
      }),
    );
    const user = userEvent.setup();
    render(<MatrixView request={DEFAULT_REQUEST} routing={routing} runner={runner} onOpen={() => {}} />);
    await user.click(screen.getByRole('button', { name: /Verify all/ }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('23/24 verified · 1 failed'));
    expect(screen.getByText('mismatch')).toBeInTheDocument();
  });

  it('opens a row in the Flow view', async () => {
    const onOpen = vi.fn();
    const user = userEvent.setup();
    render(<MatrixView request={DEFAULT_REQUEST} routing={routing} runner={vi.fn()} onOpen={onOpen} />);
    await user.click(screen.getByRole('button', { name: 'Open Inventory 503 Unavailable in Flow and run it' }));
    expect(onOpen).toHaveBeenCalledWith({ routing, faults: { users: 'none', inventory: 'error503', payments: 'none' } });
    const row = screen.getByText('Not found').closest('tr');
    if (row === null) throw new Error('row not found');
    await user.click(within(row).getByText('404'));
    expect(onOpen).toHaveBeenLastCalledWith({ routing, faults: { users: 'business', inventory: 'none', payments: 'none' } });
  });
});
