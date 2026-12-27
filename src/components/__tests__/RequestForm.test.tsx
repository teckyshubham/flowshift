// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import type { OrderRequest } from '../../../shared/contract.js';
import { RequestForm } from '../RequestForm.js';
import { sanitizeRequest } from '../../state/scenario.js';

function Harness({ initial }: { initial: OrderRequest }) {
  const [req, setReq] = useState(initial);
  return (
    <>
      <RequestForm request={req} onChange={(p) => setReq((r) => sanitizeRequest({ ...r, ...p }))} />
      <button type="button" onClick={() => setReq((r) => ({ ...r, userId: 'u_200' }))}>
        external
      </button>
    </>
  );
}

describe('RequestForm custom user id', () => {
  it('leaves custom mode when the id is changed from outside to a known user', async () => {
    const user = userEvent.setup();
    render(<Harness initial={{ userId: 'u_100', sku: 'SKU-MUG', quantity: 1 }} />);
    await user.selectOptions(screen.getByLabelText('Customer'), 'Custom id…');
    expect(screen.getByLabelText('Custom user id')).toHaveValue('u_999');
    await user.click(screen.getByRole('button', { name: 'external' }));
    expect(screen.queryByLabelText('Custom user id')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Customer')).toHaveValue('u_200');
  });

  it('keeps the custom box open while typing, even a known id', async () => {
    const user = userEvent.setup();
    render(<Harness initial={{ userId: 'u_100', sku: 'SKU-MUG', quantity: 1 }} />);
    await user.selectOptions(screen.getByLabelText('Customer'), 'Custom id…');
    const input = screen.getByLabelText('Custom user id');
    await user.clear(input);
    await user.type(input, 'u_100');
    expect(screen.getByLabelText('Custom user id')).toHaveValue('u_100');
  });
});

describe('RequestForm quantity', () => {
  it('can be cleared and retyped without jumping to 1', async () => {
    const user = userEvent.setup();
    render(<Harness initial={{ userId: 'u_100', sku: 'SKU-MUG', quantity: 2 }} />);
    const qty = screen.getByLabelText('Qty');
    await user.clear(qty);
    expect(qty).toHaveValue(null);
    await user.type(qty, '3');
    expect(qty).toHaveValue(3);
    await user.tab();
    expect(qty).toHaveValue(3);
  });

  it('snaps back to the real quantity on blur when left empty or out of range', async () => {
    const user = userEvent.setup();
    render(<Harness initial={{ userId: 'u_100', sku: 'SKU-MUG', quantity: 2 }} />);
    const qty = screen.getByLabelText('Qty');
    await user.clear(qty);
    await user.tab();
    expect(qty).toHaveValue(2);
    await user.clear(qty);
    await user.type(qty, '150');
    await user.tab();
    expect(qty).toHaveValue(99);
  });
});
