/**
 * Runs every (upstream × fault) scenario plus a sample of multi-fault
 * combinations against a deployed FlowShift and checks each real response
 * against the independent oracle. Usage:
 *   npx tsx scripts/verify-live.ts https://flowshift-six.vercel.app
 */
import {
  DEFAULT_REQUEST,
  HEADERS,
  ORDER_ENDPOINT,
  SERVICES,
  type OrderResponseBody,
  type Scenario,
} from '../shared/contract.js';
import { allFaultCombinations, compare, failureMatrix, predict } from '../shared/expected.js';

const base = process.argv[2] ?? 'https://flowshift-six.vercel.app';

async function run(scenario: Scenario): Promise<string[]> {
  const headers: Record<string, string> = { 'content-type': 'application/json', [HEADERS.trace]: '1' };
  for (const s of SERVICES) {
    headers[HEADERS.route(s)] = scenario.routing[s];
    headers[HEADERS.fault(s)] = scenario.faults[s];
  }
  const res = await fetch(base + ORDER_ENDPOINT, { method: 'POST', headers, body: JSON.stringify(DEFAULT_REQUEST) });
  const body = (await res.json()) as OrderResponseBody;
  const result = compare(predict(scenario, DEFAULT_REQUEST), {
    status: res.status,
    headers: Object.fromEntries(res.headers.entries()),
    body,
  });
  return result.mismatches;
}

const scenarios: Scenario[] = [];
for (const routing of [
  { users: 'legacy', inventory: 'legacy', payments: 'legacy' },
  { users: 'new', inventory: 'new', payments: 'new' },
] as const) {
  for (const row of failureMatrix(DEFAULT_REQUEST, routing)) {
    scenarios.push({ routing, faults: { users: 'none', inventory: 'none', payments: 'none', [row.service]: row.fault } });
  }
}
// Every 16th multi-fault combination, on mixed routing.
allFaultCombinations()
  .filter((_, i) => i % 16 === 0)
  .forEach((faults) => scenarios.push({ routing: { users: 'new', inventory: 'legacy', payments: 'new' }, faults }));

// Wake the serverless functions first: a cold start can exceed an 800 ms timeout budget.
for (let i = 0; i < 2; i++) {
  await Promise.allSettled(
    ['/api/orders', '/svc/users/v2/users/warmup', '/api/health'].map((u) => fetch(base + u, { cache: 'no-store' })),
  );
}

let failed = 0;
const queue = [...scenarios.entries()];
await Promise.all(
  Array.from({ length: 6 }, async () => {
    for (let next = queue.shift(); next; next = queue.shift()) {
      const [i, s] = next;
      const mismatches = await run(s);
      if (mismatches.length > 0) {
        failed++;
        console.log(`✕ #${i} ${JSON.stringify(s)}\n   ${mismatches.join('\n   ')}`);
      }
    }
  }),
);
console.log(`${scenarios.length - failed}/${scenarios.length} live scenarios match the expected contract (${base})`);
process.exit(failed === 0 ? 0 : 1);
