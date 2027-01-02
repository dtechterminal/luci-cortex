#!/usr/bin/env python3
"""The Flows page on this computer: the packages' own files, LuCI, the real
rpcd plugin and the real recorder (recorder.c) on made-up connections.

    serve.py <work dir> [port]

prepare.sh fills the work dir, browser.mjs starts this. 127.0.0.1 only. POST /bench
changes the bench: {"mode": "off"}, {"hide": "40001,40002"}, {"reverse": true},
{"down": true}, {"extra": 600}, {"nostart": true}, {"found": true}, {"slow": {"query": 800}}, {"fail": ["live"]},
{"names": {"Printer": "<b>"}}: what the router's answers say instead of a word. {"drive": true}:
a USB port with a drive, {"trouble": "gone"}: what is wrong with it.

{"stream": true}: one recorder goes on, and the page gets a stream of its own, as
from cortex-live. Then {"do": [commands of recorder.c serve()]}, {"cut": true} ends
the streams, {"swallow": 1} loses a message, {"stream": false} takes them away.
GET /bench tells how many there are and were.
"""
import http.server, json, os, queue, secrets, select, socket, subprocess, sys, threading, time
from pathlib import Path
from urllib.parse import urlparse

WORK = Path(sys.argv[1]).resolve()
PORT = int(sys.argv[2]) if len(sys.argv) > 2 else 0
BENCH = Path(__file__).resolve().parent
PACKAGES = BENCH.parents[3]
WWW, ROOT = WORK / 'www', WORK / 'root'
UCODE, SO = os.environ['UCODE'], os.environ['UCODE_SO']
ANSWERS = json.loads((BENCH / 'router.json').read_text())
TYPES = {'.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png',
         '.woff2': 'font/woff2', '.ico': 'image/x-icon', '.txt': 'text/plain'}
EPOCH = str(int(time.time()))
state, pages, lock = {}, {}, threading.Lock()


def environment():
    env = dict(os.environ, BENCH=str(BENCH), BENCH_STATE=str(WORK), RECORDER=str(WORK / 'recorder'), FLOWS_EPOCH=EPOCH,
               DOCUMENT_ROOT=str(WWW), THEME_TEMPLATES=str(ROOT / 'usr/share/ucode/luci/template/themes/cortex'),
               FLOWS_MODE=(WORK / 'mode').read_text().strip(), FLOWS_HIDE=state.get('hide', ''), ASAN_OPTIONS='detect_leaks=0')
    for k in ('reverse', 'down', 'nostart', 'found', 'extra'):
        if state.get(k):
            env['FLOWS_' + k.upper()] = str(int(state[k]))
    if state.get('drive'):
        env.update(BENCH_DRIVE=str(WORK / 'drive'), DRIVE_STATE=state.get('trouble', ''))
        (WORK / 'drive').mkdir(exist_ok=True)
    if live:
        env.update(RECORDER=str(BENCH / 'ask.py'), FLOWS_SOCK=live.path)
    return env


class Live:
    """The recorder that goes on, the time that goes by, and the pages' streams"""
    def __init__(self):
        self.lock, self.tabs, self.opened, self.now, self.sent = threading.Lock(), {}, 0, 0, 0
        pipe = dict(stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, env=environment())
        self.names = subprocess.Popen([UCODE, '-L', str(BENCH / 'rpcd/*.uc'), '-L', str(ROOT / 'usr/share/ucode/*.uc'), '-L', str(PACKAGES / 'cortex-common/files/lib/*.uc'), '-L', str(WORK / 'real/*.so'),
                                       '-L', str(BENCH / 'mods/*.uc'), '-L', str(SO) + '/*.so', str(BENCH / 'names.uc')], **pipe)
        self.recorder = subprocess.Popen([WORK / 'recorder', BENCH / 'connections.tsv', 'serve'], **pipe)
        self.path = str(WORK / 'recorder.sock')
        Path(self.path).unlink(missing_ok=True)
        self.sock = socket.socket(socket.AF_UNIX)
        self.sock.bind(self.path)
        self.sock.listen(16)
        self.on = True
        threading.Thread(target=self.answer, daemon=True).start()
        threading.Thread(target=self.clock, daemon=True).start()

    def put(self, o):
        self.recorder.stdin.write(json.dumps(o) + '\n')
        self.recorder.stdin.flush()

    def call(self, method, args):
        with self.lock:
            if not self.on:
                return None
            self.put({'call': [method, args]})
            return json.loads(self.recorder.stdout.readline())['reply']

    def answer(self):
        while self.on:
            c = self.sock.accept()[0]
            with c:
                c.sendall((json.dumps(self.call(*json.loads(c.makefile().readline()))) + '\n').encode())

    def clock(self):
        last = time.monotonic()
        while self.on:
            time.sleep(.05)
            ms = int((time.monotonic() - last) * 1000)
            last += ms / 1000
            with self.lock:
                if not self.on:
                    return
                self.put({'ms': ms})
                while 'now' not in (o := json.loads(self.recorder.stdout.readline())):
                    self.names.stdin.write(json.dumps(o['flows']) + '\n')
                    self.names.stdin.flush()
                    m = json.loads(self.names.stdout.readline())
                    if state.get('swallow'):
                        state['swallow'] -= 1
                    elif m['watch'] in self.tabs:
                        self.tabs[m.pop('watch')].put(m)

    def open(self):
        tab = secrets.token_hex(8)
        self.tabs[tab] = queue.Queue()
        return {'id': tab, 'stream': f'cortex.live.page.{tab}'}

    def feeds(self, tab, want):
        on = tab in self.tabs and 'flows' in want and (WORK / 'mode').read_text() != 'off'
        self.call('watch', {'id': tab, 'on': on})
        return ['flows'] if on else []

    def stream(self, name, sock, out):
        """until the browser goes, or {"cut": true}"""
        tab = name.rpartition('.')[2]
        q = self.tabs.get(tab) if name.startswith('cortex.live.page.') else queue.Queue()
        self.opened += 1
        self.now += 1
        end, beat = state.get('ends', 0), 0
        try:
            while q is not None and end == state.get('ends', 0):
                if select.select([sock], [], [], .05)[0]:
                    break
                while not q.empty():
                    out.write(f'event: flows\ndata: {json.dumps(q.get())}\n\n'.encode())
                    self.sent += 1
                if time.monotonic() > beat:
                    out.write(b'event: beat\ndata: {}\n\n')
                    beat = time.monotonic() + 5
                out.flush()
        except OSError:
            pass
        self.now -= 1
        if self.tabs.pop(tab, None):
            self.call('watch', {'id': tab, 'on': False})

    def stop(self):
        with self.lock:
            self.on = False
            self.recorder.kill()
            self.names.kill()


live = None


def ucode(*args, mods=()):
    env = environment()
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


def renamed(x):
    names = state.get('names', {})
    if isinstance(x, dict):
        return {names.get(k, k): renamed(v) for k, v in x.items()}
    if isinstance(x, list):
        return [renamed(v) for v in x]
    return names.get(x, x) if isinstance(x, str) else x


def call(obj, method, args):
    if live and obj == 'cortex.live':
        if method == 'watch':
            news = {'epoch': EPOCH, 'ver': {'net': 1, 'clients': 1}, 'lease': 30, 'rates': []}
            if args.get('page'):
                news['feeds'] = live.feeds(args['page'], args.get('feeds', []))
            return [0, news]
        return [0, live.open() if method == 'page' else {}]
    if obj == 'cortex.flows':
        time.sleep(state.get('slow', {}).get(method, 0) / 1000)
        if method in state.get('fail', []):
            return [4]
        with lock:
            out = ucode(str(BENCH / 'call.uc'), str(ROOT / 'usr/share/rpcd/ucode/cortex-flows.uc'), method, json.dumps(args),
                        mods=('-L', str(BENCH / 'rpcd/*.uc'), *(('-L', str(BENCH / 'drive/*.uc'), '-L', str(PACKAGES / 'cortex-nas/files/lib/*.uc')) if state.get('drive') else ()), '-L', str(ROOT / 'usr/share/ucode/*.uc'), '-L', str(PACKAGES / 'cortex-common/files/lib/*.uc'), '-L', str(WORK / 'real/*.so')))
        return [0, renamed(json.loads(out))] if out else [2]
    if obj == 'cortex.nas' and method == 'status':
        disk = {'device': '/dev/sda1', 'label': 'Stick', 'uuid': '1234-ABCD', 'type': 'exfat', 'mount': '/mnt/sda1', 'ro': False, 'size': 31e9, 'used': 2e9, 'avail': 29e9, 'share': 'Stick'}
        return [0, renamed({'enabled': True, 'access': 'guest', 'username': 'nas', 'password': '', 'readonly': False, 'running': True,
                            'hostname': 'router', 'address': '192.0.2.1', 'disks': [disk] if state.get('drive') and state.get('trouble') != 'gone' else []})]
    a = ANSWERS.get(f'{obj}.{method}')
    if obj == 'uci' and method == 'get':
        a = a.get(args.get('config'))
    return [0, renamed(a)] if a is not None else [4]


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
        if path == '/bench':
            return self.send(json.dumps({'tabs': len(live.tabs), 'opened': live.opened, 'now': live.now, 'sent': live.sent, 'watches': (live.call('status', {}) or {}).get('watches')}))
        if live and path.startswith('/ubus/subscribe/'):
            self.send_response(200)
            self.send_header('Content-Type', 'text/event-stream')
            self.send_header('Connection', 'close')
            self.end_headers()
            self.close_connection = True
            return live.stream(path.rpartition('/')[2], self.connection, self.wfile)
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
                    pages[p] = ucode(str(BENCH / 'page.uc'), 'cortex/' + (p.split('/')[1] if p.count('/') == 1 else 'set/' + p.split('/')[2]), p) or ''
            return self.send(pages[p], 'text/html; charset=UTF-8')
        self.send('not found', 'text/plain', 404)

    def do_POST(self):
        global live
        text = self.rfile.read(int(self.headers.get('Content-Length', 0)))
        if not text.startswith((b'{', b'[')):
            return self.send('{}')      # LuCI's forms
        body = json.loads(text)
        if self.path == '/bench':
            if 'mode' in body:
                (WORK / 'mode').write_text(body['mode'])
            state.clear() if body == {} else state.update(body)
            if 'cut' in body or body.get('stream') is False or live and 'mode' in body:
                state['ends'] = state.get('ends', 0) + 1
            if 'stream' in body or live and 'mode' in body:
                if live:
                    live.stop()
                live = None
                live = Live() if state.get('stream') else None
            if 'do' in body:
                with live.lock:
                    for o in body['do']:
                        live.put(o)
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
fault = srv.handle_error
# a page may go before its answer is there
srv.handle_error = lambda *a: None if isinstance(sys.exception(), ConnectionError) else fault(*a)
print(srv.server_address[1], flush=True)
srv.serve_forever()
