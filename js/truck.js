// Procedural low-poly truck with a modelled cockpit (dashboard, live gauges, steering wheel,
// mirrors, windshield frame). Local axes: forward = -Z, up = +Y, right = +X. Origin on the
// ground, midway between the axles.
import * as THREE from '../vendor/three.module.min.js';
import { PAL, CSS } from './config.js';
import { Parts, vcMaterial, TextPlane, FONT, clamp, damp, roundRect } from './util.js';
import { WHEEL_R } from './physics.js';

function slopedBox(w, h, d, dropFront) {
  const g = new THREE.BoxGeometry(w, h, d);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) if (p.getZ(i) < 0 && p.getY(i) > 0) p.setY(i, p.getY(i) - dropFront);
  return g;
}

function setUV(geo, u0, u1, v0, v1) {
  const uv = geo.attributes.uv;
  // PlaneGeometry vertex order: (-x,+y) (+x,+y) (-x,-y) (+x,-y)
  uv.setXY(0, u0, v1); uv.setXY(1, u1, v1); uv.setXY(2, u0, v0); uv.setXY(3, u1, v0);
  uv.needsUpdate = true;
}

function drawCluster(ctx, W, H, d) {
  ctx.fillStyle = '#1d1f30'; roundRect(ctx, 0, 0, W, H, 26); ctx.fill();
  const dial = (cx, cy, r, frac, label, value, arcColors) => {
    const a0 = Math.PI * 0.8, a1 = Math.PI * 2.2;
    ctx.lineCap = 'round';
    ctx.lineWidth = r * 0.13;
    if (arcColors) {
      const n = 24;
      for (let i = 0; i < n; i++) {
        const k = i / (n - 1);
        ctx.strokeStyle = arcColors(k);
        ctx.beginPath(); ctx.arc(cx, cy, r, a0 + (a1 - a0) * (i / n), a0 + (a1 - a0) * ((i + 1.15) / n)); ctx.stroke();
      }
    } else {
      ctx.strokeStyle = '#4b4e6b';
      ctx.beginPath(); ctx.arc(cx, cy, r, a0, a1); ctx.stroke();
      ctx.strokeStyle = CSS.cream; ctx.lineWidth = r * 0.05;
      for (let i = 0; i <= 6; i++) {
        const a = a0 + (a1 - a0) * i / 6;
        ctx.beginPath(); ctx.moveTo(cx + Math.cos(a) * r * 0.78, cy + Math.sin(a) * r * 0.78); ctx.lineTo(cx + Math.cos(a) * r * 0.9, cy + Math.sin(a) * r * 0.9); ctx.stroke();
      }
    }
    const a = a0 + (a1 - a0) * clamp(frac, 0, 1);
    ctx.strokeStyle = CSS.terracotta; ctx.lineWidth = r * 0.09;
    ctx.beginPath(); ctx.moveTo(cx - Math.cos(a) * r * 0.12, cy - Math.sin(a) * r * 0.12); ctx.lineTo(cx + Math.cos(a) * r * 0.84, cy + Math.sin(a) * r * 0.84); ctx.stroke();
    ctx.fillStyle = CSS.cream; ctx.beginPath(); ctx.arc(cx, cy, r * 0.1, 0, 7); ctx.fill();
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.font = `800 ${Math.round(r * 0.42)}px ${FONT}`; ctx.fillText(value, cx, cy + r * 0.52);
    ctx.font = `600 ${Math.round(r * 0.2)}px ${FONT}`; ctx.fillStyle = CSS.muted; ctx.fillText(label, cx, cy + r * 0.86);
  };
  const r = H * 0.4;
  dial(W * 0.27, H * 0.47, r, d.kmh / 60, 'km/h', String(Math.round(d.kmh)));
  dial(W * 0.73, H * 0.47, r, d.stress, 'STRESS %', String(Math.round(d.stress * 100)),
    k => (k < 0.5 ? '#6fbf8f' : k < 0.8 ? '#f2cc5f' : '#e5383b'));
}

function drawDisplay(ctx, W, H, d) {
  ctx.fillStyle = '#1d1f30'; roundRect(ctx, 0, 0, W, H, 22); ctx.fill();
  ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
  // each line shrinks to fit the screen, so long text is never cut off
  const line = (txt, weight, size, y, color) => {
    ctx.fillStyle = color; ctx.font = `${weight} ${size}px ${FONT}`;
    const w = ctx.measureText(txt).width, max = W * 0.88;
    if (w > max) ctx.font = `${weight} ${size * max / w}px ${FONT}`;
    ctx.fillText(txt, W * 0.06, y);
  };
  line(d.title, 600, H * 0.13, H * 0.17, CSS.muted);
  line(d.line1, 800, H * 0.22, H * 0.45, d.warn ? CSS.red : CSS.cream);
  line(d.line2, 600, H * 0.14, H * 0.73, CSS.sand);
  line(d.hint, 500, H * 0.105, H * 0.9, CSS.muted);
}

export class Truck {
  constructor(spec, mirrorTexture) {
    this.spec = spec;
    const wb = spec.wb, zf = -wb / 2, zr = wb / 2;
    const C = spec.color;
    const zc0 = zf + 0.45, zc1 = zc0 + 1.8, zcm = (zc0 + zc1) / 2;
    this.group = new THREE.Group();
    this.body = new THREE.Group();
    this.group.add(this.body);
    const P = new Parts();

    // ---- chassis, hood, front ----
    P.box(1.0, 0.22, wb + 2.7, 0, 0.8, 0.15, PAL.navyDark);
    P.box(1.3, 0.5, 1.4, 0, 0.98, zf - 0.3, PAL.navyDark);
    P.add(slopedBox(2.2, 0.4, 1.55, 0.18), C, Parts.mat(0, 1.3, zf - 0.325));
    P.box(1.6, 0.34, 0.06, 0, 1.17, zf - 1.115, PAL.navyDark);
    for (let i = 0; i < 3; i++) P.box(1.5, 0.035, 0.03, 0, 1.07 + i * 0.1, zf - 1.15, PAL.cream);
    for (const s of [-1, 1]) P.box(0.26, 0.18, 0.06, s * 0.93, 1.27, zf - 1.12, 0xfff3c4);
    P.box(2.34, 0.24, 0.26, 0, 0.74, zf - 1.2, PAL.cream);
    for (const s of [-1, 1]) P.box(0.12, 0.3, 0.5, s * 1.05, 0.62, zcm, PAL.navyDark);   // steps

    // ---- cab shell ----
    P.box(2.2, 0.1, 1.8, 0, 0.9, zcm, PAL.navyDark);                      // floor
    P.box(2.2, 0.62, 0.1, 0, 1.22, zc0, C);                               // firewall
    // Open cab: low doors, thin pillars and a roll frame instead of a roof, so the driver can
    // see the bridge, the trusses and the sky all around.
    for (const s of [-1, 1]) {
      P.box(0.1, 0.62, 1.8, s * 1.1, 1.22, zcm, C);                       // door
      P.box(0.04, 0.56, 1.7, s * 1.03, 1.23, zcm, PAL.navy);              // door liner
      P.box(0.06, 0.04, 0.7, s * 1.0, 1.5, zcm + 0.2, PAL.navyDark);      // arm rest
      P.box(0.06, 1.2, 0.06, s * 1.07, 2.13, zc0 + 0.02, C);              // A pillar
      P.box(0.07, 1.2, 0.08, s * 1.07, 2.13, zc1 - 0.03, C);              // B pillar
      P.box(0.06, 0.06, 1.8, s * 1.07, 2.74, zcm, C);                     // top rail
    }
    P.box(2.2, 0.08, 0.08, 0, 2.74, zc0 + 0.02, C);                       // windshield header
    P.box(2.2, 0.08, 0.08, 0, 2.74, zc1 - 0.03, C);                       // rear bar
    P.box(2.2, 0.62, 0.1, 0, 1.22, zc1, C);                               // back wall
    P.box(2.24, 0.05, 0.12, 0, 2.8, zc0 + 0.02, PAL.cream);               // marker light bar
    for (let i = -2; i <= 2; i++) P.box(0.12, 0.06, 0.1, i * 0.42, 2.85, zc0 + 0.02, 0xffc857);

    // ---- dashboard (low, so the road is visible over it) ----
    P.box(2.1, 0.26, 0.5, 0, 1.4, zc0 + 0.3, PAL.navy);
    P.box(2.1, 0.03, 0.54, 0, 1.545, zc0 + 0.3, 0x50547a);
    P.box(2.1, 0.035, 0.025, 0, 1.532, zc0 + 0.565, PAL.cream);
    P.box(2.1, 0.4, 0.2, 0, 1.12, zc0 + 0.15, PAL.navyDark);
    P.box(0.6, 0.24, 0.2, -0.5, 1.67, zc0 + 0.35, PAL.navyDark);         // binnacle (behind the gauges)
    P.box(0.61, 0.025, 0.23, -0.5, 1.8, zc0 + 0.36, 0x50547a);            // its hood
    P.box(0.3, 0.09, 0.02, 0.42, 1.42, zc0 + 0.556, PAL.navyDark);        // radio
    for (let i = 0; i < 3; i++) P.cyl(0.018, 0.018, 0.02, 8, 0.33 + i * 0.09, 1.33, zc0 + 0.556, PAL.cream, Math.PI / 2);
    for (const x of [-0.95, 0.0, 0.95]) for (let i = 0; i < 2; i++) P.box(0.16, 0.012, 0.02, x, 1.46 + i * 0.03, zc0 + 0.556, PAL.navyDark);   // vents
    P.box(0.5, 0.16, 0.02, 0.6, 1.18, zc0 + 0.256, PAL.navy);             // glove box
    P.cyl(0.03, 0.03, 0.42, 6, -0.5, 1.57, zc0 + 0.6, PAL.navyDark, 0.85);     // steering column
    // seats
    for (const x of [-0.5, 0.5]) {
      P.box(0.58, 0.14, 0.56, x, 1.22, zc0 + 1.15, 0x50547a);
      P.box(0.58, 0.72, 0.14, x, 1.62, zc0 + 1.47, 0x50547a, -0.12);
      P.box(0.3, 0.2, 0.1, x, 2.1, zc0 + 1.54, 0x50547a);
      P.box(0.5, 0.3, 0.5, x, 1.02, zc0 + 1.15, PAL.navyDark);
    }
    // gear stick, rear-view mirror housing
    P.cyl(0.018, 0.018, 0.42, 6, 0.02, 1.15, zc0 + 0.78, PAL.cream, 0.25);
    P.box(0.07, 0.07, 0.07, 0.02, 1.37, zc0 + 0.83, PAL.terracotta);
    P.box(0.36, 0.11, 0.03, 0, 2.52, zc0 + 0.12, PAL.navyDark);
    P.box(0.03, 0.16, 0.03, 0, 2.63, zc0 + 0.08, PAL.navyDark);
    // side mirror arms + housings
    for (const s of [-1, 1]) {
      P.box(0.26, 0.025, 0.025, s * 1.21, 2.2, zc0 - 0.03, PAL.navyDark);
      P.box(0.26, 0.025, 0.025, s * 1.21, 2.0, zc0 - 0.03, PAL.navyDark);
      P.box(0.22, 0.36, 0.05, s * 1.42, 2.1, zc0 + 0.03, C, 0, s === -1 ? 0.35 : -0.6);
    }

    // ---- bed and cargo ----
    const zb0 = zc1 + 0.14, zb1 = zr + 1.4, Lb = zb1 - zb0, zbm = (zb0 + zb1) / 2;
    P.box(2.3, 0.14, Lb, 0, 1.12, zbm, PAL.wood);
    P.box(2.3, 0.95, 0.08, 0, 1.66, zb0 + 0.04, C);
    for (const s of [-1, 1]) P.box(0.2, 0.14, 0.05, s * 0.9, 0.98, zb1 + 0.02, PAL.red);
    P.box(2.3, 0.12, 0.1, 0, 0.72, zb1 + 0.03, PAL.navyDark);
    // (nothing on the truck is taller than 2.9 m: it has to pass under the top struts of a one-cell truss)
    P.cyl(0.06, 0.06, 1.7, 6, 0.98, 1.92, zc1 + 0.07, PAL.navyDark);
    P.cyl(0.075, 0.075, 0.2, 6, 0.98, 2.78, zc1 + 0.07, PAL.cream);
    P.cyl(0.26, 0.26, 0.9, 8, -0.86, 0.72, zc1 + 0.55, PAL.cream, Math.PI / 2);
    if (spec.cargo === 'crates') {
      P.box(0.9, 0.9, 0.9, -0.55, 1.64, zb0 + 0.75, PAL.wood);
      P.box(0.9, 0.9, 0.9, 0.5, 1.64, zb0 + 0.7, PAL.woodDark);
      P.box(0.8, 0.8, 0.8, -0.1, 1.59, zb0 + 1.75, PAL.sand);
      P.box(0.6, 0.6, 0.6, 0.1, 2.39, zb0 + 0.75, PAL.sand, 0, 0.5);
      for (const s of [-1, 1]) P.box(0.06, 0.4, Lb - 0.1, s * 1.12, 1.38, zbm, C);
      P.box(2.3, 0.4, 0.06, 0, 1.38, zb1 - 0.03, C);
    } else if (spec.cargo === 'box') {
      P.box(2.36, 1.7, Lb - 0.12, 0, 2.035, zbm + 0.06, PAL.cream);
      P.box(2.38, 0.26, Lb - 0.4, 0, 1.9, zbm + 0.06, PAL.terracotta);
      P.box(2.38, 0.07, Lb - 0.4, 0, 2.2, zbm + 0.06, PAL.navy);
    } else {
      for (const s of [-1, 1]) P.box(0.1, 0.85, Lb, s * 1.12, 1.6, zbm, C);
      P.box(2.3, 0.85, 0.1, 0, 1.6, zb1 - 0.05, C);
      P.add(new THREE.ConeGeometry(1.0, 0.95, 7), PAL.rockC, Parts.mat(0, 2.2, zbm, 0, 0.3, 0, 1.0, 1, Lb / 2.3));
      P.add(new THREE.ConeGeometry(0.7, 0.6, 6), PAL.rockB, Parts.mat(0.25, 2.0, zbm + Lb * 0.22, 0, 1.3, 0, 1.0, 1, 1.2));
      P.box(2.2, 0.5, Lb - 0.1, 0, 1.45, zbm, PAL.rockC);
    }
    const shell = new THREE.Mesh(P.build(), vcMaterial());
    shell.castShadow = shell.receiveShadow = true;
    this.body.add(shell);

    // ---- wheels ----
    const WP = new Parts();
    WP.cyl(WHEEL_R, WHEEL_R, 0.36, 14, 0, 0, 0, 0x26283a, 0, 0, Math.PI / 2);
    WP.cyl(0.3, 0.3, 0.385, 8, 0, 0, 0, PAL.cream, 0, 0, Math.PI / 2);
    WP.box(0.395, 0.5, 0.09, 0, 0, 0, 0xb9bdc9);
    WP.box(0.395, 0.09, 0.5, 0, 0, 0, 0xb9bdc9);
    const wheelGeo = WP.build();
    this.wheels = []; this.pivots = [];
    const axles = [[zf, true, 1], [zr, false, 1.45]];
    if (spec.cargo === 'gravel') axles.push([zr - 1.25, false, 1.45]);
    for (const [z, front, wide] of axles) {
      for (const s of [-1, 1]) {
        const pivot = new THREE.Group();
        pivot.position.set(s * (wide > 1 ? 0.87 : 0.95), WHEEL_R, z);
        const w = new THREE.Mesh(wheelGeo, vcMaterial());
        w.scale.x = wide;
        w.castShadow = true;
        pivot.add(w);
        this.group.add(pivot);
        this.wheels.push(w);
        if (front) this.pivots.push(pivot);
      }
    }

    // ---- steering wheel ----
    const SW = new Parts();
    SW.add(new THREE.TorusGeometry(0.23, 0.017, 6, 28), 0x2f3247);
    SW.box(0.2, 0.035, 0.02, -0.12, -0.035, 0, 0x2f3247, 0, 0, 0.3);
    SW.box(0.2, 0.035, 0.02, 0.12, -0.035, 0, 0x2f3247, 0, 0, -0.3);
    SW.box(0.035, 0.2, 0.02, 0, -0.12, 0, 0x2f3247);
    SW.box(0.05, 0.03, 0.036, 0, 0.23, 0, PAL.cream);                     // mark at the top of the rim, shows how far it is turned
    SW.cyl(0.055, 0.055, 0.035, 12, 0, -0.01, 0.01, PAL.terracotta, Math.PI / 2);
    this.steerGroup = new THREE.Group();
    this.steerGroup.position.set(-0.5, 1.72, zc0 + 0.73);         // the gauges show through its open upper half
    this.steerGroup.rotation.x = -0.5;
    this.steerWheel = new THREE.Mesh(SW.build(), vcMaterial());
    this.steerGroup.add(this.steerWheel);
    this.body.add(this.steerGroup);

    // ---- gauges ----
    this.cluster = new TextPlane(0.56, 0.19, drawCluster, 900);
    this.cluster.mesh.material.transparent = false; this.cluster.mesh.material.depthWrite = true;
    this.cluster.mesh.position.set(-0.5, 1.678, zc0 + 0.49);
    this.cluster.mesh.rotation.x = -0.25;
    this.body.add(this.cluster.mesh);
    this.display = new TextPlane(0.5, 0.22, drawDisplay, 1000);
    this.display.mesh.material.transparent = false; this.display.mesh.material.depthWrite = true;
    // (set back on the dash and close to the middle, so all of it is in view from the driver's seat)
    this.display.mesh.position.set(0.142, 1.69, zc0 + 0.2);
    this.display.mesh.scale.setScalar(0.8);
    this.display.mesh.rotation.set(-0.18, -0.5, 0, 'YXZ');
    this.body.add(this.display.mesh);
    const dispBack = new THREE.Mesh(new THREE.BoxGeometry(0.54, 0.26, 0.05), new THREE.MeshLambertMaterial({ color: PAL.navyDark }));
    dispBack.scale.set(0.8, 0.8, 1);
    dispBack.position.set(0.142, 1.69, zc0 + 0.2).add(new THREE.Vector3(0.014, -0.005, -0.03));
    dispBack.rotation.copy(this.display.mesh.rotation);
    this.body.add(dispBack);
    this.sideScreen = [this.display.mesh, dispBack];

    // ---- mirrors (share one low-res render target) ----
    this.mirrors = [];
    const mk = (w, h, x, y, z, ry, u0, u1) => {
      const geo = new THREE.PlaneGeometry(w, h);
      setUV(geo, u0, u1, 0.2, 0.95);
      const mat = mirrorTexture
        ? new THREE.MeshBasicMaterial({ map: mirrorTexture, fog: false })
        : new THREE.MeshBasicMaterial({ color: 0xbfd9e6, fog: false });
      const m = new THREE.Mesh(geo, mat);
      m.position.set(x, y, z); m.rotation.y = ry;
      this.body.add(m); this.mirrors.push(m);
    };
    mk(0.19, 0.32, -1.412, 2.1, zc0 + 0.062, 0.35, 1.0, 0.56);
    mk(0.19, 0.32, 1.405, 2.1, zc0 + 0.066, -0.6, 0.44, 0.0);
    mk(0.33, 0.09, 0, 2.52, zc0 + 0.137, 0, 0.78, 0.22);
    this.mirrorCam = new THREE.PerspectiveCamera(58, 2, 0.6, 600);
    this.mirrorCam.position.set(0, 2.5, zb1 + 0.4);
    this.mirrorCam.rotation.y = Math.PI;
    this.group.add(this.mirrorCam);

    // ---- water sheet on the windshield (shown after a splash) ----
    this.glass = new THREE.Mesh(new THREE.PlaneGeometry(2.08, 1.16), new THREE.ShaderMaterial({
      transparent: true, depthWrite: false, side: THREE.DoubleSide, fog: false,
      uniforms: { t: { value: 0 }, amt: { value: 0 } },
      vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: `
        varying vec2 vUv; uniform float t, amt;
        float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
        float noise(vec2 p){ vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
          return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y); }
        void main(){
          float n = 34.0;
          float col = floor(vUv.x * n), r = hash(vec2(col, 3.0));
          float y = fract(vUv.y * (0.7 + r) + t * (0.35 + r * 0.8) + r * 9.0);
          float streak = smoothstep(0.0, 0.55, y) * smoothstep(1.0, 0.8, y);
          float cx = abs(fract(vUv.x * n) - 0.5);
          float line = 1.0 - smoothstep(0.1 + 0.25 * r, 0.2 + 0.3 * r, cx);
          float sheet = noise(vec2(vUv.x * 5.0, vUv.y * 2.5 + t * 1.8));
          float a = amt * (0.1 + 0.55 * streak * line) + amt * amt * (0.25 + 0.45 * sheet);
          gl_FragColor = vec4(0.87, 0.96, 0.95, clamp(a, 0.0, 0.9));
          #include <colorspace_fragment>
        }`,
    }));
    this.glass.position.set(0, 2.13, zc0 + 0.03);
    this.glass.renderOrder = 4; this.glass.visible = false;
    this.body.add(this.glass);

    // ---- fuzzy dice ----
    this.dice = new THREE.Group();
    this.dice.position.set(0, 2.47, zc0 + 0.15);
    const DP = new Parts();
    DP.box(0.006, 0.17, 0.006, 0, -0.085, 0, PAL.cream);
    DP.box(0.07, 0.07, 0.07, -0.03, -0.2, 0, PAL.terracotta, 0.3, 0.4);
    DP.box(0.07, 0.07, 0.07, 0.04, -0.25, 0.01, PAL.cream, 0.2, 0.9, 0.3);
    this.dice.add(new THREE.Mesh(DP.build(), vcMaterial()));
    this.body.add(this.dice);
    this.diceA = 0; this.diceV = 0; this.diceB = 0; this.diceBV = 0;

    this.seatEye = new THREE.Vector3(-0.5, 2.15, zc0 + 1.15);
    this.exhaust = new THREE.Vector3(0.98, 2.93, zc1 + 0.07);
    this.length = wb + 2.7;
    this.phase = 0; this.thr = 0; this.acc = 0; this.wet = 0;
    this.shakeT = 0; this.gaugeT = 0; this.dispT = 0; this.lastSpeed = 0; this.squat = 0;
    this.steerVis = 0;
    this.setGauges(0, 0);
    this.setDisplay({ title: '', line1: '', line2: '', hint: '' });
  }

  setGauges(kmh, stress) { this.cluster.set(Math.round(kmh * 2) + ':' + Math.round(stress * 50), { kmh, stress }); }
  setDisplay(d) { this.display.set(d.title + d.line1 + d.line2 + d.hint + (d.warn ? '!' : ''), d); }

  // state: { speed (m/s), odo (m), steer (-1..1), throttle, running }
  update(dt, st) {
    this.shakeT += dt;
    // engine shake: applied to the body only, never to the camera
    // (a faint idle tremble; the phase is integrated so it stays smooth while the revs change)
    this.thr = damp(this.thr, st.throttle, 3, dt);
    const amp = st.running ? 0.0008 + 0.0007 * this.thr : 0;
    this.phase += (11 + Math.abs(st.speed) * 0.6) * dt;
    this.body.position.set(Math.sin(this.phase * 1.31) * amp * 0.5, Math.sin(this.phase) * amp, 0);
    const accRaw = dt > 0 ? (st.speed - this.lastSpeed) / dt : 0;
    this.lastSpeed = st.speed;
    this.acc = damp(this.acc, clamp(accRaw, -12, 12), 4, dt);
    const acc = this.acc;
    this.squat = damp(this.squat, clamp(acc * 0.0012, -0.005, 0.005), 3, dt);
    this.body.rotation.x = this.squat;
    // water running down the windshield after a splash
    if (this.wet > 0 || this.glass.visible) {
      this.wet = Math.max(0, this.wet - dt / 4.5);
      this.glass.visible = this.wet > 0.01;
      this.glass.material.uniforms.amt.value = this.wet;
      this.glass.material.uniforms.t.value = this.shakeT;
    }

    const spin = -st.odo / WHEEL_R;
    for (const w of this.wheels) w.rotation.x = spin;
    this.steerVis = damp(this.steerVis, st.steer, 12, dt);
    for (const p of this.pivots) p.rotation.y = -this.steerVis * 0.45;
    this.steerWheel.rotation.z = -this.steerVis * 1.9;

    // dice pendulum driven by acceleration and steering
    this.diceV += (-acc * 0.5 - this.diceA * 38 - this.diceV * 1.6) * dt;
    this.diceA = clamp(this.diceA + this.diceV * dt, -1.2, 1.2);
    this.diceBV += (-st.steer * Math.abs(st.speed) * 0.35 - this.diceB * 38 - this.diceBV * 1.6) * dt;
    this.diceB = clamp(this.diceB + this.diceBV * dt, -1.2, 1.2);
    this.dice.rotation.set(-this.diceA, 0, this.diceB);

    this.gaugeT -= dt;
    if (this.gaugeT <= 0) { this.gaugeT = 0.09; this.setGauges(Math.abs(st.speed) * 3.6, st.stress || 0); }
  }

  dispose() {
    const shared = vcMaterial();
    this.group.traverse(o => { if (o.geometry) o.geometry.dispose(); if (o.material && o.material !== shared) o.material.dispose(); });
    this.cluster.tex.dispose(); this.display.tex.dispose();
  }
}
