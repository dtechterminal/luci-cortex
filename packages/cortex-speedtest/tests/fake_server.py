#!/usr/bin/env python3
"""Minimal speedtest.net (Ookla) TCP protocol server for the tests:
HI, PING, DOWNLOAD n, UPLOAD n 0, QUIT, plus STATS (JSON counters, for
the tests). Prints the port, then serves until killed. Optional rate cap
(bytes/s per connection) as argv[1]; BIND and PORT from the environment.

SERVERS (JSON, environment) starts several servers instead and prints
their ports on one line. One object for each, all fields optional:
  cap    bytes/s of the whole server (a slow port or a busy server)
  lat    ms before each PONG (distance)
  die    s after its first bulk byte: closes everything and the port
  stall  s after its first bulk byte: keeps the connections, moves nothing
  conns  after this many connections the next ones are closed unanswered
LINE (bytes/s) is the line they all share.

It checks the upload framing strictly, as a real server would rely on it:
each UPLOAD body must fill the request to exactly n bytes and end in
"\\n", and the next line must again be a command. Violations are counted
in STATS.errors."""
import json, os, socket, sys, threading, time

CAP = int(sys.argv[1]) if len(sys.argv) > 1 else 0
COMMANDS = (b'HI', b'PING', b'DOWNLOAD', b'UPLOAD', b'QUIT', b'STATS')
lock = threading.Lock()


class Limit:
    """bytes/s shared by everyone who waits on it"""
    def __init__(self, rate):
        self.rate, self.t, self.lock = rate, 0.0, threading.Lock()

    def wait(self, n):
        if not self.rate:
            return
        with self.lock:
            now = time.monotonic()
            self.t = max(now - 0.02, self.t) + n / self.rate
            d = self.t - now
        if d > 0:
            time.sleep(d)


LINE = Limit(float(os.environ.get('LINE', 0)))


class Server:
    def __init__(self, o, port=0):
        self.o, self.cap, self.first, self.n, self.open = o, Limit(o.get('cap', 0)), None, 0, set()
        self.limited = bool(o) or bool(LINE.rate)
        self.s = socket.socket()
        self.s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        if self.limited:        # small buffers, so the limits are felt at once
            self.s.setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, 32768)
            self.s.setsockopt(socket.SOL_SOCKET, socket.SO_SNDBUF, 32768)
        self.s.bind((os.environ.get('BIND', '127.0.0.1'), port))
        self.s.listen(64)
        self.port = self.s.getsockname()[1]

    def run(self):
        while True:
            try:
                c, _ = self.s.accept()
            except OSError:
                return
            self.n += 1
            if self.n > self.o.get('conns', 1 << 30):
                c.close()
                continue
            self.open.add(c)
            threading.Thread(target=serve, args=(c, self), daemon=True).start()

    def die(self):
        for s in [self.s, *self.open]:
            try:
                s.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
        self.s.close()

    def move(self, n):
        """wait until n bulk bytes may pass"""
        if self.first is None:
            self.first = time.monotonic()
            if 'die' in self.o:
                threading.Timer(self.o['die'], self.die).start()
        while 'stall' in self.o and time.monotonic() - self.first > self.o['stall']:
            time.sleep(1)
        self.cap.wait(n)
        LINE.wait(n)


stats = {'conns': 0, 'downloads': 0, 'uploads': 0, 'down_bytes': 0, 'up_bytes': 0, 'errors': 0, 'last_error': None}


def count(**kw):
    with lock:
        for k, v in kw.items():
            if k == 'last_error':
                stats[k] = v
            else:
                stats[k] += v


def serve(c, srv):
    f = c.makefile('rb')
    count(conns=1)
    try:
        while True:
            line = f.readline()
            if not line:
                return
            w = line.split()
            if not w:
                continue
            if w[0] not in COMMANDS:
                count(errors=1, last_error='bad command %r' % line[:40])
                return
            if w[0] == b'HI':
                c.sendall(b'HELLO 2.11 (2.11.0) fake\n')
            elif w[0] == b'PING':
                time.sleep(srv.o.get('lat', 0) / 1000)
                c.sendall(b'PONG %d\n' % int(time.time() * 1000))
            elif w[0] == b'STATS':
                with lock:
                    c.sendall(json.dumps(stats).encode() + b'\n')
            elif w[0] == b'DOWNLOAD':
                n = int(w[1]); head = b'DOWNLOAD '; sent = 0
                count(downloads=1)
                chunk = b'x' * (16384 if srv.limited else 65536)
                while sent < n:
                    m = min(len(chunk), n - sent)
                    data = (head + chunk)[:m] if sent == 0 else chunk[:m]
                    if sent + m == n:
                        data = data[:-1] + b'\n'
                    srv.move(m)
                    c.sendall(data); sent += m
                    count(down_bytes=m)
                    if CAP: time.sleep(m / CAP)
            elif w[0] == b'UPLOAD':
                n = int(w[1]); left = n - len(line); last = b''
                while left > 0:
                    d = f.read1(min(65536, left)) if hasattr(f, 'read1') else f.read(min(65536, left))
                    if not d:
                        return
                    srv.move(len(d))
                    left -= len(d); last = d[-1:]
                    count(up_bytes=len(d))
                    if CAP: time.sleep(len(d) / CAP)
                if last != b'\n':
                    count(errors=1, last_error='upload body does not end in a newline')
                count(uploads=1)
                c.sendall(b'OK %d %d\n' % (n, int(time.time() * 1000)))
            elif w[0] == b'QUIT':
                return
    except (OSError, ValueError):
        pass
    finally:
        srv.open.discard(c)
        c.close()


many = json.loads(os.environ.get('SERVERS', 'null'))
servers = [Server(o) for o in many] if many else [Server({}, int(os.environ.get('PORT', '0')))]
print(*[s.port for s in servers], flush=True)
for s in servers[1:]:
    threading.Thread(target=s.run, daemon=True).start()
servers[0].run()
while True:
    time.sleep(60)      # the first one died: the others go on
