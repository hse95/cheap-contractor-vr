// Draws the bridge with a handful of instanced meshes. The same view is used for the flat
// drawing (extrude = 0) and for the 3D bridge (extrude = 1: two trusses + deck between them).
import * as THREE from '../vendor/three.module.min.js';
import { enrich } from './rich.js';
import { DECK_W, PAL } from './config.js';

const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _p = new THREE.Vector3(), _s = new THREE.Vector3();
const _z = new THREE.Vector3(0, 0, 1), _x = new THREE.Vector3(1, 0, 0), _d = new THREE.Vector3(), _c = new THREE.Color();
const STRUT_CAP = 1500;

function inst(geo, mat, cap, scene, shadows) {
  const m = new THREE.InstancedMesh(geo, mat, cap);
  m.frustumCulled = false;
  m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  m.count = 0;
  m.castShadow = shadows; m.receiveShadow = shadows;
  m.setColorAt(0, _c.set(0xffffff));
  m.instanceColor.setUsage(THREE.DynamicDrawUsage);
  scene.add(m);
  return m;
}

export class BridgeView {
  constructor(scene, shadows = false) {
    const lam = () => enrich(new THREE.MeshLambertMaterial({ flatShading: true }), 'metal');
    const box = new THREE.BoxGeometry(1, 1, 1);
    const cyl = new THREE.CylinderGeometry(1, 1, 1, 10);
    cyl.rotateX(Math.PI / 2);
    this.beams = inst(box, lam(), 900, scene, shadows);
    this.slabs = inst(box, lam(), 260, scene, shadows);
    this.joints = inst(cyl, lam(), 700, scene, shadows);
    this.struts = inst(box, lam(), STRUT_CAP, scene, shadows);
    this.e = 0;
    this.deckColor = new THREE.Color(PAL.deck);
    this.stripe = new THREE.Color(PAL.sand);
    this.strutColor = new THREE.Color(0xc9c6b8);
    this.braceColor = new THREE.Color(0xb3b7c6);
    this.freshColor = new THREE.Color(0xffd166);      // bracing lights up while it is being added
  }

  setVisible(v) { this.beams.visible = this.slabs.visible = this.joints.visible = this.struts.visible = v; }

  begin(extrude) {
    this.e = extrude;
    this.nb = this.ns = this.nj = this.nt = 0;
    this.zF = DECK_W / 2;
    this.zB = DECK_W / 2 - extrude * DECK_W;
  }

  _beam(ax, ay, len, ang, h, t, z, color) {
    if (this.nb >= 900) return;
    _q.setFromAxisAngle(_z, ang);
    const c = Math.cos(ang), s = Math.sin(ang);
    // a tiny, fixed depth offset per beam so crossing members never z-fight
    const dz = ((this.nb * 5) % 9 - 4) * 0.005;
    _m.compose(_p.set(ax + c * len / 2, ay + s * len / 2, z + dz), _q, _s.set(len, h, t + ((this.nb * 3) % 5) * 0.004));
    this.beams.setMatrixAt(this.nb, _m);
    this.beams.setColorAt(this.nb, color);
    this.nb++;
  }

  // One member from (ax, ay) to (bx, by). `grow` in [0, 1+] scales it from the a-end (snap-in animation).
  // `open` in [0, 1]: the road slab splits along its centre line and both halves swing down.
  member(ax, ay, bx, by, road, color, grow = 1, thick = 1, open = 0) {
    if (road && bx < ax) { const tx = ax, ty = ay; ax = bx; ay = by; bx = tx; by = ty; }   // keep "up" consistent
    const dx = bx - ax, dy = by - ay;
    const L = Math.hypot(dx, dy), ang = Math.atan2(dy, dx);
    const len = Math.max(0.001, L * grow);
    const two = this.e > 0.02;
    if (road) {
      // edge girders (carry the stress colour) just under the road surface
      const ox = Math.sin(ang) * 0.2, oy = -Math.cos(ang) * 0.2;
      this._beam(ax + ox, ay + oy, len, ang, 0.34 * thick, 0.2, this.zF, color);
      if (two) this._beam(ax + ox, ay + oy, len, ang, 0.34 * thick, 0.2, this.zB, color);
      // slab
      if (open > 0.01) {
        const hw = (this.zF - this.zB + 0.36) / 2, a = open * 1.5, c = Math.cos(ang), s = Math.sin(ang), ca = Math.cos(a), sa = Math.sin(a);
        for (const d of [-1, 1]) {
          if (this.ns >= 260) break;
          // hinged at the edge girder (d = +1 front, -1 back)
          const z = (this.zF + this.zB) / 2 + d * (hw - hw / 2 * ca), dn = 0.05 + hw / 2 * sa;
          _q.setFromAxisAngle(_z, ang).multiply(_q2.setFromAxisAngle(_x, -d * a));
          _m.compose(_p.set(ax + c * len / 2 + s * dn, ay + s * len / 2 - c * dn, z), _q, _s.set(len + 0.02, 0.1, hw));
          this.slabs.setMatrixAt(this.ns, _m); this.slabs.setColorAt(this.ns, this.deckColor); this.ns++;
        }
      } else if (this.ns < 260) {
        const w = Math.max(0.5, this.zF - this.zB + 0.36);
        const zc = two ? (this.zF + this.zB) / 2 : this.zF - 0.05;
        const c = Math.cos(ang), s = Math.sin(ang);
        _q.setFromAxisAngle(_z, ang);
        _m.compose(_p.set(ax + c * len / 2 + Math.sin(ang) * 0.05, ay + s * len / 2 - Math.cos(ang) * 0.05, zc), _q, _s.set(len + 0.02, 0.1, w));
        this.slabs.setMatrixAt(this.ns, _m);
        this.slabs.setColorAt(this.ns, this.deckColor);
        this.ns++;
        // centre line dash
        if (this.e > 0.6 && this.ns < 260) {
          _m.compose(_p.set(ax + c * len / 2 + Math.sin(ang) * 0.002, ay + s * len / 2 - Math.cos(ang) * 0.002, zc), _q, _s.set(len * 0.5, 0.012, 0.13 * (this.e - 0.6) / 0.4));
          this.slabs.setMatrixAt(this.ns, _m);
          this.slabs.setColorAt(this.ns, this.stripe);
          this.ns++;
        }
      }
    } else {
      this._beam(ax, ay, len, ang, 0.2 * thick, 0.2, this.zF, color);
      if (two) this._beam(ax, ay, len, ang, 0.2 * thick, 0.2, this.zB, color);
    }
  }

  // Gusset at a joint. strut = true adds a cross beam between the two trusses.
  joint(x, y, color, scale = 1, strut = false, strutDy = 0, strutGrow = 1, strutFresh = 0) {
    const two = this.e > 0.02;
    if (this.nj < 698) {
      const r = (0.2 - 0.03 * this.e) * scale;
      _q.identity();
      this.joints.setMatrixAt(this.nj, _m.compose(_p.set(x, y, this.zF), _q, _s.set(r, r, 0.3)));
      this.joints.setColorAt(this.nj, color); this.nj++;
      if (two) {
        this.joints.setMatrixAt(this.nj, _m.compose(_p.set(x, y, this.zB), _q, _s.set(r, r, 0.3)));
        this.joints.setColorAt(this.nj, color); this.nj++;
      }
    }
    if (strut && strutGrow > 0 && this.e > 0.3 && this.nt < STRUT_CAP) {
      const w = (this.zF - this.zB) * strutGrow;
      _q.identity();
      const f = 1 + 0.9 * strutFresh;
      this.struts.setMatrixAt(this.nt, _m.compose(_p.set(x, y + strutDy, (this.zF + this.zB) / 2), _q, _s.set(0.16 * f, 0.2 * f, w)));
      this.struts.setColorAt(this.nt, strutFresh > 0 ? _c.copy(this.strutColor).lerp(this.freshColor, strutFresh) : this.strutColor); this.nt++;
    }
  }

  // A straight bracing member between two points in 3D (square section s).
  brace(ax, ay, az, bx, by, bz, s, color) {
    if (this.nt >= STRUT_CAP) return;
    _d.set(bx - ax, by - ay, bz - az);
    const len = _d.length();
    if (len < 0.02) return;
    _q.setFromUnitVectors(_x, _d.multiplyScalar(1 / len));
    this.struts.setMatrixAt(this.nt, _m.compose(_p.set((ax + bx) / 2, (ay + by) / 2, (az + bz) / 2), _q, _s.set(len, s, s)));
    this.struts.setColorAt(this.nt, color); this.nt++;
  }

  end() {
    const up = (m, n) => {
      m.count = n;
      m.instanceMatrix.needsUpdate = true;
      if (m.instanceColor) m.instanceColor.needsUpdate = true;
    };
    up(this.beams, this.nb); up(this.slabs, this.ns); up(this.joints, this.nj); up(this.struts, this.nt);
  }
}

// ---------------------------------------------------------------------------------------
// Bracing between the two trusses. The drawing is one flat truss; the 3D bridge is two of
// them, and something has to tie them together:
//   floor beams            cross beams under the deck, at every deck joint
//   bottom lateral bracing X bracing under the deck, between the floor beams
//   top struts             cross beams between the top chords, at every joint above the road
//   top lateral bracing    X bracing between the top struts
//   portal / sway bracing  knee braces under the top struts, down to the posts
//   cross frames           X bracing between the trusses below the deck (deck trusses)
// Bracing is only drawn (the truss physics stays 2D). One grid cell is taller than the truck,
// so every joint above the road can be braced overhead.
// ---------------------------------------------------------------------------------------
export const BRACE_T = [0, 0.15, 1.2, 2.2, 3.0];   // start of stage 1 (under the deck), 2 (overhead), 3 (knee braces); end
const KNEE = 0.6;

// nodes: [{ gi, gj, x, y }], members: [{ a, b, road }]. Returns what to draw; positions are read later.
export function braceModel(nodes, members) {
  const n = nodes.length, road = new Array(n).fill(false), used = new Array(n).fill(false);
  for (const m of members) { used[m.a] = used[m.b] = true; if (m.road) road[m.a] = road[m.b] = true; }
  // road height (in cells) at column gi: the highest road member over it; the approach road is at j = 0
  const roadJ = gi => {
    let best = null;
    for (const m of members) {
      if (!m.road) continue;
      const a = nodes[m.a], b = nodes[m.b], lo = Math.min(a.gi, b.gi), hi = Math.max(a.gi, b.gi);
      if (gi < lo || gi > hi) continue;
      const j = hi === lo ? Math.max(a.gj, b.gj) : a.gj + (b.gj - a.gj) * (gi - a.gi) / (b.gi - a.gi);
      best = best === null ? j : Math.max(best, j);
    }
    return best === null ? 0 : best;
  };
  const clear = nodes.map(p => p.gj - roadJ(p.gi));      // height above the road, in cells
  // zone: 0 none, 1 deck joint, 2 a full cell or more above the road, 3 at or below the road,
  // 4 above the road but too low to brace across it (the truck needs that space; happens when the road slopes)
  const zone = nodes.map((p, i) => (!used[i] ? 0 : road[i] ? 1 : clear[i] >= 0.999 ? 2 : clear[i] > 0.001 ? 4 : 3));
  const xs = [], knees = [];
  members.forEach((m, k) => {
    const za = zone[m.a], zb = zone[m.b];
    if (!za || !zb || za === 4 || zb === 4) return;
    const vertical = nodes[m.a].gi === nodes[m.b].gi;
    if (za === zb) xs.push({ m: k, a: m.a, b: m.b, stage: za === 2 ? 2 : 1, dya: za === 1 ? -0.3 : 0, dyb: za === 1 ? -0.3 : 0 });
    else if (vertical && za !== 2 && zb !== 2) xs.push({ m: k, a: m.a, b: m.b, stage: 1, dya: za === 1 ? -0.3 : 0, dyb: zb === 1 ? -0.3 : 0 });   // cross frame under the deck
  });
  for (let i = 0; i < n; i++) {
    if (zone[i] !== 2) continue;
    // knee brace down to the steepest member that hangs below this joint (the post)
    let best = -1, bs = 0.5;
    members.forEach((m, k) => {
      if (m.a !== i && m.b !== i) return;
      const o = nodes[m.a === i ? m.b : m.a], p = nodes[i];
      const dy = p.gj - o.gj, dx = Math.abs(p.gi - o.gi);
      if (dy <= 0) return;
      const sl = dy / Math.hypot(dx, dy);
      if (sl > bs) { bs = sl; best = k; }
    });
    // (a short knee on a one-cell truss, so it stays clear of the truck's top corners)
    if (best >= 0) knees.push({ m: best, i, o: members[best].a === i ? members[best].b : members[best].a, k: clear[i] >= 1.5 ? KNEE : 0.4 });
  }
  return { zone, xs, knees, overhead: zone.includes(2), below: zone.includes(3) };
}

// T = seconds since the bridge became 3D (large = everything in place). Elements grow in from
// the left bank to the right, stage by stage.
const braceK = (stage, T, x, gap) => (T - BRACE_T[stage] - 0.55 * Math.min(1, Math.max(0, x / gap))) / 0.3;
export function braceGrow(stage, T, x, gap) {
  const k = braceK(stage, T, x, gap);
  return k <= 0 ? 0 : k >= 1 ? 1 : 1 - (1 - k) * (1 - k);
}
// 1 while an element is going in, fading to 0 over the next second
export function braceFresh(stage, T, x, gap) {
  const k = braceK(stage, T, x, gap);
  return k <= 0 || k > 4.4 ? 0 : k < 1 ? 1 : 1 - (k - 1) / 3.4;
}

export function drawBraces(view, model, nodes, members, T, gap) {
  const hw = DECK_W / 2, col = view.braceColor;
  for (const X of model.xs) {
    if (members[X.m].broken || members[X.m].open || members[X.m].openK > 0) continue;      // (the bracing goes with the road)
    const a = nodes[X.a], b = nodes[X.b];
    const g = braceGrow(X.stage, T, (a.x + b.x) / 2, gap);
    if (g <= 0) continue;
    const f = braceFresh(X.stage, T, (a.x + b.x) / 2, gap), c = f > 0 ? _c.copy(col).lerp(view.freshColor, f) : col, s = 0.09 * (1 + 0.9 * f);
    const ay = a.y + X.dya, ex = a.x + (b.x - a.x) * g, ey = ay + (b.y + X.dyb - ay) * g;
    view.brace(a.x, ay, hw, ex, ey, hw - DECK_W * g, s, c);
    view.brace(a.x, ay, -hw, ex, ey, -hw + DECK_W * g, s, c);
  }
  for (const Kn of model.knees) {
    if (members[Kn.m].broken) continue;
    const p = nodes[Kn.i], o = nodes[Kn.o];
    const g = braceGrow(3, T, p.x, gap);
    if (g <= 0 || p.y - o.y < 0.8) continue;
    const KN = Kn.k, t = KN / (p.y - o.y);
    const qx = p.x + (o.x - p.x) * t, qy = p.y - KN;
    const f = braceFresh(3, T, p.x, gap), c = f > 0 ? _c.copy(view.strutColor).lerp(view.freshColor, f) : view.strutColor;
    for (const s of [-1, 1]) view.brace(qx, qy, s * hw, qx + (p.x - qx) * g, qy + (p.y - 0.03 - qy) * g, s * (hw - KN * g), 0.1 * (1 + 0.9 * f), c);
  }
}
