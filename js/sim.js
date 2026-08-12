/* sim.js: the state machine that walks one wafer through the fab.
 *
 * Three ideas do the work, and they are the template's:
 *   1. The carrier moves along a route by distance, and a station fires when it
 *      passes one. Stations own the model steps; travel owns nothing.
 *   2. The FIRST time a station fires, the carrier stops for as long as its
 *      write-up takes to read. Every later visit gets a short beat instead.
 *   3. What the reader has already read (`tour`) lives outside the run state,
 *      so a reset replays the run but not the reading.
 *
 * What is specific to this fab is the shape of the journey: the ring is a mask
 * layer, and the branch at inspection is decided by the model rather than by a
 * coin. If the reader pushes defocus out far enough, the image genuinely stops
 * printing, the inspection genuinely fails, and the wafer genuinely goes round
 * the rework spur. Nothing is scripted.
 */
(function (global) {
  'use strict';

  var Litho = global.Litho;
  var World = global.World;
  var Iso = global.Iso;

  var BASE_SPEED = 7;        // grid units / second at 1x

  var MAX_REWORKS = 2;       // per layer, before the fab gives up on the wafer

  var tour = { seen: Object.create(null), done: false };

  var state = {
    running: false,
    paused: true,
    finished: false,

    station: null,
    stationT: 0,
    stepMode: false,
    speed: 1,

    /* ---- model inputs, wired to the controls in ui.js ---- */
    source: 'euv',
    immersion: false,
    NA: 0.33,
    halfPitchNm: 16,
    passes: 1,
    illumType: 'dipole',
    sigIn: 0.6,
    sigOut: 0.9,
    autoDipole: true,
    doseMJcm2: 30,
    defocusNm: 0,
    resistThickNm: 40,
    diffusionNm: 3.5,
    threshold: 0.30,
    defectPerCm2: 0.08,
    dieMm2: 100,
    maxLayers: 4,

    /* ---- what the wafer is carrying ---- */
    layer: 1,                  // which mask layer this lap is
    layersDone: 0,
    resist: 'none',            // none | wet | solid | exposed | developed
    patterned: false,          // does the film under the resist carry a pattern
    reworks: 0,                // on the current layer
    totalReworks: 0,
    scrapped: false,
    inspectPass: null,         // null until inspection has run this lap
    failReason: '',

    /* ---- model output ---- */
    plan: null,
    elapsedS: 0,               // process time booked on this wafer
    booked: null,              // station id -> seconds charged this lap

    /* ---- pacing ---- */
    reading: false,
    dwellLeft: 0,
    dwellTotal: 0,
    fastForward: false,
    tourDone: false
  };

  var carrier = {
    routeName: 'coat',
    dist: 0,
    dwell: 0,
    stationIdx: 0
  };

  var listeners = [];
  function emit(name, payload) {
    for (var i = 0; i < listeners.length; i++) listeners[i](name, payload);
  }

  /* ---- the model ---------------------------------------------------------- */

  /* Recomputed on demand rather than cached, so dragging a slider mid-lap
     changes everything that has not already been committed to the wafer. */
  function planNow() {
    return Litho.compute({
      source: state.source,
      immersion: state.immersion,
      NA: state.NA,
      halfPitchNm: state.halfPitchNm,
      passes: state.passes,
      illumType: state.illumType,
      sigIn: state.sigIn,
      sigOut: state.sigOut,
      autoDipole: state.autoDipole,
      doseMJcm2: state.doseMJcm2,
      defocusNm: state.defocusNm,
      resistThickNm: state.resistThickNm,
      diffusionNm: state.diffusionNm,
      threshold: state.threshold,
      layers: state.maxLayers,
      defectPerCm2: state.defectPerCm2,
      dieMm2: state.dieMm2
    });
  }

  /* Seconds of wafer time booked at each station. The exposure is the only one
     the model derives — it comes straight out of the throughput calculation, so
     it moves when dose, source power or patterning passes move. The rest are
     ASSUMED track and etch times, declared as such in the ledger. */
  var TRACK_SECONDS = {
    deposit: 45, coat: 22, softbake: 60, align: 8,
    illuminate: 2, peb: 60, develop: 45, inspect: 30,
    etch: 90, strip: 40, metrology: 35, rework: 55
  };

  function book(id, seconds) {
    state.booked[id] = (state.booked[id] || 0) + seconds;
    state.elapsedS += seconds;
    return seconds;
  }

  /* ---- lifecycle ---------------------------------------------------------- */

  function beginLap(nextLayer) {
    state.booked = state.booked || Object.create(null);
    if (nextLayer) {
      state.layer++;
      state.reworks = 0;
    }
    state.resist = 'none';
    state.patterned = false;
    state.inspectPass = null;
    state.failReason = '';
    state.station = null;
    state.plan = planNow();
    state.fastForward = state.layersDone > 0;
    carrier.routeName = 'coat';
    carrier.dist = 0;
    carrier.stationIdx = 0;
    carrier.dwell = 0;
  }

  function reset() {
    state.finished = false;
    state.scrapped = false;
    state.layer = 1;
    state.layersDone = 0;
    state.reworks = 0;
    state.totalReworks = 0;
    state.elapsedS = 0;
    state.booked = Object.create(null);
    state.tourDone = tour.done;
    state.reading = false;
    state.dwellLeft = 0;
    state.dwellTotal = 0;
    beginLap(false);
  }

  function run() {
    reset();
    state.running = true;
    state.paused = false;
    emit('reset');
  }

  /* ---- the inspection decision -------------------------------------------- */

  /* Computed, not rolled. Each of these is a real reason a fab sends a wafer
     back to the coater, and each is read straight off the model. */
  function judge(plan) {
    if (!plan.feasible) {
      return { pass: false, reason: 'k₁ below 0.25 — the pattern cannot resolve at all' };
    }
    if (!plan.printed) {
      return { pass: false, reason: 'no image: the side orders missed the pupil' };
    }
    if (plan.nils < 1.5) {
      return { pass: false, reason: 'NILS ' + plan.nils.toFixed(2) + ' — image slope too shallow to hold a linewidth' };
    }
    var target = state.halfPitchNm * state.passes;
    var err = Math.abs(plan.cd - target) / target;
    if (err > 0.15) {
      return { pass: false, reason: 'CD ' + plan.cd.toFixed(1) + ' nm against ' + target.toFixed(1) + ' nm target — ' + (err * 100).toFixed(0) + '% out' };
    }
    if (plan.etch.collapses) {
      return { pass: false, reason: 'aspect ratio ' + plan.etch.aspectRatio.toFixed(1) + ' — the lines collapse in the rinse' };
    }
    return { pass: true, reason: 'within spec' };
  }

  /* ---- per-station work ---------------------------------------------------- */

  var OPS = {
    deposit: function () {
      book('deposit', TRACK_SECONDS.deposit);
      state.patterned = false;
    },
    coat: function () {
      book('coat', TRACK_SECONDS.coat);
      state.resist = 'wet';
    },
    softbake: function () {
      book('softbake', TRACK_SECONDS.softbake);
      state.resist = 'solid';
    },
    align: function () {
      book('align', TRACK_SECONDS.align);
      state.plan = planNow();
    },
    illuminate: function () {
      book('illuminate', TRACK_SECONDS.illuminate);
      state.plan = planNow();
    },
    expose: function () {
      state.plan = planNow();
      /* The only station whose time the model derives: one wafer's worth of
         scanner time, from the throughput calculation, times the number of
         patterning passes this layer needs. */
      var perWafer = state.plan.effWph > 0 ? 3600 / state.plan.effWph : 60;
      book('expose', perWafer);
      state.resist = 'exposed';
    },
    peb: function () {
      book('peb', TRACK_SECONDS.peb);
      state.plan = planNow();
    },
    develop: function () {
      book('develop', TRACK_SECONDS.develop);
      state.plan = planNow();
      state.resist = 'developed';
    },
    inspect: function () {
      book('inspect', TRACK_SECONDS.inspect);
      state.plan = planNow();
      var v = judge(state.plan);
      state.inspectPass = v.pass;
      state.failReason = v.reason;
      emit('inspect', v);
    },
    etch: function () {
      book('etch', TRACK_SECONDS.etch);
      /* The pattern stops being resist and becomes the film. From here there
         is no undo. */
      state.patterned = true;
    },
    strip: function () {
      book('strip', TRACK_SECONDS.strip);
      state.resist = 'none';
    },
    metrology: function () {
      book('metrology', TRACK_SECONDS.metrology);
      state.layersDone++;
      /* One full lap has visited every district on the ring. */
      tour.done = true;
      state.tourDone = true;
      emit('layer', state.layersDone);
    },
    rework: function () {
      book('rework', TRACK_SECONDS.rework);
      state.resist = 'none';
      state.reworks++;
      state.totalReworks++;
      emit('rework', state.reworks);
    }
  };

  /* ---- update -------------------------------------------------------------- */

  function routeOf(name) { return World.routes[name]; }

  function travelBoost() {
    return (state.fastForward ? 2.4 : 1) * (state.tourDone ? 3.0 : 1);
  }
  function dwellBoost() {
    return (state.fastForward ? 2.2 : 1) * (state.tourDone ? 1.4 : 1);
  }

  function fire(st) {
    state.station = st.id;
    state.stationT = 0;
    var op = OPS[st.id];
    if (op) op();
    emit('station', st.id);
  }

  function finish(why) {
    state.finished = true;
    state.paused = true;
    state.station = why;
    emit('station', why);
  }

  /* Every branch in the fab lives here. Scattering route changes through the
     ops is how a state machine becomes unfollowable. */
  function advanceRoute() {
    var r = carrier.routeName;

    if (r === 'coat') {
      carrier.routeName = 'scan';
      carrier.dist = 0; carrier.stationIdx = 0; carrier.dwell = 0.3;

    } else if (r === 'scan') {
      carrier.routeName = 'dev';
      carrier.dist = 0; carrier.stationIdx = 0; carrier.dwell = 0.3;

    } else if (r === 'dev') {
      /* THE branch. The inspection has already fired at the end of this route,
         so its verdict is on the state by the time the wafer gets here. */
      if (state.inspectPass === false) {
        if (state.reworks >= MAX_REWORKS) {
          state.scrapped = true;
          finish('scrapped');
          return;
        }
        carrier.routeName = 'rework';
        carrier.dist = 0; carrier.stationIdx = 0; carrier.dwell = 0.5;
      } else {
        carrier.routeName = 'etch';
        carrier.dist = 0; carrier.stationIdx = 0; carrier.dwell = 0.3;
      }

    } else if (r === 'rework') {
      /* Back onto the ring at the coater, not at the start of the lap: a
         reworked wafer does not get a second film deposited on it. */
      var re = World.coatReentry;
      carrier.routeName = re.routeName;
      carrier.dist = re.dist;
      carrier.stationIdx = re.stationIdx;
      carrier.dwell = 0.4;

    } else if (r === 'etch') {
      if (state.layersDone >= state.maxLayers) {
        finish('done');
        return;
      }
      beginLap(true);
    }
  }

  function update(dt) {
    state.stationT += dt;
    if (!state.running || state.paused || state.finished) return;

    var sdt = dt * state.speed * travelBoost();

    if (carrier.dwell > 0) {
      /* A stop is measured in reading seconds, so only the speed slider scales
         it; the travel boosts must never cut a first read short. */
      carrier.dwell -= dt * state.speed;
      state.dwellLeft = Math.max(0, carrier.dwell);
      if (carrier.dwell <= 0) { state.reading = false; state.dwellTotal = 0; }
      return;
    }

    var route = routeOf(carrier.routeName);
    carrier.dist += BASE_SPEED * sdt;

    var sts = World.stations[carrier.routeName];
    if (carrier.stationIdx < sts.length) {
      var st = sts[carrier.stationIdx];
      if (carrier.dist >= st.dist) {
        carrier.dist = st.dist;
        carrier.stationIdx++;
        var topic = World.stationToDistrict[st.id] || st.id;
        var firstTime = !tour.seen[topic];
        fire(st);
        tour.seen[topic] = true;
        carrier.dwell = firstTime ? World.readSeconds(st.id) : st.dwell / dwellBoost();
        state.reading = firstTime;
        state.dwellTotal = carrier.dwell;
        state.dwellLeft = carrier.dwell;
        if (state.stepMode) { state.paused = true; state.stepMode = false; }
        return;
      }
    }

    if (carrier.dist >= route.total) advanceRoute();
  }

  /* ---- queries used by the renderer and the camera ------------------------- */

  function carrierPosition() {
    return Iso.smoothAt(routeOf(carrier.routeName), carrier.dist, 0.8);
  }

  global.Sim = {
    state: state,
    van: carrier,               /* the engine and the camera both call it `van` */
    carrier: carrier,
    MAX_REWORKS: MAX_REWORKS,
    run: run,
    reset: function () { reset(); emit('reset'); },
    replayTour: function () { tour.seen = Object.create(null); tour.done = false; },
    update: update,
    vanPosition: carrierPosition,
    planNow: planNow,
    judge: judge,
    on: function (fn) { listeners.push(fn); },
    play: function () { if (!state.finished) { state.paused = false; state.running = true; } },
    pause: function () { state.paused = true; },
    toggle: function () { if (state.paused) this.play(); else this.pause(); },
    step: function () {
      if (state.finished) return;
      state.running = true;
      state.stepMode = true;
      state.paused = false;
      if (carrier.dwell > 0) carrier.dwell = 0;
    }
  };
})(window);
