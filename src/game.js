/*
 * game.js — game loop, input, rendering, UI glue.
 *
 * Rendering model: everything is drawn into a fixed 600x150 off-screen buffer with
 * integer coordinates (crisp 1:1 pixels), then that buffer is blitted to the visible
 * canvas with image smoothing disabled. The visible canvas is sized for the screen
 * and devicePixelRatio, but physics only ever see the logical 600x150 world, so the
 * game plays identically on a phone, a laptop and a 4K monitor.
 *
 * Time model: requestAnimationFrame gives a delta time which is chopped into
 * sub-steps of at most 1/120 s, so jump height and collisions do not depend on
 * the display's refresh rate.
 */
import Config from './config.js';
import Sprites from './sprites.js';
import Player from './player.js';
import Obstacles from './obstacles.js';
import { NullAudio } from './audio/audio-manager.js';

const global = window;
var C = Config;



var W = C.WIDTH, H = C.HEIGHT, GY = C.GROUND_Y;
var STEP = 1 / 120;
var RESTART_GUARD_S = 0.25;          // seconds after the collision before a restart is accepted
var TILE_W = 300;
var BUCKETS = 16;

// ------------------------------------------------------------------ colour helpers
function hexToRgb(h) {
  return [parseInt(h.substr(1, 2), 16), parseInt(h.substr(3, 2), 16), parseInt(h.substr(5, 2), 16)];
}
function mixRgb(a, b, t) {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}
function rgbStr(c) {
  function h(v) { v = Math.round(v); return (v < 16 ? '0' : '') + v.toString(16); }
  return '#' + h(c[0]) + h(c[1]) + h(c[2]);
}
var PALETTE = (function () {
  var dBg = hexToRgb(C.COLORS.dayBg), nBg = hexToRgb(C.COLORS.nightBg);
  var dFg = hexToRgb(C.COLORS.dayFg), nFg = hexToRgb(C.COLORS.nightFg);
  var out = [];
  for (var i = 0; i <= BUCKETS; i++) {
    var t = i / BUCKETS, bg = mixRgb(dBg, nBg, t), fg = mixRgb(dFg, nFg, t);
    out.push({ bg: rgbStr(bg), fg: rgbStr(fg), hi: rgbStr(mixRgb(fg, bg, 0.25)) });
  }
  return out;
})();

function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
function even(n) { return n - (n % 2); }
function pad(n, len) { var s = String(n); while (s.length < len) s = '0' + s; return s; }

function isNight(score) {
  var D = C.DAYNIGHT;
  if (score < D.firstNightScore) return false;
  return ((score - D.firstNightScore) % (D.nightLength + D.dayLength)) < D.nightLength;
}

/** Score at which the next night begins (lets the audio system pre-load the night track). */
function nextNightScore(score) {
  var D = C.DAYNIGHT, cycle = D.nightLength + D.dayLength;
  if (score < D.firstNightScore) return D.firstNightScore;
  return D.firstNightScore + (Math.floor((score - D.firstNightScore) / cycle) + 1) * cycle;
}

// ====================================================================== Game
function Game(opts) {
  opts = opts || {};
  this.canvas = opts.canvas;
  this.wrap = opts.wrap || (this.canvas && this.canvas.parentNode);   // sizes the canvas
  this.area = opts.area || this.wrap;                                  // receives pointer input
  this.rng = opts.rng || Math.random;
  this.audio = opts.audio || new NullAudio();       // audio-manager.js — the game only reports events to it
  this.headless = !this.canvas;

  // off-screen logical buffer
  this.buf = document.createElement('canvas');
  this.buf.width = W; this.buf.height = H;
  this.b = this.buf.getContext('2d');
  this.b.imageSmoothingEnabled = false;
  this.ctx = this.canvas ? this.canvas.getContext('2d') : null;

  this.player = new Player();
  this.obstacles = new Obstacles(this.rng);
  this.reducedMotion = false;
  this.touchMode = false;

  this.state = 'ready';
  this.speed = C.SPEED.start;
  this.distance = 0;
  this.score = 0;
  this.lastMilestone = 0;
  this.high = this._loadHigh();
  this.highScoreAtRunStart = this.high;     // fixed at the start of each run; the record is compared against this
  this.hasBrokenHighScore = false;
  this.hasPlayedHighScoreAudio = false;
  this.collisionType = null;                // 'cactus' | 'flying_enemy' | null
  this.currentRunId = 0;
  this.hiFlash = 0;
  this.hiMsg = 0;
  this.nightFactor = 0;
  this.nightTarget = 0;
  this.time = 0;
  this.scoreFlash = 0;
  this.hitFlash = 0;
  this.overTime = 0;
  this.dustTimer = 0;
  this.pausedBy = '';
  this.downHeld = false;   // is the Down key / button physically held?

  this.groundOffset = 0;
  this.tiles = [this._makeTile(), this._makeTile(), this._makeTile()];
  this.clouds = [];
  this.stars = [];
  this.moonX = 430;
  this.particles = [];
  for (var i = 0; i < C.PARTICLES.max; i++) this.particles.push({ a: false, x: 0, y: 0, vx: 0, vy: 0, life: 0, size: 2 });

  this._initScenery();

  var self = this;
  this._wasDuck = false;
  this.player.onJump = function () { self._burst(3, 0.3); };
  this.player.onLand = function (dead) { if (!dead) self._burst(4, 0.5); };

  this._raf = 0;
  this._last = 0;
  this._listeners = [];
  this._pointers = {};
  this.ui = {};
  this._frame = this._frame.bind(this);
}

// ------------------------------------------------------------------ persistence
Game.prototype._loadHigh = function () {
  try {
    var v = parseInt(global.localStorage.getItem(C.STORAGE.highScore), 10);
    return isFinite(v) && v > 0 ? Math.min(v, C.SCORE.maxDisplay) : 0;
  } catch (e) { return 0; }
};
Game.prototype._saveHigh = function () {
  var s = Math.floor(this.score);
  if (s > this.high) {
    this.high = Math.min(s, C.SCORE.maxDisplay);
    try { global.localStorage.setItem(C.STORAGE.highScore, String(this.high)); } catch (e) { /* storage unavailable */ }
  }
};

// ------------------------------------------------------------------ scenery
Game.prototype._makeTile = function () {
  var rng = this.rng, i, tile = { breaks: [], dashes: [], pebbles: [] };
  var nb = 1 + ((rng() * 2) | 0), cur = 24;
  for (i = 0; i < nb; i++) {
    var bx = even(cur + ((rng() * 90) | 0)), bw = 4 + even((rng() * 8) | 0);
    if (bx + bw > TILE_W - 20) break;
    tile.breaks.push({ x: bx, w: bw });
    cur = bx + bw + 40;
  }
  for (i = 0; i < 16; i++) {
    tile.dashes.push({ x: even((rng() * TILE_W) | 0), y: GY + 4 + even((rng() * 8) | 0), w: 2 + 2 * ((rng() * 3) | 0) });
  }
  for (i = 0; i < 3; i++) {
    tile.pebbles.push({ x: even(20 + ((rng() * (TILE_W - 40)) | 0)), w: rng() < 0.5 ? 2 : 4, h: rng() < 0.7 ? 2 : 4 });
  }
  return tile;
};

Game.prototype._initScenery = function () {
  var i;
  this.clouds.length = 0;
  for (i = 0; i < 3; i++) this._addCloud(120 + i * 210 + this.rng() * 80);
  this.stars.length = 0;
  for (i = 0; i < 9; i++) {
    this.stars.push({ x: this.rng() * W, y: 28 + this.rng() * 52, big: this.rng() < 0.4, phase: this.rng() * 6 });
  }
};
Game.prototype._addCloud = function (x) {
  this.clouds.push({ x: x, y: 26 + even((this.rng() * 40) | 0) });   // below the scoreboard
};

// ------------------------------------------------------------------ state changes
Game.prototype.setState = function (s) {
  this.state = s;
  this._syncUI();
  var msg = '';
  if (s === 'running') msg = 'Game started';
  else if (s === 'paused') msg = 'Game paused';
  else if (s === 'ready') msg = 'Press space or tap to start';
  else if (s === 'over') msg = 'Game over. Score ' + Math.floor(this.score) + '. High score ' + this.high + '.';
  this._announce(msg);
};

Game.prototype._resetRun = function () {
  this.speed = C.SPEED.start;
  this.distance = 0;
  this.score = 0;
  this.lastMilestone = 0;
  this.scoreFlash = 0;
  this.hitFlash = 0;
  this.overTime = 0;
  this.nightTarget = 0;
  // ---- per-run record keeping: read the saved record FRESH, freeze it, reset every flag
  this.high = Math.max(this.high, this._loadHigh());
  this.highScoreAtRunStart = this.high;
  this.hasBrokenHighScore = false;
  this.hasPlayedHighScoreAudio = false;
  this.collisionType = null;
  this.currentRunId++;
  this.hiFlash = 0;
  this.hiMsg = 0;
  this.player.reset();
  this.player.setDuck(this.downHeld);
  this.obstacles.reset(this.speed);
  for (var i = 0; i < this.particles.length; i++) this.particles[i].a = false;
};

/** Start from the ready screen. */
Game.prototype.start = function () {
  this._resetRun();
  this.setState('running');
  this.audio.beginRun(this.currentRunId);
};

/** Restart after game over / mid-run. */
Game.prototype.restart = function () {
  this._resetRun();
  this.setState('running');
  this.audio.beginRun(this.currentRunId);       // cancels the death dialogue + every pending callback, starts the next Balayya clip
};

Game.prototype.pause = function (by) {
  if (this.state !== 'running') return;
  this._saveHigh();
  this.pausedBy = by || 'user';
  this.player.setJumpHeld(false);
  this.setState('paused');
  this.audio.pauseAudio('game');
};
Game.prototype.resume = function () {
  if (this.state !== 'paused') return;
  this._last = 0;                     // avoid a big time jump
  this.player.setDuck(this.downHeld);
  this.setState('running');
  this.audio.resumeAudio('game');
};
Game.prototype.togglePause = function () {
  if (this.state === 'running') this.pause('user');
  else if (this.state === 'paused') this.resume();
};

Game.prototype.gameOver = function (hit) {
  // 1. decide everything from the state of the run BEFORE anything is reset or saved
  this.collisionType = hit && hit.kind === 'ptero' ? 'flying_enemy' : 'cactus';
  if (!this.hasBrokenHighScore && this.highScoreAtRunStart > 0 && Math.floor(this.score) > this.highScoreAtRunStart) this.hasBrokenHighScore = true;
  var broken = this.hasBrokenHighScore, type = this.collisionType;
  // 2. freeze + reaction + GAME OVER (shown at once)
  this.player.die();
  this.hitFlash = this.reducedMotion ? 0 : 0.12;
  this._saveHigh();
  this.overTime = 0;
  this.setState('over');
  // 3. exactly one death dialogue: Idhentra > Rakesh Master > Sar Sarle (all other audio is cancelled)
  this.audio.handleDeath(type, broken);
};

// ------------------------------------------------------------------ logic
/** Advance the simulation by dt seconds (public so tests can drive it). */
Game.prototype.advance = function (dt) {
  if (!(dt > 0)) return;
  if (dt > 0.1) dt = 0.1;
  var n = Math.ceil(dt / STEP), h = dt / n;
  for (var i = 0; i < n; i++) {
    if (this.state === 'running') this._stepRunning(h);
    else if (this.state === 'ready') { this.player.update(h, this.speed, false); this._ambient(h, C.SPEED.start * 0.1); }
    else if (this.state === 'over') { this.player.update(h, this.speed, false); this.overTime += h; }
  }
  if (this.state !== 'paused') {
    this.time += dt;
    if (this.scoreFlash > 0) this.scoreFlash = Math.max(0, this.scoreFlash - dt);
    if (this.hiFlash > 0) this.hiFlash = Math.max(0, this.hiFlash - dt);
    if (this.hiMsg > 0) this.hiMsg = Math.max(0, this.hiMsg - dt);
    if (this.hitFlash > 0) this.hitFlash = Math.max(0, this.hitFlash - dt);
    this._updateParticles(dt);
  }
};

Game.prototype._stepRunning = function (h) {
  var SP = C.SPEED;
  var target = SP.start + (SP.max - SP.start) * clamp(this.score / SP.fullSpeedScore, 0, 1);
  this.speed += (target - this.speed) * Math.min(1, SP.smoothing * h);
  if (this.speed > SP.max) this.speed = SP.max;

  this.distance += this.speed * h;
  this.score = Math.min(this.distance * C.SCORE.perPixel, C.SCORE.maxDisplay);

  var m = Math.floor(this.score / C.SCORE.milestone);
  if (m > this.lastMilestone) {
    this.lastMilestone = m;
    this.scoreFlash = this.reducedMotion ? 0 : C.SCORE.flashDuration;
  }
  // the moment the record from the START of this run is beaten (first-ever run only sets the baseline)
  var shown = Math.floor(this.score);
  if (!this.hasBrokenHighScore && this.highScoreAtRunStart > 0 && shown > this.highScoreAtRunStart) {
    this.hasBrokenHighScore = true;
    this.hiFlash = this.reducedMotion ? 0 : 1.6;
    this.hiMsg = 2.4;
    if (!this.hasPlayedHighScoreAudio) {
      this.hasPlayedHighScoreAudio = true;
      this.audio.playHighScoreCelebration();
    }
  }
  if (shown > this.high) this._saveHigh();        // persist the new record as it grows

  // day / night
  this.nightTarget = isNight(this.score) ? 1 : 0;
  if (this.reducedMotion) this.nightFactor = this.nightTarget;
  else {
    var rate = h / C.DAYNIGHT.transitionSeconds;
    if (this.nightFactor < this.nightTarget) this.nightFactor = Math.min(this.nightTarget, this.nightFactor + rate);
    else if (this.nightFactor > this.nightTarget) this.nightFactor = Math.max(this.nightTarget, this.nightFactor - rate);
  }

  // ground
  this.groundOffset += this.speed * h;
  if (this.groundOffset >= TILE_W) {
    this.groundOffset -= TILE_W;
    this.tiles.shift();
    this.tiles.push(this._makeTile());
  }
  this._ambient(h, 20 + this.speed * 0.12);

  this.obstacles.update(h, this.speed, this.score);
  this.player.update(h, this.speed, true);


  // running dust
  if (!this.reducedMotion && this.player.grounded) {
    this.dustTimer -= h;
    if (this.dustTimer <= 0) { this.dustTimer = 0.07; this._burst(1, 0.15); }
  }

  var hit = this.obstacles.checkCollision(this.player);
  if (hit) this.gameOver(hit);
};

/** Clouds, stars and moon drift (purely decorative). */
Game.prototype._ambient = function (h, cloudSpeed) {
  var i, c;
  for (i = 0; i < this.clouds.length; i++) this.clouds[i].x -= cloudSpeed * h;
  while (this.clouds.length && this.clouds[0].x < -50) this.clouds.shift();
  var last = this.clouds[this.clouds.length - 1];
  if (!last || last.x < W - 120 - this.rng() * 260) {
    if (!last || this.rng() < h * 2) this._addCloud(W + 10 + this.rng() * 40);
  }
  if (!this.reducedMotion) {
    this.moonX -= 5 * h;
    if (this.moonX < -30) this.moonX = W + 20;
    for (i = 0; i < this.stars.length; i++) {
      c = this.stars[i];
      c.x -= 4 * h;
      if (c.x < -6) c.x = W + 6;
    }
  }
};

// ------------------------------------------------------------------ particles
Game.prototype._burst = function (n, power) {
  if (this.reducedMotion) return;
  for (var k = 0; k < n; k++) {
    var p = null;
    for (var i = 0; i < this.particles.length; i++) if (!this.particles[i].a) { p = this.particles[i]; break; }
    if (!p) return;
    p.a = true;
    p.x = this.player.x + 8 + this.rng() * 14;
    p.y = GY - 2;
    p.vx = -(this.speed * 0.5 + this.rng() * 90 * power);
    p.vy = -(30 + this.rng() * 120 * power);
    p.life = 0.25 + this.rng() * 0.2;
    p.size = this.rng() < 0.5 ? 2 : 4;
  }
};
Game.prototype._updateParticles = function (dt) {
  for (var i = 0; i < this.particles.length; i++) {
    var p = this.particles[i];
    if (!p.a) continue;
    p.life -= dt;
    if (p.life <= 0) { p.a = false; continue; }
    p.vy += 700 * dt;
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    if (p.y > GY - 2) { p.y = GY - 2; p.vy = 0; }
  }
};

// ------------------------------------------------------------------ rendering
Game.prototype._text = function (str, x, y, scale, color) {
  var b = this.b;
  for (var i = 0; i < str.length; i++) {
    b.drawImage(Sprites.glyph(str.charAt(i), scale, color), x + i * 6 * scale, y);
  }
};
Game.prototype._textCentered = function (str, y, scale, color, bg) {
  var w = Sprites.textWidth(str, scale), x = Math.round((W - w) / 2);
  if (bg) {                       // clear a small box so scenery (clouds) never cuts through the words
    this.b.fillStyle = bg;
    this.b.fillRect(x - 4, y - 3, w + 8, 7 * scale + 6);
  }
  this._text(str, x, y, scale, color);
};

Game.prototype.render = function () {
  var b = this.b;
  var bucket = Math.round(this.nightFactor * BUCKETS);
  var pal = PALETTE[bucket];
  var fg = pal.fg, i, j;
  var secondary = C.COLORS.secondary;

  b.fillStyle = pal.bg;
  b.fillRect(0, 0, W, H);

  // ---- stars + moon (fade in with night)
  if (this.nightFactor > 0.02) {
    b.globalAlpha = this.nightFactor;
    for (i = 0; i < this.stars.length; i++) {
      var st = this.stars[i];
      var twinkle = !this.reducedMotion && Math.floor(this.time * 1.3 + st.phase) % 3 === 0;
      var spr = st.big && !twinkle ? 'star' : 'starDot';
      b.drawImage(Sprites.tint(spr, st.big ? fg : secondary), Math.round(st.x), Math.round(st.y));
    }
    b.drawImage(Sprites.tint('moon', fg), Math.round(this.moonX), 28);
    b.globalAlpha = 1;
  }

  // ---- clouds
  b.globalAlpha = 1 - 0.5 * this.nightFactor;
  var cloud = Sprites.tint('cloud', secondary);
  for (i = 0; i < this.clouds.length; i++) b.drawImage(cloud, Math.round(this.clouds[i].x), this.clouds[i].y);
  b.globalAlpha = 1;

  // ---- ground
  var gx = -Math.round(this.groundOffset);
  for (i = 0; i < this.tiles.length; i++) {
    var t = this.tiles[i], x0 = gx + i * TILE_W;
    if (x0 > W || x0 + TILE_W < 0) continue;
    b.fillStyle = fg;
    var cur = 0;
    for (j = 0; j < t.breaks.length; j++) {
      var br = t.breaks[j];
      if (br.x > cur) b.fillRect(x0 + cur, GY, br.x - cur, C.GROUND_THICKNESS);
      cur = br.x + br.w;
    }
    b.fillRect(x0 + cur, GY, TILE_W - cur, C.GROUND_THICKNESS);
    b.fillStyle = secondary;
    for (j = 0; j < t.dashes.length; j++) b.fillRect(x0 + t.dashes[j].x, t.dashes[j].y, t.dashes[j].w, 2);
    for (j = 0; j < t.pebbles.length; j++) b.fillRect(x0 + t.pebbles[j].x, GY - t.pebbles[j].h, t.pebbles[j].w, t.pebbles[j].h);
  }

  // ---- obstacles
  var obs = this.obstacles.active;
  for (i = 0; i < obs.length; i++) {
    var o = obs[i], ox = Math.round(o.x), oy = Math.round(o.y);
    if (o.kind === 'ptero') {
      b.drawImage(Sprites.tint(o.frame ? 'pteroDown' : 'pteroUp', fg), ox, oy);
    } else {
      var img = Sprites.tint(o.kind, fg), pw = Obstacles.CACTUS[o.kind].w;
      for (j = 0; j < o.count; j++) b.drawImage(img, ox + j * (pw + C.OBSTACLES.clusterGap), oy);
    }
  }

  // ---- dino
  var p = this.player;
  b.drawImage(Sprites.tint(p.spriteName(), fg), Math.round(p.x), Math.round(p.top()));

  // ---- dust
  b.fillStyle = secondary;
  for (i = 0; i < this.particles.length; i++) {
    var q = this.particles[i];
    if (q.a) b.fillRect(even(Math.round(q.x)), even(Math.round(q.y)), q.size, 2);
  }

  // ---- scoreboard (top-right): HI 002005 001334
  var digits = C.SCORE.digits;
  var curStr = pad(Math.floor(this.score), digits);
  var hi = pad(this.high, digits);
  var cell = 12, total = (3 + digits + 1 + digits) * cell - 2, sx = W - 12 - total;
  var hiHidden = this.hiFlash > 0 && Math.floor((1.6 - this.hiFlash) / 0.14) % 2 === 1;
  if (!hiHidden) this._text('HI ' + hi, sx, 8, 2, this.hiFlash > 0 ? fg : pal.hi);
  var blinkHidden = this.scoreFlash > 0 && Math.floor((C.SCORE.flashDuration - this.scoreFlash) / C.SCORE.flashRate) % 2 === 1;
  if (!blinkHidden) this._text(curStr, sx + (3 + digits + 1) * cell, 8, 2, fg);

  // ---- overlays
  var s = this.state;
  if (s === 'ready') {
    this._textCentered('PRESS SPACE OR TAP TO START', 44, 2, fg, pal.bg);
    this._textCentered(this.touchMode ? 'TAP TO JUMP   SWIPE DOWN TO DUCK' : 'SPACE OR UP TO JUMP   DOWN TO DUCK', 70, 1, pal.hi, pal.bg);
    if (!this.touchMode) this._textCentered('P PAUSE   M SOUND   R RESTART   F FULLSCREEN', 82, 1, pal.hi, pal.bg);
  } else if (s === 'paused') {
    this._textCentered('PAUSED', 38, 3, fg, pal.bg);
    this._textCentered(this.touchMode ? 'TAP TO RESUME' : 'PRESS P OR ESC TO RESUME', 74, 2, fg, pal.bg);
  } else if (s === 'running' && this.hiMsg > 0) {
    this._textCentered('NEW HIGH SCORE', 30, 1, pal.hi, pal.bg);
  } else if (s === 'over') {
    // GAME OVER, final score, high score, restart icon — shown at the moment of the collision
    this._textCentered('G A M E  O V E R', 36, 3, fg, pal.bg);
    this._textCentered('SCORE ' + curStr + '   HIGH ' + pad(Math.max(this.high, Math.floor(this.score)), digits), 62, 1, fg, pal.bg);
    b.drawImage(Sprites.tint('restart', fg), Math.round((W - 36) / 2), 76);
    this._textCentered(this.touchMode ? 'TAP TO RESTART' : 'SPACE OR R TO RESTART', 118, 1, pal.hi, pal.bg);
    if (this.hasBrokenHighScore) this._textCentered('NEW HIGH SCORE', 20, 1, pal.hi, pal.bg);
  }

  // ---- hit flash
  if (this.hitFlash > 0) {
    b.globalAlpha = Math.min(0.3, this.hitFlash * 3);
    b.fillStyle = fg;
    b.fillRect(0, 0, W, H);
    b.globalAlpha = 1;
  }

  // ---- blit to the visible canvas (nearest-neighbour => sharp pixels)
  if (this.ctx) {
    var c = this.ctx;
    c.imageSmoothingEnabled = false;
    c.drawImage(this.buf, 0, 0, W, H, 0, 0, this.canvas.width, this.canvas.height);
  }
  this._syncTheme(bucket);
};

/** A restart is accepted a quarter of a second after the collision (a mashed Space cannot skip GAME OVER by accident);
 *  it does NOT wait for the death dialogue to finish. */
Game.prototype._canRestart = function () {
  return this.overTime > RESTART_GUARD_S;
};

// ------------------------------------------------------------------ DOM / UI glue
Game.prototype._syncTheme = function (bucket) {
  if (bucket === this._themeBucket) return;
  this._themeBucket = bucket;
  var pal = PALETTE[bucket], root = global.document.documentElement;
  root.style.setProperty('--bg', pal.bg);
  root.style.setProperty('--fg', pal.fg);
  root.style.setProperty('--hi', pal.hi);
  var meta = global.document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', pal.bg);
};

Game.prototype._announce = function (msg) {
  if (this.ui.status && msg) this.ui.status.textContent = msg;
};

Game.prototype._syncUI = function () {
  var u = this.ui;
  if (!u.pause) return;
  var paused = this.state === 'paused';
  u.pause.setAttribute('aria-pressed', paused ? 'true' : 'false');
  u.pause.setAttribute('aria-label', paused ? 'Resume game' : 'Pause game');
  u.pause.title = paused ? 'Resume (P)' : 'Pause (P)';
  u.pause.classList.toggle('is-active', paused);
  u.pause.disabled = this.state === 'ready' || this.state === 'over';
  global.document.body.setAttribute('data-state', this.state);
};

Game.prototype._syncMuteUI = function () {
  var m = this.ui.mute;
  if (!m) return;
  m.setAttribute('aria-pressed', this.audio.muted ? 'true' : 'false');
  m.setAttribute('aria-label', this.audio.muted ? 'Sound off, turn sound on' : 'Sound on, turn sound off');
  m.title = this.audio.muted ? 'Sound off (M)' : 'Sound on (M)';
  m.classList.toggle('is-off', this.audio.muted);
};

/** Size the visible canvas for the available space and the device pixel ratio. */
Game.prototype.resize = function () {
  if (!this.canvas) return;
  var dpr = global.devicePixelRatio || 1;
  var avail = this.wrap.clientWidth || W;
  var cssW = Math.max(240, Math.min(avail, 1800));
  var s = (cssW * dpr) / W;
  if (s >= 1) {                       // prefer whole-number scaling => perfectly even pixels
    var si = Math.floor(s);
    if (s / si < 1.3) s = si;
  }
  var cw = Math.round(W * s), ch = Math.round(H * s);
  if (this.canvas.width !== cw || this.canvas.height !== ch) {
    this.canvas.width = cw;
    this.canvas.height = ch;
  }
  this.canvas.style.width = (cw / dpr) + 'px';
  this.canvas.style.height = (ch / dpr) + 'px';
  this.render();
};

// ------------------------------------------------------------------ input actions
Game.prototype.pressJump = function () {
  this.audio.unlock();
  var s = this.state;
  if (s === 'ready') { this.start(); this.player.jump(); }
  else if (s === 'running') { this.player.jump(); this.player.setJumpHeld(true); }
  else if (s === 'paused') this.resume();
  else if (s === 'over' && this._canRestart()) this.restart();
};
Game.prototype.releaseJump = function () { this.player.setJumpHeld(false); };
Game.prototype.pressDuck = function (down) {
  if (down) this.audio.unlock();
  this.downHeld = down;
  if (this.state === 'paused' || this.state === 'over') { this.player.setDuck(false); return; }
  this.player.setDuck(down);
};
Game.prototype.requestRestart = function () {
  this.audio.unlock();
  if (this.state === 'paused') return;
  this.restart();
};
Game.prototype.toggleMute = function () {
  this.audio.unlock();
  this.audio.toggleMute();
  this._syncMuteUI();
  this._announce(this.audio.muted ? 'Sound off' : 'Sound on');
};
Game.prototype.toggleFullscreen = function () {
  var d = global.document, el = d.documentElement;
  var isFs = d.fullscreenElement || d.webkitFullscreenElement;
  try {
    if (isFs) (d.exitFullscreen || d.webkitExitFullscreen).call(d);
    else (el.requestFullscreen || el.webkitRequestFullscreen).call(el);
  } catch (e) { /* not allowed */ }
};

// ------------------------------------------------------------------ bootstrap / events
Game.prototype._on = function (target, type, fn, opts) {
  target.addEventListener(type, fn, opts);
  this._listeners.push([target, type, fn, opts]);
};

Game.prototype.bindInput = function () {
  var self = this, d = global.document, w = global;
  var KEYS = { Space: 1, ArrowUp: 1, ArrowDown: 1 };

  this._on(w, 'keydown', function (e) {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    // on the volume slider keep the arrows / Home / End / Page keys for the slider itself
    if (e.target && e.target.closest && e.target.closest('.vol') && /^(Arrow(Left|Right)|Home|End|Page\w+|Tab)$/.test(e.code)) return;
    var code = e.code;
    if (KEYS[code]) e.preventDefault();
    self.touchMode = false;
    switch (code) {
      case 'Space': case 'ArrowUp':
        if (!e.repeat) self.pressJump(); break;
      case 'ArrowDown': self.pressDuck(true); break;
      case 'KeyP': case 'Escape': if (!e.repeat) self.togglePause(); break;
      case 'KeyR': if (!e.repeat) self.requestRestart(); break;
      case 'KeyM': if (!e.repeat) self.toggleMute(); break;
      case 'KeyF': if (!e.repeat) self.toggleFullscreen(); break;
    }
  });
  this._on(w, 'keyup', function (e) {
    var code = e.code;
    if (KEYS[code]) e.preventDefault();
    if (code === 'Space' || code === 'ArrowUp') self.releaseJump();
    else if (code === 'ArrowDown') self.pressDuck(false);
  });

  // ---- pointer (mouse / touch / pen) on the game area
  var area = this.area, SWIPE = 10, DECIDE_MS = 70;

  function pointerDown(e) {
    if (e.button != null && e.button > 0) return;
    if (e.target.closest && e.target.closest('button, .vol')) return;
    e.preventDefault();
    self.touchMode = e.pointerType === 'touch';
    self.audio.unlock();
    try { area.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
    if (self.state !== 'running') {            // ready / paused / over: a plain tap
      self.pressJump();
      self._pointers[e.pointerId] = { mode: 'jump', y0: e.clientY, decided: true };
      return;
    }
    var rec = { y0: e.clientY, decided: false, mode: '', timer: 0 };
    self._pointers[e.pointerId] = rec;
    if (e.pointerType === 'mouse') { rec.decided = true; rec.mode = 'jump'; self.pressJump(); return; }
    // touch: wait a moment to tell a tap/hold (jump) from a downward swipe (duck)
    rec.timer = setTimeout(function () {
      if (!rec.decided) { rec.decided = true; rec.mode = 'jump'; self.pressJump(); }
    }, DECIDE_MS);
  }
  function pointerMove(e) {
    var rec = self._pointers[e.pointerId];
    if (!rec) return;
    var dy = e.clientY - rec.y0;
    if (!rec.decided && dy > SWIPE) {
      rec.decided = true; rec.mode = 'duck';
      clearTimeout(rec.timer);
      self.pressDuck(true);
    } else if (rec.mode === 'jump' && dy > SWIPE * 2.5) {
      rec.mode = 'jump+fall';
      self.releaseJump();
      self.pressDuck(true);
    }
  }
  function pointerUp(e) {
    var rec = self._pointers[e.pointerId];
    if (!rec) return;
    delete self._pointers[e.pointerId];
    clearTimeout(rec.timer);
    if (!rec.decided) { self.pressJump(); self.releaseJump(); return; }   // quick tap
    if (rec.mode === 'jump') self.releaseJump();
    else if (rec.mode === 'duck' || rec.mode === 'jump+fall') { self.pressDuck(false); self.releaseJump(); }
  }
  this._on(area, 'pointerdown', pointerDown);
  this._on(area, 'pointermove', pointerMove);
  this._on(area, 'pointerup', pointerUp);
  this._on(area, 'pointercancel', pointerUp);
  this._on(area, 'contextmenu', function (e) { e.preventDefault(); });

  // stop the page from scrolling / rubber-banding while playing on touch devices
  this._on(d, 'touchmove', function (e) {
    if (e.target.closest && e.target.closest('.vol')) return;          // let sliders be dragged
    if (self.state === 'running' || (e.target.closest && e.target.closest('.stage'))) e.preventDefault();
  }, { passive: false });

  // ---- on-screen buttons
  var u = this.ui;
  function holdButton(btn, down, up) {
    if (!btn) return;
    btn.addEventListener('pointerdown', function (e) {
      e.preventDefault(); e.stopPropagation(); self.touchMode = e.pointerType === 'touch';
      try { btn.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      btn.classList.add('is-down'); down();
    });
    function release(e) { e.preventDefault(); btn.classList.remove('is-down'); up(); }
    btn.addEventListener('pointerup', release);
    btn.addEventListener('pointercancel', release);
    btn.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); if (!e.repeat) down(); } });
    btn.addEventListener('keyup', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); up(); } });
  }
  holdButton(u.jump, function () { self.pressJump(); }, function () { self.releaseJump(); });
  holdButton(u.duck, function () { self.pressDuck(true); }, function () { self.pressDuck(false); });

  function click(btn, fn) {
    if (!btn) return;
    btn.addEventListener('click', function (e) { e.preventDefault(); fn(); btn.blur(); });
  }
  click(u.pause, function () { self.audio.unlock(); self.togglePause(); });
  click(u.mute, function () { self.toggleMute(); });
  click(u.fullscreen, function () { self.toggleFullscreen(); });
  click(u.controls, function () {
    var on = d.body.classList.toggle('show-controls');
    u.controls.setAttribute('aria-pressed', on ? 'true' : 'false');
    try { w.localStorage.setItem('dino-runner.controls', on ? '1' : '0'); } catch (e) { /* ignore */ }
  });

  // ---- automatic pause when the tab / window loses focus
  this._on(d, 'visibilitychange', function () {
    if (d.hidden) { self._saveHigh(); self.pause('hidden'); }
  });
  this._on(w, 'blur', function () { self.pause('blur'); });
  this._on(w, 'pagehide', function () { self._saveHigh(); });

  // ---- sizing
  this._on(w, 'resize', function () { self.resize(); });
  this._on(w, 'orientationchange', function () { setTimeout(function () { self.resize(); }, 150); });
  this._on(d, 'fullscreenchange', function () { setTimeout(function () { self.resize(); }, 50); });
  this._on(d, 'webkitfullscreenchange', function () { setTimeout(function () { self.resize(); }, 50); });
  if (global.ResizeObserver && this.wrap) {
    this._ro = new global.ResizeObserver(function () { self.resize(); });
    this._ro.observe(this.wrap);
  }

  // ---- reduced motion
  if (w.matchMedia) {
    var mq = w.matchMedia('(prefers-reduced-motion: reduce)');
    this.reducedMotion = mq.matches;
    var onMq = function (e) { self.reducedMotion = e.matches; if (e.matches) self.nightFactor = self.nightTarget; };
    if (mq.addEventListener) mq.addEventListener('change', onMq); else if (mq.addListener) mq.addListener(onMq);
  }
};

Game.prototype.attachUI = function (ui) {
  this.ui = ui || {};
  var d = global.document;
  if (this.ui.fullscreen && !(d.documentElement.requestFullscreen || d.documentElement.webkitRequestFullscreen)) {
    this.ui.fullscreen.hidden = true;           // e.g. iPhone Safari has no element fullscreen
  }
  if (this.ui.controls) {
    var saved = null;
    try { saved = global.localStorage.getItem('dino-runner.controls'); } catch (e) { /* ignore */ }
    var coarse = global.matchMedia && global.matchMedia('(pointer: coarse)').matches;
    var on = saved === null ? !!coarse : saved === '1';
    d.body.classList.toggle('show-controls', on);
    this.ui.controls.setAttribute('aria-pressed', on ? 'true' : 'false');
    this.touchMode = !!coarse;
  }
  this._syncMuteUI();
  this._syncUI();
};

// ------------------------------------------------------------------ main loop
Game.prototype._frame = function (now) {
  this._raf = global.requestAnimationFrame(this._frame);
  var dt = this._last ? (now - this._last) / 1000 : 0;
  this._last = now;
  this.advance(dt);
  this.render();
};

Game.prototype.run = function () {
  this._last = 0;
  this._raf = global.requestAnimationFrame(this._frame);
};

Game.prototype.destroy = function () {
  global.cancelAnimationFrame(this._raf);
  for (var i = 0; i < this._listeners.length; i++) {
    var l = this._listeners[i];
    l[0].removeEventListener(l[1], l[2], l[3]);
  }
  this._listeners.length = 0;
  if (this._ro) this._ro.disconnect();
};

// spec names for the run variables (read-only views of the underlying fields)
Object.defineProperties(Game.prototype, {
  currentScore: { get: function () { return Math.floor(this.score); } },
  savedHighScore: { get: function () { return this.high; } },
  gameState: { get: function () { return this.state; } }
});
Game.isNight = isNight;
Game.nextNightScore = nextNightScore;

export default Game;
