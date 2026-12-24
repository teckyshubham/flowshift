// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_REQUEST, type Scenario } from '../../../shared/contract.js';
import { predict } from '../../../shared/expected.js';
import { fakeRun } from '../../testing/fixtures.js';
import { FlowCanvas } from './FlowCanvas.js';

const outage: Scenario = {
  routing: { users: 'legacy', inventory: 'new', payments: 'legacy' },
  faults: { users: 'none', inventory: 'error503', payments: 'none' },
};

function renderCanvas(run = false) {
  return render(
    <div style={{ width: 800, height: 600 }}>
      <FlowCanvas
        scenario={outage}
        request={DEFAULT_REQUEST}
        expected={predict(outage, DEFAULT_REQUEST)}
        run={run ? fakeRun(outage, DEFAULT_REQUEST) : undefined}
        replayKey={0}
        onReplay={() => {}}
        theme="dark"
      />
    </div>,
  );
}

describe('FlowCanvas', () => {
  it('draws client, gateway and the three upstreams with the expected flow', () => {
    renderCanvas();
    expect(screen.getByText('Client')).toBeInTheDocument();
    expect(screen.getByText('API Gateway')).toBeInTheDocument();
    for (const name of ['Users', 'Inventory', 'Payments']) expect(screen.getByText(name)).toBeInTheDocument();
    expect(screen.getByText('Expected flow')).toBeInTheDocument();
    expect(document.querySelectorAll('.react-flow__node')).toHaveLength(5);
    expect(document.querySelector('[aria-label="Inventory routed to New v2"] .lane--new')).toHaveClass('is-routed');
    expect(document.querySelector('[aria-label="Users routed to Legacy v1"] .lane--legacy')).toHaveClass('is-routed');
    // Inventory fails after 3 attempts, so payments is never called.
    const expectedDots = screen.getAllByLabelText('Expected attempts', { selector: 'ul' });
    expect(expectedDots.map((ul) => ul.children.length)).toEqual([1, 3]); // users ✓, inventory ↻ ↻ ✕
    expect(screen.getByText('Not called')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Preview flow/ })).toBeEnabled();
  });

  it('shows the live trace with per-attempt results after a run', () => {
    // Reduced motion: the replay jumps straight to the final state.
    vi.spyOn(window, 'matchMedia').mockReturnValue({ matches: true } as MediaQueryList);
    renderCanvas(true);
    expect(screen.getByText('Live trace')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Replay/ })).toBeInTheDocument();
    expect(screen.getByLabelText(/Attempt 1: HTTP 503 in .*, retried/)).toBeInTheDocument();
    expect(screen.getByLabelText(/Attempt 3: HTTP 503 in/)).toBeInTheDocument();
    expect(screen.getByText('INVENTORY_UNAVAILABLE')).toBeInTheDocument();
  });
});
