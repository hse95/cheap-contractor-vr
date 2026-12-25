// Procedural scenery: sky, light, water, cliffs, roads, trees, platform. No asset files.
import * as THREE from '../vendor/three.module.min.js';
import { PAL, WATER_Y, BED_Y, DECK_W, GRID, K, CSS } from './config.js';
import { Parts, vcMaterial, rng, vnoise, smoothstep, lerp, canvasTexture, FONT } from './util.js';
import { START_X } from './physics.js';
import { RICH, enrich, richWaterMaterial, richWaterGeometry } from './rich.js';

export const SUN_DIR = new THREE.Vector3(0.72, 0.5, 0.48).normalize();
const FOG_NEAR = 70, FOG_FAR = 360;
const Z_END = 336;

// Materials shared by the static scenery. In Rich mode they add surface grain, cloud shadows and
// swaying trees (see rich.js); in Classic mode they are plain flat-shaded Lambert.
let _ground = null, _tree = null;
const groundMaterial = () => _ground || (_ground = enrich(new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true }), 'ground'));
const treeMaterial = () => _tree || (_tree = enrich(new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true }), 'tree'));

const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _p = new THREE.Vector3(), _s = new THREE.Vector3(), _c = new THREE.Color();

function bankFns(seed) {
  const flat = z => smoothstep(5.5, 13, Math.abs(z));
  const edgeX = z => -0.4 - flat(z) * (0.2 + 2.6 * vnoise(z * 0.11, 1.7, seed));
  const height = (x, z) => {
    const fromEdge = -x, az = Math.abs(z);
    const hills = 17 * Math.pow(vnoise(x * 0.017 + 3, z * 0.017, seed), 1.5) * smoothstep(12, 85, fromEdge) * smoothstep(6, 26, az);
    const bumps = 0.8 * vnoise(x * 0.2, z * 0.2, seed + 1) * smoothstep(2, 9, fromEdge) * smoothstep(4.5, 9, az);
    return hills + bumps;
  };
  // where the cliff face meets the water (left-bank coordinates), interpolated the way the cliff mesh is
  const nRow = Math.max(4, Math.round((2.4 - BED_Y) / 2.6)), ry = r => (BED_Y - 2.4) * r / nRow;
  const r0 = Math.floor((WATER_Y / (BED_Y - 2.4)) * nRow), t = (WATER_Y - ry(r0)) / (ry(r0 + 1) - ry(r0));
  const faceX = (z, r) => edgeX(z) + (r === 0 ? 0 : flat(z) * ((vnoise(z * 0.19 + 9, r * 2.3, seed) - 0.5) * 1.9 + (r / nRow) * 1.9));
  const footAt = z => faceX(z, r0) * (1 - t) + faceX(z, r0 + 1) * t;
  const footX = z => { const k = Math.floor((z + Z_END) / 6), z0 = -Z_END + k * 6, u = (z - z0) / 6; return footAt(z0) * (1 - u) + footAt(z0 + 6) * u; };
  return { flat, edgeX, height, footX };
}

// One river bank in "left bank" coordinates: land is x < 0, the cliff face is near x = 0.
function buildBank(seed) {
  const R = rng(seed * 977 + 13);
  const { flat, edgeX, height } = bankFns(seed);
  const P = new Parts();
  const zs = [];
  for (let z = -Z_END; z <= Z_END + 0.01; z += 6) zs.push(z);
  const cA = new THREE.Color(PAL.rockA), cB = new THREE.Color(PAL.rockB), cC = new THREE.Color(PAL.rockC);
  const gA = new THREE.Color(PAL.grassA), gB = new THREE.Color(PAL.grassB);
  const tmp = new THREE.Color();
  const shade = (c, k) => tmp.copy(c).multiplyScalar(k).clone();

  // cliff face
  const bottom = BED_Y - 2.4;
  const nRow = Math.max(4, Math.round(-bottom / 2.6));
  const rows = [];
  for (let r = 0; r <= nRow; r++) rows.push(bottom * r / nRow);
  const face = zs.map(z => rows.map((y, r) => {
    const x = edgeX(z) + (r === 0 ? 0 : flat(z) * ((vnoise(z * 0.19 + 9, r * 2.3, seed) - 0.5) * 1.9 + (y / bottom) * 1.9));
    return [x, y, z];
  }));
  const bands = [cA, cA, cB, cC];
  for (let k = 0; k < zs.length - 1; k++) {
    for (let r = 0; r < rows.length - 1; r++) {
      const a = face[k][r], b = face[k + 1][r], c = face[k + 1][r + 1], d = face[k][r + 1];
      const bi = Math.min(3, Math.floor(r * 4 / nRow));
      const base = R() < 0.25 ? bands[Math.min(3, bi + 1)] : bands[bi];
      P.tri(a, d, b, shade(base, 0.93 + R() * 0.12));
      P.tri(b, d, c, shade(base, 0.93 + R() * 0.12));
    }
  }

  // top surface
  const NC = 17;
  const top = zs.map((z, k) => {
    const col = [];
    for (let c = 0; c <= NC; c++) {
      let x, zz = z;
      if (c === 0) x = edgeX(z);
      else {
        x = edgeX(z) - 170 * Math.pow(c / NC, 1.7) + (R() - 0.5) * 2.2 * Math.min(1, c / 2);
        if (Math.abs(z) > 9 && k > 0 && k < zs.length - 1) zz = z + (R() - 0.5) * 2.6;
      }
      col.push([x, c === 0 ? 0 : height(x, zz), zz]);
    }
    return col;
  });
  for (let k = 0; k < zs.length - 1; k++) {
    for (let c = 0; c < NC; c++) {
      const a = top[k][c], b = top[k + 1][c], cc = top[k + 1][c + 1], d = top[k][c + 1];
      const n = vnoise(a[0] * 0.06, a[2] * 0.06, seed + 5);
      tmp.copy(gA).lerp(gB, n);
      if (c === 0) tmp.lerp(cA, 0.55);
      const hgt = (a[1] + cc[1]) * 0.5;
      if (hgt > 6) tmp.lerp(cB, smoothstep(6, 15, hgt) * 0.5);
      const c1 = tmp.clone().multiplyScalar(0.95 + R() * 0.1), c2 = tmp.clone().multiplyScalar(0.95 + R() * 0.1);
      P.tri(a, b, d, c1);
      P.tri(b, cc, d, c2);
    }
  }
  return P.build();
}

function checkerTexture() {
  const ct = canvasTexture(256, 40);
  const { ctx } = ct;
  ctx.fillStyle = CSS.cream; ctx.fillRect(0, 0, 256, 40);
  ctx.fillStyle = CSS.navyDark;
  for (let i = 0; i < 26; i++) for (let j = 0; j < 4; j++) if ((i + j) % 2 === 0) ctx.fillRect(i * 10, j * 10, 10, 10);
  ct.tex.magFilter = THREE.NearestFilter;
  ct.tex.needsUpdate = true;
  return ct.tex;
}

function signTexture() {
  const ct = canvasTexture(512, 300);
  const { ctx } = ct;
  ctx.fillStyle = CSS.sand; ctx.fillRect(0, 0, 512, 300);
  ctx.strokeStyle = CSS.navyDark; ctx.lineWidth = 14; ctx.strokeRect(14, 14, 484, 272);
  ctx.fillStyle = CSS.navyDark; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.font = `800 64px ${FONT}`; ctx.fillText('BRIDGE AHEAD', 256, 100);
  ctx.font = `600 36px ${FONT}`; ctx.fillText('built by the', 256, 175); ctx.fillText('lowest bidder', 256, 222);
  ct.tex.needsUpdate = true;
  return ct.tex;
}

export class World {
  constructor(scene, opts = {}) {
    this.scene = scene;
    this.time = 0;
    scene.fog = new THREE.Fog(PAL.fog, FOG_NEAR, FOG_FAR);
    scene.background = new THREE.Color(PAL.fog);

    // --- sky dome ---
    this.sky = new THREE.Mesh(
      new THREE.SphereGeometry(1200, 24, 14),
      new THREE.ShaderMaterial({
        side: THREE.BackSide, depthWrite: false, fog: false,
        uniforms: {
          top: { value: new THREE.Color(PAL.skyTop) }, mid: { value: new THREE.Color(PAL.skyMid) },
          hor: { value: new THREE.Color(PAL.fog) }, sunCol: { value: new THREE.Color(PAL.sun) },
          sunDir: { value: SUN_DIR },
          uRich: RICH.u.uRich, uTime: RICH.u.uTime, uNoise: RICH.u.uNoise,
        },
        vertexShader: 'varying vec3 vDir; void main(){ vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
        fragmentShader: `
          varying vec3 vDir; uniform vec3 top, mid, hor, sunCol, sunDir; uniform float uRich, uTime; uniform sampler2D uNoise;
          void main(){
            vec3 d = normalize(vDir);
            float h = d.y;
            vec3 c = mix(hor, mid, smoothstep(0.0, 0.22, h));
            c = mix(c, top, smoothstep(0.16, 0.85, h));
            float s = max(dot(d, sunDir), 0.0);
            vec3 sunGlow = sunCol * (pow(s, 900.0) * 1.6 + pow(s, 14.0) * 0.16 + pow(s, 3.0) * 0.05);
            if (uRich > 0.5) {
              // rich: a pale haze band on the horizon, a deeper zenith, thin high cloud and a sharper sun
              c = mix(c, vec3(1.0, 0.985, 0.95), exp(-max(h, 0.0) * 11.0) * 0.22);
              c *= mix(vec3(1.0), vec3(0.7, 0.84, 1.0), smoothstep(0.12, 0.9, h) * 0.62);
              vec2 cu = d.xz / (max(d.y, 0.0) + 0.14) * 0.055 + vec2(uTime * 0.0012, uTime * 0.0004);
              float ci = texture2D(uNoise, cu).a * 0.62 + texture2D(uNoise, cu * 2.9 + 0.31).b * 0.38;
              c = mix(c, vec3(1.0), smoothstep(0.54, 0.8, ci) * 0.34 * smoothstep(0.05, 0.34, h));
              sunGlow = sunCol * (smoothstep(0.99955, 0.99985, s) * 2.6 + pow(s, 220.0) * 0.5 + pow(s, 12.0) * 0.2 + pow(s, 3.0) * 0.06);
            }
            c += sunGlow;
            gl_FragColor = vec4(c, 1.0);
            #include <tonemapping_fragment>
            #include <colorspace_fragment>
          }`,
      }));
    this.sky.frustumCulled = false; this.sky.renderOrder = -10;
    scene.add(this.sky);

    // --- lights ---
    this.hemi = new THREE.HemisphereLight(0xe6f2ff, 0xd9b98f, 1.75);
    scene.add(this.hemi);
    this.sun = new THREE.DirectionalLight(0xfff0d4, 2.5);
    scene.add(this.sun); scene.add(this.sun.target);
    this.shadows = !!opts.shadows;
    if (this.shadows) {
      const s = this.sun.shadow;
      this.sun.castShadow = true;
      s.mapSize.set(2048, 2048);
      s.bias = -0.0012; s.normalBias = 0.07;
      s.camera.near = 25; s.camera.far = 165;
    }

    // --- water ---
    // (both water meshes are sized to the level in setLevel)
    this.fogU = { near: { value: FOG_NEAR }, far: { value: FOG_FAR } };
    this.waterMat = new THREE.ShaderMaterial({
      uniforms: {
        t: { value: 0 }, deep: { value: new THREE.Color(PAL.waterDeep) }, light: { value: new THREE.Color(PAL.waterLight) },
        fogColor: { value: new THREE.Color(PAL.fog) }, sunDir: { value: SUN_DIR },
        fogNear: this.fogU.near, fogFar: this.fogU.far,
      },
      vertexShader: `
        uniform float t; varying vec3 vW;
        float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        void main(){
          vec4 w = modelMatrix * vec4(position, 1.0);
          float ph = hash(w.xz) * 6.2831;
          w.y += sin(t * 1.25 + ph) * 0.17 + sin(t * 0.6 + w.z * 0.12) * 0.07;
          vW = w.xyz;
          gl_Position = projectionMatrix * viewMatrix * w;
        }`,
      fragmentShader: `
        uniform vec3 deep, light, fogColor, sunDir; uniform float fogNear, fogFar; varying vec3 vW;
        void main(){
          vec3 n = normalize(cross(dFdx(vW), dFdy(vW)));
          if (n.y < 0.0) n = -n;
          float k = clamp(0.45 + (n.x * 0.8 + n.z * 0.6) * 5.5, 0.0, 1.0);
          vec3 col = mix(deep, light, k * 0.8);
          vec3 v = normalize(cameraPosition - vW);
          float spec = pow(max(dot(reflect(-sunDir, n), v), 0.0), 70.0);
          col += vec3(1.0, 0.97, 0.9) * spec * 0.55;
          float fres = pow(1.0 - max(dot(n, v), 0.0), 3.0);
          col = mix(col, fogColor, fres * 0.3);
          float f = smoothstep(fogNear, fogFar, distance(cameraPosition, vW));
          col = mix(col, fogColor, f);
          gl_FragColor = vec4(col, 1.0);
          #include <colorspace_fragment>
        }`,
    });
    this.water = new THREE.Mesh(new THREE.BufferGeometry(), this.waterMat);
    this.water.frustumCulled = false;
    scene.add(this.water);
    this.waterRich = new THREE.Mesh(new THREE.BufferGeometry(), richWaterMaterial(this.fogU));
    this.waterRich.frustumCulled = false; this.waterRich.visible = false;
    scene.add(this.waterRich);

    // river bed (dark, only seen through nothing; keeps the far ends closed)
    // --- distant mountains ---
    {
      const R = rng(4242), P = new Parts();
      const far = new THREE.Color(0xc8d6dc), near = new THREE.Color(0xa9bcc6);
      for (let i = 0; i < 54; i++) {
        const a = (i / 54) * Math.PI * 2 + R() * 0.08;
        const ring = i % 2;
        const rad = ring ? 430 + R() * 60 : 520 + R() * 80;
        const h = (ring ? 55 : 95) + R() * 75;
        const w = 70 + R() * 70;
        const col = (ring ? near : far).clone().multiplyScalar(0.96 + R() * 0.08);
        P.add(new THREE.ConeGeometry(w, h, 5 + Math.floor(R() * 2), 1), col,
          Parts.mat(Math.cos(a) * rad + 20, h / 2 - 12, Math.sin(a) * rad, 0, R() * 3));
      }
      const mat = enrich(new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true, fog: false }), 'far');
      this.mountains = new THREE.Mesh(P.build(), mat);
      scene.add(this.mountains);
    }

    // --- clouds ---
    {
      const R = rng(77);
      const n = 14, per = 4;
      this.clouds = new THREE.InstancedMesh(
        new THREE.IcosahedronGeometry(1, 0),
        new THREE.MeshLambertMaterial({ color: 0xffffff, flatShading: true, fog: false, emissive: 0x8f9aa6 }), n * per);
      this.cloudData = [];
      for (let i = 0; i < n; i++) {
        const a = R() * Math.PI * 2, rad = 150 + R() * 260;
        const cx = Math.cos(a) * rad, cz = Math.sin(a) * rad, cy = 75 + R() * 55, s = 9 + R() * 10;
        for (let j = 0; j < per; j++) {
          this.cloudData.push({ x: cx + (j - 1.5) * s * 0.9 + R() * 4, y: cy + R() * 3, z: cz + (R() - 0.5) * s, sx: s * (0.7 + R() * 0.6), sy: s * (0.32 + R() * 0.2), sz: s * (0.6 + R() * 0.5), ry: R() * 3 });
        }
      }
      this.clouds.frustumCulled = false;
      scene.add(this.clouds);
      this.updateClouds(0);
    }

    this.levelGroup = null;
    this.checker = checkerTexture();
    this.signTex = signTexture();
  }

  updateClouds(t) {
    const drift = (t * 1.2) % 900;
    for (let i = 0; i < this.cloudData.length; i++) {
      const c = this.cloudData[i];
      let x = c.x + drift; if (x > 450) x -= 900;
      _m.compose(_p.set(x, c.y, c.z), _q.setFromAxisAngle(_s.set(0, 1, 0), c.ry), _s.set(c.sx, c.sy, c.sz));
      this.clouds.setMatrixAt(i, _m);
    }
    this.clouds.instanceMatrix.needsUpdate = true;
  }

  // Build everything that depends on the level (gap width, pier, platform distance).
  setLevel(level, index) {
    if (this.levelGroup) {
      this.scene.remove(this.levelGroup);
      const shared = [vcMaterial(), groundMaterial(), treeMaterial()];
      this.levelGroup.traverse(o => { if (o.geometry) o.geometry.dispose(); if (o.material && !shared.includes(o.material)) o.material.dispose(); });
    }
    const g = this.levelGroup = new THREE.Group();
    const gap = level.gap;
    const seedL = 11 + index * 2, seedR = 12 + index * 2;
    const bankMat = enrich(new THREE.MeshLambertMaterial({ vertexColors: true, flatShading: true, side: THREE.DoubleSide }), 'ground');

    // water, sized to this river: from behind one cliff foot to behind the other
    {
      const x0 = -14, x1 = gap + 14;
      const wg = new THREE.PlaneGeometry(x1 - x0, Z_END * 2, Math.round((x1 - x0) / 4), 168);
      wg.rotateX(-Math.PI / 2);
      wg.translate((x0 + x1) / 2, WATER_Y, 0);
      this.water.geometry.dispose(); this.water.geometry = wg;
      const fl = bankFns(seedL).footX, fr = bankFns(seedR).footX;
      this.waterRich.geometry.dispose();
      this.waterRich.geometry = richWaterGeometry(x0, x1, Z_END, (x, z) => Math.min(x - fl(z), gap - fr(z) - x));
      RICH.u.uGap.value = gap;
      RICH.u.uPier.value.set(level.pier ? level.pier[0] * GRID : 0, 0, level.pier ? 1 : 0);
    }
    const left = new THREE.Mesh(buildBank(seedL), bankMat);
    const right = new THREE.Mesh(buildBank(seedR), bankMat);
    right.scale.x = -1; right.position.x = gap;
    left.receiveShadow = right.receiveShadow = true;
    g.add(left, right);

    const P = new Parts();
    const hw = DECK_W / 2;
    // abutments, roads, rails for both banks (s = +1 left bank, -1 right bank mirrored)
    for (const s of [1, -1]) {
      const X = x => (s === 1 ? x : gap - x);
      const ah = 2 * GRID + 1.6;                      // tall enough to carry the lower anchors
      P.box(2.6, ah, 7.2, X(-1.3), 0.02 - ah / 2, 0, PAL.concrete);
      P.box(2.9, 0.3, 7.6, X(-1.35), -0.13, 0, 0xcfc9ba);
      P.box(150, 0.05, DECK_W - 0.5, X(-75), 0.03, 0, PAL.road);
      for (const z of [-1, 1]) P.box(150, 0.02, 0.12, X(-75), 0.062, z * (hw - 0.55), PAL.roadLine);
      for (let x = -3; x > -150; x -= 4.5) P.box(2, 0.02, 0.14, X(x), 0.062, 0, PAL.sand);
      // guard rails
      for (const z of [-1, 1]) {
        for (let x = -1.2; x > -40; x -= 3.2) P.box(0.14, 0.75, 0.14, X(x), 0.38, z * (hw + 0.05), PAL.cream);
        P.box(39.4, 0.16, 0.06, X(-20.6), 0.62, z * (hw + 0.05), 0xb9bdc9);
      }
      // anchors: bearing blocks on the abutment face
      for (const [ai, aj] of level.anchors) {
        const ax = ai * GRID;
        if ((s === 1 && ax !== 0) || (s === -1 && ax !== gap)) continue;
        for (const z of [-1, 1]) {
          P.box(0.5, 0.56, 0.62, X(-0.13), aj * GRID - 0.02, z * hw, PAL.navy);
          P.box(0.2, 0.2, 0.7, X(0.06), aj * GRID, z * hw, PAL.terracotta);
        }
      }
    }
    // start line and finish gate
    P.box(0.35, 0.02, DECK_W - 0.6, START_X + 1.9, 0.064, 0, PAL.roadLine);
    const fx = gap + 6;
    for (const z of [-1, 1]) {
      P.cyl(0.09, 0.11, 5.4, 6, fx, 2.7, z * (hw + 0.55), PAL.cream);
      P.box(0.5, 0.25, 0.5, fx, 0.12, z * (hw + 0.55), PAL.navy);
      P.box(0.05, 0.36, 0.5, fx + 0.05, 5.2, z * (hw + 0.55) + z * 0.3, PAL.terracotta);
    }
    // roadside sign near the bridge entrance
    P.cyl(0.06, 0.06, 2.3, 6, -12.5, 1.15, hw + 1.25, PAL.cream);

    // pier rock in the river
    if (level.pier) {
      const px = level.pier[0] * GRID, top = level.pier[1] * GRID;
      const h = top - 0.35 - (BED_Y - 0.6);
      const rock = new THREE.CylinderGeometry(1, 1.9, h, 7, 3);
      const pos = rock.attributes.position;
      const R = rng(99);
      // (vertices that share a position get the same jitter, so the rock has no open seam)
      const jit = new Map();
      for (let i = 0; i < pos.count; i++) {
        const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
        if (Math.abs(y) > h / 2 - 0.01) continue;
        const k = `${x.toFixed(3)},${y.toFixed(3)},${z.toFixed(3)}`.replace(/-0\.000/g, '0.000');
        if (!jit.has(k)) jit.set(k, [1 + (R() - 0.5) * 0.3, 1 + (R() - 0.5) * 0.3]);
        const [jx, jz] = jit.get(k);
        pos.setX(i, x * jx); pos.setZ(i, z * jz);
      }
      P.add(rock, PAL.rockB, Parts.mat(px, BED_Y - 0.6 + h / 2, 0, 0, 0.3, 0, 1.7, 1, 3.5));
      P.box(2.5, 0.4, DECK_W + 1.7, px, top - 0.2, 0, PAL.concrete);
      for (const z of [-1, 1]) { P.box(0.6, 0.3, 0.6, px, top + 0.02, z * hw, PAL.navy); P.box(0.22, 0.22, 0.7, px, top + 0.12, z * hw, PAL.terracotta); }
    }

    // viewing platform for build mode
    const D = this.platformZ(level);
    this.platform = new THREE.Vector3(gap / 2, 0, D);
    {
      const px = gap / 2;
      P.box(3.6, 0.14, 3.6, px, -0.07, D, PAL.wood);
      for (let i = -1; i <= 1; i++) P.box(0.04, 0.142, 3.6, px + i * 0.9, -0.068, D, PAL.woodDark);
      for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
        P.cyl(0.11, 0.14, -BED_Y + 0.4, 6, px + sx * 1.55, BED_Y / 2 - 0.1, D + sz * 1.55, PAL.woodDark);
      }
      for (const sx of [-1, 1]) {
        P.box(0.08, 1.0, 0.08, px + sx * 1.72, 0.5, D + 1.72, PAL.woodDark);
        P.box(0.08, 1.0, 0.08, px + sx * 1.72, 0.5, D - 0.2, PAL.woodDark);
        P.box(0.06, 0.08, 2.0, px + sx * 1.72, 1.0, D + 0.76, PAL.wood);
        P.box(0.1, 0.1, 4.2, px + sx * 1.55, -3.4, D, PAL.woodDark, 0.9);
        P.box(0.1, 0.1, 4.2, px + sx * 1.55, -8.6, D, PAL.woodDark, -0.9);
      }
      P.box(3.5, 0.08, 0.06, px, 1.0, D + 1.72, PAL.wood);
      P.box(4.4, 0.1, 0.1, px, -3.4, D + 1.55, PAL.woodDark, 0, 0, 0.75);
      P.box(4.4, 0.1, 0.1, px, -8.6, D - 1.55, PAL.woodDark, 0, 0, -0.75);
    }
    const stat = new THREE.Mesh(P.build(), groundMaterial());
    stat.receiveShadow = true; stat.castShadow = this.shadows;
    g.add(stat);

    // finish banner + sign (textured)
    const banner = new THREE.Mesh(new THREE.PlaneGeometry(DECK_W + 1.1, 0.9), new THREE.MeshLambertMaterial({ map: this.checker, side: THREE.DoubleSide }));
    banner.position.set(fx, 4.85, 0); banner.rotation.y = -Math.PI / 2;
    g.add(banner);
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(1.9, 1.1), new THREE.MeshLambertMaterial({ map: this.signTex, side: THREE.DoubleSide }));
    sign.position.set(-12.5, 2.35, hw + 1.25); sign.rotation.y = -Math.PI / 2 + 0.35;
    g.add(sign);

    // trees and rocks (instanced)
    {
      const R = rng(500 + index);
      const nT = 210;
      const fp = new Parts();
      fp.add(new THREE.ConeGeometry(1.25, 2.4, 6), PAL.treeA, Parts.mat(0, 2.2, 0));
      fp.add(new THREE.ConeGeometry(0.95, 2.0, 6), PAL.treeB, Parts.mat(0, 3.5, 0, 0, 0.5));
      fp.add(new THREE.ConeGeometry(0.6, 1.5, 6), PAL.treeA, Parts.mat(0, 4.6, 0));
      const foliage = new THREE.InstancedMesh(fp.build(), treeMaterial(), nT);
      const trunks = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.16, 0.22, 1.6, 5), enrich(new THREE.MeshLambertMaterial({ color: PAL.trunk, flatShading: true }), 'ground'), nT);
      const fL = bankFns(seedL), fR = bankFns(seedR);
      let n = 0, guard = 0;
      while (n < nT && guard++ < 4000) {
        const side = R() < 0.5 ? 1 : -1;
        const z = (R() - 0.5) * 2 * (R() < 0.6 ? 70 : 240);
        if (Math.abs(z) < 7.5) continue;
        const f = side === 1 ? fL : fR;
        const xl = f.edgeX(z) - 2.5 - Math.pow(R(), 1.6) * 110;
        if (Math.abs(z) < this.platformZ(level) + 6 && xl > -46 * K) continue;   // keep the bridge area clear for the cameras
        const y = f.height(xl, z);
        const x = side === 1 ? xl : gap - xl;
        const sc = 0.75 + R() * 0.95;
        _q.setFromAxisAngle(_s.set(0, 1, 0), R() * 6.28);
        _m.compose(_p.set(x, y - 0.25, z), _q, _s.set(sc, sc * (0.9 + R() * 0.35), sc));
        foliage.setMatrixAt(n, _m); trunks.setMatrixAt(n, _m.compose(_p.set(x, y + 0.5 * sc, z), _q, _s.set(sc, sc, sc)));
        const k = 0.85 + R() * 0.3;
        foliage.setColorAt(n, _c.setRGB(k, k * (0.96 + R() * 0.08), k * 0.95));
        n++;
      }
      foliage.count = trunks.count = n;
      foliage.castShadow = trunks.castShadow = false;
      g.add(foliage, trunks);

      const nR = 46;
      const rocks = new THREE.InstancedMesh(new THREE.DodecahedronGeometry(1, 0), enrich(new THREE.MeshLambertMaterial({ flatShading: true }), 'ground'), nR);
      for (let i = 0; i < nR; i++) {
        const inRiver = i < 16;
        let x, y, z;
        const side = R() < 0.5 ? 1 : -1;
        const f = side === 1 ? fL : fR;
        z = (R() - 0.5) * (inRiver ? 260 : 150);
        if (Math.abs(z) < (inRiver ? 14 : 7)) z = Math.sign(z || 1) * (Math.abs(z) + (inRiver ? 16 : 9));
        if (inRiver) { const xl = 1.2 + R() * 2.2; x = side === 1 ? xl : gap - xl; y = WATER_Y - 0.2 + R() * 0.3; }
        else { const xl = f.edgeX(z) - 1.5 - R() * 50; x = side === 1 ? xl : gap - xl; y = f.height(xl, z) + 0.1; }
        const sc = inRiver ? 0.9 + R() * 1.5 : 0.35 + R() * 0.9;
        _q.setFromEuler(new THREE.Euler(R() * 3, R() * 3, R() * 3));
        rocks.setMatrixAt(i, _m.compose(_p.set(x, y, z), _q, _s.set(sc * (0.8 + R() * 0.5), sc * 0.7, sc)));
        rocks.setColorAt(i, _c.set(R() < 0.5 ? PAL.rockB : PAL.rockC).multiplyScalar(0.9 + R() * 0.2));
      }
      g.add(rocks);

      // grass tufts near the road and along the cliff tops (Rich mode only): one instanced mesh
      {
        const nG = 7000;
        // one tuft: five thin blades leaning outward
        const bl = [];
        for (let b = 0; b < 5; b++) {
          const a = b * 1.2566 + 0.4, r = 0.05 + 0.03 * (b % 2), h = 0.26 + 0.07 * ((b * 3) % 4), ca = Math.cos(a), sa = Math.sin(a);
          bl.push(ca * r - sa * 0.022, 0, sa * r + ca * 0.022, ca * r + sa * 0.022, 0, sa * r - ca * 0.022, ca * (r + h * 0.45), h, sa * (r + h * 0.45));
        }
        const gg = new THREE.BufferGeometry();
        gg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(bl), 3));
        // normals point up, so the blades take the same light as the ground they stand on
        gg.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(bl.length).map((v, i) => (i % 3 === 1 ? 1 : 0)), 3));
        const grass = new THREE.InstancedMesh(gg, enrich(new THREE.MeshLambertMaterial({ side: THREE.DoubleSide }), 'grass'), nG);
        const ga = new THREE.Color(PAL.grassA), gb = new THREE.Color(PAL.grassB);
        let k = 0, tries = 0;
        while (k < nG && tries++ < 20000) {
          const side = R() < 0.5 ? 1 : -1, f = side === 1 ? fL : fR;
          const z = (R() - 0.5) * 2 * 40;
          if (Math.abs(z) < hw + 0.7) continue;                       // not on the road
          const xl = f.edgeX(z) - 0.6 - Math.pow(R(), 1.7) * 46;
          const y = f.height(xl, z);
          if (y > 9) continue;
          const sc = 0.75 + R() * 0.8;
          _q.setFromAxisAngle(_s.set(0, 1, 0), R() * 6.28);
          grass.setMatrixAt(k, _m.compose(_p.set(side === 1 ? xl : gap - xl, y - 0.03, z), _q, _s.set(sc, sc * (0.8 + R() * 0.6), sc)));
          grass.setColorAt(k, _c.copy(ga).lerp(gb, vnoise(xl * 0.06, z * 0.06, (side === 1 ? seedL : seedR) + 5)).multiplyScalar(0.84 + R() * 0.2));
          k++;
        }
        this.grassN = k;
        grass.count = this.lite ? k >> 1 : k;
        grass.visible = RICH.on;
        this.grass = grass;
        g.add(grass);
      }
    }

    this.scene.add(g);

    // light follows the level centre
    this.sun.target.position.set(gap / 2, -2, 0);
    this.sun.position.copy(this.sun.target.position).addScaledVector(SUN_DIR, 90);
    if (this.shadows) {
      const c = this.sun.shadow.camera, half = gap / 2 + 26;
      c.left = -half; c.right = half; c.top = 30; c.bottom = -30;
      c.updateProjectionMatrix();
    }
    return g;
  }

  // Cheaper Rich look for a headset that cannot keep up (see quality.js).
  setLite(on) {
    RICH.u.uLite.value = on ? 1 : 0;
    this.lite = on;
    if (this.grass) this.grass.count = on ? this.grassN >> 1 : this.grassN;
  }

  // Switch between the Classic and the Rich look. Nothing is rebuilt: the shaders read one uniform.
  setRich(on) {
    RICH.on = on;
    RICH.u.uRich.value = on ? 1 : 0;
    this.water.visible = !on; this.waterRich.visible = on;
    if (this.grass) this.grass.visible = on;
    // a little more haze, and light balanced for the filmic tone curve
    this.scene.fog.near = this.fogU.near.value = on ? 62 : FOG_NEAR;
    this.scene.fog.far = this.fogU.far.value = on ? 340 : FOG_FAR;
    this.hemi.intensity = on ? 1.7 : 1.75;
    this.sun.intensity = on ? 3.0 : 2.5;
  }

  platformZ(level) { return 13.5 * K + level.gap * 0.36; }

  update(dt, cameraWorldPos) {
    this.time += dt;
    this.waterMat.uniforms.t.value = this.time;
    RICH.u.uTime.value = this.time;
    this.sky.position.copy(cameraWorldPos);
    if ((this._cf = (this._cf || 0) + 1) % 30 === 0) this.updateClouds(this.time);
  }
}
