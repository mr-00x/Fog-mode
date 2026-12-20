// Fog Mode: scripted demo screen recorder (Playwright).
// Drives the REAL running app and records the browser to a .webm. Nothing here fakes the product.
//
// Setup (once):   npm i -D playwright && npx playwright install chromium
// Run:            BASE_URL=http://localhost:5173 node record-demo.mjs
// Output:         ./demo-out/demo.webm   (then see the ffmpeg commands in VIDEO_GUIDE.md)
//
// Edit the STEPS array to match your UI. Text selectors are guesses: change them to your real button labels.

import { chromium } from 'playwright';
import fs from 'node:fs';

const BASE_URL = process.env.BASE_URL || 'http://localhost:5173';
const OUT = process.env.OUT || './demo-out';
const HEADLESS = process.env.HEADLESS !== '0'; // HEADLESS=0 to watch it run
const W = 1280, H = 720;

// ---- helpers --------------------------------------------------------------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function installOverlays(page) {
  await page.addInitScript(() => {
    const ready = () => {
      if (document.getElementById('__cursor')) return;
      const c = document.createElement('div');
      c.id = '__cursor';
      c.style.cssText = 'position:fixed;z-index:2147483647;width:22px;height:22px;border-radius:50%;background:rgba(255,80,80,.55);border:2px solid #fff;pointer-events:none;transform:translate(-50%,-50%);transition:left .12s,top .12s;left:-50px;top:-50px';
      document.body.appendChild(c);
      const cap = document.createElement('div');
      cap.id = '__caption';
      cap.style.cssText = 'position:fixed;z-index:2147483646;left:50%;bottom:28px;transform:translateX(-50%);max-width:80%;padding:12px 20px;border-radius:12px;background:rgba(8,12,22,.88);color:#fff;font:600 22px/1.3 system-ui,sans-serif;text-align:center;display:none';
      document.body.appendChild(cap);
      window.addEventListener('mousemove', (e) => { c.style.left = e.clientX + 'px'; c.style.top = e.clientY + 'px'; }, true);
    };
    if (document.body) ready(); else document.addEventListener('DOMContentLoaded', ready);
  });
}

async function caption(page, text) {
  await page.evaluate((t) => {
    const el = document.getElementById('__caption');
    if (!el) return;
    el.textContent = t || '';
    el.style.display = t ? 'block' : 'none';
  }, text).catch(() => {});
}

async function clickText(page, text, opts = {}) {
  const loc = page.getByText(text, { exact: false }).first();
  try {
    await loc.waitFor({ state: 'visible', timeout: opts.timeout ?? 8000 });
    const box = await loc.boundingBox();
    if (box) await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 18 });
    await sleep(350);
    await loc.click();
    return true;
  } catch {
    console.warn(`[warn] could not click "${text}" (skipped)`);
    return false;
  }
}

async function nudgeSlider(page, index, key, times) {
  try {
    const s = page.getByRole('slider').nth(index);
    await s.waitFor({ state: 'visible', timeout: 3000 });
    await s.focus({ timeout: 3000 });
    for (let i = 0; i < times; i++) { await page.keyboard.press(key); await sleep(120); }
  } catch { console.warn(`[warn] slider ${index} not found (skipped)`); }
}

// ---- the demo, in order. Seconds are approximate and should total < 170 s -------------
const STEPS = [
  { t: 'Fog Mode: know before the fog costs you your connection', run: async (p) => { await p.goto(BASE_URL); await sleep(5000); } },
  { t: 'One tap: watch a two-train trip (simulated feed)', run: async (p) => { await clickText(p, 'Try the fog demo'); await sleep(6000); } },
  { t: 'Status, probability and the fog band for both trains', run: async () => { await sleep(7000); } },
  { t: 'Fog scenario plays: delay grows and the feed goes quiet', run: async (p) => { for (let i = 0; i < 6; i++) { await clickText(p, 'Refresh now', { timeout: 2000 }); await sleep(4000); } } },
  { t: 'Stale data widens the band: risk rises to AT RISK', run: async () => { await sleep(7000); } },
  { t: 'One alert, with reasons and the next services you could take', run: async () => { await sleep(9000); } },
  { t: 'Scenario Lab: drag data age and fog, risk reacts instantly', run: async (p) => {
      await p.goto(BASE_URL + '/lab'); await sleep(3500);
      await nudgeSlider(p, 0, 'ArrowRight', 12); await sleep(2500);
      await nudgeSlider(p, 1, 'ArrowRight', 12); await sleep(2500);
      await nudgeSlider(p, 2, 'ArrowRight', 8); await sleep(3500);
  } },
  { t: 'How it works: the AWS services behind it', run: async (p) => { await p.goto(BASE_URL + '/how'); await sleep(9000); } },
];

// ---- run ------------------------------------------------------------------
fs.mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch({ headless: HEADLESS });
const context = await browser.newContext({
  viewport: { width: W, height: H },
  deviceScaleFactor: 1,
  recordVideo: { dir: OUT, size: { width: W, height: H } },
});
const page = await context.newPage();
await installOverlays(page);

const started = Date.now();
for (const [i, step] of STEPS.entries()) {
  console.log(`step ${i + 1}/${STEPS.length}: ${step.t}`);
  await step.run(page);
  await caption(page, step.t);
  await sleep(1200);
}
await caption(page, '');
await sleep(800);

const video = page.video();
await context.close(); // flushes the video file
await browser.close();
const path = await video.path();
fs.renameSync(path, `${OUT}/demo.webm`);
console.log(`\nSaved ${OUT}/demo.webm  (${Math.round((Date.now() - started) / 1000)} s of scripted run)`);
