'use strict';
'require baseclass';
'require rpc';

/*
 * Shared data layer for the Cortex views. Everything comes from rpc calls
 * LuCI already exposes: system, network.interface, network.device,
 * luci-rpc (devices, wireless, host hints, DHCP leases), luci (built-in
 * ports), iwinfo (association lists) and rpcd's file object (bridge
 * forwarding table, to tell which port a wired client sits behind).
 * Licensed to the public under the Apache License 2.0.
 */

const callBoard = rpc.declare({ object: 'system', method: 'board' });
const callInfo = rpc.declare({ object: 'system', method: 'info' });
const callIfaces = rpc.declare({ object: 'network.interface', method: 'dump', expect: { 'interface': [] } });
const callDevStatus = rpc.declare({ object: 'network.device', method: 'status', params: [ 'name' ] });
const callDevices = rpc.declare({ object: 'luci-rpc', method: 'getNetworkDevices', expect: { '': {} } });
const callWireless = rpc.declare({ object: 'luci-rpc', method: 'getWirelessDevices', expect: { '': {} } });
const callHints = rpc.declare({ object: 'luci-rpc', method: 'getHostHints', expect: { '': {} } });
const callLeases = rpc.declare({ object: 'luci-rpc', method: 'getDHCPLeases', expect: { '': {} } });
const callPorts = rpc.declare({ object: 'luci', method: 'getBuiltinEthernetPorts', expect: { 'result': [] } });
const callAssoc = rpc.declare({ object: 'iwinfo', method: 'assoclist', params: [ 'device' ], expect: { 'results': [] } });
const callList = rpc.declare({ object: 'file', method: 'list', params: [ 'path' ], expect: { 'entries': [] } });
const callUci = rpc.declare({ object: 'uci', method: 'get', params: [ 'config' ], expect: { 'values': {} } });
const callRead = rpc.declare({ object: 'file', method: 'read', params: [ 'path', 'base64' ], expect: { 'data': '' } });

function quiet(p, fallback) {
	return Promise.resolve(p).catch(() => fallback);
}

function upper(mac) {
	return String(mac || '').toUpperCase();
}

const MAC_RE = /^([0-9A-F]{2}:){5}[0-9A-F]{2}$/;
const LL6_RE = /^fe80:/i;

/* IPv6 order: global first, then ULA, link-local last. */
function rank6(a) {
	return LL6_RE.test(a) ? 2 : /^f[cd]/i.test(a) ? 1 : 0;
}

function addAddrs(list, addrs) {
	(addrs || []).forEach((a) => {
		if (a && list.indexOf(a) < 0)
			list.push(a);
	});
}

function bandOf(radio) {
	const band = radio?.config?.band;
	const freq = radio?.iwinfo?.frequency;

	if (band == '6g' || freq > 5900) return '6 GHz';
	if (band == '5g' || freq > 4900) return '5 GHz';
	if (band == '60g') return '60 GHz';

	return '2.4 GHz';
}

/* Parse /sys/class/net/<bridge>/brforward (struct __fdb_entry, 16 bytes). */
function parseFdb(b64) {
	const out = [];
	let bin;

	try { bin = atob(b64 || ''); }
	catch (e) { return out; }

	for (let o = 0; o + 16 <= bin.length; o += 16) {
		if (bin.charCodeAt(o + 7))
			continue; /* is_local */

		const mac = [];

		for (let i = 0; i < 6; i++)
			mac.push(('0' + bin.charCodeAt(o + i).toString(16)).slice(-2));

		out.push({
			mac: mac.join(':').toUpperCase(),
			port: bin.charCodeAt(o + 6) | (bin.charCodeAt(o + 12) << 8),
			age: (bin.charCodeAt(o + 8) | (bin.charCodeAt(o + 9) << 8) |
			      (bin.charCodeAt(o + 10) << 16) | (bin.charCodeAt(o + 11) << 24)) / 100
		});
	}

	return out;
}

function guessKind(name, wireless) {
	const n = String(name || '').toLowerCase();

	if (/iphone|android|pixel|galaxy|oneplus|xiaomi|redmi|phone|oppo|vivo|realme/.test(n)) return 'smartphone';
	if (/ipad|tablet|kindle|\btab\b/.test(n)) return 'tablet-smartphone';
	if (/macbook|laptop|notebook|thinkpad|book|\bpc\b|desktop|imac|mac-?mini|workstation/.test(n)) return 'laptop';
	if (/tv|chromecast|roku|firestick|appletv|shield|bravia/.test(n)) return 'monitor';
	if (/nas|server|pi\b|raspberry|proxmox|synology|qnap|unraid/.test(n)) return 'server';
	if (/router|gateway|udm|switch|\bap\b|access-?point|mesh/.test(n)) return 'router';

	return wireless ? 'smartphone' : 'monitor';
}

return baseclass.extend({
	fmtBytes(n) {
		n = +n || 0;
		const u = [ 'B', 'KB', 'MB', 'GB', 'TB' ];
		let i = 0;

		while (n >= 1000 && i < u.length - 1) { n /= 1000; i++; }

		return `${n >= 100 || i == 0 ? n.toFixed(0) : n.toFixed(1)} ${u[i]}`;
	},

	fmtRate(bps) {
		bps = +bps || 0;
		const u = [ 'bps', 'Kbps', 'Mbps', 'Gbps' ];
		let i = 0;

		while (bps >= 1000 && i < u.length - 1) { bps /= 1000; i++; }

		return `${bps >= 100 || i == 0 ? bps.toFixed(0) : bps.toFixed(1)} ${u[i]}`;
	},

	fmtDuration(s) {
		s = Math.max(0, Math.floor(+s || 0));
		const d = Math.floor(s / 86400), h = Math.floor(s / 3600) % 24, m = Math.floor(s / 60) % 60;

		if (d) return `${d}d ${h}h`;
		if (h) return `${h}h ${m}m`;
		if (m) return `${m}m`;

		return `${s}s`;
	},

	board() { return quiet(callBoard(), {}); },
	info() { return quiet(callInfo(), {}); },
	devStatus(name) { return quiet(callDevStatus(name), null); },

	kick(ifname, mac) {
		return rpc.declare({
			object: `hostapd.${ifname}`,
			method: 'del_client',
			params: [ 'addr', 'deauth', 'reason', 'ban_time' ]
		})(mac, true, 5, 0);
	},

	/* Bridge forwarding tables: { MAC: { port: 'lan1', bridge: 'br-lan', age } } */
	loadFdb(bridges) {
		return Promise.all(bridges.map((br) => {
			const base = `/sys/class/net/${br}`;

			return Promise.all([
				quiet(callRead(`${base}/brforward`, true), ''),
				quiet(callList(`${base}/brif`), [])
			]).then(([ fdb, ports ]) => Promise.all(ports.map((p) =>
				quiet(callRead(`${base}/brif/${p.name}/port_no`, false), '').then((no) => [ parseInt(no, 16), p.name ])
			)).then((pairs) => {
				const byNo = {};
				pairs.forEach(([ no, name ]) => { if (!isNaN(no)) byNo[no] = name; });

				return parseFdb(fdb).map((e) => ({ mac: e.mac, port: byNo[e.port], bridge: br, age: e.age }));
			}));
		})).then((lists) => {
			const map = {};

			lists.forEach((l) => l.forEach((e) => {
				if (e.port && (!map[e.mac] || map[e.mac].age > e.age))
					map[e.mac] = e;
			}));

			return map;
		});
	},

	/*
	 * One snapshot of everything the views draw. Each call degrades to an
	 * empty value on error, so a box without Wi-Fi, WAN or DHCP still renders.
	 */
	load() {
		return Promise.all([
			this.board(),
			this.info(),
			quiet(callIfaces(), []),
			quiet(callDevices(), {}),
			quiet(callWireless(), {}),
			quiet(callHints(), {}),
			quiet(callLeases(), {}),
			quiet(callPorts(), []),
			quiet(callUci('network'), {})
		]).then(([ board, info, ifaces, devices, wireless, hints, leases, ports, netcfg ]) => {
			const radios = [];
			const wifaces = [];

			Object.keys(wireless || {}).sort().forEach((name) => {
				const r = wireless[name] || {};
				const radio = {
					name: name,
					up: !!r.up,
					disabled: !!r.disabled || !!r.config?.disabled,
					band: bandOf(r),
					channel: r.iwinfo?.channel ?? r.config?.channel,
					htmode: r.config?.htmode,
					txpower: r.iwinfo?.txpower,
					hwmodes: r.iwinfo?.hwmodes_text,
					ifaces: []
				};

				(r.interfaces || []).forEach((wi) => {
					const w = {
						radio: radio,
						section: wi.section,
						ifname: wi.ifname,
						ssid: wi.iwinfo?.ssid ?? wi.config?.ssid,
						mode: wi.iwinfo?.mode ?? wi.config?.mode,
						network: (wi.config?.network || [])[0],
						up: !!wi.ifname && radio.up,
						clients: []
					};

					radio.ifaces.push(w);
					wifaces.push(w);
				});

				radios.push(radio);
			});

			const bridges = Object.keys(devices).filter((d) => devices[d].bridge || devices[d].devtype == 'bridge');

			return Promise.all([
				Promise.all(wifaces.map((w) => w.ifname ? quiet(callAssoc(w.ifname), []) : [])),
				quiet(this.loadFdb(bridges), {})
			]).then(([ assocs, fdb ]) => {
				assocs.forEach((list, i) => { wifaces[i].clients = list || []; });

				return this.build({ board, info, ifaces, devices, radios, wifaces, hints, leases, ports, fdb, netcfg });
			});
		});
	},

	build(d) {
		const own = {};
		const clients = {};

		Object.keys(d.devices).forEach((n) => {
			const mac = upper(d.devices[n].mac);
			if (mac) own[mac] = true;
		});

		/* Default route: WAN-style interface, or a gateway on the LAN. */
		let uplink = null;
		const wans = [];

		d.ifaces.forEach((i) => {
			if (i.interface == 'loopback')
				return;

			const routes = (i.route || []).filter((r) => r.target == '0.0.0.0' && r.mask == 0);
			const cfg = (d.netcfg || {})[i.interface] || {};

			/* netifd does not list a static interface's gateway as a route */
			if (!routes.length && i.up && cfg.proto == 'static' && cfg.gateway && cfg.gateway != '0.0.0.0')
				routes.push({ target: '0.0.0.0', mask: 0, nexthop: cfg.gateway, static: true });

			if (!(i['dns-server'] || []).length && cfg.dns)
				i['dns-server'] = Array.isArray(cfg.dns) ? cfg.dns : String(cfg.dns).split(/\s+/);

			const routes6 = (i.route || []).filter((r) => r.target == '::' && r.mask == 0);
			const isWan = /^wan|^wwan|^pppoe|^gpon|^modem/.test(i.interface) || routes.length || routes6.length;

			if (isWan && i.interface != 'lan')
				wans.push(i);

			if (!uplink && (routes.length || routes6.length))
				uplink = { iface: i, gateway: (routes[0] || routes6[0]).nexthop };
		});

		const touch = (mac) => {
			mac = upper(mac);

			/* One device per MAC; entries without a usable MAC (incomplete
			 * neighbours, blank leases) never create a device. */
			if (!MAC_RE.test(mac) || own[mac] || mac == '00:00:00:00:00:00' || mac == 'FF:FF:FF:FF:FF:FF')
				return null;

			return (clients[mac] ??= { mac: mac, ipaddrs: [], ip6addrs: [], wireless: null, lease: null });
		};

		Object.keys(d.hints || {}).forEach((mac) => {
			const h = d.hints[mac];
			const c = touch(mac);

			if (!c) return;

			c.name = c.name || h.name;
			addAddrs(c.ipaddrs, h.ipaddrs);
			addAddrs(c.ip6addrs, h.ip6addrs);
			c.seen = true;
		});

		(d.leases.dhcp_leases || []).forEach((l) => {
			const c = touch(l.macaddr);

			if (!c) return;

			c.lease = l;
			c.name = c.name || l.hostname;

			if (l.ipaddr && c.ipaddrs.indexOf(l.ipaddr) < 0)
				c.ipaddrs.unshift(l.ipaddr);
		});

		(d.leases.dhcp6_leases || []).forEach((l) => {
			const c = touch(l.macaddr);

			if (!c) return;

			c.lease6 = l;
			c.name = c.name || l.hostname;
			addAddrs(c.ip6addrs, l.ip6addrs || (l.ip6addr ? [ l.ip6addr ] : []));
		});

		d.wifaces.forEach((w) => {
			w.clients.forEach((s) => {
				const c = touch(s.mac);

				if (!c) return;

				c.wireless = { iface: w, sta: s };
				c.seen = true;
			});
		});

		const gw = uplink?.gateway;
		const hidden = [];
		const list = Object.keys(clients).map((mac) => {
			const c = clients[mac];
			const port = d.fdb[mac];

			c.ip6addrs.sort((a, b) => rank6(a) - rank6(b));
			c.ip = c.ipaddrs[0] || c.ip6addrs.filter((a) => !LL6_RE.test(a))[0] || c.ip6addrs[0] || '';

			/* A MAC known only by an IPv6 link-local address, with no IPv4,
			 * lease, hostname or Wi-Fi association, says nothing about which
			 * device it is: often another interface or randomised MAC of a
			 * host that is already listed. Keep it out of the device list. */
			c.llonly = !c.ipaddrs.length && !c.lease && !c.lease6 && !c.name && !c.wireless &&
				c.ip6addrs.every((a) => LL6_RE.test(a));
			c.port = c.wireless ? null : port?.port;
			c.gateway = !!(gw && c.ipaddrs.indexOf(gw) >= 0);
			c.display = c.name || c.ipaddrs[0] || mac;
			c.kind = c.gateway ? 'router' : guessKind(c.name, !!c.wireless);
			c.online = !!(c.wireless || c.seen || (c.lease && (c.lease.expires == null || c.lease.expires > 0)));

			if (c.wireless) {
				const s = c.wireless.sta;
				c.signal = s.signal;
				c.rxrate = (s.rx?.rate || 0) * 1000;
				c.txrate = (s.tx?.rate || 0) * 1000;
				c.rxbytes = s.rx?.bytes;
				c.txbytes = s.tx?.bytes;
				c.uptime = s.connected_time;
				c.via = `${c.wireless.iface.ssid || '?'} · ${c.wireless.iface.radio.band}`;
			}
			else {
				c.via = c.port ? this.portLabel(c.port) : _('Wired');
			}

			return c;
		}).filter((c) => {
			if (c.llonly)
				hidden.push(c);

			return !c.llonly;
		}).sort((a, b) => (b.gateway - a.gateway) || (b.online - a.online) ||
			String(a.display).localeCompare(String(b.display), undefined, { numeric: true }));

		/* Physical ports (LAN/WAN), in a stable order */
		const ports = (d.ports || []).map((p) => {
			const dev = d.devices[p.device] || {};
			const link = dev.link || {};

			return {
				device: p.device,
				role: p.role,
				label: this.portLabel(p.device, p.role),
				up: !!link.carrier,
				speed: link.speed > 0 ? link.speed : null,
				duplex: link.duplex,
				stats: dev.stats || {},
				clients: list.filter((c) => c.port == p.device)
			};
		});

		return {
			board: d.board,
			info: d.info,
			ifaces: d.ifaces,
			devices: d.devices,
			radios: d.radios,
			wifaces: d.wifaces,
			uplink: uplink,
			wans: wans,
			lan: d.ifaces.filter((i) => i.interface == 'lan')[0] || null,
			ports: ports,
			clients: list,
			llonly: hidden
		};
	},

	portLabel(dev, role) {
		const m = String(dev || '').match(/^(lan|wan|eth|port)(\d+)$/i);

		if (m && /^lan$/i.test(m[1])) return `${_('Port')} ${m[2]}`;
		if (/^wan/i.test(dev) || role == 'wan') return _('WAN');

		return dev;
	},

	/* The device whose counters represent "internet" traffic. */
	trafficDevice(snap) {
		const w = snap.wans.filter((i) => i.up)[0] || (snap.uplink && snap.uplink.iface);

		if (w)
			return { name: w.l3_device || w.device, label: w.interface.toUpperCase() };

		if (snap.lan)
			return { name: snap.lan.l3_device || snap.lan.device, label: 'LAN' };

		return null;
	},

	icon(name, cls) {
		const ns = 'http://www.w3.org/2000/svg';
		const svg = document.createElementNS(ns, 'svg');
		const use = document.createElementNS(ns, 'use');

		svg.setAttribute('class', cls || 'cx-icon');
		svg.setAttribute('aria-hidden', 'true');
		use.setAttribute('href', `${L.resource('cortex/icons.svg')}#i-${name}`);
		svg.appendChild(use);

		return svg;
	},

	useStyles() {
		if (document.querySelector('link[data-cortex-app]'))
			return;

		document.head.appendChild(E('link', {
			'rel': 'stylesheet',
			'href': L.resource('cortex/app.css'),
			'data-cortex-app': ''
		}));
	},

	signalBars(dbm) {
		const q = (dbm == null) ? 0 : (dbm >= -55 ? 4 : dbm >= -65 ? 3 : dbm >= -73 ? 2 : dbm >= -82 ? 1 : 0);

		return E('span', { 'class': `cx-bars q${q}`, 'title': (dbm != null) ? `${dbm} dBm` : '' }, [
			E('i'), E('i'), E('i'), E('i')
		]);
	}
});
