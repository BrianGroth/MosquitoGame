"use strict";
(function () {
  var storage = null;
  try {
    storage = window.localStorage;
  } catch (e) {}
  var profile = Picnic.create(storage),
    settings = profile.data.settings;
  var audio = Picnic.audio(settings);

  /* =========================================================================
   Lorie's Mosquito Squashing Game
   Canvas 2D. Local assets. No dependencies. Portrait mobile first.
   ========================================================================= */

  // ---------------------------------------------------------------- constants
  var TOTAL_LEVELS = Picnic.STAGES.length;
  var MAX_HEALTH = 5;
  var QUICK_SECONDS = 45;
  var QUICK_BITE_PENALTY = 15;
  var quickRecords = Picnic.quickRecords(storage);
  var quick = null;
  var HIT_RADIUS = 34; // CSS px -> 68px touch diameter, well over the 44pt minimum

  var SCENES = [
    { key: "amsterdam", name: "Amsterdam Canal" },
    { key: "lakefront", name: "Minnesota Lakefront" },
    { key: "campground", name: "Campground" },
    { key: "treehouse", name: "Treehouse" },
  ];

  // The campaign starts at the former Stage 3 difficulty, then keeps climbing.
  function levelConfig(L) {
    return Picnic.stageConfig(L, settings.assist);
  }

  // ---------------------------------------------------------------- elements
  var canvas = document.getElementById("game");
  var ctx = canvas.getContext("2d");
  var overlay = document.getElementById("overlay");
  var card = document.getElementById("card");
  var elScore = document.getElementById("score");
  var elLvl = document.getElementById("lvlNum");
  var elScene = document.getElementById("sceneName");
  var elHealth = document.getElementById("health");
  var elProg = document.getElementById("prog");

  // ---------------------------------------------------------------- state
  var W = 0,
    H = 0,
    dpr = 1;
  var bg = document.createElement("canvas"); // cached scene painting
  var bgCtx = bg.getContext("2d");
  var bgKey = "";

  var state = "title"; // title | playing | levelclear | gameover | win | paused
  var level = 1,
    score = 0,
    health = MAX_HEALTH;
  var sceneIdx = 0; // campaign location, selected by the active stage
  var squashed = 0,
    combo = 0,
    bestCombo = 0,
    totalSquashed = 0,
    bitesTaken = 0;
  var friendliesHurt = 0,
    webKills = 0,
    websSpun = 0;
  var cfg = levelConfig(1);
  var mosquitoes = [],
    friendlies = [],
    webs = [],
    fx = [];
  var spawnTimer = 0,
    swarmTimer = 0,
    friendlyTimer = 0;
  var armFlash = 0,
    shake = 0,
    sceneFade = 0,
    swarmBanner = 0,
    pendingClear = false;
  var lastT = 0,
    rafId = 0;

  /* One finger does two jobs: a tap squashes, a drawn loop lassos a spider.
   They are told apart by how far the finger travelled. */
  var gesture = { active: false, moved: 0, pts: [], consumed: false };

  /* The forearm rests across the lower play area: the thing being bitten.
   Its bite zone is deliberately held well clear of the bottom edge, because
   iOS Safari's toolbar chrome swallows touches in the last ~60px. */
  var arm = {
    x: 0,
    y: 0,
    w: 0,
    h: 0,
    biteX: 0,
    biteY: 0,
    biteRX: 0,
    biteRY: 0,
  };

  // ---------------------------------------------------------------- sizing
  var stageEl = document.getElementById("stage");

  function resize() {
    var r = stageEl.getBoundingClientRect();
    var nw = Math.max(1, Math.round(r.width || stageEl.clientWidth));
    var nh = Math.max(1, Math.round(r.height || stageEl.clientHeight));
    if (nw === W && nh === H && canvas.width > 1) return;

    W = nw;
    H = nh;
    dpr = Math.min(window.devicePixelRatio || 1, 3);

    canvas.width = Math.round(W * dpr);
    canvas.height = Math.round(H * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    bg.width = canvas.width;
    bg.height = canvas.height;

    /* A forearm entering from the left and ending in a hand on the right. It used
     to be a full-width slab, which in the campground read as a fallen log; the
     taper and the hand are what make it legible as an arm. */
    arm.h = Math.min(44, H * 0.06); // half-thickness at the elbow
    arm.x = W / 2;
    arm.y = H - Math.max(130, H * 0.175); // centreline, always clear of the edge
    arm.w = W;
    arm.wristX = W * 0.6; // local x where the hand starts

    arm.biteX = W * 0.3;
    arm.biteY = arm.y - arm.h * 0.05;
    arm.biteRX = W * 0.23;
    arm.biteRY = arm.h * 0.55;

    bgKey = ""; // force a scene repaint at the new size
    if (state !== "playing") draw(); // keep the frozen frame correct
  }
  window.addEventListener("resize", resize);
  window.addEventListener("orientationchange", function () {
    setTimeout(resize, 260);
  });

  /* getBoundingClientRect can legitimately read 0 during first layout (and Safari
   re-lays-out when the URL bar collapses). Observe the stage instead of trusting
   one measurement, and keep a cheap per-frame check as the final backstop. */
  if (window.ResizeObserver) {
    try {
      new ResizeObserver(resize).observe(stageEl);
    } catch (e) {
      /* older Safari */
    }
  }
  window.addEventListener("load", resize);
  window.addEventListener("pageshow", resize);
  setTimeout(resize, 0);
  setTimeout(resize, 250);

  // ================================================================= SCENES
  /* Later chapters revisit canal and lakeside scenes in evening light. */
  function isDusk() {
    return level > 4;
  }

  function paintScene() {
    var idx = sceneIdx;
    var dusk = isDusk();
    var key = idx + (dusk ? "d" : "l") + "x" + W + "x" + H;
    if (key === bgKey) return;
    bgKey = key;

    var g = bgCtx;
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, W, H);

    if (idx === 0) sceneAmsterdam(g, dusk);
    else if (idx === 1) sceneLakefront(g, dusk);
    else if (idx === 2) sceneCampground(g, dusk);
    else sceneTreehouse(g, dusk);

    // The campground is already a night scene; washing it again just makes mud,
    // so it gets a colder pre-dawn tint on the second pass instead.
    if (dusk) idx === 2 ? midnightWash(g) : duskWash(g);
  }

  function grad(g, x0, y0, x1, y1, stops) {
    var lg = g.createLinearGradient(x0, y0, x1, y1);
    for (var i = 0; i < stops.length; i++)
      lg.addColorStop(stops[i][0], stops[i][1]);
    return lg;
  }
  function duskWash(g) {
    // Kept deliberately light: a heavy multiply crushes every scene to black
    // and the mosquitoes stop reading against it.
    g.save();
    g.globalCompositeOperation = "multiply";
    g.globalAlpha = 0.62;
    g.fillStyle = grad(g, 0, 0, 0, H, [
      [0, "#7d72b8"],
      [0.55, "#a294c2"],
      [1, "#8177a8"],
    ]);
    g.fillRect(0, 0, W, H);
    g.restore();

    // warm band on the horizon, where the sun just went down
    g.save();
    g.globalCompositeOperation = "lighter";
    g.fillStyle = grad(g, 0, H * 0.3, 0, H * 0.66, [
      [0, "rgba(255,150,60,0)"],
      [0.55, "rgba(255,150,60,.16)"],
      [1, "rgba(255,120,50,0)"],
    ]);
    g.fillRect(0, H * 0.3, W, H * 0.36);
    g.restore();

    starfield(g, 44, H * 0.32);
  }

  /* The campground is the one scene the player sees twice with identical
   geometry, so its second pass has to shift hard — a cold blue pre-dawn with
   a band of first light on the horizon, not just a slightly darker night. */
  function midnightWash(g) {
    g.save();
    g.globalCompositeOperation = "multiply";
    g.globalAlpha = 0.72;
    g.fillStyle = grad(g, 0, 0, 0, H, [
      [0, "#3550a8"],
      [0.5, "#4a6ec0"],
      [1, "#2f4a86"],
    ]);
    g.fillRect(0, 0, W, H);
    g.restore();

    // first light along the treeline
    g.save();
    g.globalCompositeOperation = "lighter";
    g.fillStyle = grad(g, 0, H * 0.34, 0, H * 0.62, [
      [0, "rgba(120,150,255,0)"],
      [0.7, "rgba(150,175,255,.30)"],
      [1, "rgba(255,190,140,.16)"],
    ]);
    g.fillRect(0, H * 0.34, W, H * 0.28);
    g.restore();

    starfield(g, 26, H * 0.24);
  }

  function starfield(g, n, maxY) {
    g.fillStyle = "rgba(255,255,235,0.9)";
    for (var i = 0; i < n; i++) {
      var x = (i * 97.3) % W,
        y = (i * 53.7) % maxY;
      var s = i % 3 === 0 ? 1.6 : 1.0;
      g.globalAlpha = 0.35 + (i % 5) * 0.13;
      g.fillRect(x, y, s, s);
    }
    g.globalAlpha = 1;
  }

  /* ---- 1. Amsterdam: canal, gabled row houses, bridge, bike ---- */
  function sceneAmsterdam(g, dusk) {
    g.fillStyle = grad(g, 0, 0, 0, H, [
      [0, "#9fc3dd"],
      [0.45, "#cfdfe8"],
      [0.62, "#e7e2d6"],
    ]);
    g.fillRect(0, 0, W, H);

    // soft clouds
    g.fillStyle = "rgba(255,255,255,.55)";
    for (var c = 0; c < 5; c++) {
      var cx = (c * 151) % W,
        cy = H * 0.06 + (c % 3) * H * 0.05,
        rr = W * 0.1 + (c % 2) * W * 0.05;
      g.beginPath();
      g.arc(cx, cy, rr * 0.6, 0, 6.284);
      g.arc(cx + rr * 0.5, cy + 4, rr * 0.45, 0, 6.284);
      g.arc(cx - rr * 0.5, cy + 6, rr * 0.4, 0, 6.284);
      g.fill();
    }

    var quayY = H * 0.62; // top of the quay wall / base of the houses
    var elmY = quayY;

    /* Amsterdam canal houses: narrow, tall-ish but not skyscrapers, packed
     shoulder to shoulder, each topped with a stepped or bell gable. The gable
     is the whole silhouette, so it is drawn large relative to the facade. */
    var palette = [
      "#8c4f3e",
      "#a2604a",
      "#6a4535",
      "#b4795a",
      "#7a4a39",
      "#9c6650",
      "#5c3f31",
      "#8f5643",
      "#a97253",
    ];
    var x = -12,
      i = 0;
    while (x < W + 16) {
      var bw = 30 + ((i * 11) % 20); // 30-49px wide: narrow plots
      var bh = H * 0.155 + ((i * 23) % (H * 0.075));
      var top = quayY - bh;

      g.fillStyle = palette[i % palette.length];
      g.fillRect(x, top, bw, bh);

      // gable
      var gh = 16 + ((i * 7) % 10);
      g.beginPath();
      if (i % 3 === 0) {
        // stepped gable
        var steps = 3,
          sw = bw / (steps * 2 + 1);
        g.moveTo(x, top);
        for (var s2 = 0; s2 < steps; s2++) {
          g.lineTo(x + s2 * sw, top - (gh * (s2 + 1)) / steps);
          g.lineTo(x + (s2 + 1) * sw, top - (gh * (s2 + 1)) / steps);
        }
        g.lineTo(x + bw - steps * sw, top - gh);
        for (var s3 = steps - 1; s3 >= 0; s3--) {
          g.lineTo(x + bw - s3 * sw, top - (gh * (s3 + 1)) / steps);
          g.lineTo(x + bw - s3 * sw, top - (gh * s3) / steps);
        }
        g.lineTo(x + bw, top);
      } else if (i % 3 === 1) {
        // bell gable
        g.moveTo(x, top);
        g.quadraticCurveTo(
          x + bw * 0.04,
          top - gh * 0.55,
          x + bw * 0.3,
          top - gh * 0.72,
        );
        g.quadraticCurveTo(
          x + bw * 0.5,
          top - gh * 1.25,
          x + bw * 0.7,
          top - gh * 0.72,
        );
        g.quadraticCurveTo(x + bw * 0.96, top - gh * 0.55, x + bw, top);
      } else {
        // neck / spout gable
        g.moveTo(x, top);
        g.lineTo(x, top - gh * 0.45);
        g.lineTo(x + bw * 0.28, top - gh * 0.45);
        g.lineTo(x + bw * 0.28, top - gh);
        g.lineTo(x + bw * 0.72, top - gh);
        g.lineTo(x + bw * 0.72, top - gh * 0.45);
        g.lineTo(x + bw, top - gh * 0.45);
        g.lineTo(x + bw, top);
      }
      g.closePath();
      g.fill();

      // white sandstone trim along the gable, very Dutch
      g.strokeStyle = "rgba(246,240,230,.75)";
      g.lineWidth = 1.6;
      g.stroke();

      // hoisting beam poking out of the gable peak
      g.strokeStyle = "#2f2620";
      g.lineWidth = 2;
      g.beginPath();
      g.moveTo(x + bw * 0.5, top - gh * 0.55);
      g.lineTo(x + bw * 0.5, top - gh * 0.95);
      g.stroke();

      // tall narrow windows, two per floor
      var lit = dusk;
      for (var wy = top + 9; wy < quayY - 26; wy += 20) {
        for (var col = 0; col < 2; col++) {
          var wx = x + bw * (col ? 0.56 : 0.16);
          var ww = bw * 0.28;
          g.fillStyle =
            lit && (i + col + Math.floor(wy)) % 3 !== 0
              ? "rgba(255,206,120,.95)"
              : "rgba(214,228,238,.88)";
          g.fillRect(wx, wy, ww, 13);
          g.fillStyle = "rgba(60,40,30,.45)";
          g.fillRect(wx, wy + 6, ww, 1);
          g.fillRect(wx + ww / 2 - 0.5, wy, 1, 13);
        }
      }
      // door
      g.fillStyle = "rgba(48,32,24,.85)";
      g.fillRect(x + bw * 0.34, quayY - 22, bw * 0.32, 22);

      g.fillStyle = "rgba(0,0,0,.18)";
      g.fillRect(x + bw - 1.5, top - 4, 1.5, bh + 4); // seam between plots
      x += bw;
      i++;
    }

    // elm trees along the quay
    for (var tI = 0; tI < 3; tI++) {
      var tx = W * (0.14 + tI * 0.34);
      g.strokeStyle = "#4a382a";
      g.lineWidth = 5;
      g.lineCap = "round";
      g.beginPath();
      g.moveTo(tx, elmY);
      g.lineTo(tx, elmY - 44);
      g.stroke();
      g.fillStyle = "rgba(74,110,62,.92)";
      g.beginPath();
      g.arc(tx, elmY - 56, 19, 0, 6.284);
      g.fill();
      g.beginPath();
      g.arc(tx - 13, elmY - 47, 13, 0, 6.284);
      g.fill();
      g.beginPath();
      g.arc(tx + 13, elmY - 48, 12, 0, 6.284);
      g.fill();
    }

    // quay wall
    g.fillStyle = "#5a4b3e";
    g.fillRect(0, quayY, W, 12);
    g.fillStyle = "rgba(0,0,0,.22)";
    g.fillRect(0, quayY + 10, W, 3);

    // canal water
    var waterTop = quayY + 12;
    var waterFill = grad(g, 0, waterTop, 0, H, [
      [0, "#3d6c78"],
      [0.5, "#2c5665"],
      [1, "#1d3c48"],
    ]);
    g.fillStyle = waterFill;
    g.fillRect(0, waterTop, W, H - waterTop);

    // wobbly reflections of the houses
    g.save();
    g.globalAlpha = 0.16;
    for (var rf = 0; rf < 22; rf++) {
      g.fillStyle = palette[rf % palette.length];
      g.fillRect((rf * 31) % W, waterTop + (rf % 7) * 9, 22, 6);
    }
    g.restore();
    g.globalAlpha = 0.15;
    g.fillStyle = "#fff";
    for (var r = 0; r < 14; r++) {
      var ry = waterTop + 10 + r * ((H - waterTop) / 15);
      g.fillRect(((r * 61) % W) - 30, ry, 55 + (r % 4) * 26, 2);
    }
    g.globalAlpha = 1;

    /* Arched bridge crossing the canal just below the quay. The arch opening is
     re-filled with the very same water gradient object, so the hole lines up
     with the canal exactly instead of being a pasted-on patch. */
    var bx0 = -8,
      bx1 = W * 0.66;
    var bTop = waterTop + 2,
      bBot = waterTop + 30;
    var springY = bBot,
      archH = 19;

    g.fillStyle = "#8a7663";
    g.fillRect(bx0, bTop, bx1 - bx0, bBot - bTop);

    g.fillStyle = waterFill; // punch the arch through
    g.beginPath();
    g.moveTo(bx0 + 16, springY);
    g.quadraticCurveTo(
      (bx0 + bx1) / 2,
      springY - archH * 2.1,
      bx1 - 16,
      springY,
    );
    g.closePath();
    g.fill();

    g.fillStyle = "rgba(0,0,0,.16)"; // shaded underside of the arch
    g.beginPath();
    g.moveTo(bx0 + 16, springY);
    g.quadraticCurveTo(
      (bx0 + bx1) / 2,
      springY - archH * 2.1,
      bx1 - 16,
      springY,
    );
    g.lineTo(bx1 - 20, springY);
    g.quadraticCurveTo(
      (bx0 + bx1) / 2,
      springY - archH * 1.7,
      bx0 + 20,
      springY,
    );
    g.closePath();
    g.fill();

    // deck cap and railing
    g.fillStyle = "#9c876f";
    g.fillRect(bx0, bTop, bx1 - bx0, 5);
    g.strokeStyle = "#6a5a4a";
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(bx0, bTop - 13);
    g.lineTo(bx1, bTop - 13);
    g.stroke();
    for (var bp = 0; bp < 10; bp++) {
      var bpx = bx0 + (bx1 - bx0) * (bp / 9);
      g.beginPath();
      g.moveTo(bpx, bTop - 13);
      g.lineTo(bpx, bTop);
      g.stroke();
    }

    // bicycle leaning on the quay railing
    bike(g, W * 0.86, quayY, 26, "#22201e");
  }
  function bike(g, cx, baseY, R, col) {
    g.strokeStyle = col;
    g.lineWidth = 2.4;
    g.lineCap = "round";
    g.beginPath();
    g.arc(cx - R * 0.8, baseY - R * 0.5, R * 0.5, 0, 6.284);
    g.stroke();
    g.beginPath();
    g.arc(cx + R * 0.8, baseY - R * 0.5, R * 0.5, 0, 6.284);
    g.stroke();
    g.beginPath();
    g.moveTo(cx - R * 0.8, baseY - R * 0.5);
    g.lineTo(cx - R * 0.1, baseY - R * 1.15);
    g.lineTo(cx + R * 0.55, baseY - R * 1.15);
    g.lineTo(cx + R * 0.8, baseY - R * 0.5);
    g.moveTo(cx - R * 0.1, baseY - R * 1.15);
    g.lineTo(cx + R * 0.15, baseY - R * 0.5);
    g.moveTo(cx + R * 0.55, baseY - R * 1.15);
    g.lineTo(cx + R * 0.62, baseY - R * 1.5);
    g.moveTo(cx - R * 0.1, baseY - R * 1.15);
    g.lineTo(cx - R * 0.35, baseY - R * 1.45);
    g.stroke();
  }

  /* ---- 2. Minnesota lakefront: pines, lake, dock, loon, cattails ---- */
  function sceneLakefront(g, dusk) {
    var horizon = H * 0.44;
    g.fillStyle = grad(g, 0, 0, 0, horizon, [
      [0, "#5aa7d8"],
      [0.6, "#a8d3ea"],
      [1, "#e6d9b8"],
    ]);
    g.fillRect(0, 0, W, horizon);

    // far treeline of pines
    var baseY = horizon;
    for (var pass = 0; pass < 2; pass++) {
      var col = pass === 0 ? "#22503f" : "#173b2f";
      var yOff = pass === 0 ? -6 : 0;
      g.fillStyle = col;
      for (var t = -1; t * 26 < W + 30; t++) {
        var px = t * 26 + (pass ? 13 : 0);
        var ph = 34 + ((t * 17 + pass * 7) % 30);
        g.beginPath();
        g.moveTo(px, baseY + yOff);
        g.lineTo(px + 13, baseY + yOff - ph);
        g.lineTo(px + 26, baseY + yOff);
        g.closePath();
        g.fill();
      }
    }

    // lake
    g.fillStyle = grad(g, 0, horizon, 0, H, [
      [0, "#2e6f8f"],
      [0.45, "#245a78"],
      [1, "#12384f"],
    ]);
    g.fillRect(0, horizon, W, H - horizon);
    g.globalAlpha = 0.2;
    g.fillStyle = "#dff2ff";
    for (var s = 0; s < 22; s++) {
      var sy = horizon + 8 + s * ((H - horizon) / 23);
      g.fillRect(((s * 73) % W) - 40, sy, 50 + (s % 5) * 30, 2);
    }
    g.globalAlpha = 1;

    // sun glint column
    g.globalAlpha = 0.13;
    g.fillStyle = "#ffe9b0";
    g.fillRect(W * 0.6, horizon, W * 0.12, H - horizon);
    g.globalAlpha = 1;

    // wooden dock running toward the viewer
    var dTop = horizon + 14,
      dBot = H * 0.88;
    g.fillStyle = "#7d5c3c";
    g.beginPath();
    g.moveTo(W * 0.16, dBot);
    g.lineTo(W * 0.34, dTop);
    g.lineTo(W * 0.5, dTop);
    g.lineTo(W * 0.52, dBot);
    g.closePath();
    g.fill();
    g.strokeStyle = "rgba(0,0,0,.22)";
    g.lineWidth = 1.6;
    for (var k = 0; k < 9; k++) {
      var f = k / 9,
        yy = dTop + (dBot - dTop) * f;
      g.beginPath();
      g.moveTo(W * 0.34 - W * 0.18 * f, yy);
      g.lineTo(W * 0.5 + W * 0.02 * f, yy);
      g.stroke();
    }
    g.fillStyle = "#5b4028";
    g.fillRect(W * 0.31, dTop + 8, 5, 26);
    g.fillRect(W * 0.24, dTop + (dBot - dTop) * 0.45, 6, 34);

    // loon on the water — the neck matters, or the head reads as a stray blob
    g.fillStyle = "#101418";
    g.beginPath();
    g.ellipse(W * 0.76, horizon + H * 0.1, 15, 6, 0, 0, 6.284);
    g.fill();
    g.strokeStyle = "#101418";
    g.lineWidth = 5;
    g.lineCap = "round";
    g.beginPath();
    g.moveTo(W * 0.795, horizon + H * 0.097);
    g.quadraticCurveTo(
      W * 0.825,
      horizon + H * 0.092,
      W * 0.828,
      horizon + H * 0.078,
    );
    g.stroke();
    g.beginPath();
    g.ellipse(W * 0.83, horizon + H * 0.073, 5.5, 6, 0, 0, 6.284);
    g.fill();
    g.beginPath();
    g.moveTo(W * 0.855, horizon + H * 0.071);
    g.lineTo(W * 0.888, horizon + H * 0.077);
    g.lineTo(W * 0.855, horizon + H * 0.083);
    g.closePath();
    g.fill();

    // cattails in the foreground
    cattail(g, W * 0.06, H * 0.99, 66);
    cattail(g, W * 0.14, H * 0.99, 50);
    cattail(g, W * 0.92, H * 0.99, 74);
  }
  function cattail(g, x, y, h) {
    g.strokeStyle = "#3f6b3a";
    g.lineWidth = 2.4;
    g.lineCap = "round";
    g.beginPath();
    g.moveTo(x, y);
    g.quadraticCurveTo(x - 5, y - h * 0.6, x - 2, y - h);
    g.stroke();
    g.fillStyle = "#5a3a22";
    g.beginPath();
    g.ellipse(x - 2, y - h - 6, 4.2, 10, 0, 0, 6.284);
    g.fill();
    g.strokeStyle = "#4b7d44";
    g.lineWidth = 3;
    g.beginPath();
    g.moveTo(x, y);
    g.quadraticCurveTo(x + 16, y - h * 0.55, x + 6, y - h * 0.85);
    g.stroke();
  }

  /* ---- 3. Campground: night forest, tent, campfire, stumps ---- */
  function sceneCampground(g, dusk) {
    g.fillStyle = grad(g, 0, 0, 0, H, [
      [0, "#16283b"],
      [0.42, "#22414a"],
      [0.66, "#2c4038"],
      [1, "#1c2a20"],
    ]);
    g.fillRect(0, 0, W, H);

    // stars (always — it is a night scene)
    g.fillStyle = "rgba(255,255,240,.9)";
    for (var i = 0; i < 70; i++) {
      var sx = (i * 83.1) % W,
        sy = (i * 41.3) % (H * 0.42);
      g.globalAlpha = 0.25 + (i % 6) * 0.12;
      g.fillRect(sx, sy, i % 4 === 0 ? 1.8 : 1, i % 4 === 0 ? 1.8 : 1);
    }
    g.globalAlpha = 1;

    // moon — crossed the sky by the second visit
    var moonX = dusk ? W * 0.2 : W * 0.78;
    // soft halo: a flat disc at 13% read as a hard grey ring against the sky
    var halo = g.createRadialGradient(moonX, H * 0.11, 18, moonX, H * 0.11, 52);
    halo.addColorStop(0, "rgba(255,250,225,.22)");
    halo.addColorStop(1, "rgba(255,250,225,0)");
    g.fillStyle = halo;
    g.beginPath();
    g.arc(moonX, H * 0.11, 52, 0, 6.284);
    g.fill();
    g.fillStyle = "rgba(255,250,225,.92)";
    g.beginPath();
    g.arc(moonX, H * 0.11, 20, 0, 6.284);
    g.fill();

    // dense pine wall
    var groundY = H * 0.6;
    for (var pass = 0; pass < 2; pass++) {
      g.fillStyle = pass === 0 ? "#12291f" : "#0b1c16";
      for (var t = -1; t * 22 < W + 26; t++) {
        var px = t * 22 + (pass ? 11 : 0);
        var ph = 52 + ((t * 23 + pass * 11) % 64);
        g.beginPath();
        g.moveTo(px, groundY + (pass ? 4 : 0));
        g.lineTo(px + 11, groundY - ph);
        g.lineTo(px + 22, groundY + (pass ? 4 : 0));
        g.closePath();
        g.fill();
      }
    }

    // ground
    g.fillStyle = grad(g, 0, groundY, 0, H, [
      [0, "#2e3a26"],
      [1, "#1a2318"],
    ]);
    g.fillRect(0, groundY, W, H - groundY);

    // tent
    var tx = W * 0.22,
      ty = groundY + H * 0.13,
      tw = W * 0.34,
      th = H * 0.13;
    g.fillStyle = "#b8523f";
    g.beginPath();
    g.moveTo(tx - tw / 2, ty);
    g.lineTo(tx, ty - th);
    g.lineTo(tx + tw / 2, ty);
    g.closePath();
    g.fill();
    g.fillStyle = "#2a1512";
    g.beginPath();
    g.moveTo(tx - tw * 0.16, ty);
    g.lineTo(tx, ty - th * 0.78);
    g.lineTo(tx + tw * 0.16, ty);
    g.closePath();
    g.fill();
    g.strokeStyle = "#8c3a2b";
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(tx, ty - th);
    g.lineTo(tx + tw * 0.42, ty - th * 0.15);
    g.stroke();

    // campfire + glow — burned down to embers on the second visit
    var fire = dusk ? 0.42 : 1;
    var fx0 = W * 0.7,
      fy0 = groundY + H * 0.17;
    var rg = g.createRadialGradient(fx0, fy0, 4, fx0, fy0, W * 0.4);
    rg.addColorStop(0, "rgba(255,168,64," + 0.5 * fire + ")");
    rg.addColorStop(0.5, "rgba(255,120,40," + 0.14 * fire + ")");
    rg.addColorStop(1, "rgba(255,120,40,0)");
    g.fillStyle = rg;
    g.beginPath();
    g.arc(fx0, fy0, W * 0.4, 0, 6.284);
    g.fill();
    g.strokeStyle = "#4b3524";
    g.lineWidth = 5;
    g.lineCap = "round";
    g.beginPath();
    g.moveTo(fx0 - 20, fy0 + 4);
    g.lineTo(fx0 + 16, fy0 - 6);
    g.stroke();
    g.beginPath();
    g.moveTo(fx0 + 20, fy0 + 4);
    g.lineTo(fx0 - 14, fy0 - 6);
    g.stroke();
    g.fillStyle = "#ffb03a";
    g.beginPath();
    g.moveTo(fx0 - 13 * fire, fy0);
    g.quadraticCurveTo(
      fx0 - 5 * fire,
      fy0 - 24 * fire,
      fx0 + 1,
      fy0 - 34 * fire,
    );
    g.quadraticCurveTo(fx0 + 9 * fire, fy0 - 18 * fire, fx0 + 13 * fire, fy0);
    g.closePath();
    g.fill();
    g.fillStyle = "#ffe27a";
    g.beginPath();
    g.moveTo(fx0 - 6 * fire, fy0);
    g.quadraticCurveTo(
      fx0 - 2 * fire,
      fy0 - 14 * fire,
      fx0 + 1,
      fy0 - 21 * fire,
    );
    g.quadraticCurveTo(fx0 + 6 * fire, fy0 - 11 * fire, fx0 + 7 * fire, fy0);
    g.closePath();
    g.fill();

    // stumps
    g.fillStyle = "#4a3728";
    g.fillRect(W * 0.86, fy0 - 8, 26, 22);
    g.fillStyle = "#66513c";
    g.beginPath();
    g.ellipse(W * 0.86 + 13, fy0 - 8, 13, 5, 0, 0, 6.284);
    g.fill();
  }

  /* ---- 4. Treehouse: canopy, trunk, plank deck, rope ladder ---- */
  function sceneTreehouse(g, dusk) {
    g.fillStyle = grad(g, 0, 0, 0, H, [
      [0, "#c9e6a8"],
      [0.35, "#8fc47a"],
      [0.75, "#4b8a55"],
      [1, "#2c5a3c"],
    ]);
    g.fillRect(0, 0, W, H);

    // shafts of light
    g.save();
    g.globalAlpha = 0.16;
    g.fillStyle = "#fffbd0";
    for (var b = 0; b < 4; b++) {
      g.beginPath();
      g.moveTo(W * (0.12 + b * 0.22), 0);
      g.lineTo(W * (0.24 + b * 0.22), 0);
      g.lineTo(W * (0.42 + b * 0.22), H * 0.72);
      g.lineTo(W * (0.2 + b * 0.22), H * 0.72);
      g.closePath();
      g.fill();
    }
    g.restore();

    /* Leaf canopy. Evenly spaced ellipses stacked into visible corrugated
     stripes, so positions and sizes are jittered by a cheap hash instead. */
    function hash(i) {
      var s = Math.sin(i * 12.9898) * 43758.5453;
      return s - Math.floor(s);
    }
    var leafCols = ["#25563a", "#2f6b3d", "#3d8049", "#569a56"];
    for (var layer = 0; layer < 4; layer++) {
      g.fillStyle = leafCols[layer];
      var yBase = H * (0.035 + layer * 0.048);
      for (var n = 0; n < 14; n++) {
        var seed = layer * 31 + n;
        var lx = -30 + (n + hash(seed) * 0.9) * ((W + 70) / 13);
        var ly = yBase + hash(seed + 7) * H * 0.045;
        var rx = 26 + hash(seed + 13) * 20;
        g.beginPath();
        g.ellipse(
          lx,
          ly,
          rx,
          rx * (0.48 + hash(seed + 3) * 0.2),
          (hash(seed + 5) - 0.5) * 1.5,
          0,
          6.284,
        );
        g.fill();
        // a smaller clump tucked under each, to break the outline
        g.beginPath();
        g.ellipse(
          lx + (hash(seed + 9) - 0.5) * 38,
          ly + 14 + hash(seed + 11) * 12,
          rx * 0.55,
          rx * 0.32,
          (hash(seed + 17) - 0.5) * 1.2,
          0,
          6.284,
        );
        g.fill();
      }
    }

    // trunk on the right
    var trunkX = W * 0.78,
      trunkW = W * 0.2;
    g.fillStyle = "#6b4a2f";
    g.fillRect(trunkX, 0, trunkW, H * 0.9);
    // bark: irregular grooves rather than even pinstripes
    g.strokeStyle = "rgba(0,0,0,.22)";
    g.lineCap = "round";
    for (var v = 0; v < 9; v++) {
      var bx = trunkX + 4 + hash(v * 5.5) * (trunkW - 8);
      g.lineWidth = 1.5 + hash(v * 3.1) * 2.5;
      g.beginPath();
      g.moveTo(bx, 0);
      g.bezierCurveTo(
        bx + (hash(v) - 0.5) * 10,
        H * 0.3,
        bx + (hash(v + 2) - 0.5) * 12,
        H * 0.6,
        bx + (hash(v + 4) - 0.5) * 8,
        H * 0.9,
      );
      g.stroke();
    }
    g.fillStyle = "#5a3d26";
    g.beginPath();
    g.ellipse(trunkX + trunkW * 0.45, H * 0.3, 13, 20, 0, 0, 6.284);
    g.fill();
    g.fillStyle = "rgba(255,255,255,.07)";
    g.fillRect(trunkX, 0, trunkW * 0.22, H * 0.9); // light down one side

    // branch to the left
    g.strokeStyle = "#6b4a2f";
    g.lineWidth = 15;
    g.lineCap = "round";
    g.beginPath();
    g.moveTo(trunkX + 4, H * 0.22);
    g.quadraticCurveTo(W * 0.42, H * 0.17, W * 0.06, H * 0.27);
    g.stroke();

    /* Vines hanging into the middle of the frame. Without them the play area is
     a flat green void — these give the eye something to read depth against
     without cluttering the space the mosquitoes fly in. */
    var vines = [
      [W * 0.1, H * 0.26, H * 0.3],
      [W * 0.3, H * 0.21, H * 0.44],
      [W * 0.52, H * 0.19, H * 0.26],
      [W * 0.66, H * 0.16, H * 0.36],
    ];
    for (var vi = 0; vi < vines.length; vi++) {
      var vx = vines[vi][0],
        vy = vines[vi][1],
        vlen = vines[vi][2];
      var sway = (hash(vi * 7) - 0.5) * 26;
      g.strokeStyle = "rgba(58,105,58,.55)";
      g.lineWidth = 2.4;
      g.beginPath();
      g.moveTo(vx, vy);
      g.quadraticCurveTo(
        vx + sway,
        vy + vlen * 0.55,
        vx + sway * 0.6,
        vy + vlen,
      );
      g.stroke();
      // leaves along the vine
      g.fillStyle = "rgba(70,128,66,.72)";
      for (var lf = 1; lf <= 4; lf++) {
        var t = lf / 5;
        var px2 = vx + sway * (2 * t * (1 - t)) + sway * 0.6 * t * t;
        var py2 = vy + vlen * t;
        g.beginPath();
        g.ellipse(
          px2 + (lf % 2 ? 9 : -9),
          py2,
          9,
          4.5,
          lf % 2 ? 0.5 : -0.5,
          0,
          6.284,
        );
        g.fill();
      }
    }

    // plank deck across the bottom
    var deckY = H * 0.82;
    g.fillStyle = "#8a6039";
    g.fillRect(0, deckY, W, H - deckY);
    g.strokeStyle = "rgba(60,36,18,.55)";
    g.lineWidth = 2;
    for (var p = 0; p < 8; p++) {
      var py = deckY + p * ((H - deckY) / 7);
      g.beginPath();
      g.moveTo(0, py);
      g.lineTo(W, py);
      g.stroke();
    }
    g.fillStyle = "rgba(0,0,0,.22)";
    g.fillRect(0, deckY - 4, W, 4);

    // rail posts
    g.fillStyle = "#6f4a2b";
    g.fillRect(W * 0.1, deckY - 46, 9, 46);
    g.fillRect(W * 0.4, deckY - 46, 9, 46);
    g.fillStyle = "#7d5433";
    g.fillRect(0, deckY - 46, W * 0.55, 8);

    // rope ladder
    g.strokeStyle = "#c8ab77";
    g.lineWidth = 3;
    g.beginPath();
    g.moveTo(W * 0.2, deckY);
    g.lineTo(W * 0.185, H);
    g.stroke();
    g.beginPath();
    g.moveTo(W * 0.3, deckY);
    g.lineTo(W * 0.315, H);
    g.stroke();
    for (var rung = 0; rung < 3; rung++) {
      var ry2 = deckY + 14 + rung * 20;
      if (ry2 > H) break;
      g.beginPath();
      g.moveTo(W * 0.195, ry2);
      g.lineTo(W * 0.307, ry2);
      g.stroke();
    }
  }

  // ================================================================= ENTITIES
  function clamp(v, lo, hi) {
    return v < lo ? lo : v > hi ? hi : v;
  }

  function spawnMosquito(at) {
    // enter from a random edge, biased to the top half where there is room to fly
    var side = Math.random();
    var x, y;
    if (at) {
      x = at.x;
      y = at.y;
    } else if (side < 0.45) {
      x = Math.random() * W;
      y = -26;
    } else if (side < 0.72) {
      x = -26;
      y = Math.random() * H * 0.6;
    } else {
      x = W + 26;
      y = Math.random() * H * 0.6;
    }

    var isFly = state !== "tutorial" && level >= 5 && ++spawnCount % 5 === 0;
    var ang = Math.random() * Math.PI * 2;
    mosquitoes.push({
      x: x,
      y: y,
      vx: Math.cos(ang) * cfg.speed,
      vy: Math.sin(ang) * cfg.speed,
      phase: Math.random() * 6.283,
      wobble: 0.9 + Math.random() * 0.8,
      mode: "fly",
      t: cfg.wander * (0.7 + Math.random() * 0.6),
      biteT: 0,
      dead: false,
      scale: 0, // pops in so it is never a surprise pixel
      wing: Math.random() * 6.283,
      kind: isFly ? "housefly" : "mosquito",
      darter: !isFly && Picnic.STAGES[level - 1].darters && mosquitoes.length % 3 === 0,
      windup: 0,
      web: null,
      stuckT: 0,
    });
  }

  function aliveMosquitoes() {
    var n = 0;
    for (var i = 0; i < mosquitoes.length; i++)
      if (mosquitoes[i].mode !== "flee") n++;
    return n;
  }

  /* A swarm is a burst that deliberately ignores the steady-state concurrency
   cap — that spike is the whole point of it. */
  function spawnSwarm() {
    // bounded by what is left of the quota, but deliberately NOT by how many are
    // already in the air — overshooting the concurrency cap is what makes it a swarm
    var n = quick ? cfg.swarmSize : Math.min(cfg.swarmSize, cfg.quota - squashed);
    if (n < 2) return false;

    var fromLeft = swarmSide;
    var ox = fromLeft ? -34 : W + 34;
    var oy = 70 + Math.random() * H * 0.35;
    for (var i = 0; i < n; i++) {
      spawnMosquito({
        x: ox + (Math.random() - 0.5) * 60,
        y: oy + (Math.random() - 0.5) * 90,
      });
    }
    swarmBanner = 1.4;
    return true;
  }

  // ---------------------------------------------------------- friendly bugs
  function spawnFriendly(kind) {
    var f = {
      kind: kind,
      x: 30 + Math.random() * (W - 60),
      y: 60 + Math.random() * (arm.y - 140),
      vx: 0,
      vy: 0,
      phase: Math.random() * 6.283,
      scale: 0,
      mode: "idle",
    };
    if (kind === "firefly") {
      var a = Math.random() * 6.283;
      f.vx = Math.cos(a) * 26;
      f.vy = Math.sin(a) * 26;
      f.glow = Math.random() * 6.283;
    } else {
      // spider
      f.legPhase = Math.random() * 6.283;
      f.tx = f.x;
      f.ty = f.y;
      f.weaveT = 0;
      f.pickTimer = 0;
      f.face = 1;
    }
    friendlies.push(f);
    stageFriendliesSeen++;
    return f;
  }

  function countKind(kind) {
    var n = 0;
    for (var i = 0; i < friendlies.length; i++)
      if (friendlies[i].kind === kind) n++;
    return n;
  }

  function updateFriendlies(dt) {
    for (var i = friendlies.length - 1; i >= 0; i--) {
      var f = friendlies[i];
      f.scale = Math.min(1, f.scale + dt * 3);
      f.phase += dt * 1.7;

      if (f.kind === "firefly") {
        f.glow += dt * 2.4;
        f.vx += Math.cos(f.phase * 0.9) * 22 * dt;
        f.vy += Math.sin(f.phase * 1.27) * 22 * dt;
        var sp = Math.hypot(f.vx, f.vy) || 1;
        f.vx = (f.vx / sp) * 30;
        f.vy = (f.vy / sp) * 30;
        f.x += f.vx * dt;
        f.y += f.vy * dt;
        var pad = 26;
        if (f.x < pad) {
          f.x = pad;
          f.vx = Math.abs(f.vx);
        }
        if (f.x > W - pad) {
          f.x = W - pad;
          f.vx = -Math.abs(f.vx);
        }
        if (f.y < pad) {
          f.y = pad;
          f.vy = Math.abs(f.vy);
        }
        if (f.y > arm.y - 70) {
          f.y = arm.y - 70;
          f.vy = -Math.abs(f.vy);
        }
      } else {
        // spider
        f.legPhase += dt * (f.mode === "idle" ? 3.2 : 7.5);

        if (f.mode === "idle") {
          // amble slowly to a new perch every few seconds
          f.pickTimer -= dt;
          if (f.pickTimer <= 0) {
            f.tx = clamp(f.x + (Math.random() - 0.5) * 150, 34, W - 34);
            f.ty = clamp(f.y + (Math.random() - 0.5) * 120, 60, arm.y - 90);
            f.pickTimer = 2.5 + Math.random() * 2.5;
          }
          f.face = f.tx < f.x ? -1 : 1;
          stepToward(f, 26, dt);
        } else if (f.mode === "moving") {
          f.face = f.tx < f.x ? -1 : 1;
          if (stepToward(f, 165, dt)) {
            f.mode = "weaving";
            f.weaveT = 0;
            websSpun++;
            webs.push({
              x: f.x,
              y: f.y,
              r: 0,
              targetR: 52 + Math.random() * 12,
              caught: 0,
              reserved: 0,
              cap: 3,
              age: 0,
              life: 18,
              build: 0,
              spider: f,
              fade: 1,
            });
          }
        } else if (f.mode === "weaving") {
          f.weaveT += dt;
          if (f.weaveT >= 0.9) f.mode = "guard"; // web finished, spider sits on it
        } else if (f.mode === "guard") {
          // held in place by its web; released when the web goes
          var w = webOf(f);
          if (!w) {
            f.mode = "idle";
            f.pickTimer = 0;
          }
        }
      }
    }
  }

  function stepToward(f, speed, dt) {
    var dx = f.tx - f.x,
      dy = f.ty - f.y;
    var d = Math.hypot(dx, dy);
    if (d < 3) return true;
    var step = Math.min(d, speed * dt);
    f.x += (dx / d) * step;
    f.y += (dy / d) * step;
    return d - step < 3;
  }

  function webOf(spider) {
    for (var i = 0; i < webs.length; i++)
      if (webs[i].spider === spider) return webs[i];
    return null;
  }

  /* Called when the player draws a loop around a spider. It crawls to a nearby
   opening and spins a web there. */
  function sendSpiderToWeave(f) {
    var perch = webPerch(f);
    f.tx = perch.x;
    f.ty = perch.y;
    audio.play("web");
    f.mode = "moving";
    fx.push({
      kind: "text",
      x: f.x,
      y: f.y - 26,
      t: 0,
      life: 1.0,
      s: "Weave!",
    });
    for (var i = 0; i < 10; i++) {
      var a = Math.random() * 6.283,
        s = 40 + Math.random() * 90;
      fx.push({
        kind: "dot",
        x: f.x,
        y: f.y,
        vx: Math.cos(a) * s,
        vy: Math.sin(a) * s,
        t: 0,
        life: 0.5,
        col: "#e8f4ff",
        r: 1.4 + Math.random() * 1.8,
      });
    }
  }

  function updateWebs(dt) {
    for (var i = webs.length - 1; i >= 0; i--) {
      var w = webs[i];
      if (w.build < 1) {
        w.build = Math.min(1, w.build + dt / 0.9);
        w.r = w.targetR * w.build;
        continue;
      }
      w.age += dt;
      if (w.reserved === 0 && (w.caught >= w.cap || w.age > w.life)) {
        w.fade -= dt * 1.3;
        if (w.fade <= 0) {
          if (w.spider && w.spider.mode === "guard") {
            w.spider.mode = "idle";
            w.spider.pickTimer = 0;
          }
          webs.splice(i, 1);
        }
      }
    }
  }

  function bandActive() {
    return !quick && state !== "tutorial" && profile.data.citronella.band;
  }
  function wristProtected(x, y) {
    return bandActive() &&
      x >= arm.wristX - arm.h * 0.72 && Math.abs(y - arm.y) < arm.h * 1.7;
  }
  function landingTarget(m) {
    // Without a band, bugs can reach the wrist and palm as well as the forearm.
    var right = bandActive() ? arm.wristX - arm.h * 0.9 : W * 0.86;
    m.tx = W * 0.07 + Math.random() * Math.max(1, right - W * 0.07);
    m.ty = arm.biteY + (Math.random() - 0.5) * arm.h * 0.85;
  }
  function updateMosquitoes(dt) {
    for (var i = mosquitoes.length - 1; i >= 0; i--) {
      /* A bite can drop the last drop of blood, and endGame() empties this very
       list underneath us. Bail out rather than walking off the end of it. */
      if (state !== "playing" && state !== "tutorial") return;
      var m = mosquitoes[i];
      if (wristProtected(m.x, m.y) || ((m.mode === "dive" || m.mode === "bite" || m.mode === "windup") && wristProtected(m.tx, m.ty))) {
        m.x = Math.min(m.x, arm.wristX - arm.h);
        landingTarget(m);
        if (m.mode === "bite") m.mode = "dive";
      }
      m.scale = Math.min(1, m.scale + dt * 4);
      m.wing += dt * 34;
      m.phase += dt * m.wobble * 3.4;

      // a live web snags anything that flies into it
      if (m.mode === "fly" || m.mode === "dive") {
        var caught = webAt(m.x, m.y);
        if (caught) {
          m.mode = "stuck";
          caught.reserved++;
          m.web = caught;
          m.stuckT = 1.1;
          burst(m.x, m.y, "#eaf4ff", 7);
        }
      }

      if (m.mode === "stuck") {
        m.stuckT -= dt;
        // struggle in place until the spider gets to it
        m.x += Math.cos(m.phase * 5) * 14 * dt;
        m.y += Math.sin(m.phase * 6) * 12 * dt;
        if (m.stuckT <= 0) {
          webKill(m);
          mosquitoes.splice(i, 1);
        }
        continue;
      }

      if (m.mode === "fly") {
        // wandering drift + sine wobble, the classic insect flight read
        m.vx += Math.cos(m.phase) * 34 * dt;
        m.vy += Math.sin(m.phase * 1.31) * 34 * dt;
        var sp = Math.hypot(m.vx, m.vy) || 1;
        m.vx = (m.vx / sp) * cfg.speed;
        m.vy = (m.vy / sp) * cfg.speed;
        m.x += (m.vx + gustTime) * dt;
        m.y += m.vy * dt;
        // A nearby live web gently draws flight into its lane, rewarding setup.
        for (var widx = 0; widx < webs.length; widx++) {
          var lure = webs[widx],
            ld = Math.hypot(lure.x - m.x, lure.y - m.y);
          if (
            lure.build >= 1 &&
            lure.caught + lure.reserved < lure.cap &&
            lure.fade === 1 &&
            ld < lure.r * 2.6 &&
            ld > 1
          ) {
            m.x += ((lure.x - m.x) / ld) * cfg.speed * 0.6 * dt;
            m.y += ((lure.y - m.y) / ld) * cfg.speed * 0.6 * dt;
          }
        }

        // bounce off the play area with a margin so it never hides under an edge
        var pad = 18;
        if (m.x < pad) {
          m.x = pad;
          m.vx = Math.abs(m.vx);
        }
        if (m.x > W - pad) {
          m.x = W - pad;
          m.vx = -Math.abs(m.vx);
        }
        if (m.y < pad) {
          m.y = pad;
          m.vy = Math.abs(m.vy);
        }
        if (m.y > H - pad) {
          m.y = H - pad;
          m.vy = -Math.abs(m.vy);
        }

        m.t -= dt;
        if (m.t <= 0) {
          m.mode = m.darter ? "windup" : "dive";
          m.windup = 0.8;
          landingTarget(m);
        }
      } else if (m.mode === "windup") {
        m.windup -= dt;
        if (m.windup <= 0) m.mode = "dive";
      } else if (m.mode === "dive") {
        var dx = m.tx - m.x,
          dy = m.ty - m.y;
        var d = Math.hypot(dx, dy) || 1;
        var sp2 = cfg.speed * (m.darter ? 1.7 : 1.15);
        m.x += (dx / d) * sp2 * dt;
        m.y += (dy / d) * sp2 * dt;
        if (d < 6) {
          m.mode = "bite";
          m.biteT = cfg.biteTime;
        }
      } else if (m.mode === "bite") {
        m.biteT -= dt;
        m.x = m.tx + Math.cos(m.phase * 2) * 1.6;
        m.y = m.ty + Math.sin(m.phase * 2) * 1.2;
        if (m.biteT <= 0) {
          if (m.kind !== "housefly") takeBite(m);
          m.mode = "flee";
          m.vx = (Math.random() - 0.5) * cfg.speed * 2;
          m.vy = -cfg.speed * 1.7;
        }
      } else {
        // flee
        m.x += m.vx * dt;
        m.y += m.vy * dt;
        if (m.y < -60 || m.x < -60 || m.x > W + 60) mosquitoes.splice(i, 1);
      }
    }
  }

  function takeBite(m) {
    if (wristProtected(m.x, m.y) || m.kind === "housefly") return;
    if (!quick && state !== "tutorial" && profile.sting()) announce("Arm stung · citronella wristband lost. Clear two consecutive stages without a sting to earn it again.");
    renderBand();
    if (quick) {
      var penalty = Math.min(score, QUICK_BITE_PENALTY);
      score -= penalty;
      elScore.textContent = score;
      if (penalty) fx.push({ kind: "text", x: m.x, y: m.y - 16, t: 0, life: 0.75, s: "−" + penalty });
    } else health--;
    audio.play("bite");
    haptic();
    bitesTaken++;
    combo = 0;
    updateCombo();
    armFlash = 0.45;
    shake = 9;
    burst(m.x, m.y, "#c9384a", 12);
    renderHealth();
    if (health <= 0) {
      pendingClear = false;
      endGame();
    }
  }

  /* Single place where a mosquito stops counting, whether the player swatted it
   or a web did. Level completion is deferred to the end of the frame so this
   can safely be called from inside the update loop. */
  function creditKill(points, x, y, label) {
    squashed++;
    totalSquashed++;
    score = Math.max(0, score + points);
    elScore.textContent = score;
    fx.push({ kind: "text", x: x, y: y - 16, t: 0, life: 0.75, s: label });
    updateProgress();
    if (!quick && squashed >= cfg.quota) pendingClear = true;
  }

  function squash(m) {
    if (state === "tutorial") {
      tutorialSwat();
      return;
    }
    m.dead = true;
    combo++;
    if (combo > bestCombo) bestCombo = combo;
    audio.play("swat", combo);
    haptic();
    if (!quick) notifyAwards(profile.event("swat", combo));

    var mult = Math.min(1 + (combo - 1) * 0.1, 3); // combo caps at x3
    var bonus = m.mode === "bite" ? 1.5 : 1; // swatting a biter pays more
    var gained = Math.round(10 * level * mult * bonus);

    burst(
      m.x,
      m.y,
      settings.effect === "gold" ? "#edbd58" : "#d8465c",
      reducedMotion() ? 4 : 16,
    );
    fx.push({ kind: "ring", x: m.x, y: m.y, t: 0, life: 0.34 });
    shake = Math.max(shake, 4);

    creditKill(
      gained,
      m.x,
      m.y,
      "+" + gained + (combo > 2 ? "  x" + mult.toFixed(1) : ""),
    );
  }

  // A web catch is worth less than a swat, and builds no combo — it is a reward
  // for setting the trap, not for reflexes.
  function webKill(m) {
    var w = m.web;
    if (w) {
      w.reserved = Math.max(0, w.reserved - 1);
      w.caught++;
    }
    if (state === "tutorial") {
      audio.play("web");
      tutorialStep = 4;
      renderCoach();
      return;
    }
    audio.play("web");
    if (!quick) notifyAwards(profile.event("web"));
    webKills++;
    var gained = quick ? 8 : Math.round(6 * level);
    burst(m.x, m.y, "#cfe4f2", 12);
    creditKill(gained, m.x, m.y, "+" + gained + "  web");
  }

  /* Squashing a firefly or a spider. Costs points and the combo, never health —
   health is reserved for actual bites so the two failures stay distinct. */
  function hurtFriendly(idx) {
    var f = friendlies[idx];
    friendlies.splice(idx, 1);
    friendliesHurt++;
    audio.play("friend");
    combo = 0;
    updateCombo();

    var penalty = 20 * level;
    score = Math.max(0, score - penalty);
    elScore.textContent = score;

    burst(f.x, f.y, f.kind === "firefly" ? "#ffe27a" : "#8b7355", 14);
    fx.push({
      kind: "text",
      x: f.x,
      y: f.y - 18,
      t: 0,
      life: 1.1,
      s: "-" + penalty + "  friend!",
    });
    shake = Math.max(shake, 7);

    // a squashed spider takes its web with it
    if (f.kind === "spider") {
      var w = webOf(f);
      if (w) w.caught = w.cap;
    }
  }

  function webAt(x, y) {
    for (var i = 0; i < webs.length; i++) {
      var w = webs[i];
      if (w.build < 1 || w.caught + w.reserved >= w.cap || w.fade < 1) continue;
      if (Math.hypot(w.x - x, w.y - y) < w.r * 0.88) return w;
    }
    return null;
  }

  // ------------------------------------------------------------- lasso maths
  function polyArea(pts) {
    var a = 0;
    for (var i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      a += (pts[j][0] + pts[i][0]) * (pts[j][1] - pts[i][1]);
    }
    return Math.abs(a / 2);
  }

  function pointInPoly(px, py, pts) {
    var inside = false;
    for (var i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      var xi = pts[i][0],
        yi = pts[i][1],
        xj = pts[j][0],
        yj = pts[j][1];
      if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi)
        inside = !inside;
    }
    return inside;
  }

  /* A finger-drawn loop counts if it encloses a real area and comes back near
   where it started. Deliberately forgiving — nobody draws a neat circle on a
   phone while mosquitoes are biting. */
  function tryLasso(pts) {
    if (pts.length < 6) return false;
    if (polyArea(pts) < 1800) return false;
    var gap = Math.hypot(
      pts[0][0] - pts[pts.length - 1][0],
      pts[0][1] - pts[pts.length - 1][1],
    );
    if (gap > 120) return false;

    for (var i = 0; i < friendlies.length; i++) {
      var f = friendlies[i];
      if (f.kind !== "spider" || f.mode !== "idle") continue;
      if (pointInPoly(f.x, f.y, pts)) {
        sendSpiderToWeave(f);
        return true;
      }
    }
    return false;
  }

  function burst(x, y, col, n) {
    for (var i = 0; i < n; i++) {
      var a = Math.random() * 6.283,
        s = 60 + Math.random() * 190;
      fx.push({
        kind: "dot",
        x: x,
        y: y,
        vx: Math.cos(a) * s,
        vy: Math.sin(a) * s,
        t: 0,
        life: 0.4 + Math.random() * 0.3,
        col: col,
        r: 1.6 + Math.random() * 2.6,
      });
    }
  }

  function updateFx(dt) {
    for (var i = fx.length - 1; i >= 0; i--) {
      var f = fx[i];
      f.t += dt;
      if (f.kind === "dot") {
        f.x += f.vx * dt;
        f.y += f.vy * dt;
        f.vy += 420 * dt;
      } else if (f.kind === "text") {
        f.y -= 34 * dt;
      }
      if (f.t >= f.life) fx.splice(i, 1);
    }
  }

  // ================================================================= DRAWING
  function drawFly(m) {
    ctx.save();
    ctx.translate(m.x, m.y);
    ctx.scale(m.scale, m.scale);
    ctx.strokeStyle = settings.contrast ? "#fff" : "#b6c5cc";
    ctx.lineWidth = 1.5;
    ctx.fillStyle = "rgba(220,241,250,.85)";
    for (var side = -1; side <= 1; side += 2) {
      ctx.beginPath();
      ctx.ellipse(2, side * (8 + Math.sin(m.wing) * 2), 12, 5, side * 0.5, 0, Math.PI * 2);
      ctx.fill(); ctx.stroke();
      ctx.strokeStyle = "#b6c5cc";
      for (var leg = -1; leg <= 1; leg++) {
        ctx.beginPath(); ctx.moveTo(leg * 4, side * 3);
        ctx.lineTo(leg * 7, side * 11); ctx.stroke();
      }
    }
    ctx.fillStyle = "#455b62";
    ctx.beginPath(); ctx.ellipse(3, 0, 10, 7, 0, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = "#a4b7bc";
    for (var stripe = 0; stripe < 3; stripe++) {
      ctx.beginPath(); ctx.moveTo(stripe * 4, -5); ctx.lineTo(stripe * 4, 5); ctx.stroke();
    }
    ctx.fillStyle = "#ce4935";
    for (var eye = -1; eye <= 1; eye += 2) {
      ctx.beginPath(); ctx.ellipse(-7, eye * 3.5, 4.5, 3.5, 0, 0, Math.PI * 2); ctx.fill();
    }
    ctx.restore();
  }
  function drawMosquito(m) {
    if (m.kind === "housefly") { drawFly(m); return; }
    var s = m.scale;
    ctx.save();
    ctx.translate(m.x, m.y);
    ctx.scale(s, s);
    if (settings.contrast || m.darter) {
      ctx.strokeStyle = m.darter ? "#ffca64" : "#fff";
      ctx.lineWidth = m.mode === "windup" ? 4 : 2;
      ctx.beginPath();
      ctx.ellipse(0, 0, 29, 23, 0, 0, Math.PI * 2);
      ctx.stroke();
    }

    // orientation follows travel direction while flying
    var ang = 0;
    if (m.mode === "fly" || m.mode === "flee")
      ang = Math.atan2(m.vy, m.vx) * 0.28;
    ctx.rotate(ang);

    var biting = m.mode === "bite";

    /* Soft drop shadow, not a hard disc — it lifts the sprite off busy
     backgrounds without stamping a visible grey coin on open sky. */
    var sh = ctx.createRadialGradient(0, 3, 2, 0, 3, 24);
    sh.addColorStop(0, biting ? "rgba(180,20,30,.42)" : "rgba(0,0,0,.34)");
    sh.addColorStop(0.55, biting ? "rgba(180,20,30,.16)" : "rgba(0,0,0,.13)");
    sh.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = sh;
    ctx.beginPath();
    ctx.arc(0, 3, 24, 0, 6.284);
    ctx.fill();

    // long dangling legs — the giveaway that this is a mosquito, not a fly
    ctx.strokeStyle = "rgba(28,32,34,.95)";
    ctx.lineWidth = 1.3;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    var legs = [
      [-3, 0, -9, 10, -16, 6],
      [0, 1, -3, 13, -9, 17],
      [4, 1, 6, 12, 1, 18],
      [-3, 0, -8, -7, -15, -9],
      [2, 0, 9, -6, 17, -3],
      [6, 1, 14, 4, 21, 12],
    ];
    for (var l = 0; l < legs.length; l++) {
      var g0 = legs[l];
      ctx.beginPath();
      ctx.moveTo(g0[0], g0[1]);
      ctx.quadraticCurveTo(g0[2], g0[3], g0[4], g0[5]);
      ctx.stroke();
    }

    // wings: narrow, swept back over the abdomen, blurring as they beat
    var flap = Math.sin(m.wing) * 0.42;
    ctx.fillStyle = "rgba(222,238,252,0.48)";
    ctx.strokeStyle = "rgba(255,255,255,0.72)";
    ctx.lineWidth = 0.8;
    for (var w = -1; w <= 1; w += 2) {
      ctx.save();
      ctx.translate(1, 0);
      ctx.rotate(w * (0.34 + flap) + 0.22);
      ctx.beginPath();
      ctx.ellipse(9, -3.5 * w, 12, 3.6, 0, 0, 6.284);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    // slender abdomen, tapering to a point and angled up at the rear
    ctx.fillStyle = biting ? "#b02733" : "#39302a";
    ctx.beginPath();
    ctx.moveTo(2, -2.6);
    ctx.quadraticCurveTo(14, -6.5, 23, -8.5);
    ctx.quadraticCurveTo(15, -1.6, 2, 2.6);
    ctx.closePath();
    ctx.fill();
    // pale banding
    ctx.save();
    ctx.clip();
    ctx.fillStyle = "rgba(238,230,214,.34)";
    for (var b = 0; b < 4; b++) ctx.fillRect(5 + b * 4.6, -10, 1.7, 20);
    ctx.restore();
    // a biter visibly fills with blood
    if (biting) {
      ctx.fillStyle = "rgba(228,40,54,.75)";
      ctx.beginPath();
      ctx.ellipse(8, -3.4, 5.6, 3.1, -0.2, 0, 6.284);
      ctx.fill();
    }

    // thorax (humped) and head
    ctx.fillStyle = biting ? "#8f2029" : "#4a3f34";
    ctx.beginPath();
    ctx.ellipse(0, 0, 5.4, 4.4, -0.15, 0, 6.284);
    ctx.fill();
    ctx.fillStyle = "#2b2521";
    ctx.beginPath();
    ctx.arc(-6.4, 0.4, 3.4, 0, 6.284);
    ctx.fill();
    ctx.fillStyle = "#c8443c";
    ctx.beginPath();
    ctx.arc(-7.4, -0.8, 1.4, 0, 6.284);
    ctx.fill();

    // feathery antennae
    ctx.strokeStyle = "rgba(40,36,32,.9)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(-8, -1.4);
    ctx.quadraticCurveTo(-13, -7, -17, -8.5);
    ctx.moveTo(-8, 1.0);
    ctx.quadraticCurveTo(-13, -3, -18, -3.5);
    ctx.stroke();

    // the long proboscis
    ctx.strokeStyle = "#1b1815";
    ctx.lineWidth = 1.9;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(-8.6, 1.6);
    ctx.lineTo(-21, 5.4);
    ctx.stroke();

    ctx.restore();

    // bite countdown ring, drawn unscaled so it stays readable
    if (biting) {
      var frac = Math.max(0, m.biteT / cfg.biteTime);
      ctx.save();
      ctx.translate(m.x, m.y);
      ctx.lineWidth = 3.5;
      ctx.strokeStyle = "rgba(0,0,0,0.35)";
      ctx.beginPath();
      ctx.arc(0, 0, 25, 0, 6.284);
      ctx.stroke();
      ctx.strokeStyle = frac < 0.35 ? "#ff3b3b" : "#ffb347";
      ctx.beginPath();
      ctx.arc(0, 0, 25, -Math.PI / 2, -Math.PI / 2 + 6.283 * frac);
      ctx.stroke();
      ctx.restore();
    }
  }

  /* Your forearm, laid across the lower third of the screen and running off both
   edges: unmistakably an arm, and it gives the bite zone a wide, flat landing
   strip that never drifts into Safari's bottom toolbar. */
  /* Forearm from the left edge to a wrist, then a hand. The hand is deliberately
   WIDER than the wrist and its fingers are drawn as separate shapes: a smooth
   tapering shaft with a rounded tip reads as anything but an arm, and the
   splayed silhouette is what fixes that. */
  function armPath(p, th, wristX) {
    var te = th * 1.02,
      tw = th * 0.82; // half-thickness at elbow / wrist
    p.beginPath();
    p.moveTo(-40, -te);
    p.quadraticCurveTo(wristX * 0.5, -te * 1.02, wristX, -tw);
    p.lineTo(wristX, tw);
    p.quadraticCurveTo(wristX * 0.5, te * 1.06, -40, te);
    p.closePath();
  }

  function drawHand(p, th, wristX) {
    var palmW = th * 1.55,
      palmH = th * 1.16; // palm flares out past the wrist
    p.beginPath();
    p.moveTo(wristX - 2, -th * 0.82);
    p.quadraticCurveTo(
      wristX + palmW * 0.45,
      -palmH * 1.1,
      wristX + palmW,
      -palmH * 0.72,
    );
    p.quadraticCurveTo(wristX + palmW * 1.14, 0, wristX + palmW, palmH * 0.74);
    p.quadraticCurveTo(
      wristX + palmW * 0.45,
      palmH * 1.14,
      wristX - 2,
      th * 0.86,
    );
    p.closePath();
  }

  function fingerAt(p, th, x, y, len, tilt) {
    p.beginPath();
    p.ellipse(x + len * 0.46, y, len * 0.56, th * 0.2, tilt, 0, 6.284);
  }

  function drawArm() {
    var th = arm.h,
      wristX = arm.wristX;
    var palmW = th * 1.55,
      palmH = th * 1.16;

    ctx.save();
    ctx.translate(0, arm.y);
    ctx.rotate(-0.045);

    // contact shadow
    ctx.fillStyle = "rgba(0,0,0,.22)";
    ctx.beginPath();
    ctx.ellipse(W * 0.34, th * 0.92, W * 0.46, th * 0.4, 0, 0, 6.284);
    ctx.fill();

    // vertical gradient does the heavy lifting: it is what makes a flat band
    // read as a rounded limb rather than a plank
    var skin = ctx.createLinearGradient(0, -th * 1.1, 0, th * 1.2);
    skin.addColorStop(0, "#b2703f");
    skin.addColorStop(0.22, "#e8b184");
    skin.addColorStop(0.42, "#f2c49b");
    skin.addColorStop(0.7, "#d99e6f");
    skin.addColorStop(1, "#8d5732");

    // fingers first, so the palm overlaps their roots
    ctx.fillStyle = skin;
    ctx.strokeStyle = "rgba(112,66,38,.55)";
    ctx.lineWidth = 1.2;
    var fingerLens = [th * 0.95, th * 1.15, th * 1.08, th * 0.86];
    for (var fi = 0; fi < 4; fi++) {
      var fy = -palmH * 0.58 + fi * (palmH * 0.4);
      fingerAt(
        ctx,
        th,
        wristX + palmW * 0.92,
        fy,
        fingerLens[fi],
        0.05 * (fi - 1.5),
      );
      ctx.fill();
      ctx.stroke(); // the gaps are what make it read as a hand
    }
    // thumb, tucked below the palm
    ctx.beginPath();
    ctx.ellipse(
      wristX + palmW * 0.42,
      palmH * 0.86,
      th * 0.52,
      th * 0.24,
      0.45,
      0,
      6.284,
    );
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = skin;
    armPath(ctx, th, wristX);
    ctx.fill();
    drawHand(ctx, th, wristX);
    ctx.fill();

    ctx.save();
    armPath(ctx, th, wristX);
    ctx.clip();

    if (bandActive()) {
      ctx.fillStyle = "#22e86a";
      ctx.strokeStyle = "#087d36";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.rect(wristX - th * 0.72, -th * 0.85, th * 0.48, th * 1.7);
      ctx.fill(); ctx.stroke();
    }
    // wrist creases
    ctx.strokeStyle = "rgba(126,76,46,.34)";
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(wristX - th * 0.3, -th);
    ctx.quadraticCurveTo(wristX - th * 0.1, 0, wristX - th * 0.3, th);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(wristX - th * 0.72, -th);
    ctx.quadraticCurveTo(wristX - th * 0.52, 0, wristX - th * 0.72, th);
    ctx.stroke();

    // a vein along the forearm
    ctx.strokeStyle = "rgba(110,82,124,.18)";
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(-20, -th * 0.16);
    ctx.quadraticCurveTo(W * 0.22, th * 0.24, wristX - th * 0.9, -th * 0.02);
    ctx.stroke();

    // a few fine hairs, sparse enough not to look like grass
    ctx.strokeStyle = "rgba(96,60,34,.26)";
    ctx.lineWidth = 0.9;
    for (var i = 0; i < 16; i++) {
      var hx = -10 + (i / 15) * (wristX - 10);
      var hy = -th * 0.8;
      ctx.beginPath();
      ctx.moveTo(hx, hy);
      ctx.lineTo(hx + (i % 2 ? 3 : -3), hy - 5);
      ctx.stroke();
    }

    // darker rim along the underside seals the cylindrical read
    ctx.strokeStyle = "rgba(90,52,28,.30)";
    ctx.lineWidth = 6;
    ctx.beginPath();
    ctx.moveTo(-40, th * 0.98);
    ctx.quadraticCurveTo(wristX * 0.45, th * 1.14, wristX, th * 1.0);
    ctx.stroke();

    if (armFlash > 0) {
      ctx.globalAlpha = Math.min(0.6, armFlash * 1.4);
      ctx.fillStyle = "#ff3b30";
      ctx.fillRect(-60, -th * 1.6, wristX + palmW * 3, th * 3.4);
      ctx.globalAlpha = 1;
    }
    ctx.restore();
    ctx.restore();
  }

  // ------------------------------------------------------- friendlies & webs
  function drawFirefly(f) {
    /* The pulse floor matters: at the bottom of a 0.10 trough the glow was within
     a few RGB points of the night sky, so a player could be penalised for
     squashing something they had no way of seeing. Keep it always legible. */
    var pulse = 0.72 + 0.28 * Math.sin(f.glow);
    var night = isDusk();
    var R = (13 + pulse * 9) * f.scale;

    ctx.save();
    ctx.translate(f.x, f.y);

    // the glow is the whole point — big, soft and warm, nothing like a mosquito
    var gl = ctx.createRadialGradient(0, 0, 1, 0, 0, R * 2.4);
    gl.addColorStop(0, "rgba(255,247,170," + 0.85 * pulse + ")");
    gl.addColorStop(0.28, "rgba(214,255,120," + 0.42 * pulse + ")");
    gl.addColorStop(
      0.65,
      "rgba(150,255,90," + 0.16 * pulse * (night ? 1.4 : 1) + ")",
    );
    gl.addColorStop(1, "rgba(120,255,80,0)");
    ctx.fillStyle = gl;
    ctx.beginPath();
    ctx.arc(0, 0, R * 2.4, 0, 6.284);
    ctx.fill();

    // little beetle body under the lantern
    ctx.scale(f.scale, f.scale);
    ctx.fillStyle = "#4a3b22";
    ctx.beginPath();
    ctx.ellipse(0, 0, 6.5, 4, 0.2, 0, 6.284);
    ctx.fill();
    ctx.fillStyle = "#2c2416";
    ctx.beginPath();
    ctx.arc(-6, -0.8, 2.8, 0, 6.284);
    ctx.fill();
    ctx.fillStyle = "rgba(255,250,190," + (0.55 + 0.45 * pulse) + ")";
    ctx.beginPath();
    ctx.ellipse(4.4, 0.6, 4.2, 2.8, 0.2, 0, 6.284);
    ctx.fill();

    // wings
    ctx.strokeStyle = "rgba(255,255,255,.35)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.ellipse(1, -3.4, 6, 2.2, -0.35, 0, 6.284);
    ctx.ellipse(1, 3.4, 6, 2.2, 0.35, 0, 6.284);
    ctx.stroke();
    ctx.restore();
  }

  function drawSpider(f) {
    var s = f.scale;
    ctx.save();
    ctx.translate(f.x, f.y);
    ctx.scale(s * f.face, s);

    // shadow
    var sh = ctx.createRadialGradient(0, 4, 2, 0, 4, 22);
    sh.addColorStop(0, "rgba(0,0,0,.32)");
    sh.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = sh;
    ctx.beginPath();
    ctx.arc(0, 4, 22, 0, 6.284);
    ctx.fill();

    // eight legs, scuttling
    ctx.strokeStyle = "#a66532";
    ctx.lineWidth = 2;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    for (var side = -1; side <= 1; side += 2) {
      for (var l = 0; l < 4; l++) {
        var swing =
          Math.sin(f.legPhase + l * 1.2 + (side > 0 ? 0 : Math.PI)) * 3.2;
        var bx = -5 + l * 3.4;
        var kx = bx + (l - 1.5) * 7 + swing;
        var ky = side * 10;
        ctx.beginPath();
        ctx.moveTo(bx, side * 2);
        ctx.quadraticCurveTo(kx, ky * 0.55, kx + (l - 1.5) * 4, ky + side * 5);
        ctx.stroke();
      }
    }

    // abdomen + head
    ctx.fillStyle = "#bd7a3e";
    ctx.beginPath();
    ctx.ellipse(6, 0, 9, 7.5, 0, 0, 6.284);
    ctx.fill();
    ctx.fillStyle = "#f0bf78"; // marking
    ctx.beginPath();
    ctx.ellipse(7, 0, 4, 3, 0, 0, 6.284);
    ctx.fill();
    ctx.fillStyle = "#a66532";
    ctx.beginPath();
    ctx.ellipse(-4, 0, 5.5, 4.6, 0, 0, 6.284);
    ctx.fill();
    ctx.fillStyle = "#e9e2d2";
    ctx.beginPath();
    ctx.arc(-7, -1.6, 1.3, 0, 6.284);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(-7, 1.4, 1.3, 0, 6.284);
    ctx.fill();
    ctx.restore();

    // a spider you can still lasso advertises it
    if (f.mode === "idle") {
      ctx.save();
      ctx.translate(f.x, f.y);
      ctx.setLineDash([5, 6]);
      ctx.lineDashOffset = -f.phase * 9;
      ctx.strokeStyle = "rgba(160,235,255,.42)";
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(0, 0, 30, 0, 6.284);
      ctx.stroke();
      ctx.restore();
      ctx.setLineDash([]);
    }
  }

  function drawWeb(w) {
    var R = w.r;
    if (R < 2) return;
    ctx.save();
    ctx.translate(w.x, w.y);
    ctx.globalAlpha = Math.max(0, w.fade) * (0.55 + 0.45 * w.build);
    ctx.strokeStyle =
      profile.data.achievements.indexOf("designer") >= 0
        ? "#f4d16d"
        : "rgba(232,244,255,.85)";
    ctx.lineWidth = 1.1;

    var spokes = 10;
    for (var i = 0; i < spokes; i++) {
      var a = (i / spokes) * 6.283;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(Math.cos(a) * R, Math.sin(a) * R);
      ctx.stroke();
    }
    // spiral rings, drawn as chords between spokes so they sag like real silk
    for (var ring = 1; ring <= 4; ring++) {
      var rr = R * (ring / 4.2);
      ctx.beginPath();
      for (var j = 0; j <= spokes; j++) {
        var a2 = (j / spokes) * 6.283;
        var px = Math.cos(a2) * rr,
          py = Math.sin(a2) * rr;
        if (j === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();
    }
    ctx.globalAlpha = Math.max(0, w.fade);
    for (var knot = 0; knot < w.cap; knot++) {
      ctx.fillStyle =
        knot < w.cap - w.caught - w.reserved
          ? "#f6d077"
          : "rgba(255,255,255,.25)";
      ctx.beginPath();
      ctx.arc((knot - 1) * 12, R + 9, 3.5, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = Math.max(0, w.fade) * 0.16;
    ctx.fillStyle = "#dff0ff";
    ctx.beginPath();
    ctx.arc(0, 0, R, 0, 6.284);
    ctx.fill();
    ctx.restore();
    ctx.globalAlpha = 1;
  }

  function drawTrail() {
    var pts = gesture.pts;
    if (!gesture.active || pts.length < 2 || gesture.moved < 14) return;
    ctx.save();
    ctx.strokeStyle = "rgba(150,240,255,.9)";
    ctx.lineWidth = 3.5;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.shadowColor = "rgba(120,220,255,.9)";
    ctx.shadowBlur = 10;
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (var i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
    ctx.stroke();
    // hint the closing line back to the start
    ctx.setLineDash([4, 7]);
    ctx.lineWidth = 1.6;
    ctx.shadowBlur = 0;
    ctx.strokeStyle = "rgba(150,240,255,.45)";
    ctx.beginPath();
    ctx.moveTo(pts[pts.length - 1][0], pts[pts.length - 1][1]);
    ctx.lineTo(pts[0][0], pts[0][1]);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
  }

  function drawSwarmBanner() {
    if (swarmBanner <= 0) return;
    var k = Math.min(1, swarmBanner / 0.35);
    ctx.save();
    ctx.globalAlpha = k;
    ctx.textAlign = "center";
    ctx.font = "800 27px -apple-system,BlinkMacSystemFont,Helvetica,sans-serif";
    ctx.lineWidth = 5;
    ctx.strokeStyle = "rgba(0,0,0,.55)";
    ctx.fillStyle = "#ffd166";
    var y = H * 0.24 - (1 - k) * 16;
    ctx.strokeText("SWARM!", W / 2, y);
    ctx.fillText("SWARM!", W / 2, y);
    ctx.restore();
    ctx.globalAlpha = 1;
  }

  function drawFx() {
    for (var i = 0; i < fx.length; i++) {
      var f = fx[i],
        k = 1 - f.t / f.life;
      if (f.kind === "dot") {
        ctx.globalAlpha = k;
        ctx.fillStyle = f.col;
        ctx.beginPath();
        ctx.arc(f.x, f.y, f.r * k + 0.6, 0, 6.284);
        ctx.fill();
      } else if (f.kind === "ring") {
        ctx.globalAlpha = k * 0.9;
        ctx.strokeStyle = "#fff";
        ctx.lineWidth = 3 * k + 0.6;
        ctx.beginPath();
        ctx.arc(f.x, f.y, 8 + (1 - k) * 34, 0, 6.284);
        ctx.stroke();
      } else if (f.kind === "text") {
        ctx.globalAlpha = k;
        ctx.fillStyle = "#fff";
        ctx.font =
          "700 15px -apple-system,BlinkMacSystemFont,Helvetica,sans-serif";
        ctx.textAlign = "center";
        ctx.lineWidth = 3;
        ctx.strokeStyle = "rgba(0,0,0,.55)";
        ctx.strokeText(f.s, f.x, f.y);
        ctx.fillText(f.s, f.x, f.y);
      }
    }
    ctx.globalAlpha = 1;
  }

  function draw() {
    paintScene();

    var sx = 0,
      sy = 0;
    if (shake > 0.2 && !reducedMotion()) {
      sx = (Math.random() - 0.5) * shake;
      sy = (Math.random() - 0.5) * shake;
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    ctx.save();
    ctx.translate(sx, sy);

    // cached background (bg is in device pixels, so draw it in device space)
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, sx * dpr, sy * dpr);
    ctx.drawImage(bg, 0, 0);
    ctx.restore();

    drawArm();
    for (var wi = 0; wi < webs.length; wi++) drawWeb(webs[wi]);
    for (var fi = 0; fi < friendlies.length; fi++) {
      var f = friendlies[fi];
      if (f.kind === "firefly") drawFirefly(f);
      else drawSpider(f);
    }
    for (var i = 0; i < mosquitoes.length; i++) drawMosquito(mosquitoes[i]);
    drawTrail();
    drawFx();
    drawSwarmBanner();
    if (state === "playing" || state === "tutorial") drawEncounterHints();

    if (sceneFade > 0 && !reducedMotion()) {
      ctx.globalAlpha = Math.min(1, sceneFade);
      ctx.fillStyle = "#06100d";
      ctx.fillRect(-40, -40, W + 80, H + 80);
      ctx.globalAlpha = 1;
    }
    ctx.restore();
  }

  // ================================================================= LOOP
  function frame(t) {
    rafId = requestAnimationFrame(frame);
    if (document.hidden) return;
    if (state !== "playing" && state !== "tutorial") return;
    if (stageEl.clientWidth !== W || stageEl.clientHeight !== H) resize();
    if (!lastT) lastT = t;
    var elapsed = Math.max(0, (t - lastT) / 1000);
    var dt = Math.min(elapsed, 0.05); // clamp physics, not the quick-play clock
    lastT = t;

    if (state === "tutorial") updateTutorial(dt);
    if (state === "playing") {
      if (quick) {
        quick.left = Math.max(0, quick.left - elapsed);
        updateQuickClock();
        if (quick.left <= 0) {
          finishQuick();
          return;
        }
        // Ramp one variable at a time: more concurrent arrivals, then faster spawning.
        cfg.concurrent = quick.left > 30 ? 3 : quick.left > 15 ? 4 : 5;
        cfg.spawnGap = quick.left > 15 ? 0.74 : 0.48;
      }
      updateEncounters(dt);
      // steady trickle
      spawnTimer -= dt;
      var slots = quick ? cfg.concurrent : Math.min(cfg.concurrent, cfg.quota - squashed);
      if (spawnTimer <= 0 && aliveMosquitoes() < slots) {
        spawnMosquito();
        spawnTimer = cfg.spawnGap;
      }

      // Swarms are part of the higher starting difficulty.
      if (cfg.swarmEvery > 0) {
        swarmTimer -= dt;
        if (swarmTimer <= 0) {
          spawnSwarm();
          swarmTimer = cfg.swarmEvery;
        }
      }

      // keep the friendly population topped up
      friendlyTimer -= dt;
      if (friendlyTimer <= 0) {
        friendlyTimer = 1.1;
        if (countKind("firefly") < cfg.fireflies) spawnFriendly("firefly");
        else if (countKind("spider") < cfg.spiders) spawnFriendly("spider");
      }

      updateMosquitoes(dt);
      updateFriendlies(dt);
      updateWebs(dt);

      // deferred so it can be triggered from inside the update loop
      if (pendingClear && state === "playing") {
        pendingClear = false;
        levelClear();
      }
    }

    updateFx(dt);
    if (armFlash > 0) armFlash = Math.max(0, armFlash - dt * 1.6);
    if (shake > 0) shake = Math.max(0, shake - dt * 34);
    if (sceneFade > 0) sceneFade = Math.max(0, sceneFade - dt * 1.5);
    if (swarmBanner > 0) swarmBanner = Math.max(0, swarmBanner - dt);

    draw();
  }

  // ================================================================= INPUT
  function toLocal(cx, cy) {
    var r = canvas.getBoundingClientRect();
    return [cx - r.left, cy - r.top];
  }

  // pick the CLOSEST candidate inside the forgiving radius, not the first match
  function pickMosquito(x, y) {
    var best = null,
      bestD = HIT_RADIUS * HIT_RADIUS;
    for (var i = 0; i < mosquitoes.length; i++) {
      var m = mosquitoes[i];
      if (m.mode === "flee") continue;
      var dx = m.x - x,
        dy = m.y - y;
      var d2 = dx * dx + dy * dy;
      if (d2 <= bestD) {
        bestD = d2;
        best = i;
      }
    }
    return best;
  }

  function pickFriendly(x, y) {
    var best = null,
      bestD = HIT_RADIUS * HIT_RADIUS;
    for (var i = 0; i < friendlies.length; i++) {
      var f = friendlies[i];
      var dx = f.x - x,
        dy = f.y - y;
      var d2 = dx * dx + dy * dy;
      if (d2 <= bestD) {
        bestD = d2;
        best = i;
      }
    }
    return best;
  }

  /* Mosquitoes are resolved on touch-DOWN so swatting stays instant. Everything
   else waits for touch-UP, which is what makes it safe to start drawing a
   lasso next to a firefly without splatting it. */
  function pointerDown(cx, cy) {
    if (state !== "playing" && state !== "tutorial") return;
    if (state === "tutorial" && tutorialStep !== 1 && tutorialStep !== 3)
      return;
    var p = toLocal(cx, cy);
    gesture.active = true;
    gesture.moved = 0;
    gesture.pts = [p];
    gesture.consumed = false;

    var m = pickMosquito(p[0], p[1]);
    if (m !== null) {
      var hit = mosquitoes[m];
      mosquitoes.splice(m, 1);
      squash(hit);
      gesture.consumed = true;
    }
  }

  function pointerMove(cx, cy) {
    if (!gesture.active) return;
    var p = toLocal(cx, cy);
    var last = gesture.pts[gesture.pts.length - 1];
    var d = Math.hypot(p[0] - last[0], p[1] - last[1]);
    if (d < 4) return;
    gesture.moved += d;
    gesture.pts.push(p);
    if (gesture.pts.length > 260) gesture.pts.shift();
  }

  function pointerUp() {
    if (!gesture.active) return;
    gesture.active = false;
    var pts = gesture.pts;
    var end = pts[pts.length - 1] || [0, 0];

    if (gesture.moved < 14) {
      // a tap
      if (!gesture.consumed) {
        if (state === "tutorial") return;
        var f = pickFriendly(end[0], end[1]);
        if (f !== null) hurtFriendly(f);
        else {
          combo = 0;
          updateCombo(); // a miss only costs the combo
          fx.push({ kind: "ring", x: end[0], y: end[1], t: 0, life: 0.22 });
        }
      }
    } else {
      if (!tryLasso(pts))
        announce("Close the loop around an idle spider to weave a web.");
    }
    gesture.pts = [];
  }

  if (window.PointerEvent) {
    canvas.addEventListener(
      "pointerdown",
      function (e) {
        e.preventDefault();
        if (activePointer !== null) return;
        activePointer = e.pointerId;
        if (canvas.setPointerCapture) {
          try {
            canvas.setPointerCapture(e.pointerId);
          } catch (err) {}
        }
        pointerDown(e.clientX, e.clientY);
      },
      { passive: false },
    );
    canvas.addEventListener(
      "pointermove",
      function (e) {
        if (!gesture.active || e.pointerId !== activePointer) return;
        e.preventDefault();
        pointerMove(e.clientX, e.clientY);
      },
      { passive: false },
    );
    canvas.addEventListener(
      "pointerup",
      function (e) {
        if (e.pointerId !== activePointer) return;
        e.preventDefault();
        activePointer = null;
        pointerUp();
      },
      { passive: false },
    );
    canvas.addEventListener(
      "pointercancel",
      function (e) {
        if (e.pointerId !== activePointer) return;
        activePointer = null;
        gesture.active = false;
        gesture.pts = [];
      },
      { passive: false },
    );
  } else {
    canvas.addEventListener(
      "touchstart",
      function (e) {
        e.preventDefault();
        var t = e.changedTouches[0];
        if (t) pointerDown(t.clientX, t.clientY);
      },
      { passive: false },
    );
    canvas.addEventListener(
      "touchmove",
      function (e) {
        e.preventDefault();
        var t = e.changedTouches[0];
        if (t) pointerMove(t.clientX, t.clientY);
      },
      { passive: false },
    );
    canvas.addEventListener(
      "touchend",
      function (e) {
        e.preventDefault();
        pointerUp();
      },
      { passive: false },
    );
    canvas.addEventListener(
      "touchcancel",
      function () {
        gesture.active = false;
        gesture.pts = [];
      },
      { passive: false },
    );
    canvas.addEventListener(
      "mousedown",
      function (e) {
        e.preventDefault();
        pointerDown(e.clientX, e.clientY);
      },
      { passive: false },
    );
    canvas.addEventListener(
      "mousemove",
      function (e) {
        if (gesture.active) pointerMove(e.clientX, e.clientY);
      },
      { passive: false },
    );
    canvas.addEventListener(
      "mouseup",
      function (e) {
        e.preventDefault();
        pointerUp();
      },
      { passive: false },
    );
  }

  document.addEventListener("visibilitychange", function () {
    if (document.hidden) {
      pauseGame();
      audio.suspend();
    }
    lastT = 0;
  });

  var thumbCache = {};
  function sceneThumb(idx) {
    if (thumbCache[idx]) return thumbCache[idx];
    var tw = 640,
      th = 420;
    var c = document.createElement("canvas");
    c.width = tw;
    c.height = th;
    var g = c.getContext("2d");
    var sw = W,
      sh = H;
    W = tw;
    H = th;
    try {
      if (idx === 0) sceneAmsterdam(g, false);
      else if (idx === 1) sceneLakefront(g, false);
      else if (idx === 2) sceneCampground(g, false);
      else sceneTreehouse(g, false);
    } finally {
      W = sw;
      H = sh;
    }
    thumbCache[idx] = c.toDataURL("image/png");
    return thumbCache[idx];
  }

  // ================================================================= CAMPAIGN UI
  var currentStage = Picnic.STAGES[0];
  var tutorialStep = 0,
    tutorialReturn = 1,
    tutorialDemo = false;
  var stageTime = 0,
    gustTime = 0,
    swarmLead = 0,
    swarmSide = true,
    stageFriendliesSeen = 0;
  var activePointer = null,
    completion = null,
    spawnCount = 0;
  var coach = document.getElementById("coach");
  var toast = document.getElementById("toast"),
    toastTimer = 0;
  var mediaMotion = window.matchMedia
    ? window.matchMedia("(prefers-reduced-motion: reduce)")
    : { matches: false };
  function reducedMotion() {
    return !settings.motion || mediaMotion.matches;
  }
  function icon(name) {
    var paths = {
      back: "M15 5l-7 7 7 7",
      next: "M9 5l7 7-7 7",
      book: "M3 4c4-1 6 0 9 2 3-2 5-3 9-2v15c-4-1-6 0-9 2-3-2-5-3-9-2z M12 6v15",
      gear: "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8 M12 2v3m0 14v3M2 12h3m14 0h3M5 5l2 2m10 10 2 2M5 19l2-2M17 7l2-2",
      play: "M8 4l12 8-12 8z",
      retry: "M4 9a8 8 0 1 1 0 7 M4 3v6h6",
      leaf: "M20 3C8 2 2 8 5 16c8 4 16-2 15-13z M5 19L16 8",
      lock: "M6 10h12v11H6z M8 10V7a4 4 0 0 1 8 0v3",
      star: "M12 2l3 6 7 1-5 5 1 7-6-3-6 3 1-7-5-5 7-1z",
    };
    return (
      '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="' +
      (paths[name] || paths.leaf) +
      '"/></svg>'
    );
  }
  function on(id, fn) {
    var e = document.getElementById(id);
    if (e)
      e.addEventListener("click", function () {
        audio.unlock();
        fn();
      });
  }
  function applySettings() {
    document.body.classList.toggle("contrast", settings.contrast);
    document.body.classList.toggle("reduce-motion", reducedMotion());
  }
  function persist() {
    profile.save();
    var e = document.getElementById("saveNotice");
    if (e && profile.warning()) e.textContent = profile.warning();
  }
  function announce(message) {
    toast.textContent = message;
    toast.classList.add("visible");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      toast.classList.remove("visible");
    }, 3200);
  }
  function notifyAwards(ids) {
    if (!ids.length) return;
    var message =
      "Achievement: " +
      ids
        .map(function (id) {
          return Picnic.ACHIEVEMENTS.find(function (a) {
            return a.id === id;
          }).name;
        })
        .join(" · ");
    if (document.body.classList.contains("menu")) {
      var banner = document.createElement("p");
      banner.className = "achievement-banner";
      banner.setAttribute("role", "status");
      banner.textContent = message;
      card.appendChild(banner);
    } else announce(message);
  }
  function haptic() {
    if (settings.haptics && navigator.vibrate) navigator.vibrate(14);
  }
  function showOverlay(html) {
    clearTimeout(toastTimer);
    toast.classList.remove("visible");
    overlay.classList.remove("hidden");
    document.body.classList.add("menu");
    card.innerHTML = html;
    card.scrollTop = 0;
    coach.hidden = true;
    audio.ambience(false);
    card.focus({ preventScroll: true });
  }
  function hideOverlay() {
    overlay.classList.add("hidden");
    document.body.classList.remove("menu");
    resize();
  }
  function screenHeader(title, back) {
    return (
      '<div class="screen-heading"><button id="backBtn" class="icon-btn" aria-label="Back">' +
      icon("back") +
      "</button><h1>" +
      title +
      "</h1>" +
      icon("leaf") +
      "</div>"
    );
  }
  function backTo(fn) {
    on("backBtn", fn);
  }
  function saveNotice() {
    return (
      '<p id="saveNotice" class="save-note" role="status">' +
      (profile.warning() || "Progress saved on this device") +
      "</p>"
    );
  }
  function medalsHTML(medals) {
    return (
      '<span class="mini-medals" aria-label="' +
      medals.filter(Boolean).length +
      ' of 3 medals">' +
      medals
        .map(function (v) {
          return (
            '<span class="' +
            (v ? "earned" : "") +
            '">' +
            icon("star") +
            "</span>"
          );
        })
        .join("") +
      "</span>"
    );
  }
  function showTitle() {
    quick = null;
    state = "title";
    audio.ambience(false);
    mosquitoes = [];
    friendlies = [];
    webs = [];
    fx = [];
    gesture.active = false;
    gesture.pts = [];
    var hasProgress = profile.data.completed.length > 0,
      active = profile.data.active;
    showOverlay(
      '<div class="home"><p class="wordmark">LORIE’S</p><h1>Mosquito<br>Squashing Game</h1><img class="home-art" src="assets/picnic.webp" width="640" height="640" alt="A friendly spider watches over a lakeside picnic at sunset."><p class="home-line">Small bugs. Big adventure.</p><button class="btn" id="btnPlay">' +
        (hasProgress ? "Continue" : "Play") +
        icon("play") +
        '</button><button class="btn secondary" id="btnChapters">' +
        icon("book") +
        'Chapters</button><button class="btn secondary" id="btnQuick">45-Second Picnic' +
        icon("play") +
        '</button><nav class="home-nav" aria-label="Game"><button id="btnGuide">' +
        icon("book") +
        'Field guide</button><button id="btnSettings">' +
        icon("gear") +
        "Settings</button></nav>" +
        saveNotice() +
        "</div>",
    );
    on("btnPlay", function () {
      if (!profile.data.tutorial) startTutorial(active);
      else showBrief(active);
    });
    on("btnChapters", showChapters);
    on("btnQuick", showQuickBrief);
    on("btnGuide", showGuide);
    on("btnSettings", function () {
      showSettings(showTitle);
    });
  }
  function showChapters() {
    quick = null;
    state = "map";
    var html =
      screenHeader("Your adventure") +
      '<p class="intro">Twelve stages. Six chapters to protect.</p><div class="chapter-list">';
    for (var c = 0; c < TOTAL_LEVELS / 2; c++) {
      html +=
        '<section class="chapter"><div class="chapter-banner"><img src="' +
        sceneThumb(Picnic.STAGES[c * 2].scene) +
        '" alt=""><h2>' +
        "Chapter " + (c + 1) + " · " + Picnic.STAGES[c * 2].chapter +
        "</h2></div>";
      for (var n = c * 2 + 1; n <= c * 2 + 2; n++) {
        var unlocked = n <= profile.data.unlocked,
          record = profile.record(n);
        html +=
          '<button class="stage-row" data-stage="' +
          n +
          '" ' +
          (unlocked ? "" : "disabled") +
          '><span class="stage-number">' +
          n +
          '</span><span class="stage-info"><b>' +
          Picnic.STAGES[n - 1].name +
          "</b><small>" +
          (record.score
            ? "Best " + record.score.toLocaleString()
            : unlocked
              ? "Ready to explore"
              : "Clear the previous stage") +
          "</small></span>" +
          medalsHTML(record.medals) +
          (unlocked ? icon("next") : icon("lock")) +
          "</button>";
      }
      html += "</section>";
    }
    html +=
      '</div><p class="save-note">' +
      (settings.assist
        ? "Assist medals · standard records stay separate"
        : "Standard medals · replay to collect all three") +
      "</p>";
    showOverlay(html);
    backTo(showTitle);
    card.querySelectorAll("[data-stage]").forEach(function (e) {
      e.addEventListener("click", function () {
        showBrief(Number(e.dataset.stage));
      });
    });
  }
  function showBrief(n) {
    if (n < 1 || n > profile.data.unlocked) return;
    state = "brief";
    var stage = Picnic.STAGES[n - 1],
      r = profile.record(n);
    showOverlay(
      screenHeader("Stage " + n) +
        '<img class="brief-art" src="' +
        sceneThumb(stage.scene) +
        '" alt="' +
        stage.chapter +
        '"><h2 class="stage-title">' +
        stage.name +
        '</h2><p class="intro">' +
        stage.note +
        '</p><ul class="objective-list"><li>' +
        icon("star") +
        "Clear the bug quota</li><li>" +
        icon("star") +
        "Take no bites</li><li>" +
        icon("star") +
        stage.skill +
        '</li></ul><p class="tip">' +
        stage.hint +
        "</p>" +
        medalsHTML(r.medals) +
        '<button class="btn" id="btnStart">Protect this picnic' +
        icon("play") +
        '</button><p class="save-note">' +
        (settings.assist
          ? "Assist mode · gentler bugs, separate records"
          : "Three independent medals. Earn them over any number of attempts.") +
        "</p>",
    );
    backTo(showChapters);
    on("btnStart", function () {
      profile.data.active = n;
      persist();
      if (!profile.data.tutorial) startTutorial(n);
      else beginStage(n);
    });
  }
  function beginStage(n) {
    quick = null;
    if (profile.data.citronella.cleanStage !== n - 1) profile.breakCleanRun();
    level = n;
    sceneIdx = Picnic.STAGES[n - 1].scene;
    currentStage = Picnic.STAGES[n - 1];
    score = 0;
    health = MAX_HEALTH;
    bestCombo = 0;
    totalSquashed = 0;
    bitesTaken = 0;
    friendliesHurt = 0;
    webKills = 0;
    websSpun = 0;
    profile.data.active = n;
    persist();
    completion = null;
    startLevel();
  }
  function startLevel() {
    hideOverlay();
    cfg = levelConfig(level);
    if (quick) {
      cfg.swarmEvery = 9;
      cfg.swarmSize = 3;
      cfg.spiders = 2;
    }
    squashed = 0;
    combo = 0;
    bestCombo = 0;
    mosquitoes = [];
    friendlies = [];
    webs = [];
    fx = [];
    gesture.active = false;
    gesture.pts = [];
    activePointer = null;
    spawnTimer = 0.7;
    swarmTimer = cfg.swarmEvery > 0 ? 5 : 0;
    friendlyTimer = 0;
    pendingClear = false;
    armFlash = 0;
    shake = 0;
    sceneFade = reducedMotion() ? 0 : 1;
    swarmBanner = 0;
    stageTime = 0;
    gustTime = 0;
    swarmLead = 0;
    stageFriendliesSeen = 0;
    spawnCount = 0;
    currentStage = Picnic.STAGES[level - 1];
    state = "playing";
    lastT = 0;
    spawnFriendly("spider");
    spawnFriendly("firefly");
    renderHud();
    paintScene();
    coach.hidden = true;
    audio.unlock();
    audio.ambience(true);
    announce(quick ? "45-Second Picnic started" : currentStage.name + " · " + currentStage.skill);
  }
  function showQuickBrief() {
    state = "quickbrief";
    var gentle = settings.assist;
    showOverlay(
      '<p class="eyebrow">Quick play · Amsterdam Canal</p><h1>45-Second Picnic</h1>' +
      '<p class="intro">Swat for streaks, or circle spiders to let their webs work while you tap. ' +
      'Bites break your streak and cost up to ' + QUICK_BITE_PENALTY + ' points, but the picnic keeps going.</p>' +
      '<p class="tip">' + (gentle ? "Gentle" : "Standard") + ' best: ' +
      quickRecords.best(gentle).toLocaleString() + ' · Your adventure progress stays put.</p>' +
      '<button class="btn" id="btnQuickStart">Start picnic' + icon("play") +
      '</button><button class="btn secondary" id="btnQuickHome">Home</button>'
    );
    on("btnQuickStart", beginQuick);
    on("btnQuickHome", showTitle);
  }
  function beginQuick() {
    quick = { left: QUICK_SECONDS, shown: null, assist: settings.assist };
    level = 1;
    sceneIdx = 0;
    score = 0;
    health = MAX_HEALTH;
    totalSquashed = 0;
    bitesTaken = 0;
    friendliesHurt = 0;
    webKills = 0;
    websSpun = 0;
    completion = null;
    startLevel();
  }
  function finishQuick() {
    if (state !== "playing" || !quick) return;
    state = "quickresult";
    gesture.active = false;
    gesture.pts = [];
    activePointer = null;
    audio.ambience(false);
    var newBest = quickRecords.record(score, quick.assist);
    audio.play(newBest ? "win" : "click");
    showOverlay(
      '<div class="result-mark">' + icon("leaf") +
      '</div><h1>Picnic complete!</h1><p class="intro">' +
      (quick.assist ? "Gentle" : "Standard") + ' · ' +
      (newBest ? "New personal best!" : "Personal best: " + quickRecords.best(quick.assist).toLocaleString()) +
      '</p><div class="stats"><div class="stat"><b>' + score.toLocaleString() +
      '</b><i>Score</i></div><div class="stat"><b>' + bestCombo +
      '</b><i>Best streak</i></div><div class="stat"><b>' + webKills +
      '</b><i>Web catches</i></div></div>' +
      '<button class="btn" id="btnQuickRetry">One more picnic' + icon("retry") +
      '</button><button class="btn secondary" id="btnQuickHome">Home</button>'
    );
    on("btnQuickRetry", beginQuick);
    on("btnQuickHome", showTitle);
  }
  function levelClear() {
    if (state !== "playing") return;
    state = "levelclear";
    score += health * 25 + bestCombo * 10;
    audio.play("win");
    completion = profile.complete(
      level,
      {
        score: score,
        streak: bestCombo,
        webs: webKills,
        bites: bitesTaken,
        friends: friendliesHurt,
        friendliesSeen: stageFriendliesSeen,
      },
      settings.assist,
    );
    renderHud();
    var names = ["Stage", "Bites", currentStage.goal === "web" ? "Webs" : currentStage.goal === "streak" ? "Streak" : "Friends"],
      reasons = [
        "Quota complete",
        bitesTaken + " bites taken",
        currentStage.goal === "web"
          ? webKills + "/" + currentStage.target + " web catches"
          : currentStage.goal === "streak"
            ? bestCombo + "/" + currentStage.target + " best streak"
            : friendliesHurt + " friendly bugs hurt",
      ];
    var html =
      '<div class="result"><div class="result-mark">' +
      icon("leaf") +
      "</div><h1>" +
      (level === TOTAL_LEVELS ? "Every picnic protected!" : "Picnic protected!") +
      '</h1><p class="intro">' +
      currentStage.name +
      " · " +
      (settings.assist ? "Assist" : "Standard") +
      '</p><div class="medal-shelf">';
    for (var i = 0; i < 3; i++)
      html +=
        '<div class="medal ' +
        (completion.earned[i] ? "won" : "") +
        '"><div>' +
        icon("star") +
        "</div><b>" +
        names[i] +
        "</b><small>" +
        (completion.earned[i] ? "Earned this time" : reasons[i]) +
        "</small></div>";
    html +=
      '</div><div class="stats"><div class="stat"><b>' +
      bestCombo +
      '</b><i>Best streak</i></div><div class="stat"><b>' +
      score.toLocaleString() +
      '</b><i>Stage score</i></div><div class="stat"><b>' +
      webKills +
      '</b><i>Web catches</i></div></div><p class="result-note">' +
      (completion.newBest
        ? "A new personal best!"
        : "Best score: " + completion.record.score.toLocaleString()) +
      " · " +
      completion.record.medals.filter(Boolean).length +
      "/3 medals collected</p>";
    if (completion.bandEarned)
      html += '<aside class="wristband-reward" role="status"><b>🎉 You won a citronella wristband!</b><p>Two stages in a row without a sting! Your green wristband now protects your wrist and hand.</p><small>A sting on your forearm removes it.</small></aside>';
    if (level < TOTAL_LEVELS)
      html +=
        '<button id="btnNext" class="btn">Next stage' +
        icon("play") +
        "</button>";
    else
      html +=
        '<p class="tip">You held every picnic, from the canal to the canopy. Revisit your favorite stages to collect the remaining medals.</p><button id="btnNext" class="btn">Your adventure' +
        icon("book") +
        "</button>";
    html +=
      '<div class="split-actions"><button class="btn secondary" id="btnRetry">' +
      icon("retry") +
      'Try again</button><button class="btn secondary" id="btnMap">' +
      icon("book") +
      "Map</button></div>" +
      saveNotice() +
      "</div>";
    showOverlay(html);
    on("btnNext", function () {
      if (level < TOTAL_LEVELS) showBrief(level + 1);
      else showChapters();
    });
    on("btnRetry", function () {
      beginStage(level);
    });
    on("btnMap", showChapters);
    notifyAwards(completion.awards);
  }
  function endGame() {
    profile.breakCleanRun();
    state = "gameover";
    mosquitoes = [];
    webs = [];
    friendlies = [];
    gesture.active = false;
    renderHealth();
    showOverlay(
      '<div class="result-mark">' +
        icon("leaf") +
        '</div><h1>The bugs won<br>this round.</h1><p class="intro">' +
        currentStage.name +
        " · You cleared " +
        squashed +
        "/" +
        cfg.quota +
        '.</p><div class="stats"><div class="stat"><b>' +
        score +
        '</b><i>Stage score</i></div><div class="stat"><b>' +
        bestCombo +
        '</b><i>Best streak</i></div></div><p class="tip">' +
        currentStage.hint +
        '</p><button class="btn" id="btnRetry">One more picnic' +
        icon("retry") +
        '</button><button class="btn secondary" id="btnMap">' +
        icon("book") +
        'Map</button><p class="save-note">Your collected medals and unlocked stages are safe.</p>',
    );
    on("btnRetry", function () {
      beginStage(level);
    });
    on("btnMap", showChapters);
  }
  function pauseGame() {
    if (state !== "playing" && state !== "tutorial") return;
    var was = state;
    state = "paused";
    gesture.active = false;
    gesture.pts = [];
    activePointer = null;
    showPause(was);
  }
  function showPause(was) {
    was = was || "playing";
    state = "paused";
    audio.suspend();
    showOverlay(
      '<div class="result-mark">' +
        icon("leaf") +
        '</div><h1>A little breather.</h1><p class="intro">Your picnic can wait.</p><button class="btn" id="btnResume">Resume' +
        icon("play") +
        '</button><button class="btn secondary" id="btnPauseSettings">' +
        icon("gear") +
        'Settings</button><div class="split-actions"><button class="btn ghost" id="btnRestart">' +
      (quick ? "Restart picnic" : "Restart stage") +
      '</button><button class="btn ghost" id="btnMap">' +
      (quick ? "Home" : "Chapter map") + '</button></div>',
    );
    on("btnResume", function () {
      audio.unlock();
      hideOverlay();
      state = was;
      lastT = 0;
      if (was === "tutorial") renderCoach();
      else audio.ambience(true);
    });
    on("btnPauseSettings", function () {
      showSettings(function () {
        showPause(was);
      });
    });
    on("btnRestart", function () {
      if (quick) beginQuick();
      else beginStage(level);
    });
    on("btnMap", quick ? showTitle : showChapters);
  }
  function showSettings(returnTo) {
    returnTo = returnTo || showTitle;
    var options = [
      ["sound", "Sound effects", "Swats, silk and celebrations"],
      ["ambience", "Quiet ambience", "A soft background tone during play"],
      ["motion", "Motion effects", "Screen shake and scene fades"],
      ["contrast", "High contrast", "Clear outlines around bugs"],
      [
        "assist",
        "Gentle mode",
        "Slower bugs, longer bite timers; separate records",
      ],
      ["haptics", "Haptic feedback", "On supported devices only"],
    ];
    var html =
      screenHeader("Make it yours") +
      '<p class="intro">A comfortable picnic is a better picnic.</p><div class="settings-list">';
    options.forEach(function (o) {
      html +=
        '<label class="setting"><span><b>' +
        o[1] +
        "</b><small>" +
        o[2] +
        '</small></span><input type="checkbox" data-setting="' +
        o[0] +
        '" ' +
        (settings[o[0]] ? "checked" : "") +
        " " +
        (o[0] === "assist" && state === "paused" ? "disabled" : "") +
        "></label>";
    });
    html +=
      '</div><p class="save-note">Device reduced-motion preferences are always respected. Gentle mode can be changed between stages.</p><button id="btnTutorial" class="btn secondary">Learn the ropes</button>' +
      saveNotice();
    showOverlay(html);
    backTo(returnTo);
    card.querySelectorAll("[data-setting]").forEach(function (input) {
      input.addEventListener("change", function () {
        settings[input.dataset.setting] = input.checked;
        applySettings();
        persist();
        audio.unlock();
        audio.play("click");
      });
    });
    on("btnTutorial", function () {
      startTutorial(profile.data.active);
    });
  }
  function showGuide() {
    state = "guide";
    var p = profile.data,
      html =
        screenHeader("Field guide") +
        '<p class="journal-title">' +
        p.settings.title +
        '</p><div class="field-notes"><article><h2>The mosquito</h2><p>Long legs. Pointy nose. Uninvited. Tap to swat it before its bite ring runs out.</p></article><article><h2>The firefly</h2><p>A golden glow means a friend. Let it float past; it will never bite.</p></article><article><h2>Your spider ally</h2><p>Draw a closed loop around a spider. It weaves at its dotted perch. Each web holds three mosquitoes.</p></article><article><h2>The fly</h2><p>Round body, red eyes, short legs. From Chapter 3, swat these non-biting visitors for the same points and quota credit as mosquitoes.</p></article><article><h2>Citronella wristband</h2><p>Clear two consecutive stages without a mosquito sting to earn a yellow-green wristband. Bugs stay off your wrist and hand; a forearm sting removes it. Protection carries across stages and saves.</p></article><article><h2>The darter</h2><p>A gold ring warns of a quick dive. Found in the treehouse stages. Catch it during the wind-up.</p></article></div><h2 class="section-title">Little victories</h2><div class="achievement-list">';
    Picnic.ACHIEVEMENTS.forEach(function (a) {
      var earned = p.achievements.indexOf(a.id) >= 0;
      html +=
        '<article class="achievement ' +
        (earned ? "unlocked" : "") +
        '"><span class="achievement-icon">' +
        icon(earned ? "star" : "lock") +
        "</span><div><h3>" +
        a.name +
        "</h3><p>" +
        a.description +
        "</p><small>" +
        (earned
          ? "Unlocked · " + a.reward
          : (a.id === "designer" ? p.lifetime.webs + "/25 catches · " : "") +
            a.reward) +
        "</small></div></article>";
    });
    html +=
      '</div><h2 class="section-title">Your collection</h2><p class="intro">' +
      p.lifetime.swats.toLocaleString() +
      " swats · " +
      p.lifetime.webs.toLocaleString() +
      " web catches</p>";
    if (p.achievements.indexOf("gentle") >= 0)
      html +=
        '<button class="btn secondary" id="btnEffect">' +
        (settings.effect === "gold"
          ? "Use classic swat effect"
          : "Equip golden swat effect") +
        "</button>";
    var titles = [
      ["steady", "Steady Hand"],
      ["picnic", "Picnic Protector"],
      ["master", "Master Naturalist"],
    ];
    titles.forEach(function (t) {
      if (p.achievements.indexOf(t[0]) >= 0)
        html +=
          '<button class="title-choice" data-title="' +
          t[1] +
          '">' +
          (settings.title === t[1] ? "Equipped: " : "Equip title: ") +
          t[1] +
          "</button>";
    });
    if (p.achievements.indexOf("sunset") >= 0) {
      var scene = 0;
      for (var i = 0; i < TOTAL_LEVELS / 2; i++)
        if (
          p.completed.indexOf(i * 2 + 1) >= 0 &&
          p.completed.indexOf(i * 2 + 2) >= 0
        ) {
          scene = Picnic.STAGES[i * 2].scene;
          break;
        }
      html +=
        '<figure class="postcard"><img src="' +
        sceneThumb(scene) +
        '" alt="' +
        SCENES[scene].name +
        ' chapter postcard"><figcaption>A little memory from ' +
        SCENES[scene].name +
        "</figcaption></figure>";
    }
    html +=
      '<button class="btn secondary" id="guideTutorial">Practice with a spider</button>';
    showOverlay(html);
    backTo(showTitle);
    on("btnEffect", function () {
      settings.effect = settings.effect === "gold" ? "classic" : "gold";
      persist();
      showGuide();
    });
    on("guideTutorial", function () {
      startTutorial(profile.data.active);
    });
    card.querySelectorAll("[data-title]").forEach(function (e) {
      e.addEventListener("click", function () {
        settings.title = e.dataset.title;
        persist();
        showGuide();
      });
    });
  }
  function startTutorial(next) {
    quick = null;
    tutorialReturn = next || 1;
    level = 1;
    sceneIdx = 0;
    cfg = levelConfig(1);
    currentStage = Picnic.STAGES[0];
    state = "tutorial";
    tutorialStep = 1;
    tutorialDemo = false;
    score = 0;
    health = MAX_HEALTH;
    squashed = 0;
    combo = 0;
    bestCombo = 0;
    mosquitoes = [];
    friendlies = [];
    webs = [];
    fx = [];
    shake = 0;
    sceneFade = 0;
    activePointer = null;
    gesture.active = false;
    hideOverlay();
    renderHud();
    spawnMosquito({ x: W * 0.5, y: H * 0.35 });
    mosquitoes[0].t = 999;
    mosquitoes[0].scale = 1;
    paintScene();
    lastT = 0;
    renderCoach();
  }
  function renderCoach() {
    coach.hidden = false;
    var copy =
      tutorialStep === 1
        ? "<b>Meet your uninvited guest.</b><p>Tap the mosquito to swat it.</p>"
        : tutorialStep === 2
          ? '<b>That glow means a friend.</b><p>Fireflies never bite. Let them fly.</p><button id="coachNext">Meet your spider ally</button>'
          : tutorialStep === 3
            ? "<b>A little teamwork.</b><p>Draw a closed circle around the spider.</p>"
            : '<b>A perfect partnership.</b><p>Your spider catches mosquitoes for you.</p><button id="coachPlay">Protect the picnic</button>';
    coach.innerHTML =
      copy +
      '<button class="coach-skip" id="coachSkip">' +
      (tutorialStep === 4 ? "Back to chapters" : "Skip practice") +
      "</button>";
    on("coachNext", function () {
      tutorialStep = 3;
      friendlies = [];
      var f = spawnFriendly("spider");
      f.x = W * 0.5;
      f.y = H * 0.32;
      f.tx = f.x;
      f.ty = f.y;
      f.pickTimer = 999;
      f.scale = 1;
      renderCoach();
    });
    on("coachPlay", function () {
      profile.data.tutorial = true;
      persist();
      coach.hidden = true;
      beginStage(tutorialReturn);
    });
    on("coachSkip", function () {
      profile.data.tutorial = true;
      persist();
      coach.hidden = true;
      showChapters();
    });
  }
  function tutorialSwat() {
    mosquitoes = [];
    audio.play("swat", 1);
    tutorialStep = 2;
    var f = spawnFriendly("firefly");
    f.x = W * 0.5;
    f.y = H * 0.3;
    f.scale = 1;
    renderCoach();
  }
  function updateTutorial(dt) {
    if (tutorialStep === 1) {
      mosquitoes.forEach(function (m) {
        m.wing += dt * 34;
      });
      return;
    }
    updateFriendlies(dt);
    updateWebs(dt);
    if (tutorialStep === 3) {
      var web = webs[0];
      if (web && web.build >= 1 && !tutorialDemo) {
        tutorialDemo = true;
        spawnMosquito({ x: web.x, y: web.y });
        var m = mosquitoes[0];
        m.mode = "stuck";
        m.web = web;
        m.stuckT = 0.8;
        m.scale = 1;
        web.reserved = 1;
      }
      if (tutorialDemo) updateMosquitoes(dt);
    }
  }
  function renderHealth() {
    elHealth.setAttribute("role", "img");
    elHealth.setAttribute(
      "aria-label",
      health + " of " + MAX_HEALTH + " health",
    );
    elHealth.innerHTML = "";
    for (var i = 0; i < MAX_HEALTH; i++)
      elHealth.innerHTML +=
        '<span class="health-seed ' +
        (i < health ? "full" : "") +
        '" aria-hidden="true"></span>';
  }
  function updateQuickClock() {
    var seconds = Math.ceil(quick.left);
    if (seconds === quick.shown) return;
    quick.shown = seconds;
    elProg.style.width = (seconds / QUICK_SECONDS) * 100 + "%";
    document.getElementById("quotaText").textContent = seconds + "s left";
  }
  function updateProgress() {
    if (quick) {
      updateQuickClock();
      updateCombo();
      return;
    }
    elProg.style.width = Math.min(100, (squashed / cfg.quota) * 100) + "%";
    document.getElementById("quotaText").textContent =
      squashed + " / " + cfg.quota + " cleared";
    updateCombo();
  }
  function updateCombo() {
    document.getElementById("comboText").textContent =
      combo > 0
        ? combo + " streak · ×" + Math.min(1 + (combo - 1) * 0.1, 3).toFixed(1)
        : "Ready to swat";
  }
  function renderBand() {
    document.getElementById("bandStatus").textContent = quick
      ? ""
      : profile.data.citronella.band
      ? "Citronella wristband · wrist & hand protected"
      : "Wristband: clear 2 consecutive stages without a sting";
  }
  function renderHud() {
    renderBand();
    document.getElementById("campaignLabel").hidden = !!quick;
    document.getElementById("quickLabel").hidden = !quick;
    document.getElementById("healthCell").hidden = !!quick;
    elLvl.textContent = Math.ceil(level / 2);
    document.getElementById("stageNum").textContent = ((level - 1) % 2) + 1;
    elScore.textContent = score;
    elScene.textContent =
      (quick ? SCENES[sceneIdx].name : Picnic.STAGES[level - 1].name) +
      ((quick ? quick.assist : settings.assist) ? " · Gentle" : "");
    renderHealth();
    updateProgress();
  }
  function updateEncounters(dt) {
    stageTime += dt;
    if (currentStage.weather) {
      var cycle = stageTime % 10;
      gustTime = cycle > 6 ? Math.sin(((cycle - 6) / 4) * Math.PI) * 65 : 0;
    }
    if (cfg.swarmEvery > 0 && swarmTimer < 1.2 && swarmLead <= 0) {
      swarmLead = 1.2;
      swarmSide = Math.floor(stageTime / 5) % 2 === 0;
      audio.play("click");
    }
    if (swarmLead > 0) swarmLead = Math.max(0, swarmLead - dt);
  }
  function drawEncounterHints() {
    ctx.save();
    ctx.textAlign = "center";
    ctx.font = "700 14px system-ui";
    ctx.fillStyle = "#fff4d8";
    ctx.strokeStyle = "#163c32";
    ctx.lineWidth = 5;
    var text = "";
    if (currentStage.weather && stageTime % 10 > 4.5)
      text = gustTime ? "Breeze →" : "Breeze approaching →";
    if (swarmLead > 0)
      text = swarmSide ? "← Swarm approaching" : "Swarm approaching →";
    if (text) {
      ctx.strokeText(text, W / 2, 34);
      ctx.fillText(text, W / 2, 34);
    }
    friendlies.forEach(function (f) {
      if (f.kind !== "spider" || f.mode !== "idle") return;
      var p = webPerch(f);
      ctx.strokeStyle = "rgba(255,244,216,.6)";
      ctx.setLineDash([3, 6]);
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(p.x, p.y, 25, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
    });
    ctx.restore();
  }
  function webPerch(f) {
    return {
      x: clamp(f.x < W * 0.5 ? W * 0.35 : W * 0.65, 50, W - 50),
      y: Math.max(90, arm.y * 0.48),
    };
  }
  document.getElementById("pauseBtn").addEventListener("click", pauseGame);
  document.addEventListener("keydown", function (e) {
    if (e.key === "Escape" && (state === "playing" || state === "tutorial"))
      pauseGame();
  });
  document.addEventListener(
    "pointerdown",
    function () {
      audio.unlock();
    },
    { passive: true },
  );
  applySettings();
  if ("serviceWorker" in navigator && /^https?:$/.test(location.protocol))
    navigator.serviceWorker.register("./sw.js").catch(function () {
      /* Direct/local play remains available. */
    });

  // ================================================================= BOOT
  resize();
  showTitle();
  rafId = requestAnimationFrame(frame);
})();
