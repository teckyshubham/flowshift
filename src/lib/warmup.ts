/**
 * Serverless functions sleep when idle, and waking one can take longer than an
 * upstream's 800 ms timeout budget. The gateway would then (correctly) report a
 * timeout that has nothing to do with the injected fault. To keep demos
 * deterministic, the app wakes the gateway and upstream functions when it opens
 * and every few minutes while the tab is visible. Failures are ignored.
 */
export const WARMUP_URLS = ['/api/orders', '/svc/users/v2/users/warmup', '/api/health'] as const;
export const WARMUP_INTERVAL_MS = 4 * 60 * 1000;

export async function warmUp(fetchImpl: typeof fetch = fetch): Promise<number> {
  const results = await Promise.allSettled(
    WARMUP_URLS.map((url) => fetchImpl(url, { method: 'GET', cache: 'no-store' })),
  );
  return results.filter((r) => r.status === 'fulfilled').length;
}

/** Starts periodic warm-ups; returns a stop function. */
export function keepWarm(
  fetchImpl: typeof fetch = fetch,
  doc: Pick<Document, 'visibilityState'> = document,
): () => void {
  void warmUp(fetchImpl);
  const id = setInterval(() => {
    if (doc.visibilityState === 'visible') void warmUp(fetchImpl);
  }, WARMUP_INTERVAL_MS);
  return () => clearInterval(id);
}
