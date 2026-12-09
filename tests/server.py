#!/usr/bin/env python3
"""Tiny static server that behaves like `vite` for this project (no npm needed):
   / -> index.html, /src/* -> src, everything else -> public/ (Vite's publicDir), with HTTP Range support
   (browsers need it to seek inside audio files) and a CSS-as-JS-module shim for `import './style.css'`.
   Usage: python3 tests/server.py [port] [--dist]   (--dist serves ./dist like `vite preview`)"""
import http.server, json, mimetypes, os, socketserver, sys, threading, urllib.parse

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
mimetypes.add_type('text/javascript', '.js'); mimetypes.add_type('audio/mpeg', '.mp3')

class H(http.server.BaseHTTPRequestHandler):
    dist = False
    log = []
    def log_message(self, *a): pass
    def _resolve(self, path):
        path = urllib.parse.unquote(path.split('?')[0].split('#')[0])
        if path.endswith('/'): path += 'index.html'
        rel = path.lstrip('/')
        if self.dist:
            cands = [os.path.join(ROOT, 'dist', rel)]
        elif rel == 'index.html': cands = [os.path.join(ROOT, 'index.html')]
        elif rel.startswith('src/') or rel.startswith('tools/'): cands = [os.path.join(ROOT, rel)]
        else: cands = [os.path.join(ROOT, 'public', rel)]
        for c in cands:
            c = os.path.abspath(c)
            if c.startswith(ROOT) and os.path.isfile(c): return c
        return None
    def do_GET(self):
        H.log.append(self.path)
        f = self._resolve(self.path)
        if not f:
            self.send_response(404); self.send_header('Content-Length', '0'); self.end_headers(); return
        data = open(f, 'rb').read()
        ctype = mimetypes.guess_type(f)[0] or 'application/octet-stream'
        if f.endswith('.css') and self.headers.get('Sec-Fetch-Dest') == 'script':
            data = ("const s=document.createElement('style');s.textContent=%s;document.head.appendChild(s);export default '';" % json.dumps(data.decode())).encode()
            ctype = 'text/javascript'
        rng = self.headers.get('Range')
        status, start, end = 200, 0, len(data) - 1
        if rng and rng.startswith('bytes='):
            a, _, b = rng[6:].partition('-')
            start = int(a) if a else 0
            end = int(b) if b else len(data) - 1
            end = min(end, len(data) - 1); status = 206
        body = data[start:end + 1]
        self.send_response(status)
        self.send_header('Content-Type', ctype)
        self.send_header('Accept-Ranges', 'bytes')
        self.send_header('Content-Length', str(len(body)))
        if status == 206: self.send_header('Content-Range', 'bytes %d-%d/%d' % (start, end, len(data)))
        self.send_header('Cache-Control', 'no-cache')
        self.end_headers()
        try: self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError): pass
    do_HEAD = do_GET

class S(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True; allow_reuse_address = True

def start(port=0, dist=False):
    H.dist = dist
    srv = S(('127.0.0.1', port), H)
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    return srv, srv.server_address[1]

if __name__ == '__main__':
    port = int(next((a for a in sys.argv[1:] if a.isdigit()), 5173))
    srv, p = start(port, '--dist' in sys.argv)
    print('serving on http://127.0.0.1:%d' % p)
    threading.Event().wait()
