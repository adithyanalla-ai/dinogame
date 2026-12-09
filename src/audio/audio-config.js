/*
 * audio-config.js — every audio asset, volume, event mapping and playback rule in ONE place.
 *
 * The game uses exactly six recordings (public/assets/audio/*.mp3). Nothing else is ever played:
 * no generated music, no synthesised effects, no generic collision sounds.
 *
 * Paths are RELATIVE to the page, so they work on any host, on Vercel and in a sub-folder deployment.
 * Filenames are lowercase without spaces (Linux/Vercel paths are case-sensitive).
 */

export const AUDIO_DIR = 'assets/audio/';

/**
 * volume : the default level for the recording (0..1), before the master volume is applied.
 * normDb : a small fixed correction in dB that evens out the loudness of the recordings
 *          (measured with ffmpeg volumedetect: the Rakesh Master clip is ~5 dB quieter than the rest).
 * trim   : 'auto' removes encoder padding / dead air at the very start and end of a SINGING clip at load time
 *          (never more than `maxTrimMs`) so the two songs join without an audible gap. The file itself is untouched.
 */
export const ASSETS = {
  balayya1:      { id: 'balayya-running-01', file: 'balayya-running-01.mp3', label: 'Balayya singing 1',  kind: 'music',    volume: 0.65, normDb: 0.0, trim: 'auto' },
  balayya2:      { id: 'balayya-running-02', file: 'balayya-running-02.mp3', label: 'Balayya singing 2',  kind: 'music',    volume: 0.65, normDb: 0.0, trim: 'auto' },
  sarSarle:      { id: 'sar-sarle',          file: 'sar-sarle.mp3',          label: 'Sar Sarle',          kind: 'dialogue', volume: 0.90, normDb: -0.5 },
  makingHistory: { id: 'making-history',     file: 'making-history.mp3',     label: 'We Are Making History', kind: 'dialogue', volume: 0.90, normDb: 0.0 },
  idhentra:      { id: 'idhentra',           file: 'idhentra.mp3',           label: 'Idhentra',           kind: 'dialogue', volume: 0.90, normDb: 0.5 },
  rakeshMaster:  { id: 'rakesh-master',      file: 'rakesh-master.mp3',      label: 'Rakesh Master',      kind: 'dialogue', volume: 0.90, normDb: 5.0 }
};

/** Which asset plays for which game event. */
export const EVENTS = {
  running:           { tracks: ['balayya1', 'balayya2'], randomStart: true, alternate: true },
  highScoreBroken:   { asset: 'makingHistory', resumeRunningAfter: true },
  deathHighScore:    { asset: 'idhentra' },        // highest priority
  deathFlyingEnemy:  { asset: 'rakeshMaster' },    // only on a confirmed collision with a pterodactyl
  deathNormal:       { asset: 'sarSarle' }
};

/** Priority used when two events want the speaker at the same time (higher number wins). */
export const PRIORITY = { running: 1, celebration: 2, deathNormal: 3, deathFlyingEnemy: 4, deathHighScore: 5 };

export const PLAYBACK = {
  declickMs: 12,            // tiny ramp on stop / start so nothing clicks (NOT a cinematic fade)
  maxTrimMs: 300,           // upper bound for the automatic silence trim of singing clips
  trimThreshold: 0.003,     // |sample| below this (about -50 dB) counts as silence
  restartGuardMs: 250,      // ignore a restart for this long after dying (stops a mashed Space from skipping GAME OVER)
  limiter: { threshold: -3, knee: 6, ratio: 12, attack: 0.003, release: 0.12 }   // gentle safety limiter on the output
};

export const SETTINGS = {
  storageKey: 'dino-meme.audio',      // { muted, master }
  defaults: { muted: false, master: 1.0 }
};

/** Audio states the manager moves through. */
export const STATE = Object.freeze({
  IDLE: 'IDLE', RUNNING: 'RUNNING', CELEBRATING: 'CELEBRATING',
  GAME_OVER: 'GAME_OVER', PAUSED: 'PAUSED', MUTED: 'MUTED'
});

/** Collision types reported by the game. */
export const COLLISION = Object.freeze({ CACTUS: 'cactus', FLYING_ENEMY: 'flying_enemy' });
