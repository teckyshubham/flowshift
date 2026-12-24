/** Vercel function: POST /api/orders — the order API (gateway). */
import { handleOrder } from '../server/gateway.js';

export async function POST(request: Request): Promise<Response> {
  return handleOrder(request);
}

/** Anything but POST gets a JSON 405 from the gateway. */
export async function GET(request: Request): Promise<Response> {
  return handleOrder(request);
}
