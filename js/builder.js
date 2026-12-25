// Build mode: draw the truss on a full-scale vertical grid that floats over the river.
// Joints snap to the grid; members connect joints; every member costs money.
import * as THREE from '../vendor/three.module.min.js';
import { braceModel, drawBraces } from './bridge3d.js';
import { GRID, K, MAX_LEN, DECK_W, MAT, PAL, CSS, GRID_MARGIN_X, GRID_MIN_J, GRID_MAX_J, BUCKLE_L, capacity, memberCost } from './config.js';
import { TextPlane, FONT, money, easeOutBack, clamp, roundRect, stressColor } from './util.js';
import { memberKey, modeName } from './explain.js';

const key = (i, j) => i + ',' + j;
const _c = new THREE.Color();
const metres = L => (Math.abs(L - Math.round(L)) < 0.05 ? L.toFixed(0) : L.toFixed(1)) + ' m';

export class Builder {
  constructor(scene, view, audio, particles) {
    this.view = view; this.audio = audio; this.particles = particles;
    this.group = new THREE.Group();
    this.group.visible = false;
    scene.add(this.group);
    this.zP = DECK_W / 2;
    this.tool = 'road';
    this.time = 0;
    this.enabled = false;
    this.joints = new Map();
    this.members = [];
    this.history = [];
    this.cost = 0;
    this.drag = null;
    this.hint = '';
    this.hintT = 0;
    this.baseHint = '';
    this.onChange = null;
    this.results = null;        // last test: { map: member key -> { peak, mode, first }, first }
    this.showStress = true;
    this.touch = false;         // finger input: act when the finger lifts, larger targets, no hover
    this.sel = null;            // joint chosen by a tap: the next tap builds from here
    this.touchRing = 1; this.selRing = 1;      // ring sizes, set by the phone camera
    this.tapInfo = null;        // member that was tapped, shown for a moment
    this.colSteel = new THREE.Color(PAL.steel);
    this.colRoad = new THREE.Color(0x5b5f7d);
    this.colJoint = new THREE.Color(0xffffff);
    this.colAnchor = new THREE.Color(PAL.terracotta);
    this.colDel = new THREE.Color(PAL.red);

    // grid plane (shader-drawn dots and lines, antialiased with derivatives)
    this.gridMat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, side: THREE.DoubleSide,
      uniforms: { grid: { value: GRID }, dotR: { value: 0.11 * K }, gap: { value: 16 }, bounds: { value: new THREE.Vector4() }, alpha: { value: 1 }, color: { value: new THREE.Color(0xffffff) } },
      vertexShader: 'varying vec2 vP; void main(){ vec4 w = modelMatrix * vec4(position, 1.0); vP = w.xy; gl_Position = projectionMatrix * viewMatrix * w; }',
      fragmentShader: `
        varying vec2 vP; uniform float grid, gap, alpha, dotR; uniform vec4 bounds; uniform vec3 color;
        void main(){
          vec2 g = vP / grid;
          vec2 f = abs(fract(g - 0.5) - 0.5);
          vec2 fw = fwidth(g);
          float line = 1.0 - smoothstep(0.0, 1.6, min(f.x / fw.x, f.y / fw.y));
          float d = length(f * grid);
          float dotm = 1.0 - smoothstep(dotR, dotR + fwidth(d) * 1.5, d);
          float solid = (vP.y < 0.3 && (vP.x < -0.3 || vP.x > gap + 0.3)) ? 1.0 : 0.0;
          float ex = smoothstep(0.0, 1.2, min(vP.x - bounds.x, bounds.z - vP.x));
          float ey = smoothstep(0.0, 1.2, min(vP.y - bounds.y, bounds.w - vP.y));
          float a = (0.07 + (line * 0.16 + dotm * 0.7) * (1.0 - solid)) * ex * ey * alpha;
          gl_FragColor = vec4(color, a);
          #include <colorspace_fragment>
        }`,
    });
    this.gridMesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), this.gridMat);
    this.gridMesh.renderOrder = 3;
    this.group.add(this.gridMesh);

    const ring = new THREE.RingGeometry(0.36 * K, 0.5 * K, 28);
    this.anchorRings = [];
    for (let i = 0; i < 6; i++) {
      const m = new THREE.Mesh(ring, new THREE.MeshBasicMaterial({ color: PAL.terracotta, transparent: true, opacity: 0.95, depthWrite: false, fog: false, side: THREE.DoubleSide }));
      m.renderOrder = 5; m.visible = false; this.group.add(m); this.anchorRings.push(m);
    }
    this.hoverRings = [];
    for (let i = 0; i < 3; i++) {
      const m = new THREE.Mesh(new THREE.RingGeometry(0.3 * K, 0.42 * K, 28), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.95, depthWrite: false, fog: false, side: THREE.DoubleSide }));
      m.renderOrder = 6; m.visible = false; this.group.add(m); this.hoverRings.push(m);
    }
    this.ghost = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.85, depthWrite: false, fog: false }));
    this.ghost.renderOrder = 6; this.ghost.visible = false;
    this.group.add(this.ghost);

    // (one line in the lower half, or two lines when there is something to say about the member)
    this.label = new TextPlane(5.6 * K, 1.36 * K, (ctx, W, H, d) => {
      const h = H * (d.sub ? 0.98 : 0.56), y0 = H - h;
      ctx.fillStyle = d.bad ? 'rgba(229,72,77,0.95)' : 'rgba(43,45,66,0.92)';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      const f1 = `700 ${H * 0.31}px ${FONT}`, f2 = `600 ${H * 0.21}px ${FONT}`;
      ctx.font = f1; let w = ctx.measureText(d.text).width;
      if (d.sub) { ctx.font = f2; w = Math.max(w, ctx.measureText(d.sub).width); }
      w = Math.min(W - 8, w + H * 0.5);
      roundRect(ctx, (W - w) / 2, y0 + 3, w, h - 6, H * 0.17); ctx.fill();
      ctx.font = f1; ctx.fillStyle = CSS.cream; ctx.fillText(d.text, W / 2, y0 + (d.sub ? H * 0.29 : h / 2 + 2));
      if (d.sub) { ctx.font = f2; ctx.fillStyle = d.bad ? CSS.cream : CSS.sand; ctx.fillText(d.sub, W / 2, y0 + H * 0.68); }
    }, 130);
    this.label.mesh.renderOrder = 8; this.label.mesh.visible = false;
    this.group.add(this.label.mesh);

    // marker on the member that broke first in the last test
    this.firstRing = new THREE.Mesh(ring, new THREE.MeshBasicMaterial({ color: PAL.red, transparent: true, depthWrite: false, fog: false, toneMapped: false, side: THREE.DoubleSide }));
    this.firstRing.renderOrder = 7; this.firstRing.visible = false; this.group.add(this.firstRing);
    this.firstTag = new TextPlane(4.2 * K, 0.62 * K, (ctx, W, H, d) => {
      ctx.font = `800 ${H * 0.52}px ${FONT}`;
      const w = Math.min(W - 6, ctx.measureText(d).width + H * 0.8);
      ctx.fillStyle = 'rgba(229,72,77,0.95)'; roundRect(ctx, (W - w) / 2, 3, w, H - 6, H * 0.3); ctx.fill();
      ctx.fillStyle = CSS.cream; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(d, W / 2, H / 2 + 2);
    }, 130);
    this.firstTag.mesh.renderOrder = 8; this.firstTag.mesh.visible = false; this.group.add(this.firstTag.mesh);

    this.board = new TextPlane(14, 1.7, (ctx, W, H, d) => {
      ctx.textBaseline = 'middle';
      ctx.shadowColor = 'rgba(255,255,255,0.55)'; ctx.shadowBlur = H * 0.05;
      ctx.textAlign = 'left';
      ctx.fillStyle = CSS.navyDark; ctx.font = `700 ${H * 0.24}px ${FONT}`;
      ctx.fillText(d.title, W * 0.02, H * 0.3);
      ctx.textAlign = 'right';
      ctx.fillStyle = d.low ? CSS.red : CSS.navyDark; ctx.font = `800 ${H * 0.44}px ${FONT}`;
      ctx.fillText(d.big, W * 0.98, H * 0.27);
      ctx.textAlign = 'center';
      ctx.fillStyle = d.warn ? CSS.red : CSS.navy; ctx.font = `600 ${H * 0.21}px ${FONT}`;
      ctx.fillText(d.hint, W / 2, H * 0.78);
    }, 110);
    this.board.mesh.renderOrder = 7;
    this.group.add(this.board.mesh);
    // marks and labels are drawn over the scenery, so the abutments never cut them in half
    for (const m of [...this.anchorRings, ...this.hoverRings, this.firstRing, this.firstTag.mesh, this.label.mesh]) m.material.depthTest = false;
  }

  setLevel(level, design) {
    this.level = level;
    this.results = null;
    this.labelScale = 1.1 + level.gap / 80;       // the platform stands farther back on wide gaps
    this.n = level.gap / GRID;
    this.anchors = new Set(level.anchors.map(([i, j]) => key(i, j)));
    const x0 = -(GRID_MARGIN_X + 0.6) * GRID, x1 = level.gap + (GRID_MARGIN_X + 0.6) * GRID;
    const y0 = (GRID_MIN_J - 0.6) * GRID, y1 = (GRID_MAX_J + 0.6) * GRID;
    this.gridMesh.scale.set(x1 - x0, y1 - y0, 1);
    this.gridMesh.position.set((x0 + x1) / 2, (y0 + y1) / 2, this.zP - 0.12);
    this.gridMat.uniforms.gap.value = level.gap;
    this.gridMat.uniforms.bounds.value.set(x0, y0, x1, y1);
    this.anchorRings.forEach((r, k) => {
      const a = level.anchors[k];
      r.visible = !!a;
      if (a) r.position.set(a[0] * GRID, a[1] * GRID, this.zP + 0.2);
    });
    const bs = Math.min(4.6, (x1 - x0) / 16.5);
    this.board.mesh.scale.setScalar(bs);
    this.board.mesh.position.set(level.gap / 2, y1 + 0.32 * bs, this.zP);
    this.history = [];
    this.load(design || { members: [], joints: [] }, false);
  }

  // Loads a design, keeping only what the current rules allow (saved designs can come from an
  // older version, or from storage that was edited by hand): legal joints, legal members,
  // no duplicates, and never more than the budget.
  load(design, animate = true) {
    this.joints.clear(); this.members = [];
    for (const [i, j] of this.level.anchors) this.joints.set(key(i, j), { i, j, anchor: true, born: -9 });
    const born = animate ? this.time : -9;
    const int = v => Number.isInteger(v);
    const src = design && typeof design === 'object' ? design : {};
    let k = 0, cost = 0;
    for (const m of Array.isArray(src.members) ? src.members : []) {
      if (!Array.isArray(m)) continue;
      const [i1, j1, i2, j2, type] = m;
      if (!int(i1) || !int(j1) || !int(i2) || !int(j2) || !MAT[type]) continue;
      if (!this.valid(i1, j1) || !this.valid(i2, j2)) continue;
      const L = Math.hypot(i2 - i1, j2 - j1) * GRID;
      if (L < 0.01 || L > MAX_LEN + 1e-6 || this.hasMember(key(i1, j1), key(i2, j2))) continue;
      if (cost + memberCost(type, L) > this.level.budget) continue;
      this.place(i1, j1, i2, j2, type, animate ? this.time + (k++) * 0.012 : -9, born);
      cost = 0;                                  // (a member laid over existing ones adds nothing)
      for (const q of this.members) cost += memberCost(q.type, Math.hypot(q.i2 - q.i1, q.j2 - q.j1) * GRID);
    }
    for (const q of Array.isArray(src.joints) ? src.joints : []) {
      if (!Array.isArray(q) || !int(q[0]) || !int(q[1]) || !this.valid(q[0], q[1])) continue;
      this.ensureJoint(q[0], q[1], born);
    }
    this.drag = null; this.sel = null;
    this.changed();
  }

  getDesign() {
    const used = new Set();
    for (const m of this.members) { used.add(key(m.i1, m.j1)); used.add(key(m.i2, m.j2)); }
    return {
      members: this.members.map(m => [m.i1, m.j1, m.i2, m.j2, m.type]),
      joints: [...this.joints.values()].filter(q => !q.anchor && !used.has(key(q.i, q.j))).map(q => [q.i, q.j]),
    };
  }

  changed() {
    this._brace = null;
    let c = 0;
    for (const m of this.members) c += memberCost(m.type, Math.hypot(m.i2 - m.i1, m.j2 - m.j1) * GRID);
    this.cost = c;
    if (this.onChange) this.onChange();
  }
  pushHistory() {
    this.history.push(JSON.stringify(this.getDesign()));
    if (this.history.length > 120) this.history.shift();
  }
  undo() {
    if (!this.history.length) { this.audio.error(); return; }
    this.load(JSON.parse(this.history.pop()), false);
    this.audio.remove();
  }
  clear() {
    if (!this.members.length && this.joints.size === this.anchors.size) return;
    this.pushHistory();
    for (const m of this.members) this.particles.dust((m.i1 + m.i2) * GRID / 2, (m.j1 + m.j2) * GRID / 2, this.zP, 2, 0xf4f1de, 2);
    this.load({ members: [], joints: [] }, false);
    this.audio.remove();
  }
  setTool(t) { this.tool = t; this.drag = null; if (t === 'delete') this.sel = null; }
  say(text, warn = true, seconds = 2.6) { this.hint = text; this.hintT = seconds; this.hintWarn = warn; }
  setResults(r) { this.results = r; }
  // result of the last test for a member of the drawing, or null (new or changed members have none)
  resultOf(m) { return this.results && this.showStress ? this.results.map.get(memberKey(m.i1, m.j1, m.i2, m.j2)) || null : null; }

  valid(i, j) {
    if (i < -GRID_MARGIN_X || i > this.n + GRID_MARGIN_X || j < GRID_MIN_J || j > GRID_MAX_J) return false;
    if (this.anchors.has(key(i, j))) return true;
    if ((i <= 0 || i >= this.n) && j <= 0) return (i > 0 && i < this.n);    // inside or on a bank
    return true;
  }
  hasMember(a, b) {
    return this.members.some(m => (key(m.i1, m.j1) === a && key(m.i2, m.j2) === b) || (key(m.i1, m.j1) === b && key(m.i2, m.j2) === a));
  }
  // Returns null if the member can be placed, otherwise the reason.
  why(i1, j1, i2, j2, type) {
    const L = Math.hypot(i2 - i1, j2 - j1) * GRID;
    if (L < 0.01) return 'same joint';
    if (L > MAX_LEN + 1e-6) return `Too long (max ${MAX_LEN} m)`;
    if (this.hasMember(key(i1, j1), key(i2, j2))) return 'Already built';
    if (this.cost + memberCost(type, L) > this.level.budget) return 'Over budget';
    return null;
  }
  // Creates the joint if it is not there yet. A straight two-cell member that passes exactly over
  // the new joint is cut in two at it, so members never lie on top of each other.
  ensureJoint(i, j, born) {
    const k = key(i, j);
    if (this.joints.has(k)) return false;
    this.joints.set(k, { i, j, anchor: false, born });
    for (let n = this.members.length - 1; n >= 0; n--) {
      const m = this.members[n];
      if (m.i1 + m.i2 !== 2 * i || m.j1 + m.j2 !== 2 * j) continue;
      this.members.splice(n, 1);
      if (!this.hasMember(key(m.i1, m.j1), k)) this.members.push({ i1: m.i1, j1: m.j1, i2: i, j2: j, type: m.type, born: m.born });
      if (!this.hasMember(k, key(m.i2, m.j2))) this.members.push({ i1: i, j1: j, i2: m.i2, j2: m.j2, type: m.type, born: m.born });
    }
    return true;
  }
  // Adds a member without any checks (callers validate first), creating its joints and
  // splitting at a joint in the middle of a straight two-cell span.
  place(i1, j1, i2, j2, type, born, jointBorn) {
    const mid = this.splitAt(i1, j1, i2, j2);
    const parts = mid ? [[i1, j1, mid[0], mid[1]], [mid[0], mid[1], i2, j2]] : [[i1, j1, i2, j2]];
    for (const [a1, b1, a2, b2] of parts) {
      this.ensureJoint(a1, b1, jointBorn); this.ensureJoint(a2, b2, jointBorn);
      if (!this.hasMember(key(a1, b1), key(a2, b2))) this.members.push({ i1: a1, j1: b1, i2: a2, j2: b2, type, born });
    }
  }
  inRange(i, j) { return i >= -GRID_MARGIN_X && i <= this.n + GRID_MARGIN_X && j >= GRID_MIN_J && j <= GRID_MAX_J; }
  // A straight two-cell member that passes exactly over an existing joint is built as two
  // one-cell members, so it is really connected to that joint.
  splitAt(i1, j1, i2, j2) {
    if ((i2 - i1) % 2 || (j2 - j1) % 2) return null;
    const mi = (i1 + i2) / 2, mj = (j1 + j2) / 2;
    return this.joints.has(key(mi, mj)) ? [mi, mj] : null;
  }
  addMember(i1, j1, i2, j2, type, silent = false, noHistory = false) {
    const mid = this.splitAt(i1, j1, i2, j2);
    let why;
    if (mid) {
      const a = this.hasMember(key(i1, j1), key(mid[0], mid[1])), b = this.hasMember(key(mid[0], mid[1]), key(i2, j2));
      const L = Math.hypot(mid[0] - i1, mid[1] - j1) * GRID;
      const need = (a ? 0 : memberCost(type, L)) + (b ? 0 : memberCost(type, L));
      why = a && b ? 'Already built' : (this.cost + need > this.level.budget ? 'Over budget' : null);
    } else why = this.why(i1, j1, i2, j2, type);
    if (why) { if (!silent) { this.audio.error(); this.say(why); } return false; }
    if (!noHistory) this.pushHistory();
    this.place(i1, j1, i2, j2, type, this.time, this.time);
    this.changed();
    if (!silent) {
      this.audio.place();
      this.particles.sparks(i2 * GRID, j2 * GRID, this.zP + 0.2, 6, 0xf4f1de);
    }
    return true;
  }
  erase(target) {
    if (target.member) this.removeMember(target.member);
    else if (target.joint) this.removeJoint(target.joint);
    else { this.audio.error(); this.say('Anchors are fixed'); }
  }
  removeMember(m) {
    this.pushHistory();
    this.members.splice(this.members.indexOf(m), 1);
    this.particles.dust((m.i1 + m.i2) * GRID / 2, (m.j1 + m.j2) * GRID / 2, this.zP + 0.2, 6, 0xf4f1de, 2);
    this.audio.remove();
    this.changed();
  }
  // ---------- drawing with a finger ----------
  // Swipe: a member is built from joint to joint as the finger passes them, and taken back when the
  // finger goes back the same way. Tap: choose a joint, then tap the next one. One undo step per swipe.
  nearest(x, y, bonus = 0) {
    let best = null;
    const ci = Math.round(x / GRID), cj = Math.round(y / GRID);
    for (let i = ci - 1; i <= ci + 1; i++) for (let j = cj - 1; j <= cj + 1; j++) {
      if (!this.valid(i, j)) continue;
      const d = Math.hypot(x / GRID - i, y / GRID - j), w = d - (this.joints.has(key(i, j)) ? bonus : 0);
      if (d < 0.95 && (!best || w < best.w)) best = { i, j, x, y, d, w };
    }
    return best;
  }
  // Builds from one grid point to another, in equal steps when it is too long for one member.
  // Returns 'built', 'there' (nothing was missing) or the reason why not.
  lay(i1, j1, i2, j2, d) {
    const L = Math.hypot(i2 - i1, j2 - j1) * GRID;
    let n = 1;
    if (L > MAX_LEN + 1e-6) {
      let a = Math.abs(i2 - i1), b = Math.abs(j2 - j1);
      while (b) [a, b] = [b, a % b];
      n = a;
      if (L / n > MAX_LEN + 1e-6) return this.why(i1, j1, i2, j2, this.tool);
    }
    const di = (i2 - i1) / n, dj = (j2 - j1) / n;
    for (let k = 1; k <= n; k++) if (!this.valid(i1 + di * k, j1 + dj * k)) return 'Cannot build inside the rock';
    const before = JSON.stringify(this.getDesign());
    let built = false, why = null;
    for (let k = 0; k < n && !why; k++) {
      const a = [i1 + di * k, j1 + dj * k], b = [a[0] + di, a[1] + dj], mid = this.splitAt(...a, ...b);
      const there = (p, q) => this.hasMember(key(...p), key(...q));
      if (there(a, b) || (mid && there(a, mid) && there(mid, b))) continue;
      if (this.addMember(...a, ...b, this.tool, true, true)) built = true; else why = this.why(...a, ...b, this.tool) || 'Over budget';
    }
    if (built) {
      if (!d || !d.hist) { this.history.push(before); if (this.history.length > 120) this.history.shift(); if (d) d.hist = true; }
      this.audio.place(); this.particles.sparks(i2 * GRID, j2 * GRID, this.zP + 0.2, 6, 0xf4f1de);
    }
    return why || (built ? 'built' : 'there');
  }
  complain(why) { this.audio.error(); this.say(why); }
  fingerDraw(p, h, ring) {
    if (p.justPressed && !p.consumed) {
      const s = h && this.nearest(h.x, h.y, 0.15);
      this.drag = s ? { ptr: p, i: s.i, j: s.j, si: s.i, sj: s.j, x: h.x, y: h.y, way: [], hist: false, moved: false } : null;
      if (!s) { this.complain('Start on one of the white dots'); return; }
    }
    const d = this.drag;
    if (!d || d.ptr !== p) return;
    if (h) {
      // follow the finger in small steps, so a fast swipe does not jump over a joint
      const n = Math.max(1, Math.ceil(Math.hypot(h.x - d.x, h.y - d.y) / (0.12 * GRID))), x0 = d.x, y0 = d.y;
      for (let k = 1; k <= n; k++) this.fingerPass(d, x0 + (h.x - x0) * k / n, y0 + (h.y - y0) * k / n);
      d.x = h.x; d.y = h.y;
    }
    const e = h && this.nearest(h.x, h.y);
    if (e && (e.i !== d.si || e.j !== d.sj)) d.moved = true;
    d.ok = !!e; d.h = e || h;
    if (ring && e) {
      ring.visible = true; ring.material.color.set(0xffffff);
      ring.position.set(e.i * GRID, e.j * GRID, this.zP + 0.25); ring.scale.setScalar(this.touchRing);
    }
    if (!p.justReleased && p.pressed) return;
    this.drag = null;
    if (!e) return;
    if (d.moved) {
      this.sel = null;
      if (e.i !== d.i || e.j !== d.j) { const r = this.lay(d.i, d.j, e.i, e.j, d); if (r !== 'built' && r !== 'there') this.complain(r); }
      return;
    }
    // a tap
    const s = this.sel;
    if (s && s.i === e.i && s.j === e.j) { this.sel = null; this.audio.click(); return; }
    if (s) {
      const r = this.lay(s.i, s.j, d.si, d.sj);
      if (r === 'Over budget') this.complain(r);
      else { if (r !== 'built' && r !== 'there') this.say('Too far for one member. Starting here instead.', false, 3); this.sel = { i: d.si, j: d.sj }; }
      return;
    }
    const q = e.d > 0.33 ? this.pick(h.x, h.y) : null;
    if (q && q.member) this.tapInfo = { m: q.member, t: 3 };
    else { this.sel = { i: d.si, j: d.sj }; this.audio.joint(); }
  }
  // The finger is at (x, y): build to the joint there, or take the last piece back.
  fingerPass(d, x, y) {
    const i = Math.round(x / GRID), j = Math.round(y / GRID);
    if ((i === d.i && j === d.j) || Math.hypot(x / GRID - i, y / GRID - j) > (this.tool === 'road' ? 0.4 : 0.28) || !this.valid(i, j)) return;
    d.moved = true;
    const last = d.way[d.way.length - 1];
    if (last && last.i === i && last.j === j) {
      d.way.pop();
      if (last.before) {
        this.load(JSON.parse(last.before), false); this.drag = d; this.audio.remove();
        if (!d.way.some(w => w.before)) { this.history.pop(); d.hist = false; }
      }
      d.i = i; d.j = j;
      return;
    }
    const before = JSON.stringify(this.getDesign()), r = this.lay(d.i, d.j, i, j, d);
    if (r !== 'built' && r !== 'there') return;
    d.way.push({ i: d.i, j: d.j, before: r === 'built' ? before : null });
    d.i = i; d.j = j;
  }
  cancelDrag() { this.drag = null; }
  removeJoint(q) {
    if (q.anchor) { this.audio.error(); this.say('Anchors are fixed'); return; }
    this.pushHistory();
    const k = key(q.i, q.j);
    this.members = this.members.filter(m => key(m.i1, m.j1) !== k && key(m.i2, m.j2) !== k);
    this.joints.delete(k);
    if (this.drag && this.drag.i === q.i && this.drag.j === q.j) this.drag = null;
    this.particles.dust(q.i * GRID, q.j * GRID, this.zP + 0.2, 8, 0xf4f1de, 2);
    this.audio.remove();
    this.changed();
  }

  // Where does this pointer hit the drawing plane?
  cast(p) {
    if (Math.abs(p.dir.z) < 1e-5) return null;
    const t = (this.zP - p.origin.z) / p.dir.z;
    if (t <= 0.2 || t > 120) return null;
    const x = p.origin.x + p.dir.x * t, y = p.origin.y + p.dir.y * t;
    const b = this.gridMat.uniforms.bounds.value;
    if (x < b.x || x > b.z || y < b.y || y > b.w) return null;
    return { x, y, t, i: Math.round(x / GRID), j: Math.round(y / GRID) };
  }
  pick(x, y) {
    // a joint wins when the pointer is right on it; otherwise the nearest member
    for (const q of this.joints.values()) {
      if (Math.hypot(x - q.i * GRID, y - q.j * GRID) < (this.touch ? 0.5 : 0.42) * K) return q.anchor ? { anchor: q } : { joint: q };
    }
    let best = null, bd = (this.touch ? 0.85 : 0.55) * K;
    for (const m of this.members) {
      const ax = m.i1 * GRID, ay = m.j1 * GRID, bx = m.i2 * GRID, by = m.j2 * GRID;
      const l2 = (bx - ax) ** 2 + (by - ay) ** 2;
      const t = clamp(((x - ax) * (bx - ax) + (y - ay) * (by - ay)) / l2, 0.12, 0.88);
      const d = Math.hypot(x - (ax + (bx - ax) * t), y - (ay + (by - ay) * t));
      if (d < bd) { bd = d; best = { member: m }; }
    }
    if (!best) {
      for (const q of this.joints.values()) {
        const d = Math.hypot(x - q.i * GRID, y - q.j * GRID);
        if (d < (this.touch ? 0.9 : 0.6) * K && !q.anchor) best = { joint: q };
      }
    }
    return best;
  }

  update(dt, pointers) {
    this.time += dt;
    if (this.hintT > 0) { this.hintT -= dt; if (this.hintT <= 0) this.hint = ''; }
    for (const r of this.hoverRings) r.visible = false;
    this.delHover = null;
    let info = null;
    if (!this.enabled) { this.ghost.visible = false; this.label.mesh.visible = false; return; }

    let ring = 0;
    for (const p of pointers) {
      if (!p.active) continue;
      if (p.uiPanel) { p.hitDist = p.uiDist; if (this.drag && this.drag.ptr === p && p.justReleased) this.cancelDrag(); continue; }
      const h = this.cast(p);
      p.hitDist = h ? h.t : 30 * K;
      if (this.touch && this.tool !== 'delete') { this.fingerDraw(p, h, this.hoverRings[ring++]); continue; }
      if (!h) { if (this.drag && this.drag.ptr === p && p.justReleased) this.cancelDrag(); continue; }
      const ok = this.valid(h.i, h.j);
      const del = this.tool === 'delete';
      const target = (del || p.justAlt || p.alt) ? this.pick(h.x, h.y) : null;
      if (del && target && !target.anchor && !this.drag) this.delHover = target;

      // hover ring
      const r = this.hoverRings[ring++];
      if (r && (ok || del)) {
        r.visible = !del || (!!target && !target.anchor);
        const s = 1 + 0.12 * Math.sin(this.time * 7);
        if (del && target && !target.anchor) {
          const m = target.member;
          if (m) r.position.set((m.i1 + m.i2) * GRID / 2, (m.j1 + m.j2) * GRID / 2, this.zP + 0.25);
          else r.position.set(target.joint.i * GRID, target.joint.j * GRID, this.zP + 0.25);
          r.material.color.set(PAL.red);
        } else {
          r.position.set(h.i * GRID, h.j * GRID, this.zP + 0.25);
          r.material.color.set(0xffffff);
        }
        r.scale.setScalar(s * (this.touch ? this.touchRing : p.pressed ? 1.25 : 1));      // (large enough to show around a fingertip)
      }

      // pointing at the middle of a member (and not drawing): what it is and how it did in the last test
      if (!info && !del && !this.drag && !this.touch) { const q = this.pick(h.x, h.y); if (q && q.member) { info = q.member; if (r) r.visible = false; } }

      if (p.justAlt && target) {
        this.erase(target);
        if (p.haptic) p.haptic(0.6, 40);
        continue;
      }
      if (this.touch && del) {
        if (p.justReleased && target) this.erase(target);
        continue;
      }
      if (p.justPressed && !p.consumed) {
        if (del) {
          if (target) { this.erase(target); if (p.haptic) p.haptic(0.6, 40); }
        } else if (this.drag) {
          // the other hand is already drawing a member: one drag at a time
        } else if (ok) {
          const k = key(h.i, h.j);
          let fresh = false;
          if (!this.joints.has(k)) {
            this.pushHistory();
            this.ensureJoint(h.i, h.j, this.time);
            this.audio.joint();
            this.changed();
            fresh = true;
          }
          this.drag = { ptr: p, i: h.i, j: h.j, fresh };
          if (p.haptic) p.haptic(0.3, 20);
        } else { this.audio.error(); this.say(this.inRange(h.i, h.j) ? 'Cannot build inside the rock' : 'Outside the build area'); }
      }
      if (this.drag && this.drag.ptr === p) {
        this.drag.h = h; this.drag.ok = ok;
        if (this.drag.snap !== key(h.i, h.j)) { this.drag.snap = key(h.i, h.j); if (ok && p.haptic) p.haptic(0.15, 10); }
        if (p.justReleased || !p.pressed) {
          const d = this.drag; this.drag = null;
          if (ok && (h.i !== d.i || h.j !== d.j)) {
            // (one undo step per drawn member, even when the drag also created its first joint)
            if (this.addMember(d.i, d.j, h.i, h.j, this.tool, false, d.fresh) && p.haptic) p.haptic(0.8, 50);
          }
        }
      }
    }
    if (this.drag && !this.drag.ptr.active) this.cancelDrag();
    if (this.sel) {
      const r = this.hoverRings[2];
      r.visible = true; r.material.color.set(PAL.terracotta);
      r.position.set(this.sel.i * GRID, this.sel.j * GRID, this.zP + 0.26);
      r.scale.setScalar(this.selRing * (1 + 0.14 * Math.sin(this.time * 6)));
    }
    if (this.tapInfo) {
      this.tapInfo.t -= dt;
      if (this.tapInfo.t <= 0 || this.drag || !this.members.includes(this.tapInfo.m)) this.tapInfo = null; else info = this.tapInfo.m;
    }

    // ghost member + cost label while dragging
    const d = this.drag;
    if (d && d.h && (d.h.i !== d.i || d.h.j !== d.j || !d.ok)) {
      const ax = d.i * GRID, ay = d.j * GRID;
      const bx = d.ok ? d.h.i * GRID : d.h.x, by = d.ok ? d.h.j * GRID : d.h.y;
      const L = Math.hypot(bx - ax, by - ay);
      const why = d.ok ? this.why(d.i, d.j, d.h.i, d.h.j, this.tool) : 'Not here';
      this.ghost.visible = true;
      this.ghost.position.set((ax + bx) / 2, (ay + by) / 2, this.zP + 0.05);
      this.ghost.rotation.z = Math.atan2(by - ay, bx - ax);
      this.ghost.scale.set(L, (this.tool === 'road' ? 0.36 : 0.24) * K, 0.24);
      this.ghost.material.color.set(why ? PAL.red : (this.tool === 'road' ? 0x7d82a8 : PAL.cream));
      this.label.mesh.visible = true;
      const text = why && why !== 'same joint' ? why : `${money(memberCost(this.tool, L))}  ·  ${metres(L)}`;
      // long members buckle: say so before the money is spent
      const sub = !why && L > BUCKLE_L + 1e-6 ? this.longNote(this.tool, L) : '';
      this.showLabel(text, sub, !!why, (ax + bx) / 2, (ay + by) / 2);
    } else {
      this.ghost.visible = false;
      if (info) {
        const L = Math.hypot(info.i2 - info.i1, info.j2 - info.j1) * GRID, q = this.resultOf(info);
        const sub = q ? `Last test: ${Math.round(q.peak * 100)}% in ${q.mode}` : L > BUCKLE_L + 1e-6 ? this.longNote(info.type, L) : '';
        this.showLabel(`${MAT[info.type].name}  ·  ${metres(L)}  ·  ${money(memberCost(info.type, L))}`, sub, false, (info.i1 + info.i2) / 2 * GRID, (info.j1 + info.j2) / 2 * GRID);
      } else this.label.mesh.visible = false;
    }
    this.markFirst();

    for (const r of this.anchorRings) if (r.visible) r.scale.setScalar(1 + 0.1 * Math.sin(this.time * 3));
    this.refreshBoard();
  }

  longNote(type, L) { const c = capacity(type, L); return `Long: ${Math.round(100 * c.c / c.t)}% strength in compression`; }
  showLabel(text, sub, bad, x, y) {
    this.label.set(text + '|' + sub + (bad ? '!' : ''), { text, sub, bad });
    // above the member, or below it near the top of the grid; never in front of the title line
    const top = GRID_MAX_J * GRID - 0.4 * GRID, s = this.labelScale;
    this.label.mesh.scale.setScalar(s);
    if (this.labelX) x = clamp(x, this.labelX[0], this.labelX[1]);       // (phone: keep it clear of the buttons at the sides)
    this.label.mesh.position.set(x, y > top ? y - 0.7 * K - 0.6 * K * s : y + 0.35 * K + 0.68 * K * s, this.zP + 0.4);
    this.label.mesh.visible = true;
  }
  // Ring and tag on the member (or deck joint) that failed first, as long as it is still in the drawing.
  markFirst() {
    const f = this.results && this.showStress ? this.results.first : null;
    let x = 0, y = 0, on = false;
    if (f) for (const m of this.members) {
      const q = this.resultOf(m);
      if (!q || !q.first) continue;
      on = true;
      if (f.joint) { x = f.joint[0] * GRID; y = f.joint[1] * GRID; } else { x = (m.i1 + m.i2) * GRID / 2; y = (m.j1 + m.j2) * GRID / 2; }
      break;
    }
    this.firstRing.visible = on;
    this.firstTag.mesh.visible = on && !this.label.mesh.visible;
    if (!on) return;
    this.firstRing.position.set(x, y, this.zP + 0.3);
    this.firstRing.scale.setScalar(1.05 + 0.12 * Math.sin(this.time * 6));
    this.firstTag.set('f' + f.k + f.mode, 'Broke first: ' + modeName(f));
    this.firstTag.mesh.scale.setScalar(this.labelScale);
    this.firstTag.mesh.position.set(x, y + 0.6 * K + 0.35 * K * this.labelScale, this.zP + 0.45);
  }

  refreshBoard() {
    const left = this.level.budget - this.cost;
    // the bottom line of the board alternates between the controls and two building tips
    const tips = [this.baseHint, 'Tip: hold up every deck joint, or the deck snaps there.', this.baseHint, 'Tip: triangles carry the load. Use the lower anchors.',
      this.baseHint, `Three stars: cross for ${money(this.level.stars[1])} or less, with nothing broken.`];
    const hint = this.hint || (this.sel ? 'Now tap the next joint. Tap the same one to stop.' : '') || tips[Math.floor(this.time / 6) % tips.length];
    const d = {
      title: this.title || '', big: `${money(left)} left`, hint, low: left < this.level.budget * 0.08,
      warn: !!this.hint && this.hintWarn,
    };
    this.shownHint = hint; this.shownWarn = d.warn;
    this.board.set(d.title + d.big + d.hint + d.low + d.warn, d);
  }

  // Feed the bridge view. extrude 0 = flat drawing, 1 = full 3D bridge.
  draw(extrude) {
    const v = this.view, t = this.time;
    v.begin(extrude);
    // on the flat drawing, members and joints are drawn heavier so they read from the platform
    const flat = 1 + (K - 1) * (1 - extrude);
    const road = this._road || (this._road = new Set()), used = this._used || (this._used = new Set());
    road.clear(); used.clear();
    for (const m of this.members) {
      const g = clamp((t - m.born) / 0.22, 0, 1);
      let col = m.type === 'road' ? this.colRoad : this.colSteel;
      // on the flat drawing, members carry the colours of the last test
      const q = extrude < 0.5 ? this.resultOf(m) : null;
      if (q) col = stressColor(q.peak, _c);
      if (this.delHover && this.delHover.member === m) col = this.colDel;
      v.member(m.i1 * GRID, m.j1 * GRID, m.i2 * GRID, m.j2 * GRID, m.type === 'road', col, g <= 0 ? 0.001 : easeOutBack(g), (1 + 0.5 * (1 - g)) * flat);
      if (m.type === 'road') { road.add(key(m.i1, m.j1)); road.add(key(m.i2, m.j2)); }
    }
    const sc = (1.7 - 0.7 * extrude) * flat;
    // the finished 3D bridge (title screen) is shown with its bracing
    const bm = extrude > 0.999 ? this.braceCache() : null;
    for (const m of this.members) { used.add(key(m.i1, m.j1)); used.add(key(m.i2, m.j2)); }
    for (const q of this.joints.values()) {
      const k = key(q.i, q.j), u = used.has(k);
      if (!u && extrude > 0.5) continue;            // loose joints and unused anchors only show on the drawing
      const g = clamp((t - q.born) / 0.2, 0, 1);
      let col = q.anchor ? this.colAnchor : this.colJoint;
      if (this.delHover && this.delHover.joint === q) col = this.colDel;
      const z = bm ? bm.model.zone[bm.index.get(k)] : 0;
      v.joint(q.i * GRID, q.j * GRID, col, sc * (g <= 0 ? 0.001 : easeOutBack(g)), z > 0 && z < 4, z === 1 ? -0.28 : 0);
    }
    if (bm) drawBraces(v, bm.model, bm.nodes, bm.members, 99, this.level.gap);
    v.end();
  }

  // nodes / members of the current drawing in the form the bracing code wants
  braceCache() {
    if (this._brace) return this._brace;
    const index = new Map(), nodes = [];
    for (const q of this.joints.values()) { index.set(key(q.i, q.j), nodes.length); nodes.push({ gi: q.i, gj: q.j, x: q.i * GRID, y: q.j * GRID }); }
    const members = this.members.map(m => ({ a: index.get(key(m.i1, m.j1)), b: index.get(key(m.i2, m.j2)), road: m.type === 'road' }));
    return (this._brace = { index, nodes, members, model: braceModel(nodes, members) });
  }

  show(on) {
    this.enabled = on;
    this.group.visible = on;
    if (!on) { this.drag = null; this.sel = null; this.ghost.visible = false; this.label.mesh.visible = false; this.firstRing.visible = false; this.firstTag.mesh.visible = false; }
  }
}
