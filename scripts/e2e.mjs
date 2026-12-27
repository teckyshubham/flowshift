/**
 * Real-browser end-to-end test of every user-facing FlowShift feature.
 *
 *   npm run e2e                                   # starts the local API + Vite, tests them, stops them
 *   npm run e2e -- --url https://flowshift-six.vercel.app --ai
 *   npm run e2e -- --screenshots e2e-shots        # PNG of the page for every failed check
 *
 * Runs under tsx (see the "e2e" npm script) so it can import the expected-behaviour
 * oracle (shared/expected.ts) and compare every response shown in the UI with it.
 *
 * Elements are located only by visible text, ARIA roles, aria-labels, labels and
 * form semantics: never by CSS class names or colours, so restyling can't break it.
 */
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import net from 'node:net';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer-core';
import { DETECT_INPUT_MAX } from '../shared/ai.ts';
import { FAULTS, POLICIES, SERVICES, USERS, CATALOG, DEFAULT_REQUEST } from '../shared/contract.ts';
import { failureMatrix, predict } from '../shared/expected.ts';
import { SAMPLES } from '../src/features/ai/samples.ts';
import { faultMeta } from '../src/lib/labels.ts';
import { PRESETS } from '../src/state/scenario.ts';
import { encodeHash } from '../src/state/url.ts';

// ------------------------------------------------------------------ options
const argv = process.argv.slice(2);
const opt = (name) => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const REMOTE_URL = opt('--url');
const SHOTS = opt('--screenshots') ? resolve(opt('--screenshots')) : undefined;
const WITH_AI = argv.includes('--ai');
const ONLY = opt('--only'); // substring filter on check names, for debugging
const CHROME = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const DESKTOP = { width: 1440, height: 900 };

if (SHOTS) mkdirSync(SHOTS, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now();

// ------------------------------------------------------------------ local servers
const children = [];

function freePort() {
  return new Promise((res, rej) => {
    const srv = net.createServer();
    srv.once('error', rej);
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => res(port));
    });
  });
}

function startChild(name, args, env) {
  const child = spawn('npx', args, { cwd: ROOT, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = '';
  child.stdout.on('data', (d) => (log += d));
  child.stderr.on('data', (d) => (log += d));
  children.push({ name, child, log: () => log });
  return child;
}

function killChildren() {
  for (const { child } of children) {
    if (child.exitCode !== null) continue;
    try {
      process.kill(-child.pid, 'SIGTERM');
    } catch {
      /* already gone */
    }
  }
}
async function killChildrenHard() {
  killChildren();
  await sleep(800);
  for (const { child } of children) {
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {
      /* already gone */
    }
  }
}
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    killChildren();
    process.exit(130);
  });
}
process.on('exit', killChildren);

async function waitForUrl(url, what, timeoutMs = 60_000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const dead = children.find((c) => c.child.exitCode !== null);
    if (dead) break;
    try {
      const r = await fetch(url);
      if (r.status < 500) return;
    } catch {
      /* not up yet */
    }
    await sleep(250);
  }
  const logs = children.map((c) => `--- ${c.name}\n${c.log()}`).join('\n');
  throw new Error(`${what} did not answer at ${url}\n${logs}`);
}

async function startLocal() {
  const apiPort = await freePort();
  const webPort = await freePort();
  const env = { ...process.env, API_PORT: String(apiPort), BROWSER: 'none' };
  delete env.GEMINI_API_KEY; // local runs check the graceful "AI not configured" state
  startChild('api', ['tsx', 'scripts/dev-api.ts'], env);
  startChild('web', ['vite', '--port', String(webPort), '--strictPort', '--host', '127.0.0.1', '--bypass-lock'], env);
  await waitForUrl(`http://127.0.0.1:${apiPort}/api/health`, 'API');
  const base = `http://127.0.0.1:${webPort}`;
  await waitForUrl(`${base}/`, 'Vite');
  await waitForUrl(`${base}/api/health`, 'Vite → API proxy');
  return base;
}

// ------------------------------------------------------------------ results
const results = [];
const C = { g: '\x1b[32m', r: '\x1b[31m', y: '\x1b[33m', d: '\x1b[2m', x: '\x1b[0m' };

function assert(cond, msg) {
  if (!cond) throw new Error(msg);
}
function eq(actual, expected, what) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`${what}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}
class Skip extends Error {}

// ------------------------------------------------------------------ page tracking
const ORDERS = '/api/orders';

/** Unexpected-problem filter: 4xx/5xx from /api/orders (failure scenarios) and the AI endpoint's documented errors are fine. */
function allowedStatus(url, status, method) {
  const p = new URL(url).pathname;
  if (p === ORDERS) return true;
  if (p === '/api/ai' && [429, 502, 503, 504].includes(status)) return true;
  void method;
  return false;
}

/** New isolated browser context (own localStorage) + page with network/console tracking. */
async function openPage(browser, { viewport = DESKTOP, theme } = {}) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  await page.setViewport(viewport);
  if (theme !== undefined) {
    await page.evaluateOnNewDocument((t) => {
      try {
        if (!sessionStorage.getItem('__e2e_theme_set')) {
          localStorage.setItem('flowshift.theme', t);
          sessionStorage.setItem('__e2e_theme_set', '1');
        }
      } catch {
        /* ignore */
      }
    }, theme);
  }
  const track = { posts: 0, orderResponses: [], aiResponses: [], problems: [] };
  page.on('pageerror', (e) => track.problems.push(`page error: ${e.message ?? e}`));
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const url = m.location()?.url ?? '';
    const st = Number(m.text().match(/status of (\d{3})/)?.[1] ?? 0);
    if (/Failed to load resource/.test(m.text()) && url && allowedStatus(url, st)) return;
    track.problems.push(`console error: ${m.text()} ${url}`);
  });
  page.on('request', (r) => {
    if (new URL(r.url()).pathname === ORDERS && r.method() === 'POST') track.posts++;
  });
  page.on('requestfailed', (r) => {
    const err = r.failure()?.errorText ?? '';
    // Aborts are normal: a newer send or unmount aborts the previous fetch.
    if (/ERR_ABORTED/.test(err)) return;
    track.problems.push(`request failed: ${r.method()} ${r.url()} ${err}`);
  });
  page.on('response', (res) => {
    const req = res.request();
    const path = new URL(res.url()).pathname;
    if (path === ORDERS && req.method() === 'POST') {
      track.orderResponses.push({
        status: res.status(),
        headers: res.headers(),
        json: res.json().catch(() => undefined),
      });
    }
    if (path === '/api/ai' && req.method() === 'POST') {
      track.aiResponses.push({ status: res.status(), json: res.json().catch(() => undefined) });
    }
    if (res.status() >= 400 && !allowedStatus(res.url(), res.status(), req.method())) {
      track.problems.push(`HTTP ${res.status()} ${req.method()} ${res.url()}`);
    }
  });
  return { context, page, track };
}

async function gotoApp(page, url) {
  await page.goto(url, { waitUntil: 'load', timeout: 60_000 });
  await page.waitForSelector('main', { timeout: 30_000 });
  await page.waitForFunction(() => document.querySelectorAll('[role="tab"]').length >= 4, { timeout: 30_000 });
}

// ------------------------------------------------------------------ in-page finders (text / ARIA only)
const CLICKABLE = 'button, [role="tab"], a, [role="button"]';

/**
 * Element handle by visible text / accessible name.
 * spec: { sel, text, exact, within (CSS attribute selector of a landmark/region), name (aria-label) }
 */
async function find(page, spec) {
  const h = await page.evaluateHandle(
    ({ sel, text, exact, within, name, re }) => {
      const roots = within ? [...document.querySelectorAll(within)] : [document];
      const norm = (s) => (s ?? '').replace(/\u200b/g, '').replace(/\s+/g, ' ').trim();
      const visible = (e) => {
        const r = e.getBoundingClientRect();
        const st = getComputedStyle(e);
        return r.width > 0 && r.height > 0 && st.visibility !== 'hidden' && st.display !== 'none';
      };
      for (const root of roots) {
        for (const e of root.querySelectorAll(sel)) {
          if (!visible(e)) continue;
          const label = norm(e.getAttribute('aria-label'));
          const t = norm(e.textContent);
          if (name !== undefined && label !== name) continue;
          if (text !== undefined) {
            const hit = re ? new RegExp(text).test(t) : exact ? t === text : t.includes(text);
            if (!hit) continue;
          }
          return e;
        }
      }
      return null;
    },
    { sel: CLICKABLE, ...spec, re: spec.text instanceof RegExp, text: spec.text instanceof RegExp ? spec.text.source : spec.text },
  );
  return h.asElement();
}

async function click(page, spec) {
  const s = typeof spec === 'string' ? { text: spec } : spec;
  const el = await find(page, s);
  if (!el) throw new Error(`No visible clickable element ${JSON.stringify(s)}`);
  await el.evaluate((e) => e.scrollIntoView({ block: 'center', inline: 'center' }));
  await el.click();
  return el;
}

/** Click the visible <label> of a visually hidden radio, like a user would. */
async function pickRadio(page, ariaLabel) {
  const label = await page.evaluateHandle((n) => {
    const input = [...document.querySelectorAll('input[type="radio"]')].find((i) => i.getAttribute('aria-label') === n);
    return input?.closest('label') ?? input ?? null;
  }, ariaLabel);
  const el = label.asElement();
  if (!el) throw new Error(`No radio "${ariaLabel}"`);
  await el.evaluate((e) => e.scrollIntoView({ block: 'center' }));
  await el.click();
  await page.waitForFunction(
    (n) => [...document.querySelectorAll('input[type="radio"]')].find((i) => i.getAttribute('aria-label') === n)?.checked === true,
    { timeout: 5000 },
    ariaLabel,
  );
}

const radioChecked = (page, ariaLabel) =>
  page.evaluate(
    (n) => [...document.querySelectorAll('input[type="radio"]')].find((i) => i.getAttribute('aria-label') === n)?.checked === true,
    ariaLabel,
  );

/** Form control by its <label> text. */
async function control(page, labelText) {
  const h = await page.evaluateHandle((t) => {
    const l = [...document.querySelectorAll('label')].find((x) => x.textContent.replace(/\s+/g, ' ').trim() === t);
    return l?.htmlFor ? document.getElementById(l.htmlFor) : (l?.querySelector('input,select,textarea') ?? null);
  }, labelText);
  const el = h.asElement();
  if (!el) throw new Error(`No form control labelled "${labelText}"`);
  return el;
}

async function selectByLabel(page, labelText, value) {
  const el = await control(page, labelText);
  await el.select(value);
}

async function typeInto(page, labelText, value) {
  const el = await control(page, labelText);
  await el.click();
  // Select everything, then type over it (one input event replaces the whole value).
  await el.evaluate((e) => e.select());
  if (value !== '') await el.type(value);
  else await page.keyboard.press('Backspace');
}

const INSPECTOR = '[aria-label="Response inspector"]';

/** Expected / Actual cell of the "Expected vs Actual" table. */
async function compareCell(page, rowLabel, col = 'expected') {
  return page.evaluate(
    ({ INSPECTOR, rowLabel, col }) => {
      const root = document.querySelector(INSPECTOR);
      const row = [...(root?.querySelectorAll('tr') ?? [])].find(
        (tr) => tr.querySelector('th[scope="row"]')?.textContent.trim() === rowLabel,
      );
      const cell = row?.querySelectorAll('td')[col === 'expected' ? 0 : 1];
      return cell ? cell.textContent.replace(/\u200b/g, '').replace(/\s+/g, ' ').trim() : null;
    },
    { INSPECTOR, rowLabel, col },
  );
}

const announcement = (page) =>
  page.evaluate((I) => document.querySelector(`${I} [role="status"]`)?.textContent.trim() ?? '', INSPECTOR);

/** Is there a status pill in the inspector whose text is exactly `status` + `code`? */
async function inspectorPill(page) {
  return page.evaluate((I) => {
    const root = document.querySelector(I);
    if (!root) return null;
    for (const e of root.querySelectorAll('span')) {
      const t = e.textContent.replace(/\s+/g, ' ').trim();
      if (/^\d{3}\s?[A-Z_·\s]*$/.test(t) && e.querySelector('span')) return t.replace(/\s+/g, '');
    }
    return null;
  }, INSPECTOR);
}

const codeLabel = (e) => e.code ?? (e.degraded.length > 0 ? 'CREATED · DEGRADED' : 'CREATED');
const pillText = (e) => `${e.status}${codeLabel(e)}`.replace(/\s+/g, '');

/** The prediction shown in the inspector equals the oracle's. */
async function assertPrediction(page, exp, what) {
  await page
    .waitForFunction(
      ({ I, want }) => {
        const root = document.querySelector(I);
        const row = [...(root?.querySelectorAll('tr') ?? [])].find((tr) => tr.querySelector('th')?.textContent.trim() === 'HTTP status');
        return row?.querySelectorAll('td')[0]?.textContent.trim() === want;
      },
      { timeout: 5000 },
      { I: INSPECTOR, want: String(exp.status) },
    )
    .catch(() => {});
  eq(await compareCell(page, 'HTTP status'), String(exp.status), `${what}: expected HTTP status in the compare table`);
  eq(await compareCell(page, 'Error code'), exp.code ?? '—', `${what}: expected error code in the compare table`);
  const pill = await inspectorPill(page);
  eq(pill, pillText(exp), `${what}: status pill`);
}

/** Send (by click or keyboard), wait for the response to render, and check it against the oracle. */
async function sendAndCheck(page, track, exp, what, { via = 'click' } = {}) {
  for (let attempt = 1; ; attempt++) {
    const before = track.orderResponses.length;
    const posts = track.posts;
    if (via === 'click') await click(page, { text: 'Send request', sel: 'button' });
    else if (via === 'keyboard') {
      await page.keyboard.down('Control');
      await page.keyboard.press('Enter');
      await page.keyboard.up('Control');
    } else await via();
    const end = Date.now() + 30_000;
    while (track.orderResponses.length <= before) {
      if (Date.now() > end) throw new Error(`${what}: no /api/orders response (POSTs sent: ${track.posts - posts})`);
      await sleep(50);
    }
    const res = track.orderResponses.at(-1);
    const json = await res.json;
    if (res.status === 429 && json?.error?.code === 'RATE_LIMITED' && attempt < 3) {
      const wait = Number(res.headers['retry-after'] ?? 10);
      console.log(`${C.y}  ! rate limited by the deployment, waiting ${wait}s${C.x}`);
      await sleep(wait * 1000 + 500);
      continue;
    }
    await page.waitForFunction((I) => /^Response /.test(document.querySelector(`${I} [role="status"]`)?.textContent ?? ''), { timeout: 15_000 }, INSPECTOR);
    const ann = await announcement(page);
    const want = `Response ${exp.status} ${codeLabel(exp)}. Matches expected contract.`;
    if (ann !== want) {
      const mism = await page.evaluate((I) => document.querySelector(`${I} [role="alert"]`)?.textContent ?? '', INSPECTOR);
      throw new Error(`${what}: announced "${ann}", want "${want}". ${mism}`);
    }
    eq(res.status, exp.status, `${what}: HTTP status on the wire`);
    const pill = await inspectorPill(page);
    eq(pill, pillText(exp), `${what}: actual status pill`);
    const badge = await page.evaluate((I) => /matches expected contract/i.test(document.querySelector(I)?.innerText ?? ''), INSPECTOR);
    assert(badge, `${what}: "Matches expected contract" badge not visible`);
    return { status: res.status, headers: res.headers, json };
  }
}

/** Scenario currently selected in the UI, read from the radios. */
async function uiScenario(page) {
  return page.evaluate(
    ({ SERVICES, labels }) => {
      const radios = [...document.querySelectorAll('input[type="radio"]')];
      const routing = {};
      const faults = {};
      for (const s of SERVICES) {
        const v = radios.find((r) => r.name === `version-${s}` && r.checked);
        const f = radios.find((r) => r.name === `fault-${s}` && r.checked);
        routing[s] = v?.value;
        faults[s] = f?.value;
      }
      void labels;
      return { routing, faults };
    },
    { SERVICES, labels: null },
  );
}

async function uiRequest(page) {
  const user = await (await control(page, 'Customer')).evaluate((e) => e.value);
  let userId = user;
  if (user === '__custom__') userId = await (await control(page, 'Custom user id')).evaluate((e) => e.value);
  const sku = await (await control(page, 'Product')).evaluate((e) => e.value);
  const quantity = Number(await (await control(page, 'Qty')).evaluate((e) => e.value));
  return { userId, sku, quantity };
}

const selectedTab = (page, listLabel = 'Views') =>
  page.evaluate(
    (l) => document.querySelector(`[role="tablist"][aria-label="${l}"] [role="tab"][aria-selected="true"]`)?.textContent.trim(),
    listLabel,
  );

async function clickTab(page, name, listLabel = 'Views') {
  await click(page, { sel: `[role="tablist"][aria-label="${listLabel}"] [role="tab"]`, text: name });
  await page.waitForFunction(
    ({ l, n }) => document.querySelector(`[role="tablist"][aria-label="${l}"] [role="tab"][aria-selected="true"]`)?.textContent.includes(n),
    { timeout: 5000 },
    { l: listLabel, n: name },
  );
}

// innerText (visible text only); comparisons are case-insensitive because CSS may uppercase headings.
const bodyText = (page) => page.evaluate(() => document.body.innerText);
const has = (hay, needle) => hay.toLowerCase().includes(needle.toLowerCase());
const waitText = (page, text, timeout = 15_000, root = 'body') =>
  page.waitForFunction(
    ({ t, r }) => (document.querySelector(r)?.innerText ?? '').toLowerCase().includes(t.toLowerCase()),
    { timeout, polling: 100 },
    { t: text, r: root },
  );

const scenarioOf = (routing, faults) => ({ routing: { ...routing }, faults: { ...faults } });
const LEGACY = { users: 'legacy', inventory: 'legacy', payments: 'legacy' };
const NEW = { users: 'new', inventory: 'new', payments: 'new' };
const HEALTHY = { users: 'none', inventory: 'none', payments: 'none' };
const faultRadio = (s, f) => `${POLICIES[s].label}: ${faultMeta(f, s).label}`;
const versionRadio = (s, v) => `${POLICIES[s].label}: ${v === 'new' ? 'New v2' : 'Legacy v1'}`;

// ------------------------------------------------------------------ checks
function defineChecks(BASE) {
  const checks = [];
  const check = (name, fn, opts = {}) => checks.push({ name, fn, opts });

  // 1 ----------------------------------------------------------------------
  check('1. Page loads: title, landmarks, no console/page/network errors', async ({ page }) => {
    await gotoApp(page, BASE);
    const title = await page.title();
    assert(/FlowShift/.test(title), `title "${title}" lacks FlowShift`);
    await sleep(1500); // let warm-up requests settle
    const txt = await bodyText(page);
    for (const t of ['FlowShift', 'Scenarios', 'Upstream services', 'Send request']) assert(has(txt, t), `missing text "${t}"`);
  });

  // 2 ----------------------------------------------------------------------
  check('2. Top bar: 4 tabs by click and keyboard, GitHub link', async ({ page }) => {
    await gotoApp(page, BASE);
    const tabs = await page.$$eval('[role="tablist"][aria-label="Views"] [role="tab"]', (els) => els.map((e) => e.textContent.trim()));
    eq(tabs, ['Flow', 'Failure matrix', 'Parity check', 'AI detect'], 'top tabs');
    const panelHas = async (text) => {
      const ok = has(await page.evaluate(() => document.querySelector('main [role="tabpanel"]')?.innerText ?? ''), text);
      assert(ok, `tab panel does not show "${text}"`);
    };
    const content = { 'Failure matrix': 'Every upstream × every fault', 'Parity check': 'Run parity check', 'AI detect': 'Detect a flow with AI', Flow: 'Upstream services' };
    for (const name of ['Failure matrix', 'Parity check', 'AI detect', 'Flow']) {
      await clickTab(page, name);
      await panelHas(content[name]);
    }
    // keyboard: roving focus on the tablist
    await page.$eval('[role="tablist"][aria-label="Views"] [role="tab"][aria-selected="true"]', (e) => e.focus());
    const state = () =>
      page.evaluate(() => {
        const tabs = [...document.querySelectorAll('[role="tablist"][aria-label="Views"] [role="tab"]')];
        return {
          selected: tabs.find((t) => t.getAttribute('aria-selected') === 'true')?.textContent.trim(),
          focused: document.activeElement?.textContent.trim(),
          tabbable: tabs.filter((t) => t.tabIndex === 0).map((t) => t.textContent.trim()),
        };
      });
    const expectKey = async (key, name) => {
      await page.keyboard.press(key);
      await sleep(80);
      const s = await state();
      eq(s, { selected: name, focused: name, tabbable: [name] }, `after ${key}`);
      await panelHas(content[name]);
    };
    await expectKey('ArrowRight', 'Failure matrix');
    await expectKey('ArrowRight', 'Parity check');
    await expectKey('ArrowRight', 'AI detect');
    await expectKey('ArrowRight', 'Flow'); // wraps
    await expectKey('ArrowLeft', 'AI detect'); // wraps back
    await expectKey('Home', 'Flow');
    await expectKey('End', 'AI detect');
    await expectKey('Home', 'Flow');
    // GitHub
    const gh = await page.evaluate(() => {
      const a = [...document.querySelectorAll('a')].find((x) => /github/i.test(x.getAttribute('aria-label') ?? '') || /github\.com/.test(x.href));
      return a ? { href: a.href, target: a.target, rel: a.rel, name: a.getAttribute('aria-label') } : null;
    });
    assert(gh, 'no GitHub link');
    eq(gh.href, 'https://github.com/teckyshubham/flowshift', 'GitHub href');
    eq(gh.target, '_blank', 'GitHub target');
    // rel=noreferrer implies noopener (HTML spec); accept either.
    assert(/\bnoopener\b|\bnoreferrer\b/.test(gh.rel), `GitHub rel "${gh.rel}" lacks noopener/noreferrer`);
    assert(/new tab/i.test(gh.name ?? ''), 'GitHub link name should say it opens in a new tab');
  });

  // 3 ----------------------------------------------------------------------
  check('3. Theme toggle flips html[data-theme] and persists across reload', async ({ page }) => {
    await gotoApp(page, BASE);
    const theme = () => page.evaluate(() => document.documentElement.dataset.theme);
    const stored = () => page.evaluate(() => localStorage.getItem('flowshift.theme'));
    const def = await theme();
    assert(def === 'light' || def === 'dark', `default theme "${def}"`);
    const other = def === 'dark' ? 'light' : 'dark';
    console.log(`${C.d}    default theme on a fresh profile: ${def}${C.x}`);
    const clickToggle = async () => {
      const btn = await page.evaluateHandle(() =>
        [...document.querySelectorAll('button')].find((b) => /theme/i.test(b.getAttribute('aria-label') ?? '')) ?? null,
      );
      const el = btn.asElement();
      assert(el, 'no theme toggle (button whose accessible name mentions "theme")');
      await el.click();
    };
    const label1 = await page.evaluate(() => [...document.querySelectorAll('button')].find((b) => /theme/i.test(b.getAttribute('aria-label') ?? ''))?.getAttribute('aria-label'));
    assert(new RegExp(other, 'i').test(label1 ?? ''), `toggle label "${label1}" should offer the ${other} theme`);
    await clickToggle();
    await page.waitForFunction((t) => document.documentElement.dataset.theme === t, { timeout: 3000 }, other);
    eq(await stored(), other, 'stored theme after toggle');
    await page.reload({ waitUntil: 'load' });
    await page.waitForSelector('main');
    eq(await theme(), other, 'theme after reload');
    await sleep(200);
    eq(await theme(), other, 'theme after reload (post-hydration)');
    await clickToggle();
    await page.waitForFunction((t) => document.documentElement.dataset.theme === t, { timeout: 3000 }, def);
    await page.reload({ waitUntil: 'load' });
    await page.waitForSelector('main');
    await sleep(200);
    eq(await theme(), def, 'theme after toggling back and reload');
  });

  // 4 ----------------------------------------------------------------------
  check('4. Every preset: prediction updates, real response matches the oracle', async ({ page, track }) => {
    await gotoApp(page, BASE);
    let routing = { ...LEGACY };
    for (const p of PRESETS) {
      await click(page, { sel: 'button', text: p.name, exact: true });
      await page.waitForFunction(
        (n) => [...document.querySelectorAll('button[aria-pressed]')].find((b) => b.textContent.trim() === n)?.getAttribute('aria-pressed') === 'true',
        { timeout: 3000 },
        p.name,
      );
      if (p.routing) routing = { ...p.routing };
      const scenario = scenarioOf(routing, p.faults);
      eq(await uiScenario(page), scenario, `${p.name}: radios after preset`);
      const exp = predict(scenario, DEFAULT_REQUEST);
      await assertPrediction(page, exp, p.name);
      await sendAndCheck(page, track, exp, p.name);
      console.log(`${C.d}    ${p.name.padEnd(18)} → ${exp.status} ${codeLabel(exp)} ✓${C.x}`);
    }
  });

  // 5 ----------------------------------------------------------------------
  check('5. Fault pickers: all 3 services × 8 faults, predicted and verified live', async ({ page, track }) => {
    await gotoApp(page, BASE);
    // mixed routing to exercise both adapters: Users v2, Inventory v1, Payments v2
    await pickRadio(page, versionRadio('users', 'new'));
    await pickRadio(page, versionRadio('payments', 'new'));
    const routing = { users: 'new', inventory: 'legacy', payments: 'new' };
    for (const s of SERVICES) {
      for (const f of FAULTS) {
        await pickRadio(page, faultRadio(s, f));
        const scenario = scenarioOf(routing, { ...HEALTHY, [s]: f });
        eq(await uiScenario(page), scenario, `${s}/${f}: radios`);
        const exp = predict(scenario, DEFAULT_REQUEST);
        await assertPrediction(page, exp, `${s}/${f}`);
        // the fault hint under the card names the fault
        const hint = await page.evaluate((l) => document.body.innerText.toLowerCase().includes(`${l}.`.toLowerCase()), faultMeta(f, s).label);
        assert(hint, `${s}/${f}: fault hint "${faultMeta(f, s).label}." not shown`);
        await sendAndCheck(page, track, exp, `${s}/${f}`);
      }
      await pickRadio(page, faultRadio(s, 'none'));
    }
  });

  // 6 ----------------------------------------------------------------------
  check('6. Legacy/New switches and "Migrate all to v2": progress, lanes, verified runs', async ({ page, track }) => {
    await gotoApp(page, BASE);
    const progress = () =>
      page.evaluate(() => {
        const bar = document.querySelector('[role="progressbar"]');
        return { now: bar?.getAttribute('aria-valuenow'), text: document.body.innerText.match(/(\d)\s*\/\s*3 on v2/i)?.[0].replace(/\s+/g, '').toLowerCase() };
      });
    const lanes = () =>
      page.evaluate(() =>
        [...document.querySelectorAll('[role="group"][aria-label*="routed to"]')].map((g) => g.getAttribute('aria-label')).sort(),
      );
    await click(page, { sel: 'button', text: 'All on v1' });
    eq(await progress(), { now: '0', text: '0/3onv2' }, 'progress at start');
    eq(await lanes(), ['Inventory routed to Legacy v1', 'Payments routed to Legacy v1', 'Users routed to Legacy v1'], 'lanes at start');
    const routing = { ...LEGACY };
    let n = 0;
    for (const s of SERVICES) {
      await pickRadio(page, versionRadio(s, 'new'));
      routing[s] = 'new';
      n++;
      await page.waitForFunction((n) => document.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow') === String(n), { timeout: 3000 }, n);
      eq((await progress()).text, `${n}/3onv2`, `progress after ${s} → v2`);
      assert((await lanes()).includes(`${POLICIES[s].label} routed to New v2`), `${s} lane not routed to New v2`);
      const exp = predict(scenarioOf(routing, HEALTHY), DEFAULT_REQUEST);
      await sendAndCheck(page, track, exp, `${n}/3 on v2`);
      const spans = (await track.orderResponses.at(-1).json)?._trace?.spans ?? [];
      const ver = spans.filter((x) => x.service === s).map((x) => x.version);
      assert(ver.length > 0 && ver.every((v) => v === 'new'), `${s} spans not on v2: ${ver}`);
    }
    await click(page, { sel: 'button', text: 'All on v1' });
    await page.waitForFunction(() => document.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow') === '0', { timeout: 3000 });
    await click(page, { sel: 'button', text: 'Migrate all to v2' });
    await page.waitForFunction(() => document.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow') === '3', { timeout: 3000 });
    eq((await progress()).text, '3/3onv2', 'progress after Migrate all');
    eq(await lanes(), ['Inventory routed to New v2', 'Payments routed to New v2', 'Users routed to New v2'], 'lanes after Migrate all');
    for (const s of SERVICES) assert(await radioChecked(page, versionRadio(s, 'new')), `${s} switch not on New`);
    await sendAndCheck(page, track, predict(scenarioOf(NEW, HEALTHY), DEFAULT_REQUEST), 'all on v2');
    // a version switch back makes the old run stale
    await pickRadio(page, versionRadio('inventory', 'legacy'));
    await waitText(page, 'Scenario changed since the last run', 5000, INSPECTOR);
  });

  // 7 ----------------------------------------------------------------------
  check('7. Request form: customers, custom id, product, quantity, Ctrl+Enter', async ({ page, track }) => {
    await gotoApp(page, BASE);
    const opts = await (await control(page, 'Customer')).evaluate((s) => [...s.options].map((o) => ({ v: o.value, t: o.textContent.trim() })));
    eq(opts.length, Object.keys(USERS).length + 1, 'customer option count');
    for (const [uid, u] of Object.entries(USERS)) assert(opts.some((o) => o.v === uid && o.t.includes(u.name)), `no option for ${uid}`);
    assert(opts.at(-1).t.startsWith('Custom id'), 'last option should be "Custom id…"');
    const scenario = scenarioOf(LEGACY, HEALTHY);
    for (const uid of Object.keys(USERS)) {
      await selectByLabel(page, 'Customer', uid);
      const req = { ...DEFAULT_REQUEST, userId: uid };
      const exp = predict(scenario, req);
      await assertPrediction(page, exp, uid);
      // Total row reflects the loyalty tier
      const total = await compareCell(page, 'Total');
      eq(total, new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(exp.total / 100), `${uid}: expected total`);
    }
    await sendAndCheck(page, track, predict(scenario, { ...DEFAULT_REQUEST, userId: 'u_300' }), 'u_300');
    // custom id
    assert(!(await page.evaluate(() => [...document.querySelectorAll('label')].some((l) => l.textContent.trim() === 'Custom user id'))), 'custom input visible too early');
    await selectByLabel(page, 'Customer', '__custom__');
    await page.waitForFunction(() => [...document.querySelectorAll('label')].some((l) => l.textContent.trim() === 'Custom user id'), { timeout: 3000 });
    eq(await (await control(page, 'Custom user id')).evaluate((e) => e.value), 'u_999', 'default custom id');
    await typeInto(page, 'Custom user id', '__proto__');
    eq((await uiRequest(page)).userId, '__proto__', 'custom id typed');
    let req = { ...DEFAULT_REQUEST, userId: '__proto__' };
    let exp = predict(scenario, req);
    await assertPrediction(page, exp, '__proto__');
    await sendAndCheck(page, track, exp, '__proto__');
    await typeInto(page, 'Custom user id', 'a.b');
    req = { ...DEFAULT_REQUEST, userId: 'a.b' };
    exp = predict(scenario, req);
    eq([exp.status, exp.code], [400, 'INVALID_REQUEST'], 'oracle for a.b');
    await assertPrediction(page, exp, 'a.b');
    await sendAndCheck(page, track, exp, 'a.b');
    // product + quantity
    await selectByLabel(page, 'Customer', 'u_200');
    await page.waitForFunction(() => ![...document.querySelectorAll('label')].some((l) => l.textContent.trim() === 'Custom user id'), { timeout: 3000 });
    const skus = await (await control(page, 'Product')).evaluate((s) => [...s.options].map((o) => o.value));
    eq(skus, Object.keys(CATALOG), 'product options');
    await selectByLabel(page, 'Product', 'SKU-MUG');
    await typeInto(page, 'Qty', '3');
    eq(await uiRequest(page), { userId: 'u_200', sku: 'SKU-MUG', quantity: 3 }, 'request after edits');
    exp = predict(scenario, { userId: 'u_200', sku: 'SKU-MUG', quantity: 3 });
    await assertPrediction(page, exp, 'mug × 3');
    eq(await compareCell(page, 'Total'), '$44.97', 'mug × 3 total');
    // ⌘/Ctrl+Enter from anywhere on the Flow tab
    await page.$eval('main', (m) => m.focus());
    await sendAndCheck(page, track, exp, 'Ctrl+Enter', { via: 'keyboard' });
    // The field can be emptied while typing; on blur it snaps back to the real quantity.
    await typeInto(page, 'Qty', '');
    eq(await (await control(page, 'Qty')).evaluate((e) => e.value), '', 'quantity field can be emptied while typing');
    await page.keyboard.press('Tab');
    eq((await uiRequest(page)).quantity, 3, 'empty quantity snaps back on blur');
    // Out of range: 0 is ignored (stays 3), 150 clamps to 99 once the field loses focus.
    await typeInto(page, 'Qty', '0');
    await page.keyboard.press('Tab');
    eq((await uiRequest(page)).quantity, 3, 'quantity 0 is rejected');
    await typeInto(page, 'Qty', '150');
    await page.keyboard.press('Tab');
    eq((await uiRequest(page)).quantity, 99, 'quantity clamps to 99');
  });

  // 8 ----------------------------------------------------------------------
  check('8. Canvas: 5 nodes, Preview flow (no backend), Replay, zoom controls', async ({ page, track }) => {
    await gotoApp(page, BASE);
    const REGION = '[aria-label="Request flow"]';
    await page.waitForFunction((r) => /api gateway/i.test(document.querySelector(r)?.innerText ?? ''), { timeout: 10_000 }, REGION);
    const titles = await page.evaluate((r) => document.querySelector(r).innerText, REGION);
    for (const t of ['Client', 'API Gateway', 'Users', 'Inventory', 'Payments']) assert(titles.includes(t), `node "${t}" missing`);
    const lanes = await page.$$eval(`${REGION} [role="group"][aria-label*="routed to"]`, (g) => g.length);
    eq(lanes, 3, 'service nodes with lanes');
    await waitText(page, 'Expected flow', 3000, REGION);
    // Preview without a backend call
    await click(page, { sel: 'button', text: 'Payment declined', exact: true });
    const posts = track.posts;
    await click(page, { within: REGION, sel: 'button', text: 'Preview flow' });
    await waitText(page, 'Simulated replay of the prediction', 3000, REGION);
    await waitText(page, 'replaying', 3000, REGION);
    await page.waitForFunction((r) => !/replaying/i.test(document.querySelector(r)?.innerText ?? ''), { timeout: 15_000 }, REGION);
    eq(track.posts - posts, 0, 'POST /api/orders during Preview flow');
    // Real run, then Replay
    const exp = predict(scenarioOf(LEGACY, { ...HEALTHY, payments: 'business' }), DEFAULT_REQUEST);
    await sendAndCheck(page, track, exp, 'payment declined');
    await waitText(page, 'Live trace', 5000, REGION);
    await page.waitForFunction(
      (r) => [...document.querySelectorAll(`${r} button`)].find((b) => b.textContent.includes('Replay'))?.disabled === false,
      { timeout: 20_000 },
      REGION,
    );
    const postsBeforeReplay = track.posts;
    await click(page, { within: REGION, sel: 'button', text: 'Replay' });
    await waitText(page, 'replaying', 3000, REGION);
    await page.waitForFunction((r) => !/replaying/i.test(document.querySelector(r)?.innerText ?? ''), { timeout: 20_000 }, REGION);
    eq(track.posts - postsBeforeReplay, 0, 'Replay must not call the API');
    // client node shows the final status after replay
    assert(has(await page.evaluate((r) => document.querySelector(r).innerText, REGION), 'PAYMENT_DECLINED'), 'client node lacks final code');
    // Zoom
    const scale = () =>
      page.evaluate((r) => {
        for (const e of document.querySelectorAll(`${r} *`)) {
          const m = e.style?.transform?.match(/scale\(([\d.]+)\)/);
          if (m) return Number(m[1]);
        }
        return null;
      }, REGION);
    const s0 = await scale();
    assert(s0 !== null, 'no zoomable viewport');
    await click(page, { within: REGION, sel: 'button', name: 'Zoom in' });
    await sleep(400);
    const s1 = await scale();
    assert(s1 > s0, `zoom in: ${s0} → ${s1}`);
    await click(page, { within: REGION, sel: 'button', name: 'Zoom out' });
    await click(page, { within: REGION, sel: 'button', name: 'Zoom out' });
    await sleep(400);
    const s2 = await scale();
    assert(s2 < s1, `zoom out: ${s1} → ${s2}`);
    await click(page, { within: REGION, sel: 'button', name: 'Fit to view' });
    await sleep(500);
    const s3 = await scale();
    assert(Math.abs(s3 - s0) < 0.02, `fit to view should restore ~${s0}, got ${s3}`);
  });

  // 9 ----------------------------------------------------------------------
  check('9. Inspector tabs: compare, response, timeline, decisions, request id', async ({ page, track }) => {
    await gotoApp(page, BASE);
    await click(page, { sel: 'button', text: 'Flaky users', exact: true });
    const exp = predict(scenarioOf(LEGACY, { ...HEALTHY, users: 'flaky' }), DEFAULT_REQUEST);
    // before a run: Response tab invites a send, Timeline is simulated
    await clickTab(page, 'Response', 'Inspector sections');
    await waitText(page, 'Send the request to see the real body', 3000, INSPECTOR);
    await clickTab(page, 'Timeline', 'Inspector sections');
    await waitText(page, 'Simulated', 3000, INSPECTOR);
    await clickTab(page, 'Expected vs Actual', 'Inspector sections');
    const { headers, json } = await sendAndCheck(page, track, exp, 'flaky users');
    const reqId = headers['x-request-id'];
    assert(reqId, 'no x-request-id response header');
    const spans = json._trace.spans;
    eq(spans.length, exp.calls.length, 'trace spans vs oracle calls');
    // compare: every Actual cell has a ✓ (row matches) – use text equality
    for (const row of ['HTTP status', 'Error code', 'Retryable', 'Compensated', 'Reconcile', 'Degraded', 'Retry-After', 'Total']) {
      eq(await compareCell(page, row, 'actual'), await compareCell(page, row, 'expected'), `compare row ${row}`);
    }
    const calls = await page.evaluate((I) => {
      const cols = [...document.querySelectorAll(`${I} h3`)].filter((h) => /calls$/.test(h.textContent.trim()));
      return cols.map((h) => h.parentElement.querySelectorAll('li').length);
    }, INSPECTOR);
    eq(calls, [exp.calls.length, spans.length], 'expected/actual call lists');
    // Response
    await clickTab(page, 'Response', 'Inspector sections');
    const resp = await page.evaluate((I) => document.querySelector(`${I} [role="tabpanel"]`).innerText, INSPECTOR);
    assert(has(resp, 'HTTP/1.1') && resp.includes(String(exp.status)), 'response status line');
    assert(has(resp, 'x-request-id') && resp.includes(reqId), 'x-request-id header row');
    assert(resp.includes('"orderId"') || resp.includes('orderId'), 'JSON body with orderId');
    assert(has(resp, 'x-degraded') === exp.degraded.length > 0, 'x-degraded header presence');
    // Timeline: one bar per upstream attempt
    await clickTab(page, 'Timeline', 'Inspector sections');
    const bars = await page.evaluate((I) => document.querySelector(`${I} ol[aria-label^="Upstream calls"]`)?.children.length ?? -1, INSPECTOR);
    eq(bars, spans.length, 'timeline rows');
    assert(!(await page.evaluate((I) => /simulated from/i.test(document.querySelector(I).innerText), INSPECTOR)), 'timeline still simulated after run');
    // Decisions
    await clickTab(page, 'Decisions', 'Inspector sections');
    const decided = await page.evaluate((I) => {
      const h = [...document.querySelectorAll(`${I} h3`)].find((x) => x.textContent.includes('What the gateway decided'));
      return h ? h.parentElement.querySelectorAll('li').length : -1;
    }, INSPECTOR);
    assert(decided > 0, `gateway decisions list empty (${decided})`);
    eq(decided, json._trace.decisions.length, 'decisions count');
    const why = await page.evaluate((I) => {
      const h = [...document.querySelectorAll(`${I} h3`)].find((x) => x.textContent.includes('Why'));
      return h ? h.parentElement.querySelectorAll('li').length : -1;
    }, INSPECTOR);
    eq(why, exp.explanation.length, 'expected-contract explanation count');
    // Request id footer
    const foot = await page.evaluate((I) => document.querySelector(I).innerText, INSPECTOR);
    assert(new RegExp(`Request id\\s+${reqId}`).test(foot), `request id ${reqId} not shown`);
    // inspector tabs by keyboard too
    await page.$eval('[role="tablist"][aria-label="Inspector sections"] [role="tab"][aria-selected="true"]', (e) => e.focus());
    await page.keyboard.press('Home');
    eq(await selectedTab(page, 'Inspector sections'), 'Expected vs Actual', 'inspector Home key');
  });

  // 10 ---------------------------------------------------------------------
  check('10. Failure matrix: 24 rows = oracle, verify all 24/24, open a row in Flow', async ({ page, track }) => {
    await gotoApp(page, BASE);
    await clickTab(page, 'Failure matrix');
    const rows = await page.evaluate(() =>
      [...document.querySelectorAll('button[aria-label^="Open "]')]
        .filter((b) => b.getAttribute('aria-label').endsWith('in Flow and run it'))
        .map((b) => ({ name: b.getAttribute('aria-label'), text: b.closest('tr').textContent.replace(/\s+/g, '') })),
    );
    eq(rows.length, 24, 'matrix rows');
    const matrix = failureMatrix(DEFAULT_REQUEST, LEGACY);
    matrix.forEach((r, i) => {
      const name = `Open ${POLICIES[r.service].label} ${faultMeta(r.fault, r.service).label} in Flow and run it`;
      eq(rows[i].name, name, `row ${i} name`);
      const code = r.expected.code ?? (r.expected.degraded.length > 0 ? 'DEGRADED' : 'CREATED');
      assert(rows[i].text.includes(`${r.expected.status}${code}`), `row "${name}" should show ${r.expected.status} ${code}`);
    });
    const posts = track.posts;
    await click(page, { sel: 'button', text: /^Verify all 24/ });
    await page.waitForFunction(() => /24\/24 verified/i.test(document.body.innerText), { timeout: 120_000, polling: 250 });
    const summary = await page.evaluate(() => [...document.querySelectorAll('[role="status"]')].map((e) => e.textContent).join(' '));
    assert(/24\/24 verified/i.test(summary) && !/failed/i.test(summary), `summary "${summary}"`);
    assert(track.posts - posts >= 24, `only ${track.posts - posts} live requests`);
    const verified = await page.evaluate(() => (document.querySelector('table')?.innerText.match(/verified/gi) ?? []).length);
    eq(verified, 24, 'rows marked verified');
    // open a row
    const target = matrix.find((r) => r.service === 'inventory' && r.fault === 'error503');
    await click(page, { sel: 'button', name: `Open Inventory ${faultMeta('error503', 'inventory').label} in Flow and run it` });
    await page.waitForFunction(() => document.querySelector('[role="tablist"][aria-label="Views"] [aria-selected="true"]')?.textContent.includes('Flow'), { timeout: 5000 });
    await page.waitForFunction((I) => /^Response /.test(document.querySelector(`${I} [role="status"]`)?.textContent ?? ''), { timeout: 20_000 }, INSPECTOR);
    eq(await uiScenario(page), scenarioOf(LEGACY, { ...HEALTHY, inventory: 'error503' }), 'scenario opened from matrix');
    eq(await announcement(page), `Response ${target.expected.status} ${target.expected.code}. Matches expected contract.`, 'opened row run');
    eq(await inspectorPill(page), pillText(target.expected), 'pill after opening row');
  });

  // 11 ---------------------------------------------------------------------
  check('11. Parity check: safe to migrate when healthy; renders for a failure', async ({ page, track }) => {
    await gotoApp(page, BASE);
    await clickTab(page, 'Parity check');
    await waitText(page, 'Predicted: identical responses (201 on both)', 3000);
    const before = track.posts;
    await click(page, { sel: 'button', text: 'Run parity check' });
    await waitText(page, 'Safe to migrate', 30_000);
    eq(track.posts - before, 2, 'parity sends one legacy + one new request');
    const txt = await bodyText(page);
    assert(has(txt, 'All on Legacy v1') && has(txt, 'All on New v2'), 'both cards rendered');
    eq((txt.match(/matches contract/gi) ?? []).length, 2, 'both sides match the contract');
    assert(has(txt, 'What the adapters translate'), 'adapter dialect section');
    // failure fault set
    await clickTab(page, 'Flow');
    await click(page, { sel: 'button', text: 'Payment timeout', exact: true });
    await clickTab(page, 'Parity check');
    await waitText(page, 'Payments: Timeout', 3000);
    await waitText(page, 'Predicted: identical responses (504 PAYMENT_STATUS_UNKNOWN on both)', 3000);
    await click(page, { sel: 'button', text: 'Run parity check' });
    await page.waitForFunction(() => /Safe to migrate|Not identical/i.test(document.body.innerText), { timeout: 30_000 });
    const t2 = await bodyText(page);
    assert(has(t2, 'Safe to migrate'), 'payment timeout: legacy and new should still be identical');
    assert((t2.match(/PAYMENT_STATUS_UNKNOWN/gi) ?? []).length >= 2, 'both cards show 504 PAYMENT_STATUS_UNKNOWN');
  });

  // 12 ---------------------------------------------------------------------
  check('12. URL hash: updates, restores in a fresh page, hashchange applies', async ({ page, context }) => {
    await gotoApp(page, BASE);
    eq(await page.evaluate(() => location.hash), encodeHash({ scenario: scenarioOf(LEGACY, HEALTHY), request: DEFAULT_REQUEST }, 'flow'), 'initial hash');
    await pickRadio(page, versionRadio('inventory', 'new'));
    await pickRadio(page, faultRadio('payments', 'timeout'));
    await pickRadio(page, faultRadio('users', 'flaky'));
    await selectByLabel(page, 'Product', 'SKU-KEYBOARD');
    await typeInto(page, 'Qty', '4');
    const state = {
      scenario: scenarioOf({ users: 'legacy', inventory: 'new', payments: 'legacy' }, { users: 'flaky', inventory: 'none', payments: 'timeout' }),
      request: { userId: 'u_100', sku: 'SKU-KEYBOARD', quantity: 4 },
    };
    await page.waitForFunction((h) => location.hash === h, { timeout: 3000 }, encodeHash(state, 'flow'));
    const url = await page.evaluate(() => location.href);
    const exp = predict(state.scenario, state.request);
    // fresh page, same link
    const p2 = await context.newPage();
    await p2.setViewport(DESKTOP);
    await gotoApp(p2, url);
    eq(await uiScenario(p2), state.scenario, 'restored scenario');
    eq(await uiRequest(p2), state.request, 'restored request');
    await assertPrediction(p2, exp, 'restored');
    eq(await inspectorPill(p2), await inspectorPill(page), 'same prediction pill in both pages');
    // tab is part of the hash
    await clickTab(p2, 'Parity check');
    await p2.waitForFunction(() => location.hash.startsWith('#t=parity'), { timeout: 3000 });
    // hashchange: edit the hash in place
    const next = { scenario: scenarioOf(NEW, { ...HEALTHY, inventory: 'business' }), request: { userId: 'u_200', sku: 'SKU-MUG', quantity: 1 } };
    await p2.evaluate((h) => {
      location.hash = h;
    }, encodeHash(next, 'flow'));
    await p2.waitForFunction(() => document.querySelector('[role="tablist"][aria-label="Views"] [aria-selected="true"]')?.textContent.includes('Flow'), { timeout: 3000 });
    await p2.waitForFunction((l) => [...document.querySelectorAll('input[type="radio"]')].find((i) => i.getAttribute('aria-label') === l)?.checked, { timeout: 3000 }, faultRadio('inventory', 'business'));
    eq(await uiScenario(p2), next.scenario, 'scenario after hashchange');
    eq(await uiRequest(p2), next.request, 'request after hashchange');
    await assertPrediction(p2, predict(next.scenario, next.request), 'after hashchange');
    // garbage hash falls back to defaults without crashing
    await p2.evaluate(() => {
      location.hash = '#t=nope&f=boom';
    });
    await sleep(300);
    eq(await uiScenario(p2), scenarioOf(LEGACY, HEALTHY), 'scenario after an invalid hash');
    await p2.close();
  });

  // 13 ---------------------------------------------------------------------
  check('13. AI detect tab + "Explain with AI" drawer', async ({ page, track }) => {
    await gotoApp(page, BASE);
    await clickTab(page, 'AI detect');
    const ta = await page.evaluateHandle(() => {
      const l = [...document.querySelectorAll('label')].find((x) => x.textContent.includes('Paste API code'));
      return l ? document.getElementById(l.htmlFor) : null;
    });
    const textarea = ta.asElement();
    assert(textarea, 'no labelled textarea');
    const detectBtn = () => find(page, { sel: 'button', text: /^Detect/ });
    const counter = () => page.evaluate(() => document.body.innerText.match(/([\d,]+) \/ ([\d,]+)/)?.[0]);
    const max = DETECT_INPUT_MAX.toLocaleString('en-US');
    eq(await counter(), `0 / ${max}`, 'empty counter');
    assert(await (await detectBtn()).evaluate((b) => b.disabled), 'Detect should be disabled when empty');
    for (const s of SAMPLES) {
      await click(page, { sel: 'button', text: s.label, exact: true });
      eq(await textarea.evaluate((e) => e.value), s.input, `${s.label} fills the textarea`);
      eq(await counter(), `${s.input.length.toLocaleString('en-US')} / ${max}`, `${s.label} counter`);
      assert(!(await (await detectBtn()).evaluate((b) => b.disabled)), 'Detect enabled with input');
    }
    await click(page, { sel: 'button', text: 'Clear', exact: true });
    eq(await textarea.evaluate((e) => e.value), '', 'Clear empties the textarea');
    assert(await (await detectBtn()).evaluate((b) => b.disabled), 'Detect disabled after Clear');
    await textarea.type('   ');
    assert(await (await detectBtn()).evaluate((b) => b.disabled), 'Detect disabled for whitespace only');
    eq(await counter(), `3 / ${max}`, 'counter counts typed characters');
    await click(page, { sel: 'button', text: SAMPLES[0].label, exact: true });

    const aiOutcome = async (what) => {
      const end = Date.now() + 90_000;
      while (track.aiResponses.length === 0) {
        if (Date.now() > end) throw new Error(`${what}: no /api/ai response`);
        await sleep(100);
      }
      const r = track.aiResponses.shift();
      return { status: r.status, json: await r.json };
    };
    const skipIfBusy = (r, what) => {
      const e = r.json?.error;
      if (r.status !== 200 && e && (e.code === 'AI_RATE_LIMITED' || (e.code === 'AI_UPSTREAM_ERROR' && /high demand|overload|unavailable|try again/i.test(e.message)))) {
        throw new Skip(`${what}: Gemini busy (${e.code}: ${e.message})`);
      }
    };

    track.aiResponses.length = 0;
    await (await detectBtn()).click();
    let skipped;
    if (!WITH_AI) {
      const r = await aiOutcome('detect');
      eq([r.status, r.json?.error?.code], [503, 'AI_NOT_CONFIGURED'], '/api/ai without a key');
      await waitText(page, "AI isn't configured yet", 5000);
      const t = await bodyText(page);
      assert(has(t, 'GEMINI_API_KEY') && has(t, 'Everything else in FlowShift works'), 'not-configured card content');
    } else {
      let r = await aiOutcome('detect');
      if (r.status !== 200) {
        console.log(`${C.y}    detect answered ${r.status} ${r.json?.error?.code}: retrying once${C.x}`);
        await sleep(4000);
        const retry = await find(page, { sel: 'button', text: 'Try again' });
        if (retry) await retry.click();
        else await (await detectBtn()).click();
        r = await aiOutcome('detect retry');
      }
      try {
        skipIfBusy(r, 'detect');
        eq(r.status, 200, `detect status (${JSON.stringify(r.json?.error)})`);
        await page.waitForFunction(() => /Rules check \d+\/100/i.test(document.body.innerText), { timeout: 15_000 });
        const out = await page.evaluate(() => ({
          diagram: !!document.querySelector('[role="img"][aria-label^="Request flow: client calls"]'),
          flow: !!document.querySelector('[aria-label="Detected flow"]'),
          rows: document.querySelectorAll('[aria-label="Expected response per failure"] tbody tr').length,
          score: document.body.innerText.match(/Rules check (\d+)\/100/i)?.[1],
        }));
        assert(out.flow && out.diagram, 'detected flow diagram not rendered');
        assert(out.rows > 0, 'failure table empty');
        console.log(`${C.d}    AI detect: ${out.rows} failure rows, rules score ${out.score}/100${C.x}`);
      } catch (e) {
        if (e instanceof Skip) skipped = e.message;
        else throw e;
      }
    }

    // Explain drawer
    await clickTab(page, 'Flow');
    await click(page, { sel: 'button', text: 'Payment declined', exact: true });
    await sendAndCheck(page, track, predict(scenarioOf(LEGACY, { ...HEALTHY, payments: 'business' }), DEFAULT_REQUEST), 'payment declined');
    track.aiResponses.length = 0;
    const explainBtn = await click(page, { sel: 'button', text: 'Explain with AI' });
    await page.waitForSelector('[role="dialog"]', { timeout: 5000 });
    const dlg = await page.evaluate(() => {
      const d = document.querySelector('[role="dialog"]');
      const lb = d.getAttribute('aria-labelledby');
      return {
        modal: d.getAttribute('aria-modal'),
        labelled: lb ? (document.getElementById(lb)?.textContent ?? '').replace(/\s+/g, ' ') : '',
        focusInside: d.contains(document.activeElement),
      };
    });
    eq(dlg.modal, 'true', 'aria-modal');
    assert(/402/.test(dlg.labelled) && /PAYMENT_DECLINED/.test(dlg.labelled), `dialog title "${dlg.labelled}"`);
    assert(dlg.focusInside, 'focus moved into the dialog');
    eq(await explainBtn.evaluate((b) => b.getAttribute('aria-expanded')), 'true', 'trigger aria-expanded');
    if (!WITH_AI) {
      const r = await aiOutcome('explain');
      eq([r.status, r.json?.error?.code], [503, 'AI_NOT_CONFIGURED'], 'explain without a key');
      await waitText(page, "AI isn't configured yet", 5000, '[role="dialog"]');
    } else {
      const r = await aiOutcome('explain');
      try {
        skipIfBusy(r, 'explain');
        eq(r.status, 200, `explain status (${JSON.stringify(r.json?.error)})`);
        await waitText(page, 'Root cause', 15_000, '[role="dialog"]');
        const t = await page.evaluate(() => document.querySelector('[role="dialog"]').innerText);
        assert(has(t, 'What the client sees') && has(t, 'Migration note'), 'explanation sections');
      } catch (e) {
        if (e instanceof Skip) skipped = [skipped, e.message].filter(Boolean).join('; ');
        else throw e;
      }
    }
    // Tab stays trapped inside the dialog
    for (let i = 0; i < 6; i++) await page.keyboard.press('Tab');
    assert(await page.evaluate(() => document.querySelector('[role="dialog"]').contains(document.activeElement)), 'focus escaped the dialog');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('[role="dialog"]'), { timeout: 3000 });
    const back = await page.evaluate(() => document.activeElement?.textContent.includes('Explain with AI'));
    assert(back, 'focus did not return to "Explain with AI"');
    eq(await explainBtn.evaluate((b) => b.getAttribute('aria-expanded')), 'false', 'trigger aria-expanded after close');
    if (skipped) throw new Skip(skipped);
  });

  // 14 ---------------------------------------------------------------------
  check('14. Responsive 375×812: no horizontal overflow on any tab, Send works', async ({ page, track }) => {
    await page.setViewport({ width: 375, height: 812, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    await gotoApp(page, BASE);
    const overflow = () =>
      page.evaluate(() => {
        const se = document.scrollingElement;
        const over = [...document.querySelectorAll('body *')]
          .filter((e) => e.getBoundingClientRect().right > innerWidth + 1 && getComputedStyle(e).position !== 'fixed')
          .filter((e) => !e.closest('[style*="overflow"], .sr-only'))
          .slice(0, 3)
          .map((e) => `${e.tagName.toLowerCase()} "${(e.getAttribute('aria-label') ?? e.textContent).trim().slice(0, 30)}"`);
        return { sw: se.scrollWidth, w: innerWidth, over };
      });
    for (const tab of ['Flow', 'Failure matrix', 'Parity check', 'AI detect', 'Flow']) {
      await clickTab(page, tab);
      await sleep(300);
      const o = await overflow();
      assert(o.sw <= o.w, `${tab}: page scrollWidth ${o.sw} > ${o.w} (e.g. ${o.over.join(', ')})`);
    }
    await click(page, { sel: 'button', text: 'Users down', exact: true });
    await sendAndCheck(page, track, predict(scenarioOf(LEGACY, { ...HEALTHY, users: 'error503' }), DEFAULT_REQUEST), 'mobile send');
    const o = await overflow();
    assert(o.sw <= o.w, `after a run: scrollWidth ${o.sw} > ${o.w}`);
    // AI tab with a sample loaded
    await clickTab(page, 'AI detect');
    await click(page, { sel: 'button', text: SAMPLES[1].label, exact: true });
    const o2 = await overflow();
    assert(o2.sw <= o2.w, `AI tab with sample: scrollWidth ${o2.sw} > ${o2.w}`);
  });

  // 15 ---------------------------------------------------------------------
  check('15. Accessibility smoke: names, one main landmark, visible focus', async ({ page, track }) => {
    await gotoApp(page, BASE);
    const unnamed = async (where) => {
      const snap = await page.accessibility.snapshot({ interestingOnly: false });
      const bad = [];
      const ROLES = new Set(['button', 'link', 'textbox', 'combobox', 'radio', 'checkbox', 'spinbutton', 'tab', 'searchbox', 'slider', 'switch', 'menuitem']);
      const walk = (n) => {
        if (ROLES.has(n.role) && !(n.name ?? '').trim()) bad.push(n.role);
        n.children?.forEach(walk);
      };
      walk(snap);
      assert(bad.length === 0, `${where}: controls without an accessible name: ${bad.join(', ')}`);
      const dom = await page.evaluate(() =>
        [...document.querySelectorAll('button, input, select, textarea, a[href]')]
          .filter((e) => {
            const name = (e.getAttribute('aria-label') ?? '').trim() || (e.labels?.[0]?.textContent ?? '').trim() || (e.textContent ?? '').trim() || (e.getAttribute('title') ?? '').trim();
            const lb = e.getAttribute('aria-labelledby');
            return !name && !(lb && document.getElementById(lb)?.textContent.trim());
          })
          .map((e) => e.outerHTML.slice(0, 80)),
      );
      assert(dom.length === 0, `${where}: unnamed controls ${dom.join(' | ')}`);
    };
    const mains = await page.evaluate(() => document.querySelectorAll('main, [role="main"]').length);
    eq(mains, 1, 'main landmarks');
    eq(await page.evaluate(() => document.querySelectorAll('[role="banner"], body > div header[role="banner"]').length >= 1), true, 'banner landmark');
    eq(await page.evaluate(() => document.documentElement.lang), 'en', 'html lang');
    await unnamed('Flow (before run)');
    await sendAndCheck(page, track, predict(scenarioOf(LEGACY, HEALTHY), DEFAULT_REQUEST), 'happy');
    await unnamed('Flow (after run)');
    for (const t of ['Response', 'Timeline', 'Decisions']) {
      await clickTab(page, t, 'Inspector sections');
      await unnamed(`Inspector ${t}`);
    }
    for (const t of ['Failure matrix', 'Parity check', 'AI detect']) {
      await clickTab(page, t);
      await unnamed(t);
    }
    // headings: exactly one h1 on page-style tabs
    // focus-visible after Tab on a fresh load
    await page.reload({ waitUntil: 'load' });
    await page.waitForSelector('main');
    await page.keyboard.press('Tab');
    const f1 = await page.evaluate(() => ({
      tag: document.activeElement?.tagName,
      text: document.activeElement?.textContent.trim().slice(0, 40),
      visible: document.activeElement?.matches(':focus-visible'),
      outline: (() => {
        const s = getComputedStyle(document.activeElement);
        return s.outlineStyle !== 'none' || s.boxShadow !== 'none';
      })(),
    }));
    assert(f1.tag !== 'BODY' && f1.visible, `first Tab: ${JSON.stringify(f1)}`);
    assert(f1.outline, `first Tab target has no visible focus ring: ${JSON.stringify(f1)}`);
    assert(/Skip to content/i.test(f1.text), `first Tab should reach the skip link, got "${f1.text}"`);
    await page.keyboard.press('Enter');
    await sleep(100);
    eq(await page.evaluate(() => document.activeElement?.id), 'main', 'skip link moves focus to main');
    for (let i = 0; i < 3; i++) await page.keyboard.press('Tab');
    const f2 = await page.evaluate(() => ({ visible: document.activeElement?.matches(':focus-visible'), tag: document.activeElement?.tagName }));
    assert(f2.visible && f2.tag !== 'BODY', `later Tab: ${JSON.stringify(f2)}`);
  });

  // 16 ---------------------------------------------------------------------
  for (const theme of ['light', 'dark']) {
    check(`16. Smoke in the ${theme} theme: load, happy path, matrix`, async ({ page, track }) => {
      await gotoApp(page, BASE);
      eq(await page.evaluate(() => document.documentElement.dataset.theme), theme, 'html[data-theme]');
      await click(page, { sel: 'button', text: 'Happy path', exact: true });
      await sendAndCheck(page, track, predict(scenarioOf(LEGACY, HEALTHY), DEFAULT_REQUEST), `happy (${theme})`);
      await clickTab(page, 'Failure matrix');
      const n = await page.$$eval('button[aria-label$="in Flow and run it"]', (b) => b.length);
      eq(n, 24, 'matrix rows');
      // text must not be invisible: body text colour differs from the page background
      const contrast = await page.evaluate(() => {
        const s = getComputedStyle(document.body);
        return s.color !== s.backgroundColor;
      });
      assert(contrast, 'body text colour equals background colour');
      eq(await page.evaluate(() => document.documentElement.dataset.theme), theme, 'theme unchanged after navigation');
    }, { theme });
  }

  return checks;
}

// ------------------------------------------------------------------ runner
let browser;
let exitCode = 0;
try {
  let BASE = REMOTE_URL?.replace(/\/$/, '');
  if (!BASE) {
    process.stdout.write('Starting local API and Vite… ');
    BASE = await startLocal();
    console.log(`up at ${BASE}`);
  }
  if (!REMOTE_URL && WITH_AI) console.log(`${C.y}--ai against the local server: there is no GEMINI_API_KEY here, expect AI checks to fail.${C.x}`);
  browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: true,
    args: ['--no-first-run', '--no-default-browser-check', '--force-color-profile=srgb'],
  });
  // Warm Vite's dependency optimiser / serverless functions so check 1 isn't a cold start.
  {
    const { context, page } = await openPage(browser);
    await gotoApp(page, BASE).catch(() => {});
    await sleep(REMOTE_URL ? 2500 : 1500);
    await context.close();
  }
  console.log(`Testing ${BASE}${WITH_AI ? ' (with real AI)' : ''}\n`);
  for (const c of defineChecks(BASE)) {
    if (ONLY && !c.name.includes(ONLY)) continue;
    const started = Date.now();
    const { context, page, track } = await openPage(browser, { theme: c.opts.theme });
    let status = 'PASS';
    let detail = '';
    try {
      await c.fn({ page, track, context });
      await sleep(150);
      if (track.problems.length > 0) throw new Error(`unexpected browser errors:\n      ${[...new Set(track.problems)].join('\n      ')}`);
    } catch (e) {
      if (e instanceof Skip) {
        status = 'SKIP';
        detail = e.message;
      } else {
        status = 'FAIL';
        detail = e?.message ?? String(e);
        if (SHOTS) {
          const file = join(SHOTS, `${c.name.replace(/[^\w]+/g, '-').slice(0, 60)}.png`);
          await page.screenshot({ path: file, fullPage: true }).catch(() => {});
          detail += `\n      screenshot: ${file}`;
        }
      }
    }
    const ms = Date.now() - started;
    results.push({ name: c.name, status, detail, ms });
    const col = status === 'PASS' ? C.g : status === 'SKIP' ? C.y : C.r;
    console.log(`${col}${status}${C.x} ${c.name} ${C.d}(${(ms / 1000).toFixed(1)} s)${C.x}${detail ? `\n      ${detail}` : ''}`);
    await context.close().catch(() => {});
  }
} catch (e) {
  console.error(`${C.r}FATAL${C.x}`, e);
  exitCode = 1;
} finally {
  await browser?.close().catch(() => {});
  await killChildrenHard();
}

const pass = results.filter((r) => r.status === 'PASS').length;
const fail = results.filter((r) => r.status === 'FAIL').length;
const skip = results.filter((r) => r.status === 'SKIP').length;
console.log(
  `\n${fail === 0 && exitCode === 0 ? C.g : C.r}${pass} passed, ${fail} failed, ${skip} skipped${C.x} in ${((Date.now() - t0) / 1000).toFixed(1)} s`,
);
if (skip > 0) console.log(`${C.y}Skipped:${C.x}\n${results.filter((r) => r.status === 'SKIP').map((r) => `  ${r.name}: ${r.detail}`).join('\n')}`);
process.exit(fail > 0 || exitCode !== 0 ? 1 : 0);
