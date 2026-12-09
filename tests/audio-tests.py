#!/usr/bin/env python3
"""
Mandatory audio scenarios (tests 1-12 of the brief) + robustness checks, run in real headless Chrome with real
keyboard / touch events against tests/server.py (behaves like `vite dev`; add --dist to test the production build).

    python3 tests/audio-tests.py [--dist]

"Audible" is measured at the output of the Web Audio graph (AnalyserNode after the limiter), so a check such as
"Sar Sarle plays" means the clip was started AND signal reached the speakers, not just that a function was called.
"""
import os, sys, json, time
from playwright.sync_api import sync_playwright

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
CHROME = os.environ.get('CHROME', '/usr/bin/google-chrome')
sys.path.insert(0, os.path.join(ROOT, 'tests'))
import server
DIST = '--dist' in sys.argv
_srv, _port = server.start(0, dist=DIST)
URL = 'http://127.0.0.1:%d/' % _port
results = []
BAL = ('balayya-running-01', 'balayya-running-02')
HS_KEY = 'dino-runner.highscore'

def check(name, ok, info=''):
    results.append((name, bool(ok)))
    print(('PASS ' if ok else 'FAIL ') + name + (('  — ' + str(info)) if info != '' else ''))

HELPERS = """
window.__place = (spec, dx) => { const g = dinoGame, O = g.obstacles; O.gapRemaining = 1e9;
  const ob = O.pool.pop() || new DinoModules.Obstacles.Obstacle(); ob.init(spec, g.player.x + (dx || 30)); O.active.push(ob); };
window.__calm = () => { const O = dinoGame.obstacles; O.active.forEach(o => { o.active = false; O.pool.push(o); }); O.active.length = 0; O.gapRemaining = 1e9; };
window.__score = (s) => { dinoGame.distance = s / DinoModules.Config.SCORE.perPixel; };
window.__peak = async (ms) => { let m = 0; const t0 = performance.now(); while (performance.now() - t0 < ms) { m = Math.max(m, dinoAudio.rms()); await new Promise(r => setTimeout(r, 15)); } return m; };
window.__plays = (name) => dinoAudio.debug().log.filter(e => e.type === 'play' && e.name === name).length;
"""

def new_page(br, high=None, **kw):
    ctx = br.new_context(**kw)
    pg = ctx.new_page()
    errs = []
    pg.on('pageerror', lambda e: errs.append('PAGEERROR ' + str(e)))
    pg.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None)
    pg.goto(URL); pg.wait_for_function('window.dinoGame && dinoAudio.debug().loaded')
    if high is not None:
        pg.evaluate("localStorage.setItem(%r, %r)" % (HS_KEY, str(high))); pg.reload(); pg.wait_for_function('window.dinoGame')
    pg.wait_for_function("Object.values(dinoAudio.debug().loaded).every(Boolean)", timeout=10000)
    pg.add_script_tag(content=HELPERS)
    return ctx, pg, errs

def begin(pg, key='Space'):
    pg.keyboard.press(key)
    pg.wait_for_function("dinoGame.state === 'running'")
    pg.evaluate("__calm()")
    pg.wait_for_function("dinoGame.player.grounded", timeout=3000)

def dbg(pg): return pg.evaluate("dinoAudio.debug()")
def die(pg, spec):
    pg.wait_for_function("dinoGame.player.grounded", timeout=3000)
    pg.evaluate("__calm(); __place(%s, 24)" % json.dumps(spec))
    pg.wait_for_function("dinoGame.state === 'over'", timeout=5000)
CACTUS = {'kind': 'cactusLarge', 'count': 1}
PTERO = {'kind': 'ptero', 'heightKey': 'low', 'count': 1}

def reaching_record(pg, record):
    """score just below the record, then let the game run past it"""
    pg.evaluate("__score(%d)" % (record - 2))
    pg.wait_for_function("dinoGame.hasBrokenHighScore === true", timeout=8000)

with sync_playwright() as p:
    br = p.chromium.launch(executable_path=CHROME, args=['--no-sandbox'])

    # =========================================================== no autoplay
    ctx, pg, errs = new_page(br, high=100)
    pg.wait_for_timeout(1200)
    d = dbg(pg)
    check('no audio before the first interaction (no AudioContext, nothing played)', d['ctx'] is None and not [e for e in d['log'] if e['type'] == 'play'], d['ctx'])
    check('all six recordings are fetched + decoded silently in advance', all(d['loaded'].values()) and len(d['loaded']) == 6 and not d['failed'], d['loaded'])
    pg.keyboard.press('KeyM'); pg.wait_for_timeout(100); pg.keyboard.press('KeyM')       # a non-start gesture only unlocks audio
    check('unlocking the audio alone does not start music', dbg(pg)['singing'] is None and dbg(pg)['flow'] == 'IDLE')
    ctx.close()

    # =========================================================== TEST 1 + 2 : singing starts, survives jump / duck
    ctx, pg, errs = new_page(br, high=900000)
    t0 = time.time()
    pg.keyboard.press('Space'); pg.wait_for_function("dinoGame.state === 'running'"); pg.evaluate("__calm()")
    pg.wait_for_function("dinoAudio.debug().singing !== null", timeout=3000)
    lat = time.time() - t0
    d = dbg(pg)
    check('TEST 1  Balayya singing starts right after the first interaction', d['singing'] and d['singing']['name'] in BAL and d['flow'] == 'RUNNING' and d['ctx'] == 'running', f"{d['singing']}, {lat*1000:.0f} ms")
    peak = pg.evaluate("__peak(1500)")
    check('TEST 1  singing is audible at the output', peak > 0.01, f'peak rms {peak:.3f}')
    first = d['singing']['name']; plays0 = pg.evaluate("dinoAudio.debug().log.filter(e => e.type==='play').length")
    pos0 = d['singing']['pos']
    for i in range(14):
        pg.keyboard.press('Space'); pg.wait_for_timeout(110)
        pg.keyboard.down('ArrowDown'); pg.wait_for_timeout(90); pg.keyboard.up('ArrowDown'); pg.wait_for_timeout(60)
    d = dbg(pg)
    plays1 = len([e for e in d['log'] if e['type'] == 'play'])
    check('TEST 2  jumping + ducking 14 times never restarts or interrupts the singing', plays1 == plays0 and d['singing'] and d['singing']['name'] == first and d['singing']['pos'] > pos0 + 3.0, f"plays {plays0}->{plays1}, pos {pos0:.1f}->{d['singing']['pos']:.1f}")
    check('TEST 2  still audible after the jumps', pg.evaluate("__peak(900)") > 0.01)
    pg.evaluate("__score(900)")                                       # game speed is now far higher; pitch / speed must not change
    pg.wait_for_timeout(300)
    a = dbg(pg)['singing']; ta = time.time(); pg.wait_for_timeout(1500); b = dbg(pg)['singing']; tb = time.time()
    same = a['name'] == b['name'] and abs((b['pos'] - a['pos']) - (tb - ta)) < 0.12
    check('singing keeps its original speed at high game speed (1.0 s of song per 1.0 s of time)', same and pg.evaluate("dinoGame.speed") > 450, f"speed {pg.evaluate('dinoGame.speed'):.0f}px/s, song advanced {b['pos']-a['pos']:.2f}s in {tb-ta:.2f}s")
    ctx.close()

    # =========================================================== random first clip + alternation
    firsts = set()
    for i in range(8):
        ctx, pg, errs = new_page(br, high=100)
        begin(pg); pg.wait_for_function("dinoAudio.debug().singing !== null")
        firsts.add(dbg(pg)['singing']['name'])
        ctx.close()
    check('first clip is chosen at random (both clips occur in 8 starts)', len(firsts) == 2, sorted(firsts))

    ctx, pg, errs = new_page(br, high=100)
    begin(pg); pg.wait_for_function("dinoAudio.debug().singing !== null")
    d = dbg(pg); a = d['singing']['name']
    check('next clip is pre-scheduled sample-accurately (zero gap at the join)', d['singing']['next'] is not None and abs(d['singing']['gapToNext']) < 1e-6, f"next={d['singing']['next']} gap={d['singing']['gapToNext']}")
    pg.wait_for_function("dinoAudio.debug().log.some(e => e.type === 'track')", timeout=40000)
    d = dbg(pg); b = d['singing']['name']
    check('when one clip ends the OTHER one plays automatically, and keeps alternating', b != a and d['singing']['next'] == a, f'{a} -> {b} -> {d["singing"]["next"]}')
    check('audio continues across the join', pg.evaluate("__peak(1200)") > 0.01)
    ctx.close()

    # =========================================================== TEST 3 : cactus death, record not beaten -> Sar Sarle
    ctx, pg, errs = new_page(br, high=100000)
    begin(pg); pg.wait_for_function("dinoAudio.debug().singing !== null")
    die(pg, CACTUS)
    d = dbg(pg)
    check('TEST 3  cactus death: singing stops immediately, Sar Sarle starts', d['singing'] is None and d['dialogue'] == 'sar-sarle' and d['state'] == 'GAME_OVER', d['dialogue'])
    check('TEST 3  game frozen on GAME OVER with final score, collisionType = cactus', pg.evaluate("dinoGame.state") == 'over' and pg.evaluate("dinoGame.collisionType") == 'cactus')
    check('TEST 3  Sar Sarle is audible', pg.evaluate("__peak(1500)") > 0.01)
    pg.screenshot(path='/tmp/shots/audio_gameover.png') if os.path.isdir('/tmp/shots') else None
    wait_t = time.time()
    pg.wait_for_function("dinoAudio.debug().log.some(e => e.type === 'end' && e.name === 'sar-sarle')", timeout=12000)
    d = dbg(pg)
    plays = [e['name'] for e in d['log'] if e['type'] == 'play' and e['name'] not in BAL]
    check('TEST 3  plays once, runs to completion, nothing else is added on top (no sad music / collision sounds)', plays == ['sar-sarle'] and d['dialogue'] is None and d['singing'] is None, plays)
    pg.wait_for_timeout(1500)
    check('TEST 3  silence after the dialogue (does not loop)', pg.evaluate("__peak(500)") < 0.002 and len([e for e in dbg(pg)['log'] if e['name'] == 'sar-sarle' and e['type'] == 'play']) == 1)
    ctx.close()

    # =========================================================== TEST 4 + 5 + 6 : record broken -> celebration -> resume -> death
    ctx, pg, errs = new_page(br, high=40)
    begin(pg); pg.wait_for_function("dinoAudio.debug().singing !== null")
    check('run variables: highScoreAtRunStart = saved record, flags reset', pg.evaluate("dinoGame.highScoreAtRunStart") == 40 and pg.evaluate("dinoGame.hasBrokenHighScore") is False and pg.evaluate("dinoGame.hasPlayedHighScoreAudio") is False)
    pg.evaluate("__score(37)"); pg.wait_for_timeout(500)
    reaching_record(pg, 40) if not pg.evaluate("dinoGame.hasBrokenHighScore") else None
    pg.wait_for_function("dinoAudio.debug().dialogue === 'making-history'", timeout=4000)
    d = dbg(pg)
    check('TEST 4  We Are Making History plays when the previous record is beaten', d['dialogue'] == 'making-history' and d['state'] == 'CELEBRATING', d['state'])
    check('TEST 4  Balayya is paused (position preserved), gameplay NOT interrupted', d['singing'] is None and d['pausedAt'] is not None and pg.evaluate("dinoGame.state") == 'running', d['pausedAt'])
    check('TEST 4  HI counter flashes and NEW HIGH SCORE message shows', pg.evaluate("dinoGame.hiFlash") > 0 and pg.evaluate("dinoGame.hiMsg") > 0)
    check('TEST 4  the dialogue is audible', pg.evaluate("__peak(700)") > 0.01)
    pausedAt = d['pausedAt']
    pg.wait_for_function("dinoAudio.debug().dialogue === null", timeout=5000)
    pg.wait_for_function("dinoAudio.debug().singing !== null", timeout=3000)
    d = dbg(pg)
    resumed = [e for e in d['log'] if e['type'] == 'play' and e['name'] in BAL][-1]
    names = BAL[pausedAt['idx']]
    check('TEST 5  Balayya singing resumes after the celebration, from where it was paused', d['flow'] == 'RUNNING' and resumed['name'] == names and abs(resumed['offset'] - pausedAt['pos']) < 0.05, f"paused {names}@{pausedAt['pos']:.2f}s, resumed @{resumed['offset']:.2f}s")
    check('TEST 5  resumed singing is audible', pg.evaluate("__peak(1000)") > 0.01)
    pg.evaluate("__score(120)"); pg.wait_for_timeout(800); pg.evaluate("__score(400)"); pg.wait_for_timeout(500)
    check('TEST 4  celebration triggers exactly once per run (score keeps rising, no replay)', pg.evaluate("__plays('making-history')") == 1, pg.evaluate("__plays('making-history')"))
    check('record persisted live in localStorage while playing', int(pg.evaluate("localStorage.getItem(%r)" % HS_KEY)) >= 120)
    die(pg, CACTUS)
    d = dbg(pg)
    plays = [e['name'] for e in d['log'] if e['type'] == 'play' and e['name'] not in BAL]
    check('TEST 6  death after the record: only Idhentra plays (Sar Sarle does not)', d['dialogue'] == 'idhentra' and d['singing'] is None and plays == ['making-history', 'idhentra'], plays)
    check('TEST 6  GAME OVER shows the new high score', pg.evaluate("dinoGame.hasBrokenHighScore") is True and pg.evaluate("dinoGame.high") >= 400)
    check('TEST 6  Idhentra is audible', pg.evaluate("__peak(600)") > 0.01)
    pg.wait_for_function("dinoAudio.debug().dialogue === null", timeout=5000)
    check('TEST 6  Idhentra plays exactly once', pg.evaluate("__plays('idhentra')") == 1 and pg.evaluate("dinoAudio.debug().maxDialogues") == 1)
    ctx.close()

    # death DURING the celebration: making-history is cut, only Idhentra plays
    ctx, pg, errs = new_page(br, high=40)
    begin(pg); pg.wait_for_function("dinoAudio.debug().singing !== null")
    pg.evaluate("__score(41)"); pg.wait_for_function("dinoAudio.debug().dialogue === 'making-history'")
    die(pg, CACTUS)
    d = dbg(pg); plays = [e['name'] for e in d['log'] if e['type'] == 'play' and e['name'] not in BAL]
    check('death during the celebration: dialogues never overlap, Idhentra wins', d['dialogue'] == 'idhentra' and d['maxDialogues'] == 1 and plays == ['making-history', 'idhentra'], plays)
    pg.wait_for_function("dinoAudio.debug().log.some(e => e.type === 'end' && e.name === 'idhentra')", timeout=5000)
    check('the interrupted celebration never "ends" later (no stale callback, singing stays off)', not [e for e in dbg(pg)['log'] if e['type'] == 'end' and e['name'] == 'making-history'] and dbg(pg)['singing'] is None)
    ctx.close()

    # =========================================================== TEST 7 : pterodactyl, record not beaten -> Rakesh Master
    ctx, pg, errs = new_page(br, high=100000)
    begin(pg); pg.wait_for_function("dinoAudio.debug().singing !== null")
    pg.evaluate("__place({kind:'ptero', heightKey:'high', count:1}, 400)")     # a pterodactyl that is only flying nearby / avoided
    pg.wait_for_timeout(600)
    check('TEST 7  a pterodactyl appearing / flying nearby plays nothing special', dbg(pg)['dialogue'] is None and dbg(pg)['singing'] is not None)
    die(pg, PTERO)
    d = dbg(pg)
    check('TEST 7  flying-enemy death: singing stops, Rakesh Master plays', d['dialogue'] == 'rakesh-master' and d['singing'] is None and pg.evaluate("dinoGame.collisionType") == 'flying_enemy', d['dialogue'])
    check('TEST 7  Rakesh Master is audible (volume-normalised)', pg.evaluate("__peak(2500)") > 0.01)
    plays = [e['name'] for e in dbg(pg)['log'] if e['type'] == 'play' and e['name'] not in BAL]
    check('TEST 7  no other dialogue plays', plays == ['rakesh-master'], plays)
    ctx.close()

    # avoided pterodactyl: no reaction at all
    ctx, pg, errs = new_page(br, high=100000)
    begin(pg); pg.wait_for_function("dinoAudio.debug().singing !== null")
    pg.evaluate("__place({kind:'ptero', heightKey:'mid', count:1}, 120)"); pg.keyboard.down('ArrowDown'); pg.wait_for_timeout(1800); pg.keyboard.up('ArrowDown')
    d = dbg(pg)
    check('successfully ducking under a pterodactyl never plays Rakesh Master', pg.evaluate("dinoGame.state") == 'running' and pg.evaluate("__plays('rakesh-master')") == 0 and d['singing'] is not None)
    ctx.close()

    # =========================================================== TEST 8 : pterodactyl after the record -> Idhentra has priority
    ctx, pg, errs = new_page(br, high=40)
    begin(pg); pg.wait_for_function("dinoAudio.debug().singing !== null")
    pg.evaluate("__score(41)"); pg.wait_for_function("dinoAudio.debug().dialogue === 'making-history'")
    pg.wait_for_function("dinoAudio.debug().dialogue === null", timeout=5000)
    die(pg, PTERO)
    d = dbg(pg); plays = [e['name'] for e in d['log'] if e['type'] == 'play' and e['name'] not in BAL]
    check('TEST 8  flying-enemy collision after beating the record: Idhentra has priority over Rakesh Master', d['dialogue'] == 'idhentra' and 'rakesh-master' not in plays and pg.evaluate("dinoGame.collisionType") == 'flying_enemy', plays)
    ctx.close()

    # =========================================================== TEST 9 : restart while death audio is playing
    for label, spec, high, how in [('Sar Sarle', CACTUS, 100000, 'Space'), ('Rakesh Master', PTERO, 100000, 'KeyR'), ('Idhentra', CACTUS, 40, 'click')]:
        ctx, pg, errs = new_page(br, high=high)
        begin(pg); pg.wait_for_function("dinoAudio.debug().singing !== null")
        if high == 40:
            pg.evaluate("__score(41)"); pg.wait_for_function("dinoAudio.debug().dialogue === 'making-history'"); pg.wait_for_function("dinoAudio.debug().dialogue === null", timeout=5000)
        run_before = pg.evaluate("dinoGame.currentRunId")
        die(pg, spec)
        pg.wait_for_timeout(700)
        name = dbg(pg)['dialogue']
        assert name, 'dialogue should still be playing'
        if how == 'click':
            box = pg.evaluate("(() => { const r = document.getElementById('game').getBoundingClientRect(); return [r.x + r.width/2, r.y + r.height/2]; })()")
            pg.mouse.click(box[0], box[1])
        else: pg.keyboard.press(how)
        d = dbg(pg)
        check(f'TEST 9  restart ({how}) while {label} plays: the dialogue stops immediately', d['dialogue'] is None and pg.evaluate("dinoGame.state") == 'running', d['dialogue'])
        check(f'TEST 9  restart ({how}): new run, flags reset, singing begins at once',
              pg.evaluate("dinoGame.currentRunId") == run_before + 1 and pg.evaluate("dinoGame.hasBrokenHighScore") is False and pg.evaluate("dinoGame.hasPlayedHighScoreAudio") is False and pg.evaluate("dinoGame.collisionType") is None and pg.evaluate("dinoGame.currentScore") < 3 and d['singing'] is not None and d['state'] == 'RUNNING',
              f"run {run_before}->{pg.evaluate('dinoGame.currentRunId')}")
        if how == 'Space':
            pg.evaluate("__calm()")                                  # keep the new run alive so any stale callback would show up
            pg.wait_for_timeout(9000)
            d = dbg(pg)
            check('TEST 9  the cancelled dialogue never "ends" later and nothing restarts by itself (stale callbacks dead)', not [e for e in d['log'] if e['type'] == 'end'] and d['singing'] is not None and d['maxDialogues'] == 1)
        ctx.close()

    # restart, then die again straight away: a fresh death reaction is played
    ctx, pg, errs = new_page(br, high=100000)
    begin(pg); die(pg, CACTUS); pg.wait_for_timeout(400); pg.keyboard.press('Space'); pg.wait_for_function("dinoGame.state === 'running'"); pg.evaluate("__calm()")
    die(pg, PTERO)
    check('death after a restart plays its own (new) reaction', dbg(pg)['dialogue'] == 'rakesh-master' and pg.evaluate("__plays('sar-sarle')") == 1)
    ctx.close()

    # =========================================================== TEST 10 : persistence + first-run baseline
    ctx, pg, errs = new_page(br)
    pg.evaluate("localStorage.clear()"); pg.reload(); pg.wait_for_function("dinoGame.savedHighScore === 0")
    pg.wait_for_function("Object.values(dinoAudio.debug().loaded).every(Boolean)"); pg.add_script_tag(content=HELPERS)
    begin(pg); pg.wait_for_function("dinoAudio.debug().singing !== null")
    pg.evaluate("__score(1)"); pg.wait_for_timeout(400); pg.evaluate("__score(6)"); pg.wait_for_timeout(500)
    check('first-ever run only sets a baseline: no celebration at score 1 (or later in that run)', pg.evaluate("__plays('making-history')") == 0 and pg.evaluate("dinoGame.hasBrokenHighScore") is False)
    die(pg, CACTUS)
    check('first-ever run death uses Sar Sarle', dbg(pg)['dialogue'] == 'sar-sarle')
    saved = int(pg.evaluate("localStorage.getItem(%r)" % HS_KEY))
    check('TEST 10  record saved to localStorage', saved >= 6, saved)
    pg.reload(); pg.wait_for_function("window.dinoGame"); pg.wait_for_timeout(200)
    check('TEST 10  refreshing the page keeps the high score', pg.evaluate("dinoGame.savedHighScore") == saved and pg.evaluate("dinoGame.state") == 'ready', pg.evaluate("dinoGame.savedHighScore"))
    pg.wait_for_function("Object.values(dinoAudio.debug().loaded).every(Boolean)"); pg.add_script_tag(content=HELPERS)
    begin(pg); pg.wait_for_function("dinoAudio.debug().singing !== null")
    check('second run: highScoreAtRunStart is the saved record', pg.evaluate("dinoGame.highScoreAtRunStart") == saved)
    pg.evaluate("__score(%d)" % (saved + 3)); pg.wait_for_function("dinoAudio.debug().dialogue === 'making-history'", timeout=4000)
    check('second run beats the record -> celebration plays', True)
    ctx.close()

    # =========================================================== TEST 11 : mute, volume, pause / hidden tab, mobile
    ctx, pg, errs = new_page(br, high=100000)
    begin(pg); pg.wait_for_function("dinoAudio.debug().singing !== null")
    pg.click('#btn-mute'); pg.wait_for_timeout(250)
    d = dbg(pg)
    check('TEST 11  mute button silences the output (state MUTED) while the game goes on', d['muted'] and d['state'] == 'MUTED' and pg.evaluate("__peak(500)") < 0.0005 and pg.evaluate("dinoGame.state") == 'running', f"gain {d['gain']}")
    pg.keyboard.press('KeyM'); pg.wait_for_timeout(250)
    check('TEST 11  M unmutes and the singing is audible again (it kept its place while muted)', not dbg(pg)['muted'] and pg.evaluate("__peak(900)") > 0.01)
    pg.evaluate("(() => { const s = document.getElementById('vol-master'); s.value = 40; s.dispatchEvent(new Event('input', {bubbles: true})); })()"); pg.wait_for_timeout(200)
    pk40 = pg.evaluate("__peak(1500)"); g40 = dbg(pg)['gain']
    pg.evaluate("(() => { const s = document.getElementById('vol-master'); s.value = 100; s.dispatchEvent(new Event('input', {bubbles: true})); })()"); pg.wait_for_timeout(200)
    pk100 = pg.evaluate("__peak(1500)")
    check('TEST 11  master-volume slider scales the output', abs(g40 - 0.4) < 0.02 and pk100 > pk40 * 1.3, f'gain {g40:.2f}, peak 40%={pk40:.3f} vs 100%={pk100:.3f}')
    pg.evaluate("(() => { const s = document.getElementById('vol-master'); s.value = 55; s.dispatchEvent(new Event('input', {bubbles: true})); })()")
    pg.keyboard.press('KeyM'); pg.wait_for_timeout(100)
    pg.reload(); pg.wait_for_function("window.dinoGame"); pg.wait_for_timeout(200)
    check('TEST 11  mute + master volume survive a refresh', pg.evaluate("dinoAudio.muted") is True and abs(pg.evaluate("dinoAudio.master") - 0.55) < 1e-6 and pg.evaluate("document.getElementById('vol-master').value") == '55')
    ctx.close()

    ctx, pg, errs = new_page(br, high=100000)
    begin(pg); pg.wait_for_function("dinoAudio.debug().singing !== null")
    p0 = dbg(pg)['singing']['pos']
    pg.evaluate("Object.defineProperty(document, 'hidden', {configurable:true, get:() => true}); document.dispatchEvent(new Event('visibilitychange'))")
    pg.wait_for_timeout(1200)
    d = dbg(pg)
    check('TEST 11  hidden tab pauses the game AND the audio', pg.evaluate("dinoGame.state") == 'paused' and d['state'] == 'PAUSED' and d['ctx'] == 'suspended', d['ctx'])
    p1 = d['singing']['pos']
    pg.evaluate("Object.defineProperty(document, 'hidden', {configurable:true, get:() => false}); document.dispatchEvent(new Event('visibilitychange'))")
    pg.wait_for_timeout(300)
    check('TEST 11  audio stays paused until the player resumes the game, and the song position is preserved', dbg(pg)['ctx'] == 'suspended' and abs(dbg(pg)['singing']['pos'] - p1) < 0.05 and p1 - p0 < 2.5, f'{p0:.2f} -> {p1:.2f}')
    pg.keyboard.press('KeyP'); pg.wait_for_timeout(500)
    d = dbg(pg)
    check('TEST 11  resuming continues the same song from the same place', d['ctx'] == 'running' and d['singing'] and d['singing']['pos'] > p1 and d['singing']['pos'] < p1 + 1.5 and pg.evaluate("__peak(800)") > 0.01, d['singing'])
    # death dialogue is also paused with the tab
    die(pg, CACTUS); pg.wait_for_timeout(300)
    pg.evaluate("Object.defineProperty(document, 'hidden', {configurable:true, get:() => true}); document.dispatchEvent(new Event('visibilitychange'))")
    pg.wait_for_timeout(300)
    pg.evaluate("Object.defineProperty(document, 'hidden', {configurable:true, get:() => false}); document.dispatchEvent(new Event('visibilitychange'))")
    pg.wait_for_timeout(600)
    check('a death dialogue is paused while the tab is hidden and continues afterwards (no overlap)', dbg(pg)['dialogue'] == 'sar-sarle' and dbg(pg)['maxDialogues'] == 1 and pg.evaluate("__peak(600)") > 0.01)
    check('no console errors / page exceptions in the desktop scenarios', not errs, errs)
    ctx.close()

    ctx, pg, errs = new_page(br, high=100000, viewport={'width': 390, 'height': 844}, device_scale_factor=3, is_mobile=True, has_touch=True)
    pg.touchscreen.tap(195, 140)
    pg.wait_for_function("dinoGame.state === 'running'"); pg.evaluate("__calm()")
    pg.wait_for_function("dinoAudio.debug().singing !== null", timeout=3000)
    check('TEST 11  mobile: a tap unlocks audio and starts the singing', dbg(pg)['ctx'] == 'running' and pg.evaluate("__peak(1200)") > 0.01)
    pg.tap('#btn-mute'); pg.wait_for_timeout(250)
    check('TEST 11  mobile: speaker button mutes', dbg(pg)['muted'] and pg.evaluate("__peak(500)") < 0.0005)
    pg.tap('#btn-mute'); pg.wait_for_timeout(250)
    die(pg, PTERO); pg.wait_for_timeout(300)
    check('TEST 11  mobile: flying-enemy death plays Rakesh Master', dbg(pg)['dialogue'] == 'rakesh-master' and pg.evaluate("__peak(1000)") > 0.01)
    pg.touchscreen.tap(195, 140); pg.wait_for_timeout(100)
    check('TEST 11  mobile: tap restarts and stops the dialogue at once', dbg(pg)['dialogue'] is None and pg.evaluate("dinoGame.state") == 'running' and dbg(pg)['singing'] is not None)
    check('no console errors on mobile', not errs, errs)
    ctx.close()

    # =========================================================== robustness: a missing file never breaks the game
    ctx = br.new_context(); pg = ctx.new_page(); errs = []
    pg.on('pageerror', lambda e: errs.append(str(e)))
    ctx.route('**/assets/audio/rakesh-master.mp3', lambda r: r.fulfill(status=404, body=''))
    pg.goto(URL); pg.wait_for_function('window.dinoGame'); pg.wait_for_timeout(1200); pg.add_script_tag(content=HELPERS)
    pg.evaluate("localStorage.setItem(%r,'100000')" % HS_KEY); pg.reload(); pg.wait_for_function('window.dinoGame'); pg.wait_for_timeout(1200); pg.add_script_tag(content=HELPERS)
    begin(pg); pg.wait_for_function("dinoAudio.debug().singing !== null")
    die(pg, PTERO); pg.wait_for_timeout(400)
    d = dbg(pg)
    check('missing Rakesh Master file: game still plays, dies, shows GAME OVER, no crash', pg.evaluate("dinoGame.state") == 'over' and 'rakesh-master' in ''.join(d['failed']) .replace('rakeshMaster', 'rakesh-master') and not errs, (d['failed'], errs))
    pg.keyboard.press('Space'); pg.wait_for_timeout(500)
    check('...and the next run still sings', pg.evaluate("dinoGame.state") == 'running' and dbg(pg)['singing'] is not None)
    ctx.close()
    ctx = br.new_context(); pg = ctx.new_page(); errs = []
    pg.on('pageerror', lambda e: errs.append(str(e)))
    ctx.route('**/assets/audio/*.mp3', lambda r: r.abort())
    pg.goto(URL); pg.wait_for_function('window.dinoGame'); pg.wait_for_timeout(1000); pg.add_script_tag(content=HELPERS)
    begin(pg); pg.wait_for_timeout(300); die(pg, CACTUS); pg.keyboard.press('KeyM'); pg.wait_for_timeout(400); pg.keyboard.press('Space'); pg.wait_for_timeout(300)
    check('every audio file blocked: the game is fully playable, silent, no exceptions', pg.evaluate("dinoGame.state") == 'running' and not errs, errs)
    ctx.close()

    # =========================================================== TEST 12 : the six files are reachable exactly as the browser will request them
    import urllib.request
    files = ['balayya-running-01', 'balayya-running-02', 'sar-sarle', 'making-history', 'idhentra', 'rakesh-master']
    ok, info = True, []
    for f in files:
        u = URL + 'assets/audio/%s.mp3' % f
        try:
            r = urllib.request.urlopen(u); body = r.read()
            good = r.status == 200 and r.headers.get('Content-Type') == 'audio/mpeg' and len(body) > 5000
            rq = urllib.request.Request(u, headers={'Range': 'bytes=0-99'}); r2 = urllib.request.urlopen(rq)
            good = good and r2.status == 206
        except Exception as e:
            good = False; body = b''
        ok = ok and good; info.append('%s:%s' % (f, len(body)))
    check('TEST 12  all six MP3s are served from /assets/audio/ (200, audio/mpeg, byte-range)' + (' [production build]' if DIST else ' [dev server]'), ok, ' '.join(info))
    ctx, pg, errs = new_page(br, high=100000)
    d = dbg(pg)
    check('TEST 12  the page itself decoded all six from the relative asset path', all(d['loaded'].values()) and not d['failed'])
    ctx.close()

    br.close()

bad = [n for n, ok in results if not ok]
print('\n%d/%d checks passed' % (len(results) - len(bad), len(results)))
sys.exit(1 if bad else 0)
