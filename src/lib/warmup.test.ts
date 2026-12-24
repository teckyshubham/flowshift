// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WARMUP_INTERVAL_MS, WARMUP_URLS, keepWarm, warmUp } from './warmup.js';

afterEach(() => vi.useRealTimers());

describe('warmUp', () => {
  it('pings every function and survives failures', async () => {
    const fetchImpl = vi.fn((url: string) =>
      url === '/api/health' ? Promise.reject(new Error('down')) : Promise.resolve(new Response('{}')),
    ) as unknown as typeof fetch;
    await expect(warmUp(fetchImpl)).resolves.toBe(WARMUP_URLS.length - 1);
    expect(vi.mocked(fetchImpl).mock.calls.map((c) => c[0])).toEqual([...WARMUP_URLS]);
  });

  it('repeats only while the tab is visible, and stops', () => {
    vi.useFakeTimers();
    const fetchImpl = vi.fn(() => Promise.resolve(new Response('{}'))) as unknown as typeof fetch;
    const doc = { visibilityState: 'visible' as DocumentVisibilityState };
    const stop = keepWarm(fetchImpl, doc);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    vi.advanceTimersByTime(WARMUP_INTERVAL_MS);
    expect(fetchImpl).toHaveBeenCalledTimes(6);
    doc.visibilityState = 'hidden';
    vi.advanceTimersByTime(WARMUP_INTERVAL_MS);
    expect(fetchImpl).toHaveBeenCalledTimes(6);
    stop();
    doc.visibilityState = 'visible';
    vi.advanceTimersByTime(WARMUP_INTERVAL_MS * 3);
    expect(fetchImpl).toHaveBeenCalledTimes(6);
  });
});
