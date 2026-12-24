/**
 * Local API server: serves the same Vercel functions as production.
 *
 *   /api/orders, /api/health, /api/upstream, /svc/* (the Vercel rewrite), /api/ai
 *
 * Run with `npm run dev:api`. Tests import `startServer(0)`.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as health from '../api/health.js';
import * as orders from '../api/orders.js';
import * as upstream from '../api/upstream.js';

type Handler = (request: Request) => Promise<Response>;
export type HandlerModule = Partial<Record<string, Handler>>;

export interface RouteDeps {
  /** Loads the AI endpoint module; undefined when it is not available. */
  loadAi: () => Promise<HandlerModule | undefined>;
}

/** Written by another module owner; may not exist yet. */
const AI_MODULE = '../api/ai.js';

const jsonHeaders = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };
const jsonResponse = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: jsonHeaders });

async function loadAi(): Promise<HandlerModule | undefined> {
  try {
    return (await import(/* @vite-ignore */ AI_MODULE)) as HandlerModule;
  } catch {
    return undefined;
  }
}

const DEFAULT_DEPS: RouteDeps = { loadAi };

/** Pick the module that serves a path. */
async function moduleFor(pathname: string, deps: RouteDeps): Promise<HandlerModule | 'ai-missing' | undefined> {
  if (pathname === '/api/orders') return orders as unknown as HandlerModule;
  if (pathname === '/api/health') return health as unknown as HandlerModule;
  if (pathname === '/api/upstream' || pathname.startsWith('/svc/')) return upstream as HandlerModule;
  if (pathname === '/api/ai') return (await deps.loadAi()) ?? 'ai-missing';
  return undefined;
}

export async function route(request: Request, deps: RouteDeps = DEFAULT_DEPS): Promise<Response> {
  const { pathname } = new URL(request.url);
  const mod = await moduleFor(pathname, deps);
  if (mod === undefined) return jsonResponse(404, { error: { code: 'NOT_FOUND', message: `No route for ${pathname}.` } });
  if (mod === 'ai-missing' || (pathname === '/api/ai' && typeof mod.POST !== 'function')) {
    return jsonResponse(503, { error: { code: 'AI_NOT_CONFIGURED', message: 'The AI endpoint is not available.' } });
  }
  const handler = mod[request.method.toUpperCase()];
  if (typeof handler !== 'function') {
    return jsonResponse(405, { error: { code: 'METHOD_NOT_ALLOWED', message: `${request.method} not allowed.` } });
  }
  return handler(request);
}

function readBody(req: http.IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

/** Node request → Web Request. The signal aborts when the client disconnects. */
async function toWebRequest(req: http.IncomingMessage, origin: string, signal: AbortSignal): Promise<Request> {
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) {
    if (v === undefined) continue;
    if (Array.isArray(v)) for (const item of v) headers.append(k, item);
    else headers.set(k, v);
  }
  const method = req.method ?? 'GET';
  const hasBody = method !== 'GET' && method !== 'HEAD';
  const body = hasBody ? await readBody(req) : undefined;
  return new Request(new URL(req.url ?? '/', origin), {
    method,
    headers,
    signal,
    ...(body !== undefined && body.length > 0 ? { body: new Uint8Array(body) } : {}),
  });
}

async function writeWebResponse(res: http.ServerResponse, response: Response): Promise<void> {
  const headers: Record<string, string> = {};
  response.headers.forEach((value, key) => {
    headers[key] = value;
  });
  const body = Buffer.from(await response.arrayBuffer());
  res.writeHead(response.status, headers);
  res.end(body);
}

export async function startServer(port: number): Promise<{ url: string; close(): Promise<void> }> {
  let origin = '';
  const server = http.createServer((req, res) => {
    const controller = new AbortController();
    res.on('close', () => {
      if (!res.writableFinished) controller.abort();
    });
    void (async () => {
      try {
        const request = await toWebRequest(req, origin, controller.signal);
        const response = await route(request);
        if (!res.destroyed) await writeWebResponse(res, response);
      } catch (err) {
        if (controller.signal.aborted || res.headersSent || res.destroyed) return;
        console.error('[dev-api] unhandled error', err);
        await writeWebResponse(res, jsonResponse(500, { error: { code: 'INTERNAL', message: 'Unexpected error.' } }));
      }
    })();
  });
  server.keepAliveTimeout = 5_000;
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve());
  });
  const { port: actual } = server.address() as AddressInfo;
  origin = `http://127.0.0.1:${actual}`;
  return {
    url: origin,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections();
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

const isMain = (() => {
  const entry = process.argv[1];
  return entry !== undefined && path.resolve(entry) === fileURLToPath(import.meta.url);
})();

if (isMain) {
  const port = Number(process.env.API_PORT ?? 8787);
  startServer(port).then(
    ({ url }) => console.log(`[dev-api] FlowShift API listening on ${url}`),
    (err: unknown) => {
      console.error('[dev-api] failed to start', err);
      process.exit(1);
    },
  );
}
