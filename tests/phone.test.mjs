// Headless test of the phone version (Playwright): an emulated phone with real touch events.
//   node tests/phone.test.mjs        (set CHROME=/path/to/chrome to use an installed browser)
// Screenshots are written to tests/out/phone-*.png.
import { chromium } from 'playwright';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { AutoQuality } from '../js/quality.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..'), OUT = path.join(ROOT, 'tests', 'out');
fs.mkdirSync(OUT, { recursive: true });
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.jpg': 'image/jpeg' };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]); if (p.endsWith('/')) p += 'index.html';
  const f = path.join(ROOT, p);
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'content-type': MIME[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(res);
});
await new Promise(r => server.listen(8789, r));
let fails = 0, count = 0;
const check = (name, ok, info = '') => { count++; if (!ok) fails++; console.log((ok ? 'PASS ' : 'FAIL ') + name + (info !== '' ? '  ' + info : '')); };

const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME || undefined,
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-webgl', '--disable-background-networking', '--no-first-run'] });
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1';
const ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36';

async function phone(width, height, { ua = IPHONE, insets, query = '?manual=1' } = {}) {
  const ctx = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: ua });
  const page = await ctx.newPage(), cdp = await ctx.newCDPSession(page), errs = [];
  if (insets) await cdp.send('Emulation.setSafeAreaInsetsOverride', { insets }).catch(() => {});
  page.on('console', m => { if (m.type() === 'error' || (m.type() === 'warning' && !/GPU stall|ReadPixels|GL Driver/i.test(m.text()))) errs.push(m.text()); });
  page.on('pageerror', e => errs.push('pageerror: ' + e.message));
  page.on('response', r => { if (r.status() >= 400) errs.push(`HTTP ${r.status()} ${r.url()}`); });
  await page.goto('http://localhost:8789/' + query);
  await page.waitForFunction(() => window.__game && window.__game.state === 'title', null, { timeout: 30000 });
  const g = { page, ctx, errs };
  g.ev = (f, a) => page.evaluate(f, a);
  g.step = s => page.evaluate(s => __game.step(s), s);
  g.info = () => page.evaluate(() => __game.info);
  g.shot = async n => { await page.evaluate(() => __game.render()); await page.waitForTimeout(320); await page.screenshot({ path: path.join(OUT, `phone-${n}.png`) }); };
  g.touch = (type, pts = []) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map((p, i) => ({ x: p[0], y: p[1], id: p[2] ?? i })) });
  g.drag = async (a, b, n = 4) => { await g.touch('touchStart', [a]); await g.step(0.034); for (let k = 1; k <= n; k++) { await g.touch('touchMove', [[a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n]]); await g.step(0.017); } await g.touch('touchEnd'); await g.step(0.05); };
  g.tapAt = async p => { await g.touch('touchStart', [p]); await g.touch('touchEnd'); await g.step(0.05); };      // (down and up within one frame)
  g.tap = async sel => { await page.locator(sel).tap({ timeout: 5000 }); await g.step(0.05); };
  g.mid = async sel => { const r = await page.locator(sel).boundingBox(); return [r.x + r.width / 2, r.y + r.height / 2]; };
  g.at = (i, j) => page.evaluate(([i, j]) => { const I = __game.internals, v = new I.camera.position.constructor(i * 3.5, j * 3.5, 2.3).project(I.camera), s = I.stage, x = (v.x + 1) / 2 * s.w, y = (1 - v.y) / 2 * s.h; return s.rot ? [s.vw - y, x] : [x, y]; }, [i, j]);
  g.design = () => page.evaluate(() => __game.internals.builder.getDesign());
  g.until = async (f, max = 400, dt = 0.1) => { for (let k = 0; k < max; k++) { if (f(await g.info())) return true; await g.step(dt); } return false; };
  // everything a finger can press must be on the screen, large enough, and not covered by something else
  g.buttons = () => page.evaluate(() => [...document.querySelectorAll('#touch button, #touch .t-steer, #touch .t-ped')].filter(b => b.offsetParent && getComputedStyle(b).display !== 'none').map(b => {
    const r = b.getBoundingClientRect(), t = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return { n: (b.innerText || b.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim(), w: Math.round(r.width), h: Math.round(r.height), in: r.left >= -0.5 && r.top >= -0.5 && r.right <= innerWidth + 0.5 && r.bottom <= innerHeight + 0.5, free: !!t && b.contains(t) };
  }));
  return g;
}
const checkButtons = async (g, where, min) => {
  await g.page.waitForTimeout(400);                 // (cards slide in)
  const b = await g.buttons(), bad = b.filter(q => !q.in || !q.free || Math.min(q.w, q.h) < min);
  check(`${where}: all ${b.length} controls are on the screen, uncovered and at least ${min} px`, b.length > 0 && !bad.length, bad.map(q => `${q.n} ${q.w}x${q.h}${q.in ? '' : ' off screen'}${q.free ? '' : ' covered'}`).join(', '));
};

// ---------- 1. a full game on an iPhone lying on its side ----------
{
  const g = await phone(844, 342, { insets: { left: 47, right: 47, top: 0, bottom: 21 } });
  check('phone: the touch screens are in use', await g.ev(() => document.documentElement.classList.contains('touch') && !document.getElementById('turn').classList.contains('show')));
  await g.step(0.4); await g.shot('01-title');
  await checkButtons(g, 'title', 34);
  await g.tap('[data-do=start]'); await g.step(1.5);
  check('phone: Start opens the drawing', (await g.info()).state === 'build');
  check('phone: an empty drawing shows the first move and offers an example', await g.ev(() => !document.querySelector('.t-finger').hidden && !document.querySelector('.t-example').hidden));
  await g.shot('02-empty'); await checkButtons(g, 'drawing', 38);

  await g.drag(await g.at(0, 0), await g.at(1, 0));
  let d = await g.design();
  check('phone: one finger draws a road member between two joints', d.members.length === 1 && d.members[0].join() === '0,0,1,0,road', JSON.stringify(d.members));
  await g.tapAt(await g.at(3, 2));
  d = await g.design();
  check('phone: a tap on the empty grid leaves nothing behind', d.members.length === 1 && d.joints.length === 0);
  await g.tapAt(await g.at(3, 2));                  // (tap the chosen joint again: nothing chosen)
  await g.tapAt(await g.at(0.5, 0));
  check('phone: a tap on a member says what it is', /Road.*3\.5 m.*\$630/.test(await g.ev(() => { const l = __game.internals.builder.label; return l.mesh.visible ? l.key : ''; })));
  // one swipe lays the whole road; going back takes pieces away; one undo removes the swipe
  const N = async () => (await g.design()).members.length;
  await g.drag(await g.at(1, 0.2), await g.at(8, -0.2), 9);
  const swiped = await N();
  await g.tap('[data-do=undo]');
  check('phone: one swipe builds the whole road, and one Undo takes it back', swiped === 8 && (await N()) === 1, `${swiped} members`);
  await g.touch('touchStart', [await g.at(1, 0)]); await g.step(0.05);
  for (const x of [2, 3, 4, 3, 2]) { await g.touch('touchMove', [await g.at(x, 0)]); await g.step(0.05); }
  await g.touch('touchEnd'); await g.step(0.05);
  check('phone: moving the finger back takes pieces away again', (await N()) === 2);
  await g.tap('[data-do=undo]');
  // tap, tap, tap
  await g.tap('[data-tool=steel]');
  for (const q of [[0, 0], [1, 1], [2, 0]]) { await g.tapAt(await g.at(...q)); await g.step(0.1); }
  await g.shot('02b-tapping');
  check('phone: tapping joint after joint builds between them', (await g.design()).members.map(m => m.join()).join(' ').includes('0,0,1,1,steel 1,1,2,0,steel'));
  await g.tapAt(await g.at(2, 0)); await g.tap('[data-do=undo]'); await g.tap('[data-do=undo]'); await g.tap('[data-tool=road]');
  await g.tapAt(await g.at(1, 0)); await g.tapAt(await g.at(8, 0));
  check('phone: tapping both ends lays the road between them', (await N()) === 8);
  await g.tapAt(await g.at(8, 0)); await g.tap('[data-do=undo]');
  check('phone: back to one member', (await N()) === 1);
  // a browser that loses the end of a touch must not turn the next finger into a zoom
  await g.ev(() => { window.__drop = e => { if (e.target.tagName === 'CANVAS') e.stopImmediatePropagation(); }; for (const t of ['pointerup', 'pointercancel', 'touchend', 'touchcancel']) window.addEventListener(t, window.__drop, true); });
  await g.drag(await g.at(2, 0), await g.at(2, 1)); await g.drag(await g.at(4, 0), await g.at(5, 0)); await g.drag(await g.at(6, 0), await g.at(7, 0));
  const lost = [await N(), await g.ev(() => __game.internals.phone.z)];
  await g.ev(() => { for (const t of ['pointerup', 'pointercancel', 'touchend', 'touchcancel']) window.removeEventListener(t, window.__drop, true); });
  await g.tapAt(await g.at(3, 3)); await g.tapAt(await g.at(3, 3));
  check('phone: drawing goes on when the browser loses a finger lift', lost[0] === 4 && lost[1] === 1, `${lost[0]} members, zoom ${lost[1]}`);
  for (let k = 0; k < 3; k++) await g.tap('[data-do=undo]');
  // a thumb resting on the screen does not stop the other hand from drawing
  await g.touch('touchStart', [[130, 300, 0]]); await g.step(0.1); await g.page.waitForTimeout(450);
  const f0 = await g.at(3, 0), f1 = await g.at(4, 0);
  await g.touch('touchStart', [[130, 300, 0], [...f0, 1]]); await g.step(0.05); await g.touch('touchMove', [[130, 300, 0], [...f1, 1]]); await g.step(0.05); await g.touch('touchEnd'); await g.step(0.1);
  check('phone: a resting thumb does not block drawing', (await N()) === 2 && (await g.ev(() => __game.internals.phone.z)) === 1);
  await g.tap('[data-do=undo]');
  // two fingers put down together: the view zooms
  await g.touch('touchStart', [[380, 170, 0]]); await g.step(0.02);
  await g.touch('touchStart', [[380, 170, 0], [460, 170, 1]]); await g.step(0.05);
  for (let k = 1; k <= 5; k++) { await g.touch('touchMove', [[380 - 16 * k, 170, 0], [460 + 16 * k, 170, 1]]); await g.step(0.034); }
  const z = await g.ev(() => __game.internals.phone.z);
  await g.touch('touchEnd'); await g.step(0.1);
  d = await g.design();
  check('phone: two fingers zoom in and do not draw', z > 1.8 && d.members.length === 1 && d.joints.length === 0, `zoom ${z.toFixed(2)}`);
  await g.drag(await g.at(2, 0), await g.at(2, 1));
  check('phone: drawing still works while zoomed in', (await g.design()).members.length === 2);
  await g.shot('03-zoomed');
  await g.tap('[data-do=fit]'); await g.step(0.1);
  check('phone: Fit shows the whole drawing again', (await g.ev(() => __game.internals.phone.z)) === 1);
  await g.tap('[data-do=undo]');
  check('phone: Undo takes back one member', (await g.design()).members.length === 1);
  await g.tap('[data-tool=delete]'); await g.tapAt(await g.at(0.5, 0));
  check('phone: Delete, then a tap on a member removes it', (await g.design()).members.length === 0);
  await g.tap('[data-do=try]');
  check('phone: Try it on an empty drawing explains what is missing', /road member/.test(await g.ev(() => document.querySelector('.t-tip.warn')?.textContent || '')));
  await g.tap('.t-example'); await g.step(0.8);
  check('phone: the example bridge loads', (await g.info()).members > 20);
  const joints = [await g.at(0, 0), await g.at(1, 0)];
  check('phone: joints are far enough apart for a finger', joints[1][0] - joints[0][0] > 34, `${(joints[1][0] - joints[0][0]).toFixed(0)} px`);
  await g.shot('04-example');

  await g.tap('[data-do=try]'); await g.step(1.2); await g.shot('05-2d-to-3d');
  await g.until(() => false, 24, 0.1);
  await g.page.waitForFunction(() => { __game.step(0.1); return !document.querySelector('[data-do=skip]').hidden; }, null, { timeout: 20000 });
  await g.tap('[data-do=skip]');
  check('phone: Skip ends the bracing show', (await g.info()).state === 'drive');
  await g.step(0.3); await g.shot('06-drive'); await checkButtons(g, 'driving', 38);
  check('phone: "Hold GAS to drive" is shown first', await g.ev(() => !document.querySelector('.t-say').hidden));
  // gas with the right thumb, steering with the left one, at the same time
  const gas = await g.mid('.t-gas'), steer = await g.page.locator('.t-steer').boundingBox();
  await g.touch('touchStart', [[...gas, 0]]); await g.step(1.2);
  await g.touch('touchStart', [[...gas, 0], [steer.x + steer.width * 0.85, steer.y + steer.height / 2, 1]]); await g.step(0.5);
  const right = await g.ev(() => ({ z: __game.internals.game.z, s: __game.internals.input.touchDrive.steer, v: __game.info.speed }));
  await g.touch('touchMove', [[...gas, 0], [steer.x + steer.width * 0.15, steer.y + steer.height / 2, 1]]); await g.step(0.1);
  const left = await g.ev(() => __game.internals.input.touchDrive.steer);
  check('phone: gas and steering work together, and the thumb can slide from right to left', right.v > 1.5 && right.s > 0.8 && right.z > 0.02 && left < -0.8, `speed ${right.v.toFixed(1)}, z ${right.z.toFixed(2)}`);
  await g.touch('touchEnd', [[...gas, 0]]).catch(() => {}); await g.step(0.1);
  await g.touch('touchCancel'); await g.step(0.1);
  check('phone: lifting the fingers lets go of the pedals', await g.ev(() => { const t = __game.internals.input.touchDrive; return !t.gas && !t.steer; }));
  await g.touch('touchStart', [[...gas, 0]]);
  await g.until(i => i.truckX > 8); await g.shot('07-on-the-bridge');
  await g.until(i => i.panel, 300);
  await g.touch('touchEnd'); await g.step(1.8);
  let i = await g.info();
  check('phone: the crossing is delivered, and lifting the thumb does not press the result card', i.success && i.panel && i.state === 'result', i.state);
  await g.shot('08-delivered'); await checkButtons(g, 'result', 38);
  check('phone: the card shows the stars', (await g.page.locator('.t-big .on').count()) === 2);
  await g.tap('.t-btns button:nth-child(3)'); await g.step(2);
  check('phone: Replay plays', (await g.info()).state === 'replay');
  await g.shot('09-replay'); await g.tap('[data-do=skipreplay]'); await g.step(1.2);
  check('phone: Skip returns to the card', (await g.info()).panel);
  await g.tap('.t-btns button:nth-child(1)'); await g.step(1.5);
  i = await g.info();
  check('phone: Next level', i.level === 1 && i.state === 'build');

  await g.ev(() => __game.load('weak')); await g.step(0.8); await g.tap('[data-do=try]'); await g.ev(() => __game.autopilot(true));
  await g.until(q => q.panel, 600); await g.step(1.2);
  check('phone: a failure is explained on the card', await g.ev(() => document.querySelector('.t-result').classList.contains('bad') && document.querySelector('.t-why b').textContent.length > 15), await g.ev(() => document.querySelector('.t-why b').textContent));
  await g.shot('10-failed'); await checkButtons(g, 'failed', 38);
  await g.tap('.t-btns button:nth-child(1)'); await g.step(1.5);
  check('phone: Rebuild shows the stress map button', await g.ev(() => !document.querySelector('[data-do=stress]').hidden));
  await g.shot('11-stress-map'); await checkButtons(g, 'drawing after a test', 34);
  await g.tap('[data-do=menu]'); await g.step(1.5); await g.tap('[data-level="2"]'); await g.tap('[data-do=gfx]'); await g.tap('[data-do=start]'); await g.step(1.5);
  i = await g.info();
  check('phone: level 3 and Rich graphics from the title', i.level === 2 && i.rich);
  check('phone: a new level does not repeat the last level\'s message', !/last test/.test(await g.ev(() => document.querySelector('.t-tip').textContent)));
  await g.ev(() => __game.load('strong')); await g.step(0.8); await g.shot('12-level3-rich');
  check('phone: level 3 fits between the buttons', await g.ev(() => { const I = __game.internals, r = I.touch.region, s = I.stage; return [[0, -2], [16, -2], [8, -3], [8, 3]].every(([a, b]) => { const v = new I.camera.position.constructor(a * 3.5, b * 3.5, 2.3).project(I.camera), x = (v.x + 1) / 2 * s.w, y = (1 - v.y) / 2 * s.h; return x > r.x && x < r.x + r.w && y > r.y && y < r.y + r.h; }); }));
  check('phone: no console errors', !g.errs.length, g.errs.slice(0, 4).join(' | '));
  await g.ctx.close();
}

// ---------- 2. held upright: asks for landscape, and plays sideways when the screen will not turn ----------
{
  const g = await phone(390, 664);
  check('upright: the game asks to turn the phone', await g.ev(() => document.getElementById('turn').classList.contains('show')));
  await g.page.waitForTimeout(200); await g.page.screenshot({ path: path.join(OUT, 'phone-20-turn.png') });
  await g.page.setViewportSize({ width: 664, height: 390 }); await g.page.waitForTimeout(400);
  check('upright: turning the phone starts the game in landscape', await g.ev(() => !document.getElementById('turn').classList.contains('show') && __game.internals.stage.w === 664 && !__game.internals.stage.rot));
  // turned back in the middle of a drive: paused, nothing left pressed
  await g.step(0.3); await g.tap('[data-do=start]'); await g.step(1.5); await g.ev(() => __game.load('strong')); await g.step(0.6); await g.tap('[data-do=try]');
  await g.until(i => i.state === 'drive', 200);
  await g.touch('touchStart', [await g.mid('.t-gas')]); await g.step(1);
  await g.page.setViewportSize({ width: 390, height: 664 }); await g.page.waitForTimeout(400);
  check('upright: turning back while driving pauses the game and lets go of the gas', await g.ev(() => __game.internals.stage.paused && !__game.internals.input.touchDrive.gas));
  await g.touch('touchEnd');
  await g.page.locator('#turn button').tap(); await g.page.waitForTimeout(300);
  check('sideways: "My screen does not turn" draws the game sideways', await g.ev(() => { const s = __game.internals.stage; return s.rot && s.w === 664 && s.h === 390 && !document.getElementById('turn').classList.contains('show'); }));
  // steering must follow the turned screen: "right" is towards the bottom of the upright phone
  const s = await g.page.locator('.t-steer').boundingBox();
  await g.touch('touchStart', [[s.x + s.width / 2, s.y + s.height * 0.85]]); await g.step(0.1);
  const v = await g.ev(() => __game.internals.input.touchDrive.steer); await g.touch('touchEnd'); await g.step(0.1);
  check('sideways: steering follows the turned screen', v > 0.8, v.toFixed(2));
  await g.shot('21-sideways-drive'); await checkButtons(g, 'sideways', 38);
  await g.tap('[data-do=rebuild]'); await g.step(1.5); await g.tap('[data-do=clear]'); await g.step(0.2);
  await g.drag(await g.at(0, 0), await g.at(1, 0)); await g.drag(await g.at(1, 0), await g.at(1, 1));
  const d = await g.design();
  check('sideways: drawing lands on the right joints', d.members.map(m => m.slice(0, 4).join()).join(' ') === '0,0,1,0 1,0,1,1', JSON.stringify(d.members));
  await g.shot('22-sideways-drawing');
  check('sideways: no console errors', !g.errs.length, g.errs.slice(0, 4).join(' | '));
  await g.ctx.close();
}

// ---------- 3. other sizes ----------
for (const [name, w, h, min] of [['small phone', 568, 270, 28], ['iPhone SE', 667, 331, 33], ['large phone', 932, 380, 38], ['very wide phone', 915, 330, 36], ['iPad', 1180, 746, 44]]) {
  const g = await phone(w, h);
  await g.step(0.4); await checkButtons(g, `${name} title`, min);
  await g.tap('[data-level="2"]'); await g.tap('[data-do=start]'); await g.step(1.5); await checkButtons(g, `${name} drawing`, min);
  const cell = await g.ev(() => __game.internals.phone.s * 3.5);
  await g.drag(await g.at(15, 0), await g.at(16, 0));
  check(`${name}: level 3 can be drawn by finger`, (await g.design()).members.length === 1, `${cell.toFixed(0)} px between joints`);
  await g.ev(() => { __game.load('strong'); }); await g.step(0.6); await g.ev(() => __game.autopilot(true)); await g.tap('[data-do=try]'); await g.ev(() => __game.autopilot(true));
  await g.until(i => i.panel, 700, 0.2); await g.step(1.8); await checkButtons(g, `${name} result`, min);
  await g.shot(`30-${name.replace(/ /g, '-')}`);
  check(`${name}: no console errors`, !g.errs.length, g.errs.slice(0, 3).join(' | '));
  await g.ctx.close();
}

// ---------- 4. Android: full screen and landscape lock, with the sideways drawing as the fallback ----------
{
  const g = await phone(412, 760, { ua: ANDROID });
  check('android: the button offers to turn the screen', /Turn it for me/.test(await g.ev(() => document.querySelector('#turn button').textContent)));
  await g.page.locator('#turn button').tap(); await g.page.waitForTimeout(3200);
  check('android: the game is in landscape afterwards, one way or the other', await g.ev(() => { const s = __game.internals.stage; return !s.paused && s.w > s.h; }), await g.ev(() => `${__game.internals.stage.rot ? 'drawn sideways' : 'screen turned'}, full screen ${!!document.fullscreenElement}`));
  check('android: no console errors', !g.errs.length, g.errs.slice(0, 4).join(' | '));
  await g.ctx.close();
}

// ---------- 5. computers and headsets never see any of this ----------
{
  for (const [name, { fine, ...opt }] of [['desktop', {}], ['touch laptop', { hasTouch: true, fine: true }], ['Quest browser', { hasTouch: true, isMobile: true, userAgent: 'Mozilla/5.0 (X11; Linux x86_64; Quest 3) AppleWebKit/537.36 (KHTML, like Gecko) OculusBrowser/35.0 Chrome/126.0 VR Safari/537.36' }]]) {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 720 }, ...opt }), page = await ctx.newPage();
    // (the emulator always calls touch the main pointer; on a real touch laptop that is the mouse)
    if (fine) await page.addInitScript(() => { const m = window.matchMedia.bind(window); window.matchMedia = q => (/pointer: coarse/.test(q) ? { matches: false } : m(q)); });
    await page.goto('http://localhost:8789/?manual=1'); await page.waitForFunction(() => window.__game && window.__game.state === 'title');
    check(`${name}: unchanged, no phone screens`, await page.evaluate(() => !document.getElementById('touch') && !document.getElementById('turn') && !document.documentElement.classList.contains('touch') && __game.internals.titlePanel.visible));
    await ctx.close();
  }
}

// ---------- 6. automatic quality on a phone ----------
{
  const run = fps => { const log = []; const q = new AutoQuality(t => { log.push(t); return 60; }, true); q.reset(60); let t = 0; for (let k = 0; k < 6000; k++) q.sample(1000 / fps(q.tier), true); return { log, tier: q.tier, on: q.on, t }; };
  const a = run(() => 60), b = run(t => [35, 48, 60, 60, 60][t]), c = run(() => 30);
  check('quality: a fast phone keeps the sharp picture', a.tier === 0 && !a.log.length);
  check('quality: a slow phone steps down until it is smooth', b.tier === 2 && b.log.join() === '1,2', b.log.join());
  check('quality: a phone held at 30 fps (low-power mode) gets its sharp picture back', c.tier === 0 && !c.on && c.log.join() === '1,0', c.log.join());
}

await browser.close(); server.close();
console.log(`\n${count - fails}/${count} phone checks passed`);
process.exit(fails ? 1 : 0);
