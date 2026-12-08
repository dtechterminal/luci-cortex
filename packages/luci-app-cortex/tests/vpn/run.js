#!/usr/bin/env node
/*
 * Host tests of cortex/wg.js, awg.js and tailscale.js, loaded the way LuCI
 * loads them, with data.js and set.js real and the rest stubbed (uci is an
 * in-memory store). The IPv6 plan is checked against cortex-ip6share: the
 * shell is run with INCLUDE_ONLY=1 and a fake `ip`, for the same LAN
 * addresses, and both must build the same prefix and addresses.
 * Addresses are documentation ones (RFC 3849/5737).
 */
'use strict';

const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const pkg = path.join(__dirname, '../..');
const res = path.join(pkg, 'htdocs/luci-static/resources/cortex');
const SH = path.join(pkg, 'root/usr/sbin/cortex-ip6share');
const PLAN = path.join(pkg, 'root/usr/share/cortex/ip6plan.sh');

/* LuCI's String.prototype.format: %s, %d, and %t as seconds */
String.prototype.format = function (...a) { let i = 0; return this.replace(/%[sdt]/g, (m) => m == '%t' ? `${Math.round(a[i++])}s` : String(a[i++])); };

const L = { toArray: (v) => v == null || v === '' ? [] : Array.isArray(v) ? v : String(v).split(/\s+/).filter(Boolean), env: {}, resource: (x) => x };
const B = { extend: (o) => o };
const _ = (s) => s;
const E = () => ({});
const KEY = `${'A'.repeat(43)}=`;

let pass = 0, fail = 0;
function t(name, fn) {
	return Promise.resolve().then(fn).then(() => pass++, (e) => { fail++; console.log(`FAIL ${name}: ${e.message}`); });
}
function eq(a, b, what) {
	if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${what}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`);
}

function world(confs) {
	let nid = 0;
	const find = (c, sid) => (confs[c] || []).filter((s) => s['.name'] == sid)[0];
	const uci = {
		sections: (c, ty) => (confs[c] || []).filter((s) => !ty || s['.type'] == ty),
		get: (c, sid, o) => o == null ? find(c, sid) : find(c, sid)?.[o],
		set: (c, sid, o, v) => { find(c, sid)[o] = v; },
		unset: (c, sid, o) => { delete find(c, sid)[o]; },
		add: (c, ty, name) => { const sid = name || `cfg${++nid}`; (confs[c] ||= []).push({ '.name': sid, '.type': ty }); return sid; },
		remove: (c, sid) => { confs[c] = confs[c].filter((s) => s['.name'] != sid); }
	};
	const rpc = { declare: (o) => () => Promise.resolve(o.method == 'generateKeyPair' ? { priv: KEY, pub: KEY } : null) };
	const load = (f, names, ...args) => new Function(...names, fs.readFileSync(path.join(res, f), 'utf8'))(...args);
	const data = load('data.js', [ 'L', 'baseclass', 'rpc', 'poll', 'uci', '_', 'E', 'document' ], L, B, rpc, {}, uci, _, E, {});
	const set = load('set.js', [ 'L', 'baseclass', 'dom', 'uci', 'ui', 'rpc', 'data', '_', 'E' ], L, B, {}, uci, {}, rpc, data, _, E);
	const wg = load('wg.js', [ 'L', 'baseclass', 'dom', 'rpc', 'uci', 'set', 'data', '_', 'E' ], L, B, {}, rpc, uci, set, data, _, E);
	const awg = load('awg.js', [ 'L', 'baseclass', 'dom', 'rpc', 'uci', 'ui', 'set', 'cui', 'data', 'wg', '_', 'E' ], L, B, {}, rpc, uci, {}, set, {}, data, wg, _, E);
	const ts = load('tailscale.js', [ 'L', 'baseclass', 'dom', 'rpc', 'ui', 'set', 'data', '_', 'E' ], L, B, {}, rpc, {}, set, data, _, E);

	return { uci, data, set, wg, awg, ts, confs };
}

const base = () => ({
	network: [
		{ '.name': 'lan', '.type': 'interface', proto: 'static', ipaddr: '192.168.1.1', netmask: '255.255.255.0' },
		{ '.name': 'wan', '.type': 'interface', proto: 'dhcp' },
		{ '.name': 'wg0', '.type': 'interface', proto: 'wireguard', listen_port: '51820', addresses: [ '192.168.7.1/24' ] },
		{ '.name': 'peer1', '.type': 'wireguard_wg0', public_key: KEY },
		{ '.name': 'tun0', '.type': 'interface', proto: 'wireguard', addresses: [ '10.99.0.2/32' ] }
	],
	firewall: [
		{ '.name': 'zlan', '.type': 'zone', name: 'lan', network: [ 'lan', 'wg0' ] },
		{ '.name': 'zwan', '.type': 'zone', name: 'wan', network: [ 'wan' ] },
		{ '.name': 'r0', '.type': 'rule', name: 'Allow-WireGuard-wg0', src: 'wan', proto: 'udp', dest_port: '51820', target: 'ACCEPT' }
	]
});

/* the shell's lan_prefix and addresses for LAN addresses (in `ip` order) */
function shell(addrs, ids) {
	const script = `. "$SRC"
ip() { for a in $ADDRS; do printf '    inet6 %s/64 scope global dynamic\\n' "$a"; done; }
ifstatus() { :; }
jsonfilter() { :; }
PFX=$(lan_prefix)
echo "$PFX"
[ -n "$PFX" ] || exit 0
for id in $IDS; do wg_addr "$PFX" "$id"; echo; done
wg_gw "$PFX"`;

	return execFileSync('sh', [ '-c', script ], { env: Object.assign({}, process.env, { INCLUDE_ONLY: '1', IP6PLAN: PLAN, SRC: SH, ADDRS: addrs.join(' '), IDS: ids.join(' ') }), encoding: 'utf8' })
		.split('\n').filter((l, i, a) => i < a.length - 1);
}

/* ip6plan.sh as name=value */
const plan = {};
fs.readFileSync(PLAN, 'utf8').split('\n').forEach((l) => { const m = /^([A-Z0-9_]+)='?([^']*)'?$/.exec(l); if (m) plan[m[1]] = m[2]; });

(async () => {
	await t('the IPv6 plan: wg.js = ip6plan.sh', () => {
		const { wg } = world(base());

		eq(wg.V6_WG, plan.IP6_WG, 'V6_WG');
		eq(wg.PROTO, plan.WG_PROTO, 'PROTO');
		eq(wg.peerType('wg3'), `${plan.WG_PEER}wg3`, 'peer type');
	});

	const ids = [ 1, 9, 10, 255, 4096, 65535 ];
	for (const addrs of [ [ '2001:db8:1:2::1' ], [ '2001:db8::1' ], [ '2001:db8:0:a0::5' ], [ 'fd12:3456:789a:1::1', '2001:db8:5:6::1' ],
		[ 'fd12:3456:789a:1::1' ], [ 'fc00:1:2:3::1', 'fd1:2:3:4::1' ] ]) {
		await t(`JS and shell agree for ${addrs.join(' ')}`, () => {
			const { wg, data } = world(base());
			const pfx = wg.lanPrefix([ { interface: 'lan', 'ipv6-address': addrs.map((address) => ({ address, mask: 64 })) } ]);
			const sh = shell(addrs, ids);

			eq(pfx, sh[0], 'prefix');
			/* the shell's ULA filter is data.isULA's */
			addrs.forEach((a) => eq(new RegExp(plan.IP6_ULA, 'i').test(a), data.isULA(a), `ULA ${a}`));
			if (pfx) {
				eq(ids.map((id) => wg.v6addr(pfx, id)), sh.slice(1, 1 + ids.length), 'client addresses');
				eq(wg.gw6(pfx), sh[1 + ids.length], 'server address');
			}
		});
	}
	await t('no prefix: no addresses', () => {
		const { wg } = world(base());

		eq([ wg.lanPrefix([]), wg.v6addr('', 1), wg.gw6(''), wg.v6addr('2001:db8::', 0) ], [ '', '', '', '' ], 'empty');
	});

	await t('servers, tunnels and peers', () => {
		const { wg } = world(base());

		eq(wg.servers().map((s) => s['.name']), [ 'wg0' ], 'servers');
		eq(wg.tunnels().map((s) => s['.name']), [ 'tun0' ], 'tunnels');
		eq(wg.peers('wg0').map((p) => p['.name']), [ 'peer1' ], 'peers');
		eq(wg.isServer({ proto: 'amneziawg', listen_port: '1' }), false, 'not WireGuard');
	});

	await t('free name, port and subnet', () => {
		const { wg } = world(base());

		eq(wg.freeName(), 'wg1', 'name');
		eq(wg.freePort(), '51821', 'port');
		eq(wg.freePort('wg0'), '51820', 'port, skipping the edited server');
		eq(wg.portUsed('51820'), true, 'used');
		eq(wg.portUsed(51820, 'wg0'), false, 'own port');
		eq(wg.freeSubnet(), '192.168.8.1/24', 'subnet after the taken 192.168.7.0/24');
		eq(wg.subnetAt(wg.SUBNET_FIRST), '192.168.7.1/24', 'first subnet');
		eq(wg.clash('192.168.1.1/24') != null, true, 'LAN clash');
		eq(wg.clash('10.99.0.1/24') != null, true, 'tunnel clash');
		eq(wg.vPort('51820', 'wg0'), null, 'own port is fine');
		eq(wg.vPort('51820') != null, true, 'taken port');
		eq(wg.vPort('1-2') != null, true, 'a range');
	});

	await t('range and net', () => {
		const { wg } = world(base());

		eq(wg.range('192.0.2.77/24'), [ 3221225984, 256 ], '/24');
		eq(wg.range('192.0.2.77'), [ 3221226061, 1 ], 'bare address');
		eq(wg.range('192.0.2.77/33'), null, '/33');
		eq(wg.range('203.0.113.9/0'), [ 0, 2 ** 32 ], '/0');
		eq(wg.net('198.51.100.9/30'), '198.51.100.8/30', 'net');
	});

	await t('createServer and removeServer', async () => {
		const w = world(base());
		const sid = await w.wg.createServer({ name: 'wg1', port: '51821', addr: '192.168.8.1/24', zone: 'lan', mtu: '1400' });
		const s = w.uci.get('network', sid);
		const rule = w.wg.rule('wg1');

		eq([ sid, s.proto, s.private_key, s.listen_port, s.addresses, s.mtu ], [ 'wg1', 'wireguard', KEY, '51821', [ '192.168.8.1/24' ], '1400' ], 'interface');
		eq(w.uci.get('firewall', 'zlan', 'network'), [ 'lan', 'wg0', 'wg1' ], 'zone');
		eq([ rule.name, rule.src, rule.proto, rule.dest_port, rule.target ], [ 'Allow-WireGuard-wg1', 'wan', 'udp', '51821', 'ACCEPT' ], 'rule');
		w.wg.setPort('wg1', '51830');
		eq([ w.uci.get('network', 'wg1', 'listen_port'), w.wg.rule('wg1').dest_port ], [ '51830', '51830' ], 'port and rule');

		w.uci.add('network', w.wg.peerType('wg1'), 'p2');
		w.wg.removeServer('wg1');
		eq([ w.uci.get('network', 'wg1'), w.uci.get('network', 'p2'), w.wg.rule('wg1') ], [ undefined, undefined, undefined ], 'removed');
		eq(w.uci.get('firewall', 'zlan', 'network'), [ 'lan', 'wg0' ], 'zone after');
	});

	await t('handshake age', () => {
		const { wg } = world(base());

		eq(wg.handshake(0), 'Never', 'never');
		eq(wg.handshake(null), 'Never', 'none');
		eq(/^[0-9]+s ago$/.test(wg.handshake(Date.now() / 1000 - 30)), true, 'ago');
	});

	await t('AmneziaWG names: the router\'s rule, and a zone name\'s length', () => {
		const { awg } = world(base());

		eq(awg.freeName(), 'awg0', 'free name');
		eq(awg.vName('awg0'), null, 'good');
		eq(awg.vName('aWG0') != null, true, 'a capital after the first letter');
		eq(awg.vName('0awg') != null, true, 'a digit first');
		eq(awg.vName('abcdefghijk'), null, '11 characters');
		eq(awg.vName('abcdefghijkl') != null, true, '12 characters');
		eq(awg.vName('wg0') != null, true, 'taken');
		awg.st = { name_re: '^x$' };
		eq(awg.vName('awg0') != null, true, 'the router\'s rule wins');
	});

	await t('Tailscale: device and format fallbacks', () => {
		const { ts } = world(base());

		eq([ ts.isDev('tailscale0'), ts.isDev('wg0'), ts.isDev(undefined) ], [ true, false, false ], 'isDev');
		eq([ ts.fmt('hostname').test('router-1'), ts.fmt('hostname').test('-x'), ts.fmt('hostname').test('x-') ], [ true, false, false ], 'host name');
		eq([ ts.fmt('auth_key').test('tskey-auth-k1'), ts.fmt('auth_key').test('key') ], [ true, false ], 'auth key');
		eq([ ts.fmt('route').test('192.0.2.0/24'), ts.fmt('route').test('2001:db8::/48'), ts.fmt('route').test('192.0.2.0') ], [ true, true, false ], 'route');
		ts.s = { formats: { hostname: '^r$' } };
		eq(ts.fmt('hostname').test('router-1'), false, 'the router\'s format wins');
	});

	console.log(`${pass} passed, ${fail} failed`);
	process.exitCode = fail ? 1 : 0;
})();
