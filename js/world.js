/* world.js: the fab floor — routes, stations, districts, buildings, props.
 *
 * Nothing here animates and nothing here computes the lesson. This file only
 * answers "where is everything, and what does each place mean".
 *
 * The shape of the place is the shape of the process. Patterning is a LOOP: a
 * finished chip needs sixty to eighty mask layers, and the wafer goes round the
 * same equipment for every one of them. So the road is a ring, and one lap is
 * one mask layer. The wafer visibly gains a stratum each time round.
 *
 * There is one branch, and it is a real one. After the resist is developed the
 * wafer is inspected, and if the pattern is bad it can still be saved: strip the
 * resist, coat it again, re-expose. That is the rework spur cutting across the
 * middle of the ring. Once the pattern has been etched into the film underneath,
 * that option is gone — which is exactly why the inspection sits between develop
 * and etch, and why the spur rejoins the ring at the coater.
 */
(function (global) {
  'use strict';

  var Iso = global.Iso;
  var makeRoute = Iso.makeRoute;

  /* ---- routes ------------------------------------------------------------- */

  /* The track, inbound: the wafer is prepared and coated. */
  var COAT = makeRoute([
    [8, 8],        // 0  start of a lap
    [17, 8],       // 1  film yard
    [30, 8],       // 2  coater
    [44, 8],       // 3  bake ovens
    [58, 8]        // 4  corner into the scanner
  ]);

  /* Down the right-hand side: the scanner itself, the only place in the fab
     where the pattern actually exists as light. */
  var SCAN = makeRoute([
    [58, 8],       // 0
    [62, 10],      // 1  corner
    [62, 17],      // 2  alignment bay
    [62, 27],      // 3  illuminator hall
    [62, 37],      // 4  the scanner
    [62, 43]       // 5  corner out
  ]);

  /* The track, outbound: bake, develop, and the decision. */
  var DEV = makeRoute([
    [62, 43],      // 0
    [59, 46],      // 1  corner
    [50, 46],      // 2  post-exposure bake
    [39, 46],      // 3  develop
    [30, 46]       // 4  inspection — this route ENDS at the branch
  ]);

  /* Along the bottom and up the left: the pattern is cut into the film and the
     resist is burned away. Ends where the lap began. */
  var ETCH = makeRoute([
    [30, 46],      // 0
    [21, 46],      // 1  etch bay
    [10, 46],      // 2  ash hall
    [5, 40],       // 3  corner
    [5, 27],       // 4  metrology hall
    [5, 15],       // 5
    [8, 8]         // 6  back at the top of the lap
  ]);

  /* The rework spur. Cuts straight across the middle of the ring, because that
     is what it is: a short cut that undoes work rather than advancing it. */
  var REWORK = makeRoute([
    [30, 46],      // 0  leaving inspection
    [30, 39],      // 1
    [27, 32],      // 2  resist strip bay
    [26, 22],      // 3
    [28, 13],      // 4
    [30, 9]        // 5  rejoining the ring at the coater
  ]);

  /* `dwell` is how long the wafer waits once the reader has already read this
     district. The much longer first-visit stop is derived from the length of
     the write-up; see readSeconds() below. */
  function station(route, idx, id, dwell) {
    return { dist: route.cum[idx], id: id, dwell: dwell == null ? 0.8 : dwell };
  }

  var STATIONS = {
    coat: [
      station(COAT, 1, 'deposit', 1.2),
      station(COAT, 2, 'coat', 1.4),
      station(COAT, 3, 'softbake', 1.0)
    ],
    scan: [
      station(SCAN, 2, 'align', 1.3),
      station(SCAN, 3, 'illuminate', 1.6),
      station(SCAN, 4, 'expose', 2.4)
    ],
    dev: [
      station(DEV, 2, 'peb', 1.2),
      station(DEV, 3, 'develop', 1.6),
      station(DEV, 4, 'inspect', 1.6)
    ],
    etch: [
      station(ETCH, 1, 'etch', 1.4),
      station(ETCH, 2, 'strip', 1.0),
      station(ETCH, 4, 'metrology', 1.6)
    ],
    rework: [
      station(REWORK, 2, 'rework', 1.4)
    ]
  };

  /* Where the coater sits on the COAT route, so the rework spur can put the
     wafer back on the ring at exactly that point rather than at the start of
     the lap. A reworked wafer does not get a second film deposited on it. */
  var COAT_REENTRY = { routeName: 'coat', stationIdx: 1, dist: COAT.cum[2] - 0.01 };

  /* Several model steps can share one write-up. Here they map one to one. */
  var STATION_TO_DISTRICT = {
    deposit: 'deposit', coat: 'coat', softbake: 'softbake',
    align: 'align', illuminate: 'illuminate', expose: 'expose',
    peb: 'peb', develop: 'develop', inspect: 'inspect',
    etch: 'etch', strip: 'strip', metrology: 'metrology',
    rework: 'rework'
  };

  /* ---- palette ------------------------------------------------------------ */

  /* A printed-diagram palette: muted, low-chroma hues that stay legible on a
     pale ground and read as ink rather than light. The one exception is the
     scanner, which gets the only saturated colour on the floor, because it is
     the only place the lesson actually happens. */
  var C = {
    steel:  '#4a7a9b',
    violet: '#6f63a8',
    ochre:  '#c2913c',
    stone:  '#7d8b96',
    rose:   '#b05470',
    sage:   '#6d9068',
    teal:   '#3f8a86',
    orange: '#c07a3c',
    brick:  '#a85a44',
    moss:   '#5f8a52',
    plum:   '#8b5f96',
    euv:    '#3f6fb5',
    ink:    '#4a4540',
    paper:  '#e5e1d5',
    road:   '#c9c4b6',
    roadTop:'#d8d3c6'
  };

  /* ---- districts (clickable, narrated) ------------------------------------ */

  var DISTRICTS = [
    {
      id: 'deposit', name: 'Film Yard', x: 17, y: 4.2, r: 4.6, color: C.stone,
      tag: 'The layer to be cut',
      short: 'Before anything can be patterned, there has to be something to pattern.',
      body: 'A chip is not carved out of silicon. It is built up, one thin film at a time — oxide, nitride, polysilicon, metal — and each film is laid down blank across the whole wafer before any pattern exists. Lithography never creates a shape; it only decides which parts of the blank film survive. Watch the wafer on the carrier: it gains a stratum here on every lap, and by the end it is a stack, not a slice. A logic chip needs 60 to 80 of these laps; this explainer runs a handful.'
    },
    {
      id: 'coat', name: 'Coat Track', x: 30, y: 3.6, r: 4.6, color: C.teal,
      tag: 'Spin on the resist',
      short: 'A light-sensitive film, poured in the middle and flung out to a few tens of nanometres.',
      body: 'Photoresist is dispensed onto a spinning wafer and thrown outward until what is left is a film of startling uniformity — 20 to 60 nm thick, flat to within a nanometre or two, across a 300 mm wafer. Thickness is set by the spin speed and the viscosity. It matters more than it sounds: thick resist survives the etch but collapses at small dimensions, and thin resist stands up but catches fewer photons. The two constraints pull in opposite directions, and every advanced node lives in the gap between them.'
    },
    {
      id: 'softbake', name: 'Bake Ovens', x: 44, y: 3.8, r: 4.0, color: C.ochre,
      tag: 'Drive off the solvent',
      short: 'A short bake turns a wet film into a solid one.',
      body: 'The resist arrives as a polymer dissolved in solvent. The soft bake drives the solvent off and leaves a solid, handleable film with repeatable optical properties. It is the least glamorous station on the floor and one of the least forgiving: a bake 2 °C off changes how the resist responds to dose, which changes the printed linewidth, which shows up as a yield problem a hundred steps later with no obvious cause.'
    },
    {
      id: 'align', name: 'Alignment Bay', x: 67.5, y: 17, r: 4.4, color: C.violet,
      tag: 'Overlay, not resolution',
      short: 'Printing a small shape is one problem. Printing it on top of the last one is another.',
      body: 'Every layer has to land on the layer beneath it. The scanner finds alignment marks etched into previous layers and corrects for how the wafer has shifted, rotated, and — because processing genuinely distorts it — stretched. What is left over is overlay error — 1 to 2 nm on a good tool — and it adds in quadrature with linewidth variation to give edge placement error: the number that decides whether a contact actually lands on the wire it was meant to reach. Note what happens to it in the panel when you turn on multi-patterning. Every extra pass is another chance to be in the wrong place.'
    },
    {
      id: 'illuminate', name: 'Illuminator Hall', x: 68, y: 27, r: 4.8, color: C.plum,
      tag: 'Which way the light arrives',
      short: 'The cheapest resolution trick there is: change the angle, not the lens.',
      body: 'Light does not have to arrive at the mask straight on. Shaping the illuminator into a ring, or into two poles either side of the axis, tilts the incoming beam so that a diffraction order which would have missed the lens lands inside it instead. Nothing about the lens changed. The dish on the floor here is the actual pupil the model is using — conventional, annular or dipole — and switching it while the pattern is too fine to print is the fastest way to feel what it does. It is worth a factor of 2 in resolution, and it costs a shaped aperture.'
    },
    {
      id: 'expose', name: 'The Scanner', x: 69, y: 37, r: 5.6, color: C.euv,
      tag: 'Where the pattern is light',
      short: 'A lens cannot collect what it cannot reach. That single fact sets the limit.',
      body: 'A grating splits light into diffraction orders at angles set by its pitch: the finer the pattern, the wider the orders fly. The lens catches whatever falls inside its numerical aperture and throws the rest away, and an image built from fewer than 2 beams is not a faint pattern — it is no pattern at all, a flat wash of light. Watch the beams. Tighten the pitch far enough and the side orders miss the lens entirely, the aerial image goes flat, and no amount of dose or resist chemistry brings it back. Everything else in lithography answers to this one wall.'
    },
    {
      id: 'peb', name: 'PEB Ovens', x: 50, y: 50.4, r: 4.2, color: C.orange,
      tag: 'Amplify, and blur',
      short: 'The bake that makes the resist sensitive also smears the image.',
      body: 'A modern resist does not record photons directly. Each absorbed photon releases an acid, and the post-exposure bake lets that acid catalyse a reaction that runs many times over — chemical amplification, which is the only reason exposure doses are low enough to be practical. But acid that can move can move sideways, and it takes the edge of the pattern with it. Diffusion length is 3 to 5 nm, which sounds like nothing until the feature is 16. The optics spends enormous effort producing contrast; this oven spends a few nanometres of it back.'
    },
    {
      id: 'develop', name: 'Develop Track', x: 39, y: 50.6, r: 4.4, color: C.sage,
      tag: 'Threshold, not gradient',
      short: 'A continuous image becomes a binary one: dissolved, or still standing.',
      body: 'Developer washes away resist that received more than a threshold dose and leaves the rest. That step function is what turns a soft optical image into a hard edge, and it is why the slope of the image at the threshold matters more than its brightness. The industry measures that slope as NILS, and treats anything below 2.0 as unprintable no matter what the linewidth number says — because a shallow slope means every small wobble in dose becomes a large wobble in the edge. This is where the wafer first carries a real pattern, and you can see it appear on the carrier.'
    },
    {
      id: 'inspect', name: 'Inspection', x: 30, y: 51, r: 4.6, color: C.rose,
      tag: 'The last chance to undo it',
      short: 'The one point in the loop where a mistake is still reversible.',
      body: 'The pattern exists in resist and nowhere else. If it is wrong, the resist can be stripped and the wafer sent back to the coater, and the only thing lost is 2 or 3 hours of queue time. That is the road cutting across the middle of the ring. Once the next station has etched the pattern into the film underneath there is no undo: the wafer is either good or it is scrap. Which is why the inspection sits exactly here, and why a fab that reworks a lot is annoyed but a fab that scraps a lot is in serious trouble.'
    },
    {
      id: 'etch', name: 'Etch Bay', x: 21, y: 51, r: 4.6, color: C.brick,
      tag: 'Resist becomes stencil',
      short: 'The pattern stops being resist and becomes the film underneath.',
      body: 'Plasma removes the film wherever the resist is not covering it, so the pattern transfers downward into something permanent. The resist is a stencil, and it is consumed doing the job — which is the constraint that sets its thickness. Tall thin lines also collapse: rinse water draining from between two of them pulls them together by surface tension, and past an aspect ratio of about 3.5 they touch and stay touched. That is why resist must be thin — and thin resist is exactly what makes the photon count low. Collapse and stochastics are one problem seen from two ends.'
    },
    {
      id: 'strip', name: 'Ash Hall', x: 10, y: 51, r: 4.0, color: C.moss,
      tag: 'Burn off the stencil',
      short: 'The resist has done its job and now has to leave without a trace.',
      body: 'Oxygen plasma burns the remaining resist off, and a wet clean takes whatever the plasma left. Nothing about the pattern changes here — it is already cut into the film — but the wafer has to come out of this step genuinely clean, because anything left behind becomes a defect that gets buried under the next 60 layers. On the carrier, the resist stratum disappears and the patterned film stays.'
    },
    {
      id: 'metrology', name: 'Metrology Hall', x: -0.5, y: 27, r: 4.6, color: C.stone,
      tag: 'Measure what shipped',
      short: 'The linewidth you drew, the linewidth you got, and the gap between them.',
      body: 'An electron microscope measures the finished linewidth to a fraction of a nanometre, and a scatterometer checks it at 50-odd points across the wafer. This is the measurement that closes the loop: it feeds back into dose and focus for the next lot. It is also where stochastic defects are counted — the random broken lines and bridged spaces that come from photon statistics rather than from anything being set wrong. Those are not a tuning problem. Below a certain photon count they are a physics problem, and the panel shows how fast the tail runs away when the feature shrinks.'
    },
    {
      id: 'rework', name: 'Rework Bay', x: 21.5, y: 32, r: 4.2, color: C.rose,
      tag: 'Strip it and try again',
      short: 'Nothing here advances the wafer. It only puts it back where it was.',
      body: 'The resist comes off and the wafer goes back to the coater, having gained nothing but a place further down the queue. Rework is cheap against scrap and expensive against getting it right, and a rate above 1 or 2% is watched closely: it is the fab noticing that focus, dose or overlay has drifted before the drift turns into dead silicon. The road here is a shortcut in geometry and a setback in fact — the wafer is on the same lap it was on before.'
    }
  ];

  var DISTRICT_BY_ID = {};
  DISTRICTS.forEach(function (d) { DISTRICT_BY_ID[d.id] = d; });

  /* First-visit stop, in seconds, scaled to how much there is to read. */
  function readSeconds(stationId) {
    var d = DISTRICT_BY_ID[STATION_TO_DISTRICT[stationId] || stationId];
    if (!d) return 9;
    var words = (d.short + ' ' + d.body).split(/\s+/).length;
    return Math.min(24, Math.max(9, words / 4.3 + 3.0));
  }

  /* ---- buildings and props ------------------------------------------------ */

  var buildings = [];
  var props = [];

  function put(o) { buildings.push(o); return o; }

  function block(x, y, o) {
    put({
      x: x, y: y, z: 0, w: o.w, d: o.d, h: o.h, color: o.color,
      roof: o.roof, roofH: o.roofH,
      windows: { cols: o.cols || 3, seed: Math.round(x * 7 + y * 13), color: o.lit }
    });
  }

  var ALL_ROUTES = [COAT, SCAN, DEV, ETCH, REWORK];

  function distToRoutes(x, y) {
    var best = 1e9;
    ALL_ROUTES.forEach(function (r) {
      r.segs.forEach(function (s) {
        var vx = s.b.x - s.a.x, vy = s.b.y - s.a.y;
        var t = ((x - s.a.x) * vx + (y - s.a.y) * vy) / (vx * vx + vy * vy);
        t = Math.max(0, Math.min(1, t));
        var d = Math.hypot(x - (s.a.x + vx * t), y - (s.a.y + vy * t));
        if (d < best) best = d;
      });
    });
    return best;
  }

  /* The completed-layer silos outside the metrology hall: one per mask layer
     the wafer has finished, so the stack outside matches the stack on the
     carrier. */
  var LAYER_COLS = 3, LAYER_MAX = 9;
  function layerPos(i) {
    var col = i % LAYER_COLS, row = (i / LAYER_COLS) | 0;
    return { x: -3.2 + col * 1.6, y: 20.5 + row * 1.6 };
  }

  function build() {
    if (buildings.length) return;

    /* -- Film Yard: a low hall with the film stock stacked outside ---------- */
    put({
      x: 16.0, y: 1.2, z: 0, w: 4.6, d: 2.6, h: 2.2, color: '#c3c8cc',
      panels: { cols: 5, seed: 3, color: '#dde2e5' }, rooftop: C.stone
    });
    put({ kind: 'filmStack', x: 21.0, y: 2.0, color: C.stone });
    block(11.5, 2.2, { w: 2.6, d: 2.2, h: 1.8, color: '#ccd1d5', cols: 3, lit: C.stone });

    /* -- Coat Track: the spinner, and a resist drum feeding it -------------- */
    put({ kind: 'spinner', x: 30.0, y: 1.6, color: C.teal });
    block(26.0, 2.0, { w: 2.4, d: 2.0, h: 2.0, color: '#a9c4c2', cols: 2, lit: C.teal });
    put({ kind: 'tank', x: 34.2, y: 2.2, color: C.teal });

    /* -- Bake Ovens: hotplates in a row ------------------------------------ */
    [42.4, 44.4, 46.4].forEach(function (bx) {
      put({ kind: 'hotplate', x: bx, y: 2.4, color: C.ochre });
    });
    block(49.8, 2.2, { w: 2.6, d: 2.2, h: 1.8, color: '#ddc79a', cols: 3, lit: C.ochre });

    /* -- Alignment Bay: the road runs under a metrology gantry.
       Registered as three separate pieces so each sorts on its own depth —
       one key for the whole gantry puts the near post in front of a wafer that
       should be passing under it. */
    [15.4, 17.4, 19.4].forEach(function (gy) {
      put({ kind: 'gatePost', x: 59.6, y: gy, color: C.violet, axis: 'y' });
      put({ kind: 'gateBeam', x: 62.0, y: gy, color: C.violet, axis: 'y' });
      put({ kind: 'gatePost', x: 64.4, y: gy, color: C.violet, axis: 'y' });
    });
    block(67.0, 13.0, { w: 2.4, d: 2.6, h: 2.6, color: '#c4bedb', cols: 2, lit: C.violet });

    /* -- Illuminator Hall: the pupil dish IS the illumination shape the model
       is running. Set back from the road so it never eats the carrier. ------ */
    put({ kind: 'pupil', x: 68.4, y: 27.0, color: C.plum });
    block(66.6, 22.2, { w: 2.4, d: 2.4, h: 2.2, color: '#cbb6d3', cols: 2, lit: C.plum });
    block(66.8, 31.6, { w: 2.6, d: 2.2, h: 1.8, color: '#d5c3da', cols: 3, lit: C.plum });

    /* -- The Scanner: the optical column, and the diffraction beams.
       The tallest structure on the floor and the only saturated colour. It
       stands well back: half its footprint is (w + d) / 2 = 3.6, so it needs
       more than that in setback from the road at y = 37. ------------------- */
    /* The column straddles the road, so the wafer drives underneath it and the
       beams land on the wafer itself. Standing it beside the road instead put
       the one object the reader most needs to see outside the frame whenever
       the camera was following the carrier.
       Registered as three records — far post, optics, near post — so each
       sorts on its own depth and the near post draws in front of a wafer that
       is genuinely behind it. The optics carry a small negative sortBias so
       the beams pass behind the wafer rather than across it. */
    put({ kind: 'colPost', x: 59.4, y: 37.0, color: C.euv });
    put({ kind: 'column', x: 62.0, y: 37.0, color: C.euv, sortBias: -0.35 });
    put({ kind: 'colPost', x: 64.6, y: 37.0, color: C.euv });
    put({
      x: 70.0, y: 36.0, z: 0, w: 3.2, d: 3.0, h: 4.2, color: '#a8bcd8',
      panels: { cols: 4, seed: 11, color: '#cfdcee' }, rooftop: C.euv
    });
    block(67.6, 43.0, { w: 2.4, d: 2.2, h: 2.0, color: '#b6c6dd', cols: 2, lit: C.euv });

    /* -- PEB Ovens ---------------------------------------------------------- */
    [48.6, 50.6, 52.6].forEach(function (bx) {
      put({ kind: 'hotplate', x: bx, y: 50.0, color: C.orange });
    });
    block(55.4, 50.2, { w: 2.6, d: 2.2, h: 1.8, color: '#e0c1a2', cols: 3, lit: C.orange });

    /* -- Develop Track: the developer puddle and its supply ----------------- */
    put({ kind: 'spinner', x: 39.0, y: 50.2, color: C.sage });
    put({ kind: 'tank', x: 43.2, y: 50.4, color: C.sage });
    block(35.0, 50.4, { w: 2.4, d: 2.0, h: 2.0, color: '#b9cdb4', cols: 2, lit: C.sage });

    /* -- Inspection: the scope tower with the pass/fail lamp on top --------- */
    put({ kind: 'scope', x: 30.0, y: 51.2, color: C.rose });
    block(26.2, 50.6, { w: 2.4, d: 2.2, h: 2.2, color: '#dcb9c4', cols: 2, lit: C.rose });

    /* -- Etch Bay: plasma chambers ----------------------------------------- */
    put({ kind: 'chamber', x: 21.0, y: 51.0, color: C.brick });
    put({ kind: 'chamber', x: 17.6, y: 51.2, color: C.brick });
    block(23.8, 50.4, { w: 2.4, d: 2.0, h: 2.4, color: '#d6b8ac', cols: 2, lit: C.brick });

    /* -- Ash Hall ----------------------------------------------------------- */
    put({ kind: 'chamber', x: 10.0, y: 51.0, color: C.moss });
    put({ kind: 'stack', x: 7.0, y: 50.6, color: C.moss });
    block(13.0, 50.6, { w: 2.4, d: 2.0, h: 1.8, color: '#c3d4bd', cols: 3, lit: C.moss });

    /* -- Metrology Hall: the SEM tower, and one silo per finished layer ----- */
    put({
      x: -1.6, y: 27.0, z: 0, w: 3.0, d: 3.6, h: 3.0, color: '#c6ccd0',
      panels: { cols: 3, seed: 7, color: '#e0e5e8' }, rooftop: C.stone
    });
    put({ kind: 'scope', x: 1.4, y: 31.4, color: C.stone });
    block(-1.0, 34.6, { w: 2.4, d: 2.2, h: 1.8, color: '#ccd1d5', cols: 2, lit: C.stone });

    /* -- Rework Bay: small, and deliberately drab. It is not progress. ------ */
    put({ kind: 'chamber', x: 22.6, y: 32.0, color: C.rose });
    block(19.6, 32.4, { w: 2.2, d: 2.0, h: 1.6, color: '#d8c2c8', cols: 2, lit: C.rose });

    /* -- scenery ------------------------------------------------------------
       Support plant inside the ring, kept deliberately sparse, low and grey.
       An earlier pass filled the interior with warm gabled blocks and they
       read as the subject: the eye landed on a field of little houses instead
       of on the spinner, the pupil dish and the optical column. Scenery here
       exists to stop the ring floating on empty ground, and nothing more. */
    var spots = [
      [16, 16], [40, 16], [52, 14], [15, 26], [44, 30],
      [52, 26], [18, 40], [40, 40], [55, 40], [34, 22]
    ];
    spots.forEach(function (s, i) {
      if (distToRoutes(s[0], s[1]) < 3.2) return;
      var n = Iso.hash2(s[0], s[1], 3);
      if (n < 0.5) {
        block(s[0], s[1], {
          w: 1.6 + n * 1.1, d: 1.5 + n * 0.8, h: 1.0 + n * 0.9,
          color: n < 0.25 ? '#cdcec6' : '#c5c7be', cols: 2, lit: '#98a2a8'
        });
      } else {
        props.push({ kind: n < 0.8 ? 'tree' : 'lamp', x: s[0], y: s[1], seed: i });
      }
    });

    /* Lamps along the top and bottom straights, alternating sides at a fixed
       setback so they never occlude the carrier. */
    for (var k = 0; k < 5; k++) {
      var lx = 12 + k * 11;
      props.push({ kind: 'lamp', x: lx, y: k % 2 ? 10.2 : 5.8, seed: lx });
      props.push({ kind: 'lamp', x: lx + 4, y: k % 2 ? 48.2 : 43.8, seed: lx + 400 });
    }
  }

  global.World = {
    GW: 74, GH: 56,
    /* The whole floor is shifted a little so the metrology hall at x = -1.6 is
       still inside the drawn ground plate. */
    OX: 4, OY: 2,
    routes: { coat: COAT, scan: SCAN, dev: DEV, etch: ETCH, rework: REWORK },
    routeOrder: ['coat', 'scan', 'dev', 'etch', 'rework'],
    pillars: [],
    stations: STATIONS,
    coatReentry: COAT_REENTRY,
    districts: DISTRICTS,
    districtById: DISTRICT_BY_ID,
    stationToDistrict: STATION_TO_DISTRICT,
    readSeconds: readSeconds,
    buildings: buildings,
    props: props,
    palette: C,
    layerPos: layerPos, LAYER_MAX: LAYER_MAX,
    distToRoutes: distToRoutes,
    build: build
  };
})(window);
