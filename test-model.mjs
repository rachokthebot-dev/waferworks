/* Sanity-check model.js against numbers the industry has actually published.
 * This is not a unit test suite; it is the "run it in node before you draw
 * anything" step from the build order. If these drift, the explainer is lying.
 *
 *   node test-model.mjs
 */
import { readFileSync } from 'node:fs';

const g = {};
new Function('window', readFileSync('./js/model.js', 'utf8'))(g);
const L = g.Litho;

let fails = 0;
function check(label, got, want, tol, unit = '') {
  const ok = Math.abs(got - want) <= tol;
  if (!ok) fails++;
  const g2 = typeof got === 'number' ? (Math.abs(got) < 100 ? got.toFixed(3) : got.toFixed(0)) : got;
  console.log(`${ok ? '  ok  ' : ' FAIL '} ${label.padEnd(46)} ${String(g2).padStart(10)}${unit}  (want ~${want}${unit})`);
}
function note(label, v) { console.log(`       ${label.padEnd(46)} ${String(v).padStart(10)}`); }
function head(s) { console.log('\n=== ' + s + ' ' + '='.repeat(Math.max(0, 58 - s.length))); }

/* ---- 1. the Rayleigh equations and the k1 floor ------------------------- */
head('Rayleigh / k1');

// ArF immersion single exposure: production bottoms out near 38 nm half-pitch.
check('k1, ArF immersion @ 38 nm hp', 38 * 1.35 / 193, 0.266, 0.005);
// EUV 0.33 NA single exposure: production bottoms out near 13 nm half-pitch.
check('k1, EUV 0.33 NA @ 13 nm hp', 13 * 0.33 / 13.5, 0.318, 0.005);
// EUV 0.33 NA cannot do 10 nm half-pitch in one exposure. This is why high-NA exists.
const k1_euv10 = 10 * 0.33 / 13.5;
check('k1, EUV 0.33 NA @ 10 nm hp (infeasible)', k1_euv10, 0.244, 0.005);
console.log(`       -> below 0.25 floor? ${k1_euv10 < 0.25 ? 'YES (correct)' : 'NO  (WRONG)'}`);
if (!(k1_euv10 < 0.25)) fails++;
// High-NA EUV rescues it.
check('k1, EUV 0.55 NA @ 10 nm hp', 10 * 0.55 / 13.5, 0.407, 0.005);
// ASML spec sheet: 0.33 NA -> 13 nm hp, 0.55 NA -> 8 nm hp.
check('CD @ k1=0.25, EUV 0.55 NA', L.rayleighCD(0.25, 13.5, 0.55), 6.1, 0.2, ' nm');
check('CD @ k1=0.33, EUV 0.55 NA (spec 8 nm)', L.rayleighCD(0.33, 13.5, 0.55), 8.1, 0.3, ' nm');

// Depth of focus: high-NA's famous problem.
check('DOF, ArF immersion NA 1.35', L.rayleighDOF(0.5, 193, 1.35, 1.44), 76, 5, ' nm');
check('DOF, EUV 0.33 NA', L.rayleighDOF(0.5, 13.5, 0.33, 1.0), 62, 4, ' nm');
check('DOF, EUV 0.55 NA (much worse)', L.rayleighDOF(0.5, 13.5, 0.55, 1.0), 22, 3, ' nm');

/* ---- 2. the aerial image really is diffraction-limited ------------------ */
head('Abbe imaging: does the wall appear on its own?');

function img(o) {
  return L.aerialImage({
    lambda: o.lambda, NA: o.NA, n: o.n ?? 1, pitch: o.pitch, duty: 0.5,
    illum: o.illum, defocusNm: o.z ?? 0
  });
}
const conv = { type: 'conventional', sigIn: 0, sigOut: 0.3 };

/* The claim under test is that nothing in this model knows about the k1 = 0.25
   floor. It is never written down as a rule in the imaging path — it has to
   fall out of orders missing the pupil. Two consequences follow, and both are
   textbook, so if the model reproduces them unprompted the optics is real. */

// (a) Conventional illumination of partial coherence sigma cuts off at
//     k1 = 0.5/(1+sigma). Check the cutoff moves with sigma, as theory says.
for (const sig of [0.3, 0.7]) {
  const k1lim = 0.5 / (1 + sig);
  const hpLim = k1lim * 13.5 / 0.33;
  const above = statContrast(img({ lambda: 13.5, NA: 0.33, pitch: 2 * (hpLim + 4), illum: { type: 'conventional', sigIn: 0, sigOut: sig } }).I);
  const below = statContrast(img({ lambda: 13.5, NA: 0.33, pitch: 2 * (hpLim - 3), illum: { type: 'conventional', sigIn: 0, sigOut: sig } }).I);
  note(`sigma ${sig}: predicted hp cutoff`, hpLim.toFixed(1) + ' nm');
  if (above > 0.3 && below < 0.1) console.log(`  ok   contrast survives above it (${above.toFixed(2)}), dies below it (${below.toFixed(2)})`);
  else { console.log(` FAIL  cutoff not at k1=0.5/(1+sigma): above=${above.toFixed(2)} below=${below.toFixed(2)}`); fails++; }
}

// (b) Off-axis dipole extends the limit to exactly k1 = 0.25, because that is
//     where the required pole lands on the pupil edge. hp 11 is inside it
//     (k1 0.269) and hp 10 is outside it (k1 0.244) — for the SAME NA and
//     wavelength. Conventional illumination fails at both.
for (const [hp, shouldPrint] of [[11, true], [10, false]]) {
  const k1 = hp * 0.33 / 13.5;
  const sOpt = L.optimalDipoleSigma(13.5, 2 * hp, 0.33);
  const dip = img({
    lambda: 13.5, NA: 0.33, pitch: 2 * hp,
    illum: { type: 'dipole', sigIn: Math.max(0.04, sOpt - 0.08), sigOut: Math.min(0.99, sOpt + 0.08) }
  });
  const cDip = statContrast(dip.I);
  const cConv = statContrast(img({ lambda: 13.5, NA: 0.33, pitch: 2 * hp, illum: conv }).I);
  const ok = shouldPrint ? (cDip > 0.3 && cConv < 0.1) : (cDip < 0.05);
  if (!ok) fails++;
  console.log(`${ok ? '  ok  ' : ' FAIL '} hp ${hp} (k1 ${k1.toFixed(3)}): dipole sigma ${sOpt.toFixed(2)}, ` +
    `contrast dipole ${cDip.toFixed(2)} vs conventional ${cConv.toFixed(2)} ` +
    `-> ${shouldPrint ? 'should print' : 'should NOT print'}`);
}

// Defocus must degrade the image, and hurt small pitch more than large.
function contrastVsDefocus(hp, z) {
  const r = img({ lambda: 13.5, NA: 0.33, pitch: 2 * hp, illum: { type: 'annular', sigIn: 0.5, sigOut: 0.9 }, z });
  return statContrast(L.blur(r.I, 0, 2 * hp));
}
const d0 = contrastVsDefocus(16, 0), d60 = contrastVsDefocus(16, 60), d120 = contrastVsDefocus(16, 120);
note('contrast @ 0 / 60 / 120 nm defocus', [d0, d60, d120].map(v => v.toFixed(3)).join('  '));
if (!(d0 > d60 && d60 > d120)) { console.log(' FAIL  defocus did not monotonically degrade contrast'); fails++; }
else console.log('  ok   defocus degrades contrast monotonically');

function statContrast(I) {
  let mx = -Infinity, mn = Infinity;
  for (const v of I) { if (v > mx) mx = v; if (v < mn) mn = v; }
  return (mx + mn) > 0 ? (mx - mn) / (mx + mn) : 0;
}

/* ---- 3. photon statistics ------------------------------------------------ */
head('Photon statistics');

check('EUV photon energy', L.photonEnergyEV(13.5), 91.8, 0.5, ' eV');
check('ArF photon energy', L.photonEnergyEV(193), 6.42, 0.05, ' eV');
check('EUV/ArF photon energy ratio', L.photonEnergyEV(13.5) / L.photonEnergyEV(193), 14.3, 0.3, 'x');

// 30 mJ/cm^2 into a 16 nm feature: the literature puts this in the low thousands.
const sEUV = L.stochastics(30, 13.5, 16, 3.0);
check('photons in a 16 nm EUV feature @ 30 mJ', sEUV.photons, 5220, 200);
check('  -> relative shot noise', sEUV.relNoise * 100, 1.38, 0.1, '%');
// Same dose at 193 nm delivers 14x more photons into the same area.
const sArF = L.stochastics(30, 193, 16, 3.0);
check('photons, same feature at 193 nm', sArF.photons / sEUV.photons, 14.3, 0.3, 'x');

// Shrinking the feature is quadratically worse.
const s8 = L.stochastics(30, 13.5, 8, 3.0);
check('photon count 16 nm -> 8 nm', sEUV.photons / s8.photons, 4.0, 0.05, 'x');

/* ---- 4. the wafer, throughput, yield ------------------------------------- */
head('Fab arithmetic');

const F = L.fieldsPerWafer();
check('exposure fields on a 300 mm wafer', F, 84, 6);

// ASML NXE:3600D: ~160 wph at 30 mJ/cm^2. The assumed transmission is fitted
// to this, so what is being tested here is that the fit holds, not the physics.
const t = L.throughput(30, 250, 0.007, F, 0.10, 10);
check('EUV wph @ 30 mJ/cm2 (spec ~160)', t.wph, 160, 12);
note('EUV bound by', t.boundBy);
note('  dose-limited / stage-limited (s)', t.doseLimitedS.toFixed(1) + ' / ' + t.stageLimitedS.toFixed(1));

// DUV immersion is stage bound, not source bound, and much faster.
const tD = L.throughput(30, 90, 0.30, F, 0.085, 6);
check('ArFi wph (spec ~275)', tD.wph, 275, 20);
note('ArFi bound by', tD.boundBy);
if (t.boundBy !== 'source power') { console.log(' FAIL  EUV should be source-power bound'); fails++; }
if (tD.boundBy !== 'stage motion') { console.log(' FAIL  ArFi should be stage bound'); fails++; }

// Murphy yield: a 100 mm2 die at 0.1 defects/cm2.
const y = L.dieYield(0.1, 100, 0, -99);
check('yield, 100 mm2 die @ 0.1 def/cm2', y.yield * 100, 90.5, 1, '%');
const yBig = L.dieYield(0.1, 600, 0, -99);
check('yield, 600 mm2 die @ 0.1 def/cm2', yBig.yield * 100, 54.9, 2, '%');

/* ---- 5. overlay and EPE -------------------------------------------------- */
head('Overlay / edge placement');

const ov1 = L.overlayBudget(1.1, 1.4, 1);
check('EUV single-pass overlay (RSS)', ov1.total, 1.78, 0.05, ' nm');
const ov4 = L.overlayBudget(1.7, 1.4, 4);
check('ArFi 4-pass overlay (compounds)', ov4.total, 4.41, 0.1, ' nm');
check('EPE from 2 nm overlay + 1.5 nm CDU', L.edgePlacement(2, 1.5, 1.5), 2.28, 0.05, ' nm');

/* ---- 6. end to end: the real roadmap decisions --------------------------- */
head('End to end: does the model reproduce the roadmap?');

const base = {
  illumType: 'dipole', sigIn: 0.6, sigOut: 0.9, autoDipole: true,
  doseMJcm2: 30, defocusNm: 0, resistThickNm: 40, diffusionNm: 4,
  threshold: 0.30, layers: 5, defectPerCm2: 0.1, dieMm2: 100
};
function run(o) { return L.compute({ ...base, ...o }); }

const cases = [
  ['ArF dry     hp 45 x1', { source: 'arf', immersion: false, NA: 0.93, halfPitchNm: 45, passes: 1 }],
  ['ArF water   hp 38 x1', { source: 'arf', immersion: true, NA: 1.35, halfPitchNm: 38, passes: 1 }],
  ['ArF water   hp 20 x2', { source: 'arf', immersion: true, NA: 1.35, halfPitchNm: 20, passes: 2 }],
  ['ArF water   hp 10 x4', { source: 'arf', immersion: true, NA: 1.35, halfPitchNm: 10, passes: 4 }],
  ['ArF water   hp  8 x4', { source: 'arf', immersion: true, NA: 1.35, halfPitchNm: 8, passes: 4 }],
  ['EUV 0.33    hp 16 x1', { source: 'euv', immersion: false, NA: 0.33, halfPitchNm: 16, passes: 1 }],
  ['EUV 0.33    hp 10 x1', { source: 'euv', immersion: false, NA: 0.33, halfPitchNm: 10, passes: 1 }],
  ['EUV 0.55    hp 10 x1', { source: 'euv', immersion: false, NA: 0.55, halfPitchNm: 10, passes: 1 }],
  ['EUV 0.55    hp  8 x1', { source: 'euv', immersion: false, NA: 0.55, halfPitchNm: 8, passes: 1 }]
];
console.log('  case                    k1     feasible  printed  CD      NILS   photons  wph');
for (const [name, o] of cases) {
  const r = run(o);
  console.log('  ' + name.padEnd(22) +
    r.k1.toFixed(3).padStart(6) +
    (r.feasible ? '   yes  ' : '   NO   ').padStart(9) +
    (r.printed ? '   yes ' : '   no  ').padStart(8) +
    (r.printed ? r.cd.toFixed(1) : '  —').padStart(7) +
    r.nils.toFixed(2).padStart(7) +
    Math.round(r.stoch.photons).toString().padStart(9) +
    r.effWph.toFixed(0).padStart(6));
}

// The two decisions the roadmap actually turned on:
const a = run({ source: 'arf', immersion: true, NA: 1.35, halfPitchNm: 10, passes: 4 });
const b = run({ source: 'arf', immersion: true, NA: 1.35, halfPitchNm: 8, passes: 4 });
console.log('');
console.log(`  193i quad @ 10 nm hp feasible? ${a.feasible ? 'yes' : 'no'}  (industry: yes, this shipped)`);
console.log(`  193i quad @  8 nm hp feasible? ${b.feasible ? 'yes' : 'no'}  (industry: no, this is where EUV was forced)`);
if (!a.feasible) { console.log(' FAIL  193i quad at 10 nm should be feasible'); fails++; }
if (b.feasible) { console.log(' FAIL  193i quad at 8 nm should NOT be feasible'); fails++; }

const lo = run({ source: 'euv', immersion: false, NA: 0.33, halfPitchNm: 10, passes: 1 });
const hi = run({ source: 'euv', immersion: false, NA: 0.55, halfPitchNm: 10, passes: 1 });
console.log(`  EUV 0.33 @ 10 nm hp feasible? ${lo.feasible ? 'yes' : 'no'}   (industry: no)`);
console.log(`  EUV 0.55 @ 10 nm hp feasible? ${hi.feasible ? 'yes' : 'no'}  (industry: yes, this is high-NA's purpose)`);
if (lo.feasible || !hi.feasible) { console.log(' FAIL  high-NA rationale not reproduced'); fails++; }

console.log('\n' + (fails === 0 ? 'ALL CHECKS PASSED' : fails + ' CHECK(S) FAILED'));
process.exit(fails === 0 ? 0 : 1);
