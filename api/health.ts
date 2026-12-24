/** Vercel function: GET /api/health — liveness probe. */
import { json } from '../server/http.js';

export async function GET(): Promise<Response> {
  return json(200, { ok: true, service: 'flowshift', time: new Date().toISOString() });
}
