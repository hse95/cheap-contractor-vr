// Node test of the truss simulation: statics check, strong/weak bridges on every level, and a
// set of player-style designs that must hold or must fail.
// Run:  node tests/physics.test.mjs
import { TrussSim, designCost } from '../js/physics.js';
import { LEVELS, MAT, G } from '../js/config.js';
import { strongDesign, weakDesign } from '../js/designs.js';
import { readFileSync } from 'node:fs';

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

console.log(fails ? `\n${fails} check(s) failed` : '\nAll physics checks passed');
process.exit(fails ? 1 : 0);
