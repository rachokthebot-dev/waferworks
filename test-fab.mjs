/* Final visual pass: whole fab, the scanner close up, and a phone in landscape
   (the worst case for the panel). Fails on any console error. */
import { chromium } from 'playwright';
const b = await chromium.launch();
const errs = [];
async function page(w, h, dpr = 2) {
  const p = await b.newPage({ viewport: { width: w, height: h }, deviceScaleFactor: dpr });
  p.on('console', m => m.type() === 'error' && errs.push(`[${w}x${h}] ${m.text()}`));
  p.on('pageerror', e => errs.push(`[${w}x${h}] PAGEERROR ${e.message}`));
  await p.goto('http://localhost:8077/', { waitUntil: 'networkidle' });
  return p;
}
// 1. the scanner, mid-exposure, close up
const a = await page(1280, 860);
await a.evaluate(() => {
  Sim.state.speed = 8; Sim.run();
  for (let i = 0; i < 5000; i++) {
    Sim.update(0.03);
    if (Sim.state.station === 'expose') break;
    if (Sim.van.dwell > 0) Sim.van.dwell = 0;
  }
  Sim.pause();
});
await a.waitForTimeout(1200);
await a.evaluate(() => { for (let i = 0; i < 22; i++) document.getElementById('zoom-in').click(); });
await a.waitForTimeout(1000);
await a.screenshot({ path: 'shot-scanner.png' });

// 2. below the wall: same tool, pitch too fine to resolve
await a.evaluate(() => {
  Sim.state.halfPitchNm = 9; Sim.state.speed = 8;
  Sim.replayTour(); Sim.run();
  for (let i = 0; i < 5000; i++) {
    Sim.update(0.03);
    if (Sim.state.station === 'expose') break;
    if (Sim.van.dwell > 0) Sim.van.dwell = 0;
  }
  Sim.pause();
});
await a.waitForTimeout(1200);
await a.screenshot({ path: 'shot-wall.png' });
const wall = await a.evaluate(() => ({
  k1: Sim.state.plan.k1, printed: Sim.state.plan.printed,
  contrast: Sim.state.plan.stats.contrast,
  cap: document.getElementById('ai-caption').textContent
}));
console.log('below the wall (hp 9, EUV 0.33): k1', wall.k1.toFixed(3),
            '| printed', wall.printed, '| contrast', wall.contrast.toFixed(3));
console.log('  caption:', wall.cap);
await a.close();

// 3. phone, landscape
const m = await page(844, 390, 3);
await m.evaluate(() => { Sim.state.speed = 6; Sim.run(); for (let i=0;i<200;i++){Sim.update(0.05); if(Sim.van.dwell>0)Sim.van.dwell=0;} });
await m.waitForTimeout(900);
await m.screenshot({ path: 'shot-phone.png' });
const over = await m.evaluate(() => {
  const dk = document.getElementById('dock').getBoundingClientRect();
  const ins = document.getElementById('inspector').getBoundingClientRect();
  return { dockH: Math.round(dk.height), bodyScrollX: document.body.scrollWidth > window.innerWidth };
});
console.log('phone landscape: dock', over.dockH + 'px, horizontal overflow:', over.bodyScrollX);
await m.close();


// 4. the branch: does a genuinely bad process send the wafer round the spur?
const c = await page(1200, 800);
const r = await c.evaluate(async () => {
  const seen = [];
  Sim.on((n, v) => { if (n === 'station') seen.push(v); });
  // Dipole two-beam imaging is defocus-insensitive by construction, so use
  // annular illumination, which genuinely collapses out of focus.
  Sim.state.illumType = 'annular'; Sim.state.sigIn = 0.5; Sim.state.sigOut = 0.9;
  Sim.state.defocusNm = 200; Sim.state.speed = 8;
  Sim.replayTour(); Sim.run(); Sim.state.speed = 8;
  for (let i = 0; i < 6000 && !Sim.state.finished; i++) {
    Sim.update(0.05); if (Sim.van.dwell > 0) Sim.van.dwell = 0;
  }
  return { seen, scrapped: Sim.state.scrapped, reworks: Sim.state.totalReworks,
           pass: Sim.state.inspectPass, why: Sim.state.failReason };
});
console.log('rework branch: inspection', r.pass === false ? 'FAILED (expected)' : 'PASSED (unexpected)',
            '| reworks', r.reworks, '| scrapped', r.scrapped,
            '| spur taken', r.seen.includes('rework'));
console.log('  reason:', r.why);
// A reworked wafer must re-enter at the coater, never at the film yard.
const i0 = r.seen.indexOf('rework');
console.log('  re-entry after rework:', r.seen[i0 + 1], '(must be "coat", not "deposit")');
if (!r.seen.includes('rework') || r.pass !== false || r.seen[i0 + 1] !== 'coat') {
  errs.push('rework branch did not behave as designed');
}
await c.close();

console.log('console errors:', errs.length ? errs : 'none');
await b.close();
process.exit(errs.length ? 1 : 0);
