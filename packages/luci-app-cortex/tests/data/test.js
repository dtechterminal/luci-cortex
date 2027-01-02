// Host test of the shared helpers in cortex/data.js (and the ones set.js
// re-exports): the module is loaded the way LuCI loads it, with stubs.
// node test.js path/to/data.js
'use strict';
/* LuCI's String.prototype.format, enough for %s and %d */
String.prototype.format = function (...a) { let i = 0; return this.replace(/%[sd]/g, () => String(a[i++])); };
const fs = require('fs');
/* newer versions of node have a sessionStorage too: clients of one case would stay for the next */
Object.defineProperty(globalThis, 'sessionStorage', { value: undefined, configurable: true });
const src = fs.readFileSync(process.argv[2], 'utf8');
const L = { toArray: (v) => v == null ? [] : Array.isArray(v) ? v : String(v).split(/\s+/).filter(Boolean), env: {}, resource: (x) => x };
const mod = new Function('L', 'baseclass', 'rpc', 'poll', 'uci', '_', 'E', 'document', src)(
	L, { extend: (o) => o }, { declare: () => () => Promise.resolve(null) }, {}, { get: () => null }, (s) => s, () => ({}), {});
const eq = (a, b, w) => { const x = JSON.stringify(a), y = JSON.stringify(b); if (x != y) { console.log('FAIL', w, x, '!=', y); process.exitCode = 1; } };
eq(mod.ip2n('192.0.2.1'), 3221225985, 'ip2n'); eq(mod.ip2n('256.1.1.1'), null, 'ip2n bad'); eq(mod.ip4num('10.0.0.1'), 167772161, 'alias');
/* isIp6: the strict IPv6 check (was wanform.js ip6()); isIp: IPv4 or IPv6 */
for (const a of [ '2001:db8::1', '::', '::1', 'fe80::1:2', '1:2:3:4:5:6:7:8', '::ffff:192.0.2.1', '2001:DB8::A', '1:2:3:4:5:6:7::', '::2:3:4:5:6:7:8' ])
	eq(mod.isIp6(a), true, `isIp6 ${a}`);
for (const a of [ '', null, '1::2::3', 'zzzz::1', '1:2:3:4:5:6:7', '1:2:3:4:5:6:7:8:9', ':1:2:3:4:5:6:7', '1:2:3:4:5:6:7:', '12345::1', '::ffff:256.0.0.1', '192.0.2.1', 'fe80::1%eth0', '[::1]', '2001:db8::/64' ])
	eq(mod.isIp6(a), false, `isIp6 ${a}`);
eq([ '192.0.2.1', '2001:db8::1', 'example.net', '' ].map(mod.isIp), [ true, true, false, false ], 'isIp');
eq(mod.n2ip(3221225985), '192.0.2.1', 'n2ip'); eq(mod.maskOf(24), 0xffffff00, 'mask'); eq(mod.maskOf(0), 0, 'mask0'); eq(mod.maskOf(32), 0xffffffff, 'mask32');
eq(mod.netOf('192.0.2.77', 24), mod.ip2n('192.0.2.0'), 'netOf'); eq(mod.inCidr('100.100.1.1', mod.TAILNET4), true, 'tailnet4'); eq(mod.inCidr('100.128.0.1', '100.64.0.0/10'), false, 'cgnat out');
eq(mod.isPrivate4('198.51.100.1'), false, 'public'); eq(mod.isPrivate4('172.31.1.1'), true, 'rfc1918'); eq(mod.isCGNAT('100.64.0.1'), true, 'cgnat');
eq(mod.isTailnet('fd7a:115c:a1e0::1'), true, 'tailnet6'); eq(mod.isTailnet('2001:db8::1'), false, 'not tailnet6');
eq(mod.isLinkLocal('fe80::1'), true, 'll'); eq(mod.isULA('fd00::1'), true, 'ula'); eq(mod.isULA('2001:db8::1'), false, 'not ula');
eq(mod.freqBand(2412), '2g', 'f2'); eq(mod.freqBand(5180), '5g', 'f5'); eq(mod.freqBand(5925), '5g', 'f5 top'); eq(mod.freqBand(5955), '6g', 'f6'); eq(mod.freqBand(0), null, 'f0');
eq(mod.bandOf({ '.name': 'radio1', hwmode: '11a' }), '5g', 'hwmode'); eq(mod.bandOf({ '.name': 'r', band: '2g' }), '2g', 'band');
eq(mod.block5(44, 80), [ 36, 48 ], 'b80'); eq(mod.block5(108, 160), [ 100, 128 ], 'b160'); eq(mod.block5(36, 20), [ 36, 36 ], 'b20'); eq(mod.block5(144, 160), null, 'none');
eq(mod.signalLevel(-55), { word: 'Excellent', tone: 'ok' }, 's1'); eq(mod.signalLevel(-75), { word: 'Fair', tone: 'warn' }, 's3'); eq(mod.signalLevel(-90), { word: 'Poor', tone: 'bad' }, 's4'); eq(mod.signalLevel(null), null, 'snull');
eq(mod.fibreState({ onu: { state: 'O5' }, halted: true }), 'halted', 'fs halt'); eq(mod.fibreState({ onu: { state: 'O5' } }), 'registered', 'fs reg');
eq(mod.fibreState({ sync: 'locked' }), 'signal', 'fs sig'); eq(mod.fibreState({ los: true }), 'no-light', 'fs los'); eq(mod.fibreState({ service: { phase: 'no-rxinit' }, onu: { state: 'O5' } }), 'no-rxinit', 'fs rx');
eq(mod.fibreState({}), 'starting', 'fs start'); eq(mod.fibreState(null), null, 'fs null'); eq(mod.fibreInstalled({ fibre_service: true }), true, 'fi');
eq(mod.fibreState({ service: { phase: 'halted' } }), 'halted', 'fs halt phase'); eq(mod.fibreState({ service: { phase: 'no-signal' } }), 'no-light', 'fs nosig');
eq(mod.fibreNote({ service: { phase: 'registering', last: 'arm refused: x' } }), 'arm refused: x', 'fn'); eq(mod.fibreNote({ service: { phase: 'up', last: 'registered' } }), null, 'fn up');
eq(mod.fibreNote({ service: { phase: 'starting' } }), null, 'fn none'); eq(mod.fibreNote(null), null, 'fn null'); eq(mod.fibreNote({}), null, 'fn nosvc');
eq(mod.ponDev({ netdev: 'pon1' }), 'pon1', 'pondev'); eq(mod.ponDev(null), 'pon0', 'pondev0'); eq(mod.isPon('pon0.100'), true, 'ispon');
eq(mod.isMainTable('254'), true, 'mt'); eq(mod.isMainTable(''), true, 'mt2'); eq(mod.isMainTable('100'), false, 'mt3');
eq(mod.HHMM.test('3:00'), true, 'hh1'); eq(mod.HHMM.test('24:00'), false, 'hh2'); eq(mod.vHHMM(' 03:00 '), null, 'vhh');
eq(mod.fmtCallDur(65), '1:05', 'cd'); eq(mod.fmtCallDur(3725), '1:02:05', 'cd2'); eq(mod.fmtCallDur(-3), '0:00', 'cd3');
eq(mod.phoneLabel('line0'), 'Phone port', 'p0'); eq(mod.phoneLabel('webphone'), 'Web Phone', 'pw'); eq(mod.phoneLabel('x'), 'x', 'px');
eq(mod.callIcon({ direction: 'in', answered: false }), 'phone-missed', 'ci');
eq(mod.fmtDuration(3725, { long: true }), '1h 2m 5s', 'long'); eq(mod.fmtDuration(93784, { long: true }), '1d 2h 3m 4s', 'long2'); eq(mod.fmtDuration(3725), '1h 2m', 'short');
eq(mod.portTone({ up: true, speed: null }), 'connected', 'unknown speed is not Fast Ethernet');
eq(mod.portTone({ up: false, speed: 1000 }), 'down', 'no carrier');
eq([ 100, 1000, 2500 ].map(speed => mod.portTone({ up: true, speed })), [ 'fe', 'ge', 'mg' ], 'port speed colours');
eq(mod.linkSpeed(1000), '1 GbE', 'ls'); eq(mod.linkSpeed(100), '100 Mbps', 'ls fe'); eq(mod.linkSpeed(10000), '10 GbE', 'ls 10g'); eq(mod.linkSpeed(1244), '1.244 GbE', 'ls gpon'); eq(mod.linkSpeed(2500), '2.5 GbE', 'ls 2.5g'); eq(mod.splitList([ 'a b', 'c,d' ]), [ 'a', 'b', 'c', 'd' ], 'split'); eq(mod.fmtMs(4.25), '4.3 ms', 'ms');
eq([ 7, 999, 1000, 2149, 2.5e6 ].map(mod.fmtCount), [ '7', '999', '1K', '2.1K', '2.5M' ], 'count');
eq(mod.ispLogo('24560'), 'https://static.ui.com/asn/24560_101x101.png', 'logo'); eq(mod.ispLogo(null), null, 'logo0');
eq(mod.rrdPath('h', 'eth0'), '/tmp/rrd/h/interface-eth0/if_octets.rrd', 'rrd'); eq(mod.repoUrl('#x'), 'https://github.com/dtechterminal/g2425g-openwrt#x', 'repo');
eq(mod.fmtDateTime(0, { tz: 0, format: { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' } }), '00:00', 'dt');
eq(mod.classes.length, 14, 'classes'); eq(mod.kindName('router'), 'Router', 'kind');
eq(mod.fmtKbit(50000), '50.0 Mbps', 'kbit'); eq(mod.fmtMbit(null), '-', 'mbit0');
/* ago(): the unit follows the rounded value (59.5 minutes is an hour) */
{
	const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' }), now = Date.now() / 1000;
	eq(mod.ago(now - 3580), rtf.format(-1, 'hour'), 'ago 3580 s'); eq(mod.ago(now - 3000), rtf.format(-50, 'minute'), 'ago 50 min');
	eq(mod.ago(now - 86000), rtf.format(-1, 'day'), 'ago 86000 s'); eq(mod.ago(now - 7200), rtf.format(-2, 'hour'), 'ago 2 h');
	eq(mod.ago(now - 10), 'just now', 'ago now'); eq(mod.ago(0, '-'), '-', 'ago none');
}

/* a WiFi uplink: the uplink is kind 'wifi', and the access point it joined is not a client */
{
	const radio = { name: 'radio0', band: '2.4 GHz', bandId: '2g', ifaces: [] };
	const sta = { radio, section: 'wifinet2', ifname: 'phy0-sta0', ssid: 'Upstream', mode: 'sta', sta: true, network: 'wwan', up: true, clients: [],
		link: { mac: '02:00:00:00:00:01', signal: -55 }, signal: -55, channel: 6 };
	const ap = { radio, section: 'default_radio0', ifname: 'phy0-ap0', ssid: 'Home', mode: 'ap', sta: false, network: 'lan', up: true,
		clients: [ { mac: '02:00:00:00:00:02', signal: -40 } ] };
	const snap = mod.build({ board: {}, info: {}, devices: {}, radios: [ radio ], wifaces: [ sta, ap ], hints: {}, leases: {}, ports: [], fdb: {}, nlbw: null, ident: null,
		netcfg: { wwan: { proto: 'dhcp' }, lan: { proto: 'static' } },
		ifaces: [ { interface: 'lan', up: true, device: 'br-lan', l3_device: 'br-lan', 'ipv4-address': [ { address: '192.0.2.1', mask: 24 } ], route: [] },
			{ interface: 'wwan', up: true, device: 'phy0-sta0', l3_device: 'phy0-sta0', 'ipv4-address': [ { address: '198.51.100.23', mask: 24 } ],
				route: [ { target: '0.0.0.0', mask: 0, nexthop: '198.51.100.1' } ] } ] });
	eq([ snap.uplink?.kind, snap.uplink?.wifi?.ssid, snap.uplink?.iface?.interface ], [ 'wifi', 'Upstream', 'wwan' ], 'wifi uplink');
	eq(snap.clients.map((c) => c.mac), [ '02:00:00:00:00:02' ], 'the joined access point is no client');
	eq(mod.netLabel('wwan'), 'WiFi WAN', 'wwan label');
}

/* a phone's old private addresses, a computer's unused network card, and a computer that left keep their lease: offline, not "Wired" */
{
	const radio = { name: 'radio0', band: '2.4 GHz', bandId: '2g', ifaces: [] };
	const ap = { radio, ifname: 'phy0-ap0', ssid: 'Home', mode: 'ap', sta: false, network: 'lan', up: true, clients: [ { mac: '02:00:00:00:00:01', signal: -40 } ] };
	const macs = { '02:00:00:00:00:01': 'on WiFi', '02:00:00:00:00:02': 'old address', '02:00:00:00:00:03': 'behind an access point on LAN 1',
		'02:00:00:00:00:04': 'traffic', '00:00:5E:00:53:05': 'phone', '00:00:5E:00:53:06': 'quiet printer',
		'00:00:5E:00:53:07': 'computer on LAN 1', '00:00:5E:00:53:08': 'its WiFi card, name on the lease', '00:00:5E:00:53:09': 'its WiFi card, name from its DHCP request',
		'00:00:5E:00:53:0A': 'quiet computer with another name', '00:00:5E:00:53:0B': 'device the user gave the same name',
		'00:00:5E:00:53:0C': 'computer that no longer answers', '00:00:5E:00:53:0D': 'computer that answers', '00:00:5E:00:53:0E': 'silent, but it moves traffic' };
	const names = { '00:00:5E:00:53:07': 'Desk', '00:00:5E:00:53:08': 'DESK', '00:00:5E:00:53:0A': 'Office' };
	const all = Object.keys(macs);
	const state = (fdb, late) => {
		const snap = mod.build({ late, board: {}, info: {}, devices: {}, radios: [ radio ], wifaces: [ ap ], ports: [], fdb, netcfg: { lan: { proto: 'static' } },
			hints: Object.fromEntries(all.map((m, i) => [ m, { ipaddrs: [ `192.0.2.${i + 10}` ] } ])),
			leases: { dhcp_leases: all.map((m, i) => ({ macaddr: m, ipaddr: `192.0.2.${i + 10}`, hostname: names[m], expires: 3600 })) },
			nlbw: { '02:00:00:00:00:04': { rx: 1, tx: 1, down: 800, up: 0, conns: 1 }, '02:00:00:00:00:02': { rx: 1, tx: 1, down: 0, up: 0, conns: 0 },
				'00:00:5E:00:53:0E': { rx: 1, tx: 1, down: 0, up: 80, conns: 1 } },
			ident: { clients: { '00:00:5E:00:53:05': { class: 'phone' }, '00:00:5E:00:53:06': { class: 'printer' },
				'00:00:5E:00:53:09': { name: 'Desk', name_source: 'dhcp' }, '00:00:5E:00:53:0B': { name: 'Desk', name_source: 'alias' },
				'00:00:5E:00:53:0C': { class: 'computer', silent: true }, '00:00:5E:00:53:0D': { class: 'computer', silent: false }, '00:00:5E:00:53:0E': { silent: true } } },
			ifaces: [ { interface: 'lan', up: true, device: 'br-lan', l3_device: 'br-lan', 'ipv4-address': [ { address: '192.0.2.1', mask: 24 } ], route: [] } ] });

		return all.map((m) => snap.clients.find((c) => c.mac == m)).map((c) => [ c.online, c.via != '' ]);
	};
	const on = [ true, true ], off = [ false, false ];

	const lan1 = { port: 'lan1', bridge: 'br-lan', age: 5 };

	eq(state({ '02:00:00:00:00:03': lan1, '00:00:5E:00:53:07': lan1 }), [ on, off, on, on, off, on, on, off, off, on, on, off, on, on ], 'devices that left are offline');
	eq(state({ '02:00:00:00:00:03': lan1 }), [ on, off, on, on, off, on, on, on, on, on, on, off, on, on ], 'none of a computer\'s cards seen: not called offline');
	eq(state({ '00:00:5E:00:53:0C': lan1 })[11], on, 'on a port again: online, before the router has noted it');
	eq(state({}), all.map(() => on), 'no bridge table: nobody is called offline');
	eq(state({ '02:00:00:00:00:03': lan1, '00:00:5E:00:53:07': lan1 }, true), all.map(() => on), 'before every answer is there (cortex/net.js): nobody is called offline');
}

/* the ISP's gateway on the voice VLAN is no client; a LAN with its own routing table keeps its devices */
{
	const seen = (voip, route) => mod.build({ board: {}, info: {}, devices: {}, radios: [], wifaces: [], ports: [], fdb: {}, nlbw: null, ident: null, leases: {},
		hints: { '00:00:5E:00:53:01': { ipaddrs: [ '198.51.100.1' ] }, '00:00:5E:00:53:02': { ipaddrs: [ '192.0.2.10' ] } },
		netcfg: { lan: { proto: 'static' }, voip },
		ifaces: [ { interface: 'lan', up: true, device: 'br-lan', l3_device: 'br-lan', 'ipv4-address': [ { address: '192.0.2.1', mask: 24 } ], route: [] },
			{ interface: 'voip', up: true, device: 'pon0.42', l3_device: 'pon0.42', 'ipv4-address': [ { address: '198.51.100.7', mask: 25 } ], route } ] }).clients.map((c) => c.mac);
	const pc = '00:00:5E:00:53:02', gw = '00:00:5E:00:53:01';

	eq(seen({ proto: 'dhcp', ip4table: '1042' }, [ { target: '0.0.0.0', mask: 0, nexthop: '198.51.100.1' } ]), [ pc ], 'voice VLAN by DHCP: its gateway is no client');
	eq(seen({ proto: 'static', ip4table: '1042', gateway: '198.51.100.1' }, []), [ pc ], 'voice VLAN with a static address: its gateway is no client');
	eq(seen({ proto: 'static', ip4table: '1042' }, []).sort(), [ gw, pc ], 'own table without a gateway: its devices stay listed');
}

/* cortex/set.js re-exports and its own shared rules */
if (process.argv[3]) {
	const TE = class { encode(s) { return Buffer.from(String(s)); } };
	global.TextEncoder = global.TextEncoder || TE;
	const set = new Function('L', 'baseclass', 'dom', 'uci', 'ui', 'rpc', 'data', '_', 'E', fs.readFileSync(process.argv[3], 'utf8'))(
		L, { extend: (o) => o }, {}, { sections: () => [] }, {}, { declare: () => () => Promise.resolve(null) }, mod, (s) => s, () => ({}));
	/* set.js's address helpers are data.js's */
	eq([ set.isIp6 === mod.isIp6, set.isIp === mod.isIp, set.ip2n === mod.ip2n, set.v6expand === mod.v6expand ], [ true, true, true, true ], 'set re-exports data.js address helpers');
	eq(set.IP4.source, mod.IP4.source, 'set.IP4 is data.IP4');
	for (const a of [ '192.0.2.1', '0.0.0.0', '255.255.255.255', '256.0.0.1', '01.2.3.4', '1.2.3', '', null, '2001:db8::1' ])
		eq(set.ip2n(a), mod.ip2n(a), `set.ip2n(${a})`);
	for (const n of [ 0, 3221225985, 4294967295 ]) eq(set.n2ip(n), mod.n2ip(n), `set.n2ip(${n})`);
	for (const a of [ '2001:db8::1', '::', 'fe80::1:2', '1:2:3:4:5:6:7:8', '1::2::3' ]) eq(set.v6expand(a), mod.v6expand(a), `set.v6expand(${a})`);
	for (const b of [ 0, 8, 24, 31, 32 ]) eq(set.bits2mask(b), mod.n2ip(mod.maskOf(b)), `bits2mask(${b})`);
	eq(set.isLocalProto('static'), true, 'static is local'); eq(set.isLocalProto('none'), true, 'none local'); eq(set.isLocalProto(undefined), true, 'unset local');
	eq(set.isLocalProto('pppoe'), false, 'pppoe'); eq(set.isLocalProto('amneziawg'), false, 'awg'); eq(set.isLocalProto('vxlan'), false, 'vxlan');
	eq(set.vSSID('x'.repeat(32)), null, 'ssid 32'); eq(set.vSSID('x'.repeat(33)) != null, true, 'ssid 33'); eq(set.vSSID('') != null, true, 'ssid empty');
	eq(set.vPSK('a'.repeat(64).replace(/a/g, 'f'), 'psk2'), null, 'raw psk'); eq(set.vPSK('f'.repeat(64), 'sae') != null, true, 'raw psk on sae');
	eq(set.vPSK('12345678', 'sae'), null, 'psk 8'); eq(set.vPSK('1234567', 'psk2') != null, true, 'psk 7');
	eq(set.vVlan('4094'), null, 'vid'); eq(set.vVlan('0') != null, true, 'vid0'); eq(set.vMtu(''), null, 'mtu empty'); eq(set.vMtu('9001') != null, true, 'mtu max');
	eq(set.dhcpPool(100, {}), { first: 200, size: 150, last: 349 }, 'pool'); eq(set.dhcpOpts(mod.ip2n('192.0.2.0'), '192.0.2.10', '192.0.2.19'), { start: '10', limit: '10' }, 'opts');
	eq(set.bits2mask(24), '255.255.255.0', 'bits2mask'); eq(set.bits2mask(0), '0.0.0.0', 'bits2mask0');
	eq(set.subnet.call(set, { ipaddr: '192.0.2.77', netmask: '255.255.255.0' }), '192.0.2.0/24', 'subnet');
	eq(set.nextIfName('wg', [ 'wg0', 'wg1' ]), 'wg2', 'nextIfName'); eq(set.isOpen('owe'), true, 'owe open'); eq(set.personal('sae'), true, 'sae personal');
	eq(set.enc({ encryption: 'psk2+ccmp' }), 'psk2', 'enc');
}

/* cortex/radio.js widths and cortex/chanai.js fallbacks */
/* the generation of a radio: its chip, its band, and what is switched on */
{
	const gen = (hwmodes, htmode, bandId) => mod.genName(mod.radioGen({ hwmodes, htmode, bandId }));

	eq([ gen('b/g/n', 'HT20', '2g'), gen('ac/n', 'VHT80', '5g'), gen('ac/ax/n', 'HE80', '5g'), gen('ax/b/g/n', 'HE20', '2g'), gen('ax', 'HE160', '6g'), gen('ac/ax/be/n', 'EHT80', '5g') ],
		[ 'WiFi 4', 'WiFi 5', 'WiFi 6', 'WiFi 6', 'WiFi 6E', 'WiFi 7' ], 'radio: the newest standard');
	eq([ gen('ac/ax/n', 'VHT80', '5g'), gen('ac/ax/n', 'HT40+', '5g'), gen('ac/ax/n', 'NOHT', '5g'), gen('b/g/n', 'HE20', '2g'), gen('ac/b/g/n', 'VHT20', '2g') ],
		[ 'WiFi 5', 'WiFi 4', 'Legacy', 'WiFi 4', 'WiFi 4' ], 'radio: set to an older one, or to more than the chip can do');
	eq([ gen(null, 'HE80', '5g'), gen('ac/n', undefined, '5g') ], [ null, null ], 'radio: nobody says');
	eq([ mod.fmtMimo(2, 2), mod.fmtMimo(1, 2), mod.fmtMimo(null, null), mod.fmtMimo(0, 2) ], [ '2x2', '1x2', null, null ], 'streams');

	/* the two directions of a client's link: the router sends what the client downloads */
	const gens = (sta, band) => mod.genName(mod.wifiGen({ wireless: { sta, iface: { radio: { band } } } }));
	const ax = { he: true, rate: 1200000, nss: 2, mhz: 80 }, ac = { vht: true, rate: 433000, nss: 1, mhz: 40 }, old = { rate: 6000, mhz: 20 };
	eq(mod.linkWays({ tx: ax, rx: ac }, '5 GHz'), { down: { gen: 6, streams: 2, mhz: 80 }, up: { gen: 5, streams: 1, mhz: 40 } }, 'ways: each its own');
	eq(mod.linkWays({ tx: { ht: true, rate: 130000, mcs: 15, mhz: 20 }, rx: old }, '2.4 GHz'), { down: { gen: 4, streams: 2, mhz: 20 }, up: { gen: 0, streams: 1, mhz: 20 } }, 'ways: streams of 802.11n, and before it');
	eq(mod.linkWays({ tx: { rate: 0, mhz: 20 } }, '5 GHz'), { down: null, up: null }, 'ways: nothing came yet');
	eq(mod.linkWays({ tx: { he: true, rate: 1 } }, '5 GHz').down, { gen: 6, streams: null, mhz: null }, 'ways: no number that nobody sent');
	eq([ gens({ tx: ax, rx: old }, '5 GHz'), gens({ tx: ac, rx: ax }, '6 GHz'), gens({ tx: old }, '5 GHz'), gens({}, '5 GHz'), mod.genName(mod.wifiGen({})) ], [ 'WiFi 6', 'WiFi 6E', 'Legacy', 'Legacy', 'Legacy' ], 'client: the newer of both directions');
	eq([ mod.eachWay(2, 2), mod.eachWay(2, 1), mod.eachWay(null, 1), mod.eachWay(2, null), mod.eachWay(null, undefined) ], [ '2', '2 down, 1 up', '1 up', '2 down', null ], 'each way');
}

if (process.argv[5]) {
	const B = { extend: (o) => o };
	const cui = { BAND: mod.BAND, ago: mod.ago, fmtBytes: mod.fmtBytes };
	const ch = new Function('L', 'baseclass', 'rpc', 'ui', 'cui', '_', 'E', fs.readFileSync(process.argv[5], 'utf8'))(
		L, B, { declare: () => () => Promise.resolve(null) }, {}, cui, (s) => s, () => ({}));
	const radio = new Function('L', 'baseclass', 'uci', 'rpc', 'data', 'set', 'chanai', '_', 'E', fs.readFileSync(process.argv[4], 'utf8'))(
		L, B, { sections: () => [ { '.name': 'radio0', hwmode: '11g' }, { '.name': 'radio1', hwmode: '11a' } ] }, { declare: () => () => Promise.resolve(null) }, mod, {}, ch, (s) => s, () => ({}));
	const modes = [ 'HT20', 'HT40', 'VHT20', 'VHT40', 'VHT80', 'VHT160' ];
	eq(radio.widths(modes, 'VHT80', false), [ '20', '40', '80' ], 'widths'); eq(radio.widths(modes, 'VHT160', false), [ '20', '40', '80', '160' ], 'widths keeps current');
	const ax = [ 'HT20', 'HT40', 'VHT20', 'VHT40', 'VHT80', 'HE20', 'HE40', 'HE80', 'HE160' ];
	eq([ radio.famOf(ax, 'HE80'), radio.famOf(ax, 'VHT80'), radio.famOf(ax), radio.famOf([ 'HT20' ], 'HE20') ], [ 'HE', 'VHT', 'HE', 'HT' ], 'a new width keeps the WiFi standard');
	eq([ radio.widths(ax, 'HE80', false), radio.widths(ax, 'HE80', true) ], [ [ '20', '40', '80' ], [ '20', '40', '80', '160' ] ], 'widths of a WiFi 6 radio');
	eq(radio.widths(modes, null, true), [ '20', '40', '80', '160' ], 'widths 160'); eq(radio.widths([ 'HT20', 'HT40' ], 'HT40', true), [ '20', '40' ], 'widths HT');
	eq(radio.devices().map((d) => d.band), [ '2g', '5g' ], 'devices band'); eq(radio.BAND, mod.BAND, 'radio BAND');
	/* the power: choices are saved as choices, numbers stay numbers */
	eq([ {}, { txpower: '20' }, { txpower_choice: 'medium' }, { txpower: '20', txpower_choice: 'low' }, { txpower_choice: 'x' }, { disabled: '1' } ].map(radio.presetOf),
		[ 'auto', 'custom', 'medium', 'custom', 'auto', 'off' ], 'presetOf');
	eq([ '', 'auto', 'high', '20' ].map(radio.powerOf), [ [ null, null ], [ null, null ], [ null, 'high' ], [ '20', null ] ].map(([ a, b ]) => ({ txpower: a, txpower_choice: b })), 'powerOf');
	const pw = (o) => ({ far: 6, radios: { r: { max: 27, top: 27, channel: 36, uncalibrated: false, ...o } } });
	const wrong = (d, o) => (radio.trouble({ '.name': 'r', band: '5g', ...d }, pw(o)) || '').slice(0, 22);
	eq([ wrong({}, {}), wrong({ txpower: '22' }, {}), wrong({ txpower: '20', disabled: '1' }, {}), radio.trouble({ '.name': 'r' }, {}) ], [ '', '', '', null ], 'trouble: none');
	eq(wrong({ txpower: '20' }, {}), '5 GHz WiFi is set to 2', 'trouble: a number far below Auto');
	eq(wrong({}, { max: 3, top: 3, uncalibrated: true }), '5 GHz WiFi is very wea', 'trouble: no calibration');
	eq(wrong({}, { max: 14, top: 23, channel: 149 }), '5 GHz WiFi may use at ', 'trouble: a weak channel');
	eq(ch.BAND, mod.BAND, 'chanai BAND'); eq(ch.default2g({ default_2g: [ 1, 5, 9, 13 ] }), [ 1, 5, 9, 13 ], 'default2g'); eq(ch.default2g(null), [ 1, 6, 11 ], 'default2g fallback');
	eq(ch.edge({ band_edge: null, country: 'IN' }), null, 'edge: daemon says none'); eq(ch.edge({ country: 'IN' }), 5875, 'edge: old daemon'); eq(ch.edge(null, 'IN'), 5875, 'edge: no daemon');
	eq(ch.w160Ok({ width160: { available: true } }, [ 'VHT80' ]), false, 'w160 not listed'); eq(ch.w160Ok({ width160: { available: true } }, null), true, 'w160 no htmodes');
	eq(ch.w160Ok({ width160: { available: true } }, [ 'VHT160' ]), true, 'w160'); eq(ch.fmt.ago(0), null, 'chanai ago');
}

console.log(process.exitCode ? 'FAIL cortex/data.js helpers' : 'ok   cortex/data.js helpers');
