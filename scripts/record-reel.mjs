/**
 * Records a vertical (1080×1920, 9:16) Instagram Reel of FlowShift.
 *
 *   node scripts/record-reel.mjs [url] [outDir]
 *
 * 1. Drives the live app in headless Chrome and captures the screen with the
 *    DevTools screencast, noting when each scene starts.
 * 2. Renders the 9:16 frame (header, footer) and one big caption image per
 *    scene with Chrome itself, so no font tooling is needed.
 * 3. ffmpeg places the screen recording in the frame and switches captions
 *    at the scene times: outDir/flowshift-reel.mp4 plus a cover image.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import puppeteer from 'puppeteer-core';

const URL_ = process.argv[2] ?? 'https://flowshift-six.vercel.app';
const OUT = resolve(process.argv[3] ?? 'video/reel');
const FRAMES = join(OUT, 'raw');
const ART = join(OUT, 'art');
const CHROME = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const VW = 1280;
const VH = 800;
const SCALE = 2; // screen frames 2560×1600, downscaled into the reel

const W = 1080;
const H = 1920;
const VIDEO_W = 1080;
const VIDEO_H = Math.round((VIDEO_W * VH) / VW); // 675
const VIDEO_Y = 600;

rmSync(OUT, { recursive: true, force: true });
mkdirSync(FRAMES, { recursive: true });
mkdirSync(ART, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  args: ['--hide-scrollbars', '--force-color-profile=srgb'],
});

// ------------------------------------------------------------------ 1. record
const page = await browser.newPage();
await page.setViewport({ width: VW, height: VH, deviceScaleFactor: SCALE });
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

/** Scene markers: caption text and the screencast time it starts at. */
const scenes = [];
// Screencast timestamps are seconds since the epoch, and a still page sends no
// frames, so scene times come from the wall clock, not from the last frame.
const scene = (kicker, title) => scenes.push({ kicker, title, t: Date.now() / 1000 });

async function click(text) {
  const ok = await page.evaluate((text) => {
    const norm = (s) => s.replace(/\s+/g, ' ').trim();
    const el = [...document.querySelectorAll('button, [role="tab"], a')].find((e) => {
      const r = e.getBoundingClientRect();
      return r.width > 0 && r.height > 0 && norm(e.textContent).includes(text);
    });
    if (!el) return false;
    el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    el.click();
    return true;
  }, text);
  if (!ok) throw new Error(`No clickable element with text "${text}"`);
  await sleep(350);
}
// innerText follows CSS text-transform (e.g. uppercase headings), so compare case-insensitively.
const waitForText = (text, timeout = 45000) =>
  page
    .waitForFunction((t) => document.body.innerText.toLowerCase().includes(t.toLowerCase()), { timeout, polling: 250 }, text)
    .catch(() => console.warn(`warning: "${text}" did not appear within ${timeout} ms`));
async function send(ms) {
  await click('Send request');
  await sleep(ms);
}

await page.goto(URL_, { waitUntil: 'load', timeout: 60000 });
await page.evaluate(() => localStorage.setItem('flowshift.theme', 'light'));
await page.reload({ waitUntil: 'load', timeout: 60000 });
await sleep(2500); // let the warm-up wake the serverless functions

await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 90, everyNthFrame: 1 });
await sleep(300);

scene('Built with AI', 'I built a tool that finds the flaws in your API before your users do');
await sleep(3200);

scene('Live flow tracking', 'Watch every request flow through your services in real time');
await click('Happy path');
await send(5200);

scene('Flaw found', 'Inject a failure and see exactly what breaks, and what gets undone');
await click('Payment declined');
await send(5200);

scene('AI explains it', 'Gemini explains the root cause in plain English');
await click('Explain with AI');
await waitForText('Root cause');
await sleep(5200);
await page.keyboard.press('Escape');
await sleep(600);

scene('AI detection', 'Paste any API code and AI maps the whole flow');
await click('AI detect');
await sleep(900);
await click('Express checkout');
await sleep(900);
await click('Detect flow');
await waitForText('Rules check');
await sleep(3600);

scene('Flaw identification', 'It predicts every failure, then rules double-check the AI');
await page.evaluate(() => window.scrollBy({ top: 520, behavior: 'smooth' }));
await sleep(4200);
await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'smooth' }));
await sleep(500);

scene('Verified live', 'Every failure scenario checked against the real API: 24/24');
await click('Failure matrix');
await sleep(600);
await click('Verify all');
await waitForText('24/24', 90000);
await sleep(2500);

scene('Light & dark', 'Designed for focus, in light and dark');
await click('Flow');
await sleep(500);
await page.click('[aria-label*="dark" i]').catch(() => {});
await sleep(400);
await click('Inventory outage');
await send(5200);

await cdp.send('Page.stopScreencast');
await sleep(300);
const t0 = frames[0].t; // video time 0 = first captured frame
const tEnd = frames.at(-1).t + 0.4;
const duration = tEnd - t0;

// ------------------------------------------------------------------ 2. art
const art = await browser.newPage();
await art.setViewport({ width: W, height: H, deviceScaleFactor: 1 });
const FONT = `-apple-system, 'SF Pro Display', 'Segoe UI', Roboto, Helvetica, Arial, sans-serif`;
async function renderPng(html, file, transparent) {
  await art.setContent(`<!doctype html><html><head><style>
    *{box-sizing:border-box;margin:0}
    html,body{width:${W}px;height:${H}px;font-family:${FONT};-webkit-font-smoothing:antialiased}
    body{background:${transparent ? 'transparent' : '#f0f2f5'}}
  </style></head><body>${html}</body></html>`);
  await art.screenshot({ path: file, omitBackground: transparent });
}

const logo = `<div style="width:64px;height:64px;border-radius:18px;background:linear-gradient(135deg,#0064e0,#7c3aed 60%,#06b6d4);display:grid;place-items:center">
  <svg width="38" height="38" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round"><circle cx="5" cy="12" r="2.4"/><circle cx="19" cy="5" r="2.4"/><circle cx="19" cy="19" r="2.4"/><path d="M7.2 11 16.8 6M7.2 13l9.6 5"/></svg></div>`;
const chip = (icon, text) =>
  `<div style="display:flex;align-items:center;gap:14px;padding:22px 26px;background:#fff;border:1px solid #e4e6eb;border-radius:20px;box-shadow:0 1px 2px rgba(0,0,0,.04),0 6px 20px rgba(16,24,40,.06);font-size:31px;font-weight:600;color:#1c1e21">
     <span style="font-size:34px">${icon}</span>${text}</div>`;

// Base frame: header brand, card behind the video, footer.
await renderPng(
  `<div style="position:absolute;left:64px;top:84px;display:flex;align-items:center;gap:20px">${logo}
     <div><div style="font-size:40px;font-weight:700;color:#1c1e21;letter-spacing:-.01em">FlowShift</div>
     <div style="font-size:24px;color:#65676b;margin-top:2px">AI-powered API migration visualizer</div></div></div>
   <div style="position:absolute;left:0;top:${VIDEO_Y - 14}px;width:${W}px;height:${VIDEO_H + 28}px;background:#fff;border-top:1px solid #e4e6eb;border-bottom:1px solid #e4e6eb;box-shadow:0 10px 40px rgba(16,24,40,.10)"></div>
   <div style="position:absolute;left:64px;right:64px;top:${VIDEO_Y + VIDEO_H + 70}px;display:flex;flex-direction:column;gap:18px">
     ${chip('🤖', 'AI flow detection from any API code')}
     ${chip('🧪', 'Flaw identification for every failure')}
     ${chip('🔁', 'Live, smooth request-flow tracking')}
   </div>
   <div style="position:absolute;left:0;right:0;bottom:88px;text-align:center;font-size:27px;color:#65676b">
     Open source · <b style="color:#0064e0">github.com/teckyshubham/flowshift</b></div>`,
  join(ART, 'base.png'),
  false,
);

// One caption per scene (transparent, sits in the header area).
for (const [i, s] of scenes.entries()) {
  await renderPng(
    `<div style="position:absolute;left:64px;right:64px;top:210px">
       <div style="display:inline-block;padding:10px 20px;border-radius:999px;background:#ebf3ff;color:#0064e0;font-size:26px;font-weight:700;letter-spacing:.02em;text-transform:uppercase">${s.kicker}</div>
       <div style="margin-top:22px;font-size:52px;line-height:1.14;font-weight:800;color:#1c1e21;letter-spacing:-.02em">${s.title}</div>
     </div>`,
    join(ART, `cap${i}.png`),
    true,
  );
}

// Cover image for the post grid (4:5) and the reel cover (9:16).
const coverHtml = (h) => `<div style="width:${W}px;height:${h}px;background:linear-gradient(160deg,#f7f8fa,#e9eefb);position:relative;overflow:hidden">
  <div style="position:absolute;left:72px;top:${h > 1500 ? 420 : 150}px;right:72px">
    <div style="display:flex;align-items:center;gap:20px">${logo}<span style="font-size:42px;font-weight:700;color:#1c1e21">FlowShift</span></div>
    <div style="margin-top:46px;font-size:84px;line-height:1.04;font-weight:800;letter-spacing:-.03em;color:#1c1e21">Find the flaws in your API <span style="color:#0064e0">before your users do.</span></div>
    <div style="margin-top:34px;font-size:34px;line-height:1.35;color:#65676b">AI flow detection · failure analysis · live flow tracking</div>
    <div style="margin-top:46px;display:flex;flex-direction:column;gap:16px">${chip('🤖', 'Gemini maps any API flow')}${chip('🧪', '24/24 failures verified live')}</div>
  </div></div>`;
await art.setViewport({ width: W, height: 1350 });
await art.setContent(`<!doctype html><html><body style="margin:0;font-family:${FONT}">${coverHtml(1350)}</body></html>`);
await art.screenshot({ path: join(OUT, 'flowshift-post-cover.png') });
await art.setViewport({ width: W, height: H });
await art.setContent(`<!doctype html><html><body style="margin:0;font-family:${FONT}">${coverHtml(H)}</body></html>`);
await art.screenshot({ path: join(OUT, 'flowshift-reel-cover.png') });
await browser.close();

// ------------------------------------------------------------------ 3. compose
frames.push({ file: frames.at(-1).file, t: tEnd });
const list = frames
  .slice(0, -1)
  .map((f, i) => `file '${f.file}'\nduration ${(frames[i + 1].t - f.t).toFixed(4)}`)
  .join('\n');
writeFileSync(join(OUT, 'frames.txt'), `${list}\nfile '${frames.at(-2).file}'\n`);

const inputs = ['-loop', '1', '-i', join(ART, 'base.png'), '-f', 'concat', '-safe', '0', '-i', join(OUT, 'frames.txt')];
scenes.forEach((_, i) => inputs.push('-loop', '1', '-i', join(ART, `cap${i}.png`)));
const filters = [`[1:v]fps=30,scale=${VIDEO_W}:${VIDEO_H}:flags=lanczos[screen]`, `[0:v][screen]overlay=0:${VIDEO_Y}:shortest=1[v0]`];
scenes.forEach((s, i) => {
  const start = Math.max(0, s.t - t0);
  const end = i + 1 < scenes.length ? scenes[i + 1].t - t0 : duration;
  filters.push(`[v${i}][${i + 2}:v]overlay=0:0:enable='between(t,${start.toFixed(2)},${end.toFixed(2)})'[v${i + 1}]`);
});
const mp4 = join(OUT, 'flowshift-reel.mp4');
execFileSync('ffmpeg', [
  '-y', '-loglevel', 'error', ...inputs,
  '-filter_complex', filters.join(';'), '-map', `[v${scenes.length}]`,
  '-t', duration.toFixed(2), '-r', '30', '-c:v', 'libx264', '-preset', 'slow', '-crf', '18',
  '-pix_fmt', 'yuv420p', '-movflags', '+faststart', mp4,
]);
console.log(`scenes: ${scenes.length}, duration: ${duration.toFixed(1)} s`);
console.log(`reel: ${mp4}`);
console.log(`covers: ${join(OUT, 'flowshift-post-cover.png')}, ${join(OUT, 'flowshift-reel-cover.png')}`);
if (errors.length) console.log(`page errors:\n${errors.join('\n')}`);
