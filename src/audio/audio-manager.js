/*
 * audio-manager.js — the ONE place that makes sound.
 *
 * Engine: Web Audio API (AudioBufferSourceNode → per-voice GainNode → master GainNode → limiter → speakers).
 * Why Web Audio and not <audio> elements:
 *   - iOS Safari ignores HTMLMediaElement.volume, so volume / normalisation / mute would not work there;
 *   - two clips can be scheduled sample-accurately, so the Balayya songs alternate with no audible gap;
 *   - stopping a voice is instant and cannot leave a stray "ended" event behind;
 *   - the playback speed is never changed, so the singing keeps its original pitch and speed at any game speed.
 *
 * Rules enforced here (see README):
 *   - nothing plays before the first user gesture (unlock() is called from the first key / tap / click);
 *   - only the six recordings from audio-config.js are ever played;
 *   - two dialogues can never overlap, and a death always cancels everything else;
 *   - every asynchronous callback carries the session id it was created in; a restart / death bumps the session,
 *     so callbacks from an older run silently die;
 *   - a missing or undecodable file never throws — that sound is simply skipped and the game carries on.
 */
import { ASSETS, EVENTS, PLAYBACK, SETTINGS, STATE, COLLISION, AUDIO_DIR } from './audio-config.js';

const win = typeof window !== 'undefined' ? window : null;
const noop = () => {};
const dbToGain = (db) => Math.pow(10, db / 20);
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

// ------------------------------------------------------------------ module state
const S = {
  initialised: false,
  unlocked: false,
  ctx: null, master: null, limiter: null, analyser: null, anaBuf: null,
  buffers: {},            // key -> { buffer, start, playable }  (start/playable are in seconds, after the optional trim)
  raw: {},                // key -> ArrayBuffer copy, kept only if the early decode failed
  loads: {},              // key -> Promise (settled when the asset is decoded or has failed)
  failed: {},             // key -> true when the file could not be fetched / decoded
  flow: STATE.IDLE,       // IDLE | RUNNING | CELEBRATING | GAME_OVER
  reasons: new Set(),     // why audio is paused: 'game', 'visibility'
  muted: false,
  master01: 1,
  session: 0,             // bumped by stopAllAudio(); stale callbacks compare against it
  runId: 0,
  celebratedRun: -1,
  deathRun: -1,
  singer: { cur: null, next: null, curIdx: 0, nextIdx: 1, resume: null },
  dialogue: null,
  listeners: new Set(),
  log: [],
  pausedAt: null,
  maxDialogues: 0,        // highest number of dialogues ever playing at once (must stay 1) — checked by tests
  ios: null,
  disposers: []
};

const TRACKS = EVENTS.running.tracks;          // ['balayya1','balayya2']

function logEvent(type, name, extra) {
  S.log.push(Object.assign({ t: Math.round((win ? performance.now() : 0)), type, name: name || null, run: S.runId, flow: S.flow }, extra || {}));
  if (S.log.length > 300) S.log.shift();
}
function emit() { S.listeners.forEach((fn) => { try { fn(getState()); } catch (e) { /* listener errors never reach the game */ } }); }
function setFlow(s) { if (S.flow !== s) { S.flow = s; emit(); } }

// ------------------------------------------------------------------ persistence
function loadPrefs() {
  try {
    const p = JSON.parse(win.localStorage.getItem(SETTINGS.storageKey) || 'null');
    if (p && typeof p === 'object') {
      S.muted = !!p.muted;
      if (typeof p.master === 'number' && isFinite(p.master)) S.master01 = clamp01(p.master);
      return;
    }
  } catch (e) { /* storage blocked or corrupt: use defaults */ }
  S.muted = SETTINGS.defaults.muted;
  S.master01 = SETTINGS.defaults.master;
}
function savePrefs() {
  try { win.localStorage.setItem(SETTINGS.storageKey, JSON.stringify({ muted: S.muted, master: S.master01 })); } catch (e) { /* ignore */ }
}

// ------------------------------------------------------------------ loading + decoding
function assetUrl(key) { return new URL(AUDIO_DIR + ASSETS[key].file, win.document.baseURI).href; }

function decodeWith(ctx, ab) {
  return new Promise((resolve, reject) => {
    try {
      const p = ctx.decodeAudioData(ab, resolve, reject);        // callback form works on old Safari, promise form on new browsers
      if (p && typeof p.then === 'function') p.then(resolve, reject);
    } catch (e) { reject(e); }
  });
}

/** Decode without needing a user gesture (OfflineAudioContext), so the first clip is ready the moment the player presses Space. */
function decodeEarly(ab) {
  const Off = win.OfflineAudioContext || win.webkitOfflineAudioContext;
  if (!Off) return Promise.reject(new Error('no OfflineAudioContext'));
  return decodeWith(new Off(1, 1, 44100), ab);
}

/** Position of the first / last audible sample, limited to maxTrimMs, so alternating songs join seamlessly. */
function trimBounds(buf, asset) {
  const sr = buf.sampleRate, n = buf.length;
  const limit = Math.min(Math.floor(PLAYBACK.maxTrimMs / 1000 * sr), n >> 2);
  const pad = Math.floor(0.004 * sr);
  const thr = PLAYBACK.trimThreshold;
  const ch = [];
  for (let c = 0; c < buf.numberOfChannels; c++) ch.push(buf.getChannelData(c));
  const loud = (i) => { for (let c = 0; c < ch.length; c++) if (Math.abs(ch[c][i]) > thr) return true; return false; };
  let s = 0, e = n;
  if (asset.trim === 'auto') {
    let i = 0; while (i < limit && !loud(i)) i++;
    s = Math.max(0, i - pad);
    let j = n - 1, stop = n - 1 - limit; while (j > stop && !loud(j)) j--;
    e = Math.min(n, j + 1 + pad);
  }
  return { start: s / sr, playable: (e - s) / sr };
}

function store(key, buffer) {
  const t = trimBounds(buffer, ASSETS[key]);
  S.buffers[key] = { buffer, start: t.start, playable: t.playable };
  delete S.failed[key];
  delete S.raw[key];
}

function loadAsset(key) {
  if (S.loads[key]) return S.loads[key];
  S.loads[key] = (async () => {
    try {
      const res = await fetch(assetUrl(key), { cache: 'force-cache' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const ab = await res.arrayBuffer();
      S.raw[key] = ab.slice(0);
      try { store(key, await decodeEarly(ab)); }
      catch (e) { if (S.ctx) await decodeLate(key); /* otherwise retried by unlock() */ }
    } catch (e) {
      S.failed[key] = true;
      if (win.console) console.warn('[audio] could not load ' + ASSETS[key].file + ' — continuing without it');
    }
  })();
  return S.loads[key];
}

async function decodeLate(key) {
  if (S.buffers[key] || !S.raw[key] || !S.ctx) return;
  try { store(key, await decodeWith(S.ctx, S.raw[key].slice(0))); }
  catch (e) { S.failed[key] = true; if (win.console) console.warn('[audio] could not decode ' + ASSETS[key].file); }
}

// ------------------------------------------------------------------ context + graph
function ensureContext() {
  if (S.ctx) return S.ctx;
  const AC = win.AudioContext || win.webkitAudioContext;
  if (!AC) return null;
  let ctx;
  try { ctx = new AC({ latencyHint: 'interactive' }); } catch (e) { try { ctx = new AC(); } catch (e2) { return null; } }
  S.ctx = ctx;
  S.master = ctx.createGain();
  S.limiter = ctx.createDynamicsCompressor();
  const L = PLAYBACK.limiter;
  S.limiter.threshold.value = L.threshold; S.limiter.knee.value = L.knee; S.limiter.ratio.value = L.ratio;
  S.limiter.attack.value = L.attack; S.limiter.release.value = L.release;
  S.analyser = ctx.createAnalyser(); S.analyser.fftSize = 1024; S.anaBuf = new Float32Array(1024);
  S.master.connect(S.limiter); S.limiter.connect(S.analyser); S.analyser.connect(ctx.destination);
  applyMaster(true);
  const onState = () => { emit(); };
  try { ctx.addEventListener('statechange', onState); S.disposers.push(() => ctx.removeEventListener('statechange', onState)); } catch (e) { /* old Safari */ }
  return ctx;
}

function applyMaster(immediate) {
  if (!S.ctx) return;
  const target = S.muted ? 0 : S.master01;
  const p = S.master.gain, t = S.ctx.currentTime;
  try {
    p.cancelScheduledValues(t);
    if (immediate) p.setValueAtTime(target, t); else p.setTargetAtTime(target, t, 0.012);
  } catch (e) { p.value = target; }
}

/** iOS: make Web Audio play even with the ring/silent switch on. */
function primeIOS() {
  if (S.ios !== null) return;
  S.ios = false;
  try { if (win.navigator.audioSession) { win.navigator.audioSession.type = 'playback'; S.ios = true; return; } } catch (e) { /* unsupported */ }
  const ua = win.navigator.userAgent || '';
  const isIOS = /iP(hone|ad|od)/.test(ua) || (/Macintosh/.test(ua) && win.navigator.maxTouchPoints > 1);
  if (!isIOS) return;
  try {
    const a = new win.Audio();
    a.setAttribute('playsinline', '');
    a.loop = true;
    a.src = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEAQB8AAEAfAAABAAgAZGF0YQAAAAA=';   // 0-sample silent WAV
    const pr = a.play(); if (pr && pr.catch) pr.catch(noop);
    S.ios = a;
  } catch (e) { /* ignore */ }
}

// ------------------------------------------------------------------ voices
/**
 * Create + schedule one voice.  Returns null when the asset is not available.
 * opts: when (ctx time), offset (seconds into the playable part), fadeIn (declick ramp), onEnd
 */
function makeVoice(key, opts) {
  const ctx = S.ctx, e = S.buffers[key];
  if (!ctx || !e) return null;
  const asset = ASSETS[key];
  const o = opts || {};
  const when = o.when != null ? o.when : ctx.currentTime;
  const offset = Math.max(0, Math.min(o.offset || 0, Math.max(0, e.playable - 0.02)));
  const level = asset.volume * dbToGain(asset.normDb || 0);
  const src = ctx.createBufferSource();
  src.buffer = e.buffer;
  const g = ctx.createGain();
  if (o.fadeIn) { g.gain.setValueAtTime(0, when); g.gain.linearRampToValueAtTime(level, when + PLAYBACK.declickMs / 1000); }
  else g.gain.setValueAtTime(level, when);
  src.connect(g); g.connect(S.master);
  const dur = e.playable - offset;
  const v = { key, name: asset.id, src, g, level, startAt: when, offset, dur, endAt: when + dur, dead: false, onEnd: o.onEnd || null, session: S.session };
  try { src.start(when, e.start + offset, dur); } catch (err) { return null; }
  src.onended = () => {
    if (v.dead || v.session !== S.session) return;
    v.dead = true;
    try { src.disconnect(); g.disconnect(); } catch (er) { /* already gone */ }
    if (v.onEnd) v.onEnd(v);
  };
  return v;
}

function killVoice(v) {
  if (!v || v.dead) return;
  v.dead = true;
  v.onEnd = null;
  const ctx = S.ctx;
  try {
    const t = ctx.currentTime, d = PLAYBACK.declickMs / 1000;
    v.g.gain.cancelScheduledValues(t);
    v.g.gain.setValueAtTime(v.g.gain.value, t);
    v.g.gain.linearRampToValueAtTime(0, t + d);
    v.src.stop(t + d + 0.005);
  } catch (e) { /* ignore */ }
  win.setTimeout(() => { try { v.src.disconnect(); v.g.disconnect(); } catch (e) { /* ignore */ } }, 80);
}

// ------------------------------------------------------------------ Balayya singing
const hasTrack = (i) => !!S.buffers[TRACKS[i]];

function scheduleNextClip() {
  const s = S.singer;
  if (!s.cur || s.next) return;
  let ni = 1 - s.curIdx;
  if (!hasTrack(ni)) ni = s.curIdx;                       // only one song available: repeat it
  const v = makeVoice(TRACKS[ni], { when: s.cur.endAt, offset: 0, fadeIn: false, onEnd: null });
  if (!v) return;
  s.next = v; s.nextIdx = ni;
  s.cur.onEnd = () => {                                   // current finished: the next one is already playing
    s.cur = s.next; s.curIdx = s.nextIdx; s.next = null;
    if (s.cur) { logEvent('track', s.cur.name); scheduleNextClip(); }
  };
}

function singerKill() {
  const s = S.singer;
  killVoice(s.cur); killVoice(s.next);
  s.cur = s.next = null;
}

function singerStart(idx, offset, fadeIn) {
  const s = S.singer;
  singerKill();
  if (!hasTrack(idx)) idx = hasTrack(1 - idx) ? 1 - idx : -1;
  if (idx < 0) return false;
  const v = makeVoice(TRACKS[idx], { offset: offset || 0, fadeIn: fadeIn !== false });
  if (!v) return false;
  s.cur = v; s.curIdx = idx; s.next = null; s.resume = null;
  logEvent('play', v.name, { offset: Math.round((offset || 0) * 1000) / 1000 });
  scheduleNextClip();
  return true;
}

function singerPosition() {
  const s = S.singer;
  if (!S.ctx || !s.cur) return null;
  const now = S.ctx.currentTime;
  if (s.next && now >= s.next.startAt) return { idx: s.nextIdx, pos: s.next.offset + (now - s.next.startAt) };
  return { idx: s.curIdx, pos: s.cur.offset + Math.max(0, now - s.cur.startAt) };
}

function singerPause() {
  const p = singerPosition();
  S.singer.resume = p;
  S.pausedAt = p ? { idx: p.idx, pos: p.pos } : null;      // diagnostics: where the singing was when it was paused
  singerKill();
}

function singerResume() {
  const r = S.singer.resume;
  S.singer.resume = null;
  if (r) singerStart(r.idx, r.pos, true);
}

// ------------------------------------------------------------------ dialogues (never overlap)
function dialogueKill() { if (S.dialogue) { killVoice(S.dialogue); S.dialogue = null; } }

function playDialogue(key, onEnd) {
  dialogueKill();                                          // hard guarantee: at most one dialogue
  const sess = S.session;
  const v = makeVoice(key, {
    fadeIn: true,
    onEnd: (voice) => {
      if (sess !== S.session) return;
      if (S.dialogue === voice) S.dialogue = null;
      logEvent('end', voice.name);
      if (onEnd) onEnd();
    }
  });
  if (!v) { logEvent('skip', ASSETS[key].id); return false; }
  S.dialogue = v;
  S.maxDialogues = Math.max(S.maxDialogues, activeDialogues());
  logEvent('play', v.name);
  return true;
}
function activeDialogues() { return S.dialogue && !S.dialogue.dead ? 1 : 0; }

// ------------------------------------------------------------------ public API (spec names)

/** Start loading every clip. Safe to call many times. Never plays anything. */
export function initialiseAudio() {
  if (S.initialised) return Promise.all(Object.keys(ASSETS).map((k) => S.loads[k]));
  S.initialised = true;
  loadPrefs();
  const p = Promise.all(Object.keys(ASSETS).map(loadAsset));
  if (win.document) {
    const onVis = () => { if (win.document.hidden) pauseAudio('visibility'); else resumeAudio('visibility'); };
    win.document.addEventListener('visibilitychange', onVis);
    S.disposers.push(() => win.document.removeEventListener('visibilitychange', onVis));
    if (win.document.hidden) S.reasons.add('visibility');
  }
  return p;
}

/** Must be called from inside a key / pointer / touch handler. Idempotent and cheap. */
export function unlock() {
  if (!S.initialised) initialiseAudio();
  const ctx = ensureContext();
  if (!ctx) return false;
  if (!S.unlocked) {
    S.unlocked = true;
    primeIOS();
    Object.keys(S.raw).forEach((k) => { if (!S.buffers[k]) decodeLate(k); });     // browsers without OfflineAudioContext
  }
  if (!S.reasons.size && ctx.state !== 'running') { try { const p = ctx.resume(); if (p && p.catch) p.catch(noop); } catch (e) { /* ignore */ } }
  if (S.ios && S.ios !== true && S.ios.paused) { try { const p = S.ios.play(); if (p && p.catch) p.catch(noop); } catch (e) { /* ignore */ } }
  return true;
}

/** Start the alternating Balayya singing (random first clip). Called when the dinosaur begins to run. */
export function startRunningMusic() {
  ensureContext();
  const sess = S.session;
  setFlow(STATE.RUNNING);
  const go = () => {
    if (sess !== S.session || S.flow !== STATE.RUNNING || S.singer.cur) return;
    const avail = [0, 1].filter(hasTrack);
    if (!avail.length) return;
    singerStart(avail[(Math.random() * avail.length) | 0], 0, true);
  };
  if (TRACKS.every((k) => S.buffers[k] || S.failed[k])) go();
  else Promise.all(TRACKS.map((k) => S.loads[k] || loadAsset(k))).then(() => { if (S.ctx) go(); });
}

/** Jump straight to the other song (used if one fails; also handy for debugging). */
export function playNextRunningTrack() {
  if (S.flow !== STATE.RUNNING) return false;
  const p = singerPosition();
  const idx = p ? 1 - p.idx : 0;
  return singerStart(idx, 0, true);
}

/** First time the previous record is beaten in a run: pause the singing, play the dialogue, resume the singing. Once per run. */
export function playHighScoreCelebration() {
  if (S.flow !== STATE.RUNNING || S.celebratedRun === S.runId || !S.ctx) return false;
  S.celebratedRun = S.runId;
  if (!S.buffers[EVENTS.highScoreBroken.asset]) return false;       // clip unavailable: keep singing
  const sess = S.session;
  singerPause();
  setFlow(STATE.CELEBRATING);
  return playDialogue(EVENTS.highScoreBroken.asset, () => {
    if (sess !== S.session || S.flow !== STATE.CELEBRATING) return;
    setFlow(STATE.RUNNING);
    singerResume();
  });
}

function startDeath(key, tag) {
  if (S.deathRun === S.runId) return false;                          // one death reaction per run
  S.deathRun = S.runId;
  stopAllAudio();
  setFlow(STATE.GAME_OVER);
  logEvent('death', ASSETS[key].id, { tag });
  return playDialogue(key);
}
export function playHighScoreDeath()   { return startDeath(EVENTS.deathHighScore.asset, 'highscore'); }
export function playFlyingEnemyDeath() { return startDeath(EVENTS.deathFlyingEnemy.asset, 'flying_enemy'); }
export function playNormalDeath()      { return startDeath(EVENTS.deathNormal.asset, 'normal'); }

/**
 * The single decision point:
 *   hasBrokenHighScore → Idhentra  /  flying enemy → Rakesh Master  /  otherwise → Sar Sarle.
 * Always evaluated by the caller BEFORE any gameplay variable is reset.
 */
export function handleDeath(collisionType, hasBrokenHighScore) {
  if (hasBrokenHighScore) return playHighScoreDeath();
  if (collisionType === COLLISION.FLYING_ENEMY) return playFlyingEnemyDeath();
  return playNormalDeath();
}

/** Cancel EVERYTHING: singing, dialogues, pending callbacks (session bump). */
export function stopAllAudio() {
  S.session++;
  singerKill();
  S.singer.resume = null;
  dialogueKill();
  setFlow(STATE.IDLE);
}

export function pauseAudio(reason) {
  const r = reason || 'game';
  if (S.reasons.has(r)) return;
  const first = S.reasons.size === 0;
  S.reasons.add(r);
  if (first) {
    if (S.ctx) { try { const p = S.ctx.suspend(); if (p && p.catch) p.catch(noop); } catch (e) { /* ignore */ } }
    if (S.ios && S.ios !== true) { try { S.ios.pause(); } catch (e) { /* ignore */ } }
    logEvent('pause', r);
    emit();
  }
}

export function resumeAudio(reason) {
  const r = reason || 'game';
  if (!S.reasons.delete(r)) return;
  if (S.reasons.size === 0) {
    if (S.ctx && S.unlocked) { try { const p = S.ctx.resume(); if (p && p.catch) p.catch(noop); } catch (e) { /* ignore */ } }
    if (S.ios && S.ios !== true && S.unlocked) { try { const p = S.ios.play(); if (p && p.catch) p.catch(noop); } catch (e) { /* ignore */ } }
    logEvent('resume', r);
    emit();
  }
}

export function setMuted(m) { S.muted = !!m; applyMaster(); savePrefs(); logEvent('mute', null, { muted: S.muted }); emit(); return S.muted; }
export function toggleMute() { return setMuted(!S.muted); }
export function setMasterVolume(v) { S.master01 = clamp01(+v || 0); applyMaster(); savePrefs(); emit(); return S.master01; }

/** Fresh slate for a new run: cancels the old session completely and starts counting a new run. */
export function resetAudio(runId) {
  stopAllAudio();
  S.runId = runId != null ? runId : S.runId + 1;
  S.celebratedRun = -1;
  S.deathRun = -1;
  logEvent('reset');
}

// ------------------------------------------------------------------ state + helpers
export function getState() { return S.reasons.size ? STATE.PAUSED : S.muted ? STATE.MUTED : S.flow; }
export function subscribe(fn) { S.listeners.add(fn); return () => S.listeners.delete(fn); }

/** RMS level at the output (0 when silent) — used by the automated tests. */
export function rms() {
  if (!S.analyser) return 0;
  S.analyser.getFloatTimeDomainData(S.anaBuf);
  let a = 0; for (let i = 0; i < S.anaBuf.length; i++) a += S.anaBuf[i] * S.anaBuf[i];
  return Math.sqrt(a / S.anaBuf.length);
}

export function debug() {
  const pos = singerPosition();
  return {
    state: getState(), flow: S.flow, muted: S.muted, master: S.master01, paused: [...S.reasons],
    session: S.session, runId: S.runId, ctx: S.ctx ? S.ctx.state : null, unlocked: S.unlocked,
    singing: S.singer.cur && !S.singer.cur.dead ? { name: S.singer.cur.name, idx: pos ? pos.idx : S.singer.curIdx, pos: pos ? pos.pos : 0, next: S.singer.next ? S.singer.next.name : null, gapToNext: S.singer.next ? S.singer.next.startAt - S.singer.cur.endAt : null } : null,
    dialogue: S.dialogue && !S.dialogue.dead ? S.dialogue.name : null,
    maxDialogues: S.maxDialogues, pausedAt: S.pausedAt, gain: S.master ? S.master.gain.value : null,
    loaded: Object.keys(ASSETS).reduce((o, k) => { o[ASSETS[k].id] = !!S.buffers[k]; return o; }, {}),
    failed: Object.keys(S.failed),
    log: S.log.slice()
  };
}

export function destroy() {
  stopAllAudio();
  S.disposers.splice(0).forEach((d) => { try { d(); } catch (e) { /* ignore */ } });
  if (S.ios && S.ios !== true) { try { S.ios.pause(); } catch (e) { /* ignore */ } }
  if (S.ctx) { try { S.ctx.close(); } catch (e) { /* ignore */ } }
  S.ctx = null; S.initialised = false; S.unlocked = false; S.ios = null;
}

// ------------------------------------------------------------------ adapter used by game.js
const manager = {
  initialiseAudio, unlock, startRunningMusic, playNextRunningTrack, playHighScoreCelebration,
  playNormalDeath, playHighScoreDeath, playFlyingEnemyDeath, handleDeath,
  stopAllAudio, pauseAudio, resumeAudio, toggleMute, setMuted, setMasterVolume, resetAudio,
  getState, subscribe, rms, debug, destroy,
  /** new run (first start or restart): clean slate, then the next Balayya clip */
  beginRun(runId) { resetAudio(runId); startRunningMusic(); },
  get muted() { return S.muted; },
  get master() { return S.master01; },
  get state() { return getState(); },
  get ctx() { return S.ctx; },
  STATE, COLLISION
};
export default manager;

/** Do-nothing stand-in used when a Game is created without audio (headless tests). */
export class NullAudio {
  constructor() { this.muted = false; this.master = 1; }
  unlock() {} beginRun() {} handleDeath() {} playHighScoreCelebration() { return false; } pauseAudio() {} resumeAudio() {}
  toggleMute() { this.muted = !this.muted; return this.muted; } subscribe() { return () => {}; }
}
