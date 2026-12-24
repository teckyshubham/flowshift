// @vitest-environment jsdom
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useReducer } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { initialState, reducer, type AppState } from '../../state/scenario.js';
import { ControlPanel } from '../ControlPanel.js';

function Harness({ onState, onSend = () => {} }: { onState: (s: AppState) => void; onSend?: () => void }) {
  const [state, dispatch] = useReducer(reducer, initialState);
  onState(state);
  return <ControlPanel state={state} dispatch={dispatch} onSend={onSend} running={false} />;
}

function setup(onSend?: () => void) {
  let latest = initialState;
  render(<Harness onState={(s) => (latest = s)} {...(onSend ? { onSend } : {})} />);
  return { state: () => latest, user: userEvent.setup() };
}

describe('ControlPanel', () => {
  it('presets set the right scenario and show as pressed', async () => {
    const { state, user } = setup();
    expect(screen.getByRole('button', { name: 'Happy path' })).toHaveAttribute('aria-pressed', 'true');

    await user.click(screen.getByRole('button', { name: 'Payment declined' }));
    expect(state().scenario.faults).toEqual({ users: 'none', inventory: 'none', payments: 'business' });
    expect(screen.getByRole('button', { name: 'Payment declined' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('radio', { name: 'Payments: Card declined' })).toBeChecked();

    await user.click(screen.getByRole('button', { name: 'Flaky users' }));
    expect(state().scenario.faults.users).toBe('flaky');
    expect(state().scenario.faults.payments).toBe('none');

    await user.click(screen.getByRole('button', { name: 'Fully migrated' }));
    expect(state().scenario.routing).toEqual({ users: 'new', inventory: 'new', payments: 'new' });
    expect(screen.getByRole('progressbar', { name: 'Upstreams migrated to v2' })).toHaveAttribute('aria-valuenow', '3');
  });

  it('switches versions and faults per upstream', async () => {
    const { state, user } = setup();
    await user.click(screen.getByRole('radio', { name: 'Inventory: New v2' }));
    expect(state().scenario.routing.inventory).toBe('new');
    expect(screen.getByText('1', { selector: 'strong' })).toBeInTheDocument();

    const inventory = screen.getByRole('region', { name: 'Inventory' });
    await user.click(within(inventory).getByRole('radio', { name: 'Inventory: Timeout' }));
    expect(state().scenario.faults.inventory).toBe('timeout');
    expect(within(inventory).getByText(/gives up after 800 ms/)).toBeInTheDocument();
    // Business fault label is service specific.
    expect(within(inventory).getByRole('radio', { name: 'Inventory: Out of stock' })).toBeInTheDocument();
  });

  it('edits the request and sends it', async () => {
    const onSend = vi.fn();
    const { state, user } = setup(onSend);
    await user.selectOptions(screen.getByLabelText('Product'), 'SKU-MUG');
    expect(state().request.sku).toBe('SKU-MUG');
    await user.selectOptions(screen.getByLabelText('Customer'), '__custom__');
    const custom = screen.getByLabelText('Custom user id');
    await user.clear(custom);
    await user.type(custom, 'u_42');
    expect(state().request.userId).toBe('u_42');
    await user.click(screen.getByRole('button', { name: /Send request/ }));
    expect(onSend).toHaveBeenCalledOnce();
  });
});
