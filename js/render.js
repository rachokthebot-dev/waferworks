/* render.js: a canvas 2D painter's-algorithm renderer.
 *
 * There is no z-buffer and no 3D library. Everything with a footprint on the
 * ground goes into one list, that list is sorted by x + y (distance from the
 * camera in this projection), and it is painted back to front. Get that one
 * pass right and the scene composites correctly for free.
 *
 * Layers, in order: sky, ground, district washes, roads, THE SORTED PASS,
 * overlays that are meant to sit on top of everything, then screen-space
 * labels with the world transform removed.
 */
(function (global) {
  'use strict';

  var Iso = global.Iso, World = global.World, Sim = global.Sim, Litho = global.Litho;
  var P = Iso.project;

  var cam = null, ctx = null, t = 0;
  var labels = [];
  var showLabels = true;
  var C = World.palette;

  /* ------------------------------------------------------------------ sky */

  function drawSky(w, h) {
    var g = ctx.createLinearGradient(0, 0, 0, h);
    g.addColorStop(0, '#eef3f6');
    g.addColorStop(0.55, '#e9eef0');
    g.addColorStop(1, '#e3e6e2');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
  }

  /* --------------------------------------------------------------- ground */

  function plate(inset, z) {
    return [
      P(inset, inset, z), P(World.GW - inset, inset, z),
      P(World.GW - inset, World.GH - inset, z), P(inset, World.GH - inset, z)
    ];
  }

  var GRASS = ['#8aa96a', '#93b073', '#83a463', '#9ab77c'];

  function drawGround() {
    /* a shadow skirt, so the plate reads as a solid object on the sky */
    ctx.fillStyle = 'rgba(120,124,110,0.30)';
    Iso.poly(ctx, plate(-0.9, -0.35));

    ctx.fillStyle = '#93b073';
    Iso.poly(ctx, plate(0, 0));

    /* Deterministic tufts: hash2, never Math.random(), or the whole field
       shimmers on every frame. */
    for (var gx = 1; gx < World.GW; gx += 2) {
      for (var gy = 1; gy < World.GH; gy += 2) {
        var n = Iso.hash2(gx, gy, 17);
        if (n < 0.45) continue;
        ctx.fillStyle = GRASS[(n * 4) | 0];
        Iso.disc(ctx, gx + n, gy + (1 - n), 0, 0.7 + n * 0.5);
      }
    }

    ctx.strokeStyle = 'rgba(74,69,64,0.28)';
    ctx.lineWidth = 1.4;
    Iso.polyLine(ctx, plate(0, 0), true);
  }

  /* A wash under the district being narrated, so the eye knows where to look
     even when the label is off screen. */
  function drawZones(activeId) {
    for (var i = 0; i < World.districts.length; i++) {
      var d = World.districts[i];
      var on = d.id === activeId;
      ctx.fillStyle = Iso.rgba(d.color, on ? 0.16 : 0.055);
      Iso.disc(ctx, d.x, d.y, 0.01, d.r);
      if (on) {
        ctx.strokeStyle = Iso.rgba(d.color, 0.5);
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        var p = P(d.x, d.y, 0.01);
        ctx.ellipse(p.x, p.y, d.r * Iso.TW * 1.41421, d.r * Iso.TH * 1.41421, 0, 0, 6.2832);
        ctx.stroke();
      }
    }
  }

  /* ---------------------------------------------------------------- roads */

  function roadQuad(a, b, width, dz) {
    var dx = b.x - a.x, dy = b.y - a.y;
    var len = Math.hypot(dx, dy) || 1;
    var nx = -dy / len * width / 2, ny = dx / len * width / 2;
    var za = (a.z || 0) + (dz || 0), zb = (b.z || 0) + (dz || 0);
    Iso.poly(ctx, [
      P(a.x + nx, a.y + ny, za), P(b.x + nx, b.y + ny, zb),
      P(b.x - nx, b.y - ny, zb), P(a.x - nx, a.y - ny, za)
    ]);
  }

  /* The near fascia of an elevated deck: the side facing the camera, dropped
     by the deck's thickness. Without it the road reads as a floating ribbon. */
  function deckFascia(a, b, width, thick) {
    var dx = b.x - a.x, dy = b.y - a.y;
    var len = Math.hypot(dx, dy) || 1;
    var nx = -dy / len * width / 2, ny = dx / len * width / 2;
    /* pick the edge closer to the camera: larger x + y */
    var s = (nx + ny) > 0 ? 1 : -1;
    var ax = a.x + nx * s, ay = a.y + ny * s;
    var bx = b.x + nx * s, by = b.y + ny * s;
    var za = a.z || 0, zb = b.z || 0;
    ctx.fillStyle = '#a49c8c';
    Iso.poly(ctx, [
      P(ax, ay, za), P(bx, by, zb), P(bx, by, zb - thick), P(ax, ay, za - thick)
    ]);
  }

  function drawRoute(route, opts) {
    var width = opts.width, i, s;
    var elevated = false;
    for (i = 0; i < route.segs.length; i++) {
      if ((route.segs[i].a.z || 0) > 0.25) { elevated = true; break; }
    }

    /* soft ground shadow under an elevated deck */
    if (elevated) {
      ctx.fillStyle = 'rgba(90,88,78,0.16)';
      for (i = 0; i < route.segs.length; i++) {
        s = route.segs[i];
        Iso.ribbon(ctx, s.a.x + 0.5, s.a.y + 0.5, s.b.x + 0.5, s.b.y + 0.5, width, 0.02);
      }
    }

    if (elevated) {
      for (i = 0; i < route.segs.length; i++) {
        s = route.segs[i];
        if ((s.a.z || 0) > 0.25 || (s.b.z || 0) > 0.25) deckFascia(s.a, s.b, width, 0.34);
      }
    }

    ctx.fillStyle = opts.shoulder || C.road;
    for (i = 0; i < route.segs.length; i++) {
      s = route.segs[i];
      roadQuad(s.a, s.b, width + 0.5, 0);
      Iso.disc(ctx, s.a.x, s.a.y, s.a.z || 0, (width + 0.5) / 2);
    }
    var last = route.pts[route.pts.length - 1];
    Iso.disc(ctx, last.x, last.y, last.z || 0, (width + 0.5) / 2);

    ctx.fillStyle = opts.surface || C.roadTop;
    for (i = 0; i < route.segs.length; i++) {
      s = route.segs[i];
      roadQuad(s.a, s.b, width, 0.005);
      Iso.disc(ctx, s.a.x, s.a.y, (s.a.z || 0) + 0.005, width / 2);
    }
    Iso.disc(ctx, last.x, last.y, (last.z || 0) + 0.005, width / 2);

    /* centre dashes, so travel direction and distance are both legible */
    ctx.strokeStyle = opts.dash || 'rgba(96,90,78,0.35)';
    ctx.lineWidth = 1.3;
    ctx.setLineDash([6, 7]);
    ctx.beginPath();
    for (i = 0; i < route.pts.length; i++) {
      var p = P(route.pts[i].x, route.pts[i].y, (route.pts[i].z || 0) + 0.01);
      if (i === 0) ctx.moveTo(p.x, p.y); else ctx.lineTo(p.x, p.y);
    }
    ctx.stroke();
    ctx.setLineDash([]);
  }

  function drawPillars() {
    if (!World.pillars || !World.pillars.length) return;
    for (var i = 0; i < World.pillars.length; i++) {
      var p = World.pillars[i];
      var here = nearestOn(World.routes.rework, p[0], p[1]);
      Iso.cylinder(ctx, { x: p[0], y: p[1], z: 0, r: 0.45, h: Math.max(0.4, here - 0.2), color: '#b3ab9a' });
    }
  }

  /* The deck height above a given point, so a pillar is exactly as tall as it
     needs to be rather than a guessed constant. */
  function nearestOn(route, x, y) {
    var best = 1e9, z = 0;
    for (var i = 0; i < route.segs.length; i++) {
      var s = route.segs[i];
      var vx = s.b.x - s.a.x, vy = s.b.y - s.a.y;
      var tt = ((x - s.a.x) * vx + (y - s.a.y) * vy) / (vx * vx + vy * vy);
      tt = Math.max(0, Math.min(1, tt));
      var d = Math.hypot(x - (s.a.x + vx * tt), y - (s.a.y + vy * tt));
      if (d < best) { best = d; z = (s.a.z || 0) + ((s.b.z || 0) - (s.a.z || 0)) * tt; }
    }
    return z;
  }

  function drawRoads() {
    /* The ring, in four legs, all the same width — it is one road, and the
       reader should read it as a loop rather than as four corridors. */
    drawRoute(World.routes.coat, { width: 2.6 });
    drawRoute(World.routes.scan, { width: 2.6 });
    drawRoute(World.routes.dev, { width: 2.6 });
    drawRoute(World.routes.etch, { width: 2.6 });
    drawPillars();
    /* The rework spur is narrower and dashed in the inspection's own colour,
       because it is not part of the lap: it undoes work rather than advancing
       it, and it should look like a detour. */
    drawRoute(World.routes.rework, {
      width: 1.9, surface: '#d9cdcb', shoulder: '#c7b9b7',
      dash: 'rgba(176,84,112,0.55)'
    });
  }

  /* ----------------------------------------------------------- landmarks  */

  /* One function per custom `kind` in world.js. Each takes the building record
     and draws in grid space; the sorted pass decides when. */

  /* -- the optical column ------------------------------------------------
     The most important object on the floor. The mask sits at the top, the
     lens in the middle, the wafer at the bottom, and between the mask and the
     lens the diffraction orders fan out at the angles the grating equation
     gives them.
     The geometry is not decorative. An order's direction cosine is
     alpha = m * lambda / pitch, and the lens accepts it when |alpha| <= NA, so
     drawing each beam at (alpha / NA) of the lens half-width puts every
     captured order inside the glass and every lost order outside it, to scale.
     When the reader tightens the pitch far enough to break the process, the
     side beams visibly walk off the edge of the lens and the image on the
     wafer goes flat — which is the whole lesson, drawn rather than asserted. */

  /* Kept compact on purpose. An earlier version used a 2.5-unit lens half-width
     and let missed orders run to 4.6 units, which spread the fan across the
     road and the neighbouring hall and stopped reading as one instrument. */
  var COL_Z_MASK = 5.0, COL_Z_LENS = 2.7, COL_LENS_HALF = 1.9, COL_BEAM_CLAMP = 3.1;

  function drawColumn(b) {
    var s = Sim.state, plan = s.plan;
    var live = s.station === 'expose';

    /* The two legs are separate records in world.js so they sort on their own
       depth; see drawColPost. Only the beam that spans them is drawn here. */
    Iso.box(ctx, {
      x: b.x - 2.9, y: b.y - 0.28, z: COL_Z_MASK + 0.6, w: 5.8, d: 0.56, h: 0.34,
      color: '#aab2bb'
    });

    /* the reticle: a grating, drawn with the duty cycle the model is using */
    Iso.orientedBox(ctx, {
      x: b.x, y: b.y, z: COL_Z_MASK, hx: 0, hy: 1, len: 4.2, wid: 1.5, h: 0.22,
      color: '#8f97a2'
    });
    var mp = P(b.x, b.y, COL_Z_MASK + 0.24);
    ctx.save();
    ctx.strokeStyle = Iso.rgba('#2b3340', 0.75);
    ctx.lineWidth = 2;
    for (var g = -3; g <= 3; g++) {
      var ga = P(b.x - 0.55, b.y + g * 0.58, COL_Z_MASK + 0.24);
      var gb = P(b.x + 0.55, b.y + g * 0.58, COL_Z_MASK + 0.24);
      ctx.beginPath(); ctx.moveTo(ga.x, ga.y); ctx.lineTo(gb.x, gb.y); ctx.stroke();
    }
    ctx.restore();

    /* The lens, drawn BEFORE the beams: its width IS the numerical aperture,
       so a bigger NA is visibly a bigger piece of glass. Painting it after the
       beams covered the very thing the reader is meant to be watching, and the
       beams do physically pass through it. */
    Iso.orientedBox(ctx, {
      x: b.x, y: b.y, z: COL_Z_LENS - 0.18, hx: 0, hy: 1,
      len: COL_LENS_HALF * 2, wid: 1.6, h: 0.36,
      color: live ? '#cfe0f4' : '#c2cede'
    });
    var lp = P(b.x, b.y, COL_Z_LENS + 0.22);
    ctx.fillStyle = Iso.rgba('#ffffff', 0.4);
    ctx.beginPath();
    ctx.ellipse(lp.x, lp.y, COL_LENS_HALF * Iso.TW * 1.1, COL_LENS_HALF * Iso.TH * 1.1, 0, 0, 6.2832);
    ctx.fill();

    /* The beams. Placement comes from the model, measured from the source
       point that actually lit each order — with dipole illumination the whole
       fan is tilted, which is why an order at 1.28 pupil radii from the axis
       can still land inside the glass. Drawing it on-axis would show orders
       missing that the image says were captured. */
    if (plan && plan.placement) {
      var tone = plan.source.id === 'euv' ? '#4f86d8' : '#7b6bc4';
      ctx.save();
      for (var oi = 0; oi < plan.placement.length; oi++) {
        var ord = plan.placement[oi];
        var m = ord.m;
        /* Signed position in the pupil, keeping the side the order falls on. */
        var frac = (ord.sOffset + ord.alpha) / plan.NA;
        var captured = ord.captured;
        var xo = frac * COL_LENS_HALF;
        /* Clamp only the DRAWING of a wildly missed order, so it stays on the
           canvas; it is already outside the lens by then and reads as lost. */
        var xd = Math.max(-COL_BEAM_CLAMP, Math.min(COL_BEAM_CLAMP, xo));
        var a = P(b.x, b.y, COL_Z_MASK);
        var c = P(b.x, b.y + xd, COL_Z_LENS);
        ctx.beginPath();
        ctx.moveTo(a.x, a.y); ctx.lineTo(c.x, c.y);
        if (captured) {
          ctx.strokeStyle = Iso.rgba(tone, m === 0 ? 0.85 : 0.7);
          ctx.lineWidth = m === 0 ? 3 : 2.2;
          ctx.setLineDash([]);
        } else {
          ctx.strokeStyle = 'rgba(150,90,90,0.5)';
          ctx.lineWidth = 1.6;
          ctx.setLineDash([3, 4]);
        }
        ctx.stroke();
        ctx.setLineDash([]);

        if (captured) {
          /* through the glass and down onto the wafer, converging */
          var w = P(b.x, b.y, 0.34);
          ctx.beginPath();
          ctx.moveTo(c.x, c.y); ctx.lineTo(w.x, w.y);
          ctx.strokeStyle = Iso.rgba(tone, 0.42);
          ctx.lineWidth = 1.8;
          ctx.stroke();
        } else {
          /* a stop mark where it hits the barrel instead of the glass */
          ctx.fillStyle = 'rgba(150,80,80,0.75)';
          ctx.beginPath(); ctx.arc(c.x, c.y, 2.6, 0, 6.2832); ctx.fill();
        }
      }
      ctx.restore();
    }

  }

  /* A leg of the scanner gantry. Separate from drawColumn so the near one can
     draw in front of a wafer passing under the optics. */
  function drawColPost(b) {
    Iso.cylinder(ctx, { x: b.x, y: b.y, z: 0, r: 0.26, h: COL_Z_MASK + 0.6, color: '#9aa2ac' });
    Iso.box(ctx, { x: b.x - 0.5, y: b.y - 0.5, z: 0, w: 1.0, d: 1.0, h: 0.24, color: '#aab2bb' });
  }

  /* -- the illuminator pupil ---------------------------------------------
     The dish is the actual source shape the model is integrating over, at the
     actual sigma. Switching illumination while the pattern is too fine to
     print is the fastest way to feel what off-axis light buys you, and this is
     where the reader sees what they switched. */
  function drawPupil(b) {
    Iso.cylinder(ctx, { x: b.x, y: b.y, z: 0, r: 0.5, h: 2.0, color: '#b6b0a0' });
    var p = P(b.x, b.y, 2.0);
    var R = 26;

    ctx.fillStyle = '#3a3540';
    ctx.beginPath(); ctx.ellipse(p.x, p.y - 12, R, R * 0.56, 0, 0, 6.2832); ctx.fill();
    ctx.strokeStyle = 'rgba(74,69,64,0.5)'; ctx.lineWidth = 1.2; ctx.stroke();

    var plan = Sim.state.plan;
    if (!plan) return;
    var il = plan.illum;
    var lit = plan.source.id === 'euv' ? '#7fb0f0' : '#b9a6e8';
    ctx.fillStyle = lit;

    function blob(cx, cy, rx, ry) {
      ctx.beginPath(); ctx.ellipse(cx, cy, rx, ry, 0, 0, 6.2832); ctx.fill();
    }
    if (il.type === 'conventional') {
      blob(p.x, p.y - 12, R * il.sigOut, R * 0.56 * il.sigOut);
    } else if (il.type === 'annular') {
      blob(p.x, p.y - 12, R * il.sigOut, R * 0.56 * il.sigOut);
      ctx.fillStyle = '#3a3540';
      blob(p.x, p.y - 12, R * il.sigIn, R * 0.56 * il.sigIn);
    } else {
      var c = (il.sigIn + il.sigOut) / 2, rr = Math.max(0.06, (il.sigOut - il.sigIn) / 2);
      blob(p.x - R * c, p.y - 12, R * rr, R * 0.56 * rr);
      blob(p.x + R * c, p.y - 12, R * rr, R * 0.56 * rr);
    }
  }

  /* -- track and etch hardware -------------------------------------------- */

  /* The coater and the developer: a wafer spinning on a chuck, with a nozzle
     over it. Spins only while the wafer is actually at that station. */
  function drawSpinner(b) {
    var s = Sim.state;
    var active = s.station === 'coat' || s.station === 'develop';
    Iso.cylinder(ctx, { x: b.x, y: b.y, z: 0, r: 1.5, h: 0.7, color: '#b0aa9c' });
    Iso.cylinder(ctx, { x: b.x, y: b.y, z: 0.7, r: 1.25, h: 0.16, color: Iso.mix(b.color, '#ffffff', 0.45) });
    var ang = active ? t * 7 : 0;
    Iso.gear(ctx, b.x, b.y, 0.9, 1.0, 8, ang, Iso.mix(b.color, '#ffffff', 0.2));
    /* the dispense arm */
    Iso.cylinder(ctx, { x: b.x + 1.7, y: b.y - 1.3, z: 0, r: 0.16, h: 2.2, color: '#9c968a' });
    Iso.orientedBox(ctx, {
      x: b.x + 0.85, y: b.y - 0.65, z: 2.1, hx: 1, hy: -1, len: 2.0, wid: 0.22, h: 0.2,
      color: '#a8a294'
    });
  }

  function drawTank(b) {
    Iso.cylinder(ctx, { x: b.x, y: b.y, z: 0, r: 0.72, h: 2.3, color: Iso.mix(b.color, '#ffffff', 0.55), ring: 0.6 });
    Iso.cylinder(ctx, { x: b.x, y: b.y, z: 2.3, r: 0.76, h: 0.18, color: Iso.shade(b.color, 0.95) });
  }

  /* Hotplates. The lid lifts while the wafer is baking, which is the only cue
     that anything is happening at an oven. */
  function drawHotplate(b) {
    var s = Sim.state;
    var hot = s.station === 'softbake' || s.station === 'peb';
    Iso.box(ctx, { x: b.x - 0.8, y: b.y - 0.8, z: 0, w: 1.6, d: 1.6, h: 0.9, color: '#b4aea0' });
    Iso.box(ctx, {
      x: b.x - 0.72, y: b.y - 0.72, z: 0.9, w: 1.44, d: 1.44, h: 0.12,
      color: hot ? Iso.mix(b.color, '#ffd9a0', 0.55) : Iso.mix(b.color, '#ffffff', 0.3)
    });
    var lift = hot ? 0.55 + Math.sin(t * 2.2) * 0.08 : 0.06;
    Iso.box(ctx, { x: b.x - 0.78, y: b.y - 0.78, z: 1.02 + lift, w: 1.56, d: 1.56, h: 0.2, color: '#c8c2b4' });
  }

  /* Plasma chambers: etch, ash and the rework strip all use one. */
  function drawChamber(b) {
    var s = Sim.state;
    var on = (b.color === World.palette.brick && s.station === 'etch') ||
             (b.color === World.palette.moss && s.station === 'strip') ||
             (b.color === World.palette.rose && s.station === 'rework');
    Iso.cylinder(ctx, { x: b.x, y: b.y, z: 0, r: 1.25, h: 1.5, color: '#aaa496' });
    Iso.cylinder(ctx, {
      x: b.x, y: b.y, z: 1.5, r: 1.1, h: 0.9,
      color: on ? Iso.mix(b.color, '#ffe0b0', 0.5) : Iso.mix(b.color, '#ffffff', 0.4)
    });
    Iso.cylinder(ctx, { x: b.x, y: b.y, z: 2.4, r: 1.28, h: 0.22, color: '#9c968a' });
    Iso.cylinder(ctx, { x: b.x + 1.0, y: b.y + 1.0, z: 0, r: 0.2, h: 3.4, color: '#9c968a' });
  }

  /* The inspection scope, and the metrology SEM: same shape, and the lamp on
     top of the inspection one carries the verdict. */
  function drawScope(b) {
    var s = Sim.state;
    Iso.box(ctx, { x: b.x - 1.2, y: b.y - 1.0, z: 0, w: 2.4, d: 2.0, h: 1.1, color: '#b4aea0' });
    Iso.cylinder(ctx, { x: b.x, y: b.y, z: 1.1, r: 0.55, h: 2.3, color: Iso.mix(b.color, '#ffffff', 0.4) });
    Iso.cylinder(ctx, { x: b.x, y: b.y, z: 3.4, r: 0.75, h: 0.3, color: Iso.shade(b.color, 0.9) });
    /* verdict lamp: only the inspection has one, and only once it has run */
    if (b.color === World.palette.rose && s.inspectPass != null) {
      var col = s.inspectPass ? '#5fae62' : '#d2564e';
      ctx.fillStyle = col;
      Iso.disc(ctx, b.x, b.y, 3.9, 0.42);
      ctx.fillStyle = Iso.rgba(col, 0.28);
      Iso.disc(ctx, b.x, b.y, 3.88, 0.42 + 0.2 * (1 + Math.sin(t * 4)));
    }
  }

  /* The film yard's stock: one slab per film in the stack, so the yard shows
     the same count the wafer is carrying. */
  function drawFilmStack(b) {
    var n = Math.min(6, 2 + Sim.state.layersDone);
    for (var i = 0; i < n; i++) {
      Iso.box(ctx, {
        x: b.x - 1.1, y: b.y - 0.9, z: i * 0.26, w: 2.2, d: 1.8, h: 0.22,
        color: i % 2 ? '#b8bfc6' : '#cdd3d8'
      });
    }
  }

  function drawGatePost(b) {
    Iso.box(ctx, { x: b.x - 0.28, y: b.y - 0.28, z: 0, w: 0.56, d: 0.56, h: 3.1, color: b.color });
  }

  /* The gantry spans across whichever way the road runs underneath it, so the
     alignment bay on the right-hand straight needs the beam laid along x while
     the template's original ran along y. Each post and the beam are separate
     records in world.js, so they sort on their own depth and the near post
     draws in front of a wafer passing under it. */
  function drawGateBeam(b) {
    if (b.axis === 'y') {
      Iso.box(ctx, { x: b.x - 2.7, y: b.y - 0.3, z: 3.1, w: 5.4, d: 0.6, h: 0.42, color: Iso.mix(b.color, '#ffffff', 0.25) });
    } else {
      Iso.box(ctx, { x: b.x - 0.3, y: b.y - 1.85, z: 3.1, w: 0.6, d: 3.7, h: 0.42, color: Iso.mix(b.color, '#ffffff', 0.25) });
    }
  }



  function drawStack(b) {
    Iso.cylinder(ctx, { x: b.x, y: b.y, z: 0, r: 0.7, h: 5.2, color: '#cbbfae', ring: 0.25 });
    /* a slow plume, because a running machine should look like it is running */
    var busy = Sim.state.station === 'strip';
    for (var i = 0; i < 4; i++) {
      var ph = (t * 0.35 + i * 0.25) % 1;
      var p = P(b.x, b.y, 5.2 + ph * 3.4);
      ctx.fillStyle = Iso.rgba('#ffffff', (busy ? 0.5 : 0.24) * (1 - ph));
      ctx.beginPath();
      ctx.arc(p.x - ph * 12, p.y, 5 + ph * 13, 0, 6.2832);
      ctx.fill();
    }
  }


  function drawRooftop(o) {
    var m = 0.5;
    Iso.box(ctx, {
      x: o.x + m, y: o.y + m, z: o.z + o.h, w: Math.max(0.8, o.w - m * 2),
      d: Math.max(0.8, o.d - m * 2), h: 0.4, color: Iso.mix(o.rooftop, '#ffffff', 0.35)
    });
  }

  var KIND = {
    gatePost: drawGatePost, gateBeam: drawGateBeam, stack: drawStack,
    column: drawColumn, colPost: drawColPost, pupil: drawPupil,
    spinner: drawSpinner, tank: drawTank,
    hotplate: drawHotplate, chamber: drawChamber, scope: drawScope,
    filmStack: drawFilmStack
  };

  /* ----------------------------------------------------------- the cache  */

  /* One silo outside the metrology hall per mask layer the wafer has finished,
     so the count on the ground matches the strata on the carrier. */
  function drawLayerSilo(i) {
    var p = World.layerPos(i);
    var pop = Sim.state.station === 'metrology' ? 0.12 : 0;
    Iso.cylinder(ctx, {
      x: p.x, y: p.y, z: 0, r: 0.5, h: 1.1 + pop,
      color: i % 2 ? '#9aa6b0' : '#adb8c0', ring: 0.35
    });
  }

  /* -------------------------------------------------------- small props  */

  function drawLamp(p) {
    Iso.cylinder(ctx, { x: p.x, y: p.y, z: 0, r: 0.13, h: 2.7, color: '#9c968a' });
    Iso.box(ctx, { x: p.x - 0.28, y: p.y - 0.22, z: 2.7, w: 0.56, d: 0.44, h: 0.18, color: '#c8c2b2' });
  }

  function drawTree(p) {
    var n = Iso.hash2(p.x, p.y, p.seed || 1);
    Iso.cylinder(ctx, { x: p.x, y: p.y, z: 0, r: 0.18, h: 0.9 + n * 0.4, color: '#8a7358' });
    var r = 0.85 + n * 0.5;
    ctx.fillStyle = n < 0.5 ? '#5f8a52' : '#6d9068';
    Iso.disc(ctx, p.x, p.y, 1.5 + n * 0.8, r);
    ctx.fillStyle = Iso.rgba('#ffffff', 0.16);
    Iso.disc(ctx, p.x - r * 0.25, p.y - r * 0.25, 1.62 + n * 0.8, r * 0.6);
  }

  /* ------------------------------------------------------------- the wafer
     The carrier is not a vehicle with a wafer painted on it. Everything on it
     is state:
       - one stratum per mask layer already finished, so the stack grows;
       - a resist film that appears at the coater and burns off at the ash
         hall, with its thickness set by the resist thickness control;
       - after develop, the printed grating, drawn at the duty cycle the model
         actually measured off the aerial image. When the pattern fails to
         resolve there are no lines to draw, so the wafer comes out blank —
         which is exactly what happened.
     Delete any of it and the reader loses information, which is the test. */

  function drawWafer(v) {
    var s = Sim.state, plan = s.plan;
    var hx = v.dx, hy = v.dy;
    var z = v.z || 0;
    var px = -hy, py = hx;

    ctx.fillStyle = 'rgba(80,76,66,0.22)';
    Iso.disc(ctx, v.x, v.y, z + 0.01, 1.15);

    /* the transport cart */
    Iso.orientedBox(ctx, {
      x: v.x, y: v.y, z: z + 0.14, hx: hx, hy: hy, len: 2.5, wid: 1.7, h: 0.28,
      color: '#6a7078'
    });
    ctx.fillStyle = '#3f3a34';
    [[0.75, 0.62], [0.75, -0.62], [-0.75, 0.62], [-0.75, -0.62]].forEach(function (o) {
      Iso.disc(ctx, v.x + hx * o[0] + px * o[1], v.y + hy * o[0] + py * o[1], z + 0.12, 0.2);
    });

    /* the substrate */
    var zc = z + 0.42;
    Iso.cylinder(ctx, { x: v.x, y: v.y, z: zc, r: 1.0, h: 0.16, color: '#8e949a' });
    zc += 0.16;

    /* one stratum per finished mask layer */
    var strata = Math.min(World.LAYER_MAX, s.layersDone);
    for (var i = 0; i < strata; i++) {
      Iso.cylinder(ctx, {
        x: v.x, y: v.y, z: zc, r: 1.0, h: 0.11,
        color: i % 2 ? '#a9b3bb' : '#bcc5cb'
      });
      zc += 0.11;
    }

    /* the film this lap is about to pattern */
    if (s.station && s.station !== 'done') {
      Iso.cylinder(ctx, { x: v.x, y: v.y, z: zc, r: 1.0, h: 0.1, color: '#c7ccc4' });
      zc += 0.1;
    }

    /* the resist, if there is any on the wafer right now. Height tracks the
       resist thickness control, scaled so 20-80 nm spans something visible. */
    if (s.resist !== 'none') {
      var rh = 0.08 + (s.resistThickNm / 80) * 0.22;
      var rc = s.resist === 'wet' ? '#8fc4bd'
        : s.resist === 'solid' ? '#79b3ad'
        : s.resist === 'exposed' ? '#9ab0d8'
        : '#6f9fb0';
      Iso.cylinder(ctx, { x: v.x, y: v.y, z: zc, r: 1.0, h: rh, color: rc });

      /* Once developed, the resist is a grating rather than a sheet. The bar
         width over the pitch is plan.cd / plan.litho.pitch — the number the
         model measured, not a chosen-looking ratio. */
      if (s.resist === 'developed' && plan) {
        var top = zc + rh;
        if (plan.printed && plan.litho.pitch > 0) {
          var duty = Math.max(0.06, Math.min(0.94, plan.cd / plan.litho.pitch));
          var NB = 7;
          for (var b = 0; b < NB; b++) {
            var off = (b / (NB - 1) - 0.5) * 1.7;
            var halfw = duty * (1.7 / (NB - 1)) * 0.5;
            Iso.orientedBox(ctx, {
              x: v.x + px * off, y: v.y + py * off, z: top,
              hx: hx, hy: hy, len: 1.55, wid: Math.max(0.05, halfw * 2), h: 0.07,
              color: '#3d4d63', edge: false
            });
          }
        } else {
          /* nothing resolved: a flat wash, which is the honest picture */
          ctx.fillStyle = Iso.rgba('#8a94a0', 0.55);
          Iso.disc(ctx, v.x, v.y, top + 0.01, 0.92);
        }
      }
    }

    /* the verdict ring, once the inspection has run this lap */
    if (s.inspectPass != null && s.resist === 'developed') {
      ctx.strokeStyle = s.inspectPass ? 'rgba(95,174,98,0.9)' : 'rgba(210,86,78,0.9)';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      var cp = P(v.x, v.y, zc + 0.4);
      ctx.ellipse(cp.x, cp.y, 1.16 * Iso.TW * 1.41421, 1.16 * Iso.TH * 1.41421, 0, 0, 6.2832);
      ctx.stroke();
    }
  }


  /* -------------------------------------------------------------- labels  */

  function drawLabels() {
    /* Screen space, but still dpr-scaled: cam.ox and cam.scale are in CSS
       pixels, so an identity transform would read them as device pixels and
       every plate would land at half its true position on a 2x display. */
    ctx.setTransform(cam.dpr, 0, 0, cam.dpr, 0, 0);
    ctx.textBaseline = 'middle';

    /* Measure every plate first, then place them, because placing needs to
       know what is already on screen. Highest priority is measured first and
       keeps its natural position; the rest give way. */
    labels.sort(function (a, b) { return (b.pri || 0) - (a.pri || 0); });

    var placed = [];
    var i;
    for (i = 0; i < labels.length; i++) {
      var L = labels[i];
      var p = P(L.x, L.y, L.z);
      L.ax = p.x * cam.scale + cam.ox;
      L.ay = p.y * cam.scale + cam.oy;

      /* Plates stay legible instead of shrinking with the town, so they are
         always somewhat oversized when zoomed out. */
      L.px = (L.size || 12) * Math.min(1.15, Math.max(0.92, cam.scale));
      ctx.font = (L.bold ? '600 ' : '') + L.px + 'px ' + fontOf(L);
      var wpx = ctx.measureText(L.text).width;
      var subw = L.sub ? ctx.measureText(L.sub).width * 0.85 : 0;
      L.boxW = Math.max(wpx, subw) + 16;
      L.boxH = L.sub ? L.px * 2.4 : L.px * 1.75;

      /* Because plates are oversized, one centred on its anchor swallows the
         landmark underneath it at low zoom. Sit it on its bottom edge instead,
         a constant gap above the anchor, which reads the same at every zoom. */
      L.sy = L.lift ? L.ay - L.lift - L.boxH / 2 : L.ay;

      /* Two plates on top of each other are worse than one plate slightly out
         of place, so nudge upward until this one is clear. Ten steps, then give
         up and draw it anyway — a stuck loop is worse than an overlap. */
      for (var tries = 0; tries < 10 && overlaps(L, placed); tries++) {
        L.sy -= L.boxH * 0.92;
      }
      placed.push(L);
    }

    for (i = 0; i < labels.length; i++) drawPlate(labels[i]);
  }

  function fontOf(L) {
    return L.mono
      ? 'ui-monospace, Menlo, Consolas, monospace'
      : '"Iowan Old Style", Palatino, "Palatino Linotype", Georgia, serif';
  }

  function overlaps(L, placed) {
    for (var i = 0; i < placed.length; i++) {
      var o = placed[i];
      if (Math.abs(L.ax - o.ax) < (L.boxW + o.boxW) / 2 + 2 &&
          Math.abs(L.sy - o.sy) < (L.boxH + o.boxH) / 2 + 2) return true;
    }
    return false;
  }

  function drawPlate(L) {
    var ax = L.ax, ay = L.ay, sy = L.sy, size = L.px;
    var boxW = L.boxW, boxH = L.boxH;
    ctx.textAlign = 'center';
    ctx.font = (L.bold ? '600 ' : '') + size + 'px ' + fontOf(L);

    /* A leader down to the anchor, so a plate that had to be nudged out of the
       way is still visibly attached to the thing it names. */
    if (L.lift) {
      ctx.strokeStyle = Iso.rgba(L.tint || '#6e6250', 0.6);
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(ax, sy + boxH / 2);
      ctx.lineTo(ax, ay);
      ctx.stroke();
      ctx.fillStyle = Iso.rgba(L.tint || '#6e6250', 0.85);
      ctx.beginPath();
      ctx.arc(ax, ay, 2.4, 0, 6.2832);
      ctx.fill();
    }

    /* a drop shadow lifts the plate off pale roofs and grass alike */
    ctx.fillStyle = 'rgba(96,84,66,0.26)';
    roundRect(ax - boxW / 2 + 1, sy - boxH / 2 + 2.5, boxW, boxH, 5);
    ctx.fill();

    /* Washed with the district's own colour rather than plain white, so a
       plate reads as belonging to the building it points at. */
    ctx.fillStyle = L.tint ? Iso.mix('#fffdf7', L.tint, 0.14) : '#fffdf7';
    roundRect(ax - boxW / 2, sy - boxH / 2, boxW, boxH, 5);
    ctx.fill();
    ctx.strokeStyle = Iso.rgba(L.tint || '#6e6250', 0.85);
    ctx.lineWidth = L.bold ? 1.7 : 1.2;
    roundRect(ax - boxW / 2, sy - boxH / 2, boxW, boxH, 5);
    ctx.stroke();

    ctx.fillStyle = L.color || '#3a352e';
    ctx.fillText(L.text, ax, sy + (L.sub ? -size * 0.42 : 0));
    if (L.sub) {
      ctx.font = (size * 0.85) + 'px ui-monospace, Menlo, Consolas, monospace';
      ctx.fillStyle = 'rgba(88,80,68,0.75)';
      ctx.fillText(L.sub, ax, sy + size * 0.62);
    }
  }

  function roundRect(x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  /* ---------------------------------------------------------------- draw  */

  /* Depth key. A box's visual depth is its near corner, not its origin, hence
     the half-footprint term; anything drawn from its centre uses x + y. */
  function key(o) { return o.x + o.y + ((o.w || 0) + (o.d || 0)) * 0.5; }

  function fmtSec(v) {
    if (v >= 60) return (v / 60).toFixed(1) + ' min';
    return Math.round(v) + ' s';
  }

  function draw(canvas, camera, time, activeDistrict, hoverDistrict) {
    ctx = canvas.getContext('2d');
    cam = camera;
    t = time;
    labels.length = 0;

    var w = canvas.width / cam.dpr, h = canvas.height / cam.dpr;
    ctx.setTransform(cam.dpr, 0, 0, cam.dpr, 0, 0);
    drawSky(w, h);

    ctx.setTransform(cam.scale * cam.dpr, 0, 0, cam.scale * cam.dpr,
                     cam.ox * cam.dpr, cam.oy * cam.dpr);

    drawGround();
    drawZones(activeDistrict);
    drawRoads();

    /* ---- one sorted pass over everything with a footprint ---- */
    var items = [];
    var i, s = Sim.state;

    for (i = 0; i < World.buildings.length; i++) {
      var b = World.buildings[i];
      if (b.kind && KIND[b.kind]) items.push({ k: b.x + b.y + (b.sortBias || 0), f: KIND[b.kind], a: b });
      else items.push({ k: key(b), f: null, a: b });
    }
    for (i = 0; i < World.props.length; i++) {
      var pr = World.props[i];
      items.push({ k: pr.x + pr.y, f: pr.kind === 'tree' ? drawTree : drawLamp, a: pr });
    }
    for (i = 0; i < Math.min(World.LAYER_MAX, s.layersDone); i++) {
      var cp = World.layerPos(i);
      items.push({ k: cp.x + cp.y, f: drawLayerSilo, a: i });
    }
    var v = Sim.vanPosition();
    items.push({ k: v.x + v.y + 0.2, f: drawWafer, a: v });

    items.sort(function (p, q) { return p.k - q.k; });
    for (i = 0; i < items.length; i++) {
      if (items[i].f) { items[i].f(items[i].a); continue; }
      var o = items[i].a;
      Iso.box(ctx, o);
      if (o.roof) {
        Iso.gableRoof(ctx, {
          x: o.x - 0.08, y: o.y - 0.08, z: o.z + o.h,
          w: o.w + 0.16, d: o.d + 0.16, h: o.roofH || 0.45, color: o.roof
        });
      } else if (o.rooftop) {
        drawRooftop(o);
      }
    }

    /* ---- district plates -------------------------------------------------
       Zoomed far out (where a phone starts) every plate at once is an
       unreadable pile, so show only the live one. */
    if (showLabels) {
      var declutter = cam.scale < 0.34;
      for (i = 0; i < World.districts.length; i++) {
        var d = World.districts[i];
        var isActive = d.id === activeDistrict || d.id === hoverDistrict;
        if (declutter && !isActive) continue;
        /* Once a station has done work, its plate carries the result. That is
           the number the reader came for, so it outranks the tagline. */
        var sub = isActive ? d.tag : null;
        if (s.booked && s.booked[d.id] != null) sub = fmtSec(s.booked[d.id]);
        /* The two plates that carry a physics result rather than a duration. */
        if (d.id === 'expose' && s.plan) {
          sub = 'k₁ ' + s.plan.k1.toFixed(3) + (s.plan.feasible ? '' : ' · below 0.25');
        }
        if (d.id === 'develop' && s.plan && s.booked && s.booked.develop != null) {
          sub = s.plan.printed ? Litho.fmtNm(s.plan.cd) + ' CD' : 'nothing printed';
        }
        if (d.id === 'metrology' && s.layersDone) {
          sub = (sub ? sub + ' · ' : '') + s.layersDone + ' layer' + (s.layersDone === 1 ? '' : 's');
        }
        labels.push({
          x: d.x, y: d.y, z: 0, lift: isActive ? 34 : 26,
          text: d.name, sub: sub,
          color: isActive ? d.color : '#3d3831',
          tint: d.color,
          size: isActive ? 16.5 : 14, bold: isActive,
          pri: isActive ? 2 : 1
        });
      }
    }

    /* The running total, riding above the van. Highest priority: it is the one
       number that changes every frame, so it keeps its place and the static
       plates move out of its way. */
    if (s.running) {
      var carrying = s.resist === 'none'
        ? (s.patterned ? 'film patterned' : 'bare film')
        : 'resist: ' + s.resist;
      labels.push({
        x: v.x, y: v.y, z: (v.z || 0) + 2.4, lift: 8,
        text: 'layer ' + s.layer + '/' + s.maxLayers,
        sub: carrying + (s.reworks ? ' · rework ' + s.reworks : ''),
        color: '#3d3831', tint: '#8a8272', size: 14, bold: true, mono: true,
        pri: 3
      });
    }

    drawLabels();
  }

  global.Renderer = {
    draw: draw,
    setLabels: function (v) { showLabels = v; }
  };
})(window);
