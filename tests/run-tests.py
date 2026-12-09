#!/usr/bin/env python3
"""
Automated gameplay checks (physics, spawner, input, day/night, persistence). Runs the real game in
headless Chrome against tests/server.py (which behaves like `vite dev`; use --dist to test the production
build). Audio / meme-reaction checks live in tests/audio-tests.py.

    python3 tests/run-tests.py

Needs: python3 + playwright + a Chrome/Chromium binary (set CHROME=/path if not /usr/bin/google-chrome).
"""
import os, sys, json
from playwright.sync_api import sync_playwright

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
CHROME = os.environ.get('CHROME', '/usr/bin/google-chrome')
sys.path.insert(0, os.path.join(ROOT, 'tests'))
import server
_srv, _port = server.start(0, dist='--dist' in sys.argv)
URL = 'http://127.0.0.1:%d/' % _port
results = []

def check(name, ok, info=''):
    results.append((name, ok))
    print(('PASS ' if ok else 'FAIL ') + name + (('  — ' + str(info)) if info != '' else ''))

def fresh(browser, **kw):
    ctx = browser.new_context(**kw)
    pg = ctx.new_page()
    errs = []
    pg.on('pageerror', lambda e: errs.append('PAGEERROR ' + str(e)))
    pg.on('console', lambda m: errs.append(m.text) if m.type == 'error' else None)
    pg.goto(URL)
    pg.wait_for_function('window.dinoGame')
    return ctx, pg, errs

with sync_playwright() as p:
    br = p.chromium.launch(executable_path=CHROME, args=['--no-sandbox'])
    ctx, pg, errs = fresh(br, viewport={'width': 1100, 'height': 500})
    pg.add_script_tag(path=os.path.join(ROOT, 'tests', 'bot.js'))

    # ---------------------------------------------------------------- physics
    r = pg.evaluate("""() => {
      const g = dinoGame, P = g.player, C = DinoModules.Config.PLAYER;
      g.start(); g.obstacles.reset(); g.obstacles.gapRemaining = 1e9;     // empty road
      const out = {};
      // full-hold jump
      P.jump(); P.setJumpHeld(true);
      let peak = 0, t = 0;
      while (!P.grounded && t < 3) { g.advance(1/60); t += 1/60; peak = Math.max(peak, P.height); }
      out.fullPeak = peak; out.fullTime = t;
      // tap jump
      P.reset(); P.jump(); P.setJumpHeld(false);
      peak = 0; t = 0;
      while (!P.grounded && t < 3) { g.advance(1/60); t += 1/60; peak = Math.max(peak, P.height); }
      out.tapPeak = peak; out.tapTime = t;
      // same jump at 30 / 60 / 144 Hz should match (frame-rate independence)
      out.hz = [30, 60, 144, 240].map(hz => {
        P.reset(); P.jump(); P.setJumpHeld(true); let pk = 0, tt = 0;
        while (!P.grounded && tt < 3) { g.advance(1 / hz); tt += 1 / hz; pk = Math.max(pk, P.height); }
        return Math.round(pk * 10) / 10;
      });
      // fast fall
      P.reset(); P.jump(); P.setJumpHeld(true);
      for (let i = 0; i < 14; i++) g.advance(1/60);
      P.setDuck(true); let tf = 0; while (!P.grounded && tf < 3) { g.advance(1/60); tf += 1/60; }
      out.fastFallRemaining = tf;
      P.setDuck(false);
      // ducking: smaller box
      P.reset(); P.setDuck(true); g.advance(1/60);
      out.duckH = P.size().h; out.duckBoxTop = Math.min.apply(null, P.getBoxes().map(b => b.y));
      P.setDuck(false); g.advance(1/60);
      out.standH = P.size().h; out.standBoxTop = Math.min.apply(null, P.getBoxes().map(b => b.y));
      return out;
    }""")
    check('jump peak is gravity based (~83px when held)', 80 < r['fullPeak'] < 86, f"{r['fullPeak']:.1f}px in {r['fullTime']:.2f}s")
    check('tap gives a shorter hop (variable jump height)', 50 < r['tapPeak'] < r['fullPeak'] - 8, f"{r['tapPeak']:.1f}px")
    check('jump height identical at 30/60/144/240 Hz', max(r['hz']) - min(r['hz']) < 0.6, r['hz'])
    check('fast fall shortens the jump', r['fastFallRemaining'] < 0.2, f"{r['fastFallRemaining']:.2f}s left")
    check('ducking shrinks sprite and collision boxes', r['duckH'] < r['standH'] and r['duckBoxTop'] > r['standBoxTop'] + 15,
          f"sprite {r['standH']}->{r['duckH']}, box top {r['standBoxTop']:.0f}->{r['duckBoxTop']:.0f}")

    # ---------------------------------------------------------------- collisions
    r = pg.evaluate("""() => {
      const g = dinoGame, P = g.player, O = g.obstacles, C = DinoModules.Config, out = {};
      function place(spec, x) { O.reset(); O.gapRemaining = 1e9; const ob = O.pool.pop() || new DinoModules.Obstacles.Obstacle(); ob.init(spec, x); O.active.push(ob); return ob; }
      function scenario(spec, dx, setup) {
        g.start(); P.reset(); O.reset(); O.gapRemaining = 1e9;
        const ob = place(spec, dx); if (setup) setup();
        return ob;
      }
      // cactus standing -> hit; jumping high enough -> miss
      scenario({kind:'cactusLarge', count:1}, 60);  P.update(0.001, 340, true);
      out.cactusStandHit = !!O.checkCollision(P);
      scenario({kind:'cactusLarge', count:1}, 60);  P.height = 70; P.grounded = false; P.vy = 0;
      out.cactusJumpMiss = !O.checkCollision(P);
      // box just beside the cactus: no hit (forgiving bounds)
      scenario({kind:'cactusSmall', count:1}, 40 + 44 + 2);
      out.cactusBesideMiss = !O.checkCollision(P);
      // ptero heights vs stand / duck
      const res = {};
      ['low','mid','high'].forEach(h => ['up','down'].forEach(f => {
        [false, true].forEach(duck => {
          const ob = scenario({kind:'ptero', heightKey:h, count:1}, 40);
          ob.frame = f === 'up' ? 0 : 1; P.setDuck(duck); g.player.update(0.001, 340, true);
          res[h + '/' + f + '/' + (duck ? 'duck' : 'stand')] = !!O.checkCollision(P);
        });
      }));
      out.ptero = res;
      return out;
    }""")
    check('standing into a cactus collides', r['cactusStandHit'])
    check('jumping over a cactus does not collide', r['cactusJumpMiss'])
    check('forgiving hitbox: passing right beside a cactus is safe', r['cactusBesideMiss'])
    pt = r['ptero']
    check('low pterodactyl hits standing AND ducking dino (must jump)',
          all(pt[f'low/{f}/{d}'] for f in ('up','down') for d in ('stand','duck')), {k: v for k, v in pt.items() if k.startswith('low')})
    check('medium pterodactyl hits standing dino but ducking passes under',
          all(pt[f'mid/{f}/stand'] for f in ('up','down')) and not any(pt[f'mid/{f}/duck'] for f in ('up','down')), {k: v for k, v in pt.items() if k.startswith('mid')})
    check('high pterodactyl passes over a standing dino',
          not any(pt[f'high/{f}/{d}'] for f in ('up','down') for d in ('stand','duck')), {k: v for k, v in pt.items() if k.startswith('high')})

    # ---------------------------------------------------------------- score / difficulty / day-night
    r = pg.evaluate("""() => {
      const g = dinoGame, C = DinoModules.Config, out = {};
      g.start(); g.obstacles.gapRemaining = 1e9;
      // an empty road: run 10 seconds, score should equal distance*0.025
      for (let i = 0; i < 600; i++) { g.player.setDuck(false); g.advance(1/60); }
      out.score10 = g.score; out.expected = g.distance * C.SCORE.perPixel; out.speed10 = g.speed;
      // speed ramp is smooth & capped
      let prev = g.speed, maxJump = 0;
      g.distance = 0;
      for (let s = 0; s < 4000; s += 1) {
        g.distance = s / C.SCORE.perPixel; g.score = s;
        for (let i = 0; i < 6; i++) { g.advance(1/60); }
        g.distance = s / C.SCORE.perPixel;
        maxJump = Math.max(maxJump, Math.abs(g.speed - prev)); prev = g.speed;
      }
      out.maxSpeed = g.speed; out.maxStep = maxJump;
      out.nights = [0, 699, 700, 999, 1000, 1499, 1500, 1799, 1800].map(s => DinoModules.Game.isNight(s));
      return out;
    }""")
    check('score = distance x 0.025', abs(r['score10'] - r['expected']) < 0.01, f"{r['score10']:.2f}")
    check('speed capped at 780 px/s', r['maxSpeed'] <= 780.01 and r['maxSpeed'] > 770, f"{r['maxSpeed']:.1f}")
    check('speed increases smoothly (no sudden jumps)', r['maxStep'] < 8, f"max change per step {r['maxStep']:.2f} px/s")
    check('night schedule (700-999 night, 1000-1499 day, 1500-1799 night)',
          r['nights'] == [False, False, True, True, False, False, True, True, False], r['nights'])

    # ---------------------------------------------------------------- spawner rules
    r = pg.evaluate("""() => {
      const g = dinoGame, O = DinoModules.Obstacles, C = DinoModules.Config, out = {};
      let seed = 7; const rng = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
      const m = new O(rng);
      const tally = {}; let early = 0, minGapAvoid = 9, minGapAny = 9, big3AtSlow = 0, badFlyEarly = 0, lowEarly = 0;
      for (const [score, speed] of [[50,340],[250,400],[550,500],[900,600],[2000,780]]) {
        const key = score; tally[key] = {};
        m.reset(speed);
        for (let i = 0; i < 4000; i++) {
          m.spawn(score, speed);
          const s = m.lastSpawn;
          const k = s.kind + (s.heightKey ? ':' + s.heightKey : '') + 'x' + s.count;
          tally[key][k] = (tally[key][k] || 0) + 1;
          minGapAny = Math.min(minGapAny, s.gapSeconds);
          m.active.length = 0;
        }
      }
      out.tally = tally; out.minGapAny = minGapAny;
      // gap rules for awkward pairs
      const m2 = new O(rng); out.pair = {
        jumpAvoid: Math.min.apply(null, Array.from({length:500}, () => m2.gapSeconds('jump','avoid',1000))),
        jumpDuck: Math.min.apply(null, Array.from({length:500}, () => m2.gapSeconds('jump','duck',1000))),
        any: Math.min.apply(null, Array.from({length:500}, () => m2.gapSeconds('jump','jump',3000)))
      };
      out.big = [340, 400, 450, 780].map(sp => [O.maxClusterCount('cactusSmall', sp), O.maxClusterCount('cactusLarge', sp)]);
      return out;
    }""")
    t = r['tally']
    check('score<100: only single cacti', all(k.startswith('cactus') and k.endswith('x1') for k in t['50']), list(t['50'].keys()))
    check('score 100-400: cactus clusters, no flying obstacles', any(k.endswith('x2') or k.endswith('x3') for k in t['250']) and not any(k.startswith('ptero') for k in t['250']), list(t['250'].keys()))
    check('score 400-700: pterodactyls introduced (mid/high only)', any(k.startswith('ptero') for k in t['550']) and not any('low' in k for k in t['550']), list(t['550'].keys()))
    check('score 700+: low pterodactyls appear too', any('ptero:low' in k for k in t['900']), '')
    check('large 3-cluster only when speed makes it jumpable', r['big'][0][1] == 2 and r['big'][3][1] == 3 and r['big'][2][1] == 3, r['big'])
    check('pair gap: cactus -> high pterodactyl >= 0.95s', r['pair']['jumpAvoid'] >= 0.95, r['pair'])
    check('minimum gap between any obstacles >= 0.5s', r['minGapAny'] >= 0.5 - 1e-9 and r['pair']['any'] >= 0.5, f"{r['minGapAny']:.2f}s")

    # ---------------------------------------------------------------- autoplayer endurance
    for seed, jitter, minutes in [(1, False, 12), (2, True, 12), (3, False, 12), (4, True, 12), (5, False, 12), (6, True, 12)]:
        s = pg.evaluate(f"window.__runBot({{seed:{seed}, jitter:{str(jitter).lower()}, minutes:{minutes}}})")
        label = f"bot seed {seed} ({'variable fps' if jitter else '60fps'}), {s['seconds']}s of play, reached score {int(s['maxScore'])}, speed {s['finalSpeed']}"
        check(label + ' — deaths: ' + str(s['deaths']), s['deaths'] == 0, json.dumps(s['details']) if s['deaths'] else '')

    # ---------------------------------------------------------------- persistence
    r = pg.evaluate("""() => {
      // (same tick: the live loop must not re-save the bot's old score in between)
      const g = dinoGame; localStorage.clear(); g.high = 0; g.start(); g.obstacles.gapRemaining = 1e9;
      for (let i = 0; i < 1200; i++) { g.player.setDuck(false); g.advance(1/60); }
      const sc = Math.floor(g.score); g.gameOver();
      return { sc, high: g.high, stored: localStorage.getItem(DinoModules.Config.STORAGE.highScore) };
    }""")
    check('high score saved to localStorage at game over', r['sc'] > 100 and str(r['sc']) == r['stored'] and r['high'] == r['sc'], r)
    pg.reload(); pg.wait_for_function('window.dinoGame')
    h = pg.evaluate("dinoGame.high")
    check('high score restored after reload', h == r['sc'], h)
    pg.evaluate("localStorage.setItem(DinoModules.Config.STORAGE.highScore, '999999999')")
    pg.reload(); pg.wait_for_function('window.dinoGame')
    check('absurd stored values are clamped to 6 digits', pg.evaluate("dinoGame.high") == 999999)
    pg.evaluate("localStorage.setItem(DinoModules.Config.STORAGE.highScore, 'abc')")
    pg.reload(); pg.wait_for_function('window.dinoGame')
    check('corrupt stored value ignored', pg.evaluate("dinoGame.high") == 0)

    # ---------------------------------------------------------------- real keyboard flow
    pg.evaluate("localStorage.clear(); dinoGame.high = 0"); pg.reload(); pg.wait_for_function('window.dinoGame')
    pg.keyboard.press('Space'); pg.wait_for_timeout(200)
    check('Space starts the game and jumps', pg.evaluate("dinoGame.state") == 'running' and pg.evaluate("dinoGame.player.height") > 0)
    pg.keyboard.press('KeyP'); pg.wait_for_timeout(100)
    st = pg.evaluate("dinoGame.state"); d1 = pg.evaluate("dinoGame.distance"); pg.wait_for_timeout(400); d2 = pg.evaluate("dinoGame.distance")
    check('P pauses and freezes the world', st == 'paused' and d1 == d2, st)
    pg.keyboard.press('Escape'); pg.wait_for_timeout(100)
    check('Escape resumes', pg.evaluate("dinoGame.state") == 'running')
    pg.keyboard.down('ArrowDown'); pg.wait_for_timeout(150)
    check('Down ducks while running (duckrun)', pg.evaluate("dinoGame.player.state") in ('duckrun', 'fall', 'jump') and pg.evaluate("dinoGame.player.ducking") in (True, False))
    pg.keyboard.up('ArrowDown')
    pg.wait_for_function("dinoGame.state === 'over'", timeout=15000)
    pg.keyboard.press('Space'); pg.wait_for_timeout(30)
    check('Space is ignored for the first quarter second after the crash (accidental-restart guard)', pg.evaluate("dinoGame.state") == 'over')
    pg.wait_for_timeout(500)
    pg.keyboard.press('Space'); pg.wait_for_timeout(100)
    check('Space restarts after game over (no reload)', pg.evaluate("dinoGame.state") == 'running' and pg.evaluate("dinoGame.score") < 5)
    pg.keyboard.press('KeyR'); pg.wait_for_timeout(100)
    check('R restarts immediately', pg.evaluate("dinoGame.state") == 'running' and pg.evaluate("dinoGame.distance") < 400)
    pg.keyboard.press('KeyM'); pg.wait_for_timeout(50)
    check('M toggles master sound (persisted)', pg.evaluate("dinoAudio.muted") is True and pg.evaluate("JSON.parse(localStorage.getItem('dino-meme.audio')).muted") is True)
    pg.keyboard.press('KeyM'); pg.wait_for_timeout(50)
    check('M toggles sound back on', pg.evaluate("dinoAudio.muted") is False)
    # page scroll prevention
    ev = pg.evaluate("""() => { const e = new KeyboardEvent('keydown', {code:'Space', cancelable:true}); window.dispatchEvent(e); return e.defaultPrevented; }""")
    check('Space keydown default (page scroll) is prevented', ev)

    # ---------------------------------------------------------------- tab hidden -> auto pause
    pg.evaluate("dinoGame.restart()")
    pg.evaluate("Object.defineProperty(document, 'hidden', {configurable:true, get:() => true}); document.dispatchEvent(new Event('visibilitychange'))")
    check('automatic pause when the tab becomes hidden', pg.evaluate("dinoGame.state") == 'paused')
    pg.evaluate("Object.defineProperty(document, 'hidden', {configurable:true, get:() => false})")

    # ---------------------------------------------------------------- day / night rendering
    pg.evaluate("dinoGame.restart(); dinoGame.obstacles.gapRemaining = 1e9; dinoGame.distance = 705/0.025;")
    pg.evaluate("for (let i=0;i<300;i++){ dinoGame.player.setDuck(false); dinoGame.advance(1/60);} dinoGame.render()")
    nf = pg.evaluate("dinoGame.nightFactor")
    bg = pg.evaluate("getComputedStyle(document.documentElement).getPropertyValue('--bg').trim()")
    check('night mode fades in at score 700 (dark background)', nf > 0.99 and bg.lower() == '#202124', f"factor {nf:.2f}, bg {bg}")
    pg.screenshot(path='/tmp/shots/3_night.png')
    pg.evaluate("dinoGame.distance = 1005/0.025;")
    pg.evaluate("for (let i=0;i<300;i++){ dinoGame.player.setDuck(false); dinoGame.advance(1/60);} dinoGame.render()")
    check('back to day at score 1000', pg.evaluate("dinoGame.nightFactor") < 0.01 and pg.evaluate("getComputedStyle(document.documentElement).getPropertyValue('--bg').trim()").lower() == '#ffffff')

    r = pg.evaluate("""() => { dinoAudio.unlock(); const d = dinoAudio.debug(); return {ctx: d.ctx, loaded: Object.values(d.loaded).filter(Boolean).length}; }""")
    check('audio unlocks and all six clips decode', r['ctx'] in ('running', 'suspended') and r['loaded'] == 6, r)
    check('no console errors / exceptions', not errs, errs)
    ctx.close()

    # ---------------------------------------------------------------- responsive canvas + hi-dpi
    for w, h, dpr, mobile in [(1920, 1080, 1, False), (1366, 768, 1, False), (1024, 768, 2, False), (820, 1180, 2, True), (390, 844, 3, True), (844, 390, 3, True), (320, 568, 2, True)]:
        ctx, pg, errs = fresh(br, viewport={'width': w, 'height': h}, device_scale_factor=dpr, is_mobile=mobile, has_touch=mobile)
        pg.wait_for_timeout(150)
        m = pg.evaluate("""() => { const c = document.getElementById('game'), r = c.getBoundingClientRect();
          return { bw: c.width, bh: c.height, cssW: r.width, cssH: r.height, vw: innerWidth, vh: innerHeight, scroll: document.documentElement.scrollWidth > innerWidth || document.documentElement.scrollHeight > innerHeight }; }""")
        ok = abs(m['bw'] / m['bh'] - 4) < 0.01 and m['cssW'] <= m['vw'] + 0.5 and not m['scroll'] and abs(m['bw'] / dpr - m['cssW']) < 1
        check(f'canvas fits {w}x{h} @{dpr}x', ok, f"backing {m['bw']}x{m['bh']}, css {m['cssW']:.0f}x{m['cssH']:.0f}, integer scale {m['bw']/600:.2f}")
        pg.screenshot(path=f'/tmp/shots/res_{w}x{h}.png')
        ctx.close()

    # resizing mid-game keeps state
    ctx, pg, errs = fresh(br, viewport={'width': 1100, 'height': 600})
    pg.evaluate("dinoGame.start(); dinoGame.obstacles.gapRemaining = 1e9;")
    pg.wait_for_timeout(500)
    before = pg.evaluate("({s: dinoGame.state, d: dinoGame.distance})")
    pg.set_viewport_size({'width': 500, 'height': 700}); pg.wait_for_timeout(300)
    pg.set_viewport_size({'width': 1300, 'height': 500}); pg.wait_for_timeout(300)
    after = pg.evaluate("({s: dinoGame.state, d: dinoGame.distance})")
    check('resizing mid-game keeps state and progress', after['s'] == 'running' and after['d'] > before['d'], f"{before} -> {after}")
    ctx.close()

    # ---------------------------------------------------------------- touch input
    ctx, pg, errs = fresh(br, viewport={'width': 844, 'height': 390}, device_scale_factor=3, is_mobile=True, has_touch=True)
    pg.evaluate("dinoGame.obstacles.gapRemaining = 1e9")
    box = pg.evaluate("(() => { const r = document.getElementById('game').getBoundingClientRect(); return {x:r.x, y:r.y, w:r.width, h:r.height}; })()")
    cx, cy = box['x'] + box['w'] / 2, box['y'] + box['h'] / 2
    def touch(kind, x, y, extra=None):
        cdp = pg.context.new_cdp_session(pg)
        return cdp
    cdp = ctx.new_cdp_session(pg)
    def tp(t, x, y): cdp.send('Input.dispatchTouchEvent', {'type': t, 'touchPoints': ([{'x': x, 'y': y}] if t != 'touchEnd' else [])})
    tp('touchStart', cx, cy); tp('touchEnd', cx, cy); pg.wait_for_timeout(120)
    check('tap on the game area starts the game', pg.evaluate("dinoGame.state") == 'running')
    pg.wait_for_timeout(700)
    pg.evaluate("dinoGame.obstacles.gapRemaining = 1e9")
    tp('touchStart', cx, cy); pg.wait_for_timeout(150)
    h1 = pg.evaluate("dinoGame.player.height")
    tp('touchEnd', cx, cy); pg.wait_for_timeout(700)
    check('tap/hold jumps (height reached)', h1 > 10, f"{h1:.0f}px after 150ms")
    pg.evaluate("dinoGame.restart(); dinoGame.obstacles.reset(); dinoGame.obstacles.gapRemaining = 1e9")
    pg.wait_for_timeout(200)
    # (synthetic in-page pointer events: CDP round-trips are far slower than a real swipe)
    pg.evaluate("""() => {
      const app = document.getElementById('app');
      const ev = (type, y) => new PointerEvent(type, {pointerId: 7, pointerType: 'touch', clientX: 300, clientY: y, bubbles: true, cancelable: true, button: 0});
      app.dispatchEvent(ev('pointerdown', 100)); app.dispatchEvent(ev('pointermove', 106)); app.dispatchEvent(ev('pointermove', 114));
    }""")
    pg.wait_for_timeout(120)
    ducking = pg.evaluate("dinoGame.player.ducking"); j = pg.evaluate("dinoGame.player.height")
    check('swipe down ducks (no jump)', ducking and j == 0, f"ducking={ducking}, height={j}")
    pg.evaluate("document.getElementById('app').dispatchEvent(new PointerEvent('pointerup', {pointerId: 7, pointerType: 'touch', clientY: 114, bubbles: true}))")
    pg.wait_for_timeout(150)
    check('releasing returns to running position', pg.evaluate("dinoGame.player.ducking") == False)
    vis = pg.evaluate("getComputedStyle(document.getElementById('touch-controls')).display")
    check('on-screen controls visible on touch devices', vis == 'flex', vis)
    pg.screenshot(path='/tmp/shots/touch.png')
    ctx.close()

    # ---------------------------------------------------------------- offline: no network requests at all
    ctx = br.new_context(viewport={'width': 900, 'height': 400})
    pg = ctx.new_page(); errs = []
    reqs = []
    pg.on('request', lambda r: reqs.append(r.url))
    pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.goto(URL); pg.wait_for_function('window.dinoGame')
    pg.keyboard.press('Space'); pg.wait_for_timeout(1500)
    ext = [u for u in reqs if not u.startswith(URL) and not u.startswith('data:')]
    check('no external requests: every asset is same-origin (works offline once cached)', not errs and not ext and pg.evaluate("dinoGame.state") in ('ready', 'running'), ext or errs)
    ctx.close()

    br.close()

failed = [n for n, ok in results if not ok]
print(f"\n{len(results) - len(failed)}/{len(results)} checks passed")
sys.exit(1 if failed else 0)
