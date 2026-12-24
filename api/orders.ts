/** Vercel function: POST /api/orders — the order API (gateway). */
import { handleOrder } from '../server/gateway.js';
import { json, newRequestId } from '../server/http.js';
import { clientIp, createRateLimiter } from '../server/rate-limit.js';

/**
 * Each order fans out to up to 7 upstream calls, so anonymous clients are
 * limited per IP (best effort: per serverless instance). Generous enough for
 * the UI's "verify all" runs.
 */
export const ORDER_RATE_LIMIT = 120;
const limiter = createRateLimiter(ORDER_RATE_LIMIT);

export async function POST(request: Request): Promise<Response> {
  // Vercel always sets x-forwarded-for; only local dev/tests have no client IP.
  const ip = clientIp(request);
  const wait = ip === 'unknown' ? 0 : limiter.hit(ip, Date.now());
  if (wait > 0) {
    return json(
      429,
      { error: { code: 'RATE_LIMITED', message: `Too many requests. Try again in ${wait} s.`, retryable: true, requestId: newRequestId() } },
      { 'retry-after': String(wait) },
    );
  }
  return handleOrder(request);
}

/** Anything but POST gets a JSON 405 from the gateway. */
export async function GET(request: Request): Promise<Response> {
  return handleOrder(request);
}
