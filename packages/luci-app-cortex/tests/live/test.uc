'use strict';

import { world, pass, event, tell, viewers, stream } from 'world';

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

// the clock both daemons read
global.clock = () => [ int(W.ms / 1000), (W.ms % 1000) * 1000000 ];
global.time = () => 1700000000 + int(W.ms / 1000);

const took = (type) => {
	const r = filter(W.notes, (n) => type == null || n.type == type);

	W.notes = [];

	return r;
};

for (let n in [ 'lo', 'pon0', 'lan1', 'br-lan', 'ifb0' ]) {
	W.files[`/sys/class/net/${n}/statistics/rx_bytes`] = '10\n';
	W.files[`/sys/class/net/${n}/statistics/tx_bytes`] = '20\n';
}

/* ---- cortex-live ---- */
W.nl_missing = true;
include(`${PKG}/root/usr/sbin/cortex-live`);

const live = () => W.objs['cortex.live'];
const watch = (rates) => live().methods.watch.call({ args: { rates } });

ok(live(), 'cortex.live is published');
eq(sort(keys(live().methods)), [ 'page', 'sample', 'watch' ], 'its methods');
for (let m in live().methods)
	eq(live().methods[m].args.ubus_rpc_session, '', `${m} takes the session uhttpd adds`);

pass(120000);
eq(W.notes, [], 'nothing is sent without a page');
eq(W.nl_asked, null, 'nor is the WiFi listened to');

const w0 = watch([]);

ok(match(w0.epoch, /^[0-9a-f]{8}$/), 'epoch');
const ver = (v) => ({ ...w0.ver, ...v });
eq([ length(filter(values(w0.ver), (v) => v)), w0.lease, w0.rates ], [ 0, 30, [] ], 'watch before any change');

viewers(1);
pass(10);
eq(map(took(), (n) => n.type), [ 'beat' ], 'a new stream hears something at once');
eq(W.nl_asked, 1, 'the WiFi is asked for at the first page');
pass(46000);
eq(map(took(), (n) => n.type), [ 'beat', 'beat', 'beat' ], 'a beat after 15 s of silence');
eq(W.nl_asked, 1, 'a router without WiFi is asked once');

/* news */
let t0 = W.ms;
event('cortex.changed', { what: 'clients' });
pass(60);
let n = took('changed');
eq([ length(n), n[0]?.at - t0, n[0]?.data ], [ 1, 50, { epoch: w0.epoch, ver: ver({ clients: 1 }) } ], 'a change is told after 50 ms');
pass(3000);
eq(took('changed'), [], 'once');

t0 = W.ms;
for (let i = 0; i < 600; i++) {
	event('cortex.changed', { what: 'clients' });
	pass(100);
}
pass(20000);
n = took('changed');
eq(map(slice(n, 0, 6), (x) => int((x.at - t0) / 1000)), [ 0, 2, 6, 14, 29, 44 ], 'a topic that keeps changing: 2, 4, 8, 15 s apart');
eq(n[length(n) - 1].data.ver.clients, 601, 'the last change is told');
ok(length(n) <= 8, 'a minute of changes costs few messages');

tell('network.interface', 'interface.update', { interface: 'wan6', updated: [ 'prefixes' ] });
pass(100);
eq(took('changed'), [], 'a longer life of the prefix is not news');
tell('network.interface', 'interface.update', { interface: 'wan', updated: [ 'addresses' ] });
tell('network.device', 'link_up', { name: 'lan1' });
pass(100);
eq(map(took('changed'), (x) => x.data.ver.net), [ 2 ], 'net: interfaces and links, together');

for (let bad in [ null, {}, { what: null }, { what: 'evil' }, { what: [ 'clients' ] }, { what: 'epoch' } ])
	event('cortex.changed', bad);
pass(100);
eq(took('changed'), [], 'unknown topics are ignored');
eq(watch([]).ver, ver({ net: 2, clients: 601 }), 'and count nowhere');

/* counters */
pass(20000);
took();
eq(watch([ 'pon0', 'nope', '../../etc', null, {}, 'lan1' ]).rates, [ 'pon0', 'lan1' ], 'only devices that exist');
pass(1000);
n = took('rates');
eq([ length(n), n[0].data.period, n[0].data.d ], [ 4, 250, { pon0: [ 10, 20 ], lan1: [ 10, 20 ] } ], 'counters every 250 ms, of these only');
eq([ n[1].data.t - n[0].data.t, n[3].data.t - n[2].data.t ], [ 250, 250 ], 'steady');
pass(40000);
n = took('rates');
eq(length(n), 115, 'they end with the lease of 30 s');
watch([ 'pon0' ]);
pass(300);
delete W.files['/sys/class/net/pon0/statistics/rx_bytes'];
delete W.files['/sys/class/net/pon0/statistics/tx_bytes'];
took();
pass(250);
eq(took('rates')[0].data.d, {}, 'a device that is gone: the counters go on without it');
eq(length(watch(split('lan1 lan1 lan1 lan1 lan1 lan1 lan1 lan1 lan1 lan1 lan1 lan1 lan1 lan1 lan1 lan1 lan1 lan1 lan1 lan1', ' ')).rates), 16, 'at most 16 names');
eq(keys(live().methods.sample.call({ args: {} }).d), [ 'lan1', 'br-lan' ], 'sample: every device but the inner ones');
viewers(0);
took();
pass(5000);
eq(took(), [], 'no page, no counters');

/* the end of a session */
let o = live();
viewers(2);
pass(10);
tell('session', 'create', {});
pass(100);
ok(live() === o, 'other news of rpcd change nothing');
tell('session', 'destroy', {});
pass(1);
ok(live() && live() !== o && W.viewers == 0, 'a session ended: every stream ends, the object is back');
eq(watch([]).epoch, w0.epoch, 'with the same epoch');

o = live();
viewers(1);
let rounds = 0;
for (let i = 0; i < 50; i++) {
	tell('session', 'destroy', {});
	pass(100);
	if (live() !== o) {
		o = live();
		rounds++;
		viewers(1);
	}
}
ok(rounds >= 4 && rounds <= 5, `50 sessions that end within 5 s: one round a second (${rounds})`);
tell('session', 'destroy', {});
o = live();
pass(1100);
ok(live() !== o, 'the last one is not forgotten');

/* rpcd */
o = live();
W.rpcd = false;
for (let s in W.subs)
	s.gone?.();
pass(3000);
ok(live() === o, 'rpcd is away: the streams stay');
W.rpcd = true;
pass(600);
ok(live() !== o, 'rpcd is back: the rights are checked again');

/* the WiFi */
W.nl_missing = false;
include(`${PKG}/root/usr/sbin/cortex-live`);
eq(W.nl, null, 'the WiFi: not before a page is open');
viewers(1);
eq(W.nl_cmds, [ 19, 20 ], 'the WiFi: clients that join and leave');
pass(1000);
took();
W.nl({ cmd: 19 });
pass(60);
eq(map(took('changed'), (x) => x.data.ver.clients), [ 1 ], 'are told');
viewers(0);
viewers(1);
eq(W.nl_asked, 2, 'one listener for all pages');

/* the Flows page: a feed that the recorder fills */
viewers(0);
pass(20000);
took();
const subs0 = length(W.subs);
// what the page does: an object of its own, its stream, then the feeds it wants
const wants = (id, ...feeds) => {
	let r;
	const now = live().methods.watch.call({ args: { rates: [], page: id, feeds, ubus_rpc_session: 's' }, defer: () => true, reply: (x) => { r = x; } });
	pass(50);
	return (r ?? now)?.feeds;
};
const own = () => filter(keys(W.objs), (n) => index(n, 'cortex.live.') == 0);
const open_flows = () => {
	const p = live().methods.page.call({ args: {} });
	if (p.stream) stream(p.stream, 1);
	return { ...p, feeds: p.id ? wants(p.id, 'flows') : null };
};

let fl = open_flows();
eq([ fl.feeds, length(W.subs) ], [ [], subs0 ], 'flows: not given without the recorder, and nothing left of it');
W.recorder = true;
W.denied['cortex.flows'] = true;
eq([ wants(fl.id, 'flows'), W.watched ], [ [], [] ], 'flows: nor without the right to read cortex.flows');
eq(W.asked[-1], [ 'session', 'access', { ubus_rpc_session: 's', scope: 'ubus', object: 'cortex.flows', 'function': 'query' } ], 'flows: that right is asked for');
delete W.denied['cortex.flows'];
eq([ wants(fl.id, 'flows'), W.watched ], [ [ 'flows' ], [ { id: fl.id, on: true } ] ], 'flows: given, the recorder is told of it');
eq([ wants(fl.id, 'flows'), length(W.watched) ], [ [ 'flows' ], 1 ], 'flows: and told once');

const flow = () => ({ src: '192.0.2.10', dst: '198.51.100.1', dir: 'outgoing', sport: 1, dport: 443 });
const tells = (id, more) => tell('cortex-flowd', 'flows', { watch: id, from: 1, ver: 2, flows: [ flow() ], ...(more ?? {}) });

W.files['/tmp/dhcp.leases'] = '1 02:00:00:00:00:0a 192.0.2.10 laptop *\n';
took();
tells(fl.id);
n = took();
eq(map(n, (x) => [ x.to, x.type, x.data ]), [ [ fl.stream, 'flows', { from: 1, ver: 2, flows: [ { ...flow(), src_name: 'laptop', src_net: 'lan', dst_net: 'wan' } ] } ] ],
	'flows: told to this page, with the names of devices and networks');

viewers(1);
const other = live().methods.page.call({ args: {} });
stream(other.stream, 1);
pass(10);
took();
tells(fl.id, { counts: { source: { '192.0.2.10': 1, '192.0.2.11': 1 }, site: { '192.0.2.1': -1 } } });
n = took();
eq([ length(n), n[0].to, n[0].data.devices ], [ 1, fl.stream, { '192.0.2.10': { name: 'laptop' } } ], 'flows: never to another page, nor on the stream that every page may read');
tells('0000000000000000');
tells(other.id);
eq(took(), [], 'flows: nor to a page that did not ask for it');
stream(other.stream, 0);
event('cortex.changed', { what: 'clients' });
pass(100);
eq(sort(map(took('changed'), (x) => x.to)), [ 'cortex.live', fl.stream ], 'flows: its page hears the other news as well');

const d0 = W.dumps;
for (let i = 0; i < 20; i++) { tells(fl.id); pass(1000); }
ok(W.dumps - d0 <= 2, 'flows: the networks are not read for every message');	// and once a minute for cortex.lineusage
viewers(0);
took();
pass(20000);
eq(map(took(), (x) => x.type), [ 'beat', 'beat', 'beat', 'beat' ], 'a page with a stream of its own hears something every 5 s');

/* its end */
W.watched = [];
eq([ wants(fl.id), W.watched, length(W.subs) ], [ [], [ { id: fl.id, on: false } ], subs0 ], 'flows: not wanted any more: its watch goes, and the recorder is not heard');
ok(fl.stream in W.objs, 'flows: the stream stays');
wants(fl.id, 'flows');
W.watched = [];
stream(fl.stream, 0);
pass(10);
eq([ W.watched, fl.stream in W.objs ], [ [ { id: fl.id, on: false } ], false ], 'flows: the page goes, its watch goes at once');
took();
tells(fl.id);
eq(took('flows'), [], 'flows: and nothing is heard any more');

for (let i = 0; i < 5; i++) open_flows();
eq(live().methods.page.call({ args: {} }), {}, 'flows: five pages at most');
W.watched = [];
tell('session', 'destroy', {});
pass(1100);
eq([ length(W.watched), length(own()), !!live() ], [ 5, 0, true ], 'flows: a session ended: these streams end, too');

fl = open_flows();
for (let s in W.subs) if ('cortex-flowd' in s.objs) s.gone();
pass(10);
eq([ fl.stream in W.objs, length(W.subs) ], [ false, subs0 ], 'flows: the recorder is gone, so is the stream');
W.recorder = false;
W.asked = [];
pass(20000);
took();

/* ---- cortex-clientid ---- */
W.lists = [];
W.sent = [];
W.files['/sys/class/net/br-lan/ifindex'] = '7';
W.files['/sys/class/net/br-lan/address'] = '02:00:00:00:00:01';
const ARP = 'IP address       HW type     Flags       HW address            Mask     Device\n';
const arp = (...l) => { W.files['/proc/net/arp'] = ARP + join('', map(l, (x) => sprintf('%-16s 0x1         0x2         %s     *        br-lan\n', x[0], x[1]))); };
const A = '02:00:00:00:00:0a', B = '02:00:00:00:00:0b';
const OUT = '/tmp/cortex-clientid/clients.json';
const told = () => { const r = W.sent; W.sent = []; return map(r, (e) => [ e.name, e.data ]); };
const NEWS = [ 'cortex.changed', { what: 'clients' } ];

arp([ '192.0.2.10', A ]);
global.ARGV = [];
include(`${PKGS}/cortex-clientid/files/cortex-clientid.uc`);

let seen = null;
push(W.lists, { name: 'cortex.changed', cb: () => { seen = keys(json(W.files[OUT] ?? '{}').clients ?? {}); } });
pass(5000);
eq(told(), [ NEWS ], 'clientid: the first list is news, once');
eq(seen, [ uc(A) ], 'and is in the file before it is told');
pass(200000);
eq(told(), [], 'nothing changes: nothing is told');

arp([ '192.0.2.10', A ], [ '192.0.2.11', B ]);
pass(80000);
eq(told(), [ NEWS ], 'a new client');
eq(length(seen), 2, 'is in the file');
arp([ '192.0.2.12', A ], [ '192.0.2.11', B ]);
pass(80000);
eq(told(), [ NEWS ], 'another address');

// seen in the bridge's table: only last_seen moves
W.files['/sys/class/net/br-lan/brforward'] = '\x02\x00\x00\x00\x00\x0a\x01\x00\x01\x00\x00\x00\x00\x00\x00\x00';
const upd = json(W.files[OUT]).clients[uc(A)].last_seen;
pass(300000);
ok(json(W.files[OUT]).clients[uc(A)].last_seen > upd, 'last_seen moves on');
eq(told(), [], 'and is not told');

printf('live: %d passed, %d failed\n', passed, failed);
exit(failed ? 1 : 0);
