// Build mode: draw the truss on a full-scale vertical grid that floats over the river.
// Joints snap to the grid; members connect joints; every member costs money.
import * as THREE from 'three';
import { GRID, MAX_LEN, DECK_W, MAT, PAL, CSS, GRID_MARGIN_X, GRID_MIN_J, GRID_MAX_J, memberCost } from './config.js';
import { TextPlane, FONT, money, easeOutBack, clamp } from './util.js';

const key = (i, j) => i + ',' + j;
const _c = new THREE.Color();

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
    this.colSteel = new THREE.Color(PAL.steel);
    this.colRoad = new THREE.Color(0x5b5f7d);
    this.colJoint = new THREE.Color(0xffffff);
    this.colAnchor = new THREE.Color(PAL.terracotta);
    this.colDel = new THREE.Color(PAL.red);

    // grid plane (shader-drawn dots and lines, antialiased with derivatives)
    this.gridMat = new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, side: THREE.DoubleSide,
      uniforms: { grid: { value: GRID }, gap: { value: 16 }, bounds: { value: new THREE.Vector4() }, alpha: { value: 1 }, color: { value: new THREE.Color(0xffffff) } },
      vertexShader: 'varying vec2 vP; void main(){ vec4 w = modelMatrix * vec4(position, 1.0); vP = w.xy; gl_Position = projectionMatrix * viewMatrix * w; }',
      fragmentShader: `
        varying vec2 vP; uniform float grid, gap, alpha; uniform vec4 bounds; uniform vec3 color;
        void main(){
          vec2 g = vP / grid;
          vec2 f = abs(fract(g - 0.5) - 0.5);
          vec2 fw = fwidth(g);
          float line = 1.0 - smoothstep(0.0, 1.6, min(f.x / fw.x, f.y / fw.y));
          float d = length(f * grid);
          float dotm = 1.0 - smoothstep(0.11, 0.11 + fwidth(d) * 1.5, d);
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

    const ring = new THREE.RingGeometry(0.36, 0.5, 28);
    this.anchorRings = [];
    for (let i = 0; i < 6; i++) {
      const m = new THREE.Mesh(ring, new THREE.MeshBasicMaterial({ color: PAL.terracotta, transparent: true, opacity: 0.95, depthWrite: false, fog: false, side: THREE.DoubleSide }));
      m.renderOrder = 5; m.visible = false; this.group.add(m); this.anchorRings.push(m);
    }
    this.hoverRings = [];
    for (let i = 0; i < 3; i++) {
      const m = new THREE.Mesh(new THREE.RingGeometry(0.3, 0.42, 28), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.95, depthWrite: false, fog: false, side: THREE.DoubleSide }));
      m.renderOrder = 6; m.visible = false; this.group.add(m); this.hoverRings.push(m);
    }
    this.ghost = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.6, depthWrite: false, fog: false }));
    this.ghost.renderOrder = 6; this.ghost.visible = false;
    this.group.add(this.ghost);

    this.label = new TextPlane(3.4, 0.8, (ctx, W, H, d) => {
      ctx.fillStyle = d.bad ? 'rgba(229,72,77,0.95)' : 'rgba(43,45,66,0.92)';
      ctx.beginPath(); ctx.roundRect(4, 4, W - 8, H - 8, H * 0.3); ctx.fill();
      ctx.fillStyle = CSS.cream; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.font = `700 ${H * 0.5}px ${FONT}`; ctx.fillText(d.text, W / 2, H / 2 + 2);
    }, 150);
    this.label.mesh.renderOrder = 8; this.label.mesh.visible = false;
    this.group.add(this.label.mesh);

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
  }

  setLevel(level, design) {
    this.level = level;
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
    this.board.mesh.position.set(level.gap / 2, y1 + 0.75, this.zP);
    this.board.mesh.scale.setScalar(Math.min(1.5, (x1 - x0) / 14));
    this.history = [];
    this.load(design || { members: [], joints: [] }, false);
  }

  load(design, animate = true) {
    this.joints.clear(); this.members = [];
    for (const [i, j] of this.level.anchors) this.joints.set(key(i, j), { i, j, anchor: true, born: -9 });
    const born = animate ? this.time : -9;
    for (const [i, j] of design.joints || []) if (!this.joints.has(key(i, j))) this.joints.set(key(i, j), { i, j, anchor: false, born });
    let k = 0;
    for (const [i1, j1, i2, j2, type] of design.members || []) {
      for (const [i, j] of [[i1, j1], [i2, j2]]) if (!this.joints.has(key(i, j))) this.joints.set(key(i, j), { i, j, anchor: false, born });
      this.members.push({ i1, j1, i2, j2, type, born: animate ? this.time + (k++) * 0.012 : -9 });
    }
    this.drag = null;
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
  setTool(t) { this.tool = t; this.drag = null; }
  say(text, warn = true) { this.hint = text; this.hintT = 2.6; this.hintWarn = warn; }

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
  addMember(i1, j1, i2, j2, type, silent = false) {
    const why = this.why(i1, j1, i2, j2, type);
    if (why) { if (!silent) { this.audio.error(); this.say(why); } return false; }
    this.pushHistory();
    for (const [i, j] of [[i1, j1], [i2, j2]]) if (!this.joints.has(key(i, j))) this.joints.set(key(i, j), { i, j, anchor: false, born: this.time });
    this.members.push({ i1, j1, i2, j2, type, born: this.time });
    this.changed();
    if (!silent) {
      this.audio.place();
      this.particles.sparks(i2 * GRID, j2 * GRID, this.zP + 0.2, 6, 0xf4f1de);
    }
    return true;
  }
  removeMember(m) {
    this.pushHistory();
    this.members.splice(this.members.indexOf(m), 1);
    this.particles.dust((m.i1 + m.i2) * GRID / 2, (m.j1 + m.j2) * GRID / 2, this.zP + 0.2, 6, 0xf4f1de, 2);
    this.audio.remove();
    this.changed();
  }
  removeJoint(q) {
    if (q.anchor) { this.audio.error(); this.say('Anchors are fixed'); return; }
    this.pushHistory();
    const k = key(q.i, q.j);
    this.members = this.members.filter(m => key(m.i1, m.j1) !== k && key(m.i2, m.j2) !== k);
    this.joints.delete(k);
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
    let best = null, bd = 0.55;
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
        if (d < 0.6 && !q.anchor) best = { joint: q };
      }
    }
    return best;
  }

  update(dt, pointers) {
    this.time += dt;
    if (this.hintT > 0) { this.hintT -= dt; if (this.hintT <= 0) this.hint = ''; }
    for (const r of this.hoverRings) r.visible = false;
    this.delHover = null;
    if (!this.enabled) { this.ghost.visible = false; this.label.mesh.visible = false; return; }

    let ring = 0;
    for (const p of pointers) {
      if (!p.active) continue;
      if (p.uiPanel) { p.hitDist = p.uiDist; if (this.drag && this.drag.ptr === p && p.justReleased) this.drag = null; continue; }
      const h = this.cast(p);
      p.hitDist = h ? h.t : 30;
      if (!h) { if (this.drag && this.drag.ptr === p && p.justReleased) this.drag = null; continue; }
      const ok = this.valid(h.i, h.j);
      const del = this.tool === 'delete';
      const target = (del || p.justAlt || p.alt) ? this.pick(h.x, h.y) : null;
      if (del && target && !this.drag) this.delHover = target;

      // hover ring
      const r = this.hoverRings[ring++];
      if (r && (ok || del)) {
        r.visible = !del || !!target;
        const s = 1 + 0.12 * Math.sin(this.time * 7);
        if (del && target) {
          const m = target.member;
          if (m) r.position.set((m.i1 + m.i2) * GRID / 2, (m.j1 + m.j2) * GRID / 2, this.zP + 0.25);
          else r.position.set(target.joint.i * GRID, target.joint.j * GRID, this.zP + 0.25);
          r.material.color.set(PAL.red);
        } else {
          r.position.set(h.i * GRID, h.j * GRID, this.zP + 0.25);
          r.material.color.set(0xffffff);
        }
        r.scale.setScalar(s * (p.pressed ? 1.25 : 1));
      }

      if (p.justAlt && target) {
        if (target.member) this.removeMember(target.member); else this.removeJoint(target.joint);
        if (p.haptic) p.haptic(0.6, 40);
        continue;
      }
      if (p.justPressed && !p.consumed) {
        if (del) {
          if (target) { if (target.member) this.removeMember(target.member); else this.removeJoint(target.joint); if (p.haptic) p.haptic(0.6, 40); }
        } else if (ok) {
          const k = key(h.i, h.j);
          if (!this.joints.has(k)) {
            this.pushHistory();
            this.joints.set(k, { i: h.i, j: h.j, anchor: false, born: this.time });
            this.audio.joint();
            this.changed();
          }
          this.drag = { ptr: p, i: h.i, j: h.j };
          if (p.haptic) p.haptic(0.3, 20);
        } else { this.audio.error(); this.say('Cannot build inside the rock'); }
      }
      if (this.drag && this.drag.ptr === p) {
        this.drag.h = h; this.drag.ok = ok;
        if (this.drag.snap !== key(h.i, h.j)) { this.drag.snap = key(h.i, h.j); if (ok && p.haptic) p.haptic(0.15, 10); }
        if (p.justReleased || !p.pressed) {
          const d = this.drag; this.drag = null;
          if (ok && (h.i !== d.i || h.j !== d.j)) {
            if (this.addMember(d.i, d.j, h.i, h.j, this.tool) && p.haptic) p.haptic(0.8, 50);
          }
        }
      }
    }
    if (this.drag && !this.drag.ptr.active) this.drag = null;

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
      this.ghost.scale.set(L, this.tool === 'road' ? 0.36 : 0.24, 0.24);
      this.ghost.material.color.set(why ? PAL.red : (this.tool === 'road' ? 0x7d82a8 : PAL.cream));
      this.label.mesh.visible = true;
      const text = why && why !== 'same joint' ? why : `${money(memberCost(this.tool, L))}  ·  ${L.toFixed(1)} m`;
      this.label.set(text + (why ? '!' : ''), { text, bad: !!why });
      this.label.mesh.position.set((ax + bx) / 2, (ay + by) / 2 + 1.1, this.zP + 0.4);
    } else { this.ghost.visible = false; this.label.mesh.visible = false; }

    for (const r of this.anchorRings) if (r.visible) r.scale.setScalar(1 + 0.1 * Math.sin(this.time * 3));
    this.refreshBoard();
  }

  refreshBoard() {
    const left = this.level.budget - this.cost;
    const hint = this.hint || this.baseHint;
    const d = {
      title: this.title || '', big: `${money(left)} left`, hint, low: left < this.level.budget * 0.08,
      warn: !!this.hint && this.hintWarn,
    };
    this.board.set(d.title + d.big + d.hint + d.low + d.warn, d);
  }

  // Feed the bridge view. extrude 0 = flat drawing, 1 = full 3D bridge.
  draw(extrude) {
    const v = this.view, t = this.time;
    v.begin(extrude);
    const road = new Set();
    for (const m of this.members) {
      const g = clamp((t - m.born) / 0.22, 0, 1);
      let col = m.type === 'road' ? this.colRoad : this.colSteel;
      if (this.delHover && this.delHover.member === m) col = this.colDel;
      v.member(m.i1 * GRID, m.j1 * GRID, m.i2 * GRID, m.j2 * GRID, m.type === 'road', col, g <= 0 ? 0.001 : easeOutBack(g), 1 + 0.5 * (1 - g));
      if (m.type === 'road') { road.add(key(m.i1, m.j1)); road.add(key(m.i2, m.j2)); }
    }
    const sc = 1.7 - 0.7 * extrude;
    const used = new Set();
    for (const m of this.members) { used.add(key(m.i1, m.j1)); used.add(key(m.i2, m.j2)); }
    for (const q of this.joints.values()) {
      const k = key(q.i, q.j), u = used.has(k);
      if (!u && extrude > 0.5) continue;            // loose joints and unused anchors only show on the drawing
      const g = clamp((t - q.born) / 0.2, 0, 1);
      let col = q.anchor ? this.colAnchor : this.colJoint;
      if (this.delHover && this.delHover.joint === q) col = this.colDel;
      v.joint(q.i * GRID, q.j * GRID, col, sc * (g <= 0 ? 0.001 : easeOutBack(g)), u && (road.has(k) || q.j < 0 || q.j >= 2), road.has(k) ? -0.28 : 0);
    }
    v.end();
  }

  show(on) {
    this.enabled = on;
    this.group.visible = on;
    if (!on) { this.drag = null; this.ghost.visible = false; this.label.mesh.visible = false; }
  }
}
