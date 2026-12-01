#!/usr/bin/env python3
"""Minimal speedtest.net (Ookla) TCP protocol server for the tests:
HI, PING, DOWNLOAD n, UPLOAD n 0, QUIT. Prints the port, then serves until
killed. Optional rate cap (bytes/s per connection) as argv[1]."""
import socket, sys, threading, time

CAP = int(sys.argv[1]) if len(sys.argv) > 1 else 0

def serve(c):
    f = c.makefile('rb')
    try:
        while True:
            line = f.readline()
            if not line:
                return
            w = line.split()
            if not w:
                continue
            if w[0] == b'HI':
                c.sendall(b'HELLO 2.11 (2.11.0) fake\n')
            elif w[0] == b'PING':
                c.sendall(b'PONG %d\n' % int(time.time() * 1000))
            elif w[0] == b'DOWNLOAD':
                n = int(w[1]); head = b'DOWNLOAD '; sent = 0
                chunk = b'x' * 65536
                while sent < n:
                    m = min(len(chunk), n - sent)
                    data = (head + chunk)[:m] if sent == 0 else chunk[:m]
                    if sent + m == n:
                        data = data[:-1] + b'\n'
                    c.sendall(data); sent += m
                    if CAP: time.sleep(m / CAP)
            elif w[0] == b'UPLOAD':
                n = int(w[1]); left = n - len(line)
                while left > 0:
                    d = f.read1(min(65536, left)) if hasattr(f, 'read1') else f.read(min(65536, left))
                    if not d:
                        return
                    left -= len(d)
                    if CAP: time.sleep(len(d) / CAP)
                c.sendall(b'OK %d %d\n' % (n, int(time.time() * 1000)))
            elif w[0] == b'QUIT':
                return
    except (BrokenPipeError, ConnectionResetError, OSError):
        pass
    finally:
        c.close()

s = socket.socket(); s.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
s.bind((__import__('os').environ.get('BIND', '127.0.0.1'), int(__import__('os').environ.get('PORT', '0')))); s.listen(16)
print(s.getsockname()[1], flush=True)
while True:
    c, _ = s.accept()
    threading.Thread(target=serve, args=(c,), daemon=True).start()
