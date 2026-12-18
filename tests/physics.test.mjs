// Node test of the truss simulation: statics check + strong/weak bridges on every level.
// Run:  node tests/physics.test.mjs
import { TrussSim, designCost } from '../js/physics.js';
import { LEVELS, MAT, G } from '../js/config.js';
import { strongDesign, weakDesign } from '../js/designs.js';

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

console.log(fails ? `\n${fails} check(s) failed` : '\nAll physics checks passed');
process.exit(fails ? 1 : 0);
