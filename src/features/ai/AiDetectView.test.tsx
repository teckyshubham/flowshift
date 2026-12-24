// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { DETECT_INPUT_MAX } from '../../../shared/ai.js';
import { DETECT_RESPONSE, jsonResponse } from './fixtures.js';
import { SAMPLES } from './samples.js';

// React Flow needs layout APIs jsdom lacks; render a light stand-in that still shows node labels.
vi.mock('@xyflow/react', () => ({
  ReactFlow: ({ nodes, children }: { nodes: Array<{ id: string; data: { label: string } }>; children?: ReactNode }) => (
    <div data-testid="react-flow">
      {nodes.map((n) => (
        <span key={n.id}>{n.data.label}</span>
      ))}
      {children}
    </div>
  ),
  Background: () => null,
  Handle: () => null,
  Position: { Left: 'left', Right: 'right' },
}));

const { AiDetectView } = await import('./index.js');

let fetchMock: ReturnType<typeof vi.fn>;
beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const textarea = () => screen.getByLabelText(/Paste API code, an OpenAPI spec/i);
const detectButton = () => screen.getByRole('button', { name: /Detect flow & failures/i });

describe('AiDetectView', () => {
  it('idle: shows the empty state and a disabled button', () => {
    render(<AiDetectView />);
    expect(screen.getByText(/Your flow will appear here/)).toBeInTheDocument();
    expect(detectButton()).toBeDisabled();
    expect(screen.getByText(`0 / ${DETECT_INPUT_MAX.toLocaleString('en-US')}`)).toBeInTheDocument();
  });

  it('sample buttons fill the textarea and update the counter', async () => {
    const user = userEvent.setup();
    render(<AiDetectView />);
    for (const s of SAMPLES) {
      await user.click(screen.getByRole('button', { name: s.label }));
      expect(textarea()).toHaveValue(s.input);
      expect(screen.getByText(`${s.input.length.toLocaleString('en-US')} / ${DETECT_INPUT_MAX.toLocaleString('en-US')}`)).toBeInTheDocument();
    }
    expect(detectButton()).toBeEnabled();
  });

  it('over the limit: button disabled and textarea invalid', () => {
    render(<AiDetectView />);
    fireEvent.change(textarea(), { target: { value: 'x'.repeat(DETECT_INPUT_MAX + 1) } });
    expect(detectButton()).toBeDisabled();
    expect(textarea()).toHaveAttribute('aria-invalid', 'true');
  });

  it('loading → result: diagram, failure table, rules score, risks and model footer', async () => {
    let resolve: (r: Response) => void = () => undefined;
    fetchMock.mockReturnValue(new Promise<Response>((r) => (resolve = r)));
    const user = userEvent.setup();
    render(<AiDetectView />);
    await user.click(screen.getByRole('button', { name: SAMPLES[0]?.label ?? '' }));
    await user.click(detectButton());

    expect(screen.getByRole('status')).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByRole('button', { name: /Detecting/ })).toBeDisabled();
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/ai');
    expect(JSON.parse(String(init.body))).toEqual({ task: 'detect', input: SAMPLES[0]?.input });

    await act(async () => resolve(jsonResponse(200, DETECT_RESPONSE)));

    expect(await screen.findByRole('heading', { name: 'Checkout API' })).toBeInTheDocument();
    const flow = screen.getByTestId('react-flow');
    for (const label of ['Client', 'POST /api/checkout', 'Get user', 'Reserve stock', 'Charge card']) {
      expect(flow).toHaveTextContent(label);
    }
    const table = screen.getByRole('table');
    expect(table).toHaveTextContent('CHARGE_STATUS_UNKNOWN');
    expect(table).toHaveTextContent('Reconcile');
    expect(table).toHaveTextContent('release stock reservation');
    expect(screen.getByRole('img', { name: 'Rules check 96 out of 100' })).toBeInTheDocument();
    expect(screen.getByText('Rules check 96/100')).toBeInTheDocument();
    expect(screen.getByText(/without an idempotency key/)).toBeInTheDocument();
    expect(screen.getByText(/AI-suggested · rules-validated · model:/)).toHaveTextContent('gemini-3.8-flash');
  });

  it('Ctrl/Cmd+Enter submits', async () => {
    fetchMock.mockResolvedValue(jsonResponse(200, DETECT_RESPONSE));
    render(<AiDetectView />);
    fireEvent.change(textarea(), { target: { value: 'GET /x calls y' } });
    fireEvent.keyDown(textarea(), { key: 'Enter', metaKey: true });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    fireEvent.keyDown(textarea(), { key: 'Enter' }); // plain Enter is a newline, not a submit
    expect(await screen.findByRole('heading', { name: 'Checkout API' })).toBeInTheDocument();
    fireEvent.keyDown(textarea(), { key: 'Enter', ctrlKey: true });
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
  });

  it('not configured: shows the setup card with the AI Studio link', async () => {
    fetchMock.mockResolvedValue(jsonResponse(503, { error: { code: 'AI_NOT_CONFIGURED', message: 'no key' } }));
    render(<AiDetectView />);
    fireEvent.change(textarea(), { target: { value: 'x' } });
    fireEvent.click(detectButton());
    expect(await screen.findByText(/AI isn't configured yet/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /aistudio.google.com\/apikey/ })).toHaveAttribute('href', 'https://aistudio.google.com/apikey');
    expect(screen.getByText('GEMINI_API_KEY')).toBeInTheDocument();
  });

  it('error: shows message, retry hint and retries on click', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(429, { error: { code: 'AI_RATE_LIMITED', message: 'Quota used up.', retryAfterSeconds: 20 } }))
      .mockResolvedValueOnce(jsonResponse(200, DETECT_RESPONSE));
    render(<AiDetectView />);
    fireEvent.change(textarea(), { target: { value: 'x' } });
    fireEvent.click(detectButton());
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Quota used up.');
    expect(alert).toHaveTextContent('about 20s');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('heading', { name: 'Checkout API' })).toBeInTheDocument();
  });

  it('network failure and non-JSON answers become friendly errors', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('offline')).mockResolvedValueOnce(new Response('<html>404</html>', { status: 404 }));
    render(<AiDetectView />);
    fireEvent.change(textarea(), { target: { value: 'x' } });
    fireEvent.click(detectButton());
    expect(await screen.findByRole('alert')).toHaveTextContent(/Could not reach the AI service/);
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(/not found/));
  });
});
