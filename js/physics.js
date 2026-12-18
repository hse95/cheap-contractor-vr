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
    this.plops = 0;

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
        capT: cap.t, capC: cap.c, f: 0, ratio: 0, shown: 0,
        broken: false, debris: false, mass: mm,
      });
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
      airborne: false, impact: 0,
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

    // 1. integrate
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      if (n.fixed) continue;
      let g = G;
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
          if (blocked) o.vx -= dir * 22 * h; else p.vx += dir * 22 * h;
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
      const ratio = m.f >= 0 ? m.f / m.capT : -m.f / m.capC;
      m.ratio = ratio;
      m.shown += (ratio - m.shown) * Math.min(1, h / 0.05);
      if (ratio > now) now = ratio;
      if (ratio > 1) this.breakMember(m);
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
    truck.airborne = !any;
    if (!any && !truck.inWater) {
      // Free fall: damp the tumbling and keep the nose within about 60 degrees of level, so the
      // truck dives in nose-first (or tail-first) and is not upside down when it hits the water.
      const nx = -ay, ny = ax;                              // perpendicular to the chassis
      const L = truck.wb, LIM = 1.05;
      const om = ((f.vx - r.vx) * nx + (f.vy - r.vy) * ny) / L;
      const phi = Math.atan2(ay, ax);
      let alpha = -om * 4;
      if (Math.abs(phi) > LIM) alpha += 30 * (Math.sign(phi) * LIM - phi);
      const du = alpha * L * h, ws = r.w + f.w;
      f.vx += nx * du * f.w / ws; f.vy += ny * du * f.w / ws;
      r.vx -= nx * du * r.w / ws; r.vy -= ny * du * r.w / ws;
    }
    truck.speed = vsum / 2;
    truck.odo += truck.speed * h;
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
  }

  breakMember(m) {
    m.broken = true;
    this.brokenCount++;
    const nodes = this.nodes;
    const a = nodes[m.a], b = nodes[m.b];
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
