/**
 * Vercel function for the dummy upstreams. Vercel rewrites `/svc/:path*` to
 * `/api/upstream?path=:path*`; handleUpstream accepts either form.
 */
import { handleUpstream } from '../server/upstream.js';

export async function GET(request: Request): Promise<Response> {
  return handleUpstream(request);
}

export async function POST(request: Request): Promise<Response> {
  return handleUpstream(request);
}

export async function DELETE(request: Request): Promise<Response> {
  return handleUpstream(request);
}
