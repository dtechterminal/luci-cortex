/*
 * The routers the pages are tried with: what each one answers, by ubus object
 * and method. Made up: documentation addresses, no real line or account.
 * The names of ports and devices are the real ones of each model.
 */
const PC = '02:00:5E:00:00:10', TV = '02:00:5E:00:00:11', NAS = '02:00:5E:00:00:12', PHONE = '02:00:5E:00:00:13', TAB = '02:00:5E:00:00:14';
const GIB = 2 ** 30, MIB = 2 ** 20;
const NOW = () => Math.floor(Date.now() / 1000);

/* a device as cortex.tailscale status sends it */
export const tsPeer = (name, os, n, o) => ({ id: `n${n}`, name, host: name, dns: `${name}.example.net`, ips: [ `198.51.100.${n}`, `2001:db8:7::${n}` ], os, online: true, exit_node: false, exit_node_option: false, last_seen: '', rx: n * 3e6, tx: n * 4e5, relay: 'par', direct: null, ...o });

/* uplink: how this one reaches the Internet; ax: its radios are WiFi 6, the others' WiFi 4 and WiFi 5 */
export const ROUTERS = {
	g2425g: { board: 'nokia,g-2425g', model: 'Nokia G-2425G', ports: [ 'lan1', 'lan2', 'lan3', 'lan4' ], pon: true, phone: true, uplink: 'fibre', usb: true, wg: true, ike: true, sites: true, crypt: 'used', port: 'hub', uncounted: 'some', optics: 'ux3320' },
	mt41p: { board: 'gxgroup,mt41p', model: 'GX Group MT41P', ports: [ 'lan1', 'lan2', 'lan3', 'lan4' ], uplink: 'port', wg: true, ike: 'shared', uncounted: 'all', ax: true },
	h660: { board: 'dasan,h660gm-a-airtel', model: 'DASAN H660GM-A', ports: [ 'lan1', 'lan2', 'lan3', 'lan4' ], uplink: 'dhcp', ike: 'new', crypt: 'new', port: 'stick', uncounted: 'some' },
	rh821: { board: 'richerlink,rh821gwv-dg', model: 'Richerlink RH821GWV-DG', ports: [ 'lan1', 'lan2' ], pon: true, uplink: 'passthrough', uncounted: 'some', optics: 'en7571', port: 'phone' }
};

const sec = (type, name, o) => ({ '.type': type, '.name': name, '.anonymous': false, ...o });
const conf = (...list) => ({ values: Object.fromEntries(list.map((s, i) => [ s['.name'], { '.index': i, ...s } ])) });

/* encrypted USB drives; the password of each is 'correct horse'. A job is over at the second look */
function cryptdrives(kind) {
	if (!kind) return { 'cortex.crypt.status': null };

	const U = (n) => `00000000-0000-4000-8000-00000000000${n}`, two = { pw_min: 12, pw_max: 128, name_max: 16, name_re: '^[A-Za-z0-9][A-Za-z0-9 _-]*$' };
	const st = { available: true, ...two, job: null, drives: kind == 'new' ? [] : [
		{ uuid: U(1), name: 'Backup', device: 'sdb', size: 500e9, version: 2, open: true, volume: '/dev/dm-0', mount: '/mnt/dm-0', remembered: true, listed: true },
		{ uuid: U(2), name: 'Papers', device: 'sdc', size: 32e9, version: 2, open: false, volume: null, mount: null, remembered: false, listed: true },
		{ uuid: U(3), name: 'Travel', device: null, open: false, volume: null, mount: null, remembered: false, listed: true } ],
	disks: [ { device: 'sda', size: 64 * GIB, model: 'Example Flash', encrypted: false, system: false, mounts: [ '/dev/sda1' ] },
		...kind == 'new' ? [] : [ { device: 'sdc', size: 32e9, model: 'Example Mini', encrypted: true, system: false, mounts: [] }, { device: 'sdd', size: 16e9, model: 'Example Apps', encrypted: false, system: true, mounts: [ '/dev/sdd1' ] } ] ] };
	let looks = 0, end = null;
	const drive = (a) => st.drives.find((d) => d.uuid == a.uuid);
	const job = (what, fn) => (a) => {
		st.job = null; looks = 0;
		end = () => {
			const error = 'password' in a && what != 'encrypt' && (what != 'auto' || a.on) && a.password != 'correct horse' ? 'wrong' : fn(a) ?? null;
			st.job = { what, uuid: a.uuid, device: a.device, name: a.name, state: error ? 'failed' : 'done', error };
		};
		st.job = { what, uuid: a.uuid, device: a.device, name: a.name, state: 'running' };
		return { ok: true };
	};
	const open = (d, on) => { Object.assign(d, { open: on, volume: on ? '/dev/dm-1' : null, mount: on ? '/mnt/dm-1' : null }); };

	return {
		'cortex.crypt.status': () => { if (end && ++looks > 1) { end(); end = null; } return st; },
		'cortex.crypt.encrypt': job('encrypt', (a) => { st.drives.push({ uuid: U(4), name: a.name, device: a.device, size: +a.size, version: 2, remembered: a.auto, listed: true }); open(st.drives.at(-1), true); st.disks.shift(); }),
		'cortex.crypt.unlock': job('unlock', (a) => { open(drive(a), true); drive(a).remembered ||= a.auto; }),
		'cortex.crypt.lock': job('lock', (a) => open(drive(a), false)),
		'cortex.crypt.password': job('password', () => null),
		'cortex.crypt.auto': job('auto', (a) => { drive(a).remembered = a.on; }),
		'cortex.crypt.forget': job('forget', (a) => { st.drives = st.drives.filter((d) => d != drive(a)); })
	};
}

/* what is in the USB port (cortex.usb). A job is over at the second look */
export function usbport(kind) {
	const dev = (id, name, kind, offers, use, o) => ({ id, name, kind, apple: false, offers, use, chosen: false, online: use == 'internet', link: use == 'internet', left: [], disks: [], ...o });
	const both = [ 'internet', 'storage' ];
	const st = { port: true, uses: both, wan: 'usb', job: null, devices: {
		none: [],
		stick: [ dev('1-1/2', 'Example Flash', 'drive', [ 'storage' ], 'storage', { disks: [ '/dev/sda', '/dev/sda1' ] }) ],
		phone: [ dev('1-1/3', 'Example Phone 9', 'phone', both, 'internet') ],
		hub: [ dev('1-1.1/4', 'Example Phone 9', 'phone', both, 'internet'), dev('1-1.2/5', 'Example Flash', 'drive', [ 'storage' ], 'storage', { disks: [ '/dev/sda', '/dev/sda1' ] }),
			dev('1-1.3/6', 'Example Disk', 'drive', [ 'storage' ], 'storage', { disks: [ '/dev/sdb' ] }), dev('1-1.4/7', 'Example Mini', 'drive', [ 'storage' ], 'storage', { disks: [ '/dev/sdc' ] }) ]
	}[kind] };
	let looks = 0, end = null;

	return {
		'cortex.usb.status': () => { if (end && ++looks > 1) { end(); end = null; } return st; },
		'cortex.usb.use': (a) => {
			const d = st.devices.find((x) => x.id == a.id);
			looks = 0;
			st.job = { what: 'use', id: a.id, use: a.use, state: 'running' };
			end = () => {
				const error = !d ? 'gone' : st.held ? 'busy' : null;
				if (!error) { const net = a.use == 'internet'; Object.assign(d, { use: a.use, chosen: true, online: net, link: net, left: [], disks: net ? [] : [ '/dev/sda1' ] }); }
				st.job = { ...st.job, state: error ? 'failed' : 'done', error };
			};
			return { ok: true };
		}
	};
}

export function router(id) {
	const R = ROUTERS[id], voip = R.uplink == 'fibre';
	const wanDev = { fibre: 'pon0.4052', port: 'lan4', dhcp: 'lan4', passthrough: 'pon0.4052' }[R.uplink];
	const l3 = { fibre: 'pppoe-wan', port: 'pppoe-wan', dhcp: 'lan4', passthrough: 'pppoept-wan' }[R.uplink];
	const lanPorts = R.ports.filter((p) => p != wanDev);
	const gate = [ { target: '0.0.0.0', mask: 0, nexthop: '203.0.113.1', source: '203.0.113.20/32' } ];

	const wg = R.wg ? [ sec('interface', 'wg0', { proto: 'wireguard', private_key: 'x', listen_port: '51820', addresses: [ '198.51.100.1/24' ] }),
		sec('wireguard_wg0', 'peer1', { description: 'Phone', public_key: 'AAAA', allowed_ips: [ '198.51.100.2/32' ] }) ] : [];
	const made = {};	// IKEv2 profiles that wait for their download
	const crypt = cryptdrives(R.crypt);
	const ikeUp = R.ike && R.ike != 'new';
	const ike = ikeUp ? [ sec('interface', 'ikev2', { proto: 'ikev2', addresses: [ '198.51.100.129/25' ], cortex_ip6share: '1', ...R.ike == 'shared' ? {} : { cortex_endpoint: 'home.example.net' } }),
		sec('ikev2_ikev2', 'ikev2_phone_0a1b', { description: 'Phone', type: 'apple', address: '198.51.100.130', cortex_v6_id: '1' }),
		sec('ikev2_ikev2', 'ikev2_laptop_2c3d', { description: 'Laptop', type: 'windows', address: '198.51.100.131', cortex_v6_id: '2' }) ] : [];
	/* site-to-site tunnels with IPsec: one that is up, one with another key, one that waits */
	const site = (n, o) => sec('interface', `ipsec${n}`, { proto: 'ipsec', cortex_key: '00112233445566aa', local_nets: [ '192.0.2.0/24' ], ...o });
	const sites = R.sites ? [ site(1, { cortex_name: 'Office', cortex_remote: 'office.example.net', remote_nets: [ '203.0.113.128/26', '2001:db8:20::/48' ] }),
		site(2, { cortex_name: '<b>Shop</b>', cortex_remote: '203.0.113.90', remote_nets: [ '203.0.113.192/27' ], cortex_manual: '1', cortex_ike_enc: 'aes256', cortex_ike_hash: 'sha256', cortex_ike_dh: 'modp2048', cortex_esp_enc: 'aes256gcm16', cortex_esp_hash: 'sha256', cortex_esp_dh: 'none' }),
		site(3, { cortex_name: 'Farm', cortex_remote_id: 'farm', remote_nets: [ '203.0.113.224/27' ] }) ] : [];
	const ipsec = { chip: R.board == 'gxgroup,mt41p' ? null : { name: 'EIP-93', esp: [ [ 'aes128', 'sha256' ], [ 'aes256', 'sha256' ] ] },
		enc: [ [ 'aes128', 'AES-128' ], [ 'aes256', 'AES-256' ], [ 'aes128gcm16', 'AES-128-GCM' ], [ 'aes256gcm16', 'AES-256-GCM' ] ], hash: [ [ 'sha256', 'SHA-256' ], [ 'sha384', 'SHA-384' ], [ 'sha512', 'SHA-512' ] ],
		dh: [ [ 'modp2048', '14 (2048 bit)' ], [ 'modp3072', '15 (3072 bit)' ], [ 'ecp256', '19 (ECP 256)' ], [ 'x25519', '31 (Curve25519)' ] ],
		defaults: { ike_enc: 'aes256', ike_hash: 'sha256', ike_dh: 'modp2048', esp_enc: 'aes128', esp_hash: 'sha256', esp_dh: 'modp2048', ike_life: 28800, esp_life: 3600, dpd: 30, mtu: 1380 },
		max: 16, id_re: '^[A-Za-z0-9._@:-]+$', id_max: 128, key_re: '^[!-~]([ -~]*[!-~])?$', key_min: 8, key_max: 128, life: [ 300, 86400 ], dpd: [ 5, 3600 ], mtu: [ 1280, 1438 ] };
	const network = conf(
		...sites,
		sec('interface', 'loopback', { device: 'lo', proto: 'static', ipaddr: '127.0.0.1' }),
		sec('globals', 'globals', { ula_prefix: 'fd00:db8::/48' }),
		sec('device', 'brlan', { name: 'br-lan', type: 'bridge', ports: lanPorts }),
		sec('interface', 'lan', { device: 'br-lan', proto: 'static', ipaddr: '192.0.2.1', netmask: '255.255.255.0', ip6assign: '64' }),
		sec('interface', 'guest', { device: 'br-guest', proto: 'static', ipaddr: '198.51.100.129', netmask: '255.255.255.128' }),
		sec('device', 'brguest', { name: 'br-guest', type: 'bridge' }),
		sec('interface', 'wan', R.uplink == 'dhcp' ? { device: wanDev, proto: 'dhcp' } : R.uplink == 'passthrough' ? { device: wanDev, proto: 'pppoept', downstream: 'lan1.4051', username: 'user', password: 'x' } :
			{ device: wanDev, proto: 'pppoe', username: 'user', password: 'x', ipv6: 'auto' }),
		...R.uplink == 'passthrough' ? [ sec('interface', 'ptlan', { device: 'lan1.4051', proto: 'none' }), sec('interface', 'wanb', { device: 'lan2', proto: 'dhcp', metric: '20' }) ] : [],
		...voip ? [ sec('interface', 'voip', { device: 'pon0.830', proto: 'dhcp', ip4table: '100', defaultroute: '1' }) ] : [],
		...R.usb ? [ sec('interface', 'usb', { device: 'usbwan', proto: 'dhcp', metric: '30' }) ] : [],
		...wg, ...ike,
		sec('route', 'route1', { interface: 'lan', target: '198.51.100.0/25', gateway: '192.0.2.10' }));

	const ports = {}, dev = (name, devtype, o) => ports[name] = { name, devtype, up: true, mac: '02:00:5E:00:01:00', mtu: 1500, stats: { rx_bytes: 4e9, tx_bytes: 9e9, rx_packets: 4e6, tx_packets: 7e6, rx_errors: 0, tx_errors: 0, rx_dropped: 0, tx_dropped: 0 },
		link: { carrier: true, speed: 1000, duplex: 'full' }, flags: { up: true }, ipaddrs: [], ip6addrs: [], ...o };

	dev('br-lan', 'bridge', { bridge: true, ports: lanPorts.concat('phy0-ap0', 'phy1-ap0'), link: { carrier: true } });
	dev('br-guest', 'bridge', { bridge: true, ports: [ 'phy0-ap1' ], link: { carrier: true } });
	dev('eth0', 'ethernet', { link: { carrier: true, speed: 1000, duplex: 'full' } });
	R.ports.forEach((p, i) => dev(p, 'dsa', { master: 'br-lan', link: { carrier: i != 2, speed: i == 2 ? -1 : 1000, duplex: 'full' } }));
	if (R.pon) { dev('pon0', 'ethernet'); dev('pon0.4052', 'vlan'); }
	if (voip) dev('pon0.830', 'vlan');
	if (R.uplink == 'passthrough') dev('lan1.4051', 'vlan');
	if (R.usb) dev('usbwan', 'ethernet', { link: { carrier: true } });
	if (l3 != wanDev) dev(l3, 'ppp', { link: {} });
	if (R.wg) dev('wg0', 'wireguard', { link: {} });
	if (ikeUp) dev('ikev2', 'xfrm', { link: {} });
	sites.forEach((s, i) => dev(`ipsec${i + 1}`, 'xfrm', { link: {} }));
	[ 'phy0-ap0', 'phy0-ap1', 'phy1-ap0' ].forEach((n) => dev(n, 'wlan', { wireless: true }));

	const v4 = (address, mask) => [ { address, mask } ];
	const dump = [
		{ interface: 'loopback', up: true, device: 'lo', l3_device: 'lo', proto: 'static', 'ipv4-address': v4('127.0.0.1', 8), route: [] },
		{ interface: 'lan', up: true, uptime: 90000, device: 'br-lan', l3_device: 'br-lan', proto: 'static', 'ipv4-address': v4('192.0.2.1', 24), route: [], 'ipv6-prefix-assignment': [ { address: '2001:db8:1::', mask: 64, 'local-address': { address: '2001:db8:1::1', mask: 64 } } ] },
		{ interface: 'guest', up: true, uptime: 90000, device: 'br-guest', l3_device: 'br-guest', proto: 'static', 'ipv4-address': v4('198.51.100.129', 25), route: [] },
		R.uplink == 'passthrough' ? { interface: 'wan', up: true, uptime: 80000, device: wanDev, l3_device: l3, proto: 'pppoept', route: [], data: {} } :
			{ interface: 'wan', up: true, uptime: 80000, device: wanDev, l3_device: l3, proto: R.uplink == 'dhcp' ? 'dhcp' : 'pppoe', 'ipv4-address': v4('203.0.113.20', R.uplink == 'dhcp' ? 24 : 32), route: gate, 'dns-server': [ '203.0.113.53' ], 'ipv6-prefix': [ { address: '2001:db8:1::', mask: 56 } ] },
		...R.uplink == 'passthrough' ? [ { interface: 'ptlan', up: true, device: 'lan1.4051', l3_device: 'lan1.4051', proto: 'none', route: [] },
			{ interface: 'wanb', up: true, uptime: 5000, device: 'lan2', l3_device: 'lan2', proto: 'dhcp', 'ipv4-address': v4('203.0.113.40', 24), route: gate } ] : [],
		...voip ? [ { interface: 'voip', up: true, uptime: 70000, device: 'pon0.830', l3_device: 'pon0.830', proto: 'dhcp', 'ipv4-address': v4('198.51.100.200', 24), route: gate } ] : [],
		...R.usb ? [ { interface: 'usb', up: true, uptime: 600, device: 'usbwan', l3_device: 'usbwan', proto: 'dhcp', metric: 30, 'ipv4-address': v4('203.0.113.90', 24), route: [ { ...gate[0], metric: 30 } ] } ] : [],
		...R.wg ? [ { interface: 'wg0', up: true, uptime: 70000, device: 'wg0', l3_device: 'wg0', proto: 'wireguard', 'ipv4-address': v4('198.51.100.1', 24), route: [] } ] : [],
		...ikeUp ? [ { interface: 'ikev2', up: true, uptime: 70000, device: 'ikev2', l3_device: 'ikev2', proto: 'ikev2', 'ipv4-address': v4('198.51.100.129', 25), route: [] } ] : [],
		...sites.map((s, i) => ({ interface: `ipsec${i + 1}`, up: true, uptime: 70000, device: `ipsec${i + 1}`, l3_device: `ipsec${i + 1}`, proto: 'ipsec', 'ipv4-address': [], route: [] }))
	];

	const ht = (n) => `${R.ax ? 'HE' : n ? 'VHT' : 'HT'}${n ? 80 : 20}`;
	const wifi = (n, band, channel, ssids) => ({ up: true, disabled: false, config: { band, channel, htmode: ht(n), country: 'IN' },
		iwinfo: { txpower: 20, hwmodes_text: `${n ? 'ac' : 'b/g'}${R.ax ? '/ax' : ''}/n`, htmodes: [ 'HT20', 'HT40', ...n ? [ 'VHT20', 'VHT40', 'VHT80' ] : [], ...R.ax ? [ 'HE20', 'HE40', ...n ? [ 'HE80' ] : [] ] : [] ], channel, frequency: band == '5g' ? 5180 : 2437, phy: `phy${n}` },
		interfaces: ssids.map((ssid, i) => ({ section: `ap${n}${i}`, ifname: `phy${n}-ap${i}`, config: { ssid, mode: 'ap', network: [ i ? 'guest' : 'lan' ], encryption: 'psk2' } })) });
	const radios = { radio0: wifi(0, '2g', 6, [ 'Home', 'Guests' ]), radio1: wifi(1, '5g', 36, [ 'Home' ]) };
	const sta = (mac, signal, rx, tx) => ({ mac, signal, noise: -92, inactive: 10, connected_time: 4000, rx: { rate: 520000, bytes: rx, mhz: 80, he: true }, tx: { rate: 720000, bytes: tx, mhz: 80, he: true } });
	const assoc = { 'phy1-ap0': [ sta(PHONE, -52, 2e8, 3e9) ], 'phy0-ap0': [ sta(TAB, -71, 5e7, 4e8) ], 'phy0-ap1': [] };

	const who = { [PC]: [ 'Desk PC', 'lan1' ], [TV]: [ 'Living Room TV', 'lan2' ], [NAS]: [ 'NAS', 'lan2' ], [PHONE]: [ 'Phone' ], [TAB]: [ 'Tablet' ] };
	const ip = (i) => `192.0.2.${10 + i}`;
	const rates = Object.fromEntries(Object.keys(who).map((m, i) => [ m, { conns: 10 + i, rx: (i + 1) * 3e9, tx: (i + 1) * 2e8, down: i * 1e5, up: i * 1e4 } ]));
	/* the bridge table of the kernel (struct __fdb_entry) */
	const fdb = Buffer.concat(Object.keys(who).filter((m) => who[m][1]).map((m) => {
		const b = Buffer.alloc(16);
		Buffer.from(m.replace(/:/g, ''), 'hex').copy(b);
		b[6] = R.ports.indexOf(who[m][1]) + 1;
		return b;
	})).toString('base64');
	const files = { '/sys/class/net/br-lan/brforward': fdb };
	lanPorts.forEach((p) => files[`/sys/class/net/br-lan/brif/${p}/port_no`] = `0x${(R.ports.indexOf(p) + 1).toString(16)}\n`);
	files['/usr/share/nlbwmon/protocols'] = '6 443 HTTPS\n6 80 HTTP\n17 443 QUIC\n17 53 DNS\n1 0 ICMP\n0 0 Other\n';

	const nlbw = { columns: [ 'mac', 'proto', 'port', 'conns', 'rx_bytes', 'rx_pkts', 'tx_bytes', 'tx_pkts' ],
		data: [ [ PC, 'TCP', 443, 120, 6e9, 5e6, 4e8, 1e6 ], [ PC, 'UDP', 53, 300, 2e6, 1e4, 1e6, 1e4 ], [ TV, 'UDP', 443, 30, 9e9, 7e6, 1e8, 1e6 ], [ PHONE, 'TCP', 443, 80, 2e9, 2e6, 2e8, 1e6 ], [ PHONE, 'IP', 0, 3, 5e6, 1e4, 1e6, 1e4 ] ] };
	const log = [
		'daemon.notice netifd: Network device \'lan2\' link is up', 'daemon.notice netifd: Network device \'lan3\' link is down', `daemon.notice netifd: Interface 'wan' is now up`,
		`daemon.info pppd[2100]: Connect: ${l3} <--> ${wanDev}`, `daemon.info pppd[2100]: Using interface ${l3}`, 'kern.info kernel: [  120.1] br-lan: port 1(lan1) entered forwarding state',
		`daemon.notice hostapd: phy1-ap0: AP-STA-CONNECTED ${PHONE.toLowerCase()}`, `daemon.notice hostapd: phy0-ap0: AP-STA-DISCONNECTED ${TAB.toLowerCase()}`,
		`daemon.info dnsmasq-dhcp[1]: DHCPACK(br-lan) 192.0.2.10 ${PC.toLowerCase()} Desk-PC`, 'kern.info kernel: [  130.1] mt7530 mdio-bus:1f lan1: Link is Up - 1Gbps/Full - flow control rx/tx',
		R.pon ? 'kern.info kernel: [  140.1] gpon-onu pon0: link becomes ready' : 'kern.info kernel: [  140.1] eth0: link becomes ready',
		'daemon.notice netifd: wan (2100): udhcpc: started on lan4', 'user.notice cortex-multiwan: switched from pppoe-wan to usbwan', 'daemon.err sqm: cake on pppoe-wan'
	].map((t, i) => `Fri Jan  1 1${i % 10}:0${i % 10}:0${i % 10} 2027 ${t}`).join('\n') + '\n';

	const wans = dump.filter((i) => /^(wan|usb)/.test(i.interface) && i.proto != 'pppoept');
	const points = (n, step, v) => Array.from({ length: n }, (x, i) => `${NOW() - (n - i) * step} ${v} ${v - 1} ${v + 3} 0`).join('\n');
	const firewall = conf(sec('defaults', 'defaults', { input: 'REJECT', output: 'ACCEPT', forward: 'REJECT', flow_offloading: '1', flow_offloading_hw: '1' }),
		sec('zone', 'zlan', { name: 'lan', network: [ 'lan' ], input: 'ACCEPT', output: 'ACCEPT', forward: 'ACCEPT' }),
		sec('zone', 'zguest', { name: 'guest', network: [ 'guest' ], input: 'REJECT', output: 'ACCEPT', forward: 'REJECT' }),
		sec('zone', 'zwan', { name: 'wan', network: wans.map((w) => w.interface).concat('wan'), input: 'REJECT', output: 'ACCEPT', forward: 'DROP', masq: '1' }),
		...R.wg ? [ sec('zone', 'zvpn', { name: 'vpn', network: [ 'wg0' ], input: 'ACCEPT', output: 'ACCEPT', forward: 'ACCEPT' }), sec('forwarding', 'f2', { src: 'vpn', dest: 'lan' }) ] : [],
		...sites.flatMap((s, i) => [ sec('zone', `zsite${i + 1}`, { name: `ipsec${i + 1}`, network: [ `ipsec${i + 1}` ], input: 'REJECT', output: 'ACCEPT', forward: 'REJECT', mtu_fix: '1' }),
			sec('forwarding', `fa${i + 1}`, { src: 'lan', dest: `ipsec${i + 1}` }), sec('forwarding', `fb${i + 1}`, { src: `ipsec${i + 1}`, dest: 'lan' }) ]),
		sec('forwarding', 'f1', { src: 'lan', dest: 'wan' }),
		sec('redirect', 'r1', { name: 'NAS web', src: 'wan', dest: 'lan', proto: 'tcp', src_dport: '8443', dest_ip: ip(2), dest_port: '443', target: 'DNAT' }),
		sec('rule', 'rule1', { name: 'Block TV', src: 'lan', dest: 'wan', src_mac: TV, proto: 'all', target: 'REJECT' }),
		sec('rule', 'rule2', { name: 'Mark voice', src: 'lan', device: 'br-lan', direction: 'in', proto: 'udp', target: 'MARK', set_mark: '1' }),
		sec('redirect', 'cortex_dns_redirect', { name: 'DNS to this router', src: 'lan', proto: 'tcp udp', src_dport: '53', dest_port: '53', target: 'DNAT', enabled: '1' }),
		sec('ipset', 'set1', { name: 'Kids', match: [ 'src_mac' ], entry: [ TV, '02:00:5e:00:00:77', '02:00:5e:00:00:78', '02:00:5e:00:00:79' ] }),
		sec('rule', 'rule3', { name: 'Kids: No Internet', src: '*', dest: 'wan', proto: 'all', target: 'REJECT', ipset: 'Kids src', weekdays: 'Mon Tue', start_time: '21:00', stop_time: '07:00' }),
		sec('nat', 'nat1', { name: 'Static out', src: 'wan', device: l3, target: 'SNAT', snat_ip: '203.0.113.20' }));
	const wireless = conf(...[ 0, 1 ].map((n) => sec('wifi-device', `radio${n}`, { type: 'mac80211', band: n ? '5g' : '2g', channel: n ? '36' : '6', htmode: ht(n), country: 'IN' })),
		sec('wifi-iface', 'ap00', { device: 'radio0', mode: 'ap', network: 'lan', ssid: 'Home', encryption: 'psk2', key: 'x' }),
		sec('wifi-iface', 'ap01', { device: 'radio0', mode: 'ap', network: 'guest', ssid: 'Guests', encryption: 'psk2', key: 'x' }),
		sec('wifi-iface', 'ap10', { device: 'radio1', mode: 'ap', network: 'lan', ssid: 'Home', encryption: 'psk2', key: 'x' }));

	const gpon = { build: 'onu-tx', laser: 'on', tx_disable: { gpio21: 'not-asserted' }, loaded: { i2c: true, optics: true, phy: true, mac: true }, drivers: {}, rx_power_dbm: -18.4, rx_power_uw: 14.5, tx_power_dbm: 2.1,
		temperature_c: 48, voltage_v: 3.3, los: false, phy: { powered: true, ready: true, los: false }, sync: 'locked', sync_seconds: 80000, onu_state: 'O5', halted: false, netdev: 'pon0',
		onu: { state: 'O5', onu_id: 3, armed: true, laser: 'on', omci: { rx: 100, tx: 100 }, data: { rx: 1e6, tx: 1e6, tx_drop: 0 }, errors: { fec_down: true, fec_up: false, fec_codewords: 1e6, fec_corrected: 3, fec_uncorrectable: 0, lof: 0, bip: 0 } },
		provider_wan: { provisioned: true, vid: 4052, proto: 'pppoe' }, modules: {}, fibre_service: true, service: { phase: 'up', last: 'registered' } };

	const codecs = [ { id: 'alaw', name: 'G.711', label: 'G.711 A-law', installed: true }, { id: 'g722', name: 'G.722', label: 'G.722', installed: true } ];
	const voice = { voice: { installed: true, enabled: true, region: 'in', wan_interface: 'voip', interfaces: [ { name: 'voip', up: true, device: 'pon0.830', address: '198.51.100.200' }, { name: 'wan', up: true, device: l3, address: '203.0.113.20' } ], codecs: [ 'alaw' ], config_source: 'manual' },
		service: { enabled: true, running: true }, webphone: { enabled: true, srtp: true, extension: '101', line_extension: '200', port: '8089' }, lines: [ { id: 'line0', device: 'EN75xx/1', callerid_name: '', callerid_number: '' } ],
		accounts: [ { id: 'a1', enabled: '1', user: 'user', registrar: 'sip.example.net', registration: { state: 'registered', server: 'sip.example.net' }, source: 'manual', password_set: true, line: 'line0', transport: 'udp', offer: {}, errors: [] } ],
		call_log: { enabled: true, keep: false, missed: 1, seen: 0 }, cwmp: { mode: 'off', installed: true, acs: { periodic_min: 300, periodic_max: 604800 }, connreq: {}, identity: {}, wan_bridge: null, wan_passthrough: null, interfaces: [ { name: 'wan', device: l3 } ] },
		catalog: { codecs, default: [ 'alaw' ], auto: [ 'alaw' ], providers: [ { id: 'example', label: 'Example', codecs: [ 'alaw' ] } ], transports: [ 'udp', 'tcp', 'tls' ], ip_versions: [ 'auto', '4', '6' ], dtmf_modes: [ 'rfc4733' ], regions: [ { id: 'in', iso: 'IN', alias: null } ], max_accounts: 4,
			tone_default: 'in', webphone: { defaults: { extension: '101', line_extension: '200', port: '8089' }, port_reserved: [ '80' ], test_extensions: [ '600' ], user: 'webphone', ws_path: '/ws' }, number_re: '^[0-9]{1,32}$', callerid_re: '^[0-9]{1,32}$', line_re: '^line[0-9]$',
			sip_port: { udp: '5060', tcp: '5060', tls: '5061' }, expiry: { min: 60, max: 86400, default: '3600' }, call_log_max: 200, default_line: 'line0', account_fields: [] } };
	const calls = { ok: true, enabled: true, keep: false, available: true, seen: 0, missed: 1, calls: [ { id: '1', time: NOW() - 600, direction: 'in', answered: false, status: 'missed', number: '100', name: 'Desk', duration: 0, account: 'a1', device: 'line0' } ] };
	const longer = R.phone ? [ '1w', '1m' ] : [];
	const answers = {
		'cortex.voice.status': R.phone ? voice : { ...voice, voice: { installed: false }, lines: [], accounts: [] }, 'cortex.voice.call_log': calls, 'cortex.voice.webphone_login': { ok: false },
		'cortex.passthrough.status': R.uplink == 'passthrough' ? { configured: true, up: true, session: 'up', device: wanDev, downstream: 'lan1.4051', address: '203.0.113.20', prefix: '2001:db8:2::/56', prefix_client: { prefix: '2001:db8:2::/56' }, lease: { mac: '02:00:5e:00:00:50', hostname: 'gateway' }, uptime: 80000, offloaded: true } : { configured: false, candidate: R.uplink == 'fibre' ? { iface: 'wan', device: wanDev } : null },
		'system.board': { hostname: 'Router', model: R.model, board_name: R.board, kernel: '6.18.1', system: 'MIPS', release: { distribution: 'OpenWrt', version: 'SNAPSHOT', revision: 'r1', target: 'econet/en7528', description: 'OpenWrt SNAPSHOT' } },
		'system.info': { uptime: 90000, localtime: NOW(), load: [ 20000, 18000, 15000 ], memory: { total: 243269632, free: 9e7, available: 12e7, buffered: 1e6, cached: 3e7, shared: 1e6 }, root: { total: 30000, free: 20000, used: 10000, avail: 20000 }, tmp: { total: 120000, free: 100000, used: 20000, avail: 100000 } },
		'network.interface.dump': { interface: dump },
		'network.device.status': (a) => a?.name ? { ...ports[a.name], carrier: ports[a.name]?.link?.carrier, speed: '1000F', 'flow-control': /^(lan|eth|wan)/.test(a.name) ? { autoneg: true, supported: [ 'pause', 'asym_pause' ], negotiated: a.name == 'lan3' ? [] : [ 'rx', 'tx' ] } : undefined, 'link-supported': [ '10baseT-F', '100baseT-F', '1000baseT-F' ], statistics: ports[a.name]?.stats } : ports,
		'network.wireless.status': radios,
		'luci-rpc.getNetworkDevices': ports, 'luci-rpc.getWirelessDevices': radios,
		'luci-rpc.getHostHints': Object.fromEntries(Object.entries(who).map(([ m, [ name ] ], i) => [ m, { name, ipaddrs: [ ip(i) ], ip6addrs: [ `2001:db8:1::${10 + i}` ] } ])),
		'luci-rpc.getDHCPLeases': { dhcp_leases: Object.entries(who).map(([ m, [ name ] ], i) => ({ expires: 40000, macaddr: m, ipaddr: ip(i), hostname: name.replace(/ /g, '-') })), dhcp6_leases: [] },
		'luci.getBuiltinEthernetPorts': { result: R.ports.map((device) => ({ device, role: 'lan' })) },
		'luci.getFeatures': { firewall: true, firewall4: true, ipv6: true }, 'luci.getMountPoints': { result: [ { device: '/dev/sda1', mount: '/mnt/sda1', size: 64 * GIB, free: 30 * GIB, avail: 30 * GIB } ] },
		'luci.getTimezones': { UTC: { tzstring: 'UTC' }, 'Asia/Kolkata': { tzstring: 'IST-5:30' } }, 'luci.getInitList': {}, 'luci.adblock-fast.getInitStatus': { 'adblock-fast': { enabled: true, running: true, version: '1', status: 'statusSuccess', entries: 90000 } },
		'luci.wireguard.getWgInstances': R.wg ? { wg0: { name: 'wg0', public_key: 'BBBB', listen_port: 51820, peers: [ { name: 'Phone', public_key: 'AAAA', endpoint: '203.0.113.77:40000', allowed_ips: [ '198.51.100.2/32' ], latest_handshake: NOW() - 60, transfer_rx: 3e6, transfer_tx: 5e7, persistent_keepalive: 25 } ] } } : {},
		'iwinfo.info': (a) => { const n = +a.device?.[3], r = radios[`radio${n}`]; return { phy: `phy${n}`, ssid: n ? 'Home' : a.device.endsWith('1') ? 'Guests' : 'Home', mode: 'Master', channel: r?.config.channel, frequency: r?.iwinfo.frequency, txpower: 20, quality: 60, quality_max: 70, signal: -52, noise: -92, bitrate: 720000, country: 'IN', hwmodes_text: r?.iwinfo.hwmodes_text }; },
		'iwinfo.assoclist': (a) => ({ results: assoc[a.device] ?? [] }), 'iwinfo.freqlist': (a) => ({ results: (/^radio0|^phy0/.test(a.device ?? '') ? [ 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13 ] : [ 36, 40, 44, 48, 52, 56, 60, 64, 100, 104, 108, 112, 116, 120, 124, 128, 132, 136, 140, 144, 149, 153, 157, 161, 165 ]).map((channel) => ({ channel, mhz: channel < 15 ? 2407 + channel * 5 : 5000 + channel * 5, restricted: false, active: false })) }),
		'luci-rpc.getBoardJSON': { model: { id: R.board, name: R.model } }, 'iwinfo.txpowerlist': { results: [ { dbm: 10, mw: 10 }, { dbm: 20, mw: 100 } ] }, 'iwinfo.countrylist': { results: [ { code: 'IN', country: 'India', iso3166: 'IN' } ] }, 'iwinfo.scan': { results: [] },
		'cortex.live.sample': () => ({ t: Date.now(), period: 250, d: Object.fromEntries(Object.entries(ports).map(([ n, p ]) => [ n, [ p.stats.rx_bytes, p.stats.tx_bytes ] ])) }),
		'cortex.clientid.list': { clients: Object.fromEntries(Object.entries(who).map(([ m, [ name ] ], i) => [ m, { name, class: [ 'desktop', 'tv', 'nas', 'phone', 'tablet' ][i], vendor: 'Example', os: null, model: null } ])), updated: NOW(), running: true, rates, uncounted: R.uncounted },
		'cortex.clientid.get_settings': { device_icons: false }, /* with a phone: also a USB drive that keeps a week and a month */
		/* a day on WiFi: away at night and for an hour, twice on the other radio */
		'cortex.clientid.air': (a) => {
			const n = 288, me = a.on ?? Object.keys(assoc).find((d) => assoc[d].some((s) => s.mac == a.mac)), start = (Math.floor(NOW() / 300) - n + 1) * 300;
			if (!me) return { step: 300, start: null, aps: [], signal: [], retries: [], ap: [], minutes: [] };
			const here = Array.from({ length: n }, (x, i) => !(i > 30 && i < 42 || i > 200 && i < 208)), far = (i) => i > 90 && i < 110 || i > 230 && i < 236;
			const pick = (f) => here.map((h, i) => h ? f(i) : null);
			return { step: 300, start, aps: [ me, me == 'phy0-ap0' ? 'phy1-ap0' : 'phy0-ap0' ], signal: pick((i) => Math.round(-58 - 10 * Math.sin(i / 23) - 3 * Math.sin(i * 7) - (far(i) ? 12 : 0))),
				retries: pick((i) => Math.max(0, Math.round(200 * (.08 + .05 * Math.sin(i / 9) + .03 * Math.sin(i * 5) + (far(i) ? .15 : 0))) / 200)), ap: pick((i) => far(i) ? 1 : 0), minutes: pick(() => 5) };
		},
		'cortex.clientid.links': { ports: Object.fromEntries(R.ports.map((p) => [ p, { since: NOW() - 86000, packets: 4e7, errors: 0, downs: 2, total: 0, up: NOW() - 41000, cable: 0, link: 0, score: 0 } ])) },
		'cortex.clientid.history': (a) => { const step = { '1w': 3600, '1m': 21600 }[a.range] ?? 60, n = { '1w': 168, '1m': 120 }[a.range] ?? 60; return { range: a.range, step, start: NOW() - n * step, span: step, rx: Array(n).fill(4e6), tx: Array(n).fill(3e5), longer }; },
		'cortex.flows.kept': (a) => ({ longer, ...(!longer.length ? {} : a.kind == 'ports' ? { hours: Array.from({ length: 700 }, (x, i) => [ Math.floor(NOW() / 3600) * 3600 - (700 - i) * 3600, 3e6, 2e5, 9e6, 6e5 ]) } :
			a.kind == 'usage' ? { columns: [ 'mac', 'proto', 'port', 'conns', 'rx_bytes', 'tx_bytes' ], data: [ [ Object.keys(who)[0], 'TCP', 443, null, 9e9, 8e8 ], [ '00:00:00:00:00:00', '-', 0, null, 1e6, 1e6 ] ] } : {}) }),
		'cortex.flows.app_hours': { first: NOW() - 23 * 3600 - 1400, hours: { YouTube: Array.from({ length: 24 }, (x, i) => i < 8 ? 0 : i), WhatsApp: Array.from({ length: 24 }, (x, i) => i % 5) } },
		'cortex.flows.apps': { since: NOW() - 86400, other: 40, apps: { YouTube: 90, WhatsApp: 60, Netflix: 20 } },
		'cortex.setup.status': { done: true, how: 'completed', flavour: 'release', password_set: true, features: { chanai: true, update: true, speedtest: true, adblock: true, upnp: true, dropbear: true }, ppe: { driver: true, active: true, next: 'on', recovered: false } },
		'cortex.brand.logo': { file: null },
		'cortex.isp.status': { enabled: true, asn: 64496, name: 'Example Net', country: 'IN', time: NOW(), error: null, pending: false },
		'cortex.isp.wans': (a) => ({ enabled: true, wans: Object.fromEntries((a.interfaces || []).map((n) => [ n, { asn: 64497, name: 'Example Mobile', error: null, pending: false } ])) }),
		'cortex.health.status': { now: NOW(), target: 'Cloudflare', wans: Object.fromEntries(wans.map((w) => [ w.interface, Array.from({ length: 24 }, (x, i) => [ Math.floor(NOW() / 3600) - 23 + i, i == 5 ? null : 12 ]) ])) },
		'cortex.latency.status': { running: true, interval: 30, updated: NOW(), max: 12, defaults: [], intervals: [ 10, 30, 60 ], tcp_port: 443, longer, targets: [ { id: 't1', name: 'Cloudflare', host: 'example.net', enabled: true, method: 'auto', address: '192.0.2.200', probe: 'icmp', current: 11, avg: 12, min: 9, max: 30, jitter: 2, loss: 0, spark: [ [ NOW() - 60, 11, 0 ], [ NOW(), 12, 0 ] ], icon: { state: 'none' } } ] },
		'cortex.latency.icons': { icons: {} }, 'cortex.latency.history': (a) => ({ target: 't1', range: a.range, points: longer.includes(a.range) ? Array.from({ length: 300 }, (x, i) => [ NOW() - (300 - i) * 1800, 12 + i % 5, 9, 30, 0 ]) : [] }), 'cortex.latency.histories': () => ({ '1h': { t1: points(60, 60, 12) }, '24h': { t1: points(96, 900, 12) } }),
		'cortex.multiwan.status': { running: true, mode: 'failover', targets: [ '192.0.2.200' ], interval: 5, down: 3, up: 3, steering: true, active: wans[0]?.interface, updated: NOW(), wans: wans.map((w, i) => ({ name: w.interface, priority: i + 1, weight: 1, enabled: true, exists: true, up: true, device: w.l3_device, healthy: true, rtt: 12, share: i ? 0 : 100 })), candidates: [], limits: { intervals: [ 5, 10 ], max_targets: 4, default_targets: [ '192.0.2.200' ], weight_default: 1, weight_min: 1, weight_max: 10 } },
		'cortex.speedtest.status': { job: null, state: 'idle' }, 'cortex.speedtest.get_schedule': { enabled: false, interval: 'daily', hours: 6, time: '03:00', weekday: 0, choices: { intervals: [ 'daily', 'weekly', 'hours' ], hours: [ 3, 6, 12 ], defaults: { interval: 'daily', hours: 6, time: '03:00', weekday: 0 } } },
		'cortex.speedtest.history': { results: [ l3, 'usbwan', wanDev, 'wwan0', 'eth1', 'ppp0' ].map((iface, i) => ({ job: `j${i}`, time: NOW() - i * 86400, finished: NOW() - i * 86400, state: 'done', down: 480 + i, up: 410 + i, latency: 6, jitter: 1, iface, gateway: '203.0.113.1', server: { name: 'Example', city: 'Mumbai', country: 'IN', host: 'example.net' }, live: { down: [ 400, 480 ], up: [ 390, 410 ] } })) },
		'cortex.update.status': { installed: { release: 'v2026.12.1', flavour: 'release' }, latest: { tag: 'v2026.12.1', name: 'v2026.12.1', published: '2026-12-20T00:00:00Z', body: '- better WiFi', html_url: 'https://example.net', size: 20 * MIB, signed: true }, compare: 'current', available: false, dismissed: null, last_check: NOW(), checking: false, progress: null, settings: { enabled: true, auto_install: false, require_signature: true, time: '04:00' }, repo: 'dtechterminal/g2425g-openwrt', auto_allowed: true },
		'cortex.update.check': null,
		'cortex.chanai.status': { running: true, enabled: true, radios: { radio0: { name: 'radio0', ifname: 'phy0-ap0', band: '2g', channel: 6, state: 'idle', supported: true }, radio1: { name: 'radio1', ifname: 'phy1-ap0', band: '5g', channel: 36, state: 'idle', supported: true } } },
		'cortex.chanai.day': (a) => { const n = 288, far = a.radio == 'radio0' ? .3 : .08, ext = Array.from({ length: n }, (x, i) => Math.round(100 * (far + far * .6 * Math.sin(i / 31) + .03 * Math.sin(i * 3))) / 100); return { step: 300, start: (Math.floor(NOW() / 300) - n + 1) * 300, ext, air: ext.map((v, i) => Math.round(100 * Math.min(1, v + .06 + .05 * Math.sin(i / 11) + (i % 61 < 4 ? .25 : 0))) / 100) }; },
		'cortex.clientid.radio': (a) => { const n = 288, k = /^phy0/.test(a.ap) ? 1 : 3; return a.ap ? { step: 300, start: (Math.floor(NOW() / 300) - n + 1) * 300, clients: Array.from({ length: n }, (x, i) => Math.round(k + 1 + k * Math.sin(i / 40))), packets: Array.from({ length: n }, (x, i) => Math.round(k * (90 + 80 * Math.sin(i / 17) + (i % 47 < 5 ? 700 : 0)))), retries: Array.from({ length: n }, (x, i) => .1 + .05 * Math.sin(i / 8)) } : { radios: [ { aps: [ 'phy0-ap0', 'phy0-ap1' ], retries: .167 }, { aps: [ 'phy1-ap0' ], retries: .122 } ] }; },
		'cortex.chanai.get_settings': { enabled: true, nightly: true, nightly_apply: false, window_start: '03:00', window_end: '05:00', radios: { radio0: true, radio1: true }, limits: {} },
		'cortex.chanai.history': { events: [ { t: NOW() - 4000, radio: 'radio1', type: 'applied', from: 36, to: 44, gain: 0.3 }, { t: NOW() - 9000, radio: 'radio0', type: 'scan' } ] },
		'cortex.nas.status': { enabled: true, access: 'password', username: 'share', password: 'x', readonly: false, running: true, hostname: 'router', address: '192.0.2.1', disks: [ { device: '/dev/sda1', label: 'USB', type: 'ext4', mount: '/mnt/sda1', ro: false, size: 64 * GIB, used: 30 * GIB, avail: 34 * GIB, share: 'usb' },
			...R.crypt == 'used' ? [ { device: '/dev/dm-0', label: 'Backup', type: 'ext4', mount: '/mnt/dm-0', ro: false, size: 490e9, used: 120e9, avail: 370e9, share: 'backup' } ] : [] ] },
		...crypt,
		...R.port ? usbport(R.port) : { 'cortex.usb.status': null },
		'cortex.report.status': { state: 'idle', phase: null, ready: false, busy: false, repo: 'dtechterminal/g2425g-openwrt', file: '/tmp/cortex-report/report.txt', sip_trace_seconds: 60 },
		'cortex.tailscale.status': { installed: true, version: '1.90', latest: '1.90', running: true, enabled: true, job: null, api_key: false, keep: false, keep_state: { saved: false, time: null }, backend: { state: 'Running', auth_url: null, tailnet: 'user@example.net', magic_dns: 'example.net', health: [], self: tsPeer('router', 'linux', 9), peers: [] },
			prefs: { want_running: true, hostname: 'router', exit_node_id: '', exit_node_ip: '', exit_node_allow_lan: false, advertise_routes: [], advertise_exit_node: false, accept_routes: false, accept_dns: false, shields_up: false, ssh: false, auto_update: false } },
		'cortex.ikev2.status': () => R.ike ? { installed: true, types: [ 'apple', 'windows', 'android', 'other' ], max: 32, ports: [ 500, 4500 ], running: ikeUp, ready: ikeUp, error: null, shared: R.ike != true, server: R.ike == true ? '203.0.113.20' : null, ipsec,
			sites: R.sites ? { ipsec1: { problem: null, since: 266400, from: '203.0.113.77', rx: 5.2e9, tx: 1.1e9, cipher: 'AES_CBC 128 HMAC_SHA2_256_128' }, ipsec2: { problem: null, why: 'key' }, ipsec3: { problem: null, why: null } } : {},
			devices: !ikeUp ? {} : { ikev2_phone_0a1b: { profile: true, making: false, made: false, since: 4200, from: '203.0.113.78', rx: 3e7, tx: 4e8, cipher: 'AES_CBC 128 HMAC_SHA2_256_128', address: [ '198.51.100.130' ] }, ikev2_laptop_2c3d: { profile: true, making: false, made: false },
				...Object.fromEntries(Object.keys(made).map((sid) => [ sid, { profile: true, making: false, made: true } ])) } } : { installed: false, devices: {} },
		'cortex.ikev2.make': (a) => { made[a.sid] = a.type; return { ok: true }; },
		'cortex.ikev2.key': () => ({ ok: true }),
		'cortex.ikev2.take': (a) => ({ profile: { type: made[a.sid], ext: { apple: 'mobileconfig', windows: 'ps1' }[made[a.sid]] ?? 'p12', mime: 'text/plain', data: 'eA==', server: 'home.example.net', id: 'phone.vpn-0a1b2c.internal', router: 'vpn-0a1b2c.internal', ...made[a.sid] in { apple: 1, windows: 1 } ? {} : { password: '0123456789abcdef' } } }),
		'cortex.wifi.status': { far: 6, radios: Object.fromEntries(Object.entries(radios).map(([ n, r ]) => [ n, { band: r.config.band, country: 'IN', up: true, channel: +r.config.channel || 36, max: 27, top: 27, now: 27, choice: null, levels: { high: 27, medium: 21, low: 15 }, saved: null, uncalibrated: false } ])) },
		'cortex.wan.usage': { now: NOW(), lines: {} },
		'cortex.awg.status': { installed: true, version: 'amneziawg-tools v1.0.0', name_re: '^[a-z][a-z0-9_]{0,14}$', tunnels: {} },
		'cortex.wan.certs': { certs: [], dir: '/etc/ssl/acme' },
		'cortex.hw.gpon': { ri: { partition: 'ri', readable: true, checksum: true, vendor_id: 'XXXX', model: R.model }, pon: { supported: !!R.pon } },
		'cortex.hw.radios': { phys: { phy0: [ { mhz: 2412, tx: 2, rx: 2 } ], phy1: [ { mhz: 5180, tx: R.streams ?? 2, rx: R.streams ?? 2 } ] } },
		'cortex.hw.offload': { software: true, hardware: true, hardware_driver: true, flows: { total: 300, software: 20, hardware: 180 } },
		'cortex.hw.fxs': R.phone ? { installed: true, enabled: true, boot: true, mode: 'fxs', dt: {}, firmware: [], firmware_missing: [], modules: {}, devices: [], bound: {}, last: null, asterisk: true } : { installed: false, enabled: false },
		'cortex.gpon.status': R.pon ? gpon : null,
		'g2425g.reset.status': { possible: true, dhcp: true, wifi: true, address: '192.0.2.1' },
		'g2425g.slot.status': { slot: 'A', active: 'A', other: 'B', trial: false, healthy: true },
		'service.list': (a) => a?.name == 'https-dns-proxy' ? { [a.name]: { instances: { a: { running: true, command: [ '/usr/sbin/https-dns-proxy', '-r', 'https://cloudflare-dns.com/dns-query' ] }, b: { running: true, command: [ '/usr/sbin/https-dns-proxy', '-r', 'https://dns.example.net/dns-query' ] } } } } : a?.name ? { [a.name]: { instances: { i: { running: true } } } } : {},
		'session.access': { access: true }, 'uci.changes': { changes: {} },
		'file.read': (a) => a.path in files ? { data: files[a.path] } : null,
		'file.list': (a) => a.path == '/sys/class/net/br-lan/brif' ? { entries: lanPorts.map((name) => ({ name, type: 'directory' })) } : a.path == '/sys/class/net' ? { entries: Object.keys(ports).map((name) => ({ name, type: 'symlink' })) } : { entries: [] },
		'file.exec': (a) => {
			const c = [ a.command, ...a.params ?? [] ].join(' ');

			if (/nlbwmon-action periods|nlbw.*-c list/.test(c)) return { code: 0, stdout: JSON.stringify({ periods: [ '2026-12-01' ] }) };
			if (/nlbwmon-action download|nlbw /.test(c)) return { code: 0, stdout: JSON.stringify(nlbw) };
			if (/logread/.test(c)) return { code: 0, stdout: log };
			if (/ip.*-6.*route/.test(c)) return { code: 0, stdout: `default via fe80::1 dev ${l3} proto static metric 512 \n2001:db8:1::/64 dev br-lan proto static metric 1024 \nunreachable 2001:db8:1::/56 dev lo proto static\n` };
			if (/ip.*route/.test(c)) return { code: 0, stdout: `default via 203.0.113.1 dev ${l3} proto static \n192.0.2.0/24 dev br-lan proto kernel scope link src 192.0.2.1 \n198.51.100.0/24 dev eth0.7 proto kernel scope link src 198.51.100.9 \n203.0.113.1 dev ${l3} proto kernel scope link src 203.0.113.20 \n` };
			if (/rrdtool fetch/.test(c)) return { code: 0, stdout: '                             rx                  tx\n\n' + Array.from({ length: 60 }, (x, i) => `${NOW() - (60 - i) * 60}: 4.0e+06 3.0e+05`).join('\n') + '\n' };
			return { code: 0, stdout: '' };
		},
		'uci.get': (a) => ({ network, firewall, wireless, system: conf(sec('system', 'system', { hostname: 'Router', zonename: 'UTC', timezone: 'UTC' })),
			dhcp: conf(sec('dnsmasq', 'dnsmasq', { domain: 'lan' }), sec('domain', 'dns1', { name: 'nas.lan', ip: ip(2) }), sec('dhcp', 'lan', { interface: 'lan', start: '10', limit: '150', leasetime: '12h' }), sec('dhcp', 'guest', { interface: 'guest', start: '10', limit: '50' }), sec('host', 'h1', { name: 'NAS', mac: NAS, ip: ip(2) })),
			sqm: conf(sec('queue', 'q1', { enabled: '1', interface: l3, download: '400000', upload: '380000', qdisc: 'cake' })), cortex: conf(sec('setup', 'setup', { done: '1' })), ddns: conf(), upnpd: conf(sec('upnpd', 'config', { enabled: '1' })), mdns_repeater: R.pon ? conf(sec('mdns_repeater', 'main', { enabled: '0' })) : null,
			dropbear: conf(sec('dropbear', 'main', { Port: '22', Interface: 'lan' })), 'adblock-fast': conf(sec('adblock-fast', 'config', { enabled: '1', blocked_domain: [ 'ads.example.net' ], allowed_domain: [ 'shop.example.com', 'news.example.org' ] }),
				sec('file_url', 'list1', { name: 'Example list', url: 'https://lists.example.net/ads', enabled: '1' }), sec('file_url', 'list2', { name: 'Another list', url: 'https://lists.example.net/all', enabled: '0' })),
			'https-dns-proxy': conf(sec('main', 'config', {}), sec('https-dns-proxy', 'doh1', { resolver_url: 'https://cloudflare-dns.com/dns-query', bootstrap_dns: '1.1.1.1,1.0.0.1', listen_port: '5053' }),
				sec('https-dns-proxy', 'doh2', { resolver_url: 'https://dns.example.net/dns-query', bootstrap_dns: '192.0.2.53', listen_port: '5054' })), 'g2425g-voice': conf(), acme: conf(), 'cortex-latency': conf() })[a.config] ?? null
	};

	answers['cortex.update.check'] = answers['cortex.update.status'];

	return { id, ...R, answers, nlbw, macs: { PC, TV, NAS, PHONE, TAB }, l3, wanDev };
}
