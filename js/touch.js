// Phone and tablet version: the same game with touch controls and large on-screen buttons.
//   Stage    keeps the game in landscape. When the phone is upright it asks the player to turn it;
//            if the screen will not rotate (rotation lock, or an app that stays upright) the whole
//            game can be drawn sideways instead.
//   TouchUI  the HTML screens that replace the in-world panels: title, drawing, driving, result.
// Nothing here runs on a computer or a headset.
import { LEVELS, MAT } from './config.js';
import { clamp, money } from './util.js';

const ua = navigator.userAgent;
const isAndroid = /Android/i.test(ua);

export function detectTouch(isHeadset) {
  const q = new URLSearchParams(location.search).get('touch');       // ?touch=1 / ?touch=0 to force it
  if (q !== null) return q !== '0';
  if (isHeadset || !(navigator.maxTouchPoints > 0)) return false;
  const coarse = window.matchMedia && matchMedia('(pointer: coarse)').matches;
  return coarse || /Android|iPhone|iPod/i.test(ua);                  // (some phones with a pen report a fine pointer)
}

const within = (p, ms) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error('timeout')), ms))]);

export class Stage {
  constructor(el, touch) {
    this.el = el; this.touch = touch;
    this.forced = false;             // the player asked for the sideways drawing
    this.w = 1; this.h = 1; this.rot = false; this.upright = false;
    this.triedFull = false;
    this.measure();
  }
  // Returns true when the size or the direction changed.
  measure() {
    const W = Math.max(1, window.innerWidth), H = Math.max(1, window.innerHeight);
    const upright = this.touch && H > W, rot = upright && this.forced;
    const w = rot ? H : W, h = rot ? W : H;
    if (w === this.w && h === this.h && rot === this.rot && upright === this.upright) return false;
    Object.assign(this, { w, h, rot, upright, vw: W });
    if (this.touch) {
      const s = this.el.style;
      s.width = w + 'px'; s.height = h + 'px';
      s.transform = rot ? `translateX(${W}px) rotate(90deg)` : '';
      this.el.classList.toggle('sideways', rot);
      // one design unit: 340 of them fit in the height of a phone lying on its side
      s.setProperty('--u', clamp(Math.min(h / 340, w / 640), 0.74, 1.7).toFixed(3) + 'px');
    }
    return true;
  }
  get paused() { return this.upright && !this.forced; }
  // page coordinates -> stage coordinates
  local(x, y) { return this.rot ? { x: y, y: this.vw - x } : { x, y }; }

  // Android can go full screen and hold the screen in landscape, even with rotation lock on.
  async full(lock = true) {
    const el = document.documentElement;
    if (!isAndroid || !document.fullscreenEnabled || !el.requestFullscreen) return false;
    try {
      if (!document.fullscreenElement) await within(el.requestFullscreen({ navigationUI: 'hide' }), 900);
      if (!lock) return true;
      if (!screen.orientation || !screen.orientation.lock) return false;
      await within(screen.orientation.lock('landscape'), 900);
      return true;
    } catch (e) { return false; }
  }
  get canFull() { return isAndroid && !!document.fullscreenEnabled; }
}

// ---------- icons ----------
const svg = (d, extra = '') => `<svg viewBox="0 0 24 24" aria-hidden="true" ${extra}>${d}</svg>`;
const L = 'fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"';
const IC = {
  road: svg('<rect x="2" y="8" width="20" height="8" rx="1.5" fill="currentColor"/><path d="M5 12h3M10.5 12h3M16 12h3" stroke="#f2cc8f" stroke-width="1.6"/>'),
  steel: svg(`<path d="M3 18 12 5l9 13z" ${L}/>`),
  del: svg(`<path d="m6 6 12 12M18 6 6 18" ${L}/>`),
  undo: svg(`<path d="M8 5 4 9l4 4M4 9h9a6 6 0 0 1 0 12h-3" ${L}/>`),
  clear: svg(`<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13" ${L}/>`),
  play: svg('<path d="M7 4.5v15l12.5-7.5z" fill="currentColor"/>'),
  menu: svg(`<path d="M4 7h16M4 12h16M4 17h16" ${L}/>`),
  pen: svg(`<path d="m4 20 1-5L16.5 3.500l4 4L9 19z" ${L}/>`),
  cam: svg(`<rect x="2.500" y="7" width="12" height="10" rx="2" ${L}/><path d="m14.500 11 7-3.500v9l-7-3.500" ${L}/>`),
  horn: svg(`<path d="M4 10v4h4l7 5V5l-7 5zM18.500 9a4 4 0 0 1 0 6" ${L}/>`),
  left: svg('<path d="M16 4v16L5 12z" fill="currentColor"/>'),
  right: svg('<path d="M8 4v16l11-8z" fill="currentColor"/>'),
  fit: svg(`<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" ${L}/>`),
  star: svg('<path d="m12 2.500 2.900 6.100 6.700.900-4.900 4.600 1.200 6.600L12 17.500l-5.900 3.200 1.200-6.600L2.400 9.500l6.700-.900z" fill="currentColor"/>'),
  finger: svg('<path d="M9 11V4.500a1.700 1.700 0 0 1 3.400 0V10l5.200 1.200c1.400.300 2.300 1.600 2.100 3L19 19c-.300 1.800-1.800 3-3.600 3h-3.200c-1.200 0-2.300-.600-3-1.600L5 14.500c-.600-.900-.300-2 .600-2.500.700-.400 1.600-.300 2.200.300z" fill="#fff" stroke="#2b2d42" stroke-width="1.300" stroke-linejoin="round"/>'),
};
const stars = n => `<span class="t-stars">${[0, 1, 2].map(i => `<i class="${i < n ? 'on' : ''}">${IC.star}</i>`).join('')}</span>`;

const HTML = `
  <div class="t-draw"></div>

  <section class="t-title"><div class="t-card">
    <div class="t-l">
      <h1>CHEAP<br>CONTRACTOR</h1>
      <p>Draw a bridge on a budget.<br>Then drive the truck across it.</p>
      <button class="t-go" data-do="start">${IC.play}Start</button>
      <small>Created by Dr. Sam Smith</small>
    </div>
    <div class="t-r">
      ${LEVELS.map((v, i) => `<button class="t-lvl" data-level="${i}"><b>${i + 1}</b><span><strong>${v.name}</strong><em>${v.gap} m gap · ${v.truck.name} ${v.truck.mass / 1000} t</em></span><span class="t-best"></span></button>`).join('')}
      <div class="t-opts"><button data-do="music"></button><button data-do="gfx"></button><button data-do="full">Full screen</button></div>
      <small>Also plays on a computer and in VR on a Quest 3</small>
    </div>
  </div></section>

  <section class="t-build">
    <div class="t-top">
      <button class="t-sq" data-do="menu" aria-label="Menu">${IC.menu}</button>
      <b class="t-name"></b>
      <div class="t-bar"><i></i><u data-n="3">${IC.star}${IC.star}${IC.star}</u><u data-n="2">${IC.star}${IC.star}</u></div>
      <b class="t-left"></b>
    </div>
    <div class="t-col t-tools">
      <button data-tool="road">${IC.road}<span>Road</span><em>$${MAT.road.cost}/m</em></button>
      <button data-tool="steel">${IC.steel}<span>Steel</span><em>$${MAT.steel.cost}/m</em></button>
      <button data-tool="delete">${IC.del}<span>Delete</span></button>
    </div>
    <div class="t-col t-acts">
      <button data-do="undo">${IC.undo}<span>Undo</span></button>
      <button data-do="clear">${IC.clear}<span>Clear</span></button>
      <button data-do="try" class="t-try">${IC.play}<span>Try it</span></button>
    </div>
    <div class="t-foot"><button data-do="stress"></button><span class="t-tip"></span><button data-do="fit">${IC.fit}Fit</button></div>
    <button class="t-example" data-do="example">Stuck? Load an example bridge</button>
    <div class="t-finger">${IC.finger}</div>
  </section>

  <section class="t-cap"><b></b><strong></strong><button data-do="skip">Skip</button></section>

  <section class="t-drive">
    <button class="t-chip t-back" data-do="rebuild">${IC.pen}Drawing</button>
    <div class="t-gauge"><span>Bridge stress</span><div><i></i></div><b></b></div>
    <div class="t-tr"><button class="t-sq" data-do="cam" aria-label="Camera">${IC.cam}</button><button class="t-sq" data-do="horn" aria-label="Horn">${IC.horn}</button></div>
    <div class="t-steer" aria-label="Steer">${IC.left}${IC.right}</div>
    <div class="t-pedals"><div class="t-ped t-brake">Brake</div><div class="t-ped t-gas">GAS</div></div>
    <div class="t-say">Hold GAS to drive</div>
  </section>

  <section class="t-replay"><button class="t-chip" data-do="skipreplay">Skip replay</button></section>

  <section class="t-result"><div class="t-card">
    <h2></h2><div class="t-big"></div><p class="t-line"></p>
    <div class="t-why"><b></b><span></span></div>
    <dl></dl><div class="t-btns"></div>
  </div></section>`;

export class TouchUI {
  // act: { start, level(i), tool(t), undo, clear, try, menu, music, gfx, stress, fit, example, skip, rebuild, cam, horn, skipreplay }
  constructor(stage, input, audio, act) {
    this.stage = stage; this.input = input; this.act = act; this.audio = audio;
    const root = this.root = document.createElement('div');
    root.id = 'touch'; root.innerHTML = HTML;
    stage.el.appendChild(root);
    this.$ = s => root.querySelector(s);
    this.cache = new Map();
    this.mode = ''; this.resKey = '';

    // the screen that asks for landscape sits outside the stage, so it is always the right way up
    const turn = this.turn = document.createElement('div');
    turn.id = 'turn';
    turn.innerHTML = `<div class="turn-phone"><i></i></div><h1>Turn your phone sideways</h1><p>Cheap Contractor plays in landscape.</p>
      <button type="button">${isAndroid ? 'Turn it for me' : 'My screen does not turn'}</button>
      <small>${isAndroid ? 'Goes full screen in landscape.' : 'For when rotation lock is on. The game is then drawn sideways, so turn the phone to the left.'}</small>`;
    document.body.appendChild(turn);
    turn.querySelector('button').addEventListener('click', () => this.turnForMe());

    // A button only counts when the finger also went down on it: otherwise lifting the thumb from the
    // gas pedal would press whatever the result card has just put there.
    let down = null;
    for (const t of ['pointerdown', 'touchstart']) root.addEventListener(t, e => { down = e.target.closest('button'); }, { capture: true, passive: true });
    root.addEventListener('click', e => {
      const b = e.target.closest('button');
      if (!b || b.disabled || (e.detail && b !== down)) return;
      const d = b.dataset;
      audio.start(); audio.click();
      if (d.level) act.level(+d.level);
      else if (d.tool) act.tool(d.tool);
      else if (d.do === 'full') { if (document.fullscreenElement) document.exitFullscreen(); else stage.full(); }
      else if (d.res) this.resActs[+d.res]();
      else if (d.do === 'start') { if (!stage.triedFull && !stage.rot) { stage.triedFull = true; stage.full(); } act.start(); }
      else if (act[d.do]) act[d.do]();
    });

    // driving: every control follows its own finger, so gas and steering work together
    const T = input.touchDrive;
    const hold = (el, fn) => {
      let id = null;
      const start = (i, e) => { id = i; el.classList.add('on'); fn(e); };
      const end = () => { if (id === null) return; id = null; el.classList.remove('on'); fn(null); };
      const mine = e => [...e.targetTouches].find(t => t.identifier === id);
      el.addEventListener('touchstart', e => { const t = e.changedTouches[0]; start(t.identifier, t); }, { passive: true });
      el.addEventListener('touchmove', e => { const t = mine(e); if (t) fn(t); }, { passive: true });
      for (const t of ['touchend', 'touchcancel']) el.addEventListener(t, e => { if (!mine(e)) end(); });
      // the same with a mouse or trackpad (tablets)
      el.addEventListener('pointerdown', e => { if (e.pointerType !== 'mouse') return; el.setPointerCapture(e.pointerId); start('mouse', e); });
      el.addEventListener('pointermove', e => { if (id === 'mouse') fn(e); });
      for (const t of ['pointerup', 'pointercancel']) el.addEventListener(t, () => { if (id === 'mouse') end(); });
      return end;
    };
    const steer = this.$('.t-steer');
    this.releases = [
      hold(this.$('.t-gas'), e => { T.gas = e ? 1 : 0; }),
      hold(this.$('.t-brake'), e => { T.brake = e ? 1 : 0; }),
      hold(steer, e => {
        if (!e) { T.steer = 0; steer.dataset.side = ''; return; }
        const r = steer.getBoundingClientRect(), c = stage.local(r.left + r.width / 2, r.top + r.height / 2), p = stage.local(e.clientX, e.clientY);
        T.steer = clamp((p.x - c.x) / (steer.offsetWidth * 0.36), -1, 1);
        steer.dataset.side = T.steer < 0 ? 'l' : 'r';
      }),
    ];
    // no page zoom, no text selection, no long-press menu
    for (const t of ['gesturestart', 'contextmenu', 'dblclick']) document.addEventListener(t, e => e.preventDefault());
    // (on an iPhone this also stops the text magnifier on the pedals and the swipe-back at the screen edge)
    document.addEventListener('touchstart', e => { if (e.cancelable && !e.target.closest('button')) e.preventDefault(); }, { passive: false });
    document.addEventListener('touchmove', e => { if (e.cancelable) e.preventDefault(); }, { passive: false });
    this.$('[data-do=full]').hidden = !stage.canFull;
    this.layout();
  }

  async turnForMe() {
    this.audio.start();
    const st = this.stage;
    st.triedFull = true;
    if (await st.full()) { await new Promise(r => setTimeout(r, 700)); if (window.innerWidth > window.innerHeight) return; }
    st.forced = true;
    if (this.onLayout) this.onLayout();
  }

  layout() {
    this.turn.classList.toggle('show', this.stage.paused);
    const r = this.$('.t-draw');
    this.region = { x: r.offsetLeft, y: r.offsetTop, w: r.offsetWidth, h: r.offsetHeight };
  }

  // write to the page only when something changed
  put(sel, prop, v) {
    const k = sel + prop;
    if (this.cache.get(k) === v) return;
    this.cache.set(k, v);
    const el = this.$(sel);
    if (prop === 'text') el.textContent = v; else if (prop === 'html') el.innerHTML = v;
    else if (prop[0] === '.') el.classList.toggle(prop.slice(1), !!v);
    else if (prop === 'show') el.hidden = !v;
    else el.style[prop] = v;
  }

  setMode(m) {
    if (m === this.mode) return;
    this.mode = m; this.root.dataset.mode = m;
    if (m !== 'drive') for (const f of this.releases) f();
    this.layout();
  }

  // Called every frame with the state of the game.
  sync(s) {
    this.setMode(s.mode);
    if (s.mode === 'title') {
      LEVELS.forEach((v, i) => { const b = s.best(i), q = `[data-level="${i}"]`; this.put(q, '.sel', i === s.level); this.put(q + ' .t-best', 'html', stars(b.stars) + (b.cost ? `<em>${money(b.cost)}</em>` : '')); });
      this.put('[data-do=music]', 'text', 'Music: ' + (s.music ? 'On' : 'Off'));
      this.put('[data-do=gfx]', 'text', 'Graphics: ' + s.gfx);
    } else if (s.mode === 'build') {
      const lv = LEVELS[s.level], left = lv.budget - s.cost;
      this.put('.t-name', 'text', `Level ${s.level + 1} · ${lv.name}`);
      this.put('.t-left', 'text', money(left) + ' left'); this.put('.t-left', '.low', left < lv.budget * 0.08);
      this.put('.t-bar i', 'width', (100 * clamp(s.cost / lv.budget, 0, 1)).toFixed(1) + '%');
      for (const n of [2, 3]) { const c = lv.stars[n - 2]; this.put(`.t-bar u[data-n="${n}"]`, 'right', (100 - 100 * c / lv.budget).toFixed(1) + '%'); this.put(`.t-bar u[data-n="${n}"]`, '.on', s.cost <= c); }
      for (const t of ['road', 'steel', 'delete']) this.put(`[data-tool=${t}]`, '.sel', s.tool === t);
      this.put('.t-tip', 'text', s.tip); this.put('.t-tip', '.warn', s.warn);
      this.put('[data-do=stress]', 'show', s.hasStress); this.put('[data-do=stress]', 'text', 'Stress map: ' + (s.stressOn ? 'On' : 'Off'));
      this.put('[data-do=fit]', 'show', s.zoomed);
      this.put('.t-example', 'show', s.empty && !s.drawing);
      // a finger shows the first move on an empty drawing
      const f = s.empty && !s.drawing ? s.finger : null;
      this.put('.t-finger', 'show', !!f);
      if (f) { const e = this.$('.t-finger'); e.style.transform = `translate(${f.x.toFixed(1)}px, ${f.y.toFixed(1)}px)`; e.style.opacity = f.a.toFixed(2); }
    } else if (s.mode === 'launch') {
      this.put('.t-cap > b', 'text', s.capHead); this.put('.t-cap > strong', 'text', s.capText);
      this.put('[data-do=skip]', 'show', s.canSkip);
    } else if (s.mode === 'drive') {
      const p = Math.min(100, Math.round(s.stress * 100));
      this.put('.t-gauge b', 'text', s.broken ? 'Broken!' : p + '%');
      this.put('.t-gauge i', 'width', p + '%');
      this.put('.t-gauge', '.hot', p > 80 || s.broken);
      this.put('.t-say', 'show', s.coach); this.put('.t-gas', '.pulse', s.coach);
    } else if (s.mode === 'result' && s.result) this.result(s.result);
  }

  result(d) {
    const key = JSON.stringify([d.title, d.line, d.lit, d.rows, d.what, d.id]);
    if (key === this.resKey) return;
    this.resKey = key;
    this.$('.t-result').classList.toggle('bad', !d.success);
    this.$('.t-result h2').textContent = d.title;
    this.$('.t-big').innerHTML = d.success ? stars(d.lit) : '';
    this.$('.t-line').textContent = d.line;
    this.$('.t-why').hidden = d.success;
    this.$('.t-why b').textContent = d.what || ''; this.$('.t-why span').textContent = d.fix || '';
    this.$('.t-result dl').innerHTML = d.rows.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('');
    this.resActs = d.acts.map(a => a[1]);
    this.$('.t-btns').innerHTML = d.acts.map(([label, , off], i) => `<button data-res="${i}" ${off ? 'disabled' : ''}>${label}</button>`).join('');
  }
}
