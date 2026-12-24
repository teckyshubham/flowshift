/** Vercel function: POST /api/ai (Gemini-powered detect / explain). */
import { GET as get, POST as post } from '../server/ai/handler.js';

export function POST(request: Request): Promise<Response> {
  return post(request);
}

export function GET(): Response {
  return get();
}
