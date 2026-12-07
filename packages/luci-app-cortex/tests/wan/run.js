#!/usr/bin/env node
/*
 * Host unit tests for cortex/wan.js read()/save() of IPv6 on WAN
 * connections: uci is an in-memory store, LuCI's baseclass and the VLAN
 * modules are stubbed; cortex/set.js's put() semantics are copied (an
 * empty value unsets). Addresses are documentation ones (RFC 3849/5737).
 *
 *   node run.js
 */
'use strict';

const fs = require('fs');
const path = require('path');

const SRC = path.join(__dirname, '../../htdocs/luci-static/resources/cortex/wan.js');
const L = { toArray: (x) => x == null || x === '' ? [] : Array.isArray(x) ? x : String(x).split(/\s+/).filter(Boolean) };

function world(sections) {
	const confs = { network: sections.map((s) => Object.assign({}, s)), firewall: [ { '.name': 'wanzone', '.type': 'zone', name: 'wan', network: [ 'wan' ] } ] };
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
	const ip2n = (ip) => /^\d+\.\d+\.\d+\.\d+$/.test(ip) ? ip.split('.').reduce((a, b) => a * 256 + +b, 0) : null;
	const set = {
		put(c, sid, o, v) {
			const empty = v == null || v === '' || (Array.isArray(v) && !v.length);

			if (empty) { if (uci.get(c, sid, o) != null) uci.unset(c, sid, o); }
			else uci.set(c, sid, o, v);
		},
		mask2bits: (m) => { const n = ip2n(m); return n == null ? (/^\d+$/.test(m) ? +m : null) : n.toString(2).replace(/0+$/, '').length; },
		bits2mask: (b) => { const n = b ? (0xffffffff << (32 - b)) >>> 0 : 0; return [ 24, 16, 8, 0 ].map((s) => (n >>> s) & 255).join('.'); },
		cidr(s) { const ip = L.toArray(s?.ipaddr)[0]; return ip ? (ip.indexOf('/') > 0 ? ip : `${ip}/${this.mask2bits(s.netmask || '255.255.255.0') ?? 24}`) : null; }
	};
	const code = fs.readFileSync(SRC, 'utf8');
	const wan = new Function('baseclass', 'uci', 'set', 'vlan', 'vui', 'L', '_', code)({ extend: (o) => o }, uci, set, {}, {}, L, (s) => s);

	return { wan, net: (sid) => find('network', sid) || null };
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

console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
