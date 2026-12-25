// Procedural audio (Web Audio only): UI blips, engine, creaks, snaps, splash, jingles
// and a calm generative music loop. No audio files.

const NOTE = n => 440 * Math.pow(2, (n - 69) / 12);
// The music is meant to sit behind everything else: quiet, low, slow, with few notes.
const MUSIC_GAIN = 0.26;

export class AudioSys {
  constructor() {
    this.ctx = null;
    this.musicOn = true;
    this.musicDuck = 1;            // 1 = normal; lower while the engine is running
    this.engineOn = false;
    this.lastCreak = 0;
    this.lastHover = 0;
  }

  // Must be called from a user gesture (click, key, XR select).
  start() {
    if (this.ctx) { if (this.ctx.state !== 'running') this.ctx.resume().catch(() => {}); return; }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ctx = this.ctx = new AC();
    this.master = ctx.createGain(); this.master.gain.value = 0.9;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14; comp.ratio.value = 4; comp.attack.value = 0.005; comp.release.value = 0.2;
    this.master.connect(comp); comp.connect(ctx.destination);
    this.sfx = ctx.createGain(); this.sfx.gain.value = 0.9; this.sfx.connect(this.master);
    this.music = ctx.createGain(); this.music.gain.value = this.musicOn ? MUSIC_GAIN : 0; this.music.connect(this.master);

    // shared white noise
    const len = ctx.sampleRate * 2;
    this.noiseBuf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = this.noiseBuf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;

    // music echo
    this.echo = ctx.createDelay(1.5); this.echo.delayTime.value = 0.68;
    const fb = ctx.createGain(); fb.gain.value = 0.24;
    const echoLP = ctx.createBiquadFilter(); echoLP.type = 'lowpass'; echoLP.frequency.value = 1100;
    this.echo.connect(echoLP); echoLP.connect(fb); fb.connect(this.echo); echoLP.connect(this.music);

    this._buildEngine();
    this.step = 0;
    this.nextT = ctx.currentTime + 0.3;
    this.timer = setInterval(() => this._schedule(), 200);
    if (ctx.state === 'suspended') ctx.resume();
    // no engine drone or music from a hidden tab
    document.addEventListener('visibilitychange', () => { if (document.hidden) ctx.suspend(); else ctx.resume(); });
  }

  star(i) { this._tone('triangle', 660 * Math.pow(1.26, i), 660 * Math.pow(1.26, i), 0.5, 0.16, 0, this.sfx, 0.01); this._tone('sine', 1320 * Math.pow(1.26, i), 1320 * Math.pow(1.26, i), 0.7, 0.07, 0.03); }
  get t() { return this.ctx.currentTime; }

  _env(gainNode, t0, a, peak, d) {
    const g = gainNode.gain;
    g.setValueAtTime(0.0001, t0);
    g.exponentialRampToValueAtTime(Math.max(peak, 0.0002), t0 + a);
    g.exponentialRampToValueAtTime(0.0001, t0 + a + d);
  }

  _tone(type, f0, f1, dur, vol, when = 0, dest = this.sfx, attack = 0.005) {
    if (!this.ctx) return;
    const ctx = this.ctx, t0 = ctx.currentTime + when;
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(f0, t0);
    if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(Math.max(1, f1), t0 + dur);
    this._env(g, t0, attack, vol, dur);
    o.connect(g); g.connect(dest);
    o.start(t0); o.stop(t0 + dur + attack + 0.05);
  }

  _noise(filterType, f0, f1, q, dur, vol, when = 0, attack = 0.004) {
    if (!this.ctx) return;
    const ctx = this.ctx, t0 = ctx.currentTime + when;
    const s = ctx.createBufferSource(); s.buffer = this.noiseBuf; s.loop = true;
    const f = ctx.createBiquadFilter(); f.type = filterType; f.Q.value = q;
    f.frequency.setValueAtTime(f0, t0);
    if (f1 !== f0) f.frequency.exponentialRampToValueAtTime(Math.max(10, f1), t0 + dur);
    const g = ctx.createGain();
    this._env(g, t0, attack, vol, dur);
    s.connect(f); f.connect(g); g.connect(this.sfx);
    s.start(t0, Math.random() * 1.5); s.stop(t0 + dur + attack + 0.05);
  }

  // ---- UI ----
  click() { this._tone('triangle', 620, 920, 0.07, 0.22); }
  hover() {
    if (!this.ctx || this.t - this.lastHover < 0.05) return;
    this.lastHover = this.t;
    this._tone('sine', 540, 540, 0.03, 0.05);
  }
  place() { this._tone('sine', 430, 250, 0.09, 0.3); this._noise('bandpass', 2400, 1200, 2, 0.04, 0.12); }
  joint() { this._tone('sine', 700, 520, 0.05, 0.16); }
  remove() { this._tone('triangle', 300, 150, 0.12, 0.2); }
  error() { this._tone('square', 170, 170, 0.09, 0.09); this._tone('square', 130, 130, 0.14, 0.09, 0.11); }
  whoosh() { this._noise('bandpass', 300, 2600, 1.2, 0.9, 0.22, 0, 0.3); this._tone('sine', 180, 520, 0.9, 0.08, 0, this.sfx, 0.3); }
  honk() {
    for (const f of [233, 294]) { this._tone('sawtooth', f, f, 0.32, 0.1, 0, this.sfx, 0.02); this._tone('square', f, f, 0.32, 0.04, 0, this.sfx, 0.02); }
  }

  // ---- bridge ----
  creak(intensity) {
    if (!this.ctx || this.t - this.lastCreak < 0.16) return;
    this.lastCreak = this.t;
    const ctx = this.ctx, t0 = ctx.currentTime;
    const dur = 0.22 + Math.random() * 0.45;
    const f = 70 + Math.random() * 90;
    const o = ctx.createOscillator(); o.type = 'sawtooth';
    o.frequency.setValueAtTime(f * (1.1 + Math.random() * 0.3), t0);
    o.frequency.linearRampToValueAtTime(f * (0.7 + Math.random() * 0.2), t0 + dur);
    const lfo = ctx.createOscillator(); lfo.frequency.value = 22 + Math.random() * 26;
    const lg = ctx.createGain(); lg.gain.value = f * 0.25;
    lfo.connect(lg); lg.connect(o.frequency);
    const bp = ctx.createBiquadFilter(); bp.type = 'bandpass'; bp.Q.value = 5;
    bp.frequency.setValueAtTime(500 + Math.random() * 900, t0);
    bp.frequency.linearRampToValueAtTime(350 + Math.random() * 500, t0 + dur);
    const g = ctx.createGain();
    this._env(g, t0, 0.04, 0.1 + 0.3 * intensity, dur);
    o.connect(bp); bp.connect(g); g.connect(this.sfx);
    o.start(t0); lfo.start(t0); o.stop(t0 + dur + 0.1); lfo.stop(t0 + dur + 0.1);
  }
  snap(vol = 1) {
    this._noise('highpass', 1800, 900, 0.7, 0.07, 0.5 * vol);
    this._tone('sine', 1700 + Math.random() * 500, 480, 0.25, 0.22 * vol);
    this._tone('triangle', 2900 + Math.random() * 700, 2300, 0.4, 0.06 * vol);
    this._tone('sine', 130, 48, 0.2, 0.5 * vol);
  }
  thud(vol = 1) { this._tone('sine', 95, 38, 0.22, 0.6 * vol); this._noise('lowpass', 500, 120, 0.7, 0.12, 0.3 * vol); }
  plop() { this._tone('sine', 300 + Math.random() * 200, 900, 0.09, 0.12); this._noise('lowpass', 1400, 400, 0.7, 0.18, 0.12); }
  splash() {
    this._noise('lowpass', 4200, 260, 0.6, 1.7, 0.9);
    this._noise('bandpass', 1500, 700, 0.9, 0.9, 0.5, 0.03);
    this._tone('sine', 110, 36, 0.5, 0.7);
    for (let i = 0; i < 14; i++) {
      const f = 250 + Math.random() * 700;
      this._tone('sine', f, f * 2.2, 0.07, 0.07, 0.35 + Math.random() * 1.9);
    }
  }
  scrape() { this._noise('bandpass', 900, 600, 3, 0.12, 0.12); }

  // ---- results ----
  success() {
    const seq = [72, 76, 79, 84, 88];
    seq.forEach((n, i) => {
      this._tone('triangle', NOTE(n), NOTE(n), 0.35, 0.2, i * 0.11);
      this._tone('sine', NOTE(n + 12), NOTE(n + 12), 0.5, 0.06, i * 0.11);
    });
    this._tone('triangle', NOTE(84), NOTE(84), 0.9, 0.16, 0.62);
    this._tone('triangle', NOTE(79), NOTE(79), 0.9, 0.12, 0.62);
    this._tone('triangle', NOTE(76), NOTE(76), 0.9, 0.12, 0.62);
  }
  // sad trombone
  fail() {
    if (!this.ctx) return;
    const ctx = this.ctx;
    const notes = [[58, 0.34], [57, 0.34], [56, 0.34], [55, 1.1]];
    let when = 0.05;
    notes.forEach(([n, dur], i) => {
      const t0 = ctx.currentTime + when;
      const o = ctx.createOscillator(); o.type = 'sawtooth';
      const f = NOTE(n);
      o.frequency.setValueAtTime(f * 1.02, t0);
      o.frequency.linearRampToValueAtTime(i === 3 ? f * 0.9 : f * 0.985, t0 + dur);
      const vib = ctx.createOscillator(); vib.frequency.value = 5.5;
      const vg = ctx.createGain(); vg.gain.value = i === 3 ? 5 : 1.5;
      vib.connect(vg); vg.connect(o.frequency);
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.Q.value = 3;
      lp.frequency.setValueAtTime(500, t0);
      lp.frequency.linearRampToValueAtTime(1400, t0 + dur * 0.25);
      lp.frequency.linearRampToValueAtTime(420, t0 + dur);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime(0.2, t0 + 0.04);
      g.gain.setValueAtTime(0.2, t0 + dur * 0.7);
      g.gain.linearRampToValueAtTime(0.0001, t0 + dur);
      o.connect(lp); lp.connect(g); g.connect(this.sfx);
      o.start(t0); vib.start(t0); o.stop(t0 + dur + 0.05); vib.stop(t0 + dur + 0.05);
      when += dur + 0.03;
    });
  }

  // ---- engine ----
  _buildEngine() {
    const ctx = this.ctx;
    const e = this.eng = {};
    e.o1 = ctx.createOscillator(); e.o1.type = 'sawtooth';
    e.o2 = ctx.createOscillator(); e.o2.type = 'square';
    e.o3 = ctx.createOscillator(); e.o3.type = 'sawtooth';
    e.lp = ctx.createBiquadFilter(); e.lp.type = 'lowpass'; e.lp.frequency.value = 220; e.lp.Q.value = 1.2;
    e.gain = ctx.createGain(); e.gain.gain.value = 0;
    e.am = ctx.createGain(); e.am.gain.value = 1;
    e.lfo = ctx.createOscillator(); e.lfo.type = 'sine'; e.lfo.frequency.value = 12;
    e.lfoG = ctx.createGain(); e.lfoG.gain.value = 0.35;
    e.lfo.connect(e.lfoG); e.lfoG.connect(e.am.gain);
    const g2 = ctx.createGain(); g2.gain.value = 0.6;
    const g3 = ctx.createGain(); g3.gain.value = 0.35;
    e.o1.connect(e.lp); e.o2.connect(g2); g2.connect(e.lp); e.o3.connect(g3); g3.connect(e.lp);
    e.lp.connect(e.am); e.am.connect(e.gain); e.gain.connect(this.sfx);
    for (const o of [e.o1, e.o2, e.o3, e.lfo]) o.start();
    this.setEngine(0, 0, false);
  }
  setEngine(speed, throttle, on) {
    if (!this.ctx) return;
    const e = this.eng, t = this.ctx.currentTime;
    const s = Math.abs(speed);
    const f = 36 + s * 7.5 + throttle * 12;
    e.o1.frequency.setTargetAtTime(f, t, 0.06);
    e.o2.frequency.setTargetAtTime(f * 0.5, t, 0.06);
    e.o3.frequency.setTargetAtTime(f * 1.505, t, 0.06);
    e.lfo.frequency.setTargetAtTime(f / 3, t, 0.08);
    e.lp.frequency.setTargetAtTime(170 + throttle * 520 + s * 45, t, 0.08);
    e.gain.gain.setTargetAtTime(on ? 0.05 + throttle * 0.07 + Math.min(s, 11) * 0.004 : 0, t, on ? 0.08 : 0.25);
  }

  // ---- music ----
  setMusic(on) {
    this.musicOn = on;
    if (this.ctx) this.music.gain.setTargetAtTime(on ? MUSIC_GAIN * this.musicDuck : 0, this.ctx.currentTime, 0.4);
  }
  // Turn the music down (k < 1) while driving, so the engine and the bridge are heard first.
  duckMusic(k) {
    if (k === this.musicDuck) return;
    this.musicDuck = k;
    if (this.ctx && this.musicOn) this.music.gain.setTargetAtTime(MUSIC_GAIN * k, this.ctx.currentTime, 0.8);
  }
  _schedule() {
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running') return;
    if (this.nextT < ctx.currentTime) this.nextT = ctx.currentTime + 0.1;
    const beat = 1.2;
    const chords = [
      [53, 57, 60, 64], // Fmaj7
      [48, 55, 59, 64], // Cmaj7
      [45, 52, 55, 60], // Am7
      [43, 50, 59, 62], // G6
    ];
    const scale = [60, 62, 64, 67, 69, 72, 74];        // an octave lower than before: less bright
    while (this.nextT < ctx.currentTime + 0.7) {
      const s = this.step++, t0 = this.nextT;
      const bar = Math.floor(s / 4) % chords.length, b = s % 4;
      if (this.musicOn) {
        if (b === 0) {
          for (const n of chords[bar]) this._pad(NOTE(n), t0, beat * 4.6);
          this._pad(NOTE(chords[bar][0] - 12), t0, beat * 4.2, 0.06, 'sine');
        }
        // a soft single note now and then, never on the chord change
        if (b !== 0 && Math.random() < 0.24) {
          const n = scale[Math.floor(Math.random() * scale.length)];
          this._pluck(NOTE(n), t0 + (Math.random() < 0.3 ? beat / 2 : 0));
        }
      }
      this.nextT += beat;
    }
  }
  _pad(f, t0, dur, vol = 0.035, type = 'triangle') {
    const ctx = this.ctx;
    const o = ctx.createOscillator(); o.type = type; o.frequency.value = f;
    const o2 = ctx.createOscillator(); o2.type = 'sine'; o2.frequency.value = f * 1.003;
    const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 560;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.linearRampToValueAtTime(vol, t0 + 2.2);
    g.gain.setValueAtTime(vol, t0 + dur - 2.2);
    g.gain.linearRampToValueAtTime(0.0001, t0 + dur);
    o.connect(lp); o2.connect(lp); lp.connect(g); g.connect(this.music);
    o.start(t0); o2.start(t0); o.stop(t0 + dur + 0.1); o2.stop(t0 + dur + 0.1);
  }
  _pluck(f, t0) {
    const ctx = this.ctx;
    const o = ctx.createOscillator(); o.type = 'sine'; o.frequency.value = f;
    const o2 = ctx.createOscillator(); o2.type = 'triangle'; o2.frequency.value = f * 2;
    const g = ctx.createGain(), g2 = ctx.createGain();
    g2.gain.value = 0.08;
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(0.03, t0 + 0.07);          // a soft start instead of a click
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + 1.6);
    o.connect(g); o2.connect(g2); g2.connect(g);
    g.connect(this.music); g.connect(this.echo);
    o.start(t0); o2.start(t0); o.stop(t0 + 1.7); o2.stop(t0 + 1.7);
  }
}
