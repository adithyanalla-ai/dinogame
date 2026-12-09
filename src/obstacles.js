/*
 * obstacles.js — obstacle shapes, object pooling and the procedural spawner.
 *
 * Spawning is "controlled randomness":
 *   • WHAT spawns depends on the score tier (cacti first, pterodactyls from 400,
 *     low pterodactyls and big clusters later).
 *   • HOW BIG a cactus cluster may be is limited by physics: a cluster is only
 *     allowed if a fully-held jump keeps the dinosaur above it for long enough at
 *     the current speed (see maxClusterCount).
 *   • HOW FAR APART obstacles are is measured in seconds of travel, not pixels, so the
 *     player always has the same reaction time whatever the speed. Awkward pairs
 *     (e.g. jump over a cactus, then a high pterodactyl that punishes jumping)
 *     get an extra-long gap so the dinosaur can always land and react.
 */
import Config from './config.js';
import Player from './player.js';


var O = Config.OBSTACLES;
var PL = Config.PLAYER;

var CACTUS = {
  cactusSmall: {
    w: 18, h: 36,
    boxes: [
      { x: 7, y: 1, w: 4, h: 35 },   // trunk
      { x: 1, y: 9, w: 6, h: 11 },   // left arm
      { x: 12, y: 5, w: 5, h: 11 }   // right arm
    ]
  },
  cactusLarge: {
    w: 26, h: 50,
    boxes: [
      { x: 9, y: 1, w: 8, h: 49 },   // trunk
      { x: 1, y: 15, w: 6, h: 16 },  // left arm
      { x: 19, y: 7, w: 6, h: 21 }   // right arm
    ]
  }
};

var PTERO = {
  w: 46, h: 40,
  boxes: [
    [ { x: 6, y: 16, w: 36, h: 10 }, { x: 28, y: 4, w: 14, h: 12 } ],   // wings up
    [ { x: 6, y: 16, w: 36, h: 10 }, { x: 26, y: 26, w: 16, h: 10 } ]   // wings down
  ]
};

// clusters: precompute the hit boxes of 1..3 cacti standing side by side
var clusterCache = {};
function clusterBoxes(kind, n) {
  var key = kind + n;
  if (clusterCache[key]) return clusterCache[key];
  var def = CACTUS[kind], out = [];
  for (var i = 0; i < n; i++) {
    var ox = i * (def.w + O.clusterGap);
    for (var j = 0; j < def.boxes.length; j++) {
      var b = def.boxes[j];
      out.push({ x: ox + b.x, y: b.y, w: b.w, h: b.h });
    }
  }
  return (clusterCache[key] = out);
}
function clusterWidth(kind, n) { return n * CACTUS[kind].w + (n - 1) * O.clusterGap; }

/** Horizontal extent (px) of the hit boxes of a cluster. */
function clusterHitSpan(kind, n) {
  var bs = clusterBoxes(kind, n), lo = 1e9, hi = -1e9;
  for (var i = 0; i < bs.length; i++) { lo = Math.min(lo, bs[i].x); hi = Math.max(hi, bs[i].x + bs[i].w); }
  return hi - lo;
}

// The dinosaur's horizontal hit extent (standing)
var PLAYER_HIT_W = (function () {
  var lo = 1e9, hi = -1e9;
  Player.BOXES.stand.forEach(function (b) { lo = Math.min(lo, b.x); hi = Math.max(hi, b.x + b.w); });
  return hi - lo;
})();

/** Seconds a fully-held jump keeps the dinosaur's feet above height h. */
function airTimeAbove(h) {
  var disc = PL.jumpVelocity * PL.jumpVelocity - 2 * PL.gravity * h;
  return disc <= 0 ? 0 : 2 * Math.sqrt(disc) / PL.gravity;
}

/** Largest cluster (1..3) that can still be jumped at `speed`. */
function maxClusterCount(kind, speed) {
  var h = CACTUS[kind].h;
  var window = airTimeAbove(h) * speed * O.safetyFactor;
  for (var n = 3; n > 1; n--) {
    if (clusterHitSpan(kind, n) + PLAYER_HIT_W <= window) return n;
  }
  return 1;
}

function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
function lerp(a, b, t) { return a + (b - a) * t; }

// ------------------------------------------------------------------ Obstacle
function Obstacle() {
  this.active = false;
  this.kind = 'cactusSmall';
  this.count = 1;
  this.heightKey = '';
  this.category = 'jump';
  this.x = 0; this.y = 0; this.w = 0; this.h = 0;
  this.speedBonus = 0;
  this.frame = 0;
  this.animT = 0;
  this.passed = false;        // the dinosaur has fully gone past it (used for audio reactions)
  this.minSep = Infinity;     // smallest vertical gap seen while overlapping the dinosaur horizontally
}

/** (Re)initialise a pooled obstacle from a spec {kind, count, heightKey, speedBonus}. */
Obstacle.prototype.init = function (spec, x) {
  this.active = true;
  this.kind = spec.kind;
  this.count = spec.count || 1;
  this.heightKey = spec.heightKey || '';
  this.speedBonus = spec.speedBonus || 0;
  this.frame = 0;
  this.animT = 0;
  this.passed = false;
  this.minSep = Infinity;
  this.x = x;
  if (this.kind === 'ptero') {
    this.w = PTERO.w; this.h = PTERO.h;
    this.y = Config.GROUND_Y - O.pteroBottom[this.heightKey] - PTERO.h;
    this.category = this.heightKey === 'high' ? 'avoid' : this.heightKey === 'mid' ? 'duck' : 'jump';
  } else {
    var def = CACTUS[this.kind];
    this.w = clusterWidth(this.kind, this.count);
    this.h = def.h;
    this.y = Config.GROUND_Y - def.h;
    this.category = 'jump';
  }
  return this;
};

Obstacle.prototype.update = function (dt, speed) {
  this.x -= (speed + this.speedBonus) * dt;
  if (this.kind === 'ptero') {
    this.animT += dt;
    if (this.animT >= O.pteroFlapTime) { this.animT -= O.pteroFlapTime; this.frame ^= 1; }
  }
};

Obstacle.prototype.localBoxes = function () {
  return this.kind === 'ptero' ? PTERO.boxes[this.frame] : clusterBoxes(this.kind, this.count);
};

// ------------------------------------------------------------------ Manager
function ObstacleManager(rng) {
  this.rng = rng || Math.random;
  this.pool = [];
  this.active = [];
  this.gapRemaining = 0;
  this.lastCategory = null;
  this.flyingStreak = 0;
  this._queued = null;
  this.lastSpawn = null;      // for tests / debugging
}

ObstacleManager.prototype.reset = function (speed) {
  for (var i = 0; i < this.active.length; i++) { this.active[i].active = false; this.pool.push(this.active[i]); }
  this.active.length = 0;
  this.gapRemaining = O.firstDelay * (speed || Config.SPEED.start);
  this.lastCategory = null;
  this.flyingStreak = 0;
  this._queued = null;
  this.lastSpawn = null;
};

/** How likely a pterodactyl is at this score: 0 before 400, then a slow ramp. */
ObstacleManager.pteroChance = function (score) {
  if (score < 400) return 0;
  return lerp(0.08, 0.34, clamp((score - 400) / 1300, 0, 1));
};

ObstacleManager.prototype._pick = function (weights) {
  var total = 0, i;
  for (i = 0; i < weights.length; i++) total += weights[i][1];
  var r = this.rng() * total;
  for (i = 0; i < weights.length; i++) { r -= weights[i][1]; if (r <= 0) return weights[i][0]; }
  return weights[weights.length - 1][0];
};

/** Decide the next obstacle for the current score/speed. */
ObstacleManager.prototype.chooseSpec = function (score, speed) {
  var spec = { kind: 'cactusSmall', count: 1, heightKey: '', speedBonus: 0 };

  var wantFlying = this.rng() < ObstacleManager.pteroChance(score) && this.flyingStreak < 2;
  if (wantFlying) {
    spec.kind = 'ptero';
    spec.speedBonus = this.rng() < 0.5 ? O.pteroSpeedBonus : 0;
    if (score < 700) {
      spec.heightKey = this._pick([['mid', 0.5], ['high', 0.5]]);
    } else {
      spec.heightKey = this._pick([['low', 0.25], ['mid', 0.4], ['high', 0.35]]);
    }
    return spec;
  }

  // ground obstacle
  var large = score < 100 ? this.rng() < 0.4 : this.rng() < 0.45;
  spec.kind = large ? 'cactusLarge' : 'cactusSmall';
  var cap = 1;
  if (score >= 100) cap = maxClusterCount(spec.kind, speed);
  if (spec.kind === 'cactusLarge' && score < 700) cap = Math.min(cap, 2);
  if (cap === 1) spec.count = 1;
  else if (cap === 2) spec.count = this._pick([[1, 0.6], [2, 0.4]]);
  else spec.count = this._pick([[1, 0.4], [2, 0.32], [3, 0.28]]);
  return spec;
};

/** Minimum travel time (s) between the previous obstacle's tail and the next one's head. */
ObstacleManager.prototype.gapSeconds = function (prevCat, nextCat, score) {
  var d = clamp(score / Config.SPEED.fullSpeedScore, 0, 1);
  var lo = lerp(O.gapMin[0], O.gapMin[1], d);
  var hi = lerp(O.gapMax[0], O.gapMax[1], d);
  var t = lo + this.rng() * (hi - lo);
  var min = O.anyPair;
  if (prevCat === 'jump' && nextCat === 'avoid') min = O.afterJumpBeforeAvoid;
  else if (prevCat === 'jump' && nextCat === 'duck') min = O.afterJumpBeforeDuck;
  else if (prevCat === 'duck' && nextCat === 'jump') min = O.afterDuckBeforeJump;
  else if (prevCat === 'avoid' && nextCat === 'jump') min = O.afterDuckBeforeJump;
  return Math.max(t, min);
};

ObstacleManager.prototype._acquire = function () {
  return this.pool.pop() || new Obstacle();
};

ObstacleManager.prototype.update = function (dt, speed, score) {
  var i, ob;
  for (i = this.active.length - 1; i >= 0; i--) {
    ob = this.active[i];
    ob.update(dt, speed);
    if (ob.x + ob.w < -20) {
      ob.active = false;
      this.active.splice(i, 1);
      this.pool.push(ob);
    }
  }
  this.gapRemaining -= speed * dt;
  if (this.gapRemaining <= 0) this.spawn(score, speed);
};

/**
 * Spawn the obstacle that was queued when the previous one appeared (or a single small
 * cactus for the very first one), then roll the NEXT obstacle and the gap before it.
 * The gap depends on both obstacles' categories, which is why the next one is rolled early.
 */
ObstacleManager.prototype.spawn = function (score, speed) {
  var spec = this._queued || { kind: 'cactusSmall', count: 1, heightKey: '', speedBonus: 0 };
  this._queued = null;
  // the queued spec was rolled a moment ago for a slightly lower score/speed: re-validate it
  if (spec.kind !== 'ptero') spec.count = Math.min(spec.count, score < 100 ? 1 : maxClusterCount(spec.kind, speed));

  var ob = this._acquire().init(spec, O.spawnX);
  this.active.push(ob);
  this.flyingStreak = ob.kind === 'ptero' ? this.flyingStreak + 1 : 0;

  var next = this.chooseSpec(score, speed);
  var nextCat = next.kind === 'ptero'
    ? (next.heightKey === 'high' ? 'avoid' : next.heightKey === 'mid' ? 'duck' : 'jump')
    : 'jump';
  this._queued = next;

  var gapT = this.gapSeconds(ob.category, nextCat, score);
  var gapPx = gapT * speed * 1.03;
  if (next.kind === 'ptero' && next.speedBonus && ob.kind !== 'ptero') {
    // a faster pterodactyl closes the gap while it flies towards the dinosaur
    gapPx += next.speedBonus * ((O.spawnX - Config.PLAYER.x) / Math.max(speed, 1));
  }
  this.gapRemaining = ob.w + gapPx;
  this.lastCategory = ob.category;
  this.lastSpawn = { kind: ob.kind, count: ob.count, heightKey: ob.heightKey, category: ob.category, gapSeconds: gapT, score: score, speed: speed };
  return ob;
};

/**
 * Audio-reaction bookkeeping (no effect on gameplay). While an obstacle overlaps the dinosaur
 * horizontally we remember the smallest vertical gap; once the obstacle is behind the dinosaur
 * `onPassed(obstacle, nearMiss)` fires exactly once. A near miss is a clearance of 0-NEAR_MISS_PX.
 */
ObstacleManager.NEAR_MISS_PX = 6;
ObstacleManager.prototype.track = function (player, onPassed) {
  var pboxes = player.getBoxes();
  var pl = player.x;
  for (var i = 0; i < this.active.length; i++) {
    var ob = this.active[i];
    if (ob.passed) continue;
    if (ob.x + ob.w < pl) {
      ob.passed = true;
      if (onPassed) onPassed(ob, ob.minSep >= 0 && ob.minSep <= ObstacleManager.NEAR_MISS_PX);
      continue;
    }
    if (ob.x > pl + 60) continue;
    var lb = ob.localBoxes();
    for (var a = 0; a < pboxes.length; a++) {
      var p = pboxes[a];
      for (var b = 0; b < lb.length; b++) {
        var o = lb[b], ox = ob.x + o.x, oy = ob.y + o.y;
        if (p.x < ox + o.w && p.x + p.w > ox) {
          var sep = Math.max(p.y - (oy + o.h), oy - (p.y + p.h));
          if (sep < ob.minSep) ob.minSep = sep;
        }
      }
    }
  }
};

/** First obstacle that overlaps any of the player's boxes, or null. */
ObstacleManager.prototype.checkCollision = function (player) {
  var pboxes = player.getBoxes();
  var size = player.size();
  var pl = player.x, pr = player.x + size.w;
  for (var i = 0; i < this.active.length; i++) {
    var ob = this.active[i];
    if (ob.x > pr || ob.x + ob.w < pl) continue;       // broad phase
    var lb = ob.localBoxes();
    for (var a = 0; a < pboxes.length; a++) {
      var p = pboxes[a];
      for (var b = 0; b < lb.length; b++) {
        var o = lb[b];
        var ox = ob.x + o.x, oy = ob.y + o.y;
        if (p.x < ox + o.w && p.x + p.w > ox && p.y < oy + o.h && p.y + p.h > oy) return ob;
      }
    }
  }
  return null;
};

ObstacleManager.CACTUS = CACTUS;
ObstacleManager.PTERO = PTERO;
ObstacleManager.maxClusterCount = maxClusterCount;
ObstacleManager.airTimeAbove = airTimeAbove;
ObstacleManager.PLAYER_HIT_W = PLAYER_HIT_W;
ObstacleManager.Obstacle = Obstacle;

export default ObstacleManager;
