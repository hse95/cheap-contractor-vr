// Draws the bridge with a handful of instanced meshes. The same view is used for the flat
// drawing (extrude = 0) and for the 3D bridge (extrude = 1: two trusses + deck between them).
import * as THREE from 'three';
import { DECK_W, PAL } from './config.js';

const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _p = new THREE.Vector3(), _s = new THREE.Vector3();
const _z = new THREE.Vector3(0, 0, 1), _c = new THREE.Color();
const ZERO = new THREE.Matrix4().makeScale(0, 0, 0);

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
    const lam = () => new THREE.MeshLambertMaterial({ flatShading: true });
    const box = new THREE.BoxGeometry(1, 1, 1);
    const cyl = new THREE.CylinderGeometry(1, 1, 1, 10);
    cyl.rotateX(Math.PI / 2);
    this.beams = inst(box, lam(), 900, scene, shadows);
    this.slabs = inst(box, lam(), 260, scene, shadows);
    this.joints = inst(cyl, lam(), 700, scene, shadows);
    this.struts = inst(box, lam(), 340, scene, shadows);
    this.e = 0;
    this.deckColor = new THREE.Color(PAL.deck);
    this.stripe = new THREE.Color(PAL.sand);
    this.strutColor = new THREE.Color(0xc9c6b8);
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
  member(ax, ay, bx, by, road, color, grow = 1, thick = 1) {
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
      if (this.ns < 260) {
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
  joint(x, y, color, scale = 1, strut = false, strutDy = 0) {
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
    if (strut && this.e > 0.3 && this.nt < 340) {
      const w = (this.zF - this.zB);
      _q.identity();
      this.struts.setMatrixAt(this.nt, _m.compose(_p.set(x, y + strutDy, (this.zF + this.zB) / 2), _q, _s.set(0.16, 0.2, w)));
      this.struts.setColorAt(this.nt, this.strutColor); this.nt++;
    }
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
