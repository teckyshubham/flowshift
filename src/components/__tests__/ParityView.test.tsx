// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_REQUEST, type OrderRequest, type Scenario } from '../../../shared/contract.js';
import { fakeRun } from '../../testing/fixtures.js';
import { ParityView } from '../ParityView.js';

const faults: Scenario['faults'] = { users: 'error503', inventory: 'none', payments: 'none' };

describe('ParityView', () => {
  it('runs all-legacy vs all-new and declares parity', async () => {
    const runner = vi.fn(async (s: Scenario, r: OrderRequest) => fakeRun(s, r));
    const user = userEvent.setup();
    render(<ParityView faults={faults} request={DEFAULT_REQUEST} runner={runner} />);
    expect(screen.getByText(/Predicted: identical responses/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Run parity check' }));
    expect(await screen.findByText('Safe to migrate — responses identical')).toBeInTheDocument();
    expect(runner.mock.calls.map(([s]) => s.routing.users)).toEqual(['legacy', 'new']);
    expect(runner.mock.calls.every(([s]) => s.faults.users === 'error503')).toBe(true);
  });

  it('shows a field diff when the new stack answers differently', async () => {
    const runner = vi.fn(async (s: Scenario, r: OrderRequest) =>
      fakeRun(s, r, (res) => {
        if (s.routing.users === 'new' && !('error' in res.body)) res.body.total = 1;
      }),
    );
    const user = userEvent.setup();
    render(<ParityView faults={faults} request={DEFAULT_REQUEST} runner={runner} />);
    await user.click(screen.getByRole('button', { name: 'Run parity check' }));
    expect(await screen.findByText('Not identical — review the differences')).toBeInTheDocument();
    expect(screen.getByRole('rowheader', { name: 'total' })).toBeInTheDocument();
  });

  it('shows the legacy and new payload dialects', () => {
    render(<ParityView faults={faults} request={DEFAULT_REQUEST} runner={vi.fn()} />);
    expect(screen.getByLabelText('Users legacy payload')).toHaveTextContent('"loyalty_tier"');
    expect(screen.getByLabelText('Users new payload')).toHaveTextContent('"tier"');
  });
});
