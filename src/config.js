/*
 * config.js — every tunable number of the game lives here.
 * All speeds are logical pixels per SECOND, accelerations per second².
 * The game renders into a fixed 600x150 logical buffer that is scaled up
 * with nearest-neighbour filtering, so physics never depend on screen size.
 */


var Config = {
  // ---- Logical canvas -------------------------------------------------
  WIDTH: 600,
  HEIGHT: 150,
  PIXEL: 2,                 // size of one "art pixel" in logical pixels
  GROUND_Y: 138,            // y of the top of the ground line (feet rest here)
  GROUND_THICKNESS: 2,

  // ---- Palette ----------------------------------------------------------
  COLORS: {
    dayBg: '#FFFFFF',
    dayFg: '#535353',
    secondary: '#A0A0A0',
    nightBg: '#202124',
    nightFg: '#F5F5F5'
  },

  // ---- Player physics ----------------------------------------------------
  PLAYER: {
    x: 40,                  // fixed horizontal position
    gravity: 2160,          // px/s²   (same feel as the original 0.6 px/frame²)
    jumpVelocity: 600,      // px/s    -> peak height ~83 px when held
    minJumpHeight: 46,      // px that must be reached before a jump can be cut short
    dropVelocity: 300,      // px/s    upward speed left after a cut-short jump
    fastFallMultiplier: 2.6,// gravity multiplier while Down is held in the air
    deathHop: 260,          // px/s    little pop when hit
    runFrameTime: 0.1,      // seconds per leg frame at start speed
    duckFrameTime: 0.12
  },

  // ---- World speed / difficulty -------------------------------------------
  SPEED: {
    start: 340,             // px/s  comfortable beginner pace
    max: 780,               // px/s  hard cap
    fullSpeedScore: 2500,   // score at which max speed is reached (linear ramp)
    smoothing: 3.0          // how quickly the current speed follows the target
  },

  // ---- Score ---------------------------------------------------------------
  SCORE: {
    perPixel: 0.025,        // score points per pixel travelled (same as original)
    milestone: 100,         // beep + flash every N points
    flashDuration: 0.9,     // seconds the score blinks after a milestone
    flashRate: 0.15,        // seconds per blink phase
    maxDisplay: 999999,
    digits: 6
  },

  // ---- Day / night ------------------------------------------------------------
  DAYNIGHT: {
    firstNightScore: 700,   // score where the first night begins
    nightLength: 300,       // night lasts this many score points
    dayLength: 500,         // day lasts this many points before the next night
    transitionSeconds: 2.0  // fade duration
  },

  // ---- Obstacles -------------------------------------------------------------
  OBSTACLES: {
    spawnX: 620,            // x where new obstacles appear (just off-screen)
    firstDelay: 0.3,        // seconds of scrolling before the very first obstacle
    clusterGap: 4,          // px between cacti inside one cluster
    pteroFlapTime: 0.14,    // seconds per wing frame
    pteroSpeedBonus: 24,    // some pterodactyls are a bit faster than the ground
    safetyFactor: 0.8,      // fraction of the jump window a cluster may consume
    // Gap between two obstacles, in SECONDS of travel, as [easy, hard] ranges
    gapMin: [0.65, 0.50],
    gapMax: [1.30, 0.90],
    // Forced minimum gaps (seconds) for awkward pairs, see obstacles.js
    afterJumpBeforeAvoid: 0.95,   // jump over cactus, then high pterodactyl
    afterJumpBeforeDuck: 0.85,    // jump over cactus, then duck
    afterDuckBeforeJump: 0.62,
    anyPair: 0.5,
    // Flying heights: distance of the pterodactyl's BOTTOM above the ground (px)
    pteroBottom: { low: 2, mid: 26, high: 48 }
  },

  // ---- Particles ------------------------------------------------------------
  PARTICLES: { max: 28 },

  // ---- Storage keys -------------------------------------------------------
  STORAGE: { highScore: 'dino-runner.highscore' },   // audio preferences: see src/audio/audio-config.js

};

export default Config;
