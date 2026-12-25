// In-world UI: canvas-textured panels and buttons that work with VR ray pointers and the mouse.
import * as THREE from '../vendor/three.module.min.js';
import { CSS } from './config.js';
import { roundRect, canvasTexture, FONT, damp, easeOutBack } from './util.js';

const PPM = 900;   // canvas pixels per metre of panel
const _inv = new THREE.Matrix4(), _o = new THREE.Vector3(), _d = new THREE.Vector3();

function basicMat(tex) {
  return new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, fog: false, toneMapped: false });
}

export class Button {
  // opts: w, h, label, sub, bg, fg, onClick, size (font size in m), icon(ctx, cx, cy, s, fg)
  // drag: true makes it a grab handle: onDragStart(p), onDrag(p, grab) every frame while held, onDragEnd()
  constructor(opts) {
    Object.assign(this, { w: 0.3, h: 0.12, label: '', sub: '', bg: CSS.cream, fg: CSS.navyDark, size: 0.042, active: false, disabled: false, icon: null }, opts);
    const ct = canvasTexture(this.w * PPM, this.h * PPM);
    this.canvas = ct.canvas; this.ctx = ct.ctx; this.tex = ct.tex;
    this.mesh = new THREE.Mesh(new THREE.PlaneGeometry(this.w, this.h), basicMat(this.tex));
    this.mesh.renderOrder = 12;
    this.mesh.userData.button = this;
    this.hover = 0; this.press = 0; this.hovered = false; this.baseZ = 0.012;
    this.redraw();
  }
  set(props) {
    let changed = false;
    for (const k in props) if (this[k] !== props[k]) { this[k] = props[k]; changed = true; }
    if (changed) this.redraw();
  }
  redraw() {
    const { ctx, canvas } = this, W = canvas.width, H = canvas.height;
    ctx.clearRect(0, 0, W, H);
    const pad = 0.006 * PPM, r = Math.min(H * 0.32, 0.03 * PPM);
    const bg = this.disabled ? '#6d7088' : this.bg;
    // soft drop edge
    ctx.fillStyle = 'rgba(20,21,34,0.45)';
    roundRect(ctx, pad, pad * 1.9, W - pad * 2, H - pad * 2.4, r); ctx.fill();
    ctx.fillStyle = bg;
    roundRect(ctx, pad, pad * 0.6, W - pad * 2, H - pad * 2.4, r); ctx.fill();
    if (this.active) {
      ctx.lineWidth = 0.008 * PPM; ctx.strokeStyle = CSS.terracotta;
      roundRect(ctx, pad + ctx.lineWidth / 2, pad * 0.6 + ctx.lineWidth / 2, W - pad * 2 - ctx.lineWidth, H - pad * 2.4 - ctx.lineWidth, r - 2); ctx.stroke();
    }
    const fg = this.disabled ? '#c9cad6' : this.fg;
    // optional row of three small stars along the bottom edge (level buttons)
    const starred = this.stars >= 0;
    const cy = (H - pad * 1.8) / 2 - (starred ? H * 0.12 : 0);
    if (starred) for (let i = 0; i < 3; i++) star(ctx, W / 2 + (i - 1) * H * 0.24, H * 0.72, H * 0.085, i < this.stars, this.active ? CSS.terracotta : CSS.sand);
    const fs = this.size * PPM;
    ctx.font = `700 ${Math.round(fs)}px ${FONT}`;
    let tw = ctx.measureText(this.label).width;
    if (this.sub) { ctx.font = `500 ${Math.round(fs * 0.62)}px ${FONT}`; tw = Math.max(tw, ctx.measureText(this.sub).width); }
    const is = this.icon ? Math.min(H * 0.2, fs * 0.62) : 0;       // icon half-size
    const gap = this.icon ? is * 0.9 : 0;
    const total = (this.icon ? is * 2 + gap : 0) + tw;
    let x = (W - total) / 2;
    if (this.icon) { this.icon(ctx, x + is, cy, is, fg); x += is * 2 + gap; }
    ctx.fillStyle = fg; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
    ctx.font = `700 ${Math.round(fs)}px ${FONT}`;
    if (this.sub) {
      ctx.fillText(this.label, x, cy - fs * 0.42);
      ctx.font = `500 ${Math.round(fs * 0.62)}px ${FONT}`;
      ctx.globalAlpha = 0.75;
      ctx.fillText(this.sub, x, cy + fs * 0.62);
      ctx.globalAlpha = 1;
    } else ctx.fillText(this.label, x, cy + 1);
    this.tex.needsUpdate = true;
  }
  update(dt) {
    this.hover = damp(this.hover, this.hovered && !this.disabled ? 1 : 0, 16, dt);
    this.press = Math.max(0, this.press - dt * 5);
    const s = 1 + 0.07 * this.hover - 0.1 * Math.sin(this.press * Math.PI);
    this.mesh.scale.set(s, s, 1);
    this.mesh.position.z = this.baseZ + 0.018 * this.hover;
    const c = 0.86 + 0.14 * this.hover;
    this.mesh.material.color.setRGB(c, c, c);
  }
  click() {
    if (this.disabled) return false;
    this.press = 1;
    if (this.onClick) this.onClick(this);
    return true;
  }
}

export class Panel extends THREE.Group {
  // opts: w, h, draw(ctx, W, H, ppm), bg alpha
  constructor(opts) {
    super();
    Object.assign(this, { w: 1, h: 0.5, drawFn: null, alpha: 0.93, radius: 0.05 }, opts);
    const ct = canvasTexture(this.w * PPM, this.h * PPM);
    this.canvas = ct.canvas; this.ctx = ct.ctx; this.tex = ct.tex;
    this.bg = new THREE.Mesh(new THREE.PlaneGeometry(this.w, this.h), basicMat(this.tex));
    this.bg.renderOrder = 10;
    this.add(this.bg);
    this.buttons = [];
    this.pop = 1; this.popT = 1;
    this.redraw();
  }
  redraw(data) {
    const { ctx, canvas } = this, W = canvas.width, H = canvas.height;
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = `rgba(43,45,66,${this.alpha})`;
    roundRect(ctx, 0, 0, W, H, this.radius * PPM); ctx.fill();
    if (this.drawFn) this.drawFn(ctx, W, H, PPM, data);
    this.tex.needsUpdate = true;
  }
  addButton(btn, x, y) {
    btn.mesh.position.set(x, y, btn.baseZ);
    this.add(btn.mesh);
    this.buttons.push(btn);
    return btn;
  }
  addMesh(mesh, x, y, z = 0.006) { mesh.position.set(x, y, z); mesh.renderOrder = 11; this.add(mesh); return mesh; }
  show(animated = true) {
    this.visible = true;
    this.popT = animated ? 0 : 1;
  }
  hide() { this.visible = false; for (const b of this.buttons) { b.hovered = false; b.hover = 0; } }
  update(dt) {
    if (!this.visible) return;
    if (this.popT < 1) {
      this.popT = Math.min(1, this.popT + dt / 0.32);
      const s = 0.82 + 0.18 * easeOutBack(this.popT);
      this.scale.setScalar(s * (this.baseScale || 1));
    }
    for (const b of this.buttons) b.update(dt);
  }
}

export class UI {
  constructor(audio) { this.panels = []; this.audio = audio; this.grab = null; }
  add(panel) { this.panels.push(panel); return panel; }

  // pointers: [{ active, origin, dir, justPressed, ui, hitDist }]
  update(dt, pointers) {
    const hoveredNow = this._hov || (this._hov = new Set());
    hoveredNow.clear();
    // a grab handle that is being held follows its pointer until the trigger is released
    if (this.grab) {
      const g = this.grab, p = g.ptr;
      if (!p.active || !p.pressed || !g.btn.mesh.visible || !g.panel.visible) { if (g.btn.onDragEnd) g.btn.onDragEnd(); this.grab = null; }
      else if (g.btn.onDrag) g.btn.onDrag(p, g);
    }
    for (const p of pointers) {
      p.ui = null; p.uiDist = Infinity; p.uiPanel = false;
      if (!p.active) continue;
      if (this.grab && this.grab.ptr === p) { p.ui = this.grab.btn; p.uiDist = this.grab.dist; p.uiPanel = true; hoveredNow.add(p.ui); continue; }
      for (const panel of this.panels) {
        if (!panel.visible || !panel.parent) continue;
        // panel background blocks the pointer (so rays do not draw through a panel)
        const d0 = this.hit(panel.bg, panel.w, panel.h, p);
        if (d0 !== null && d0 < p.uiDist) { p.uiDist = d0; p.uiPanel = true; p.ui = null; }
        for (const b of panel.buttons) {
          if (!b.mesh.visible) continue;
          const d = this.hit(b.mesh, b.w, b.h, p);
          if (d !== null && d <= p.uiDist + 0.05) { p.uiDist = d; p.ui = b; p.uiPanel = true; p.uiOwner = panel; }
        }
      }
      if (p.ui) hoveredNow.add(p.ui);
      if (p.ui && p.justPressed && p.ui.drag && !this.grab) {
        this.grab = { ptr: p, btn: p.ui, panel: p.uiOwner, dist: p.uiDist };
        p.ui.press = 1;
        if (p.ui.onDragStart) p.ui.onDragStart(p, this.grab);
        this.audio.click(); if (p.haptic) p.haptic(0.5, 30);
        p.consumed = true;
      } else if (p.ui && p.justPressed) {
        if (p.ui.click()) { this.audio.click(); if (p.haptic) p.haptic(0.5, 30); }
        else this.audio.error();
        p.consumed = true;
      }
    }
    for (const panel of this.panels) {
      for (const b of panel.buttons) {
        const h = hoveredNow.has(b);
        if (h && !b.hovered && !b.disabled) this.audio.hover();
        b.hovered = h;
      }
      panel.update(dt);
    }
  }

  // Ray vs. rectangle in the mesh's local XY plane. Returns distance or null.
  hit(mesh, w, h, p) {
    _inv.copy(mesh.matrixWorld).invert();
    _o.copy(p.origin).applyMatrix4(_inv);
    _d.copy(p.dir).transformDirection(_inv);
    if (Math.abs(_d.z) < 1e-6) return null;
    const t = -_o.z / _d.z;
    if (t <= 0) return null;
    const x = _o.x + _d.x * t, y = _o.y + _d.y * t;
    if (Math.abs(x) > w / 2 || Math.abs(y) > h / 2) return null;
    // convert local t to world distance
    _d.set(x, y, 0).applyMatrix4(mesh.matrixWorld);
    return _d.distanceTo(p.origin);
  }
}

// ---- canvas text helpers used by panel draw functions ----
export function text(ctx, str, x, y, sizePx, color = CSS.cream, weight = 700, align = 'center') {
  ctx.font = `${weight} ${Math.round(sizePx)}px ${FONT}`;
  ctx.fillStyle = color; ctx.textAlign = align; ctx.textBaseline = 'middle';
  ctx.fillText(str, x, y);
}

// Five-pointed star; empty ones are drawn as a dim outline shape.
export function star(ctx, cx, cy, r, on, color = CSS.sand) {
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const a = -Math.PI / 2 + i * Math.PI / 5, q = i % 2 ? r * 0.45 : r;
    ctx.lineTo(cx + Math.cos(a) * q, cy + Math.sin(a) * q);
  }
  ctx.closePath();
  ctx.lineJoin = 'round'; ctx.lineWidth = r * 0.22;
  ctx.fillStyle = ctx.strokeStyle = on ? color : 'rgba(255,255,255,0.16)';
  ctx.fill(); if (on) ctx.stroke();
}
// Draws text in at most `lines` lines inside maxW; returns the y of the last line.
export function wrapText(ctx, str, x, y, maxW, lineH, sizePx, color, weight = 600, align = 'left') {
  ctx.font = `${weight} ${Math.round(sizePx)}px ${FONT}`;
  ctx.fillStyle = color; ctx.textAlign = align; ctx.textBaseline = 'middle';
  let line = '';
  for (const w of str.split(' ')) {
    const t = line ? line + ' ' + w : w;
    if (line && ctx.measureText(t).width > maxW) { ctx.fillText(line, x, y); y += lineH; line = w; } else line = t;
  }
  ctx.fillText(line, x, y);
  return y;
}

// simple vector icons (drawn, so no emoji fonts are needed)
export const ICONS = {
  grip(ctx, cx, cy, s, fg) {
    ctx.fillStyle = fg;
    for (let i = -2; i <= 2; i++) { ctx.beginPath(); ctx.arc(cx + i * s * 1.5, cy, s * 0.42, 0, 7); ctx.fill(); }
  },
  home(ctx, cx, cy, s, fg) {
    ctx.strokeStyle = fg; ctx.lineWidth = s * 0.3; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.beginPath(); ctx.moveTo(cx - s, cy); ctx.lineTo(cx, cy - s * 0.9); ctx.lineTo(cx + s, cy);
    ctx.moveTo(cx - s * 0.65, cy - s * 0.1); ctx.lineTo(cx - s * 0.65, cy + s * 0.85); ctx.lineTo(cx + s * 0.65, cy + s * 0.85); ctx.lineTo(cx + s * 0.65, cy - s * 0.1); ctx.stroke();
  },
  undo(ctx, cx, cy, s, fg) {
    ctx.strokeStyle = fg; ctx.fillStyle = fg; ctx.lineWidth = s * 0.28; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.arc(cx, cy + s * 0.1, s * 0.75, Math.PI * 1.15, Math.PI * 0.25); ctx.stroke();
    ctx.beginPath(); ctx.moveTo(cx - s * 1.15, cy - s * 0.95); ctx.lineTo(cx - s * 0.2, cy - s * 0.7); ctx.lineTo(cx - s * 0.95, cy + s * 0.05); ctx.closePath(); ctx.fill();
  },
  trash(ctx, cx, cy, s, fg) {
    ctx.strokeStyle = fg; ctx.lineWidth = s * 0.26; ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(cx - s * 0.7, cy - s * 0.7); ctx.lineTo(cx + s * 0.7, cy + s * 0.7);
    ctx.moveTo(cx + s * 0.7, cy - s * 0.7); ctx.lineTo(cx - s * 0.7, cy + s * 0.7); ctx.stroke();
  },
  play(ctx, cx, cy, s, fg) {
    ctx.fillStyle = fg; ctx.beginPath();
    ctx.moveTo(cx - s * 0.6, cy - s * 0.85); ctx.lineTo(cx + s * 0.9, cy); ctx.lineTo(cx - s * 0.6, cy + s * 0.85); ctx.closePath(); ctx.fill();
  },
  road(ctx, cx, cy, s, fg) {
    ctx.fillStyle = fg; ctx.fillRect(cx - s, cy - s * 0.42, s * 2, s * 0.84);
    ctx.fillStyle = CSS.sand; for (let i = -1; i <= 1; i++) ctx.fillRect(cx + i * s * 0.66 - s * 0.2, cy - s * 0.07, s * 0.4, s * 0.14);
  },
  beam(ctx, cx, cy, s, fg) {
    ctx.strokeStyle = fg; ctx.lineWidth = s * 0.26; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.beginPath(); ctx.moveTo(cx - s, cy + s * 0.7); ctx.lineTo(cx, cy - s * 0.8); ctx.lineTo(cx + s, cy + s * 0.7); ctx.closePath(); ctx.stroke();
  },
};
