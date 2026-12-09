/*
 * player.js — the T-Rex: state machine, gravity-based jump physics, collision boxes.
 *
 * Coordinates: `height` is the distance of the dinosaur's feet above the ground
 * (0 = standing on the ground, positive = in the air). `vy` is positive upwards.
 *
 * States: idle · run · jump (rising) · fall (descending) · duck · duckrun · dead
 */
import Config from './config.js';


var P = Config.PLAYER;

// Collision boxes are deliberately a bit smaller than the sprite and follow the
// visible silhouette (head / neck / body / legs) instead of one big rectangle.
// Coordinates are relative to the sprite's top-left corner, in logical pixels.
var BOXES = {
  stand: [
    { x: 20, y: 2, w: 20, h: 10 },  // head
    { x: 18, y: 12, w: 10, h: 6 },  // neck
    { x: 8, y: 18, w: 22, h: 18 },  // body
    { x: 13, y: 36, w: 14, h: 11 }  // legs
  ],
  duck: [
    { x: 34, y: 4, w: 20, h: 8 },   // head
    { x: 8, y: 10, w: 36, h: 10 },  // body
    { x: 16, y: 20, w: 22, h: 6 }   // legs
  ]
};
var SIZE = { stand: { w: 44, h: 48 }, duck: { w: 60, h: 26 } };

function Player() {
  this.x = P.x;
  this.boxes = [];            // absolute (world) boxes, reused every call
  for (var i = 0; i < 4; i++) this.boxes.push({ x: 0, y: 0, w: 0, h: 0 });
  this.onJump = null;         // callbacks wired up by the game
  this.onLand = null;
  this.reset();
}

Player.prototype.reset = function () {
  this.height = 0;
  this.vy = 0;
  this.grounded = true;
  this.state = 'idle';
  this.jumpHeld = false;
  this.duckHeld = false;
  this.dead = false;
  this.animTime = 0;
  this.frame = 0;
  this.peakHeight = 0;
};

Object.defineProperty(Player.prototype, 'ducking', {
  get: function () { return this.grounded && this.duckHeld && !this.dead; }
});

/** Size of the sprite currently shown. */
Player.prototype.size = function () {
  return this.ducking ? SIZE.duck : SIZE.stand;
};

/** Top-left y of the current sprite in world coordinates. */
Player.prototype.top = function () {
  return Config.GROUND_Y - this.height - this.size().h;
};

/** Begin a jump. Returns true when a jump actually started. */
Player.prototype.jump = function () {
  if (!this.grounded || this.dead) return false;
  this.grounded = false;
  this.vy = P.jumpVelocity;
  this.jumpHeld = true;
  this.peakHeight = 0;
  if (this.onJump) this.onJump();
  return true;
};

/** Tell the physics whether the jump button is still held (variable jump height). */
Player.prototype.setJumpHeld = function (held) { this.jumpHeld = held; };

/** Down pressed/released: duck on the ground, fast-fall in the air. */
Player.prototype.setDuck = function (held) { this.duckHeld = held; };

/** Hit by an obstacle: freeze controls and give a small pop. */
Player.prototype.die = function () {
  if (this.dead) return;
  this.dead = true;
  this.duckHeld = false;
  this.jumpHeld = false;
  if (this.grounded) { this.grounded = false; this.vy = P.deathHop; }
  this.state = 'dead';
};

/**
 * Advance the simulation by dt seconds (callers keep dt small, <= 1/120 s).
 * @param {number} dt
 * @param {number} speed  current world speed, only used for animation pacing
 * @param {boolean} running  true while the game is in the running state
 */
Player.prototype.update = function (dt, speed, running) {
  if (!this.grounded) {
    var g = P.gravity;
    var fastFall = this.duckHeld && !this.dead;
    if (fastFall) {
      if (this.vy > 0) this.vy = 0;          // stop rising immediately
      g *= P.fastFallMultiplier;
    }
    // exact constant-acceleration step => identical jump at any frame rate
    this.height += this.vy * dt - 0.5 * g * dt * dt;
    this.vy -= g * dt;
    if (this.height > this.peakHeight) this.peakHeight = this.height;

    // variable jump height: let go of the button early -> shorter hop
    if (!this.dead && this.vy > P.dropVelocity && !this.jumpHeld && this.height >= P.minJumpHeight) {
      this.vy = P.dropVelocity;
    }

    if (this.height <= 0) {
      this.height = 0;
      this.vy = 0;
      this.grounded = true;
      if (this.onLand) this.onLand(this.dead);
    }
  }

  // ---- animation state ---------------------------------------------------
  if (this.dead) {
    this.state = 'dead';
  } else if (!this.grounded) {
    this.state = this.vy > 0 ? 'jump' : 'fall';
  } else if (this.duckHeld) {
    this.state = running ? 'duckrun' : 'duck';
  } else {
    this.state = running ? 'run' : 'idle';
  }

  if (this.state === 'run' || this.state === 'duckrun') {
    var base = this.state === 'run' ? P.runFrameTime : P.duckFrameTime;
    var ft = base * (Config.SPEED.start / Math.max(speed, Config.SPEED.start)) * 0.85 + base * 0.15;
    this.animTime += dt;
    if (this.animTime >= ft) {
      this.animTime -= ft;
      this.frame ^= 1;
    }
  } else {
    this.animTime = 0;
    if (this.state !== 'duck') this.frame = 0;
  }
};

/** Name of the sprite to draw for the current state. */
Player.prototype.spriteName = function () {
  switch (this.state) {
    case 'dead': return 'dinoDead';
    case 'run': return this.frame ? 'dinoRunB' : 'dinoRunA';
    case 'duckrun': return this.frame ? 'dinoDuckB' : 'dinoDuckA';
    case 'duck': return 'dinoDuckA';
    default: return 'dinoIdle';   // idle, jump, fall
  }
};

/** Fill and return the list of world-space collision boxes for the current pose. */
Player.prototype.getBoxes = function () {
  var set = this.ducking ? BOXES.duck : BOXES.stand;
  var top = this.top();
  this.boxes.length = set.length;
  for (var i = 0; i < set.length; i++) {
    var b = this.boxes[i] || (this.boxes[i] = { x: 0, y: 0, w: 0, h: 0 });
    b.x = this.x + set[i].x;
    b.y = top + set[i].y;
    b.w = set[i].w;
    b.h = set[i].h;
  }
  return this.boxes;
};

Player.BOXES = BOXES;
Player.SIZE = SIZE;

export default Player;
