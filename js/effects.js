// Particles (one instanced mesh), water ripples, screen fade and comfort vignette.
import * as THREE from '../vendor/three.module.min.js';
import { WATER_Y, PAL } from './config.js';
import { clamp } from './util.js';
import { RICH } from './rich.js';

const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _p = new THREE.Vector3(), _s = new THREE.Vector3();
const _e = new THREE.Euler(), _c = new THREE.Color();

export class Particles {
  constructor(scene, cap = 1500) {
    this.cap = cap;
    this.mesh = new THREE.InstancedMesh(
      new THREE.BoxGeometry(1, 1, 1),
      new THREE.MeshLambertMaterial({ flatShading: true, emissive: 0x5a6468 }), cap);      // (a little own light: spray stays bright in the canyon's shade)
    this.mesh.frustumCulled = false;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.p = [];
    for (let i = 0; i < cap; i++) {
      this.p.push({ life: 0, max: 1, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, size: 0.1, g: 9.8, drag: 0, rx: 0, ry: 0, rs: 0, water: false, flat: 1, grow: 0 });
      this.mesh.setMatrixAt(i, _m.makeScale(0, 0, 0));
      this.mesh.setColorAt(i, _c.set(0xffffff));
    }
    this.next = 0;
    this.alive = 0;
    scene.add(this.mesh);
  }
  spawn(o) {
    const i = this.next; this.next = (this.next + 1) % this.cap;
    const p = this.p[i];
    p.life = p.max = o.life ?? 1;
    p.x = o.x; p.y = o.y; p.z = o.z;
    p.vx = o.vx ?? 0; p.vy = o.vy ?? 0; p.vz = o.vz ?? 0;
    p.size = o.size ?? 0.1; p.g = o.g ?? 9.8; p.drag = o.drag ?? 0;
    p.rx = Math.random() * 6; p.ry = Math.random() * 6; p.rs = (o.spin ?? 4) * (Math.random() - 0.5) * 2;
    p.water = !!o.water; p.flat = o.flat ?? 1; p.grow = o.grow ?? 0;
    this.mesh.setColorAt(i, _c.set(o.color ?? 0xffffff));
    this.mesh.instanceColor.needsUpdate = true;
  }
  // eye: camera position. Anything close to it is drawn smaller, so no block ever fills the view.
  update(dt, eye) {
    let alive = 0;
    for (let i = 0; i < this.cap; i++) {
      const p = this.p[i];
      if (p.life <= 0) continue;
      p.life -= dt;
      if (p.life <= 0 || (p.water && p.y < WATER_Y - 0.1 && p.vy < 0)) {
        p.life = 0;
        this.mesh.setMatrixAt(i, _m.makeScale(0, 0, 0));
        continue;
      }
      alive++;
      p.vy -= p.g * dt;
      if (p.drag) { const k = Math.max(0, 1 - p.drag * dt); p.vx *= k; p.vy *= k; p.vz *= k; }
      p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
      p.rx += p.rs * dt; p.ry += p.rs * 0.7 * dt;
      const k = p.life / p.max;
      let s = p.size * (1 + p.grow * (1 - k)) * Math.min(1, k * 3.5) * Math.min(1, (1 - k) * 12 + 0.2);
      if (eye) s *= clamp((Math.hypot(p.x - eye.x, p.y - eye.y, p.z - eye.z) - 0.7) / 4.5, 0, 1);
      _e.set(p.rx, p.ry, 0);
      _m.compose(_p.set(p.x, p.y, p.z), _q.setFromEuler(_e), _s.set(s, s * p.flat, s));
      this.mesh.setMatrixAt(i, _m);
    }
    if (alive || this.alive) this.mesh.instanceMatrix.needsUpdate = true;
    this.alive = alive;
  }

  // ---- presets ----
  splash(x, z, power = 1) {
    const n = Math.round(150 * clamp(power, 0.3, 1.3));
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, r = Math.random();
      const sp = (2 + Math.random() * 7.5) * power;
      this.spawn({
        x: x + Math.cos(a) * r * 1.6, y: WATER_Y + 0.1, z: z + Math.sin(a) * r * 1.6,
        vx: Math.cos(a) * sp * 0.55, vy: (5 + Math.random() * 10) * power, vz: Math.sin(a) * sp * 0.55,
        size: 0.14 + Math.random() * 0.3, life: 1.2 + Math.random() * 1.1, g: 11, water: true,
        color: Math.random() < 0.55 ? 0xffffff : (Math.random() < 0.5 ? 0xd7f4ee : PAL.waterLight),
      });
    }
  }
  // A tall curtain of water thrown up around the truck: fills the windshield in first person.
  wall(x, z, power = 1) {
    const n = Math.round(190 * power);
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, r = 1.3 + Math.random() * 2.6;
      const out = 0.4 + Math.random() * 1.6;
      this.spawn({
        x: x + Math.cos(a) * r * 1.5, y: WATER_Y + 0.1, z: z + Math.sin(a) * r * 0.9,
        vx: Math.cos(a) * out, vy: (8 + Math.random() * 11) * power, vz: Math.sin(a) * out,
        size: 0.22 + Math.random() * 0.5, life: 1.7 + Math.random() * 1.3, g: 12, water: true, spin: 3,
        color: Math.random() < 0.6 ? 0xffffff : (Math.random() < 0.5 ? 0xd7f4ee : PAL.waterLight),
      });
    }
  }
  // Churning water around the wreck after the impact.
  churn(x, z) {
    for (let i = 0; i < 5; i++) {
      const a = Math.random() * Math.PI * 2, r = 0.8 + Math.random() * 2.4;
      this.spawn({ x: x + Math.cos(a) * r * 1.4, y: WATER_Y + 0.05, z: z + Math.sin(a) * r,
        vx: Math.cos(a) * 0.8, vy: 2.5 + Math.random() * 4.5, vz: Math.sin(a) * 0.8,
        size: 0.12 + Math.random() * 0.22, life: 0.8 + Math.random() * 0.6, g: 11, water: true, color: Math.random() < 0.7 ? 0xffffff : 0xd7f4ee });
    }
  }
  plop(x, z) {
    for (let i = 0; i < 12; i++) {
      const a = Math.random() * Math.PI * 2, sp = 1 + Math.random() * 2;
      this.spawn({ x, y: WATER_Y + 0.05, z, vx: Math.cos(a) * sp, vy: 2 + Math.random() * 3.5, vz: Math.sin(a) * sp,
        size: 0.08 + Math.random() * 0.12, life: 0.7 + Math.random() * 0.4, g: 11, water: true, color: 0xffffff });
    }
  }
  dust(x, y, z, n = 6, color = 0xd9c4a5, spread = 1, grow = 1.6) {
    for (let i = 0; i < n; i++) {
      this.spawn({ x: x + (Math.random() - 0.5) * 0.5 * spread, y: y + Math.random() * 0.15, z: z + (Math.random() - 0.5) * 0.6 * spread,
        vx: (Math.random() - 0.5) * 1.6 * spread, vy: 0.5 + Math.random() * 1.1, vz: (Math.random() - 0.5) * 1.6 * spread,
        size: 0.1 + Math.random() * 0.16, life: 0.6 + Math.random() * 0.6, g: -0.4, drag: 2.2, color, grow, spin: 1.5 });
    }
  }
  sparks(x, y, z, n = 14, color = 0xfff0b3) {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, b = Math.random() * Math.PI - Math.PI / 2, sp = 2 + Math.random() * 5;
      this.spawn({ x, y, z: z + (Math.random() - 0.5) * 0.3,
        vx: Math.cos(a) * Math.cos(b) * sp, vy: Math.sin(b) * sp + 2, vz: Math.sin(a) * Math.cos(b) * sp,
        size: 0.05 + Math.random() * 0.08, life: 0.5 + Math.random() * 0.5, g: 9.8, color: Math.random() < 0.3 ? 0xffffff : color, spin: 12 });
    }
  }
  confetti(x, y, z, n = 120) {
    const cols = [PAL.terracotta, PAL.sand, PAL.sage, PAL.cream, 0x5fa8e0, 0xf28482];
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2, sp = 1.5 + Math.random() * 4.5;
      this.spawn({ x: x + (Math.random() - 0.5) * 3, y: y + Math.random() * 1.5, z: z + (Math.random() - 0.5) * 3,
        vx: Math.cos(a) * sp, vy: 4 + Math.random() * 6, vz: Math.sin(a) * sp,
        size: 0.1 + Math.random() * 0.1, life: 2.4 + Math.random() * 1.6, g: 3.2, drag: 1.3, flat: 0.15, spin: 9,
        color: cols[Math.floor(Math.random() * cols.length)] });
    }
  }
  smoke(x, y, z, vx = 0, vz = 0) {
    this.spawn({ x, y, z, vx: vx + (Math.random() - 0.5) * 0.3, vy: 1.1 + Math.random() * 0.5, vz: vz + (Math.random() - 0.5) * 0.3,
      size: 0.1 + Math.random() * 0.06, life: 0.9 + Math.random() * 0.5, g: -0.3, drag: 1.2, color: 0xcfcfd4, grow: 2.4, spin: 1 });
  }
}

// Expanding rings on the water: a thin, soft, broken line of foam (drawn in a shader so the line
// keeps the same width while the ring grows).
export class Ripples {
  constructor(scene, n = 12) {
    this.items = [];
    const geo = new THREE.PlaneGeometry(2, 2);
    geo.rotateX(-Math.PI / 2);
    for (let i = 0; i < n; i++) {
      const mesh = new THREE.Mesh(geo, new THREE.ShaderMaterial({
        transparent: true, depthWrite: false,
        uniforms: { R: { value: 1 }, op: { value: 0 }, seed: { value: 0 }, uNoise: RICH.u.uNoise },
        vertexShader: 'varying vec2 vP; uniform float R; void main(){ vP = position.xz * (R + 1.0); gl_Position = projectionMatrix * modelViewMatrix * vec4(vP.x, 0.0, vP.y, 1.0); }',
        fragmentShader: `
          varying vec2 vP; uniform float R, op, seed; uniform sampler2D uNoise;
          void main(){
            float r = length(vP), w = 0.16 + 0.03 * R;
            float n = texture2D(uNoise, vP * 0.11 + seed).b;
            float d = (r - R + (n - 0.5) * 0.7) / w;
            float a = exp(-d * d) + 0.35 * exp(-(d + 2.6) * (d + 2.6) * 0.5);     // the crest and a fainter wake inside it
            a *= 0.35 + 0.9 * smoothstep(0.38, 0.62, n);
            gl_FragColor = vec4(1.0, 1.0, 1.0, clamp(a, 0.0, 1.0) * op);
            #include <colorspace_fragment>
          }`,
      }));
      mesh.visible = false; mesh.renderOrder = 2; mesh.frustumCulled = false;
      scene.add(mesh);
      this.items.push({ mesh, t: 0, dur: 1, r: 1, delay: 0 });
    }
    this.next = 0;
  }
  add(x, z, r = 6, dur = 2.2, delay = 0) {
    const it = this.items[this.next]; this.next = (this.next + 1) % this.items.length;
    it.t = -delay; it.dur = dur; it.r = r;
    // (above the wave crests of the Rich water, close to the flat Classic water)
    it.mesh.position.set(x, WATER_Y + (RICH.on ? 0.3 : 0.14), z);
    it.mesh.material.uniforms.seed.value = Math.random();
    it.mesh.visible = false;
    it.active = true;
  }
  burst(x, z, power = 1) {
    this.add(x, z, 5 * power, 1.6, 0);
    this.add(x, z, 8 * power, 2.3, 0.25);
    this.add(x, z, 11 * power, 3.0, 0.55);
    this.add(x, z, 14 * power, 3.8, 0.95);
  }
  update(dt) {
    for (const it of this.items) {
      if (!it.active) continue;
      it.t += dt;
      if (it.t < 0) continue;
      const k = it.t / it.dur;
      if (k >= 1) { it.active = false; it.mesh.visible = false; continue; }
      it.mesh.visible = true;
      const s = 0.4 + it.r * (1 - Math.pow(1 - k, 2.2));
      it.mesh.material.uniforms.R.value = s;
      it.mesh.material.uniforms.op.value = 0.85 * (1 - k) * Math.min(1, k * 8);
    }
  }
}

// Full-view fade (for VR-friendly transitions) and an optional vignette. Both follow the camera.
export class ScreenFx {
  constructor(camera) {
    const fadeMat = new THREE.MeshBasicMaterial({ color: 0x1d1f30, transparent: true, opacity: 0, depthTest: false, depthWrite: false, fog: false, side: THREE.DoubleSide });
    this.fade = new THREE.Mesh(new THREE.SphereGeometry(0.4, 16, 10), fadeMat);
    this.fade.renderOrder = 1000; this.fade.visible = false; this.fade.frustumCulled = false;
    camera.add(this.fade);
    // short light flash (water hitting the cab)
    this.flash = new THREE.Mesh(new THREE.SphereGeometry(0.38, 16, 10),
      new THREE.MeshBasicMaterial({ color: 0xdff6f1, transparent: true, opacity: 0, depthTest: false, depthWrite: false, fog: false, side: THREE.DoubleSide }));
    this.flash.renderOrder = 998; this.flash.visible = false; this.flash.frustumCulled = false;
    camera.add(this.flash);
    this.flashNow = 0; this.flashRate = 2;

    const vigMat = new THREE.ShaderMaterial({
      transparent: true, depthTest: false, depthWrite: false,
      uniforms: { strength: { value: 0 } },
      vertexShader: 'varying vec2 vP; void main(){ vP = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: 'varying vec2 vP; uniform float strength; void main(){ float r = length(vP); float a = smoothstep(0.42, 0.95, r) * strength; gl_FragColor = vec4(0.07, 0.08, 0.13, a); }',
    });
    this.vig = new THREE.Mesh(new THREE.RingGeometry(0.4, 3.0, 40, 3), vigMat);
    this.vig.position.z = -0.9; this.vig.renderOrder = 999; this.vig.visible = false; this.vig.frustumCulled = false;
    camera.add(this.vig);
    this.vigTarget = 0; this.vigNow = 0;
    this.fadeNow = 0; this.fadeTarget = 0; this.fadeRate = 4;
  }
  doFlash(strength = 0.7, seconds = 0.5) { this.flashNow = Math.max(this.flashNow, strength); this.flashRate = strength / seconds; }
  setFade(target, seconds = 0.3) { this.fadeTarget = target; this.fadeRate = 1 / Math.max(0.01, seconds); }
  snapFade(v) { this.fadeNow = this.fadeTarget = v; }
  update(dt) {
    if (this.fadeNow !== this.fadeTarget) {
      const d = this.fadeTarget - this.fadeNow, step = this.fadeRate * dt;
      this.fadeNow = Math.abs(d) <= step ? this.fadeTarget : this.fadeNow + Math.sign(d) * step;
    }
    this.flashNow = Math.max(0, this.flashNow - this.flashRate * dt);
    this.flash.visible = this.flashNow > 0.004;
    this.flash.material.opacity = this.flashNow;
    this.fade.visible = this.fadeNow > 0.002;
    this.fade.material.opacity = this.fadeNow;
    this.vigNow += (this.vigTarget - this.vigNow) * Math.min(1, dt * 4);
    this.vig.visible = this.vigNow > 0.01;
    this.vig.material.uniforms.strength.value = this.vigNow;
  }
}
