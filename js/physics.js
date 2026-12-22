// 2D truss simulation (small-step XPBD) with the truck as a moving load.
// Pure JavaScript, no rendering code, so it also runs in Node for tests.
//
// - Joints are particles; anchors are fixed.
// - Members are compliant distance constraints. The constraint multiplier gives the
//   axial force, which drives the stress colours and the break test.
// - Compression capacity drops for long members (Euler-style), so long struts buckle first.
// - The truck is two wheel particles joined by a rigid chassis constraint. Wheels collide
//   with road members (two-sided capsule test) and push the joints down by lever rule.

import { GRID, MAT, G, WATER_Y, BED_Y, capacity } from './config.js';

export const H = 1 / 1440;           // fixed substep (s)
const MAX_SUB = 80;                  // max substeps per advance() call
const F_TAU = 0.012;                 // force smoothing time (s)
export const TUNE = { axial: 12, global: 0.35, sky: 4 };   // damping rates (1/s)
// A deck is not a rope: where two road members run on in a line, the joint between them may
// only bend this far from its as-built shape before the deck snaps there. Trussed decks stay
// under about 3 degrees; a deck that carries the truck by hanging like a chain bends 7-30.
export const KINK_MAX = 6 * Math.PI / 180;
const SETTLE_T = 1.6;                // heavy damping while the bridge takes its own weight
const V_MAX = 11;                    // truck top speed (m/s)
const BRAKE = 7;                     // m/s^2
export const WHEEL_R = 0.55;
export const START_X = -6.5;         // front axle start position

function node(x, y, fixed) {
  return { x, y, px: x, py: y, vx: 0, vy: 0, m: 0, w: 0, fixed, wet: false, gi: 0, gj: 0 };
}

export class TrussSim {
  constructor(level, design) {
    this.level = level;
    this.gap = level.gap;
    this.nodes = [];
    this.members = [];
    this.events = [];
    this.time = 0;
    this.acc = 0;
    this.maxRatio = 0;       // highest stress ratio seen so far
    this.maxRatioNow = 0;    // highest stress ratio right now
    this.brokenCount = 0;
    this.first = null;       // the first member to break: { k, mode, L, f, ... } (see breakMember)
    this.plops = 0;
    this.pier = level.pier ? { x: level.pier[0] * GRID, top: level.pier[1] * GRID, hw: 1.45 } : null;

    const index = new Map();
    const get = (i, j, fixed) => {
      const k = i + ',' + j;
      let id = index.get(k);
      if (id === undefined) {
        id = this.nodes.length;
        const n = node(i * GRID, j * GRID, !!fixed);
        n.gi = i; n.gj = j;
        this.nodes.push(n);
        index.set(k, id);
      } else if (fixed) this.nodes[id].fixed = true;
      return id;
    };
    for (const [i, j] of level.anchors) get(i, j, true);
    for (const [i1, j1, i2, j2, type] of design.members || []) {
      const a = get(i1, j1, false), b = get(i2, j2, false);
      if (a === b) continue;
      const na = this.nodes[a], nb = this.nodes[b];
      const L0 = Math.hypot(nb.x - na.x, nb.y - na.y);
      const mat = MAT[type];
      const cap = capacity(type, L0);
      const mm = mat.mass * L0;
      na.m += mm / 2; nb.m += mm / 2;
      this.members.push({
        a, b, L0, type, road: type === 'road', comp: L0 / mat.EA,
        capT: cap.t, capC: cap.c, f: 0, ratio: 0, shown: 0, kr: 0, kj: -1, bent: false,
        // worst moment of the run while the bridge was still whole: ratio, force (+ tension, - compression), bending
        peak: 0, peakF: 0, peakBent: false,
        broken: false, debris: false, mass: mm, open: 0,        // open: time the road split open (see the end of substep)
      });
    }
    // Road lines: pairs of road members that meet at a joint and continue each other
    // (more than about 135 degrees apart). rest = their as-built angle.
    this.kinks = [];
    for (let p = 0; p < this.members.length; p++) for (let q = p + 1; q < this.members.length; q++) {
      const A = this.members[p], B = this.members[q];
      if (!A.road || !B.road) continue;
      const j = (A.a === B.a || A.a === B.b) ? A.a : (A.b === B.a || A.b === B.b) ? A.b : -1;
      if (j < 0) continue;
      const K = { A, B, j, oa: A.a === j ? A.b : A.a, ob: B.a === j ? B.b : B.a, rest: 0, k: 0 };
      K.rest = this.kinkAngle(K);
      if (Math.abs(K.rest) > 2.35) this.kinks.push(K);
    }
    for (const n of this.nodes) {
      n.m += 25;                       // gusset plate
      n.w = n.fixed ? 0 : 1 / n.m;
    }

    // Truck: wheel 0 = rear axle, wheel 1 = front axle.
    const t = level.truck;
    const mk = (x, m) => ({ x, y: WHEEL_R, px: x, py: WHEEL_R, vx: 0, vy: 0, w: 1 / m, contact: false, nx: 0, ny: 1, wet: false });
    this.truck = {
      wb: t.wb, mass: t.mass, accel: t.accel,
      wheels: [mk(START_X - t.wb, t.mass * 0.55), mk(START_X, t.mass * 0.45)],
      speed: 0, odo: 0, inWater: false, splashed: false, finished: false,
      dropped: false, airborne: false, impact: 0, airT: 0, lowT: 0, bogT: 0, wrecked: false,
    };
  }

  // Advance by dt seconds of game time. ctl = { drive: -1..1, brake: 0..1, scrape: bool }
  advance(dt, ctl) {
    this.acc += dt;
    let n = 0;
    while (this.acc >= H && n < MAX_SUB) {
      this.substep(H, ctl);
      this.acc -= H;
      n++;
    }
    if (n === MAX_SUB) this.acc = 0;
  }

  substep(h, ctl) {
    const nodes = this.nodes, members = this.members, truck = this.truck;
    const wheels = truck.wheels;
    const gap = this.gap;
    this.time += h;
    const settling = this.time < SETTLE_T;
    // The bridge's own weight is applied gradually over the first second, so a design is not
    // overloaded by the jolt of appearing in mid-air.
    const gk = this.time < 1 ? this.time * this.time * (3 - 2 * this.time) : 1;

    // 1. integrate
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      if (n.fixed) continue;
      let g = G * gk;
      if (n.y < WATER_Y) {
        if (!n.wet) { n.wet = true; if (this.plops < 24) { this.plops++; this.events.push({ type: 'plop', x: n.x, v: Math.abs(n.vy) }); } }
        g *= 0.2; n.vx *= 1 - 4 * h; n.vy *= 1 - 4 * h;
      }
      n.vy -= g * h;
      n.px = n.x; n.py = n.y;
      n.x += n.vx * h; n.y += n.vy * h;
    }
    for (let i = 0; i < 2; i++) {
      const p = wheels[i];
      let g = G;
      if (p.y < WATER_Y + 0.2) {
        if (!p.wet) {
          p.wet = true;
          if (!truck.inWater) {
            truck.inWater = true;
            this.events.push({ type: 'splash', x: p.x, v: Math.hypot(p.vx, p.vy) });
          } else this.events.push({ type: 'splash2', x: p.x, v: Math.hypot(p.vx, p.vy) });
        }
        g *= 0.35; p.vx *= 1 - 5 * h; p.vy *= 1 - 5 * h;
      } else if (truck.inWater) {
        // One axle is on the river bed and the other is still in the air: tip the truck over so it
        // ends up on its wheels in the water (front ahead of rear), not standing on end or on its roof.
        const o = wheels[1 - i];
        if (o.wet && p.y > o.y + 0.5) {
          const dir = i === 1 ? 1 : -1;
          const blocked = dir > 0 ? p.x > gap - 0.75 : p.x < 0.75;      // leaning on a cliff
          p.vx *= 1 - 5 * h;                                             // the water has stopped the truck
          if (blocked) o.vx -= dir * 30 * h; else p.vx += dir * 30 * h;
        }
      }
      p.vy -= g * h;
      p.px = p.x; p.py = p.y;
      p.x += p.vx * h; p.y += p.vy * h;
      p.contact = false;
    }

    // 2. member constraints (XPBD, one iteration per small step)
    const ih2 = 1 / (h * h);
    for (let i = 0; i < members.length; i++) {
      const m = members[i];
      if (m.broken) continue;
      const a = nodes[m.a], b = nodes[m.b];
      let dx = b.x - a.x, dy = b.y - a.y;
      const len = Math.hypot(dx, dy) || 1e-9;
      const C = len - m.L0;
      const ws = a.w + b.w;
      dx /= len; dy /= len;
      let fi;
      if (ws === 0) fi = C / m.comp;
      else {
        const dl = -C / (ws + m.comp * ih2);
        a.x -= a.w * dl * dx; a.y -= a.w * dl * dy;
        b.x += b.w * dl * dx; b.y += b.w * dl * dy;
        fi = -dl * ih2;
      }
      m.fi = fi;
    }

    // 3. chassis (rigid)
    {
      const r = wheels[0], f = wheels[1];
      let dx = f.x - r.x, dy = f.y - r.y;
      const len = Math.hypot(dx, dy) || 1e-9;
      const dl = -(len - truck.wb) / (r.w + f.w);
      dx /= len; dy /= len;
      r.x -= r.w * dl * dx; r.y -= r.w * dl * dy;
      f.x += f.w * dl * dx; f.y += f.w * dl * dy;
    }

    // 4. contacts
    for (let k = 0; k < 2; k++) {
      const p = wheels[k];
      for (let i = 0; i < members.length; i++) {
        const m = members[i];
        if (!m.road || m.broken) continue;
        const a = nodes[m.a], b = nodes[m.b];
        const abx = b.x - a.x, aby = b.y - a.y;
        const l2 = abx * abx + aby * aby;
        if (l2 < 1e-8) continue;
        let t = ((p.x - a.x) * abx + (p.y - a.y) * aby) / l2;
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        let nx = p.x - (a.x + abx * t), ny = p.y - (a.y + aby * t);
        const d2 = nx * nx + ny * ny;
        if (d2 >= WHEEL_R * WHEEL_R) continue;
        let d = Math.sqrt(d2);
        if (d < 1e-6) { nx = 0; ny = 1; d = 0; } else { nx /= d; ny /= d; }
        const pen = WHEEL_R - d;
        const wa = a.w * (1 - t), wb = b.w * t;
        const ws = p.w + wa * (1 - t) + wb * t;
        const dl = pen / ws;
        p.x += p.w * dl * nx; p.y += p.w * dl * ny;
        a.x -= wa * dl * nx; a.y -= wa * dl * ny;
        b.x -= wb * dl * nx; b.y -= wb * dl * ny;
        p.contact = true; p.nx = nx; p.ny = ny;
      }
      this.solidContact(p, WHEEL_R, true);
      if (p.x < -32) p.x = -32; else if (p.x > gap + 45) p.x = gap + 45;     // ends of the road
    }
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      if (!n.fixed && n.y < 0.2) this.solidContact(n, 0.16, false);   // debris rests just proud of the cliff face
    }

    // 5. velocities + damping
    const gd = 1 - (settling ? 7 : TUNE.global) * h;
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      if (n.fixed) continue;
      n.vx = (n.x - n.px) / h * gd; n.vy = (n.y - n.py) / h * gd;
    }
    const ad = Math.min(1, TUNE.axial * h);
    const fk = Math.min(1, h / F_TAU);
    for (let i = 0; i < this.kinks.length; i++) {
      const K = this.kinks[i];
      if (K.A.broken || K.B.broken) { K.k = 0; continue; }
      let d = Math.abs(this.kinkAngle(K) - K.rest);
      if (d > Math.PI) d = 2 * Math.PI - d;
      K.k += (d / KINK_MAX - K.k) * fk;
      if (K.k > K.A.kr) { K.A.kr = K.k; K.A.kj = K.j; }
      if (K.k > K.B.kr) { K.B.kr = K.k; K.B.kj = K.j; }
    }
    let now = 0;
    for (let i = 0; i < members.length; i++) {
      const m = members[i];
      if (m.broken) continue;
      const a = nodes[m.a], b = nodes[m.b];
      const ws = a.w + b.w;
      if (ws > 0) {
        let dx = b.x - a.x, dy = b.y - a.y;
        const len = Math.hypot(dx, dy) || 1e-9;
        dx /= len; dy /= len;
        const rel = (b.vx - a.vx) * dx + (b.vy - a.vy) * dy;
        const j = ad * rel / ws;
        a.vx += a.w * j * dx; a.vy += a.w * j * dy;
        b.vx -= b.w * j * dx; b.vy -= b.w * j * dy;
      }
      if (m.debris) continue;
      m.f += (m.fi - m.f) * fk;
      let ratio = m.f >= 0 ? m.f / m.capT : -m.f / m.capC;
      m.bent = m.kr > ratio;                     // bent too far at a deck joint
      if (m.bent) ratio = m.kr;
      m.kr = 0;
      if (this.brokenCount === 0 && ratio > m.peak) { m.peak = ratio; m.peakF = m.f; m.peakBent = m.bent; }
      m.ratio = ratio;
      m.shown += (ratio - m.shown) * Math.min(1, h / 0.05);
      if (ratio > now) now = ratio;
      if (ratio > 1) this.breakMember(m, i);
    }
    this.maxRatioNow = now;
    if (now > this.maxRatio) this.maxRatio = Math.min(now, 1);

    // 6. wheels: velocity, drive, brake
    let any = false, vsum = 0;
    const r = wheels[0], f = wheels[1];
    let ax = f.x - r.x, ay = f.y - r.y;
    const al = Math.hypot(ax, ay) || 1; ax /= al; ay /= al;
    for (let k = 0; k < 2; k++) {
      const p = wheels[k];
      const ovn = p.vx * p.nx + p.vy * p.ny;
      p.vx = (p.x - p.px) / h; p.vy = (p.y - p.py) / h;
      if (p.contact) {
        any = true;
        if (ovn < -4 && truck.impact < -ovn) truck.impact = -ovn;     // hard landing
        let tx = p.ny, ty = -p.nx;
        if (tx < 0) { tx = -tx; ty = -ty; }
        let vt = p.vx * tx + p.vy * ty;
        let vn = p.vx * p.nx + p.vy * p.ny;
        vn *= 1 - TUNE.sky * h;                 // shock absorbers: damp wheel bounce
        if (p.wet) vt *= 1 - (wheels[0].wet && wheels[1].wet ? 8 : 0.8) * h;
        else if (p.ny > 0.5) {          // tyres only grip on ground, not on a cliff face
          const d = ctl.drive || 0;
          if (d > 0) vt += d * truck.accel * Math.max(0, 1 - vt / V_MAX) * h;
          else if (d < 0) vt += d * truck.accel * 0.6 * Math.max(0, 1 + vt / 4) * h;
          let dec = (ctl.brake || 0) * BRAKE + 0.25 + (ctl.scrape ? 3 : 0) + 0.012 * vt * vt;
          dec *= h;
          if (Math.abs(vt) <= dec) vt = (d === 0) ? 0 : vt; else vt -= Math.sign(vt) * dec;
        }
        p.vx = vt * tx + vn * p.nx; p.vy = vt * ty + vn * p.ny;
      }
      vsum += p.vx * ax + p.vy * ay;
    }
    // The bridge has failed and the truck is on its way down (steep, or well below road level): the
    // road around it splits open along the middle, so the truck drops through nose first instead of
    // riding the broken deck, and the driver sees the water and not a slab of road.
    if (!truck.dropped && this.brokenCount > 0 && !truck.finished && !truck.inWater) {
      const lo = Math.min(r.y, f.y);
      if ((lo < -1.2 && Math.abs(ay) > 0.48) || lo < -3) { truck.dropped = true; this.events.push({ type: 'open', x: (r.x + f.x) / 2, y: (r.y + f.y) / 2 }); }
    }
    if (truck.dropped) {
      const tx = (r.x + f.x) / 2, ty = (r.y + f.y) / 2;
      for (let i = 0; i < members.length; i++) {
        const m = members[i];
        if (m.type !== 'road' || m.open || m.broken) continue;
        const a = nodes[m.a], b = nodes[m.b];
        if (Math.hypot((a.x + b.x) / 2 - tx, (a.y + b.y) / 2 - ty) < 9) { m.open = this.time; m.road = false; }
      }
    }
    truck.airborne = !any;
    if (!any && !truck.inWater) {
      // Free fall: after a moment in the air the truck noses down (about 65 degrees) and holds
      // that attitude, so the driver looks at the water coming up and the cab hits it first.
      truck.airT += h;
      if (truck.airT > 0.12) {
        const nx = -ay, ny = ax;                            // perpendicular to the chassis
        const L = truck.wb;
        const om = ((f.vx - r.vx) * nx + (f.vy - r.vy) * ny) / L;
        const phi = Math.atan2(ay, ax);
        const alpha = 16 * (-1.13 - phi) - 6 * om;
        const du = alpha * L * h, ws = r.w + f.w;
        f.vx += nx * du * f.w / ws; f.vy += ny * du * f.w / ws;
        r.vx -= nx * du * r.w / ws; r.vy -= ny * du * r.w / ws;
      }
    } else truck.airT = 0;
    truck.speed = vsum / 2;
    truck.odo += truck.speed * h;
    // Wrecked without reaching the water: lying on the rock pier or on debris, or hanging
    // from what is left of the deck. Counts as a failed run after a few seconds.
    if (!truck.finished && !truck.inWater) {
      const hi = Math.max(r.y, f.y), lo = Math.min(r.y, f.y);
      const down = hi < -2.5, stuck = lo < -2.0 && Math.abs(truck.speed) < 0.4;
      // sitting in a sagging deck with the throttle down and going nowhere
      const bogged = (ctl.drive || 0) > 0.5 && !((ctl.brake || 0) > 0.1) && Math.abs(truck.speed) < 0.2 && f.x > 0.5 && r.x < gap - 0.5;
      if (bogged) { truck.bogT += h; if (truck.bogT > 6 && !down && !stuck) truck.lowT = 99; } else truck.bogT = 0;
      if (down || stuck || truck.lowT > 90) {
        truck.lowT += h;
        if (truck.lowT > (down ? 2.4 : 3.5)) {
          truck.inWater = true; truck.wrecked = true;
          this.events.push({ type: 'wreck', x: (r.x + f.x) / 2, y: (r.y + f.y) / 2 });
        }
      } else truck.lowT = 0;
    }
    if (!truck.finished && !truck.inWater && r.x > gap + 2.5 && r.contact && r.y < WHEEL_R + 0.3) {
      truck.finished = true;
      this.events.push({ type: 'finish' });
    }
  }

  // Collision of a point/circle with the two bank solids and the river bed.
  solidContact(p, rad, isWheel) {
    const gap = this.gap;
    // river bed
    if (p.y < BED_Y + rad) {
      p.y = BED_Y + rad;
      if (!isWheel || (this.truck.wheels[0].wet && this.truck.wheels[1].wet)) p.x = p.px + (p.x - p.px) * 0.9;
      if (isWheel) { p.contact = true; p.nx = 0; p.ny = 1; }
    }
    if (p.y - rad > 0) return;
    for (let side = 0; side < 2; side++) {
      // solid: left x<=0, right x>=gap ; y<=0. Work in a mirrored frame where the solid is x<=0.
      const sx = side === 0 ? p.x : gap - p.x;
      const sy = p.y;
      if (sx - rad > 0) continue;
      let nx, ny, pen;
      if (sx <= 0 && sy <= 0) {
        if (-sy <= -sx + 0.05) { nx = 0; ny = 1; pen = rad - sy; }
        else { nx = 1; ny = 0; pen = rad - sx; }
      } else {
        const cx = Math.min(sx, 0), cy = Math.min(sy, 0);
        const dx = sx - cx, dy = sy - cy;
        const d = Math.hypot(dx, dy);
        if (d >= rad || d < 1e-9) continue;
        nx = dx / d; ny = dy / d; pen = rad - d;
      }
      const wx = side === 0 ? nx : -nx;
      p.x += wx * pen; p.y += ny * pen;
      if (isWheel) { p.contact = true; p.nx = wx; p.ny = ny; }
    }
    // mid-river rock pier (a box: flat top, vertical sides)
    const pier = this.pier;
    if (pier && p.y - rad < pier.top && Math.abs(p.x - pier.x) < pier.hw + rad) {
      const dx = p.x - pier.x, sx = dx < 0 ? -1 : 1;
      let nx = 0, ny = 0, pen = 0;
      if (Math.abs(dx) <= pier.hw) {
        const up = pier.top + rad - p.y, side = pier.hw + rad - Math.abs(dx);
        if (up <= side + 0.05) { ny = 1; pen = up; } else { nx = sx; pen = side; }
      } else if (p.y <= pier.top) { nx = sx; pen = pier.hw + rad - Math.abs(dx); }
      else {
        const ex = dx - sx * pier.hw, ey = p.y - pier.top, d = Math.hypot(ex, ey);
        if (d < rad && d > 1e-9) { nx = ex / d; ny = ey / d; pen = rad - d; }
      }
      if (pen > 0) {
        p.x += nx * pen; p.y += ny * pen;
        if (isWheel) { p.contact = true; p.nx = nx; p.ny = ny; }
      }
    }
  }

  // signed angle at joint K.j between the two road members of a road line
  kinkAngle(K) {
    const c = this.nodes[K.j], a = this.nodes[K.oa], b = this.nodes[K.ob];
    const ux = a.x - c.x, uy = a.y - c.y, vx = b.x - c.x, vy = b.y - c.y;
    return Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
  }
  breakMember(m, k) {
    m.broken = true;
    this.brokenCount++;
    const nodes = this.nodes;
    const a = nodes[m.a], b = nodes[m.b];
    if (!this.first) {
      const j = m.bent ? nodes[m.kj] : null;
      this.first = {
        k, type: m.type, L: m.L0, f: m.f, t: this.time,
        mode: m.bent ? 'bend' : m.f > 0 ? 'tension' : 'compression',
        capShare: m.capC / m.capT,                       // how much strength its length leaves it in compression
        joint: j ? [j.gi, j.gj] : null,                  // the deck joint that bent
        x: j ? j.x : (a.x + b.x) / 2, y: j ? j.y : (a.y + b.y) / 2,
        truckX: this.truck.wheels[1].x,
      };
    }
    const mk = (t) => {
      const n = node(a.x + (b.x - a.x) * t, a.y + (b.y - a.y) * t, false);
      n.vx = a.vx + (b.vx - a.vx) * t; n.vy = a.vy + (b.vy - a.vy) * t;
      n.m = Math.max(8, m.mass * 0.22); n.w = 1 / n.m;
      nodes.push(n);
      return nodes.length - 1;
    };
    const ia = mk(0.46), ib = mk(0.54);
    const half = (p, q, L) => ({
      a: p, b: q, L0: L, type: m.type, road: false, comp: m.comp * 0.5,
      capT: 1e12, capC: 1e12, f: 0, fi: 0, ratio: 0, shown: 0, broken: false, debris: true, mass: m.mass / 2,
    });
    this.members.push(half(m.a, ia, m.L0 * 0.46));
    this.members.push(half(ib, m.b, m.L0 * 0.46));
    this.events.push({
      type: 'break', x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, tension: m.f > 0, road: m.type === 'road',
      nth: this.brokenCount,
    });
  }

  // Deck height under x (highest road member), or null if there is no deck there.
  deckY(x) {
    let best = null;
    for (const m of this.members) {
      if (m.type !== 'road' || m.broken || m.debris) continue;
      const a = this.nodes[m.a], b = this.nodes[m.b];
      const x0 = Math.min(a.x, b.x), x1 = Math.max(a.x, b.x);
      if (x < x0 || x > x1 || x1 - x0 < 1e-6) continue;
      const y = a.y + (b.y - a.y) * (x - a.x) / (b.x - a.x);
      if (best === null || y > best) best = y;
    }
    return best;
  }
}

export function designCost(design) {
  let c = 0;
  for (const [i1, j1, i2, j2, type] of design.members) {
    c += Math.round(MAT[type].cost * Math.hypot(i2 - i1, j2 - j1) * GRID);
  }
  return c;
}
