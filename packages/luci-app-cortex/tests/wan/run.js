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
	const vlan = { lanBridge: vreal.lanBridge }, vui = { io: { sections: uci.sections } };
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

console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
