# FlowShift user guide

FlowShift shows how one API request travels through a gateway and its upstream services, and what the client gets back when any of those services fails. Use it to plan and check a migration from a legacy (v1) service to a new (v2) one, without guessing how the failures behave.

**Live app:** https://flowshift-six.vercel.app · **Walkthrough video:** [FlowShift-Walkthrough.mp4](https://github.com/teckyshubham/flowshift/releases/download/v1.0.0/FlowShift-Walkthrough.mp4)

---

## Contents

1. [Quick start: a 2-minute tour](#1-quick-start-a-2-minute-tour)
2. [How the demo system works](#2-how-the-demo-system-works)
3. [The screen at a glance](#3-the-screen-at-a-glance)
4. [Flow tab](#4-flow-tab)
5. [Explain with AI](#5-explain-with-ai)
6. [Failure matrix tab](#6-failure-matrix-tab)
7. [Parity check tab](#7-parity-check-tab)
8. [AI detect tab](#8-ai-detect-tab)
9. [Sharing a scenario](#9-sharing-a-scenario)
10. [Themes, keyboard, phone and accessibility](#10-themes-keyboard-phone-and-accessibility)
11. [Using FlowShift for your own migration](#11-using-flowshift-for-your-own-migration)
12. [Calling the API directly](#12-calling-the-api-directly)
13. [Run, test and deploy your own copy](#13-run-test-and-deploy-your-own-copy)
14. [Troubleshooting and FAQ](#14-troubleshooting-and-faq)
15. [Glossary](#15-glossary)

---

## 1. Quick start: a 2-minute tour

1. Open https://flowshift-six.vercel.app.
2. Under **Scenarios**, click **Happy path**, then click **Send request** (or press <kbd>⌘</kbd>/<kbd>Ctrl</kbd> + <kbd>Enter</kbd>).
   The request animates from the Client through the API Gateway to Users, Inventory and Payments. The panel on the right shows **Matches expected contract**.
3. Click **Payment declined**, then **Send request**. The client gets `402 PAYMENT_DECLINED`, and a dashed violet line shows the gateway releasing the stock it reserved.
4. Click **Explain with AI**. Gemini explains the root cause in plain English.
5. Open the **Failure matrix** tab and click **Verify all 24 against live API**. All 24 rows turn to *verified*.
6. Open **AI detect**, click the **Express checkout** sample, then **Detect flow & failures**.

That covers the main features. The rest of this guide explains each one in detail.

---

## 2. How the demo system works

FlowShift ships with a small, real order system so there is something to migrate:

```mermaid
flowchart LR
    C[Client] -->|POST /api/orders| G[API Gateway]
    G -->|1. get profile| U["Users<br/>v1 legacy · v2 new"]
    G -->|2. reserve stock| I["Inventory<br/>v1 legacy · v2 new"]
    G -->|3. charge card| P["Payments<br/>v1 legacy · v2 new"]
    G -.->|undo: release stock| I
```

- **Every upstream has two versions.** `v1` (legacy) and `v2` (new) return different JSON shapes. Adapters in the gateway translate both into the same internal format, so the client sees the same response whichever version answered.
- **Each service has its own rules** (its *policy*):

| Service | Critical? | Timeout | Retries | If it fails for good |
|---|---|---|---|---|
| **Users** | No | 800 ms | 1 | The order continues with a guest profile and is marked *degraded* (still `201`). |
| **Inventory** | Yes | 800 ms | 2 | The order stops; Payments is never called. |
| **Payments** | Yes | 1500 ms | **0**: charging is not safe to repeat | The reserved stock is released, or the order is flagged for reconciliation if the charge result is unknown. |

- **Faults are injected on purpose.** Each request carries headers that tell a service to be slow, time out, return an error and so on (see [faults](#inject-a-fault)).
- **Every answer is checked twice.** A separate model (the *oracle*) predicts the correct response for any combination of versions and faults. FlowShift compares every real response with that prediction.

---

## 3. The screen at a glance

![The Flow tab: scenarios and services on the left, the live flow in the middle, and the response inspector on the right](screenshots/flow-payment-declined.png)

| Area | What it's for |
|---|---|
| **Top bar** | Switch between the four tabs (**Flow**, **Failure matrix**, **Parity check**, **AI detect**), toggle light/dark theme, open the GitHub repo. |
| **Left panel** | Pick a scenario, follow migration progress, switch each service between v1 and v2, inject faults, edit the request, and send it. |
| **Middle: canvas** | The request flow. Nodes are the client, gateway and services; lines show each call and its result. |
| **Right: inspector** | The response: expected vs actual, raw JSON, timeline, and the gateway's decisions. |

---

## 4. Flow tab

### Scenarios

One click sets up a known situation. Every service's version and fault are set for you; then press **Send request**.

| Scenario | What happens | Client gets |
|---|---|---|
| **Happy path** | Every upstream answers. | `201 Created` |
| **Flaky users** | Users fails once with 503; the retry succeeds. | `201 Created` |
| **Users down** | Users is not critical, so the gateway falls back to a guest profile. | `201 Created`, degraded |
| **Inventory outage** | Inventory is retried twice, then the gateway gives up. Payments is never called. | `503 INVENTORY_UNAVAILABLE` + `Retry-After: 30` |
| **Payment declined** | The card is declined; the gateway releases the reserved stock (*compensation*). | `402 PAYMENT_DECLINED` |
| **Payment timeout** | Payments doesn't answer in time. It's not retried, because the charge might have gone through. The stock is kept and the order is flagged for reconciliation. | `504 PAYMENT_STATUS_UNKNOWN` |
| **Fully migrated** | All three services on v2, healthy. | `201 Created`, faster |

### Migration progress

Shows how many services are on v2 (for example **1/3 on v2**). **Migrate all to v2** moves every service to the new version at once.

### Upstream services

Each service has a card with:

- **v1 Legacy / v2 New**: which version the gateway calls.
- **Badges**: *Critical* or *Non-critical*, number of retries, and timeout.
- **Inject fault**: the fault this service will simulate on the next request.

#### Inject a fault

| Fault | What the service does |
|---|---|
| **Healthy** | Answers normally. |
| **Slow** | Answers late, but still within the timeout. |
| **Timeout** | Never answers in time; the gateway gives up at the timeout. |
| **500** | Returns an internal server error. |
| **503** | Returns "service unavailable". |
| **Malformed body** | Returns `200` with a body that doesn't match the expected shape. |
| **Flaky** | Fails once with 503, then works on the next attempt. |
| **Not found / Out of stock / Card declined** | A business rejection (404, 409 or 402). These are never retried, because retrying would get the same answer. |

Under the fault chips, a one-line hint explains what the selected fault means for that service.

### The request

| Field | Meaning |
|---|---|
| **Customer** | `u_100` Asha Rao (gold), `u_200` Kabir Mehta (standard), `u_300` Lena Fischer (gold), or **Custom id…** to type any id. Gold customers get 10% off. |
| **Product** | Hoodie ($49.99), Mug ($14.99) or Keyboard ($89.99). |
| **Qty** | 1 to 99. You can clear the field while typing; when you leave it, it goes back to the last valid number (or 99 if higher). |

Ids may use letters, digits, `_` and `-` only (up to 64 characters). Anything else gets a `400 INVALID_REQUEST`, which is also predicted correctly.

### Send the request

Click **Send request** or press <kbd>⌘</kbd>/<kbd>Ctrl</kbd> + <kbd>Enter</kbd> anywhere on the Flow tab. The request goes to the real deployed API, with your versions and faults sent as headers.

### Read the canvas

- **Before sending**, the canvas shows the *expected* flow. **Preview flow** animates that prediction without calling the API.
- **After sending**, it replays the *real* trace with the real timings. **Replay** plays it again.
- Each service node shows its version, result (for example *Healthy*, *Card declined*, *Slow*), number of attempts and time taken.
- Node colours: green border = fine; **amber** = it failed but the order continued (degraded); **red** = it caused the request to fail.

| Line | Meaning |
|---|---|
| Green | Call succeeded |
| Amber | Retried, or degraded to a fallback |
| Red | Call failed |
| Dashed violet | Compensation: the gateway undoing an earlier step (releasing stock) |

Use the **+ / − / ⤢** buttons in the corner to zoom and fit the view. You can also drag to pan.

### The inspector

![Inspector timeline: each upstream attempt on a time axis](screenshots/inspector-timeline.png)

| Tab | What it shows |
|---|---|
| **Expected vs Actual** | The status pill, **Matches expected contract** (or exactly what differs), a field-by-field table (HTTP status, error code, retryable, compensated, reconcile, degraded, Retry-After, total), and the expected vs actual list of upstream calls. |
| **Response** | The raw JSON body and the important headers. |
| **Timeline** | Every upstream attempt on a time axis, including retries, waits between retries, and compensation. |
| **Decisions** | The gateway's reasoning in order, for example "Payments declined the card → release reservation → return 402". |

The **request id** at the bottom matches the `requestId` in the response, so you can find it in logs.

---

## 5. Explain with AI

After any request, click **Explain with AI** in the inspector. A drawer opens with:

- a one-line summary,
- **Root cause**: what happened, with the real timings,
- **What the client sees**,
- **Why this is correct**: why the gateway's answer follows the rules,
- **Suggested fixes**, and a **Migration note**.

![Explain with AI drawer for a declined payment](screenshots/ai-explain.png)

Close it with **×** or <kbd>Esc</kbd>. The explanation is generated by Google Gemini from the real trace; nothing about your browser is sent.

---

## 6. Failure matrix tab

![Failure matrix: 24 of 24 verified](screenshots/failure-matrix.png)

A reference sheet of every service × every fault (with the other services healthy) for your current versions. Columns:

| Column | Meaning |
|---|---|
| **Upstream fault** | Which service fails and how. |
| **Client gets** | The exact status and error code. |
| **Gateway does** | Pass through, retried ×N, fallback, saga (release stock), or flag for reconciliation. |
| **Client should** | What a client app should do: show confirmation, retry with backoff, retry after 30 s, don't retry, or reconcile. |
| **Live check** | The result of checking that row against the real API, with its timing. |

- **Verify all 24 against live API** sends all 24 requests and marks each row *verified* (or shows what differs). The counter shows e.g. **24/24 verified**.
- The **→** button on a row opens that exact scenario in the Flow tab.

Use this table as the contract to share with the teams whose apps call your API.

---

## 7. Parity check tab

![Parity check: legacy vs new](screenshots/parity.png)

Sends the same request through **all-legacy (v1)** and **all-new (v2)** and compares the two responses.

- **Safe to migrate: responses identical** means the client can't tell the difference. Otherwise, each differing field is listed.
- Each side shows its status, total time, gateway time and number of upstream calls, plus the JSON body.
- **What the adapters translate** shows how each v1 and v2 payload is mapped to the same internal shape.

Inject faults on the Flow tab first to check parity for a failure case, not only the happy path.

---

## 8. AI detect tab

Use this for **your own API**. Paste code, a spec or a description, and Gemini works out the flow and the right response for every failure.

![AI detect: the detected flow, the failure table and the rules check](screenshots/ai-detect.png)

### Input

- **API code** in any language (for example an Express route that calls other services),
- an **OpenAPI** spec or snippet,
- a **cURL** command, or
- a **plain-English description** ("first we check the rider, then we hold the fare…").

Up to 20,000 characters; the counter under the box shows how much is used. Try the samples: **Express checkout**, **OpenAPI /transfers**, **Ride booking (plain English)**. Click **Detect flow & failures** or press <kbd>⌘</kbd>/<kbd>Ctrl</kbd> + <kbd>Enter</kbd>. A result usually takes 4–8 seconds.

### Output

| Section | What it tells you |
|---|---|
| **Detected flow** | A diagram of the endpoint and each upstream call, in order, with its timeout and retries. Red = critical, green = can degrade, amber = not idempotent (never retried). A short summary follows. |
| **What the client gets when an upstream fails** | For every step × failure: status code, error code, what the gateway should do, and what the client should do (Retry, Retry after delay, Don't retry, Reconcile). |
| **Rules check (score /100)** | Fixed rules re-check the AI's answer: no unsafe retries, critical failures never reported as success, timeouts map to 504, business rejections not retried, earlier side effects undone, and more. Errors and warnings are listed with the reason. |
| **Migration risks** | Risky patterns the AI spotted in your input, such as retrying a payment without an idempotency key. |

The AI suggests; the rules verify. Treat a warning as something to discuss with your team, not as an automatic fix.

---

## 9. Sharing a scenario

The address bar always holds the current state, for example:

```
https://flowshift-six.vercel.app/#t=flow&r=lnl&f=none.flaky.none&u=u_100&k=SKU-HOODIE&q=2
```

| Part | Meaning |
|---|---|
| `t` | Tab: `flow`, `matrix`, `parity` or `ai` |
| `r` | Version per service in the order Users, Inventory, Payments: `l` = legacy, `n` = new |
| `f` | Fault per service, same order, separated by `.` |
| `u`, `k`, `q` | Customer id, product SKU, quantity |

Copy the URL into a ticket or chat; whoever opens it sees exactly the same setup.

---

## 10. Themes, keyboard, phone and accessibility

- **Theme:** light is the default. The moon / sun button in the top bar switches, and the choice is remembered on that browser.
- **Keyboard:** everything works without a mouse. <kbd>Tab</kbd> moves between controls, arrow keys move between tabs, <kbd>⌘</kbd>/<kbd>Ctrl</kbd> + <kbd>Enter</kbd> sends, <kbd>Esc</kbd> closes the AI drawer.
- **Phone:** works down to 375 px wide; panels stack vertically.
- **Accessibility:** all controls have screen-reader labels, text meets WCAG AA contrast in both themes, and animations respect the system "reduce motion" setting.

<img src="screenshots/flow-dark.png" alt="Dark theme" width="720">

---

## 11. Using FlowShift for your own migration

A suggested workflow:

1. **Map your flow.** Paste your current endpoint's code into **AI detect**. Check that the steps, criticality and retries look right.
2. **Fix risks first.** Read the **Rules check** and **Migration risks**. Common findings: payment retries without idempotency keys, missing timeouts, swallowed errors.
3. **Agree the failure contract.** Use the failure table (and the **Failure matrix** in the demo as an example) to agree with client teams what each failure returns and what they should do.
4. **Migrate one service at a time.** In the demo, switch one service to v2, run **Verify all 24** and the **Parity check**, then move to the next. Do the same in your system with contract tests.
5. **Share scenarios.** Paste URLs from section 9 into tickets so everyone tests the same case.

---

## 12. Calling the API directly

All features are backed by a public HTTP API.

```bash
curl -X POST https://flowshift-six.vercel.app/api/orders \
  -H 'content-type: application/json' \
  -H 'x-route-payments: new' \
  -H 'x-fault-payments: business' \
  -H 'x-flowshift-trace: 1' \
  -d '{"userId":"u_100","sku":"SKU-HOODIE","quantity":2}'
```

### Request headers

| Header | Values | Default |
|---|---|---|
| `x-route-users` / `x-route-inventory` / `x-route-payments` | `legacy`, `new` | `legacy` |
| `x-fault-users` / `x-fault-inventory` / `x-fault-payments` | `none`, `latency`, `timeout`, `error500`, `error503`, `malformed`, `flaky`, `business` | `none` |
| `x-flowshift-trace` | `1` adds a `_trace` with every upstream attempt | off |

### Success (`201`)

```json
{
  "orderId": "ord_…", "status": "confirmed",
  "user": { "id": "u_100", "name": "Asha Rao", "tier": "gold" },
  "item": { "sku": "SKU-HOODIE", "quantity": 2, "unitPrice": 4999 },
  "total": 8998, "currency": "USD",
  "reservationId": "res_…", "paymentId": "pay_…",
  "degraded": []
}
```

Amounts are in cents. If Users failed and a guest profile was used, `degraded` is `["users"]` and the response has an `x-degraded: users` header.

### Error

```json
{
  "error": {
    "code": "PAYMENT_DECLINED",
    "message": "…",
    "service": "payments",
    "retryable": false,
    "compensated": true,
    "requestId": "req_…"
  }
}
```

| Field | Meaning |
|---|---|
| `retryable` | Whether the client may safely retry the same request later. |
| `compensated` | The stock reservation was released. |
| `reconcile` | The payment result is unknown: stock is kept and the order needs a manual or automatic check. **Don't retry blindly.** |

A `503` also carries `Retry-After: 30`.

| Status | Codes |
|---|---|
| 400 | `INVALID_REQUEST` |
| 402 | `PAYMENT_DECLINED` |
| 404 | `USER_NOT_FOUND` |
| 409 | `OUT_OF_STOCK` |
| 429 | `RATE_LIMITED` (more than 120 orders per minute from one IP) |
| 502 | `INVENTORY_ERROR`, `INVENTORY_BAD_RESPONSE`, `PAYMENTS_ERROR`, `PAYMENT_STATUS_UNKNOWN` (malformed payment reply) |
| 503 | `INVENTORY_UNAVAILABLE`, `PAYMENTS_UNAVAILABLE` |
| 504 | `INVENTORY_TIMEOUT`, `PAYMENT_STATUS_UNKNOWN` |

The upstream services can also be called on their own at `/svc/{users|inventory|payments}/{v1|v2}/…`, with an `x-fault` header.

---

## 13. Run, test and deploy your own copy

### Run locally

Requires Node 22+.

```bash
git clone https://github.com/teckyshubham/flowshift.git
cd flowshift
npm install
cp .env.example .env.local   # optional: add GEMINI_API_KEY for the AI features
npm run dev                  # UI: http://localhost:5173 · API: http://localhost:8787
```

Without a Gemini key everything works except the two AI features, which show an "AI isn't configured yet" card.

### Environment variables

| Variable | Purpose |
|---|---|
| `GEMINI_API_KEY` | Free key from https://aistudio.google.com/apikey. Server-side only, never sent to the browser. |
| `GEMINI_MODEL` | Optional. Preferred model; if it's busy or unavailable the app falls back through a list of other models. |
| `UPSTREAM_BASE_URL` | Production only: the base URL the gateway calls its upstreams on (your deployment's domain). |
| `TIME_SCALE` | Dev/tests: multiplies every simulated delay and timeout (e.g. `0.2` for fast tests). |

### Tests

| Command | What it checks |
|---|---|
| `npm run check` | Type-check, lint, all unit/component/contract tests (380+), production build. |
| `npm test` | Tests only, including the contract matrix: the real gateway against the oracle for all 512 fault combinations × both versions. |
| `npm run e2e` | 17 real-browser checks that click through every feature, in both themes and at phone size. Needs Chrome. |
| `npm run e2e -- --url https://your-app.vercel.app --ai` | The same checks against a deployment, including real AI calls. |
| `npx tsx scripts/verify-live.ts https://your-app.vercel.app` | 80 API scenarios against a deployment, each compared with the oracle. |

### Deploy to Vercel

1. Fork the repo, then import it at https://vercel.com/new (framework: Vite; no other settings needed).
2. In **Settings → Environment Variables**, add `GEMINI_API_KEY` (mark it *Sensitive*) and `UPSTREAM_BASE_URL` = your production URL.
3. Redeploy. Every push to `main` deploys again automatically.

### Recording videos

| Command | Output |
|---|---|
| `node scripts/record-demo.mjs <url> <dir>` | 2-minute captioned demo, 1920×1200. |
| `node scripts/record-walkthrough.mjs <url> <dir>` | Narrated, subtitled walkthrough of every feature (macOS `say` voice; `VOICE` and `RATE` env vars). |
| `node scripts/record-reel.mjs <url> <dir>` | 60-second vertical (9:16) reel with big captions, plus cover images. |

All three need Chrome and ffmpeg.

---

## 14. Troubleshooting and FAQ

**The first request is slow or a Users call times out.**
The services run on serverless functions that sleep when idle. The app wakes them when it opens; if you were very quick, send again.

**"AI isn't configured yet."**
No `GEMINI_API_KEY` is set on the server. Add it (section 13) and redeploy.

**"High demand" or a rate-limit message from the AI.**
Free Gemini models are sometimes busy. The app already tries several models; wait a few seconds and try again. The AI endpoints allow 20 requests per minute per visitor.

**A row in the matrix shows a mismatch.**
Open it with **→** and look at **Expected vs Actual**: the table shows the exact field that differs. On a cold start, a timeout can appear where the service was just slow to wake; verify again.

**`429 RATE_LIMITED` from `/api/orders`.**
More than 120 orders in a minute from one IP. Wait a minute.

**Is my data stored?**
No. Orders are simulated and nothing is saved. AI requests are sent to Gemini with `store: false`.

**Can I point it at my real services?**
Not directly: the demo system is self-contained. Use **AI detect** to analyse your own API, and copy the gateway patterns (`server/gateway.ts`) and the oracle approach (`shared/expected.ts`) into your codebase.

---

## 15. Glossary

| Term | Meaning |
|---|---|
| **Upstream** | A service the gateway calls (Users, Inventory, Payments). |
| **Legacy / new** | The old (v1) and new (v2) version of a service during a migration. |
| **Critical** | If it fails, the whole request fails. |
| **Degraded** | A non-critical service failed, a fallback was used, and the request still succeeded. |
| **Idempotent** | Safe to repeat: calling it twice has the same effect as once. Payments is *not*, so it's never retried. |
| **Retry / backoff** | Trying a failed call again, waiting a little longer each time. |
| **Compensation (saga)** | Undoing an earlier step when a later one fails, e.g. releasing reserved stock after a declined card. |
| **Reconciliation** | Checking later whether a payment with an unknown result actually happened, instead of charging again. |
| **Contract** | The agreed response for each situation, which clients can rely on. |
| **Oracle** | The independent model that predicts the correct response, used to check the real gateway. |
| **Parity** | Legacy and new produce the same response for the same request. |
