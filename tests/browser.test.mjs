// Headless browser test (Playwright). Serves the project, plays through the game on desktop
// and in an emulated Quest 3 WebXR session, checks for console errors and saves screenshots.
//
//   npm i -D playwright iwer      (one time; iwer = Meta's Immersive Web Emulation Runtime)
//   node tests/browser.test.mjs   (set CHROME=/path/to/chrome to use an installed browser)
//
// Screenshots are written to tests/out/.
import { chromium } from 'playwright';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { GRID, LEVELS } from '../js/config.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'tests', 'out');
fs.mkdirSync(OUT, { recursive: true });
const PORT = 8787;
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.json': 'application/json', '.md': 'text/plain' };

const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]);
  if (p.endsWith('/')) p += 'index.html';
  const f = path.join(ROOT, p);
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); res.end('not found'); return; }
  res.writeHead(200, { 'content-type': MIME[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
});
await new Promise(r => server.listen(PORT, r));
const URL0 = `http://localhost:${PORT}/`;

let fails = 0;
const results = [];
const check = (name, ok, info = '') => { results.push([ok, name, info]); console.log((ok ? 'PASS ' : 'FAIL ') + name + (info ? '  ' + info : '')); if (!ok) fails++; };

const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROME || undefined,
  args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--enable-webgl',
    '--autoplay-policy=no-user-gesture-required', '--disable-background-networking', '--disable-sync', '--no-first-run', '--disable-component-update'],
});

function watch(page, label) {
  const errs = [];
  page.on('console', m => {
    const t = m.text();
    if (m.type() === 'error') errs.push(`[${label}] console.error: ${t}`);
    else if (m.type() === 'warning' && !/GPU stall|ReadPixels|GL Driver Message/i.test(t)) errs.push(`[${label}] console.warn: ${t}`);
  });
  page.on('pageerror', e => errs.push(`[${label}] pageerror: ${e.message}`));
  page.on('requestfailed', r => errs.push(`[${label}] request failed: ${r.url()}`));
  page.on('response', r => { if (r.status() >= 400) errs.push(`[${label}] HTTP ${r.status()}: ${r.url()}`); });
  return errs;
}
const shot = async (page, name) => {
  await page.evaluate(() => window.__game.render());
  await page.waitForTimeout(120);
  await page.screenshot({ path: path.join(OUT, name + '.png') });
};
// screen position of a world point / of a UI button
const screenOf = (page, expr) => page.evaluate(`(() => { const I = __game.internals; const v = (${expr}); v.project(I.camera); return { x: (v.x + 1) / 2 * innerWidth, y: (1 - v.y) / 2 * innerHeight }; })()`);
const V = (x, y, z) => `new I.camera.position.constructor(${x}, ${y}, ${z})`;
const btn = (panel, i) => `I.${panel}.buttons[${i}].mesh.getWorldPosition(new I.camera.position.constructor())`;
const step = (page, s) => page.evaluate(s => window.__game.step(s), s);
const info = page => page.evaluate(() => window.__game.info);
// step the game until it reaches a state (the 2D -> 3D sequence takes a few seconds)
const untilState = async (page, state, max = 16) => { for (let t = 0; t < max && (await info(page)).state !== state; t += 0.25) await step(page, 0.25); };
const GAP = LEVELS.map(l => l.gap);

// =====================================================================================
// 1. Desktop play-through (game stepped manually so software rendering does not slow it down)
// =====================================================================================
{
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errs = watch(page, 'desktop');
  await page.goto(URL0 + '?manual=1');
  await page.waitForFunction(() => window.__game && window.__game.state === 'title', null, { timeout: 30000 });
  await page.evaluate(() => { try { localStorage.clear(); } catch (e) {} });
  await page.reload();
  await page.waitForFunction(() => window.__game && window.__game.state === 'title', null, { timeout: 30000 });
  await step(page, 1.5);
  await shot(page, '01-title');

  // graphics: Classic by default on a flat screen; G switches to Rich and back without a rebuild
  {
    const gfx = () => page.evaluate(() => { const I = __game.internals; __game.render(); return { rich: __game.info.rich, tone: I.renderer.toneMapping, waterRich: I.world.waterRich.visible, water: I.world.water.visible, grass: I.world.grass.visible, calls: I.renderer.info.render.calls, tris: I.renderer.info.render.triangles, btn: document.getElementById('btn-gfx').textContent }; });
    const g0 = await gfx();
    check('desktop: Classic graphics by default', !g0.rich && g0.tone === 0 && g0.water && !g0.waterRich && !g0.grass && /Classic/.test(g0.btn), `${g0.calls} draw calls, ${g0.tris} triangles`);
    await page.keyboard.press('KeyG'); await step(page, 0.4);
    const g1 = await gfx();
    check('desktop: G switches to Rich graphics', g1.rich && g1.tone !== 0 && !g1.water && g1.waterRich && g1.grass && /Rich/.test(g1.btn), `${g1.calls} draw calls, ${g1.tris} triangles`);
    check('desktop: Rich adds no more than 2 draw calls and stays under 150k triangles', g1.calls <= g0.calls + 2 && g1.tris < 150000);
    await shot(page, '01b-title-rich');
    check('desktop: the choice is remembered for flat screens only', await page.evaluate(() => __game.internals.store.get('gfx.desk', null) === true && __game.internals.store.get('gfx.vr', null) === null));
    await page.evaluate(() => document.getElementById('btn-gfx').click()); await step(page, 0.3);
    const g2 = await gfx();
    check('desktop: the Graphics button switches back to Classic', !g2.rich && g2.tone === 0 && g2.water && !g2.grass);
  }

  // click "Start" with the real mouse
  let p = await screenOf(page, btn('titlePanel', 0));
  await page.mouse.move(p.x, p.y); await step(page, 0.2);
  const hovered = await page.evaluate(() => __game.internals.titlePanel.buttons[0].hovered);
  check('desktop: mouse ray hovers the Start button', hovered);
  await page.mouse.down(); await step(page, 0.05); await page.mouse.up(); await step(page, 1.6);
  check('desktop: Start opens build mode', (await info(page)).state === 'build');
  const audioState = await page.evaluate(() => __game.internals.audio.ctx ? __game.internals.audio.ctx.state : 'none');
  check('desktop: Web Audio started after the first click', audioState === 'running', audioState);

  // draw two members with the mouse (grid cells): anchor (0,0) -> (1,0) road, then (1,0) -> (1,1) steel
  const drag = async (x1, y1, x2, y2) => {
    const a = await screenOf(page, V(x1 * GRID, y1 * GRID, 2.3)), b = await screenOf(page, V(x2 * GRID, y2 * GRID, 2.3));
    await page.mouse.move(a.x, a.y); await step(page, 0.1);
    await page.mouse.down(); await step(page, 0.1);
    await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 3 }); await step(page, 0.1);
    await page.mouse.move(b.x, b.y, { steps: 3 }); await step(page, 0.1);
  };
  await drag(0, 0, 1, 0);
  await shot(page, '02-build-dragging');
  await page.mouse.up(); await step(page, 0.4);
  check('desktop: dragging joint to joint adds a road member', (await info(page)).members === 1);
  await page.keyboard.press('Digit2'); await step(page, 0.1);
  await drag(1, 0, 1, 1); await page.mouse.up(); await step(page, 0.3);
  let i = await info(page);
  check('desktop: steel member added and cost updated', i.members === 2 && i.cost === Math.round(180 * GRID) + Math.round(90 * GRID), `cost $${i.cost}`);
  // too long is rejected
  await drag(0, 0, 3, 1); await page.mouse.up(); await step(page, 0.3);
  check('desktop: over-long member is rejected', (await info(page)).members === 2);
  // right-click deletes, Z undoes
  p = await screenOf(page, V(GRID, GRID / 2, 2.3));
  await page.mouse.move(p.x, p.y); await step(page, 0.1);
  await page.mouse.down({ button: 'right' }); await step(page, 0.1); await page.mouse.up({ button: 'right' }); await step(page, 0.2);
  check('desktop: right-click deletes a member', (await info(page)).members === 1);
  await page.keyboard.press('KeyZ'); await step(page, 0.2);
  check('desktop: undo restores it', (await info(page)).members === 2);
  // budget cannot be exceeded
  const over = await page.evaluate(() => {
    const b = __game.internals.builder; let added = 0;
    for (let k = 0; k < 400; k++) { const i = k % 9, j = 1 + (k % 3); if (b.addMember(i, j, i + 1, j + (k % 2), 'road', true)) added++; }
    return { cost: b.cost, budget: b.level.budget, added };
  });
  check('desktop: budget cannot be exceeded', over.cost <= over.budget, `$${over.cost} of $${over.budget}`);

  // members never lie on top of each other: a straight two-cell member over a joint is cut in
  // two, and a joint placed on the middle of a two-cell member cuts it
  const cut = await page.evaluate(() => {
    const b = __game.internals.builder; b.clear();
    for (let k = 0; k < 4; k++) b.addMember(k, 0, k + 1, 0, 'road', true);          // 4 unit deck members
    b.addMember(0, 0, 2, 0, 'road', true); b.addMember(2, 0, 4, 0, 'steel', true);    // laid over them: nothing new
    const a = b.members.length, costA = b.cost;
    b.addMember(4, 0, 6, 0, 'road', true);                                           // one 4 m member
    b.addMember(5, 0, 5, 1, 'steel', true);                                          // a post on its middle cuts it
    const key = m => [m.i1, m.j1, m.i2, m.j2].join(',');
    const halves = b.members.filter(m => m.type === 'road' && m.j1 === 0 && m.j2 === 0 && Math.min(m.i1, m.i2) >= 4).map(key).sort();
    b.load({ members: [[0, 0, 1, 0, 'road'], [1, 0, 2, 0, 'road'], [0, 0, 2, 0, 'road'], [0, 0, 2, 0, 'steel']] }, false);
    return { a, costA, halves, loaded: b.members.length };
  });
  check('desktop: a member laid over two others adds nothing', cut.a === 4 && cut.costA === 4 * Math.round(180 * GRID), `${cut.a} members, $${cut.costA}`);
  check('desktop: a joint on the middle of a long member cuts it in two', cut.halves.length === 2, cut.halves.join(' | '));
  check('desktop: a loaded design cannot stack members', cut.loaded === 2, `${cut.loaded} members`);

  // the bridge from the bug report: a bare deck of eight road members must not carry the truck
  await page.evaluate(() => {
    const b = __game.internals.builder; b.clear();
    for (let k = 0; k < 8; k++) b.addMember(k, 0, k + 1, 0, 'road', true);
    __game.autopilot(true); __game.tryIt();
  });
  for (let k = 0; k < 160; k++) { await step(page, 0.25); const q = await info(page); if (q.inWater || q.finished) break; }
  i = await info(page);
  check('desktop: a bare deck with no truss does not carry the truck', i.inWater && !i.finished && i.broken > 0, `${i.broken} members broke, cost $${i.cost}`);
  await page.evaluate(() => { __game.autopilot(false); __game.rebuild(); }); await step(page, 1.5);

  // the build console can be dragged by its grab bar, keeps working there, and the home button puts it back
  {
    const tb = () => page.evaluate(() => { const I = __game.internals, t = I.toolbar, V3 = I.camera.position.constructor; const n = new V3(0, 0, 1).applyQuaternion(t.quaternion), to = I.camera.getWorldPosition(new V3()).sub(t.position).normalize(); return { p: t.position.toArray(), facing: n.dot(to), home: t.buttons[9].mesh.visible }; });
    const t0 = await tb();
    let h = await screenOf(page, btn('toolbar', 8));
    await page.mouse.move(h.x, h.y); await step(page, 0.15);
    await page.mouse.down(); await step(page, 0.1);
    await page.mouse.move(h.x + 220, h.y - 200, { steps: 5 }); await step(page, 0.2);
    await page.mouse.up(); await step(page, 0.3);
    const t1 = await tb();
    const moved = Math.hypot(t1.p[0] - t0.p[0], t1.p[1] - t0.p[1], t1.p[2] - t0.p[2]);
    check('desktop: the console follows its grab bar and turns to face the player', moved > 0.3 && t1.facing > 0.97 && t1.home, `moved ${moved.toFixed(2)} m, facing ${t1.facing.toFixed(3)}`);
    await shot(page, '03a-console-moved');
    h = await screenOf(page, btn('toolbar', 1));
    await page.mouse.move(h.x, h.y); await step(page, 0.1); await page.mouse.down(); await step(page, 0.05); await page.mouse.up(); await step(page, 0.2);
    check('desktop: buttons still work where the console was dropped', (await page.evaluate(() => __game.internals.builder.tool)) === 'steel');
    await page.evaluate(() => __game.start(0)); await step(page, 0.3);
    const t2 = await tb();
    check('desktop: the console stays where it was put', Math.hypot(t2.p[0] - t1.p[0], t2.p[1] - t1.p[1], t2.p[2] - t1.p[2]) < 0.01);
    h = await screenOf(page, btn('toolbar', 9));
    await page.mouse.move(h.x, h.y); await step(page, 0.1); await page.mouse.down(); await step(page, 0.05); await page.mouse.up(); await step(page, 0.3);
    const t3 = await tb();
    check('desktop: the home button puts the console back', Math.hypot(t3.p[0] - t0.p[0], t3.p[1] - t0.p[1], t3.p[2] - t0.p[2]) < 0.01 && !t3.home);
    await page.mouse.move(640, 250); await step(page, 0.2);
  }

  // sample bridge for the build screenshot
  await page.evaluate(() => { __game.internals.builder.clear(); __game.load('strong'); });
  await page.mouse.move(640, 250); await step(page, 3.2);
  const strongCount = (await info(page)).members;
  await shot(page, '03-build-sample-bridge');

  // "Try it" via the toolbar button
  p = await screenOf(page, btn('toolbar', 7));
  await page.mouse.move(p.x, p.y); await step(page, 0.15);
  await page.mouse.down(); await step(page, 0.05); await page.mouse.up(); await step(page, 0.9);
  check('desktop: Try it starts the extrusion', (await info(page)).state === 'launch');
  await shot(page, '04-extruding');
  const cap0 = await page.evaluate(() => document.getElementById('hint').textContent);
  check('desktop: a caption explains the move from 2D to 3D', /From 2D to 3D \(1 \/ 4\)/.test(cap0), cap0.replace(/\n/g, ' | '));
  // the bracing goes in while the player sits in the truck: floor beams, top struts, laterals, knee braces
  const braceLog = [];
  for (let t = 0; t < 16 && (await info(page)).state !== 'drive'; t += 0.5) {
    await step(page, 0.5);
    const b = await page.evaluate(() => ({ n: __game.internals.game.sim ? __game.internals.view.nt : -1, cap: document.getElementById('hint').textContent.split('\n')[1] || '' }));
    braceLog.push(b);
    if (b.cap.startsWith('Top struts') && !braceLog.shot) { braceLog.shot = true; await shot(page, '04b-bracing-going-in'); }
  }
  i = await info(page);
  check('desktop: player is placed in the cockpit', i.state === 'drive' && i.view === 'cockpit');
  const caps = [...new Set(braceLog.map(b => b.cap))].filter(Boolean);
  check('desktop: bracing is added in stages with captions', caps.length >= 3 && caps.some(c => /Floor beams/.test(c)) && caps.some(c => /Top struts/.test(c)) && caps.some(c => /Portal/.test(c)), caps.join(' > '));
  const brace = await page.evaluate(() => { const g = __game.internals.game, m = g.brace; return { parts: __game.internals.view.nt, xs: m.xs.length, knees: m.knees.length, top: m.zone.filter(z => z === 2).length, deck: m.zone.filter(z => z === 1).length }; });
  const grew = braceLog.filter(b => b.n >= 0).map(b => b.n);
  check('desktop: floor beams, top struts, lateral X bracing and knee braces are drawn', brace.deck === 9 && brace.top === 7 && brace.xs === 14 && brace.knees === 7 && brace.parts === 9 + 7 + 2 * 14 + 2 * 7 && grew[0] < brace.parts,
    `${brace.deck} floor beams, ${brace.top} top struts, ${brace.xs} X-braced bays, ${brace.knees} knee-braced joints, ${brace.parts} parts`);
  // drive with the keyboard: W, then steer
  await page.mouse.move(640, 200);
  await page.keyboard.down('KeyW'); await step(page, 2.4);
  const x1 = (await info(page)).truckX;
  check('desktop: W accelerates the truck', x1 > -5 && (await info(page)).speed > 2, `x=${x1.toFixed(1)} m`);
  await page.keyboard.down('KeyD'); await step(page, 0.5); await page.keyboard.up('KeyD');
  const z1 = await page.evaluate(() => __game.internals.game.z);
  check('desktop: D steers right', z1 > 0.02, `z=${z1.toFixed(2)} m`);
  await page.keyboard.down('KeyA'); await step(page, 0.45); await page.keyboard.up('KeyA');
  await page.keyboard.up('KeyW');
  await page.evaluate(() => __game.autopilot(true));
  // while the truck drives through, measure the gap between its highest point and the top struts above it
  let minClear = 9;
  for (let k = 0; k < 60 && (await info(page)).truckX < GAP[0] * 0.55; k++) {
    await step(page, 0.1);
    const c = await page.evaluate(() => {
      const g = __game.internals.game, tp = g.truck.group.position;
      const top = g.sim.nodes.filter((n, k) => g.brace.zone[k] === 2 && Math.abs(n.x - tp.x) < 2.6).map(n => n.y - 0.1);
      return top.length ? Math.min(...top) - __game.info.truckTopNow : 9;
    });
    minClear = Math.min(minClear, c);
  }
  check('desktop: the truck passes under the top struts with room to spare', minClear > 0.2 && minClear < 2, `smallest gap ${minClear.toFixed(2)} m`);
  await shot(page, '05-drive-cockpit');
  const gauge = await page.evaluate(() => __game.internals.game.truck.cluster.key);
  check('desktop: speedometer and stress gauge are live', /^\d+:\d+$/.test(gauge) && !gauge.startsWith('0:'), gauge);
  // Switching cameras on a moving truck: the camera must leave and enter the cab over the top, never through the truck.
  const camPath = async () => {
    let low = 9, n = 0;
    for (let k = 0; k < 26; k++) {
      await step(page, 0.05);
      const c = await page.evaluate(() => {
        const I = __game.internals, g = I.game.truck.group, V3 = I.camera.position.constructor, w = I.camera.getWorldPosition(new V3());
        const eye = g.localToWorld(I.game.truck.seatEye.clone()), l = g.worldToLocal(w.clone());
        return { over: Math.abs(l.x) < 1.2 && Math.abs(l.z) < 2.8, away: w.distanceTo(eye), above: w.y - eye.y };
      });
      if (c.over && c.away > 0.75) { n++; low = Math.min(low, c.above / c.away); }
    }
    return { low, n };
  };
  await page.keyboard.press('KeyC');
  const out = await camPath();
  await shot(page, '06-drive-cinematic');
  await page.keyboard.press('KeyC');
  const back = await camPath();
  check('desktop: the camera passes over the cab, not through it, when switched while driving', out.low > 0.5 && back.low > 0.5, `lowest angle over the truck ${out.low.toFixed(2)} out (${out.n} frames), ${back.low.toFixed(2)} in (${back.n})`);
  for (let k = 0; k < 120 && !(await info(page)).panel; k++) await step(page, 0.25);
  await step(page, 0.6);
  i = await info(page);
  check('desktop: strong bridge -> success panel', i.success && i.panel && i.broken === 0, `max stress ${(i.maxStress * 100).toFixed(0)}%`);
  await step(page, 1.2);
  await shot(page, '07-success');
  const bestNow = await page.evaluate(() => __game.best(0));
  check('desktop: the crossing earns two stars and is saved as the best', i.stars === 2 && bestNow.stars === 2 && bestNow.cost === i.cost, `${bestNow.stars} stars, $${bestNow.cost}`);
  // replay of the crossing, skipped with Enter, comes back to the same panel
  await page.evaluate(() => __game.replay()); await step(page, 2.5);
  i = await info(page);
  check('desktop: Replay shows the crossing from outside', i.state === 'replay' && i.view === 'replay' && !i.panel);
  await shot(page, '07b-replay-crossing');
  await page.keyboard.press('Enter'); await step(page, 1.3);
  i = await info(page);
  check('desktop: Enter skips the replay and the result panel returns', i.state === 'result' && i.panel && !i.replay && i.success);

  // Rebuild keeps the design; then the weak bridge must fail
  p = await screenOf(page, btn('resultPanel', 1));
  await page.mouse.move(p.x, p.y); await step(page, 0.15);
  await page.mouse.down(); await step(page, 0.05); await page.mouse.up(); await step(page, 1.5);
  i = await info(page);
  check('desktop: Rebuild returns to build mode with the design kept', i.state === 'build' && i.members === strongCount, `${i.members} members`);
  check('desktop: autopilot is switched off again in build mode', !(await page.evaluate(() => __game.internals.game.autopilot)));
  await page.evaluate(() => { __game.load('weak'); });
  await step(page, 0.6);
  await page.keyboard.press('Enter'); await step(page, 0.2);
  await page.evaluate(() => __game.autopilot(true)); await untilState(page, 'drive');
  for (let k = 0; k < 80 && (await info(page)).truckX < 5.0; k++) await step(page, 0.1);
  await shot(page, '08-weak-bridge-sagging');
  for (let k = 0; k < 100 && !(await info(page)).inWater; k++) await step(page, 0.05);
  i = await info(page);
  check('desktop: weak bridge breaks and the truck falls in the river', i.inWater && i.broken > 0, `${i.broken} members broke`);
  await step(page, 0.25);
  await shot(page, '09-splash-first-person');
  await step(page, 2.6);
  i = await info(page);
  check('desktop: third-person view about 1 s after the splash', i.view === 'third');
  await shot(page, '10-fail-third-person');
  await step(page, 1.2);
  check('desktop: "Failed" panel is shown', (await info(page)).panel);
  await shot(page, '11-fail-panel');

  // the panel explains the failure; slow-motion replay marks the member; the drawing shows the stress map
  i = await info(page);
  check('desktop: the Failed panel says why', /deck snapped at a joint/.test(i.why), i.why);
  await page.evaluate(() => __game.replay());
  const seen = { slow: 1, tag: false, frames: 0 };
  for (let k = 0; k < 200 && (await info(page)).replay; k++) {
    await step(page, 0.2); seen.frames++;
    const q = await page.evaluate(() => ({ rate: __game.internals.game.rate, tag: __game.internals.tagBoard.mesh.visible, x: __game.internals.game.shown ? __game.internals.game.shown.w[2] : 0 }));
    if (q.tag && !seen.tag) { seen.tag = true; await shot(page, '11b-replay-broke-first'); }
    seen.slow = Math.min(seen.slow, q.rate);
  }
  await step(page, 1.2);
  i = await info(page);
  check('desktop: the replay slows down at the break, marks the first member and ends by itself', seen.slow < 0.3 && seen.tag && i.panel && i.state === 'sunk' && i.view === 'third', `slowest ${seen.slow.toFixed(2)}x, ${(seen.frames * 0.2).toFixed(1)} s long`);
  await page.evaluate(() => __game.rebuild()); await step(page, 1.6);
  const map = await page.evaluate(() => { const b = __game.internals.builder; return { n: b.results ? b.results.map.size : 0, members: b.members.length, ring: b.firstRing.visible, btn: __game.internals.toolbar.buttons[10].mesh.visible }; });
  check('desktop: Rebuild shows the stress map with the first broken member marked', map.n === map.members && map.ring && map.btn, `${map.n} members coloured`);
  await shot(page, '11c-stress-map');
  await page.keyboard.press('KeyT'); await step(page, 0.2);
  check('desktop: T hides the stress map', await page.evaluate(() => { const b = __game.internals.builder; return !b.showStress && !b.firstRing.visible; }));
  await page.keyboard.press('KeyT'); await step(page, 0.2);
  await page.evaluate(() => { __game.start(2); }); await step(page, 0.6);
  check('desktop: another level starts without the last level\'s stress map or message', await page.evaluate(() => { const b = __game.internals.builder; return !b.results && !(b.hintT > 0 && /last test/.test(b.hint)); }));
  await page.evaluate(() => { __game.start(0); }); await step(page, 0.6);
  // a long member warns about compression while it is being drawn
  {
    await page.evaluate(() => { __game.internals.builder.clear(); __game.setTool('steel'); }); await step(page, 0.2);
    const a = await screenOf(page, V(1 * GRID, 1 * GRID, 2.3)), b = await screenOf(page, V(3 * GRID, 1 * GRID, 2.3));
    await page.mouse.move(a.x, a.y); await step(page, 0.1); await page.mouse.down(); await step(page, 0.1);
    await page.mouse.move(b.x, b.y, { steps: 3 }); await step(page, 0.15);
    const label = await page.evaluate(() => __game.internals.builder.label.key);
    await page.mouse.up(); await step(page, 0.1);
    check('desktop: drawing a 7 m member warns that it is weak in compression', /56% strength in compression/.test(label), label);
    await page.mouse.move(640, 250);
    await page.evaluate(() => { __game.load('weak'); }); await step(page, 0.4);
    await page.keyboard.press('Enter'); await step(page, 0.2); await untilState(page, 'drive'); await step(page, 0.3);
  }

  // Retry re-runs the same bridge; Next level works from a success
  await page.evaluate(() => { __game.autopilot(false); __game.retry(); }); await step(page, 1.5);
  i = await info(page);
  check('desktop: Retry puts the truck back at the start', i.state === 'drive' && i.truckX < -6 && !i.inWater && i.broken === 0, `x=${i.truckX.toFixed(1)} m`);
  for (let L = 1; L < 3; L++) {
    await page.evaluate(L => { __game.start(L); }, L); await step(page, 1.0);
    await page.evaluate(() => __game.load('strong')); await step(page, 1.4);
    await shot(page, `12-level${L + 1}-build`);
    await page.evaluate(() => { __game.autopilot(true); __game.tryIt(); }); await untilState(page, 'drive');
    await page.evaluate(() => __game.setCam('cinematic'));
    for (let k = 0; k < 90 && (await info(page)).truckX < GAP[L] * 0.5; k++) await step(page, 0.2);
    await step(page, 0.8);
    await shot(page, `13-level${L + 1}-cinematic`);
    await page.evaluate(() => __game.setCam('cockpit'));
  }
  await page.evaluate(() => __game.title()); await step(page, 1.5);
  i = await info(page);
  check('desktop: draw calls stay low', i.drawCalls < 120, `${i.drawCalls} draw calls, ${i.tris} triangles (title view, with shadows)`);
  check('desktop: no console errors', errs.length === 0, errs.slice(0, 6).join(' | '));
  await page.close();
}

// =====================================================================================
// 2. Hidden self-test hook: ?test=1
// =====================================================================================
{
  const page = await browser.newPage({ viewport: { width: 960, height: 540 } });
  const errs = watch(page, 'selftest');
  // a player's saved bridge must survive opening the self-test page
  await page.goto(URL0 + '?manual=1');
  await page.evaluate(() => localStorage.setItem('ccvr.design.0', '{"members":[[0,0,1,0,"road"]],"joints":[]}'));
  await page.goto(URL0 + '?test=1');
  await page.waitForFunction(() => window.__testResults && window.__testResults.done, null, { timeout: 240000 });
  const r = await page.evaluate(() => window.__testResults);
  for (const row of r.rows) check(`?test=1: level ${row.level} ${row.design} bridge ${row.design === 'strong' ? 'holds' : 'fails'}`, row.ok, `max stress ${row.maxStress}%, broken ${row.broken}, cost $${row.cost}`);
  check('?test=1: overall result', r.pass && !r.error, r.error || '');
  check('?test=1: the saved bridges are not touched', (await page.evaluate(() => localStorage.getItem('ccvr.design.0'))).length < 60);
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(OUT, '14-selftest-report.png') });
  check('?test=1: no console errors', errs.length === 0, errs.slice(0, 6).join(' | '));
  await page.close();
}

// =====================================================================================
// 3. Emulated Quest 3 WebXR session (iwer): local-floor, XRInputSource + gamepad input
// =====================================================================================
{
  let iwerSrc = null;
  try { iwerSrc = fs.readFileSync(createRequire(import.meta.url).resolve('iwer/build/iwer.min.js'), 'utf8'); }
  catch (e) { console.log('SKIP  WebXR emulation (npm i -D iwer to enable)'); }
  if (iwerSrc) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 640 } });
    const errs = watch(page, 'webxr');
    await page.addInitScript(iwerSrc + `;
      (() => {
        const d = new IWER.XRDevice(IWER.metaQuest3, { stereoEnabled: true });
        d.installRuntime({ forceInstall: true });   // headless Chrome exposes navigator.xr without a device
        d.position.set(0.2, 1.62, 0.1);                 // standing a little off-centre in the room
        d.controllers.left.position.set(-0.05, 1.25, -0.25);
        d.controllers.right.position.set(0.45, 1.25, -0.25);
        window.__xr = d;
      })();`);
    await page.goto(URL0);
    await page.waitForFunction(() => window.__game && window.__game.state === 'title', null, { timeout: 30000 });
    const ua = await page.evaluate(() => navigator.userAgent);
    check('webxr: emulating the Quest 3 browser', /Quest 3/.test(ua));
    await page.waitForSelector('#btn-vr', { state: 'visible', timeout: 10000 });
    await page.click('#btn-vr');
    await page.waitForFunction(() => window.__game.info.xr, null, { timeout: 20000 });
    const frames = async n => { const f0 = await page.evaluate(() => __game.internals.game.frame); await page.waitForFunction(([f0, n]) => __game.internals.game.frame >= f0 + n, [f0, n], { timeout: 60000 }); };
    await frames(8);

    const xr = await page.evaluate(() => {
      const I = __game.internals, s = I.renderer.xr.getSession();
      const wp = I.camera.getWorldPosition(new I.camera.position.constructor());
      return {
        refSpace: !!I.renderer.xr.getReferenceSpace(),
        features: s.enabledFeatures ? Array.from(s.enabledFeatures) : null,
        sources: Array.from(s.inputSources).map(x => ({ hand: x.handedness, mode: x.targetRayMode, profiles: x.profiles, buttons: x.gamepad ? x.gamepad.buttons.length : 0, axes: x.gamepad ? x.gamepad.axes.length : 0, mapping: x.gamepad ? x.gamepad.mapping : '' })),
        hands: I.input.xr.map(c => c.hand),
        head: [wp.x, wp.y, wp.z], platform: [I.world.platform.x, I.world.platform.y, I.world.platform.z],
        shadows: I.renderer.shadowMap.enabled, rates: s.supportedFrameRates ? Array.from(s.supportedFrameRates) : null, rate: s.frameRate,
      };
    });
    check('webxr: immersive-vr session with a reference space', xr.refSpace);
    {
      const q = await page.evaluate(() => { const I = __game.internals; return { rich: __game.info.rich, tone: I.renderer.toneMapping, waterRich: I.world.waterRich.visible, key: I.store.get('gfx.vr', null) }; });
      check('webxr: Rich graphics by default in VR', q.rich && q.tone !== 0 && q.waterRich && q.key === null);
    }
    check('webxr: local-floor reference space granted', !xr.features || xr.features.includes('local-floor'), JSON.stringify(xr.features));
    check('webxr: two tracked-pointer XRInputSources with xr-standard gamepads',
      xr.sources.length === 2 && xr.sources.every(s => s.mode === 'tracked-pointer' && s.buttons >= 6 && s.axes >= 4 && s.mapping === 'xr-standard'), JSON.stringify(xr.sources.map(s => [s.hand, s.buttons, s.axes, s.profiles[0]])));
    check('webxr: both hands recognised', xr.hands.includes('left') && xr.hands.includes('right'));
    check('webxr: head is at standing height above the platform floor', Math.abs(xr.head[1] - 1.62) < 0.05, `y=${xr.head[1].toFixed(2)} m`);
    check('webxr: player is centred on the platform wherever they stand in the room', Math.abs(xr.head[0] - xr.platform[0]) < 0.05 && Math.abs(xr.head[2] - xr.platform[2]) < 0.05);
    check('webxr: shadows disabled on Quest (performance)', xr.shadows === false);
    check('webxr: target frame rate requested', !xr.rates || xr.rate === 90 || xr.rate === 72, `rate ${xr.rate}, supported ${xr.rates}`);
    await page.screenshot({ path: path.join(OUT, '20-vr-title.png') });

    // aim a controller ray at a world point (the emulator's pose is in room space)
    const aim = async (hand, target) => {
      for (let pass = 0; pass < 3; pass++) {
        await page.evaluate(async ([hand, expr, pass]) => {
          const THREE = await import('three');
          const I = __game.internals, c = window.__xr.controllers[hand];
          I.rig.updateMatrixWorld(true);
          const t = I.rig.worldToLocal((new Function('I', 'return ' + expr))(I));
          const k = I.input.xr.find(x => x.hand === hand);
          if (pass === 0) {
            const m = new THREE.Matrix4().lookAt(new THREE.Vector3(c.position.x, c.position.y, c.position.z), t, new THREE.Vector3(0, 1, 0));
            const q = new THREE.Quaternion().setFromRotationMatrix(m);
            c.quaternion.set(q.x, q.y, q.z, q.w);
          } else {
            // correct for the grip -> target-ray offset using the ray the game actually sees
            const o = I.rig.worldToLocal(k.ptr.origin.clone());
            const want = t.clone().sub(o).normalize();
            const have = k.ptr.dir.clone().transformDirection(new THREE.Matrix4().copy(I.rig.matrixWorld).invert());
            const dq = new THREE.Quaternion().setFromUnitVectors(have, want);
            const q = dq.multiply(new THREE.Quaternion(c.quaternion.x, c.quaternion.y, c.quaternion.z, c.quaternion.w));
            c.quaternion.set(q.x, q.y, q.z, q.w);
          }
        }, [hand, target, pass]);
        await frames(3);
      }
    };
    const trigger = async (hand, v, id = 'trigger') => { await page.evaluate(([hand, v, id]) => window.__xr.controllers[hand].updateButtonValue(id, v), [hand, v, id]); await frames(4); };

    // Start with the right trigger
    await aim('right', btn('titlePanel', 0));
    check('webxr: controller ray hovers the Start button', await page.evaluate(() => __game.internals.titlePanel.buttons[0].hovered));
    await trigger('right', 1); await trigger('right', 0);
    await frames(6);
    check('webxr: trigger on Start opens build mode', (await info(page)).state === 'build');
    await page.evaluate(() => __game.step(1.2));
    await frames(3);

    // draw a member with the ray: anchor (0,0) -> one cell to the right
    await aim('right', V(0, 0, 2.3));
    await trigger('right', 1);
    await aim('right', V(GRID, 0, 2.3));
    await page.screenshot({ path: path.join(OUT, '21-vr-build-drawing.png') });
    await trigger('right', 0);
    check('webxr: trigger-drag on the grid adds a member', (await info(page)).members === 1);
    await aim('left', V(GRID / 2, 0, 2.3));
    await trigger('left', 1, 'squeeze'); await trigger('left', 0, 'squeeze');
    check('webxr: grip deletes the member under the ray', (await info(page)).members === 0);

    // move the console with the grab bar under it: hold the trigger on the bar, point somewhere else, release
    {
      const tb = () => page.evaluate(() => { const I = __game.internals, t = I.toolbar, V3 = I.camera.position.constructor; const n = new V3(0, 0, 1).applyQuaternion(t.quaternion), to = I.camera.getWorldPosition(new V3()).sub(t.position).normalize(); const hb = t.buttons[8].mesh.getWorldPosition(new V3()); return { p: t.position.toArray(), facing: n.dot(to), home: t.buttons[9].mesh.visible, below: t.buttons[8].mesh.position.y < 0, h: hb.toArray() }; });
      const t0 = await tb();
      check('webxr: the grab bar sits under the console', t0.below && !t0.home);
      await aim('left', btn('toolbar', 8));
      check('webxr: controller ray hovers the grab bar', await page.evaluate(() => __game.internals.toolbar.buttons[8].hovered));
      await trigger('left', 1);
      await aim('left', V(t0.h[0] - 0.7, t0.h[1] + 0.55, t0.h[2] + 0.1));
      await page.screenshot({ path: path.join(OUT, '21b-vr-console-dragged.png') });
      await trigger('left', 0);
      await frames(3);
      const t1 = await tb();
      const moved = Math.hypot(t1.p[0] - t0.p[0], t1.p[1] - t0.p[1], t1.p[2] - t0.p[2]);
      check('webxr: the console follows the controller and faces the player', moved > 0.4 && t1.facing > 0.97 && t1.home, `moved ${moved.toFixed(2)} m, facing ${t1.facing.toFixed(3)}`);
      check('webxr: moving the console draws nothing on the grid', (await info(page)).members === 0);
      await aim('left', btn('toolbar', 9));
      await trigger('left', 1); await trigger('left', 0); await frames(3);
      const t2 = await tb();
      check('webxr: the home button puts the console back', Math.hypot(t2.p[0] - t0.p[0], t2.p[1] - t0.p[1], t2.p[2] - t0.p[2]) < 0.02 && !t2.home);
      // leave it moved for the rest of the run: Try it must still work from the new place
      await aim('left', btn('toolbar', 8)); await trigger('left', 1);
      await aim('left', V(t0.h[0] + 0.5, t0.h[1] + 0.3, t0.h[2]));
      await trigger('left', 0); await frames(3);
      await aim('left', V(0, 30, -50));
    }

    await page.evaluate(() => { __game.load('strong'); __game.step(1.0); });
    await aim('right', btn('toolbar', 7));
    await page.screenshot({ path: path.join(OUT, '22-vr-build-sample-bridge.png') });
    await trigger('right', 1); await trigger('right', 0);
    check('webxr: trigger on Try it launches', (await info(page)).state === 'launch');
    // 2D -> 3D from the platform, then the bracing goes in while the player sits in the truck
    let shotB = false;
    for (let t = 0; t < 16 && (await info(page)).state !== 'drive'; t += 0.4) {
      await page.evaluate(() => __game.step(0.4)); await frames(2);
      const q = await page.evaluate(() => ({ view: __game.info.view, stage: __game.internals.game.braceStage, T: __game.internals.game.braceT }));
      if (!shotB && q.view === 'cockpit' && q.stage === 2 && q.T < 90) { shotB = true; await frames(3); await page.screenshot({ path: path.join(OUT, '22b-vr-bracing-from-the-seat.png') }); }
    }
    check('webxr: the bracing is shown from the driver seat before the drive', shotB);
    await frames(4);
    let i = await info(page);
    check('webxr: player is seated in the cockpit', i.state === 'drive' && i.view === 'cockpit');
    const seat = await page.evaluate(() => {
      const I = __game.internals, g = I.game, V3 = I.camera.position.constructor;
      const head = I.camera.getWorldPosition(new V3());
      const eye = g.truck.seatEye.clone().applyMatrix4(g.truck.group.matrixWorld);
      const fwd = I.camera.getWorldDirection(new V3());
      return { d: head.distanceTo(eye), fx: fwd.x, up: new V3(0, 1, 0).applyQuaternion(I.camera.getWorldQuaternion(I.rig.quaternion.clone())).y };
    });
    check('webxr: head is at the driver seat, facing down the road, horizon level', seat.d < 0.12 && seat.fx > 0.9 && seat.up > 0.995, `offset ${seat.d.toFixed(3)} m`);

    // the controls are written on the board over the bridge entrance
    const board = await page.evaluate(() => ({ on: __game.internals.stageBoard.mesh.visible, text: __game.internals.stageBoard.key }));
    check('webxr: a board in front of the truck explains the controls', board.on && /Right trigger: gas/.test(board.text) && /Tilt both hands/.test(board.text));
    await page.screenshot({ path: path.join(OUT, '22c-vr-controls-board.png') });

    // controls: right trigger = gas, left trigger = brake, tilt = steering, thumbstick = steering
    const c0 = await page.evaluate(() => __game.internals.input.drive());
    await trigger('right', 0.8);
    const c1 = await page.evaluate(() => __game.internals.input.drive());
    check('webxr: right trigger is the gas (analog)', c0.gas === 0 && Math.abs(c1.gas - 0.8) < 0.05, `gas ${c1.gas.toFixed(2)}`);
    await trigger('left', 0.6);
    const c2 = await page.evaluate(() => __game.internals.input.drive());
    check('webxr: left trigger is the brake (analog)', Math.abs(c2.brake - 0.6) < 0.05, `brake ${c2.brake.toFixed(2)}`);
    await trigger('left', 0);
    await page.evaluate(() => { const d = window.__xr; d.controllers.left.position.set(-0.05, 1.33, -0.3); d.controllers.right.position.set(0.45, 1.13, -0.3); });
    await frames(4);
    const c3 = await page.evaluate(() => __game.internals.input.drive());
    check('webxr: tilting the hands like a wheel steers (right hand down = right)', c3.mode === 'tilt' && c3.steer > 0.3, `steer ${c3.steer.toFixed(2)}`);
    await page.evaluate(() => { const d = window.__xr; d.controllers.left.position.set(-0.05, 1.25, -0.3); d.controllers.right.position.set(0.45, 1.25, -0.3); d.controllers.left.updateAxes('thumbstick', -0.9, 0); });
    await frames(4);
    const c4 = await page.evaluate(() => __game.internals.input.drive());
    check('webxr: thumbstick steers', c4.mode === 'stick' && c4.steer < -0.5, `steer ${c4.steer.toFixed(2)}`);
    await page.evaluate(() => window.__xr.controllers.left.updateAxes('thumbstick', 0, 0));
    await trigger('right', 1);

    // drive across with the trigger held
    for (let k = 0; k < 40 && (await info(page)).truckX < GAP[0] * 0.5; k++) { await page.evaluate(() => __game.step(0.3)); await frames(1); }
    await frames(3);
    await page.screenshot({ path: path.join(OUT, '23-vr-drive-cockpit.png') });
    for (let k = 0; k < 60 && !(await info(page)).panel; k++) { await page.evaluate(() => __game.step(0.4)); await frames(1); }
    await trigger('right', 0);
    await frames(4);
    i = await info(page);
    check('webxr: driving with the trigger crosses the strong bridge', i.success && i.panel);
    await page.screenshot({ path: path.join(OUT, '24-vr-success.png') });

    // weak bridge -> splash -> third person
    await aim('right', btn('resultPanel', 1));
    await trigger('right', 1); await trigger('right', 0);
    await page.evaluate(() => __game.step(0.6)); await frames(4);
    check('webxr: Rebuild button works with the ray', (await info(page)).state === 'build');
    await page.evaluate(() => { __game.load('weak'); __game.step(0.5); __game.tryIt(); });
    for (let t = 0; t < 16 && (await info(page)).state !== 'drive'; t += 0.5) { await page.evaluate(() => __game.step(0.5)); await frames(2); }
    await frames(3);
    await trigger('right', 1);
    for (let k = 0; k < 80 && !(await info(page)).inWater; k++) { await page.evaluate(() => __game.step(0.2)); await frames(1); }
    await trigger('right', 0);
    await page.evaluate(() => __game.step(1.2)); await frames(6);
    await page.evaluate(() => __game.step(0.6)); await frames(4);
    i = await info(page);
    check('webxr: weak bridge fails and the view switches to third person', i.inWater && i.view === 'third');
    const third = await page.evaluate(() => {
      const I = __game.internals, V3 = I.camera.position.constructor;
      const head = I.camera.getWorldPosition(new V3()), fwd = I.camera.getWorldDirection(new V3());
      const to = new V3(I.game.wreckX, head.y, 0).sub(head).normalize();
      return { dot: fwd.dot(to), up: new V3(0, 1, 0).applyQuaternion(I.rig.quaternion).y, fade: I.fx.fadeNow };
    });
    check('webxr: third-person viewpoint faces the wreck with a level horizon', third.dot > 0.9 && third.up > 0.999, `facing ${third.dot.toFixed(2)}`);
    await page.evaluate(() => __game.step(1.5)); await frames(5);
    await page.screenshot({ path: path.join(OUT, '25-vr-fail-third-person.png') });
    check('webxr: "Failed" panel is shown in VR', (await info(page)).panel);
    // the whole panel is inside a 90 degree field of view
    const ang = await page.evaluate(() => {
      const I = __game.internals, V3 = I.camera.position.constructor, P = I.resultPanel; I.camera.updateMatrixWorld(true); P.updateMatrixWorld(true);
      const inv = I.camera.matrixWorld.clone().invert(); let m = 0;
      for (const sx of [-1, 1]) for (const sy of [-1, 1]) { const v = new V3(sx * P.w / 2, sy * P.h / 2, 0).applyMatrix4(P.matrixWorld).applyMatrix4(inv); m = Math.max(m, Math.abs(Math.atan2(v.x, -v.z)) * 57.3, Math.abs(Math.atan2(v.y, -v.z)) * 57.3); }
      return m;
    });
    check('webxr: the whole panel is in view', ang < 43, `outer edge at ${ang.toFixed(0)} degrees`);

    // replay in VR: a fixed viewpoint over the river; the trigger skips it
    await aim('right', btn('resultPanel', 2));
    await trigger('right', 1); await trigger('right', 0);
    await page.evaluate(() => __game.step(0.8)); await frames(4);
    const rp = async () => page.evaluate(() => { const I = __game.internals, V3 = I.camera.position.constructor; const h = I.camera.getWorldPosition(new V3()); return { state: __game.state, view: __game.info.view, head: h.toArray(), up: new V3(0, 1, 0).applyQuaternion(I.rig.quaternion).y, skip: __game.internals.game.replay ? true : false }; });
    const r1 = await rp();
    await page.evaluate(() => __game.step(3.2)); await frames(4);
    await page.screenshot({ path: path.join(OUT, '26-vr-replay.png') });
    const r2 = await rp();
    const drift = Math.hypot(r2.head[0] - r1.head[0], r2.head[1] - r1.head[1], r2.head[2] - r1.head[2]);
    check('webxr: Replay button plays the break from a fixed spot with a level horizon', r1.state === 'replay' && r2.state === 'replay' && r2.view === 'replay' && drift < 0.05 && r2.up > 0.999, `viewpoint moved ${drift.toFixed(3)} m`);
    await trigger('right', 1); await trigger('right', 0);
    await page.evaluate(() => __game.step(1.2)); await frames(4);
    i = await info(page);
    check('webxr: the trigger skips the replay and the panel returns', i.state === 'sunk' && i.panel && i.view === 'third');

    // one controller only: its trigger is the gas, its grip the brake, its roll steers
    await page.evaluate(() => { window.__xr.controllers.left.connected = false; }); await frames(6);
    await page.evaluate(() => { __game.rebuild(); __game.step(0.8); __game.load('strong'); __game.step(0.5); __game.tryIt(); });
    for (let t = 0; t < 16 && (await info(page)).state !== 'drive'; t += 0.5) { await page.evaluate(() => __game.step(0.5)); await frames(2); }
    const one = await page.evaluate(() => __game.internals.input.xr.filter(c => c.src).length);
    await page.evaluate(() => window.__xr.controllers.right.updateButtonValue('squeeze', 1)); await frames(4);
    const o1 = await page.evaluate(() => __game.internals.input.drive());
    await page.evaluate(() => window.__xr.controllers.right.updateButtonValue('squeeze', 0));
    await trigger('right', 1);
    const o2 = await page.evaluate(() => __game.internals.input.drive());
    for (let k = 0; k < 80 && !(await info(page)).panel; k++) { await page.evaluate(() => __game.step(0.4)); await frames(1); }
    await trigger('right', 0);
    i = await info(page);
    check('webxr: a full drive works with one controller', one === 1 && o1.brake > 0.9 && o1.gas === 0 && o2.gas > 0.9 && i.success, `${one} controller, crossed: ${i.success}`);

    // automatic quality: feed it slow frames and check each step
    const steps = await page.evaluate(() => {
      const I = __game.internals, q = I.quality, out = [];
      q.reset(90); I.world.setLite(false);
      const feed = (ms, n) => { for (let k = 0; k < n; k++) q.sample(ms, true); };
      const look = () => ({ tier: q.tier, hz: q.hz, lite: !!I.world.lite, rich: __game.info.rich, grass: I.world.grass.count });
      feed(11.2, 2000); out.push(look());                              // steady 90 Hz: nothing happens
      feed(300, 5); feed(11.2, 400); out.push(look());                 // a pause is not a slow frame rate
      feed(16, 300); out.push(look());                                 // 62 fps: ask for 72 Hz
      feed(14.0, 2000); out.push(look());                              // holds 72: stop there
      feed(22, 300); out.push(look()); feed(22, 300); out.push(look()); feed(22, 300); out.push(look());
      return out;
    });
    const [a0, a1, a2, a3, b1, b2, b3] = steps;
    check('webxr: quality stays put when the frame rate is fine', a0.tier === 0 && a1.tier === 0);
    check('webxr: slow frames first drop to 72 Hz, then lighter Rich, then no live mirrors, then Classic', a2.tier === 1 && a2.hz === 72 && a3.tier === 1 && b1.tier === 2 && b1.lite && b1.rich && b1.grass < a0.grass && b2.tier === 3 && b2.rich && b3.tier === 4 && !b3.rich,
      steps.map(q => `${q.tier}${q.rich ? 'R' : 'C'}`).join(' '));

    await page.evaluate(() => __game.internals.renderer.xr.getSession().end());
    await page.waitForFunction(() => !window.__game.info.xr, null, { timeout: 15000 });
    await page.waitForTimeout(500);
    check('webxr: session ends cleanly back to desktop', !(await info(page)).xr);
    check('webxr: back on the flat screen the graphics return to Classic', await page.evaluate(() => { __game.render(); return !__game.info.rich && __game.internals.renderer.toneMapping === 0 && __game.internals.world.water.visible; }));
    check('webxr: no console errors', errs.length === 0, errs.slice(0, 6).join(' | '));
    await page.close();
  }
}

await browser.close();
server.close();
console.log(`\n${results.length - fails}/${results.length} checks passed. Screenshots: tests/out/`);
process.exit(fails ? 1 : 0);
