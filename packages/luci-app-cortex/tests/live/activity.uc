// Live activity: cortex-live's feeds and cortex.activity, on a router with
// WiFi clients, one computer alone on lan1, two devices behind lan2, and the
// kernel's connection counters that nlbwmon sets to zero.
'use strict';

import { world, pass, event, tell, viewers, stream } from 'world';
import { OWN, NET, LEAST, NONE } from 'cortex.activity';
import * as real from 'real_fs';

const W = world();
let failed = 0, passed = 0;

function ok(v, what) {
	if (v)
		passed++;
	else {
		failed++;
		warn(`FAIL ${what}\n`);
	}
}

function eq(a, b, what) {
	const x = sprintf('%J', a), y = sprintf('%J', b);

	ok(x == y, `${what}: ${x}, not ${y}`);
}

global.clock = () => [ int(W.ms / 1000), (W.ms % 1000) * 1000000 ];
global.time = () => 1700000000 + int(W.ms / 1000);

/* ---- the router ---- */
const PHONE = '02:00:00:00:00:A1', PC = '02:00:00:00:00:B1', TV = '02:00:00:00:00:C1', BOX = '02:00:00:00:00:C2', EDGE = '02:00:00:00:00:D1';	// EDGE: behind a passthrough
const F = W.files, NETD = '/sys/class/net';
const LOW = lc;

for (let d in [ 'lan1', 'lan2', 'phy0-ap0', 'phy1-sta0', 'pon0' ])
	F[`${NETD}/${d}/device/x`] = '';
F[`${NETD}/br-lan/bridge/x`] = '';
const port = (n, rx, tx) => { F[`${NETD}/${n}/statistics/rx_bytes`] = `${rx}\n`; F[`${NETD}/${n}/statistics/tx_bytes`] = `${tx}\n`; };
port('lan1', 0, 0);
port('lan2', 0, 0);

const fdb = (mac, dev) => ({ lladdr: LOW(mac), dev, state: 2 });
W.rt['neigh 7'] = [ fdb(PC, 'lan1'), fdb(PC, 'lan1.20'), fdb(TV, 'lan2'), fdb(BOX, 'lan2'), fdb(PHONE, 'phy0-ap0'),
	{ lladdr: '02:00:00:00:00:01', dev: 'lan1', state: 0x80 }, { lladdr: '33:33:00:00:00:01', dev: 'lan1', state: 2 } ];
const nb = (mac, dst, dev) => ({ lladdr: LOW(mac), dst, dev: dev ?? 'br-lan', state: 2 });
W.rt['neigh 2'] = [ nb(PC, '192.0.2.10'), nb(TV, '192.0.2.20'), nb(BOX, '192.0.2.21'), nb(PHONE, '192.0.2.30'), nb('02:00:00:00:00:FF', '203.0.113.1', 'pon0'),
	{ ...nb('01:00:5e:00:00:16', '224.0.0.22', 'lan3.40'), state: 0x40 }, nb(EDGE, '198.51.100.50', 'lan3.40') ];
W.rt['neigh 10'] = [ nb(TV, '2001:db8::20') ];
W.rt['route 2'] = [ { oif: 'pon0', gateway: '203.0.113.1' }, { dst: '192.0.2.0/24', oif: 'br-lan' } ];
W.uci['network interface'] = [ { '.name': 'lan', device: 'br-lan' }, { '.name': 'ptlan', device: 'lan3.40' } ];
W.uci['nlbwmon nlbwmon'] = [ { local_network: [ '192.0.2.0/24', 'lan' ] } ];
real.writefile(`${TMP}/protocols`, '6 443 HTTPS\n17 53 DNS\n');

// the connections: id -> [ proto, source, port, sent, got, flags ]
let C = {};
const V6 = '2001:0db8:0000:0000:0000:0000:0000:0020', FAR6 = '2001:0db8:ffff:0000:0000:0000:0000:0001';
function kernel() {
	let s = '';

	for (let id, c in C) {
		const six = index(c[1], ':') > 0, far = six ? FAR6 : '198.51.100.9', back = six ? c[1] : '203.0.113.5';

		s += `${six ? 'ipv6     10' : 'ipv4     2'} ${c[0] == 6 ? 'tcp     ' : 'udp     '} ${c[0]} ${c[5] ? '' : '100 '}src=${c[1]} dst=${far} sport=${id} dport=${c[2]} packets=1 bytes=${c[3]} src=${far} dst=${back} sport=${c[2]} dport=${id} packets=1 bytes=${c[4]} ${c[5] ? `[${c[5]}] ` : ''}mark=0 use=2\n`;
	}
	real.writefile(`${TMP}/nf_conntrack`, s);
}
kernel();

const sta = { tx_bytes64: 0, rx_bytes64: 0 };
W.wifi['phy0-ap0'] = { type: 3, stations: [ { mac: LOW(PHONE), sta_info: sta } ] };
W.wifi['phy1-sta0'] = { type: 2, stations: [ { mac: '02:00:00:00:00:fe', sta_info: { tx_bytes64: 5, rx_bytes64: 5 } } ] };

include(`${PKG}/root/usr/sbin/cortex-live`);

const live = () => W.objs['cortex.live'];
const took = (type, to) => {
	const r = filter(W.notes, (n) => (type == null || n.type == type) && (to == null || n.to == to));

	W.notes = [];

	return r;
};
function open_page(feeds) {
	const r = live().methods.page.call({ args: {} });

	if (!r.id)
		return null;
	stream(r.stream, 1);
	r.watch = (names) => {
		let out = null, late = false;
		const now = live().methods.watch.call({ args: { rates: [], page: r.id, feeds: names, ubus_rpc_session: 's' }, defer: () => { late = true; return true; }, reply: (d) => { out = d; return true; } });

		if (late)
			pass(30);

		return out ?? now;
	};
	r.feeds = r.watch(feeds).feeds;

	return r;
}

pass(60000);
eq([ W.reads, length(W.asked), W.notes ], [ 0, 0, [] ], 'nothing is read without a page');

const a = open_page([ 'activity', 'nope' ]);
ok(match(a.stream, /^cortex\.live\.page\.[0-9a-f]{16}$/), 'a page has a stream of its own');
eq(a.feeds, [ 'activity' ], 'only feeds that exist');
eq(W.asked, [ [ 'session', 'access', { ubus_rpc_session: 's', scope: 'ubus', object: 'cortex.clientid', 'function': 'list' } ] ], 'its right is asked for');

/* every device: down, up in bytes per second from here on */
function run(s, per) {
	for (let i = 0; i < s * 4; i++) {
		per(0.25);
		kernel();
		pass(250);
	}
}
let lan1 = [ 0, 0 ];
C['50001'] = [ 6, '192.0.2.20', 443, 0, 0 ];
C['50002'] = [ 17, V6, 53, 0, 0 ];
C['50003'] = [ 6, '192.0.2.10', 443, 0, 0 ];
let wave = 0;
const flow = (t) => {
	t *= ++wave % 16 < 8 ? 0.95 : 1.05;	/* never quite the same */
	sta.tx_bytes64 += int(1000000 * t);
	sta.rx_bytes64 += int(250000 * t);
	lan1[0] += int(125000 * t);
	lan1[1] += int(2500000 * t);
	port('lan1', lan1[0], lan1[1]);
	C['50001'][3] += int(10000 * t);
	C['50001'][4] += int(500000 * t);
	C['50002'][4] += int(100000 * t);
};
const abs = (x) => x < 0 ? -x : x;
const near = (v, want) => v != null && v[2] == want[2] && abs(v[0] - want[0]) <= want[0] * 0.15 && abs(v[1] - want[1]) <= want[1] * 0.15;

run(1, flow);
took();
run(1, flow);
let n = took('activity');
ok(length(n) == 1 && n[0].to == a.stream, 'the first rates after about a second, to this page only');
const n1 = n;
run(10, flow);
n = took('activity');
ok(length(n) >= 4 && length(n) <= 6, `then every 2 s (${length(n)})`);

// what the page knows after these messages
function knows(list, k) {
	k ??= {};
	for (let m in list) {
		if (m.data.all)
			k = {};
		for (let mac, v in m.data.c)
			k[mac] = v;
		for (let mac in m.data.gone ?? [])
			delete k[mac];
	}

	return k;
}
let k = knows([ ...n1, ...n ]);
ok(near(k[PHONE], [ 8000000, 2000000, OWN ]), `WiFi: the radio's counters (${k[PHONE]})`);
ok(near(k[PC], [ 20000000, 1000000, OWN ]), `alone on a port: the port's (${k[PC]})`);
ok(near(k[TV], [ 4800000, 80000, NET ]), `behind a shared port: the connections, IPv4 and IPv6 (${k[TV]})`);
ok(!('02:00:00:00:00:FE' in k) && !('02:00:00:00:00:FF' in k) && !('02:00:00:00:00:01' in k), 'not the router, its provider or the WiFi it joined');
ok(EDGE in k && !('01:00:5E:00:00:16' in k), 'the router behind a passthrough, but no multicast address');

/* nlbwmon books and sets to zero */
run(3, flow);
k = knows(took('activity'), k);
run(0.5, flow);
for (let id, c in C)
	c[3] = c[4] = 0;
run(8, flow);
for (let m in filter(took(), (x) => x.type == 'activity'))
	if (TV in m.data.c)
		ok(near(m.data.c[TV], [ 4800000, 80000, NET ]), `zeroed in the middle: the rate goes on (${m.data.c[TV]})`);

/* nothing moves: nothing is sent but the last zero */
took();
run(12, () => 0);
n = took('activity');
k = knows(n, k);
eq([ k[PC], k[PHONE], k[TV], k[BOX] ], [ [ 0, 0, OWN ], [ 0, 0, OWN ], [ 0, 0, NET ], [ 0, 0, NET ] ], 'idle is a real zero');
run(20, () => 0);
eq(took('activity'), [], 'and is told once');

/* a client goes */
W.wifi['phy0-ap0'].stations = [];
W.rt['neigh 7'] = filter(W.rt['neigh 7'], (e) => e.lladdr != LOW(PHONE));
event('cortex.changed', { what: 'clients' });
run(6, () => 0);
n = took('activity');
eq(n[0]?.data.gone, [ PHONE ], 'a client that left is taken off');
W.wifi['phy0-ap0'].stations = [ { mac: LOW(PHONE), sta_info: sta } ];
sta.tx_bytes64 = sta.rx_bytes64 = 0;
run(8, flow);
k = knows(took('activity'), k);
ok(near(k[PHONE], [ 8000000, 2000000, OWN ]), 'and is back, its counters began anew');

/* a second computer on lan1: not alone any more */
W.rt['neigh 7'] = [ ...W.rt['neigh 7'], fdb('02:00:00:00:00:B2', 'lan1') ];
event('cortex.changed', { what: 'clients' });
run(8, (t) => { flow(t); C['50003'][4] += int(50000 * t); });
k = knows(took('activity'), k);
ok(near(k[PC], [ 400000, 0, NET ]), `two on one port: the connections (${k[PC]})`);

/* a second page, and one without the right */
took();
const b = open_page([ 'activity' ]);
n = took('activity', b.stream);
ok(length(n) == 1 && n[0].data.all && near(n[0].data.c[PC], [ 400000, 0, NET ]), 'another page is told all at once');
W.denied['cortex.clientid'] = true;
const c = open_page([ 'activity' ]);
eq(c.feeds, [], 'no right, no feed');
run(4, flow);
eq(took('activity', c.stream), [], 'and no word of it');
delete W.denied['cortex.clientid'];
ok(length(filter([ open_page([]), open_page([]), open_page([]) ], (x) => x)) == 2, 'five pages at most');

/* topics and counters come on the page's stream as well */
event('cortex.changed', { what: 'clients' });
pass(100);
ok(length(took('changed', b.stream)) == 1, 'the news as well');

/* ---- hardware NAT ---- */
const sys = (d, name, v) => { F[`/sys/module/${d}/parameters/${name}`] = `${v}\n`; };

// EN7523: in hardware nothing is counted
sys('airoha_eth', 'ppe', 'Y');
event('cortex.changed', { what: 'clients' });
C['50001'][5] = C['50002'][5] = 'HW_OFFLOAD';
run(14, (t) => { lan1[1] += 1; });
k = knows(filter(W.notes, (x) => x.to == a.stream && x.type == 'activity'), k);
took();
eq([ k[TV], k[BOX][2] ], [ [ 0, 0, NONE ], NET ], 'EN7523: not known, not zero; a device without such connections is known');
C['50009'] = [ 6, '192.0.2.20', 443, 0, 0 ];
run(8, (t) => { C['50009'][4] += int(100000 * t); });
k = knows(filter(W.notes, (x) => x.to == a.stream && x.type == 'activity'), k);
took();
ok(near(k[TV], [ 800000, 0, LEAST ]), `EN7523: what the processor sees is the least (${k[TV]})`);
delete F['/sys/module/airoha_eth/parameters/ppe'];

// EN7528: the engine's counters come every 3 to 4 s
sys('econet_eth', 'en75_ppe', 'Y');
sys('econet_eth', 'en75_ppe_acnt', '63');
delete C['50009'];
event('cortex.changed', { what: 'clients' });
let gap = 0, kept = 0;
const burst = (t) => { gap += t; kept += 500000 * t; if (gap >= 3.5) { C['50001'][4] += int(kept); gap = kept = 0; } };
run(20, burst);
took();
run(20, burst);
n = filter(W.notes, (x) => x.to == a.stream && x.type == 'activity' && (TV in x.data.c));
took();
ok(length(filter(n, (m) => m.data.c[TV][2] != NET || abs(m.data.c[TV][0] - 4000000) > 800000)) == 0, `EN7528: steady between two readings of the engine (${map(n, (m) => m.data.c[TV])})`);
sys('econet_eth', 'en75_ppe_acnt', '3');
event('cortex.changed', { what: 'clients' });
run(10, burst);
k = knows(filter(W.notes, (x) => x.to == a.stream && x.type == 'activity'), k);
took();
eq(k[TV][2], LEAST, 'EN7528 with more connections than it can count: at least');

/* ---- the totals ---- */
C = {};
run(4, () => 0);
C = { '50001': [ 6, '192.0.2.20', 443, 100, 5000 ], '50002': [ 17, '192.0.2.10', 9999, 1, 2 ], '50004': [ 6, '192.0.2.20', 443, 10, 20 ], '50005': [ 6, '198.51.100.50', 443, 30, 40 ] };
kernel();
const u = open_page([ 'usage' ]) ?? (b.watch([ 'usage' ]), b);
took();
run(3, () => 0);
n = filter(W.notes, (x) => x.type == 'usage');
took();
const S = `${TV} 6 443`, X = `${PC} 0 0`;
let m = knows(n);
eq([ n[0].data.all, m[S], m[X] ], [ true, [ 5020, 110, 0, 0 ], [ 2, 1, 0, 0 ] ], 'usage: what is not booked yet, by device and service');
eq(filter(keys(m), (x) => index(x, EDGE) == 0), [], 'usage: nothing of the router behind a passthrough, which nlbwmon does not book');

// nlbwmon's own books: what it has plus what the page adds is always the truth
let truth = 0, db = 0, db_read = 0, booked_then = 0;
const add = (id, v) => { C[id][4] += v; truth += v; };
truth = 5020;
const booked = (id) => { db += C[id][4]; };
const shown = () => db_read + (m[S]?.[0] ?? 0) - booked_then;
run(4, () => add('50001', 1000));
pass(2100);
m = knows(filter(W.notes, (x) => x.type == 'usage'), m);
took();
eq(shown(), truth, 'usage: grows with the counters');
// one connection ends, its last counters go to nlbwmon
booked('50004');
delete C['50004'];
run(4, () => add('50001', 1000));
pass(2100);
n = filter(W.notes, (x) => x.type == 'usage');
took();
m = knows(n, m);
eq(shown(), truth, 'usage: a connection that ends stays in the total');
const z0 = n[length(n) - 1].data.zeros ?? 0;
pass(2000);
booked('50001');
C['50001'][3] = C['50001'][4] = 0;
booked('50002');
C['50002'][3] = C['50002'][4] = 0;
run(3, () => 0);
n = filter(W.notes, (x) => x.type == 'usage');
took();
m = knows(n, m);
ok(length(filter(n, (x) => x.data.zeros != null)) == 1, 'usage: nlbwmon has booked: told, the page reads it again');
eq(shown(), truth, 'usage: the same before it has');
db_read = db - 2;	/* without the computer's */
booked_then = m[S][2];
eq(shown(), truth, 'usage: and after');
run(4, () => add('50001', 777));
pass(2100);
m = knows(filter(W.notes, (x) => x.type == 'usage'), m);
took();
eq(shown(), truth, 'usage: and on');

/* ---- many ---- */
C = {};
for (let i = 0; i < 2000; i++)
	C['' + (20000 + i)] = [ 6, `192.0.2.${20 + i % 2}`, 443, i, i * 2 ];
W.slow = 300;
run(4, () => 0);
W.reads = 0;
pass(60000);
ok(W.reads > 0 && W.reads <= 21, `two feeds, rounds of 300 ms: each every 6 s, not every 2 (${W.reads} in a minute)`);
W.slow = 0;

/* the pages close */
for (let name in keys(W.here))
	stream(name, 0);
pass(7000);
W.reads = 0;
took();
pass(60000);
eq([ W.reads, took(), length(filter(keys(W.objs), (o) => index(o, '.page.') > 0)) ], [ 0, [], 0 ], 'no page: nothing runs, no stream is left');

const late = live().methods.page.call({ args: {} });
ok(late.id, 'a page that asks');
pass(10001);
eq(W.objs[late.stream], null, 'and never comes is forgotten');

const last = open_page([ 'activity' ]);
tell('session', 'destroy', {});
pass(1100);
eq(W.objs[last.stream], null, 'a session ends: this stream ends too');

printf('activity: %d passed, %d failed\n', passed, failed);
exit(failed ? 1 : 0);
