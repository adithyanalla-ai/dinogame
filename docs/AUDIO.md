# Audio reference

## Files (`public/assets/audio/`)

| File | Source upload | Length | Role | Volume | Normalisation |
|---|---|---|---|---|---|
| `balayya-running-01.mp3` | Balayya singing.mpeg | 22.1 s | running music | 65 % | 0 dB |
| `balayya-running-02.mp3` | Balayya SInging (2).mpeg | 14.1 s | running music | 65 % | 0 dB |
| `sar-sarle.mp3` | Sarsarle.mpeg | 8.1 s | normal death | 90 % | −0.5 dB |
| `making-history.mp3` | We are mkaing history.mpeg | 1.6 s | record broken | 90 % | 0 dB |
| `idhentra.mp3` | Idhentra.mp4 | 0.9 s | death after record | 90 % | +0.5 dB |
| `rakesh-master.mp3` | rakesh master with dog.mpeg | 12.4 s | pterodactyl death | 90 % | +5 dB |

The five `.mpeg` uploads were already MP3 streams: they were re-wrapped with `ffmpeg -c:a copy` (bit-for-bit the same audio).
`Idhentra.mp4` was AAC: its audio track was converted to MP3 (128 kbps, 44.1 kHz). Nothing was regenerated, re-pitched,
re-timed or imitated.

**Normalisation** is a fixed per-file correction measured with `ffmpeg -af volumedetect` (mean levels were between
−16.5 and −17.6 dB except Rakesh Master at −22.9 dB). Rakesh Master gets +5 dB so no reaction is suddenly quieter or
louder than the others, and a gentle limiter (threshold −3 dB, ratio 12) sits on the output as a safety net.

## `src/audio/audio-config.js`

* `AUDIO_DIR` — relative folder of the clips.
* `ASSETS` — per clip: `file`, `volume`, `normDb`, `kind`, and `trim: 'auto'` for the singing clips.
* `EVENTS` — which clip plays for which event.
* `PRIORITY` — Idhentra 5 > Rakesh Master 4 > Sar Sarle 3 > celebration 2 > running 1.
* `PLAYBACK` — `declickMs` (12 ms ramp so nothing clicks; not a fade), `maxTrimMs`, `trimThreshold`, `restartGuardMs`, limiter.
* `SETTINGS` — localStorage key `dino-meme.audio` holding `{ muted, master }` (default master volume 100 %).
* `STATE`, `COLLISION` — constants.

## Audio states

`IDLE → RUNNING ⇄ CELEBRATING → GAME_OVER`, plus `PAUSED` (game paused or tab hidden) and `MUTED`.
`getState()` reports `PAUSED` first, then `MUTED`, otherwise the flow state; `debug().flow` always gives the flow state.
Muting only sets the output gain to 0 — playback carries on silently so song positions stay correct.

## Why the singing has no gap

Both Balayya clips begin or end with a little encoder padding / silence (the first clip has ~0.2 s at its start). At
load time the leading and trailing silence below −50 dB (never more than 300 ms) is skipped for those two clips only —
the files are not modified. The following clip is started at the exact sample the previous one ends
(`AudioBufferSourceNode.start(when)`), and the one after that is queued as soon as the join happens.

## Debugging in the browser console

```js
dinoAudio.debug()   // state, what is singing, the dialogue, the event log, loaded / failed files
dinoAudio.rms()     // level at the output (0 = silent)
dinoGame.highScoreAtRunStart, dinoGame.hasBrokenHighScore, dinoGame.collisionType, dinoGame.currentRunId
```
