/* model.js: what it actually takes to print a pattern on silicon.
 *
 * THIS IS THE LESSON. It runs on its own in node, with no canvas and no DOM.
 * Every number the panel shows comes out of compute() below. Nothing here is a
 * table of pre-baked results and nothing is interpolated between known answers,
 * so when the reader drags Numerical aperture the image changes because the
 * diffraction orders moved in the pupil, not because a curve was sampled.
 *
 * The centrepiece is aerialImage(): Abbe imaging, done properly. The mask is
 * Fourier-decomposed into diffraction orders, each source point in the
 * illuminator is walked separately, orders that miss the pupil are discarded,
 * the survivors are summed as a coherent field, and the intensities of all
 * source points are added. That is the real algorithm textbooks describe, at
 * reduced sampling. It is also why this explainer can be honest about the
 * resolution wall: when the pitch gets too small the +/-1 orders genuinely fall
 * outside the pupil, the sum collapses to a flat DC term, and the printed
 * contrast goes to zero on its own. Nothing special-cases that.
 *
 * The honest boundary, restated in the About modal and the README:
 *
 *   Genuinely computed   diffraction orders and their pupil capture; the
 *                        partially-coherent aerial image; defocus as a real
 *                        optical path difference; acid-diffusion blur; CD and
 *                        NILS by threshold crossing; photon shot noise from
 *                        Planck; the Poisson yield model; overlay and edge
 *                        placement error as root-sum-square; field tiling on a
 *                        300 mm wafer; dose- vs stage-limited throughput.
 *   Scaled down          a 1-D grating instead of a 2-D layout, 9 orders,
 *                        a 24x24 source grid, 128 image samples, and a handful
 *                        of mask layers instead of the 60-80 a real chip needs.
 *   Assumed              resist threshold and acid diffusion length, etch bias,
 *                        the collapse aspect ratio, optical transmission to the
 *                        wafer, stage overheads, and every cost input.
 *   Not modelled         resolution enhancement beyond illuminator shape: no
 *                        OPC, no sub-resolution assists, no phase-shift masks,
 *                        no mask 3-D effects. A real 5 nm layer would not print
 *                        from the bare geometry this model exposes.
 */
(function (global) {
  'use strict';

  /* ---- physical constants ------------------------------------------------ */

  var PLANCK = 6.62607015e-34;      // J s   (exact, SI 2019)
  var C_LIGHT = 2.99792458e8;       // m/s   (exact, SI)
  var EV = 1.602176634e-19;         // J     (exact, SI)

  /* ---- the exposure sources that have actually been used in production ---- */

  var SOURCES = {
    iline:  { id: 'iline',  label: 'i-line',        lambda: 365,  maxNaDry: 0.63, medium: 'air' },
    krf:    { id: 'krf',    label: 'KrF excimer',   lambda: 248,  maxNaDry: 0.86, medium: 'air' },
    arf:    { id: 'arf',    label: 'ArF excimer',   lambda: 193,  maxNaDry: 0.93, medium: 'air' },
    euv:    { id: 'euv',    label: 'EUV plasma',    lambda: 13.5, maxNaDry: 0.55, medium: 'vacuum' }
  };

  /* Refractive index of the last medium before the resist. Air and vacuum are
     1; the only immersion fluid that ever went into production is ultrapure
     water, and only at 193 nm. NA = n sin(theta), so the fluid is the only
     reason an NA above 1 is physically available at all. */
  var N_WATER_193 = 1.44;           // ultrapure water at 193 nm, 22 C
  var NA_MAX_WATER = 1.35;          // what the last-lens-element geometry allows

  function mediumIndex(sourceId, immersion) {
    if (sourceId === 'arf' && immersion) return N_WATER_193;
    return 1.0;
  }

  function maxNA(sourceId, immersion) {
    if (sourceId === 'arf' && immersion) return NA_MAX_WATER;
    return SOURCES[sourceId].maxNaDry;
  }

  /* ---- Rayleigh: the two equations the whole industry is organised around -- */

  /* Half-pitch a process can resolve. k1 is not a constant of nature: it is
     whatever the illuminator, the mask and the resist can be pushed to. 0.25 is
     the hard floor for a single exposure, and it comes straight out of the
     optics — see kOneFloor() below. */
  function rayleighCD(k1, lambda, NA) {
    return k1 * lambda / NA;
  }

  /* Depth of focus. The n in the numerator is the immersion benefit: putting
     water in the gap buys depth of focus as well as aperture, which is half of
     why immersion was worth the engineering. NA is squared, so every gain in
     resolution is paid for twice over in focus budget — the reason high-NA EUV
     has a focus window measured in tens of nanometres. */
  function rayleighDOF(k2, lambda, NA, n) {
    return k2 * n * lambda / (NA * NA);
  }

  /* The physical floor on k1 for one exposure.
     Two beams are the minimum that can interfere to make a periodic image. To
     get the 0th and one 1st order through the pupil at the same time you tilt
     the illumination so they sit symmetrically about the axis, each at NA. That
     puts the +1 order one full lambda/pitch away from the 0th, so
     lambda/pitch = 2 NA, i.e. half-pitch = 0.25 lambda / NA. There is no
     illumination trick below this; the next move has to be a second exposure. */
  function kOneFloor() { return 0.25; }

  /* ---- the mask: a binary line/space grating ------------------------------ */

  /* Fourier coefficients of a binary grating with openings of width duty*pitch.
     a_m = duty * sinc(m*duty). This is the exact Fourier series of a square
     wave, not an approximation to one — the diffraction orders of a grating are
     its Fourier coefficients, which is the whole reason a lens that discards
     high orders is a low-pass filter on the mask. */
  function diffractionOrders(duty, maxOrder) {
    var out = [];
    for (var m = -maxOrder; m <= maxOrder; m++) {
      var u = m * duty;
      var amp = (m === 0) ? duty : duty * Math.sin(Math.PI * u) / (Math.PI * u);
      out.push({ m: m, amp: amp });
    }
    return out;
  }

  /* ---- the illuminator: which directions the mask is lit from ------------- */

  /* Source points in pupil coordinates, normalised so the pupil edge is 1.
     Off-axis illumination is the single cheapest resolution enhancement there
     is: it costs nothing but a shaped aperture, and it is worth a factor of two
     in k1, because it lets a 1st order that would have missed the pupil land
     inside it. */
  function sourcePoints(illum, gridN) {
    var pts = [], i, j;
    var sIn = illum.sigIn, sOut = illum.sigOut;
    for (i = 0; i < gridN; i++) {
      for (j = 0; j < gridN; j++) {
        var sx = 2 * (i + 0.5) / gridN - 1;
        var sy = 2 * (j + 0.5) / gridN - 1;
        var r = Math.sqrt(sx * sx + sy * sy);
        var keep = false;
        if (illum.type === 'conventional') {
          keep = r <= sOut;
        } else if (illum.type === 'annular') {
          keep = r <= sOut && r >= sIn;
        } else if (illum.type === 'dipole') {
          /* Two poles on the x axis, straddling the grating's own direction.
             Radius and centre are derived from the same sigIn/sigOut the other
             shapes use, so the three are comparable. */
          var rc = (sIn + sOut) / 2, rr = (sOut - sIn) / 2;
          var dx = Math.abs(sx) - rc;
          keep = Math.sqrt(dx * dx + sy * sy) <= rr;
        }
        if (keep) pts.push([sx, sy]);
      }
    }
    /* A shape can be thin enough to fall between grid points. Fall back to the
       two ideal pole centres rather than returning an empty source, which would
       silently produce a black image. */
    if (!pts.length && illum.type === 'dipole') {
      var c = (sIn + sOut) / 2;
      pts.push([-c, 0], [c, 0]);
    }
    if (!pts.length) pts.push([0, 0]);
    return pts;
  }

  /* Where to put dipole poles so a given pitch images with two beams.
     The 1st order sits lambda/pitch away in direction-cosine space; centring
     the pair about the axis means each beam sits at half of that. Normalised by
     NA to land in pupil coordinates. This is what source-mask optimisation does
     for a living, minus the several hundred degrees of freedom. */
  function optimalDipoleSigma(lambda, pitch, NA) {
    return Math.min(0.98, lambda / (2 * pitch * NA));
  }

  /* ---- the aerial image: Abbe's method ------------------------------------ */

  var NSAMP = 128;                  // image samples across one pitch
  var MAX_ORDER = 4;                // +/-4: everything the pupil could pass
  var SRC_GRID = 24;                // source sampling before shape masking

  /* Intensity across one pitch, in clear-field units (an open mask gives 1.0).
     Every source point is imaged independently and the intensities are summed:
     that is what "partially coherent" means, and it is why a bigger source
     gives lower contrast but a wider process window.
     Defocus enters as a genuine optical path difference,
     OPD = z (n - sqrt(n^2 - alpha^2)), applied per order, which is why defocus
     hurts high orders more than low ones and therefore hurts small pitches
     more than large ones. */
  function aerialImage(p) {
    var lambda = p.lambda, NA = p.NA, n = p.n, pitch = p.pitch, z = p.defocusNm;
    var orders = diffractionOrders(p.duty, MAX_ORDER);
    var src = sourcePoints(p.illum, SRC_GRID);
    var NA2 = NA * NA, n2 = n * n;
    var I = new Array(NSAMP), k;
    for (k = 0; k < NSAMP; k++) I[k] = 0;

    var capturedAny = 0, capturedNonDC = 0;

    for (var s = 0; s < src.length; s++) {
      var sx = src[s][0] * NA, sy = src[s][1] * NA;   // into direction cosines
      var cap = [];
      for (var o = 0; o < orders.length; o++) {
        /* Direction cosine of this order for this source point. The order is
           displaced from the source point by m*lambda/pitch — the grating
           equation, written the way a pupil sees it. */
        var ax = sx + orders[o].m * lambda / pitch;
        if (ax * ax + sy * sy > NA2) continue;         // misses the pupil
        var rad = n2 - (ax * ax + sy * sy);
        var opd = z * (n - Math.sqrt(rad > 0 ? rad : 0));
        cap.push({
          m: orders[o].m,
          amp: orders[o].amp,
          phase: -2 * Math.PI * opd / lambda
        });
      }
      if (cap.length > capturedAny) capturedAny = cap.length;
      var nonDC = 0;
      for (k = 0; k < cap.length; k++) if (cap[k].m !== 0) nonDC++;
      if (nonDC > capturedNonDC) capturedNonDC = nonDC;

      for (k = 0; k < NSAMP; k++) {
        var x = k / NSAMP;                              // fraction of a pitch
        var er = 0, ei = 0;
        for (var c = 0; c < cap.length; c++) {
          var ph = 2 * Math.PI * cap[c].m * x + cap[c].phase;
          er += cap[c].amp * Math.cos(ph);
          ei += cap[c].amp * Math.sin(ph);
        }
        I[k] += er * er + ei * ei;
      }
    }

    for (k = 0; k < NSAMP; k++) I[k] /= src.length;

    return { I: I, pitch: pitch, orders: capturedAny, sideOrders: capturedNonDC, srcPoints: src.length };
  }

  /* Where each diffraction order actually lands in the pupil, given the
     illumination that is actually being used.
     This must not be computed on-axis. An order sits at m*lambda/pitch away
     from whichever source point lit it, so with off-axis illumination an order
     that is at 1.28 pupil radii from the centre can still be comfortably
     inside the lens — and that is the entire point of shaping the source.
     Reporting the on-axis number instead makes the panel contradict the image
     it is describing, so both the panel and the drawing of the column call
     this one function.
     Returns, per order: the smallest fraction of the pupil radius any source
     point can put it at, and the source offset that achieves it. */
  function orderPlacement(p, maxOrder) {
    var src = sourcePoints(p.illum, SRC_GRID);
    var NA = p.NA, out = [];
    var M = maxOrder == null ? 2 : maxOrder;
    for (var m = -M; m <= M; m++) {
      var alpha = m * p.lambda / p.pitch;
      var best = Infinity, bestS = 0;
      for (var i = 0; i < src.length; i++) {
        var sx = src[i][0] * NA, sy = src[i][1] * NA;
        var r = Math.sqrt((sx + alpha) * (sx + alpha) + sy * sy) / NA;
        if (r < best) { best = r; bestS = sx; }
      }
      out.push({ m: m, alpha: alpha, frac: best, captured: best <= 1, sOffset: bestS });
    }
    return out;
  }

  /* ---- resist: blur, then threshold --------------------------------------- */

  /* Post-exposure bake lets the photoacid diffuse. That is what makes a
     chemically amplified resist sensitive enough to expose at a sane dose, and
     it is also a low-pass filter on the image the optics worked so hard to
     produce. Modelled as a circular (wrap-around) Gaussian convolution, because
     the grating really is periodic.
     ASSUMED: the diffusion length. Real values are resist-specific and
     proprietary; 3-6 nm is the usual published range for EUV resists. */
  function blur(I, sigmaNm, pitchNm) {
    var nsp = I.length;
    var sigmaSamples = sigmaNm / (pitchNm / nsp);
    if (sigmaSamples < 0.02) return I.slice();
    var half = Math.max(1, Math.ceil(3 * sigmaSamples));
    var kern = [], sum = 0, i;
    for (i = -half; i <= half; i++) {
      var w = Math.exp(-(i * i) / (2 * sigmaSamples * sigmaSamples));
      kern.push(w); sum += w;
    }
    for (i = 0; i < kern.length; i++) kern[i] /= sum;
    var out = new Array(nsp);
    for (i = 0; i < nsp; i++) {
      var acc = 0;
      for (var j = -half; j <= half; j++) {
        var idx = ((i + j) % nsp + nsp) % nsp;
        acc += I[idx] * kern[j + half];
      }
      out[i] = acc;
    }
    return out;
  }

  function imageStats(I) {
    var mx = -Infinity, mn = Infinity;
    for (var i = 0; i < I.length; i++) {
      if (I[i] > mx) mx = I[i];
      if (I[i] < mn) mn = I[i];
    }
    return { max: mx, min: mn, contrast: (mx + mn) > 0 ? (mx - mn) / (mx + mn) : 0 };
  }

  /* Printed linewidth: the run of the pitch that stays below the resist's
     clearing threshold. Positive resist dissolves where it was exposed, so the
     line that survives is the dark part of the image.
     Sub-sample the threshold crossings by linear interpolation — without it CD
     quantises to pitch/128 and the process-window scan turns into a staircase. */
  function measureCD(I, pitchNm, threshold) {
    var nsp = I.length, i;
    var below = 0;
    for (i = 0; i < nsp; i++) if (I[i] < threshold) below++;
    if (below === 0) return { cd: 0, printed: false, crossings: 0 };
    if (below === nsp) return { cd: pitchNm, printed: false, crossings: 0 };

    /* Collect every crossing with a fractional position. */
    var cross = [];
    for (i = 0; i < nsp; i++) {
      var a = I[i], b = I[(i + 1) % nsp];
      if ((a < threshold) !== (b < threshold)) {
        var t = (threshold - a) / (b - a);
        cross.push({ pos: (i + t) / nsp, rising: b > a });
      }
    }
    if (cross.length !== 2) {
      /* More than one line per pitch means the image has broken up. Report the
         raw count so the caller can flag it rather than quietly averaging. */
      return { cd: below / nsp * pitchNm, printed: cross.length === 2, crossings: cross.length };
    }
    /* Width of the dark run, taken the short way round the period. */
    var w = cross[1].pos - cross[0].pos;
    var darkFirst = I[0] < threshold;
    if (darkFirst) w = 1 - w;
    return { cd: Math.abs(w) * pitchNm, printed: true, crossings: 2 };
  }

  /* Normalised image log slope, at the threshold crossing.
     NILS = CD * d(ln I)/dx. It is the single best predictor of whether a
     process will survive dose and focus drift, and of how badly photon shot
     noise will hurt: below about 2 the industry treats a feature as unprintable
     regardless of what the CD number says. */
  function measureNILS(I, pitchNm, threshold, cdNm) {
    var nsp = I.length;
    var best = 0;
    for (var i = 0; i < nsp; i++) {
      var a = I[i], b = I[(i + 1) % nsp];
      if ((a < threshold) !== (b < threshold)) {
        var dx = pitchNm / nsp;
        var dIdx = (b - a) / dx;
        var slope = Math.abs(dIdx / threshold);
        if (slope > best) best = slope;
      }
    }
    return best * cdNm;
  }

  /* ---- photon statistics: why EUV has a stochastics problem --------------- */

  function photonEnergyJ(lambdaNm) {
    return PLANCK * C_LIGHT / (lambdaNm * 1e-9);
  }

  function photonEnergyEV(lambdaNm) {
    return photonEnergyJ(lambdaNm) / EV;
  }

  /* An EUV photon carries 92 eV; an ArF photon carries 6.4 eV. For the same
     delivered energy that is fourteen times fewer photons, and the counting
     statistics get fourteen times worse. Shrink the feature on top of that and
     the photon count falls as the square of CD. This is arithmetic, not
     opinion, and it is the reason stochastic defects arrived with EUV.
     CD error from shot noise follows from the definition of NILS: a fractional
     dose error moves the edge by CD/NILS times that fraction, and Poisson
     statistics make the fractional error 1/sqrt(N). */
  function stochastics(doseMJcm2, lambdaNm, cdNm, nils) {
    var eJ = photonEnergyJ(lambdaNm);
    var areaCm2 = (cdNm * 1e-7) * (cdNm * 1e-7);
    var photons = (doseMJcm2 * 1e-3) * areaCm2 / eJ;
    var relNoise = photons > 0 ? 1 / Math.sqrt(photons) : 1;
    var sigmaCD = (nils > 0.01 && photons > 0) ? cdNm / nils * relNoise : cdNm;
    /* A line is gone when a local excursion eats half of it either side. */
    var nSigma = sigmaCD > 0 ? (cdNm / 2) / sigmaCD : 99;
    return {
      photonEV: photonEnergyEV(lambdaNm),
      photons: photons,
      relNoise: relNoise,
      sigmaCD: sigmaCD,
      nSigma: nSigma,
      log10FailProb: log10TailProb(nSigma)
    };
  }

  /* log10 of the normal upper tail. The interesting probabilities here are
     1e-12 and smaller — one failure in a trillion features is a real defect
     rate when a die holds billions — so the tail is evaluated asymptotically
     rather than through erfc, which underflows long before it gets there. */
  function log10TailProb(x) {
    if (!isFinite(x)) return -Infinity;
    if (x <= 0) return Math.log10(0.5);
    if (x < 6) return Math.log10(0.5 * erfc(x / Math.SQRT2));
    var lnPhi = -0.5 * x * x - 0.5 * Math.log(2 * Math.PI);
    var corr = Math.log((1 / x) * (1 - 1 / (x * x) + 3 / Math.pow(x, 4)));
    return (lnPhi + corr) / Math.LN10;
  }

  /* Numerical Recipes erfcc: relative error below 1.2e-7, which is far better
     than anything else in this model deserves. */
  function erfc(x) {
    var z = Math.abs(x), t = 2 / (2 + z), ty = 4 * t - 2;
    var cof = [-1.3026537197817094, 6.4196979235649026e-1, 1.9476473204185836e-2,
      -9.561514786808631e-3, -9.46595344482036e-4, 3.66839497852761e-4,
      4.2523324806907e-5, -2.0278578112534e-5, -1.624290004647e-6,
      1.303655835580e-6, 1.5626441722e-8, -8.5238095915e-8,
      6.529054439e-9, 5.059343495e-9, -9.91364156e-10, -2.27365122e-10,
      9.6467911e-11, 2.394038e-11, -6.886027e-12, -1.349238e-12,
      4.65678e-13, 6.0940e-14];
    var d = 0, dd = 0, tmp;
    for (var j = cof.length - 1; j > 0; j--) { tmp = d; d = ty * d - dd + cof[j]; dd = tmp; }
    var ans = t * Math.exp(-z * z + 0.5 * (cof[0] + ty * d) - dd);
    return x >= 0 ? ans : 2 - ans;
  }

  /* ---- overlay and edge placement ----------------------------------------- */

  /* Independent error sources add in quadrature, so the biggest one dominates
     and halving a small contributor buys almost nothing. Every extra patterning
     pass adds its own alignment, which is the hidden tax on multi-patterning:
     the features get smaller but the budget for putting them in the right place
     gets worse at the same time.
     ASSUMED: the split between scanner and process contributions. */
  function overlayBudget(scannerNm, processNm, passes) {
    var perPass = Math.sqrt(scannerNm * scannerNm + processNm * processNm);
    /* Pass 1 aligns to the previous layer; each additional pass aligns to pass
       one, so the errors compound in quadrature. */
    var total = perPass * Math.sqrt(passes);
    return { perPass: perPass, total: total };
  }

  /* Edge placement error: the number that actually decides whether a contact
     lands on the wire underneath it. Overlay puts the feature in the wrong
     place; CD variation makes its edge the wrong distance from its centre. Both
     edges of both layers contribute, so each CD uniformity term enters halved.
     This is the standard industry decomposition. */
  function edgePlacement(overlayNm, cduA, cduB) {
    return Math.sqrt(overlayNm * overlayNm + (cduA / 2) * (cduA / 2) + (cduB / 2) * (cduB / 2));
  }

  /* ---- etch: transfer, and the collapse limit ----------------------------- */

  /* ASSUMED: etch bias and the collapse aspect ratio. Both are process-specific
     and unpublished; the values here are the ones commonly quoted in the
     literature. The mechanism is real: rinse water draining from between two
     tall thin lines pulls them together by surface tension, and once the aspect
     ratio passes roughly 3.5 the lines touch and stay touched. That constraint
     is why EUV resist has to be thin, and thin resist is exactly what makes the
     photon count low — the stochastics problem and the collapse problem are the
     same problem seen from two ends. */
  var COLLAPSE_AR = 3.5;
  var ETCH_BIAS_NM = -1.6;

  function etchTransfer(cdResistNm, resistThickNm) {
    var ar = cdResistNm > 0 ? resistThickNm / cdResistNm : 99;
    return {
      cdFinal: Math.max(0, cdResistNm + ETCH_BIAS_NM),
      bias: ETCH_BIAS_NM,
      aspectRatio: ar,
      collapses: ar > COLLAPSE_AR,
      collapseAR: COLLAPSE_AR
    };
  }

  /* ---- the wafer, throughput and yield ------------------------------------ */

  var WAFER_MM = 300, EDGE_EXCL_MM = 3;
  var FIELD_X_MM = 26, FIELD_Y_MM = 33;    // the standard full reticle field

  /* Count exposure fields by actually tiling the wafer, rather than dividing
     areas — the edge of a round wafer wastes a real and awkward fraction of a
     rectangular field, and the count matters directly to throughput.
     A field is exposed if at least a third of it lands on usable silicon: a
     partial field at the edge still contains whole dies, so the scanner still
     takes the shot. That convention lands on 84, against the 85-96 usually
     quoted for a 26 x 33 mm field on 300 mm. Counting only fields whose centre
     is inside gives 76; counting any overlap at all gives 100. The area of the
     usable disc divided by the area of one field is 79, so the true answer has
     to sit near there, and it does. */
  var FIELD_KEEP_FRACTION = 1 / 3;

  function fieldsPerWafer() {
    var R = WAFER_MM / 2 - EDGE_EXCL_MM;
    var nx = Math.ceil(WAFER_MM / FIELD_X_MM) + 2;
    var ny = Math.ceil(WAFER_MM / FIELD_Y_MM) + 2;
    var count = 0, S = 8;
    for (var i = -nx; i <= nx; i++) {
      for (var j = -ny; j <= ny; j++) {
        var cx = (i + 0.5) * FIELD_X_MM;
        var cy = (j + 0.5) * FIELD_Y_MM;
        var inside = 0;
        for (var a = 0; a < S; a++) {
          for (var b = 0; b < S; b++) {
            var px = cx + ((a + 0.5) / S - 0.5) * FIELD_X_MM;
            var py = cy + ((b + 0.5) / S - 0.5) * FIELD_Y_MM;
            if (Math.sqrt(px * px + py * py) <= R) inside++;
          }
        }
        if (inside / (S * S) >= FIELD_KEEP_FRACTION) count++;
      }
    }
    return count;
  }

  /* Wafers per hour. Two things can bind: how fast the source can deliver the
     dose, and how fast the stage can move. DUV has power to spare and is stage
     bound; EUV has spent twenty years being source bound, which is why source
     power in watts became a headline number.
     ASSUMED: transmission from source to wafer, stage step time, wafer swap. */
  function throughput(doseMJcm2, sourceW, transmission, fields, stageStepS, swapS) {
    var fieldAreaCm2 = (FIELD_X_MM / 10) * (FIELD_Y_MM / 10);
    var energyPerWaferJ = doseMJcm2 * 1e-3 * fieldAreaCm2 * fields;
    var wattsAtWafer = sourceW * transmission;
    var doseLimitedS = wattsAtWafer > 0 ? energyPerWaferJ / wattsAtWafer : Infinity;
    var stageLimitedS = fields * stageStepS;
    var exposeS = Math.max(doseLimitedS, stageLimitedS);
    var totalS = exposeS + swapS;
    return {
      wph: totalS > 0 ? 3600 / totalS : 0,
      doseLimitedS: doseLimitedS,
      stageLimitedS: stageLimitedS,
      wattsAtWafer: wattsAtWafer,
      energyPerWaferJ: energyPerWaferJ,
      boundBy: doseLimitedS > stageLimitedS ? 'source power' : 'stage motion'
    };
  }

  /* Murphy's yield model, the standard one. Random defects are Poisson over the
     die area, so yield falls exponentially with area — which is why big dies
     are disproportionately expensive, and why chiplets exist.
     Stochastic printing failures enter the same way: each is an independent
     chance to kill the die, so they multiply into the same exponent. */
  function dieYield(defectPerCm2, dieMm2, featuresPerDie, log10FailProb) {
    var areaCm2 = dieMm2 / 100;
    var randomKills = defectPerCm2 * areaCm2;
    var stochKills = featuresPerDie * Math.pow(10, log10FailProb);
    var total = randomKills + stochKills;
    return {
      randomKills: randomKills,
      stochKills: stochKills,
      yield: Math.exp(-total),
      stochDominates: stochKills > randomKills
    };
  }

  /* ---- cost --------------------------------------------------------------- */

  /* Tool prices are the publicly reported ones. Everything else about how a fab
     amortises a tool is ASSUMED, and real cost models are far more detailed
     than this; the point of the number here is the ratio between technologies,
     not the absolute figure. */
  var TOOL_COST_USD = { iline: 8e6, krf: 20e6, arf: 45e6, arfi: 85e6, euv: 170e6, euvhigh: 380e6 };
  var MASK_COST_USD = { iline: 20e3, krf: 60e3, arf: 150e3, arfi: 150e3, euv: 300e3, euvhigh: 400e3 };

  function toolKey(sourceId, immersion, NA) {
    if (sourceId === 'euv') return NA > 0.4 ? 'euvhigh' : 'euv';
    if (sourceId === 'arf') return immersion ? 'arfi' : 'arf';
    return sourceId;
  }

  function costPerWaferLayer(key, wph, passes, wafersPerMaskSet) {
    var LIFE_Y = 7, UPTIME = 0.85;
    var hours = LIFE_Y * 365 * 24 * UPTIME;
    var wafersOverLife = hours * wph;
    var toolPerWafer = wafersOverLife > 0 ? TOOL_COST_USD[key] / wafersOverLife : 0;
    var maskPerWafer = MASK_COST_USD[key] * passes / wafersPerMaskSet;
    /* One pass of the whole track and scanner per patterning pass. */
    return {
      tool: toolPerWafer * passes,
      mask: maskPerWafer,
      total: toolPerWafer * passes + maskPerWafer,
      toolPrice: TOOL_COST_USD[key],
      maskPrice: MASK_COST_USD[key]
    };
  }

  /* ---- the whole thing ---------------------------------------------------- */

  /* p = {
   *   source, immersion, NA, halfPitchNm, passes, illumType, sigIn, sigOut,
   *   autoDipole, doseMJcm2, defocusNm, resistThickNm, diffusionNm, threshold,
   *   layers, defectPerCm2, dieMm2
   * }
   */
  function compute(p) {
    var src = SOURCES[p.source];
    var lambda = src.lambda;
    var n = mediumIndex(p.source, p.immersion);
    var NA = Math.min(p.NA, maxNA(p.source, p.immersion));

    /* With N patterning passes each exposure prints at N times the final pitch,
       and the passes are interleaved afterwards. That relaxation is the entire
       reason multi-patterning exists, and it is bought with N masks, N times
       the track and scanner time, and an overlay budget that gets worse. */
    var finalPitch = 2 * p.halfPitchNm;
    var litho = { halfPitch: p.halfPitchNm * p.passes, pitch: finalPitch * p.passes };

    /* k1 is derived, never dialled in. It is a report on how hard the process
       is being pushed, and comparing it to 0.25 is the whole question. */
    var k1 = litho.halfPitch * NA / lambda;
    var k1Floor = kOneFloor();
    var feasible = k1 >= k1Floor;

    var illum = {
      type: p.illumType,
      sigIn: p.sigIn,
      sigOut: p.sigOut
    };
    /* Placing the poles for the pitch actually being printed is what a source
       optimisation would do. Without it, dipole illumination at the wrong
       sigma is no better than conventional. */
    if (p.autoDipole && p.illumType === 'dipole') {
      var s = optimalDipoleSigma(lambda, litho.pitch, NA);
      /* Tight poles. A wide pole takes in source points whose 1st order misses
         the pupil, and those points contribute background without contributing
         image — they wash out exactly what the dipole was for. */
      illum.sigIn = Math.max(0.04, s - 0.08);
      illum.sigOut = Math.min(0.99, s + 0.08);
    }

    var ai = aerialImage({
      lambda: lambda, NA: NA, n: n, pitch: litho.pitch,
      duty: 0.5, illum: illum, defocusNm: p.defocusNm
    });

    var placement = orderPlacement({
      lambda: lambda, NA: NA, pitch: litho.pitch, illum: illum
    }, 2);

    var blurred = blur(ai.I, p.diffusionNm, litho.pitch);
    var stats = imageStats(blurred);
    var cdm = measureCD(blurred, litho.pitch, p.threshold);
    var nils = cdm.printed ? measureNILS(blurred, litho.pitch, p.threshold, cdm.cd) : 0;

    /* Rayleigh, for comparison with what the image actually did. The two agree
       when the illumination suits the pitch and diverge when it does not,
       which is the most useful thing on the panel. */
    var rayleighMin = rayleighCD(k1Floor, lambda, NA);
    var dof = rayleighDOF(0.5, lambda, NA, n);

    var stoch = stochastics(p.doseMJcm2, lambda, cdm.printed ? cdm.cd : p.halfPitchNm, nils);
    var etch = etchTransfer(cdm.printed ? cdm.cd : 0, p.resistThickNm);

    /* CD uniformity: shot noise is one contributor, everything else in the
       process is lumped into a second. ASSUMED: the 0.8 nm process term. */
    var cduProcess = 0.8;
    var cdu = Math.sqrt(stoch.sigmaCD * stoch.sigmaCD + cduProcess * cduProcess);
    var ov = overlayBudget(p.source === 'euv' ? 1.1 : 1.7, 1.4, p.passes);
    var epe = edgePlacement(ov.total, cdu, cdu);

    var fields = fieldsPerWafer();
    var isEUV = p.source === 'euv';
    /* CALIBRATED, not derived: transmission and the stage overheads are chosen
       so this reproduces the throughputs the tool vendors publish — about 160
       wafers an hour for an NXE:3600D at 30 mJ/cm2, and about 275 for an ArF
       immersion scanner. An EUV beam really does lose most of its energy on the
       way to the wafer (ten-odd multilayer mirrors at roughly 70% each), so a
       sub-1% figure is the right order; the exact value is a fit. */
    var tput = throughput(
      p.doseMJcm2,
      isEUV ? 250 : 90,                 // W at intermediate focus / at the tool
      isEUV ? 0.007 : 0.30,             // ASSUMED transmission to the wafer
      fields,
      isEUV ? 0.10 : 0.085,             // ASSUMED stage step + scan per field
      isEUV ? 10 : 6                    // ASSUMED wafer swap and align overhead
    );
    /* Every patterning pass is a separate trip through the scanner. */
    var effWph = tput.wph / p.passes;

    var featuresPerDie = Math.max(1, Math.round(p.dieMm2 * 1e12 / (p.halfPitchNm * p.halfPitchNm * 4)) / 1e3);
    var yieldRes = dieYield(p.defectPerCm2, p.dieMm2, featuresPerDie * 1e3, stoch.log10FailProb);
    var key = toolKey(p.source, p.immersion, NA);
    var cost = costPerWaferLayer(key, tput.wph, p.passes, 5000);

    return {
      /* inputs, resolved */
      source: src, lambda: lambda, n: n, NA: NA, maxNA: maxNA(p.source, p.immersion),
      illum: illum, litho: litho, finalPitch: finalPitch,

      /* the resolution question */
      k1: k1, k1Floor: k1Floor, feasible: feasible,
      rayleighMin: rayleighMin, dof: dof,

      /* the image */
      image: blurred, imageRaw: ai.I, stats: stats,
      orders: ai.orders, sideOrders: ai.sideOrders, srcPoints: ai.srcPoints,
      placement: placement,
      cd: cdm.cd, printed: cdm.printed && ai.sideOrders > 0, crossings: cdm.crossings,
      nils: nils,

      /* what happens to it afterwards */
      stoch: stoch, etch: etch, cdu: cdu, overlay: ov, epe: epe,

      /* the fab */
      fields: fields, tput: tput, effWph: effWph,
      yieldRes: yieldRes, cost: cost, toolKey: key
    };
  }

  /* ---- formatting --------------------------------------------------------- */

  function fmtNm(v) {
    if (!isFinite(v)) return '—';
    if (v >= 100) return Math.round(v) + ' nm';
    if (v >= 10) return v.toFixed(1) + ' nm';
    return v.toFixed(2) + ' nm';
  }

  function fmtProb(log10p) {
    if (!isFinite(log10p)) return '0';
    if (log10p > -3) return (Math.pow(10, log10p) * 100).toFixed(2) + '%';
    return '1e' + Math.round(log10p);
  }

  function fmtUSD(v) {
    if (v >= 1e6) return '$' + (v / 1e6).toFixed(0) + 'M';
    if (v >= 1000) return '$' + (v / 1000).toFixed(1) + 'k';
    if (v >= 1) return '$' + v.toFixed(2);
    return '$' + v.toFixed(3);
  }

  global.Litho = {
    SOURCES: SOURCES,
    N_WATER_193: N_WATER_193,
    NA_MAX_WATER: NA_MAX_WATER,
    COLLAPSE_AR: COLLAPSE_AR,
    TOOL_COST_USD: TOOL_COST_USD,
    NSAMP: NSAMP,
    mediumIndex: mediumIndex,
    maxNA: maxNA,
    rayleighCD: rayleighCD,
    rayleighDOF: rayleighDOF,
    kOneFloor: kOneFloor,
    diffractionOrders: diffractionOrders,
    sourcePoints: sourcePoints,
    optimalDipoleSigma: optimalDipoleSigma,
    orderPlacement: orderPlacement,
    aerialImage: aerialImage,
    blur: blur,
    measureCD: measureCD,
    measureNILS: measureNILS,
    photonEnergyEV: photonEnergyEV,
    stochastics: stochastics,
    overlayBudget: overlayBudget,
    edgePlacement: edgePlacement,
    etchTransfer: etchTransfer,
    fieldsPerWafer: fieldsPerWafer,
    throughput: throughput,
    dieYield: dieYield,
    compute: compute,
    fmtNm: fmtNm,
    fmtProb: fmtProb,
    fmtUSD: fmtUSD
  };
})(typeof window !== 'undefined' ? window : globalThis);
