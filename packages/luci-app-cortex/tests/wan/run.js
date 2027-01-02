#!/usr/bin/env node
/*
 * Host unit tests for cortex/wan.js read()/save() of IPv6 on WAN
 * connections, and for the facts wan.js, wanform.js and the WAN rpcd
 * share with cortex/set.js and data.js: uci is an in-memory store, LuCI's
 * baseclass and the VLAN modules are stubbed, set.js and data.js are the
 * real ones. Addresses are documentation ones (RFC 3849/5737).
 *
 *   node run.js
 */
'use strict';

const fs = require('fs');
const path = require('path');

const RES = path.join(__dirname, '../../htdocs/luci-static/resources');
const SRC = path.join(RES, 'cortex/wan.js');
const L = { toArray: (x) => x == null || x === '' ? [] : Array.isArray(x) ? x : String(x).split(/\s+/).filter(Boolean), env: {}, resource: (x) => x };
const _ = (s) => s;
String.prototype.format = function(...a) { let i = 0; return this.replace(/%[sd]/g, () => String(a[i++])); };

/* cortex/data.js and set.js on this uci */
function shared(uci) {
	const rpc = { declare: () => () => Promise.resolve(null) };
	const data = new Function('L', 'baseclass', 'rpc', 'poll', 'uci', '_', 'E', 'document', fs.readFileSync(path.join(RES, 'cortex/data.js'), 'utf8'))(
		L, { extend: (o) => o }, rpc, {}, uci, _, () => ({}), {});
	const set = new Function('L', 'baseclass', 'dom', 'uci', 'ui', 'rpc', 'data', '_', 'E', fs.readFileSync(path.join(RES, 'cortex/set.js'), 'utf8'))(
		L, { extend: (o) => o }, {}, uci, {}, rpc, data, _, () => ({}));

	return { data, set };
}

function world(sections, mwan, zones) {
	const confs = { network: sections.map((s) => Object.assign({}, s)),
		firewall: zones || [ { '.name': 'wanzone', '.type': 'zone', name: 'wan', network: [ 'wan' ] } ],
		'cortex-multiwan': (mwan || []).map((s) => Object.assign({}, s)) };
	let nid = 0;
	const find = (c, sid) => confs[c].filter((s) => s['.name'] == sid)[0];
	const uci = {
		sections: (c, t) => confs[c].filter((s) => !t || s['.type'] == t),
		get: (c, sid, o) => o == null ? find(c, sid) : find(c, sid)?.[o],
		set: (c, sid, o, v) => { find(c, sid)[o] = v; },
		unset: (c, sid, o) => { delete find(c, sid)[o]; },
		add: (c, t, name) => { const sid = name || `new${++nid}`; confs[c].push({ '.name': sid, '.type': t }); return sid; },
		remove: (c, sid) => { confs[c] = confs[c].filter((s) => s['.name'] != sid); }
	};
	const { set, data } = shared(uci);
	const code = fs.readFileSync(SRC, 'utf8');
	/* random bytes: a fixed pattern, so the MAC is known */
	const crypto = { getRandomValues: (b) => { b.forEach((_, i) => { b[i] = 0x11 * (i + 1); }); return b; } };
	/* the real LAN bridge lookup of cortex/vlan.js, over this uci */
	const vreal = new Function('baseclass', 'L', '_', fs.readFileSync(path.join(RES, 'cortex/vlan.js'), 'utf8'))({ extend: (o) => o }, L, _);
	const vlan = { lanBridge: vreal.lanBridge, model: vreal.model, write: vreal.write };
	const vui = { io: { sections: uci.sections, add: uci.add, remove: uci.remove, put: (c, sid, o, v) => set.put(c, sid, o, v) } };
	const wan = new Function('baseclass', 'uci', 'set', 'vlan', 'vui', 'L', '_', 'crypto', code)({ extend: (o) => o }, uci, set, vlan, vui, L, _, crypto);

	return { wan, set, data, uci, confs, net: (sid) => find('network', sid) || null };
}

let pass = 0, fail = 0;

function t(name, fn) {
	try { fn(); pass++; }
	catch (e) { fail++; console.log(`FAIL ${name}: ${e.message}`); }
}

function eq(a, b, what) {
	if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${what}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`);
}

/* a provider's IPv6-only voice VLAN, static IPv6 on the interface (LuCI style) */
const VOIP = { '.name': 'voip6', '.type': 'interface', proto: 'static', device: 'lan1.42', ip6addr: '2001:db8:66::7/64', ip6gw: '2001:db8:66::1',
	dns: [ '2001:db8::53' ] };

t('inline static IPv6 reads as Static', () => {
	const { wan } = world([ VOIP ]);
	const r = wan.read(VOIP);

	eq(r.v6mode, 'static', 'v6mode');
	eq(r.ip6addr, '2001:db8:66::7/64', 'ip6addr');
	eq(r.ip6gw, '2001:db8:66::1', 'ip6gw');
	eq([ r.dns1, r.dns6a ], [ '', '2001:db8::53' ], 'dns split');
	eq(r.address, '', 'no IPv4');
});

t('untouched save changes nothing', () => {
	const { wan, net } = world([ VOIP ]);
	const before = JSON.stringify(net('voip6'));

	wan.save('voip6', wan.read(net('voip6')), [ 'lan1' ]);
	eq(JSON.stringify(net('voip6')), before, 'interface');
	eq(net('voip66'), null, 'no companion');
});

t('editing the inline address keeps it on the interface', () => {
	const { wan, net } = world([ VOIP ]);
	const v = wan.read(net('voip6'));

	v.ip6addr = '2001:db8:66::8/64';
	v.dns6b = '2001:db8::54';
	wan.save('voip6', v, [ 'lan1' ]);
	eq(net('voip6').ip6addr, '2001:db8:66::8/64', 'ip6addr');
	eq(net('voip6').dns, [ '2001:db8::53', '2001:db8::54' ], 'dns');
	eq(net('voip66'), null, 'no companion');
});

t('IPv6 off removes the inline address', () => {
	const { wan, net } = world([ VOIP ]);
	const v = wan.read(net('voip6'));

	v.v6mode = 'off';
	v.address = '198.51.100.7'; v.netmask = '255.255.255.0'; v.gateway = '198.51.100.1';
	wan.save('voip6', v, [ 'lan1' ]);
	eq([ net('voip6').ip6addr, net('voip6').ip6gw, net('voip6').dns ], [ undefined, undefined, undefined ], 'IPv6 gone');
	eq(net('voip6').ipaddr, '198.51.100.7', 'IPv4 set');
});

t('IPv6 to DHCPv6 moves to a companion', () => {
	const { wan, net } = world([ VOIP ]);
	const v = wan.read(net('voip6'));

	v.v6mode = 'dhcpv6';
	wan.save('voip6', v, [ 'lan1' ]);
	eq(net('voip6').ip6addr, undefined, 'inline gone');
	eq([ net('voip66')?.proto, net('voip66')?.device ], [ 'dhcpv6', 'lan1.42' ], 'companion');
});

t('to DHCP drops the inline IPv6', () => {
	const { wan, net } = world([ VOIP ]);
	const v = wan.read(net('voip6'));

	v.proto = 'dhcp'; v.v6mode = 'off'; v.dns4auto = true;
	wan.save('voip6', v, [ 'lan1' ]);
	eq([ net('voip6').proto, net('voip6').ip6addr, net('voip6').dns ], [ 'dhcp', undefined, undefined ], 'interface');
});

t('a companion still wins over inline', () => {
	const { wan, net } = world([ { '.name': 'wan', '.type': 'interface', proto: 'static', device: 'lan1', ipaddr: '198.51.100.7/24', gateway: '198.51.100.1' },
		{ '.name': 'wan6', '.type': 'interface', proto: 'dhcpv6', device: 'lan1' } ]);

	eq(wan.read(net('wan')).v6mode, 'dhcpv6', 'v6mode');
});

t('static IPv4 without IPv6 still reads off', () => {
	const { wan, net } = world([ { '.name': 'wan', '.type': 'interface', proto: 'static', device: 'lan1', ipaddr: '198.51.100.7/24', gateway: '198.51.100.1', dns: [ '192.0.2.53' ] } ]);
	const r = wan.read(net('wan'));

	eq([ r.v6mode, r.dns1, r.address, r.netmask ], [ 'off', '192.0.2.53', '198.51.100.7', '255.255.255.0' ], 'read');
});

/* additional PPPoE sessions: a macvlan with a MAC of its own */
const FIBRE = { '.name': 'wan', '.type': 'interface', proto: 'pppoe', device: 'pon0.10', username: 'user1', password: 'pw1' };
const MWAN = [ { '.name': 'main', '.type': 'settings', mode: 'failover' }, { '.name': 'wan', '.type': 'wan', priority: '1', weight: '50' },
	{ '.name': 'usb', '.type': 'wan', priority: '2', weight: '50' } ];
const devs = (net, confs) => confs.network.filter((s) => s['.type'] == 'device');
const session = (w) => { const v = w.wan.read(null); Object.assign(v, { name: 'wan2', port: 'pon0', tagged: true, vlan: '10', proto: 'pppoe', user: 'user1', pass: 'pw1' }); w.wan.save(null, v, []); return w; };

t('a second PPPoE session on the VLAN gets its own macvlan and MAC', () => {
	const w = session(world([ FIBRE ], MWAN));
	const mv = devs(w.net, w.confs);

	eq(w.net('wan2').device, 'mv-wan2', 'device');
	eq(mv.length, 1, 'one device section');
	eq([ mv[0].type, mv[0].name, mv[0].ifname, mv[0].mode, mv[0].cortex_auto ], [ 'macvlan', 'mv-wan2', 'pon0.10', 'private', '1' ], 'macvlan');
	eq(mv[0].macaddr, '12:22:33:44:55:66', 'locally administered unicast MAC');
	eq(w.net('wan').device, 'pon0.10', 'the first session keeps the VLAN');
	eq(w.net('wan2').metric, '10', 'a metric behind the first session');
	eq(w.confs.firewall[0].network, [ 'wan', 'wan2' ], 'wan zone');
	const m = w.confs['cortex-multiwan'].filter((s) => s['.name'] == 'wan2')[0];
	eq([ m['.type'], m.priority, m.weight ], [ 'wan', '3', '50' ], 'joins WAN Mode last');
});

t('a session reads as the port and VLAN, with no MAC clone', () => {
	const w = session(world([ FIBRE ], MWAN));
	const r = w.wan.read(w.net('wan2'));

	eq([ r.port, r.tagged, r.vlan, r.macaddr ], [ 'pon0', true, '10', '' ], 'read');
	eq(w.wan.baseDev('mv-wan2'), 'pon0.10', 'baseDev');
	eq(w.wan.mtuDevs('mv-wan2'), [ 'pon0', 'pon0.10', 'mv-wan2' ], 'mtuDevs');
});

t('untouched saves of both sessions change nothing', () => {
	const w = session(world([ FIBRE ], MWAN));
	const before = JSON.stringify(w.confs);

	w.wan.save('wan2', w.wan.read(w.net('wan2')), []);
	w.wan.save('wan', w.wan.read(w.net('wan')), []);
	eq(JSON.stringify(w.confs), before, 'config');
});

t('without cortex-multiwan a session is still created', () => {
	const w = session(world([ FIBRE ]));

	eq(w.net('wan2').device, 'mv-wan2', 'device');
	eq(w.confs['cortex-multiwan'].length, 0, 'no WAN Mode section');
});

t('a session\'s MAC clone replaces the random MAC, and back', () => {
	const w = session(world([ FIBRE ], MWAN));
	const v = w.wan.read(w.net('wan2'));

	w.wan.save('wan2', Object.assign({}, v, { macclone: true, macaddr: '02:AA:BB:CC:DD:EE' }), []);
	let mv = devs(w.net, w.confs)[0];
	eq([ mv.macaddr, mv.cortex_auto ], [ '02:aa:bb:cc:dd:ee', undefined ], 'cloned');
	eq(w.wan.read(w.net('wan2')).macaddr, '02:aa:bb:cc:dd:ee', 'reads as a clone');

	w.wan.save('wan2', Object.assign({}, w.wan.read(w.net('wan2')), { macaddr: '' }), []);
	mv = devs(w.net, w.confs)[0];
	eq([ mv.macaddr, mv.cortex_auto ], [ '12:22:33:44:55:66', '1' ], 'random again');
});

t('a session moved to a VLAN of its own drops the macvlan', () => {
	const w = session(world([ FIBRE ], MWAN));

	w.wan.save('wan2', Object.assign({}, w.wan.read(w.net('wan2')), { vlan: '100' }), []);
	eq(w.net('wan2').device, 'pon0.100', 'device');
	eq(devs(w.net, w.confs).length, 0, 'no device sections');
});

t('removing a session removes its macvlan and WAN Mode entry', () => {
	const w = session(world([ FIBRE ], MWAN));

	w.wan.remove('wan2', []);
	eq([ w.net('wan2'), devs(w.net, w.confs).length ], [ null, 0 ], 'gone');
	eq(w.confs['cortex-multiwan'].map((s) => s['.name']), [ 'main', 'wan', 'usb' ], 'WAN Mode');
	eq(w.confs.firewall[0].network, [ 'wan' ], 'wan zone');
});

t('removing the first session keeps the port for the second', () => {
	const w = world([ { '.name': 'br', '.type': 'device', name: 'br-lan', ports: [ 'lan2' ] },
		{ '.name': 'wan', '.type': 'interface', proto: 'dhcp', device: 'lan1' } ], MWAN);
	const v = Object.assign(w.wan.read(null), { name: 'wan2', port: 'lan1', tagged: false, vlan: '', proto: 'dhcp', v6mode: 'off' });

	w.wan.save(null, v, [ 'lan1', 'lan2' ]);
	eq(w.net('wan2').device, 'mv-wan2', 'a second DHCP lease gets a macvlan too');
	w.wan.remove('wan', [ 'lan1', 'lan2' ]);
	eq(w.net('br').ports, [ 'lan2' ], 'lan1 stays a WAN port');
});

t('a new session goes behind the highest WAN metric', () => {
	const w = world([ Object.assign({}, FIBRE, { metric: '10' }), { '.name': 'usb', '.type': 'interface', proto: 'dhcp', device: 'usbwan', metric: '20' } ], MWAN);

	w.confs.firewall[0].network.push('usb');
	session(w);
	eq(w.net('wan2').metric, '30', 'metric');
	w.wan.save('wan2', Object.assign({}, w.wan.read(w.net('wan2')), { user: 'user2' }), []);
	eq(w.net('wan2').metric, '30', 'an edit keeps it');
});

t('why a connection is down', () => {
	const w = session(world([ FIBRE ], MWAN));
	const err = (n, code) => ({ interface: n, up: false, errors: [ { subsystem: 'pppoe', code } ] });

	eq(w.wan.downWhy({ interface: 'wan2', up: true, errors: [ { code: 'AUTH_TOPEER_FAILED' } ] }), null, 'up');
	eq(w.wan.downWhy({ interface: 'wan2', up: false }), null, 'no error');
	eq(w.wan.downWhy(err('wan2', 'AUTH_TOPEER_FAILED'))[1].indexOf('session limit') > 0, true, 'a session: the limit');
	eq(w.wan.downWhy(err('wan', 'AUTH_TOPEER_FAILED'))[1].indexOf('username and password') > 0, true, 'the first: the login');
	eq(w.wan.downWhy(err('wan', 'CONNECT_FAILED'))[0], 'No answer', 'no PADO');
	eq(w.wan.downWhy(err('wan', 'PEER_DEAD'))[0], 'Lost', 'keepalive');
});

t('PPPoE next to DHCP on one VLAN shares nothing', () => {
	const w = world([ { '.name': 'wan', '.type': 'interface', proto: 'dhcp', device: 'pon0.10' } ], MWAN);
	const v = Object.assign(w.wan.read(null), { name: 'wan2', port: 'pon0', tagged: true, vlan: '10', proto: 'pppoe', user: 'u', pass: 'p' });

	w.wan.save(null, v, []);
	eq(w.net('wan2').device, 'pon0.10', 'device');
	eq(devs(w.net, w.confs).length, 0, 'no macvlan');
});

t('a session at 1500 MTU raises the port, the VLAN and its macvlan', () => {
	const w = session(world([ FIBRE ], MWAN));

	w.wan.save('wan2', Object.assign({}, w.wan.read(w.net('wan2')), { mtu1500: true, mtu: '1500' }), []);
	const mtu = Object.fromEntries(devs(w.net, w.confs).map((d) => [ d.name, d.mtu ]));
	eq(mtu, { 'mv-wan2': '1508', pon0: '1508', 'pon0.10': '1508' }, 'mtu');
	w.wan.remove('wan2', []);
	eq(devs(w.net, w.confs).length, 0, 'released on removal');
});

/* the shared lists: wan.js uses cortex/set.js's */
t('WAN protocols and the wan zone are set.js\'s', () => {
	const { wan, set } = world([
		{ '.name': 'wan', '.type': 'interface', proto: 'pppoe', device: 'lan4' },
		{ '.name': 'wan6', '.type': 'interface', proto: 'dhcpv6', device: '@wan' },
		{ '.name': 'wg0', '.type': 'interface', proto: 'wireguard' },
		{ '.name': 'voip', '.type': 'interface', proto: 'static', device: 'lan4.42' },
		{ '.name': 'lan', '.type': 'interface', proto: 'static', device: 'br-lan' } ], null,
		[ { '.name': 'z1', '.type': 'zone', name: 'wan', network: [ 'wan', 'wan6', 'wg0', 'voip' ] },
			{ '.name': 'z2', '.type': 'zone', name: 'lan', network: [ 'lan' ] } ]);

	eq(wan.WAN_PROTO === set.WAN_PROTO, true, 'WAN_PROTO is set.WAN_PROTO');
	eq(wan.wanZone()['.name'], 'z1', 'wanZone');
	eq(wan.wans().map((s) => s['.name']), [ 'wan', 'voip' ], 'wans: no companion, no VPN');
	eq(set.lans().map((s) => s['.name']), [ 'lan' ], 'lans');
	eq(set.EDITABLE_PROTO.every((p) => set.WAN_PROTO.test(p) && set.PROTO_LABEL[p]), true, 'every editable protocol is an upstream one with a label');
});

/* set/networks.js and vlanui.js test subnets with data.inCidr()/netOf()
 * and the DHCP pool with set.dhcpPool()/dhcpOpts(): the same answers as
 * the mask arithmetic and the 100/150 defaults they had inline */
t('subnet and DHCP pool helpers answer as the inline code did', () => {
	const { set, data } = world([]);
	const oldIn = (ip, cidr) => {
		const [ a, b ] = cidr.split('/'), m = (0xffffffff << (32 - +b)) >>> 0;
		return ((set.ip2n(ip) & m) >>> 0) == ((set.ip2n(a) & m) >>> 0);
	};
	const oldNet = (ip, bits) => (set.ip2n(ip) & ((0xffffffff << (32 - bits)) >>> 0)) >>> 0;
	let seed = 7;
	const rnd = (n) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;

	for (let i = 0; i < 2000; i++) {
		const ip = [ 0, 0, 0, 0 ].map(() => rnd(256)).join('.'), bits = 8 + rnd(23);
		const net = `${set.n2ip(oldNet(ip, bits))}/${bits}`;
		const other = [ 0, 0, 0, 0 ].map(() => rnd(256)).join('.');

		eq(data.netOf(ip, bits), oldNet(ip, bits), `netOf ${ip}/${bits}`);
		eq(data.inCidr(other, net), oldIn(other, net), `inCidr ${other} ${net}`);
		eq(data.inCidr(ip, net), true, `inCidr own ${ip} ${net}`);
	}

	const net = set.ip2n('192.0.2.0');
	for (const d of [ {}, { start: '10', limit: '20' }, { start: '', limit: '' } ]) {
		const p = set.dhcpPool(net, d);
		eq([ p.first, p.size, p.last ], [ net + (+d.start || 100), +d.limit || 150, net + (+d.start || 100) + (+d.limit || 150) - 1 ], `pool ${JSON.stringify(d)}`);
	}
	/* a set '0' is kept, as dnsmasq's init keeps it (limit 0: no pool) */
	{
		const p = set.dhcpPool(net, { start: '0', limit: '0' });
		eq([ p.first, p.size ], [ net, 0 ], 'pool start 0 limit 0');
	}
	eq(set.dhcpOpts(net, '192.0.2.50', '192.0.2.59'), { start: '50', limit: '10' }, 'opts');
	eq(set.dhcpOpts(net, '', ''), { start: '100', limit: '150' }, 'opts empty');
	eq(set.dhcpPool(net, {}).last, net + 249, 'auto pool ends at .249');
	eq(set.DHCP_DEFAULTS.leasetime, '12h', 'lease time');
});

/* PPPoE at 1500 bytes (RFC 4638): the connection's MTU and 1508-byte
 * frames on its port and VLAN, from wan.PPPOE_MTU / PPPOE_DEV_MTU */
t('PPPoE 1500 MTU sets and releases the 1508 devices', () => {
	const { wan, net, uci } = world([ { '.name': 'wan', '.type': 'interface', proto: 'pppoe', device: 'lan4.7', username: 'u', password: 'p' } ]);
	const devMtu = (d) => uci.sections('network', 'device').filter((x) => x.name == d)[0]?.mtu;

	eq([ wan.PPPOE_MTU, wan.PPPOE_DEV_MTU, +wan.PPPOE_DEV_MTU - +wan.PPPOE_MTU ], [ '1500', '1508', 8 ], 'constants');
	const v = wan.read(net('wan'));

	eq(v.mtu1500, false, 'off at first');
	v.mtu1500 = true;
	wan.save('wan', v, [ 'lan4' ]);
	eq([ net('wan').mtu, devMtu('lan4'), devMtu('lan4.7') ], [ '1500', '1508', '1508' ], 'set');
	eq([ wan.read(net('wan')).mtu1500, wan.is1500(net('wan')) ], [ true, true ], 'read back');

	const w = wan.read(net('wan'));
	w.mtu1500 = false; w.mtu = '';
	wan.save('wan', w, [ 'lan4' ]);
	eq([ net('wan').mtu, devMtu('lan4'), devMtu('lan4.7') ], [ undefined, undefined, undefined ], 'released');
});

t('a larger MTU on the port is kept', () => {
	const { wan, net, uci } = world([ { '.name': 'wan', '.type': 'interface', proto: 'pppoe', device: 'lan4', mtu: '1500' },
		{ '.name': 'd4', '.type': 'device', name: 'lan4', mtu: '9000' } ]);

	wan.remove('wan', [ 'lan4' ]);
	eq(uci.sections('network', 'device')[0]?.mtu, '9000', 'jumbo MTU untouched');
	eq(net('wan'), null, 'removed');
});

/* a phone-only connection (g2425g-openwrt#172): the provider's VoIP VLAN */
const VOICE = { '.name': 'VoIP', '.type': 'interface', proto: 'static', device: 'pon0.42', ipaddr: '198.51.100.7', netmask: '255.255.255.128',
	gateway: '198.51.100.1', dns: '192.0.2.53' };
const VMWAN = MWAN.concat([ { '.name': 'VoIP', '.type': 'wan', priority: '3', weight: '50' } ]);
const tables = (s) => [ s?.ip4table, s?.ip6table ];

t('phone only: its own routing table, out of WAN Mode, and back', () => {
	const w = world([ FIBRE, VOICE ], VMWAN);
	const before = JSON.stringify(w.net('VoIP'));

	eq(w.wan.read(w.net('VoIP')).voice, false, 'off at first');
	w.wan.save('VoIP', w.wan.read(w.net('VoIP')), []);
	eq([ JSON.stringify(w.net('VoIP')), w.confs['cortex-multiwan'].length ], [ before, 4 ], 'an untouched save changes nothing');

	w.wan.save('VoIP', Object.assign(w.wan.read(w.net('VoIP')), { voice: true }), []);
	eq(tables(w.net('VoIP')), [ '1042', '1042' ], 'tables: 1000 + VLAN, as cwmp.uc voip_table()');
	eq([ w.net('VoIP').gateway, w.net('VoIP').dns ], [ '198.51.100.1', '192.0.2.53' ], 'gateway and DNS kept');
	eq(w.confs['cortex-multiwan'].map((s) => s['.name']), [ 'main', 'wan', 'usb' ], 'out of WAN Mode');
	eq(tables(w.net('wan')), [ undefined, undefined ], 'the Internet connection untouched');
	eq(w.wan.read(w.net('VoIP')).voice, true, 'read back');

	w.wan.save('VoIP', Object.assign(w.wan.read(w.net('VoIP')), { voice: false }), []);
	eq(JSON.stringify(w.net('VoIP')), before, 'off again');
});

t('phone only: the voice VLAN the firmware set up reads as such and stays as it is', () => {
	const w = world([ { '.name': 'voip', '.type': 'interface', proto: 'dhcp', device: 'pon0.42', ip4table: '1042', ip6table: '1042', peerdns: '0' } ]);
	const before = JSON.stringify(w.confs);
	const r = w.wan.read(w.net('voip'));

	eq([ r.voice, r.dns4auto ], [ true, true ], 'read');
	w.wan.save('voip', r, []);
	eq(JSON.stringify(w.confs), before, 'untouched');

	w.wan.save('voip', Object.assign(w.wan.read(w.net('voip')), { voice: false }), []);
	eq([ ...tables(w.net('voip')), w.net('voip').peerdns ], [ undefined, undefined, undefined ], 'an ordinary DHCP connection');
});

t('phone only: a new DHCP one with DHCPv6, then PPPoE', () => {
	const w = world([ FIBRE ], MWAN);
	const v = Object.assign(w.wan.read(null), { name: 'phone', port: 'pon0', tagged: true, vlan: '42', proto: 'dhcp', voice: true });

	w.wan.save(null, v, []);
	eq([ ...tables(w.net('phone')), w.net('phone').peerdns ], [ '1042', '1042', '0' ], 'interface');
	eq([ w.net('phone6').ip6table, w.net('phone6').peerdns ], [ '1042', '0' ], 'IPv6 companion');
	eq(w.confs['cortex-multiwan'].length, 3, 'not in WAN Mode');

	w.wan.save('phone', Object.assign(w.wan.read(w.net('phone')), { proto: 'pppoe', user: 'u', pass: 'p' }), []);
	eq([ ...tables(w.net('phone')), w.net('phone').peerdns ], [ undefined, undefined, undefined ], 'PPPoE is never phone only');
});

t('phone only: a second lease on the Internet VLAN stays out of WAN Mode', () => {
	const w = world([ { '.name': 'wan', '.type': 'interface', proto: 'dhcp', device: 'pon0.10' } ], MWAN);

	w.wan.save(null, Object.assign(w.wan.read(null), { name: 'phone', port: 'pon0', tagged: true, vlan: '10', proto: 'dhcp', v6mode: 'off', voice: true }), []);
	eq([ w.net('phone').device, w.net('phone').ip4table ], [ 'mv-phone', '1010' ], 'macvlan and table');
	eq(w.uci.get('cortex-multiwan', 'phone'), undefined, 'not in WAN Mode');
});

/* the ACME certificate directory: cortex-wan.uc ACME_DIR (sent in certs)
 * and the hotplug script that hands a certificate to the web page */
t('the hotplug script uses cortex-wan.uc ACME_DIR', () => {
	const ROOT = path.join(__dirname, '../../root');
	const uc = /const ACME_DIR = '([^']+)';/.exec(fs.readFileSync(path.join(ROOT, 'usr/share/rpcd/ucode/cortex-wan.uc'), 'utf8'));
	const sh = /^dir=(\S+)$/m.exec(fs.readFileSync(path.join(ROOT, 'etc/hotplug.d/acme/50-cortex-web'), 'utf8'));

	eq([ !!uc, !!sh ], [ true, true ], 'both found');
	eq(sh[1], uc[1], 'same directory');

	/* wanform.js's fallback crt path (an older router) is cert_paths()'s crt */
	const fb = /const CERT_CRT_FALLBACK = '([^']+)';/.exec(fs.readFileSync(path.join(RES, 'cortex/wanform.js'), 'utf8'));
	const crt = /cert_paths = \(d\) => \(\{ crt: `\$\{ACME_DIR\}\/\$\{d\}([^`]+)`/.exec(fs.readFileSync(path.join(ROOT, 'usr/share/rpcd/ucode/cortex-wan.uc'), 'utf8'));
	eq([ !!fb, !!crt ], [ true, true ], 'fallback and cert_paths found');
	eq(fb[1], `${uc[1]}/%s${crt[1]}`, 'wanform.js fallback is cert_paths().crt');
});

/*
 * cortex/wifiwan.js: WiFi as the Internet connection, on the same
 * in-memory uci (wireless, dhcp and a lan zone added)
 */
const WIFI_RADIOS = [ { '.name': 'radio0', '.type': 'wifi-device', band: '2g' }, { '.name': 'radio1', '.type': 'wifi-device', band: '5g', disabled: '1' } ];
const WIFI_AP = { '.name': 'default_radio0', '.type': 'wifi-iface', device: 'radio0', mode: 'ap', network: 'lan', ssid: 'Home', encryption: 'sae-mixed', key: 'k'.repeat(12) };

function wworld(o) {
	o = o || {};
	const nets = [ { '.name': 'lan', '.type': 'interface', proto: 'static', device: 'br-lan', ipaddr: o.lanIp || '198.51.100.1', netmask: o.lanMask || '255.255.255.128' } ]
		.concat(o.wan === false ? [] : [ { '.name': 'wan', '.type': 'interface', proto: 'pppoe', device: 'pon0' } ], o.nets || []);
	const zones = [ { '.name': 'lanzone', '.type': 'zone', name: 'lan', network: [ 'lan' ] },
		{ '.name': 'wanzone', '.type': 'zone', name: 'wan', network: o.wan === false ? [] : [ 'wan' ] } ].concat(o.fw || []);
	const w = world(nets, o.mwan || [ { '.name': 'main', '.type': 'main', mode: 'failover' } ], zones);

	w.confs.wireless = WIFI_RADIOS.map((x) => Object.assign({}, x)).concat([ Object.assign({}, WIFI_AP) ], o.wireless || []);
	w.confs.dhcp = (o.dhcp || []).map((x) => Object.assign({}, x));

	const rpc = { declare: () => () => Promise.resolve([]) };
	w.ww = new Function('baseclass', 'rpc', 'uci', 'data', 'set', 'wan', 'L', '_', fs.readFileSync(path.join(RES, 'cortex/wifiwan.js'), 'utf8'))(
		{ extend: (x) => x }, rpc, w.uci, w.data, w.set, w.wan, L, _);
	w.snapshot = () => JSON.stringify([ 'network', 'firewall', 'wireless', 'cortex-multiwan', 'dhcp' ].map((c) => w.confs[c]));
	w.sta = () => w.confs.wireless.filter((s) => s.mode == 'sta')[0] || null;
	return w;
}

const JOIN = { radio: 'radio0', ssid: 'Upstream', enc: 'sae-mixed', key: 'upstream-pass', bssid: '', v6: true };

t('WiFi uplink: a new one stages the interface, companion, zone and station', () => {
	const w = wworld();

	w.ww.save(null, JOIN);
	eq([ w.net('wwan').proto, w.net('wwan').device, w.net('wwan').metric ], [ 'dhcp', undefined, '10' ], 'wwan: DHCP, no device, behind the fibre WAN');
	eq([ w.net('wwan6').proto, w.net('wwan6').device ], [ 'dhcpv6', '@wwan' ], 'wwan6 on @wwan');
	eq(w.uci.get('firewall', 'wanzone', 'network'), [ 'wan', 'wwan', 'wwan6' ], 'wan zone');
	const s = w.sta();
	eq([ s.device, s.mode, s.network, s.ssid, s.encryption, s.key, s.bssid ], [ 'radio0', 'sta', 'wwan', 'Upstream', 'sae-mixed', 'upstream-pass', undefined ], 'station');
	eq(w.uci.get('cortex-multiwan', 'wwan')?.['.type'], 'wan', 'joins WAN Mode');
	eq([ w.ww.isUplink('wwan'), w.ww.isUplink('wan'), w.ww.uplinkRadios() ], [ true, false, [ 'radio0' ] ], 'found');
	eq(w.wan.wans().map((x) => x['.name']), [ 'wan', 'wwan' ], 'one WAN row (the companion is hidden)');
	eq(w.ww.read(w.ww.uplink()), { radio: JOIN.radio, ssid: JOIN.ssid, bssid: '', enc: JOIN.enc, key: JOIN.key, v6: true }, 'read back');
});

t('WiFi uplink: the only WAN gets no metric; a radio that is off is turned on', () => {
	const w = wworld({ wan: false });

	w.ww.save(null, Object.assign({}, JOIN, { radio: 'radio1' }));
	eq([ w.net('wwan').metric, w.uci.get('wireless', 'radio1', 'disabled') ], [ undefined, undefined ], 'metric, radio1 on');
});

t('WiFi uplink: removing it puts everything back', () => {
	const w = wworld();
	const before = w.snapshot();

	w.ww.save(null, JOIN);
	w.ww.remove(w.ww.uplink());
	eq(w.snapshot(), before, 'network, firewall, wireless, WAN Mode as before');
});

t('WiFi uplink: an untouched edit changes nothing; edits stay on the section', () => {
	const w = wworld({ nets: [ { '.name': 'wwan', '.type': 'interface', proto: 'dhcp' } ],
		wireless: [ { '.name': 'wifinet2', '.type': 'wifi-iface', device: 'radio0', mode: 'sta', network: 'wwan', ssid: 'Old', encryption: 'psk2+ccmp', key: 'old-password' } ] });
	w.uci.set('firewall', 'wanzone', 'network', [ 'wan', 'wwan' ]);
	const before = w.snapshot();
	const u = w.ww.uplink();
	const v = w.ww.read(u);

	eq([ u.sid, v.enc, v.v6 ], [ 'wifinet2', 'psk2', false ], 'LuCI-made uplink found, no companion');
	w.ww.save(u, v);
	eq(w.snapshot(), before, 'nothing changed');

	w.ww.save(u, Object.assign({}, v, { enc: 'none', ssid: 'Cafe', v6: true }));
	eq([ w.sta()['.name'], w.sta().ssid, w.sta().encryption, w.sta().key ], [ 'wifinet2', 'Cafe', 'none', undefined ], 'open network: no key');
	eq(w.net('wwan6')?.device, '@wwan', 'IPv6 on');
	w.ww.save(w.ww.uplink(), Object.assign({}, w.ww.read(w.ww.uplink()), { v6: false }));
	eq([ w.net('wwan6'), w.uci.get('firewall', 'wanzone', 'network') ], [ null, [ 'wan', 'wwan' ] ], 'IPv6 off drops the companion');
});

t('WiFi uplink: a station outside the wan zone is not an uplink', () => {
	const w = wworld({ wireless: [ { '.name': 'mesh', '.type': 'wifi-iface', device: 'radio0', mode: 'sta', network: 'lan', ssid: 'x' } ] });

	eq([ w.ww.uplinks().length, w.ww.uplink() ], [ 0, null ], 'none');
});

t('WiFi scan: security names, one row per name, strongest first', () => {
	const { ww } = wworld();
	const e = (wpa, auth) => ({ enabled: true, wpa, authentication: auth, ciphers: [ 'ccmp' ] });

	eq([ ww.encOf({ enabled: false }), ww.encOf(e([ 2 ], [ 'psk' ])), ww.encOf(e([ 1, 2 ], [ 'psk' ])), ww.encOf(e([ 1 ], [ 'psk' ])),
		ww.encOf(e([ 2, 3 ], [ 'psk', 'sae' ])), ww.encOf(e([ 3 ], [ 'sae' ])), ww.encOf(e([ 3 ], [ 'owe' ])),
		ww.encOf(e([ 2 ], [ '802.1x' ])), ww.encOf({ enabled: true, wep: [ 'open' ] }) ],
	[ 'none', 'psk2', 'psk-mixed', 'psk', 'sae-mixed', 'sae', 'owe', null, null ], 'encOf');
	eq(ww.ENC_CHOICES.every((x) => x in { 'sae-mixed': 1, sae: 1, psk2: 1, 'psk-mixed': 1, owe: 1, none: 1 }), true, 'choices');

	const l = ww.networks([
		{ ssid: 'A', bssid: '02:00:00:00:00:01', band: 2, channel: 6, mhz: 2437, signal: -70, encryption: e([ 2 ], [ 'psk' ]) },
		{ ssid: 'A', bssid: '02:00:00:00:00:02', band: 2, channel: 1, mhz: 2412, signal: -50, encryption: e([ 2 ], [ 'psk' ]) },
		{ bssid: '02:00:00:00:00:03', channel: 11, mhz: 2462, signal: -40, encryption: { enabled: false } },
		{ ssid: 'B', bssid: '02:00:00:00:00:04', channel: 100, mhz: 5500, signal: -60, encryption: e([ 3 ], [ 'sae' ]) }
	]);
	eq(l.map((x) => [ x.ssid, x.bssid, x.channel, x.band, x.enc, x.aps ]),
		[ [ 'A', '02:00:00:00:00:02', 1, '2g', 'psk2', 2 ], [ 'B', '02:00:00:00:00:04', 100, '5g', 'sae', 1 ] ], 'networks');
	eq(ww.networks(null), [], 'no answer');
});

t('subnet clash: found, a free subnet next to it, the LAN moved with its fixed addresses', () => {
	const w = wworld({ nets: [ { '.name': 'wwan', '.type': 'interface', proto: 'dhcp' } ],
		dhcp: [ { '.name': 'h1', '.type': 'host', mac: '02:00:00:00:00:09', ip: '198.51.100.50' }, { '.name': 'h2', '.type': 'host', ip: '203.0.113.9' } ] });
	w.uci.set('firewall', 'wanzone', 'network', [ 'wan', 'wwan' ]);
	w.confs.firewall.push({ '.name': 'fwd', '.type': 'redirect', src: 'wan', dest_ip: '198.51.100.60', dest_port: '80' });
	const live = [ { interface: 'wwan', up: true, 'ipv4-address': [ { address: '198.51.100.23', mask: 25 } ] },
		{ interface: 'wan', up: true, 'ipv4-address': [ { address: '203.0.113.7', mask: 32 } ] } ];
	const c = w.ww.clashes(live);

	eq(c, [ { wan: 'wwan', wanNet: '198.51.100.0/25', lan: 'lan', lanNet: '198.51.100.0/25' } ], 'clash');
	eq(w.ww.clashes([ { interface: 'wwan', 'ipv4-address': [ { address: '203.0.113.23', mask: 24 } ] } ]), [], 'no clash');
	eq(w.ww.overlaps('198.51.100.0/24', '198.51.100.128/25'), true, 'overlap of a wider net');

	const t2 = w.ww.moveTarget('lan', [ '198.51.100.0/25' ]);
	eq(t2, { address: '198.51.100.129', netmask: '255.255.255.128', cidr: '198.51.100.128/25', offset: 128 }, 'target');
	w.ww.stageMove('lan', t2);
	eq([ w.net('lan').ipaddr, w.net('lan').netmask ], [ '198.51.100.129', '255.255.255.128' ], 'LAN moved');
	eq([ w.uci.get('dhcp', 'h1', 'ip'), w.uci.get('dhcp', 'h2', 'ip'), w.uci.get('firewall', 'fwd', 'dest_ip') ], [ '198.51.100.178', '203.0.113.9', '198.51.100.188' ], 'fixed addresses and port forwards');
});

t('subnet clash: the LAN in a.b.c.d/n form keeps that form; a /24 moves to the next /24', () => {
	const w = wworld({ lanIp: '198.51.100.1/24' });
	const t2 = w.ww.moveTarget('lan', [ '198.51.100.0/24' ]);

	eq([ t2.address, t2.cidr ], [ '198.51.101.1', '198.51.101.0/24' ], 'next /24');
	w.ww.stageMove('lan', t2);
	eq([ w.net('lan').ipaddr, w.net('lan').netmask ], [ '198.51.101.1/24', '255.255.255.128' ], 'cidr form kept, netmask untouched');
	eq(w.ww.moveTarget('wan', []), null, 'no static address: nothing to move');
});

/*
 * cortex/repeater.js: the WiFi repeater (relayd), turned on from a WiFi
 * uplink that is connected, and undone back to routed or removed
 */
function rworld(o) {
	o = o || {};
	const w = wworld(Object.assign({ dhcp: [ { '.name': 'lan', '.type': 'dhcp', interface: 'lan', start: '100', limit: '150', ra: 'server', dhcpv6: 'server' },
		{ '.name': 'wan', '.type': 'dhcp', interface: 'wan', ignore: '1' } ] }, o));
	const LL = Object.assign({}, L, { hasSystemFeature: (f) => f == 'relayd' && o.relayd !== false });

	w.rp = new Function('baseclass', 'uci', 'data', 'set', 'wan', 'wifiwan', 'L', '_', fs.readFileSync(path.join(RES, 'cortex/repeater.js'), 'utf8'))(
		{ extend: (x) => x }, w.uci, w.data, w.set, w.wan, w.ww, LL, _);
	w.dhcp = (sid) => w.confs.dhcp.filter((x) => x['.name'] == sid)[0] || null;
	w.zone = (sid) => w.uci.get('firewall', sid, 'network');
	return w;
}
/* the uplink connected: the main router gave it 203.0.113.23/24 (the LAN is 198.51.100.0/25) */
const UP = [ { interface: 'wwan', up: true, 'ipv4-address': [ { address: '203.0.113.23', mask: 24 } ] } ];

t('repeater: relayd missing, not connected or a clashing subnet is refused', () => {
	const w = rworld({ relayd: false });

	w.ww.save(null, JOIN);
	eq([ w.rp.available(), w.rp.check(w.ww.uplink(), UP).why ], [ false, 'relayd' ], 'no relayd');

	const x = rworld();

	x.ww.save(null, JOIN);
	eq(x.rp.check(x.ww.uplink(), []).why, 'down', 'not connected');
	eq(x.rp.check(x.ww.uplink(), [ { interface: 'wwan', up: true, 'ipv4-address': [ { address: '198.51.100.50', mask: 24 } ] } ]),
		{ why: 'clash', lan: 'lan', lanAddr: '198.51.100.1', lanNet: '198.51.100.0/25', address: '198.51.100.50', upNet: '198.51.100.0/24', clash: 'lan', v6: true }, 'clash');
	eq(x.rp.check(x.ww.uplink(), UP),
		{ why: null, lan: 'lan', lanAddr: '198.51.100.1', lanNet: '198.51.100.0/25', address: '203.0.113.23', upNet: '203.0.113.0/24', clash: null, v6: true }, 'ok');
});

t('repeater: stage writes the relay bridge, zones, DHCP relay and the extra AP', () => {
	const w = rworld();

	w.ww.save(null, JOIN);
	w.rp.stage(w.ww.uplink(), { lan: 'lan', local: '198.51.100.50', ap: true });
	eq([ w.net('repeater').proto, w.net('repeater').network ], [ 'relay', [ 'lan', 'wwan' ] ], 'relay bridge');
	eq(w.net('repeater')[w.rp.LOCAL], '198.51.100.50', 'relayd local address (#70)');
	eq([ w.zone('lanzone'), w.zone('wanzone') ], [ [ 'lan', 'wwan', 'wwan6' ], [ 'wan' ] ], 'wwan and wwan6 in the lan zone');
	eq(w.uci.get('firewall', 'lanzone', 'forward'), 'ACCEPT', 'lan zone forwards');
	eq(w.uci.get('cortex-multiwan', 'wwan'), undefined, 'out of WAN Mode');
	const d = w.dhcp('lan');
	eq([ d.ignore, d.ra, d.dhcpv6, d.ndp, d.start ], [ '1', 'relay', 'relay', 'relay', '100' ], 'LAN: no DHCP server, IPv6 relayed');
	const m = w.confs.dhcp.filter((x) => x.interface == 'wwan6')[0];
	eq([ m.master, m.ra, m.dhcpv6, m.ndp ], [ '1', 'relay', 'relay', 'relay' ], 'wwan6 is the relay master');
	const ap = w.uci.get('wireless', 'repeater_ap');
	eq([ ap.device, ap.mode, ap.network, ap.ssid, ap.encryption, ap.key ], [ 'radio0', 'ap', 'lan', 'Upstream', 'sae-mixed', 'upstream-pass' ], 'extra AP');
	eq(w.ww.uplink(), null, 'no longer a WiFi WAN');
	eq(w.wan.wans().map((x) => x['.name']), [ 'wan' ], 'not in the WAN list');
	eq(w.set.lans().map((x) => x['.name']), [ 'lan' ], 'the relay bridge is no local network');
	const r = w.rp.find();
	eq([ r.net, r.relay, r.lan, r.radio, r.ours, w.rp.radios(), w.rp.hasAp() ], [ 'wwan', 'repeater', 'lan', 'radio0', true, [ 'radio0' ], true ], 'found');
	eq(w.rp.parse(w.net('repeater').cortex_saved), { vals: { zone: { forward: null }, lan: { ignore: null, ra: 'server', dhcpv6: 'server', ndp: null, master: null } }, made: { up6: true } }, 'saved');
});

t('repeater: IPv4 only turns the LAN\'s IPv6 server off and adds no relay master', () => {
	const w = rworld();

	w.ww.save(null, Object.assign({}, JOIN, { v6: false }));
	w.rp.stage(w.ww.uplink(), { lan: 'lan' });
	const d = w.dhcp('lan');
	eq([ d.ignore, d.ra, d.dhcpv6, d.ndp ], [ '1', 'disabled', 'disabled', 'disabled' ], 'LAN');
	eq([ w.confs.dhcp.length, w.zone('lanzone'), w.rp.hasAp() ], [ 2, [ 'lan', 'wwan' ], false ], 'no master, no AP');
});

t('repeater: back to routed restores the LAN and the WiFi WAN', () => {
	const w = rworld({ fw: [] });

	w.ww.save(null, JOIN);
	w.uci.set('firewall', 'lanzone', 'forward', 'REJECT');
	const routed = w.snapshot();
	w.rp.stage(w.ww.uplink(), { lan: 'lan', ap: true });
	w.rp.unstage(w.rp.find(), true);
	eq(w.rp.find(), null, 'no repeater');
	eq(w.snapshot(), routed, 'as it was while routed');
});

t('repeater: removing it puts everything back as before the WiFi connection', () => {
	const w = rworld();
	const before = w.snapshot();

	w.ww.save(null, JOIN);
	w.rp.stage(w.ww.uplink(), { lan: 'lan', ap: true });
	w.rp.unstage(w.rp.find(), false);
	eq(w.snapshot(), before, 'network, firewall, wireless, dhcp, WAN Mode as before');
});

t('repeater: one set up in LuCI (no saved values) gets the LAN DHCP server back', () => {
	const w = rworld({ nets: [ { '.name': 'wwan', '.type': 'interface', proto: 'dhcp' }, { '.name': 'stabridge', '.type': 'interface', proto: 'relay', network: [ 'lan', 'wwan' ] } ],
		wireless: [ { '.name': 'wifinet2', '.type': 'wifi-iface', device: 'radio0', mode: 'sta', network: 'wwan', ssid: 'Old', encryption: 'psk2', key: 'old-password' } ] });
	w.uci.set('dhcp', 'lan', 'ignore', '1');
	w.uci.set('firewall', 'lanzone', 'network', [ 'lan', 'wwan' ]);
	const r = w.rp.find();

	eq([ r.sid, r.relay, r.lan, r.ours ], [ 'wifinet2', 'stabridge', 'lan', false ], 'found');
	w.rp.unstage(r, true);
	eq([ w.dhcp('lan').ignore, w.dhcp('lan').ra, w.net('stabridge'), w.zone('lanzone'), w.zone('wanzone') ], [ undefined, 'server', null, [ 'lan' ], [ 'wan', 'wwan' ] ], 'routed again');
	eq(w.ww.uplink()?.sid, 'wifinet2', 'a WiFi WAN again');
});

t('repeater: the station counts as the LAN in the dashboard, not as a WAN', () => {
	const { data } = rworld();
	const radio = { name: 'radio0', band: '2.4 GHz', bandId: '2g', ifaces: [] };
	const sta = { radio, section: 'wifinet2', ifname: 'phy0-sta0', ssid: 'Upstream', mode: 'sta', sta: true, network: 'wwan', up: true, clients: [] };
	const snap = data.build({ board: {}, info: {}, devices: {}, radios: [ radio ], wifaces: [ sta ], hints: { '02:00:00:00:00:05': { ipaddrs: [ '203.0.113.40' ] } },
		leases: {}, ports: [], fdb: {}, nlbw: null, ident: null,
		netcfg: { wwan: { '.type': 'interface', proto: 'dhcp' }, lan: { '.type': 'interface', proto: 'static' }, repeater: { '.name': 'repeater', '.type': 'interface', proto: 'relay', network: [ 'lan', 'wwan' ] } },
		ifaces: [ { interface: 'lan', up: true, device: 'br-lan', l3_device: 'br-lan', 'ipv4-address': [ { address: '198.51.100.1', mask: 25 } ], route: [] },
			{ interface: 'wwan', up: true, device: 'phy0-sta0', l3_device: 'phy0-sta0', 'ipv4-address': [ { address: '203.0.113.23', mask: 24 } ],
				route: [ { target: '0.0.0.0', mask: 0, nexthop: '203.0.113.1' } ] } ] });

	eq([ snap.uplink?.kind, snap.uplink?.wifi?.ssid, snap.wans.length ], [ 'repeater', 'Upstream', 0 ], 'repeater uplink, no WAN');
	eq(snap.clients.map((c) => c.mac), [ '02:00:00:00:00:05' ], 'a device on the extended network is a client');
	eq(data.relayed([ { '.name': 'b', '.type': 'interface', proto: 'relay', network: 'lan wwan' } ]), { lan: 'b', wwan: 'b' }, 'relayed()');
});

/* ------------------------------------------------------- Bridge mode */

/* a fibre box: PPPoE on pon0.100, wan6 on @wan, the provider's VoIP on
   pon0.200, LAN 1-4 in br-lan, WAN Mode on (documentation values only) */
function bworld(o) {
	o = o || {};
	const nets = [ { '.name': 'lan', '.type': 'interface', proto: 'static', device: o.lanDev || 'br-lan', ipaddr: '198.51.100.1', netmask: '255.255.255.128' },
		{ '.name': 'brlan', '.type': 'device', type: 'bridge', name: 'br-lan', ports: [ 'lan1', 'lan2', 'lan3', 'lan4' ] },
		{ '.name': 'wan', '.type': 'interface', proto: 'pppoe', device: 'pon0.100', username: 'u@example.net', password: 'doc-only-pass', ipv6: 'auto', g2425g_isp_device: 'pon0.100' },
		{ '.name': 'wan6', '.type': 'interface', proto: 'dhcpv6', device: '@wan' },
		{ '.name': 'voip', '.type': 'interface', proto: 'dhcp', device: 'pon0.200', ip4table: '1200' } ].concat(o.nets || []);
	const zones = [ { '.name': 'lanzone', '.type': 'zone', name: 'lan', network: [ 'lan' ] },
		{ '.name': 'wanzone', '.type': 'zone', name: 'wan', network: [ 'wan', 'wan6', 'voip' ] } ];
	const w = world(nets, o.mwan || [ { '.name': 'main', '.type': 'main', mode: 'failover' }, { '.name': 'wan', '.type': 'wan', priority: '1', weight: '50' } ], zones);

	w.br = new Function('baseclass', 'uci', 'data', 'set', 'wan', 'L', '_', fs.readFileSync(path.join(RES, 'cortex/bridge.js'), 'utf8'))(
		{ extend: (x) => x }, w.uci, w.data, w.set, w.wan, L, _);
	/* every config, keys sorted, so a round trip compares equal */
	const canon = (x) => Array.isArray(x) ? x.map(canon) : x && typeof x == 'object' ? Object.keys(x).sort().reduce((a, k) => (a[k] = canon(x[k]), a), {}) : x;
	w.snapshot = () => JSON.stringify(canon([ 'network', 'firewall', 'cortex-multiwan' ].map((c) => w.confs[c])));
	w.dev = (name) => w.confs.network.filter((x) => x['.type'] == 'device' && x.name == name)[0] || null;
	return w;
}

t('bridge: the fibre WAN is the candidate, LAN ports and refusals', () => {
	const w = bworld();
	const c = w.br.candidate();

	eq([ c.n, c.dev, c.port, c.vid ], [ 'wan', 'pon0.100', 'pon0', '100' ], 'candidate');
	eq(w.br.lanPorts(), [ 'lan1', 'lan2', 'lan3', 'lan4' ], 'LAN ports');
	eq([ w.br.check(c, 'lan4'), w.br.check(c, 'lan9'), w.br.check(null, 'lan4') ], [ null, 'noport', 'nofibre' ], 'check');
	eq(w.br.find(), null, 'not bridged');

	const x = bworld({ nets: [ { '.name': 'mv', '.type': 'device', type: 'macvlan', name: 'mv-wan2', ifname: 'pon0.100', macaddr: '02:00:00:00:00:02' },
		{ '.name': 'wan2', '.type': 'interface', proto: 'pppoe', device: 'mv-wan2' } ] });
	x.uci.set('firewall', 'wanzone', 'network', [ 'wan', 'wan6', 'voip', 'wan2' ]);
	eq(x.br.check(x.br.candidate(), 'lan4'), 'shared', 'a second session on the VLAN is refused');
	eq(bworld({ nets: [] }).br.candidate()?.n, 'wan', 'only fibre WANs');
});

t('bridge: stage writes the bridge, keeps the login and saves what it replaces', () => {
	const w = bworld();

	w.br.stage(w.br.candidate(), { lan: 'lan4', vid: '100', voip: true });
	const wn = w.net('wan');
	const d = w.dev('br-wan');

	eq([ wn.proto, wn.device, wn.username, wn.password, wn.ipv6 ], [ 'none', 'br-wan', 'u@example.net', 'doc-only-pass', 'auto' ], 'network.wan: proto none on the bridge, login kept');
	eq([ d.type, d.ports, d.ipv6 ], [ 'bridge', [ 'lan4', 'pon0.100' ], '0' ], 'bridge device');
	eq(w.uci.get('network', 'brlan', 'ports'), [ 'lan1', 'lan2', 'lan3' ], 'LAN 4 left the LAN bridge');
	eq([ w.net('wan6').disabled, w.net('voip').disabled ], [ '1', undefined ], 'wan6 off, VoIP kept');
	eq(w.uci.get('cortex-multiwan', 'wan'), undefined, 'out of WAN Mode');
	eq(w.uci.get('firewall', 'wanzone', 'network'), [ 'wan', 'wan6', 'voip' ], 'firewall unchanged');
	eq(JSON.stringify(d.cortex_saved).indexOf('doc-only-pass') < 0 && JSON.stringify(d.cortex_saved).indexOf('u@example.net') < 0, true, 'no login in the saved list');

	const b = w.br.find();

	eq([ b.iface, b.device, b.lan, b.pon, b.vid, b.ours ], [ 'wan', 'br-wan', [ 'lan4' ], 'pon0.100', '100', true ], 'find()');
	eq(w.data.bridgeText(b), 'LAN 4 ↔ Fibre (VLAN 100)', 'bridgeText');
	eq(w.wan.wans().map((x) => x['.name']), [ 'voip' ], 'the bridged WAN is out of the WAN lists');
});

t('bridge: undo restores every option exactly', () => {
	const w = bworld();
	const before = w.snapshot();

	w.br.stage(w.br.candidate(), { lan: 'lan4', vid: '100', voip: true });
	w.br.unstage(w.br.find());
	eq(w.snapshot(), before, 'round trip');

	const x = bworld();
	const b4 = x.snapshot();

	x.br.stage(x.br.candidate(), { lan: 'lan2', vid: null, voip: false });
	eq([ x.dev('br-wan').ports, x.net('voip').disabled, x.uci.get('network', 'brlan', 'ports') ], [ [ 'lan2', 'pon0' ], '1', [ 'lan1', 'lan3', 'lan4' ] ],
		'every VLAN (pon0), VoIP off, LAN 2 out');
	x.br.unstage(x.br.find());
	eq(x.snapshot(), b4, 'round trip with VoIP off');
});

t('bridge: undo with VLAN filtering gives the port its VLAN profile back', () => {
	const w = bworld({ lanDev: 'br-lan.1', nets: [
		{ '.name': 'bv1', '.type': 'bridge-vlan', device: 'br-lan', vlan: '1', ports: [ 'lan1:u*', 'lan2:u*', 'lan3:u*', 'lan4:u*' ] },
		{ '.name': 'bv20', '.type': 'bridge-vlan', device: 'br-lan', vlan: '20', ports: [ 'lan4:t' ] },
		{ '.name': 'iot', '.type': 'interface', proto: 'static', device: 'br-lan.20', ipaddr: '198.51.100.129', netmask: '255.255.255.128' } ] });
	const before = w.snapshot();

	w.br.stage(w.br.candidate(), { lan: 'lan4', vid: '100' });
	eq([ w.uci.get('network', 'bv1', 'ports'), w.uci.get('network', 'bv20', 'ports') || [] ].map((l) => L.toArray(l).filter((p) => /^lan4/.test(p))), [ [], [] ], 'LAN 4 left every bridge VLAN');
	w.br.unstage(w.br.find());
	eq([ L.toArray(w.uci.get('network', 'bv1', 'ports')), L.toArray(w.uci.get('network', 'bv20', 'ports')) ],
		[ [ 'lan1:u*', 'lan2:u*', 'lan3:u*', 'lan4:u*' ], [ 'lan4:t' ] ], 'VLAN profile back');
	eq(w.uci.get('network', 'brlan', 'ports'), [ 'lan1', 'lan2', 'lan3', 'lan4' ], 'port order back');
	void before;
});

t('bridge: one set up elsewhere goes back to PPPoE on the fibre VLAN', () => {
	const w = bworld({ nets: [ { '.name': 'brx', '.type': 'device', type: 'bridge', name: 'br-x', ports: [ 'lan4', 'pon0.100' ] } ] });

	w.uci.set('network', 'wan', 'proto', 'none');
	w.uci.set('network', 'wan', 'device', 'br-x');
	w.uci.set('network', 'brlan', 'ports', [ 'lan1', 'lan2', 'lan3' ]);
	const b = w.br.find();

	eq([ b.ours, b.device ], [ false, 'br-x' ], 'found, not ours');
	w.br.unstage(b);
	eq([ w.net('wan').proto, w.net('wan').device, w.dev('br-x'), w.uci.get('network', 'brlan', 'ports') ],
		[ 'pppoe', 'pon0.100', null, [ 'lan1', 'lan2', 'lan3', 'lan4' ] ], 'PPPoE again, LAN 4 back');
});

t('bridge: the dashboard shows the bridge, not a WAN', () => {
	const { data } = bworld();
	const netcfg = { lan: { '.name': 'lan', '.type': 'interface', proto: 'static', device: 'br-lan' },
		wan: { '.name': 'wan', '.type': 'interface', proto: 'none', device: 'br-wan' },
		cfg0a: { '.name': 'cfg0a', '.type': 'device', type: 'bridge', name: 'br-wan', ports: [ 'lan4', 'pon0.100' ] } };
	const snap = data.build({ board: {}, info: {}, devices: {}, radios: [], wifaces: [], hints: {}, leases: {}, ports: [], fdb: {}, nlbw: null, ident: null, netcfg,
		ifaces: [ { interface: 'lan', up: true, device: 'br-lan', l3_device: 'br-lan', 'ipv4-address': [ { address: '198.51.100.1', mask: 25 } ], route: [] },
			{ interface: 'wan', up: true, device: 'br-wan', l3_device: 'br-wan', route: [] } ] });

	eq([ snap.wans.length, snap.uplink, snap.bridge?.iface, snap.bridge?.up, snap.bridge?.vid ], [ 0, null, 'wan', true, '100' ], 'snapshot');
	eq(data.bridgeText({ members: [ { dev: 'lan2', port: 'lan2', vid: null } ], vid: null }), 'LAN 2 ↔ Fibre (all VLANs)', 'every VLAN');
	eq(data.bridgedWan({ wan: netcfg.wan, x: Object.assign({}, netcfg.cfg0a, { ports: [ 'lan4', 'eth1' ] }) }), null, 'a bridge without the fibre is no Bridge mode');
});

t('bridge: a shared port stays in the LAN, only its Internet VLAN is bridged', () => {
	const w = bworld();
	const before = w.snapshot();

	w.br.stage(w.br.candidate(), { lan: 'lan1', vid: '100', tagged: true, voip: true });
	const v = w.dev('lan1.100');

	eq([ v.type, v.ifname, v.vid ], [ '8021q', 'lan1', '100' ], 'VLAN device on the port');
	eq([ w.dev('br-wan').ports, w.dev('br-wan').ipv6 ], [ [ 'lan1.100', 'pon0.100' ], '0' ], 'bridge of the two VLANs');
	eq(w.uci.get('network', 'brlan', 'ports'), [ 'lan1', 'lan2', 'lan3', 'lan4' ], 'LAN bridge untouched');
	eq([ w.net('wan').proto, w.net('wan').device, w.net('wan6').disabled, w.net('voip').device, w.net('voip').disabled ],
		[ 'none', 'br-wan', '1', 'pon0.200', undefined ], 'WAN bridged, wan6 off, VoIP as it was');

	const b = w.br.find();

	eq([ b.members, b.lan, b.pon, b.vid, b.ours ], [ [ { dev: 'lan1.100', port: 'lan1', vid: '100' } ], [ 'lan1' ], 'pon0.100', '100', true ], 'find()');
	eq(w.data.bridgeText(b), 'LAN 1 (VLAN 100) ↔ Fibre (VLAN 100)', 'bridgeText');
	w.br.unstage(b);
	eq(w.snapshot(), before, 'round trip');
});

t('bridge: a shared port keeps its bridge VLANs, and a VLAN device that was there before', () => {
	const w = bworld({ lanDev: 'br-lan.1', nets: [
		{ '.name': 'bv1', '.type': 'bridge-vlan', device: 'br-lan', vlan: '1', ports: [ 'lan1:u*', 'lan2:u*', 'lan3:u*', 'lan4:u*' ] },
		{ '.name': 'bv20', '.type': 'bridge-vlan', device: 'br-lan', vlan: '20', ports: [ 'lan4:t' ] },
		{ '.name': 'vd', '.type': 'device', type: '8021q', name: 'lan4.100', ifname: 'lan4', vid: '100', mtu: '1500' } ] });
	const before = w.snapshot();

	w.br.stage(w.br.candidate(), { lan: 'lan4', vid: '100', tagged: true });
	eq([ w.uci.get('network', 'bv1', 'ports').length, w.uci.get('network', 'bv20', 'ports') ], [ 4, [ 'lan4:t' ] ], 'bridge VLANs untouched');
	eq(w.confs.network.filter((x) => x.name == 'lan4.100').length, 1, 'the VLAN device is reused');
	w.br.unstage(w.br.find());
	eq(w.snapshot(), before, 'round trip');
});

t('bridge: a VLAN the LAN or another connection uses cannot be shared', () => {
	const w = bworld({ nets: [ { '.name': 'iot', '.type': 'interface', proto: 'static', device: 'br-lan.30', ipaddr: '198.51.100.129', netmask: '255.255.255.128' },
		{ '.name': 'other', '.type': 'interface', proto: 'dhcp', device: 'lan2.100' } ] });
	const c = w.br.candidate();

	eq([ w.br.check(c, 'lan4', '100'), w.br.check(c, 'lan4', '30'), w.br.check(c, 'lan4', '1'), w.br.check(c, 'lan2', '100') ],
		[ null, 'lanvlan', 'lanvlan', 'used' ], 'shared port');
	eq([ w.br.check(c, 'lan4'), w.br.check(c, 'lan2') ], [ null, null ], 'whole port');
});

t('bridge: lastPort() is true when no other LAN port has a link', () => {
	const w = bworld();
	const P = (...up) => [ 'lan1', 'lan2', 'lan3', 'lan4' ].map((p) => ({ device: p, up: up.indexOf(p) >= 0 })).concat([ { device: 'pon0', up: true } ]);

	eq([ w.br.lastPort('lan1', P('lan1')), w.br.lastPort('lan1', P('lan1', 'lan3')), w.br.lastPort('lan1', P()), w.br.lastPort('lan1', undefined) ],
		[ true, false, true, true ], 'the fibre does not count, unknown links warn');
});

t('bridge: a shared port set up by hand is recognised and undone', () => {
	const w = bworld({ nets: [ { '.name': 'vd', '.type': 'device', type: '8021q', ifname: 'lan1', vid: '100', name: 'lan1.100' },
		{ '.name': 'brw', '.type': 'device', type: 'bridge', name: 'br-wan', ipv6: '0', ports: [ 'lan1.100', 'pon0.100' ] } ] });

	w.uci.set('network', 'wan', 'proto', 'none');
	w.uci.set('network', 'wan', 'device', 'br-wan');
	const b = w.br.find();

	eq([ b.ours, b.lan, b.members[0].vid, b.vid ], [ false, [ 'lan1' ], '100', '100' ], 'found, not ours');
	w.br.unstage(b);
	eq([ w.net('wan').proto, w.net('wan').device, w.dev('br-wan'), w.dev('lan1.100'), w.uci.get('network', 'brlan', 'ports') ],
		[ 'pppoe', 'pon0.100', null, null, [ 'lan1', 'lan2', 'lan3', 'lan4' ] ], 'PPPoE again, the LAN as it was');
	eq(w.data.bridgedWan([ { '.name': 'wan', '.type': 'interface', proto: 'none', device: 'br-x' },
		{ '.type': 'device', type: '8021q', name: 'tag', ifname: 'lan2', vid: '100' },
		{ '.type': 'device', type: 'bridge', name: 'br-x', ports: [ 'tag', 'pon0.100' ] } ]).members, [ { dev: 'tag', port: 'lan2', vid: '100' } ], 'a VLAN device with a name of its own');
});

t('bridge: with a shared port the dashboard keeps the port and its devices in the LAN', () => {
	const { data } = bworld();
	const snap = data.build({ board: {}, info: {}, devices: {}, radios: [], wifaces: [], leases: {}, nlbw: null, ident: null,
		hints: { '02:00:00:00:00:05': { ipaddrs: [ '198.51.100.40' ] } }, ports: [ { device: 'lan1', role: 'lan' } ],
		fdb: { '02:00:00:00:00:05': { port: 'lan1.100', bridge: 'br-wan' } },
		netcfg: { lan: { '.name': 'lan', '.type': 'interface', proto: 'static', device: 'br-lan' },
			wan: { '.name': 'wan', '.type': 'interface', proto: 'none', device: 'br-wan' },
			vd: { '.name': 'vd', '.type': 'device', type: '8021q', ifname: 'lan1', vid: '100', name: 'lan1.100' },
			brw: { '.name': 'brw', '.type': 'device', type: 'bridge', name: 'br-wan', ports: [ 'lan1.100', 'pon0.100' ] } },
		ifaces: [ { interface: 'lan', up: true, device: 'br-lan', l3_device: 'br-lan', 'ipv4-address': [ { address: '198.51.100.1', mask: 25 } ], route: [] },
			{ interface: 'wan', up: true, device: 'br-wan', l3_device: 'br-wan', route: [] } ] });

	eq([ snap.ports[0].role, snap.clients[0]?.port, snap.bridge.lan ], [ 'lan', 'lan1', [ 'lan1' ] ], 'port, client, bridge');
});

/* the firmware's rule (g2425g.voice wan_bridge(), the one home) against
   data.js bridgeOf(): G2425G_FW names a g2425g-openwrt checkout, UCODE
   (and UCODE_HOST) the host ucode */
const BR_CASES = [
	{ w: { proto: 'none', device: 'br-wan' }, devs: [ { '.type': 'device', type: 'bridge', name: 'br-wan', ports: [ 'lan4', 'pon0.100' ] } ] },
	{ w: { proto: 'none', device: 'br-wan' }, devs: { a: { type: 'bridge', name: 'br-wan', ports: 'pon0 lan4' } } },
	{ w: { proto: 'pppoe', device: 'br-wan' }, devs: [ { type: 'bridge', name: 'br-wan', ports: [ 'lan4' ] } ] },
	{ w: { proto: 'none', device: 'br-wan' }, devs: [ { type: '8021q', name: 'br-wan' } ] },
	{ w: { proto: 'none', device: 'br-wan' }, devs: [ { '.type': 'interface', type: 'bridge', name: 'br-wan' } ] },
	{ w: { proto: 'none', device: 'pon0.100' }, devs: [] },
	{ w: { proto: 'none', device: '' }, devs: [ { type: 'bridge', name: '' } ] },
	{ w: null, devs: [] },
	{ w: { proto: 'none', device: 'br-wan' }, devs: [ { '.type': 'device', type: '8021q', name: 'lan1.100', ifname: 'lan1', vid: '100' },
		{ '.type': 'device', type: 'bridge', name: 'br-wan', ports: [ 'lan1.100', 'pon0.100' ] } ] }
];

/* cases through the firmware's g2425g.voice: expr on each case c, or null
   (said) when there is no checkout to ask */
function firmware(what, cases, expr) {
	const fw = process.env.G2425G_FW;
	const ucode = process.env.UCODE;

	if (!fw || !ucode || !fs.existsSync(path.join(fw, 'packages/g2425g-voice/files/voice.uc'))) {
		console.log(`skip ${what}: firmware cross-check (set G2425G_FW and UCODE)`);
		return null;
	}

	const cp = require('child_process');
	const tmp = fs.mkdtempSync(path.join(process.env.TMPDIR || require('os').tmpdir(), 'brx-'));

	try {
		fs.mkdirSync(path.join(tmp, 'g2425g'));
		fs.symlinkSync(path.join(fw, 'packages/g2425g-voice/files/voice.uc'), path.join(tmp, 'g2425g/voice.uc'));
		fs.writeFileSync(path.join(tmp, 'cases.json'), JSON.stringify(cases));
		fs.writeFileSync(path.join(tmp, 'x.uc'), "import * as voice from 'g2425g.voice';\nimport { readfile } from 'fs';\n" +
			`print(sprintf('%J', map(json(readfile(ARGV[0])), (c) => ${expr})));\n`);
		const lib = path.join(process.env.UCODE_HOST || path.dirname(path.dirname(ucode)), 'lib/ucode');

		return JSON.parse(cp.execFileSync(ucode, [ '-L', lib, '-L', tmp, path.join(tmp, 'x.uc'), path.join(tmp, 'cases.json') ], { encoding: 'utf8' }));
	}
	finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}

t('bridge: bridgeOf() is the firmware\'s wan_bridge()', () => {
	const { data } = bworld();
	const ui = BR_CASES.map((c) => { const b = data.bridgeOf(c.w, c.devs); return b ? { device: b.device, ports: b.ports } : null; });

	eq(ui.map((x) => !!x), [ true, true, false, false, false, false, false, false, true ], 'the UI copy');
	const out = firmware('bridge', BR_CASES, 'voice.wan_bridge(c.w, c.devs)');

	if (out) eq(ui, out, 'the same answers as the firmware');
});

/* the settings as the router leaves them when it turns passthrough on
   (g2425g-passthrough stage()) */
function pworld(o) {
	const w = bworld(o);
	const wn = w.net('wan');

	Object.assign(wn, { proto: 'pppoept', downstream: 'lan1.100' });
	w.net('wan6').disabled = '1';
	w.confs.network.push({ '.name': 'ptlan', '.type': 'interface', proto: 'none', device: 'lan1.100', trial: '1', cortex_saved: [ 'o:network/wan/proto="pppoe"' ] });
	w.uci.set('firewall', 'wanzone', 'network', [ 'wan6', 'voip' ]);
	w.confs.firewall.push({ '.name': 'pt_zone_wan', '.type': 'zone', name: 'ptwan', network: [ 'wan' ] }, { '.name': 'pt_zone_lan', '.type': 'zone', name: 'ptlan', network: [ 'ptlan' ] });
	w.uci.remove('cortex-multiwan', 'wan');
	return w;
}

t('passthrough: found in the settings, no WAN and no local network of this router', () => {
	const w = pworld();
	const p = w.data.passthroughWan(w.uci.sections('network'));

	eq([ p.iface, p.device, p.downstream, p.port, p.tag, p.vid, p.own ], [ 'wan', 'pon0.100', 'lan1.100', 'lan1', '100', '100', [ 'wan', 'wan_6', 'ptlan' ] ], 'passthroughWan');
	eq(w.data.passthroughText(p), 'Fibre (VLAN 100) → LAN 1 (VLAN 100)', 'in words');
	eq(w.wan.wans().map((x) => x['.name']), [ 'voip' ], 'out of the WAN lists');
	eq(w.set.lans().map((x) => x['.name']), [ 'lan' ], 'out of the local networks');
	eq(w.br.find(), null, 'no Bridge mode either');
	eq([ w.set.EDITABLE_PROTO.indexOf('pppoept'), w.set.PROTO_LABEL.pppoept ], [ -1, 'PPPoE passthrough' ], 'not editable, has a name');
	eq(bworld().data.passthroughWan(bworld().uci.sections('network')), null, 'a normal PPPoE WAN');
	/* still in the wan zone (set up by hand): no normal WAN either */
	w.uci.set('firewall', 'wanzone', 'network', [ 'wan', 'voip' ]);
	eq(w.wan.wans().map((x) => x['.name']), [ 'voip' ], 'in the wan zone');
	eq(Array.from(w.data.wanPorts(w.confs.network)), [ 'pon0' ], 'the fibre is the WAN port, LAN 1 is not');
});

t('passthrough: the dashboard shows it, not a WAN and not the uplink', () => {
	const w = pworld();
	const build = (up) => w.data.build({ board: {}, info: {}, devices: {}, radios: [], wifaces: [], hints: {}, leases: {}, ports: [ { device: 'lan1', role: 'lan' } ], fdb: {}, nlbw: null, ident: null,
		netcfg: Object.fromEntries(w.confs.network.map((s) => [ s['.name'], s ])),
		ifaces: [ { interface: 'lan', up: true, device: 'br-lan', l3_device: 'br-lan', 'ipv4-address': [ { address: '198.51.100.1', mask: 25 } ], route: [ { target: '0.0.0.0', mask: 0, nexthop: '198.51.100.2' } ] },
			{ interface: 'wan', up, proto: 'pppoept', device: 'pon0.100', l3_device: 'pppoe-wan', 'ipv4-address': [ { address: '203.0.113.9', mask: 32 } ], route: [ { target: '0.0.0.0', mask: 0, nexthop: '203.0.113.1' } ] },
			{ interface: 'wan_6', up, proto: 'dhcpv6', device: 'pppoe-wan', l3_device: 'pppoe-wan', route: [ { target: '::', mask: 0, nexthop: 'fe80::1' } ] },
			{ interface: 'ptlan', up: true, proto: 'none', device: 'lan1.100', l3_device: 'lan1.100', route: [] } ] });
	const s = build(true);

	eq([ s.wans.length, s.uplink.iface.interface, s.uplink.kind, s.passthrough.iface, s.passthrough.up, s.bridge, s.ports[0].role ], [ 0, 'lan', 'lan', 'wan', true, null, 'lan' ], 'snapshot');
	eq(build(false).passthrough.up, false, 'session down');
});

/* the firmware's rule (g2425g.voice wan_passthrough()) against data.js
   passthroughOf(), as for Bridge mode above */
const PT_CASES = [
	{ proto: 'pppoept', device: 'pon0.100', downstream: 'lan1.100' },
	{ proto: 'pppoept', device: 'pon0.100' },
	{ proto: 'pppoept', device: 'pon0.100', downstream: '' },
	{ proto: 'pppoept', device: 'pon0', downstream: [ 'lan1' ] },
	{ proto: 'pppoept', device: '' },
	{ proto: 'pppoept' },
	{ proto: 'pppoe', device: 'pon0.100', downstream: 'lan1.100' },
	{ proto: 'none', device: 'br-wan' },
	null
];

t('passthrough: passthroughOf() is the firmware\'s wan_passthrough()', () => {
	const { data } = bworld();
	const ui = PT_CASES.map((c) => data.passthroughOf(c));

	eq(ui.map((x) => x && x.ports), [ [ 'lan1.100', 'pon0.100' ], [ 'pon0.100' ], [ 'pon0.100' ], [ 'pon0' ], null, null, null, null, null ], 'the UI copy');
	const out = firmware('wan_passthrough', PT_CASES, 'voice.wan_passthrough(c)');

	if (out) eq(ui, out, 'the same answers as the firmware');
});

/* JioFiber (set.jioFiber()): everything from the replaced box's label MAC */
t('JioFiber: identity and connection from the label MAC', () => {
	const { set } = world([]);

	eq(set.jioFiber('not a mac'), null, 'not a MAC');
	const j = set.jioFiber(' 02:00:5E:10:20:3A ');

	eq(j.id, { serial: 'SCOM5E10203A', oui: '02005E', hwver: '0001' }, 'identity');
	eq(j.wan, { proto: 'dhcp', tagged: true, vlan: '1015', macaddr: '02:00:5e:10:20:3a', hostname: '*',
		vendorid: '02:00:5E:10:20:3A', clientid: '0102005e10203a', v6after4: true }, 'connection');
});

t('JioFiber: saved on the fibre, IPv6 after IPv4, read back as JioFiber', () => {
	const { wan, set, net, confs } = world([ { '.name': 'wan', '.type': 'interface', proto: 'pppoe', device: 'pon0.100', username: 'u', password: 'p', ipv6: 'auto' } ]);
	const j = set.jioFiber('02:00:5e:10:20:3a');

	wan.save('wan', Object.assign({ port: 'pon0', dnsmode: 'auto', dns: '', v6: true, mtu: '', name: 'wan' }, j.wan), [ 'lan1' ]);
	const w = net('wan');

	eq([ w.proto, w.device, w.hostname, w.vendorid, w.clientid, w.username ], [ 'dhcp', 'pon0.1015', '*', '02:00:5E:10:20:3A', '0102005e10203a', undefined ], 'interface');
	eq(confs.network.filter((s) => s.name == 'pon0.1015').map((s) => [ s.type, s.ifname, s.vid, s.macaddr ]), [ [ '8021q', 'pon0', '1015', '02:00:5e:10:20:3a' ] ], 'VLAN device with the MAC');
	eq([ net('wan6')?.proto, net('wan6')?.device ], [ 'dhcpv6', '@wan' ], 'DHCPv6 after IPv4');
	eq(set.jioMac({ serial: 'scom5e10203a' }, wan.read(w)), '02:00:5e:10:20:3a', 'recognised');
	eq(set.jioMac({ serial: 'ALCL00000001' }, wan.read(w)), null, 'another serial: not JioFiber');
});

/* set/networks.js on this uci: the LAN editor's fields (key -> its first
 * value and options), and save() with those values and changes */
function lanPage(dhcp) {
	const w = world([ { '.name': 'lan', '.type': 'interface', proto: 'static', device: 'br-lan', ipaddr: '192.0.2.254', netmask: '255.255.255.0' } ], null,
		[ { '.name': 'z1', '.type': 'zone', name: 'lan', network: [ 'lan' ] } ]);

	w.confs.dhcp = [ Object.assign({ '.name': 'lan', '.type': 'dhcp', interface: 'lan', start: '100', limit: '150', leasetime: '12h' }, dhcp) ];
	w.confs.system = [];

	const fields = {};
	const vals = (ch) => Object.assign(Object.fromEntries(Object.entries(fields).map(([ k, x ]) => [ k, x.v ])), ch);
	const field = (key, v, o) => { const r = { v, o: o || {}, get: () => r.v, set: (x) => { r.v = x; } }; if (key) fields[key] = r; return r; };
	let changed = () => {};
	const set = Object.assign({}, w.set, { Form: function() {
		Object.assign(this, { node: { addEventListener: (ev, fn) => { const was = changed; changed = () => { was(); fn(); }; } }, text: () => {}, head: () => {}, fold: () => {}, values: () => vals(),
			input: (k, label, v, o) => field(k, v, o), check: (k, label, v, text, o) => field(k, v, o),
			radios: (k, label, v, items, o) => field(k, v, o), select: (k, label, v, items, o) => field(k, v, o) });
	} });
	const page = new Function('view', 'dom', 'uci', 'set', 'repeater', 'data', 'vlan', 'vui', 'cui', 'L', '_', 'E', 'location',
		fs.readFileSync(path.join(RES, 'view/cortex/set/networks.js'), 'utf8'))(
		{ extend: (o) => o }, { content: () => {} }, w.uci, set, { available: () => false }, w.data, { model: () => null, LAN_BRIDGE: 'br-lan', ownBridge: () => null, addOwnBridge: () => {}, dropOwnBridge: () => {} },
		{ io: {}, remote: () => '' }, { drawer: () => {} }, Object.assign({ url: (x) => x }, L), _, () => ({}), { hostname: '', hash: '', pathname: '' });

	page.live = {};
	page.edit(w.net('lan'));

	return { fields, type: (k, x) => { fields[k].v = x; changed(); }, vals, opts: () => w.confs.dhcp[0].dhcp_option, dhcp: () => w.confs.dhcp[0], save: (ch) => page.save('lan', vals(ch)),
		bad: (ch) => { const v = vals(ch); return fields.gw.o.validate(v.gw, v); }, shown: (ch) => fields.gw.o.show(vals(ch)) };
}

t('Default Gateway: read from DHCP option 3', () => {
	const read = (o) => { const { fields } = lanPage({ dhcp_option: o }); return [ fields.gwmode.v, fields.gw.v ]; };

	eq(read(undefined), [ 'auto', '' ], 'none');
	eq(read([ '6,192.0.2.53' ]), [ 'auto', '' ], 'another option');
	eq(read('3,192.0.2.1'), [ 'manual', '192.0.2.1' ], 'a plain string');
	eq(read([ 'option:router,192.0.2.1' ]), [ 'manual', '192.0.2.1' ], 'by name');
});

t('Default Gateway: an untouched save keeps every option as it was', () => {
	for (const o of [ undefined, '3,192.0.2.1', [ 'option:router,192.0.2.1', '6,192.0.2.53', '42,192.0.2.9' ], [ '3' ], [ '3,192.0.2.1,192.0.2.2' ] ]) {
		const p = lanPage({ dhcp_option: o });

		p.save();
		eq(p.opts(), o, `untouched ${JSON.stringify(o)}`);
	}
});

t('DHCP server: written out as on, and an off one stays off', () => {
	const save = (o, ch) => { const p = lanPage(o); p.save(ch); return [ p.fields.dhcp.v, p.dhcp().dhcpv4, p.dhcp().ignore ]; };

	eq(save({}), [ 'server', 'server', undefined ], 'an older section without the option');
	eq(save({ dhcpv4: 'server' }), [ 'server', 'server', undefined ], 'on');
	eq(save({ dhcpv4: 'disabled' }), [ 'none', 'disabled', undefined ], 'off by dhcpv4, saved untouched');
	eq(save({ ignore: '1' }), [ 'none', undefined, '1' ], 'off by ignore, saved untouched');
	eq(save({ dhcpv4: 'disabled' }, { dhcp: 'server' }), [ 'none', 'server', undefined ], 'switched on');
	eq(save({ dhcpv4: 'server' }, { dhcp: 'none' }), [ 'server', 'server', '1' ], 'switched off');
});

t('Default Gateway: set, changed and back to Auto, other options kept', () => {
	const save = (o, ch) => { const p = lanPage({ dhcp_option: o }); p.save(ch); return L.toArray(p.opts()); };

	eq(save(undefined, { gwmode: 'manual', gw: '192.0.2.1' }), [ '3,192.0.2.1' ], 'set');
	eq(save([ '42,192.0.2.9', 'option:router,192.0.2.1' ], { gw: '192.0.2.2' }), [ '42,192.0.2.9', '3,192.0.2.2' ], 'changed');
	eq(save([ '3', '6,192.0.2.53' ], { gwmode: 'manual', gw: '192.0.2.1' }), [ '6,192.0.2.53', '3,192.0.2.1' ], 'a bare 3 (send none) is replaced');
	eq(save([ '3,192.0.2.1', '6,192.0.2.53' ], { gwmode: 'auto' }), [ '6,192.0.2.53' ], 'back to Auto');
	eq(save([ '3,192.0.2.1' ], { gwmode: 'auto' }), [], 'back to Auto, the only option');
	eq(save([ '33,192.0.2.7' ], { gwmode: 'manual', gw: '192.0.2.1' }), [ '33,192.0.2.7', '3,192.0.2.1' ], 'option 33 is not option 3');
});

t('Default Gateway: only an address inside the subnet', () => {
	const p = lanPage({});
	const bad = (gw, ch) => p.bad(Object.assign({ gwmode: 'manual', gw }, ch));

	eq(bad('192.0.2.1'), null, 'inside');
	eq([ bad(''), bad('router'), bad('198.51.100.1') ].every(Boolean), true, 'empty, a name, outside');
	eq([ p.shown({ gwmode: 'auto' }), p.shown({ gwmode: 'manual' }), p.shown({ gwmode: 'manual', dhcp: 'none' }) ], [ false, true, false ], 'shown');

	const q = lanPage({ dhcp_option: [ '3,198.51.100.1' ] });
	eq(q.bad(), null, 'an entry left as it was passes');
	eq(!!q.bad({ cidr: '203.0.113.1/24' }), true, 'but not on a new subnet');
});

t('a changed subnet takes the DHCP range along', () => {
	const p = lanPage({});
	const range = () => [ p.fields.start.v, p.fields.end.v ];

	for (const x of [ '203.0.113.', '203.0.113.254', '203.0.113.254/', '203.0.113.254/2' ]) { p.type('cidr', x); eq(range(), [ '192.0.2.100', '192.0.2.249' ], `typing ${x}`); }
	p.type('cidr', '203.0.113.254/24');
	eq(range(), [ '203.0.113.100', '203.0.113.249' ], 'same places');
	eq([ 'start', 'end' ].map((k) => p.fields[k].o.validate(p.fields[k].v, p.vals())), [ null, null ], 'valid');
	p.save();
	eq([ p.dhcp().start, p.dhcp().limit ], [ '100', '150' ], 'the same offsets');
	p.type('cidr', '203.0.113.1/25');
	eq(range(), [ '203.0.113.100', '203.0.113.126' ], 'a smaller subnet cuts the end');

	const q = lanPage({});
	q.type('start', '192.0.2.50'); q.type('cidr', '198.51.100.1/24');
	eq([ q.fields.start.v, q.fields.end.v ], [ '198.51.100.50', '198.51.100.249' ], 'a typed address moves too');
	q.type('start', ''); q.type('cidr', '192.0.2.1/24');
	eq([ q.fields.start.v, q.fields.end.v ], [ '', '192.0.2.249' ], 'auto stays auto');
});

/* the Bridge mode dialogs (cortex/bridgeui.js) on w: the real module with a
   form that keeps rows and values only. guarded: the port the browser is on */
function dialogs(w, guarded) {
	const E = (tag, attrs, kids) => ({ tag, attrs, kids, addEventListener(ev, fn) { this[ev] = fn; } });
	const o = { applied: 0 };

	class Form {
		constructor() { o.form = this; this.rows = []; this.node = E('div'); }
		row(key, val, r) { this.rows.push(Object.assign({ key, val }, r)); }
		select(key, label, val, choices, r) { this.row(key, val, r); }
		radios(key, label, val, choices, r) { this.row(key, val, r); }
		check(key, label, val, text, r) { this.row(key, val, r); }
		input(key, label, val, r) { this.row(key, val, r); }
		text(label, node, r) { this.row('text', undefined, r); }
		refresh() {}
		values() { return this.rows.reduce((a, r) => { if (r.key != 'text') a[r.key] = r.val; return a; }, {}); }
		set(v) { this.rows.forEach((r) => { if (r.key in v) r.val = v[r.key]; }); }
		on(r) { return !r.show || !!r.show(this.values()); }
		shown() { return this.rows.filter((r) => this.on(r)).map((r) => r.key); }
		validate() { return this.rows.every((r) => !this.on(r) || !r.validate || !r.validate(r.val, this.values())); }
	}

	const ui = { showModal: (title, nodes) => { o.go = nodes[nodes.length - 1].kids[2]; }, hideModal: () => {},
		changes: { init: () => Promise.resolve(), apply: () => { o.applied++; } } };
	const set = Object.assign({}, w.set, { Form, pending: () => Promise.resolve(0), info: () => '', status: (up, text) => text,
		table: (cols, rows) => cols.map((c) => c[1](rows[0])), box: (title, icon, body) => body });
	const data = Object.assign({}, w.data, { icon: () => '' });

	o.Form = Form;
	o.ui = new Function('baseclass', 'dom', 'uci', 'ui', 'data', 'set', 'vui', 'voice', 'bridge', 'L', 'E', '_', fs.readFileSync(path.join(RES, 'cortex/bridgeui.js'), 'utf8'))(
		{ extend: (x) => x }, { content: () => {} }, Object.assign({}, w.uci, { save: () => Promise.resolve() }), ui, data, set,
		{ wanGuard: (snap, p) => p == guarded ? 'cut off' : null }, { status: () => Promise.resolve({ cwmp: { wan_bridge: null } }) }, w.br, L, E, _);
	return o;
}

/* only LAN 1 has a cable in it */
const ONE_PORT = { ports: [ 'lan1', 'lan2', 'lan3', 'lan4' ].map((p) => ({ device: p, up: p == 'lan1' })) };
const later = [];

function ta(name, fn) {
	later.push(fn().then(() => { pass++; }, (e) => { fail++; console.log(`FAIL ${name}: ${e.message}`); }));
}

ta('bridge dialog: shares the only port in use by default, from a browser on that port', async () => {
	const w = bworld();
	const before = w.snapshot();
	const d = dialogs(w, 'lan1');

	await d.ui.turnOn(ONE_PORT);
	d.form.set({ lan: 'lan1' });
	eq([ d.form.values().use, d.form.shown() ], [ 'vlan', [ 'lan', 'use', 'vid', 'voip' ] ], 'shared, no warning');
	await d.go.click();
	eq([ d.applied, w.dev('br-wan')?.ports, w.uci.get('network', 'brlan', 'ports') ], [ 1, [ 'lan1.100', 'pon0.100' ], [ 'lan1', 'lan2', 'lan3', 'lan4' ] ], 'staged and applied');

	const row = d.ui.box(w.br.find(), ONE_PORT)[1];

	eq(row.slice(2), [ 'Shared with the LAN: the router behind dials with VLAN ID 100', 'Connected' ], 'the box');
	d.ui.undo(w.br.find());
	await d.go.click();
	eq([ d.applied, w.snapshot() ], [ 2, before ], 'undone');
});

ta('bridge dialog: the whole last port needs a confirmation, and never the browser\'s own port', async () => {
	const w = bworld();
	const d = dialogs(w, null);

	await d.ui.turnOn(ONE_PORT);
	d.form.set({ lan: 'lan1', use: 'port' });
	eq(d.form.shown(), [ 'lan', 'use', 'text', 'last', 'all', 'vid', 'voip' ], 'warning and confirmation');
	await d.go.click();
	eq([ d.applied, w.dev('br-wan') ], [ 0, null ], 'not confirmed: nothing staged');
	d.form.set({ last: true });
	await d.go.click();
	eq([ d.applied, w.dev('br-wan')?.ports, w.uci.get('network', 'brlan', 'ports') ], [ 1, [ 'lan1', 'pon0.100' ], [ 'lan2', 'lan3', 'lan4' ] ], 'confirmed');

	const x = bworld();
	const g = dialogs(x, 'lan1');

	await g.ui.turnOn(ONE_PORT);
	g.form.set({ lan: 'lan1', use: 'port', last: true });
	await g.go.click();
	eq([ g.applied, x.dev('br-wan') ], [ 0, null ], 'the port the browser is on');
	g.form.set({ lan: 'lan2' });
	eq(g.form.shown().indexOf('last'), -1, 'another port has a link: no warning');
});

ta('bridge dialog: without a VLAN on the fibre WAN the whole port is the default', async () => {
	const w = bworld();
	const d = dialogs(w, null);

	w.uci.set('network', 'wan', 'device', 'pon0');
	await d.ui.turnOn(ONE_PORT);
	eq([ d.form.values().use, d.form.values().all ], [ 'port', true ], 'whole port, every VLAN');
});

/* cortex/passthroughui.js on w: the real module over the dialogs() form, with
   a router that only answers here (nothing is sent anywhere). st: its status;
   answers: method -> its answer; without one the call changes the state as
   the router does */
function passthrough(w, st, o) {
	const d = dialogs(w, null);
	const p = Object.assign({ calls: [], reloads: 0, st, pending: 0, answers: {}, waits: 0 }, o);
	const act = {
		status: () => p.st,
		trial: () => { p.st = Object.assign({ configured: true, session: 'down' }, p.st, { configured: true, trial_left: 3600 }); return { ok: true }; },
		enable: () => { p.st = { configured: true, session: 'down', trial_left: null }; return { ok: true }; },
		confirm: () => { p.st.trial_left = null; return { ok: true }; },
		revert: () => { p.st = { configured: false, up: false }; return { ok: true }; }
	};
	const rpc = { declare: (r) => (...a) => {
		if (r.object != 'cortex.passthrough') throw new Error(`unexpected ${r.object}`);
		if (r.method != 'status') p.calls.push([ r.method, Object.fromEntries((r.params || []).map((k, i) => [ k, a[i] ]).filter(([ , v ]) => v !== undefined)) ]);
		const x = p.answers[r.method];

		return x instanceof Error ? (act[r.method](), Promise.reject(x)) : Promise.resolve(x === undefined ? act[r.method]() : x);
	} };
	const E = (tag, attrs, kids) => ({ tag, attrs, kids: [].concat(kids ?? []), dataset: {}, isConnected: true, append(k) { this.kids.push(k); }, addEventListener(ev, fn) { this[ev] = fn; } });
	const words = (n) => n == null ? '' : typeof n == 'object' ? (Array.isArray(n) ? n : [].concat(n.kids ?? [])).map(words).join('') : String(n);
	const dom = { content: (n, kids) => { n.kids = [].concat(kids); } };
	const ui = { showModal: (title, nodes) => { p.title = title; p.modal = nodes; const b = nodes[nodes.length - 1].kids; p.go = b[2]; }, hideModal: () => { p.modal = null; } };
	const set = Object.assign({}, w.set, { Form: d.Form, pending: () => Promise.resolve(p.pending), info: (x) => E('div', {}, [ x ]), status: (up, x) => E('span', { up }, [ x ]), row: (label, x) => E('div', {}, [ label ].concat(x)),
		links: (l) => { p.links = l.filter(Boolean); return ''; }, box: (title, icon, body) => E('box', {}, body) });
	const data = Object.assign({}, w.data, { icon: () => '', follow: (fn, s, o) => { p.poll = fn; p.every = s; p.feed = o.feed; } });

	p.words = words;
	p.said = () => words(p.modal);
	p.form = () => d.form;
	p.link = (name) => p.links.find((l) => l[0] == name)?.[1];
	p.ui = new Function('baseclass', 'dom', 'rpc', 'uci', 'ui', 'data', 'set', 'wan', 'voice', 'bridge', 'brui', 'net', 'L', 'E', '_', 'location', 'setTimeout', 'console',
		fs.readFileSync(path.join(RES, 'cortex/passthroughui.js'), 'utf8'))({ extend: (x) => x }, dom, rpc, w.uci, ui, data, set, w.wan,
		{ status: () => Promise.resolve(p.voice || null) }, w.br, Object.assign({}, d.ui, { warn: (x) => E('div', {}, x), closeOnly: (title, x) => { p.closed = x; } }), { here: () => () => !p.left, onLeave() {} }, L, E, _,
		{ reload: () => { p.reloads++; } }, (fn) => { p.waits++; fn(); }, { warn: () => {} });
	return p;
}

const OFF = { configured: false, up: false };

ta('passthrough: hidden without the router\'s part', async () => {
	const gone = passthrough(bworld(), OFF, { answers: { status: new Error('Object not found') } });

	eq([ await gone.ui.status(), gone.ui.candidate(null) ], [ null, null ], 'no rpcd object');
	eq(await passthrough(bworld(), { error: 'failed' }).ui.status(), null, 'the program does not run');
	eq(gone.ui.candidate(OFF), { n: 'wan', vid: '100', bridged: null }, 'with it: offered for PPPoE on the fibre');
	eq([ gone.ui.candidate({ configured: true }), gone.ui.find() ], [ null, null ], 'on already');

	const w = bworld();

	w.uci.set('network', 'wan', 'device', 'lan4');
	eq(passthrough(w, OFF).ui.candidate(OFF), null, 'the WAN on a LAN port');
	w.uci.set('network', 'wan', 'device', 'pon0.100');
	w.uci.set('network', 'wan', 'proto', 'dhcp');
	eq(passthrough(w, OFF).ui.candidate(OFF), null, 'DHCP on the fibre');
});

ta('passthrough dialog: a trial of an hour is the normal way in, and the page stages nothing', async () => {
	const w = bworld();
	const before = w.snapshot();
	const p = passthrough(w, OFF);

	await p.ui.turnOn(ONE_PORT);
	eq([ p.form().values(), p.form().shown() ], [ { lan: 'lan1', vid: '100', start: 'trial' }, [ 'lan', 'vid', 'start' ] ], 'the port with a cable, the WAN\'s VLAN, a trial');
	await p.go.click();
	eq([ p.calls, p.reloads, w.snapshot() == before ], [ [ [ 'trial', { minutes: 60, downstream: 'lan1', vlan: 100 } ] ], 1, true ], 'asked for, page loaded again, uci untouched');

	const q = passthrough(bworld(), OFF);

	await q.ui.turnOn(ONE_PORT);
	q.form().set({ start: 'keep', lan: 'lan2', vid: '7' });
	await q.go.click();
	eq(q.calls, [ [ 'enable', { downstream: 'lan2', vlan: 7 } ] ], 'without a trial');
});

ta('passthrough dialog: refuses what cannot work before the router is asked', async () => {
	const w = bworld({ nets: [ { '.name': 'iot', '.type': 'interface', proto: 'static', device: 'br-lan.30', ipaddr: '198.51.100.129', netmask: '255.255.255.128' },
		{ '.name': 'other', '.type': 'interface', proto: 'dhcp', device: 'lan2.100' } ] });
	const p = passthrough(w, OFF);

	await p.ui.turnOn(ONE_PORT);
	for (const v of [ { lan: 'lan1', vid: '30' }, { lan: 'lan2', vid: '100' }, { lan: 'lan1', vid: '' }, { lan: 'lan1', vid: '5000' }, { lan: 'lan9', vid: '100' } ]) {
		p.form().set(v);
		await p.go.click();
	}
	eq([ p.calls, p.reloads ], [ [], 0 ], 'a LAN VLAN, a used one, none, a wrong one, no such port');
	p.form().set({ lan: 'lan1', vid: '100' });
	p.pending = 2;
	await p.go.click();
	eq([ p.calls, /unsaved changes/.test(p.said()), p.go.disabled ], [ [], true, false ], 'unsaved changes');
});

ta('passthrough dialog: from Bridge mode it takes that mode\'s port', async () => {
	const w = bworld();

	w.br.stage(w.br.candidate(), { lan: 'lan1', vid: '100', tagged: true, voip: true });
	const st = { configured: false, up: false, candidate: { device: 'pon0.100', downstream: 'lan1.100' } };
	const p = passthrough(w, st, { voice: { voice: { enabled: true }, cwmp: { installed: true, mode: 'full', interface: 'wan' } } });

	await p.ui.turnOn(ONE_PORT);
	eq(p.form().values(), { start: 'trial' }, 'no port to choose');
	eq([ /TR-069 uses/.test(p.said()), /phone registers/.test(p.said()), /without a VLAN ID/.test(p.said()) ], [ true, true, false ], 'warnings');
	await p.go.click();
	eq(p.calls, [ [ 'trial', { minutes: 60 } ] ], 'the router knows the ports');

	const q = passthrough(w, Object.assign({}, st, { candidate: { device: 'pon0', downstream: 'lan4' } }));

	await q.ui.turnOn(ONE_PORT);
	eq(/without a VLAN ID/.test(q.said()), true, 'every VLAN bridged: warned');
});

ta('passthrough dialog: errors in plain words, a lost answer is looked up', async () => {
	const p = passthrough(bworld(), OFF, { answers: { trial: { error: 'nologin' } } });

	await p.ui.turnOn(ONE_PORT);
	await p.go.click();
	eq([ /has no PPPoE user name/.test(p.said()), /nologin/.test(p.said()), p.reloads, p.go.disabled ], [ true, false, 0, false ], 'known word');
	p.answers.trial = { error: 'nostate' };
	await p.go.click();
	eq([ /did not accept the changes/.test(p.said()), /nostate/.test(p.said()) ], [ true, false ], 'another word');
	/* the network reload cut the answer off, but it was done */
	p.answers.trial = new Error('timeout');
	await p.go.click();
	eq(p.reloads, 1, 'done all the same');

	const q = passthrough(bworld(), OFF, { answers: { trial: {} } });

	await q.ui.turnOn(ONE_PORT);
	await q.go.click();
	eq([ /did not answer/.test(q.said()), q.reloads, q.waits > 10 ], [ true, 0, true ], 'never done: said so after a wait');
});

const RUN = { configured: true, up: true, device: 'pon0.100', downstream: 'lan1.100', ipv6: true, session: 'up', trial_left: 3000, error: null, address: '203.0.113.9', gateway: '203.0.113.1',
	dns: [ '192.0.2.53' ], uptime: 7500, lease: { mac: '02:00:00:00:00:09', address: '203.0.113.9', expires: 90 }, prefix: '2001:db8:5:6::/64', prefix_valid: 3000,
	prefix_client: { prefix: '2001:db8:5:6::/64', ll: 'fe80::9', duid: '00030001020000000009', iaid: '00000001', renewed: 10 }, offloaded: { v4: 12, v6: 3 } };

ta('passthrough box: the state, then keep, try longer and stop', async () => {
	const w = pworld();
	const p = passthrough(w, JSON.parse(JSON.stringify(RUN)));
	const box = p.ui.box(p.ui.find(), p.st, ONE_PORT);
	const text = () => p.words(box);

	for (const x of [ 'in 50m', 'Connected · 2h 5m', '203.0.113.9 · taken by the router behind (02:00:00:00:00:09)', '2001:db8:5:6::/64 · taken by the router behind', '12 IPv4, 3 IPv6',
		'Fibre (VLAN 100) → LAN 1 (VLAN 100)', 'with VLAN ID 100' ])
		eq([ x, text().indexOf(x) >= 0 ], [ x, true ], 'shown');
	eq([ text().indexOf('00030001') < 0, p.links.map((l) => l[0]), p.every, p.feed ], [ true, [ 'Keep Passthrough', 'Try 60 More Minutes', 'Stop Passthrough' ], 10, 'passthrough' ], 'links, its feed, a poll without one');

	p.link('Try 60 More Minutes')();
	await p.go.click();
	eq([ p.calls.pop(), p.reloads ], [ [ 'trial', { minutes: 60 } ], 1 ], 'longer');
	p.link('Keep Passthrough')();
	await p.go.click();
	eq([ p.calls.pop(), p.reloads ], [ [ 'confirm', {} ], 2 ], 'kept');
	await p.poll();
	eq([ p.links.map((l) => l[0]), text().indexOf('Trial') < 0 ], [ [ 'Stop Passthrough' ], true ], 'the poll shows it');
	p.link('Stop Passthrough')();
	await p.go.click();
	eq([ p.calls.pop(), p.reloads ], [ [ 'revert', {} ], 3 ], 'stopped');
	await p.poll();
	eq(/has ended/.test(text()), true, 'ended');
	p.answers.status = new Error('gone');
	await p.poll();
	eq(/did not answer/.test(text()), true, 'no answer');
});

ta('passthrough box: a session that is down, and a router behind that took nothing', async () => {
	const p = passthrough(pworld(), null);
	const show = (x) => p.words(p.ui.box(p.ui.find(), Object.assign({}, RUN, x), ONE_PORT));

	eq(/Not connected · Login refused/.test(show({ session: 'down', up: false, error: 'AUTH_TOPEER_FAILED', address: undefined, prefix: undefined, lease: undefined })), true, 'login refused');
	eq([ /203\.0\.113\.9 · not taken/.test(show({ lease: null })), /203\.0\.113\.9 · not taken/.test(show({ lease: Object.assign({}, RUN.lease, { expires: 0 }) })) ], [ true, true ], 'no lease, or an old one');
	eq(/still has the previous/.test(show({ prefix: '2001:db8:7:8::/64' })), true, 'an old prefix');
	eq(/not taken by the router behind yet/.test(show({ prefix_client: { prefix: null } })), true, 'no prefix client');
	eq([ /IPv6 PrefixOff/.test(show({ ipv6: false, prefix: undefined })), /None from the provider/.test(show({ prefix: null })) ], [ true, true ], 'IPv6 off, none given');
	eq(/did not answer/.test(p.words(p.ui.box(p.ui.find(), null, ONE_PORT))), true, 'no answer');
});

/* the WAN list of view/cortex/set/internet.js on w: which buttons it offers
   and the rows of its WAN table. st: cortex.passthrough status or null; the
   modules it does not need here answer nothing */
function internetPage(w, st) {
	const p = passthrough(w, st);
	const none = new Proxy(function() {}, { get: (o, k) => k == Symbol.toPrimitive ? () => '' : k == Symbol.iterator ? function*() {} : k == 'then' ? undefined : none, apply: () => null });
	const E = (tag, attrs, kids) => ({ tag, attrs, kids: [].concat(kids ?? []), dataset: {}, append() {} });
	const out = {};
	const set = Object.assign({}, w.set, { status: (up, x) => x, row: () => '', check: () => '', info: (x) => x, links: () => '',
		table: (cols, rows, click) => { if (click) Object.assign(out, { rows: rows.map((r) => Object.fromEntries(cols.map((c) => [ c[0], c[1](r) ]))), click: (i) => click(rows[i]) }); else out.ports = rows.map((r) => [ r.device, cols[1][1](r) ]); return ''; },
		box: (title, icon, body, links) => { if (!title && links) out.links = links.filter(Boolean).map((l) => l[0]); return ''; } });
	const data = Object.assign({}, w.data, { icon: () => '', devStatus: () => Promise.resolve(null) });
	const mods = { view: { extend: (x) => x }, dom: { content() {} }, uci: w.uci, data, set, wan: w.wan, usbport: { away: () => [] }, wanform: { portLabel: (d) => data.portLabel(d) },
		sockets: { all: (x) => x.ports, map: () => [], glyph: () => '', state: () => '', connection: () => '' }, cells: { ip4: (k, n) => (k.live[n]?.['ipv4-address'] || [])[0]?.address, ip6: () => null, uptime: () => '', provider: () => null, peak: () => 'peak', latency: () => '1 ms' },
		wifiwan: { uplink: () => null }, repeater: { find: () => null }, bridge: w.br, brui: { box: () => { out.bridgeBox = true; } },
		ptui: Object.assign({}, p.ui, { box: () => { out.box = true; }, stop: () => { out.stop = true; } }) };
	const src = fs.readFileSync(path.join(RES, 'view/cortex/set/internet.js'), 'utf8');
	const names = Array.from(src.matchAll(/^'require (\S+?)(?: as (\w+))?';$/gm), (m) => m[2] || m[1]).filter((n) => n != 'E');
	const page = new Function(...names, 'E', 'L', '_', 'location', 'history', 'document', 'requestAnimationFrame', src)(...names.map((n) => mods[n] || (n == 'wwui' ? { clashBoxes: () => [] } : none)),
		E, Object.assign({ url: (x) => x }, L), _, { hash: '', pathname: '' }, { replaceState() {} }, {}, () => {});

	Object.assign(page, { live: { wan: { interface: 'wan', up: true, uptime: 60, 'ipv4-address': [ { address: '169.254.40.51' } ] } }, snap: { ports: [ { device: 'lan1', up: true }, { device: 'lan2', up: false }, { device: 'pon0', up: true } ] },
		pts: st, ports: [], fibre: () => '', ponIdentity: () => '', offload: () => '', wanAccess: () => '', upstream6: () => '', ispCell: () => 'isp', flow: () => '' });
	page.list();
	return out;
}

t('passthrough: the Internet page offers it only when the router has it', () => {
	eq(internetPage(bworld(), null).links, [ 'Create New', 'Bridge Mode' ], 'older firmware: the page as it was');
	eq(internetPage(bworld(), OFF).links, [ 'Create New', 'Bridge Mode', 'Passthrough' ], 'next to Bridge mode');
});

t('passthrough: the Internet page shows it as a row of its own, not a WAN to edit', () => {
	const p = internetPage(pworld(), RUN);
	const r = p.rows.find((x) => x.Name.kids[0] == 'WAN');

	eq([ p.links, p.box, p.bridgeBox ], [ [ 'Create New' ], true, undefined ], 'the box, no other mode');
	eq([ p.rows.length, r.ISP, r.Interface, r['IPv4 Address'], r['IPv6 Address'], r.Port, r['Peak Util.'], r.Latency ],
		[ 2, null, 'PPPoE passthrough', '203.0.113.9', '2001:db8:5:6::/64', 'Fibre (VLAN 100) → LAN 1 (VLAN 100)', null, null ], 'the row');
	eq(p.ports.map((x) => x[1]), [ 'Passthrough (WAN)', 'Unassigned', 'VoIP, Passthrough (WAN)' ], 'the ports');
	p.click(p.rows.indexOf(r));
	eq(p.stop, true, 'a click offers to stop it');
	eq(internetPage(pworld(), null).rows.length, 2, 'without an answer of the router');
});

/* the router's package, when the checkout has it: its methods and the words
   its errors use are known here */
ta('passthrough: the router\'s methods and error words', async () => {
	const dir = path.join(process.env.G2425G_FW || '/nonexistent', 'packages/g2425g-passthrough/files');

	if (!fs.existsSync(dir))
		return console.log('skip passthrough: package cross-check (G2425G_FW has no g2425g-passthrough)');

	const read = (f) => fs.readFileSync(path.join(dir, f), 'utf8');
	const acl = JSON.parse(read('cortex-passthrough.acl.json'))['cortex-passthrough'];
	const used = Array.from(fs.readFileSync(path.join(RES, 'cortex/passthroughui.js'), 'utf8').matchAll(/object: OBJ, method: '(\w+)'/g), (m) => m[1]);

	eq(used.sort(), acl.read.ubus['cortex.passthrough'].concat(acl.write.ubus['cortex.passthrough']).sort(), 'methods');

	const src = read('passthrough.uc') + read('g2425g-passthrough.uc');
	const said = new Set(Array.from(src.matchAll(/(?:return|error:|\?|null :) '([a-z]+)'(?=[;, }])/g), (m) => m[1]).filter((x) => /^(no|bad|lan|ex|al|shared$|used$)/.test(x) && [ 'all', 'none', 'lan' ].indexOf(x) < 0));
	const { ui } = passthrough(bworld(), OFF);

	eq(Array.from(said).filter((x) => !ui.reason(x)).sort(), [ 'badminutes', 'nostate' ], 'words without a sentence of their own');
	eq([ 'nowan', 'nologin', 'noport', 'novlan', 'shared', 'lanvlan', 'used', 'lanport', 'exists' ].filter((x) => !said.has(x)), [], 'words the router uses');
});

Promise.all(later).then(() => {
	console.log(`${pass} passed, ${fail} failed`);
	process.exit(fail ? 1 : 0);
});
