#!/usr/bin/env python3
"""The Flows page on this computer: the packages' own files, LuCI, the real
rpcd plugin and the real recorder (recorder.c) on made-up connections.

    serve.py <work dir> [port]

prepare.sh fills the work dir, browser.mjs starts this. 127.0.0.1 only. POST /bench
changes the bench: {"mode": "off"}, {"hide": "40001,40002"}, {"reverse": true},
{"down": true}, {"extra": 600}, {"nostart": true}, {"slow": {"query": 800}}, {"fail": ["status"]}.
"""
import http.server, json, os, subprocess, sys, threading, time
from pathlib import Path
from urllib.parse import urlparse

WORK = Path(sys.argv[1]).resolve()
PORT = int(sys.argv[2]) if len(sys.argv) > 2 else 0
BENCH = Path(__file__).resolve().parent
WWW, ROOT = WORK / 'www', WORK / 'root'
UCODE, SO = os.environ['UCODE'], os.environ['UCODE_SO']
ANSWERS = json.loads((BENCH / 'router.json').read_text())
TYPES = {'.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
         '.woff2': 'font/woff2', '.ico': 'image/x-icon', '.txt': 'text/plain'}
EPOCH = str(int(time.time()))
state, pages, lock = {}, {}, threading.Lock()


def ucode(*args, mods=()):
    env = dict(os.environ, BENCH=str(BENCH), BENCH_STATE=str(WORK), RECORDER=str(WORK / 'recorder'), FLOWS_EPOCH=EPOCH,
               DOCUMENT_ROOT=str(WWW), THEME_TEMPLATES=str(ROOT / 'usr/share/ucode/luci/template/themes/cortex'),
               FLOWS_MODE=(WORK / 'mode').read_text().strip(), FLOWS_HIDE=state.get('hide', ''), ASAN_OPTIONS='detect_leaks=0')
    for k in ('reverse', 'down', 'nostart', 'extra'):
        if state.get(k):
            env['FLOWS_' + k.upper()] = str(int(state[k]))
    r = subprocess.run([UCODE, *mods, '-L', str(BENCH / 'mods/*.uc'), '-L', str(SO) + '/*.so', *args], capture_output=True, text=True, env=env, timeout=10)
    if r.returncode or r.stderr:
        print(r.stderr, file=sys.stderr, flush=True)
    return r.stdout if r.returncode == 0 else None


def menu():
    tree = {'children': {}, 'satisfied': True}
    for f in sorted((ROOT / 'usr/share/luci/menu.d').glob('*.json')):
        for path, spec in json.loads(f.read_text()).items():
            node = tree
            for p in path.split('/'):
                node = node.setdefault('children', {}).setdefault(p, {'satisfied': True})
            node.update({k: v for k, v in spec.items() if k != 'depends'})
    tree['children']['admin']['title'] = 'Administration'
    return tree


def call(obj, method, args):
    if obj == 'cortex.flows':
        time.sleep(state.get('slow', {}).get(method, 0) / 1000)
        if method in state.get('fail', []):
            return [4]
        with lock:
            out = ucode(str(BENCH / 'call.uc'), str(ROOT / 'usr/share/rpcd/ucode/cortex-flows.uc'), method, json.dumps(args),
                        mods=('-L', str(BENCH / 'rpcd/*.uc'), '-L', str(WORK / 'real/*.so')))
        return [0, json.loads(out)] if out else [2]
    a = ANSWERS.get(f'{obj}.{method}')
    if obj == 'uci' and method == 'get':
        a = a.get(args.get('config'))
    return [0, a] if a is not None else [4]


class Handler(http.server.BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'

    def log_message(self, *a): pass

    def send(self, body, ctype='application/json', code=200):
        body = body if isinstance(body, bytes) else body.encode()
        self.send_response(code)
        self.send_header('Content-Type', ctype)
        self.send_header('Content-Length', str(len(body)))
        self.send_header('Cache-Control', 'no-store')
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        path = urlparse(self.path).path
        if path.startswith('/luci-static/'):
            f = (WWW / path.lstrip('/')).resolve()
            lexical = WWW / path.lstrip('/')
            if '..' in path or not lexical.is_file():
                print(f'bench: 404 {path}', file=sys.stderr, flush=True)
                return self.send('not found', 'text/plain', 404)
            return self.send(f.read_bytes(), TYPES.get(f.suffix, 'application/octet-stream'))
        if path == '/cgi-bin/luci/admin/menu':
            return self.send(json.dumps(menu()))
        if path.startswith('/cgi-bin/luci/'):
            p = path[len('/cgi-bin/luci/'):].strip('/')
            if p not in pages:
                with lock:
                    pages[p] = ucode(str(BENCH / 'page.uc'), 'cortex/' + p.split('/')[1], p) or ''
            return self.send(pages[p], 'text/html; charset=UTF-8')
        self.send('not found', 'text/plain', 404)

    def do_POST(self):
        text = self.rfile.read(int(self.headers.get('Content-Length', 0)))
        if not text.startswith((b'{', b'[')):
            return self.send('{}')      # LuCI's forms
        body = json.loads(text)
        if self.path == '/bench':
            if 'mode' in body:
                (WORK / 'mode').write_text(body['mode'])
            state.clear() if body == {} else state.update(body)
            return self.send('{}')
        if '/ubus' not in self.path:
            return self.send('{}', code=404)
        many = body if isinstance(body, list) else [body]
        out = [{'jsonrpc': '2.0', 'id': m.get('id'), 'result': call(*m['params'][1:4])} if m.get('method') == 'call'
               else {'jsonrpc': '2.0', 'id': m.get('id'), 'result': {}} for m in many]
        self.send(json.dumps(out if isinstance(body, list) else out[0]))


(WORK / 'mode').write_text('all')
srv = http.server.ThreadingHTTPServer(('127.0.0.1', PORT), Handler)
srv.daemon_threads = True
print(srv.server_address[1], flush=True)
srv.serve_forever()
