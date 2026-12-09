# Dino Runner — Telugu Meme Edition

The classic Chrome-style dinosaur runner (HTML5 Canvas, ES modules, Vite) with a Telugu meme audio twist.
It looks exactly like the original: monochrome pixel art, the T-Rex, cacti, pterodactyls, a minimal UI.
What changes is the sound — **six recordings, each tied to one moment of the game**:

| Moment | Recording |
|---|---|
| While the dinosaur runs | `balayya-running-01.mp3` and `balayya-running-02.mp3`, random first clip, then they alternate with no gap |
| Your score beats the record from the start of the run (once per run) | `making-history.mp3` — Balayya pauses, plays on afterwards from the same spot |
| Death, record **not** beaten, hit a cactus | `sar-sarle.mp3` |
| Death, record **not** beaten, hit a pterodactyl | `rakesh-master.mp3` |
| Death **after** the record was beaten (cactus *or* pterodactyl) | `idhentra.mp3` — always wins over the two above |

Nothing else is ever played: no generated music, no sound effects, no generic collision sound.
Static front end only — no backend, no database, no API key, no paid service.

> **Rights.** The six recordings are the clips supplied by the project owner and are bundled unchanged
> (converted to MP3 where needed). Make sure you hold the rights to publish them before you deploy publicly.

## Quick start

```bash
npm install
npm run dev        # development server
npm run build      # production build -> dist/
npm run preview    # serve dist/ locally
npm test           # repository checks + gameplay tests + audio scenarios (needs python3, playwright, Chrome)
```

Node 18+ (the lock file was created with Node 22 / Vite 6). Open the game over `http://`, not `file://`.
Nothing is audible until the first key press, tap or click — a browser rule and a design choice.

## Controls

| Desktop | Mobile |
|---|---|
| `Space` / `↑` jump · `↓` duck · `P` pause · `R` restart · `M` mute · `F` fullscreen | tap to jump (hold = higher) · swipe down or hold DUCK · tap to restart |

The toolbar has the speaker (mute) button and one small master-volume slider. Mute and volume are remembered.
Restart works by `Space`, `R`, clicking the restart icon or tapping, a quarter of a second after the crash
(a guard against a mashed key skipping GAME OVER); it never waits for the dialogue to finish and never reloads the page.

## How the audio logic works

```
dies?        hasBrokenHighScore ........ Idhentra
             else flying enemy ......... Rakesh Master
             else ...................... Sar Sarle          (all other audio is cancelled first)
record beaten for the first time this run ... We Are Making History, then Balayya resumes
running ..................................... Balayya, alternating
```

* `highScoreAtRunStart` is read fresh from `localStorage` when a run begins and never changes during the run.
  `hasBrokenHighScore` / `hasPlayedHighScoreAudio` start `false`; the celebration fires exactly once.
* The very first run has no record yet, so it only sets the baseline — no celebration at score 1.
* The record is written to `localStorage` while you play, so a refresh or crash never loses it.
* Dialogues can never overlap: starting one first stops any other.
* Every audio callback carries a session id. A restart, death or reset bumps the id, so callbacks from an
  earlier run cannot restart music.
* Web Audio engine: the singing is scheduled sample-accurately (the second clip is queued to start at the exact
  end of the first, after trimming encoder padding / dead air of at most 300 ms), so there is no audible gap.
  Playback speed is never changed, so pitch stays original at any game speed. iOS ignores `audio.volume`, which is why volume and
  normalisation go through Web Audio gain nodes.
* A missing or undecodable file is skipped; the game stays playable.
* Hidden tab or paused game suspends the audio context (song positions are preserved) and resumes with the game.

Details, the config reference and the normalisation values are in [docs/AUDIO.md](docs/AUDIO.md).

## Project layout

```
index.html  vite.config.js  vercel.json  package.json  package-lock.json  .gitignore
public/
  assets/audio/    the six recordings (lowercase names)
  sprites/         PNG exports of the pixel art
src/
  main.js          boot + debug globals (window.dinoGame / dinoAudio)
  game.js          game loop, scoring, run variables, input
  player.js obstacles.js sprites.js config.js style.css
  audio/
    audio-config.js    paths, volumes, event mapping, playback rules
    audio-manager.js   the single audio module (initialiseAudio, startRunningMusic, playNextRunningTrack,
                       playHighScoreCelebration, playNormalDeath, playHighScoreDeath, playFlyingEnemyDeath,
                       stopAllAudio, pauseAudio, resumeAudio, toggleMute, resetAudio, …)
    volume-control.js  the master-volume slider
tests/   static-checks.py  run-tests.py (gameplay)  audio-tests.py (scenarios 1-12)  server.py  bot.js
tools/   export-sprites.js
docs/    AUDIO.md
```

## Deploy: GitHub → Vercel

1. `git init && git add . && git commit -m "Dino Runner Telugu meme edition"`, create an empty GitHub repository and push.
2. On vercel.com choose **Add New → Project**, import the repository. The settings are read from `vercel.json`
   (Vite preset, `npm install`, `npm run build`, output `dist`). Click **Deploy**.
3. Open the deployed site, press Space, and check `https://<your-site>/assets/audio/sar-sarle.mp3` loads.

No environment variables are needed. Paths are relative and lowercase, so the same build works on Vercel, GitHub Pages
(sub-path) or any static host.

## Replacing a recording

Overwrite the file in `public/assets/audio/` keeping the same name (or change `file` in `src/audio/audio-config.js`),
run the app and, if the new clip is much louder or quieter, adjust its `normDb` / `volume` in the config.

## Testing and what was verified

`npm test` ran green: repository checks, 61 gameplay checks and 71 audio checks, in headless Chrome
(the audio checks measure the signal at the output of the Web Audio graph, not just function calls). The same suites
pass against the production build (`python3 tests/audio-tests.py --dist`), and `npm run build` succeeds.

Not verified here — please do a quick check yourself:

* **Safari, Firefox, Edge, iPhone Safari, Android Chrome hardware.** Only desktop Chrome and Chrome's mobile emulation
  (touch, 390 x 844) could be run. The code uses standard Web Audio, `OfflineAudioContext` decoding with a fallback to
  decoding after the first gesture, `webkitAudioContext` fallback, `navigator.audioSession` and, on older iOS, a silent
  looping `<audio>` so Web Audio plays with the silent switch on. These paths are untested on real devices.
* **The live Vercel deployment.** The build and the six asset URLs were verified locally (`vite preview`-style
  server, status 200, `audio/mpeg`, byte-range), not on Vercel itself.
