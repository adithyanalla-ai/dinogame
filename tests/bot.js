/*
 * bot.js — a near-perfect autoplayer used by tests/run-tests.py.
 * It drives the REAL game object (window.dinoGame) frame by frame with advance(dt),
 * using only the public input API (pressJump / releaseJump / pressDuck), so the
 * physics, spawner and collision code are all exercised exactly as in the browser.
 *
 * If a perfect-ish bot can survive many minutes at maximum speed, the spawner is not
 * producing impossible obstacle combinations.
 */
window.__runBot = function (opts) {
  var g = window.dinoGame;
  var C = window.DinoModules.Config;
  var seed = opts.seed >>> 0;
  function rng() { // mulberry32
    seed = (seed + 0x6D2B79F5) >>> 0;
    var t = seed;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  g.rng = rng; g.obstacles.rng = rng;
  g.start();
  g.score = 0;

  var P = g.player;
  var AIR = 2 * C.PLAYER.jumpVelocity / C.PLAYER.gravity;     // full-jump airtime
  var jitter = opts.jitter;                                    // vary frame time like different refresh rates
  var frames = 0, maxFrames = Math.round(opts.minutes * 60 * 60);
  var stats = { deaths: 0, kinds: {}, maxScore: 0, jumps: 0, details: null };
  var dinoL = function () { return P.x + 8; };
  var dinoR = function () { return P.x + 40; };

  function hitSpan(ob) {
    var bs = ob.localBoxes(), lo = 1e9, hi = -1e9;
    for (var i = 0; i < bs.length; i++) { lo = Math.min(lo, bs[i].x); hi = Math.max(hi, bs[i].x + bs[i].w); }
    return { lo: lo, hi: hi };
  }

  function decide() {
    var obs = g.obstacles.active.slice().sort(function (a, b) { return a.x - b.x; });
    // first obstacle not yet fully passed
    var cur = null, next = null;
    for (var i = 0; i < obs.length; i++) {
      var s = hitSpan(obs[i]);
      if (obs[i].x + s.hi > dinoL()) { if (!cur) cur = obs[i]; else if (!next) next = obs[i]; }
    }
    var wantDuck = false;
    if (cur) {
      var sp = hitSpan(cur), v = g.speed + cur.speedBonus;
      var tc = (cur.x + sp.lo - dinoR()) / v;                         // time until contact
      var tLeave = (cur.x + sp.hi - dinoL()) / v;                     // time until fully past
      var span = (cur.x + sp.hi) - (cur.x + sp.lo) + (dinoR() - dinoL());
      if (cur.category === 'jump') {
        var tCenter = tc + span / (2 * v);
        if (P.grounded && tCenter <= AIR / 2 + 0.005 && tLeave > 0) {
          if (P.jump()) { P.setJumpHeld(true); stats.jumps++; }
        }
        if (!P.grounded && tLeave <= 0.0) { wantDuck = true; }       // cleared: drop quickly
      } else if (cur.category === 'duck') {
        if (tc < 0.3 || !P.grounded) wantDuck = true;
        if (tLeave < -0.02 && P.grounded) wantDuck = false;
      } else { // avoid: never be airborne at contact
        if (!P.grounded) wantDuck = true;
      }
    }
    if (!cur && !P.grounded) wantDuck = true;
    // if next obstacle needs a jump soon and we're ducking on the ground, stand up
    if (wantDuck && P.grounded && cur && cur.category === 'jump') wantDuck = false;
    if (P.grounded && next && next.category === 'jump' && cur && cur.category === 'duck') {
      var sp2 = hitSpan(cur), v2 = g.speed + cur.speedBonus;
      if ((cur.x + sp2.hi - dinoL()) / v2 < 0.0) wantDuck = false;
    }
    g.pressDuck(wantDuck);
  }

  var t0 = 0;
  while (frames < maxFrames) {
    var dt = jitter ? (1 / 144 + rng() * (1 / 40 - 1 / 144)) : 1 / 60;
    decide();
    g.advance(dt);
    frames++;
    if (g.score > stats.maxScore) stats.maxScore = g.score;
    if (g.state === 'over') {
      stats.deaths++;
      var key = '?';
      var hit = null;
      var obs = g.obstacles.active;
      for (var i = 0; i < obs.length; i++) if (obs[i].x < P.x + 60 && obs[i].x + obs[i].w > P.x) hit = obs[i];
      if (hit) key = hit.kind + (hit.heightKey ? ':' + hit.heightKey : '') + 'x' + hit.count;
      stats.kinds[key] = (stats.kinds[key] || 0) + 1;
      if (!stats.details) {
        stats.details = {
          score: Math.round(g.score), speed: Math.round(g.speed), hit: key,
          dinoHeight: Math.round(P.height), state: P.state,
          prev: g.obstacles.lastSpawn,
          obs: obs.map(function (o) { return { kind: o.kind, x: Math.round(o.x), h: o.heightKey, c: o.count, cat: o.category }; })
        };
      }
      g.restart(); g.score = 0;
    }
  }
  stats.frames = frames;
  stats.seconds = Math.round(frames / 60);
  stats.finalSpeed = Math.round(g.speed);
  return stats;
};
