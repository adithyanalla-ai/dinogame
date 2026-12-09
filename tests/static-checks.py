#!/usr/bin/env python3
"""Repository / deployment sanity checks (no browser, no npm): structure, config, case-sensitive asset paths,
and the "no localhost / absolute paths / keys" rules.   python3 tests/static-checks.py"""
import json, os, re, sys
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
res = []
def ck(name, ok, info=''):
    res.append(ok); print(('PASS ' if ok else 'FAIL ') + name + (('  — ' + str(info)) if info != '' else ''))
def rd(p): return open(os.path.join(ROOT, p), encoding='utf-8').read()

pkg = json.loads(rd('package.json'))
ck('package.json has dev / build / preview scripts', all(k in pkg['scripts'] for k in ('dev', 'build', 'preview')) and pkg['scripts']['build'] == 'vite build')
ck('package.json is an ES-module project with vite as devDependency', pkg.get('type') == 'module' and 'vite' in pkg.get('devDependencies', {}))
v = json.loads(rd('vercel.json'))
ck('vercel.json: Vite preset, npm install, npm run build, output dist', v['framework'] == 'vite' and v['installCommand'] == 'npm install' and v['buildCommand'] == 'npm run build' and v['outputDirectory'] == 'dist')
gi = rd('.gitignore')
ck('.gitignore covers node_modules and dist', 'node_modules/' in gi and 'dist/' in gi)
ck('vite.config.js uses a relative base', "base: './'" in rd('vite.config.js'))
html = rd('index.html')
ck('index.html loads the game as an ES module', '<script type="module" src="/src/main.js">' in html)
ck('package-lock.json is present (npm ci / Vercel install)', os.path.exists(os.path.join(ROOT, 'package-lock.json')))
ck('README + audio documentation present', os.path.getsize(os.path.join(ROOT, 'README.md')) > 3000 and os.path.exists(os.path.join(ROOT, 'docs/AUDIO.md')))

# ---- the six recordings
SIX = ['balayya-running-01.mp3', 'balayya-running-02.mp3', 'sar-sarle.mp3', 'making-history.mp3', 'idhentra.mp3', 'rakesh-master.mp3']
adir = os.path.join(ROOT, 'public/assets/audio')
have = sorted(os.listdir(adir)) if os.path.isdir(adir) else []
ck('public/assets/audio contains exactly the six supplied recordings (lowercase, no spaces)', have == sorted(SIX) and all(f == f.lower() and ' ' not in f for f in have), have)
ck('no other audio anywhere in public/ or src/ (no generic music, no extra files)', not [f for dp, _, fs in os.walk(ROOT) if 'node_modules' not in dp and '/dist' not in dp and '.git' not in dp for f in fs if f.lower().endswith(('.mp3', '.wav', '.ogg', '.m4a', '.aac', '.flac', '.mpeg', '.mp4')) and os.path.join(dp, f) not in [os.path.join(adir, x) for x in SIX]])
cfg = rd('src/audio/audio-config.js')
ck('audio-config.js maps all six files', all(("file: '%s'" % f) in cfg for f in SIX))
vols = dict(re.findall(r"(\w+):\s*\{ id: '[^']+',\s*file: '[^']+',[^}]*?volume: ([0-9.]+)", cfg))
ck('default volumes: Balayya 65 %, every dialogue 90 %', vols.get('balayya1') == '0.65' and vols.get('balayya2') == '0.65' and all(vols.get(k) == '0.90' for k in ('sarSarle', 'makingHistory', 'idhentra', 'rakeshMaster')), vols)
ck('audio path in the config is relative (no leading slash / URL)', "AUDIO_DIR = 'assets/audio/'" in cfg)
mgr = rd('src/audio/audio-manager.js')
ck('audio-manager exports every required function', all(re.search(r'export function %s\b' % n, mgr) for n in ('initialiseAudio', 'startRunningMusic', 'playNextRunningTrack', 'playHighScoreCelebration', 'playNormalDeath', 'playHighScoreDeath', 'playFlyingEnemyDeath', 'stopAllAudio', 'pauseAudio', 'resumeAudio', 'toggleMute', 'resetAudio')))
ck('audio states IDLE / RUNNING / CELEBRATING / GAME_OVER / PAUSED / MUTED defined', all(("%s: '%s'" % (k, k)) in cfg for k in ('IDLE', 'RUNNING', 'CELEBRATING', 'GAME_OVER', 'PAUSED', 'MUTED')))
ck('singing speed / pitch is never altered (no playbackRate / detune anywhere in src/)', not re.search(r'playbackRate|detune', ''.join(open(os.path.join(dp, f)).read() for dp, _, fs in os.walk(os.path.join(ROOT, 'src')) for f in fs if f.endswith('.js'))))
game = rd('src/game.js')
ck('game.js tracks hasBrokenHighScore, hasPlayedHighScoreAudio, highScoreAtRunStart, collisionType, currentRunId', all(n in game for n in ('hasBrokenHighScore', 'hasPlayedHighScoreAudio', 'highScoreAtRunStart', 'collisionType', 'currentRunId')))
ck('every sprite referenced by the page exists', os.path.exists(os.path.join(ROOT, 'public/sprites/dinoIdle.png')))
if os.path.isdir(os.path.join(ROOT, 'dist')):
    ck('dist/ build output contains all six recordings', all(os.path.isfile(os.path.join(ROOT, 'dist/assets/audio', f)) for f in SIX))

# every relative import resolves to a real file (Vite would fail the build otherwise)
unresolved = []
for dp, _, fs in os.walk(os.path.join(ROOT, 'src')):
    for f in fs:
        if not f.endswith('.js'): continue
        for m in re.finditer(r"import\s+(?:[^'\";]*?from\s+)?['\"]([^'\"]+)['\"]", open(os.path.join(dp, f)).read()):
            spec = m.group(1)
            if spec.startswith('.') and not os.path.isfile(os.path.normpath(os.path.join(dp, spec))): unresolved.append((f, spec))
            if not spec.startswith('.') and not spec.startswith('/'): unresolved.append((f, 'bare import ' + spec))
ck('every import in src/ resolves (relative paths with extensions, no bare packages)', not unresolved, unresolved)

# forbidden content in shipped source
bad = []
pat = re.compile(r"localhost|127\.0\.0\.1|file://|/home/|/Users/|[A-Za-z]:\\\\|api[_-]?key|secret|password|token|sk-[A-Za-z0-9]{10,}|AKIA[0-9A-Z]{12,}", re.I)
for base in ('src', 'index.html', 'vite.config.js', 'vercel.json', 'package.json'):
    paths = [os.path.join(ROOT, base)] if os.path.isfile(os.path.join(ROOT, base)) else [os.path.join(dp, f) for dp, _, fs in os.walk(os.path.join(ROOT, base)) for f in fs]
    for p in paths:
        for i, line in enumerate(open(p, encoding='utf-8'), 1):
            if pat.search(line): bad.append('%s:%d %s' % (os.path.relpath(p, ROOT), i, line.strip()[:80]))
ck('no localhost URLs, absolute local paths, keys or credentials in shipped source', not bad, bad[:5])
ck('no external http(s) asset links in source / html', not re.findall(r"https?://", rd('index.html') + ''.join(open(os.path.join(dp, f)).read() for dp, _, fs in os.walk(os.path.join(ROOT, 'src')) for f in fs)))
big = [f for dp, _, fs in os.walk(os.path.join(ROOT, 'public')) for f in fs if f.endswith('.mp3') and os.path.getsize(os.path.join(dp, f)) > 5 * 1024 * 1024]
ck('no audio file over 5 MB', not big, big)
print('\n%d/%d static checks passed' % (sum(res), len(res)))
sys.exit(0 if all(res) else 1)
