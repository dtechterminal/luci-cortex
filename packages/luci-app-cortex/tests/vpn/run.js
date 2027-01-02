#!/usr/bin/env node
/*
 * Host tests of cortex/wg.js, awg.js, ikev2.js and tailscale.js, loaded the way LuCI
 * loads them, with data.js and set.js real and the rest stubbed (uci is an
 * in-memory store). The IPv6 plan is checked against cortex-ip6share: the
 * shell is run with INCLUDE_ONLY=1 and a fake `ip`, for the same LAN
 * addresses, and both must build the same prefix and addresses.
 * Addresses are documentation ones (RFC 3849/5737).
 */
'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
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
/* a preshared key from the generatePsk stub, unlike the key pair's */
const PSK = `${'Q'.repeat(43)}=`;

/* raw RPC errors the modules log (console.warn), kept out of the output */
const warned = [];
console.warn = (e) => warned.push(e);

let pass = 0, fail = 0;
function t(name, fn) {
	return Promise.resolve().then(fn).then(() => pass++, (e) => { fail++; console.log(`FAIL ${name}: ${e.message}`); });
}
function eq(a, b, what) {
	if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${what}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`);
}

/* opts.psk: what generatePsk answers (default PSK; a function may throw);
   opts.fail: { method: Error } makes that call fail */
function world(confs, opts = {}) {
	let nid = 0;
	const calls = {};
	const find = (c, sid) => (confs[c] || []).filter((s) => s['.name'] == sid)[0];
	const uci = {
		sections: (c, ty) => (confs[c] || []).filter((s) => !ty || s['.type'] == ty),
		get: (c, sid, o) => o == null ? find(c, sid) : find(c, sid)?.[o],
		set: (c, sid, o, v) => { find(c, sid)[o] = v; },
		unset: (c, sid, o) => { delete find(c, sid)[o]; },
		add: (c, ty, name) => { const sid = name || `cfg${++nid}`; (confs[c] ||= []).push({ '.name': sid, '.type': ty }); return sid; },
		remove: (c, sid) => { confs[c] = confs[c].filter((s) => s['.name'] != sid); }
	};
	const answer = (m) => opts.fail?.[m] ? (() => { throw opts.fail[m]; })() : m == 'generateKeyPair' ? { priv: KEY, pub: KEY } :
		m == 'generatePsk' ? (typeof opts.psk == 'function' ? opts.psk() : opts.psk ?? PSK) : null;
	const rpc = { declare: (o) => () => { calls[o.method] = (calls[o.method] || 0) + 1; return Promise.resolve().then(() => answer(o.method)); } };
	const load = (f, names, ...args) => new Function(...names, fs.readFileSync(path.join(res, f), 'utf8'))(...args);
	const data = load('data.js', [ 'L', 'baseclass', 'rpc', 'poll', 'uci', '_', 'E', 'document' ], L, B, rpc, {}, uci, _, E, {});
	const set = load('set.js', [ 'L', 'baseclass', 'dom', 'uci', 'ui', 'rpc', 'data', '_', 'E' ], L, B, {}, uci, {}, rpc, data, _, E);
	const wg = load('wg.js', [ 'L', 'baseclass', 'dom', 'rpc', 'uci', 'set', 'data', '_', 'E' ], L, B, {}, rpc, uci, set, data, _, E);
	const awg = load('awg.js', [ 'L', 'baseclass', 'dom', 'rpc', 'uci', 'ui', 'set', 'cui', 'data', 'wg', '_', 'E' ], L, B, {}, rpc, uci, {}, set, {}, data, wg, _, E);
	const ts = load('tailscale.js', [ 'L', 'baseclass', 'dom', 'rpc', 'ui', 'set', 'data', '_', 'E' ], L, B, {}, rpc, {}, set, data, _, E);

	const ike = load('ikev2.js', [ 'L', 'baseclass', 'dom', 'rpc', 'uci', 'set', 'ui', 'cui', 'data', 'net', 'wg', '_', 'E' ], L, B, {}, rpc, uci, set, {}, {}, data, {}, wg, _, E);

	const site = load('ipsec.js', [ 'L', 'baseclass', 'dom', 'rpc', 'uci', 'set', 'cui', 'data', 'wg', 'ikev2', '_', 'E' ], L, B, {}, rpc, uci, set, {}, data, wg, ike, _, E);

	return { uci, data, set, wg, awg, ike, site, ts, confs, calls };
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

	/* the IKEv2 VPN (ikev2.js): what setting it up stages, and that removing it
	   leaves nothing of it */
	await t('IKEv2: set up, devices, removed', async () => {
		const w = world(base()), before = JSON.stringify(w.confs), { ike, uci, wg, data, set } = w;

		ike.st = { ports: [ 500, 4500 ] };
		ike.create();
		uci.set('network', 'ikev2', 'addresses', [ '192.168.8.1/29' ]);
		eq(uci.get('network', 'ikev2').proto, 'ikev2', 'proto');
		eq(set.VPN_PROTO.test(ike.PROTO), true, 'a VPN for the other pages');
		eq(set.lans().map((s) => s['.name']), [ 'lan' ], 'no network of its own');
		eq(set.zonesOf('ikev2').map((z) => z.name), [ 'lan' ], 'in the LAN\'s zone');
		eq(uci.sections('firewall', 'rule').filter((r) => /IKEv2/.test(r.name)).map((r) => [ r.src, r.proto, r.dest_port || '', r.target ].join()),
			[ 'wan,udp,500 4500,ACCEPT', 'wan,esp,,ACCEPT' ], 'open: key exchange and ESP');
		eq(/overlaps the VPN/.test(wg.clash('192.168.8.2/24')), true, 'another VPN cannot take its subnet');
		eq(wg.clash('192.168.8.1/29', 'ikev2'), null, 'it can keep its own');
		const ips = [];
		for (let ip; (ip = ike.nextIp()); ) {
			const sid = uci.add('network', ike.DEVICE, ike.freeSid('My Phone 1'));

			uci.set('network', sid, 'address', ip);
			uci.set('network', sid, 'cortex_v6_id', ike.nextV6Id());
			ips.push(ip);
			eq(/^ikev2_myphone1_[0-9a-f]{4}$/.test(sid), true, 'a name of its own');
		}
		eq(ips, [ 2, 3, 4, 5, 6 ].map((n) => `192.168.8.${n}`), 'addresses until the subnet is full');
		eq(uci.sections('network', ike.DEVICE).map((d) => d.cortex_v6_id), [ '1', '2', '3', '4', '5' ], 'numbers for IPv6');
		eq(ike.freeSid('\u092b\u094b\u0928').startsWith('ikev2_device_'), true, 'a name without Latin letters');
		eq(data.netLabel('ikev2'), 'IKEv2 VPN', 'its name on the pages');
		await ike.drop();
		eq(JSON.stringify(w.confs), before, 'removed: the settings are as before');
	});

	/* site-to-site tunnels (ipsec.js): what a form stages, the firewall around
	   it, and that removing leaves nothing. The two rules are also the device VPN's */
	await t('site-to-site: made, changed, removed, beside the IKEv2 VPN', async () => {
		const conf = base();

		conf.network.push({ '.name': 'shed', '.type': 'interface', proto: 'static', ipaddr: '192.168.30.1', netmask: '255.255.255.0' });
		conf.firewall.push({ '.name': 'zshed', '.type': 'zone', name: 'shed', network: [ 'shed' ] });
		const w = world(conf), before = JSON.stringify(w.confs), { ike, site, uci, wg, data, set } = w;
		const d = { ike_enc: 'aes256', esp_enc: 'aes128', ike_life: 28800, esp_life: 3600, dpd: 30, mtu: 1380 };
		const v = (o) => ({ name: 'Office <1>', enabled: true, remote: 'office.example.net', local_id: '', remote_id: '', start: '1', selectors: 'list', manual: '0', ike_enc: 'aes256', ike_hash: 'sha256',
			ike_dh: 'modp2048', esp_enc: 'aes128', esp_hash: 'sha256', esp_dh: 'modp2048', ike_life: '28800', esp_life: '3600', dpd: '30', mtu: '1380', remotes: '192.168.20.0/24, 2001:db8:20::/48', router: false, ...o });
		const ways = () => uci.sections('firewall', 'forwarding').map((f) => `${f.src}>${f.dest}`).sort();
		const rules = () => uci.sections('firewall', 'rule').filter((r) => /IKEv2/.test(r.name)).map((r) => [ r.proto, r.dest_port || '', r.enabled ?? 1 ].join());

		site.st = ike.st = { ports: [ 500, 4500 ] };
		site.stage('ipsec1', v(), '00112233445566aa', [ '192.168.1.0/24' ], d);
		eq(uci.get('network', 'ipsec1'), { '.name': 'ipsec1', '.type': 'interface', proto: 'ipsec', cortex_name: 'Office <1>', cortex_remote: 'office.example.net', cortex_key: '00112233445566aa',
			local_nets: [ '192.168.1.0/24' ], remote_nets: [ '192.168.20.0/24', '2001:db8:20::/48' ] }, 'only what is no default');
		eq(set.VPN_PROTO.test(site.PROTO), true, 'a VPN for the other pages');
		eq(set.lans().map((s) => s['.name']), [ 'lan', 'shed' ], 'no network of its own');
		eq([ set.zoneOf('ipsec1').input, set.zoneOf('ipsec1').forward, set.zoneOf('ipsec1').masq ?? '', set.zoneOf('ipsec1').mtu_fix ], [ 'REJECT', 'REJECT', '', '1' ], 'its zone');
		eq(ways(), [ 'ipsec1>lan', 'lan>ipsec1' ], 'open to the LAN, both ways');
		eq(rules(), [ 'udp,500 4500,1', 'esp,,1' ], 'open: key exchange and ESP');
		eq(/overlaps the VPN/.test(wg.clash('192.168.20.1/24')), true, 'a VPN server cannot take the other side\'s subnet');
		eq([ data.netLabel('ipsec1'), data.netLabel('ipsec2') ], [ 'Site-to-Site VPN', 'Site-to-Site VPN 2' ], 'its name on the pages');
		const no = (list, local, skip) => site.vRemote(list, local || [ '192.168.1.0/24' ], skip);
		eq([ no([ '192.168.21.0/24' ]), no([ '192.168.20.0/24' ], null, 'ipsec1') ], [ null, null ], 'networks that are free');
		eq([ no([ '192.168.1.128/25' ]), no([ '192.168.0.0/16' ]), no([ '192.168.20.9' ]), no([ '10.0.0.0/8' ], [ '10.1.0.0/16' ]), no([]), no([ 'office' ]), no([ '0.0.0.0/0' ]), no([ '10.1.0.0/33' ]) ].filter((x) => !x), [], 'networks that are not');
		site.stage('ipsec1', v({ selectors: 'pairs', manual: '1', esp_dh: 'none', dpd: '0', mtu: '1300', router: true, start: '0' }), 'aa', [ '192.168.30.0/24' ], d);
		eq(ways(), [ 'ipsec1>shed', 'shed>ipsec1' ], 'open to the other network instead');
		const n = uci.get('network', 'ipsec1');
		eq([ n.cortex_selectors, n.cortex_manual, n.cortex_esp_enc, n.cortex_esp_dh, n.cortex_dpd, n.mtu, n.cortex_start, set.zoneOf('ipsec1').input ], [ 'pairs', '1', 'aes128', 'none', '0', '1300', '0', 'ACCEPT' ], 'by hand');
		ike.create();
		site.stage('ipsec1', v({ enabled: false }), 'aa', [ '192.168.1.0/24' ], d);
		eq(rules(), [ 'udp,500 4500,1', 'esp,,1' ], 'the tunnel is off: still open for devices');
		await ike.drop();
		eq(rules(), [ 'udp,500 4500,0', 'esp,,0' ], 'nobody is left that needs them');
		await site.drop('ipsec1');
		eq(JSON.stringify(w.confs), before, 'removed: the settings are as before');
		const k = site.newKey();
		eq([ k.length, /^[A-Za-z0-9]+$/.test(k), k == site.newKey() ], [ 40, true, false ], 'a strong key');
	});

	/* earlier prefixes (#148): remember() keeps the last IP6_KEEP, newest last,
	   and writes only on a change; old_prefixes() is the rest, newest first;
	   peer_v6() is a client's /128 from the current then each earlier prefix,
	   the same address wg.js wrote into its configuration then */
	await t('earlier prefixes stay with WireGuard clients', () => {
		const { wg } = world(base());
		const dir = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'ip6share-'));
		const log = path.join(dir, 'etc/prefixes');
		const run = (script) => execFileSync('sh', [ '-c', `. "$SRC"\n${script}` ], { env: Object.assign({}, process.env, { INCLUDE_ONLY: '1', IP6PLAN: PLAN, SRC: SH, PFXLOG: log }), encoding: 'utf8' });
		const keep = +plan.IP6_KEEP;
		const pfx = (i) => `2001:db8:${i.toString(16)}:1`;

		run(`remember ${pfx(1)}`);
		const t0 = fs.statSync(log).mtimeMs;
		run(`remember ${pfx(1)}`);
		eq([ fs.readFileSync(log, 'utf8'), fs.statSync(log).mtimeMs ], [ `${pfx(1)}\n`, t0 ], 'same prefix: file untouched');
		for (let i = 2; i <= keep + 3; i++) run(`remember ${pfx(i)}`);
		const want = [];
		for (let i = 4; i <= keep + 3; i++) want.push(pfx(i));
		eq(fs.readFileSync(log, 'utf8').split('\n').filter(Boolean), want, `the last ${keep}, newest last`);
		/* a prefix that comes back moves to the end instead of twice */
		run(`remember ${pfx(5)}`);
		eq(fs.readFileSync(log, 'utf8').split('\n').filter(Boolean), want.filter((p) => p !== pfx(5)).concat(pfx(5)), 'returning prefix');
		const old = run(`old_prefixes ${pfx(5)}`).split('\n').filter(Boolean);
		eq(old, want.filter((p) => p !== pfx(5)).reverse(), 'old prefixes, newest first');
		/* junk lines are never used as a prefix */
		fs.appendFileSync(log, 'not-a-prefix\n;rm -rf /\n');
		eq(run(`old_prefixes ${pfx(5)}`).split('\n').filter(Boolean), old, 'junk skipped');
		/* the client's addresses are the ones wg.js builds from each prefix */
		for (const id of [ 1, 10, 65535 ])
			eq(run(`peer_v6 ${id} ${pfx(5)} ${old.join(' ')}`).split('\n').filter(Boolean),
				[ pfx(5) ].concat(old).map((p) => `${wg.v6addr(p, id)}/128`), `peer ${id}`);
		fs.rmSync(dir, { recursive: true });
	});

	/* netifd routes IPv6 by source ("default from <prefix>::/64"): an earlier
	   client address gets the current LAN prefix's default routes (#148),
	   found whatever way `ip` writes the prefix, and no other ones */
	await t('default routes of the LAN prefix', () => {
		const routes = [
			'default from 2001:db8:0:a0::/64 via fe80::1 dev pppoe-wan proto static metric 512 pref medium',
			'default from 2001:db8:0:a0::5 via fe80::1 dev pppoe-wan proto static metric 512 pref medium',
			'default from 2001:db8:7:7::/64 via fe80::2 dev wan2 proto static metric 10 pref medium',
			'default from 2001:db8:0:a0::/64 dev ppp1 proto static pref medium',
			'2001:db8:0:a0::/64 dev br-lan proto static metric 1024 pref medium',
			'2001:db8:0:a0::f:0:1 dev wg0 metric 1024 pref medium'
		];
		const run = (pfx) => execFileSync('sh', [ '-c', `. "$SRC"\nip() { printf '%s\\n' "$ROUTES"; }\nlan_defaults ${pfx}` ],
			{ env: Object.assign({}, process.env, { INCLUDE_ONLY: '1', IP6PLAN: PLAN, SRC: SH, ROUTES: routes.join('\n') }), encoding: 'utf8' })
			.split('\n').filter(Boolean);

		eq(run('2001:db8:0:a0'), [ 'fe80::1 pppoe-wan 512', '- ppp1 0' ], 'the LAN prefix\'s');
		eq(run('2001:db8:7:7'), [ 'fe80::2 wan2 10' ], 'another prefix');
		eq(run('2001:db8:9:9'), [], 'none');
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

	/* PresharedKey: on by default for new clients (post-quantum protection
	   of recorded traffic); an edit never makes a new one */
	const newPeer = { srv: 'wg0', ip: '192.168.7.2', a6: '', id6: null, name: 'phone' };
	const peerOf = (w, sid) => w.uci.get('network', sid);
	const confOf = (w, made) => w.wg.conf({ priv: made.priv, address: made.address, pub: KEY, psk: made.psk, host: '203.0.113.1', port: '51820' });

	await t('new client: a preshared key by default, the same in UCI and the configuration', async () => {
		const w = world(base());
		const made = await w.wg.createPeer(Object.assign({ usePsk: true, psk: '' }, newPeer));
		const s = peerOf(w, made.sid);
		const conf = confOf(w, made).split('\n');

		eq([ s['.type'], s.public_key, s.private_key, s.allowed_ips ], [ 'wireguard_wg0', KEY, KEY, [ '192.168.7.2/32' ] ], 'peer');
		eq([ w.wg.KEY.test(s.preshared_key || ''), s.preshared_key, made.psk ], [ true, PSK, PSK ], 'stored = shown');
		eq(w.calls.generatePsk, 1, 'one key asked for');
		eq(conf.indexOf(`PresharedKey = ${PSK}`) >= 0, true, 'PresharedKey line');
		eq(conf.indexOf(`PresharedKey = ${PSK}`) < conf.findIndex((l) => /^AllowedIPs = /.test(l)), true, 'before AllowedIPs');
	});

	await t('new client: a typed preshared key is kept, none asked for', async () => {
		const w = world(base());
		const made = await w.wg.createPeer(Object.assign({ usePsk: true, psk: KEY }, newPeer));

		eq([ peerOf(w, made.sid).preshared_key, made.psk, w.calls.generatePsk || 0 ], [ KEY, KEY, 0 ], 'typed key');
	});

	await t('new client with "Use a preshared key" off: none stored or shown', async () => {
		const w = world(base());
		const made = await w.wg.createPeer(Object.assign({ usePsk: false, psk: KEY }, newPeer));

		eq([ 'preshared_key' in peerOf(w, made.sid), made.psk, w.calls.generatePsk || 0 ], [ false, '', 0 ], 'no key');
		eq(/PresharedKey/.test(confOf(w, made)), false, 'no PresharedKey line');
	});

	await t('new client: a failed preshared key stops the create', async () => {
		for (const psk of [ '', 'short', () => { throw new Error('rpc'); } ]) {
			const w = world(base(), { psk });
			const before = w.wg.peers('wg0').length;
			let err = null;

			await w.wg.createPeer(Object.assign({ usePsk: true, psk: '' }, newPeer)).catch((e) => { err = e; });
			/* a rejected call gets the plain sentence too, never the raw RPC error */
			const nw = warned.length;

			eq(String(err && err.message), 'The router could not generate a preshared key.', 'error');
			if (typeof psk == 'function')
				eq(String(warned[nw - 1] && warned[nw - 1].message), 'rpc', 'raw error logged');
			eq(w.wg.peers('wg0').length, before, 'nothing staged');
		}
	});

	await t('editing a client never makes or drops a preshared key', async () => {
		const w = world(base());

		eq(await w.wg.pskFor({ psk: KEY }, false), KEY, 'kept');
		eq(await w.wg.pskFor({ psk: KEY, usePsk: false }, false), KEY, 'kept, no switch on edits');
		eq(await w.wg.pskFor({ psk: '' }, false), '', 'none stays none');
		eq(await w.wg.pskFor({ psk: '', usePsk: true }, false), '', 'none stays none, even with the switch');
		eq(w.calls.generatePsk || 0, 0, 'no key asked for');
	});

	/* the save of Settings > VPN > client (vpn.js editPeer calls wg.savePeer) */
	await t('save of a new client: a preshared key by default, the same in UCI and the configuration', async () => {
		const w = world(base());
		const r = await w.wg.savePeer(null, { server: 'wg0', addr: '', name: 'phone', usePsk: true, psk: '' }, '');
		const s = peerOf(w, r.sid);

		eq([ s['.type'], s.preshared_key, r.made.psk, r.made.srv, r.made.address ], [ 'wireguard_wg0', PSK, PSK, 'wg0', s.allowed_ips[0] ], 'created');
		eq(w.calls.generatePsk, 1, 'one key asked for');
	});

	await t('save of a new client with "Use a preshared key" off: none stored', async () => {
		const w = world(base());
		const r = await w.wg.savePeer(null, { server: 'wg0', addr: '', name: 'phone', usePsk: false, psk: '' }, '');

		eq([ 'preshared_key' in peerOf(w, r.sid), r.made.psk, w.calls.generatePsk || 0 ], [ false, '', 0 ], 'no key');
	});

	await t('save of a new client: a failed key stops it, nothing staged', async () => {
		const w = world(base(), { psk: () => { throw new Error('rpc'); } });
		const before = w.wg.peers('wg0').length;
		let err = null;

		await w.wg.savePeer(null, { server: 'wg0', addr: '', name: 'phone', usePsk: true, psk: '' }, '').catch((e) => { err = e; });
		eq([ String(err && err.message), w.wg.peers('wg0').length ], [ 'The router could not generate a preshared key.', before ], 'aborted');
	});

	await t('save of an existing client keeps its preshared key, or its lack of one', async () => {
		const w = world(base());

		w.uci.set('network', 'peer1', 'preshared_key', KEY);
		w.uci.set('network', 'peer1', 'allowed_ips', [ '192.168.7.5/32' ]);
		const p = Object.assign({}, peerOf(w, 'peer1'));
		const r = await w.wg.savePeer(p, { addr: '192.168.7.5', name: 'old', psk: KEY, usePsk: false }, '');

		eq([ r.sid, r.made, peerOf(w, 'peer1').preshared_key, peerOf(w, 'peer1').allowed_ips ], [ 'peer1', null, KEY, [ '192.168.7.5/32' ] ], 'kept');

		const w2 = world(base());
		await w2.wg.savePeer(Object.assign({}, peerOf(w2, 'peer1')), { addr: '', name: 'old', psk: '', usePsk: true }, '');
		eq([ 'preshared_key' in peerOf(w2, 'peer1'), w.calls.generatePsk || 0, w2.calls.generatePsk || 0 ], [ false, 0, 0 ], 'none stays none, no key asked for');
	});

	await t('handshake age', () => {
		const { wg } = world(base());

		eq(wg.handshake(0), 'Never', 'never');
		eq(wg.handshake(null), 'Never', 'none');
		eq(wg.handshake(Date.now() / 1000 - 30), 'just now', 'now');
		eq(/2 hours ago/.test(wg.handshake(Date.now() / 1000 - 7300)), true, 'ago');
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

	await t('Tailscale: a router without cortex-tailscale', async () => {
		/* the errors LuCI's rpc.js throws for a missing object, a missing ACL
		   and a router that did not answer */
		const err = (m) => new Error(`RPC call to cortex.tailscale/status failed with error ${m}`);
		const as = async (e) => world(base(), { fail: { status: e } }).ts.status();

		eq(await as(err('-32000: Object not found')), { missing: true }, 'no object');
		eq(await as(err('-32002: Access denied')), { missing: true }, 'no ACL');
		eq(await as(new Error('XHR request timed out')), { failed: true }, 'no answer');
		eq(await world(base()).ts.status(), {}, 'an empty answer');
	});

	console.log(`${pass} passed, ${fail} failed`);
	process.exitCode = fail ? 1 : 0;
})();
