// Records the animations used in README.md (docs/*.gif) from the real game, headless, and the
// picture that shows when the link is shared (docs/social.jpg).
// The game clock is stepped frame by frame, so the result does not depend on machine speed.
//
//   npm i -D playwright && npx playwright install chromium      (ffmpeg must be on the PATH)
//   node tests/make-readme-gifs.mjs
import { chromium } from 'playwright';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DOCS = path.join(ROOT, 'docs');
fs.mkdirSync(DOCS, { recursive: true });
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ccvr-gif-'));
import { GRID } from '../js/config.js';

const W = 720, H = 405, FPS = 10;
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]);
  if (p.endsWith('/')) p += 'index.html';
  const f = path.join(ROOT, p);
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'content-type': MIME[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
});
await new Promise(r => server.listen(8793, r));

const browser = await chromium.launch({
  headless: true, executablePath: process.env.CHROME || undefined,
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-webgl', '--disable-background-networking'],
});
const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
await page.goto('http://localhost:8793/?manual=1');
await page.waitForFunction(() => window.__game && window.__game.state === 'title');
await page.evaluate(() => { try { localStorage.clear(); } catch (e) {} });
await page.reload();
await page.waitForFunction(() => window.__game && window.__game.state === 'title');

// ONLY=rich (for example) records just that clip; the other scenes still play, without capturing
const ONLY = process.env.ONLY || '';
let dir = null, n = 0, cur = '';
const skip = () => ONLY && cur !== ONLY;
const begin = name => { cur = name; dir = path.join(TMP, name); fs.mkdirSync(dir, { recursive: true }); n = 0; };
const frame = async (count = 1) => {
  if (skip()) return;
  const url = await page.evaluate(() => { __game.render(); return __game.internals.renderer.domElement.toDataURL('image/jpeg', 0.92); });
  const buf = Buffer.from(url.split(',')[1], 'base64');
  for (let k = 0; k < count; k++) fs.writeFileSync(path.join(dir, `f${String(n++).padStart(4, '0')}.jpg`), buf);
};
const step = s => page.evaluate(s => __game.step(s), s);
const info = () => page.evaluate(() => __game.info);
// advance the game by `seconds`, one frame per (speed / FPS) seconds of game time
const play = async (seconds, speed = 1) => { for (let t = 0; t < seconds - 1e-6; t += speed / FPS) { await step(speed / FPS); await frame(); } };
const until = async (pred, speed = 1, max = 400) => { for (let k = 0; k < max && !(await pred(await info())); k++) { await step(speed / FPS); await frame(); } };
const end = name => {
  if (skip()) return;
  const out = path.join(DOCS, name + '.gif');
  execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', String(FPS), '-i', path.join(dir, 'f%04d.jpg'),
    '-vf', 'scale=560:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128:stats_mode=diff[p];[b][p]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle', out]);
  console.log(name + '.gif', n, 'frames', (fs.statSync(out).size / 1e6).toFixed(2), 'MB');
};
const screenOf = (x, y) => page.evaluate(([x, y]) => { const I = __game.internals; const v = new I.camera.position.constructor(x, y, 2.3); v.project(I.camera); return { x: (v.x + 1) / 2 * innerWidth, y: (1 - v.y) / 2 * innerHeight }; }, [x, y]);
const drag = async (m) => {
  const a = await screenOf(m[0] * GRID, m[1] * GRID), b = await screenOf(m[2] * GRID, m[3] * GRID);
  await page.mouse.move(a.x, a.y); await step(0.08); await frame();
  await page.mouse.down(); await step(0.08); await frame();
  await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2); await step(0.08); await frame();
  await page.mouse.move(b.x, b.y); await step(0.08); await frame();
  await page.mouse.up(); await step(0.1); await frame(2);
};

// ---------- 1. build: draw by hand, finish the design, extrude ----------
await page.evaluate(() => { __game.start(0); });
await step(1.6);
const design = await page.evaluate(() => __game.designs.strong(__game.internals.game.level).members);
const roads = design.filter(m => m[4] === 'road').slice(0, 3), steels = design.filter(m => m[4] === 'steel').slice(0, 5);
begin('build');
await frame(6);
for (const m of roads) await drag(m);
await page.keyboard.press('Digit2'); await step(0.1); await frame(2);
for (const m of steels) await drag(m);
await page.mouse.move(W * 0.5, H * 0.12);
await page.evaluate(() => __game.load('strong'));
await play(1.7);
await frame(4);
await page.evaluate(() => __game.tryIt());
await play(2.3);
await frame(8);
end('build');

// ---------- 2. bracing: seen from the driver's seat, stage by stage ----------
const game = fn => page.evaluate(fn);
for (let k = 0; k < 200 && !(await game(() => __game.info.view === 'cockpit')); k++) await step(0.05);
await step(0.7);
begin('bracing');
await until(i => i.state === 'drive', 1, 120);
await play(0.8);
await frame(8);
end('bracing');

// ---------- 3. drive: cockpit, then cinematic camera, success ----------
await page.evaluate(() => __game.autopilot(true));
await step(1.4);
const gap = await game(() => __game.internals.game.level.gap);
begin('drive');
await until(i => i.truckX > gap * 0.4, 1.6);
await page.evaluate(() => __game.setCam('cinematic'));
await until(i => i.panel, 1.8);
await play(1.2);
await frame(12);
end('drive');
await page.evaluate(() => __game.setCam('cockpit'));

// ---------- 4. fail: sag, break, nose-first fall, splash, third person ----------
await page.evaluate(() => { __game.start(0); });
await step(1.0);
await page.evaluate(() => { __game.load('weak'); });
await step(1.2);
await page.evaluate(() => { __game.autopilot(true); __game.tryIt(); });
for (let k = 0; k < 300 && (await info()).state !== 'drive'; k++) await step(0.05);
await step(2.4);
begin('fail');
await until(i => i.broken > 0, 1.5);
await until(i => i.panel, 1.0);
await play(1.6);
await frame(14);
end('fail');

// ---------- replay: slow motion from outside, then the stress map on the drawing ----------
await page.evaluate(() => __game.replay());
await step(0.9);
begin('replay');
await until(i => !i.replay, 1.5, 90);
end('replay');
await step(1.2);

// ---------- 5. rich: the same drive in the Rich look ----------
await page.evaluate(() => { if (!__game.info.rich) __game.toggleGraphics(); __game.start(0); });
await step(1.0);
await page.evaluate(() => { __game.load('strong'); });
await step(1.2);
await page.evaluate(() => { __game.autopilot(true); __game.tryIt(); });
for (let k = 0; k < 300 && (await info()).state !== 'drive'; k++) await step(0.05);
await step(1.2);
{
  const gap = await page.evaluate(() => __game.internals.game.level.gap);
  begin('rich');
  await until(i => i.truckX > gap * 0.3, 1.4);
  await page.evaluate(() => __game.setCam('cinematic'));
  await until(i => i.truckX > gap * 0.95, 1.4);
  await frame(6);
  end('rich');
}

// ---------- 6. phone: drawing and driving with fingers (the whole page is captured, buttons included) ----------
if (!ONLY || ONLY === 'phone') {
  const ctx = await browser.newContext({ viewport: { width: 844, height: 390 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
  const p = await ctx.newPage(), cdp = await ctx.newCDPSession(p);
  await p.goto('http://localhost:8793/?manual=1&touch=1');
  await p.waitForFunction(() => window.__game && window.__game.state === 'title');
  // a white disc shows where the finger is
  await p.evaluate(() => { const d = document.createElement('div'); d.id = 'dot'; d.style.cssText = 'position:fixed;width:46px;height:46px;margin:-23px;border-radius:50%;background:rgba(255,255,255,.45);border:2px solid #fff;box-sizing:border-box;pointer-events:none;display:none;z-index:9'; document.body.appendChild(d); });
  const dot = q => p.evaluate(q => { const d = document.getElementById('dot').style; d.display = q ? 'block' : 'none'; if (q) { d.left = q[0] + 'px'; d.top = q[1] + 'px'; } }, q);
  const ps = s => p.evaluate(s => __game.step(s), s), pi = () => p.evaluate(() => __game.info);
  const touch = (type, q) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: q ? [{ x: q[0], y: q[1] }] : [] });
  const at = (i, j) => p.evaluate(([x, y]) => { const I = __game.internals, v = new I.camera.position.constructor(x, y, 2.3).project(I.camera); return [(v.x + 1) / 2 * innerWidth, (1 - v.y) / 2 * innerHeight]; }, [i * GRID, j * GRID]);
  const mid = async sel => { const r = await p.locator(sel).boundingBox(); return [r.x + r.width / 2, r.y + r.height / 2]; };
  begin('phone'); cur = 'phone';
  const snap = async (count = 1) => { await p.evaluate(() => { __game.render(); }); const buf = await p.screenshot({ type: 'jpeg', quality: 92 }); for (let k = 0; k < count; k++) fs.writeFileSync(path.join(dir, `f${String(n++).padStart(4, '0')}.jpg`), buf); };
  const tap = async sel => { const q = await mid(sel); await dot(q); await snap(2); await touch('touchStart', q); await touch('touchEnd'); await p.waitForTimeout(60); await dot(null); await ps(0.1); };
  await ps(0.5); await snap(9); await tap('[data-do=start]'); await ps(1.5); await snap(3);
  const swipe = async (pts, per) => { const a = await at(...pts[0]); await dot(a); await touch('touchStart', a); await ps(0.05); await snap(2); for (let i = 1; i < pts.length; i++) for (let k = 1; k <= per; k++) { const u = pts[i - 1], v = pts[i], q = await at(u[0] + (v[0] - u[0]) * k / per, u[1] + (v[1] - u[1]) * k / per); await dot(q); await touch('touchMove', q); await ps(0.08); await snap(); } await touch('touchEnd'); await dot(null); await ps(0.12); await snap(2); };
  await swipe([[0, 0], [8, 0]], 14);
  await tap('[data-tool=steel]'); await swipe([[0, 0], [1, 1], [2, 0], [3, 1], [4, 0], [5, 1], [6, 0], [7, 1], [8, 0]], 2);
  await p.evaluate(() => __game.load('strong')); for (let k = 0; k < 8; k++) { await ps(0.1); await snap(); }
  await tap('[data-do=try]'); for (let k = 0; k < 12; k++) { await ps(0.17); await snap(); }
  for (let k = 0; k < 300 && (await pi()).state !== 'drive'; k++) await ps(0.05);
  await ps(0.3); await snap(3); const gas = await mid('.t-gas'); await dot(gas); await touch('touchStart', gas);
  for (let k = 0; k < 90 && !(await pi()).finished; k++) { await ps(0.18); await snap(); }
  await touch('touchEnd'); await dot(null); for (let k = 0; k < 16; k++) { await ps(0.2); if (k > 6) await snap(); } await p.waitForTimeout(400); await snap(14);
  end('phone');
  await ctx.close();
}

// ---------- 7. the picture for shared links (LinkedIn and others show it at 1200 x 627) ----------
if (!ONLY || ONLY === 'social') {
  const p = await browser.newPage({ viewport: { width: 1200, height: 627 } });
  await p.goto('http://localhost:8793/?manual=1&gfx=rich&touch=0');
  await p.waitForFunction(() => window.__game && window.__game.state === 'title');
  await p.evaluate(() => { __game.start(0); __game.step(1); __game.load('strong'); __game.step(1); __game.autopilot(true); __game.tryIt(); for (let k = 0; k < 300 && __game.state !== 'drive'; k++) __game.step(0.05); __game.setCam('cinematic'); for (let k = 0; k < 300 && __game.info.truckX < 17; k++) __game.step(0.05); });
  await p.evaluate(() => {
    const c = __game.internals.camera; c.position.set(8, 3.6, 17.5); c.lookAt(9.5, 0.9, 0); c.fov = 56; c.updateProjectionMatrix(); c.updateMatrixWorld(true);
    document.getElementById('overlay').style.display = 'none';
    const d = document.createElement('div');
    d.style.cssText = 'position:fixed;left:0;right:0;bottom:0;padding:26px 44px 30px;background:rgba(43,45,66,.93);color:#f4f1de;display:flex;align-items:center;justify-content:space-between;font-family:system-ui,sans-serif';
    d.innerHTML = '<div><div style="font-size:60px;font-weight:800;line-height:1">CHEAP CONTRACTOR</div><div style="font-size:28px;font-weight:600;color:#f2cc8f;margin-top:10px">Draw a bridge on a budget. Then drive across it.</div></div><div style="text-align:right"><div style="font-size:30px;font-weight:800;background:#e07a5f;border-radius:16px;padding:16px 26px;white-space:nowrap">Play in your browser</div><div style="font-size:19px;font-weight:500;color:#c3c5d3;margin-top:12px">Created by Dr. Sam Smith</div></div>';
    document.body.appendChild(d); __game.internals.renderer.render(__game.internals.scene, c);
  });
  await p.waitForTimeout(300);
  await p.screenshot({ path: path.join(DOCS, 'social.jpg'), type: 'jpeg', quality: 88 });
  console.log('social.jpg', (fs.statSync(path.join(DOCS, 'social.jpg')).size / 1e3).toFixed(0), 'kB');
}

await browser.close();
server.close();
fs.rmSync(TMP, { recursive: true, force: true });
