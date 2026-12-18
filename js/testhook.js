// Hidden self-test (open the page with ?test=1).
// For every level it auto-builds a strong reference bridge and a weak one, drives the truck
// across both on autopilot, and checks that the strong one holds and the weak one fails.
// Results: on-screen report and window.__testResults.

const sleep = ms => new Promise(r => setTimeout(r, ms));

export async function runSelfTest(api) {
  const out = window.__testResults = { done: false, pass: false, rows: [] };
  const el = document.createElement('pre');
  el.id = 'test-report';
  el.style.cssText = 'position:fixed;left:12px;bottom:12px;margin:0;padding:12px 14px;background:rgba(43,45,66,.92);color:#f4f1de;font:13px/1.5 ui-monospace,Menlo,Consolas,monospace;border-radius:10px;z-index:20;max-width:92vw;white-space:pre-wrap';
  document.body.appendChild(el);
  const log = s => { el.textContent += s + '\n'; };
  log('Cheap Contractor VR self-test');

  async function run(level, which) {
    api.start(level); api.step(0.6);
    api.load(which); api.step(0.6);
    api.autopilot(true);
    api.tryIt();
    let t = 0;
    while (t < 100) {
      api.step(0.5); t += 0.5;
      if (t % 3 < 0.5) { api.render(); await sleep(0); }
      if (api.info.panel) break;
    }
    api.step(0.5); api.render(); await sleep(0);
    const i = api.info;
    return { level: level + 1, design: which, success: i.success, inWater: i.inWater, broken: i.broken, maxStress: Math.round(i.maxStress * 100), cost: i.cost, budget: i.budget, simTime: t };
  }

  try {
    let pass = true;
    for (let L = 0; L < api.LEVELS.length; L++) {
      for (const which of ['strong', 'weak']) {
        const r = await run(L, which);
        const ok = which === 'strong'
          ? (r.success && !r.inWater && r.broken === 0 && r.cost <= r.budget)
          : (!r.success && r.inWater && r.broken > 0);
        r.ok = ok; pass = pass && ok;
        out.rows.push(r);
        log(`${ok ? 'PASS' : 'FAIL'}  level ${r.level}  ${which.padEnd(6)}  ${r.success ? 'crossed' : r.inWater ? 'in the river' : 'stuck'}  max stress ${r.maxStress}%  broken ${r.broken}  cost $${r.cost}`);
      }
    }
    out.pass = pass;
    log(pass ? 'ALL PASSED' : 'SOME CHECKS FAILED');
  } catch (e) {
    out.error = String(e && e.stack || e);
    log('ERROR ' + out.error);
  }
  api.autopilot(false);
  api.title(); api.step(0.5); api.render();
  out.done = true;
  api.live = true;      // hand control back to the normal game loop
}
