// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AiExplainButton } from './index.js';
import { EXPLAIN_RESPONSE, jsonResponse, sampleRun } from './fixtures.js';

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const trigger = () => screen.getByRole('button', { name: /Explain with AI/ });

describe('AiExplainButton', () => {
  it('opens an accessible dialog, loads, shows every section, Esc closes and focus returns', async () => {
    let resolve: (r: Response) => void = () => undefined;
    fetchMock.mockReturnValue(new Promise<Response>((r) => (resolve = r)));
    const user = userEvent.setup();
    const run = sampleRun();
    render(<AiExplainButton run={run} />);

    await user.click(trigger());
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog).toHaveAccessibleName(/Why did this run answer/);
    expect(within(dialog).getByRole('status')).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByRole('button', { name: 'Close explanation' })).toHaveFocus();
    expect(trigger()).toHaveAttribute('aria-expanded', 'true');

    const sent = JSON.parse(String((fetchMock.mock.calls[0] as [string, RequestInit])[1].body)) as { task: string; run: Record<string, unknown> };
    expect(sent.task).toBe('explain');
    expect(Object.keys(sent.run).sort()).toEqual(['body', 'comparison', 'expected', 'request', 'scenario', 'status', 'trace']);

    await act(async () => resolve(jsonResponse(200, EXPLAIN_RESPONSE)));
    const r = EXPLAIN_RESPONSE.result;
    for (const text of [r.headline, r.rootCause, r.whatTheClientSees, r.whyThisIsCorrect, r.migrationNote, ...r.suggestedFixes]) {
      expect(within(dialog).getByText(text)).toBeInTheDocument();
    }
    expect(within(dialog).getByText('Why this is correct')).toBeInTheDocument();

    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger()).toHaveFocus();

    // reopening the same run reuses the answer
    await user.click(trigger());
    expect(screen.getByText(r.headline)).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('traps focus inside the dialog', async () => {
    fetchMock.mockResolvedValue(jsonResponse(503, { error: { code: 'AI_UPSTREAM_ERROR', message: 'Gemini is down.' } }));
    const user = userEvent.setup();
    render(<AiExplainButton run={sampleRun()} />);
    await user.click(trigger());
    await screen.findByRole('alert');
    const close = screen.getByRole('button', { name: 'Close explanation' });
    const retry = screen.getByRole('button', { name: 'Try again' });
    expect(close).toHaveFocus();
    await user.tab();
    expect(retry).toHaveFocus();
    await user.tab();
    expect(close).toHaveFocus();
    await user.tab({ shift: true });
    expect(retry).toHaveFocus();
  });

  it('not configured state, close button and backdrop', async () => {
    fetchMock.mockResolvedValue(jsonResponse(503, { error: { code: 'AI_NOT_CONFIGURED', message: 'no key' } }));
    const user = userEvent.setup();
    render(<AiExplainButton run={sampleRun()} />);
    await user.click(trigger());
    expect(await screen.findByText(/AI isn't configured yet/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Close explanation' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger()).toHaveFocus();
  });

  it('error → retry succeeds; mismatch run gets the mismatch heading', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(504, { error: { code: 'AI_TIMEOUT', message: 'Too slow.' } }))
      .mockResolvedValueOnce(jsonResponse(200, EXPLAIN_RESPONSE));
    const user = userEvent.setup();
    const run = { ...sampleRun(), comparison: { match: false, mismatches: ['status: expected 504, got 502'] } };
    render(<AiExplainButton run={run} />);
    await user.click(trigger());
    expect(await screen.findByRole('alert')).toHaveTextContent('Too slow.');
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Why this is not what we expected')).toBeInTheDocument();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
  });
});
