#!/usr/bin/env python3
"""Fake GitHub API and asset server for the cortex-update host tests.

argv[1] is a directory with the assets (firmware.bin, SHA256SUMS). Prints
the port, then serves until killed:

  /repos/o/r/releases/latest   the release JSON (asset URLs point back
                               here); 304 when If-None-Match matches the
                               ETag; counts requests in /stats
  /mode/<name>                 switch the API's answer: ok, ratelimit,
                               notfound, prerelease, badsums (SHA256SUMS
                               with a wrong hash), newtag (tag v2026.12.9),
                               replay (tag v2026.12.9, but the signed files
                               are v2026.12.2's: an older release published
                               again), noinstaller (SHA256SUMS without
                               install.sh)
  /sig/<name>                  the release signature (SHA256SUMS.sig):
                               good (the default), bad (a signature over
                               other bytes), none (no such asset)
  /assets/<file>               the files from argv[1]; install.sh is a
                               stamped installer (RELEASE='<tag>')
  /stats                       {"api": n, "assets": n, "files": {name: n}}

The signature: with SIGN_KEYS="ALG:KEYFILE:KEYID ..." in the environment
it is made with openssl pkeyutl -sign -rawin (release signature format
v1); without, it is the stand-in "stub-good"/"stub-bad" line that the
tests' stand-in checker accepts or refuses.
"""
import base64, hashlib, http.server, json, os, socketserver, subprocess, sys, tempfile, threading

ASSET = 'openwrt-econet-en7528-nokia_g-2425g-squashfs-sysupgrade.bin'
root = sys.argv[1]
state = {'mode': 'ok', 'sig': 'good', 'api': 0, 'assets': 0, 'files': {}}
lock = threading.Lock()
SIGN_KEYS = [k.split(':') for k in os.environ.get('SIGN_KEYS', '').split()]


def tag():
    return 'v2026.12.9' if state['mode'] in ('newtag', 'replay') else 'v2026.12.2'


def installer():
    # what ci/stamp.py writes into install.sh (RELEASE='@RELEASE@')
    t = 'v2026.12.2' if state['mode'] == 'replay' else tag()
    return ("#!/bin/sh\nset -u\nRELEASE='%s'\nBASE_URL='https://example.net/%s'\n" % (t, t)).encode()


def sums():
    img = open(os.path.join(root, 'firmware.bin'), 'rb').read()
    h = hashlib.sha256(img).hexdigest()
    if state['mode'] == 'badsums':
        h = '0' * 64
    lines = '' if state['mode'] == 'noinstaller' else '%s  install.sh\n' % hashlib.sha256(installer()).hexdigest()
    return (lines + '%s  %s\n' % (h, ASSET)).encode()


def signature(data):
    if state['sig'] == 'bad':
        data = data + b'x'
    if not SIGN_KEYS:
        return ('g2425g-signature v1\nstub-%s\n' % state['sig']).encode()
    lines = ['g2425g-signature v1']
    with tempfile.NamedTemporaryFile(dir=os.environ.get('TMPDIR')) as f:
        f.write(data)
        f.flush()
        for alg, key, kid in SIGN_KEYS:
            sig = subprocess.run(['openssl', 'pkeyutl', '-sign', '-rawin', '-inkey', key, '-in', f.name],
                                 check=True, capture_output=True).stdout
            lines.append('%s %s %s' % (alg, kid, base64.b64encode(sig).decode()))
    return ('\n'.join(lines) + '\n').encode()


def release(port):
    img = open(os.path.join(root, 'firmware.bin'), 'rb').read()
    tag_ = tag()
    base = 'http://127.0.0.1:%d/assets/' % port
    return {
        'tag_name': tag_,
        'name': 'OpenWrt for the Nokia G-2425G ' + tag_,
        'draft': False,
        'prerelease': state['mode'] == 'prerelease',
        'published_at': '2026-12-01T20:33:13Z',
        'html_url': 'https://github.com/o/r/releases/tag/' + tag_,
        'body': "## What's new in %s\n\n- cortex: a <script>alert(1)</script> fix\n- [link](javascript:alert(1))\n\n## Install\n" % tag_,
        'assets': [
            {'name': 'install.sh', 'size': 10, 'browser_download_url': base + 'install.sh'},
            {'name': ASSET, 'size': len(img), 'browser_download_url': base + 'firmware.bin'},
            {'name': 'SHA256SUMS', 'size': 100, 'browser_download_url': base + 'SHA256SUMS'},
        ] + ([] if state['sig'] == 'none' else
             [{'name': 'SHA256SUMS.sig', 'size': 6000, 'browser_download_url': base + 'SHA256SUMS.sig'}]),
    }


class H(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def send(self, code, body=b'', headers=()):
        self.send_response(code)
        for k, v in headers:
            self.send_header(k, v)
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        p = self.path
        port = self.server.server_address[1]
        if p.startswith('/mode/'):
            state['mode'] = p[6:]
            return self.send(200, b'ok')
        if p.startswith('/sig/'):
            state['sig'] = p[5:]
            return self.send(200, b'ok')
        if p == '/stats':
            return self.send(200, json.dumps({'api': state['api'], 'assets': state['assets'], 'files': state['files']}).encode())
        if p == '/repos/o/r/releases/latest':
            with lock:
                state['api'] += 1
            if state['mode'] == 'ratelimit':
                return self.send(403, b'{"message":"API rate limit exceeded"}',
                                 [('X-RateLimit-Remaining', '0'), ('X-RateLimit-Reset', '4102444800')])
            if state['mode'] == 'notfound':
                return self.send(404, b'{"message":"Not Found"}')
            body = json.dumps(release(port)).encode()
            etag = '"%s"' % hashlib.sha1(body).hexdigest()
            if self.headers.get('If-None-Match') == etag:
                return self.send(304, b'', [('ETag', etag)])
            return self.send(200, body, [('ETag', etag), ('Content-Type', 'application/json'),
                                         ('X-RateLimit-Remaining', '59')])
        if p.startswith('/assets/'):
            name = p[8:]
            with lock:
                state['assets'] += 1
                state['files'][name] = state['files'].get(name, 0) + 1
            if name == 'install.sh':
                return self.send(200, installer())
            if name == 'SHA256SUMS':
                return self.send(200, sums())
            if name == 'SHA256SUMS.sig':
                if state['sig'] == 'none':
                    return self.send(404, b'')
                return self.send(200, signature(sums()))
            f = os.path.join(root, os.path.basename(name))
            if os.path.isfile(f):
                return self.send(200, open(f, 'rb').read())
            return self.send(404, b'')
        self.send(404, b'')


class S(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True


srv = S(('127.0.0.1', int(os.environ.get('PORT', '0'))), H)
print(srv.server_address[1], flush=True)
srv.serve_forever()
