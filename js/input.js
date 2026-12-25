// Unified input: mouse + keyboard on desktop, XR controllers (XRInputSource + gamepad) in VR.
// Exposes "pointers" (rays with a pressed state) for UI/building and analog drive controls.
import * as THREE from '../vendor/three.module.min.js';
import { PAL } from './config.js';
import { clamp, Parts, vcMaterial } from './util.js';

const _v = new THREE.Vector3(), _q = new THREE.Quaternion(), _m = new THREE.Matrix4();

function makePointer(id) {
  return {
    id, active: false, origin: new THREE.Vector3(), dir: new THREE.Vector3(0, 0, -1),
    pressed: false, justPressed: false, justReleased: false,
    alt: false, justAlt: false,          // squeeze / right mouse button
    ui: null, uiDist: Infinity, uiPanel: false, consumed: false, hitDist: 0, haptic: null,
  };
}

export class Input {
  constructor(renderer, camera, rig) {
    this.renderer = renderer; this.camera = camera; this.rig = rig;
    this.keys = new Set(); this.keyDown = new Set();
    this.mouse = { x: 0, y: 0, down: false, right: false, inside: false, dx: 0, dy: 0, moved: 0 };
    this.mousePtr = makePointer('mouse');
    this.pointers = [this.mousePtr];
    this.xr = [];
    this.tiltSteer = true;
    this.anyGesture = null;     // callback on first user gesture (audio unlock)
    this.raysVisible = true;
    this._edge = { m: false, r: false };
    this.touch = null;                                  // set by enableTouch on phones and tablets
    this.touchDrive = { gas: 0, brake: 0, steer: 0 };   // on-screen pedals and steering
    this.pinch = null;                                  // two fingers on the scene: { x, y, dx, dy, k } since the last frame

    const el = renderer.domElement;
    const setMouse = e => {
      if (this.touch) { this._place(e); return; }
      const r = el.getBoundingClientRect();
      this.mouse.x = ((e.clientX - r.left) / r.width) * 2 - 1;
      this.mouse.y = -((e.clientY - r.top) / r.height) * 2 + 1;
      this.mouse.inside = true;
    };
    const finger = e => { if (!this.touch) return false; if (e.pointerType === 'mouse') this.lastPtr = 'mouse'; return e.pointerType !== 'mouse'; };      // (fingers: see enableTouch)
    el.addEventListener('pointermove', e => { if (finger(e)) return; setMouse(e); this.mouse.dx += e.movementX || 0; this.mouse.dy += e.movementY || 0; });
    el.addEventListener('pointerdown', e => {
      if (finger(e)) return;
      setMouse(e); this._gesture();
      if (e.button === 2) this.mouse.right = true; else this.mouse.down = true;
      try { el.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    });
    const up = e => { if (finger(e)) return; if (e.button === 2) this.mouse.right = false; else this.mouse.down = false; };
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', e => { if (finger(e)) return; this.mouse.down = false; this.mouse.right = false; });
    el.addEventListener('pointerleave', e => { if (finger(e)) return; this.mouse.inside = false; });
    el.addEventListener('contextmenu', e => e.preventDefault());
    window.addEventListener('keydown', e => {
      if (e.repeat) return;
      this._gesture();
      this.keys.add(e.code); this.keyDown.add(e.code);
      if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) e.preventDefault();
    });
    window.addEventListener('keyup', e => this.keys.delete(e.code));
    window.addEventListener('blur', () => { this.keys.clear(); this.mouse.down = false; this.mouse.right = false; });

    // XR controllers
    for (let i = 0; i < 2; i++) {
      const ray = renderer.xr.getController(i);
      const grip = renderer.xr.getControllerGrip(i);
      const c = { index: i, ray, grip, src: null, hand: 'none', ptr: makePointer('xr' + i), trig: 0, sq: 0, btn: {}, prev: {}, stickX: 0, stickY: 0 };
      ray.addEventListener('connected', e => { c.src = e.data; c.hand = e.data.handedness; ray.visible = grip.visible = true; });
      ray.addEventListener('disconnected', () => { c.src = null; c.hand = 'none'; });
      c.ptr.haptic = (strength, ms) => this.pulse(c, strength, ms);

      // visible ray + dot
      const lineGeo = new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, -1)]);
      c.line = new THREE.Line(lineGeo, new THREE.LineBasicMaterial({ color: PAL.cream, transparent: true, opacity: 0.75, fog: false }));
      c.line.frustumCulled = false;
      ray.add(c.line);
      c.dot = new THREE.Mesh(new THREE.SphereGeometry(1, 12, 8), new THREE.MeshBasicMaterial({ color: PAL.terracotta, fog: false, depthTest: false, transparent: true }));
      c.dot.renderOrder = 50;
      ray.add(c.dot);
      // simple controller body
      const parts = new Parts();
      parts.box(0.045, 0.045, 0.13, 0, -0.01, 0.045, PAL.cream, 0.5);
      parts.cyl(0.03, 0.03, 0.02, 12, 0, 0.012, 0.0, PAL.terracotta, 0.5);
      c.body = new THREE.Mesh(parts.build(), vcMaterial());
      grip.add(c.body);
      rig.add(ray); rig.add(grip);
      this.xr.push(c);
      this.pointers.push(c.ptr);
    }
  }

  // ---- fingers on the scene ----
  // One finger is the pointer (draw, look around). Two fingers put down together zoom and move the
  // drawing. The browser's own list of fingers (targetTouches) is read again on every event, so a
  // finger whose lifting was never reported cannot be mistaken for a second one later.
  enableTouch(stage) {
    const T = this.touch = { stage, main: null, mode: '', latch: false, t0: 0, from: null, last: null, span: null };
    const el = this.renderer.domElement, on = (type, fn) => el.addEventListener(type, e => { if (e.cancelable) e.preventDefault(); this.lastPtr = 'touch'; this.touched = true; fn(e, [...e.targetTouches]); }, { passive: false });
    on('touchstart', (e, all) => {
      const f = e.changedTouches[0], now = performance.now();
      if (all.length < 2 || T.main === null && T.mode !== 'zoom') this._press(f);
      else if (T.mode === 'draw') {
        const moved = Math.hypot(T.last.x - T.from.x, T.last.y - T.from.y), still = moved < 12;
        if (moved < 30 && now - T.t0 < 400) { T.mode = 'zoom'; T.main = null; T.latch = false; T.span = null; this.mouse.down = false; this.mouse.inside = false; }
        else if (still) this._press(f);          // a thumb was only resting on the screen: the new finger draws
      }
      this._gesture();
    });
    on('touchmove', (e, all) => {
      if (T.mode === 'zoom') { if (all.length > 1) this._zoom(all[0], all[1]); return; }
      const f = all.find(q => q.identifier === T.main);
      if (!f) return;
      const q = T.last, r = T.last = this._place(f);
      this.mouse.dx += r.x - q.x; this.mouse.dy += r.y - q.y;
    });
    const lift = cancelled => (e, all) => {
      T.span = null;
      if (T.mode === 'draw' && !all.some(q => q.identifier === T.main)) {
        const f = [...e.changedTouches].find(q => q.identifier === T.main);
        if (f && !cancelled) this._place(f);
        T.main = null; T.mode = ''; this.mouse.down = false;
        if (cancelled) { this.mouse.inside = false; T.latch = false; }
      }
      if (!all.length) { T.mode = ''; T.main = null; this.mouse.down = false; }
      this._gesture();                           // (on a phone, sound may only start when the finger lifts)
    };
    on('touchend', lift(false)); on('touchcancel', lift(true));
  }
  _place(e) {
    const s = this.touch.stage, p = s.local(e.clientX, e.clientY), m = this.mouse;
    m.x = p.x / s.w * 2 - 1; m.y = 1 - p.y / s.h * 2;
    m.inside = true;
    return p;
  }
  _press(f) {
    const T = this.touch, m = this.mouse;
    T.main = f.identifier; T.mode = 'draw'; T.t0 = performance.now(); T.span = null; this.pinch = null;
    T.from = T.last = this._place(f);
    m.dx = m.dy = 0; m.down = true; T.latch = true;
    this._edge.m = false;                        // always a new press, also when the last lift was never reported
  }
  _zoom(f1, f2) {
    const T = this.touch, a = T.stage.local(f1.clientX, f1.clientY), b = T.stage.local(f2.clientX, f2.clientY);
    const c = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.max(20, Math.hypot(a.x - b.x, a.y - b.y)) };
    if (T.span) {
      const P = this.pinch || (this.pinch = { x: c.x, y: c.y, dx: 0, dy: 0, k: 1 });
      P.dx += c.x - T.span.x; P.dy += c.y - T.span.y; P.k *= c.d / T.span.d; P.x = c.x; P.y = c.y;
    }
    T.span = c;
  }
  // (used when the phone is turned upright in the middle of a gesture)
  releaseTouch() {
    if (!this.touch) return;
    Object.assign(this.touch, { main: null, mode: '', latch: false, span: null });
    this.mouse.down = false; this.mouse.inside = false; this.pinch = null;
    this.touchDrive.gas = this.touchDrive.brake = this.touchDrive.steer = 0;
  }

  _gesture() { try { if (this.anyGesture) this.anyGesture(); } catch (e) { /* no sound is better than no game */ } }

  pulse(c, strength = 0.5, ms = 40) {
    const gp = c.src && c.src.gamepad;
    if (!gp) return;
    try {
      if (gp.hapticActuators && gp.hapticActuators[0] && gp.hapticActuators[0].pulse) gp.hapticActuators[0].pulse(strength, ms);
      else if (gp.vibrationActuator && gp.vibrationActuator.playEffect) gp.vibrationActuator.playEffect('dual-rumble', { duration: ms, strongMagnitude: strength, weakMagnitude: strength });
    } catch (e) { /* haptics are optional */ }
  }
  pulseAll(strength, ms) {
    if (this.touch) { if (strength >= 0.5 && this.touched && navigator.vibrate) navigator.vibrate(Math.min(ms, 150)); return; }
    for (const c of this.xr) this.pulse(c, strength, ms);
  }

  pressed(code) { return this.keyDown.has(code); }
  // true once when an XR button goes down on either controller (4 = A/X, 5 = B/Y, 3 = stick)
  xrDown(i) { for (const c of this.xr) if (c.src && c.btn[i] && !c.prev[i]) return true; return false; }
  xrHeld(i) { for (const c of this.xr) if (c.src && c.btn[i]) return true; return false; }

  update(presenting) {
    this.presenting = presenting;
    // --- mouse pointer ---
    const mp = this.mousePtr;
    mp.active = !presenting && this.mouse.inside;
    if (mp.active) {
      this.camera.updateMatrixWorld();
      mp.origin.setFromMatrixPosition(this.camera.matrixWorld);
      mp.dir.set(this.mouse.x, this.mouse.y, 0.5).unproject(this.camera).sub(mp.origin).normalize();
    }
    const down = this.mouse.down || !!(this.touch && this.touch.latch);      // (a very quick tap still counts for one frame)
    if (this.touch) this.touch.latch = false;
    mp.justPressed = down && !this._edge.m;
    mp.justReleased = !down && this._edge.m;
    mp.pressed = down;
    mp.justAlt = this.mouse.right && !this._edge.r;
    mp.alt = this.mouse.right;
    mp.consumed = false;
    this._edge.m = down; this._edge.r = this.mouse.right;

    // --- XR controllers ---
    for (const c of this.xr) {
      const p = c.ptr;
      const gp = c.src && c.src.gamepad;
      c.prev = c.btn; c.btn = {};
      const was = p.pressed, wasAlt = p.alt;
      p.active = presenting && !!c.src && c.ray.visible;
      if (gp) {
        const b = gp.buttons;
        c.trig = b[0] ? b[0].value : 0;
        c.sq = b[1] ? b[1].value : 0;
        for (let i = 0; i < b.length; i++) c.btn[i] = b[i].pressed;
        // xr-standard: axes 2/3 = thumbstick (fall back to 0/1 for touchpad-less profiles)
        const ax = gp.axes;
        c.stickX = ax.length >= 4 ? ax[2] : (ax[0] || 0);
        c.stickY = ax.length >= 4 ? ax[3] : (ax[1] || 0);
      } else { c.trig = 0; c.sq = 0; c.stickX = 0; c.stickY = 0; }
      p.pressed = p.active && (was ? c.trig > 0.3 : c.trig > 0.55);
      p.alt = p.active && (wasAlt ? c.sq > 0.3 : c.sq > 0.6);
      p.justPressed = p.pressed && !was;
      p.justReleased = !p.pressed && was;
      p.justAlt = p.alt && !wasAlt;
      p.consumed = false;
      if (p.active) {
        c.ray.updateMatrixWorld();
        p.origin.setFromMatrixPosition(c.ray.matrixWorld);
        p.dir.set(0, 0, -1).transformDirection(c.ray.matrixWorld);
      }
      c.line.visible = c.dot.visible = p.active && this.raysVisible;
    }
  }

  // Called after UI/builder have decided how far each ray reaches.
  drawRays() {
    for (const c of this.xr) {
      if (!c.line.visible) continue;
      const d = clamp(c.ptr.hitDist || 3, 0.05, 110);
      c.line.scale.z = d;
      c.dot.position.set(0, 0, -d);
      c.dot.scale.setScalar(Math.max(0.006, d * 0.007) * (c.ptr.pressed ? 1.5 : 1));
    }
  }

  endFrame() {
    this.keyDown.clear(); this.mouse.dx = 0; this.mouse.dy = 0; this.pinch = null;
    if (this.touch && !this._edge.m && !this.mouse.down && this.touch.main === null && !this.touch.latch && this.lastPtr !== 'mouse') this.mouse.inside = false;     // a lifted finger points at nothing
  }

  // Analog drive controls from whichever device is in use.
  drive() {
    const k = this.keys;
    let gas = 0, brake = 0, steer = 0, mode = 'keys';
    if (k.has('KeyW') || k.has('ArrowUp')) gas = 1;
    if (k.has('KeyS') || k.has('ArrowDown') || k.has('Space')) brake = 1;
    if (k.has('KeyA') || k.has('ArrowLeft')) steer -= 1;
    if (k.has('KeyD') || k.has('ArrowRight')) steer += 1;
    if (this.touch) { const T = this.touchDrive; gas = Math.max(gas, T.gas); brake = Math.max(brake, T.brake); if (T.steer) steer = T.steer; }
    if (this.presenting) {
      let L = null, R = null;
      for (const c of this.xr) { if (!c.src) continue; if (c.hand === 'left') L = c; else if (c.hand === 'right') R = c; }
      if (L && R) { gas = Math.max(gas, R.trig); brake = Math.max(brake, L.trig, L.sq > 0.5 ? L.sq : 0); }
      else {
        // only one controller: its trigger is the gas and its grip is the brake
        for (const c of this.xr) if (c.src) { gas = Math.max(gas, c.trig); brake = Math.max(brake, c.sq); }
      }
      let stick = 0;
      for (const c of this.xr) if (c.src && Math.abs(c.stickX) > Math.abs(stick)) stick = c.stickX;
      if (Math.abs(stick) > 0.18) { steer = clamp((stick - Math.sign(stick) * 0.18) / 0.82, -1, 1); mode = 'stick'; }
      else if (this.tiltSteer) {
        const t = this.tilt(L, R);
        if (t !== null) { steer = t; mode = 'tilt'; }
      }
    }
    return { gas, brake, steer: clamp(steer, -1, 1), mode };
  }

  // Steering-wheel style: the angle of the line between the two hands (or one controller's roll).
  tilt(L, R) {
    const DEAD = 0.12, FULL = 0.66;   // radians (7 deg dead zone, 38 deg for full lock)
    let ang = null;
    if (L && R && L.grip.visible && R.grip.visible) {
      _v.copy(R.grip.position).sub(L.grip.position);       // rig-local
      const flat = Math.hypot(_v.x, _v.z);
      if (flat > 0.1) ang = -Math.atan2(_v.y, flat);       // right hand lower = steer right
    } else {
      const c = R || L;
      if (c && c.grip.visible) {
        _v.set(1, 0, 0).applyQuaternion(c.grip.quaternion);
        ang = -Math.asin(clamp(_v.y, -1, 1));
      }
    }
    if (ang === null) return null;
    const a = Math.abs(ang);
    if (a < DEAD) return 0;
    return Math.sign(ang) * clamp((a - DEAD) / (FULL - DEAD), 0, 1);
  }
}
