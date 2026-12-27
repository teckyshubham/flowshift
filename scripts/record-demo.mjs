/**
 * Records a captioned demo of FlowShift with headless Chrome.
 *
 *   node scripts/record-demo.mjs [url] [outDir]
 *
 * Frames come from the Chrome DevTools screencast (each with its timestamp),
 * then ffmpeg turns them into a constant-30fps MP4: video/flowshift-demo.mp4.
 * Captions are drawn inside the page, so the video needs no editing.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import puppeteer from 'puppeteer-core';

const URL_ = process.argv[2] ?? 'https://flowshift-six.vercel.app';
const OUT = resolve(process.argv[3] ?? 'video');
const FRAMES = join(OUT, 'raw');
const CHROME = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const W = 1440;
const H = 900;
const SCALE = 4 / 3; // 1920 × 1200 output

rmSync(FRAMES, { recursive: true, force: true });
mkdirSync(FRAMES, { recursive: true });

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  args: [`--window-size=${W},${H}`, '--hide-scrollbars', '--force-color-profile=srgb'],
  defaultViewport: { width: W, height: H, deviceScaleFactor: SCALE },
});
const page = await browser.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ------------------------------------------------------------ screencast
const cdp = await page.createCDPSession();
const frames = [];
cdp.on('Page.screencastFrame', async ({ data, metadata, sessionId }) => {
  const file = join(FRAMES, `f${String(frames.length).padStart(6, '0')}.jpg`);
  writeFileSync(file, Buffer.from(data, 'base64'));
  frames.push({ file, t: metadata.timestamp });
  await cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
});

// ------------------------------------------------------------ helpers
async function caption(title, sub = '') {
  await page.evaluate(
    ({ title, sub }) => {
      let el = document.getElementById('__demo_caption');
      if (!el) {
        el = document.createElement('div');
        el.id = '__demo_caption';
        el.setAttribute('aria-hidden', 'true');
        Object.assign(el.style, {
          position: 'fixed', left: '50%', bottom: '28px', transform: 'translateX(-50%)', zIndex: '99999',
          maxWidth: '980px', padding: '14px 22px', borderRadius: '14px', textAlign: 'center',
          background: 'rgba(8, 11, 22, 0.88)', backdropFilter: 'blur(12px)', color: '#eef1ff',
          border: '1px solid rgba(148,163,255,0.35)', boxShadow: '0 18px 48px -12px rgba(0,0,0,0.7)',
          font: '600 19px/1.35 Inter, ui-sans-serif, system-ui, -apple-system, sans-serif',
          transition: 'opacity 250ms ease', pointerEvents: 'none',
        });
        document.body.appendChild(el);
      }
      el.style.opacity = title ? '1' : '0';
      el.innerHTML = '';
      const t = document.createElement('div');
      t.textContent = title;
      el.appendChild(t);
      if (sub) {
        const s = document.createElement('div');
        s.textContent = sub;
        Object.assign(s.style, { font: '500 15px/1.4 Inter, system-ui, sans-serif', color: '#a9b2d9', marginTop: '4px' });
        el.appendChild(s);
      }
    },
    { title, sub },
  );
}

async function titleCard(lines, ms) {
  await page.evaluate((lines) => {
    const el = document.createElement('div');
    el.id = '__demo_title';
    Object.assign(el.style, {
      position: 'fixed', inset: '0', zIndex: '100000', display: 'grid', placeItems: 'center',
      background: 'radial-gradient(1200px 600px at 50% 40%, #1a1f45 0%, #070a12 70%)', color: '#eef1ff',
      font: '500 22px/1.5 Inter, ui-sans-serif, system-ui, -apple-system, sans-serif', textAlign: 'center',
      transition: 'opacity 400ms ease',
    });
    const box = document.createElement('div');
    lines.forEach((line, i) => {
      const d = document.createElement('div');
      d.textContent = line;
      if (i === 0) {
        Object.assign(d.style, {
          font: '800 64px/1.1 Inter, system-ui, sans-serif', letterSpacing: '-0.02em', marginBottom: '18px',
          background: 'linear-gradient(135deg,#7c8cff,#a78bfa 45%,#22d3ee)', WebkitBackgroundClip: 'text', color: 'transparent',
        });
      } else {
        d.style.color = i === 1 ? '#dfe4ff' : '#8f98c2';
        d.style.marginTop = '6px';
      }
      box.appendChild(d);
    });
    el.appendChild(box);
    document.body.appendChild(el);
  }, lines);
  await sleep(ms);
  await page.evaluate(() => {
    const el = document.getElementById('__demo_title');
    if (el) { el.style.opacity = '0'; setTimeout(() => el.remove(), 450); }
  });
  await sleep(500);
}

/** Click the first visible button/tab/link whose text contains `text`. */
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
  await sleep(350);
}

async function send(waitMs = 5200) {
  await click('Send request');
  await sleep(waitMs);
}

async function waitForText(text, timeout = 60000) {
  // innerText follows CSS text-transform, so compare case-insensitively.
  await page.waitForFunction((t) => document.body.innerText.toLowerCase().includes(t.toLowerCase()), { timeout, polling: 250 }, text);
}

// ------------------------------------------------------------ the demo
await page.goto(URL_, { waitUntil: 'load', timeout: 60000 });
await page.evaluate(() => { localStorage.setItem('flowshift.theme', 'light'); });
await page.reload({ waitUntil: 'load', timeout: 60000 });
await sleep(1500); // let the warm-up requests wake the serverless functions

await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 88, everyNthFrame: 1 });

await titleCard(
  ['FlowShift', 'See how every API request flows through your upstream services', 'and verify the exact response for every failure, while you migrate from legacy to new.'],
  4200,
);

await caption('One request, end to end', 'Client → API gateway → Users, Inventory and Payments (each has a legacy v1 and a new v2)');
await sleep(3500);
await click('Happy path');
await caption('Send a real request to the live API…', 'The packets replay the real trace: timings come from the actual upstream calls');
await send(5500);
await caption('✓ Verified: the actual response matches the expected contract', 'Status, headers, error flags and every upstream call are checked against an independent model');
await sleep(4500);

await caption('Flaky upstream: the first call fails with 503…', '…the gateway retries once and the order still succeeds');
await click('Flaky users');
await send(5500);

await caption('Users is down: it is non-critical, so the gateway degrades gracefully', '201 Created with a guest profile and an x-degraded header instead of an error');
await click('Users down');
await send(6000);

await caption('Inventory outage: critical, retried twice, then 503 + Retry-After: 30', 'Payments is never called: the order stops safely');
await click('Inventory outage');
await send(6500);

await caption('Card declined → 402, and the saga releases the reserved stock', 'The dashed violet edge is the compensation call');
await click('Payment declined');
await send(6000);
await caption('Explain with AI: Gemini explains the failure in plain English', 'Root cause, what the client sees, why the response is correct, and what to fix during the migration');
await click('Explain with AI');
await waitForText('Root cause', 40000).catch(() => {});
await sleep(6500);
await page.keyboard.press('Escape');
await sleep(800);

await caption('Payment timeout → 504 PAYMENT_STATUS_UNKNOWN', 'Payments are never retried: the stock is kept and the order is flagged for reconciliation');
await click('Payment timeout');
await send(6500);

await click('Migrate all to v2');
await click('Happy path');
await caption('Migrate every upstream to the new v2 services with one click', 'Same response, new dialects translated by the adapters, and noticeably faster');
await send(5500);

await click('Failure matrix');
await caption('The failure matrix: the expected response for every upstream × fault', 'Your migration reference sheet: status, error code, what the gateway does, what the client should do');
await sleep(4000);
await click('Verify all');
await caption('Verify all 24 scenarios against the live API…');
await waitForText('24/24', 90000).catch(() => {});
await caption('24/24 verified against the live API', 'Every real response matches the expected contract');
await sleep(4500);

await click('Parity check');
await sleep(800);
await click('Run parity check');
await caption('Parity check: the same request through all-legacy and all-new', 'Field-by-field diff of the responses, plus the latency gain');
await sleep(7000);

await click('AI detect');
await caption('AI detect: paste API code, an OpenAPI spec or plain English', 'Gemini maps the flow and the failure responses; deterministic rules then validate its answer');
await sleep(2500);
await click('Express checkout');
await sleep(1500);
await click('Detect flow');
await waitForText('Rules check', 45000).catch(() => {});
await sleep(1200);
await page.evaluate(() => window.scrollBy({ top: 420, behavior: 'smooth' }));
await sleep(5500);
await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'smooth' }));
await sleep(1000);

await caption('');
await titleCard(['FlowShift', 'github.com/teckyshubham/flowshift', 'flowshift-six.vercel.app'], 4000);

await cdp.send('Page.stopScreencast');
await sleep(300);
await browser.close();

// ------------------------------------------------------------ encode
frames.push({ file: frames.at(-1).file, t: frames.at(-1).t + 0.5 });
const list = frames.slice(0, -1).map((f, i) => `file '${f.file}'\nduration ${(frames[i + 1].t - f.t).toFixed(4)}`).join('\n');
const listFile = join(OUT, 'frames.txt');
writeFileSync(listFile, `${list}\nfile '${frames.at(-2).file}'\n`);
const mp4 = join(OUT, 'flowshift-demo.mp4');
const ffmpegArgs = [
  '-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', listFile,
  '-vf', 'fps=30,scale=1920:-2:flags=lanczos,format=yuv420p',
  '-c:v', 'libx264', '-preset', 'slow', '-crf', '18', '-movflags', '+faststart', mp4,
];
try {
  execFileSync('ffmpeg', ffmpegArgs);
} catch (e) {
  console.log(`ffmpeg failed (${e.message}). Frames kept in ${FRAMES}; encode later with:\nffmpeg ${ffmpegArgs.join(' ')}`);
}
console.log(`frames: ${frames.length - 1}, duration: ${(frames.at(-1).t - frames[0].t).toFixed(1)} s`);
console.log(`video: ${mp4}`);
if (errors.length) console.log(`page errors:\n${errors.join('\n')}`);
