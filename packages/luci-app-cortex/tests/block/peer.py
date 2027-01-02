"""The devices of netns.sh. serve: answers. talk FILE ADDRESS...: keeps one
connection to each open and writes down, ten times a second, which still get answers.
table: the kernel's connections as /proc/net/nf_conntrack shows them to root."""
import os, select, socket, struct, sys, time

def family(a): return socket.AF_INET6 if ':' in a else socket.AF_INET

if sys.argv[1] == 'serve':
	tcp = socket.socket(socket.AF_INET6); tcp.setsockopt(socket.IPPROTO_IPV6, socket.IPV6_V6ONLY, 0)
	tcp.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1); tcp.bind(('::', 7000)); tcp.listen(8)
	udp = socket.socket(socket.AF_INET, socket.SOCK_DGRAM); udp.bind(('', 7000))
	socks = [tcp, udp]
	while True:
		for s in select.select(socks, [], [])[0]:
			try:
				if s is tcp: socks.append(s.accept()[0])
				elif s is udp: d, a = s.recvfrom(99); s.sendto(d, a)
				else:
					d = s.recv(99)
					s.sendall(d) if d else socks.remove(s)
			except OSError: socks.remove(s)
elif sys.argv[1] == 'table':
	nl = socket.socket(socket.AF_NETLINK, socket.SOCK_RAW, 12)
	nl.send(struct.pack('=IHHIIBBH', 20, 1 << 8 | 1, 0x301, 1, 0, 0, 0, 0))
	def attrs(b):
		o = {}
		while len(b) >= 4:
			n, t = struct.unpack('=HH', b[:4]); o[t & 0x3fff] = b[4:n]; b = b[(n + 3) & ~3:]
		return o
	def side(b):
		t = attrs(b); ip, p = attrs(t[1]), attrs(t[2]); v4 = 1 in ip
		show = lambda x: socket.inet_ntop(socket.AF_INET if v4 else socket.AF_INET6, x)
		port = lambda i: struct.unpack('>H', p.get(i, b'\0\0'))[0]
		return v4, p[1][0], f'src={show(ip[1 if v4 else 3])} dst={show(ip[2 if v4 else 4])} sport={port(2)} dport={port(3)} packets=1 bytes=1'
	more = True
	while more:
		b = nl.recv(1 << 16)
		while b:
			n, t = struct.unpack('=IH', b[:6])
			if t == 3: more = False
			else:
				a = attrs(b[20:n]); v4, proto, there = side(a[1]); back = side(a[2])[2]
				off = ' [OFFLOAD]' if struct.unpack('>I', a[3])[0] & 1 << 14 else ''
				print(f"{'ipv4     2' if v4 else 'ipv6     10'} {'tcp' if proto == 6 else 'udp'}      {proto} 99 {there} {back}{off} mark=0 zone=0 use=2")
			b = b[(n + 3) & ~3:]
else:
	todo = [(a, 'tcp') for a in sys.argv[3:]] + [(sys.argv[3], 'udp')]
	open_, last = {}, {}
	for a, kind in todo:
		s = socket.socket(family(a), socket.SOCK_STREAM if kind == 'tcp' else socket.SOCK_DGRAM)
		s.settimeout(3); s.connect((a, 7000)); s.setblocking(False); open_[f'{a}/{kind}'] = s
	while True:
		for n, s in list(open_.items()):
			try: s.send(b'x')
			except OSError: pass
		time.sleep(0.1)
		for n, s in list(open_.items()):
			try:
				if s.recv(99): last[n] = time.time()
			except OSError: pass
		with open(sys.argv[2] + '.new', 'w') as f:
			f.write(''.join(f'{n}\n' for n in sorted(last) if time.time() - last[n] < 0.6))
		os.replace(sys.argv[2] + '.new', sys.argv[2])
