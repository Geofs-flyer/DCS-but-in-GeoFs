// ==UserScript==
// @name         GeoStrike — DOGFIGHT
// @namespace    geofs.strike.dogfight
// @version      6.8.1
// @description  On-demand F-16 dogfights with a real energy and stall model, plus a moving enemy convoy to strafe.
// @author       GeoStrike workbench
// @match        *://*.geo-fs.com/*
// @match        *://geo-fs.com/*
// @match        *://*.geofs.com/*
// @match        *://geofs.com/*
// @run-at       document-idle
// @inject-into  page
// @sandbox      raw
// @noframes
// @grant        none
// ==/UserScript==

/*
  6.3 — the SAM network is gone (batteries, radar-guided launches, launch
  warnings), but countermeasures are back where they belong: Q pops a burst of
  flares to talk a heater off your tail, and the bandits still dump theirs when
  one of your AIM-9s is closing. The bandits also fight smarter: they extend
  when they are out of energy, yo-yo instead of blowing past you, use the
  vertical when they own the energy, and they will follow you all the way down
  to the deck — pulling late, so a badly flown one still flies into the hill.

  The old note, for the record. F-16 bandits
  spawn dead ahead of your nose, head-on, and merge into a proper engagement.
  Each one flies a real energy model: lift-limited G, induced drag, gravity
  along the flight path, and a genuine stall below stall speed, where the nose
  falls and the controls go soft until it builds speed back. They mostly fly a
  two-circle fight and some reverse into a one-circle fight.
  A moving convoy of seven vehicles and eight dismounts is still there to
  strafe, and up to three Navy F/A-18s can join your wing.

  Paste this ENTIRE script into a userscript manager with page-context
  execution enabled, or into the GeoFS page's developer console. GeoFS must be
  fully loaded in a WebGL-capable browser.

  Controls: U cycles rockets / AIM-9, L fires the selected weapon, shift+U
  rearms, T held gun, Q flares, M MFD mode, S lock the pod, D next target.

  Keep @grant none: the script needs GeoFS's own page objects.
*/

(function () {
  'use strict';

  if (window.__STRIKE) {
    console.log('[STRIKE] already online');
    return;
  }
  window.__STRIKE = true;

  var CONFIG = {
    columnHeight: 24,
    smokeGap: 170,
    rocketSmokeGap: 50,
    smokeLife: 10,
    gunRpm: 900,
    gunSpeed: 1050,
    gunLife: 2.2,
    gunMuzzle: null,
    gunTargetSpan: 10,
    rocketDamage: 2,
    banditCount: 2,
    banditSpeed: 235,
    banditMaxSpeed: 350,
    banditEngage: 60000,
    banditFireRange: 3200,
    banditReload: 4.2,
    banditSpawnDistance: 16000,
    wingmanGun: 1000,
    wingmanRockets: 16,
    wingmanSpeed: 215,
    aim9Range: 9000,
    aim9Lock: 1.2,
    aim9Speed: 880,
    aim9TurnG: 28,
    aim9Life: 12,
    playerAim9: 4,
    playerRockets: 16,
    rocketGap: 0.5,
    playerFlares: 30,
    flareBurst: 4,
    flareGap: 0.14,
    flareCooldown: 1.1,
    playerHp: 8,
    banditAim9: 4,
    banditAim9Reload: 16,
    maxBandits: 7,
    maxWingmen: 3,
    mgRange: 2400,
    podHold: 5,
    scopeSpan: 40000,
    scopeSize: 210
  };

  var R = 6371000;
  var D2R = Math.PI / 180;
  var RAD2D = 180 / Math.PI;

  var state = {
    bullets: [],
    gunHeld: false,
    gunAt: 0,
    funnelUntil: 0,
    sead: [],
    bursts: [],
    smoke: [],
    columns: [],
    shake: { amp: 0, until: 0 },
    bandits: [],
    banditsSpawned: false,
    wingman: null,
    escorts: [],
    wingmanMode: 'AUTO',
    comms: [],
    weather: '',
    wrecks: [],
    simTime: 0,
    paused: false,
    down: false,
    kills: 0,
    hitUntil: 0,
    ppos: null,
    palt: 0,
    pvel: null,
    weaponFrame: null,
    plla: null,
    heading: 0,
    prevPos: null,
    prevT: 0,
    flashText: '',
    flashUntil: 0,
    canvas: null,
    projector: null,
    hud: null,
    hudAt: 0,
    aim9: [],
    flares: [],
    aim9Left: 4,
    flaresLeft: 30,
    flareAt: -99,
    aim9Target: null,
    aim9LockT: 0,
    rocketsLeft: 16,
    rocketQueue: 0,
    rocketNext: 0,
    rocketShot: 0,
    weapon: 'ROCKETS',
    playerHp: 8,
    panelOpen: 'main',
    lastError: '',
    fx: [],
    mission: null
  };

  /* ----------------------------- math ----------------------------- */

  var EARTH_A = 6378137;
  var EARTH_E2 = 6.6943799901413165e-3;
  function ecef(lat, lon, alt) {
    var phi = lat * D2R, lam = lon * D2R;
    var s = Math.sin(phi), c = Math.cos(phi);
    var n = EARTH_A / Math.sqrt(1 - EARTH_E2 * s * s);
    return { x: (n + alt) * c * Math.cos(lam), y: (n + alt) * c * Math.sin(lam), z: (n * (1 - EARTH_E2) + alt) * s };
  }

  function toLla(v) {
    var p = Math.sqrt(v.x * v.x + v.y * v.y);
    if (p < 1e-6) return { lat: v.z < 0 ? -90 : 90, lon: 0, alt: Math.abs(v.z) - 6356752.314245179 };
    var phi = Math.atan2(v.z, p * (1 - EARTH_E2));
    for (var i = 0; i < 6; i++) {
      var s = Math.sin(phi);
      var n = EARTH_A / Math.sqrt(1 - EARTH_E2 * s * s);
      phi = Math.atan2(v.z + EARTH_E2 * n * s, p);
    }
    var sin = Math.sin(phi), cos = Math.cos(phi);
    var radius = EARTH_A / Math.sqrt(1 - EARTH_E2 * sin * sin);
    return { lat: phi * RAD2D, lon: Math.atan2(v.y, v.x) * RAD2D, alt: p * cos + v.z * sin - radius * (1 - EARTH_E2 * sin * sin) };
  }

  function sub(a, b) { return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z }; }
  function add(a, b) { return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z }; }
  function mul(a, k) { return { x: a.x * k, y: a.y * k, z: a.z * k }; }
  function len(a) { return Math.sqrt(a.x * a.x + a.y * a.y + a.z * a.z); }
  function unit(a) { var l = len(a) || 1; return mul(a, 1 / l); }
  function dist(a, b) { return len(sub(a, b)); }

  function segDist(a, b, p) {
    var ab = sub(b, a);
    var ap = sub(p, a);
    var l2 = ab.x * ab.x + ab.y * ab.y + ab.z * ab.z;
    if (l2 < 1e-9) return len(ap);
    var t = (ap.x * ab.x + ap.y * ab.y + ap.z * ab.z) / l2;
    t = Math.max(0, Math.min(1, t));
    return dist(add(a, mul(ab, t)), p);
  }

  function bearingRange(lat1, lon1, lat2, lon2) {
    var p1 = lat1 * D2R;
    var p2 = lat2 * D2R;
    var dl = (lon2 - lon1) * D2R;
    var y = Math.sin(dl) * Math.cos(p2);
    var x = Math.cos(p1) * Math.sin(p2) - Math.sin(p1) * Math.cos(p2) * Math.cos(dl);
    var hs = Math.sin((p2 - p1) / 2) * Math.sin((p2 - p1) / 2) +
      Math.cos(p1) * Math.cos(p2) * Math.sin(dl / 2) * Math.sin(dl / 2);
    return { brg: Math.atan2(y, x), d: 2 * R * Math.asin(Math.min(1, Math.sqrt(hs))) };
  }

  /* --------------------------- engine hooks ----------------------- */

  function C3() {
    if (window.Cesium) return window.Cesium;
    var g = window.geofs;
    if (g && g.api && g.api.Cesium) return g.api.Cesium;
    return null;
  }

  function getViewer() {
    var g = window.geofs;
    return g && g.api && g.api.viewer ? g.api.viewer : null;
  }

  function readPlayer() {
    var g = window.geofs;
    if (!g || !g.aircraft || !g.aircraft.instance) return null;
    var inst = g.aircraft.instance;
    var cand = [];
    if (inst.llaLocation) cand.push(inst.llaLocation);
    if (inst.location) cand.push(inst.location);
    if (g.animation && g.animation.values && g.animation.values.llaLocation) {
      cand.push(g.animation.values.llaLocation);
    }
    for (var i = 0; i < cand.length; i++) {
      var c = cand[i];
      if (c && typeof c[0] === 'number' && typeof c[1] === 'number') {
        var alt = typeof c[2] === 'number' && isFinite(c[2]) ? c[2] : null;
        if (alt === null) {
          var v = g.animation && g.animation.values;
          alt = v && typeof v.altitude === 'number' ? v.altitude * 0.3048 : 0;
        }
        return { lat: c[0], lon: c[1], alt: Math.max(0, alt) };
      }
    }
    return null;
  }

  function findProjector() {
    var C = C3();
    var viewer = getViewer();
    if (!C || !viewer || !viewer.scene) return null;
    var scene = viewer.scene;

    function inFront(cartesian) {
      var cam = scene.camera;
      if (!cam || !cam.positionWC || !cam.directionWC) return true;
      var d = C.Cartesian3.subtract(cartesian, cam.positionWC, new C.Cartesian3());
      return C.Cartesian3.dot(d, cam.directionWC) > 0;
    }

    function make(projectFn, kind) {
      return {
        kind: kind,
        project: function (lat, lon, alt) {
          var cart;
          try {
            cart = C.Cartesian3.fromDegrees(lon, lat, alt || 0);
          } catch (e) { return null; }
          if (!inFront(cart)) return null;
          var p;
          try { p = projectFn(cart); } catch (e) { return null; }
          if (!p || !isFinite(p.x) || !isFinite(p.y)) return null;
          return { x: p.x, y: p.y };
        }
      };
    }

    if (C.SceneTransforms && typeof C.SceneTransforms.worldToWindowCoordinates === 'function') {
      return make(function (cart) {
        return C.SceneTransforms.worldToWindowCoordinates(scene, cart);
      }, 'worldToWindowCoordinates');
    }
    if (typeof scene.cartesianToCanvasCoordinates === 'function') {
      return make(function (cart) {
        return scene.cartesianToCanvasCoordinates(cart);
      }, 'cartesianToCanvasCoordinates');
    }
    return null;
  }

  /* --------------------------- overlay canvas --------------------- */

  var OVERLAY_CSS =
    '#sam-overlay{position:fixed;inset:0;width:100vw;height:100vh;z-index:9990;pointer-events:none;display:block}' +
    '#sam-stack{position:fixed;top:84px;right:14px;z-index:99998;width:228px;display:flex;flex-direction:column;gap:8px}' +
    '#sam-net,#sam-spawner{padding:9px 10px 8px;border:1px solid rgba(224,178,74,.45);border-radius:5px;background:rgba(8,10,14,.88);color:#e9e4d9;font:11px/1.45 ui-monospace,SFMono-Regular,Menlo,monospace;letter-spacing:.05em;box-shadow:0 12px 34px rgba(0,0,0,.55)}' +
    '#sam-net .hd,#sam-spawner .hd{display:flex;align-items:center;gap:6px;font-size:10px;letter-spacing:.16em;color:#e0b24a;margin-bottom:6px;cursor:pointer;user-select:none}' +
    '#sam-net .hd .caret,#sam-spawner .hd .caret{margin-left:auto;font-size:9px;color:#9aa2ad;transition:transform .15s}' +
    '#sam-net.collapsed .hd,#sam-spawner.collapsed .hd{margin-bottom:0}' +
    '#sam-net.collapsed .hd .caret,#sam-spawner.collapsed .hd .caret{transform:rotate(-90deg)}' +
    '#sam-net.collapsed .gr,#sam-net.collapsed .cm,#sam-net.collapsed .row,#sam-net.collapsed .full,#sam-net.collapsed .comms,#sam-net.collapsed .hint,#sam-net.collapsed .diag,#sam-spawner.collapsed .gr,#sam-spawner.collapsed .cm,#sam-spawner.collapsed .hint{display:none}' +
    '#sam-net .hd i,#sam-spawner .hd i{width:6px;height:6px;border-radius:50%;background:#3fbf7f;display:inline-block}' +
    '#sam-net .hd i.bad{background:#ff5a3c}' +
    '#sam-spawner .hd i{background:#e0b24a}' +
    '#sam-net .gr,#sam-spawner .gr{display:grid;grid-template-columns:auto 1fr;gap:2px 8px;font-size:10px;color:#9aa2ad}' +
    '#sam-net .gr b,#sam-spawner .gr b{color:#e9e4d9;font-weight:500;text-align:right}' +
    '#sam-net .cm,#sam-spawner .cm{display:flex;gap:6px;margin-top:8px}' +
    '#sam-net button,#sam-spawner button{flex:1;padding:5px 4px;border:1px solid rgba(224,178,74,.35);border-radius:3px;background:rgba(224,178,74,.1);color:#e0b24a;font:10px ui-monospace,monospace;letter-spacing:.1em;cursor:pointer}' +
    '#sam-net button:hover,#sam-spawner button:hover{background:rgba(224,178,74,.22)}' +
    '#sam-net button.on,#sam-spawner button.on{background:rgba(224,178,74,.4);color:#fff6d8;border-color:rgba(224,178,74,.8)}' +
    '#sam-net .row{display:flex;gap:6px;margin-top:6px}' +
    '#sam-net .row button{flex:0 0 38px}' +
    '#sam-net .full{display:flex;margin-top:6px}' +
    '#sam-net .full button{flex:1;border-color:rgba(255,90,60,.45);background:rgba(255,90,60,.12);color:#ff8a72}' +
    '#sam-net .full button:hover{background:rgba(255,90,60,.24)}' +
    '#sam-net .full button.spawn{border-color:rgba(224,178,74,.4);background:rgba(224,178,74,.12);color:#e0b24a}' +
    '#sam-net .full button.spawn:hover{background:rgba(224,178,74,.22)}' +
    '#sam-net select{flex:1;min-width:0;padding:4px 3px;border:1px solid rgba(224,178,74,.3);border-radius:3px;background:rgba(14,18,24,.95);color:#e6c063;font:10px ui-monospace,monospace;letter-spacing:.06em;cursor:pointer}' +
    '#sam-net .hint,#sam-spawner .hint{margin-top:6px;font-size:9px;color:#6d747e;letter-spacing:.08em}' +
    '#sam-net .diag{margin-top:5px;font-size:9px;color:#5c636d;letter-spacing:.06em;border-top:1px solid rgba(224,178,74,.16);padding-top:4px}' +
    '#sam-net .diag.warn{color:#ff8a72}' +
    '#sam-net .comms{margin-top:6px;border-top:1px solid rgba(224,178,74,.16);padding-top:4px}' +
    '#sam-net .comms div{font-size:9px;line-height:1.55;letter-spacing:.05em;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}' +
    '#sam-net .comms div.friendly{color:#7fe3b0}' +
    '#sam-net .comms div.alert{color:#ff8a72}' +
    '#sam-net .comms div.info{color:#c9b27a}' +
    '#sam-missions{padding:9px 10px 8px;border:1px solid rgba(224,178,74,.45);border-radius:5px;background:rgba(8,10,14,.88);color:#e9e4d9;font:11px/1.45 ui-monospace,SFMono-Regular,Menlo,monospace;letter-spacing:.05em;box-shadow:0 12px 34px rgba(0,0,0,.55)}' +
    '#sam-missions .hd{display:flex;align-items:center;gap:6px;font-size:10px;letter-spacing:.16em;color:#e0b24a;margin-bottom:6px;cursor:pointer;user-select:none}' +
    '#sam-missions .hd i{width:6px;height:6px;border-radius:50%;background:#e0b24a;display:inline-block}' +
    '#sam-missions .hd .caret{margin-left:auto;font-size:9px;color:#9aa2ad;transition:transform .15s}' +
    '#sam-missions.collapsed .hd{margin-bottom:0}' +
    '#sam-missions.collapsed .hd .caret{transform:rotate(-90deg)}' +
    '#sam-missions.collapsed .gr,#sam-missions.collapsed .cm,#sam-missions.collapsed .row,#sam-missions.collapsed .hint{display:none}' +
    '#sam-missions .gr{display:grid;grid-template-columns:auto 1fr;gap:2px 8px;font-size:10px;color:#9aa2ad}' +
    '#sam-missions .gr b{color:#e9e4d9;font-weight:500;text-align:right}' +
    '#sam-missions .cm{display:flex;gap:6px;margin-top:8px}' +
    '#sam-missions .row{display:flex;gap:6px;margin-top:6px}' +
    '#sam-missions button{flex:1;padding:5px 4px;border:1px solid rgba(224,178,74,.35);border-radius:3px;background:rgba(224,178,74,.1);color:#e0b24a;font:10px ui-monospace,monospace;letter-spacing:.1em;cursor:pointer}' +
    '#sam-missions button:hover{background:rgba(224,178,74,.22)}' +
    '#sam-missions select{flex:1;min-width:0;padding:4px 3px;border:1px solid rgba(224,178,74,.3);border-radius:3px;background:rgba(14,18,24,.95);color:#e6c063;font:10px ui-monospace,monospace;letter-spacing:.06em;cursor:pointer}' +
    '#sam-missions .hint{margin-top:6px;font-size:9px;color:#6d747e;letter-spacing:.08em}' +
    '#sam-mfd{position:fixed;left:14px;bottom:14px;z-index:99997;display:flex;flex-direction:column;gap:2px;padding:6px;border:1px solid rgba(150,162,172,.38);border-radius:4px;background:linear-gradient(#161a1d,#0a0d0f);box-shadow:0 18px 44px rgba(0,0,0,.6);font:9px ui-monospace,monospace;color:#cfd6dc;cursor:grab;user-select:none;touch-action:none}' +
    '#sam-mfd.dragging{cursor:grabbing;box-shadow:0 22px 54px rgba(0,0,0,.75),0 0 0 1px rgba(224,178,74,.55)}' +
    '#sam-mfd .mfd-row{display:flex;gap:5px;align-items:stretch}' +
    '#sam-mfd .mfd-col{display:flex;flex-direction:column;gap:4px;justify-content:center}' +
    '#sam-mfd button{width:42px;height:22px;padding:0;border:1px solid rgba(168,180,190,.35);border-radius:2px;background:rgba(206,218,228,.06);color:#c9d2da;font:8px ui-monospace,monospace;letter-spacing:.04em;cursor:pointer}' +
    '#sam-mfd button:hover{background:rgba(214,226,236,.22);color:#fff}' +
    '#sam-mfd button.on{background:rgba(232,242,250,.34);color:#06090b}' +
    '#sam-mfd canvas{width:232px;height:232px;display:block;background:#04070a;border:1px solid rgba(168,180,190,.25)}' +
    '#sam-mfd .mfd-foot{display:flex;justify-content:space-between;padding:2px 3px 0;color:#7d858d;font-size:8px;letter-spacing:.1em}' +
    '@media(max-width:620px){#sam-mfd{transform:scale(.74);transform-origin:bottom left}}';

  function buildOverlay() {
    if (!document.body) return null;
    var cv = document.getElementById('sam-overlay');
    if (!cv) {
      cv = document.createElement('canvas');
      cv.id = 'sam-overlay';
      document.body.appendChild(cv);
    }
    state.canvas = cv;
    return cv;
  }

  /* ------------------------------ smoke --------------------------- */

  var SPRITES = {};

  function softSprite(key, inner, outer) {
    if (SPRITES[key]) return SPRITES[key];
    var size = 64;
    var cv = document.createElement('canvas');
    cv.width = size;
    cv.height = size;
    var c = cv.getContext('2d');
    var g = c.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    g.addColorStop(0, inner);
    g.addColorStop(1, outer);
    c.fillStyle = g;
    c.fillRect(0, 0, size, size);
    SPRITES[key] = cv;
    return cv;
  }

  function smokeSprite() { return softSprite('smoke', 'rgba(232,207,176,0.9)', 'rgba(214,186,155,0)'); }

  function fireSprite() {
    if (SPRITES.fire) return SPRITES.fire;
    var size = 64;
    var cv = document.createElement('canvas');
    cv.width = size;
    cv.height = size;
    var c = cv.getContext('2d');
    var g = c.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    g.addColorStop(0, 'rgba(255,250,228,1)');
    g.addColorStop(0.42, 'rgba(255,158,48,0.86)');
    g.addColorStop(1, 'rgba(188,38,8,0)');
    c.fillStyle = g;
    c.fillRect(0, 0, size, size);
    SPRITES.fire = cv;
    return cv;
  }
  /* A burning flare pellet: a white-hot core with a yellow rim that fades to
     orange, not a flat smoke puff. */
  function flareSprite() {
    if (SPRITES.flare) return SPRITES.flare;
    var size = 64;
    var cv = document.createElement('canvas');
    cv.width = size;
    cv.height = size;
    var c = cv.getContext('2d');
    var g = c.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    g.addColorStop(0, 'rgba(255,255,255,1)');
    g.addColorStop(0.16, 'rgba(255,252,234,0.99)');
    g.addColorStop(0.32, 'rgba(255,228,158,0.86)');
    g.addColorStop(0.58, 'rgba(255,156,58,0.34)');
    g.addColorStop(1, 'rgba(255,96,16,0)');
    c.fillStyle = g;
    c.fillRect(0, 0, size, size);
    SPRITES.flare = cv;
    return cv;
  }
  /* the glow the pellet throws into the air around it */
  function haloSprite() { return softSprite('halo', 'rgba(255,184,96,0.4)', 'rgba(255,110,20,0)'); }
  function chaffSprite() { return softSprite('chaff', 'rgba(235,244,255,0.9)', 'rgba(190,206,224,0)'); }

  function drawPuff(ctx, img, x, y, r, alpha) {
    if (alpha <= 0.008 || r <= 0.4) return;
    ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
    ctx.drawImage(img, x - r, y - r, r * 2, r * 2);
    ctx.globalAlpha = 1;
  }

  function addSmoke(pos, size, ttl, alpha, kind, vel) {
    if (state.smoke.length > 640) state.smoke.shift();
    var life = ttl || CONFIG.smokeLife;
    var start = size || 4;
    var type = kind || 'light';
    state.smoke.push({
      pos: pos,
      vel: vel || null,
      lla: toLla(pos),
      life: life,
      ttl: life,
      size: start,
      grow: type === 'fire' ? start * 3 : type === 'white' ? start * 1.5 : start * 0.25,
      alpha: alpha == null ? 0.2 : alpha,
      kind: type
    });
  }

  /* ------------------------ cesium world layer -------------------- */

  var WORLD = { ready: false, tries: 0, pool: [], coll: null, smokeImg: null, fireImg: null, whiteImg: null, colors: {} };

  function initWorldLayer() {
    if (WORLD.ready || WORLD.tries > 4) return WORLD.ready;
    var C = C3();
    var viewer = getViewer();
    if (!C || !viewer || !viewer.scene || !viewer.scene.primitives) return false;
    if (!C.BillboardCollection || !C.Cartesian3) return false;
    WORLD.tries += 1;
    try {
      WORLD.smokeImg = smokeSprite().toDataURL();
      WORLD.fireImg = fireSprite().toDataURL();
      WORLD.whiteImg = softSprite('white', 'rgba(248,248,246,0.92)', 'rgba(226,229,231,0)').toDataURL();
      var coll = new C.BillboardCollection({ scene: viewer.scene });
      for (var i = 0; i < 640; i++) {
        WORLD.pool.push(coll.add({
          position: new C.Cartesian3(0, 0, 0),
          image: WORLD.smokeImg,
          scale: 1,
          sizeInMeters: true,
          show: false,
          color: C.Color.WHITE
        }));
      }
      viewer.scene.primitives.add(coll);
      WORLD.coll = coll;
      WORLD.ready = true;
      return true;
    } catch (e) {
      WORLD.ready = false;
      return false;
    }
  }

  function puffColor(C, a, kind) {
    var q = Math.max(0, Math.min(24, Math.round(a * 24)));
    var key = (kind || 'light') + q;
    if (!WORLD.colors[key]) {
      var base = kind === 'fire' ? C.Color.fromCssColorString('#ffa347')
        : kind === 'dark' ? C.Color.fromCssColorString('#2a2a2a')
          : kind === 'white' ? C.Color.fromCssColorString('#f4f4f1')
            : C.Color.WHITE;
      WORLD.colors[key] = base.withAlpha(q / 24);
    }
    return WORLD.colors[key];
  }

  function syncSmoke() {
    if (!WORLD.ready) return;
    var C = C3();
    var list = state.smoke;
    var n = Math.min(list.length, WORLD.pool.length);
    for (var i = 0; i < WORLD.pool.length; i++) {
      var b = WORLD.pool[i];
      if (i >= n) {
        if (b.show) b.show = false;
        continue;
      }
      var p = list[i];
      var pk = p.life / p.ttl;
      if (!b.cart) b.cart = new C.Cartesian3();
      C.Cartesian3.fromDegrees(p.lla.lon, p.lla.lat, p.lla.alt, C.Ellipsoid.WGS84, b.cart);
      b.position = b.cart;
      var cap = p.kind === 'fire' ? 90 : p.kind === 'white' ? 58 : 65;
      b.width = b.height = Math.max(1, Math.min(cap, p.size)) * 2;
      var img = p.kind === 'fire' ? WORLD.fireImg : p.kind === 'white' ? WORLD.whiteImg : WORLD.smokeImg;
      if (b.image !== img) b.image = img;
      b.color = puffColor(C, p.alpha * Math.min(1, pk / 0.2), p.kind);
      b.show = true;
    }
  }

  /* ------------------------- flare burners ------------------------ */

  /* A flare is not smoke: it is a burning pellet with a blinding white core.
     Each one gets its own billboard so the light sits exactly on the pellet
     and flickers, while the smoke trail behind it comes off the smoke pool. */
  var FLARES = { ready: false, pool: [], coll: null, img: null, halo: null, core: null, warm: null };

  function initFlareLayer() {
    if (FLARES.ready) return true;
    var C = C3();
    var viewer = getViewer();
    if (!C || !viewer || !viewer.scene || !C.BillboardCollection) return false;
    try {
      FLARES.img = flareSprite().toDataURL();
      FLARES.halo = haloSprite().toDataURL();
      FLARES.core = C.Color.fromCssColorString('#fffdf6');
      FLARES.warm = C.Color.fromCssColorString('#ffa457');
      var coll = new C.BillboardCollection({ scene: viewer.scene });
      /* two billboards per flare: the pellet itself and the glow around it */
      for (var i = 0; i < 96; i++) {
        FLARES.pool.push(coll.add({
          position: new C.Cartesian3(0, 0, 0),
          image: i % 2 ? FLARES.halo : FLARES.img,
          sizeInMeters: true,
          scale: 0.1,
          show: false,
          color: C.Color.WHITE
        }));
      }
      viewer.scene.primitives.add(coll);
      FLARES.coll = coll;
      FLARES.ready = true;
      return true;
    } catch (e) { FLARES.ready = false; return false; }
  }

  function syncFlares() {
    if (!FLARES.ready && !initFlareLayer()) return;
    var C = C3();
    var list = state.flares || [];
    var slots = Math.floor(FLARES.pool.length / 2);
    for (var i = 0; i < slots; i++) {
      var core = FLARES.pool[i * 2], halo = FLARES.pool[i * 2 + 1];
      if (i >= list.length) {
        if (core.show) core.show = false;
        if (halo.show) halo.show = false;
        continue;
      }
      var f = list[i];
      if (!core.cart) core.cart = new C.Cartesian3();
      C.Cartesian3.fromDegrees(f.lla.lon, f.lla.lat, f.lla.alt, C.Ellipsoid.WGS84, core.cart);
      core.position = core.cart;
      halo.position = core.cart;
      /* ignition flash, a hard burn, then it gutters out at the end of its life */
      var lit = Math.min(1, f.life / 0.1) * Math.min(1, Math.max(0, (f.ttl - f.life) / 0.8));
      var flicker = 0.82 + Math.random() * 0.36;
      core.scale = 0.075 * flicker * (0.65 + 0.35 * lit);
      core.color = FLARES.core.withAlpha(0.55 + 0.45 * lit);
      core.show = true;
      halo.scale = 0.3 * (0.78 + 0.22 * flicker) * (0.5 + 0.5 * lit);
      halo.color = FLARES.warm.withAlpha(0.05 + 0.17 * lit);
      halo.show = true;
    }
  }

  /* ----------------------- missile / rocket bodies ---------------- */

  var ORI = null;

  function bodyGeometry(C, kind) {
    var missile = kind === 'missile';
    return {
      length: missile ? 6.5 : 3.4,
      topRadius: missile ? 0.07 : 0.04,
      bottomRadius: missile ? 0.36 : 0.17,
      material: C.Color.fromCssColorString(missile ? '#d8dbd0' : '#efe9d4')
    };
  }

  function placeBodies(C, viewer, list, kind) {
    for (var i = 0; i < list.length; i++) {
      var o = list[i];
      if (!o.body) {
        try {
          o.body = viewer.entities.add({
            position: C.Cartesian3.fromDegrees(o.lla.lon, o.lla.lat, o.lla.alt),
            cylinder: bodyGeometry(C, kind)
          });
        } catch (e) {
          o.body = null;
        }
        if (!o.body) continue;
      }
      C.Cartesian3.fromDegrees(o.lla.lon, o.lla.lat, o.lla.alt, C.Ellipsoid.WGS84, ORI.pos);
      C.Cartesian3.normalize(ORI.pos, ORI.up);
      ORI.dir.x = o.vel.x;
      ORI.dir.y = o.vel.y;
      ORI.dir.z = o.vel.z;
      C.Cartesian3.normalize(ORI.dir, ORI.dir);
      C.Cartesian3.cross(ORI.dir, ORI.up, ORI.right);
      if (C.Cartesian3.magnitude(ORI.right) < 1e-6) continue;
      C.Cartesian3.normalize(ORI.right, ORI.right);
      C.Cartesian3.cross(ORI.right, ORI.dir, ORI.tup);
      C.Matrix3.setColumn(ORI.m, 0, ORI.right, ORI.m);
      C.Matrix3.setColumn(ORI.m, 1, ORI.tup, ORI.m);
      C.Matrix3.setColumn(ORI.m, 2, ORI.dir, ORI.m);
      C.Quaternion.fromRotationMatrix(ORI.m, ORI.q);
      o.body.position = C.Cartesian3.clone(ORI.pos);
      o.body.orientation = C.Quaternion.clone(ORI.q);
    }
  }

  function syncBodies() {
    var C = C3();
    var viewer = getViewer();
    if (!C || !viewer || !viewer.entities) return;
    if (!ORI) {
      ORI = {
        up: new C.Cartesian3(), dir: new C.Cartesian3(), right: new C.Cartesian3(),
        tup: new C.Cartesian3(), pos: new C.Cartesian3(), m: new C.Matrix3(), q: new C.Quaternion()
      };
    }
    placeBodies(C, viewer, state.sead, 'rocket');
    placeBodies(C, viewer, state.aim9, 'missile');
  }

  function dropBody(o) {
    var viewer = getViewer();
    if (!o || !o.body) return;
    try { viewer.entities.remove(o.body); } catch (e) { /* already gone */ }
    o.body = null;
  }

  /* ---------------------------- explosions ------------------------- */

  var FXS = {};

  function fxCanvas(size, paint) {
    var cv = document.createElement('canvas');
    cv.width = size;
    cv.height = size;
    paint(cv.getContext('2d'), size);
    return cv;
  }

  function fxCore() {
    if (FXS.core) return FXS.core;
    FXS.core = fxCanvas(128, function (c, s) {
      var g = c.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
      g.addColorStop(0, 'rgba(255,255,248,1)');
      g.addColorStop(0.24, 'rgba(255,236,176,0.98)');
      g.addColorStop(0.54, 'rgba(255,140,42,0.9)');
      g.addColorStop(0.79, 'rgba(178,50,10,0.52)');
      g.addColorStop(1, 'rgba(96,22,6,0)');
      c.fillStyle = g;
      c.fillRect(0, 0, s, s);
    });
    return FXS.core;
  }

  function fxClump() {
    if (FXS.clump) return FXS.clump;
    FXS.clump = fxCanvas(128, function (c, s) {
      c.globalCompositeOperation = 'lighter';
      for (var i = 0; i < 15; i++) {
        var a = (i / 15) * Math.PI * 2 + i * 0.7;
        var r = s * (0.08 + 0.1 * (((i * 7) % 5) / 5));
        var cx = s / 2 + Math.cos(a) * r;
        var cy = s / 2 + Math.sin(a) * r * 0.84;
        var rad = s * (0.15 + 0.07 * (((i * 3) % 4) / 4));
        var g = c.createRadialGradient(cx, cy, 0, cx, cy, rad);
        g.addColorStop(0, 'rgba(255,222,158,0.6)');
        g.addColorStop(0.46, 'rgba(255,124,32,0.34)');
        g.addColorStop(1, 'rgba(148,30,6,0)');
        c.fillStyle = g;
        c.beginPath();
        c.arc(cx, cy, rad, 0, Math.PI * 2);
        c.fill();
      }
    });
    return FXS.clump;
  }

  function fxDust() {
    if (FXS.dust) return FXS.dust;
    FXS.dust = fxCanvas(96, function (c, s) {
      var g = c.createRadialGradient(s / 2, s / 2, 0, s / 2, s / 2, s / 2);
      g.addColorStop(0, 'rgba(216,198,166,0.5)');
      g.addColorStop(0.5, 'rgba(186,168,138,0.26)');
      g.addColorStop(1, 'rgba(150,134,110,0)');
      c.fillStyle = g;
      c.fillRect(0, 0, s, s);
    });
    return FXS.dust;
  }

  function worldPx(proj, lat, lon, alt, metres) {
    var a = proj.project(lat, lon, alt);
    if (!a) return 0;
    var b = proj.project(lat, lon, alt + metres);
    if (!b) return 0;
    return Math.sqrt((a.x - b.x) * (a.x - b.x) + (a.y - b.y) * (a.y - b.y));
  }

  function drawExplosions(ctx, proj) {
    var list = state.fx;
    if (!list.length) return;
    for (var i = 0; i < list.length; i++) {
      var e = list[i];
      var k = Math.max(0, Math.min(1, e.age / e.ttl));
      var c = proj.project(e.lla.lat, e.lla.lon, e.lla.alt);
      if (!c) continue;
      var perMetre = worldPx(proj, e.lla.lat, e.lla.lon, e.lla.alt, 12) / 12;
      if (!isFinite(perMetre) || perMetre <= 0.0001) continue;
      var R = Math.max(2.5, e.scale * 20 * perMetre);
      var fade = 1 - k;
      var seed = e.seed || 1;

      ctx.save();

      if (e.ground) {
        var dr = R * (1.5 + k * 3.4);
        ctx.globalAlpha = 0.36 * fade;
        ctx.drawImage(fxDust(), c.x - dr, c.y - dr * 0.4, dr * 2, dr * 0.8);
        ctx.globalAlpha = 1;
      }

      for (var s = 0; s < 5; s++) {
        var ph = s / 5;
        var rise = R * (0.55 + k * 2.7 + ph * 0.55);
        var rad = R * (0.95 + k * 2.3 + ph * 0.4);
        var ox = Math.sin(seed + s * 2.1) * R * (0.35 + k * 1.5);
        drawPuff(ctx, smokeSprite(), c.x + ox, c.y - rise, rad, 0.3 * fade * (1 - ph * 0.5));
      }

      ctx.globalCompositeOperation = 'lighter';
      var core = R * (0.6 + 0.9 * Math.pow(k, 0.42));
      var ca = Math.pow(fade, 1.45);
      ctx.globalAlpha = ca;
      ctx.drawImage(fxCore(), c.x - core, c.y - core, core * 2, core * 2);
      var cl = R * (1.05 + 1.55 * Math.pow(k, 0.5));
      ctx.globalAlpha = ca * 0.92;
      ctx.save();
      ctx.translate(c.x, c.y - R * 0.28);
      ctx.rotate(seed * 0.7 + k * 1.3);
      ctx.drawImage(fxClump(), -cl, -cl, cl * 2, cl * 2);
      ctx.restore();
      if (k < 0.16) {
        var fl = R * 3.1;
        ctx.globalAlpha = (1 - k / 0.16) * 0.8;
        ctx.drawImage(fxCore(), c.x - fl, c.y - fl, fl * 2, fl * 2);
      }
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'source-over';

      for (var j = 0; j < 14; j++) {
        var ang = (j / 14) * Math.PI * 2 + seed;
        var sp = R * (1.1 + ((j * 13) % 9) / 4) * Math.min(1, k * 3.6);
        var drop = k * k * R * 1.9;
        var x = c.x + Math.cos(ang) * sp;
        var y = c.y + Math.sin(ang) * sp * 0.72 + drop;
        ctx.globalAlpha = Math.max(0, 1 - k * 1.3);
        ctx.strokeStyle = '#ffd08a';
        ctx.lineWidth = Math.max(0.7, R * 0.055);
        ctx.beginPath();
        ctx.moveTo(x, y);
        ctx.lineTo(x - Math.cos(ang) * R * 0.34, y - Math.sin(ang) * R * 0.24 + R * 0.1);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;

      if (k < 0.62) {
        var q = 1 - k / 0.62;
        ctx.strokeStyle = 'rgba(255,240,218,' + (0.46 * q).toFixed(3) + ')';
        ctx.lineWidth = Math.max(0.8, R * 0.1 * q);
        ctx.beginPath();
        ctx.arc(c.x, c.y, R * (0.9 + k * 5.4), 0, Math.PI * 2);
        ctx.stroke();
      }

      ctx.restore();
    }
  }

  /* --------------------------- flight model ----------------------- */
  /* A compact energy model for the AI jets: lift-limited load factor,
     induced drag, gravity along the flight path, and a real stall below
     stall speed where the nose falls and the controls go soft. */

  function installFlight(env) {
    var state = env.state;
    var G = 9.81;
    var F = {
      stall: 74,        /* m/s, about 144 kn clean */
      recover: 98,      /* m/s before the wing flies again */
      corner: 200,      /* m/s, corner speed, about 390 kn */
      maxG: 9.4,
      thrust: 12.6,     /* m/s^2 at full dry thrust, falls off with speed */
      dragK: 7.4e-5,
      induced: 0.6,
      roll: 3.6,
      vne: 400,
      floor: 50
    };
    var D2R = Math.PI / 180, RAD2D = 180 / Math.PI;

    function dot(a, b) { return a.x * b.x + a.y * b.y + a.z * b.z; }
    function cross(a, b) { return { x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x }; }
    function headingVec(lat, lon, deg) {
      var h = deg * D2R, p = lat * D2R, l = lon * D2R;
      return add(mul({ x: -Math.sin(p) * Math.cos(l), y: -Math.sin(p) * Math.sin(l), z: Math.cos(p) }, Math.cos(h)),
        mul({ x: -Math.sin(l), y: Math.cos(l), z: 0 }, Math.sin(h)));
    }
    function headingOf(b, v) {
      return Math.atan2(dot(v, headingVec(b.lla.lat, b.lla.lon, 90)), dot(v, headingVec(b.lla.lat, b.lla.lon, 0)));
    }

    /* aim: a world point the nose is pointed at. throttle: 0..1. */
    function step(b, aim, throttle, dt) {
      var up = unit(b.pos);
      var cur = unit(b.vel);
      var v = Math.max(F.floor, len(b.vel));
      var to = sub(aim, b.pos);
      var desired = len(to) > 1 ? unit(to) : cur;

      var nLift = (v / F.stall) * (v / F.stall);
      var nMax = Math.min(F.maxG, nLift);
      if (v < F.stall) b.stalled = true;
      else if (b.stalled && v > F.recover) b.stalled = false;

      var authority = b.stalled ? 0.18 : 1;
      var rate = Math.min(1, (nMax * G) / Math.max(60, v)) * authority;

      if (b.stalled) {
        desired = unit(add(mul(cur, 0.5), mul(up, -0.9)));
        rate = 0.3;
      }

      if (dot(cur, desired) < -0.999) {
        desired = unit(add(desired, mul(headingVec(b.lla.lat, b.lla.lon, 90), 0.12)));
      }
      var angle = Math.acos(Math.max(-1, Math.min(1, dot(cur, desired))));
      var t = angle > 1e-5 ? Math.min(1, (rate * dt) / angle) : 1;
      var next = unit(add(mul(cur, 1 - t), mul(desired, t)));

      /* bank into the turn, coordinated turn maths */
      var dh = headingOf(b, next) - headingOf(b, cur);
      var turn = Math.atan2(Math.sin(dh), Math.cos(dh));
      var wantBank = Math.max(-1.45, Math.min(1.45, Math.atan2(v * (turn / Math.max(1e-4, dt)), G)));
      if (b.stalled) wantBank = (b.bank || 0) * 0.995;
      var roll = F.roll * dt;
      b.bank = (b.bank || 0) + Math.max(-roll, Math.min(roll, wantBank - (b.bank || 0)));

      /* energy: thrust, drag, and gravity along the flight path */
      var fpa = Math.asin(Math.max(-1, Math.min(1, dot(next, up))));
      var gLoad = Math.max(0, Math.min(F.maxG, nMax));
      var thrust = F.thrust * throttle * Math.max(0.18, 1 - v / 470);
      var drag = F.dragK * v * v + (gLoad - 1) * F.induced;
      var accel = thrust - drag - G * Math.sin(fpa);
      v = Math.max(F.floor, Math.min(F.vne, v + accel * dt));

      b.speed = v;
      b.gLoad = gLoad;
      b.throttle = throttle;
      b.vel = mul(next, v);
      b.pos = add(b.pos, mul(b.vel, dt));
      b.lla = toLla(b.pos);
      return v;
    }

    function turnSign(b) {
      var right = cross(unit(b.vel), unit(b.pos));
      if (!isFinite(right.x) || len(right) < 0.2) right = headingVec(b.lla.lat, b.lla.lon, (state.heading || 0) + 90);
      return len(right) < 0.2 ? 1 : 1;
    }

    return { step: step, limits: F, G: G, headingVec: headingVec, headingOf: headingOf, dot: dot, cross: cross, turnSign: turnSign };
  }
  var FLIGHT = installFlight({ state: state, add: add, mul: mul, unit: unit, len: len, toLla: toLla });

  /* Weapon mounts use GeoFS's AIRFRAME frame, never the flight path or camera.
     GeoFS getWorldFrame() returns right/forward/up columns in local ENU metres. */
  function weaponEnu(lla) {
    var lat = lla.lat * D2R, lon = lla.lon * D2R;
    return {
      east: { x: -Math.sin(lon), y: Math.cos(lon), z: 0 },
      north: { x: -Math.sin(lat) * Math.cos(lon), y: -Math.sin(lat) * Math.sin(lon), z: Math.cos(lat) },
      up: { x: Math.cos(lat) * Math.cos(lon), y: Math.cos(lat) * Math.sin(lon), z: Math.sin(lat) }
    };
  }

  function weaponWorld(v, enu) {
    return add(add(mul(enu.east, v[0]), mul(enu.north, v[1])), mul(enu.up, v[2]));
  }

  function bankedWeaponFrame(pos, forward, bank) {
    var enu = weaponEnu(toLla(pos));
    var right = unit(crossOf(forward, enu.up));
    if (len(right) < 0.5) right = enu.east;
    var top = unit(crossOf(right, forward));
    var c = Math.cos(bank), s = Math.sin(bank);
    return { origin: pos, forward: forward,
      right: sub(mul(right, c), mul(top, s)), up: add(mul(top, c), mul(right, s)) };
  }

  function playerWeaponFrame() {
    var inst = window.geofs && window.geofs.aircraft && window.geofs.aircraft.instance;
    var obj = inst && inst.object3d;
    var enu = weaponEnu(toLla(state.ppos));
    var matrix = obj && obj.getWorldFrame && obj.getWorldFrame();
    var frame;
    if (matrix && matrix.length === 3 && matrix.every(function (v) { return v && v.length === 3 && v.every(Number.isFinite); })) {
      frame = { origin: state.ppos, right: unit(weaponWorld(matrix[0], enu)),
        forward: unit(weaponWorld(matrix[1], enu)), up: unit(weaponWorld(matrix[2], enu)) };
    } else {
      /* GeoFS's tilt and roll signs are opposite nose-up / right-bank signs. */
      var htr = inst && inst.htr || [state.heading || 0, 0, 0];
      var h = htr[0] * D2R, pitch = -htr[1] * D2R;
      var flat = add(mul(enu.north, Math.cos(h)), mul(enu.east, Math.sin(h)));
      frame = bankedWeaponFrame(state.ppos, unit(add(mul(flat, Math.cos(pitch)), mul(enu.up, Math.sin(pitch)))), -htr[2] * D2R);
    }
    var offset = obj && obj.getWorldPosition && obj.getWorldPosition();
    if (offset) frame.origin = add(state.ppos, weaponWorld(offset, enu));
    var velocity = inst && inst.rigidBody && inst.rigidBody.v_linearVelocity;
    frame.velocity = velocity && velocity.length === 3 && velocity.every(Number.isFinite)
      ? weaponWorld(velocity, enu) : state.pvel || { x: 0, y: 0, z: 0 };
    return frame;
  }

  function weaponMount(frame, right, forward, up) {
    return add(add(add(frame.origin, mul(frame.right, right)), mul(frame.forward, forward)), mul(frame.up, up));
  }

  function playerGunPose(frame) {
    frame = frame || state.weaponFrame || playerWeaponFrame();
    var inst = window.geofs && window.geofs.aircraft && window.geofs.aircraft.instance;
    var record = inst && inst.aircraftRecord || {};
    var name = String(record.name || '') + ' ' + String(record.fullPath || '');
    /* One fixed mount: Viper left shoulder, otherwise the Hornet upper nose.
       gunMuzzle can override [right, forward, up] metres for another airframe. */
    var mount = CONFIG.gunMuzzle || (/f[- _]?16/i.test(name) ? [-0.65, 3.2, 0.45] : [0, 6.8, 0.45]);
    return { pos: weaponMount(frame, mount[0], mount[1], mount[2]),
      dir: frame.forward, velocity: add(frame.velocity, mul(frame.forward, CONFIG.gunSpeed)) };
  }

  /* Keep gun symbology inside a conservative HUD aperture around the
     live barrel cross, not merely somewhere inside the browser viewport. */
  function gunHudBounds(bore, w, h) {
    var size = Math.min(w, h), edge = 10;
    var bounds = {
      left: Math.max(edge, bore.x - size * 0.105),
      right: Math.min(w - edge, bore.x + size * 0.105),
      top: Math.max(edge, bore.y - size * 0.19),
      bottom: Math.min(h - edge, bore.y + size * 0.025)
    };
    return bounds.right - bounds.left >= 24 && bounds.bottom - bounds.top >= 24 ? bounds : null;
  }

  function fitGunHud(rails, bounds) {
    var points = rails[0].concat(rails[1]);
    var xs = points.map(function (p) { return p.x; });
    var ys = points.map(function (p) { return p.y; });
    var left = Math.min.apply(null, xs), right = Math.max.apply(null, xs);
    var top = Math.min.apply(null, ys), bottom = Math.max.apply(null, ys);
    var pad = 4, width = right - left, height = bottom - top;
    var scale = Math.min(1,
      (bounds.right - bounds.left - pad * 2) / Math.max(0.001, width),
      (bounds.bottom - bounds.top - pad * 2) / Math.max(0.001, height));
    var midX = (left + right) / 2, midY = (top + bottom) / 2;
    var halfW = width * scale / 2, halfH = height * scale / 2;
    var x = Math.max(bounds.left + pad + halfW, Math.min(bounds.right - pad - halfW, midX));
    var y = Math.max(bounds.top + pad + halfH, Math.min(bounds.bottom - pad - halfH, midY));
    /* One transform for both complete rails and their control points. Their
       convex hull stays inside the aperture, so the curves cannot escape. */
    return function (p) { return { x: x + (p.x - midX) * scale, y: y + (p.y - midY) * scale }; };
  }

  /* F-16 EEGS-style bullet-path funnel, as in the supplied Viper reference.
     The rails span 600..3000 ft, with width set by a 10 m target wingspan.
     They are projected ballistic history, NOT artwork glued to a bandit's
     future position. Changing the sight never changes a round's launch vector. */
  var GUNSIGHT = (function () {
    var history = [], now = 0;
    var near = 600 * 0.3048, far = 3000 * 0.3048;

    function reset() { history = []; }

    function update(time) {
      now = time;
      var frame = state.weaponFrame;
      if (!frame) return;
      var last = history[history.length - 1];
      if (last && (dist(frame.origin, last.origin) > 250 || time - last.time > 0.25)) reset();
      else if (last && time - last.time < 1 / 60) return;
      var shot = playerGunPose(frame);
      history.push({ time: time, origin: frame.origin, pos: shot.pos, vel: shot.velocity });
      while (history.length > 90 || (history.length > 2 && time - history[1].time > 1.2)) history.shift();
    }

    function bulletAt(age) {
      var time = now - age;
      if (history.length < 2 || time < history[0].time) return null;
      for (var i = history.length - 2; i >= 0; i--) {
        var a = history[i], b = history[i + 1];
        if (a.time > time) continue;
        var t = Math.max(0, Math.min(1, (time - a.time) / Math.max(0.0001, b.time - a.time)));
        var p = add(mul(a.pos, 1 - t), mul(b.pos, t));
        var v = add(mul(a.vel, 1 - t), mul(b.vel, t));
        return add(add(p, mul(v, age)), mul(unit(p), -0.5 * 9.8 * age * age));
      }
      return null;
    }

    function project(pos) {
      var lla = toLla(pos);
      return state.projector.project(lla.lat, lla.lon, lla.alt);
    }

    function rail(ctx, points) {
      if (points.length < 2) return;
      ctx.beginPath();
      ctx.moveTo(points[0].x, points[0].y);
      for (var i = 1; i < points.length - 1; i++) {
        var p = points[i], next = points[i + 1];
        ctx.quadraticCurveTo(p.x, p.y, (p.x + next.x) / 2, (p.y + next.y) / 2);
      }
      var end = points[points.length - 1];
      ctx.lineTo(end.x, end.y);
      ctx.stroke();
    }

    function targetRange(frame) {
      var range = Infinity;
      for (var i = 0; i < state.bandits.length; i++) {
        var b = state.bandits[i];
        if (!b.alive) continue;
        var offset = sub(b.pos, frame.origin), r = len(offset);
        var forward = offset.x * frame.forward.x + offset.y * frame.forward.y + offset.z * frame.forward.z;
        if (r >= near && r <= far && forward > r * 0.7 && r < range) range = r;
      }
      return range;
    }

    function draw(ctx, alpha, w, h) {
      var frame = state.weaponFrame;
      if (!frame || !state.projector) return;
      var left = [], right = [], halfSpan = CONFIG.gunTargetSpan * 0.5;
      /* A collimated sight: the rails bend and slide with the aircraft but keep
         one fixed length on the glass, so they never stretch down the screen
         (and the far samples are never projected at all). */
      var limit = Math.max(56, Math.min(w || 900, h || 900) * 0.16);
      var arc = 0, lastL = null, lastR = null, steps = 16;
      ctx.save();
      ctx.strokeStyle = ctx.fillStyle = 'rgba(126,255,170,' + alpha.toFixed(2) + ')';
      ctx.lineWidth = 1.3;
      ctx.lineJoin = 'round';
      for (var i = 0; i <= steps; i++) {
        var range = near + (far - near) * i / steps;
        var p = bulletAt(range / CONFIG.gunSpeed);
        var l = p && project(add(p, mul(frame.right, -halfSpan)));
        var r = p && project(add(p, mul(frame.right, halfSpan)));
        if (!l || !r) break;
        if (lastL) {
          var dl = Math.sqrt((l.x - lastL.x) * (l.x - lastL.x) + (l.y - lastL.y) * (l.y - lastL.y));
          var dr = Math.sqrt((r.x - lastR.x) * (r.x - lastR.x) + (r.y - lastR.y) * (r.y - lastR.y));
          var seg = Math.max(dl, dr);
          if (arc + seg > limit) {
            var t = seg > 0.001 ? Math.max(0, Math.min(1, (limit - arc) / seg)) : 0;
            left.push({ x: lastL.x + (l.x - lastL.x) * t, y: lastL.y + (l.y - lastL.y) * t });
            right.push({ x: lastR.x + (r.x - lastR.x) * t, y: lastR.y + (r.y - lastR.y) * t });
            break;
          }
          arc += seg;
        }
        left.push(l); right.push(r);
        lastL = l; lastR = r;
      }
      rail(ctx, left); rail(ctx, right);

      /* The gun cross stays on the bore axis; the funnel trails and bends
         with the aircraft's motion. It does not steer the barrel. */
      var shot = playerGunPose(frame), bore = project(add(shot.pos, mul(shot.dir, 2000)));
      if (bore) {
        ctx.beginPath();
        ctx.moveTo(bore.x - 7, bore.y); ctx.lineTo(bore.x + 7, bore.y);
        ctx.moveTo(bore.x, bore.y - 7); ctx.lineTo(bore.x, bore.y + 7);
        ctx.stroke();
      }
      /* Bullet-at-target-range reference: on the bullet path, never snapped
         to the target. No invented SHOOT cue or sliding horizontal range bar. */
      var target = targetRange(frame);
      var bullet = isFinite(target) && bulletAt(target / CONFIG.gunSpeed);
      var pip = bullet && project(bullet);
      if (pip) {
        ctx.beginPath(); ctx.arc(pip.x, pip.y, 5, 0, Math.PI * 2); ctx.stroke();
        ctx.beginPath(); ctx.arc(pip.x, pip.y, 1, 0, Math.PI * 2); ctx.fill();
      }
      ctx.restore();
    }
    return { update: update, draw: draw, reset: reset };
  })();

  /* ---------------------- portable aircraft controller ---------------- */
  function installAircraft(env) {
  var state = env.state, CONFIG = env.config, C3 = env.C3, getViewer = env.viewer;
  var ecef = env.ecef, toLla = env.toLla, add = env.add, sub = env.sub;
  var mul = env.mul, unit = env.unit, len = env.len, dist = env.dist;
  var burst = env.burst, addSmoke = env.smoke, flash = env.flash;
  var callout = env.callout || function () {};
  var D2R = Math.PI / 180, RAD2D = 180 / Math.PI, resources = {};
  /* Fallback airframes, built from boxes because the GeoFS models cannot
     always be downloaded. Proportions, wing sweep, tail rake and fin cant
     follow the real aircraft, so a jet reads as an F-16 (or an F/A-18) from
     any angle instead of a stack of slabs. [span, chord, thick, right, fwd,
     up, colour, yawDeg, pitchDeg, rollDeg] */
  var PARTS = [
    [0.50, 2.0, 0.52, 0, 6.4, -0.10, '#3f454d'],
    [0.80, 1.7, 0.80, 0, 5.0, -0.05, '#707782'],
    [1.06, 1.9, 1.02, 0, 3.4, 0.00, '#8d94a0'],
    [1.46, 3.4, 1.30, 0, 1.1, 0.02, '#8d94a0'],
    [1.62, 3.0, 1.36, 0, -1.9, 0.00, '#8a919d'],
    [1.54, 3.9, 1.26, 0, -5.2, 0.00, '#848b96'],
    [1.24, 0.9, 1.06, 0, -7.6, 0.00, '#464c54'],
    [0.94, 2.4, 0.70, 0, 2.5, 0.80, '#1e2c39'],
    [0.78, 2.6, 0.40, 0, -0.7, 0.66, '#8d94a0'],
    [1.00, 2.2, 0.54, 0, 0.5, -0.78, '#333a42'],
    [4.5, 2.3, 0.20, -2.8, -1.2, -0.10, '#8d94a0', 32],
    [4.5, 2.3, 0.20, 2.8, -1.2, -0.10, '#8d94a0', -32],
    [1.7, 1.2, 0.16, -4.7, -2.2, -0.08, '#9aa1ab', 32],
    [1.7, 1.2, 0.16, 4.7, -2.2, -0.08, '#9aa1ab', -32],
    [2.3, 1.5, 0.16, -1.8, -6.3, -0.05, '#8d94a0', 30],
    [2.3, 1.5, 0.16, 1.8, -6.3, -0.05, '#8d94a0', -30],
    [0.18, 2.3, 2.5, 0, -5.5, 1.40, '#8d94a0', 0, 0, 18],
    [0.13, 1.4, 0.95, -0.68, -5.7, -0.80, '#7d848f', 0, -16, 0],
    [0.13, 1.4, 0.95, 0.68, -5.7, -0.80, '#7d848f', 0, 16, 0],
    [0.95, 3.0, 0.13, -1.15, 1.5, -0.04, '#9aa1ab', 8],
    [0.95, 3.0, 0.13, 1.15, 1.5, -0.04, '#9aa1ab', -8]
  ];
  var NAVY_PARTS = [
    [0.55, 2.0, 0.55, 0, 6.6, -0.10, '#3f454d'],
    [0.85, 1.8, 0.85, 0, 5.2, -0.05, '#707782'],
    [1.15, 2.0, 1.08, 0, 3.5, 0.00, '#818a94'],
    [1.55, 3.6, 1.34, 0, 1.1, 0.02, '#818a94'],
    [1.70, 3.4, 1.40, 0, -2.1, 0.00, '#7b848f'],
    [1.60, 3.8, 1.30, 0, -5.4, 0.00, '#767f8a'],
    [0.52, 0.9, 1.02, -0.55, -7.7, 0.00, '#464c54'],
    [0.52, 0.9, 1.02, 0.55, -7.7, 0.00, '#464c54'],
    [1.02, 2.6, 0.76, 0, 2.6, 0.84, '#1e2c39'],
    [0.86, 2.8, 0.42, 0, -0.8, 0.70, '#818a94'],
    [1.10, 2.3, 0.58, 0, 0.4, -0.80, '#333a42'],
    [5.4, 2.4, 0.20, -3.2, -1.3, -0.10, '#818a94', 28],
    [5.4, 2.4, 0.20, 3.2, -1.3, -0.10, '#818a94', -28],
    [2.0, 1.3, 0.16, -5.4, -2.2, -0.08, '#8f98a2', 28],
    [2.0, 1.3, 0.16, 5.4, -2.2, -0.08, '#8f98a2', -28],
    [2.5, 1.6, 0.16, -2.0, -6.5, -0.05, '#818a94', 26],
    [2.5, 1.6, 0.16, 2.0, -6.5, -0.05, '#818a94', -26],
    [0.16, 2.2, 2.4, -1.15, -5.6, 1.30, '#818a94', 0, -22, 14],
    [0.16, 2.2, 2.4, 1.15, -5.6, 1.30, '#818a94', 0, 22, 14],
    [1.05, 3.2, 0.13, -1.25, 1.4, -0.04, '#8f98a2', 8],
    [1.05, 3.2, 0.13, 1.25, 1.4, -0.04, '#8f98a2', -8]
  ];
  /* Local rotation for a part, in the airframe's own right/forward/up frame. */
  function localQuat(C, yaw, pitch, roll) {
    if (!yaw && !pitch && !roll) return null;
    var cy = Math.cos(yaw), sy = Math.sin(yaw);
    var cp = Math.cos(pitch), sp = Math.sin(pitch);
    var cr = Math.cos(roll), sr = Math.sin(roll);
    function spin(v) {
      var x = v[0], y = v[1], z = v[2];
      var y1 = y * cr - z * sr, z1 = y * sr + z * cr;
      var x2 = x * cp + z1 * sp, z2 = -x * sp + z1 * cp;
      return [x2 * cy - y1 * sy, x2 * sy + y1 * cy, z2];
    }
    var m = new C.Matrix3();
    var a = spin([1, 0, 0]), b = spin([0, 1, 0]), c = spin([0, 0, 1]);
    C.Matrix3.setColumn(m, 0, new C.Cartesian3(a[0], a[1], a[2]), m);
    C.Matrix3.setColumn(m, 1, new C.Cartesian3(b[0], b[1], b[2]), m);
    C.Matrix3.setColumn(m, 2, new C.Cartesian3(c[0], c[1], c[2]), m);
    return C.Quaternion.fromRotationMatrix(m);
  }
  function cross(a, b) { return { x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x }; }
  function dot(a, b) { return a.x * b.x + a.y * b.y + a.z * b.z; }
  function headingVec(lat, lon, deg) {
    var h = deg * D2R, p = lat * D2R, l = lon * D2R;
    return add(mul({ x: -Math.sin(p) * Math.cos(l), y: -Math.sin(p) * Math.sin(l), z: Math.cos(p) }, Math.cos(h)), mul({ x: -Math.sin(l), y: Math.cos(l), z: 0 }, Math.sin(h)));
  }
  /* Cesium only knows the height of a tile it has already streamed in: over
     unloaded ground getHeight gives nothing back. That has to read as unknown,
     not as sea level, or a fighter in the Himalayas sees 0 m under a 5,000 m
     ridge and flies straight into it. */
  var groundCache = [];
  function groundMaybe(lat, lon) {
    var C = C3(), v = getViewer();
    if (!C || !v || !v.scene || !v.scene.globe) return null;
    var h = v.scene.globe.getHeight(C.Cartographic.fromDegrees(lon, lat));
    if (typeof h !== 'number' || !isFinite(h)) return null;
    var last = groundCache[groundCache.length - 1];
    if (!last || Math.abs(last.lat - lat) > 0.0005 || Math.abs(last.lon - lon) > 0.0005) {
      groundCache.push({ lat: lat, lon: lon, h: h, t: performance.now() });
      if (groundCache.length > 900) groundCache.shift();
    }
    return h;
  }
  function ground(lat, lon) {
    var h = groundMaybe(lat, lon);
    return h === null ? 0 : h;
  }
  /* The nearest height the jets have actually seen, so a sample over a tile
     that has not streamed in still gets the height of the ridge it sits on. */
  function seenGround(lat, lon) {
    var now = performance.now(), best = null, bestD = 0.08;
    for (var i = groundCache.length - 1; i >= 0; i--) {
      var e = groundCache[i];
      if (now - e.t > 25000) continue;
      var d = Math.max(Math.abs(e.lat - lat), Math.abs(e.lon - lon));
      if (d < bestD) { bestD = d; best = e.h; }
    }
    return best;
  }
  function safeGround(b, lat, lon) {
    var h = groundMaybe(lat, lon);
    if (h !== null) return h;
    var near = seenGround(lat, lon);
    if (near !== null) return near;
    return b && b.gKnown ? b.gAlt : 0;
  }
  /* Terrain lookups are not free, so each jet remembers its ground height. */
  function groundOf(b) {
    var now = performance.now();
    if (!b.gAt || now - b.gAt > 300) {
      b.gAt = now;
      var h = groundMaybe(b.lla.lat, b.lla.lon);
      if (h !== null) { b.gAlt = h; b.gKnown = true; }
    }
    return b.gAlt || 0;
  }
  function destination(lat, lon, bearing, meters) {
    var p = lat * D2R, l = lon * D2R, d = meters / 6371000;
    var phi = Math.asin(Math.sin(p) * Math.cos(d) + Math.cos(p) * Math.sin(d) * Math.cos(bearing));
    return { lat: phi * RAD2D, lon: ((l + Math.atan2(Math.sin(bearing) * Math.sin(d) * Math.cos(p), Math.cos(d) - Math.sin(p) * Math.sin(phi))) * RAD2D + 540) % 360 - 180 };
  }
  function modelResource(friendly) {
    var key = friendly ? 'navy' : 'f16';
    if (resources[key]) return resources[key];
    var path = friendly ? '/models/aircraft/premium/fa18/multiplayer.glb' : '/models/aircraft/premium/f16/gltf2/f16.gltf';
    var url = new URL(path, window.location.origin).href;
    resources[key] = fetch(url, { credentials: 'same-origin' }).then(function (r) {
      if (!r.ok) throw new Error('GeoFS aircraft download: ' + r.status);
      return friendly ? r.arrayBuffer() : r.json();
    }).then(function (data) {
      if (!friendly) {
        ['buffers', 'images'].forEach(function (key) {
          (data[key] || []).forEach(function (item) { if (item.uri && !/^data:/.test(item.uri)) item.uri = new URL(item.uri, url).href; });
        });
        return URL.createObjectURL(new Blob([JSON.stringify(data)], { type: 'model/gltf+json' }));
      }
      var view = new DataView(data);
      if (view.getUint32(0, true) !== 0x46546c67 || view.getUint32(4, true) !== 2) throw new Error('Unsupported GeoFS F/A-18 format');
      var oldLength = view.getUint32(12, true);
      var json = JSON.parse(new TextDecoder().decode(new Uint8Array(data, 20, oldLength)));
      json.images[0] = { uri: new URL('texture-low_1.jpg', url).href, name: 'GeoFS Navy livery 1' };
      var text = new TextEncoder().encode(JSON.stringify(json));
      var padded = (text.length + 3) & ~3, rest = data.slice(20 + oldLength);
      var packed = new ArrayBuffer(20 + padded + rest.byteLength), out = new DataView(packed);
      out.setUint32(0, 0x46546c67, true); out.setUint32(4, 2, true); out.setUint32(8, packed.byteLength, true);
      out.setUint32(12, padded, true); out.setUint32(16, 0x4e4f534a, true);
      var bytes = new Uint8Array(packed); bytes.fill(32, 20, 20 + padded); bytes.set(text, 20); bytes.set(new Uint8Array(rest), 20 + padded);
      return URL.createObjectURL(new Blob([packed], { type: 'model/gltf-binary' }));
    });
    return resources[key];
  }
  var WX = { at: -1, key: '' };
  function weatherState() {
    var g = window.geofs || {}, api = g.api || {}, label = '', clouds = 0;
    try {
      var w = g.weather || api.weather || {};
      label = String(w.current || w.condition || w.name || w.type || '');
    } catch (e) { label = ''; }
    try { clouds = (g.clouds && g.clouds.length) || 0; } catch (e) { clouds = 0; }
    var l = label.toLowerCase();
    if (/rain|storm|thunder|snow|fog|mist|overcast|shower|haze|cloud/.test(l)) {
      return { label: label || 'overcast', wet: 1, gloss: 0.85, tint: [0.74, 0.79, 0.86] };
    }
    if (clouds > 18) return { label: label || 'scattered cloud', wet: 0.62, gloss: 0.72, tint: [0.84, 0.88, 0.92] };
    return { label: label || 'clear', wet: 0.26, gloss: 1, tint: [1, 0.98, 0.94] };
  }
  function styleModel(C, model) {
    if (!model || model.customShader || !C.CustomShader || !C.UniformType || !C.LightingModel) return;
    var wx = weatherState();
    try {
      model.customShader = new C.CustomShader({
        lightingModel: C.LightingModel.PBR,
        uniforms: {
          uTint: { type: C.UniformType.VEC3, value: new C.Cartesian3(wx.tint[0], wx.tint[1], wx.tint[2]) },
          uWet: { type: C.UniformType.FLOAT, value: wx.wet },
          uGloss: { type: C.UniformType.FLOAT, value: wx.gloss }
        },
        fragmentShaderText: [
          'void fragmentMain(FragmentInput fsInput, inout czm_modelMaterial material) {',
          '  vec3 n = normalize(fsInput.attributes.normalEC);',
          '  vec3 v = normalize(-fsInput.attributes.positionEC);',
          '  vec3 sun = normalize(czm_sunDirectionEC);',
          '  vec3 h = normalize(sun + v);',
          '  float fresnel = pow(1.0 - clamp(dot(n, v), 0.0, 1.0), 3.0);',
          '  float spec = pow(max(dot(n, h), 0.0), 64.0);',
          '  material.diffuse = mix(material.diffuse, uTint, 0.16);',
          '  material.specular += spec * uGloss;',
          '  material.emissive += uTint * fresnel * uWet * 0.22;',
          '}'
        ].join('\n')
      });
    } catch (e) { model.customShader = null; }
  }
  function refreshWeather(now) {
    if (now - WX.at < 2) return;
    WX.at = now;
    var wx = weatherState();
    var key = wx.wet + '|' + wx.gloss + '|' + wx.tint.join(',');
    if (key === WX.key) return;
    WX.key = key;
    state.weather = wx.label;
    var C = C3();
    var fleet = state.bandits.concat(wingmen());
    for (var i = 0; i < fleet.length; i++) {
      var sh = fleet[i] && fleet[i].model && fleet[i].model.customShader;
      if (!sh || !C) continue;
      try {
        sh.setUniform('uWet', wx.wet);
        sh.setUniform('uGloss', wx.gloss);
        sh.setUniform('uTint', new C.Cartesian3(wx.tint[0], wx.tint[1], wx.tint[2]));
      } catch (e) { /* older Cesium keeps the values it started with */ }
    }
  }
  function makeJet(id, label, pos, vel, friendly) {
    return { id: id, label: label, pos: pos, vel: vel, lla: toLla(pos), speed: len(vel), alive: true,
      friendly: friendly, phase: friendly ? 'FORMATION' : 'MERGE', parts: [], model: null,
      built: false, readyAt: 0, gunAt: 0, bank: 0, stalled: false, gLoad: 1, throttle: 1,
      tactic: 'TWO', turnDir: 1, modelState: 'loading', modelError: '',
      hp: 6, a9: friendly ? 4 : (CONFIG.banditAim9 || 3), a9At: 0, flaresLeft: 20, flareAt: -99,
      gun: friendly ? CONFIG.wingmanGun : Infinity, rockets: friendly ? CONFIG.wingmanRockets : Infinity };
  }
  var banditSeq = 0;
  function aliveCount(list) {
    var n = 0;
    for (var i = 0; i < list.length; i++) if (list[i].alive) n += 1;
    return n;
  }
  /* Every bandit appears in a line abreast, dead ahead of the nose, nose on,
     so the fight starts with a proper head-on merge. */
  function spawnBandits(want) {
    if (!state.ppos || !state.plla) return 0;
    var p = state.plla, h = state.heading || 0, spawned = 0;
    var inst = window.geofs.aircraft.instance, htr = inst && inst.htr;
    if (len(state.pvel) < 5 && htr && isFinite(htr[0])) h = htr[0];
    var count = Math.min(want || CONFIG.banditCount, Math.max(0, CONFIG.maxBandits - aliveCount(state.bandits)));
    if (!count) return 0;
    for (var i = 0; i < count; i++) {
      var lateral = (i - (count - 1) / 2) * 420;
      var at = destination(p.lat, p.lon, h * D2R, CONFIG.banditSpawnDistance);
      var side = destination(at.lat, at.lon, (h + 90) * D2R, lateral);
      /* in the mountains the spawn point may sit on a ridge, so clear the
         highest ground known along the whole ingress, not just under it */
      var gh = safeGround(null, side.lat, side.lon);
      for (var k = 1; k <= 5; k++) {
        var mid = destination(p.lat, p.lon, h * D2R, CONFIG.banditSpawnDistance * k / 6);
        gh = Math.max(gh, safeGround(null, mid.lat, mid.lon));
      }
      var alt = Math.max(state.palt + 400, gh + 900);
      var pos = ecef(side.lat, side.lon, alt);
      banditSeq += 1;
      var jet = makeJet('bandit-' + banditSeq, 'F-16 ' + banditSeq, pos,
        mul(unit(sub(state.ppos, pos)), CONFIG.banditSpeed), false);
      jet.speed = CONFIG.banditSpeed;
      jet.tactic = Math.random() < 0.72 ? 'TWO' : 'ONE';
      jet.turnDir = Math.random() < 0.5 ? 1 : -1;
      jet.throttle = 1;
      state.bandits.push(jet);
      spawned += 1;
    }
    if (spawned) {
      flash(spawned + ' F-16S — DEAD AHEAD, 10 MILES');
      callout('BANDITS: ' + spawned + ' F-16 HEAD-ON, TEN MILES', 'alert');
    }
    return spawned;
  }

  function wingmen() {
    var out = [];
    if (state.wingman) out.push(state.wingman);
    var ex = state.escorts || [];
    for (var i = 0; i < ex.length; i++) out.push(ex[i]);
    return out;
  }

  function spawnWingman() {
    if (!state.ppos || !state.plla) return false;
    var live = wingmen();
    if (live.length >= CONFIG.maxWingmen) return false;
    var p = state.plla, h = state.heading || 0;
    var fwd = headingVec(p.lat, p.lon, h);
    var right = headingVec(p.lat, p.lon, h + 90);
    var slot = live.length;
    var wing = add(add(add(state.ppos, mul(right, 85 + slot * 70)), mul(fwd, -65 - slot * 45)), mul(unit(state.ppos), 25));
    var jet = makeJet('wingman-' + (slot + 1), 'NAVY ' + (slot + 2) + ' · F/A-18', wing, mul(fwd, Math.max(140, len(state.pvel))), true);
    jet.slot = slot;
    if (!state.wingman) state.wingman = jet;
    else {
      if (!state.escorts) state.escorts = [];
      state.escorts.push(jet);
    }
    flash(jet.label + ' — ON YOUR WING');
    return true;
  }

  function nearestWingman(pos) {
    var list = wingmen(), best = null, bestD = Infinity;
    for (var i = 0; i < list.length; i++) {
      if (!list[i].alive) continue;
      var d = dist(list[i].pos, pos);
      if (d < bestD) { bestD = d; best = list[i]; }
    }
    return best;
  }
  function buildJet(C, viewer, b) {
    b.built = true;
    b.shape = b.friendly ? NAVY_PARTS : PARTS;
    b.shape.forEach(function (p) {
      var e = viewer.entities.add({ position: new C.Cartesian3(b.pos.x, b.pos.y, b.pos.z), box: {
        dimensions: new C.Cartesian3(p[0], p[1], p[2]), material: C.Color.fromCssColorString(p[6]) } });
      e.localQ = localQuat(C, (p[7] || 0) * D2R, (p[8] || 0) * D2R, (p[9] || 0) * D2R);
      b.parts.push(e);
    });
    try {
      /* afterburner plume: a hot cone hanging off the nozzle */
      b.flame = viewer.entities.add({
        show: false,
        ellipsoid: {
          radii: new C.Cartesian3(0.46, 2.4, 0.46),
          material: C.Color.fromCssColorString('#ffb257').withAlpha(0.45)
        }
      });
    } catch (e) { b.flame = null; }
    var scene = viewer.scene;
    modelResource(b.friendly).then(function (url) {
      if (b.phase === 'CRASHED') return null;
      var opts = { url: url, minimumPixelSize: 20, maximumScale: 8, incrementallyLoadTextures: false,
        shadows: 0, modelMatrix: C.Transforms.eastNorthUpToFixedFrame(new C.Cartesian3(b.pos.x, b.pos.y, b.pos.z)) };
      /* Cesium turns glTF's Y-up into its own Z-up frame; ask for X-forward
         explicitly so the model frame is always right, nose, up - the basis
         placeJet builds - instead of depending on the loader's default. */
      if (C.Axis) { opts.upAxis = C.Axis.Y; opts.forwardAxis = C.Axis.X; }
      var api = window.geofs.api;
      if (api.loadModel) return api.loadModel(opts);
      if (C.Model.fromGltfAsync) return C.Model.fromGltfAsync(opts);
      return C.Model.fromGltf(opts);
    }).then(function (model) {
      if (!model) { if (b.phase !== 'CRASHED') throw new Error('GeoFS model could not load'); return; }
      if (b.phase === 'CRASHED') { if (!model.isDestroyed()) model.destroy(); return; }
      scene.primitives.add(model); b.model = model;
      styleModel(C, model);
      if (model.errorEvent) model.errorEvent.addEventListener(function (error) {
        var message = String(error.message || error);
        if (/shader/i.test(message) && b.model && b.model.customShader) {
          b.model.customShader = null;
          b.modelError = 'shader off: ' + message.slice(0, 70);
          return;
        }
        b.modelError = message; b.modelState = 'fallback';
        if (b.model) scene.primitives.remove(b.model); b.model = null;
      });
    }).catch(function (error) { b.modelState = 'fallback'; b.modelError = String(error.message || error); });
  }
  var SCR = null;
  function placeJet(C, b) {
    var lla = b.lla;
    var path = len(b.vel) > 0.5 ? unit(b.vel) : headingVec(lla.lat, lla.lon, state.heading || 0);
    var up = headingVec(lla.lat - 90, lla.lon, 0);
    var base = unit(cross(path, up));
    if (len(base) < 0.5) return;
    var level = unit(cross(base, path));
    var bank = b.bank || 0;
    /* A loaded wing does not fly where it is going: the nose sits a few
       degrees above the flight path and into the turn. Without that angle of
       attack the airframe points straight down the velocity vector and reads
       as a flat dart sliding sideways through the manoeuvre. */
    var lift = add(mul(level, Math.cos(bank)), mul(base, Math.sin(bank)));
    var aoa = Math.min(0.24, Math.max(0, ((b.gLoad || 1) - 1) * 0.022));
    var fwd = unit(add(path, mul(lift, Math.tan(aoa))));
    var right = unit(cross(fwd, up)), top = unit(cross(right, fwd));
    if (len(right) < 0.5) return;
    var r = sub(mul(right, Math.cos(bank)), mul(top, Math.sin(bank)));
    var u = add(mul(top, Math.cos(bank)), mul(right, Math.sin(bank)));
    var m = new C.Matrix3();
    C.Matrix3.setColumn(m, 0, new C.Cartesian3(r.x, r.y, r.z), m);
    C.Matrix3.setColumn(m, 1, new C.Cartesian3(fwd.x, fwd.y, fwd.z), m);
    C.Matrix3.setColumn(m, 2, new C.Cartesian3(u.x, u.y, u.z), m);
    var q = C.Quaternion.fromRotationMatrix(m), ready = b.model && b.model.ready;
    if (b.model) {
      /* The GeoFS airframes are Y-up glTF with the nose down -Z, and Cesium
         loads that into a Z-up model frame: X stays right, the nose becomes
         +Y and the model's up becomes +Z. So the basis is right, nose, up -
         with the old tail-on-Z basis the jets stood on their tails. */
      var s = SCR || (SCR = { m3: new C.Matrix3(), m4: new C.Matrix4(), v: new C.Cartesian3(), p: new C.Cartesian3() });
      s.v.x = r.x; s.v.y = r.y; s.v.z = r.z;
      C.Matrix3.setColumn(s.m3, 0, s.v, s.m3);
      s.v.x = fwd.x; s.v.y = fwd.y; s.v.z = fwd.z;
      C.Matrix3.setColumn(s.m3, 1, s.v, s.m3);
      s.v.x = u.x; s.v.y = u.y; s.v.z = u.z;
      C.Matrix3.setColumn(s.m3, 2, s.v, s.m3);
      s.p.x = b.pos.x; s.p.y = b.pos.y; s.p.z = b.pos.z;
      b.model.modelMatrix = C.Matrix4.fromRotationTranslation(s.m3, s.p, s.m4);
      if (ready && b.modelState !== 'model') {
        b.modelState = 'model';
        /* gear and wheels are modelled down; these jets are airborne */
        if (b.model.getNode) {
          ['gear', 'gearLeft', 'gearRight', 'wheelLeft', 'wheelRight'].forEach(function (name) {
            var node = b.model.getNode(name);
            if (node) node.show = false;
          });
        }
      }
    }
    b.parts.forEach(function (part, i) {
      var p = b.shape[i], at = add(add(add(b.pos, mul(r, p[3])), mul(fwd, p[4])), mul(u, p[5]));
      part.position = new C.Cartesian3(at.x, at.y, at.z);
      if (part.localQ) {
        if (!part.orient) part.orient = new C.Quaternion();
        C.Quaternion.multiply(q, part.localQ, part.orient);
        part.orientation = part.orient;
      } else part.orientation = q;
      part.show = !ready;
    });
    if (b.flame) {
      var aft = add(b.pos, mul(fwd, -8.4));
      b.flame.position = new C.Cartesian3(aft.x, aft.y, aft.z);
      b.flame.orientation = q;
      b.flame.show = !b.stalled && (b.throttle || 0) > 0.82;
    }
  }
  function kill(b) {
    if (!b || !b.alive) return;
    b.alive = false; b.phase = 'BURNING'; b.burnAt = 0; b.bank = 0.7; b.fallTime = 0;
    state.wrecks.push(b); burst(b.pos, 2.2);
    flash(b.friendly ? 'NAVY 2 HIT — WINGMAN DOWN' : 'BANDIT DOWN — ' + b.label);
    callout(b.friendly ? 'NAVY 2 IS DOWN — WINGMAN LOST' : 'SPLASH — F-16 DOWN', b.friendly ? 'alert' : 'friendly');
  }
  function hit(b, dmg, critical) {
    if (!b || !b.alive) return false;
    if (critical) { kill(b); return true; }
    b.hp -= dmg;
    if (b.hp > 0) {
      if (b.friendly) flash('NAVY 2 HIT — ' + Math.max(0, b.hp).toFixed(1) + ' HP LEFT');
      else if (state.ppos && dist(b.pos, state.ppos) < 5000) flash('HIT — ' + b.label + ' · ' + Math.max(0, b.hp).toFixed(1) + ' HP');
      return false;
    }
    kill(b);
    return true;
  }
  function launchAim9(owner, from, vel, target) {
    if (!state.aim9) state.aim9 = [];
    var dir = len(vel) > 5 ? unit(vel) : headingVec(state.plla.lat, state.plla.lon, state.heading || 0);
    var start = add(from, mul(dir, 12));
    var rail = add(vel, mul(dir, 60));
    state.aim9.push({ owner: owner, target: target || null, pos: start,
      vel: rail, speed: len(rail), life: 0, ttl: CONFIG.aim9Life, smokeGap: 0, lla: toLla(start) });
    var s = env.sound();
    if (s && s.launch && state.ppos && dist(from, state.ppos) < 6000) s.launch();
  }
  function removeJet(b, C, viewer) {
    if (b.model) viewer.scene.primitives.remove(b.model);
    b.model = null; b.parts.forEach(function (p) { viewer.entities.remove(p); }); b.parts = [];
    if (b.flame) { viewer.entities.remove(b.flame); b.flame = null; }
  }
  /* Any live jet that reaches the ground goes up where it hits. */
  function crashJet(b, C, viewer) {
    if (!b || !b.alive) return;
    b.alive = false;
    b.phase = 'CRASHED';
    var h = ground(b.lla.lat, b.lla.lon);
    b.pos = ecef(b.lla.lat, b.lla.lon, h + 1.5);
    b.lla = toLla(b.pos);
    burst(b.pos, 3.4);
    addSmoke(b.pos, 16, 9, 0.6, 'dark');
    addSmoke(b.pos, 12, 1.2, 0.9, 'fire');
    state.columns.push({ ecef: b.pos, next: 0 });
    removeJet(b, C, viewer);
    flash(b.friendly ? 'NAVY 2 DOWN — GROUND IMPACT' : 'BANDIT DOWN — GROUND IMPACT');
    callout(b.friendly ? 'NAVY 2 HAS CRASHED' : 'SPLASH — F-16 INTO THE GROUND', b.friendly ? 'alert' : 'friendly');
  }
  function updateWrecks(dt, C, viewer) {
    for (var i = state.wrecks.length - 1; i >= 0; i--) {
      var b = state.wrecks[i]; b.fallTime += dt; b.bank += dt * 1.2;
      b.vel = add(mul(b.vel, Math.exp(-0.02 * dt)), mul(unit(b.pos), -19.6 * dt));
      b.pos = add(b.pos, mul(b.vel, dt)); b.lla = toLla(b.pos);
      b.burnAt -= dt;
      if (b.burnAt <= 0) {
        b.burnAt = 0.09;
        addSmoke(b.pos, 12, 0.5, 0.9, 'fire');
        addSmoke(add(b.pos, mul(unit(b.pos), 4)), 8, 8, 0.6, 'dark');
      }
      if (!b.built) buildJet(C, viewer, b);
      placeJet(C, b);
      if (b.lla.alt <= ground(b.lla.lat, b.lla.lon) + 2) {
        b.phase = 'CRASHED'; b.pos = ecef(b.lla.lat, b.lla.lon, ground(b.lla.lat, b.lla.lon) + 2);
        burst(b.pos, 3.2); state.columns.push({ ecef: b.pos, next: 0 });
        removeJet(b, C, viewer); state.wrecks.splice(i, 1);
      }
    }
  }
  function rollTo(b, dh, dt) {
    var want = Math.max(-1.3, Math.min(1.3, Math.atan2(b.speed * (dh / Math.max(1e-4, dt)), 9.81)));
    var roll = 2.8 * dt;
    b.bank += Math.max(-roll, Math.min(roll, want - b.bank));
  }
  /* Replay ghosts: airframes driven from the recorded fight, so the live sim
     can stay frozen while GeoFS's recorder plays the flight back. */
  function ghost(rec) {
    var jet = makeJet(rec.id, rec.label || 'REPLAY',
      { x: rec.x, y: rec.y, z: rec.z }, { x: rec.vx, y: rec.vy, z: rec.vz }, !!rec.friendly);
    jet.phase = rec.phase || 'REPLAY';
    jet.throttle = 0.6;
    return jet;
  }
  function ghostPlace(b) {
    var C = C3(), viewer = getViewer();
    if (!C || !viewer || !b) return;
    if (!b.built) buildJet(C, viewer, b);
    placeJet(C, b);
  }
  function ghostRemove(b) {
    var C = C3(), viewer = getViewer();
    if (!C || !viewer || !b) return;
    try { removeJet(b, C, viewer); } catch (e) { /* already gone */ }
  }
  function setVisible(b, on) {
    if (!b) return;
    if (b.model) b.model.show = on;
    b.parts.forEach(function (p) { p.show = on; });
    if (b.flame) b.flame.show = false;
  }

  /* ------------------------ bandit combat ------------------------- */

  function fireAt(b, target, targetVel, now, targetJet) {
    /* no shooting through a ridge: if the ground masks the target, hold fire */
    var stamp = performance.now();
    if (!b.fireLosAt || stamp - b.fireLosAt > 220) {
      b.fireLosAt = stamp;
      b.fireLosBlocked = terrainBlocked(b.pos, target);
    }
    if (b.fireLosBlocked) return;
    var d = dist(b.pos, target), owner = b.friendly ? 'wingman' : 'bandit';
    var gunRange = b.friendly ? 1500 : targetJet ? 3000 : 2300;
    var cone = b.friendly ? 0.975 : targetJet ? 0.962 : 0.945;
    var cycle = b.friendly ? 2.6 : targetJet ? 0.95 : 1.5;
    var burstLen = b.friendly ? 0.5 : targetJet ? 1.05 : 0.85;
    var lead = add(target, mul(targetVel || { x: 0, y: 0, z: 0 }, Math.min(2, d / CONFIG.gunSpeed)));
    var aim = unit(sub(lead, b.pos));
    if (dot(unit(b.vel), aim) < cone) return;
    if (d < gunRange && now >= b.gunAt && b.gun > 0 && now % cycle < burstLen) {
      b.gunAt = now + 0.07; b.gun -= 1;
      var start = add(b.pos, mul(unit(b.vel), 15));
      var grain = targetJet ? 0.0042 : 0.007;
      var spread = unit(add(aim, { x: (Math.random() - 0.5) * grain, y: (Math.random() - 0.5) * grain, z: (Math.random() - 0.5) * grain }));
      state.bullets.push({ pos: start, vel: add(b.vel, mul(spread, CONFIG.gunSpeed)), life: CONFIG.gunLife, lla: toLla(start), plla: toLla(start), owner: owner });
      if (b.friendly && now > (b.sayGunAt || 0)) { b.sayGunAt = now + 4.5; callout('NAVY 2: GUNS GUNS', 'friendly'); }
    }
    if (b.friendly && targetJet && targetJet.alive && b.a9 > 0 && now >= (b.a9At || 0) && d > 800 && d < 5000) {
      b.a9 -= 1; b.a9At = now + 45;
      launchAim9('wingman', b.pos, b.vel, targetJet);
      callout('NAVY 2: FOX TWO', 'friendly');
    }
    /* bandits carry a pair of AIM-9s and call them off the rail at range */
    if (!b.friendly && !targetJet && b.a9 > 0 && d > 1400 && d < 6500 && now >= (b.a9At || 0)) {
      b.a9 -= 1; b.a9At = now + (CONFIG.banditAim9Reload || 26);
      launchAim9('bandit', b.pos, b.vel, null);
      callout(b.label + ': FOX TWO', 'alert');
    }
    var rocketRange = b.friendly ? 2400 : targetJet ? CONFIG.banditFireRange : 2800;
    if (d > rocketRange || d < 420 || now < b.readyAt || b.rockets < 2) return;
    b.readyAt = now + CONFIG.banditReload * (b.friendly ? 1.6 : targetJet ? 1 : 1.5); b.rockets -= 2;
    var rocketAim = unit(sub(add(target, mul(targetVel || { x: 0, y: 0, z: 0 }, d / (800 + b.speed))), b.pos));
    var right = unit(cross(unit(b.vel), unit(b.pos)));
    for (var i = 0; i < 2; i++) {
      var at = add(add(b.pos, mul(unit(b.vel), 12)), mul(right, i ? 3 : -3));
      state.sead.push({ pos: at, vel: add(b.vel, mul(rocketAim, 800)), life: 0, ttl: 14, trail: [], smokeGap: 0, lla: toLla(at), owner: owner });
    }
    if (state.ppos && dist(b.pos, state.ppos) < 4000) env.sound().sead();
    if (b.friendly) callout('NAVY 2: RIFLE — ROCKETS AWAY', 'friendly');
  }

  function noseDir(b) {
    return len(b.vel) > 1 ? unit(b.vel) : headingVec(b.lla.lat, b.lla.lon, state.heading || 0);
  }
  function rightOf(b) {
    var r = cross(noseDir(b), unit(b.pos));
    if (!isFinite(r.x) || len(r) < 0.2) r = headingVec(b.lla.lat, b.lla.lon, (state.heading || 0) + 90);
    return unit(r);
  }
  /* Wingtip vapour: in a hard pull the air over the wing goes supersonic and
     condenses into a thin white streamer off each tip. */
  function vapour(b, now) {
    var g = b.gLoad || 1, v = b.speed || 0;
    if (g < 5 || v < 110 || now < (b.vapAt || 0)) return;
    b.vapAt = now + 0.014;
    /* same rule as the player: the tips ride the banked airframe, not a flat
       velocity cross, and each puff is left hanging where the tip was */
    var frame = bankedWeaponFrame(b.pos, noseDir(b), b.bank || 0);
    var span = b.friendly ? 5.4 : 4.7;
    var pull = Math.min(1, (g - 5) / 4);
    var drift = mul(b.vel, 0.2);
    for (var i = 0; i < 2; i++) {
      var tip = add(add(frame.origin, mul(frame.right, i ? span : -span)), mul(frame.forward, -0.6));
      addSmoke(tip, 0.85 + pull * 0.45, 0.32 + pull * 0.2, 0.17 + 0.27 * pull, 'white', drift);
    }
    if (g > 7.5 && Math.random() < 0.35) {
      addSmoke(add(frame.origin, mul(frame.up, 0.8)), 0.9, 0.3, 0.14, 'white', drift);
    }
  }
  /* Nose on the target. A fighter that pulls straight at the jet it is
     fighting turns the smallest circle it can, and it reads right instead of
     sliding through a wide flat arc. The lead is capped so the aim point
     never wanders off to the side of the fight. */
  function aimPoint(b, target, targetVel, d) {
    if (d > 4500) return target;
    var tv = targetVel || { x: 0, y: 0, z: 0 };
    if (d < 1300) return target;
    var tof = Math.min(1.1, d / Math.max(150, b.speed + len(tv)));
    var off = mul(tv, tof);
    var olen = len(off);
    if (olen > 480) off = mul(off, 480 / olen);
    var lead = add(target, off);
    /* one-circle jets cut the corner instead of trailing the lead */
    if ((b.tactic || 'TWO') === 'ONE' && d < 2600) {
      lead = add(lead, mul(rightOf(b), -(b.turnDir || 1) * Math.min(220, d * 0.1)));
    }
    return lead;
  }

  /* Terrain, in the three ways a fighter pilot thinks about it: how much air
     is under the jet, how high the ground gets along the path ahead, and how
     steep a pull-out can actually be flown from. A ridge that fills the
     windscreen has to be climbed over long before it arrives. */
  function aglOf(b) { return b.lla.alt - groundOf(b); }

  var TERRAIN_STEPS = [300, 700, 1400, 2400, 3600, 5200];

  /* Ground along the commanded path, sampled from the globe with a short
     cache (the lookups are not free). Each sample carries its height and the
     altitude the jet will have when it gets there. */
  function terrainAhead(b, aim) {
    var now = performance.now();
    var cmd = aim ? unit(sub(aim, b.pos)) : (len(b.vel) > 60 ? unit(b.vel) : noseDir(b));
    if (b.tAt && now - b.tAt < 260 && b.tAhead && b.tCmd && dot(cmd, b.tCmd) > 0.94) return b.tAhead;
    b.tAt = now;
    b.tCmd = cmd;
    var path = len(b.vel) > 60 ? unit(add(mul(cmd, 0.7), mul(unit(b.vel), 0.3))) : cmd;
    var up = unit(b.pos);
    var vUp = dot(path, up);
    var speed = Math.max(90, b.speed || 200);
    var samples = [], top = -1e9, topAt = 0;
    for (var i = 0; i < TERRAIN_STEPS.length; i++) {
      var step = TERRAIN_STEPS[i];
      var p = toLla(add(b.pos, mul(path, step)));
      var h = safeGround(b, p.lat, p.lon);
      samples.push({ at: step, h: h, arrive: b.lla.alt + vUp * (step / speed) });
      if (h > top) { top = h; topAt = step; }
    }
    b.tAhead = { samples: samples, height: top, at: topAt, path: path, vUp: vUp, speed: speed };
    return b.tAhead;
  }

  function ridgeWithin(ahead, d) {
    if (!ahead) return -1e9;
    var top = -1e9;
    for (var i = 0; i < ahead.samples.length; i++) {
      if (ahead.samples[i].at <= d) top = Math.max(top, ahead.samples[i].h);
    }
    return top;
  }

  /* How badly the ground on one heading beats the jet to its own altitude. */
  function ridgeScore(b, dir) {
    var steps = [900, 1900, 3200];
    var up = unit(b.pos);
    var vUp = b.vel ? dot(unit(b.vel), up) : 0;
    var speed = Math.max(90, b.speed || 200);
    var worst = -1e9;
    for (var i = 0; i < steps.length; i++) {
      var p = toLla(add(b.pos, mul(dir, steps[i])));
      var h = safeGround(b, p.lat, p.lon);
      worst = Math.max(worst, h - (b.lla.alt + vUp * (steps[i] / speed)));
    }
    return worst;
  }

  /* The side of the ridge line with the most air in it. */
  function lowSide(b, path) {
    var right = unit(cross(path, unit(b.pos)));
    if (!isFinite(right.x) || len(right) < 0.2) right = rightOf(b);
    var left = ridgeScore(b, unit(add(mul(path, 0.65), mul(right, -0.76))));
    var rightScore = ridgeScore(b, unit(add(mul(path, 0.65), mul(right, 0.76))));
    return rightScore <= left ? 1 : -1;
  }

  /* Climb over what the path is about to run into, instead of waiting until the
     ground is under the nose. The steeper the shortfall the harder the pull —
     and when the wall is too close to out-climb, turn along the ridge. */
  function guardTerrain(b, aim) {
    var agl = aglOf(b);
    var up = unit(b.pos);
    var ahead = terrainAhead(b, aim);
    var need = 0, hitIn = 1e9;

    if (ahead) {
      for (var i = 0; i < ahead.samples.length; i++) {
        var s = ahead.samples[i];
        if (s.h + 70 <= s.arrive) continue;
        hitIn = Math.min(hitIn, s.at / ahead.speed);
        var slope = (s.h + 120 + s.at * 0.045 - b.lla.alt) / s.at;
        if (slope > need) need = slope;
      }
    }
    if (agl < 260 && ahead && ahead.vUp < 4) need = Math.max(need, (260 - agl) / 520);
    if (need <= 0.02) { b.tGrip = 0; return aim; }

    var grip = Math.min(1, need / 0.5);
    if (hitIn < 6) grip = 1;

    var climb = unit(add(noseDir(b), mul(up, 0.45 + grip * 1.0)));
    if (grip > 0.72 && hitIn < 14) {
      /* the ridge wins the climb: break along it to the side with more air */
      var stamp = performance.now();
      if (!b.escAt || stamp > b.escAt) {
        b.escAt = stamp + 1600;
        b.escSide = lowSide(b, ahead ? ahead.path : noseDir(b));
      }
      var right = unit(cross(ahead ? ahead.path : noseDir(b), up));
      if (!isFinite(right.x) || len(right) < 0.2) right = rightOf(b);
      climb = unit(add(climb, mul(right, (b.escSide || 1) * 0.8)));
    }
    b.tGrip = grip;
    return add(mul(aim, 1 - grip), mul(add(b.pos, mul(climb, 2400)), grip));
  }

  function clampDive(b, aim) {
    if (aglOf(b) > 3400) return aim;
    var t = toLla(aim);
    var flat = bearingRange(b.lla.lat, b.lla.lon, t.lat, t.lon).d;
    /* up high there is room to pull out of a steep dive; on the deck there is not */
    var slope = aglOf(b) > 2000 ? 0.9 : 0.45;
    var ridge = ridgeWithin(terrainAhead(b, aim), Math.max(300, flat)) + 120;
    var floorAlt = Math.max(ridge, b.lla.alt - Math.max(170, flat * slope));
    return t.alt < floorAlt ? ecef(t.lat, t.lon, floorAlt) : aim;
  }

  /* Line of sight over the ground: an IR seeker cannot see through a ridge. */
  function terrainBlocked(a, b) {
    var span = dist(a, b);
    if (span < 80) return false;
    var n = Math.min(16, Math.max(5, Math.round(span / 320)));
    for (var i = 1; i < n; i++) {
      var p = add(a, mul(sub(b, a), i / n));
      var lla = toLla(p);
      var h = groundMaybe(lla.lat, lla.lon);
      if (h !== null && h > lla.alt - 15) return true;
    }
    return false;
  }

  /* The hard deck: did the airframe actually reach the ground? */
  function terrainHit(b) {
    var h = groundMaybe(b.lla.lat, b.lla.lon);
    return h !== null ? b.lla.alt <= h + 2 : b.lla.alt <= groundOf(b) + 2;
  }

  /* Missiles still tracking this jet. One decoyed onto a flare is no longer
     a threat, and a missile that has lost the seeker is already beaten. */
  function missileThreat(b) {
    var best = null, bestD = Infinity;
    for (var i = 0; i < state.aim9.length; i++) {
      var m = state.aim9[i];
      if (m.owner === 'bandit' || m.decoy || m.lost) continue;
      if (m.target !== b) continue;
      var d = dist(m.pos, b.pos);
      if (d < 9500 && d < bestD) { bestD = d; best = m; }
    }
    return best ? { m: best, pos: best.pos, d: bestD } : null;
  }

  /* A rocket has no seeker, but a hard break still throws its aim off. */
  function rocketThreat(b) {
    for (var i = 0; i < state.sead.length; i++) {
      var r = state.sead[i];
      if (r.owner === 'bandit' || r.owner === 'wingman') continue;
      var d = dist(r.pos, b.pos);
      if (d > 2200) continue;
      if (dot(unit(r.vel), unit(sub(b.pos, r.pos))) > 0.93) return { pos: r.pos, d: d };
    }
    return null;
  }

  /* Someone sitting on this jet's tail with the nose pointed at it. */
  function gunThreat(b, now) {
    if (now < (b.gunBreakAt || 0)) return null;
    var best = null, bestD = Infinity;
    if (state.ppos && !state.down) {
      var d = dist(b.pos, state.ppos);
      if (d < CONFIG.mgRange && d > 180) {
        var toB = unit(sub(b.pos, state.ppos));
        var cone = d < 1500 ? 0.94 : 0.97;
        if (dot(aimDir(state.pvel), toB) > cone && d < bestD) { bestD = d; best = state.ppos; }
      }
    }
    var wing = wingmen();
    for (var i = 0; i < wing.length; i++) {
      var w = wing[i];
      if (!w.alive) continue;
      var wd = dist(b.pos, w.pos);
      if (wd < 1500 && wd > 150 && dot(unit(w.vel), unit(sub(b.pos, w.pos))) > 0.95 && wd < bestD) {
        bestD = wd; best = w.pos;
      }
    }
    return best ? { pos: best, d: bestD } : null;
  }

  /* A defensive break: turn across the threat's line of sight, put the nose
     down to keep the range opening, and reverse the jink every second or so
     so the shooter has to keep correcting instead of settling on a lead. */
  function breakAim(b, threatPos, now, hard) {
    var los = unit(sub(b.pos, threatPos));
    var beam = unit(cross(los, unit(b.pos)));
    if (len(beam) < 0.2) beam = rightOf(b);
    var mode = b.evadeMode || 'BEAM';
    if (now > (b.breakFlipAt || 0)) {
      b.breakFlipAt = now + (mode === 'SCISSORS' ? 0.55 : hard ? 0.9 : 1.3) + Math.random() * 0.6;
      b.breakSide = Math.random() < 0.5 ? -1 : 1;
      b.breakVert = Math.random() < (hard ? 0.4 : 0.22) ? -1 : 0;
    }
    var side = b.breakSide || 1;
    /* split-S: trade altitude for speed and come out below the missile's turn
       circle instead of trying to out-turn it */
    if (mode === 'VERTICAL') return add(add(b.pos, mul(beam, side * 1400)), mul(unit(b.pos), -3200));
    var reach = hard ? 3000 : 2400;
    var drop = b.breakVert ? (hard ? 1700 : 1100) : (hard ? 450 : 250);
    return add(add(b.pos, mul(beam, side * reach)), mul(unit(b.pos), -drop));
  }

  function updateBandit(b, dt, now, C, viewer) {
    var w = nearestWingman(b.pos);
    var target = state.ppos, tv = state.pvel || { x: 0, y: 0, z: 0 }, tJet = null;
    var d = dist(b.pos, target);
    if (w && w.alive && dist(b.pos, w.pos) < d) { target = w.pos; tv = w.vel; tJet = w; d = dist(b.pos, target); }
    var wasStalled = b.stalled;
    var los = d > 1 ? unit(sub(target, b.pos)) : noseDir(b);
    var close = dot(sub(b.vel, tv), los);

    /* Defensive priority: a missile in the air outranks the fight. */
    var missile = missileThreat(b);
    if (!missile) b.evading = false;
    var gun = missile ? null : gunThreat(b, now);
    var rocket = missile || gun ? null : rocketThreat(b);
    var defensive = !!(missile || gun || rocket);

    var aim, throttle = 0.95;
    if (b.stalled) {
      b.phase = 'STALL';
      aim = add(b.pos, mul(noseDir(b), 500));
      throttle = 1;
    } else if (missile) {
      /* Break across the seeker's line of sight, unload downhill, and ripple
         flares — the geometry a heater cannot follow all the way in. */
      b.phase = 'EVADE';
      if (!b.evading) {
        b.evading = true;
        /* only split-S when there is a mountain of air underneath: trading
           altitude into a ridge is how a 1v1 is lost to the ground */
        var ahead = terrainAhead(b, null);
        var roomy = aglOf(b) > 2400 && (!ahead || ahead.height < b.lla.alt - 250);
        b.evadeMode = roomy && b.speed > 230 ? 'VERTICAL' : b.speed > 250 ? 'SCISSORS' : 'BEAM';
        b.breakFlipAt = 0;
        /* launch warning: the dispenser goes off before the missile is close */
        if ((b.flaresLeft || 0) >= 3) {
          var first = releaseFlares(b, 3);
          if (first && missile.d < 2600 && Math.random() < 0.7) missile.m.decoy = first;
        }
      } else if (missile.d < 2200 && (b.flaresLeft || 0) >= 3 && now - (b.flareAt || -99) > 2.4) {
        /* keep the decoys coming as it closes: a fresh flare under the nose */
        var decoy = releaseFlares(b, 3);
        if (decoy && Math.random() < 0.7) missile.m.decoy = decoy;
      }
      aim = breakAim(b, missile.m.pos, now, true);
      throttle = 1;
      if (now > (b.evadeSayAt || 0)) {
        b.evadeSayAt = now + 7;
        callout(b.label + ': MISSILE — BREAK', 'alert');
      }
    } else if (gun || rocket) {
      b.phase = gun ? 'BREAK' : 'JINK';
      aim = breakAim(b, (gun || rocket).pos, now, true);
      throttle = 1;
      if (gun) b.gunBreakAt = now + 3.6;
      if (now > (b.evadeSayAt || 0)) {
        b.evadeSayAt = now + 8;
        callout(b.label + (gun ? ': ON MY SIX — BREAKING' : ': INCOMING — JINK'), 'alert');
      }
    } else if (b.speed < 132 && d > 2400) {
      /* nothing left in the tanks: unload, but turn back into the fight so
         the circle stays closed instead of the jet running for the horizon */
      b.phase = 'EXTEND';
      aim = add(b.pos, mul(unit(add(noseDir(b), mul(los, 0.55))), 2600));
      throttle = 1;
    } else if (d < 320 && b.speed - len(tv) > 60) {
      /* running a slower target down: high yo-yo up and over, not past */
      b.phase = 'YO-YO';
      aim = add(target, mul(unit(b.pos), 480));
      throttle = 0.6;
    } else if (d < 420) {
      /* inside the phone booth: lag pursuit, nose on the jet's tail, so the
         turn stays tight instead of flying straight past the fight */
      b.phase = 'DOGFIGHT';
      aim = add(target, mul(unit(tv), -Math.min(320, d * 0.5)));
      throttle = 1;
    } else {
      b.phase = d > 4500 ? 'MERGE' : 'DOGFIGHT';
      aim = aimPoint(b, target, tv, d);
      throttle = b.speed < 215 ? 1 : b.speed > 330 ? 0.7 : 0.98;
      /* owning the energy lets them spend it on a vertical lead rather than a
         flat turn that hands the advantage straight back */
      if (b.speed > 245 && d > 600 && d < 3400 && close > 0) {
        aim = add(aim, mul(unit(b.pos), 140 + Math.min(360, d * 0.12)));
      }
    }
    /* close and off-nose: pull straight at the jet. Pure pursuit is the
       tightest turn a fighter can fly, so the circle closes on you instead of
       opening into a wide flat chase. */
    if (!defensive && !b.stalled && d < 2800 && dot(noseDir(b), los) < 0.82) aim = target;
    aim = guardTerrain(b, clampDive(b, aim));
    /* pulling over a ridge costs energy: mil power, not idle */
    if (b.tGrip > 0.5) throttle = 1;
    FLIGHT.step(b, aim, throttle, dt);
    vapour(b, now);
    if (b.stalled && !wasStalled) callout(b.label + ': STALL — NOSE LOW', 'friendly');
    else if (!b.stalled && wasStalled) callout(b.label + ': RECOVERED', 'info');
    if (!defensive && (now * 1000 >= state.hitUntil || tJet)) fireAt(b, target, tv, now, tJet);
    if (terrainHit(b)) { crashJet(b, C, viewer); return; }
    if (!b.built) buildJet(C, viewer, b);
    placeJet(C, b);
  }

  function stationTarget(w) {
    var slot = w && w.slot ? w.slot : 0;
    var f = env.aimDir(state.pvel), r = headingVec(state.plla.lat, state.plla.lon, (state.heading || 0) + 90);
    return add(add(add(state.ppos, mul(f, -65 - slot * 45)), mul(r, 85 + slot * 70)), mul(unit(state.ppos), 25));
  }
  function setPhase(w, phase, now) {
    if (w.phase === phase) return;
    w.phase = phase;
    if (now - (w.phaseAt || 0) < 2.5) return;
    w.phaseAt = now;
    var lines = {
      ENGAGING: ['NAVY 2: BREAKING OFF — ENGAGING', 'friendly'],
      FORMATION: ['NAVY 2: REJOINING FORMATION', 'friendly'],
      SWEEP: ['NAVY 2: SWEEPING AHEAD', 'info']
    };
    var line = lines[phase];
    if (line) callout(line[0], line[1]);
  }
  function updateWingman(dt, now, C, viewer, w) {
    if (!w || !w.alive) return;
    var mode = state.wingmanMode || 'AUTO';
    var reach = mode === 'ENGAGE' ? 90000 : mode === 'AUTO' ? 16000 : 0;
    var target = null, targetVel = null, targetJet = null, best = Infinity, i;
    for (i = 0; reach > 0 && i < state.bandits.length; i++) {
      var b = state.bandits[i];
      if (!b.alive) continue;
      var d = dist(w.pos, b.pos);
      if (d < best && d < reach) { best = d; target = b.pos; targetVel = b.vel; targetJet = b; }
    }
    if (mode === 'AUTO' && !target && now > (w.patrolAt || 0)) {
      w.patrolAt = now + 34 + Math.random() * 22;
      w.patrolUntil = now + 11 + Math.random() * 7;
      w.patrolSide = Math.random() < 0.5 ? -1 : 1;
    }

    if (target && (w.gun > 0 || w.rockets > 0)) {
      setPhase(w, 'ENGAGING', now);
      FLIGHT.step(w, guardTerrain(w, clampDive(w, aimPoint(w, target, targetVel, best))), w.speed < 190 ? 1 : 0.9, dt);
      fireAt(w, target, targetVel, now, targetJet);
    } else if (mode === 'ENGAGE' || (mode === 'AUTO' && now < (w.patrolUntil || 0))) {
      setPhase(w, 'SWEEP', now);
      var fwd = env.aimDir(state.pvel);
      var sweep = add(add(state.ppos, mul(fwd, mode === 'ENGAGE' ? 24000 : 9000)),
        mul(headingVec(state.plla.lat, state.plla.lon, (state.heading || 0) + 90), (w.patrolSide || 1) * 3000));
      FLIGHT.step(w, guardTerrain(w, clampDive(w, sweep)), 0.85, dt);
    } else {
      setPhase(w, 'FORMATION', now);
      var before = unit(w.vel), station = stationTarget(w);
      var correction = mul(sub(station, w.pos), 0.65), magnitude = len(correction);
      if (magnitude > 150) correction = mul(correction, 150 / magnitude);
      var velocity = add(state.pvel, correction);
      w.vel = add(w.vel, mul(sub(velocity, w.vel), Math.min(1, dt * 2))); w.speed = len(w.vel);
      w.pos = add(w.pos, mul(w.vel, dt)); w.lla = toLla(w.pos);
      var dh = headingOf(w, unit(w.vel)) - headingOf(w, before);
      rollTo(w, Math.atan2(Math.sin(dh), Math.cos(dh)), dt);
    }
    vapour(w, now);
    if (terrainHit(w)) { crashJet(w, C, viewer); return; }
    if (!w.built) buildJet(C, viewer, w);
    placeJet(C, w);
  }

  function update(dt, now) {
    var C = C3(), viewer = getViewer();
    if (!C || !viewer || !viewer.scene || !viewer.entities) return;
    refreshWeather(now);
    for (var i = 0; i < state.bandits.length; i++) {
      var b = state.bandits[i];
      if (!b.alive) continue;
      updateBandit(b, dt, now, C, viewer);
    }
    var wing = wingmen();
    for (var wi = 0; wi < wing.length; wi++) updateWingman(dt, now, C, viewer, wing[wi]);
    updateWrecks(dt, C, viewer);
  }
  function reset() {
    var viewer = getViewer(), C = C3();
    var all = state.bandits.concat(state.wrecks, wingmen());
    for (var i = 0; i < all.length; i++) {
      if (!all[i] || !viewer) continue;
      try { removeJet(all[i], C, viewer); } catch (e) { /* already gone */ }
    }
    state.bandits = []; state.wrecks = []; state.wingman = null; state.escorts = []; state.banditsSpawned = false;
  }
  function headingOf(b, v) {
    return Math.atan2(dot(v, headingVec(b.lla.lat, b.lla.lon, 90)), dot(v, headingVec(b.lla.lat, b.lla.lon, 0)));
  }
  return {
    update: update, kill: kill, hit: hit, ground: ground, groundOf: groundOf, reset: reset,
    terrainBlocked: terrainBlocked, safeGround: safeGround, terrainHit: terrainHit,
    spawnBandits: spawnBandits, spawnWingman: spawnWingman, wingmen: wingmen,
    nearestWingman: nearestWingman, launchAim9: launchAim9, headingVec: headingVec, rollTo: rollTo,
    ghost: ghost, ghostPlace: ghostPlace, ghostRemove: ghostRemove, setVisible: setVisible
  };
}
  var AIR = installAircraft({
    state: state, config: CONFIG, C3: C3, viewer: getViewer, ecef: ecef, toLla: toLla,
    add: add, sub: sub, mul: mul, unit: unit, len: len, dist: dist,
    burst: burst, smoke: addSmoke, flash: flash, sound: function () { return SFX; },
    aimDir: aimDir, callout: callout
  });

  /* --------------------------- fight replay ------------------------ */
  /* GeoFS's replay (V) drives only its own aircraft. The fight is recorded at
     10 Hz here, and while the recorder plays, separate ghost airframes fly the
     same timeline, so the bandits come back with you. The live AI is frozen
     and restored the moment the recorder closes. */

  var REPLAY = (function () {
    var SAMPLE = 0.1, KEEP = 240, frames = [], nextAt = 0;
    var active = false, clock = 0, misses = 0, hits = 0;
    var ghosts = {}, hidden = [];

    function frameIndex(time) {
      var lo = 0, hi = frames.length - 1;
      if (!frames.length) return -1;
      if (time <= frames[0].t) return 0;
      if (time >= frames[hi].t) return hi;
      while (lo < hi) {
        var mid = (lo + hi + 1) >> 1;
        if (frames[mid].t <= time) lo = mid; else hi = mid - 1;
      }
      return lo;
    }

    function record(now) {
      if (now < nextAt || !state.ppos) return;
      nextAt = now + SAMPLE;
      var jets = [], seen = {}, groups = [state.bandits, AIR.wingmen(), state.wrecks], i, b;
      for (var g = 0; g < groups.length; g++) {
        var src = groups[g] || [];
        for (i = 0; i < src.length; i++) {
          b = src[i];
          if (!b || !b.pos || !b.vel || seen[b.id]) continue;
          seen[b.id] = true;
          jets.push({ id: b.id, label: b.label, friendly: !!b.friendly, phase: b.phase,
            x: b.pos.x, y: b.pos.y, z: b.pos.z,
            vx: b.vel.x, vy: b.vel.y, vz: b.vel.z,
            bank: b.bank || 0 });
        }
      }
      frames.push({ t: now, p: { x: state.ppos.x, y: state.ppos.y, z: state.ppos.z }, jets: jets });
      while (frames.length && frames[0].t < now - KEEP) frames.shift();
    }

    function nearest(pos, from, to) {
      var best = -1, bestD = Infinity;
      for (var i = from; i >= to; i--) {
        var f = frames[i], dx = f.p.x - pos.x, dy = f.p.y - pos.y, dz = f.p.z - pos.z;
        var d = dx * dx + dy * dy + dz * dz;
        if (d < bestD) { bestD = d; best = i; }
      }
      return best < 0 ? null : { i: best, d: Math.sqrt(bestD), t: frames[best].t };
    }

    /* Live flight always sits on the newest sample. A recorder is somewhere
       else on the track, which is the whole discriminator. */
    function farFromLive(pos) {
      if (!frames.length || !pos) return false;
      var f = frames[frames.length - 1];
      var dx = f.p.x - pos.x, dy = f.p.y - pos.y, dz = f.p.z - pos.z;
      return Math.sqrt(dx * dx + dy * dy + dz * dz) > 80;
    }

    function detect(pos) {
      if (frames.length < 40 || !farFromLive(pos)) { hits = 0; return false; }
      var skip = Math.max(1, Math.round(2.5 / SAMPLE));
      var m = nearest(pos, Math.max(0, frames.length - 1 - skip), 0);
      if (!m || m.d > 30) { hits = 0; return false; }
      hits += 1;
      if (hits < 2) return false;
      begin(m.t);
      return true;
    }

    function begin(t) {
      active = true; clock = t; misses = 0; hits = 0;
      ghosts = {}; hidden = [];
      var i, b, all = state.bandits.concat(AIR.wingmen(), state.wrecks), seen = {};
      for (i = 0; i < all.length; i++) {
        b = all[i];
        if (!b || seen[b.id]) continue;
        seen[b.id] = true;
        AIR.setVisible(b, false);
        hidden.push(b);
      }
      /* transient rounds belong to the live fight, not the recording */
      for (i = 0; i < state.sead.length; i++) dropBody(state.sead[i]);
      for (i = 0; i < state.aim9.length; i++) dropBody(state.aim9[i]);
      state.sead = []; state.aim9 = []; state.bullets = [];
      state.flares = []; state.smoke = []; state.bursts = [];
      if (AURAL && AURAL.reset) AURAL.reset();
      flash('REPLAY — FIGHT TRACKED');
    }

    function end() {
      active = false; hits = 0; misses = 0;
      for (var id in ghosts) AIR.ghostRemove(ghosts[id]);
      ghosts = {};
      for (var i = 0; i < hidden.length; i++) AIR.setVisible(hidden[i], true);
      hidden = [];
      if (GUNSIGHT && GUNSIGHT.reset) GUNSIGHT.reset();
    }

    function jetsAt(time) {
      if (!frames.length) return {};
      var i = frameIndex(time), f = frames[i];
      var g = frames[Math.min(frames.length - 1, i + 1)];
      var span = g.t - f.t, a = span > 0.0001 ? Math.max(0, Math.min(1, (time - f.t) / span)) : 0;
      var out = {}, later = {}, j;
      for (j = 0; j < g.jets.length; j++) later[g.jets[j].id] = g.jets[j];
      for (j = 0; j < f.jets.length; j++) {
        var rec = f.jets[j], o = later[rec.id];
        out[rec.id] = {
          id: rec.id, label: rec.label, friendly: rec.friendly, phase: rec.phase,
          x: rec.x + (o ? (o.x - rec.x) * a : 0),
          y: rec.y + (o ? (o.y - rec.y) * a : 0),
          z: rec.z + (o ? (o.z - rec.z) * a : 0),
          vx: rec.vx + (o ? (o.vx - rec.vx) * a : 0),
          vy: rec.vy + (o ? (o.vy - rec.vy) * a : 0),
          vz: rec.vz + (o ? (o.vz - rec.vz) * a : 0),
          bank: rec.bank + (o ? (o.bank - rec.bank) * a : 0)
        };
      }
      return out;
    }

    function place() {
      if (!frames.length) return;
      if (clock < frames[0].t) clock = frames[0].t;
      if (clock > frames[frames.length - 1].t) clock = frames[frames.length - 1].t;
      var live = jetsAt(clock), id, g;
      for (id in ghosts) {
        if (!live[id]) { AIR.ghostRemove(ghosts[id]); delete ghosts[id]; }
      }
      for (id in live) {
        var rec = live[id];
        g = ghosts[id];
        if (!g) g = ghosts[id] = AIR.ghost(rec);
        g.pos = { x: rec.x, y: rec.y, z: rec.z };
        g.vel = { x: rec.vx, y: rec.vy, z: rec.vz };
        g.speed = len(g.vel);
        g.lla = toLla(g.pos);
        g.bank = rec.bank;
        g.phase = rec.phase || 'REPLAY';
        AIR.ghostPlace(g);
      }
    }

    function track(pos) {
      if (!frames.length || !pos) return null;
      var i = frameIndex(clock);
      var m = nearest(pos, Math.min(frames.length - 1, i + 120), Math.max(0, i - 120));
      return m && m.d <= 60 ? m : null;
    }

    function follow(pos, dt) {
      clock += Math.min(0.1, dt);
      var m = track(pos);
      if (!m && frames.length) {
        m = nearest(pos, frames.length - 1, 0);
        if (m && m.d > 60) m = null;
      }
      if (m) {
        misses = 0;
        if (Math.abs(m.t - clock) > 0.25) clock = m.t;
      } else if (++misses > 18) {
        end();
        return false;
      }
      place();
      return true;
    }

    function tick(now, dt) {
      if (!active) { record(now); return detect(state.ppos); }
      return follow(state.ppos, dt);
    }

    /* GeoFS pauses the simulation for its recorder, so the same follow runs
       from the paused branch of the frame loop. */
    function watch(dt) {
      var p = readPlayer();
      if (!p) return false;
      var pos = ecef(p.lat, p.lon, p.alt);
      if (!active && !detect(pos)) return false;
      return follow(pos, dt);
    }

    function reset() {
      if (active) end();
      frames = []; nextAt = 0; hits = 0; misses = 0;
    }

    return { tick: tick, watch: watch, active: function () { return active; }, reset: reset };
  })();

  /* ----------------------------- convoys --------------------------- */

  function installConvoy(env) {
  var state = env.state, CONFIG = env.config;
  var ecef = env.ecef, toLla = env.toLla, add = env.add, sub = env.sub, mul = env.mul, unit = env.unit, dist = env.dist;
  var burst = env.burst, addSmoke = env.smoke, flash = env.flash, callout = env.callout || function () {};
  var ground = env.ground, viewerOf = env.viewer;
  var D2R = Math.PI / 180, RAD2D = 180 / Math.PI;

  var TYPES = {
    technical: { label: '.50 TECHNICAL', size: [2.1, 5.4, 1.7], turret: true, hp: 2, tint: '#5f6047' },
    gunTruck: { label: 'ZU-23 GUN TRUCK', size: [2.4, 6.6, 2.5], turret: true, hp: 3, tint: '#54573f' },
    van: { label: 'UAZ-452 VAN', size: [2.0, 4.4, 2.1], turret: false, hp: 2, tint: '#6d6a55' },
    apc: { label: 'BTR-80 APC', size: [2.9, 7.4, 2.3], turret: true, hp: 5, tint: '#4f5342' },
    fuel: { label: 'FUEL TANKER', size: [2.5, 8.2, 3.0], turret: false, hp: 3, tint: '#5a5b46' },
    truck: { label: 'GAZ-66 TRUCK', size: [2.4, 6.4, 2.6], turret: false, hp: 2, tint: '#66654e' }
  };

  var LAYOUT = [
    { type: 'technical', s: 0, lat: 0 },
    { type: 'van', s: -15, lat: -2 },
    { type: 'apc', s: -31, lat: 1 },
    { type: 'truck', s: -48, lat: -1 },
    { type: 'gunTruck', s: -66, lat: 2 },
    { type: 'fuel', s: -86, lat: 0 },
    { type: 'technical', s: -104, lat: -2 }
  ];

  var SCREEN = [[62, -9], [78, 6], [94, -4], [112, 10], [130, -7], [-118, 7], [-134, -5], [-152, 9]];
  var SPEED = 9.5;
  var CHAR = '#1c1d18';

  /* Each vehicle is built from primitives in its own frame:
     at = [right, forward, up] in metres, tilt = [pitch, roll] in radians. */
  function B(d, at, c) { return { k: 'box', d: d, at: at, c: c }; }
  function CY(r, len, at, tilt, c) { return { k: 'cyl', r: r, len: len, at: at, tilt: tilt || [0, 0], c: c }; }
  function EL(d, at, c) { return { k: 'ell', d: d, at: at, c: c }; }

  function wheels(halfTrack, positions, radius, width) {
    var out = [];
    for (var i = 0; i < positions.length; i++) {
      for (var s = -1; s <= 1; s += 2) {
        out.push(CY(radius, width, [s * halfTrack, positions[i], radius], [0, Math.PI / 2], '#191a15'));
      }
    }
    return out;
  }

  var MODELS = {
    technical: [].concat(
      [B([1.9, 4.5, 0.5], [0, 0, 0.74], '#5f6249'),
        B([1.76, 1.7, 0.72], [0, 1.18, 1.32], '#6c6f52'),
        B([1.5, 0.42, 0.44], [0, 1.52, 1.88], '#1c1e19'),
        B([1.84, 2.2, 0.3], [0, -1.05, 1.22], '#4d5139'),
        B([1.7, 1.9, 0.44], [0, -1.05, 1.5], '#55583f'),
        CY(0.34, 0.24, [0, -0.62, 1.62], [0, 0], '#3d4234'),
        B([0.46, 0.5, 0.34], [0, -0.62, 1.78], '#2b2f24'),
        CY(0.05, 1.35, [0, 0.02, 1.92], [-Math.PI / 2, 0], '#22241e')],
      wheels(0.94, [1.32, -1.32], 0.46, 0.3)
    ),
    gunTruck: [].concat(
      [B([2.2, 6.2, 0.5], [0, 0, 0.84], '#565a41'),
        B([2.1, 1.8, 0.95], [0, 1.9, 1.5], '#606445'),
        B([1.8, 0.42, 0.5], [0, 2.32, 1.95], '#1c1e19'),
        B([2.15, 3.4, 0.34], [0, -1.05, 1.26], '#4a4e37'),
        CY(0.62, 0.34, [0, -0.7, 1.52], [0, 0], '#3a3f31'),
        B([1.0, 0.9, 0.5], [0, -0.7, 1.74], '#33382b'),
        B([1.15, 0.1, 0.72], [0, -0.15, 1.88], '#2f3428'),
        CY(0.045, 1.7, [-0.13, 0.55, 2.04], [-Math.PI / 2, 0], '#20221d'),
        CY(0.045, 1.7, [0.13, 0.55, 2.04], [-Math.PI / 2, 0], '#20221d')],
      wheels(1.08, [1.85, -1.55, -2.35], 0.5, 0.32)
    ),
    van: [].concat(
      [B([1.88, 3.9, 1.34], [0, -0.15, 1.16], '#6f6c56'),
        B([1.78, 1.3, 0.9], [0, 1.85, 0.98], '#787560'),
        B([1.55, 0.36, 0.55], [0, 1.35, 1.72], '#1b1d19'),
        B([1.72, 2.9, 0.16], [0, -0.35, 1.9], '#7d7a63')],
      wheels(0.92, [1.25, -1.25], 0.4, 0.26)
    ),
    apc: [].concat(
      [B([2.7, 6.4, 1.3], [0, 0, 1.04], '#4e5342'),
        B([2.4, 1.6, 0.85], [0, 2.6, 1.3], '#565b48'),
        B([2.2, 0.5, 0.6], [0, 3.2, 1.52], '#43483a'),
        CY(0.78, 0.6, [0, 0.6, 1.97], [0, 0], '#3e4335'),
        CY(0.07, 2.1, [0, 1.55, 2.02], [-Math.PI / 2, 0], '#23251f'),
        B([0.5, 0.7, 0.32], [0, 0.9, 2.18], '#2c3025')],
      wheels(1.24, [2.15, 1.15, -1.15, -2.15], 0.52, 0.3)
    ),
    fuel: [].concat(
      [B([2.4, 7.6, 0.42], [0, 0, 0.88], '#4c4f3b'),
        B([2.2, 1.9, 1.0], [0, 2.55, 1.38], '#5a5d46'),
        B([1.9, 0.4, 0.5], [0, 2.95, 1.84], '#1b1d19'),
        CY(1.12, 4.7, [0, -0.85, 1.97], [-Math.PI / 2, 0], '#63664c'),
        B([0.5, 0.5, 0.4], [0, -3.15, 1.42], '#3a3d2e')],
      wheels(1.16, [2.45, -0.4, -2.3], 0.5, 0.3)
    ),
    truck: [].concat(
      [B([2.25, 6.0, 0.42], [0, 0, 0.86], '#4f5239'),
        B([2.1, 1.7, 0.98], [0, 2.05, 1.36], '#5d6047'),
        B([1.85, 0.38, 0.5], [0, 2.42, 1.82], '#1b1d19'),
        B([2.2, 3.7, 1.55], [0, -0.95, 1.57], '#6a6d51'),
        B([2.24, 3.5, 0.16], [0, -0.95, 2.38], '#7a7d5e')],
      wheels(1.12, [1.95, -0.6, -2.1], 0.48, 0.28)
    )
  };

  var SOLDIER = [
    B([0.46, 0.28, 0.62], [0, 0, 0.95], '#4b4c36'),
    EL([0.13, 0.13, 0.15], [0, 0, 1.42], '#3b3d2c'),
    B([0.16, 0.18, 0.62], [0.13, 0, 0.32], '#3f402e'),
    B([0.16, 0.18, 0.62], [-0.13, 0, 0.32], '#3f402e'),
    B([0.12, 0.12, 0.5], [0.29, 0.04, 0.98], '#43442f'),
    B([0.12, 0.12, 0.5], [-0.29, 0.04, 0.98], '#43442f'),
    B([0.06, 0.8, 0.08], [0.26, 0.24, 0.9], '#22241c')
  ];

  var units = [];
  var route = null;
  var seq = 0;
  var OFF = null;

  function dest(lat, lon, bearing, meters) {
    var p = lat * D2R, l = lon * D2R, d = meters / 6371000;
    var phi = Math.asin(Math.sin(p) * Math.cos(d) + Math.cos(p) * Math.sin(d) * Math.cos(bearing));
    return {
      lat: phi * RAD2D,
      lon: ((l + Math.atan2(Math.sin(bearing) * Math.sin(d) * Math.cos(p), Math.cos(d) - Math.sin(p) * Math.sin(phi))) * RAD2D + 540) % 360 - 180
    };
  }

  function partQuat(C, enu, heading, tiltX, tiltY) {
    var rz = C.Matrix3.fromRotationZ(-heading);
    var rx = C.Matrix3.fromRotationX(tiltX || 0);
    var ry = C.Matrix3.fromRotationY(tiltY || 0);
    var local = C.Matrix3.multiply(rz, C.Matrix3.multiply(rx, ry, new C.Matrix3()), new C.Matrix3());
    var rot = C.Matrix4.getMatrix3(enu, new C.Matrix3());
    return C.Quaternion.fromRotationMatrix(C.Matrix3.multiply(rot, local, new C.Matrix3()));
  }

  function cartOf(part) {
    return function () { return part.cart; };
  }

  function clearParts(u) {
    var viewer = viewerOf();
    var list = u.parts || [];
    for (var i = 0; i < list.length; i++) {
      if (!viewer) continue;
      try { viewer.entities.remove(list[i].ent); } catch (e) { /* already gone */ }
    }
    u.parts = [];
  }

  function clear() {
    for (var i = 0; i < units.length; i++) clearParts(units[i]);
    units = [];
    route = null;
  }

  function build(u) {
    var C = C3(), viewer = viewerOf();
    if (!C || !viewer || !viewer.entities) return;
    clearParts(u);
    var spec = u.kind === 'soldier' ? SOLDIER : MODELS[u.type];
    if (!spec) return;
    var enu = C.Transforms.eastNorthUpToFixedFrame(C.Cartesian3.fromDegrees(u.lon, u.lat, u.alt));
    var hr = (u.heading || 0) * D2R;
    for (var i = 0; i < spec.length; i++) {
      var s = spec[i];
      var part = { s: s, cart: new C.Cartesian3(), quat: partQuat(C, enu, hr, s.tilt ? s.tilt[0] : 0, s.tilt ? s.tilt[1] : 0) };
      var opts = {
        position: new C.CallbackProperty(cartOf(part), false),
        orientation: part.quat
      };
      if (s.k === 'cyl') {
        opts.cylinder = {
          length: s.len, topRadius: s.r, bottomRadius: s.r, slices: 10,
          material: C.Color.fromCssColorString(s.c)
        };
      } else if (s.k === 'ell') {
        opts.ellipsoid = {
          radii: new C.Cartesian3(s.d[0], s.d[1], s.d[2]),
          material: C.Color.fromCssColorString(s.c)
        };
      } else {
        opts.box = {
          dimensions: new C.Cartesian3(s.d[0], s.d[1], s.d[2]),
          material: C.Color.fromCssColorString(s.c)
        };
      }
      part.ent = viewer.entities.add(opts);
      u.parts.push(part);
    }
    u.built = true;
  }

  function sync(u) {
    var C = C3();
    if (!C || !u.parts || !u.parts.length) return;
    if (!OFF) OFF = new C.Cartesian3();
    var enu = C.Transforms.eastNorthUpToFixedFrame(C.Cartesian3.fromDegrees(u.lon, u.lat, u.alt));
    var hr = (u.heading || 0) * D2R;
    var ch = Math.cos(hr), sh = Math.sin(hr);
    for (var i = 0; i < u.parts.length; i++) {
      var part = u.parts[i], at = part.s.at;
      OFF.x = at[0] * ch + at[1] * sh;
      OFF.y = -at[0] * sh + at[1] * ch;
      OFF.z = at[2];
      C.Matrix4.multiplyByPoint(enu, OFF, part.cart);
    }
  }

  function place(u, force) {
    var at = dest(route.lat, route.lon, route.brg, u.s);
    var side = dest(at.lat, at.lon, route.brg + Math.PI / 2, u.latOff);
    u.lat = side.lat;
    u.lon = side.lon;
    var tick = performance.now();
    if (!u.gAt || tick - u.gAt > 500) {
      u.gAt = tick;
      u.gAlt = ground(side.lat, side.lon);
    }
    u.alt = u.gAlt || 0;
    u.heading = route.brg * RAD2D;
    u.pos = ecef(side.lat, side.lon, u.alt + (u.kind === 'soldier' ? 0.9 : 1.1));
    u.lla = { lat: side.lat, lon: side.lon, alt: u.alt };
    if (!u.built || force) build(u);
    sync(u);
  }

  function spawn() {
    var p = state.plla;
    if (!p) { flash('NO AIRCRAFT YET'); return false; }
    clear();
    var h = state.heading || 0;
    var ahead = dest(p.lat, p.lon, h * D2R, 4800);
    route = { lat: ahead.lat, lon: ahead.lon, brg: (h + 100) * D2R };
    var i;
    for (i = 0; i < LAYOUT.length; i++) {
      var d = LAYOUT[i];
      var def = TYPES[d.type];
      seq += 1;
      units.push({
        id: 'cv-' + seq, kind: 'vehicle', type: d.type, def: def,
        label: def.label + ' ' + (i + 1),
        s: d.s, latOff: d.lat, speed: SPEED,
        hp: def.hp, maxHp: def.hp, alive: true, mg: !!def.turret,
        mgAt: 0, firingUntil: 0, built: false, parts: []
      });
    }
    for (i = 0; i < SCREEN.length; i++) {
      seq += 1;
      units.push({
        id: 'cv-' + seq, kind: 'soldier', label: 'INSURGENT ' + (i + 1),
        s: SCREEN[i][0], latOff: SCREEN[i][1], speed: SPEED,
        hp: 1, maxHp: 1, alive: true, mg: i % 3 === 0,
        mgAt: 0, firingUntil: 0, built: false, parts: []
      });
    }
    for (i = 0; i < units.length; i++) place(units[i], true);
    flash('CONVOY — ' + LAYOUT.length + ' VEHICLES AHEAD');
    callout('STRIKE: CONVOY OF ' + LAYOUT.length + ' VEHICLES MOVING', 'alert');
    return true;
  }

  function fireMg(u, d) {
    var aim = unit(sub(state.ppos, u.pos));
    var spread = Math.max(0.005, Math.min(0.045, 11 / Math.max(140, d)));
    for (var i = 0; i < 4; i++) {
      var dir = unit(add(aim, {
        x: (Math.random() - 0.5) * spread,
        y: (Math.random() - 0.5) * spread,
        z: (Math.random() - 0.5) * spread
      }));
      var start = add(u.pos, mul(dir, 3));
      state.bullets.push({
        pos: start, vel: mul(dir, 880), life: 3.4,
        lla: toLla(start), plla: toLla(start), owner: 'ground'
      });
    }
    u.firingUntil = performance.now() / 1000 + 0.5;
  }

  function update(dt, now) {
    if (!units.length || !route) return;
    for (var i = 0; i < units.length; i++) {
      var u = units[i];
      if (!u.alive) continue;
      u.s += u.speed * dt;
      place(u, false);
      if (!u.mg || !state.ppos || now < u.mgAt) continue;
      var d = dist(u.pos, state.ppos);
      if (d > CONFIG.mgRange) continue;
      var agl = state.palt - u.alt;
      if (agl > 1700 || agl < 8) continue;
      u.mgAt = now + 0.9 + Math.random() * 0.9;
      fireMg(u, d);
    }
  }

  function damage(u, amount) {
    if (!u || !u.alive) return false;
    u.hp -= amount;
    if (u.hp > 0) {
      flash('HIT — ' + u.label + ' · ' + Math.max(0, u.hp) + '/' + u.maxHp);
      return false;
    }
    destroy(u);
    return true;
  }

  function scorch(u, C) {
    var colour = C.Color.fromCssColorString(CHAR);
    for (var i = 0; i < (u.parts || []).length; i++) {
      var ent = u.parts[i].ent;
      try {
        if (ent.box) ent.box.material = colour;
        else if (ent.cylinder) ent.cylinder.material = colour;
        else if (ent.ellipsoid) ent.ellipsoid.material = colour;
      } catch (e) { /* keep the paint */ }
    }
  }

  function destroy(u) {
    if (!u || !u.alive) return;
    u.alive = false;
    var C = C3();
    if (C) scorch(u, C);
    var at = ecef(u.lat, u.lon, u.alt + 1.2);
    burst(at, u.kind === 'soldier' ? 0.6 : 1.7);
    state.columns.push({ ecef: at, next: 0 });
    if (u.kind !== 'soldier') callout('CONVOY: VEHICLE DESTROYED', 'friendly');
    if (env.onKill) env.onKill(u);
  }

  function impactAt(pos, amount) {
    var best = null, bestD = Infinity;
    for (var i = 0; i < units.length; i++) {
      var u = units[i];
      if (!u.alive) continue;
      var d = dist(u.pos, pos);
      var r = u.kind === 'soldier' ? 10 : 21;
      if (d < r && d < bestD) { bestD = d; best = u; }
    }
    if (!best) return null;
    damage(best, amount || 2);
    return best;
  }

  function counts() {
    var alive = 0, vehicles = 0, destroyed = 0, wrecked = 0;
    for (var i = 0; i < units.length; i++) {
      var u = units[i];
      if (u.kind === 'vehicle') {
        vehicles += 1;
        if (!u.alive) wrecked += 1;
      }
      if (u.alive) alive += 1;
      else destroyed += 1;
    }
    return { total: units.length, vehicles: vehicles, alive: alive, destroyed: destroyed, wrecked: wrecked };
  }

  function targets() {
    var out = [];
    var p = state.ppos;
    if (!p) return out;
    for (var i = 0; i < units.length; i++) {
      var u = units[i];
      if (!u.alive) continue;
      out.push({
        kind: u.kind === 'soldier' ? 'GND' : 'GND', label: u.label,
        lat: u.lat, lon: u.lon, alt: u.alt, ref: u,
        d: dist(u.pos, p), alive: true, ground: true
      });
    }
    return out;
  }

  function nearest() {
    var list = targets(), best = null, bestD = Infinity;
    for (var i = 0; i < list.length; i++) {
      if (list[i].d < bestD) { bestD = list[i].d; best = list[i]; }
    }
    return best;
  }

  function draw(ctx, proj) {
    if (!units.length || !proj) return;
    var p = state.ppos;
    var near = null, nearD = Infinity;
    var t = performance.now() / 1000;
    for (var i = 0; i < units.length; i++) {
      var u = units[i];
      if (!u.alive) continue;
      var c = proj.project(u.lat, u.lon, u.alt + 1.4);
      if (!c) continue;
      var d = p ? dist(u.pos, p) : 0;
      if (d < nearD) { nearD = d; near = u; }
      var firing = t < u.firingUntil;
      if (u.kind === 'soldier') {
        ctx.fillStyle = firing ? '#ffb347' : 'rgba(224,178,74,0.78)';
        ctx.beginPath();
        ctx.arc(c.x, c.y, 2.3, 0, Math.PI * 2);
        ctx.fill();
        continue;
      }
      ctx.strokeStyle = firing ? '#ff6a3d' : 'rgba(224,178,74,0.85)';
      ctx.lineWidth = 1.3;
      ctx.strokeRect(c.x - 4, c.y - 4, 8, 8);
      ctx.beginPath();
      ctx.moveTo(c.x - 7, c.y);
      ctx.lineTo(c.x - 4, c.y);
      ctx.moveTo(c.x + 4, c.y);
      ctx.lineTo(c.x + 7, c.y);
      ctx.stroke();
    }
    if (near && nearD < 22000) {
      var nc = proj.project(near.lat, near.lon, near.alt + 6);
      if (nc) {
        ctx.font = '10px ui-monospace, monospace';
        ctx.textAlign = 'center';
        var txt = near.label + ' · ' + (nearD / 1000).toFixed(1) + ' KM';
        var tw = ctx.measureText(txt).width;
        ctx.fillStyle = 'rgba(10,13,17,0.82)';
        ctx.fillRect(nc.x - tw / 2 - 4, nc.y + 8, tw + 8, 14);
        ctx.fillStyle = '#e6c063';
        ctx.fillText(txt, nc.x, nc.y + 18);
        ctx.textAlign = 'left';
      }
    }
  }

  function reset() {
    clear();
  }

  return {
    spawn: spawn, update: update, draw: draw, reset: reset, clear: clear,
    counts: counts, targets: targets, nearest: nearest, impactAt: impactAt,
    damage: damage, units: function () { return units; }
  };
}
  var CONVOY = installConvoy({
    state: state, config: CONFIG, ecef: ecef, toLla: toLla,
    add: add, sub: sub, mul: mul, unit: unit, dist: dist,
    burst: burst, smoke: addSmoke, flash: flash, callout: callout,
    ground: function (lat, lon) { return AIR.ground(lat, lon); },
    viewer: getViewer,
    onKill: function (u) { if (MFD && MFD.impact) MFD.impact(u.pos, u.label); }
  });

  function installHudOverlay(env) {
  var state = env.state, add = env.add, mul = env.mul, dist = env.dist;
  var aimDir = env.aimDir, toLla = env.toLla;
  var GREEN = '126,255,170';

  function boresight(proj, meters) {
    if (!proj || !state.ppos) return null;
    var lla = toLla(add(state.ppos, mul(aimDir(state.pvel), meters)));
    return proj.project(lla.lat, lla.lon, lla.alt);
  }

  function cross(ctx, x, y, r, colour) {
    ctx.strokeStyle = colour;
    ctx.beginPath();
    ctx.moveTo(x - r, y);
    ctx.lineTo(x - r * 0.42, y);
    ctx.moveTo(x + r * 0.42, y);
    ctx.lineTo(x + r, y);
    ctx.moveTo(x, y - r);
    ctx.lineTo(x, y - r * 0.42);
    ctx.moveTo(x, y + r * 0.42);
    ctx.lineTo(x, y + r);
    ctx.stroke();
  }

  function banditInRange() {
    if (!state.ppos) return false;
    for (var i = 0; i < state.bandits.length; i++) {
      var b = state.bandits[i];
      if (b.alive && dist(b.pos, state.ppos) < CONFIG.mgRange) return true;
    }
    return false;
  }

  function seeker(ctx, w, h) {
    var locked = env.locked();
    var c = null, t = state.aim9Target;
    if (t && t.alive && state.projector) c = state.projector.project(t.lla.lat, t.lla.lon, t.lla.alt);
    if (!c) c = boresight(state.projector, 1500) || { x: w / 2, y: h * 0.46 };
    var r = locked ? 27 : 21;
    var colour = locked ? 'rgba(160,255,200,0.95)' : 'rgba(' + GREEN + ',0.5)';
    ctx.strokeStyle = colour;
    ctx.lineWidth = 1.3;
    if (!locked) ctx.setLineDash([5, 6]);
    ctx.beginPath();
    ctx.arc(c.x, c.y, r, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
    cross(ctx, c.x, c.y, r + 7, colour);
    ctx.fillStyle = colour;
    ctx.beginPath();
    ctx.arc(c.x, c.y, 1.4, 0, Math.PI * 2);
    ctx.fill();
    ctx.font = '10px ui-monospace, monospace';
    ctx.fillText(locked ? 'AIM-9 LOCK' : 'AIM-9 SEARCH', c.x + r + 9, c.y + 3);
  }

  function draw(ctx, w, h, now) {
    if (state.paused || !state.ppos) return;
    /* the recorder is playing: gunsights and threat calls belong to the live fight */
    if (REPLAY.active()) return;
    if (state.gunHeld || banditInRange()) state.funnelUntil = now + 0.7;
    var alpha = Math.max(0, Math.min(1, ((state.funnelUntil || 0) - now) / 0.6));
    if (alpha > 0.02) GUNSIGHT.draw(ctx, alpha, w, h);
    if (state.weapon === 'AIM9') seeker(ctx, w, h);

    /* a heater in the air heading your way is worth shouting about */
    var inbound = null;
    for (var i = 0; i < state.aim9.length; i++) {
      var m = state.aim9[i];
      if (m.owner !== 'bandit' || m.decoy) continue;
      var r = dist(m.pos, state.ppos);
      if (r < 6500) { inbound = r; break; }
    }
    if (inbound !== null && Math.sin(now * 9) > -0.25) {
      ctx.fillStyle = 'rgba(255,132,96,0.95)';
      ctx.font = 'bold 13px ui-monospace, monospace';
      ctx.fillText('MISSILE ' + (inbound / 1000).toFixed(1) + ' KM — Q FLARES', w / 2 - 112, h * 0.74);
    }
  }

  return { draw: draw };
}
  var HUD = installHudOverlay({
    state: state, add: add, mul: mul, aimDir: aimDir, toLla: toLla, dist: dist,
    locked: function () { return aim9Locked(); }
  });

  function playerHit() {
    if (state.down) return;
    state.kills += 1;
    state.down = true;
    state.downAt = state.simTime;
    state.hitUntil = 0;
    state.playerHp = 0;
    addShake(16, 2.4);
    SFX.explosion(0.85);
    flash('AIRCRAFT DESTROYED — RESET TO FLY AGAIN');
    callout('MAYDAY — AIRFRAME LOST', 'alert');
  }

  /* GeoFS puts the airframe back in the air on its own. When the player is
     flying again the mod comes back with it, so flares, lock and weapons all
     work without a manual reset. */
  function recoverAirframe() {
    if (!state.down) return;
    state.down = false;
    state.downAt = 0;
    state.hitUntil = 0;
    state.playerHp = CONFIG.playerHp;
    flash('AIRFRAME RECOVERED — SYSTEMS LIVE');
  }

  function hitPlayer(critical, dmg) {
    if (state.down) return;
    if (critical) { playerHit(); return; }
    state.playerHp -= (dmg == null ? 1 : dmg);
    if (state.playerHp <= 0) { playerHit(); return; }
    addShake(3.5, 0.5);
    SFX.explosion(0.22);
    flash('HIT — AIRFRAME ' + Math.max(0, state.playerHp).toFixed(1) + '/' + CONFIG.playerHp);
  }

  function mgHit() {
    if (state.down) return;
    state.playerHp -= 0.2;
    if (state.playerHp <= 0) { playerHit(); return; }
    addShake(0.9, 0.2);
    if (state.simTime > (state.mgFlashAt || 0)) {
      state.mgFlashAt = state.simTime + 1.6;
      flash('HIT — MACHINE GUN · ' + Math.max(0, state.playerHp).toFixed(1) + '/' + CONFIG.playerHp);
    }
  }

  /* --------------------- multifunction display --------------------- */

  function installMfd(env) {
  var state = env.state, CONFIG = env.config;
  var add = env.add, mul = env.mul, dist = env.dist, toLla = env.toLla;
  var flash = env.flash, sound = env.sound, ground = env.ground, aimDir = env.aimDir;
  var D2R = Math.PI / 180, RAD2D = 180 / Math.PI;
  var S = 232;

  var M = {
    ready: false, cv: null, ctx: null, dpr: 1, mode: 'RDR', zoom: 1,
    pod: null, podUntil: 0, locked: false, auto: false, deadAt: 0,
    flashUntil: 0, impactAt: 0, pos: null,
    list: [], sweep: 0, at: 0
  };

  function txt(ctx, s, x, y, size, colour, align) {
    ctx.font = '500 ' + (size || 9) + 'px ui-monospace, monospace';
    ctx.fillStyle = colour || 'rgba(226,238,246,0.9)';
    ctx.textAlign = align || 'left';
    ctx.fillText(s, x, y);
    ctx.textAlign = 'left';
  }

  function paintMode() {
    var box = document.getElementById('sam-mfd');
    if (box) {
      var btns = box.querySelectorAll('button');
      for (var i = 0; i < btns.length; i++) {
        var k = btns[i].getAttribute('data-k');
        var on = (k === 'rdr' && M.mode === 'RDR') || (k === 'tgp' && M.mode === 'TGP') ||
          (k === 'lock' && M.locked) || (k === 'zoom' && M.zoom > 1);
        btns[i].className = on ? 'on' : '';
      }
    }
    var l = document.getElementById('sam-mfd-l');
    var r = document.getElementById('sam-mfd-r');
    if (l) l.textContent = 'MFD-1 · ' + M.mode;
    if (r) r.textContent = M.pod ? (M.locked ? 'LOCK · ' + M.pod.label.slice(0, 12) : 'AUTO') : 'STBY';
  }

  var POS_KEY = 'sam-mfd-pos';

  function clampPos(x, y, w, h) {
    var maxX = Math.max(0, window.innerWidth - w);
    var maxY = Math.max(0, window.innerHeight - h);
    return { x: Math.min(Math.max(0, x), maxX), y: Math.min(Math.max(0, y), maxY) };
  }

  function moveTo(x, y) {
    var box = document.getElementById('sam-mfd');
    if (!box) return;
    var p = clampPos(x, y, box.offsetWidth, box.offsetHeight);
    box.style.left = p.x + 'px';
    box.style.top = p.y + 'px';
    box.style.bottom = 'auto';
    M.pos = p;
  }

  function loadPos() {
    var box = document.getElementById('sam-mfd');
    if (!box) return;
    var stored = null;
    try { stored = JSON.parse(localStorage.getItem(POS_KEY) || 'null'); } catch (e) { stored = null; }
    if (stored && isFinite(stored.x) && isFinite(stored.y)) {
      moveTo(stored.x, stored.y);
      return;
    }
    moveTo(14, window.innerHeight - box.offsetHeight - 14);
  }

  function savePos() {
    if (!M.pos) return;
    try { localStorage.setItem(POS_KEY, JSON.stringify(M.pos)); } catch (e) { /* storage blocked */ }
  }

  function wireDrag(box) {
    var drag = null;
    box.addEventListener('pointerdown', function (e) {
      if (e.button !== 0 || (e.target.closest && e.target.closest('button'))) return;
      drag = { x: e.clientX - box.offsetLeft, y: e.clientY - box.offsetTop };
      box.classList.add('dragging');
      if (box.setPointerCapture) box.setPointerCapture(e.pointerId);
      e.preventDefault();
    });
    box.addEventListener('pointermove', function (e) {
      if (!drag) return;
      moveTo(e.clientX - drag.x, e.clientY - drag.y);
    });
    box.addEventListener('pointerup', function (e) {
      if (!drag) return;
      drag = null;
      box.classList.remove('dragging');
      try { if (box.releasePointerCapture) box.releasePointerCapture(e.pointerId); } catch (err) { /* already released */ }
      savePos();
    });
    window.addEventListener('resize', function () {
      if (M.pos) moveTo(M.pos.x, M.pos.y);
    });
  }

  function build() {
    if (M.ready || !document.body) return;
    var box = document.getElementById('sam-mfd');
    if (!box) {
      box = document.createElement('div');
      box.id = 'sam-mfd';
      box.innerHTML = '<div class="mfd-row">' +
        '<div class="mfd-col">' +
        '<button data-k="rdr" title="Radar">RDR</button>' +
        '<button data-k="tgp" title="Targeting pod">TGP</button>' +
        '<button data-k="lock" title="Lock nearest target (S)">LOCK</button>' +
        '<button data-k="next" title="Next target (D)">NEXT</button>' +
        '<button data-k="wpn" title="Cycle weapon">WPN</button>' +
        '</div>' +
        '<canvas id="sam-mfd-cv"></canvas>' +
        '<div class="mfd-col">' +
        '<button data-k="mode" title="Toggle mode">MODE</button>' +
        '<button data-k="aa" title="Air to air">A/A</button>' +
        '<button data-k="ag" title="Air to ground">A/G</button>' +
        '<button data-k="zoom" title="Zoom in and out">ZOOM</button>' +
        '<button data-k="dclt" title="Drop track">DCLT</button>' +
        '</div>' +
        '</div>' +
        '<div class="mfd-foot"><span id="sam-mfd-l">MFD-1</span><span id="sam-mfd-r">STBY</span></div>';
      document.body.appendChild(box);
    }
    M.cv = document.getElementById('sam-mfd-cv');
    if (!M.cv) return;
    M.dpr = Math.min(2, window.devicePixelRatio || 1);
    M.cv.width = Math.round(S * M.dpr);
    M.cv.height = Math.round(S * M.dpr);
    M.cv.style.width = S + 'px';
    M.cv.style.height = S + 'px';
    M.ctx = M.cv.getContext('2d');
    var btns = box.querySelectorAll('button');
    for (var i = 0; i < btns.length; i++) {
      btns[i].addEventListener('click', function () {
        var s = sound();
        if (s && s.unlock) s.unlock();
        press(this.getAttribute('data-k'));
      });
    }
    M.ready = !!M.ctx;
    loadPos();
    wireDrag(box);
    paintMode();
  }

  function targets() {
    var out = [];
    var p = state.ppos;
    if (!p) return out;
    var i;
    var cv = env.convoy();
    if (cv) {
      var list = cv.targets();
      for (i = 0; i < list.length; i++) out.push(list[i]);
    }
    for (i = 0; i < state.bandits.length; i++) {
      var b = state.bandits[i];
      if (!b.alive) continue;
      out.push({ kind: 'AIR', label: b.label, lat: b.lla.lat, lon: b.lla.lon, alt: b.lla.alt, ref: b, d: dist(b.pos, p), alive: true });
    }
    out.sort(function (a, b) { return a.d - b.d; });
    return out;
  }

  function setPod(t, locked) {
    if (!t) return;
    M.pod = t;
    M.locked = !!locked;
    M.auto = !locked;
    M.deadAt = 0;
    M.mode = 'TGP';
    M.podUntil = state.simTime + 90;
    paintMode();
  }

  function lockNearest() {
    var list = M.list.length ? M.list : targets();
    if (!list.length) { flash('NO TARGETS'); return; }
    setPod(list[0], true);
    flash('TGP — ' + list[0].label + ' LOCKED');
  }

  function nextTarget() {
    var list = M.list.length ? M.list : targets();
    if (!list.length) { flash('NO TARGETS'); return; }
    var idx = -1;
    for (var i = 0; i < list.length; i++) if (M.pod && list[i].ref && list[i].ref === M.pod.ref) { idx = i; break; }
    var next = list[(idx + 1) % list.length];
    setPod(next, true);
    flash('TGP — ' + next.label);
  }

  function predictImpact() {
    var p = state.ppos;
    if (!p) return null;
    var dir = aimDir(state.pvel);
    var pos = p;
    for (var i = 0; i < 900; i++) {
      pos = add(pos, mul(dir, 25));
      var lla = toLla(pos);
      if (lla.alt <= ground(lla.lat, lla.lon)) return lla;
    }
    return toLla(pos);
  }

  function onLaunch(kind) {
    if (!M.ready) build();
    if (kind === 'AIM9') {
      var t = state.aim9Target;
      if (t && t.alive) {
        setPod({ kind: 'AIR', label: t.label, lat: t.lla.lat, lon: t.lla.lon, alt: t.lla.alt, ref: t, d: 0, alive: true }, false);
        return;
      }
    }
    var hit = predictImpact();
    if (hit) setPod({ kind: 'GND', label: 'IMPACT POINT', lat: hit.lat, lon: hit.lon, alt: hit.alt, ref: null, d: 0, alive: true }, false);
  }

  function impact(pos, label) {
    M.flashUntil = state.simTime + 0.5;
    M.impactAt = state.simTime;
    if (M.pod && M.auto) M.podUntil = Math.min(M.podUntil, state.simTime + (CONFIG.podHold || 5));
  }

  function press(k) {
    if (k === 'rdr') { M.mode = 'RDR'; M.pod = null; M.auto = false; M.locked = false; }
    else if (k === 'tgp') { if (!M.pod) lockNearest(); else M.mode = 'TGP'; }
    else if (k === 'lock') lockNearest();
    else if (k === 'next') nextTarget();
    else if (k === 'wpn') env.cycleWeapon();
    else if (k === 'mode') { M.mode = M.mode === 'TGP' ? 'RDR' : 'TGP'; if (M.mode === 'TGP' && !M.pod) lockNearest(); }
    else if (k === 'aa') M.mode = 'RDR';
    else if (k === 'ag') { if (!M.pod) lockNearest(); M.mode = 'TGP'; }
    else if (k === 'zoom') M.zoom = M.zoom > 1 ? 1 : 1.8;
    else if (k === 'dclt') { M.pod = null; M.locked = false; M.auto = false; M.mode = 'RDR'; }
    paintMode();
  }

  /* ------------------------------ radar ---------------------------- */

  function drawRadar(ctx) {
    ctx.fillStyle = '#03060a';
    ctx.fillRect(0, 0, S, S);
    var cx = S / 2, cy = S / 2, rad = S / 2 - 17;
    var span = (CONFIG.scopeSpan || 70000) / M.zoom;
    var head = (state.heading || 0) * D2R;
    var p = state.plla;
    var i;

    ctx.strokeStyle = 'rgba(222,236,246,0.16)';
    ctx.lineWidth = 1;
    for (i = 1; i <= 4; i++) {
      ctx.beginPath();
      ctx.arc(cx, cy, (rad * i) / 4, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.moveTo(cx, cy - rad);
    ctx.lineTo(cx, cy + rad);
    ctx.moveTo(cx - rad, cy);
    ctx.lineTo(cx + rad, cy);
    ctx.stroke();

    var ang = M.sweep % (Math.PI * 2);
    for (var t = 0; t < 26; t++) {
      var a0 = ang - t * 0.05;
      ctx.strokeStyle = 'rgba(206,240,222,' + (0.2 * (1 - t / 26)).toFixed(3) + ')';
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx + Math.cos(a0) * rad, cy + Math.sin(a0) * rad);
      ctx.stroke();
    }

    function plot(lat, lon, symbol, dim) {
      if (!p) return null;
      var br = bearingRange(p.lat, p.lon, lat, lon);
      var rr = Math.min(rad, (br.d / span) * rad);
      var a = br.brg - head;
      var x = cx + Math.sin(a) * rr;
      var y = cy - Math.cos(a) * rr;
      var col = dim ? 'rgba(200,212,220,0.4)' : 'rgba(240,248,252,0.95)';
      ctx.strokeStyle = col;
      ctx.fillStyle = col;
      ctx.lineWidth = 1.2;
      if (symbol === 'square') {
        ctx.strokeRect(x - 3, y - 3, 6, 6);
      } else if (symbol === 'dot') {
        ctx.beginPath();
        ctx.arc(x, y, 2, 0, Math.PI * 2);
        ctx.fill();
      } else if (symbol === 'circle') {
        ctx.beginPath();
        ctx.arc(x, y, 3.2, 0, Math.PI * 2);
        ctx.stroke();
      } else if (symbol === 'diamond') {
        ctx.beginPath();
        ctx.moveTo(x, y - 4);
        ctx.lineTo(x + 4, y);
        ctx.lineTo(x, y + 4);
        ctx.lineTo(x - 4, y);
        ctx.closePath();
        ctx.stroke();
      } else if (symbol === 'bandit') {
        /* a hostile reads as a hot red dot, the way a threat does on a real scope */
        ctx.fillStyle = dim ? 'rgba(255,68,51,0.5)' : '#ff4433';
        ctx.beginPath();
        ctx.arc(x, y, 2.7, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = 'rgba(255,68,51,0.38)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(x, y, 5.2, 0, Math.PI * 2);
        ctx.stroke();
      }
      return { x: x, y: y };
    }

    var cv = env.convoy();
    if (cv) {
      var ul = cv.units();
      for (i = 0; i < ul.length; i++) {
        if (!ul[i].alive) continue;
        plot(ul[i].lat, ul[i].lon, ul[i].kind === 'soldier' ? 'dot' : 'square', false);
      }
    }
    for (i = 0; i < state.bandits.length; i++) {
      if (!state.bandits[i].alive) continue;
      plot(state.bandits[i].lla.lat, state.bandits[i].lla.lon, 'bandit', false);
    }
    var wing = env.air().wingmen();
    for (i = 0; i < wing.length; i++) {
      if (!wing[i].alive) continue;
      plot(wing[i].lla.lat, wing[i].lla.lon, 'circle', false);
    }
    if (M.pod) {
      var pc = plot(M.pod.lat, M.pod.lon, 'circle', false);
      if (pc) {
        ctx.strokeStyle = 'rgba(255,255,255,0.9)';
        ctx.strokeRect(pc.x - 7, pc.y - 7, 14, 14);
      }
    }

    ctx.fillStyle = '#f2f8fc';
    ctx.beginPath();
    ctx.moveTo(cx, cy - 6);
    ctx.lineTo(cx + 5, cy + 5);
    ctx.lineTo(cx, cy + 2.5);
    ctx.lineTo(cx - 5, cy + 5);
    ctx.closePath();
    ctx.fill();

    txt(ctx, String(Math.round((CONFIG.scopeSpan || 70000) / 1000 / M.zoom)) + ' KM', cx + 4, cy - rad + 11, 8, 'rgba(214,228,236,0.6)');
    txt(ctx, 'HDG ' + String(Math.round(((state.heading || 0) + 360) % 360)).padStart(3, '0'), 6, 12, 9);
    txt(ctx, 'ALT ' + Math.round((state.palt || 0) * 3.281 / 100) * 100, S - 6, 12, 9, 'rgba(226,238,246,0.9)', 'right');
    txt(ctx, 'RDR · ' + (M.zoom > 1 ? 'NARO' : 'WIDE'), 6, S - 6, 8, 'rgba(214,228,236,0.55)');
    var contacts = state.bandits.length ? countAlive(state.bandits) : 0;
    txt(ctx, 'A/A ' + contacts, S - 6, S - 6, 8, 'rgba(214,228,236,0.55)', 'right');
  }

  function countAlive(list) {
    var n = 0;
    for (var i = 0; i < list.length; i++) if (list[i].alive) n += 1;
    return n;
  }

  /* -------------------------- targeting pod ------------------------ */

  function drawPod(ctx) {
    var p = state.ppos;
    var g = ctx.createLinearGradient(0, 0, 0, S);
    g.addColorStop(0, '#0a0d0f');
    g.addColorStop(0.3, '#15191b');
    g.addColorStop(1, '#23282c');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, S, S);

    var drift = (state.simTime * 9) % 70;
    var i;
    for (i = 0; i < 9; i++) {
      var y = 46 + i * 22 + ((drift * (0.4 + i * 0.12)) % 22);
      ctx.fillStyle = 'rgba(196,208,214,' + (0.014 + (i % 3) * 0.01).toFixed(3) + ')';
      ctx.fillRect(0, y, S, 5 + i * 0.8);
    }
    for (i = 0; i < 18; i++) {
      var bx = ((i * 59) % S) - drift * 1.6;
      var by = 62 + ((i * 41) % 140);
      var bw = 5 + ((i * 7) % 13);
      ctx.fillStyle = 'rgba(214,224,230,' + (0.04 + ((i * 11) % 5) / 70).toFixed(3) + ')';
      ctx.fillRect(bx < 0 ? bx + S : bx, by, bw, 3 + ((i * 3) % 6));
    }

    var tgt = M.pod;
    var cx = S / 2, cy = S / 2 + 6;
    if (tgt) {
      var heat = ctx.createRadialGradient(cx, cy, 0, cx, cy, 26);
      heat.addColorStop(0, 'rgba(255,255,255,0.5)');
      heat.addColorStop(0.5, 'rgba(228,236,240,0.16)');
      heat.addColorStop(1, 'rgba(228,236,240,0)');
      ctx.fillStyle = heat;
      ctx.fillRect(cx - 26, cy - 26, 52, 52);
    }

    ctx.strokeStyle = 'rgba(240,248,252,0.92)';
    ctx.lineWidth = 1.3;
    var w = 34, h = 24, arm = 9;
    var corners = [[-1, -1], [1, -1], [-1, 1], [1, 1]];
    for (i = 0; i < 4; i++) {
      var sx = corners[i][0], sy = corners[i][1];
      ctx.beginPath();
      ctx.moveTo(cx + sx * w, cy + sy * (h - arm));
      ctx.lineTo(cx + sx * w, cy + sy * h);
      ctx.lineTo(cx + sx * (w - arm), cy + sy * h);
      ctx.stroke();
    }
    ctx.strokeStyle = 'rgba(240,248,252,0.45)';
    ctx.beginPath();
    ctx.moveTo(cx - 9, cy);
    ctx.lineTo(cx - 3, cy);
    ctx.moveTo(cx + 3, cy);
    ctx.lineTo(cx + 9, cy);
    ctx.moveTo(cx, cy - 9);
    ctx.lineTo(cx, cy - 3);
    ctx.moveTo(cx, cy + 3);
    ctx.lineTo(cx, cy + 9);
    ctx.stroke();

    if (tgt && M.locked) {
      ctx.strokeStyle = 'rgba(255,255,255,0.5)';
      ctx.setLineDash([3, 4]);
      ctx.beginPath();
      ctx.arc(cx, cy, 30, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    var rng = 0, clos = 0;
    if (tgt && p) {
      rng = dist(p, ecefPoint(tgt.lat, tgt.lon, tgt.alt || 0));
      clos = Math.max(0, Math.round(len(state.pvel) * 1.944));
    }
    txt(ctx, 'TGP · WHOT', 6, 12, 9);
    txt(ctx, M.locked ? 'TRK' : 'AUTO', S - 6, 12, 9, 'rgba(226,238,246,0.9)', 'right');
    txt(ctx, (tgt ? tgt.label : 'NO TRACK').slice(0, 22), 6, S - 20, 8, 'rgba(226,238,246,0.85)');
    txt(ctx, 'RNG ' + (rng / 1000).toFixed(1) + ' KM', 6, S - 8, 8, 'rgba(214,228,236,0.6)');
    txt(ctx, 'CLOS ' + clos + ' KT', S - 6, S - 8, 8, 'rgba(214,228,236,0.6)', 'right');

    if (state.simTime < M.flashUntil) {
      var f = (M.flashUntil - state.simTime) / 0.5;
      ctx.fillStyle = 'rgba(255,255,255,' + (0.75 * f).toFixed(3) + ')';
      ctx.fillRect(0, 0, S, S);
      txt(ctx, 'IMPACT', S / 2, S / 2 - 4, 13, 'rgba(6,9,11,0.9)', 'center');
    }
  }

  function ecefPoint(lat, lon, alt) {
    return ecef(lat, lon, alt);
  }

  function frame(ctx) {
    ctx.fillStyle = 'rgba(0,0,0,0.15)';
    for (var y = 0; y < S; y += 3) ctx.fillRect(0, y, S, 1);
    var vg = ctx.createRadialGradient(S / 2, S / 2, S * 0.2, S / 2, S / 2, S * 0.74);
    vg.addColorStop(0, 'rgba(0,0,0,0)');
    vg.addColorStop(1, 'rgba(0,0,0,0.5)');
    ctx.fillStyle = vg;
    ctx.fillRect(0, 0, S, S);
    ctx.strokeStyle = 'rgba(232,240,246,0.28)';
    ctx.lineWidth = 1;
    ctx.strokeRect(0.5, 0.5, S - 1, S - 1);
  }

  function update(now) {
    if (!M.ready) {
      build();
      if (!M.ready) return;
    }
    M.list = targets();
    M.sweep += 0.55;
    if (M.pod) {
      var ref = M.pod.ref;
      if (ref) {
        if (ref.alive === false) {
          if (!M.deadAt) { M.deadAt = state.simTime; M.podUntil = Math.min(M.podUntil, state.simTime + 5); }
        } else if (ref.lla) {
          M.pod.lat = ref.lla.lat;
          M.pod.lon = ref.lla.lon;
          M.pod.alt = ref.lla.alt;
          M.deadAt = 0;
        }
      }
      if (M.deadAt && state.simTime - M.deadAt > 5) {
        M.deadAt = 0;
        M.pod = null;
        M.locked = false;
        M.mode = 'RDR';
        paintMode();
      } else if (M.auto && state.simTime > M.podUntil) {
        M.auto = false;
        M.pod = null;
        M.mode = 'RDR';
        paintMode();
      }
    }

    if (now - M.at < 0.05) return;
    M.at = now;
    M.ctx.setTransform(M.dpr, 0, 0, M.dpr, 0, 0);
    if (M.mode === 'TGP') drawPod(M.ctx); else drawRadar(M.ctx);
    frame(M.ctx);
  }

  function reset() {
    M.pod = null;
    M.locked = false;
    M.auto = false;
    M.deadAt = 0;
    M.impactAt = 0;
    M.mode = 'RDR';
    paintMode();
  }

  return {
    build: build, update: update, reset: reset, press: press,
    onLaunch: onLaunch, impact: impact, lockNearest: lockNearest,
    state: function () { return M; },
    get ready() { return M.ready; }
  };
}
  var MFD = installMfd({
    state: state, config: CONFIG, add: add, sub: sub, mul: mul, unit: unit,
    dist: dist, toLla: toLla, flash: flash, sound: function () { return SFX; },
    aimDir: aimDir,
    ground: function (lat, lon) { return AIR.ground(lat, lon); },
    convoy: function () { return CONVOY; },
    air: function () { return AIR; },
    cycleWeapon: function () { selectWeapon(state.weapon === 'AIM9' ? 'ROCKETS' : 'AIM9'); }
  });

  /* ---------------------- radar warning receiver ------------------ */

  /* AN/ALR-67 as a picture: every emitter that can see you sits on the bearing
     it is coming from, relative to your nose. A square is a search radar, a
     ringed dot is a radar that has you locked, and a pulsing diamond is a
     missile already in the air. The tones are AURAL; this is their display. */
  var RWR = (function () {
    var SIZE = 170;
    var SPAN = 60000;
    var GREEN = '126,255,170';
    var AMBER = '255,190,80';
    var RED = '255,84,64';

    function contacts() {
      var out = [];
      if (!state.ppos) return out;
      var i;
      for (i = 0; i < state.bandits.length; i++) {
        var b = state.bandits[i];
        if (!b.alive || !b.lla) continue;
        var to = sub(state.ppos, b.pos);
        var d = len(to);
        if (d > SPAN * 1.5) continue;
        var los = mul(to, 1 / Math.max(1, d));
        var nose = unit(b.vel);
        out.push({
          lla: b.lla, range: d, kind: 'radar',
          lock: d < 6500 && (nose.x * los.x + nose.y * los.y + nose.z * los.z) > 0.94
        });
      }
      var list = state.aim9 || [];
      for (i = 0; i < list.length; i++) {
        var m = list[i];
        if (m.owner !== 'bandit' || m.decoy || !m.lla) continue;
        out.push({ lla: m.lla, range: dist(m.pos, state.ppos), kind: 'missile', lock: true });
      }
      return out;
    }

    function ring(ctx, cx, cy, r, colour, width) {
      ctx.strokeStyle = colour;
      ctx.lineWidth = width || 1;
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.stroke();
    }

    function draw(ctx, w, h, now) {
      if (!state.ppos || state.paused || REPLAY.active()) return;
      var list = contacts();
      var i;
      var launch = false, lock = false;
      for (i = 0; i < list.length; i++) {
        if (list[i].kind === 'missile') launch = true;
        else if (list[i].lock) lock = true;
      }
      var colour = launch ? RED : (lock ? AMBER : GREEN);
      var size = SIZE;
      var x0 = w - size - 16;
      var y0 = h - size - 16;
      var cx = x0 + size / 2;
      var cy = y0 + size / 2;
      var rad = size / 2 - 11;
      var head = (state.heading || 0) * D2R;

      ctx.save();

      ctx.fillStyle = 'rgba(4,7,10,0.9)';
      ctx.beginPath();
      ctx.arc(cx, cy, rad + 10, 0, Math.PI * 2);
      ctx.fill();
      ring(ctx, cx, cy, rad + 10, 'rgba(' + colour + ',' + (launch ? 0.85 : 0.5) + ')', 1.2);
      ring(ctx, cx, cy, rad, 'rgba(' + colour + ',0.16)', 1);
      ring(ctx, cx, cy, rad * 0.55, 'rgba(' + colour + ',0.12)', 1);

      ctx.strokeStyle = 'rgba(' + colour + ',0.12)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(cx, cy - rad); ctx.lineTo(cx, cy + rad);
      ctx.moveTo(cx - rad, cy); ctx.lineTo(cx + rad, cy);
      ctx.stroke();

      /* your nose, always up */
      ctx.fillStyle = 'rgba(' + colour + ',0.9)';
      ctx.beginPath();
      ctx.moveTo(cx, cy - 5);
      ctx.lineTo(cx + 4, cy + 4);
      ctx.lineTo(cx, cy + 2);
      ctx.lineTo(cx - 4, cy + 4);
      ctx.closePath();
      ctx.fill();

      var p = state.plla;
      for (i = 0; i < list.length; i++) {
        var c = list[i];
        var br = bearingRange(p.lat, p.lon, c.lla.lat, c.lla.lon);
        var ang = br.brg - head;
        var rr = Math.max(rad * 0.24, Math.min(rad, rad * c.range / SPAN));
        var px = cx + Math.sin(ang) * rr;
        var py = cy - Math.cos(ang) * rr;
        var cCol = c.kind === 'missile' ? RED : (c.lock ? AMBER : GREEN);

        /* the spike: the line from your aircraft out to the emitter */
        ctx.strokeStyle = 'rgba(' + cCol + ',' + (c.lock ? 0.75 : 0.4) + ')';
        ctx.lineWidth = c.lock ? 1.4 : 1;
        ctx.beginPath();
        ctx.moveTo(cx + Math.sin(ang) * rad * 0.1, cy - Math.cos(ang) * rad * 0.1);
        ctx.lineTo(px, py);
        ctx.stroke();

        ctx.fillStyle = 'rgba(' + cCol + ',0.95)';
        if (c.kind === 'missile') {
          var k = Math.sin(now * 10) > 0 ? 6.4 : 4.6;
          ctx.beginPath();
          ctx.moveTo(px, py - k);
          ctx.lineTo(px + k, py);
          ctx.lineTo(px, py + k);
          ctx.lineTo(px - k, py);
          ctx.closePath();
          ctx.fill();
        } else if (c.lock) {
          ctx.beginPath();
          ctx.arc(px, py, 3.4, 0, Math.PI * 2);
          ctx.fill();
          ring(ctx, px, py, 7.5, 'rgba(' + cCol + ',0.8)', 1.1);
        } else {
          ctx.fillRect(px - 2.2, py - 2.2, 4.4, 4.4);
        }
      }

      ctx.font = '9px ui-monospace, monospace';
      ctx.fillStyle = 'rgba(' + colour + ',0.6)';
      ctx.fillText('RWR · ALR-67', x0 + 2, y0 - 2);
      ctx.textAlign = 'right';
      ctx.fillStyle = 'rgba(' + colour + ',0.95)';
      ctx.fillText(launch ? 'LAUNCH' : (lock ? 'TRACK' : (list.length ? 'SEARCH' : 'STBY')), x0 + size - 2, y0 - 2);
      ctx.restore();
    }

    return { draw: draw };
  })();

  /* --------------------------- canvas drawing --------------------- */

  function drawWorld(ctx) {
    var proj = state.projector;
    if (!proj) return;
    var i;

    var visibleJets = state.bandits.concat(AIR.wingmen());
    for (i = 0; i < visibleJets.length; i++) {
      var bd = visibleJets[i];
      if (!bd.alive) continue;
      var jp = proj.project(bd.lla.lat, bd.lla.lon, bd.lla.alt);
      if (!jp) continue;
      ctx.strokeStyle = bd.friendly ? '#7fe3b0' : '#ff5a3c';
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.moveTo(jp.x, jp.y - 6);
      ctx.lineTo(jp.x + 6, jp.y);
      ctx.lineTo(jp.x, jp.y + 6);
      ctx.lineTo(jp.x - 6, jp.y);
      ctx.closePath();
      ctx.stroke();
      if (state.ppos && dist(bd.pos, state.ppos) < 9000) {
        ctx.font = '10px ui-monospace, monospace';
        var jt = bd.label + (bd.stalled ? ' · STALL' : '');
        var jw = ctx.measureText(jt).width;
        ctx.fillStyle = 'rgba(10,13,17,0.8)';
        ctx.fillRect(jp.x - jw / 2 - 4, jp.y + 9, jw + 8, 14);
        ctx.fillStyle = bd.stalled ? '#ffb347' : bd.friendly ? '#7fe3b0' : '#ff8a72';
        ctx.textAlign = 'center';
        ctx.fillText(jt, jp.x, jp.y + 19);
        ctx.textAlign = 'left';
      }
    }

    if (!WORLD.ready) {
      for (i = 0; i < state.smoke.length; i++) {
        var puf = state.smoke[i];
        var sp2 = proj.project(puf.lla.lat, puf.lla.lon, puf.lla.alt);
        if (!sp2) continue;
        var pk = puf.life / puf.ttl;
        var r = Math.max(1, Math.min(40, puf.size));
        drawPuff(ctx, puf.kind === 'fire' ? fireSprite() : smokeSprite(), sp2.x, sp2.y, r, puf.alpha * Math.min(1, pk / 0.2));
      }
    }

    for (i = 0; i < state.sead.length; i++) {
      var rk = state.sead[i];
      var sp = proj.project(rk.lla.lat, rk.lla.lon, rk.lla.alt);
      if (!sp) continue;
      ctx.fillStyle = rk.owner === 'bandit' ? '#ff8a72' : '#f6f2e6';
      ctx.beginPath();
      ctx.arc(sp.x, sp.y, 2.2, 0, Math.PI * 2);
      ctx.fill();
    }

    for (i = 0; i < state.aim9.length; i++) {
      var mm = state.aim9[i];
      var mp = proj.project(mm.lla.lat, mm.lla.lon, mm.lla.alt);
      if (!mp) continue;
      ctx.fillStyle = mm.owner === 'bandit' ? '#ff3b2f' : '#e8f4ff';
      ctx.beginPath();
      ctx.arc(mp.x, mp.y, 2.6, 0, Math.PI * 2);
      ctx.fill();
    }

    CONVOY.draw(ctx, proj);

    for (i = 0; i < state.bullets.length; i++) {
      var bl = state.bullets[i];
      /* The 2D layer draws over the canopy, so a tracer still leaving the
         muzzle is kept out of the cockpit view instead of through it. */
      if (state.ppos && dist(bl.pos, state.ppos) < 24) continue;
      var b1 = proj.project(bl.plla.lat, bl.plla.lon, bl.plla.alt);
      var b2 = proj.project(bl.lla.lat, bl.lla.lon, bl.lla.alt);
      if (!b1 || !b2) continue;
      ctx.strokeStyle = 'rgba(255,224,130,0.95)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(b1.x, b1.y);
      ctx.lineTo(b2.x, b2.y);
      ctx.stroke();
    }

    for (i = 0; i < state.bursts.length; i++) {
      var b = state.bursts[i];
      var bp = proj.project(b.lla.lat, b.lla.lon, b.lla.alt);
      if (!bp) continue;
      var k = 1 - b.life / b.ttl;
      ctx.beginPath();
      ctx.arc(bp.x, bp.y, 5 + k * 34, 0, Math.PI * 2);
      ctx.strokeStyle = 'rgba(255,178,87,' + Math.max(0, 0.6 - k * 0.8).toFixed(2) + ')';
      ctx.lineWidth = 1.6;
      ctx.stroke();
    }

    drawExplosions(ctx, proj);
  }

  function drawScope(ctx, w, h) {
    var p = state.plla;
    if (!p) return;
    var size = CONFIG.scopeSize;
    var x0 = 14;
    var y0 = h - size - 14;
    var cx = x0 + size / 2;
    var cy = y0 + size / 2;
    var rad = size / 2 - 6;
    var span = CONFIG.scopeSpan;
    var head = (state.heading || 0) * D2R;
    var i;

    ctx.save();
    ctx.beginPath();
    ctx.rect(x0, y0, size, size);
    ctx.clip();

    ctx.fillStyle = 'rgba(6,10,13,0.9)';
    ctx.fillRect(x0, y0, size, size);

    ctx.strokeStyle = 'rgba(224,178,74,0.16)';
    ctx.lineWidth = 1;
    for (i = 1; i <= 3; i++) {
      ctx.beginPath();
      ctx.arc(cx, cy, (rad * i) / 3, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.beginPath();
    ctx.moveTo(cx, cy - rad);
    ctx.lineTo(cx, cy + rad);
    ctx.moveTo(cx - rad, cy);
    ctx.lineTo(cx + rad, cy);
    ctx.stroke();

    function plot(lat, lon, colour, sizePx, cross) {
      var br = bearingRange(p.lat, p.lon, lat, lon);
      var rr = Math.min(rad, (br.d / span) * rad);
      var ang = br.brg - head;
      var px = cx + Math.sin(ang) * rr;
      var py = cy - Math.cos(ang) * rr;
      if (cross) {
        ctx.strokeStyle = colour;
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.moveTo(px - sizePx, py - sizePx);
        ctx.lineTo(px + sizePx, py + sizePx);
        ctx.moveTo(px + sizePx, py - sizePx);
        ctx.lineTo(px - sizePx, py + sizePx);
        ctx.stroke();
        return;
      }
      ctx.fillStyle = colour;
      ctx.beginPath();
      ctx.arc(px, py, sizePx, 0, Math.PI * 2);
      ctx.fill();
    }

    for (i = 0; i < state.bandits.length; i++) {
      if (!state.bandits[i].alive) continue;
      plot(state.bandits[i].lla.lat, state.bandits[i].lla.lon, '#ff4433', 2.7, false);
    }
    var wingList = AIR.wingmen();
    for (i = 0; i < wingList.length; i++) {
      if (wingList[i].alive) plot(wingList[i].lla.lat, wingList[i].lla.lon, '#7fe3b0', 3.5, false);
    }

    ctx.fillStyle = '#7fe3b0';
    ctx.beginPath();
    ctx.moveTo(cx, cy - 5);
    ctx.lineTo(cx + 4, cy + 4);
    ctx.lineTo(cx, cy + 2);
    ctx.lineTo(cx - 4, cy + 4);
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = 'rgba(224,178,74,0.55)';
    ctx.font = '8px ui-monospace, monospace';
    ctx.fillText(Math.round(span / 1000) + ' KM', cx + 3, cy - rad + 9);
    ctx.fillText('HDG ' + String(Math.round((state.heading + 360) % 360)).padStart(3, '0'), x0 + 5, y0 + 11);
    ctx.restore();

    ctx.strokeStyle = 'rgba(224,178,74,0.4)';
    ctx.lineWidth = 1;
    ctx.strokeRect(x0 + 0.5, y0 + 0.5, size - 1, size - 1);
  }

  function drawFlash(ctx, w, h, now) {
    var text = '';
    if (now * 1000 < state.flashUntil) text = state.flashText;
    var danger = false;
    if (state.down && state.simTime - (state.downAt || 0) < 5) {
      text = 'AIRCRAFT LOST — RESET TO FLY AGAIN';
      danger = true;
    } else if (state.simTime * 1000 < state.hitUntil) {
      text = 'AIRCRAFT DESTROYED';
      danger = true;
    }
    if (!text) return;
    ctx.font = '600 13px ui-monospace, monospace';
    var tw = ctx.measureText(text).width;
    var bx = w / 2 - tw / 2 - 14;
    var by = h * 0.16;
    ctx.fillStyle = danger ? 'rgba(40,8,6,0.9)' : 'rgba(8,10,14,0.9)';
    ctx.fillRect(bx, by, tw + 28, 28);
    ctx.strokeStyle = danger ? 'rgba(255,80,60,0.7)' : 'rgba(224,178,74,0.6)';
    ctx.lineWidth = 1;
    ctx.strokeRect(bx + 0.5, by + 0.5, tw + 27, 27);
    ctx.fillStyle = danger ? '#ff8a72' : '#e0b24a';
    ctx.fillText(text, bx + 14, by + 19);
  }

  function render(now) {
    var cv = state.canvas;
    if (!cv) return;
    var dpr = Math.min(2, window.devicePixelRatio || 1);
    var w = window.innerWidth;
    var h = window.innerHeight;
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
      cv.width = Math.round(w * dpr);
      cv.height = Math.round(h * dpr);
    }
    var ctx = cv.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    if (state.projector && !REPLAY.active()) drawWorld(ctx);
    HUD.draw(ctx, w, h, now);
    RWR.draw(ctx, w, h, now);
    if (!MFD || !MFD.ready) drawScope(ctx, w, h);
    drawFlash(ctx, w, h, now);
  }

  /* ------------------------------ shake --------------------------- */

  var SHAKE = { el: null, on: false };

  function addShake(amp, seconds) {
    var now = performance.now() / 1000;
    if (now >= state.shake.until) state.shake.amp = amp;
    else state.shake.amp = Math.max(state.shake.amp, amp);
    state.shake.until = Math.max(state.shake.until, now + seconds);
  }

  function applyShake(now) {
    var viewer = getViewer();
    var el = viewer && viewer.canvas ? viewer.canvas : null;
    if (!el) return;
    if (SHAKE.el && SHAKE.el !== el) {
      SHAKE.el.style.transform = '';
      SHAKE.el = null;
      SHAKE.on = false;
    }
    var left = state.shake.until - now;
    var a = left > 0 ? state.shake.amp * Math.min(1, left / 1.6) : 0;
    if (a <= 0.06) {
      if (SHAKE.on) {
        SHAKE.el.style.transform = '';
        SHAKE.on = false;
      }
      return;
    }
    var x = (Math.sin(now * 61.7) * 0.62 + Math.sin(now * 103.1 + 1.3) * 0.38) * a;
    var y = (Math.sin(now * 71.3 + 0.7) * 0.62 + Math.sin(now * 89.7 + 2.1) * 0.38) * a;
    var r = (Math.sin(now * 43.1 + 0.4) * 0.5 + Math.sin(now * 97.9) * 0.5) * a * 0.1;
    el.style.transform = 'translate3d(' + x.toFixed(2) + 'px,' + y.toFixed(2) + 'px,0) rotate(' +
      r.toFixed(3) + 'deg) scale(1.04)';
    SHAKE.el = el;
    SHAKE.on = true;
  }

  /* ------------------------------ audio --------------------------- */

function makeRotaryAudio(c, destination) {
  var duration = 2, count = Math.floor(c.sampleRate * duration);
  var buffer = c.createBuffer(1, count, c.sampleRate), data = buffer.getChannelData(0);
  var low = 0;
  for (var i = 0; i < count; i++) {
    var t = i / c.sampleRate, phase = (t * 96) % 1;
    var noise = Math.random() * 2 - 1;
    low = low * 0.92 + noise * 0.08;
    var crack = Math.exp(-phase * 42);
    var body = Math.sin(t * Math.PI * 2 * 96) * 0.32 + Math.sin(t * Math.PI * 2 * 48) * 0.2;
    data[i] = Math.tanh((noise * (0.14 + crack * 1.8) + low * 2.8 + body) * 1.35) * 0.88;
  }
  var source = c.createBufferSource(), high = c.createBiquadFilter();
  var lowpass = c.createBiquadFilter(), gain = c.createGain(), active = false;
  source.buffer = buffer; source.loop = true;
  high.type = 'highpass'; high.frequency.value = 48;
  lowpass.type = 'lowpass'; lowpass.frequency.value = 6200; lowpass.Q.value = 0.65;
  gain.gain.value = 0;
  source.connect(high); high.connect(lowpass); lowpass.connect(gain); gain.connect(destination);
  source.start();
  return {
    shoot: function () {
      if (active) return;
      active = true;
      var t = c.currentTime;
      source.playbackRate.cancelScheduledValues(t); source.playbackRate.setValueAtTime(0.76, t);
      source.playbackRate.linearRampToValueAtTime(1, t + 0.12);
      gain.gain.cancelScheduledValues(t); gain.gain.setValueAtTime(gain.gain.value, t);
      gain.gain.linearRampToValueAtTime(0.82, t + 0.035);
    },
    stop: function () {
      if (!active) return;
      active = false;
      var t = c.currentTime;
      gain.gain.cancelScheduledValues(t); gain.gain.setValueAtTime(gain.gain.value, t);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.13);
      source.playbackRate.cancelScheduledValues(t); source.playbackRate.setValueAtTime(source.playbackRate.value, t);
      source.playbackRate.linearRampToValueAtTime(0.55, t + 0.2);
    }
  };
}
  var SFX = (function () {
    var ctx = null;
    var buf = null;
    var rotary = null;
    function ac() {
      if (ctx) {
        if (ctx.state === 'suspended') { try { ctx.resume(); } catch (e) { /* blocked until a gesture */ } }
        return ctx;
      }
      var AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      try { ctx = new AC(); } catch (e) { return null; }
      return ctx;
    }
    function noise(c) {
      if (!buf) {
        var n = Math.floor(c.sampleRate * 0.9);
        buf = c.createBuffer(1, n, c.sampleRate);
        var d = buf.getChannelData(0);
        for (var i = 0; i < n; i++) d[i] = Math.random() * 2 - 1;
      }
      var s = c.createBufferSource();
      s.buffer = buf;
      s.loop = true;
      return s;
    }
    var master = null;
    var warnNext = 0;
    function bus(c) {
      if (master) return master;
      try {
        var out = c.createGain();
        out.gain.value = 1.7;
        var comp = c.createDynamicsCompressor();
        comp.threshold.value = -16;
        comp.knee.value = 20;
        comp.ratio.value = 8;
        comp.attack.value = 0.002;
        comp.release.value = 0.22;
        out.connect(comp);
        comp.connect(c.destination);
        master = out;
      } catch (e) {
        master = c.destination;
      }
      return master;
    }
    function whoosh(dur, f0, f1, gain, type, q, delay) {
      var c = ac();
      if (!c) return;
      var s = noise(c);
      var f = c.createBiquadFilter();
      var g = c.createGain();
      var t = c.currentTime + (delay || 0);
      f.type = type || 'lowpass';
      f.Q.value = q || 0.8;
      f.frequency.setValueAtTime(f0, t);
      f.frequency.exponentialRampToValueAtTime(Math.max(40, f1), t + dur);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(gain, t + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      s.connect(f); f.connect(g); g.connect(bus(c));
      s.start(t); s.stop(t + dur + 0.05);
    }
    function tone(freq, dur, gain, type, to, delay) {
      var c = ac();
      if (!c) return;
      var o = c.createOscillator();
      var g = c.createGain();
      var t = c.currentTime + (delay || 0);
      o.type = type || 'sine';
      o.frequency.setValueAtTime(freq, t);
      if (to) o.frequency.exponentialRampToValueAtTime(Math.max(20, to), t + dur);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(gain, t + 0.015);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g); g.connect(bus(c));
      o.start(t); o.stop(t + dur + 0.02);
    }
    /* The ALR-67 warble: one continuous square tone swinging between 455 and
       555 Hz, the swing rate setting how urgent it sounds. A square LFO on the
       carrier gives the hard alternation the real receiver has. */
    var warbleNode = null;
    var warbleStep = 0;
    function warbleStop() {
      if (!warbleNode) return;
      var c = ac();
      var n = warbleNode;
      warbleNode = null;
      warbleStep = 0;
      if (!c) return;
      var t = c.currentTime;
      try {
        n.gain.gain.cancelScheduledValues(t);
        n.gain.gain.setValueAtTime(n.gain.gain.value, t);
        n.gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.04);
        n.osc.stop(t + 0.06);
        n.lfo.stop(t + 0.06);
      } catch (e) { /* already stopped */ }
    }
    function warbleStart(step) {
      var c = ac();
      if (!c) return;
      if (warbleNode && warbleStep === step) return;
      warbleStop();
      var o = c.createOscillator();
      var lfo = c.createOscillator();
      var depth = c.createGain();
      var g = c.createGain();
      var t = c.currentTime;
      o.type = 'square';
      o.frequency.value = 505;
      lfo.type = 'square';
      lfo.frequency.value = 1 / (2 * step);
      depth.gain.value = 50;
      lfo.connect(depth);
      depth.connect(o.frequency);
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.05, t + 0.01);
      o.connect(g); g.connect(bus(c));
      o.start(t); lfo.start(t);
      warbleNode = { osc: o, lfo: lfo, gain: g };
      warbleStep = step;
    }
    return {
      unlock: function () { ac(); },
      launch: function () { whoosh(1.1, 260, 1600, 0.16, 'bandpass', 1.4); tone(78, 0.6, 0.12, 'sine', 42); },
      explosion: function (k) {
        var g = Math.min(1, 0.5 * (k || 1));
        whoosh(0.22, 4200, 500, g * 0.85, 'bandpass', 0.8);
        whoosh(1.8, 900, 45, g * 1.1, 'lowpass', 0.7);
        whoosh(2.6, 300, 40, g * 0.6, 'lowpass', 0.5, 0.08);
        tone(64, 1.4, g * 0.9, 'sine', 26);
      },
      flare: function () { whoosh(0.18, 3000, 900, 0.06, 'bandpass', 2.2); },
      chaff: function () { whoosh(0.4, 5200, 1700, 0.045, 'highpass', 0.7); },
      sead: function () {
        whoosh(0.12, 3800, 700, 0.42, 'bandpass', 1.0);
        whoosh(1.8, 240, 3000, 0.5, 'bandpass', 1.0);
        whoosh(1.5, 800, 90, 0.36, 'lowpass', 0.8);
        tone(58, 1.2, 0.3, 'sine', 30);
      },
      siteDown: function () { whoosh(1.7, 900, 50, 0.4, 'lowpass', 0.6); tone(42, 1.3, 0.26, 'sine', 20); },
      gun: function () {
        var c = ac();
        if (!c) return;
        if (!rotary) rotary = makeRotaryAudio(c, bus(c));
        rotary.shoot();
      },
      gunStop: function () { if (rotary) rotary.stop(); },
      deny: function () { tone(180, 0.16, 0.06, 'square', 130); },
      alert: {
        /* StatusChange: a single 455 Hz tone, 0.335 s — a threat moved into
           the critical band. */
        status: function () { tone(455, 0.335, 0.055, 'square'); },
        /* Waterfall: 550, 520, 490, 470 Hz, 83 ms each — a new aircraft radar
           appeared on the scope. */
        contact: function () {
          tone(550, 0.083, 0.05, 'square');
          tone(520, 0.083, 0.05, 'square', 0, 0.083);
          tone(490, 0.083, 0.05, 'square', 0, 0.166);
          tone(470, 0.083, 0.05, 'square', 0, 0.249);
        },
        /* Radar uplink: the warble alternating every 0.25 s — you are locked. */
        lockStart: function () { warbleStart(0.25); },
        /* Missile approach: the same warble, alternating every 0.1 s. */
        missileStart: function () { warbleStart(0.1); },
        silence: function () { warbleStop(); }
      },
      warn: function (interval) {
        if (interval <= 0) { warnNext = 0; return; }
        var c = ac();
        if (!c) return;
        var t = performance.now();
        if (t < warnNext) return;
        warnNext = t + interval;
        tone(1240, 0.055, 0.05, 'square');
      }
    };
  })();

  /* --------------------------- aural warnings --------------------- */

  /* The AN/ALR-67 set, as the Hornet flies it:
     - one 455 Hz tone (0.335 s) when a threat moves into the critical band,
     - the four-tone waterfall (550/520/490/470 Hz) for a new aircraft radar,
     - a 455/555 Hz warble at 0.25 s per step while a bandit holds a lock,
     - the same warble at 0.1 s per step once a missile is on its way. */
  var AURAL = (function () {
    var A = { seen: 0, bogeyAt: -9, tracked: false };

    function update(dt, now) {
      if (!state.ppos || state.down || state.paused) {
        if (A.tracked) { SFX.alert.silence(); A.tracked = false; }
        return;
      }

      /* a new aircraft radar: the waterfall. While a bogey is still in the
         air the same contact tone keeps repeating every ten seconds. */
      var alive = 0;
      for (var i = 0; i < state.bandits.length; i++) if (state.bandits[i].alive) alive += 1;
      if (alive > A.seen || (alive > 0 && now - A.bogeyAt > 10)) {
        A.bogeyAt = now;
        SFX.alert.contact();
      }
      A.seen = alive;

      /* a heater in the air at you: the fast warble */
      var list = state.aim9 || [];
      var missile = false;
      for (var m = 0; m < list.length; m++) {
        var mm = list[m];
        if (mm.owner !== 'bandit' || mm.decoy) continue;
        missile = true;
        break;
      }

      /* a bandit with its nose on you: the slow warble */
      var tracked = false;
      if (!missile) {
        for (var b = 0; b < state.bandits.length; b++) {
          var jet = state.bandits[b];
          if (!jet.alive) continue;
          var to = sub(state.ppos, jet.pos);
          var d = len(to);
          if (d > 6500 || d < 220) continue;
          var nose = unit(jet.vel), los = mul(to, 1 / d);
          if (nose.x * los.x + nose.y * los.y + nose.z * los.z > 0.94) { tracked = true; break; }
        }
      }

      if (missile) {
        if (!A.tracked) SFX.alert.status();
        SFX.alert.missileStart();
      } else if (tracked) {
        if (!A.tracked) SFX.alert.status();
        SFX.alert.lockStart();
      } else if (A.tracked) {
        SFX.alert.silence();
      }
      A.tracked = missile || tracked;
    }

    function reset() {
      A.seen = 0;
      A.tracked = false;
      A.bogeyAt = -9;
      SFX.alert.silence();
    }

    return { update: update, reset: reset, tracked: function () { return A.tracked; } };
  })();

  /* ------------------------------- hud ---------------------------- */

  function setText(id, value) {
    var el = document.getElementById(id);
    if (el && el.textContent !== value) el.textContent = value;
  }

  function flash(text) {
    state.flashText = text;
    state.flashUntil = performance.now() + 1800;
  }

  function callout(text, tone) {
    state.comms.push({ text: text, tone: tone || 'info' });
    if (state.comms.length > 4) state.comms.shift();
  }

  function renderComms() {
    var el = document.getElementById('sam-comms');
    if (!el) return;
    var list = state.comms;
    var sig = '';
    for (var i = 0; i < list.length; i++) sig += list[i].tone + list[i].text + '|';
    if (el.getAttribute('data-sig') === sig) return;
    el.setAttribute('data-sig', sig);
    var html = '';
    for (var j = list.length - 1; j >= 0; j--) {
      html += '<div class="' + list[j].tone + '">' + list[j].text + '</div>';
    }
    el.innerHTML = html;
  }

  function buildHud() {
    if (document.getElementById('sam-net') || !document.body) return;
    var style = document.getElementById('sam-style');
    if (!style) {
      style = document.createElement('style');
      style.id = 'sam-style';
      style.textContent = OVERLAY_CSS;
      document.head.appendChild(style);
    }
    var counts = '';
    for (var n = 1; n <= CONFIG.maxBandits; n++) {
      counts += '<option value="' + n + '"' + (n === 3 ? ' selected' : '') + '>' + n + ' F-16</option>';
    }
    var stack = document.createElement('div');
    stack.id = 'sam-stack';

    var box = document.createElement('div');
    box.id = 'sam-net';
    box.innerHTML =
      '<div class="hd" id="sam-hd"><i id="sam-led"></i>DOGFIGHT<span class="caret">▾</span></div>' +
      '<div class="gr">' +
      '<span>BANDITS</span><b id="sam-bandits">0</b>' +
      '<span>NEAREST</span><b id="sam-nearest">—</b>' +
      '<span>WINGMEN</span><b id="sam-wingman">NONE</b>' +
      '<span>AIRFRAME</span><b id="sam-hp">8/8</b>' +
      '<span>HITS TAKEN</span><b id="sam-kills">0</b>' +
      '<span>CONVOY</span><b id="sam-convoy">—</b>' +
      '<span>WEAPON</span><b id="sam-weapon">ROCKETS</b>' +
      '<span>FLARES</span><b id="sam-cm">30</b>' +
      '<span>ALTITUDE</span><b id="sam-alt">—</b>' +
      '<span>WEATHER</span><b id="sam-wx">—</b>' +
      '</div>' +
      '<div class="cm"><button id="sam-rocket" class="on">ROCKETS 16</button><button id="sam-aim9">AIM-9 4</button></div>' +
      '<div class="cm"><button id="sam-fire">FIRE · L</button><button id="sam-reload">REARM · ⇧U</button></div>' +
      '<div class="full"><button id="sam-flares">FLARES · Q</button></div>' +
      '<div class="row"><select id="sam-sp-n" title="How many bandits">' + counts + '</select><button id="sam-spawn">SPAWN</button></div>' +
      '<div class="full"><button id="sam-reset">RESET EVERYTHING</button></div>' +
      '<div class="comms" id="sam-comms"></div>' +
      '<div class="hint">U weapon · L fire · Q flares · ⇧U rearm · T gun · M MFD · S lock · D next</div>' +
      '<div class="diag" id="sam-diag">starting…</div>';
    stack.appendChild(box);

    var missions = document.createElement('div');
    missions.id = 'sam-missions';
    missions.innerHTML = MISSIONS.panelHtml();
    stack.appendChild(missions);

    document.body.appendChild(stack);

    var rb = document.getElementById('sam-rocket');
    if (rb) rb.addEventListener('click', function () { selectWeapon('ROCKETS'); });
    var a9b = document.getElementById('sam-aim9');
    if (a9b) a9b.addEventListener('click', function () { selectWeapon('AIM9'); });
    var fireb = document.getElementById('sam-fire');
    if (fireb) fireb.addEventListener('click', function () { fireWeapon(); });
    var rearb = document.getElementById('sam-reload');
    if (rearb) rearb.addEventListener('click', function () { reloadWeapon(); });
    var cmb = document.getElementById('sam-flares');
    if (cmb) cmb.addEventListener('click', function () { dispenseFlares(); });
    var rst = document.getElementById('sam-reset');
    if (rst) rst.addEventListener('click', function () { resetAll(); });
    var spb = document.getElementById('sam-spawn');
    if (spb) spb.addEventListener('click', function () {
      SFX.unlock();
      var sel = document.getElementById('sam-sp-n');
      var want = sel ? parseInt(sel.value, 10) : CONFIG.banditCount;
      var made = AIR.spawnBandits(want);
      if (!made) {
        if (!state.ppos) { flash('NO AIRCRAFT YET'); SFX.deny(); }
        else { flash('SKY FULL — ' + CONFIG.maxBandits + ' BANDITS UP'); SFX.deny(); }
      }
    });

    function setPanel(which) {
      state.panelOpen = which;
      box.classList.toggle('collapsed', which !== 'main');
      missions.classList.toggle('collapsed', which !== 'missions');
    }
    var hd = document.getElementById('sam-hd');
    if (hd) hd.addEventListener('click', function () { setPanel(state.panelOpen === 'main' ? null : 'main'); });
    MISSIONS.wire(function () { setPanel(state.panelOpen === 'missions' ? null : 'missions'); });
    setPanel(state.panelOpen || null);

    state.hud = box;
  }

  function diag(text, bad) {
    var el = document.getElementById('sam-diag');
    if (el && el.textContent !== text) {
      el.textContent = text;
      el.className = bad ? 'diag warn' : 'diag';
    }
    var led = document.getElementById('sam-led');
    if (led) led.className = bad ? 'bad' : '';
  }

  function updateHud(now) {
    if (!state.hud || now - state.hudAt < 0.12) return;
    state.hudAt = now;
    var i;
    var jets = 0, nearest = Infinity;
    for (i = 0; i < state.bandits.length; i++) {
      var b = state.bandits[i];
      if (!b.alive) continue;
      jets += 1;
      if (state.ppos) nearest = Math.min(nearest, dist(b.pos, state.ppos));
    }
    setText('sam-bandits', String(jets));
    setText('sam-nearest', nearest < Infinity ? (nearest / 1000).toFixed(1) + ' KM' : '—');
    var wing = AIR.wingmen();
    var wcount = 0;
    for (i = 0; i < wing.length; i++) if (wing[i].alive) wcount += 1;
    setText('sam-wingman', wcount ? wcount + ' · ' + (state.wingmanMode || 'AUTO') : 'NONE');
    setText('sam-hp', Math.max(0, state.playerHp || 0).toFixed(1) + '/' + CONFIG.playerHp);
    setText('sam-kills', String(state.kills));
    var cc = CONVOY.counts();
    setText('sam-convoy', cc.total ? (cc.alive + '/' + cc.total + ' UP') : '—');
    setText('sam-weapon', state.weapon === 'AIM9' ? (aim9Locked() ? 'AIM-9 · LOCK' : 'AIM-9 · SEARCH') : 'ROCKETS');
    setText('sam-cm', String(Math.max(0, state.flaresLeft || 0)));
    setText('sam-alt', Math.round((state.palt || 0) * 3.281) + ' FT');
    setText('sam-wx', state.weather || '—');

    var rkb = document.getElementById('sam-rocket');
    if (rkb) {
      var rt = 'ROCKETS ' + state.rocketsLeft;
      if (rkb.textContent !== rt) rkb.textContent = rt;
      rkb.className = state.weapon === 'ROCKETS' ? 'on' : '';
    }
    var a9 = document.getElementById('sam-aim9');
    if (a9) {
      var t9 = aim9Locked() ? 'AIM-9 · LOCK' : 'AIM-9 ' + state.aim9Left;
      if (a9.textContent !== t9) a9.textContent = t9;
      a9.className = state.weapon === 'AIM9' ? 'on' : '';
    }
    renderComms();

    if (!window.geofs) diag('window.geofs not found — is GeoFS loaded?', true);
    else if (!C3()) diag('Cesium not exposed yet', true);
    else if (!state.ppos) diag('waiting for aircraft position…', true);
    else if (!state.projector) diag('scope only · no screen projector', false);
    else {
      var aircraft = state.bandits.concat(AIR.wingmen());
      var loaded = 0, fallback = 0, stalled = 0;
      for (i = 0; i < aircraft.length; i++) {
        if (aircraft[i].modelState === 'model') loaded++;
        if (aircraft[i].modelState === 'fallback') fallback++;
        if (aircraft[i].stalled) stalled++;
      }
      diag('v6.0 · ' + (WORLD.ready ? '3D' : '2D fallback') + ' · ' + loaded + ' models' +
        (fallback ? ' · ' + fallback + ' fallback' : '') + (stalled ? ' · ' + stalled + ' STALLED' : '') +
        ' · ' + CONVOY.counts().alive + ' GND', fallback > 0 || stalled > 0);
    }
  }

  /* ----------------------------- weapons -------------------------- */

  function aimDir(pv) {
    var d = unit(pv);
    if (isFinite(d.x) && len(pv) >= 5) return d;
    var h = (state.heading || 0) * D2R;
    var lat = (state.plla ? state.plla.lat : 33.3) * D2R;
    var lon = (state.plla ? state.plla.lon : 44.4) * D2R;
    var north = { x: -Math.sin(lat) * Math.cos(lon), y: -Math.sin(lat) * Math.sin(lon), z: Math.cos(lat) };
    var east = { x: -Math.sin(lon), y: Math.cos(lon), z: 0 };
    return unit(add(mul(north, Math.cos(h)), mul(east, Math.sin(h))));
  }

  function crossOf(a, b) {
    return { x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x };
  }

  /* Where a store sits on the airframe: [right, forward, up] in metres. */
  function hardpoint(p, dir, side, out, drop) {
    var up = unit(p);
    var right = unit(crossOf(dir, up));
    return add(add(add(p, mul(right, side * out)), mul(up, -(drop || 1.2))), mul(dir, 1.5));
  }

  function burst(pos, scale) {
    var k = scale || 1;
    var lla = toLla(pos);
    var gh = 0;
    try { gh = AIR.ground(lla.lat, lla.lon); } catch (e) { gh = 0; }
    var onGround = lla.alt - gh < 12 * k;
    var up = unit(pos);
    var i;

    if (state.fx.length > 60) state.fx.shift();
    state.fx.push({
      lla: lla, age: 0, ttl: 1.3 + 0.4 * k,
      scale: k, seed: Math.random() * 1000, ground: onGround
    });

    for (i = 0; i < 6; i++) {
      addSmoke(add(pos, {
        x: (Math.random() - 0.5) * 11 * k,
        y: (Math.random() - 0.5) * 11 * k,
        z: (Math.random() - 0.5) * 11 * k
      }), 9 * k, 0.45 + Math.random() * 0.35, 0.95, 'fire');
    }
    for (i = 0; i < 5; i++) {
      addSmoke(add(add(pos, mul(up, Math.random() * 7 * k)), {
        x: (Math.random() - 0.5) * 15 * k,
        y: (Math.random() - 0.5) * 15 * k,
        z: (Math.random() - 0.5) * 15 * k
      }), 8 * k, 5 + Math.random() * 3, 0.42, 'dark');
    }
    if (onGround) {
      var foot = ecef(lla.lat, lla.lon, gh + 1);
      for (i = 0; i < 5; i++) {
        addSmoke(add(foot, {
          x: (Math.random() - 0.5) * 28 * k,
          y: (Math.random() - 0.5) * 28 * k,
          z: Math.random() * 3
        }), 10 * k, 3 + Math.random() * 2.5, 0.28);
      }
    }
    if (state.ppos) {
      var near = dist(pos, state.ppos);
      if (near < 1100) addShake((1 - near / 1100) * 6 * k, 1.2);
    }
    SFX.explosion(k);
  }

  /* What one cannon round is worth depends on where it actually went. A round
     through the fuselage guts the jet; one that clips a wingtip, a tailplane
     or goes past the airframe only bends metal. So a short squirt wounds
     unless it is genuinely on the aircraft. */
  function gunHitQuality(from, to, target) {
    var md = segDist(from, to, target);
    if (md < 2.4) return { dmg: 1, critical: true };
    return { dmg: Math.max(0.12, (1 - (md - 2.4) / 9) * 0.45), critical: false };
  }

  function fireRound() {
    /* Exactly one airframe-fixed muzzle. No target or HUD input is used. */
    var shot = playerGunPose();
    var lla = toLla(shot.pos);
    state.bullets.push({
      pos: shot.pos,
      vel: shot.velocity,
      life: CONFIG.gunLife,
      lla: lla,
      plla: lla
    });
    SFX.gun();
  }

  /* One rocket off the rail at a time: the salvo ripples out over two
     seconds instead of the whole pod emptying in a single frame. */
  function launchRocket(index) {
    var p = state.ppos;
    if (!p) return;
    var pv = state.pvel || { x: 0, y: 0, z: 0 };
    var dir = aimDir(pv);
    var side = index % 2 === 0 ? -1 : 1;
    var start = hardpoint(p, dir, side, 3.2 + (index % 2) * 2.3, 1.25);
    var aim = unit(add(dir, {
      x: (Math.random() - 0.5) * 0.02,
      y: (Math.random() - 0.5) * 0.02,
      z: (Math.random() - 0.5) * 0.02
    }));
    state.sead.push({
      pos: start,
      vel: add(pv, mul(aim, 55)),
      burn: 1.15,
      life: 0,
      ttl: 14,
      trail: [],
      smokeGap: 0,
      lla: toLla(start)
    });
    SFX.sead();
    if (MFD && MFD.onLaunch) MFD.onLaunch('ROCKET');
  }

  function updateRockets(dt) {
    if (!(state.rocketQueue > 0)) return;
    if (state.down) { state.rocketQueue = 0; return; }
    state.rocketNext -= dt;
    while (state.rocketQueue > 0 && state.rocketNext <= 0) {
      state.rocketNext += CONFIG.rocketGap;
      state.rocketQueue -= 1;
      state.rocketShot += 1;
      launchRocket(state.rocketShot);
    }
  }

  function fireRockets() {
    SFX.unlock();
    if (!state.ppos) { flash('NO AIRCRAFT YET'); SFX.deny(); return; }
    if (state.rocketQueue > 0) return;
    if (state.rocketsLeft < 4) { flash('NO ROCKETS — SHIFT+U TO REARM'); SFX.deny(); return; }
    state.rocketsLeft -= 4;
    state.rocketQueue = 4;
    state.rocketNext = 0;
    flash('ROCKETS AWAY — ' + state.rocketsLeft + ' LEFT');
  }

  /* ------------------------------ AIM-9 --------------------------- */

  /* A ridge between the seeker and the target: the IR head sees nothing. */
  function masked(jet) {
    if (!state.ppos || !jet) return false;
    var now = performance.now();
    if (jet.maskAt && now - jet.maskAt < 180) return !!jet.masked;
    jet.maskAt = now;
    jet.masked = AIR.terrainBlocked(state.ppos, jet.pos);
    return !!jet.masked;
  }

  function aim9Locked() {
    var t = state.aim9Target;
    if (!t || !t.alive || !state.ppos) return false;
    if (AIR.terrainBlocked(state.ppos, t.pos)) return false;
    return state.aim9LockT >= CONFIG.aim9Lock && dist(t.pos, state.ppos) < CONFIG.aim9Range;
  }

  function updateAim9Lock(dt) {
    var t = state.aim9Target;
    if (t && !t.alive) { state.aim9Target = null; state.aim9LockT = 0; t = null; }
    if (!state.ppos) return;
    /* the seeker loses anything the terrain hides: no lock through a mountain */
    if (t && masked(t)) { state.aim9Target = null; state.aim9LockT = 0; t = null; }
    var nose = aimDir(state.pvel);
    var best = null, bestD = Infinity;
    for (var i = 0; i < state.bandits.length; i++) {
      var b = state.bandits[i];
      if (!b.alive) continue;
      var to = sub(b.pos, state.ppos);
      var d = len(to);
      if (d > CONFIG.aim9Range || d < 200) continue;
      var cos = (to.x * nose.x + to.y * nose.y + to.z * nose.z) / d;
      if (cos < 0.9) continue;
      if (masked(b)) continue;
      if (d < bestD) { bestD = d; best = b; }
    }
    if (best !== state.aim9Target) {
      state.aim9Target = best;
      state.aim9LockT = 0;
    }
    if (state.aim9Target) state.aim9LockT += dt;
  }

  function fireAim9() {
    SFX.unlock();
    if (!aim9Locked()) { flash('AIM-9 — NO LOCK'); SFX.deny(); return; }
    if (state.aim9Left <= 0) { flash('NO AIM-9 — SHIFT+U TO REARM'); SFX.deny(); return; }
    state.aim9Left -= 1;
    /* off the wing rail, already doing the jet's speed: the motor has to
       make up the rest, so the shot never teleports downrange */
    var pv = state.pvel || { x: 0, y: 0, z: 0 };
    var dir = aimDir(pv);
    var start = hardpoint(state.ppos, dir, state.aim9Left % 2 === 0 ? 1 : -1, 4.6, 1.0);
    state.aim9.push({
      owner: 'player', target: state.aim9Target, pos: start,
      vel: add(pv, mul(dir, 45)), speed: len(pv) + 45,
      life: 0, ttl: CONFIG.aim9Life, smokeGap: 0, lla: toLla(start)
    });
    SFX.launch();
    if (MFD && MFD.onLaunch) MFD.onLaunch('AIM9');
    flash('FOX TWO — ' + state.aim9Left + ' LEFT');
  }

  /* Flares: hot decoys a hard-pressed bandit throws out behind itself. */
  function releaseFlares(b, count) {
    if (!state.flares) state.flares = [];
    var frame = bankedWeaponFrame(b.pos, unit(b.vel), b.bank || 0);
    var last = null;
    for (var i = 0; i < count; i++) {
      var side = i - (count - 1) / 2;
      var at = weaponMount(frame, side * 0.8, -4.5, -1.2);
      var kick = add(add(mul(frame.right, side * 6), mul(frame.up, -22)), mul(frame.forward, -8));
      last = { pos: at, vel: add(b.vel, kick), life: 0, ttl: 5, glow: 0, lla: toLla(at) };
      state.flares.push(last);
    }
    b.flareAt = state.simTime;
    b.flaresLeft = Math.max(0, (b.flaresLeft || 0) - count);
    if (state.ppos && dist(b.pos, state.ppos) < 4000) SFX.flare();
    callout(b.label + ': FLARES', 'alert');
    return last;
  }

  /* Sample the belly mount again for EVERY pellet in the ripple: rolling
     between releases rotates the outlet and the ejection impulse with it.
     Once clear, the pellet is free of the airframe and gravity is world-down. */
  function ejectFlare() {
    var frame = playerWeaponFrame();
    state.flareSide = -(state.flareSide || 1);
    var side = state.flareSide;
    var at = weaponMount(frame, side * 1.4, -4.5, -1.2);
    var kick = add(add(mul(frame.right, side * 6), mul(frame.up, -22)), mul(frame.forward, -8));
    var f = {
      pos: at,
      vel: add(frame.velocity, kick),
      life: 0, ttl: 4.5, glow: 0, owner: 'player', lla: toLla(at)
    };
    state.flares.push(f);
    /* a heater already on its way may take the bait */
    for (var m = 0; m < state.aim9.length; m++) {
      var mm = state.aim9[m];
      if (mm.owner !== 'bandit' || mm.decoy) continue;
      if (dist(mm.pos, state.ppos) > 3000) continue;
      if (Math.random() < 0.22) { mm.decoy = f; callout('DECOY — MISSILE FOOLED', 'friendly'); break; }
    }
    SFX.flare();
    return f;
  }

  /* Player countermeasures: the dispenser ripples the salvo out one flare at a
     time instead of dumping them all in the same frame. */
  function dispenseFlares() {
    SFX.unlock();
    if (!state.ppos) { flash('NO AIRCRAFT YET'); SFX.deny(); return; }
    if (state.down) { flash('AIRFRAME DOWN — RESET TO FLY'); SFX.deny(); return; }
    if ((state.flaresLeft || 0) < CONFIG.flareBurst) { flash('NO FLARES — SHIFT+U TO REARM'); SFX.deny(); return; }
    if (state.simTime - (state.flareAt || -99) < CONFIG.flareCooldown) return;
    state.flareAt = state.simTime;
    state.flaresLeft -= CONFIG.flareBurst;
    state.flareQueue = CONFIG.flareBurst;
    state.flareNext = 0;
    flash('FLARES — ' + state.flaresLeft + ' LEFT');
  }

  function updateFlares(dt) {
    if (!state.flares) state.flares = [];
    /* the salvo ripples out: one flare every gap, not the whole lot at once */
    if (state.flareQueue > 0) {
      state.flareNext -= dt;
      while (state.flareQueue > 0 && state.flareNext <= 0) {
        if (!state.ppos) { state.flareQueue = 0; break; }
        state.flareNext += CONFIG.flareGap;
        state.flareQueue -= 1;
        ejectFlare();
      }
    }
    for (var i = state.flares.length - 1; i >= 0; i--) {
      var f = state.flares[i];
      f.life += dt;
      f.vel = add(mul(f.vel, Math.exp(-1.6 * dt)), mul(unit(f.pos), -9.8 * dt));
      f.pos = add(f.pos, mul(f.vel, dt));
      f.lla = toLla(f.pos);
      f.glow -= dt;
      if (f.glow <= 0) {
        f.glow = 0.1;
        /* a flare burns magnesium: a tight white streamer, not a soft puff */
        addSmoke(f.pos, 1.9, 6.5, 0.5, 'white');
        addSmoke(add(f.pos, mul(unit(f.vel), -2.5)), 0.8, 0.4, 0.9, 'fire');
        if (Math.random() < 0.45) {
          addSmoke(add(f.pos, {
            x: (Math.random() - 0.5) * 2.4,
            y: (Math.random() - 0.5) * 2.4,
            z: (Math.random() - 0.5) * 2.4
          }), 0.5, 0.35, 0.85, 'fire');
        }
      }
      if (f.life > f.ttl) state.flares.splice(i, 1);
    }
  }

  function updateAim9(dt) {
    for (var i = state.aim9.length - 1; i >= 0; i--) {
      var m = state.aim9[i];
      m.life += dt;
      if (m.target && !m.target.alive) { burst(m.pos, 0.6); dropBody(m); state.aim9.splice(i, 1); continue; }

      var seekPos = null, seekVel = null;
      if (m.decoy) { seekPos = m.decoy.pos; seekVel = { x: 0, y: 0, z: 0 }; }
      else if (m.target && m.target.alive) { seekPos = m.target.pos; seekVel = m.target.vel; }
      else if (m.owner === 'bandit' && state.ppos && !state.down) { seekPos = state.ppos; seekVel = state.pvel || { x: 0, y: 0, z: 0 }; }

      if (seekPos && !m.lost) {
        /* terrain masking: a ridge between the seeker and the target blinds it
           until the target climbs back into view over the crest */
        var stamp = performance.now();
        if (!m.losAt || stamp - m.losAt > 150) {
          m.losAt = stamp;
          m.blind = AIR.terrainBlocked(m.pos, seekPos);
        }
        if (!m.blind) {
          var range = dist(seekPos, m.pos);
          var tti = range / Math.max(1, m.speed);
          var aim = add(seekPos, mul(seekVel, tti * 0.8));
          var des = unit(sub(aim, m.pos)), cur = unit(m.vel);
          var cosang = cur.x * des.x + cur.y * des.y + cur.z * des.z;
          var ang = Math.acos(Math.max(-1, Math.min(1, cosang)));
          /* seeker gimbal limit: a target that crosses outside the cone leaves
             the missile flying blind, so a hard break can actually beat it */
          if (ang > 0.95 && m.life > 0.5) m.lost = true;
          else {
            var turn = Math.min(ang, (CONFIG.aim9TurnG * 9.81 / Math.max(120, m.speed)) * dt);
            var t = ang > 1e-6 ? turn / ang : 1;
            m.vel = mul(unit(add(mul(cur, 1 - t), mul(des, t))), m.speed);
          }
        }
      }
      /* boost phase, then it coasts and loses energy like the real thing */
      if (m.life < 2.6) m.speed = Math.min(CONFIG.aim9Speed, m.speed + 300 * dt);
      else m.speed = Math.max(300, m.speed - 55 * dt);
      var from = m.pos;
      m.pos = add(m.pos, mul(unit(m.vel), m.speed * dt));
      m.vel = mul(unit(m.vel), m.speed);
      m.lla = toLla(m.pos);

      m.smokeGap -= m.speed * dt;
      if (m.smokeGap <= 0) {
        m.smokeGap = CONFIG.rocketSmokeGap;
        addSmoke(m.pos, 7, 5, 0.38);
      }

      if (m.decoy && dist(m.decoy.pos, m.pos) < 30) {
        burst(m.pos, 0.8);
        dropBody(m);
        state.aim9.splice(i, 1);
        continue;
      }
      if (m.target && m.target.alive && segDist(from, m.pos, m.target.pos) < 35) {
        burst(m.pos, 1.5);
        AIR.kill(m.target);
        if (MFD && MFD.impact) MFD.impact(m.pos, 'AIM-9');
        dropBody(m);
        state.aim9.splice(i, 1);
        continue;
      }
      if (m.owner === 'bandit' && state.ppos && !state.down && segDist(from, m.pos, state.ppos) < 40) {
        burst(m.pos, 1.4);
        dropBody(m);
        state.aim9.splice(i, 1);
        hitPlayer(false);
        hitPlayer(false);
        continue;
      }
      if (m.life > m.ttl || m.lla.alt < AIR.ground(m.lla.lat, m.lla.lon)) {
        burst(m.pos, 0.7);
        dropBody(m);
        state.aim9.splice(i, 1);
      }
    }
  }

  function selectWeapon(kind) {
    state.weapon = kind === 'AIM9' ? 'AIM9' : 'ROCKETS';
    SFX.unlock();
    flash('WEAPON — ' + (state.weapon === 'AIM9' ? 'AIM-9' : 'ROCKETS'));
  }

  function fireWeapon() {
    SFX.unlock();
    if (state.weapon === 'AIM9') fireAim9();
    else fireRockets();
  }

  function reloadWeapon() {
    state.rocketsLeft = CONFIG.playerRockets;
    state.aim9Left = CONFIG.playerAim9;
    state.flaresLeft = CONFIG.playerFlares;
    SFX.unlock();
    flash('REARMED — ' + state.rocketsLeft + ' ROCKETS · ' + state.aim9Left + ' AIM-9 · ' + state.flaresLeft + ' FLARES');
  }

  function resetAll() {
    var i;
    for (i = 0; i < state.sead.length; i++) dropBody(state.sead[i]);
    for (i = 0; i < state.aim9.length; i++) dropBody(state.aim9[i]);
    state.bullets = [];
    state.sead = [];
    state.aim9 = [];
    state.flares = [];
    state.smoke = [];
    state.bursts = [];
    state.columns = [];
    state.kills = 0;
    state.hitUntil = 0;
    state.shake.until = 0;
    state.shake.amp = 0;
    state.comms = [];
    state.gunHeld = false;
    state.gunAt = 0;
    state.weaponFrame = null;
    GUNSIGHT.reset();
    REPLAY.reset();
    state.rocketsLeft = CONFIG.playerRockets;
    state.rocketQueue = 0;
    state.rocketNext = 0;
    state.aim9Left = CONFIG.playerAim9;
    state.flaresLeft = CONFIG.playerFlares;
    state.flareAt = -99;
    state.flareQueue = 0;
    state.flareNext = 0;
    state.aim9Target = null;
    state.aim9LockT = 0;
    state.weapon = 'ROCKETS';
    state.prevPos = null;
    state.prevT = 0;
    state.prevPvel = null;
    state.pG = 0;
    state.playerHp = CONFIG.playerHp;
    if (AIR.reset) AIR.reset();
    state.bandits = [];
    state.wrecks = [];
    state.wingman = null;
    state.escorts = [];
    state.banditsSpawned = false;
    if (CONVOY && CONVOY.reset) CONVOY.reset();
    if (MISSIONS && MISSIONS.reset) MISSIONS.reset();
    if (MFD && MFD.reset) MFD.reset();
    state.down = false;
    state.downAt = 0;
    SFX.gunStop();
    AURAL.reset();    flash('ALL SYSTEMS RESET');
    callout('RESET — CLEAN AIRFRAME, FULL LOAD', 'info');
  }

  /* ---------------------------- missions --------------------------- */

  function installMissions(env) {
  var state = env.state;
  var flash = env.flash, callout = env.callout || function () {};
  var dist = env.dist, bearingRange = env.bearingRange;
  var M = null;
  var lastPaint = -1;

  function unlock() {
    var s = env.sound();
    if (s && s.unlock) s.unlock();
  }

  function begin(type, label, objective, goal, ids) {
    M = {
      type: type, label: label, objective: objective, goal: goal, ids: ids || [],
      startedAt: state.simTime, done: false, progress: 0
    };
    state.mission = M;
    flash(label + ' — ' + objective.toUpperCase());
    callout(label + ': ' + objective.toUpperCase(), 'info');
    paint();
    return M;
  }

  function convoyStrike() {
    var cv = env.convoy();
    if (!cv.spawn()) return;
    var vehicles = cv.counts().vehicles;
    begin('CONVOY', 'CONVOY INTERDICTION', 'destroy all ' + vehicles + ' vehicles', vehicles);
  }

  function dogfight(n) {
    var want = Math.max(1, Math.min(7, n || 3));
    var made = env.air().spawnBandits(want);
    if (!made) {
      if (!state.ppos) flash('NO AIRCRAFT YET');
      else flash('SKY FULL — ' + 7 + ' BANDITS UP');
      return;
    }
    var ids = [];
    for (var i = 0; i < state.bandits.length; i++) if (state.bandits[i].alive) ids.push(state.bandits[i].id);
    begin('DOGFIGHT', 'DCA SWEEP', 'splash ' + made + ' F-16s', made, ids.slice(-made));
  }

  function wingmen(n) {
    var want = Math.max(1, Math.min(3, n || 1));
    var made = 0;
    for (var i = 0; i < want; i++) if (env.air().spawnWingman()) made += 1;
    if (!made) { flash('NAVY — ' + env.air().wingmen().length + ' UP (MAX 3)'); return; }
    flash('NAVY — ' + env.air().wingmen().length + ' ON YOUR WING');
    callout('NAVY: ' + made + ' CHECKING IN', 'friendly');
  }

  function progress() {
    if (!M) return 0;
    var i, n = 0;
    if (M.type === 'CONVOY') return env.convoy().counts().wrecked;
    for (i = 0; i < M.ids.length; i++) {
      for (var b = 0; b < state.bandits.length; b++) {
        if (state.bandits[b].id === M.ids[i] && !state.bandits[b].alive) { n += 1; break; }
      }
    }
    return n;
  }

  function targetPoint() {
    if (!M) return null;
    var p = state.ppos;
    var i, best = null, bestD = Infinity;
    if (M.type === 'CONVOY') {
      var list = env.convoy().targets();
      for (i = 0; i < list.length; i++) {
        if (list[i].d < bestD) { bestD = list[i].d; best = list[i]; }
      }
    } else {
      for (i = 0; i < state.bandits.length; i++) {
        var b = state.bandits[i];
        if (!b.alive) continue;
        var bd = p ? dist(b.pos, p) : 0;
        if (bd < bestD) { bestD = bd; best = { lat: b.lla.lat, lon: b.lla.lon, alt: b.lla.alt, label: b.label }; }
      }
    }
    return best;
  }

  function update(now) {
    if (M && !M.done) {
      M.progress = progress();
      if (M.progress >= M.goal) {
        M.done = true;
        flash(M.label + ' — COMPLETE');
        callout(M.label + ': OBJECTIVE COMPLETE', 'friendly');
      }
    }
    if (state.simTime - lastPaint < 0.25) return;
    lastPaint = state.simTime;
    paint();
  }

  function paint() {
    setText('sam-mi-name', M ? M.label : 'NONE');
    setText('sam-mi-obj', M ? M.objective.toUpperCase() : '—');
    setText('sam-mi-prog', M ? (M.done ? 'COMPLETE' : progress() + '/' + M.goal) : '0/0');
    var t = targetPoint();
    if (t && state.plla) {
      var br = bearingRange(state.plla.lat, state.plla.lon, t.lat, t.lon);
      setText('sam-mi-tgt', String(Math.round(((br.brg * 180 / Math.PI) + 360) % 360)).padStart(3, '0') + ' / ' + (br.d / 1000).toFixed(1) + ' KM');
    } else {
      setText('sam-mi-tgt', '—');
    }
  }

  function abort() {
    if (!M) { flash('NO MISSION'); return; }
    M = null;
    state.mission = null;
    flash('MISSION ABORTED');
    paint();
  }

  function reset() {
    M = null;
    state.mission = null;
  }

  function panelHtml() {
    var opts = '';
    for (var i = 1; i <= 7; i++) opts += '<option value="' + i + '"' + (i === 3 ? ' selected' : '') + '>' + i + ' F-16</option>';
    var wopts = '';
    for (var j = 1; j <= 3; j++) wopts += '<option value="' + j + '"' + (j === 1 ? ' selected' : '') + '>' + j + ' NAVY</option>';
    return '<div class="hd" id="sam-mi-hd"><i></i>MISSIONS<span class="caret">▾</span></div>' +
      '<div class="gr">' +
      '<span>MISSION</span><b id="sam-mi-name">NONE</b>' +
      '<span>OBJECTIVE</span><b id="sam-mi-obj">—</b>' +
      '<span>PROGRESS</span><b id="sam-mi-prog">0/0</b>' +
      '<span>TARGET</span><b id="sam-mi-tgt">—</b>' +
      '</div>' +
      '<div class="row"><select id="sam-mi-n">' + opts + '</select><button id="sam-mi-dog">DOGFIGHT</button></div>' +
      '<div class="row"><select id="sam-mi-w">' + wopts + '</select><button id="sam-mi-wing">SPAWN</button></div>' +
      '<div class="cm"><button id="sam-mi-con">CONVOY</button><button id="sam-mi-abort">ABORT</button></div>' +
      '<div class="hint">Bandits spawn head-on, ten miles dead ahead</div>';
  }

  function wire(toggle) {
    var con = document.getElementById('sam-mi-con');
    if (con) con.addEventListener('click', function () { unlock(); convoyStrike(); });
    var nSel = document.getElementById('sam-mi-n');
    var dog = document.getElementById('sam-mi-dog');
    if (dog) dog.addEventListener('click', function () {
      unlock();
      dogfight(nSel ? parseInt(nSel.value, 10) : 3);
    });
    var wSel = document.getElementById('sam-mi-w');
    var wb = document.getElementById('sam-mi-wing');
    if (wb) wb.addEventListener('click', function () {
      unlock();
      wingmen(wSel ? parseInt(wSel.value, 10) : 1);
    });
    var ab = document.getElementById('sam-mi-abort');
    if (ab) ab.addEventListener('click', function () { unlock(); abort(); });
    var hd = document.getElementById('sam-mi-hd');
    if (hd && toggle) hd.addEventListener('click', toggle);
  }

  return {
    update: update, panelHtml: panelHtml, wire: wire, reset: reset,
    convoyStrike: convoyStrike, dogfight: dogfight,
    wingmen: wingmen, abort: abort, current: function () { return M; }
  };
}
  var MISSIONS = installMissions({
    state: state, dist: dist, bearingRange: bearingRange,
    flash: flash, callout: callout, sound: function () { return SFX; },
    convoy: function () { return CONVOY; },
    air: function () { return AIR; }
  });

  /* --------------------------- simulation ------------------------- */

  /* Wingtip vapour on your own airframe. GeoFS does not hand out the g meter,
     so the pull is read from how hard the velocity vector is being bent: a
     coordinated turn's normal acceleration is what the wings are carrying.
     The tips come from the AIRFRAME frame, so rolling or pulling the vapour
     stays on the wingtips and the trail it leaves bends with the manoeuvre. */
  function playerVapour(pvel, dt, now) {
    var before = state.prevPvel;
    state.prevPvel = pvel;
    if (!before || dt < 0.001 || state.down) return;
    if (len(pvel) < 90) return;
    var acc = mul(sub(pvel, before), 1 / dt);
    var vhat = unit(pvel);
    var along = acc.x * vhat.x + acc.y * vhat.y + acc.z * vhat.z;
    var pull = len(sub(acc, mul(vhat, along))) / 9.81;
    state.pG = state.pG == null ? pull : state.pG + (pull - state.pG) * 0.2;
    if (state.pG < 4.2 || now < (state.vapAt || 0)) return;
    state.vapAt = now + 0.014;
    var frame = playerWeaponFrame();
    var s = Math.min(1, (state.pG - 4.2) / 4);
    /* Short, thin streamers: each puff leaves the tip with a little of the
       jet's speed, sheds it, and hangs where the wingtip actually was. */
    var drift = mul(pvel, 0.2);
    for (var i = 0; i < 2; i++) {
      var tip = add(add(frame.origin, mul(frame.right, i ? 4.8 : -4.8)), mul(frame.forward, -0.6));
      addSmoke(tip, 0.85 + s * 0.45, 0.32 + s * 0.2, 0.17 + 0.27 * s, 'white', drift);
    }
    if (state.pG > 7 && Math.random() < 0.35) {
      addSmoke(add(frame.origin, mul(frame.up, 1.2)), 0.9, 0.3, 0.16, 'white', drift);
    }
  }

  function update(dt, now) {
    var p = readPlayer();
    if (!p) return;

    var ppos = ecef(p.lat, p.lon, p.alt);
    var pvel = { x: 0, y: 0, z: 0 };
    var positionTime = performance.now() / 1000;
    if (state.prevPos && state.prevT) {
      var span = Math.max(0.001, positionTime - state.prevT);
      pvel = mul(sub(ppos, state.prevPos), 1 / span);
      /* a jump this big is a respawn teleport, not flight */
      if (len(pvel) > 1200) {
        pvel = { x: 0, y: 0, z: 0 };
        if (state.down) recoverAirframe();
      }
    }
    state.prevPos = ppos;
    state.prevT = positionTime;
    state.ppos = ppos;
    state.palt = p.alt;
    state.pvel = pvel;

    /* Shot down, but the jet is flying again: recover instead of waiting for a
       reset. A wreck still falling keeps descending, so it never trips this. */
    if (state.down && state.simTime - (state.downAt || 0) > 4) {
      var upv = unit(ppos);
      var climb = pvel.x * upv.x + pvel.y * upv.y + pvel.z * upv.z;
      if (len(pvel) > 45 && climb > -3 && p.alt - AIR.ground(p.lat, p.lon) > 40) recoverAirframe();
    }
    playerVapour(pvel, dt, now);
    state.plla = { lat: p.lat, lon: p.lon };

    /* GeoFS replay (V) is driving the airframe: the fight follows its clock. */
    if (REPLAY.tick(now, dt)) {
      state.weaponFrame = null;
      return;
    }

    var phi = p.lat * D2R;
    var lam = p.lon * D2R;
    var north = -Math.sin(phi) * Math.cos(lam) * pvel.x - Math.sin(phi) * Math.sin(lam) * pvel.y + Math.cos(phi) * pvel.z;
    var east = -Math.sin(lam) * pvel.x + Math.cos(lam) * pvel.y;
    if (north || east) state.heading = Math.atan2(east, north) * RAD2D;

    state.weaponFrame = playerWeaponFrame();
    GUNSIGHT.update(now);

    if (state.gunHeld) {
      if (!state.gunAt) state.gunAt = now;
      if (now - state.gunAt > 0.5) state.gunAt = now;
      while (now >= state.gunAt) {
        state.gunAt += 60 / CONFIG.gunRpm;
        fireRound();
      }
    } else {
      state.gunAt = 0;
    }

    var grace = now * 1000 < state.hitUntil || state.down;
    var i;

    updateAim9Lock(dt);
    updateAim9(dt);
    updateFlares(dt);
    updateRockets(dt);

    for (i = state.sead.length - 1; i >= 0; i--) {
      var rk = state.sead[i];
      var rkFrom = rk.pos;
      rk.life += dt;
      /* motor burn: a rocket leaves the rail slow and accelerates away */
      if (rk.burn > 0 && len(rk.vel) < 950) {
        rk.burn -= dt;
        rk.vel = add(rk.vel, mul(unit(rk.vel), 620 * dt));
      }
      rk.vel = add(rk.vel, mul(unit(rk.pos), -7 * dt));
      rk.pos = add(rk.pos, mul(rk.vel, dt));
      rk.lla = toLla(rk.pos);

      rk.smokeGap -= len(rk.vel) * dt;
      if (rk.smokeGap <= 0) {
        rk.smokeGap = CONFIG.rocketSmokeGap;
        addSmoke(rk.pos, 9, CONFIG.smokeLife, 0.5);
      }

      var sl = rk.trail[rk.trail.length - 1];
      if (!sl || dist(sl, rk.pos) > 60) {
        rk.trail.push({ lat: rk.lla.lat, lon: rk.lla.lon, alt: rk.lla.alt });
        if (rk.trail.length > 50) rk.trail.shift();
      }

      if (rk.owner === 'bandit') {
        var rkWing = null;
        var wingListR = AIR.wingmen();
        for (var rw = 0; rw < wingListR.length; rw++) {
          if (wingListR[rw].alive && segDist(rkFrom, rk.pos, wingListR[rw].pos) < 25) { rkWing = wingListR[rw]; break; }
        }
        if (rkWing) {
          AIR.kill(rkWing); dropBody(rk); state.sead.splice(i, 1); continue;
        }
        if (!grace && state.ppos && segDist(rkFrom, rk.pos, state.ppos) < 45) {
          burst(rk.pos, 1.5);
          dropBody(rk);
          state.sead.splice(i, 1);
          playerHit();
          continue;
        }
      } else {
        var jetHit = null;
        for (var jb = 0; jb < state.bandits.length; jb++) {
          var bj = state.bandits[jb];
          if (!bj.alive) continue;
          if (segDist(rkFrom, rk.pos, bj.pos) < 60) { jetHit = bj; break; }
        }
        if (jetHit) {
          burst(rk.pos, 1.4);
          AIR.kill(jetHit);
          dropBody(rk);
          state.sead.splice(i, 1);
          continue;
        }
      }

      if (rk.owner !== 'bandit' && CONVOY.impactAt(rk.pos, CONFIG.rocketDamage)) {
        dropBody(rk);
        state.sead.splice(i, 1);
        continue;
      }
      if (rk.life > rk.ttl || rk.lla.alt < AIR.ground(rk.lla.lat, rk.lla.lon)) {
        if (rk.lla.alt < AIR.ground(rk.lla.lat, rk.lla.lon)) {
          burst(rk.pos, 0.7);
          if (MFD) MFD.impact(rk.pos, 'IMPACT');
        }
        dropBody(rk);
        state.sead.splice(i, 1);
      }
    }

    for (i = state.bullets.length - 1; i >= 0; i--) {
      var bl = state.bullets[i];
      bl.plla = bl.lla;
      var bFrom = bl.pos;
      bl.vel = add(bl.vel, mul(unit(bl.pos), -9.8 * dt));
      bl.pos = add(bl.pos, mul(bl.vel, dt));
      bl.lla = toLla(bl.pos);
      bl.life -= dt;

      if (bl.owner === 'bandit' || bl.owner === 'ground') {
        if (bl.owner === 'bandit') {
          var blWing = null;
          var wingListB = AIR.wingmen();
          for (var bw = 0; bw < wingListB.length; bw++) {
            if (wingListB[bw].alive && segDist(bFrom, bl.pos, wingListB[bw].pos) < 16) { blWing = wingListB[bw]; break; }
          }
          if (blWing) {
            var wq = gunHitQuality(bFrom, bl.pos, blWing.pos);
            AIR.hit(blWing, wq.dmg, wq.critical);
            state.bullets.splice(i, 1);
            continue;
          }
        }
        if (!grace && segDist(bFrom, bl.pos, ppos) < 16) {
          if (bl.owner === 'ground') mgHit();
          else {
            var pq = gunHitQuality(bFrom, bl.pos, ppos);
            hitPlayer(pq.critical, pq.dmg);
          }
          state.bullets.splice(i, 1);
          continue;
        }
        if (bl.life <= 0 || bl.lla.alt < AIR.ground(bl.lla.lat, bl.lla.lon)) state.bullets.splice(i, 1);
        continue;
      }

      if (CONVOY.impactAt(bl.pos, 1)) {
        state.bullets.splice(i, 1);
        continue;
      }

      var bJet = null;
      for (var bj2 = 0; bj2 < state.bandits.length; bj2++) {
        var bj3 = state.bandits[bj2];
        if (!bj3.alive) continue;
        if (segDist(bFrom, bl.pos, bj3.pos) < 45) { bJet = bj3; break; }
      }
      if (bJet) {
        var jq = gunHitQuality(bFrom, bl.pos, bJet.pos);
        AIR.hit(bJet, jq.dmg, jq.critical);
        state.bullets.splice(i, 1);
        continue;
      }

      if (bl.life <= 0 || bl.lla.alt < 0) state.bullets.splice(i, 1);
    }

    for (i = state.smoke.length - 1; i >= 0; i--) {
      var puf = state.smoke[i];
      puf.life -= dt;
      puf.size += puf.grow * dt;
      /* vapour left in the air stays behind: it sheds speed and hangs while
         the aircraft flies out of it, which is what draws the trail */
      if (puf.vel) {
        puf.vel = mul(puf.vel, Math.exp(-4 * dt));
        puf.pos = add(puf.pos, mul(puf.vel, dt));
        puf.lla = toLla(puf.pos);
      }
      if (puf.life <= 0) state.smoke.splice(i, 1);
    }

    for (i = 0; i < state.columns.length; i++) {
      var col = state.columns[i];
      col.next -= dt;
      if (col.next > 0) continue;
      col.next = 0.6;
      var ch = Math.random() * CONFIG.columnHeight;
      addSmoke(add(col.ecef, mul(unit(col.ecef), ch)), 6 + ch * 0.24, 8, 0.45, 'dark');
    }

    for (i = state.bursts.length - 1; i >= 0; i--) {
      state.bursts[i].life -= dt;
      if (state.bursts[i].life <= 0) state.bursts.splice(i, 1);
    }

    for (i = state.fx.length - 1; i >= 0; i--) {
      state.fx[i].age += dt;
      if (state.fx[i].age >= state.fx[i].ttl) state.fx.splice(i, 1);
    }

    AIR.update(dt, now);
    CONVOY.update(dt, now);
    MISSIONS.update(now);
    MFD.update(now);
    AURAL.update(dt, now);
  }

  /* ------------------------------- boot --------------------------- */

  var lastT = 0;

  function isPaused() {
    var g = window.geofs;
    if (g) {
      if (g.pause === true || g.pause === 1 || g.paused === true) return true;
      if (g.animation && g.animation.paused === true) return true;
      var v = g.animation && g.animation.values;
      if (v && v.paused === true) return true;
    }
    var btn = document.getElementById('geofs-pauseButton');
    if (btn && btn.className && /paused/.test(btn.className)) return true;
    return false;
  }

  function tick(ts) {
    var now = ts / 1000;
    var dt = lastT ? Math.min(0.05, now - lastT) : 0.016;
    lastT = now;
    try {
      state.paused = isPaused();
      if (state.paused) {
        state.prevPos = null;
        state.prevT = 0;
        state.prevPvel = null;
        REPLAY.watch(dt);
      } else {
        state.simTime += dt;
        update(dt, state.simTime);
      }

      if (!state.projector) state.projector = findProjector();
      if (!WORLD.ready) initWorldLayer();
      if (state.paused || !state.gunHeld) SFX.gunStop();
      syncBodies();
      syncSmoke();
      syncFlares();

      state.lastError = '';
    } catch (e) {
      if (String(e) !== state.lastError) {
        state.lastError = String(e);
        console.warn('[STRIKE]', e);
      }
    }
    render(now);
    applyShake(now);
    updateHud(now);
    if (state.lastError) diag('Visual error: ' + state.lastError.slice(0, 110), true);
    requestAnimationFrame(tick);
  }

  function boot() {
    buildHud();
    buildOverlay();

    setInterval(function () {
      if (!document.getElementById('sam-net')) buildHud();
      if (!document.getElementById('sam-overlay')) buildOverlay();
      var found = findProjector();
      if (found && (!state.projector || state.projector.kind !== found.kind)) state.projector = found;
      if (!found && state.projector) state.projector = null;
      if (!WORLD.ready) initWorldLayer();
    }, 1500);

    window.addEventListener('keydown', function (event) {
      if (event.repeat || event.metaKey || event.ctrlKey) return;
      var key = String(event.key || '').toLowerCase();
      if (event.target && /input|textarea|select/i.test(event.target.tagName || '')) return;
      SFX.unlock();
      if (key === 'q') { event.preventDefault(); dispenseFlares(); }
      else if (key === 'l') { event.preventDefault(); fireWeapon(); }
      else if (key === 'u') {
        event.preventDefault();
        if (event.shiftKey) reloadWeapon();
        else selectWeapon(state.weapon === 'AIM9' ? 'ROCKETS' : 'AIM9');
      }
      else if (key === 't') { event.preventDefault(); state.gunHeld = true; }
      else if (key === 'm') { event.preventDefault(); MFD.press('mode'); }
      else if (key === 's') { event.preventDefault(); MFD.lockNearest(); }
      else if (key === 'd') { event.preventDefault(); MFD.press('next'); }
    });

    window.addEventListener('keyup', function (event) {
      var up = String(event.key || '').toLowerCase();
      if (up === 't') state.gunHeld = false;
    });

    window.addEventListener('blur', function () {
      state.gunHeld = false;
    });

    window.geoStrike = {
      state: state,
      config: CONFIG,
      spawn: function (n) { return AIR.spawnBandits(n); },
      wingman: function () { return AIR.spawnWingman(); },
      convoy: CONVOY,
      missions: MISSIONS,
      mfd: MFD,
      rockets: function () { fireRockets(); },
      reset: function () { resetAll(); },
      diagnostics: function () {
        return {
          geofsObject: !!window.geofs,
          cesium: !!C3(),
          projector: state.projector ? state.projector.kind : null,
          aircraft: readPlayer(),
          paused: state.paused,
          version: '6.8.1',
          weather: state.weather,
          coordinates: 'WGS84',
          airframeDown: !!state.down,
          bandits: state.bandits.map(function (b) {
            return {
              label: b.label, phase: b.phase, tactic: b.tactic, flares: b.flaresLeft,
              knots: Math.round(b.speed * 1.944), g: Math.round((b.gLoad || 1) * 10) / 10,
              stalled: !!b.stalled, visual: b.modelState, error: b.modelError
            };
          }),
          wingman: state.wingman ? { phase: state.wingman.phase, visual: state.wingman.modelState, error: state.wingman.modelError, gun: state.wingman.gun, rockets: state.wingman.rockets } : null,
          burningAircraft: state.wrecks.length,
          bodies: state.sead.length + state.aim9.length,
          smoke: state.smoke.length,
          overlayMounted: !!document.getElementById('sam-overlay'),
          hudMounted: !!document.getElementById('sam-net')
        };
      }
    };

    console.log('[STRIKE] dogfight online — bandits on your call');
    console.log('[STRIKE] geoStrike.diagnostics() for a status dump');

    requestAnimationFrame(tick);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
