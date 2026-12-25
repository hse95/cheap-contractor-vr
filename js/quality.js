// Automatic quality for headsets. Watches the real time between frames and, when the headset
// cannot keep up, gives up one thing at a time, cheapest loss first:
//   1  ask the headset for 72 Hz instead of 90
//   2  lighter Rich shaders, half the grass, mirrors refreshed less often
//   3  mirrors keep a still picture
//   4  Classic graphics
// Phones use the same steps with their own meaning (see main.js): sharper-to-softer picture first.
// With `verify`, a step that did not make the game faster is undone and the search stops: the frame
// rate is then held down by something else, such as a phone in low-power mode.
// It never goes back up during a session (that would make the picture flicker between looks).
export const TIERS = 4;
const WINDOW = 60;                   // frames per measurement
const SLOW = 1.22;                   // slower than this times the frame budget counts as "too slow"
const NEED = 3;                      // this many slow measurements in a row before acting

export class AutoQuality {
  // apply(tier) performs a step; it returns the new target frame rate (or nothing to keep it)
  constructor(apply, verify = false) { this.apply = apply; this.verify = verify; this.reset(72, false); }
  reset(hz, on = true) { this.hz = hz || 72; this.on = on; this.tier = 0; this.before = 0; this.clear(); }
  clear() { this.n = 0; this.sum = 0; this.bad = 0; this.wait = 90; this.ms = 0; }
  // ms: time since the previous frame; busy: true while the numbers mean something
  sample(ms, busy) {
    if (!this.on || !busy || this.tier >= TIERS) return;
    if (ms > 250) { this.clear(); return; }            // paused, menu open, or a level was loading
    if (this.wait > 0) { this.wait--; return; }
    this.sum += ms; this.n++;
    if (this.n < WINDOW) return;
    this.ms = this.sum / this.n; this.sum = 0; this.n = 0;
    if (this.before) {
      const helped = this.ms < this.before * 0.93;
      this.before = 0;
      if (!helped) { this.on = false; this.tier--; this.apply(this.tier); return; }
    }
    this.bad = this.ms > SLOW * 1000 / this.hz ? this.bad + 1 : 0;
    if (this.bad < NEED) return;
    this.tier++;
    const took = this.ms;
    const hz = this.apply(this.tier);
    if (hz) this.hz = hz;
    this.clear();
    if (this.verify) this.before = took;
  }
}
