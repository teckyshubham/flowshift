<div align="center">

# FlowShift

**See how every API request flows through your upstream services, and check the exact response clients get for every failure, while you migrate from legacy to new.**

[Live app](https://flowshift-six.vercel.app) · [Demo video](#demo-video) · [How it works](#how-it-works) · [Failure contract](#the-failure-contract)

[![CI](https://github.com/teckyshubham/flowshift/actions/workflows/ci.yml/badge.svg)](https://github.com/teckyshubham/flowshift/actions/workflows/ci.yml)
![TypeScript strict](https://img.shields.io/badge/TypeScript-strict-3178c6)
![License MIT](https://img.shields.io/badge/license-MIT-green)

![A request flowing through the gateway to three upstream services; the actual response matches the expected contract](docs/screenshots/flow-verified.png)

</div>

## Why

Migrating an API means moving its dependencies, one upstream at a time, from a legacy service to a new one. The risky part is not the happy path. It is the failures:

- *What does the client get if Payments times out after we already reserved stock?*
- *Do we still answer `503 + Retry-After` once Inventory is on v2?*
- *Does a flaky Users service still degrade gracefully, or does it now fail the order?*

FlowShift answers these questions **visually and verifiably**. Pick which upstreams run on legacy or new, inject a fault, send a real request, and watch it flow. Every response is checked against an independent model of the expected behaviour.

## Features

| | |
|---|---|
| **Live flow replay** | Real requests hit a real gateway and real upstream services. The canvas replays the actual trace: retries loop, failures turn red, and saga compensation shows as a dashed violet edge. |
| **Expected vs Actual, verified** | Before you send, FlowShift predicts the exact response. After you send, it checks status, `Retry-After`, `x-degraded`, error flags and every upstream call against that prediction. |
| **Migration switches** | Route each upstream to **Legacy v1** or **New v2** on its own, or migrate everything in one click. The two versions use different payload dialects, and the gateway's adapters translate them. |
| **Fault injection** | Healthy, Slow, Timeout, 500, 503, Malformed body, Flaky (fails once) and Business errors (not found / out of stock / declined), for each upstream. |
| **Failure matrix** | The reference sheet for the migration: every upstream × fault, with the expected status, error code, what the gateway does and what the client should do. One click verifies all 24 against the live API. |
| **Parity check** | Sends the same request through all-legacy and all-new, diffs the responses field by field and shows the speed-up. |
| **AI flow detection (Gemini)** | Paste API code, an OpenAPI spec, a cURL command or plain English. Gemini maps the call flow and the failure responses, and deterministic rules then check its answer (*AI-suggested, rules-validated*). |
| **Explain with AI** | A plain-English explanation of any run: the root cause, why the gateway answered that way, and what to fix. |
| **Designed for humans** | Light (default) and dark themes from one design system, AA contrast, keyboard operable, screen-reader labels, reduced-motion aware, shareable URLs, works on a 375px phone. |

<table>
<tr>
<td><img src="docs/screenshots/flow-payment-declined.png" alt="Payment declined: 402, and the reserved stock is released by saga compensation"></td>
<td><img src="docs/screenshots/failure-matrix.png" alt="Failure matrix, 24 of 24 verified against the live API"></td>
</tr>
<tr>
<td align="center"><sub>Card declined → 402, and the saga releases the stock</sub></td>
<td align="center"><sub>Failure matrix: 24/24 verified against the live API</sub></td>
</tr>
<tr>
<td><img src="docs/screenshots/flow-dark.png" alt="The same payment-declined flow in the dark theme"></td>
<td align="center"><img src="docs/screenshots/mobile.png" alt="Phone layout" width="260"></td>
</tr>
<tr>
<td align="center"><sub>Dark theme, same flow</sub></td>
<td align="center"><sub>Phone layout</sub></td>
</tr>
</table>

## User guide

New here? The **[user guide](docs/USER_GUIDE.md)** explains every screen, scenario, fault and API field, with a step-by-step workflow for your own migration.

## Demo video

▶️ **[Watch the 2-minute captioned walkthrough](https://github.com/teckyshubham/flowshift/releases/download/v1.0.0/FlowShift-Demo.mp4)** (MP4, recorded automatically against the live app with `scripts/record-demo.mjs`).

▶️ **[Full feature walkthrough with subtitles](https://github.com/teckyshubham/flowshift/releases/download/v1.0.0/FlowShift-Walkthrough.mp4)** (about 3 minutes, every feature in order; `scripts/record-walkthrough.mjs`).

It covers the flow replay, retries, graceful degradation, saga compensation, payment-timeout reconciliation, migrating to v2, the failure matrix verified 24/24 live, the parity check, and Gemini flow detection and explanation.

## How it works

```mermaid
flowchart LR
    UI["Browser UI<br/>React + React Flow"] -->|"POST /api/orders<br/>x-route-* · x-fault-* · x-flowshift-trace"| GW["API gateway<br/>api/orders.ts"]
    GW -->|"GET profile"| U1["Users v1 (legacy)"]
    GW -.->|or| U2["Users v2 (new)"]
    GW -->|"reserve / release"| I1["Inventory v1"]
    GW -.->|or| I2["Inventory v2"]
    GW -->|"charge"| P1["Payments v1"]
    GW -.->|or| P2["Payments v2"]
    UI -->|"POST /api/ai"| AI["AI endpoint<br/>api/ai.ts"] --> G["Google Gemini<br/>(free tier)"]
    O["Oracle<br/>shared/expected.ts"] -. "predicts the response" .-> UI
```

- **Gateway** (`server/gateway.ts`). Validates the order, then calls Users → Inventory → Payments over real HTTP. It applies the per-upstream timeout, retry and backoff policy from `shared/contract.ts`, normalises v1 and v2 payloads through adapters (`server/adapters.ts`), and returns a full trace of every attempt when asked.
- **Dummy upstreams** (`server/upstream.ts`). Three services, each with a legacy and a new version in different payload dialects (`shared/shapes.ts`). Faults are injected per request with a header.
- **Oracle** (`shared/expected.ts`). A pure function that predicts the gateway's exact behaviour with no I/O. It is written independently of the gateway, and the UI and the tests compare the two.
- **AI** (`server/ai/`). Calls Gemini's REST API in structured-JSON mode, validates the output with zod (with one repair attempt), then runs deterministic resilience rules over the answer (`server/ai/validate.ts`). The API key stays on the server.

### Request flow and decisions

```mermaid
sequenceDiagram
    autonumber
    participant C as Client
    participant G as Gateway
    participant U as Users (non-critical)
    participant I as Inventory (critical)
    participant P as Payments (critical, never retried)
    C->>G: POST /api/orders
    G->>U: GET /users/:id (800 ms, 1 retry)
    alt Users fails
        G-->>G: fall back to a guest profile, mark degraded
    end
    G->>I: POST /reservations (800 ms, 2 retries)
    alt Inventory fails
        G-->>C: 503 + Retry-After / 504 / 502 / 409
    end
    G->>P: POST /charges (1500 ms, no retry)
    alt Declined / 5xx
        G->>I: DELETE /reservations/:id (saga compensation)
        G-->>C: 402 / 503 / 502
    else Timeout or unreadable
        G-->>C: 504/502 PAYMENT_STATUS_UNKNOWN, reconcile (no retry)
    else OK
        G-->>C: 201 Created (x-degraded if Users fell back)
    end
```

## The failure contract

With every other upstream healthy:

| Upstream | Fault | Client gets | Gateway does | Client should |
|---|---|---|---|---|
| Users | timeout / 500 / 503 / malformed | `201` + `x-degraded: users` | 1 retry, then a guest profile (no loyalty discount) | nothing |
| Users | flaky | `201` | retry succeeds | nothing |
| Users | business | `404 USER_NOT_FOUND` | stops, no retry | fix the request |
| Inventory | timeout | `504 INVENTORY_TIMEOUT` | 2 retries | retry |
| Inventory | 503 | `503 INVENTORY_UNAVAILABLE` + `Retry-After: 30` | 2 retries | retry after 30 s |
| Inventory | 500 | `502 INVENTORY_ERROR` | 2 retries | retry |
| Inventory | malformed | `502 INVENTORY_BAD_RESPONSE` | 2 retries | retry |
| Inventory | business | `409 OUT_OF_STOCK` | stops | don't retry |
| Payments | business | `402 PAYMENT_DECLINED` | releases the stock (saga) | don't retry |
| Payments | 503 / flaky | `503 PAYMENTS_UNAVAILABLE` + `Retry-After: 30` | releases the stock | retry after 30 s |
| Payments | 500 | `502 PAYMENTS_ERROR` | releases the stock | retry |
| Payments | timeout | `504 PAYMENT_STATUS_UNKNOWN` | **keeps** the stock, flags for reconciliation | **don't** retry blindly |
| Payments | malformed | `502 PAYMENT_STATUS_UNKNOWN` | keeps the stock, flags for reconciliation | don't retry blindly |
| any | invalid input | `400 INVALID_REQUEST` | no upstream is called | fix the request |

Payments is never retried, because charging twice is worse than failing once.

## Quality: double validation

The core promise, *"this is the response your client will get"*, is checked by two implementations that must agree:

1. **The oracle** (`shared/expected.ts`) predicts the behaviour from the policy table alone.
2. **The real gateway** (`server/gateway.ts`) produces it with real HTTP, real timeouts, real retries and real adapters. It does not import the oracle.

| Check | What it proves |
|---|---|
| `tests/integration/contract-matrix.test.ts` | Gateway = oracle for **all 512 fault combinations × all-legacy and all-new**, plus all 8 routings (6 mixed), over a real local HTTP server. |
| Migration parity (same file) | Legacy and new give the client **byte-identical** answers for every fault combination. |
| Invariants in `shared/expected.test.ts` | Over 1,024 scenarios: payments never retried, release only after a reserve succeeded and a charge failed, 2xx only when every critical call succeeded, `Retry-After` exactly on 503s, and more. |
| `tests/integration/edge-requests.test.ts` | Regressions found by an independent review: ids like `__proto__` and `constructor`, and invalid input. |
| `scripts/verify-live.ts` | Runs 80 scenarios against the **deployed** app and compares each with the oracle. |
| `npm run e2e` (`scripts/e2e.mjs`) | Headless Chrome drives the real UI (every preset, all 24 fault pickers, migration switches, request form, canvas, inspector, matrix, parity, URL hash, AI tab, themes, mobile, a11y smoke) and checks each response against the oracle. `-- --url <deployment> --ai` tests a deployment with real Gemini calls. |
| AI | Mocked Gemini tests (request shape, repair, 429, timeouts, model fallback, the key never leaks) and exhaustive tests of the rules validator. |
| UI | Testing Library component tests; URL, replay and parity maths checked across all 512 combinations. |

**380+ tests**, strict TypeScript (`strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`), strict ESLint, CI on every push.

## Run it locally

Requires Node 22 or newer.

```bash
npm install
npm run dev          # UI on http://localhost:5173, API on :8787
```

| Script | |
|---|---|
| `npm run check` | type-check, lint, all tests, production build |
| `npm test` | all unit, component and contract-matrix tests |
| `npx tsx scripts/verify-live.ts <url>` | verify a deployment against the oracle |
| `node scripts/record-demo.mjs <url>` | record the captioned demo video (needs ffmpeg) |

### Environment

| Variable | Where | Purpose |
|---|---|---|
| `GEMINI_API_KEY` | server only | Free key from [aistudio.google.com/apikey](https://aistudio.google.com/apikey). Without it the AI tab shows a friendly "not configured" card. |
| `GEMINI_MODEL` | optional | Overrides the default model; on a 404 the app falls back through a list of other models. |
| `UPSTREAM_BASE_URL` | production | The gateway calls its upstreams here; set it to the production domain. |
| `TIME_SCALE` | dev/tests | Multiplies every simulated delay and timeout. |

## API

```bash
curl -X POST https://flowshift-six.vercel.app/api/orders \
  -H 'content-type: application/json' \
  -H 'x-route-payments: new' \
  -H 'x-fault-payments: business' \
  -H 'x-flowshift-trace: 1' \
  -d '{"userId":"u_100","sku":"SKU-HOODIE","quantity":2}'
# → 402 PAYMENT_DECLINED, compensated: true, plus a _trace with every upstream attempt
```

Headers: `x-route-{users|inventory|payments}: legacy|new`, `x-fault-{service}: none|latency|timeout|error500|error503|malformed|flaky|business`, and `x-flowshift-trace: 1` to include `_trace`. Upstreams are at `/svc/{users|inventory|payments}/{v1|v2}/…`.

## Project structure

```
shared/        the contract: services, policies, faults, payload shapes, the oracle
server/        gateway engine, adapters, dummy upstreams, rate limit, AI (Gemini client, prompts, rules)
api/           Vercel functions: orders, upstream, ai, health
src/           React app: state + URL sync, flow canvas, inspector, matrix, parity, AI views
tests/         integration: contract matrix, edge requests, dev server
scripts/       local API server, live verification, demo recorder
```

## Design decisions

- **No randomness.** Faults are injected per request and ids are derived from the request content, so every run can be reproduced and compared.
- **Cold starts are real.** A sleeping serverless function can take longer than an 800 ms budget to wake up, and the gateway rightly calls that a timeout. The live verification caught this, so the app now wakes its functions when it opens.
- **Payments timeouts are not failures to undo.** When the outcome is unknown, releasing the stock could sell an item that was actually paid for, so the order is flagged for reconciliation instead.
- **AI output is never trusted blindly.** It is schema-validated, repaired once if needed, and scored by deterministic rules before it is shown.

## License

[MIT](LICENSE)
