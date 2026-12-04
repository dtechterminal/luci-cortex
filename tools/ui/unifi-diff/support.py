"""Read-only browser/session support. No vendor assets or credentials are stored here."""
import contextlib
import json
import os
from pathlib import Path
import secrets
import shlex
import subprocess
import http.client
import http.server
import ssl
import threading
import urllib.parse
import fcntl
import time

ROOT = Path(__file__).resolve().parents[3]
SCRATCH = Path(os.environ.get('SCRATCH', '/tmp/unifi-diff-scratch'))
ROUTER = 'http://192.168.1.254'
UNIFI = os.environ.get('UNIFI_URL', 'https://localhost:8443')

READ_METHODS = {'get', 'getSessionID', 'access', 'changes', 'configs', 'state', 'board', 'info', 'dump',
                'status', 'list', 'read', 'stat', 'getFeatures', 'getHostHints', 'getDHCPLeases',
                'getNetworkDevices', 'getWirelessDevices', 'getBuiltinEthernetPorts', 'getTimezones',
                'getLEDs', 'freqlist', 'txpowerlist', 'assoclist', 'gpon', 'fxs', 'offload',
                'history', 'icons', 'get_schedule', 'logo', 'getProtoHandlers', 'devices', 'getSwconfigFeatures',
                'get_settings'}

def readonly_rpc(call):
    p = call.get('params', [])
    # LuCI probes optional object availability with the read-only JSON-RPC "list" method.
    # Returning HTTP 403 for this would incorrectly trigger its global session-expired UI.
    if call.get('method')=='list':
        # rpc.list(...objects) has no session argument; list() omits params entirely.
        return p is None or isinstance(p,list) and all(isinstance(name,str) for name in p)
    if call.get('method') != 'call' or len(p) != 4:
        return False
    obj, method, args = p[1:]
    if method == 'exec':
        cmd, argv = args.get('command', ''), args.get('params', [])
        return (cmd.endswith('/logread') and not argv or
                cmd.endswith('/rrdtool') and argv and argv[0] == 'fetch' or
                cmd.endswith('/nlbw') and argv and argv[0] == '-c' or
                cmd.endswith('/nlbwmon-action') and argv and argv[0] in ('download', 'periods') or
                cmd.endswith('/df') and argv in ([], ['-k']))
    if obj == 'iwinfo' and method == 'countrylist':
        return True
    if obj == 'uci':
        return method in {'get', 'changes', 'configs', 'state'}
    if obj == 'file' and method == 'read':
        return not any(x in args.get('path', '') for x in ('shadow', 'passwd', 'dropbear', '.ssh'))
    if obj == 'cortex.clientid' and method in {'get_override', 'search_devices'}:
        return True
    return method in READ_METHODS

@contextlib.contextmanager
def readonly_proxy(side, sid=None):
    """Loopback bridge lets Orca use a short-lived session without persisting its cookie.

    Router JSON-RPC is allowlisted. Vendor reference is GET-only. No log contains cookies/bodies.
    """
    target = urllib.parse.urlsplit(ROUTER if side == 'cortex' else UNIFI)
    cookies = []
    if side == 'cortex' and sid:
        cookies = [('sysauth_http', sid)]
    elif side == 'unifi':
        state = json.loads((SCRATCH / 'uiscripts/state.json').read_text())
        cookies = [(c['name'], c['value']) for c in state.get('cookies', [])]
        cookies.append(('DEMO_PASSTHROUGH_SECRET', 'true'))
    audit = {'blocked': [], 'requests': 0}
    class Handler(http.server.BaseHTTPRequestHandler):
        def log_message(self, *args): pass
        def do_HEAD(self): self.handle_request()
        def do_GET(self): self.handle_request()
        def do_POST(self): self.handle_request()
        def do_PUT(self): self.handle_request()
        def do_DELETE(self): self.handle_request()
        def handle_request(self):
            body = self.rfile.read(int(self.headers.get('Content-Length', 0)))
            allowed = self.command in ('GET', 'HEAD')
            if side == 'cortex' and self.command == 'POST':
                try:
                    if urllib.parse.urlsplit(self.path).path.endswith('/cgi-exec'):
                        form=urllib.parse.parse_qs(body.decode())
                        argv=shlex.split(form.get('command',[''])[0])
                        allowed=bool(argv) and readonly_rpc({'method':'call','params':['','file','exec',{'command':argv[0],'params':argv[1:]}]})
                        if not allowed:audit['blocked'].append({'path':'cgi-exec','command':argv[0] if argv else ''})
                    else:
                        calls = json.loads(body)
                        calls = calls if isinstance(calls, list) else [calls]
                        allowed = all(readonly_rpc(c) for c in calls)
                        if not allowed:
                            audit['blocked'].append([str(c.get('params', [None, '', ''])[1:3]) for c in calls])
                except (ValueError, TypeError):
                    audit['blocked'].append({'path': 'request', 'reason': 'malformed RPC or CGI form'})
            if not allowed:
                self.send_response(403); self.end_headers(); self.wfile.write(b'{"error":"read-only capture"}'); return
            audit['requests'] += 1
            headers = {k:v for k,v in self.headers.items() if k.lower() not in ('host','cookie','connection','accept-encoding')}
            headers['Cookie'] = '; '.join(k+'='+v for k,v in cookies)
            headers['Host'] = target.netloc
            if side == 'unifi': headers['DEMO_PASSTHROUGH_SECRET'] = 'true'
            if 'Origin' in headers: headers['Origin'] = target.scheme+'://'+target.netloc
            headers['Accept-Encoding'] = 'identity'
            try:
                conn = (http.client.HTTPSConnection(target.hostname, target.port, context=ssl._create_unverified_context(), timeout=25)
                        if target.scheme == 'https' else http.client.HTTPConnection(target.hostname, target.port, timeout=25))
                conn.request(self.command, self.path, body or None, headers)
                response = conn.getresponse(); data = response.read()
                self.send_response(response.status)
                for k,v in response.getheaders():
                    if k.lower() in ('content-length','transfer-encoding','connection','set-cookie'): continue
                    if k.lower() == 'location': v = v.replace(target.scheme+'://'+target.netloc, '')
                    self.send_header(k,v)
                self.send_header('Content-Length',str(len(data))); self.end_headers()
                if self.command != 'HEAD': self.wfile.write(data)
                conn.close()
            except (OSError, http.client.HTTPException):
                self.send_response(502); self.end_headers()
    server = http.server.ThreadingHTTPServer(('localhost', 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True); thread.start()
    try:
        yield f'http://localhost:{server.server_port}', audit
    finally:
        server.shutdown(); server.server_close(); thread.join(timeout=3)

def router_command(command):
    # Every SSH session holds the shared hardware lock, for at most 25 seconds.
    prefix=[] if os.environ.get('UI_DIFF_LOCK_HELD')=='1' else ['flock','-w','30',str(ROOT/'.box.lock')]
    r = subprocess.run(prefix+['timeout', '25', str(SCRATCH / 'ow'), command],
                          text=True, capture_output=True)
    if r.returncode:
        raise RuntimeError('Router lock or SSH command failed (exit '+str(r.returncode)+')')
    return r.stdout

@contextlib.contextmanager
def router_batch():
    """Coordinator requires the entire HTTP crawl to hold the hardware/benchmark lock."""
    if os.environ.get('UI_DIFF_LOCK_HELD')=='1':
        yield
        return
    with (ROOT/'.box.lock').open('a') as lock:
        deadline=time.monotonic()+5400
        print('Waiting for exclusive router crawl window',flush=True)
        while True:
            try:fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB);break
            except BlockingIOError:
                if time.monotonic()>deadline:raise RuntimeError('Router batch lock timed out')
                time.sleep(1)
        os.environ['UI_DIFF_LOCK_HELD']='1'
        try:
            print('Exclusive router crawl window acquired',flush=True)
            # A just-completed driver test may leave the interface briefly unavailable.
            try:router_command('true')
            except RuntimeError:
                time.sleep(120)
                router_command('true')
            yield
        finally:
            os.environ.pop('UI_DIFF_LOCK_HELD',None)
            fcntl.flock(lock,fcntl.LOCK_UN)

def session_call(method, args):
    return json.loads(router_command('ubus call session ' + method + ' ' + shlex.quote(json.dumps(args))) or '{}')

@contextlib.contextmanager
def router_session():
    sid = session_call('create', {'timeout': 600})['ubus_rpc_session']
    try:
        # LuCI tests the literal access-group map; '*' alone does not enumerate menus.
        groups = json.loads(router_command('ucode -e ' + shlex.quote(
            "import * as fs from 'fs'; let a=[]; for(let f in fs.glob('/usr/share/rpcd/acl.d/*.json')) "
            "for(let g in json(fs.readfile(f))) push(a,g); print(sprintf('%J',a));")))
        for scope, objects in [('access-group', [[g, p] for g in groups for p in ('read', 'write')]),
                               ('ubus', [['*', '*']]), ('uci', [['*', 'read']]),
                               ('file', [['*', 'read'], ['*', 'exec']]), ('cgi-io', [['*','*']])]:
            session_call('grant', {'ubus_rpc_session': sid, 'scope': scope, 'objects': objects})
        session_call('set', {'ubus_rpc_session': sid, 'values': {'username': 'root', 'token': secrets.token_hex(16)}})
        yield sid
    finally:
        session_call('destroy', {'ubus_rpc_session': sid})
