// Cheap Contractor VR - game flow: title -> build -> drive -> result.
// Runs in WebXR (Quest 3 browser) and on desktop with mouse + keyboard.
import * as THREE from 'three';
import { LEVELS, PAL, CSS, GRID, K, GRID_MAX_J, DECK_W, WATER_Y, MAT, FAIL_LINES, WIN_LINES, VERSION } from './config.js';
import { TrussSim, START_X } from './physics.js';
import { World } from './world.js';
import { BridgeView, braceModel, drawBraces, braceGrow, braceFresh, BRACE_T } from './bridge3d.js';
import { Builder } from './builder.js';
import { Truck } from './truck.js';
import { Input } from './input.js';
import { UI, Panel, Button, text, ICONS } from './ui.js';
import { AudioSys } from './audio.js';
import { Particles, Ripples, ScreenFx } from './effects.js';
import { Tweens, TextPlane, FONT, clamp, damp, money, stressColor, easeInOut, roundRect, canvasTexture } from './util.js';
import { strongDesign, weakDesign } from './designs.js';
import { runSelfTest } from './testhook.js';

const params = new URLSearchParams(location.search);
const TEST = params.has('test');
const MANUAL = params.has('manual') || TEST;      // tests step the game themselves
const isQuest = /OculusBrowser|Quest|Pico/i.test(navigator.userAgent);
const lowPower = isQuest || /Android|iPhone|iPad/i.test(navigator.userAgent);
const SHADOWS = params.has('shadows') ? params.get('shadows') !== '0' : !lowPower;   // ?shadows=1 forces them on a headset
const MIRRORS = params.get('mirrors') !== '0';

const store = {
  get(k, d) { try { const v = localStorage.getItem('ccvr.' + k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem('ccvr.' + k, JSON.stringify(v)); } catch (e) { /* private mode */ } },
};

// ---------- renderer, scene, camera ----------
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance', preserveDrawingBuffer: MANUAL });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.xr.enabled = true;
renderer.xr.setReferenceSpaceType('local-floor');
if (renderer.xr.setFoveation) renderer.xr.setFoveation(1);
if (SHADOWS) { renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap; }
document.getElementById('app').appendChild(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(68, window.innerWidth / window.innerHeight, 0.08, 2600);
const rig = new THREE.Group();
rig.add(camera);
scene.add(rig);
camera.position.set(0, 1.6, 0);

const audio = new AudioSys();
const input = new Input(renderer, camera, rig);
const world = new World(scene, { shadows: SHADOWS });
const view = new BridgeView(scene, SHADOWS);
const particles = new Particles(scene);
const ripples = new Ripples(scene);
const fx = new ScreenFx(camera);
const tweens = new Tweens();
const ui = new UI(audio);
const builder = new Builder(scene, view, audio, particles);
const mirrorRT = MIRRORS ? new THREE.WebGLRenderTarget(512, 256, { depthBuffer: true }) : null;

const settings = {
  music: store.get('music', true),
  vignette: store.get('vignette', true),
  tilt: store.get('tilt', true),
  rich: false,                       // set by applyGraphics
};
audio.musicOn = settings.music;
input.tiltSteer = settings.tilt;
input.anyGesture = () => audio.start();

// ---------- game state ----------
const game = {
  state: 'boot', view: 'platform', camMode: 'cockpit',
  levelIndex: clamp(store.get('level', 0), 0, LEVELS.length - 1), level: null,
  sim: null, truck: null, psi: 0, z: 0, steer: 0, throttle: 0, autopilot: false,
  extrude: 0, time: 0, stateT: 0, sunkT: 0, holdBack: 0, revT: 0,
  success: false, panelShown: false, failCam: new THREE.Vector3(), wreckX: 0, strut: [], frame: 0,
  scrapeT: 0, creakT: 0, smokeT: 0, dustT: 0, lastCost: 0, churnT: 0, failLookX: 0, failLookY: 0, xrLocal: false,
  brace: null, braceT: 99, braceStage: 0, braceRun: false,
};
const _v1 = new THREE.Vector3(), _v2 = new THREE.Vector3(), _v3 = new THREE.Vector3();
const _q1 = new THREE.Quaternion(), _e1 = new THREE.Euler(), _c1 = new THREE.Color(), _m4 = new THREE.Matrix4();
const Y = new THREE.Vector3(0, 1, 0), X = new THREE.Vector3(1, 0, 0);
const debrisColor = new THREE.Color(0x8f8a86), jointColor = new THREE.Color(0xf4f1de), anchorColor = new THREE.Color(PAL.terracotta);

// ---------- player placement (VR rig) ----------
const player = {
  calib: new THREE.Vector3(0, 1.6, 0), yawOff: 0, mode: 'floor',
  headYaw() {
    _v1.set(0, 0, -1).applyQuaternion(camera.quaternion);
    return Math.atan2(-_v1.x, -_v1.z);
  },
  // Put the player's head (or feet) at a world target, facing `yaw`, wherever they stand in their room.
  place(target, yaw, mode) {
    this.calib.copy(camera.position);
    this.yawOff = -this.headYaw();
    this.mode = mode;
    this.apply(target, yaw);
  },
  // pitch (about the truck's side axis) is only used while the truck is falling
  apply(target, yaw, pitch = 0) {
    if (pitch) {
      rig.quaternion.setFromAxisAngle(Y, yaw).multiply(_q1.setFromAxisAngle(X, pitch)).multiply(_q1.setFromAxisAngle(Y, this.yawOff));
    } else rig.rotation.set(0, yaw + this.yawOff, 0);
    _v1.copy(this.calib).applyQuaternion(rig.quaternion);
    // (in the seated 'local' fallback space the origin is at head height, not on the floor)
    if (this.mode === 'floor') rig.position.set(target.x - _v1.x, target.y + (game.xrLocal ? 1.6 : 0), target.z - _v1.z);
    else rig.position.copy(target).sub(_v1);
  },
};

const cam = {
  blendT: 1, blendDur: 1, fromPos: new THREE.Vector3(), fromQuat: new THREE.Quaternion(),
  pos: new THREE.Vector3(), quat: new THREE.Quaternion(), seat: new THREE.Vector3(), seatInit: false,
  chase: new THREE.Vector3(), chaseLook: new THREE.Vector3(), chaseInit: false, lookYaw: 0, lookPitch: 0,
};
function startBlend(dur) {
  camera.getWorldPosition(cam.fromPos); camera.getWorldQuaternion(cam.fromQuat);
  cam.blendT = 0; cam.blendDur = dur;
}
const presenting = () => renderer.xr.isPresenting;
const truckYaw = () => -Math.PI / 2 - game.psi;

function seatWorld(out) {
  const t = game.truck;
  return out.copy(t.seatEye).applyMatrix4(t.group.matrixWorld);
}

function placeXR() {
  if (!presenting()) return;
  if (game.view === 'platform') {
    player.place(world.platform, 0, 'floor');
    placeToolbar();
  }
  else if (game.view === 'cockpit') { game.truck.group.updateMatrixWorld(true); seatWorld(cam.seat); cam.seatInit = true; player.place(cam.seat, truckYaw(), 'head'); }
  else {
    const dx = game.failLookX - game.failCam.x, dz = 0 - game.failCam.z;
    player.place(game.failCam, Math.atan2(-dx, -dz), 'head');
  }
}

// Change viewpoint: fade in VR (comfortable), smooth camera move on desktop.
function setView(v, blend = 1.2, then) {
  if (presenting()) {
    fx.setFade(1, 0.28);
    tweens.after(0.3, () => { game.view = v; placeXR(); fx.setFade(0, 0.45); if (then) then(); });
  } else {
    startBlend(blend);
    game.view = v;
    if (then) then();
  }
}

// ---------- UI panels ----------
const hud = {
  hint: document.getElementById('hint'), vr: document.getElementById('btn-vr'), music: document.getElementById('btn-music'),
  cam: document.getElementById('btn-cam'), overlay: document.getElementById('overlay'), gfx: document.getElementById('btn-gfx'),
};

function onOff(b) { return b ? 'On' : 'Off'; }

// Title
const titlePanel = ui.add(new Panel({
  w: 1.7, h: 1.14,
  drawFn(ctx, W, H, ppm) {
    text(ctx, 'CHEAP', W * 0.5 - ppm * 0.02, H * 0.135, ppm * 0.13, CSS.cream, 800);
    text(ctx, 'CONTRACTOR', W * 0.5 - ppm * 0.08, H * 0.25, ppm * 0.13, CSS.cream, 800);
    ctx.fillStyle = CSS.terracotta;
    roundRect(ctx, W * 0.5 + ppm * 0.4, H * 0.25 - ppm * 0.058, ppm * 0.2, ppm * 0.11, ppm * 0.025); ctx.fill();
    text(ctx, 'VR', W * 0.5 + ppm * 0.5, H * 0.25 + 2, ppm * 0.075, CSS.cream, 800);
    text(ctx, 'Build it cheap. Drive it yourself.', W * 0.5, H * 0.35, ppm * 0.048, CSS.sand, 500);
    text(ctx, 'LEVEL', W * 0.5 - ppm * 0.42, H * 0.675, ppm * 0.04, CSS.muted, 700);
    text(ctx, 'Created by Dr. Sam Smith', W * 0.5, H * 0.945, ppm * 0.034, CSS.muted, 500);
  },
}));
const startBtn = titlePanel.addButton(new Button({ w: 0.62, h: 0.19, label: 'Start', bg: CSS.terracotta, fg: CSS.cream, size: 0.07, icon: ICONS.play, onClick: () => startBuild(game.levelIndex) }), 0, 0.03);
const levelBtns = LEVELS.map((L, i) => titlePanel.addButton(new Button({
  w: 0.16, h: 0.13, label: String(i + 1), size: 0.055, bg: CSS.navy, fg: CSS.cream,
  onClick: () => { setLevel(i); refreshTitle(); },
}), -0.2 + i * 0.19, -0.2));
// options: two rows of two, text large enough to read in a headset
const optMusic = titlePanel.addButton(new Button({ w: 0.7, h: 0.088, size: 0.04, bg: CSS.navy, fg: CSS.cream, onClick: () => toggleMusic() }), -0.365, -0.326);
const optVig = titlePanel.addButton(new Button({ w: 0.7, h: 0.088, size: 0.04, bg: CSS.navy, fg: CSS.cream, onClick: () => { settings.vignette = !settings.vignette; store.set('vignette', settings.vignette); refreshTitle(); } }), 0.365, -0.326);
const optTilt = titlePanel.addButton(new Button({ w: 0.7, h: 0.088, size: 0.04, bg: CSS.navy, fg: CSS.cream, onClick: () => { settings.tilt = !settings.tilt; input.tiltSteer = settings.tilt; store.set('tilt', settings.tilt); refreshTitle(); } }), -0.365, -0.424);
const optGfx = titlePanel.addButton(new Button({ w: 0.7, h: 0.088, size: 0.04, bg: CSS.navy, fg: CSS.cream, onClick: () => toggleGraphics() }), 0.365, -0.424);
scene.add(titlePanel);
function refreshTitle() {
  levelBtns.forEach((b, i) => b.set({ active: i === game.levelIndex, bg: i === game.levelIndex ? CSS.cream : CSS.navy, fg: i === game.levelIndex ? CSS.navyDark : CSS.cream }));
  optMusic.set({ label: 'Music: ' + onOff(settings.music) });
  optVig.set({ label: 'Vignette: ' + onOff(settings.vignette) });
  optTilt.set({ label: 'Tilt steer: ' + onOff(settings.tilt) });
  optGfx.set({ label: 'Graphics: ' + (settings.rich ? 'Rich' : 'Classic') });
  hud.music.textContent = 'Music: ' + onOff(settings.music);
  hud.gfx.textContent = 'Graphics: ' + (settings.rich ? 'Rich' : 'Classic');
}
// Graphics: Classic is the flat low-poly look. Rich adds moving water with reflections and foam,
// surface grain, cloud shadows, haze, swaying trees and grass, and softer highlights.
// The choice is kept separately for VR (Rich by default) and a flat screen (Classic by default).
const gfxKey = () => (presenting() ? 'gfx.vr' : 'gfx.desk');
function applyGraphics() {
  const forced = params.get('gfx');
  const on = forced ? forced === 'rich' : !!store.get(gfxKey(), presenting());
  settings.rich = on;
  world.setRich(on);
  // (the neutral curve keeps the palette's colours and only rolls off the brightest highlights)
  renderer.toneMapping = on ? THREE.NeutralToneMapping : THREE.NoToneMapping;
  renderer.toneMappingExposure = 1.0;
  refreshTitle();
}
function toggleGraphics() { store.set(gfxKey(), !settings.rich); applyGraphics(); }

function toggleMusic() {
  settings.music = !settings.music; store.set('music', settings.music);
  audio.setMusic(settings.music); refreshTitle(); refreshToolbar();
}

// Build toolbar
const toolbar = ui.add(new Panel({
  w: 2.06, h: 0.36,
  drawFn(ctx, W, H, ppm, d) {
    if (!d) return;
    text(ctx, d.left, ppm * 0.06, H * 0.19, ppm * 0.04, CSS.cream, 700, 'left');
    text(ctx, d.right, W - ppm * 0.06, H * 0.19, ppm * 0.04, d.low ? CSS.red : CSS.sand, 700, 'right');
    // budget bar
    const x = ppm * 0.06, w = W - ppm * 0.12, y = H * 0.325, h = ppm * 0.014;
    ctx.fillStyle = 'rgba(255,255,255,0.14)'; roundRect(ctx, x, y, w, h, h / 2); ctx.fill();
    ctx.fillStyle = d.low ? CSS.red : CSS.sage; roundRect(ctx, x, y, Math.max(h, w * d.frac), h, h / 2); ctx.fill();
  },
}));
const by = -0.065;
const toolBtns = {
  road: toolbar.addButton(new Button({ w: 0.27, h: 0.15, label: 'Road', sub: `$${MAT.road.cost}/m`, icon: ICONS.road, onClick: () => setTool('road') }), -0.86, by),
  steel: toolbar.addButton(new Button({ w: 0.27, h: 0.15, label: 'Steel', sub: `$${MAT.steel.cost}/m`, icon: ICONS.beam, onClick: () => setTool('steel') }), -0.575, by),
  delete: toolbar.addButton(new Button({ w: 0.27, h: 0.15, label: 'Delete', sub: 'pick one', icon: ICONS.trash, onClick: () => setTool('delete') }), -0.29, by),
};
toolbar.addButton(new Button({ w: 0.22, h: 0.15, label: 'Undo', size: 0.036, icon: ICONS.undo, bg: CSS.navy, fg: CSS.cream, onClick: () => builder.undo() }), -0.015, by);
toolbar.addButton(new Button({ w: 0.17, h: 0.15, label: 'Clear', size: 0.036, bg: CSS.navy, fg: CSS.cream, onClick: () => builder.clear() }), 0.19, by);
toolbar.addButton(new Button({ w: 0.17, h: 0.15, label: 'Menu', size: 0.036, bg: CSS.navy, fg: CSS.cream, onClick: () => gotoTitle() }), 0.37, by);
const musicBtn = toolbar.addButton(new Button({ w: 0.17, h: 0.15, label: 'Music', sub: 'On', size: 0.036, bg: CSS.navy, fg: CSS.cream, onClick: () => toggleMusic() }), 0.55, by);
const tryBtn = toolbar.addButton(new Button({ w: 0.34, h: 0.17, label: 'Try it', size: 0.058, bg: CSS.terracotta, fg: CSS.cream, icon: ICONS.play, onClick: () => tryIt() }), 0.83, by);
// Grab bar under the console: hold the trigger (or the mouse button) on it and drag to put the
// console anywhere. It stays at the distance it was grabbed at and always turns to face you.
// The thumbstick of the grabbing hand pulls it closer or pushes it away. The home button puts it back.
// (under the console in VR, like a window grab bar; above it on a flat screen, where the console
// sits at the bottom edge of the view)
const TB_HANDLE = 0.224;
let tbHandleY = TB_HANDLE;
const tbKey = () => (presenting() ? 'toolbar.vr' : 'toolbar.desk');
const grabBtn = toolbar.addButton(new Button({ w: 0.62, h: 0.064, label: '', bg: 'rgba(244,241,222,0.95)', fg: CSS.navy, size: 0.05, icon: ICONS.grip, drag: true }), 0, TB_HANDLE);
const homeBtn = toolbar.addButton(new Button({ w: 0.1, h: 0.064, label: '', bg: CSS.navy, fg: CSS.cream, size: 0.05, icon: ICONS.home, onClick: () => { store.set(tbKey(), null); placeToolbar(); } }), 0.4, TB_HANDLE);
homeBtn.mesh.visible = false;
grabBtn.onDrag = (p, g) => {
  const c = input.xr.find(c => c.ptr === p);
  if (c && Math.abs(c.stickY) > 0.25) g.dist = clamp(g.dist * (1 + c.stickY * 0.03), 0.35, 8);
  _v1.copy(p.origin).addScaledVector(p.dir, g.dist);             // where the grab bar goes
  camera.getWorldPosition(_v2);
  toolbar.quaternion.setFromRotationMatrix(_m4.lookAt(_v2, _v1, Y));   // face the player
  _v3.set(0, -tbHandleY * toolbar.scale.y, 0).applyQuaternion(toolbar.quaternion);
  toolbar.position.copy(_v1).add(_v3);
};
grabBtn.onDragEnd = () => {
  const p = world.platform, t = toolbar;
  store.set(tbKey(), { p: [t.position.x - p.x, t.position.y, t.position.z - p.z], q: t.quaternion.toArray() });
  homeBtn.mesh.visible = true;
};
// Default place: in front of the platform, below eye level. A saved place (per display type) wins.
function placeToolbar() {
  tbHandleY = presenting() ? -TB_HANDLE : TB_HANDLE;
  grabBtn.mesh.position.y = homeBtn.mesh.position.y = tbHandleY;
  const p = world.platform, c = store.get(tbKey(), null);
  const ok = c && Array.isArray(c.p) && Array.isArray(c.q) && c.p.concat(c.q).every(Number.isFinite) && Math.hypot(c.p[0], c.p[2]) < 12 && Math.abs(c.p[1]) < 8;
  if (ok) { toolbar.position.set(p.x + c.p[0], c.p[1], p.z + c.p[2]); toolbar.quaternion.fromArray(c.q).normalize(); }
  else {
    // about 35 degrees below eye level, standing or seated
    toolbar.position.set(p.x, presenting() ? clamp(camera.position.y - 0.8, 0.3, 1.0) : 0.8, p.z - 1.15);
    toolbar.rotation.set(-0.61, 0, 0);
  }
  homeBtn.mesh.visible = !!ok;
}
toolbar.rotation.x = -0.61;
toolbar.visible = false;
scene.add(toolbar);
function setTool(t) {
  builder.setTool(t);
  for (const k in toolBtns) toolBtns[k].set({ active: k === t });
}
function refreshToolbar() {
  const L = game.level;
  if (!L) return;
  const left = L.budget - builder.cost;
  toolbar.redraw({
    left: `Level ${game.levelIndex + 1}  ·  ${L.name}  ·  ${L.truck.name} ${(L.truck.mass / 1000).toFixed(1)} t`,
    right: `Spent ${money(builder.cost)} of ${money(L.budget)}`,
    frac: clamp(builder.cost / L.budget, 0, 1), low: left < L.budget * 0.08,
  });
  musicBtn.set({ sub: onOff(settings.music) });
}
builder.onChange = () => {
  refreshToolbar();
  if (game.state === 'build' && game.level) store.set('design.' + game.levelIndex, builder.getDesign());
};

// Result panel
let resultData = null;
const resultPanel = ui.add(new Panel({
  w: 1.3, h: 0.86,
  drawFn(ctx, W, H, ppm, d) {
    if (!d) return;
    text(ctx, d.title, W / 2, H * 0.14, ppm * 0.12, d.success ? CSS.sage : CSS.terracotta, 800);
    text(ctx, d.line, W / 2, H * 0.285, ppm * 0.044, CSS.sand, 500);
    d.rows.forEach(([k, v, col], i) => {
      const y = H * (0.42 + i * 0.095);
      text(ctx, k, W * 0.14, y, ppm * 0.044, CSS.muted, 600, 'left');
      text(ctx, v, W * 0.86, y, ppm * 0.05, col || CSS.cream, 800, 'right');
    });
  },
}));
const resBtns = [0, 1, 2].map(i => resultPanel.addButton(new Button({ w: 0.36, h: 0.14, size: 0.042 }), -0.4 + i * 0.4, -0.31));
resultPanel.traverse(o => { if (o.material) { o.material.depthTest = false; o.renderOrder += 30; } });
resultPanel.visible = false;
scene.add(resultPanel);

function showResult(success) {
  const L = game.level, sim = game.sim;
  const cost = builder.cost;
  const last = game.levelIndex === LEVELS.length - 1;
  const pick = a => a[Math.floor(Math.random() * a.length)];
  resultData = {
    success,
    title: success ? 'DELIVERED' : 'FAILED',
    line: success ? pick(WIN_LINES) : pick(FAIL_LINES),
    rows: [
      ['Bridge cost', money(cost)],
      [success ? 'Under budget by' : 'Money in the river', success ? money(L.budget - cost) : money(cost), success ? CSS.sage : CSS.terracotta],
      // (a bridge that held never reached 100%: that is the breaking point)
      ['Max stress', Math.min(success ? 99 : 100, Math.round(sim.maxRatio * 100)) + '%', sim.maxRatio > 0.85 ? CSS.terracotta : CSS.cream],
      [success ? 'Members used' : 'Members broken', success ? String(builder.members.length) : String(sim.brokenCount)],
    ],
  };
  resultPanel.redraw(resultData);
  const defs = success
    ? [[last ? 'Play again' : 'Next level', CSS.terracotta, CSS.cream, () => nextLevel()], ['Rebuild', CSS.cream, CSS.navyDark, () => rebuild()], ['Menu', CSS.navy, CSS.cream, () => gotoTitle()]]
    : [['Rebuild', CSS.terracotta, CSS.cream, () => rebuild()], ['Retry', CSS.cream, CSS.navyDark, () => retry()], ['Menu', CSS.navy, CSS.cream, () => gotoTitle()]];
  defs.forEach(([label, bg, fg, fn], i) => { resBtns[i].set({ label, bg, fg }); resBtns[i].onClick = fn; });
  placeResultPanel(true);
  resultPanel.show();
  game.panelShown = true;
}
function placeResultPanel(first) {
  camera.getWorldPosition(_v1);
  const side = resultData && !resultData.success ? 1 : 0;
  if (presenting()) {
    if (!first) return;                     // world-fixed in VR
    camera.getWorldDirection(_v2);
    const yaw = Math.atan2(-_v2.x, -_v2.z) - side * 0.5;
    resultPanel.position.set(_v1.x - Math.sin(yaw) * 2.3, _v1.y + 0.05 + side * 0.25, _v1.z - Math.cos(yaw) * 2.3);
    resultPanel.rotation.set(0, yaw, 0);
  } else {
    camera.getWorldQuaternion(_q1);
    const aspect = camera.aspect;
    _v2.set(side * Math.min(1.05, 0.62 * aspect), 0.05, -2.35).applyQuaternion(_q1);
    resultPanel.position.copy(_v1).add(_v2);
    resultPanel.quaternion.copy(_q1);
  }
}

// ---------- level / flow ----------
let blobTex = null;
function setLevel(i) {
  game.levelIndex = i; game.level = LEVELS[i];
  store.set('level', i);
  world.setLevel(game.level, i);
  builder.title = `LEVEL ${i + 1}  ·  ${game.level.name.toUpperCase()}`;
  builder.setLevel(game.level, store.get('design.' + i, null));
  if (game.truck) { scene.remove(game.truck.group); game.truck.dispose(); }
  game.truck = new Truck(game.level.truck, mirrorRT ? mirrorRT.texture : null);
  scene.add(game.truck.group);
  game.truckShadow = null;
  if (!SHADOWS) {
    // No shadow maps on a headset: a soft dark patch under the truck keeps it on the ground.
    if (!blobTex) {
      const ct = canvasTexture(64, 64), g = ct.ctx.createRadialGradient(32, 32, 4, 32, 32, 31);
      g.addColorStop(0, 'rgba(0,0,0,0.5)'); g.addColorStop(0.6, 'rgba(0,0,0,0.3)'); g.addColorStop(1, 'rgba(0,0,0,0)');
      ct.ctx.fillStyle = g; ct.ctx.fillRect(0, 0, 64, 64); ct.tex.needsUpdate = true;
      blobTex = ct.tex;
    }
    const sh = new THREE.Mesh(new THREE.PlaneGeometry(3.5, game.truck.length + 1.8),
      new THREE.MeshBasicMaterial({ map: blobTex, transparent: true, depthWrite: false, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }));
    sh.rotation.x = -Math.PI / 2; sh.position.y = 0.075; sh.renderOrder = 1;
    game.truck.group.add(sh);
    game.truckShadow = sh;
  }
  game.sim = null; game.psi = 0; game.z = 0;
  poseTruck();
  game.truckTop = new THREE.Box3().setFromObject(game.truck.group).max.y;      // overall height (the truck stands on y = 0 here)
  const p = world.platform;
  titlePanel.position.set(p.x, 1.72, p.z - 2.4);
  placeToolbar();
  refreshToolbar();
  placeXR();
}

function clearRun() {
  tweens.clear();
  stageBoard.mesh.visible = false; game.braceT = 99; game.braceRun = false;
  game.sim = null; game.psi = 0; game.z = 0; game.steer = 0; game.throttle = 0;
  game.panelShown = false; resultPanel.hide(); fx.snapFade(fx.fadeNow); fx.setFade(0, 0.4);
  audio.setEngine(0, 0, false);
  poseTruck();
}

function gotoTitle() {
  clearRun();
  game.state = 'title'; game.stateT = 0;
  builder.show(false); toolbar.hide();
  // coming back from the truck on a flat screen, the panel waits until the camera has flown back
  if (game.view !== 'platform' && !presenting()) { titlePanel.hide(); tweens.after(1.35, () => { if (game.state === 'title') titlePanel.show(); }); }
  else titlePanel.show();
  refreshTitle();
  game.extrude = 1;
  setView('platform', 1.4);
  setHint('title');
}

function startBuild(i) {
  if (i !== game.levelIndex || !game.level) setLevel(i);
  clearRun();
  game.autopilot = false;
  game.state = 'build'; game.stateT = 0;
  titlePanel.hide();
  builder.show(true);
  builder.baseHint = presenting()
    ? 'Trigger: drag from a joint to a grid point.  Grip: delete.  B / Y: undo.'
    : 'Drag from a joint to a grid point.  Right-click deletes.';
  toolbar.show(); setTool(builder.tool === 'delete' ? 'road' : builder.tool); refreshToolbar();
  tweens.add(0.5, k => { game.extrude = Math.min(game.extrude, 1 - k); });
  setView('platform', 1.3);
  setHint('build');
}

// ---------- 2D -> 3D caption ----------
// A board above the bridge says what is being added while the flat drawing becomes a 3D bridge.
const stageBoard = new TextPlane(14, 2.5, (ctx, W, H, d) => {
  ctx.textBaseline = 'middle'; ctx.textAlign = 'center';
  ctx.fillStyle = 'rgba(43,45,66,0.9)'; roundRect(ctx, 0, 0, W, H, H * 0.16); ctx.fill();
  ctx.fillStyle = CSS.sand; ctx.font = `800 ${H * 0.2}px ${FONT}`;
  ctx.fillText(`FROM 2D TO 3D   ${d.step} / ${d.of}`, W / 2, H * 0.22);
  ctx.fillStyle = CSS.cream; ctx.font = `800 ${H * 0.25}px ${FONT}`;
  ctx.fillText(d.title, W / 2, H * 0.52);
  ctx.fillStyle = CSS.muted; ctx.font = `600 ${H * 0.15}px ${FONT}`;
  ctx.fillText(d.sub, W / 2, H * 0.81);
}, 110);
stageBoard.mesh.renderOrder = 9; stageBoard.mesh.visible = false;
scene.add(stageBoard.mesh);
function stageCaption(stage) {
  const m = game.brace || builder.braceCache().model;
  const of = m.overhead ? 4 : 2;            // a bridge with nothing above the road has no overhead stages
  const S = [
    ['Two trusses', `Your drawing is copied ${DECK_W} m apart and the road goes between the two.`],
    ['Floor beams and bottom lateral bracing', m.below ? 'Cross beams under the deck, X bracing and cross frames below it.' : 'Cross beams under every deck joint, with X bracing between them.'],
    ['Top struts and top lateral bracing', 'Cross beams and X bracing tie the two top chords together.'],
    ['Portal and sway bracing', 'Knee braces under the top struts keep the trusses upright.'],
  ];
  const [title, sub] = S[stage];
  if (stage === 0) {
    // seen from the platform: above the drawing
    const g = game.level.gap, s = clamp(g / 15, 2.2, 4.2);
    stageBoard.mesh.scale.setScalar(s);
    stageBoard.mesh.position.set(g / 2, (GRID_MAX_J + 0.6) * GRID + 0.2 * s, DECK_W / 2);
    stageBoard.mesh.rotation.set(0, 0, 0);
  } else {
    // seen from the driver's seat: over the bridge entrance, facing the truck
    stageBoard.mesh.scale.setScalar(0.5);
    stageBoard.mesh.position.set(1.2, GRID + 1.2, 0);
    stageBoard.mesh.rotation.set(0, -Math.PI / 2, 0);
  }
  stageBoard.set(stage + title + sub + of, { step: stage + 1, of, title, sub });
  if (game.truck) {
    const short = [['Two trusses', 'with the road between them'], ['Floor beams', 'and bracing under the deck'], ['Top struts', 'and top lateral bracing'], ['Knee braces', 'portal and sway bracing']][stage];
    game.truck.setDisplay({ title: `FROM 2D TO 3D  ·  ${stage + 1} / ${of}`, line1: short[0], line2: short[1], hint: stage ? 'Press the gas to skip' : '' });
  }
  stageBoard.mesh.visible = true;
  game.braceStage = stage;
  if (!presenting()) hud.hint.textContent = `From 2D to 3D (${stage + 1} / ${of})\n${title}` + (stage ? '\nW: skip' : '');
}

// End of the 2D -> 3D sequence: hand the truck to the player. Also called early when the player
// presses the gas during the bracing show (no need to watch it every time).
function startDriving() {
  if (game.state !== 'launch' || !game.sim) return;
  game.braceRun = false; game.braceT = 99;
  game.state = 'drive'; game.stateT = 0; setHint('drive');
  tweens.after(1.6, () => { stageBoard.mesh.visible = false; });
}

function tryIt() {
  if (game.state !== 'build') return;
  if (!builder.members.some(m => m.type === 'road')) { audio.error(); builder.say('Draw at least one road member first'); return; }
  if (builder.cost > game.level.budget) { audio.error(); builder.say('Over budget'); return; }
  game.state = 'launch'; game.stateT = 0;
  builder.show(false); toolbar.hide();
  store.set('design.' + game.levelIndex, builder.getDesign());
  audio.whoosh();
  input.pulseAll(0.4, 120);
  setHint('');
  game.brace = null; stageCaption(0);
  tweens.add(1.9, k => { game.extrude = Math.min(1, k * 1.5); }, () => {
    newSim();
    game.braceT = -1;                      // nothing yet: the bracing goes in once the player sits in the truck
    setView('cockpit', 1.6, () => {
      stageBoard.mesh.visible = false;
      tweens.after(presenting() ? 0.5 : 1.7, () => { game.braceT = 0; game.braceRun = true; });
      // the player watches from the driver's seat as the bracing goes in, stage by stage, then drives
      tweens.after((presenting() ? 0.5 : 1.7) + (game.brace.overhead ? BRACE_T[4] + 0.9 : BRACE_T[2] + 0.9), startDriving);
    });
  });
}

function newSim() {
  const design = builder.getDesign();
  game.sim = new TrussSim(game.level, design);
  const sim = game.sim;
  sim.nOrig = sim.nodes.length;
  const hasRoad = new Set();
  for (const m of sim.members) if (m.type === 'road') { hasRoad.add(m.a); hasRoad.add(m.b); }
  game.brace = braceModel(sim.nodes, sim.members);
  game.braceT = 99; game.braceRun = false;
  game.usedNode = sim.nodes.map(() => false);
  for (const m of sim.members) { game.usedNode[m.a] = true; game.usedNode[m.b] = true; }
  game.psi = 0; game.z = 0; game.steer = 0; game.throttle = 0;
  game.sunkT = 0; game.success = false; game.panelShown = false; game.holdBack = 0; game.revT = 0;
  game.extrude = 1;
  cam.seatInit = false; cam.chaseInit = false;
  poseTruck();
}

function rebuild() {
  if (game.state === 'build') return;
  startBuild(game.levelIndex);
}
function retry() {
  clearRun();
  newSim();
  game.state = 'launch'; game.stateT = 0;
  setView('cockpit', 1.2, () => { game.state = 'drive'; game.stateT = 0; setHint('drive'); });
}
function nextLevel() {
  const n = (game.levelIndex + 1) % LEVELS.length;
  setLevel(n);
  startBuild(n);
}

function setHint(key) {
  const H = {
    title: 'Click Start to play\nM: music  ·  G: graphics\nOn a headset: Enter VR',
    build: 'Drag joint to joint: build\nRight-click: delete\n1 Road · 2 Steel · X Delete\nZ Undo · Enter: Try it',
    drive: 'W gas · S brake / reverse\nA D steer · drag: look around\nC camera · P autopilot\nR rebuild · H horn',
  };
  hud.hint.textContent = H[key] || '';
  hud.cam.style.display = key === 'drive' ? '' : 'none';
}

// ---------- truck pose ----------
function poseTruck() {
  const t = game.truck;
  if (!t) return;
  const sim = game.sim;
  let rx, ry, fx_, fy;
  if (sim) { const w = sim.truck.wheels; rx = w[0].x; ry = w[0].y; fx_ = w[1].x; fy = w[1].y; }
  else { fx_ = START_X; rx = START_X - game.level.truck.wb; ry = fy = 0.55; }
  const pitch = Math.atan2(fy - ry, fx_ - rx);
  const mx = (rx + fx_) / 2, my = (ry + fy) / 2;
  t.group.position.set(mx + Math.sin(pitch) * 0.55, my - Math.cos(pitch) * 0.55, game.z);
  t.group.rotation.set(pitch, truckYaw(), 0, 'YXZ');
  t.group.updateMatrixWorld(true);
}

// ---------- drive ----------
function updateDrive(dt) {
  const sim = game.sim, tr = sim.truck, L = game.level;
  let c = input.drive();
  const active = game.state === 'drive';
  if (game.autopilot && active) {
    c = { gas: clamp((6.5 - tr.speed) * 0.8, 0, 1), brake: 0, steer: clamp(-game.z * 1.2 - game.psi * 3, -1, 1), mode: 'auto' };
  }
  let drive = 0, brake = 1, steer = 0;
  if (active) {
    drive = c.gas; brake = c.brake; steer = c.steer;
    if (c.brake > 0.1 && c.gas < 0.1 && tr.speed < 0.4) {
      game.revT += dt;
      if (game.revT > 0.3) { drive = -c.brake; brake = 0; }
    } else game.revT = 0;
    if (tr.speed < -0.3 && c.gas > 0.1) { brake = Math.max(brake, c.gas); drive = 0; }
  }
  if (tr.finished || tr.inWater) { drive = 0; brake = 1; }
  game.steer = steer; game.throttle = Math.abs(drive);

  // lateral motion (kinematic): heading psi, position z across the deck
  const v = tr.speed;
  if (!tr.airborne && !tr.inWater) {
    const ang = steer * 0.5 / (1 + Math.abs(v) / 14);
    game.psi += (v / L.truck.wb) * Math.tan(ang) * dt;
    if (Math.abs(steer) < 0.05) game.psi -= game.psi * Math.min(1, 1.6 * dt) * Math.min(1, Math.abs(v));
    game.psi = clamp(game.psi, -0.42, 0.42);
    game.z += v * Math.sin(game.psi) * dt;
  }
  const zMax = 0.92;
  let scrape = false;
  if (Math.abs(game.z) > zMax) {
    const s = Math.sign(game.z);
    game.z = s * zMax;
    if (game.psi * s * Math.sign(v || 1) > 0) {
      game.psi *= Math.max(0, 1 - 7 * dt);
      if (Math.abs(v) > 0.8) scrape = true;
    }
  }
  if (scrape) {
    game.scrapeT -= dt;
    if (game.scrapeT <= 0) {
      game.scrapeT = 0.09;
      audio.scrape();
      const fxp = tr.wheels[1].x, s = Math.sign(game.z);
      particles.sparks(fxp, tr.wheels[1].y + 0.3, s * (DECK_W / 2 - 0.15), 3);
      input.pulseAll(0.25, 30);
    }
  }

  sim.advance(dt, { drive, brake, scrape });
  poseTruck();

  // events from the simulation
  for (const ev of sim.events) {
    if (bridgeEvent(ev)) {
      // handled
    } else if (ev.type === 'splash') {
      const pw = clamp(ev.v / 12, 0.7, 1.3);
      particles.splash(ev.x, game.z, pw);
      particles.wall((tr.wheels[0].x + tr.wheels[1].x) / 2, game.z, pw);
      fx.doFlash(0.75, 0.6);
      game.truck.wet = 1; game.churnT = 0;
      ripples.burst(ev.x, game.z, 1);
      audio.splash(); audio.setEngine(0, 0, false);
      input.pulseAll(1, 400);
      game.state = 'sunk'; game.sunkT = 0; game.wreckX = ev.x;
      setHint('');
    } else if (ev.type === 'splash2') {
      particles.splash(ev.x, game.z, 0.8);
      particles.wall(ev.x, game.z, 0.55);
      ripples.burst(ev.x, game.z, 0.8);
      fx.doFlash(0.45, 0.45);
      game.truck.wet = 1;
      input.pulseAll(0.8, 200);
    } else if (ev.type === 'wreck') {
      // stopped for good without reaching the water (on the rock, on debris, or hanging)
      audio.thud(0.8); audio.setEngine(0, 0, false);
      input.pulseAll(0.8, 200);
      game.state = 'sunk'; game.sunkT = 0; game.wreckX = ev.x; game.churnT = 99;
      setHint('');
    } else if (ev.type === 'finish') {
      game.state = 'result'; game.stateT = 0; game.success = true;
      setHint('');
      tweens.after(0.45, () => {
        audio.success(); audio.honk();
        const tp = game.truck.group.position;
        particles.confetti(tp.x + 5, 2.5, 0, 150);
        particles.confetti(L.gap + 6, 4.5, 0, 90);
        input.pulseAll(0.6, 200);
      });
      tweens.after(1.5, () => showResult(true));
    }
  }
  sim.events.length = 0;
  if (tr.impact > 0) {
    if (tr.impact > 5 && !tr.inWater) { audio.thud(clamp(tr.impact / 12, 0.3, 1)); input.pulseAll(0.7, 80); }
    tr.impact = 0;
  }

  // ambience: creaks, exhaust, dust
  const stress = sim.maxRatioNow;
  if (stress > 0.5 && !tr.inWater) {
    game.creakT -= dt * (0.6 + (stress - 0.5) * 9);
    if (game.creakT <= 0) { game.creakT = 0.5 + Math.random() * 0.9; audio.creak(clamp((stress - 0.5) * 2, 0, 1)); input.pulseAll(0.12, 25); }
  }
  if (!tr.inWater) {
    game.smokeT -= dt * (1 + game.throttle * 4);
    if (game.smokeT <= 0) {
      game.smokeT = 0.16;
      _v1.copy(game.truck.exhaust).applyMatrix4(game.truck.group.matrixWorld);
      particles.smoke(_v1.x, _v1.y, _v1.z, v * 0.5, 0);
    }
    const onBank = tr.wheels[0].x < 0 || tr.wheels[0].x > L.gap;
    if (onBank && Math.abs(v) > 1.5 && tr.wheels[0].contact) {
      game.dustT -= dt * Math.abs(v);
      if (game.dustT <= 0) { game.dustT = 0.9; particles.dust(tr.wheels[0].x - 0.3, 0.1, game.z + (Math.random() < 0.5 ? -0.9 : 0.9), 2); }
    }
  }
  if (!tr.inWater) audio.setEngine(v, game.throttle, true);

  // dashboard display
  const t = game.truck;
  t.dispT -= dt;
  if (t.dispT <= 0) {
    t.dispT = 0.2;
    t.setDisplay({
      title: `LEVEL ${game.levelIndex + 1}  ·  ${L.name}`,
      line1: sim.brokenCount ? 'BRIDGE DAMAGED' : `Max stress ${Math.min(99, Math.round(sim.maxRatio * 100))}%`,
      line2: `Load ${(L.truck.mass / 1000).toFixed(1)} t  ·  Bridge ${money(builder.cost)}`,
      hint: presenting() ? 'Hold B / Y: back to drawing' : (game.autopilot ? 'Autopilot on (P)' : 'R: rebuild   C: camera'),
      warn: sim.brokenCount > 0,
    });
  }

  // sunk -> third person -> fail panel
  if (game.state === 'sunk') {
    const before = game.sunkT;
    game.sunkT += dt;
    // water keeps churning around the wreck for a few seconds
    if (game.sunkT < 3.2 && !tr.wrecked) {
      game.churnT -= dt;
      if (game.churnT <= 0) {
        game.churnT = 0.07;
        const cx = (tr.wheels[0].x + tr.wheels[1].x) / 2;
        particles.churn(cx, game.z);
        if (Math.random() < 0.12) ripples.add(cx + (Math.random() - 0.5) * 3, game.z + (Math.random() - 0.5) * 2, 4 + Math.random() * 3, 2);
      }
    }
    if (before < 1.2 && game.sunkT >= 1.2) {
      game.wreckX = (tr.wheels[0].x + tr.wheels[1].x) / 2;
      // look from the middle of the river so both cliffs and the broken bridge frame the wreck
      game.failLookY = Math.max(WATER_Y + 5, (tr.wheels[0].y + tr.wheels[1].y) / 2 - 1.5);
      game.failCam.set(L.gap / 2 + (game.wreckX - L.gap / 2) * 0.3, game.failLookY + 1.5, 15.5);
      game.failLookX = (game.wreckX + L.gap / 2) / 2;
      setView('third', 1.6);
    }
    if (before < 2.8 && game.sunkT >= 2.8) { audio.fail(); showResult(false); }
  }

  // leaving early
  if (active) {
    if (input.xrHeld(5)) { game.holdBack += dt; if (game.holdBack > 0.6) { game.holdBack = 0; rebuild(); } } else game.holdBack = 0;
    if (input.xrDown(4)) audio.honk();
  }
}

// Bridge-only events (also used while the bridge settles before the drive starts).
function bridgeEvent(ev) {
  if (ev.type === 'break') {
    audio.snap(ev.nth < 6 ? 1 : 0.55);
    for (const z of [-1, 1]) particles.sparks(ev.x, ev.y, z * DECK_W / 2, 9);
    particles.dust(ev.x, ev.y, 0, 5, 0xd8d4c8, 3);
    input.pulseAll(0.9, 90);
    return true;
  }
  if (ev.type === 'plop') {
    const z = (Math.random() < 0.5 ? -1 : 1) * DECK_W / 2;
    particles.plop(ev.x, z); ripples.add(ev.x, z, 3, 1.6); audio.plop();
    return true;
  }
  return false;
}

function drawSim() {
  const sim = game.sim;
  view.begin(game.extrude);
  const nodes = sim.nodes;
  for (const m of sim.members) {
    if (m.broken) continue;
    const a = nodes[m.a], b = nodes[m.b];
    const col = m.debris ? debrisColor : stressColor(m.shown, _c1);
    view.member(a.x, a.y, b.x, b.y, m.type === 'road', col, 1);
  }
  for (let i = 0; i < sim.nOrig; i++) {
    const n = nodes[i];
    if (!game.usedNode[i]) continue;
    const z = game.brace.zone[i];
    const bs = z === 2 ? 2 : 1;
    view.joint(n.x, n.y, n.fixed ? anchorColor : jointColor, 1, z > 0 && z < 4, z === 1 ? -0.28 : 0, z ? braceGrow(bs, game.braceT, n.x, game.level.gap) : 0, z ? braceFresh(bs, game.braceT, n.x, game.level.gap) : 0);
  }
  if (game.extrude > 0.999) drawBraces(view, game.brace, nodes, sim.members, game.braceT, game.level.gap);
  view.end();
}

// ---------- camera ----------
function desktopCamera(dt) {
  const p = world.platform, t = game.time;
  const st = game.state;
  const P = cam.pos, Q = cam.quat;
  if (st === 'title') {
    P.set(p.x + Math.sin(t * 0.11) * 0.3, 1.7, p.z - 0.45);
    Q.setFromEuler(_e1.set(-0.015, Math.sin(t * 0.11) * 0.01, 0, 'YXZ'));
  } else if (game.view === 'platform') {
    P.set(p.x, 1.6, p.z);
    Q.setFromEuler(_e1.set(-0.15, 0, 0, 'YXZ'));
  } else if (game.view === 'third') {
    P.set(clamp(game.failCam.x + Math.sin(t * 0.13) * 1.8, 3.5, game.level.gap - 3.5), game.failCam.y + 0.35 * Math.sin(t * 0.2), game.failCam.z);
    _v1.set(game.failLookX, game.failLookY, 0);
    Q.setFromRotationMatrix(_m4.lookAt(P, _v1, Y));
  } else {
    const tp = game.truck.group.position;
    if (game.camMode === 'cinematic') {
      _v1.set(tp.x - 5.5 + Math.sin(t * 0.17) * 2.5, Math.max(tp.y, WATER_Y + 0.5) + 4.2, 13 + Math.cos(t * 0.13) * 1.5);
      _v2.set(tp.x + 2.2, Math.max(tp.y, WATER_Y + 0.5) + 1.3, 0);
      if (!cam.chaseInit) { cam.chase.copy(_v1); cam.chaseLook.copy(_v2); cam.chaseInit = true; }
      cam.chase.x = damp(cam.chase.x, _v1.x, 2.2, dt); cam.chase.y = damp(cam.chase.y, _v1.y, 1.6, dt); cam.chase.z = damp(cam.chase.z, _v1.z, 2, dt);
      cam.chaseLook.x = damp(cam.chaseLook.x, _v2.x, 3, dt); cam.chaseLook.y = damp(cam.chaseLook.y, _v2.y, 2.2, dt);
      P.copy(cam.chase);
      Q.setFromRotationMatrix(_m4.lookAt(P, cam.chaseLook, Y));
    } else {
      // on a flat screen the camera pitches with the cab; in VR the horizon stays level (see xrCamera)
      smoothSeat(dt);
      P.copy(cam.seat);
      cam.pitch = damp(cam.pitch || 0, game.truck.group.rotation.x, 35, dt);
      Q.setFromEuler(_e1.set(cam.pitch - 0.19 + cam.lookPitch, truckYaw() + cam.lookYaw, 0, 'YXZ'));
    }
  }
  // free look while driving: drag with the mouse, eases back on release
  if ((st === 'drive' || st === 'result') && input.mouse.down && !input.mousePtr.uiPanel) {
    cam.lookYaw = clamp(cam.lookYaw - input.mouse.dx * 0.004, -2.4, 2.4);
    cam.lookPitch = clamp(cam.lookPitch - input.mouse.dy * 0.004, -0.9, 0.7);
  } else { cam.lookYaw = damp(cam.lookYaw, 0, 3.5, dt); cam.lookPitch = damp(cam.lookPitch, 0, 3.5, dt); }

  rig.position.set(0, 0, 0); rig.rotation.set(0, 0, 0);
  if (cam.blendT < 1) {
    cam.blendT = Math.min(1, cam.blendT + dt / cam.blendDur);
    const k = easeInOut(cam.blendT);
    camera.position.lerpVectors(cam.fromPos, P, k);
    camera.quaternion.slerpQuaternions(cam.fromQuat, Q, k);
  } else { camera.position.copy(P); camera.quaternion.copy(Q); }
}

function smoothSeat(dt) {
  seatWorld(_v3);
  if (!cam.seatInit) { cam.seat.copy(_v3); cam.seatInit = true; }
  const air = game.sim && (game.sim.truck.airborne || game.sim.truck.inWater);
  cam.seat.x = _v3.x; cam.seat.z = _v3.z;
  cam.seat.y = damp(cam.seat.y, _v3.y, air ? 70 : 16, dt);
}

function xrCamera(dt) {
  if (game.view === 'cockpit' && game.truck && game.sim) {
    smoothSeat(dt);
    // Driving: the horizon stays level for comfort. Falling: the view follows the cab, nose down,
    // so the player sees the water coming.
    const tr = game.sim.truck;
    const falling = tr.inWater || (tr.airborne && tr.airT > 0.15);
    cam.fallK = damp(cam.fallK || 0, falling ? 1 : 0, falling ? 5 : 3, dt);
    player.apply(cam.seat, truckYaw(), cam.fallK > 0.002 ? game.truck.group.rotation.x * cam.fallK : 0);
  }
}

// ---------- mirrors ----------
function renderMirror(force) {
  if (!mirrorRT || !game.truck) return;
  const inCab = game.view === 'cockpit' && (presenting() || game.camMode === 'cockpit') && (game.state === 'drive' || game.state === 'result' || game.state === 'sunk' || game.state === 'launch');
  if (!inCab || (!force && (game.frame & 1))) return;
  const t = game.truck;
  const prevRT = renderer.getRenderTarget(), xrOn = renderer.xr.enabled, fv = fx.fade.visible, vv = fx.vig.visible, lv = fx.flash.visible;
  for (const m of t.mirrors) m.visible = false;
  fx.fade.visible = false; fx.vig.visible = false; fx.flash.visible = false;
  renderer.xr.enabled = false;
  renderer.shadowMap.autoUpdate = false;
  renderer.setRenderTarget(mirrorRT);
  renderer.render(scene, t.mirrorCam);
  renderer.setRenderTarget(prevRT);
  renderer.shadowMap.autoUpdate = true;
  renderer.xr.enabled = xrOn;
  for (const m of t.mirrors) m.visible = true;
  fx.fade.visible = fv; fx.vig.visible = vv; fx.flash.visible = lv;
}

// ---------- main update ----------
function update(dt) {
  game.time += dt; game.stateT += dt; game.frame++;
  const xr = presenting();
  input.update(xr);
  for (const p of input.pointers) p.hitDist = 4;
  ui.update(dt, input.pointers);
  for (const p of input.pointers) if (p.uiPanel) p.hitDist = p.uiDist;

  if (game.truckShadow) game.truckShadow.visible = !(game.sim && (game.sim.truck.airT > 0.2 || game.sim.truck.inWater));

  // the music steps back while the engine is running
  audio.duckMusic(game.state === 'drive' || game.state === 'launch' ? 0.5 : 1);

  // global keys / buttons
  if (input.pressed('KeyM')) toggleMusic();
  if (input.pressed('KeyG')) toggleGraphics();
  if (input.pressed('KeyV')) { settings.vignette = !settings.vignette; store.set('vignette', settings.vignette); refreshTitle(); }
  if (xr && input.xrDown(3)) placeXR();
  if (xr && !game.xrPlaced) {
    // place the player once the first head pose has arrived
    game.xrWait = (game.xrWait || 0) + 1;
    if ((game.xrWait > 3 && camera.position.lengthSq() > 1e-6) || game.xrWait > 90) { placeXR(); game.xrPlaced = true; }
  }
  const st = game.state;
  if (st === 'title') {
    if (input.pressed('Enter')) startBuild(game.levelIndex);
  } else if (st === 'build') {
    if (input.pressed('Digit1')) setTool('road');
    if (input.pressed('Digit2')) setTool('steel');
    if (input.pressed('KeyX') || input.pressed('Digit3')) setTool('delete');
    if (input.pressed('KeyZ') || input.xrDown(5)) builder.undo();
    if (input.xrDown(4)) setTool(builder.tool === 'road' ? 'steel' : 'road');
    if (input.pressed('Enter')) tryIt();
    if (input.pressed('Escape')) gotoTitle();
  } else if (st === 'drive' || st === 'result' || st === 'sunk') {
    if (input.pressed('KeyR') && st !== 'result') rebuild();
    if (input.pressed('KeyC')) toggleCam();
    if (input.pressed('KeyP')) game.autopilot = !game.autopilot;
    if (input.pressed('KeyH')) audio.honk();
    if (input.pressed('Escape')) gotoTitle();
  }

  builder.update(dt, input.pointers);
  tweens.update(dt);

  if (game.sim) {
    if (game.state === 'launch') {
      if (game.braceRun) {
        game.braceT += dt;
        const stage = game.braceT < BRACE_T[2] || !game.brace.overhead ? 1 : game.braceT < BRACE_T[3] ? 2 : 3;
        if (stage !== game.braceStage) { stageCaption(stage); audio.joint(); input.pulseAll(0.25, 40); }
        // skip: the player presses the gas, or the bridge is already coming down under its own weight
        if ((game.braceT > 0.5 && input.drive().gas > 0.6) || game.sim.brokenCount > 0) { if (game.sim.brokenCount) stageBoard.mesh.visible = false; startDriving(); }
      }
      game.sim.advance(dt, { drive: 0, brake: 1 });
      for (const ev of game.sim.events) bridgeEvent(ev);      // a bridge can already fail under its own weight
      game.sim.events.length = 0; poseTruck();
    }
    else updateDrive(dt);
  }
  if (game.sim) drawSim(); else builder.draw(game.extrude);

  const tr = game.sim ? game.sim.truck : null;
  if (game.truck) {
    game.truck.update(dt, {
      speed: tr ? tr.speed : 0, odo: tr ? tr.odo : 0, steer: game.steer, throttle: game.throttle,
      running: !(tr && tr.inWater), stress: game.sim ? game.sim.maxRatioNow : 0,
    });
  }

  if (xr) xrCamera(dt); else desktopCamera(dt);
  if (game.panelShown) placeResultPanel(false);

  // comfort vignette while moving (VR), and ray visibility
  const moving = tr && (game.state === 'drive' || game.state === 'sunk') && game.view === 'cockpit';
  fx.vigTarget = xr && settings.vignette && moving ? clamp(Math.abs(tr.speed) / 7, 0, 1) * 0.8 + (tr.airborne ? 0.15 : 0) : 0;
  input.raysVisible = !(game.state === 'drive' || game.state === 'launch' || (game.state === 'sunk' && !game.panelShown));

  camera.getWorldPosition(_v1);
  world.update(dt, _v1);
  particles.update(dt); ripples.update(dt); fx.update(dt);
  input.drawRays();
  input.endFrame();
}

function toggleCam() {
  game.camMode = game.camMode === 'cockpit' ? 'cinematic' : 'cockpit';
  cam.chaseInit = false; cam.seatInit = false;
  if (!presenting()) startBlend(1.1);
  hud.cam.textContent = 'Camera: ' + (game.camMode === 'cockpit' ? 'Cockpit' : 'Cinematic');
}

function render(force) {
  renderMirror(force);
  renderer.render(scene, camera);
}

// ---------- loop ----------
const clock = new THREE.Clock();
renderer.setAnimationLoop(() => {
  const dt = Math.min(clock.getDelta(), 1 / 30);
  if (MANUAL && !presenting() && !api.live) return;
  update(dt);
  render();
});

window.addEventListener('resize', () => {
  if (presenting()) return;
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

// ---------- WebXR session ----------
async function enterVR() {
  audio.start();
  if (!navigator.xr) return;
  if (presenting()) { renderer.xr.getSession().end(); return; }
  let session;
  try {
    renderer.xr.setReferenceSpaceType('local-floor');
    game.xrLocal = false;
    session = await navigator.xr.requestSession('immersive-vr', { requiredFeatures: ['local-floor'], optionalFeatures: ['bounded-floor', 'layers'] });
  } catch (e) {
    // very old runtimes: fall back to a seated "local" space
    renderer.xr.setReferenceSpaceType('local');
    game.xrLocal = true;
    session = await navigator.xr.requestSession('immersive-vr', { optionalFeatures: ['layers'] });
  }
  await renderer.xr.setSession(session);
  try {
    const rates = session.supportedFrameRates;
    if (rates && session.updateTargetFrameRate) {
      const want = [90, 72].find(r => Array.from(rates).includes(r));
      if (want) session.updateTargetFrameRate(want).catch(() => {});
    }
  } catch (e) { /* optional */ }
}
renderer.xr.addEventListener('sessionstart', () => {
  hud.overlay.classList.add('in-vr');
  hud.vr.textContent = 'Exit VR';
  game.xrPlaced = false; game.xrWait = 0;
  applyGraphics();
  if (game.state === 'build') builder.baseHint = 'Trigger: drag from a joint to a grid point.  Grip: delete.  B / Y: undo.';
});
renderer.xr.addEventListener('sessionend', () => {
  hud.overlay.classList.remove('in-vr');
  hud.vr.textContent = 'Enter VR';
  camera.fov = 68; camera.aspect = window.innerWidth / window.innerHeight; camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
  fx.snapFade(0);
  applyGraphics();
  placeToolbar();
  if (game.state === 'build') builder.baseHint = 'Drag from a joint to a grid point.  Right-click deletes.';
});
if (navigator.xr && navigator.xr.isSessionSupported) {
  navigator.xr.isSessionSupported('immersive-vr').then(ok => { if (ok) hud.vr.style.display = ''; }).catch(() => {});
}
hud.vr.addEventListener('click', () => enterVR().catch(err => { console.warn('WebXR session failed:', err.message); hud.hint.textContent = 'Could not start VR: ' + err.message; }));
hud.music.addEventListener('click', () => { audio.start(); toggleMusic(); });
hud.cam.addEventListener('click', () => toggleCam());
hud.gfx.addEventListener('click', () => toggleGraphics());

// ---------- test / automation API ----------
const api = window.__game = {
  version: VERSION, live: false, LEVELS,
  get state() { return game.state; },
  get info() {
    const s = game.sim, tr = s ? s.truck : null;
    return {
      state: game.state, view: game.view, level: game.levelIndex, cost: builder.cost, budget: game.level.budget,
      members: builder.members.length, truckX: tr ? tr.wheels[1].x : START_X, truckY: tr ? tr.wheels[1].y : 0.55,
      speed: tr ? tr.speed : 0, maxStress: s ? s.maxRatio : 0, stressNow: s ? s.maxRatioNow : 0, broken: s ? s.brokenCount : 0,
      inWater: tr ? tr.inWater : false, finished: tr ? tr.finished : false, success: game.success,
      panel: game.panelShown, time: game.time, xr: presenting(), truckTop: game.truckTop, rich: settings.rich,
      get truckTopNow() { return new THREE.Box3().setFromObject(game.truck.group).max.y; }, drawCalls: renderer.info.render.calls, tris: renderer.info.render.triangles,
    };
  },
  step(seconds, dt = 1 / 60) { const n = Math.round(seconds / dt); for (let i = 0; i < n; i++) update(dt); },
  render() { render(true); },
  title: gotoTitle, start: startBuild, tryIt, rebuild, retry, next: nextLevel, setTool, toggleCam, enterVR,
  load(which) { builder.pushHistory(); builder.load(which === 'strong' ? strongDesign(game.level) : which === 'weak' ? weakDesign(game.level) : which, true); },
  autopilot(on) { game.autopilot = on; },
  designs: { strong: strongDesign, weak: weakDesign },
  setCam(mode) { if (game.camMode !== mode) toggleCam(); },
  toggleGraphics,
  internals: { game, builder, view, settings, store, input, renderer, scene, camera, rig, world, player, cam, ui, titlePanel, toolbar, resultPanel, audio, fx },
};

// ---------- boot ----------
setLevel(game.levelIndex);
applyGraphics();
gotoTitle();
cam.blendT = 1;
refreshTitle();
hud.overlay.classList.remove('loading');
if (TEST) runSelfTest(api);
