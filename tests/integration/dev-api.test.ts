import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { route, startServer, type HandlerModule } from '../../scripts/dev-api.js';

let server: { url: string; close(): Promise<void> };
let saved: string | undefined;

beforeAll(async () => {
  saved = process.env.TIME_SCALE;
  process.env.TIME_SCALE = '0.05';
  server = await startServer(0);
});
afterAll(async () => {
  await server.close();
  if (saved === undefined) delete process.env.TIME_SCALE;
  else process.env.TIME_SCALE = saved;
});

describe('dev API server', () => {
  it('listens on an ephemeral port', () => {
    expect(server.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
  });

  it('serves /api/health', async () => {
    const res = await fetch(`${server.url}/api/health`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; service: string; time: string };
    expect(body).toMatchObject({ ok: true, service: 'flowshift' });
    expect(Number.isNaN(Date.parse(body.time))).toBe(false);
  });

  it('serves upstreams at /svc/* and at the rewritten /api/upstream?path=', async () => {
    const direct = await fetch(`${server.url}/svc/users/v2/users/u_100`);
    const rewritten = await fetch(`${server.url}/api/upstream?path=users/v2/users/u_100`);
    expect(direct.status).toBe(200);
    expect(await direct.json()).toEqual(await rewritten.json());
    const posted = await fetch(`${server.url}/svc/payments/v1/charges`, {
      method: 'POST',
      body: JSON.stringify({ customer: 'u', amount_cents: 1, txn_ref: 'pay_1' }),
    });
    expect(await posted.json()).toEqual({ txn_id: 'pay_1', state: 'CAPTURED' });
  });

  it('serves the order API and rejects other methods with JSON 405', async () => {
    const ok = await fetch(`${server.url}/api/orders`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ userId: 'u_200', sku: 'SKU-MUG', quantity: 1 }),
    });
    expect(ok.status).toBe(201);
    expect(ok.headers.get('x-request-id')).toMatch(/^req_/);
    const get = await fetch(`${server.url}/api/orders`);
    expect(get.status).toBe(405);
    expect(((await get.json()) as { error: { code: string } }).error.code).toBe('INVALID_REQUEST');
  });

  it('404s unknown paths and 405s unsupported methods with JSON', async () => {
    const missing = await fetch(`${server.url}/api/nope`);
    expect(missing.status).toBe(404);
    expect(missing.headers.get('content-type')).toContain('application/json');
    const put = await fetch(`${server.url}/svc/users/v1/users/u_1`, { method: 'PUT' });
    expect(put.status).toBe(405);
  });
});

describe('dev API routing for /api/ai', () => {
  const req = () => new Request('http://local/api/ai', { method: 'POST', body: '{}' });

  it('answers 503 AI_NOT_CONFIGURED when the module is missing', async () => {
    const res = await route(req(), { loadAi: () => Promise.resolve(undefined) });
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ error: { code: 'AI_NOT_CONFIGURED' } });
  });

  it('answers 503 AI_NOT_CONFIGURED when the module has no POST', async () => {
    const res = await route(req(), { loadAi: () => Promise.resolve({} as HandlerModule) });
    expect(res.status).toBe(503);
  });

  it('delegates to the module when present', async () => {
    const mod: HandlerModule = { POST: () => Promise.resolve(Response.json({ hello: 'ai' })) };
    const res = await route(req(), { loadAi: () => Promise.resolve(mod) });
    expect(await res.json()).toEqual({ hello: 'ai' });
  });

  it('loads the real api/ai module through the server', async () => {
    const res = await fetch(`${server.url}/api/ai`, { method: 'POST', body: '{}' });
    expect(res.headers.get('content-type')).toContain('application/json');
    expect(res.status).not.toBe(404);
  });
});
