// How ports and devices are shown (cortex/data.js devName(), portLabel(),
// wayName(), plainText(), netLabel()): the names of every router model.
// node names.js path/to/data.js
'use strict';
String.prototype.format = function (...a) { let i = 0; return this.replace(/%[sd]/g, () => String(a[i++])); };
const src = require('fs').readFileSync(process.argv[2], 'utf8');
const L = { env: { resource: '/luci-static/resources' }, toArray: (v) => v == null ? [] : Array.isArray(v) ? v : String(v).split(/\s+/).filter(Boolean) };
const load = (list, wireless, ifaces) => new Function('L', 'baseclass', 'rpc', 'poll', 'uci', 'net', '_', 'E', 'document', src)(L, { extend: (o) => o },
	{ declare: ({ object, method }) => () => Promise.resolve(method == 'getWirelessDevices' ? wireless : method == 'dump' ? ifaces : object == 'uci' ? Object.fromEntries(list.map((s) => [ s['.name'], s ])) : {}) },
	{}, { get: () => null, sections: () => [] }, { old: () => null, live: () => false }, (s) => s, () => ({}), {});
const s = (type, name, o) => ({ '.type': type, '.name': name, ...o });
let bad = 0;
const eq = (a, b, w) => { if (a !== b) { bad++; console.log(`FAIL ${w}: "${a}", not "${b}"`); } };

(async () => {
	const ap = (ifname, ssid, mode = 'ap') => ({ section: ifname, ifname, config: { ssid, mode, network: [ 'lan' ] } });
	const d = load([ s('interface', 'lan', { device: 'br-lan' }), s('interface', 'wan', { device: 'pon0.4052', proto: 'pppoe' }), s('interface', 'wanb', { device: 'lan4', proto: 'pppoe' }),
		s('interface', 'second', { device: 'mv0', proto: 'pppoe' }), s('device', 'mv', { type: 'macvlan', name: 'mv0', ifname: 'lan3.20' }), s('interface', 'guest', { device: 'br-lan.30' }), s('interface', 'iot', { device: 'br-things' }),
		s('interface', 'pt', { proto: 'pppoept', device: 'pon0.100', downstream: 'lan1.4051' }), s('device', 'v', { type: '8021q', name: 'voice', ifname: 'pon0', vid: '830' }), s('interface', 'office', { proto: 'wireguard' }) ],
	{ radio0: { up: true, config: { band: '2g' }, interfaces: [ ap('phy0-ap0', 'Home'), ap('phy0-sta0', 'Upstairs', 'sta') ] }, radio1: { up: true, config: { band: '5g' }, interfaces: [ ap('phy1-ap0', 'Home'), ap('ra0') ] } },
	[ { interface: 'office', l3_device: 'office' } ]);

	eq(d.devName('phy1-ap0'), 'WiFi', 'before the WiFi networks are known');
	await d.learnNames();
	for (const [ dev, want ] of Object.entries({
		pon0: 'Fibre', 'pon0.4052': 'Fibre, VLAN 4052', voice: 'Fibre, VLAN 830', lan1: 'LAN 1', 'lan4.7': 'LAN 4, VLAN 7', 'lan1.4051': 'LAN 1 to the router behind it, VLAN 4051', wan: 'WAN',
		'br-lan': 'Home network', 'br-lan.30': 'Guest network', 'br-lan.99': 'Home network, VLAN 99', 'br-things': 'IoT network', 'br-other': 'Other network',
		'pppoe-wan': 'Internet (PPPoE over fibre)', 'pppoept-wan': 'Internet (PPPoE over fibre)', 'pppoe-wanb': 'WANB (PPPoE over LAN 4)', 'pppoe-second': 'Second (PPPoE over LAN 3)', 'pppoe-gone': 'GONE (PPPoE)', ppp0: 'Internet (PPPoE)',
		eth0: 'Ethernet', eth1: 'Ethernet 2', 'eth0.7': 'Ethernet, VLAN 7', usb0: 'USB tethering', usbwan: 'USB tethering', wwan0: 'Mobile modem',
		'phy0-ap0': 'Home (WiFi 2.4 GHz)', 'phy1-ap0': 'Home (WiFi 5 GHz)', 'phy0-sta0': 'WiFi uplink Upstairs (WiFi 2.4 GHz)', ra0: 'WiFi 5 GHz', wlan0: 'WiFi', 'phy9-ap3': 'WiFi',
		wg0: 'WireGuard VPN', wg1: 'WireGuard VPN 2', awg0: 'AmneziaWG VPN', ikev2: 'IKEv2 VPN', ipsec1: 'Site-to-Site VPN', ipsec2: 'Site-to-Site VPN 2', tailscale0: 'Tailscale', office: 'Office network', ifb4eth0: 'Smart Queues', 'ifb4pppoe-wan': 'Smart Queues', lo: 'This router', zz9: 'Another device', '': ''
	})) eq(d.devName(dev), want, `devName ${dev}`);
	eq(d.devName(null), '', 'nothing');
	eq(d.wayName('lan4'), 'Internet over LAN 4', 'a LAN socket that carries the Internet');
	eq(d.wayName('pppoe-wan'), 'Internet (PPPoE over fibre)', 'a session says it itself');
	eq(d.wayName('usbwan'), 'USB tethering', 'USB');
	eq(d.portLabel('eth1', 'wan'), 'WAN', 'the WAN socket of a router with one');
	eq(d.portLabel('lan4', 'wan'), 'LAN 4', 'a LAN socket used for the Internet keeps its name');
	eq(d.netLabel('wg0'), 'WireGuard VPN', 'a network called like its device');
	eq(d.netLabel('ikev2'), 'IKEv2 VPN', 'the IKEv2 network');
	eq(d.netLabel('lan'), 'LAN', 'networks as before');
	eq(d.netLabel('guest_wifi'), 'Guest wifi', 'a name in small letters');
	eq(d.netLabel('kidsTV'), 'kidsTV', 'a name as somebody wrote it');
	eq(d.netLabel('wan2'), 'WAN2', 'networks with a number as before');
	eq(d.plainText('Connect: pppoe-wan <--> pon0.4052, br-lan: port 1(lan1), phy1-ap0: AP-STA, ifb4pppoe-wan'),
		'Connect: Internet (PPPoE over fibre) <--> Fibre, VLAN 4052, Home network: port 1(LAN 1), Home (WiFi 5 GHz): AP-STA, Smart Queues', 'a log line');
	eq(d.plainText('wan is up, lan too; plan2 island1 stays'), 'wan is up, lan too; plan2 island1 stays', 'words stay');
	console.log(bad ? `names: ${bad} failed` : 'names: ok');
	process.exit(bad ? 1 : 0);
})();
