// Slow-motion replay. While the truck drives, the recorder keeps the positions of the joints,
// the member stresses and the truck about 40 times a second. The player then writes them back
// into a stand-in for the simulation that the normal drawing code can use.
const STEP = 1 / 40;
const MAX = 40 * 75;                 // at most 75 s; older frames are dropped

// 0 = whole road, 1 = both halves hang from the girders
export const openness = (sim, m) => (m.open ? Math.min(1, (sim.time - m.open) / 0.4) : 0);

export class Recorder {
  constructor() { this.reset(null); }
  reset(sim) {
    this.sim = sim; this.frames = []; this.events = []; this.next = 0;
  }
  // Call once per game frame while the run is live. pose = { z, psi, steer }
  push(sim, pose) {
    if (sim !== this.sim) this.reset(sim);
    if (sim.time < this.next) return;
    this.next = sim.time + STEP;
    const n = sim.nodes.length, m = sim.members.length;
    const P = new Float32Array(n * 2), S = new Uint8Array(m);
    let O = null;                          // how far each road section has split open (only once that has started)
    if (sim.truck.dropped) { O = new Uint8Array(m); for (let i = 0; i < m; i++) O[i] = Math.round(openness(sim, sim.members[i]) * 255); }
    for (let i = 0; i < n; i++) { P[i * 2] = sim.nodes[i].x; P[i * 2 + 1] = sim.nodes[i].y; }
    for (let i = 0; i < m; i++) { const q = sim.members[i]; S[i] = q.broken ? 255 : Math.min(200, Math.round(q.shown * 200)); }
    const w = sim.truck.wheels;
    this.frames.push({ t: sim.time, P, S, O, w: [w[0].x, w[0].y, w[1].x, w[1].y], z: pose.z, psi: pose.psi, steer: pose.steer, v: sim.truck.speed, odo: sim.truck.odo });
    if (this.frames.length > MAX) this.frames.shift();
  }
  event(sim, ev, z) { if (sim === this.sim && this.events.length < 400) this.events.push({ t: sim.time, ev: { ...ev }, z }); }
  get ready() { return this.frames.length > 20; }
}

export class Player {
  // from / to: simulation times to play between
  constructor(rec, from, to) {
    this.rec = rec;
    const F = rec.frames;
    this.t0 = Math.max(from, F[0].t); this.t1 = Math.min(to, F[F.length - 1].t);
    this.t = this.t0; this.i = 0; this.done = false;
    this.ei = rec.events.findIndex(e => e.t >= this.t0);
    if (this.ei < 0) this.ei = rec.events.length;
    // the stand-in simulation (same fields the drawing code reads)
    const src = rec.sim;
    this.sim = {
      nodes: src.nodes.map(n => ({ x: n.x, y: n.y, fixed: n.fixed, gi: n.gi, gj: n.gj })),
      members: src.members.map(m => ({ a: m.a, b: m.b, type: m.type, debris: m.debris, road: m.road, broken: true, shown: 0, openK: 0 })),
      nOrig: src.nOrig, w: [0, 0, 0, 0], z: 0, psi: 0, steer: 0, speed: 0, odo: 0,
    };
    this.apply();
  }
  // Advance by dt seconds of simulation time; calls onEvent(ev, z) for everything that happened.
  advance(dt, onEvent) {
    this.t = Math.min(this.t1, this.t + dt);
    const E = this.rec.events;
    while (this.ei < E.length && E[this.ei].t <= this.t) { if (onEvent) onEvent(E[this.ei].ev, E[this.ei].z); this.ei++; }
    this.apply();
    if (this.t >= this.t1) this.done = true;
  }
  apply() {
    const F = this.rec.frames, s = this.sim;
    while (this.i < F.length - 2 && F[this.i + 1].t <= this.t) this.i++;
    const A = F[this.i], B = F[Math.min(this.i + 1, F.length - 1)];
    const k = B.t > A.t ? Math.min(1, Math.max(0, (this.t - A.t) / (B.t - A.t))) : 0;
    const mix = (a, b) => a + (b - a) * k;
    const nA = A.P.length / 2;
    for (let i = 0; i < nA; i++) { s.nodes[i].x = mix(A.P[i * 2], B.P[i * 2]); s.nodes[i].y = mix(A.P[i * 2 + 1], B.P[i * 2 + 1]); }
    // members that do not exist yet at this time (halves of a member that has not broken) stay hidden
    for (let i = 0; i < s.members.length; i++) {
      const v = i < A.S.length ? A.S[i] : 255;
      s.members[i].broken = v === 255;
      if (v !== 255) s.members[i].shown = v / 200;
      s.members[i].openK = B.O && i < B.O.length ? B.O[i] / 255 : 0;
    }
    for (let i = 0; i < 4; i++) s.w[i] = mix(A.w[i], B.w[i]);
    s.z = mix(A.z, B.z); s.psi = mix(A.psi, B.psi); s.steer = mix(A.steer, B.steer); s.speed = mix(A.v, B.v); s.odo = mix(A.odo, B.odo);
  }
}
