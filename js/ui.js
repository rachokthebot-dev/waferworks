/* ui.js: DOM panels, controls, narration.
 *
 * The canvas shows the mechanism; this file shows the numbers. Every widget
 * here reads Sim.state or calls Litho directly — nothing is stored twice, so
 * the panel can never disagree with the map.
 *
 * The one widget worth the trouble is the aerial-image plot. It is the actual
 * intensity array the model computed, drawn against the actual resist
 * threshold, so the reader can watch contrast die as the pitch tightens rather
 * than being told that it does.
 */
(function (global) {
  'use strict';

  var Sim = global.Sim, World = global.World, Litho = global.Litho, Iso = global.Iso;

  var $ = function (id) { return document.getElementById(id); };

  var el = {};
  var activeDistrict = null;
  var pinnedDistrict = null;
  var lastPaint = 0;
  var flyTo = null;
  var sheetOpen = false;

  var STATION_LABEL = {
    deposit: 'film', coat: 'coat', softbake: 'bake', align: 'align',
    illuminate: 'pupil', expose: 'expose', peb: 'PEB', develop: 'develop',
    inspect: 'inspect', etch: 'etch', strip: 'ash', metrology: 'metrology',
    rework: 'rework', done: 'done', scrapped: 'scrapped'
  };

  /* ------------------------------------------------------------------ init */

  function init() {
    [
      'stage-chip', 'stage-tag', 'stage-name', 'stage-short', 'stage-body',
      'dwell', 'dwell-bar', 'dwell-hint',
      'ai-canvas', 'ai-caption', 'orders', 'wf-list', 'wf-hint',
      'sum-k1', 'sum-cd', 'sum-nils', 'sum-dof', 'sum-note', 'district-chips',
      'hud-phase', 'hud-layer', 'hud-time', 'hud-state', 'hud-note',
      'inspector', 'btn-run', 'btn-play', 'play-glyph', 'btn-step', 'btn-reset',
      'speed', 'na', 'hp', 'dose', 'focus', 'thick', 'layers',
      'v-speed', 'v-na', 'v-hp', 'v-dose', 'v-focus', 'v-thick', 'v-layers',
      'source', 'illum', 'passes', 'immersion', 'follow', 'labels',
      'btn-about', 'about', 'about-close', 'btn-panel', 'tooltip',
      'sheet-handle', 'btn-tune', 'dock', 'dock-tune'
    ].forEach(function (id) { el[id] = $(id); });

    buildChips();
    wire();
    syncSourceLimits();
    applyResponsiveLabels();
    measureDock();
    /* The gear button folds the controls away on a phone, which changes the
       dock's height, so re-measure after that too. */
    el['btn-tune'].addEventListener('click', function () { setTimeout(measureDock, 0); });

    Sim.on(function (name, payload) {
      if (name === 'station') onStation(payload);
      if (name === 'reset') { pinnedDistrict = null; paint(true); }
    });
  }

  function buildChips() {
    World.districts.forEach(function (d) {
      var b = document.createElement('button');
      b.textContent = d.name;
      b.dataset.id = d.id;
      b.addEventListener('click', function () {
        showDistrict(d, true);
        flyTo = { x: d.x, y: d.y };
      });
      el['district-chips'].appendChild(b);
    });
  }

  function wire() {
    el['btn-run'].addEventListener('click', function () { Sim.run(); paint(true); });
    el['btn-play'].addEventListener('click', function () { Sim.toggle(); paint(true); });
    el['btn-step'].addEventListener('click', function () { Sim.step(); });
    el['btn-reset'].addEventListener('click', function () { Sim.replayTour(); Sim.run(); paint(true); });

    bindRange('speed', 'v-speed', function (v) { Sim.state.speed = v; return v.toFixed(2) + '×'; });
    bindRange('na', 'v-na', function (v) { Sim.state.NA = v; return v.toFixed(2); });
    bindRange('hp', 'v-hp', function (v) { Sim.state.halfPitchNm = v; return v + ' nm'; });
    bindRange('dose', 'v-dose', function (v) { Sim.state.doseMJcm2 = v; return v + ' mJ/cm²'; });
    bindRange('focus', 'v-focus', function (v) { Sim.state.defocusNm = v; return v + ' nm'; });
    bindRange('thick', 'v-thick', function (v) { Sim.state.resistThickNm = v; return v + ' nm'; });
    bindRange('layers', 'v-layers', function (v) { Sim.state.maxLayers = v | 0; return (v | 0) + ''; });

    el.source.addEventListener('change', function () {
      Sim.state.source = el.source.value;
      syncSourceLimits();
      paint(true);
    });
    el.illum.addEventListener('change', function () {
      Sim.state.illumType = el.illum.value;
      paint(true);
    });
    el.passes.addEventListener('change', function () {
      Sim.state.passes = parseInt(el.passes.value, 10);
      paint(true);
    });
    el.immersion.addEventListener('change', function () {
      Sim.state.immersion = el.immersion.checked;
      syncSourceLimits();
      paint(true);
    });
    el.labels.addEventListener('change', function () { global.Renderer.setLabels(el.labels.checked); });

    el['btn-about'].addEventListener('click', function () { el.about.hidden = false; });
    el['about-close'].addEventListener('click', function () { el.about.hidden = true; });
    el.about.addEventListener('click', function (e) { if (e.target === el.about) el.about.hidden = true; });

    el['btn-panel'].addEventListener('click', function () {
      var hidden = el.inspector.classList.toggle('hidden');
      el['btn-panel'].setAttribute('aria-expanded', String(!hidden));
      applyResponsiveLabels();
    });
    window.addEventListener('resize', function () {
      applyResponsiveLabels();
      measureDock();
    });
    el['sheet-handle'].addEventListener('click', function () { setSheet(!sheetOpen); });
    el['btn-tune'].addEventListener('click', function () {
      var open = el.dock.classList.toggle('tune-open');
      el['btn-tune'].setAttribute('aria-expanded', String(open));
      el['btn-tune'].title = open ? 'Hide settings' : 'Show settings';
    });
  }

  /* Immersion only means anything at 193 nm — there is no fluid that is
     transparent at 13.5 nm, which is part of why EUV had to go to vacuum. The
     NA slider's ceiling moves with the choice, because NA = n sin(theta) and
     the fluid is the only thing that lets it exceed 1. */
  function syncSourceLimits() {
    var s = Sim.state;
    var canImmerse = s.source === 'arf';
    el.immersion.disabled = !canImmerse;
    if (!canImmerse) { el.immersion.checked = false; s.immersion = false; }
    var max = Litho.maxNA(s.source, s.immersion);
    el.na.max = String(max);
    if (s.NA > max) { s.NA = max; el.na.value = String(max); }
    /* EUV comes in exactly two apertures, so snapping the slider to them keeps
       the reader on real tools rather than on a hypothetical one. */
    el.na.step = s.source === 'euv' ? '0.22' : '0.01';
    if (s.source === 'euv') {
      var snapped = s.NA > 0.44 ? 0.55 : 0.33;
      s.NA = snapped; el.na.value = String(snapped);
    }
    el['v-na'].textContent = s.NA.toFixed(2);
  }

  /* The dock's height is not a constant: this fab has ten controls, so the row
     wraps to two or three lines depending on how wide the window is, and the
     panel above it has to be told how much room to leave. Measuring beats
     guessing — a hard-coded value left the last paragraph of the panel
     unreadable underneath the sliders. */
  function measureDock() {
    var dock = el.dock;
    if (!dock) return;
    var h = Math.ceil(dock.getBoundingClientRect().height);
    document.documentElement.style.setProperty('--dock-h', h + 'px');
  }

  function isMobile() { return window.matchMedia('(max-width: 900px)').matches; }

  function applyResponsiveLabels() {
    var hidden = el.inspector.classList.contains('hidden');
    var narrow = isMobile();
    el['btn-panel'].textContent = narrow ? (hidden ? 'Panel' : 'Hide')
                                         : (hidden ? 'Show panel' : 'Hide panel');
    el['btn-about'].textContent = narrow ? 'About' : 'About & accuracy';
    el['dwell-hint'].innerHTML = narrow
      ? 'reading stop: tap <b>❚❚</b> below to hold it here'
      : 'reading stop: press <kbd>Space</kbd> to hold it here';
  }

  function setSheet(open) {
    sheetOpen = open;
    el.inspector.classList.toggle('open', open);
    el['sheet-handle'].setAttribute('aria-expanded', String(open));
    if (open) el.inspector.scrollTop = 0;
  }

  function bindRange(id, out, fn) {
    var input = el[id];
    var apply = function () { el[out].textContent = fn(parseFloat(input.value)); };
    input.addEventListener('input', apply);
    apply();
  }

  /* -------------------------------------------------------------- narration */

  function onStation(station) {
    var id = (station === 'done' || station === 'scrapped')
      ? null : (World.stationToDistrict[station] || station);
    activeDistrict = id;
    if (!pinnedDistrict && id) {
      var d = World.districtById[id];
      if (d) writeCard(d, station);
    }
    if (station === 'done') writeDone();
    if (station === 'scrapped') writeScrapped();
    paint(true);
  }

  function writeCard(d, station) {
    el['stage-chip'].textContent = STATION_LABEL[station] || d.id;
    el['stage-chip'].style.color = d.color;
    el['stage-chip'].style.background = Iso.rgba(d.color, 0.14);
    el['stage-chip'].style.borderColor = Iso.rgba(d.color, 0.3);
    el['stage-tag'].textContent = d.tag;
    el['stage-name'].textContent = d.name;
    el['stage-short'].textContent = d.short;
    el['stage-body'].textContent = d.body;
  }

  function writeDone() {
    var s = Sim.state, plan = s.plan;
    el['stage-chip'].textContent = 'done';
    el['stage-tag'].textContent = s.layersDone + ' layers patterned';
    el['stage-name'].textContent = 'Wafer complete';
    el['stage-short'].textContent = s.layersDone + ' mask layers took ' +
      fmtDuration(s.elapsedS) + ' of process time' +
      (s.totalReworks ? ', including ' + s.totalReworks + ' rework' + (s.totalReworks === 1 ? '' : 's') : '') + '.';
    el['stage-body'].textContent = 'A real logic wafer goes round this loop sixty to eighty times, ' +
      'not ' + s.layersDone + ', and only a handful of those laps use the scanner you have selected — ' +
      'the coarse layers go on cheaper tools, because nobody pays EUV prices to print something a KrF ' +
      'stepper can resolve. That mix is most of what a process node actually is. ' +
      'Change a control and press Run again.';
  }

  function writeScrapped() {
    var s = Sim.state;
    el['stage-chip'].textContent = 'scrapped';
    el['stage-tag'].textContent = 'after ' + Sim.MAX_REWORKS + ' reworks';
    el['stage-name'].textContent = 'Wafer scrapped';
    el['stage-short'].textContent = s.failReason + '.';
    el['stage-body'].textContent = 'Rework buys a second and third attempt at the same layer, but it ' +
      'cannot fix a process that is outside its window — stripping and re-coating changes nothing about ' +
      'the optics. The wafer carried ' + s.layersDone + ' finished layers when it was scrapped, and all ' +
      'of that work is lost with it. Ease whatever pushed it out of spec and run it again.';
  }

  function showDistrict(d, pin) {
    pinnedDistrict = pin ? d.id : null;
    writeCard(d, Sim.state.station);
    if (pin) {
      el['stage-chip'].textContent = 'pinned';
      el['stage-tag'].textContent = d.tag + ' · tap empty ground to resume';
      if (isMobile()) setSheet(true);
    }
    updateChips();
  }

  function updateChips() {
    var kids = el['district-chips'].children;
    for (var i = 0; i < kids.length; i++) {
      kids[i].classList.toggle('on', kids[i].dataset.id === (pinnedDistrict || activeDistrict));
    }
  }

  /* ------------------------------------------------------------------ paint */

  function paint(force) {
    var now = performance.now();
    if (!force && now - lastPaint < 90) return;
    lastPaint = now;

    var s = Sim.state;
    var plan = s.plan || Sim.planNow();

    el['play-glyph'].textContent = s.paused || s.finished ? '▶' : '❚❚';

    el['hud-phase'].textContent = s.station ? (STATION_LABEL[s.station] || s.station) : 'idle';
    el['hud-layer'].textContent = s.layer + ' / ' + s.maxLayers;
    el['hud-time'].textContent = fmtDuration(s.elapsedS);
    el['hud-state'].textContent = plan.source.label +
      (plan.n > 1 ? ' + water' : '') + ' · NA ' + plan.NA.toFixed(2) +
      (s.passes > 1 ? ' · ×' + s.passes : '');
    el['hud-note'].textContent = hudNote(s, plan);

    var showing = s.reading && s.dwellTotal > 0 && s.dwellLeft > 0;
    el.dwell.hidden = !showing;
    if (showing) {
      el['dwell-bar'].style.width = (s.dwellLeft / s.dwellTotal * 100).toFixed(1) + '%';
    }

    paintAerial(s, plan);
    paintBudget(s, plan);
    paintSummary(s, plan);
    updateChips();
  }

  function hudNote(s, plan) {
    if (s.scrapped) return '✕ ' + s.failReason;
    if (s.finished) return '';
    if (s.reading) return '⏸ holding here so you can read the panel';
    if (!s.running) return 'Press Run to send a wafer round the loop.';
    if (!plan.feasible) return '✕ k₁ ' + plan.k1.toFixed(3) + ' is below the 0.25 floor — this cannot print in one exposure';
    if (s.inspectPass === false) return '↩ inspection failed: ' + s.failReason;
    if (s.fastForward) return '⏩ later layers run at speed (drag Speed down to slow it)';
    if (s.tourDone) return '⏩ every district explained, running the rest at speed';
    return '';
  }

  /* ---- the aerial image ---------------------------------------------------
     The actual intensity array, over two pitches, against the actual
     threshold. Resist survives where the curve is BELOW the line, so the
     shaded band under the threshold is the printed line and its width is the
     CD reported beside it. */

  function paintAerial(s, plan) {
    var c = el['ai-canvas'];
    if (!c) return;
    var dpr = Math.min(2, window.devicePixelRatio || 1);
    var w = c.clientWidth || 300, h = c.clientHeight || 96;
    if (c.width !== Math.round(w * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); }
    var g = c.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, w, h);

    var I = plan.image;
    if (!I || !I.length) return;
    var n = I.length, REP = 2;

    /* Scale to the clear-field maximum of 1.0 where possible, so two different
       settings can be compared by eye rather than each being auto-scaled to
       look equally good. */
    var top = Math.max(1.05, plan.stats.max * 1.1);
    var yOf = function (v) { return h - 6 - (v / top) * (h - 16); };
    var xOf = function (i) { return (i / (n * REP)) * w; };

    /* the region that stays as resist */
    g.fillStyle = 'rgba(63,111,181,0.16)';
    g.beginPath();
    g.moveTo(0, yOf(0));
    for (var r = 0; r < REP; r++) {
      for (var i = 0; i < n; i++) {
        var v = Math.min(I[i], s.threshold);
        g.lineTo(xOf(r * n + i), yOf(v));
      }
    }
    g.lineTo(w, yOf(0));
    g.closePath();
    g.fill();

    /* the threshold */
    g.strokeStyle = 'rgba(176,84,112,0.85)';
    g.lineWidth = 1.2;
    g.setLineDash([4, 4]);
    g.beginPath(); g.moveTo(0, yOf(s.threshold)); g.lineTo(w, yOf(s.threshold)); g.stroke();
    g.setLineDash([]);

    /* the intensity curve */
    g.strokeStyle = plan.source.id === 'euv' ? '#3f6fb5' : '#6f63a8';
    g.lineWidth = 1.8;
    g.beginPath();
    for (r = 0; r < REP; r++) {
      for (i = 0; i < n; i++) {
        var x = xOf(r * n + i), y = yOf(I[i]);
        if (r === 0 && i === 0) g.moveTo(x, y); else g.lineTo(x, y);
      }
    }
    g.stroke();

    /* `sideOrders` counts what ONE source point gets through; `placement`
       counts what the source gets through between all of its points. With a
       dipole those differ — each pole passes the 0 order and one side order,
       which is two-beam imaging — and quoting only one of them made this
       caption look like it disagreed with the chips underneath it. */
    var caught = 0;
    for (var k = 0; k < plan.placement.length; k++) {
      if (plan.placement[k].captured && plan.placement[k].m !== 0) caught++;
    }
    var cap;
    if (plan.printed) {
      cap = 'contrast ' + plan.stats.contrast.toFixed(2) + ' · ' +
        (plan.sideOrders === 1 && caught === 2
          ? 'two-beam: each pole passes the 0 order and one side order'
          : caught + ' side order' + (caught === 1 ? '' : 's') + ' through the pupil');
    } else {
      cap = caught === 0
        ? 'flat: every side order missed the pupil — nothing to develop'
        : 'no usable line: contrast ' + plan.stats.contrast.toFixed(2);
    }
    el['ai-caption'].textContent = cap;
    el['ai-caption'].className = plan.printed ? 'cap' : 'cap bad';

    /* the pupil diagram: where each order lands relative to the rim */
    paintOrders(plan);
  }

  /* The fraction is measured from the source point that lit the order, not
     from the pupil centre — see Litho.orderPlacement. Quoting the on-axis
     number here would make this row contradict the image beside it every time
     the illumination is off-axis. */
  function paintOrders(plan) {
    var host = el.orders;
    if (!host || !plan.placement) return;
    host.innerHTML = plan.placement.map(function (o) {
      return '<span class="ord ' + (o.captured ? 'in' : 'out') + '" title="order ' + o.m +
        ' lands at ' + o.frac.toFixed(2) + ' of the pupil radius from the source point that lit it' +
        (o.captured ? '' : ' — outside the lens') + '">' +
        (o.m === 0 ? '0' : (o.m > 0 ? '+' : '−') + Math.abs(o.m)) +
        '<b>' + o.frac.toFixed(2) + '</b></span>';
    }).join('');
  }

  /* ---- where the wafer's time goes ---------------------------------------- */

  var BUDGET_ORDER = [
    ['deposit', 'Deposit film'], ['coat', 'Spin coat'], ['softbake', 'Soft bake'],
    ['align', 'Align'], ['illuminate', 'Illuminator'], ['expose', 'Expose'],
    ['peb', 'Post-exposure bake'], ['develop', 'Develop'], ['inspect', 'Inspect'],
    ['rework', 'Rework'], ['etch', 'Etch'], ['strip', 'Ash & strip'],
    ['metrology', 'Metrology']
  ];

  function paintBudget(s, plan) {
    var booked = s.booked || {};
    var max = 1;
    BUDGET_ORDER.forEach(function (b) { if (booked[b[0]] > max) max = booked[b[0]]; });
    /* The exposure is the one the model derives, so show it even before it has
       been booked — it is the number the controls move. */
    var projExpose = plan.effWph > 0 ? 3600 / plan.effWph : 0;
    if (projExpose > max) max = projExpose;

    var paidCount = 0;
    el['wf-list'].innerHTML = BUDGET_ORDER.map(function (b) {
      var id = b[0];
      var paid = booked[id] != null;
      if (paid) paidCount++;
      var live = s.station === id;
      var v = paid ? booked[id] : (id === 'expose' ? projExpose : 0);
      if (!paid && id !== 'expose') return '';
      return '<div class="bar' + (paid ? ' paid' : '') + (live ? ' live' : '') + '">' +
        '<span class="lbl">' + escapeHtml(b[1]) + '</span>' +
        '<span class="track"><span class="fill" style="width:' +
        (v / max * 100).toFixed(1) + '%"></span></span>' +
        '<span class="val">' + fmtDuration(v) + '</span></div>';
    }).join('');
    el['wf-hint'].textContent = paidCount
      ? paidCount + ' station' + (paidCount === 1 ? '' : 's') + ' this lap · ' + fmtDuration(s.elapsedS) + ' total'
      : 'scanner time is derived; the rest are assumed track times';
  }

  /* ---- the numbers, and the one sentence worth taking away ----------------- */

  function paintSummary(s, plan) {
    el['sum-k1'].textContent = plan.k1.toFixed(3);
    el['sum-k1'].className = plan.feasible ? 'v' : 'v bad';
    el['sum-cd'].textContent = plan.printed ? Litho.fmtNm(plan.cd) : '—';
    el['sum-nils'].textContent = plan.nils > 0 ? plan.nils.toFixed(2) : '—';
    el['sum-nils'].className = plan.nils >= 2 ? 'v' : 'v warn';
    el['sum-dof'].textContent = Litho.fmtNm(plan.dof);
    el['sum-note'].innerHTML = interpretation(s, plan);
  }

  /* Recomputed from the current settings every paint. This is usually the most
     valuable text on the page: it names the thing that is actually binding,
     rather than restating a number the reader can already see. */
  function interpretation(s, plan) {
    var st = plan.stoch, bits = [];

    if (!plan.feasible) {
      var need = Litho.rayleighCD(0.25, plan.lambda, plan.maxNA);
      bits.push('<b>Below the wall.</b> k₁ is ' + plan.k1.toFixed(3) +
        ', and 0.25 is the floor for a single exposure — two beams is the minimum that can interfere ' +
        'into a periodic image, and below this the second beam is outside the lens. ' +
        'At ' + plan.lambda + ' nm and NA ' + plan.maxNA.toFixed(2) + ' the smallest half-pitch one exposure can reach is ' +
        Litho.fmtNm(need) + '. Split it across more patterning passes, open the aperture, or shorten the wavelength.');
    } else if (!plan.printed) {
      bits.push('<b>Resolvable, but not with this illumination.</b> k₁ is ' + plan.k1.toFixed(3) +
        ', which is above the floor, but the source shape is wrong for this pitch: the side orders are ' +
        'still landing outside the pupil. Switch the illuminator to dipole and watch them come back inside.');
    } else if (plan.nils < 2) {
      bits.push('<b>Printing, but fragile.</b> NILS is ' + plan.nils.toFixed(2) +
        ' against the 2.0 the industry treats as a floor. The image has a shallow slope at the threshold, ' +
        'so every small wobble in dose becomes a large wobble in the edge — which is exactly what the ' +
        'stochastics number below is telling you.');
    } else {
      bits.push('<b>Inside the window.</b> k₁ ' + plan.k1.toFixed(3) + ' with NILS ' + plan.nils.toFixed(2) +
        ' and ' + Litho.fmtNm(plan.dof) + ' of focus budget.');
    }

    if (plan.printed) {
      var pf = st.log10FailProb;
      var perDie = plan.yieldRes.stochKills;
      bits.push('<b>Photons.</b> A ' + Litho.fmtNm(plan.cd) + ' feature at ' + s.doseMJcm2 +
        ' mJ/cm² catches about ' + Math.round(st.photons).toLocaleString() + ' ' +
        (plan.source.id === 'euv' ? '92 eV EUV' : Math.round(st.photonEV) + ' eV') +
        ' photons, so counting noise alone is ' + (st.relNoise * 100).toFixed(2) +
        '% and puts ' + Litho.fmtNm(st.sigmaCD) + ' of variation on the linewidth. ' +
        'That is ' + st.nSigma.toFixed(1) + 'σ from a broken line, or about ' + Litho.fmtProb(pf) +
        ' per feature — ' + (perDie > 0.01
          ? '<b>' + perDie.toFixed(2) + ' expected failures per die, which is a yield problem.</b>'
          : 'negligible at this size.'));
    }

    /* Worth explaining, because the reader will otherwise think the defocus
       slider is broken. Symmetric two-beam imaging really is insensitive to
       focus, and that is half of why dipole illumination is used on critical
       layers — it buys resolution and focus budget at the same time. */
    if (plan.printed && s.defocusNm >= 40 && s.illumType === 'dipole' && plan.stats.contrast > 0.5) {
      bits.push('<b>Why defocus barely bit.</b> The two poles put the 0 and side orders at equal ' +
        'and opposite angles, so defocus adds the <i>same</i> optical path to both and a common ' +
        'phase cancels out of the intensity. Symmetric two-beam imaging is nearly focus-free — ' +
        'switch the illuminator to annular and drag defocus again to see what a lopsided ' +
        'set of orders does instead.');
    }

    if (plan.etch.collapses) {
      bits.push('<b>Collapse.</b> ' + s.resistThickNm + ' nm of resist on a ' + Litho.fmtNm(plan.cd) +
        ' line is an aspect ratio of ' + plan.etch.aspectRatio.toFixed(1) +
        ', past the ~' + plan.etch.collapseAR + ' where rinse water pulls the lines together. Thin the resist — ' +
        'and then look at what that does to the photon count.');
    }

    bits.push('<b>The fab.</b> ' + plan.fields + ' fields a wafer, ' + plan.effWph.toFixed(0) +
      ' wafers an hour' + (s.passes > 1 ? ' across ' + s.passes + ' passes' : '') +
      ', ' + plan.tput.boundBy + '-bound, at about ' + Litho.fmtUSD(plan.cost.total) +
      ' a wafer for this layer. Overlay ' + Litho.fmtNm(plan.overlay.total) +
      ' gives ' + Litho.fmtNm(plan.epe) + ' of edge placement error.');

    return bits.join(' ');
  }

  function fmtDuration(sec) {
    if (!isFinite(sec)) return '—';
    if (sec >= 3600) return (sec / 3600).toFixed(1) + ' h';
    if (sec >= 60) return (sec / 60).toFixed(1) + ' min';
    return Math.round(sec) + ' s';
  }

  function escapeHtml(str) {
    return String(str).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  /* ---------------------------------------------------------------- exports */

  global.UI = {
    init: init,
    paint: paint,
    run: function () { Sim.run(); paint(true); },
    resetAll: function () { Sim.replayTour(); Sim.run(); paint(true); },
    showDistrict: showDistrict,
    unpin: function () { pinnedDistrict = null; updateChips(); },
    activeDistrict: function () { return pinnedDistrict || activeDistrict; },
    takeFlyTo: function () { var f = flyTo; flyTo = null; return f; },
    el: el
  };
})(window);
