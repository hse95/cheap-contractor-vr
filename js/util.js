// Small helpers: math, RNG, geometry merging, canvas textures, tweens.
import * as THREE from '../vendor/three.module.min.js';
import { enrich } from './rich.js';

export const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
export const lerp = (a, b, t) => a + (b - a) * t;
export const smoothstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
export const damp = (a, b, rate, dt) => lerp(a, b, 1 - Math.exp(-rate * dt));
export const easeOutCubic = t => 1 - Math.pow(1 - t, 3);
export const easeInOut = t => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
export const easeOutBack = t => { const c = 1.70158; return 1 + (c + 1) * Math.pow(t - 1, 3) + c * Math.pow(t - 1, 2); };
export const money = n => '$' + Math.round(n).toLocaleString('en-US');

export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Smooth 2D value noise in [0, 1].
export function vnoise(x, z, seed = 0) {
  const xi = Math.floor(x), zi = Math.floor(z);
  const xf = x - xi, zf = z - zi;
  const h = (i, j) => { const n = Math.sin(i * 127.1 + j * 311.7 + seed * 74.7) * 43758.5453; return n - Math.floor(n); };
  const u = xf * xf * (3 - 2 * xf), v = zf * zf * (3 - 2 * zf);
  return lerp(lerp(h(xi, zi), h(xi + 1, zi), u), lerp(h(xi, zi + 1), h(xi + 1, zi + 1), u), v);
}

// Collects coloured primitives and merges them into one flat-shaded, vertex-coloured geometry.
export class Parts {
  constructor() { this.list = []; this.count = 0; }
  add(geom, color, matrix) {
    const g = geom.index ? geom.toNonIndexed() : geom.clone();
    if (matrix) g.applyMatrix4(matrix);
    this.list.push([g, new THREE.Color(color)]);
    this.count += g.attributes.position.count;
    if (geom.index) geom.dispose();
    return this;
  }
  static mat(x, y, z, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1) {
    return new THREE.Matrix4().compose(
      new THREE.Vector3(x, y, z),
      new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz, 'YXZ')),
      new THREE.Vector3(sx, sy, sz));
  }
  box(w, h, d, x, y, z, color, rx = 0, ry = 0, rz = 0) {
    return this.add(new THREE.BoxGeometry(w, h, d), color, Parts.mat(x, y, z, rx, ry, rz));
  }
  cyl(rt, rb, h, seg, x, y, z, color, rx = 0, ry = 0, rz = 0) {
    return this.add(new THREE.CylinderGeometry(rt, rb, h, seg), color, Parts.mat(x, y, z, rx, ry, rz));
  }
  // raw triangles: array of [x,y,z] triples, one colour per triangle
  tri(a, b, c, color) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([...a, ...b, ...c], 3));
    this.list.push([g, color instanceof THREE.Color ? color : new THREE.Color(color)]);
    this.count += 3;
    return this;
  }
  build() {
    const pos = new Float32Array(this.count * 3), col = new Float32Array(this.count * 3);
    let o = 0;
    for (const [g, c] of this.list) {
      const p = g.attributes.position.array;
      pos.set(p, o);
      for (let i = 0; i < p.length; i += 3) { col[o + i] = c.r; col[o + i + 1] = c.g; col[o + i + 2] = c.b; }
      o += p.length;
      g.dispose();
    }
    const out = new THREE.BufferGeometry();
    out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    out.setAttribute('color', new THREE.BufferAttribute(col, 3));
    out.computeVertexNormals();
    out.computeBoundingSphere();
    this.list = [];
    return out;
  }
}

let _matVC = null;
export function vcMaterial() {
  if (!_matVC) _matVC = enrich(new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true }), 'metal');
  return _matVC;
}

export function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

export const FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, "Noto Sans", "Helvetica Neue", Arial, sans-serif';

export function canvasTexture(w, h) {
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(w); canvas.height = Math.round(h);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  return { canvas, ctx: canvas.getContext('2d'), tex };
}

// A flat plane with text that is redrawn only when the text changes.
export class TextPlane {
  constructor(w, h, draw, ppm = 256) {
    this.w = w; this.h = h; this.draw = draw; this.key = null;
    const ct = canvasTexture(w * ppm, h * ppm);
    this.canvas = ct.canvas; this.ctx = ct.ctx; this.tex = ct.tex;
    this.mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(w, h),
      new THREE.MeshBasicMaterial({ map: this.tex, transparent: true, depthWrite: false, fog: false, toneMapped: false }));
  }
  set(key, data) {
    if (key === this.key) return;
    this.key = key;
    const { ctx, canvas } = this;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    this.draw(ctx, canvas.width, canvas.height, data);
    this.tex.needsUpdate = true;
  }
}

// Minimal tween / timer scheduler driven by game time.
export class Tweens {
  constructor() { this.items = []; }
  add(dur, fn, done, ease = easeInOut) { const it = { t: 0, dur, fn, done, ease }; this.items.push(it); fn(ease(0)); return it; }
  after(delay, done) { const it = { t: 0, dur: delay, fn: null, done, ease: null }; this.items.push(it); return it; }
  cancel(it) { const i = this.items.indexOf(it); if (i >= 0) this.items.splice(i, 1); }
  clear() { this.items.length = 0; }
  update(dt) {
    if (!this.items.length) return;
    const items = this.items.slice();
    for (const it of items) {
      if (!this.items.includes(it)) continue;      // cancelled or cleared by an earlier callback
      it.t += dt;
      const k = it.dur <= 0 ? 1 : Math.min(1, it.t / it.dur);
      if (it.fn) it.fn(it.ease(k));
      if (k >= 1) { this.cancel(it); if (it.done) it.done(); }
    }
  }
}

const _c1 = new THREE.Color(), _c2 = new THREE.Color(), _c3 = new THREE.Color();
let _stressInit = false;
// Stress colour: green -> sand -> red. Writes into `out`.
export function stressColor(ratio, out) {
  if (!_stressInit) { _c1.set(0x6fbf8f); _c2.set(0xf2cc5f); _c3.set(0xe5383b); _stressInit = true; }
  const r = clamp(ratio, 0, 1);
  if (r < 0.55) out.copy(_c1).lerp(_c2, r / 0.55);
  else out.copy(_c2).lerp(_c3, (r - 0.55) / 0.45);
  return out;
}
