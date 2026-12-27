/**
 * Records a narrated, subtitled walkthrough of every FlowShift feature.
 *
 *   node scripts/record-walkthrough.mjs [url] [outDir]
 *
 * 1. Each scene's narration is spoken to an audio file with macOS `say`
 *    (VOICE / RATE env vars), so its exact length is known up front.
 * 2. Headless Chrome drives the live app scene by scene. A scene lasts as long
 *    as both its actions and its narration, so voice and screen stay in sync.
 *    The narration is also shown as a subtitle, for people watching muted.
 * 3. ffmpeg joins the screencast frames and places each narration clip at its
 *    scene's start: outDir/flowshift-walkthrough.mp4 (1920×1200, H.264 + AAC).
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import puppeteer from 'puppeteer-core';

const URL_ = process.argv[2] ?? 'https://flowshift-six.vercel.app';
const OUT = resolve(process.argv[3] ?? 'video/walkthrough');
const FRAMES = join(OUT, 'raw');
const AUDIO = join(OUT, 'audio');
const CHROME = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const VOICE = process.env.VOICE ?? 'Samantha';
const RATE = process.env.RATE ?? '182';
const W = 1440;
const H = 900;
const SCALE = 4 / 3; // 1920 × 1200 output
const GAP = 0.7; // seconds of quiet after each narration

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const now = () => Date.now() / 1000;

// ------------------------------------------------------------ helpers (page)
let page;

async function subtitle(text) {
  await page.evaluate((text) => {
    let el = document.getElementById('__demo_sub');
    if (!el) {
      el = document.createElement('div');
      el.id = '__demo_sub';
      el.setAttribute('aria-hidden', 'true');
      Object.assign(el.style, {
        position: 'fixed', left: '50%', bottom: '26px', transform: 'translateX(-50%)', zIndex: '99999',
        maxWidth: '1040px', padding: '12px 22px', borderRadius: '12px', textAlign: 'center',
        background: 'rgba(28, 30, 33, 0.9)', color: '#fff',
        boxShadow: '0 1px 2px rgba(0,0,0,.2), 0 12px 32px rgba(0,0,0,.25)',
        font: '500 19px/1.45 -apple-system, "SF Pro Text", "Segoe UI", Roboto, sans-serif',
        transition: 'opacity 200ms ease', pointerEvents: 'none',
      });
      document.body.appendChild(el);
    }
    el.style.opacity = text ? '1' : '0';
    el.textContent = text;
  }, text);
}

async function titleCard(show, lines = []) {
  await page.evaluate(
    ({ show, lines }) => {
      document.getElementById('__demo_title')?.remove();
      if (!show) return;
      const el = document.createElement('div');
      el.id = '__demo_title';
      Object.assign(el.style, {
        position: 'fixed', inset: '0', zIndex: '100000', display: 'grid', placeItems: 'center',
        background: '#f0f2f5', color: '#1c1e21', textAlign: 'center',
        font: '500 22px/1.5 -apple-system, "SF Pro Display", "Segoe UI", Roboto, sans-serif',
      });
      const box = document.createElement('div');
      box.innerHTML = `<div style="width:84px;height:84px;margin:0 auto 26px;border-radius:24px;background:linear-gradient(135deg,#0064e0,#7c3aed 60%,#06b6d4);display:grid;place-items:center;box-shadow:0 10px 30px rgba(0,100,224,.25)">
        <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round"><circle cx="5" cy="12" r="2.4"/><circle cx="19" cy="5" r="2.4"/><circle cx="19" cy="19" r="2.4"/><path d="M7.2 11 16.8 6M7.2 13l9.6 5"/></svg></div>`;
      lines.forEach((line, i) => {
        const d = document.createElement('div');
        d.textContent = line;
        d.style.cssText = i === 0
          ? 'font:800 68px/1.05 -apple-system,"SF Pro Display",sans-serif;letter-spacing:-.03em;margin-bottom:16px'
          : `margin-top:6px;color:${i === 1 ? '#1c1e21' : '#65676b'};font-size:${i === 1 ? 26 : 21}px`;
        box.appendChild(d);
      });
      el.appendChild(box);
      document.body.appendChild(el);
    },
    { show, lines },
  );
}

/** Click the first visible button/tab/link whose text contains (or equals) `text`. */
async function click(text, { exact = false } = {}) {
  const ok = await page.evaluate(
    ({ text, exact }) => {
      const els = [...document.querySelectorAll('button, [role="tab"], a, [role="button"]')];
      const visible = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
      const norm = (s) => s.replace(/\s+/g, ' ').trim();
      const el = els.find((e) => visible(e) && (exact ? norm(e.textContent) === text : norm(e.textContent).includes(text)));
      if (!el) return false;
      el.scrollIntoView({ block: 'center', behavior: 'smooth' });
      el.click();
      return true;
    },
    { text, exact },
  );
  if (!ok) throw new Error(`No clickable element with text "${text}"`);
  await sleep(400);
}

async function waitForText(text, timeout = 60000) {
  // innerText follows CSS text-transform, so compare case-insensitively.
  await page
    .waitForFunction((t) => document.body.innerText.toLowerCase().includes(t.toLowerCase()), { timeout, polling: 250 }, text)
    .catch(() => console.warn(`warning: "${text}" did not appear within ${timeout} ms`));
}
const send = async (ms = 4200) => { await click('Send request'); await sleep(ms); };
const scroll = (top) => page.evaluate((top) => window.scrollTo({ top, behavior: 'smooth' }), top);

// ------------------------------------------------------------ the script
const scenes = [
  {
    say: "This is FlowShift, a tool I built to make API migrations safer. It shows how every request flows through your services, and exactly what the client gets back when something fails.",
    title: ['FlowShift', 'See every request flow. Know every failure.', 'API migration, legacy v1 to new v2, made visible'],
    run: async () => {},
  },
  {
    say: "Here's the layout. On the left, you pick a scenario and inject faults. In the middle, you watch the request travel. On the right, you inspect what came back.",
    run: async () => {},
  },
  {
    say: "Let's send a real request to the live API. The gateway calls Users, Inventory and Payments, and the animation replays the real timings of each call.",
    run: async () => { await click('Happy path'); await sleep(600); await send(4500); },
  },
  {
    say: "FlowShift then compares the actual response with what it expected. The status, the headers, and every upstream call all match.",
    run: async () => { await sleep(500); },
  },
  {
    say: "You can open the raw response, a timeline of every upstream call, and the list of decisions the gateway made along the way.",
    run: async () => {
      await click('Response', { exact: true }); await sleep(1800);
      await click('Timeline', { exact: true }); await sleep(2200);
      await click('Decisions', { exact: true }); await sleep(2000);
      await click('Expected vs Actual', { exact: true });
    },
  },
  {
    say: "Now a flaky Users service. The first call fails, the gateway retries once, and the order still goes through.",
    run: async () => { await click('Flaky users'); await send(5000); },
  },
  {
    say: "If Users is down completely, that's fine. It isn't critical, so the order is created with a guest profile and marked as degraded.",
    run: async () => { await click('Users down'); await send(5500); },
  },
  {
    say: "Inventory is critical. After two retries, the client gets a 503 with Retry-After, and Payments is never called.",
    run: async () => { await click('Inventory outage'); await send(6000); },
  },
  {
    say: "When a card is declined, the client gets a 402, and the gateway releases the stock it reserved. That dashed line is the undo step.",
    run: async () => { await click('Payment declined'); await send(5500); },
  },
  {
    say: "Click Explain with AI, and Gemini explains the root cause in plain English, what the client sees, and what to fix.",
    run: async () => { await click('Explain with AI'); await waitForText('Root cause', 40000); await sleep(5000); },
  },
  {
    say: "A payment timeout is the dangerous one. Payments are never retried, so nobody gets charged twice. Instead, the order is flagged for reconciliation.",
    run: async () => { await page.keyboard.press('Escape'); await sleep(500); await click('Payment timeout'); await send(6000); },
  },
  {
    say: "You can also inject any fault by hand, on any service. Slow, timeout, 500, 503, a malformed body, flaky, or a business error. Here, Users is slow, but still within its timeout.",
    run: async () => { await click('Happy path'); await sleep(300); await page.evaluate(() => {
        // Fault chips are labelled radio inputs, e.g. "Users: Slow".
        const input = [...document.querySelectorAll('input')].find((i) => /^Users: (Slow|Latency)/i.test(i.getAttribute('aria-label') ?? ''));
        input?.closest('label')?.scrollIntoView({ block: 'center', behavior: 'smooth' });
        input?.click();
      }); await sleep(900); await send(4500); },
  },
  {
    say: "Migrating is one click. Switch each service from legacy v1 to the new v2, or move everything at once. Same response, and noticeably faster.",
    run: async () => { await click('Happy path'); await click('Migrate all to v2'); await sleep(900); await send(4500); },
  },
  {
    say: "The failure matrix lists the expected response for every service and every fault. It's the contract your clients can rely on while you migrate.",
    run: async () => { await click('Failure matrix'); await sleep(1500); await scroll(500); await sleep(2500); await scroll(0); },
  },
  {
    say: "One click verifies all twenty four scenarios against the live API. Twenty four out of twenty four match.",
    run: async () => { await click('Verify all'); await waitForText('24/24', 90000); await sleep(1500); },
  },
  {
    say: "Parity check sends the same request through the old stack and the new stack, and compares the two responses field by field.",
    run: async () => { await click('Parity check'); await sleep(800); await click('Run parity check'); await sleep(5000); },
  },
  {
    say: "And this is the AI part. Paste any API code, an OpenAPI spec, or a plain description. Gemini detects the flow and what should happen when each call fails.",
    run: async () => {
      await click('AI detect'); await sleep(1200);
      await click('Express checkout'); await sleep(1000);
      await click('Detect flow'); await waitForText('Rules check', 45000); await sleep(1000);
    },
  },
  {
    say: "Then fixed rules double check the AI's answer, so you can trust it, not just hope it's right.",
    run: async () => { await scroll(480); await sleep(3500); },
  },
  {
    say: "It works in light and dark mode, and on your phone.",
    run: async () => {
      await scroll(0); await click('Flow', { exact: true }); await sleep(500);
      await page.evaluate(() => document.querySelector('button[aria-label="Switch to dark theme"]')?.click());
      await sleep(400); await click('Payment declined'); await send(3500);
    },
  },
  {
    say: "Every scenario is covered by automated tests, and the whole project is open source. The link is in the description.",
    title: ['FlowShift', 'flowshift-six.vercel.app', 'github.com/teckyshubham/flowshift'],
    run: async () => {},
  },
];

// ------------------------------------------------------------ 1. narration
rmSync(OUT, { recursive: true, force: true });
mkdirSync(FRAMES, { recursive: true });
mkdirSync(AUDIO, { recursive: true });
for (const [i, s] of scenes.entries()) {
  s.audio = join(AUDIO, `s${String(i).padStart(2, '0')}.aiff`);
  execFileSync('say', ['-v', VOICE, '-r', RATE, '-o', s.audio, s.say]);
  s.len = Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', s.audio]).toString());
}
console.log(`narration: ${scenes.length} scenes, ${scenes.reduce((a, s) => a + s.len, 0).toFixed(1)} s of speech`);

// ------------------------------------------------------------ 2. record
const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  args: [`--window-size=${W},${H}`, '--hide-scrollbars', '--force-color-profile=srgb'],
  defaultViewport: { width: W, height: H, deviceScaleFactor: SCALE },
});
page = await browser.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));

const cdp = await page.createCDPSession();
const frames = [];
cdp.on('Page.screencastFrame', async ({ data, metadata, sessionId }) => {
  const file = join(FRAMES, `f${String(frames.length).padStart(6, '0')}.jpg`);
  writeFileSync(file, Buffer.from(data, 'base64'));
  frames.push({ file, t: metadata.timestamp });
  await cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
});

await page.goto(URL_, { waitUntil: 'load', timeout: 60000 });
await page.evaluate(() => localStorage.setItem('flowshift.theme', 'light'));
await page.reload({ waitUntil: 'load', timeout: 60000 });
await sleep(2500); // let the warm-up wake the serverless functions

await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 88, everyNthFrame: 1 });
await sleep(300);
const startOfVideo = now();

for (const s of scenes) {
  s.t = now();
  await titleCard(Boolean(s.title), s.title ?? []);
  await subtitle(s.title ? '' : s.say);
  await Promise.all([s.run(), sleep((s.len + GAP) * 1000)]);
}
await subtitle('');
await sleep(800);
await cdp.send('Page.stopScreencast');
await sleep(300);
await browser.close();

// ------------------------------------------------------------ 3. compose
const t0 = Math.min(frames[0].t, startOfVideo);
const tEnd = now() - 0.5;
frames.push({ file: frames.at(-1).file, t: tEnd });
const list = frames
  .slice(0, -1)
  .map((f, i) => {
    // The first frame also covers any moment before it arrived.
    const from = i === 0 ? t0 : f.t;
    return `file '${f.file}'\nduration ${(frames[i + 1].t - from).toFixed(4)}`;
  })
  .join('\n');
writeFileSync(join(OUT, 'frames.txt'), `${list}\nfile '${frames.at(-2).file}'\n`);

const inputs = ['-f', 'concat', '-safe', '0', '-i', join(OUT, 'frames.txt')];
scenes.forEach((s) => inputs.push('-i', s.audio));
const delays = scenes.map((s, i) => {
  const ms = Math.max(0, Math.round((s.t - t0) * 1000) + 150);
  return `[${i + 1}:a]aresample=48000,adelay=${ms}:all=1[a${i}]`;
});
const mix = `${scenes.map((_, i) => `[a${i}]`).join('')}amix=inputs=${scenes.length}:normalize=0,volume=1.6,apad[aout]`;
const mp4 = join(OUT, 'flowshift-walkthrough.mp4');
execFileSync('ffmpeg', [
  '-y', '-loglevel', 'error', ...inputs,
  '-filter_complex', `[0:v]fps=30,scale=1920:-2:flags=lanczos,format=yuv420p[v];${delays.join(';')};${mix}`,
  '-map', '[v]', '-map', '[aout]', '-t', (tEnd - t0).toFixed(2),
  '-c:v', 'libx264', '-preset', 'slow', '-crf', '18', '-c:a', 'aac', '-b:a', '160k', '-movflags', '+faststart', mp4,
]);
console.log(`duration: ${(tEnd - t0).toFixed(1)} s`);
console.log(`video: ${mp4}`);
if (errors.length) console.log(`page errors:\n${errors.join('\n')}`);
