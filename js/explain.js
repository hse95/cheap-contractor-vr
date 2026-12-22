// Turns the result of a run into plain words: what failed first, and what to try.
// Pure JavaScript (also used by the Node tests).
import { GRID } from './config.js';

const metres = L => (Math.abs(L - Math.round(L)) < 0.05 ? L.toFixed(0) : L.toFixed(1)) + ' m';
const NAME = { road: 'road', steel: 'steel' };

// short name of a failure mode, for tags on the drawing and in the replay
export function modeName(first) {
  if (first.mode === 'bend') return 'deck bent too far';
  if (first.mode === 'tension') return 'pulled apart';
  return first.capShare < 0.99 ? 'buckled' : 'crushed';
}

// First column where the road is missing between the two banks, or -1 if it is continuous.
export function roadGap(sim) {
  const n = Math.round(sim.gap / GRID), has = new Array(n).fill(false);
  for (const m of sim.members) {
    if (m.type !== 'road' || m.debris) continue;
    const a = sim.nodes[m.a].gi, b = sim.nodes[m.b].gi;
    for (let i = Math.max(0, Math.min(a, b)); i < Math.min(n, Math.max(a, b)); i++) has[i] = true;
  }
  return has.indexOf(false);
}

const usesNode = (sim, gi, gj) => sim.members.some(m => !m.debris && [m.a, m.b].some(k => sim.nodes[k].gi === gi && sim.nodes[k].gj === gj));
// A support this level depends on that the player has not connected to anything.
function unusedSupport(sim) {
  const L = sim.level, n = Math.round(sim.gap / GRID);
  if (L.pier && !usesNode(sim, L.pier[0], L.pier[1])) return 'Nothing stands on the rock in the middle yet. Build up from it.';
  if (L.needsLow && !usesNode(sim, 0, -2) && !usesNode(sim, n, -2)) return 'The lower anchors on the banks are unused. Brace the deck from them.';
  return null;
}

// Returns { what, fix } for a failed run.
export function explainFailure(sim) {
  const f = sim.first;
  if (roadGap(sim) >= 0) return { what: 'The road has a gap in it.', fix: 'Draw road members all the way from bank to bank.' };
  const support = unusedSupport(sim);
  if (f && support) return { ...reason(sim, f), fix: support };
  if (!f) {
    if (sim.truck.wrecked) return { what: 'Nothing broke, but the truck got stuck in the sag.', fix: 'Hold the deck up at more joints so it stays level.' };
    return { what: 'Nothing broke, but the truck left the road.', fix: 'Keep the road level and connected to both banks.' };
  }
  return reason(sim, f);
}

function reason(sim, f) {
  const own = f.truckX < 0.3;                 // the truck was not on the bridge yet
  const when = own ? ' under the bridge\'s own weight' : '';
  const mem = `${metres(f.L)} ${NAME[f.type]} member`;
  if (f.mode === 'bend') {
    const held = f.joint && sim.members.some(m => {
      if (m.type !== 'steel' || m.debris) return false;
      const a = sim.nodes[m.a], b = sim.nodes[m.b];
      return (a.gi === f.joint[0] && a.gj === f.joint[1]) || (b.gi === f.joint[0] && b.gj === f.joint[1]);
    });
    return held
      ? { what: `The deck sagged and snapped at a joint${when}.`, fix: 'The steel there is not stiff enough. Add diagonals so it works as a truss.' }
      : { what: `The deck snapped at a joint with nothing holding it up${when}.`, fix: 'Connect that deck joint to a post, a diagonal or a brace.' };
  }
  if (f.mode === 'compression') {
    if (f.capShare < 0.99) {
      return {
        what: `A ${mem} buckled in compression${when}.`,
        fix: `At that length it keeps only ${Math.round(f.capShare * 100)}% of its strength. Split it with a joint.`,
      };
    }
    return { what: `A ${mem} was crushed in compression${when}.`, fix: 'Give the load a second path: more diagonals, or the lower anchors.' };
  }
  return { what: `A ${mem} was pulled apart in tension${when}.`, fix: 'Make the truss deeper there, or add a second member to share the pull.' };
}

// Per-member result of the last test, for tinting the drawing: "i1,j1,i2,j2" -> { peak, mode, first }
export const memberKey = (i1, j1, i2, j2) => (i1 < i2 || (i1 === i2 && j1 <= j2) ? `${i1},${j1},${i2},${j2}` : `${i2},${j2},${i1},${j1}`);
export function testResults(sim) {
  const map = new Map();
  sim.members.forEach((m, k) => {
    if (m.debris) return;
    const a = sim.nodes[m.a], b = sim.nodes[m.b];
    map.set(memberKey(a.gi, a.gj, b.gi, b.gj), {
      peak: Math.min(1, m.peak),
      mode: m.peakBent ? 'bending' : m.peakF >= 0 ? 'tension' : 'compression',
      first: !!sim.first && sim.first.k === k,
    });
  });
  return { map, first: sim.first };
}
