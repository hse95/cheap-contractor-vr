// Node test of the truss simulation: statics check, strong/weak bridges on every level, and a
// set of player-style designs that must hold or must fail.
// Run:  node tests/physics.test.mjs
import { TrussSim, designCost } from '../js/physics.js';
import { LEVELS, MAT, G, GRID, starsFor } from '../js/config.js';
import { strongDesign, weakDesign } from '../js/designs.js';
import { readFileSync } from 'node:fs';
import { explainFailure } from '../js/explain.js';
import { Recorder, Player } from '../js/replay.js';

let fails = 0;
const check = (name, ok, info = '') => { console.log((ok ? 'PASS ' : 'FAIL ') + name + (info ? '  ' + info : '')); if (!ok) fails++; };

// 1. Statics: a two-bar "A" frame between two anchors, apex one cell up. The apex only
//    carries its own lumped weight W; each bar must carry W / (2 sin 45) in compression.
{
  const level = { gap: 4, anchors: [[0, 0], [2, 0]], truck: { mass: 1, wb: 3, accel: 0 } };
  const sim = new TrussSim(level, { members: [[0, 0, 1, 1, 'steel'], [2, 0, 1, 1, 'steel']] });
  for (let i = 0; i < 400; i++) sim.advance(1 / 90, { drive: 0, brake: 1 });
  const apex = sim.nodes.find(n => !n.fixed);
  const W = apex.m * G;
  const expected = -W / (2 * Math.SQRT1_2);
  const got = sim.members[0].f;
  check('statics: A-frame member force', Math.abs(got - expected) / Math.abs(expected) < 0.02, `expected ${expected.toFixed(1)} N, got ${got.toFixed(1)} N`);
}

function drive(level, design, speed) {
  const sim = new TrussSim(level, design);
  const ctl = { drive: 0, brake: 0 };
  let t = 0;
  while (t < 60) {
    if (sim.truck.finished) { ctl.drive = 0; ctl.brake = 1; }
    else if (t > 2) ctl.drive = Math.max(0, Math.min(1, (speed - sim.truck.speed) * 0.8));
    sim.advance(1 / 90, ctl); t += 1 / 90;
    if (sim.truck.finished && Math.abs(sim.truck.speed) < 0.05) break;
    if (sim.truck.inWater && t > 3 && Math.abs(sim.truck.speed) < 0.05) break;
  }
  return sim;
}

// 2. Every level: the strong reference bridge holds at several speeds and fits the budget;
//    the weak one fails.
for (const [i, level] of LEVELS.entries()) {
  const strong = strongDesign(level), weak = weakDesign(level);
  const cost = designCost(strong);
  check(`level ${i + 1}: strong design within budget`, cost <= level.budget, `$${cost} of $${level.budget}`);
  for (const v of [3, 4, 6, 8, 10.5]) {
    const s = drive(level, strong, v);
    check(`level ${i + 1}: strong bridge holds at ${v} m/s`, s.truck.finished && s.brokenCount === 0, `max stress ${(s.maxRatio * 100).toFixed(0)}%`);
  }
  for (const v of [4, 8]) {
    const s = drive(level, weak, v);
    check(`level ${i + 1}: weak bridge fails at ${v} m/s`, !s.truck.finished && s.truck.inWater && s.brokenCount > 0, `${s.brokenCount} members broke`);
  }
}

// 3. Designs found by the balance sweeps (tests/regression.json). "pass" designs must hold at
//    every speed, "fail" designs must never get the truck across (bare decks, rope decks,
//    half trusses, bridges that ignore the lower anchors or the pier). "cheapest" designs sit
//    close to the limit on purpose, so they are only reported.
//    Designs are first cut the way the builder cuts them: a straight two-cell member that
//    passes over a joint becomes two members, and members never lie on top of each other.
function asBuilt(level, members) {
  const key = (i, j) => i + ',' + j, joints = new Set(level.anchors.map(a => key(a[0], a[1])));
  let out = [];
  const has = (a, b, c, d) => out.some(m => (m[0] === a && m[1] === b && m[2] === c && m[3] === d) || (m[0] === c && m[1] === d && m[2] === a && m[3] === b));
  const add = (a, b, c, d, t) => { joint(a, b); joint(c, d); if (!has(a, b, c, d)) out.push([a, b, c, d, t]); };
  function joint(i, j) {
    if (joints.has(key(i, j))) return;
    joints.add(key(i, j));
    for (const m of out.filter(m => m[0] + m[2] === 2 * i && m[1] + m[3] === 2 * j)) {
      out = out.filter(q => q !== m);
      if (!has(m[0], m[1], i, j)) out.push([m[0], m[1], i, j, m[4]]);
      if (!has(i, j, m[2], m[3])) out.push([i, j, m[2], m[3], m[4]]);
    }
  }
  for (const [a, b, c, d, t] of members) {
    const mi = (a + c) / 2, mj = (b + d) / 2;
    if (Number.isInteger(mi) && Number.isInteger(mj) && joints.has(key(mi, mj))) { add(a, b, mi, mj, t); add(mi, mj, c, d, t); }
    else add(a, b, c, d, t);
  }
  return { members: out };
}
const reg = JSON.parse(readFileSync(new URL('./regression.json', import.meta.url)));
for (const [i, level] of LEVELS.entries()) {
  const groups = reg['level' + (i + 1)];
  for (const [name, members] of Object.entries(groups.pass)) {
    const d = asBuilt(level, members), cost = designCost(d);
    const runs = [1.5, 4, 8, 10.5].map(v => drive(level, d, v));
    check(`level ${i + 1}: "${name}" holds at every speed`, cost <= level.budget && runs.every(s => s.truck.finished && s.brokenCount === 0),
      `$${cost}, max stress ${runs.map(s => (s.maxRatio * 100).toFixed(0) + '%').join(' ')}`);
  }
  for (const [name, members] of Object.entries(groups.fail)) {
    const d = asBuilt(level, members), cost = designCost(d);
    const runs = [1.5, 4, 10.5].map(v => drive(level, d, v));
    check(`level ${i + 1}: "${name}" never gets across`, cost > level.budget || runs.every(s => !s.truck.finished), `$${cost}`);
  }
  for (const [name, members] of Object.entries(groups.cheapest)) {
    const d = asBuilt(level, members), runs = [1.5, 4, 8, 10.5].map(v => drive(level, d, v));
    console.log(`INFO level ${i + 1}: cheap design "${name}" $${designCost(d)} (${Math.round(100 * designCost(d) / level.budget)}% of budget): ` +
      runs.map(s => s.truck.finished && !s.brokenCount ? (s.maxRatio * 100).toFixed(0) + '%' : 'fails').join(' '));
  }
}

// 4. Star targets can be reached, and failures are explained correctly.
const whole = (level, d) => [1.5, 4, 8, 10.5].every(v => { const s = drive(level, d, v); return s.truck.finished && s.brokenCount === 0; });
for (const [i, level] of LEVELS.entries()) {
  const g = reg['level' + (i + 1)];
  const three = Object.entries({ ...g.pass, ...g.cheapest }).find(([, m]) => { const d = asBuilt(level, m); return starsFor(level, designCost(d), 0) === 3 && whole(level, d); });
  check(`level ${i + 1}: three stars can be earned at every speed`, !!three, three ? `"${three[0]}" for $${designCost(asBuilt(level, three[1]))}, target $${level.stars[1]}` : '');
  check(`level ${i + 1}: the reference bridge earns two stars`, starsFor(level, designCost(strongDesign(level)), 0) === 2);
}
check('a crossing with broken members earns one star', starsFor(LEVELS[0], 5000, 2) === 1);
{
  const R = 'road', S = 'steel', deck4 = [[0,0,2,0,R],[2,0,4,0,R],[4,0,6,0,R],[6,0,8,0,R]];
  const web = s => [[0,0,1,s],[1,s,2,0],[2,0,3,s],[3,s,4,0],[4,0,5,s],[5,s,6,0],[6,0,7,s],[7,s,8,0],[1,s,3,s],[3,s,5,s],[5,s,7,s]].map(m => [...m, S]);
  const below = { members: deck4.concat(web(-1)) }, above = { members: deck4.concat(web(1)) };
  const a = drive(LEVELS[0], above, 6), b = drive(LEVELS[0], below, 6);
  check('long bottom chord (tension) holds, the same chord on top (compression) buckles', b.truck.finished && !b.brokenCount && !a.truck.finished && a.first.mode === 'compression' && a.first.L === 2 * GRID);
  const say = (level, members, re, name) => { const e = explainFailure(drive(level, { members }, 6)); check(`explanation: ${name}`, re.test(e.what + ' ' + e.fix), e.what + ' ' + e.fix); };
  say(LEVELS[0], above.members, /buckled in compression.*56%.*Split it/, 'long top chord');
  say(LEVELS[0], reg.level1.fail.bare2, /nothing holding it up.*post, a diagonal or a brace/, 'bare deck');
  say(LEVELS[0], [[0,0,1,0,R],[1,0,2,0,R],[4,0,5,0,R]], /road has a gap/, 'missing road');
  say(LEVELS[1], weakDesign(LEVELS[1]).members, /lower anchors on the banks are unused/, 'level 2 without the lower anchors');
  say(LEVELS[2], weakDesign(LEVELS[2]).members, /rock in the middle/, 'level 3 without the rock');
}
// 5. After a failure the truck lands on its wheels, and the driver looks at water, not at a slab of road.
{
  let n = 0, bad = [], blocked = 0;
  for (const [li, level] of LEVELS.entries()) for (const [name, d] of Object.entries({ weak: weakDesign(level), bare: { members: Array.from({ length: Math.round(level.gap / GRID) }, (_, i) => [i, 0, i + 1, 0, 'road']) } })) for (const v of [3, 6, 9]) {
    const s = new TrussSim(level, d); let t = 0, wet = 0, near = 0;
    while (t < 60 && wet < 5 && !s.truck.finished) {
      s.advance(1 / 60, s.truck.inWater ? { drive: 0, brake: 1 } : { drive: t > 1.5 ? Math.max(0, Math.min(1, (v - s.truck.speed) * 0.8)) : 0, brake: 0 }); t += 1 / 60; s.events.length = 0;
      const [r, f] = s.truck.wheels;
      if (s.truck.inWater) { if (!wet) near = s.members.filter(m => m.type === 'road' && !m.open && !m.broken && Math.hypot((s.nodes[m.a].x + s.nodes[m.b].x - r.x - f.x) / 2, (s.nodes[m.a].y + s.nodes[m.b].y - r.y - f.y) / 2) < 7).length; wet += 1 / 60; }
    }
    if (s.truck.finished) continue;
    const [r, f] = s.truck.wheels; n++; blocked += near ? 1 : 0;
    if (!(f.x > r.x + 1 && Math.abs(f.y - r.y) < 0.3)) bad.push(`level ${li + 1} ${name} at ${v} m/s`);
  }
  check('falls: the truck ends upright and level in the river', n >= 15 && !bad.length, `${n} falls${bad.length ? ', wrong: ' + bad.join(', ') : ''}`);
  check('falls: no closed road section is left around the truck when it hits the water', blocked === 0, `${blocked} of ${n}`);
}
// 6. The replay reproduces the recorded run.
{
  const level = LEVELS[0], sim = new TrussSim(level, weakDesign(level)), recd = new Recorder(); sim.nOrig = sim.nodes.length;
  while (sim.time < 30 && !sim.truck.inWater) { sim.advance(1 / 60, { drive: sim.time < 2 ? 0 : 1, brake: 0 }); recd.push(sim, { z: 0, psi: 0, steer: 0 }); for (const e of sim.events) recd.event(sim, e, 0); sim.events.length = 0; }
  const p2 = new Player(recd, 0, 99); let breaks = 0;
  const whole0 = p2.sim.members.filter(m => !m.broken).length;
  while (!p2.done) p2.advance(1 / 60, e => { if (e.type === 'break') breaks++; });
  const err = Math.max(...sim.nodes.map((n, k) => Math.hypot(n.x - p2.sim.nodes[k].x, n.y - p2.sim.nodes[k].y)));
  check('replay: starts whole, ends where the run ended, and shows every break', whole0 === weakDesign(level).members.length && err < 0.6 && breaks === sim.brokenCount, `${breaks} breaks, largest joint offset ${err.toFixed(2)} m`);
}

console.log(fails ? `\n${fails} check(s) failed` : '\nAll physics checks passed');
process.exit(fails ? 1 : 0);
