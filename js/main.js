// Cheap Contractor VR - game flow: title -> build -> drive -> result.
// Runs in WebXR (Quest 3 browser), on desktop with mouse + keyboard, and on phones (see touch.js).
import * as THREE from '../vendor/three.module.min.js';
import { LEVELS, PAL, CSS, GRID, K, GRID_MIN_J, GRID_MAX_J, DECK_W, WATER_Y, MAT, FAIL_LINES, WIN_LINES, VERSION, starsFor } from './config.js';
import { TrussSim, START_X } from './physics.js';
import { World } from './world.js';
import { BridgeView, braceModel, drawBraces, braceGrow, braceFresh, BRACE_T } from './bridge3d.js';
import { Builder } from './builder.js';
import { Truck } from './truck.js';
import { Input } from './input.js';
import { UI, Panel, Button, text, star, wrapText, ICONS } from './ui.js';
import { AudioSys } from './audio.js';
import { Particles, Ripples, ScreenFx } from './effects.js';
import { Tweens, TextPlane, FONT, clamp, lerp, damp, money, stressColor, easeInOut, roundRect, canvasTexture } from './util.js';
import { strongDesign, weakDesign } from './designs.js';
import { runSelfTest } from './testhook.js';
import { explainFailure, modeName, testResults } from './explain.js';
import { Recorder, Player, openness } from './replay.js';
import { AutoQuality } from './quality.js';
import { Stage, TouchUI, detectTouch } from './touch.js';

const params = new URLSearchParams(location.search);
const TEST = params.has('test');
const MANUAL = params.has('manual') || TEST;      // tests step the game themselves
const isQuest = /OculusBrowser|Quest|Pico/i.test(navigator.userAgent);
const TOUCH = detectTouch(isQuest);               // phone or tablet: touch controls, landscape, its own screens
const lowPower = isQuest || TOUCH || /Android|iPhone|iPad/i.test(navigator.userAgent);
const SHADOWS = params.has('shadows') ? params.get('shadows') !== '0' : !lowPower;   // ?shadows=1 forces them on a headset
const MIRRORS = params.get('mirrors') !== '0';

const store = {
  get(k, d) { try { const v = localStorage.getItem('ccvr.' + k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } },
  // (the self-test page builds its own bridges and must not overwrite the player's)
  set(k, v) { if (TEST) return; try { localStorage.setItem('ccvr.' + k, JSON.stringify(v)); } catch (e) { /* private mode */ } },
};

// ---------- renderer, scene, camera ----------
if (TOUCH) document.documentElement.classList.add('touch');
const stage = new Stage(document.getElementById('stage'), TOUCH);
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance', preserveDrawingBuffer: MANUAL });
const PIXELS = Math.min(window.devicePixelRatio || 1, 2);
renderer.setPixelRatio(PIXELS);
renderer.setSize(stage.w, stage.h);
renderer.xr.enabled = true;
renderer.xr.setReferenceSpaceType('local-floor');
if (renderer.xr.setFoveation) renderer.xr.setFoveation(1);
if (SHADOWS) { renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFSoftShadowMap; }
document.getElementById('app').appendChild(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(68, stage.w / stage.h, 0.08, 2600);
const rig = new THREE.Group();
rig.add(camera);
scene.add(rig);
camera.position.set(0, 1.6, 0);

const audio = new AudioSys();
const input = new Input(renderer, camera, rig);
if (TOUCH) input.enableTouch(stage);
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
  shown: null, replay: null, rate: 1, drives: 0,      // shown: stand-in simulation while a replay plays
};
const rec = new Recorder();
let touch = null;                                     // the phone screens (set at the end, phones only)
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
  blendT: 1, blendDur: 1, blendLift: 0, blendIn: false, blendRef: new THREE.Vector3(), fromPos: new THREE.Vector3(), fromQuat: new THREE.Quaternion(),
  pos: new THREE.Vector3(), quat: new THREE.Quaternion(), seat: new THREE.Vector3(), seatInit: false,
  fov: 68, fromFov: 68, shift: 0,
  chase: new THREE.Vector3(), chaseLook: new THREE.Vector3(), chaseInit: false, lookYaw: 0, lookPitch: 0,
};
// lift: rise over the cab on the way (it has no roof), so the camera never passes through the truck
function startBlend(dur, lift = 0, entering = false) {
  camera.getWorldPosition(cam.fromPos); camera.getWorldQuaternion(cam.fromQuat);
  cam.fromFov = camera.fov;
  cam.blendT = 0; cam.blendDur = dur; cam.blendLift = lift; cam.blendIn = entering;
  if (game.truck) cam.blendRef.copy(game.truck.group.position);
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
  else if (game.view === 'replay') player.place(game.replayCam, 0, 'head');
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
    startBlend(blend, game.view === 'cockpit' && game.camMode === 'cockpit' ? 2.2 : 0);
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
  w: 0.17, h: 0.145, label: String(i + 1), size: 0.055, stars: 0, bg: CSS.navy, fg: CSS.cream,
  onClick: () => { setLevel(i); refreshTitle(); },
}), -0.2 + i * 0.19, -0.2));
// options: two rows of two, text large enough to read in a headset
const optMusic = titlePanel.addButton(new Button({ w: 0.7, h: 0.088, size: 0.04, bg: CSS.navy, fg: CSS.cream, onClick: () => toggleMusic() }), -0.365, -0.326);
const optVig = titlePanel.addButton(new Button({ w: 0.7, h: 0.088, size: 0.04, bg: CSS.navy, fg: CSS.cream, onClick: () => { settings.vignette = !settings.vignette; store.set('vignette', settings.vignette); refreshTitle(); } }), 0.365, -0.326);
const optTilt = titlePanel.addButton(new Button({ w: 0.7, h: 0.088, size: 0.04, bg: CSS.navy, fg: CSS.cream, onClick: () => { settings.tilt = !settings.tilt; input.tiltSteer = settings.tilt; store.set('tilt', settings.tilt); refreshTitle(); } }), -0.365, -0.424);
const optGfx = titlePanel.addButton(new Button({ w: 0.7, h: 0.088, size: 0.04, bg: CSS.navy, fg: CSS.cream, onClick: () => toggleGraphics() }), 0.365, -0.424);
scene.add(titlePanel);
// Best result per level: { stars, cost } (cost of the cheapest bridge that crossed whole, or null)
function best(i) {
  const b = store.get('best.' + i, null);
  const ok = b && Number.isFinite(b.stars);
  return { stars: ok ? clamp(Math.round(b.stars), 0, 3) : 0, cost: ok && Number.isFinite(b.cost) ? b.cost : null };
}
function refreshTitle() {
  levelBtns.forEach((b, i) => b.set({ stars: best(i).stars, active: i === game.levelIndex, bg: i === game.levelIndex ? CSS.cream : CSS.navy, fg: i === game.levelIndex ? CSS.navyDark : CSS.cream }));
  optMusic.set({ label: 'Music: ' + onOff(settings.music) });
  optVig.set({ label: 'Vignette: ' + onOff(settings.vignette) });
  optTilt.set({ label: 'Tilt steer: ' + onOff(settings.tilt) });
  const gfx = settings.rich ? (quality.tier >= 2 ? 'Rich (light)' : 'Rich') : 'Classic';
  optGfx.set({ label: 'Graphics: ' + gfx });
  hud.music.textContent = 'Music: ' + onOff(settings.music);
  hud.gfx.textContent = 'Graphics: ' + gfx;
}
// Graphics: Classic is the flat low-poly look. Rich adds moving water with reflections and foam,
// surface grain, cloud shadows, haze, swaying trees and grass, and softer highlights.
// The choice is kept separately for VR (Rich by default) and a flat screen (Classic by default).
const gfxKey = () => (presenting() ? 'gfx.vr' : 'gfx.desk');
function applyGraphics() {
  const forced = params.get('gfx');
  const on = forced ? forced === 'rich' : !!store.get(gfxKey(), presenting());
  settings.rich = on && quality.tier < 4;
  world.setRich(settings.rich);
  // (the neutral curve keeps the palette's colours and only rolls off the brightest highlights)
  renderer.toneMapping = settings.rich ? THREE.NeutralToneMapping : THREE.NoToneMapping;
  renderer.toneMappingExposure = 1.0;
  refreshTitle();
}
function toggleGraphics() {
  const want = !settings.rich;
  if (want && quality.tier) { quality.tier = 0; quality.on = false; world.setLite(false); }   // the player asked for it: no more automatic steps
  store.set(gfxKey(), want); applyGraphics();
}
// Automatic quality on a headset or a phone (see quality.js). Returns the new frame-rate target, if it changed.
const quality = new AutoQuality(tier => {
  if (TOUCH) {
    // phone: a slightly softer picture, then softer and lighter, then still mirrors, then Classic
    renderer.setPixelRatio(Math.min(PIXELS, [2, 1.5, 1.25, 1, 1][tier])); renderer.setSize(stage.w, stage.h);
    world.setLite(tier >= 2);
    if (settings.rich || tier === 4) applyGraphics();
    return 60;
  }
  if (tier === 1) {
    const s = renderer.xr.getSession(), rates = s && s.supportedFrameRates ? Array.from(s.supportedFrameRates) : [];
    if (s && s.updateTargetFrameRate && rates.includes(72)) s.updateTargetFrameRate(72).catch(() => {});
    return 72;
  }
  if (tier === 2) world.setLite(true);
  if (tier === 4) applyGraphics();
  refreshTitle();
}, TOUCH);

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
    // star marks: stay left of a mark to earn that many stars
    d.marks.forEach((q, i) => { const n = i + 2; for (let k = 0; k < n; k++) star(ctx, x + w * q.at - (n - 1 - k) * ppm * 0.026 - ppm * 0.016, y + h / 2, ppm * 0.0135, q.on); });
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
// Stress map: tint the drawing with the last test (shown once there is one)
const stressBtn = toolbar.addButton(new Button({ w: 0.5, h: 0.064, label: 'Stress map: On', bg: CSS.navy, fg: CSS.cream, size: 0.034, onClick: () => toggleStressMap() }), -0.62, TB_HANDLE);
stressBtn.mesh.visible = false;
function toggleStressMap() { builder.showStress = !builder.showStress; refreshStressBtn(); }
function refreshStressBtn() {
  stressBtn.mesh.visible = !!builder.results;
  stressBtn.set({ label: 'Stress map: ' + onOff(builder.showStress) });
}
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
  grabBtn.mesh.position.y = homeBtn.mesh.position.y = stressBtn.mesh.position.y = tbHandleY;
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
    marks: L.stars.map(c => ({ at: c / L.budget, on: builder.cost <= c })),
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
  w: 1.5, h: 1.04,
  drawFn(ctx, W, H, ppm, d) {
    if (!d) return;
    text(ctx, d.title, W / 2, H * 0.105, ppm * 0.115, d.success ? CSS.sage : CSS.terracotta, 800);
    if (d.success) {
      for (let i = 0; i < 3; i++) star(ctx, W / 2 + (i - 1) * ppm * 0.2, H * 0.285, ppm * (i < d.lit ? 0.078 : 0.066), i < d.lit);
      text(ctx, d.line, W / 2, H * 0.42, ppm * 0.042, CSS.sand, 600);
    } else {
      text(ctx, d.line, W / 2, H * 0.215, ppm * 0.04, CSS.sand, 500);
      // why it failed, and what to try
      const x = W * 0.06, y = H * 0.28, w = W * 0.88, h = H * 0.3;
      ctx.fillStyle = 'rgba(255,255,255,0.07)'; roundRect(ctx, x, y, w, h, ppm * 0.025); ctx.fill();
      ctx.fillStyle = CSS.terracotta; roundRect(ctx, x, y, ppm * 0.012, h, ppm * 0.005); ctx.fill();
      const tx = x + ppm * 0.045, tw = w - ppm * 0.07;
      const y2 = wrapText(ctx, d.what, tx, y + ppm * 0.055, tw, ppm * 0.056, ppm * 0.047, CSS.cream, 700);
      wrapText(ctx, d.fix, tx, y2 + ppm * 0.075, tw, ppm * 0.052, ppm * 0.042, CSS.sage, 600);
    }
    d.rows.forEach(([k, v, col], i) => {
      const y = H * ((d.success ? 0.52 : 0.66) + i * 0.078);
      text(ctx, k, W * 0.14, y, ppm * 0.042, CSS.muted, 600, 'left');
      text(ctx, v, W * 0.86, y, ppm * 0.047, col || CSS.cream, 800, 'right');
    });
  },
}));
const resBtns = [0, 1, 2, 3].map(i => resultPanel.addButton(new Button({ w: 0.335, h: 0.13, size: 0.042 }), -0.525 + i * 0.35, -0.415));
resultPanel.traverse(o => { if (o.material) { o.material.depthTest = false; o.renderOrder += 30; } });
resultPanel.visible = false;
scene.add(resultPanel);

function showResult(success) {
  const L = game.level, sim = game.sim;
  const cost = builder.cost;
  const last = game.levelIndex === LEVELS.length - 1;
  const pick = a => a[Math.floor(Math.random() * a.length)];
  const stress = Math.min(success ? 99 : 100, Math.round(sim.maxRatio * 100)) + '%';     // (100% is the breaking point)
  const canReplay = rec.ready;
  let defs;
  if (success) {
    const n = starsFor(L, cost, sim.brokenCount), old = best(game.levelIndex);
    const whole = sim.brokenCount === 0, record = whole && (old.cost === null || cost < old.cost);
    store.set('best.' + game.levelIndex, { stars: Math.max(n, old.stars), cost: record ? cost : old.cost });
    const line = !whole ? `Crossed with ${sim.brokenCount} broken. Keep it whole for more stars.`
      : n === 3 ? pick(WIN_LINES)
      : `Spend ${money(L.stars[n - 1])} or less for ${n === 2 ? 'three' : 'two'} stars.`;
    resultData = {
      success, stars: n, lit: 0, title: 'DELIVERED', line,
      rows: [
        ['Bridge cost', money(cost)],
        ['Your best', record ? 'New best!' : old.cost === null ? '-' : money(old.cost), record ? CSS.sand : CSS.cream],
        ['Under budget by', money(L.budget - cost), CSS.sage],
        ['Max stress', stress, sim.maxRatio > 0.85 ? CSS.terracotta : CSS.cream],
      ],
    };
    // the stars land one after the other
    for (let i = 0; i < n; i++) tweens.after(0.45 + i * 0.35, () => { if (resultData && resultData.success) { resultData.lit = i + 1; resultPanel.redraw(resultData); audio.star(i); input.pulseAll(0.4, 40); } });
    defs = [[last ? 'Play again' : 'Next level', CSS.terracotta, CSS.cream, () => nextLevel()], ['Rebuild', CSS.cream, CSS.navyDark, () => rebuild()]];
  } else {
    const why = explainFailure(sim);
    resultData = {
      success, title: 'FAILED', line: pick(FAIL_LINES), what: why.what, fix: why.fix,
      rows: [['Money in the river', money(cost), CSS.terracotta], ['Members broken', String(sim.brokenCount)]],
    };
    defs = [['Rebuild', CSS.terracotta, CSS.cream, () => rebuild()], ['Retry', CSS.cream, CSS.navyDark, () => retry()]];
  }
  defs.push(['Replay', CSS.sage, CSS.navyDark, () => startReplay()], ['Menu', CSS.navy, CSS.cream, () => gotoTitle()]);
  resultPanel.redraw(resultData);
  resultData.id = game.time;
  resultData.acts = defs.map(([label, , , fn]) => [label, fn, label === 'Replay' && !canReplay]);
  defs.forEach(([label, bg, fg, fn], i) => { resBtns[i].set({ label, bg, fg, disabled: label === 'Replay' && !canReplay }); resBtns[i].onClick = fn; });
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
    const yaw = Math.atan2(-_v2.x, -_v2.z) - side * 0.36;        // beside the wreck, but well inside the view
    resultPanel.position.set(_v1.x - Math.sin(yaw) * 2.3, _v1.y + 0.05 + side * 0.25, _v1.z - Math.cos(yaw) * 2.3);
    resultPanel.rotation.set(0, yaw, 0);
  } else {
    camera.getWorldQuaternion(_q1);
    const aspect = camera.aspect;
    _v2.set(side * Math.min(1.08, Math.max(0, 0.67 * aspect - 0.12)), 0.05 + side * 0.24, -1.9).applyQuaternion(_q1);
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
  refreshStressBtn();
  if (game.truck) { scene.remove(game.truck.group); game.truck.dispose(); }
  game.truck = new Truck(game.level.truck, mirrorRT ? mirrorRT.texture : null);
  scene.add(game.truck.group);
  if (TOUCH) for (const m of game.truck.sideScreen) m.visible = false;      // (the pedals sit there; the phone shows the stress at the top)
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

// Keep what the last test showed, for the stress map on the drawing.
function keepResults() {
  const sim = game.sim;
  if (!sim || (!sim.first && sim.truck.wheels[1].x < 1)) return;       // the truck never got onto the bridge
  builder.setResults(testResults(sim));
  refreshStressBtn();
}

function clearRun() {
  keepResults();
  tweens.clear();
  endReplay(true);
  stageBoard.mesh.visible = false; game.braceT = 99; game.braceRun = false; game.boardUntilMoving = false;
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
    : TOUCH ? 'Swipe along the dots to build, or tap one joint and then the next.' : 'Drag from a joint to a grid point.  Right-click deletes.';
  phone.z = 1; phone.x = phone.y = 0;
  toolbar.show(); setTool(builder.tool === 'delete' ? 'road' : builder.tool); refreshToolbar();
  tweens.add(0.5, k => { game.extrude = Math.min(game.extrude, 1 - k); });
  setView('platform', 1.3);
  setHint('build');
  builder.say('', false, 0);               // (a message from the previous level must not linger)
  if (builder.results && builder.showStress) builder.say(builder.results.first ? 'Colours show the last test. The marked member broke first.' : 'Colours show the last test: green is easy, red is close to breaking.', false, 7);
}

// ---------- 2D -> 3D caption ----------
// A board above the bridge says what is being added while the flat drawing becomes a 3D bridge.
const stageBoard = new TextPlane(14, 2.5, (ctx, W, H, d) => {
  ctx.textBaseline = 'middle'; ctx.textAlign = 'center';
  ctx.fillStyle = 'rgba(43,45,66,0.9)'; roundRect(ctx, 0, 0, W, H, H * 0.16); ctx.fill();
  ctx.fillStyle = CSS.sand; ctx.font = `800 ${H * 0.2}px ${FONT}`;
  ctx.fillText(d.head, W / 2, H * 0.22);
  ctx.fillStyle = CSS.cream; ctx.font = `800 ${H * 0.25}px ${FONT}`;
  ctx.fillText(d.title, W / 2, H * 0.52);
  ctx.fillStyle = CSS.muted; ctx.font = `600 ${H * 0.15}px ${FONT}`;
  ctx.fillText(d.sub, W / 2, H * 0.81);
}, 110);
stageBoard.mesh.renderOrder = 9; stageBoard.mesh.visible = false;
scene.add(stageBoard.mesh);
function stageCaption(stage) {      // (stage: 0 to 3, not the screen)
  const m = game.brace || builder.braceCache().model;
  const of = m.overhead ? 4 : 2;            // a bridge with nothing above the road has no overhead stages
  const S = [
    ['Two trusses', `Your drawing is copied ${DECK_W} m apart and the road goes between the two.`],
    ['Floor beams and bottom lateral bracing', m.below ? 'Cross beams under the deck, X bracing and cross frames below it.' : 'Cross beams under every deck joint, with X bracing between them.'],
    ['Top struts and top lateral bracing', 'Cross beams and X bracing tie the two top chords together.'],
    ['Portal and sway bracing', 'Knee braces under the top struts keep the trusses upright.'],
  ];
  const [title, sub] = S[stage];
  game.caption = [`FROM 2D TO 3D  ${stage + 1} / ${of}`, title];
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
  stageBoard.set(stage + title + sub + of, { head: `FROM 2D TO 3D   ${stage + 1} / ${of}`, title, sub });
  if (game.truck) {
    const short = [['Two trusses', 'with the road between them'], ['Floor beams', 'and bracing under the deck'], ['Top struts', 'and top lateral bracing'], ['Knee braces', 'portal and sway bracing']][stage];
    game.truck.setDisplay({ title: `FROM 2D TO 3D  ·  ${stage + 1} / ${of}`, line1: short[0], line2: short[1], hint: stage && !TOUCH ? 'Press the gas to skip' : '' });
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
  if (game.drives++ < 3 && !game.sim.brokenCount) controlsBoard(); else tweens.after(1.6, () => { stageBoard.mesh.visible = false; });
}

// How to drive, on the board over the bridge entrance. It goes away once the truck is moving.
function controlsBoard() {
  const two = input.xr.filter(c => c.src).length > 1;
  const [title, sub] = !presenting() ? ['W: gas    S: brake    A / D: steer', 'Drag to look around.  C: outside camera.  R: back to the drawing.']
    : two ? ['Right trigger: gas    Left trigger: brake', `${settings.tilt ? 'Tilt both hands like a steering wheel' : 'Steer with a thumbstick'}.  Hold B or Y: back to the drawing.`]
    : ['Trigger: gas    Grip: brake', `${settings.tilt ? 'Tilt your hand' : 'Use the thumbstick'} to steer.  Hold B or Y: back to the drawing.`];
  stageBoard.mesh.scale.setScalar(0.5);
  stageBoard.mesh.position.set(1.2, GRID + 1.2, 0);
  stageBoard.mesh.rotation.set(0, -Math.PI / 2, 0);
  stageBoard.set('drive' + title + sub, { head: 'YOUR TURN TO DRIVE', title, sub });
  stageBoard.mesh.visible = true;
  game.boardUntilMoving = true;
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
  rec.reset(sim);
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
// ---------- replay ----------
// The run again from outside: slow motion around the moment the first member breaks, or the whole
// crossing if it held. A marker shows which member went first.
const tagRing = new THREE.Mesh(new THREE.RingGeometry(0.82, 1, 36), new THREE.MeshBasicMaterial({ color: PAL.red, transparent: true, depthTest: false, depthWrite: false, fog: false, toneMapped: false, side: THREE.DoubleSide }));
tagRing.renderOrder = 20; tagRing.visible = false; scene.add(tagRing);
const tagBoard = new TextPlane(5.4, 0.8, (ctx, W, H, d) => {
  ctx.fillStyle = d.red ? 'rgba(229,72,77,0.95)' : 'rgba(43,45,66,0.9)'; roundRect(ctx, 0, 0, W, H, H * 0.3); ctx.fill();
  ctx.fillStyle = CSS.cream; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  let s = H * 0.5; ctx.font = `800 ${s}px ${FONT}`;
  const w = ctx.measureText(d.text).width; if (w > W * 0.92) ctx.font = `800 ${s * W * 0.92 / w}px ${FONT}`;
  ctx.fillText(d.text, W / 2, H / 2 + 2);
}, 130);
tagBoard.mesh.material.depthTest = false; tagBoard.mesh.renderOrder = 21; tagBoard.mesh.visible = false; scene.add(tagBoard.mesh);
const skipBoard = new TextPlane(5.4, 0.7, (ctx, W, H, d) => {
  ctx.fillStyle = 'rgba(43,45,66,0.85)'; roundRect(ctx, 0, 0, W, H, H * 0.3); ctx.fill();
  ctx.fillStyle = CSS.cream; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.font = `700 ${H * 0.48}px ${FONT}`; ctx.fillText(d, W / 2, H / 2 + 2);
}, 110);
skipBoard.mesh.renderOrder = 21; skipBoard.mesh.visible = false; scene.add(skipBoard.mesh);

function startReplay() {
  if (!rec.ready || rec.sim !== game.sim || game.state === 'replay') return;
  const sim = game.sim, f = sim.first, gap = game.level.gap;
  let from, to, rate;
  const F = rec.frames;
  if (!game.success) {
    const hit = rec.events.find(e => e.ev.type === 'splash' || e.ev.type === 'wreck');
    const tb = f ? f.t : hit ? hit.t : F[F.length - 1].t;
    from = tb - 1.6; to = Math.max(tb + 2.5, Math.min(tb + 7, (hit ? hit.t : tb) + 1.3));
    rate = t => (t > tb - 0.45 && t < tb + 1.0 ? 0.22 : 0.65);
  } else {
    const on = F.find(q => q.w[2] > -3), off = F.find(q => q.w[0] > gap + 1);
    from = on ? on.t : F[0].t; to = off ? off.t : F[F.length - 1].t;
    const r = clamp((to - from) / 11, 1, 6);
    rate = () => r;
  }
  const p = new Player(rec, from, to);
  game.replay = { p, rate, back: game.state, backView: game.view, T: 0, hold: 0, dur: 0, x: 0, y: 0, f: game.success ? null : f, started: false };
  game.shown = p.sim; game.rate = rate(from);
  const w = p.sim.w;
  game.replay.x = f && !game.success ? (f.x + w[2]) / 2 : (w[0] + w[2]) / 2; game.replay.y = 0;
  game.skipReplay = false;
  game.state = 'replay'; game.stateT = 0; game.panelShown = false; resultPanel.hide();
  hud.cam.style.display = 'none';
  hud.hint.textContent = game.success ? 'Replay\nClick or Enter: skip' : 'Replay in slow motion\nClick or Enter: skip';
  if (game.replay.f) tagBoard.set('f' + f.k + f.t, { text: 'Broke first: ' + modeName(f), red: true });
  // VR: one fixed spot over the river (no moving camera), far enough back to see it all
  const vx = clamp(game.success ? gap / 2 : game.replay.x, 5, gap - 5), vz = game.success ? clamp(gap * 0.42, 13, 23) : 13.5;
  game.replayCam = new THREE.Vector3(vx, 1.6, vz);
  if (presenting()) {
    skipBoard.set('s', 'Replay  ·  trigger: skip');
    skipBoard.mesh.position.set(vx, 1.6 + vz * 0.36, 0); skipBoard.mesh.scale.setScalar(vz / 14); skipBoard.mesh.visible = true;
  }
  audio.whoosh();
  setView('replay', 0.9, () => { if (game.replay) game.replay.started = true; });
}

function updateReplay(dt) {
  const R = game.replay, p = R.p, s = p.sim;
  R.T += dt;
  const skip = game.stateT > 0.5 && (game.skipReplay || input.pressed('Enter') || input.pressed('Escape') || input.pressed('Space') || input.pointers.some(q => q.active && q.justPressed && !q.uiPanel));
  if (R.started && R.T > (presenting() ? 0.4 : 0.5) && !p.done) {
    game.rate = damp(game.rate, R.rate(p.t), 9, dt);
    p.advance(dt * game.rate, (ev, z) => {
      if (bridgeEvent(ev, true)) return;
      if (ev.type === 'splash' || ev.type === 'splash2') { particles.splash(ev.x, z, 0.9); particles.wall(ev.x, z, 0.6); ripples.burst(ev.x, z, 0.9); audio.splash(); }
    });
  }
  if (p.done) { game.rate = 1; R.hold += dt; }
  // what the camera looks at: the truck, pulled toward the member that breaks first
  const tx = (s.w[0] + s.w[2]) / 2, ty = (s.w[1] + s.w[3]) / 2 - 0.5;
  const near = R.f ? clamp(1 - (p.t - R.f.t) / 1.6, 0, 1) * 0.6 : 0;
  R.x = damp(R.x, R.f ? tx + (R.f.x - tx) * near : tx, 3.5, dt); R.y = damp(R.y, R.f ? ty + (R.f.y - ty) * near : ty, 3.5, dt);
  // marker on the first member to break
  const show = R.f && p.t > R.f.t - 0.9 && p.t < R.f.t + 1.6;
  tagRing.visible = tagBoard.mesh.visible = !!show;
  if (show) {
    const m = s.members[R.f.k], a = s.nodes[m.a], b = s.nodes[m.b];
    let x = (a.x + b.x) / 2, y = (a.y + b.y) / 2;
    if (R.f.joint) { const j = s.nodes.find(n => n.gi === R.f.joint[0] && n.gj === R.f.joint[1]); if (j) { x = j.x; y = j.y; } }
    tagRing.position.set(x, y, DECK_W / 2 + 0.3);
    tagRing.scale.setScalar(0.95 + 0.12 * Math.sin(game.time * 9));
    tagBoard.mesh.position.set(x, y + 1.9, DECK_W / 2 + 0.6);
  }
  if (skip || R.hold > 0.9) endReplay(false);
}

// quiet = true: only clean up (another part of the flow takes over)
function endReplay(quiet) {
  const R = game.replay;
  tagRing.visible = false; tagBoard.mesh.visible = false; skipBoard.mesh.visible = false;
  game.shown = null; game.replay = null; game.rate = 1;
  if (!R || quiet) return;
  game.state = R.back; game.stateT = 0;
  setHint('');
  poseTruck();
  setView(R.backView, 0.9, () => { placeResultPanel(true); resultPanel.show(); game.panelShown = true; });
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
    build: 'Drag joint to joint: build\nRight-click: delete\n1 Road · 2 Steel · X Delete\nZ Undo · Enter: Try it' + (builder.results ? '\nT: stress map on / off' : ''),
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
  if (game.shown) { rx = game.shown.w[0]; ry = game.shown.w[1]; fx_ = game.shown.w[2]; fy = game.shown.w[3]; }
  else if (sim) { const w = sim.truck.wheels; rx = w[0].x; ry = w[0].y; fx_ = w[1].x; fy = w[1].y; }
  else { fx_ = START_X; rx = START_X - game.level.truck.wb; ry = fy = 0.55; }
  const pitch = Math.atan2(fy - ry, fx_ - rx);
  const mx = (rx + fx_) / 2, my = (ry + fy) / 2;
  const z = game.shown ? game.shown.z : game.z, psi = game.shown ? game.shown.psi : game.psi;
  t.group.position.set(mx + Math.sin(pitch) * 0.55, my - Math.cos(pitch) * 0.55, z);
  t.group.rotation.set(pitch, -Math.PI / 2 - psi, 0, 'YXZ');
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
  if (!game.panelShown) rec.push(sim, { z: game.z, psi: game.psi, steer });
  poseTruck();
  if (game.boardUntilMoving && active && (tr.speed > 1.2 || tr.wheels[1].x > 0)) { game.boardUntilMoving = false; tweens.after(0.8, () => { stageBoard.mesh.visible = false; }); }

  // events from the simulation
  for (const ev of sim.events) {
    if (!game.panelShown) rec.event(sim, ev, game.z);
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
      hint: TOUCH ? '' : presenting() ? 'Hold B / Y: back to drawing' : (game.autopilot ? 'Autopilot on (P)' : 'R: rebuild   C: camera'),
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
function bridgeEvent(ev, replay = false) {
  if (ev.type === 'break') {
    audio.snap((ev.nth < 6 ? 1 : 0.55) * (replay ? 0.7 : 1));
    for (const z of [-1, 1]) particles.sparks(ev.x, ev.y, z * DECK_W / 2, 9);
    particles.dust(ev.x, ev.y, 0, 7, 0xd8d4c8, 3, 0.2);          // small chips: big ones look like boulders from the cab
    if (!replay) input.pulseAll(0.9, 90);
    return true;
  }
  if (ev.type === 'open') {
    audio.snap(0.8); audio.thud(0.6);
    particles.dust(ev.x, ev.y, 0, 14, 0x5b5f7d, 5, 0.2);
    return true;
  }
  if (ev.type === 'plop') {
    const z = (Math.random() < 0.5 ? -1 : 1) * DECK_W / 2;
    particles.plop(ev.x, z); ripples.add(ev.x, z, 3, 1.6); audio.plop();
    return true;
  }
  return false;
}

const opened = new Set();          // joints whose road has split open: their floor beam is gone
function drawSim() {
  const sim = game.shown || game.sim;
  view.begin(game.extrude);
  const nodes = sim.nodes;
  opened.clear();
  for (const m of sim.members) {
    if (m.broken) continue;
    const a = nodes[m.a], b = nodes[m.b];
    const col = m.debris ? debrisColor : stressColor(m.shown, _c1);
    const open = m.type === 'road' ? (game.shown ? m.openK : openness(sim, m)) : 0;
    if (open > 0) opened.add(m.a).add(m.b);
    view.member(a.x, a.y, b.x, b.y, m.type === 'road', col, 1, 1, open);
  }
  for (let i = 0; i < sim.nOrig; i++) {
    const n = nodes[i];
    if (!game.usedNode[i]) continue;
    const z = game.brace.zone[i];
    const bs = z === 2 ? 2 : 1;
    view.joint(n.x, n.y, n.fixed ? anchorColor : jointColor, 1, z > 0 && z < 4 && !opened.has(i), z === 1 ? -0.28 : 0, z ? braceGrow(bs, game.braceT, n.x, game.level.gap) : 0, z ? braceFresh(bs, game.braceT, n.x, game.level.gap) : 0);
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
  } else if (game.view === 'platform' && TOUCH) {
    phoneBuildPose(P, Q);
  } else if (game.view === 'platform') {
    P.set(p.x, 1.6, p.z);
    Q.setFromEuler(_e1.set(-0.15, 0, 0, 'YXZ'));
  } else if (game.view === 'replay' && game.replay) {
    // a slow sweep past the bridge at the height of the action
    const R = game.replay, a = clamp(R.T * (R.f ? 0.07 : 0.05) - 0.42, -0.42, 0.5), D = R.f ? 12.5 : 15.5;
    const g = game.level.gap, y = Math.max(WATER_Y + 2, R.y + (R.f ? 1.4 : 3.2));
    P.set(y < 2 ? clamp(R.x + Math.sin(a) * D, 2.5, g - 2.5) : R.x + Math.sin(a) * D, y, Math.cos(a) * D + 1);
    _v1.set(R.x, R.y + 0.4, 0);
    Q.setFromRotationMatrix(_m4.lookAt(P, _v1, Y));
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
      Q.setFromEuler(_e1.set(cam.pitch - (TOUCH ? 0.245 : 0.19) + cam.lookPitch, truckYaw() + cam.lookYaw, 0, 'YXZ'));
    }
  }
  // free look while driving: drag with the mouse, eases back on release
  if ((st === 'drive' || st === 'result') && input.mouse.down && !input.mousePtr.uiPanel) {
    const turn = TOUCH ? 0.007 : 0.004;
    cam.lookYaw = clamp(cam.lookYaw - input.mouse.dx * turn, -2.4, 2.4);
    cam.lookPitch = clamp(cam.lookPitch - input.mouse.dy * turn, -0.9, 0.7);
  } else { cam.lookYaw = damp(cam.lookYaw, 0, 3.5, dt); cam.lookPitch = damp(cam.lookPitch, 0, 3.5, dt); }

  rig.position.set(0, 0, 0); rig.rotation.set(0, 0, 0);
  let kf = 1;
  if (cam.blendT < 1) {
    cam.blendT = Math.min(1, cam.blendT + dt / cam.blendDur);
    const k = kf = easeInOut(cam.blendT);
    // leaving or entering the cab while it moves: the starting point travels along with the truck
    _v1.copy(cam.fromPos);
    if (cam.blendLift && game.sim && !game.shown) _v1.add(game.truck.group.position).sub(cam.blendRef);
    camera.position.lerpVectors(_v1, P, k);
    camera.position.y += cam.blendLift * Math.sin(Math.PI * Math.min(1, (cam.blendIn ? 1 - k : k) * 1.15));      // (highest near the cab)
    camera.quaternion.slerpQuaternions(cam.fromQuat, Q, k);
  } else { camera.position.copy(P); camera.quaternion.copy(Q); }
  if (TOUCH) phoneLens(kf, dt);
}

// ---------- phone camera ----------
// The drawing faces the player squarely and fills the space between the buttons. Two fingers zoom and move it.
const phone = { z: 1, x: 0, y: 0, fov: 50, s: 1 };
function phoneBuildPose(P, Q) {
  const L = game.level, r = touch.region, W = stage.w, H = stage.h;
  const x0 = -0.7 * GRID, x1 = L.gap + 0.7 * GRID, y0 = (GRID_MIN_J - 0.35) * GRID, y1 = (GRID_MAX_J + 0.4) * GRID;
  const s0 = Math.min(r.w / (x1 - x0), r.h / (y1 - y0));             // pixels per metre with everything in view
  const d0 = world.platform.z - 2.2 - DECK_W / 2;                    // distance from the drawing
  const rx = r.x + r.w / 2, ry = r.y + r.h / 2, cx = (x0 + x1) / 2, cy = (y0 + y1) / 2;
  const q = input.pinch;
  if (q && game.state === 'build') {
    // keep the point under the fingers where it is
    const s = s0 * phone.z, wx = phone.x + (q.x - q.dx - rx) / s, wy = phone.y - (q.y - q.dy - ry) / s;
    phone.z = clamp(phone.z * q.k, 1, 3.2);
    const s2 = s0 * phone.z;
    phone.x = wx - (q.x - rx) / s2; phone.y = wy + (q.y - ry) / s2;
  }
  const s = phone.s = s0 * phone.z, open = clamp((phone.z - 1) * 4, 0, 1);
  const mx = Math.max(0, (L.gap + 4.8 * GRID - r.w / s) / 2) * open, my = Math.max(0, ((GRID_MAX_J - GRID_MIN_J + 1.2) * GRID - r.h / s) / 2) * open;
  phone.x = clamp(phone.x, -mx, mx); phone.y = clamp(phone.y, -my, my);
  phone.fov = THREE.MathUtils.radToDeg(2 * Math.atan(H / 2 / (s0 * d0)));
  P.set(cx + phone.x - (rx - W / 2) / s, cy + phone.y + (ry - H / 2) / s, DECK_W / 2 + d0 / phone.z);
  Q.identity();
  // labels on the drawing: a fixed size on the screen, clear of the buttons
  builder.touchRing = 30 / (s * 0.36 * K); builder.selRing = 17 / (s * 0.36 * K);
  const K1 = builder.labelScale = 21 / s, half = 2.8 * K * K1;
  builder.labelX = [cx + phone.x - r.w / 2 / s + half, cx + phone.x + r.w / 2 / s - half];
  if (game.state === 'launch') {
    // step to the side while the flat drawing becomes a 3D bridge
    const k = easeInOut(clamp(game.stateT / 1.3, 0, 1));
    P.x -= 13 * k; P.y += 6 * k;
    _v1.set(cx, 0, 0); Q.slerp(_q1.setFromRotationMatrix(_m4.lookAt(P, _v1, Y)), k);
  }
}
// Field of view per scene, and a sideways shift that keeps the truck clear of the result card.
function phoneLens(k, dt) {
  const wide = (deg, lo, hi) => clamp(THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(deg * Math.PI / 360) / camera.aspect)), lo, hi);
  const want = game.state !== 'title' && game.view === 'platform' ? phone.fov : game.view === 'cockpit' && game.camMode === 'cockpit' ? wide(104, 58, 70) : wide(92, 48, 66);
  cam.fov = lerp(cam.fromFov, want, k);
  cam.shift = damp(cam.shift, game.panelShown && game.state !== 'replay' ? 0.2 : 0, 5, dt);
  if (Math.abs(camera.fov - cam.fov) < 1e-3 && Math.abs(cam.shift - (cam.shown || 0)) < 1e-4) return;
  camera.fov = cam.fov; cam.shown = cam.shift;
  if (cam.shift > 0.002) camera.setViewOffset(stage.w, stage.h, cam.shift * stage.w, 0, stage.w, stage.h);
  else { camera.clearViewOffset(); camera.updateProjectionMatrix(); }
}
// What the phone screens show, once per frame.
const _tip = { x: 0, y: 0, a: 0 };
function syncTouch() {
  const st = game.state, sim = game.sim;
  const mode = st === 'title' || st === 'boot' ? 'title' : st === 'build' ? 'build' : st === 'launch' ? 'launch' : st === 'replay' ? 'replay' : game.panelShown ? 'result' : st === 'drive' ? 'drive' : 'watch';
  let finger = null;
  const empty = !builder.members.length;
  if (mode === 'build' && empty && cam.blendT >= 1) {
    // the first move: swipe from the left anchor along the road
    const t = game.time % 2.8, k = easeInOut(clamp((t - 0.5) / 1.6, 0, 1));
    _v1.set(k * 4 * GRID, 0, DECK_W / 2).project(camera);
    _tip.x = (_v1.x + 1) / 2 * stage.w; _tip.y = (1 - _v1.y) / 2 * stage.h; _tip.a = clamp(t * 4, 0, 1) * clamp((2.6 - t) * 4, 0, 1);
    finger = _tip;
  }
  touch.sync({
    mode, level: game.levelIndex, best, music: settings.music, gfx: settings.rich ? 'Rich' : 'Classic',
    cost: builder.cost, tool: builder.tool, tip: builder.shownHint || '', warn: !!builder.shownWarn, empty, drawing: !!(builder.drag || builder.sel), finger,
    hasStress: !!builder.results, stressOn: builder.showStress, zoomed: phone.z > 1.04,
    capHead: game.caption ? game.caption[0] : '', capText: game.caption ? game.caption[1] : '', canSkip: game.braceRun && game.braceT > 0.3,
    stress: sim ? sim.maxRatioNow : 0, broken: !!(sim && sim.brokenCount), coach: !!game.boardUntilMoving, result: resultData,
  });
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
  if (!inCab || (!force && (game.frame & (quality.tier >= 2 || TOUCH ? 3 : 1)))) return;
  if (quality.tier >= 3) { if (!force && game.mirrorFrozen) return; game.mirrorFrozen = true; }      // one still picture instead of live mirrors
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

  if (game.truckShadow) game.truckShadow.visible = game.shown ? Math.min(game.shown.w[1], game.shown.w[3]) > -0.4 : !(game.sim && (game.sim.truck.airT > 0.2 || game.sim.truck.inWater));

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
    if (input.pressed('KeyT') && builder.results) toggleStressMap();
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
    if (game.state === 'replay') { updateReplay(dt); poseTruck(); }
    else if (game.state === 'launch') {
      if (game.braceRun) {
        game.braceT += dt;
        const stage = game.braceT < BRACE_T[2] || !game.brace.overhead ? 1 : game.braceT < BRACE_T[3] ? 2 : 3;
        if (stage !== game.braceStage) { stageCaption(stage); audio.joint(); input.pulseAll(0.25, 40); }
        // skip: the player presses the gas, or the bridge is already coming down under its own weight
        if ((game.braceT > 0.5 && input.drive().gas > 0.6) || game.sim.brokenCount > 0) { if (game.sim.brokenCount) stageBoard.mesh.visible = false; startDriving(); }
      }
      game.sim.advance(dt, { drive: 0, brake: 1 });
      rec.push(game.sim, { z: 0, psi: 0, steer: 0 });
      for (const ev of game.sim.events) { rec.event(game.sim, ev, 0); bridgeEvent(ev); }      // a bridge can already fail under its own weight
      game.sim.events.length = 0; poseTruck();
    }
    else updateDrive(dt);
  }
  if (game.sim) drawSim(); else builder.draw(game.extrude);

  const tr = game.sim ? game.sim.truck : null, S = game.shown;
  if (game.truck) {
    game.truck.update(dt, {
      speed: S ? S.speed : tr ? tr.speed : 0, odo: S ? S.odo : tr ? tr.odo : 0, steer: S ? S.steer : game.steer, throttle: S ? 0 : game.throttle,
      running: !(tr && tr.inWater), stress: game.sim ? game.sim.maxRatioNow : 0,
    });
  }

  if (xr) xrCamera(dt); else desktopCamera(dt);
  if (game.panelShown) placeResultPanel(false);

  // comfort vignette while moving (VR), and ray visibility
  const moving = tr && (game.state === 'drive' || game.state === 'sunk') && game.view === 'cockpit';
  fx.vigTarget = xr && settings.vignette && moving ? clamp(Math.abs(tr.speed) / 7, 0, 1) * 0.8 + (tr.airborne ? 0.15 : 0) : 0;
  input.raysVisible = !(game.state === 'drive' || game.state === 'launch' || game.state === 'replay' || (game.state === 'sunk' && !game.panelShown));

  camera.getWorldPosition(_v1);
  world.update(dt, _v1);
  particles.update(dt * game.rate, _v1); ripples.update(dt * game.rate); fx.update(dt);     // (rate < 1 in a slow-motion replay)
  input.drawRays();
  input.endFrame();
  if (TOUCH) syncTouch();
}

function toggleCam() {
  game.camMode = game.camMode === 'cockpit' ? 'cinematic' : 'cockpit';
  cam.chaseInit = false; cam.seatInit = false;
  if (!presenting()) startBlend(1.1, 2.2, game.camMode === 'cockpit');
  hud.cam.textContent = 'Camera: ' + (game.camMode === 'cockpit' ? 'Cockpit' : 'Cinematic');
}

function render(force) {
  renderMirror(force);
  renderer.render(scene, camera);
}

// ---------- loop ----------
const clock = new THREE.Clock();
renderer.setAnimationLoop(() => {
  const raw = clock.getDelta(), dt = Math.min(raw, 1 / 30);
  if (stage.paused) return;                           // waiting for the phone to be turned
  if (TOUCH && !MANUAL) quality.sample(raw * 1000, ['build', 'launch', 'drive'].includes(game.state));
  if (presenting() && !MANUAL) quality.sample(raw * 1000, game.xrPlaced && ['title', 'build', 'launch', 'drive'].includes(game.state));
  if (MANUAL && !presenting() && !api.live) return;
  update(dt);
  render();
});

function layout() {
  if (presenting()) return;
  const moved = stage.measure();
  if (TOUCH) { if (moved) { input.releaseTouch(); quality.clear(); } touch.layout(); if (!moved) return; }
  camera.aspect = stage.w / stage.h;
  camera.clearViewOffset(); cam.shown = 0;
  camera.updateProjectionMatrix();
  renderer.setSize(stage.w, stage.h);
}
window.addEventListener('resize', layout);
if (TOUCH) {
  // phones report their new size late after being turned, and again when the address bar slides away
  const later = () => { layout(); for (const ms of [80, 300, 700, 1300]) setTimeout(layout, ms); };
  window.addEventListener('orientationchange', later);
  document.addEventListener('fullscreenchange', later);
  if (window.visualViewport) window.visualViewport.addEventListener('resize', layout);
  document.addEventListener('visibilitychange', () => { if (document.hidden) input.releaseTouch(); });
}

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
      if (want) { session.updateTargetFrameRate(want).catch(() => {}); quality.hz = want; }
    }
  } catch (e) { /* optional */ }
}
renderer.xr.addEventListener('sessionstart', () => {
  hud.overlay.classList.add('in-vr');
  hud.vr.textContent = 'Exit VR';
  game.xrPlaced = false; game.xrWait = 0;
  quality.reset(72); world.setLite(false); game.mirrorFrozen = false;
  applyGraphics();
  if (game.state === 'build') builder.baseHint = 'Trigger: drag from a joint to a grid point.  Grip: delete.  B / Y: undo.';
});
renderer.xr.addEventListener('sessionend', () => {
  hud.overlay.classList.remove('in-vr');
  hud.vr.textContent = 'Enter VR';
  stage.measure();
  camera.fov = 68; camera.aspect = stage.w / stage.h; camera.updateProjectionMatrix();
  renderer.setSize(stage.w, stage.h);
  fx.snapFade(0);
  quality.reset(72, false); world.setLite(false); game.mirrorFrozen = false;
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
      panel: game.panelShown, replay: !!game.replay, stars: resultData && resultData.success ? resultData.stars : 0, why: resultData && !resultData.success ? resultData.what : '', time: game.time, xr: presenting(), truckTop: game.truckTop, rich: settings.rich,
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
  toggleGraphics, replay: startReplay, best,
  internals: { quality, rec, stageBoard, tagBoard, tagRing, game, builder, view, settings, store, input, stage, get touch() { return touch; }, phone, renderer, scene, camera, rig, world, player, cam, ui, titlePanel, toolbar, resultPanel, audio, fx },
};

// ---------- phone screens ----------
if (TOUCH) {
  // the in-world panels and boards make way for the phone's own screens
  for (const p of [titlePanel, toolbar, resultPanel]) { p.show = () => {}; p.hide(); }
  for (const m of [stageBoard.mesh, skipBoard.mesh, builder.board.mesh]) m.layers.set(31);
  builder.touch = true;
  quality.reset(60);
  touch = new TouchUI(stage, input, audio, {
    start: () => startBuild(game.levelIndex), level: i => { if (i !== game.levelIndex) setLevel(i); }, menu: gotoTitle,
    tool: setTool, undo: () => builder.undo(), clear: () => builder.clear(), try: tryIt, stress: toggleStressMap,
    fit: () => { phone.z = 1; phone.x = phone.y = 0; },
    example: () => { builder.pushHistory(); builder.load(strongDesign(game.level), true); builder.say('This one holds, for two stars. Can you do it for less?', false, 6); },
    music: toggleMusic, gfx: toggleGraphics,
    skip: () => { if (game.braceRun) startDriving(); }, skipreplay: () => { game.skipReplay = true; },
    rebuild, cam: toggleCam, horn: () => audio.honk(),
  });
  touch.onLayout = layout;
}

// ---------- boot ----------
setLevel(game.levelIndex);
applyGraphics();
gotoTitle();
cam.blendT = 1;
refreshTitle();
hud.overlay.classList.remove('loading');
if (TEST) runSelfTest(api);
