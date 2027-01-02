'use strict';
'require baseclass';
'require rpc';
'require poll';
'require uci';
'require cortex.net as net';
'require cortex.e as E';

/*
 * Shared data layer for the Cortex views. Everything comes from rpc calls
 * LuCI already exposes: system, network.interface, network.device,
 * luci-rpc (radios, devices, host hints, DHCP leases), luci
 * (built-in ports), iwinfo (radio state and association lists of active
 * interfaces) and rpcd's file object (bridge forwarding table, to tell
 * which port a wired client sits behind).
 *
 * Everything a page needs first goes out in one batched ubus request, so
 * a page costs one round trip for its data (two with Wi-Fi clients).
 * Licensed to the public under the Apache License 2.0.
 */

/* One request at a time per key: a caller that asks while the same
 * request is on its way gets its answer. A page's load asks for the
 * interfaces, ports and radios from several modules at once (set.js,
 * wanform.js and data.load()), which used to be one request each. */
const inflight = {};
const shared = (key, fn) => inflight[key] ??= Promise.resolve().then(fn).finally(() => { delete inflight[key]; });

const callBoard = rpc.declare({ object: 'system', method: 'board' });
const callInfo = rpc.declare({ object: 'system', method: 'info' });
const callIfaces = rpc.declare({ object: 'network.interface', method: 'dump', expect: { 'interface': [] } });
const callDevStatus = rpc.declare({ object: 'network.device', method: 'status', params: [ 'name' ] });
const callSample = rpc.declare({ object: 'cortex.live', method: 'sample', expect: { '': {} } });
const callDevices = rpc.declare({ object: 'luci-rpc', method: 'getNetworkDevices', expect: { '': {} } });
/*
 * The radios, as LuCI's own views get them: luci-rpc getWirelessDevices
 * (netifd's status plus iwinfo per radio, ~150 ms here), which lists them
 * while they are disabled too. netifd's network.wireless status is faster
 * but rejects the ubus_rpc_session argument the HTTP gateway adds to every
 * call ("Invalid argument"), so it is only the fallback. iwinfo per
 * interface is asked only for running interfaces.
 */
const callWireless = rpc.declare({ object: 'luci-rpc', method: 'getWirelessDevices', expect: { '': {} } });
const callWirelessNetifd = rpc.declare({ object: 'network.wireless', method: 'status', expect: { '': {} } });
const callIwinfo = rpc.declare({ object: 'iwinfo', method: 'info', params: [ 'device' ], expect: { '': {} } });
const callHints = rpc.declare({ object: 'luci-rpc', method: 'getHostHints', expect: { '': {} } });
const callLeases = rpc.declare({ object: 'luci-rpc', method: 'getDHCPLeases', expect: { '': {} } });
const callPortsRaw = rpc.declare({ object: 'luci', method: 'getBuiltinEthernetPorts', expect: { 'result': [] } });
/* the built-in ports in name order everywhere (eth0 before eth1, lan2 before lan10) */
const callPorts = () => callPortsRaw().then((l) => (Array.isArray(l) ? l : []).slice().sort((a, b) =>
	String(a?.device ?? "").localeCompare(String(b?.device ?? ""), undefined, { numeric: true })));
const callAssoc = rpc.declare({ object: 'iwinfo', method: 'assoclist', params: [ 'device' ], expect: { 'results': [] } });
const callList = rpc.declare({ object: 'file', method: 'list', params: [ 'path' ], expect: { 'entries': [] } });
const callUci = rpc.declare({ object: 'uci', method: 'get', params: [ 'config' ], expect: { 'values': {} } });
const callRead = rpc.declare({ object: 'file', method: 'read', params: [ 'path', 'base64' ], expect: { 'data': '' } });
const callExec = rpc.declare({ object: 'file', method: 'exec', params: [ 'command', 'params' ] });
/* the ISP behind the WAN address (cortex.isp, package luci-app-cortex) */
const callIsp = rpc.declare({ object: 'cortex.isp', method: 'status', expect: { '': {} } });
const callIspWans = rpc.declare({ object: 'cortex.isp', method: 'wans', params: [ 'interfaces' ], expect: { wans: {} } });

/* Client identification (package cortex-clientid), when installed. */
const callIdent = rpc.declare({ object: 'cortex.clientid', method: 'list', expect: { '': {} } });
const callIdentSet = rpc.declare({ object: 'cortex.clientid', method: 'set_alias', params: [ 'mac', 'name', 'icon', 'class', 'note', 'vendor', 'model' ] });
const callIdentDel = rpc.declare({ object: 'cortex.clientid', method: 'del_alias', params: [ 'mac' ] });
const callIdentRefresh = rpc.declare({ object: 'cortex.clientid', method: 'refresh', params: [ 'mac' ] });
const callIdentGetSet = rpc.declare({ object: 'cortex.clientid', method: 'get_settings', expect: { '': {} } });
const callIdentSetSet = rpc.declare({ object: 'cortex.clientid', method: 'set_settings', params: [ 'device_icons' ], expect: { '': {} } });
const callIdentSearch = rpc.declare({ object: 'cortex.clientid', method: 'search_devices', params: [ 'q', 'category', 'limit' ], reject: true });
const callIdentOverride = rpc.declare({ object: 'cortex.clientid', method: 'set_override', params: [ 'mac', 'dev_id', 'glyph' ], reject: true });

/*
 * Device images, as the UniFi Network app shows them: cortex-clientid
 * matches each client to a device of Ubiquiti's public device list
 * (dev_id) or at least to a vendor (dev_vendor_id), and the browser loads
 * the PNG straight from Ubiquiti's server. Sizes the server has: 25, 51,
 * 101, 129 and 257 px square. Settings > System > Appearance turns this
 * off ("Device icons from ui.com"); the theme's glyphs are the fallback.
 */
const FP_BASE = 'https://static.ui.com/fingerprint/0/';
const FP_SIZES = [ 25, 51, 101, 129, 257 ];
let devIcons = null;
let devIconsP = null;

/* Device class (or icon key) -> device glyph in the theme sprite. */
const CLASS_GLYPH = {
	phone: 'phone', tablet: 'tablet', laptop: 'laptop', desktop: 'desktop', tv: 'tv', streaming: 'streaming',
	speaker: 'speaker', console: 'console', printer: 'printer', camera: 'camera', iot: 'iot', network: 'switch',
	server: 'server', watch: 'watch', router: 'router', switch: 'switch', ap: 'ap', generic: 'generic'
};

/* nlbwmon readings per MAC, for rates while cortex-clientid is not running */
const fallbackPrev = {};

/* how the rate of a client is known (cortex.activity OWN, NET, LEAST, NONE):
   LEAST: hardware NAT forwards some of its traffic uncounted; NONE: all */
const LEAST = 2, NONE = 3;
/* the live rates: MAC -> [ down, up, how ], from the activity feed (cortex-live) */
let live = new Map();

const snapshotCache = new Map();

function snapshotField(name, read, polling, fallback) {
	const cached = snapshotCache.get(name);
	if (polling && cached && Date.now() - cached.time < 60000)
		return Promise.resolve(cached.value);

	return read().then((value) => {
		/* a last answer (cortex/net.js) is asked again right after */
		if (net.old() == null)
			snapshotCache.set(name, { time: Date.now(), value });
		return value;
	}).catch(() => fallback);
}

/* Per-session memory (bridge names and member port numbers), so the bridge
   lookups need no extra round trips after the first page. */
function memo(key, val) {
	try {
		if (val === undefined)
			return JSON.parse(sessionStorage.getItem(`cortex.${key}`) || 'null');

		sessionStorage.setItem(`cortex.${key}`, JSON.stringify(val));
	}
	catch (e) {}

	return null;
}

function quiet(p, fallback) {
	return Promise.resolve(p).catch(() => fallback);
}

/* How a network (UCI interface or firewall zone) is shown: short names and
 * the WAN/LAN family in capitals (LAN, WAN, WAN6, IPTV, WAN_IP), a few in
 * their usual spelling, longer names as they are. The one place for it:
 * tests/ssot fails on another "length <= 4 ? ... toUpperCase" rule. */
/* wwan: a WiFi uplink (cortex/wifiwan.js NET, as LuCI's Join Network names it) */
const NETNAMES = { voip: 'VoIP', iot: 'IoT', wwan: 'WiFi WAN', usb: _('USB tethering'), ptlan: _('Passthrough'), ptwan: _('Passthrough') };

function netLabel(n) {
	const s = String(n ?? '');

	/* a VPN that only has the name of its device (wg0) */
	/* "guest_wifi" -> "Guest wifi"; a name with a capital letter is as somebody wrote it */
	return NETNAMES[s.toLowerCase()] || (/\d$/.test(s) && VPN_DEV.test(s) && plainDev(s)) || (s.length <= 4 || /^(wan|lan)/i.test(s) ? s.toUpperCase() :
		/[A-Z]/.test(s) ? s : s[0].toUpperCase() + s.slice(1).replace(/_/g, ' '));
}

/*
 * How a port or device of the kernel is shown. Nobody should have to read
 * pon0.4052 or phy1-ap0: every page, tooltip, chart and message takes the name
 * from here, in one of four ways (tests/pages/names.mjs reads all pages):
 *   portLabel(dev)  a socket:                       "LAN 1", "Fibre"
 *   devName(dev)    any device:                     "Fibre, VLAN 4052", "Home (WiFi 5 GHz)"
 *   wayName(dev)    what Internet traffic takes:    "Internet over LAN 1"
 *   plainText(text) a log line or message with names in it
 * What the router saves and is asked for keeps the kernel's name.
 *
 * DEVICES: the names the routers' kernels use -> what it is, n: the number in
 * the name. A router with other names gets a line here.
 */
const VPN_DEV = /^(wg|awg|ikev|ipsec|tailscale|tun|tap|zt|vpn)[0-9]*$/i;
const numbered = (name) => (n) => +n > 0 ? `${name} ${+n + 1}` : name;
const DEVICES = [
	[ /^lan([0-9]+)$/i, (n) => _('LAN %s').format(n) ],
	[ /^wan([0-9]+)$/i, (n) => _('WAN %s').format(n) ],
	[ /^wan$/i, () => _('WAN') ],
	[ /^pon[0-9]*$/, () => _('Fibre') ],
	[ /^(?:usb[0-9]*|usbwan)$/, () => _('USB tethering') ],
	[ /^(?:wwan|wwp|mbim|qmimux)[0-9]*[a-z0-9]*$/, () => _('Mobile modem') ],
	[ /^(?:eth|enp|end)([0-9]*)[a-z0-9]*$/, numbered(_('Ethernet')) ],
	[ /^(?:phy[0-9]+(?:\.[0-9]+)?-(?:ap|mesh)[0-9]+|wlan[0-9]+(?:-[0-9]+)?|ra[0-9]+|rai[0-9]+|wl[0-9]+)$/, () => _('WiFi') ],
	[ /^(?:phy[0-9]+(?:\.[0-9]+)?-sta[0-9]+|apcli[0-9a-z]*)$/, () => _('WiFi uplink') ],
	[ /^wg([0-9]*)$/, numbered(_('WireGuard VPN')) ],
	[ /^awg([0-9]*)$/, numbered(_('AmneziaWG VPN')) ],
	[ /^ikev2$/, () => _('IKEv2 VPN') ],
	/* counted from 1 */
	[ /^ipsec([0-9]*)$/, (n) => +n > 1 ? _('Site-to-Site VPN %s').format(n) : _('Site-to-Site VPN') ],
	[ /^tailscale[0-9]*$/, () => 'Tailscale' ],
	[ /^(?:tun|tap|zt|vpn)([0-9]*)[a-z0-9]*$/, numbered(_('VPN')) ],
	[ /^ppp[0-9]+$/, () => _('Internet (PPPoE)') ],
	[ /^ifb/, () => _('Smart Queues') ],
	[ /^(?:sit|gre|gretap|ip6tnl|6in4|6rd|ip6gre|erspan|teql)/, () => _('Tunnel') ],
	[ /^lo$/, () => _('This router') ],
	[ /^br-lan$/, () => netLabel('lan') ]
];
/* such names inside a text; "wan" and "lan" alone are words */
const IN_TEXT = /(?<![\w-])(?:pppoe(?:pt)?-[\w-]+|br-[\w-]+(?:\.\d+)?|phy\d+(?:\.\d+)?-\w+|(?:lan|wan|pon|eth|usb|wlan|rai?|wg|awg|ipsec|tailscale|wwan|ppp|tun|tap)\d+(?:\.\d+)?|usbwan|ifb4?[\w-]*|apcli\w+)(?![\w-])/g;

/* what the pages have read: the network configuration, the interfaces, the WiFi networks */
const known = { net: null, ifaces: [], wifi: {} };
const netSections = () => known.net ? Object.values(known.net) : uci.sections?.('network') || [];
const plainDev = (dev) => {
	for (const [ re, name ] of DEVICES) {
		const m = re.exec(dev);

		if (m) return name(m[1] || 0);
	}

	return null;
};

/* the port or VLAN below a device: a second PPPoE session sits on a macvlan */
function below(dev) {
	const d = netSections().find((s) => s?.['.type'] == 'device' && s.type == 'macvlan' && s.name == dev);

	return String(d?.ifname || dev || '');
}

/* the network that uses a device, as its own or as the one it makes */
function netOfDev(dev) {
	return netSections().find((s) => s?.['.type'] == 'interface' && s.device == dev)?.['.name'] ||
		known.ifaces.find((i) => i.l3_device == dev || i.device == dev)?.interface || null;
}

function devName(name) {
	const dev = below(name);

	if (!dev)
		return '';

	const plain = plainDev(dev), wifi = known.wifi[dev], session = /^(pppoe|pppoept|pppoa|l2tp|pptp|6in4|6rd)-(.+)$/.exec(dev);

	if (wifi)
		return [ wifi.sta ? _('WiFi uplink') : null, wifi.ssid, wifi.ssid ? `(${_('WiFi')} ${wifi.band})` : `${_('WiFi')} ${wifi.band}` ].filter(Boolean).join(' ');

	if (session) {
		const [ , how, net ] = session;
		const under = below(netSections().find((s) => s?.['.name'] == net)?.device || known.ifaces.find((i) => i.interface == net)?.device || '');
		const port = under && under[0] != '@' ? vlanDev(under, netSections().filter((s) => s?.['.type'] == 'device')).port : '';
		const over = isPon(port) ? _('fibre') : port ? portLabel(port) : '';
		const proto = /^pppoe/.test(how) ? 'PPPoE' : how.toUpperCase();

		return _('%s (%s)').format(net == 'wan' ? _('Internet') : netLabel(net), over ? _('%s over %s').format(proto, over) : proto);
	}

	if (plain)
		return plain;

	const { port, vid } = vlanDev(dev, netSections().filter((s) => s?.['.type'] == 'device')), net = netOfDev(dev);

	/* the port of a passthrough or a bridge mode goes to one router */
	if (vid) {
		const through = netSections().some((s) => s?.downstream == dev) || (bridgedWan(netSections())?.members || []).some((x) => x.dev == dev);

		return through ? _('%s to the router behind it, VLAN %s').format(devName(port), vid) :
			/^br-/.test(port) && net ? _('%s network').format(netLabel(net)) : _('%s, VLAN %s').format(devName(port), vid);
	}

	if (net)
		return net == 'lan' ? netLabel(net) : _('%s network').format(netLabel(net));

	return /^br-/.test(dev) ? _('%s network').format(netLabel(dev.slice(3))) : _('Another device');
}

/* do a port and the device at it make each other wait (pause frames)? st: netifd's status of the
   port; null: it cannot */
function pausing(st) {
	const f = st?.['flow-control'];

	return f?.supported?.length ? (f.negotiated ?? f.selected ?? []).length > 0 : null;
}

/* a socket: as on the router's back panel */
function portLabel(dev, role) {
	const d = String(dev || ''), plain = plainDev(d);

	if (role == 'wan' && !/^(lan|wan|pon)[0-9]/i.test(d) && !/^usb/.test(d))
		return _('WAN');

	return plain || (d ? devName(d) : '');
}

/* the way of Internet traffic: a LAN socket that carries it says so */
function wayName(dev) {
	const { port } = vlanDev(below(dev), netSections().filter((s) => s?.['.type'] == 'device')), name = devName(dev);

	return /^(lan|wan|eth)[0-9]*$/i.test(port) ? _('Internet over %s').format(name) : name;
}

const plainText = (text) => String(text ?? '').replace(IN_TEXT, (dev) => devName(dev));

/* A WiFi repeater (cortex/repeater.js): relayd's pseudo-bridge, a network
 * of this protocol whose "network" list joins the LAN and the station's
 * network. relayed(netcfg) -> { member network: relay section } over the
 * network config (uci sections, as an array or keyed by name). */
const RELAY_PROTO = 'relay';

function relayed(netcfg) {
	const out = {};

	Object.values(netcfg || {}).forEach((s) => {
		if (s?.proto == RELAY_PROTO && s['.type'] == 'interface')
			L.toArray(s.network).forEach((n) => out[n] = s['.name']);
	});

	return out;
}

/* Bridge mode (cortex/bridge.js): the fibre WAN with proto BRIDGE_PROTO
 * on a bridge device ("config device", type bridge) that joins a LAN port
 * and the fibre (pon0 or a VLAN on it). This router stays the ONT; a router
 * behind that LAN port dials PPPoE itself. bridgeOf(w, devs) is the
 * firmware's rule (in g2425g.voice; its answer comes in cortex.voice status,
 * read by cortex/bridgeui.js), copied for the pages and checked against it
 * by tests/wan: { device, sid, ports } or null. bridgedWan(netcfg) finds the
 * interface (uci sections, an array or keyed by name) whose bridge has a
 * fibre port: { iface, device, sid, ports, members, lan, pon, vid } or null.
 * members: its LAN side, [ { dev, port, vid } ]: the whole port ("lan4", vid
 * null) or only a VLAN on it ("lan4.100", the port itself stays in the LAN);
 * lan: the names of those ports. */
const BRIDGE_PROTO = 'none';

/* device name dev as { port, vid }: an 802.1q device section of that name in
 * devs, else "port.vid"; vid null for a port itself */
function vlanDev(dev, devs) {
	const d = (devs || []).find((x) => x?.type == '8021q' && x.name == dev && x.ifname && x.vid);
	const m = /^(.+)\.(\d+)$/.exec(dev);

	return d ? { port: String(d.ifname), vid: String(d.vid) } : { port: m ? m[1] : dev, vid: m ? m[2] : null };
}

function bridgeOf(w, devs) {
	if (w?.proto != BRIDGE_PROTO || typeof w.device != 'string' || w.device == '')
		return null;

	const d = Object.values(devs || {}).find((x) => x?.type == 'bridge' && x.name == w.device && (x['.type'] == null || x['.type'] == 'device'));

	return d ? { device: d.name, sid: d['.name'] ?? null, ports: L.toArray(d.ports).filter(Boolean) } : null;
}

function bridgedWan(netcfg) {
	const all = Object.values(netcfg || {});
	const devs = all.filter((s) => s?.['.type'] == 'device');

	for (const s of all) {
		const b = s?.['.type'] == 'interface' ? bridgeOf(s, devs) : null;
		const pon = b?.ports.find((p) => isPon(p));

		if (pon) {
			const members = b.ports.filter((p) => !isPon(p)).map((p) => Object.assign({ dev: p }, vlanDev(p, devs)));

			return Object.assign(b, { iface: s['.name'], members, lan: Array.from(new Set(members.map((x) => x.port))), pon, vid: vlanDev(pon, devs).vid });
		}
	}

	return null;
}

/* Passthrough (cortex/passthroughui.js, package g2425g-passthrough): the WAN
 * with proto PASSTHROUGH_PROTO on the fibre. This router dials PPPoE and
 * hands the address and the IPv6 prefix to the router behind a LAN port, so
 * it has none of its own. passthroughOf(w) is the firmware's rule (in
 * g2425g.voice), copied for the pages and checked against it by tests/wan:
 * { device, downstream, ports } or null. passthroughWan(netcfg) finds the
 * interface (uci sections, an array or keyed by name): { iface, own, device,
 * downstream, ports, port, tag, vid } or null. own: the interfaces that are
 * part of it (the WAN, the DHCPv6 half netifd makes, the one on the LAN port);
 * port and tag: the LAN port and its VLAN ID (null: the whole port); vid: the
 * fibre's VLAN. */
const PASSTHROUGH_PROTO = 'pppoept';

function passthroughOf(w) {
	if (w?.proto != PASSTHROUGH_PROTO || typeof w.device != 'string' || w.device == '')
		return null;

	const downstream = typeof w.downstream == 'string' && w.downstream != '' ? w.downstream : null;

	return { device: w.device, downstream, ports: [ downstream, w.device ].filter((x) => x != null) };
}

function passthroughWan(netcfg) {
	const all = Object.values(netcfg || {});
	const ifs = all.filter((s) => s?.['.type'] == 'interface');
	const devs = all.filter((s) => s?.['.type'] == 'device');
	const w = ifs.find((s) => passthroughOf(s));

	if (!w)
		return null;

	const p = passthroughOf(w);
	const lan = p.downstream ? vlanDev(p.downstream, devs) : null;
	const n = w['.name'];

	return Object.assign(p, { iface: n, port: lan?.port ?? null, tag: lan?.vid ?? null, vid: vlanDev(p.device, devs).vid,
		own: [ n, `${n}_6` ].concat(ifs.filter((s) => p.downstream && s.device == p.downstream).map((s) => s['.name'])) });
}

/* A router behind this one without a name of its own: its maker, else where it
 * is. Its address is the line's and changes, so it is no name. */
function routerName(vendor, port) {
	return vendor ? _('%s Router').format(vendor) : port ? _('Router on %s').format(portLabel(port)) : _('Router');
}

function upper(mac) {
	return String(mac || '').toUpperCase();
}

/* Locally administered: a private (randomised) address, as phones use on WiFi. */
function isPrivateMac(mac) {
	return (parseInt(String(mac).slice(1, 2), 16) & 2) == 2;
}

/* IPv6 order: global first, then ULA, link-local last. */
function rank6(a) {
	return isLinkLocal(a) ? 2 : isULA(a) ? 1 : 0;
}

/* Adds addresses once. odhcpd's DHCPv6 leases carry them as host routes
   ("2001:db8::5/128") while the neighbour table has them bare, so the
   prefix length goes and IPv6 is compared lower-case. */
function addAddrs(list, addrs) {
	(addrs || []).forEach((a) => {
		a = String(a || '').replace(/\/(32|128)$/, '');
		if (a.indexOf(':') >= 0) a = a.toLowerCase();
		if (a && list.indexOf(a) < 0)
			list.push(a);
	});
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

/* Device glyph (d-* in the theme sprite) guessed from the host name. */
function guessKind(name, wireless) {
	const n = String(name || '').toLowerCase();

	if (/iphone|android|pixel|galaxy|oneplus|xiaomi|redmi|phone|oppo|vivo|realme/.test(n)) return 'phone';
	if (/ipad|tablet|kindle|\btab\b/.test(n)) return 'tablet';
	if (/macbook|laptop|notebook|thinkpad|book|\bpc\b|desktop|imac|mac-?mini|workstation/.test(n)) return 'laptop';
	if (/tv|chromecast|roku|firestick|appletv|shield|bravia/.test(n)) return 'tv';
	if (/nas|server|pi\b|raspberry|proxmox|synology|qnap|unraid/.test(n)) return 'server';
	if (/router|gateway|udm|switch|\bap\b|access-?point|mesh/.test(n)) return 'router';

	return wireless ? 'phone' : 'generic';
}

/* ------------------------------------------------------------------
 * Facts and helpers every module shares, one copy each. data.js is the
 * bottom of the require graph (only baseclass, rpc, poll and uci), so any
 * cortex module can use them; tests/ssot guards the copies.
 * ------------------------------------------------------------------ */

/* IPv4 dotted quad (0-255 each), MAC (either case), host name (one
 * RFC 1123 label); IPv6 is isIp6() below */
const IP4 = /^(25[0-5]|2[0-4][0-9]|1?[0-9]?[0-9])(\.(25[0-5]|2[0-4][0-9]|1?[0-9]?[0-9])){3}$/;
const MAC = /^([0-9a-fA-F]{2}:){5}[0-9a-fA-F]{2}$/;
const HOSTNAME = /^[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/;
/* a whole name of such labels: example.com */
const isDomain = (v) => v.length <= 253 && v.split('.').every((l) => HOSTNAME.test(l));

/* "192.0.2.1" -> 3221225985, or null: the one IPv4 parser */
function ip2n(ip) {
	return IP4.test(ip) ? String(ip).split('.').reduce((n, o) => n * 256 + +o, 0) : null;
}

function n2ip(n) {
	return [ n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255 ].join('.');
}

/* prefix length -> netmask as a number (0 -> 0) */
const maskOf = (bits) => bits > 0 ? (0xffffffff << (32 - Math.min(32, bits))) >>> 0 : 0;

/* the network number of an address (string or number) at a prefix length, or null */
function netOf(ip, bits) {
	const n = typeof ip == 'number' ? ip : ip2n(ip);

	return n == null ? null : (n & maskOf(bits)) >>> 0;
}

/* is the IPv4 address in "a.b.c.d/n"? (/0 matches everything) */
function inCidr(ip, cidr) {
	const m = /^([0-9.]+)\/([0-9]{1,2})$/.exec(String(cidr || ''));
	const n = typeof ip == 'number' ? ip : ip2n(ip);

	return !!m && n != null && +m[2] <= 32 && ip2n(m[1]) != null && netOf(n, +m[2]) == netOf(m[1], +m[2]);
}

/*
 * A whole IPv6 address (eight groups, or fewer with one "::", an optional
 * IPv4 tail; no zone, no brackets): the one IPv6 check.
 */
function isIp6(a) {
	if (!/^[0-9a-f:.]+$/i.test(a || '') || (a.match(/::/g) || []).length > 1)
		return false;

	const g = a.split(':');
	const v4 = g[g.length - 1].indexOf('.') >= 0 ? g.pop() : null;
	const dbl = a.indexOf('::') >= 0;
	const n = g.filter((x) => x !== '').length + (v4 ? 2 : 0);

	if (v4 && !IP4.test(v4) || !g.every((x) => /^[0-9a-f]{0,4}$/i.test(x)))
		return false;
	if (!dbl && (a[0] == ':' || a[a.length - 1] == ':' || g.some((x) => x === '')))
		return false;
	if (dbl && (/^:[^:]/.test(a) || /[^:]:$/.test(a)))
		return false;

	return dbl ? n <= 7 : n == 8;
}

/* an IPv4 or a whole IPv6 address */
const isIp = (a) => IP4.test(a) || isIp6(a);

/* "2001:db8::1" -> "2001:db8:0:0:0:0:0:1" (eight groups), or '' */
function v6expand(a) {
	const h = String(a || '').split('::');

	if (h.length > 2) return '';

	const l = h[0] ? h[0].split(':') : [], r = h.length == 2 && h[1] ? h[1].split(':') : [];
	const fill = h.length == 2 ? 8 - l.length - r.length : 0;

	if (fill < 0 || l.length + fill + r.length != 8) return '';

	return l.concat(Array(fill).fill('0'), r).join(':');
}

/* IPv6 kinds by prefix: link-local fe80::/10, unique local fc00::/7 */
const isLinkLocal = (a) => /^fe[89ab][0-9a-f]:/i.test(String(a || ''));
const isULA = (a) => /^f[cd][0-9a-f]{2}:/i.test(String(a || ''));

/* IPv4 address (string or number) in 100.64.0.0/10, the shared address
 * space of carrier-grade NAT (and of Tailscale's tailnet) */
const isCGNAT = (ip) => inCidr(ip, '100.64.0.0/10');

/* not reachable from the Internet: this network (0/8), RFC 1918,
 * CGNAT, loopback, link-local and what a line without IPv4 of its own shows (DS-Lite) */
const PRIVATE4 = [ '0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16', '172.16.0.0/12', '192.0.0.0/24', '192.168.0.0/16' ];
const isPrivate4 = (ip) => PRIVATE4.some((c) => inCidr(ip, c));

/* Tailscale's address ranges (its own choice, fixed in tailscaled) */
const TAILNET4 = '100.64.0.0/10';
const TAILNET6 = 'fd7a:115c:a1e0::/48';
function isTailnet(ip) {
	const g = v6expand(ip).split(':').map((x) => parseInt(x, 16));

	return inCidr(ip, TAILNET4) || (g[0] == 0xfd7a && g[1] == 0x115c && g[2] == 0xa1e0);
}

/* "a, b c" / [ 'a b', 'c' ] -> [ 'a', 'b', 'c' ] (UCI lists and typed fields) */
const splitList = (v) => L.toArray(v).join(' ').split(/[ \t\r\n,]+/).filter(Boolean);

/* a routing table that is the main one: unset, 'main' or 254 */
const isMainTable = (t) => t == null || t === '' || [ 'main', '254' ].indexOf(String(t)) >= 0;

/* Wi-Fi bands: id -> label. The labels are not translated: the dashboard
 * stores the label as a preference and setup builds SSID suffixes from it. */
const BAND = { '2g': '2.4 GHz', '5g': '5 GHz', '6g': '6 GHz', '60g': '60 GHz' };

/* frequency in MHz -> band id, with the cut-offs of cortex-chanai's
 * band_of() (chanai.uc): below 3000 MHz 2.4 GHz, below 5930 5 GHz */
function freqBand(mhz) {
	const f = +mhz;

	if (!(f > 0)) return null;
	if (f > 45000) return '60g';

	return f < 3000 ? '2g' : f < 5930 ? '5g' : '6g';
}

/* a UCI wifi-device's band id: its band option, else what luci-rpc
 * getWirelessDevices (rinfo) says, else 11a hwmode = 5 GHz */
function bandOf(d, rinfo) {
	return d?.band || rinfo?.[d?.['.name']]?.config?.band || (/^11a/.test(d?.hwmode || '') ? '5g' : '2g');
}

/* a getWirelessDevices radio's band id: the config band or the frequency */
function radioBand(radio) {
	const band = radio?.config?.band;
	const f = freqBand(radio?.iwinfo?.frequency);

	if (band == '6g' || f == '6g') return '6g';
	if (band == '5g' || f == '5g') return '5g';
	if (band == '60g') return '60g';

	return '2g';
}

/* 5 GHz bonding blocks: the first channel of each block per width, as
 * cortex-chanai's BLOCKS_5G (chanai.uc); a fallback when it is not sent */
const CH5_BLOCKS = {
	40: [ 36, 44, 52, 60, 100, 108, 116, 124, 132, 140, 149, 157, 165, 173 ],
	80: [ 36, 52, 100, 116, 132, 149, 165 ],
	160: [ 36, 100, 149 ]
};

/* the [ first, last ] channel of the block a 5 GHz channel is in at a width, or null */
function block5(ch, width, blocks) {
	const n = (+width || 20) / 20;

	if (n == 1) return [ +ch, +ch ];

	const s = ((blocks || CH5_BLOCKS)[width] || []).filter((x) => ch >= x && ch <= x + 4 * (n - 1) && (ch - x) % 4 == 0)[0];

	return s != null ? [ s, s + 4 * (n - 1) ] : null;
}

/* the ranges of the charts and of Flows, in seconds */
const SPAN = { '1h': 3600, '1d': 86400, '1w': 7 * 86400, '1m': 30 * 86400 };

/* Wi-Fi signal grades: [ at least dBm, word, tone ]; below the last is Poor */
const SIGNAL_TIERS = [ [ -60, _('Excellent'), 'ok' ], [ -70, _('Good'), 'ok' ], [ -80, _('Fair'), 'warn' ] ];

/* WiFi generations: [ what wifiGen() gives, name, colour ] */
const WIFI_GEN = [ [ 7, 'WiFi 7', 'var(--u-blue)' ], [ '6e', 'WiFi 6E', 'var(--u-up)' ], [ 6, 'WiFi 6', 'var(--u-green)' ], [ 5, 'WiFi 5', 'var(--u-down)' ],
	[ 4, 'WiFi 4', 'var(--u-orange)' ], [ 0, _('Legacy'), 'var(--u-t4)' ] ];

/* WiFi generation of one direction, from the flags of its rate */
const rateGen = (r, band) => r?.eht ? 7 : r?.he ? (/^6/.test(band) ? '6e' : 6) : r?.vht ? 5 : r?.ht ? 4 : 0;

/* WiFi generation of a client: the newer one of its two directions */
function wifiGen(c) {
	const s = c.wireless?.sta || {}, on = [ s.rx, s.tx ].map((r) => rateGen(r, c.wireless?.iface?.radio?.band));

	return WIFI_GEN.find((g) => on.includes(g[0]))[0];
}

const genName = (gen) => WIFI_GEN.find((g) => g[0] === gen)?.[1] ?? null;

/* WiFi generation of a radio: the newest standard that its chip has for its band
   (iwinfo, "ac/ax/n") and that is switched on (htmode); null: nobody says. There
   is no WiFi 5 at 2.4 GHz, whatever a chip of both bands lists */
function radioGen(r) {
	if (!r.hwmodes || !r.htmode)
		return null;

	const on = { EHT: 7, HE: 6, VHT: 5, HT: 4 }[/^(EHT|HE|VHT|HT)\d/.exec(r.htmode)?.[1]] ?? 0;
	const gen = Math.max(0, ...r.hwmodes.split('/').map((m) => ({ be: 7, ax: 6, ac: r.bandId == '2g' ? 0 : 5, n: 4 })[m] ?? 0).filter((g) => g <= on));

	return gen == 6 && r.bandId == '6g' ? '6e' : gen;
}

/* streams sent and received: "2x2" */
const fmtMimo = (tx, rx) => tx && rx ? `${tx}x${rx}` : null;

/* What each direction of a WiFi client's link uses, by its last frames:
   { down, up }, each { gen, streams, mhz }, or null: nothing came that way yet.
   The router sends (tx) what the client downloads */
function linkWays(sta, band) {
	const way = (r) => {
		if (!r?.rate) return null;

		const gen = rateGen(r, band);

		/* 802.11n counts its streams in the rate's number; before it there was one */
		return { gen, streams: r.nss || (gen == 4 ? Math.floor((r.mcs || 0) / 8) + 1 : gen ? null : 1), mhz: r.mhz || null };
	};

	return { down: way(sta?.tx), up: way(sta?.rx) };
}

/* one value for both directions, or each with its own: "2 down, 1 up" */
const eachWay = (down, up) => down == null && up == null ? null : down === up ? `${down}` :
	[ down != null ? _('%s down').format(down) : null, up != null ? _('%s up').format(up) : null ].filter(Boolean).join(', ');

/* "VHT80" -> "80" */
const widthOf = (htmode) => (/(\d+)$/.exec(htmode || '') || [])[1];

/* the page with a client's panel, or with one of its views ("observability") */
const clientUrl = (mac, view) => `${L.url('admin/clients')}#${view ? `view=${view}&of` : 'client'}=${mac}`;

/* a part of one (0.085) -> "8.5%"; a load average of the kernel (16 bits of fraction) -> "0.42" */
const fmtShare = (v) => v == null || !isFinite(v) ? null : `${(v * 100).toFixed(1)}%`;
const fmtLoad = (v) => v == null ? null : (v / 2 ** 16).toFixed(2);
/* a share of airtime or of frames lost: fine, noticeable, much */
const shareTone = (v) => v <= .2 ? 'ok' : v <= .5 ? 'warn' : 'bad';

/* "36 (5 GHz, 80 MHz)" */
function chanText(channel, band, mhz) {
	const more = [ band, +mhz ? _('%d MHz').format(mhz) : null ].filter(Boolean).join(', ');

	return [ channel, more ? `(${more})` : null ].filter(Boolean).join(' ') || null;
}

function signalLevel(dbm) {
	if (dbm == null || dbm === '' || !isFinite(+dbm)) return null;

	const t = SIGNAL_TIERS.filter(([ min ]) => +dbm >= min)[0];

	return t ? { word: t[1], tone: t[2] } : { word: _('Poor'), tone: 'bad' };
}

/* The fibre (GPON) netdev. The router names it in cortex.gpon status
 * (netdev) when it knows; the kernel driver calls it pon0. */
const PON_DEV = 'pon0';
const ponDev = (gs) => gs?.netdev || PON_DEV;
const isPon = (dev) => /^pon[0-9]*$/.test(String(dev || '').split('.')[0]);

/* cortex.gpon status -> one word: no-rxinit, halted, registered, signal,
 * no-light or starting (in that order of priority); null without status.
 * The one reader of the status words: onu.state (O1..O7, O5 = registered),
 * sync and the g2425g-fibre service phase (starting, registering, up,
 * no-signal, no-rxinit, halted). Halted is the ONU's flag (halted) or the
 * service's phase; the driver reports O1 while halted. */
function fibreState(gs) {
	if (!gs) return null;
	if (gs.service?.phase == 'no-rxinit') return 'no-rxinit';
	if (gs.halted || gs.service?.phase == 'halted') return 'halted';
	if (gs.onu?.state == 'O5') return 'registered';
	if (gs.sync == 'locked') return 'signal';
	if (gs.service?.phase == 'no-signal' || gs.los) return 'no-light';

	return 'starting';
}

/* the fibre service's last message while it works towards registration;
 * null once it is up (its message then still names the registration) */
function fibreNote(gs) {
	const s = gs?.service;

	return s?.last && s.phase != 'up' ? s.last : null;
}

/* the fibre stack is installed: the router says so (fibre_service), or,
 * on firmware older than that field, it reports an ONU or the service,
 * or the g2425g-fibre config exists (uci must be loaded for that) */
function fibreInstalled(gs) {
	return !!(gs?.fibre_service || gs?.onu || gs?.service || uci.get('g2425g-fibre', 'main'));
}

/* "HH:MM" or "H:MM", 00:00-23:59: the rule of cortex-common parse_time() */
const HHMM = /^([01]?[0-9]|2[0-3]):[0-5][0-9]$/;
const vHHMM = (v) => HHMM.test(String(v ?? '').trim()) ? null : _('Enter a time (HH:MM).');

/* how long ago a Unix time was, in words; `empty` when there is none */
function ago(t, empty) {
	if (!t) return empty === undefined ? null : empty;

	const s = Math.max(0, Date.now() / 1000 - t);
	const rtf = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });

	/* the unit comes from the rounded value: 59.5 minutes is "1 hour ago",
	   not "60 minutes ago" */
	const m = Math.round(s / 60), h = Math.round(s / 3600);

	if (s < 60) return _('just now');
	if (m < 60) return rtf.format(-m, 'minute');
	if (h < 24) return rtf.format(-h, 'hour');

	return rtf.format(-Math.round(s / 86400), 'day');
}

/* a latency: one decimal under 10 ms */
const fmtMs = (v, empty) => v == null || v === '' ? (empty ?? '-') : `${+v < 10 ? (+v).toFixed(1) : Math.round(+v)} ms`;

/* a call's length: m:ss, h:mm:ss from an hour */
function fmtCallDur(s) {
	s = Math.max(0, Math.floor(+s || 0));
	const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, ss = String(s % 60).padStart(2, '0');

	return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

/* call log: the phone a call was on (g2425g-voice call records: device) */
const PHONE_NAMES = { webphone: _('Web Phone'), softphone: _('LAN softphone') };

function phoneLabel(dev) {
	const m = /^line([0-9]+)$/.exec(String(dev || ''));

	if (m) return +m[1] > 0 ? `${_('Phone port')} ${+m[1] + 1}` : _('Phone port');

	return PHONE_NAMES[dev] || dev;
}

/* call log: direction -> icon (missed: an incoming call not answered) */
const CALL_DIR = { in: 'phone-incoming', missed: 'phone-missed', out: 'phone-outgoing', internal: 'phone' };
const callIcon = (c) => c?.direction == 'in' ? (c.answered ? CALL_DIR.in : CALL_DIR.missed) :
	c?.direction == 'internal' ? CALL_DIR.internal : CALL_DIR.out;

/* date and time formats: in the browser's time zone, or in router time
 * with tz = the router's offset from UTC in seconds */
const DATETIME = { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' };
const TIMEOFDAY = { hour: 'numeric', minute: '2-digit' };
const dtfCache = {};

function fmtDateTime(sec, o) {
	if (sec == null || sec === '' || !isFinite(+sec)) return '';

	const tz = o?.tz;
	const opts = Object.assign({}, o?.format || DATETIME, tz != null ? { timeZone: 'UTC' } : {});
	const key = JSON.stringify(opts);
	const dtf = dtfCache[key] ??= new Intl.DateTimeFormat(undefined, opts);

	return dtf.format(new Date((+sec + (tz ?? 0)) * 1000));
}

/* a link speed in Mbit/s, the owner's way: "1 GbE", "2.5 GbE", "100 Mbps" */
function linkSpeed(mbps) {
	if (!(mbps > 0)) return null;
	if (mbps >= 1000) return `${+(mbps / 1000).toFixed(3)} GbE`;

	return `${mbps} Mbps`;
}

/* Device classes: the names (picker order), and the icon group of each,
 * as cortex-clientid's fingerprint.uc GROUP has them */
const CLASS_NAME = {
	phone: _('Phone'), tablet: _('Tablet'), laptop: _('Laptop'), desktop: _('Desktop'), tv: _('TV'), streaming: _('Streaming'),
	speaker: _('Speaker'), console: _('Game Console'), printer: _('Printer'), camera: _('Camera'), iot: _('Smart Home'),
	watch: _('Watch'), server: _('Server'), network: _('Network Device')
};
const KIND = Object.assign({}, CLASS_NAME, { router: _('Router'), generic: _('Device') });
const CLASS_GROUP = {
	phone: 'handheld', tablet: 'handheld', watch: 'watch', laptop: 'computer', desktop: 'computer', server: 'computer',
	tv: 'media', streaming: 'media', speaker: 'media', console: 'console', printer: 'printer', camera: 'camera',
	network: 'network', iot: 'iot'
};

/* ISP logos (by AS number), as the UniFi app shows them */
const ASN_LOGO = 'https://static.ui.com/asn/';
const ispLogo = (asn) => +asn > 0 ? `${ASN_LOGO}${+asn}_101x101.png` : null;

/* collectd's RAM-backed RRD files */
const RRD_DIR = '/tmp/rrd';
const rrdPath = (host, dev, plugin, file) => `${RRD_DIR}/${host}/${plugin || 'interface'}-${dev}/${file || 'if_octets'}.rrd`;

/* The project's GitHub repository (owner/name). The updater's repo
 * (cortex.update status: repo) can point at a fork; documentation links
 * leave it out so they stay on the project's own pages. */
const REPO_FALLBACK = 'dtechterminal/g2425g-openwrt';
const repoUrl = (path, st) => `https://github.com/${st?.repo || REPO_FALLBACK}${path || ''}`;

/* the Phone settings page (Settings > Hardware > Phone) */
const PHONE_PAGE = 'admin/settings/hardware/phone';

/* a stylesheet of cortex/, once per page: resolves once it has loaded.
 * They stand in one order and go off with the view that asked for them, so
 * a view looks the same whatever was shown before it (cortex/net.js) */
const CSS = [ 'set', 'app', 'dash', 'update' ];

function loadCss(name) {
	const sheet = (n) => document.querySelector(`link[data-cortex-${n}]`);
	const have = sheet(name);

	net.onLeave(() => { sheet(name).media = 'not all'; });

	if (have) {
		have.media = 'all';
		return have.cxReady || Promise.resolve();
	}

	const link = E('link', { 'rel': 'stylesheet', 'href': `${L.resource(`cortex/${name}.css`)}?v=${L.env.resource_version}`, [`data-cortex-${name}`]: '' });

	link.cxReady = new Promise((resolve) => {
		link.onload = link.onerror = () => resolve();
	});
	document.head.insertBefore(link, CSS.slice(CSS.indexOf(name) + 1).map(sheet).find(Boolean) || null);

	return link.cxReady;
}

/* SVG elements and browser-wide settings (localStorage, JSON) */
const SVG_NS = 'http://www.w3.org/2000/svg';

function svgEl(tag, attrs) {
	const el = document.createElementNS(SVG_NS, tag);

	Object.keys(attrs || {}).forEach((k) => el.setAttribute(k, attrs[k]));

	return el;
}

function store(key, val) {
	try {
		if (val === undefined)
			return JSON.parse(localStorage.getItem(key));

		localStorage.setItem(key, JSON.stringify(val));
	}
	catch (e) {}

	return null;
}

/* a status chip: cls off, info, ok, warn or bad (styles: app.css .u-chip);
   attrs: more attributes, e.g. { title } (not 'class') */
const chip = (t, cls, attrs) => E('span', Object.assign({}, attrs, { 'class': `u-chip${cls ? ` ${cls}` : ''}` }), [ t ]);

const sameMac = (sec, key, mac) => L.toArray(sec[key]).join(' ').toUpperCase().split(/\s+/).includes(mac);
/* the router's own records of a client: its reservation and the rule that blocks it */
const hostOf = (mac) => uci.sections('dhcp', 'host').find((h) => sameMac(h, 'mac', mac));
const blockOf = (mac) => uci.sections('firewall', 'rule').find((r) => sameMac(r, 'src_mac', mac) && /^(REJECT|DROP)$/.test(r.target) && r.enabled != '0');

return baseclass.extend({
	hostOf, blockOf,
	/* shared facts and helpers (see the block above) */
	pausing, IP4, isIp6, isIp, MAC, HOSTNAME, isDomain, MAC_RE: MAC,
	ip2n, ip4num: ip2n, n2ip, maskOf, netOf, inCidr, v6expand,
	isLinkLocal, isULA, isCGNAT, isPrivate4, TAILNET4, TAILNET6, isTailnet,
	splitList, isMainTable, RELAY_PROTO, relayed, BRIDGE_PROTO, bridgeOf, bridgedWan,
	vlanDev, PASSTHROUGH_PROTO, passthroughOf, passthroughWan, routerName,
	clientUrl, fmtShare, shareTone, fmtLoad,
	BAND, freqBand, bandOf, bandLabel: (id) => BAND[id] || id, CH5_BLOCKS, block5,
	SPAN, SIGNAL_TIERS, signalLevel, WIFI_GEN, wifiGen, genName, radioGen, fmtMimo, linkWays, eachWay, widthOf, chanText,
	PON_DEV, ponDev, isPon, fibreState, fibreNote, fibreInstalled,
	HHMM, vHHMM, ago, fmtMs, fmtCallDur, phoneLabel, CALL_DIR, callIcon,
	DATETIME, TIMEOFDAY, fmtDateTime, linkSpeed, speedName: linkSpeed,

	portTone(p) {
		if (!p.up) return 'down';
		if (!(p.speed > 0)) return 'connected';
		return p.speed > 1000 ? 'mg' : p.speed == 1000 ? 'ge' : 'fe';
	},
	FP_CDN: FP_BASE, ispLogo, RRD_DIR, rrdPath,
	REPO_FALLBACK, repoUrl, PHONE_PAGE,
	svgEl, store, chip,

	fmtBytes(n) {
		n = +n || 0;
		const u = [ 'B', 'KB', 'MB', 'GB', 'TB' ];
		let i = 0;

		while (n >= 1000 && i < u.length - 1) { n /= 1000; i++; }

		return `${n >= 100 || i == 0 ? n.toFixed(0) : n.toFixed(1)} ${u[i]}`;
	},

	/* a number of things in little room: 950, 1.2K, 3M */
	fmtCount(n) { return n >= 1e6 ? `${+(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${+(n / 1e3).toFixed(1)}K` : String(Math.round(n)); },

	/* a rate given in Mbit/s or kbit/s, with fmtRate's units; '-' when unknown or 0 */
	fmtMbit(m) { return +m > 0 ? this.fmtRate(+m * 1e6) : '-'; },
	fmtKbit(k) { return +k > 0 ? this.fmtRate(+k * 1e3) : '-'; },

	fmtRate(bps) {
		bps = +bps || 0;
		const u = [ 'bps', 'Kbps', 'Mbps', 'Gbps' ];
		let i = 0;

		while (bps >= 1000 && i < u.length - 1) { bps /= 1000; i++; }

		return `${bps >= 100 || i == 0 ? bps.toFixed(0) : bps.toFixed(1)} ${u[i]}`;
	},

	/* "3d 4h", "2h 5m", "7m", "40s"; o.long: every part, "3d 4h 5m 6s" */
	fmtDuration(s, o) {
		s = Math.max(0, Math.floor(+s || 0));
		const d = Math.floor(s / 86400), h = Math.floor(s / 3600) % 24, m = Math.floor(s / 60) % 60;

		if (o?.long) return `${d ? `${d}d ` : ''}${d || h ? `${h}h ` : ''}${m}m ${s % 60}s`;
		if (d) return `${d}d ${h}h`;
		if (h) return `${h}h ${m}m`;
		if (m) return `${m}m`;

		return `${s}s`;
	},

	/* poll.add, minus the run it makes at once when it starts the poller:
	   the view has just loaded the same data, so that run only doubled the
	   page's first requests. A view that opened with last answers, or
	   without some, runs it as soon as it shows (cortex/net.js) */
	poll(fn, interval) {
		const t0 = Date.now();

		net.again(fn);

		return poll.add(() => Date.now() - t0 < 2000 ? Promise.resolve() : fn(), interval);
	},

	/* what a page shows of the router: fn() when the router says that one of
	   the topics `on` changed (cortex-live TOPICS) or the feed `feed` brings
	   something, and every `rest` seconds all the same; without its stream
	   every `interval` seconds. feed: a name, or a function that lists
	   those needed now (a page with tabs); then call what this returns when
	   they are others */
	follow(fn, interval, { rest = 30, on = 'net clients', feed = null } = {}) {
		const wants = () => [].concat((typeof feed == 'function' ? feed() : feed) ?? []);
		let has = [];
		/* the page has just asked all of it */
		const t0 = Date.now();
		let t = t0, busy = false, more = false;
		const go = () => {
			/* LuCI stopped the polls (Save & Apply, the pause button): the news waits with them */
			if (!poll.active()) { t = 0; return Promise.resolve(); }
			if (busy) { more = true; return Promise.resolve(); }
			busy = true;
			t = Date.now();
			return Promise.resolve(fn()).finally(() => { busy = false; if (more) { more = false; go(); } });
		};

		net.again(go);
		poll.add(() => Date.now() - t0 < 2000 || net.live() && wants().every(net.fed) && Date.now() - t < rest * 1000 - 500 ? Promise.resolve() : go(), interval);
		if (on) net.onNews(on, go);

		const feeds = () => {
			const want = wants();

			has.forEach((n) => want.includes(n) || net.feed(n, null));
			want.forEach((n) => has.includes(n) || net.feed(n, go));
			has = want;
		};

		feeds();
		return feeds;
	},

	/* the counters of these devices, as the router's stream sends them, once
	   a second: fn({ dev: [ rx, tx ] bytes }, { dev: [ rx, tx ] bit/s } or
	   null at the first ones), while the view shows */
	liveCounters(names, fn) {
		let last = null;

		net.rates(names, (m) => {
			const ms = last ? m.t - last.t : 0;

			/* a clock that goes back: the router has restarted */
			if (ms >= 0 && last && ms < 950)
				return;

			const r = {};

			for (const n in ms > 0 ? m.d : {})
				if (last.d[n]) r[n] = m.d[n].map((v, i) => Math.max(0, (v - last.d[n][i]) * 8000 / ms));
			last = m;
			fn(m.d, ms > 0 ? r : null);
		});
	},

	/* fn() whenever the rates of the clients changed, while the view shows */
	liveRates(fn) {
		net.feed('activity', (m) => {
			if (m.all)
				live = new Map();
			Object.entries(m.c).forEach(([ mac, r ]) => live.set(mac, r));
			m.gone?.forEach((mac) => live.delete(mac));
			fn();
		});
	},

	/* the newest rates into a snapshot's clients; those the feed has nothing
	   about keep what the bandwidth monitor gave */
	setRates(clients) {
		if (net.fed('activity'))
			clients.forEach((c) => {
				const r = live.get(c.mac);

				if (r) {
					[ c.down, c.up, c.how ] = r;
					c.activity = c.down + c.up;
				}
			});

		return clients;
	},

	/* a client's rate (key: activity, down or up) as a node, null when there is none */
	clientRate(c, key, cls, arrow) {
		if (c[key] == null)
			return null;
		if (c.how == NONE && c.online)
			return E('span', { 'class': 'u-muted', 'data-tip': _('Hardware NAT forwards the traffic of this device without counting it, and the device shares its LAN port with others.') }, [ _('Not known') ]);

		return E('span', { 'class': (arrow && !c[key] ? 'u-muted' : cls) || null, 'data-tip': c.how == LEAST ? _('At least this much: hardware NAT forwards some of the traffic of this device without counting it.') : null },
			[ arrow ? E('span', { 'class': 'u-arrow' }, [ arrow ]) : '', c.how == LEAST ? '≥ ' : '', this.fmtRate(c[key]) ]);
	},

	/* what went through in 24 hours, as the lists of devices, radios and clients show it: { bytes, tip } */
	usageCell(u) {
		return u ? E('span', { 'data-tip': u.tip }, [ this.fmtBytes(u.bytes) ]) : null;
	},
	/* of a client, from the collector's answer (cortex.clientid list); null where it keeps none */
	clientDay(ident, mac) {
		const b = ident?.day?.clients?.[mac];

		return b ? { bytes: b[0] + b[1], tip: [ _('Since %s').format(this.fmtDateTime(ident.day.since)), `↓ ${this.fmtBytes(b[0])}  ↑ ${this.fmtBytes(b[1])}`, this.countNote(ident) ].filter(Boolean).join('\n') } : null;
	},

	/* said under totals of the bandwidth monitor, '' when they hold everything */
	countNote(snap) {
		const u = snap.uncounted;

		return u == 'all' ? _('These totals are too low: hardware NAT is on, and this router cannot count what it forwards.') :
			u == 'some' ? _('These totals can be too low: with hardware NAT on, this router counts a limited number of connections at a time.') : '';
	},

	board() { return quiet(callBoard(), {}); },

	/* netifd's interface dump, the built-in ports (in name order) and
	   luci-rpc getWirelessDevices, shared with data.load() (set.js and
	   wanform.js use these, not requests of their own) */
	/* UCI configs, any of them optional, loaded together; resolves the names
	 * that exist. LuCI asks for its unsaved-changes count (uci changes) after
	 * every uci.load() that loads something, so a load per config was one
	 * more request each (14 on the setup wizard). The requests still go out
	 * at once (uci.loadPackage); one uci.load() then takes them all. */
	loadOpt(names) {
		return Promise.all(names.map((n) => uci.loadPackage(n).then(() => n, () => null))).then((ok) => {
			const have = ok.filter(Boolean);

			return (have.length ? uci.load(have) : Promise.resolve()).then(() => have);
		});
	},

	ifaces: () => quiet(shared('ifaces', callIfaces), []),
	ports: () => quiet(shared('ports', callPorts), []),
	radios: () => quiet(shared('wireless', callWireless), {}),
	info() { return quiet(callInfo(), {}); },
	devStatus(name) { return quiet(callDevStatus(name), null); },
	/* luci-rpc network devices and DHCP leases, file.exec (raw: the caller handles errors) */
	netDevices: () => quiet(shared('devices', callDevices), {}),
	leases: () => quiet(callLeases(), {}),
	exec: (cmd, args) => callExec(cmd, args),
	/* cortex.isp status, or dflt when it fails */
	isp: (dflt) => quiet(callIsp(), dflt),
	/* the ISPs of several WANs: { <interface>: { asn, name, pending } }, or null */
	ispWans: (names) => quiet(callIspWans(names), null),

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
			]).then(([ fdb, ports ]) => {
				const names = ports.map((p) => p.name).sort().join(' ');
				const known = memo(`brif.${br}`);

				return (known?.names == names ? Promise.resolve(known.byNo) : Promise.all(ports.map((p) =>
					quiet(callRead(`${base}/brif/${p.name}/port_no`, false), '').then((no) => [ parseInt(no, 16), p.name ])
				)).then((pairs) => {
					const byNo = {};
					pairs.forEach(([ no, name ]) => { if (!isNaN(no)) byNo[no] = name; });
					memo(`brif.${br}`, { names, byNo });

					return byNo;
				})).then((byNo) => parseFdb(fdb).map((e) => ({ mac: e.mac, port: byNo[e.port], bridge: br, age: e.age })));
			});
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
	 * nlbwmon per-MAC counters for the current accounting period and the
	 * live rate per MAC: { conns, rx, tx, down, up } (bytes, bit/s). The
	 * client collector samples nlbwmon every 30 s and computes the rates
	 * (cortex.clientid list -> rates), so the browser does not run nlbw.
	 * Only while the collector is off or down is nlbw run here; the rates
	 * then come from this tab's own readings (null on the first one).
	 * Resolves to null when nlbwmon is missing or the ACL does not allow it.
	 */
	loadNlbw(ident) {
		const rates = ident?.rates;

		if (rates && typeof rates == 'object') {
			const out = {};

			Object.keys(rates).forEach((m) => out[upper(m)] = rates[m]);

			return Promise.resolve(out);
		}

		return quiet(callExec('/usr/sbin/nlbw', [ '-c', 'json', '-g', 'mac' ]), null).then((res) => {
			let j = null;

			try { j = (res && res.code == 0) ? JSON.parse(res.stdout) : null; }
			catch (e) { j = null; }

			if (!j || !Array.isArray(j.columns))
				return null;

			const col = {};
			const out = {};

			j.columns.forEach((c, i) => col[c] = i);

			const now = Date.now();

			(j.data || []).forEach((r) => {
				const mac = upper(r[col.mac]);
				const e = { conns: r[col.conns], rx: r[col.rx_bytes], tx: r[col.tx_bytes], down: null, up: null };
				const p = fallbackPrev[mac];

				/* the rule of history.rates() in the collector: rate from the
				   last two different readings, idle after 65 s unchanged */
				if (!p || p.rx != e.rx || p.tx != e.tx) {
					if (p && now > p.t)
						p.rate = [ Math.max(0, (e.rx - p.rx) * 8000 / (now - p.t)), Math.max(0, (e.tx - p.tx) * 8000 / (now - p.t)) ];

					fallbackPrev[mac] = { t: now, rx: e.rx, tx: e.tx, rate: p?.rate };
				}

				const q = fallbackPrev[mac];

				if (q.rate && now - q.t < 65000) { e.down = q.rate[0]; e.up = q.rate[1]; }
				else if (p) { e.down = 0; e.up = 0; }

				out[mac] = e;
			});

			Object.keys(fallbackPrev).forEach((m) => { if (!out[m]) delete fallbackPrev[m]; });

			return out;
		});
	},

	/* Radio and association data, also used by Settings without client details. */
	wireless() {
		return shared('wireless', callWireless).catch((e) => e.late ? e : {}).then((w) => Object.keys(w || {}).length ? w : quiet(callWirelessNetifd(), {})).then((wireless) => {
			/* not answered yet (cortex/net.js) */
			if (wireless?.late)
				return { radios: [], wifaces: [], late: true };

			const radios = [];
			const wifaces = [];

			Object.keys(wireless || {}).sort().forEach((name) => {
				const r = wireless[name] || {};
				const radio = {
					name: name,
					up: !!r.up,
					disabled: !!r.disabled || !!r.config?.disabled,
					band: BAND[radioBand(r)],
					bandId: radioBand(r),
					channel: r.config?.channel,
					htmode: r.config?.htmode ?? r.iwinfo?.htmode,
					phy: r.iwinfo?.phy ?? null,
					txpower: r.iwinfo?.txpower ?? null,
					setPower: r.config?.txpower ?? null,
					hwmodes: r.iwinfo?.hwmodes_text ?? null,
					htmodes: r.iwinfo?.htmodes ?? null,
					ifaces: []
				};

				(r.interfaces || []).forEach((wi) => {
					const w = {
						radio: radio,
						section: wi.section,
						ifname: wi.ifname,
						ssid: wi.config?.ssid,
						mode: wi.config?.mode,
						sta: wi.config?.mode == 'sta',
						network: (wi.config?.network || [])[0],
						up: !!wi.ifname && radio.up,
						clients: []
					};

					radio.ifaces.push(w);
					wifaces.push(w);
				});

				radios.push(radio);
			});

			return Promise.all([
				Promise.all(wifaces.map((w) => w.up ? quiet(callAssoc(w.ifname), []) : [])),
				Promise.all(wifaces.map((w) => w.up ? quiet(callIwinfo(w.ifname), {}) : {}))
			]).then(([ assocs, iw ]) => {
				/* a station (WiFi uplink) lists the access point it joined:
				   that is its link, not a client of this router */
				assocs.forEach((list, i) => {
					const w = wifaces[i];

					if (w.sta) w.link = (list || [])[0] || null;
					else w.clients = list || [];
				});
				iw.forEach((x, i) => {
					const w = wifaces[i];

					if (x.ssid) w.ssid = x.ssid;
					/* the configured mode stays ('ap', 'sta'); iwinfo's word
					   for it ("Master", "Client") goes beside it */
					if (x.mode) w.iwmode = x.mode;
					if (w.sta) Object.assign(w, { channel: x.channel ?? null, signal: x.signal ?? null, bitrate: x.bitrate ?? null });
					if (x.channel) w.radio.channel = x.channel;
					if (x.txpower != null) w.radio.txpower = x.txpower;
					if (x.hwmodes_text) w.radio.hwmodes = x.hwmodes_text;
					/* no band in the config: the channel's frequency tells */
					const fb = freqBand(x.frequency);
					if (fb && fb != '2g' && w.radio.bandId == '2g') { w.radio.bandId = fb; w.radio.band = BAND[fb]; }
				});

				wifaces.forEach((w) => { if (w.ifname) known.wifi[w.ifname] = { ssid: w.ssid, band: w.radio.band, sta: w.sta }; });

				return { radios, wifaces };
			});
		});
	},

	/*
	 * One snapshot of everything the views draw. Each call degrades to an
	 * empty value on error, so a box without Wi-Fi, WAN or DHCP still renders.
	 */
	load(polling = false, { bandwidth = true, counters = false } = {}) {
		// Devices reads interface counters and does not display per-client rates.
		/* the bridge tables go out with the first batch, for the bridges seen last time */
		const guess = memo('bridges') || [ 'br-lan' ];
		const fdbGuess = quiet(this.loadFdb(guess), {});
		/* the client list carries the collector's nlbwmon rates */
		const identP = callIdent().catch((e) => e.late ? e : null);

		return Promise.all([
			snapshotField('board', callBoard, polling, {}),
			this.info(),
			quiet(shared('ifaces', callIfaces), []),
			/* counters: the newest ones, the rest of it may be known already */
			Promise.all([ quiet(callDevices(), {}), counters && net.live() ? quiet(callSample(), {}) : null ]).then(([ d, s ]) => {
				for (const n in s?.d) if (d[n]?.stats) Object.assign(d[n].stats, { rx_bytes: s.d[n][0], tx_bytes: s.d[n][1] });
				return d;
			}),
			this.wireless(),
			quiet(callHints(), {}),
			quiet(callLeases(), {}),
			snapshotField('ports', () => shared('ports', callPorts), polling, []),
			quiet(callUci('network'), {}),
			bandwidth ? identP.then((ident) => ident?.late ? null : this.loadNlbw(ident)) : null,
			identP,
			this.deviceIcons()
		]).then(([ board, info, ifaces, devices, { radios, wifaces, late }, hints, leases, ports, netcfg, nlbw, ident ]) => {
			/* late: the WiFi or the client details have not been answered yet */
			if (ident?.late) { late = true; ident = null; }

			const bridges = Object.keys(devices).filter((d) => devices[d].bridge || devices[d].devtype == 'bridge');

			const same = bridges.slice().sort().join() == guess.slice().sort().join();

			if (!same) memo('bridges', bridges);

			return (same ? fdbGuess : quiet(this.loadFdb(bridges), {})).then((fdb) =>
				Object.assign(this.build({ board, info, ifaces, devices, radios, wifaces, hints, leases, ports, fdb, netcfg, nlbw, ident, late: !!late }), { late: !!late }));
		});
	},

	build(d) {
		const own = {};
		const clients = {};

		if (Object.keys(d.netcfg || {}).length) known.net = d.netcfg;
		if (d.ifaces?.length) known.ifaces = d.ifaces;

		Object.keys(d.devices).forEach((n) => {
			const mac = upper(d.devices[n].mac);
			if (mac) own[mac] = true;
		});

		/* Default route: the one the kernel uses (lowest metric; a WAN
		 * wins a tie over a LAN gateway kept as fallback). */
		let uplink = null;
		const wans = [];
		const apart = [];
		const cands = [];
		const relay = relayed(d.netcfg);
		/* a WAN in bridge mode has no address of its own: neither a WAN nor the uplink */
		const brw = bridgedWan(d.netcfg);
		/* nor has one in passthrough: its address is the router's behind */
		const ptw = passthroughWan(d.netcfg);

		d.ifaces.forEach((i) => {
			if (i.interface == 'loopback' || i.interface == brw?.iface || ptw?.own.includes(i.interface))
				return;

			const cfg = (d.netcfg || {})[i.interface] || {};
			/* an interface with its own routing table (ip4table/ip6table,
			 * e.g. a fibre ISP's voice VLAN) is never the uplink: netifd
			 * lists its default route, but only traffic from its own
			 * address uses it */
			const own = (t) => !isMainTable(t);
			const default4 = (i.route || []).filter((r) => r.target == '0.0.0.0' && r.mask == 0);
			const routes = own(cfg.ip4table) ? [] : default4;

			/* with a gateway it still leads out: the hosts on it are the ISP's */
			if (own(cfg.ip4table) && (default4.length || cfg.gateway))
				apart.push(i);

			/* netifd does not list a static interface's gateway as a route */
			if (!routes.length && !own(cfg.ip4table) && i.up && cfg.proto == 'static' && cfg.gateway && cfg.gateway != '0.0.0.0')
				routes.push({ target: '0.0.0.0', mask: 0, nexthop: cfg.gateway, static: true });

			if (!(i['dns-server'] || []).length && cfg.dns)
				i['dns-server'] = Array.isArray(cfg.dns) ? cfg.dns : String(cfg.dns).split(/\s+/);

			const routes6 = own(cfg.ip6table) ? [] : (i.route || []).filter((r) => r.target == '::' && r.mask == 0);
			/* a repeater's station network (or its IPv6 companion on "@net")
			 * is the LAN's own network, not a WAN */
			const rel = relay[i.interface] || relay[(/^@(.+)$/.exec(cfg.device || '') || [])[1]];
			const isWan = !rel && (/^wan|^wwan|^pppoe|^gpon|^modem/.test(i.interface) || routes.length || routes6.length);

			if (isWan && i.interface != 'lan')
				wans.push(i);

			if (i.up && (routes.length || routes6.length))
				cands.push({ iface: i, gateway: (routes[0] || routes6[0]).nexthop, v4: routes.length > 0,
					metric: +((routes[0] || routes6[0]).metric ?? i.metric ?? 0), wan: isWan && i.interface != 'lan', relay: !!rel });
		});
		/* IPv4 routes first (the dashboard's address and gateway are IPv4),
		 * then metric, then a WAN before the LAN */
		cands.sort((a, b) => (b.v4 - a.v4) || (a.metric - b.metric) || (b.wan - a.wan));
		if (cands.length) {
			const c = cands[0], i = c.iface;
			/* an additional PPPoE session sits on a macvlan of the port/VLAN */
			const mv = Object.values(d.netcfg || {}).find((s) => s?.['.type'] == 'device' && s.type == 'macvlan' && s.name == i.device);
			const dev = String(mv?.ifname || i.device || '');
			const cfg = (d.netcfg || {})[i.interface] || {};
			/* a WiFi uplink: this router is a client of another WiFi network */
			const sta = (d.wifaces || []).find((w) => w.sta && w.ifname && w.ifname == (i.l3_device || dev));

			uplink = { iface: i, gateway: c.gateway, metric: c.metric,
				/* fibre: PPPoE/IPoE on the GPON netdev (pon0 or a VLAN on it) */
				/* repeater: a WiFi station relayed into the LAN (cortex/repeater.js) */
				kind: /^pon\d/.test(dev) ? 'fibre' : c.relay ? 'repeater' : sta && c.wan ? 'wifi' : c.wan ? 'wan' : 'lan',
				wifi: sta || null,
				device: i.l3_device || dev, port: dev.split('.')[0],
				vlan: (/\.(\d+)$/.exec(dev) || [])[1] || null, proto: cfg.proto || i.proto,
				fallback: cands.slice(1).map((x) => x.iface.interface) };
		}

		/* the IPv4 subnets of the WAN interfaces and the voice VLAN: [ network, prefix length ] */
		const inNet = (a, net, bits) => bits > 0 && net != null && netOf(a, bits) === netOf(net, bits);
		const wanNets = wans.concat(apart).flatMap((i) => (i['ipv4-address'] || []).map((x) => [ ip2n(x.address), +x.mask ]))
			.filter(([ , bits ]) => bits >= 8 && bits < 32);

		const touch = (mac) => {
			mac = upper(mac);

			/* One device per MAC; entries without a usable MAC (incomplete
			 * neighbours, blank leases) never create a device. */
			if (!MAC.test(mac) || own[mac] || mac == '00:00:00:00:00:00' || mac == 'FF:FF:FF:FF:FF:FF')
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

		/* a client is the upstream gateway only when the route goes through it */
		const gw = uplink?.kind == 'lan' || uplink?.kind == 'repeater' ? uplink.gateway : null;
		const hidden = [];

		/* IPv4 subnets of the configured interfaces, to name a client's network. */
		const subnets = [];

		d.ifaces.forEach((i) => (i['ipv4-address'] || []).forEach((a) => {
			const n = ip2n(a.address), bits = +a.mask;

			if (n != null && bits > 0 && i.interface != 'loopback')
				subnets.push({ name: i.interface, net: netOf(n, bits), bits });
		}));

		const netNameOf = (ip) => {
			const n = ip2n(ip);

			return n == null ? null : subnets.find((x) => netOf(n, x.bits) == x.net)?.name ?? null;
		};
		const nets = (ip) => { const s = netNameOf(ip); return s ? netLabel(s) : null; };
		const idents = {};
		/* nobody is called offline by a bridge table that could not be read
		   (empty), nor before the WiFi and the client details have answered */
		const fdbKnown = !d.late && Object.keys(d.fdb || {}).length > 0;

		Object.keys(d.ident?.clients || {}).forEach((m) => idents[upper(m)] = d.ident.clients[m]);

		/* the name a device gave itself; dnsmasq keeps it on one lease only */
		const ownName = (mac) => String(clients[mac].lease?.hostname ||
			(idents[mac]?.name_source == 'dhcp' && idents[mac].name) || '').toLowerCase();
		/* names of the devices that are on WiFi, on a port or moving traffic */
		const present = new Set(Object.keys(clients).filter((mac) => clients[mac].wireless || d.fdb?.[mac] ||
			d.nlbw?.[mac]?.down + d.nlbw?.[mac]?.up > 0).map(ownName).filter(Boolean));

		const list = Object.keys(clients).map((mac) => {
			const c = clients[mac];
			const port = d.fdb[mac];

			c.ip6addrs.sort((a, b) => rank6(a) - rank6(b));
			c.ip = c.ipaddrs[0] || c.ip6addrs.filter((a) => !isLinkLocal(a))[0] || c.ip6addrs[0] || '';

			/* A MAC known only by an IPv6 link-local address, with no IPv4,
			 * lease, hostname or Wi-Fi association, says nothing about which
			 * device it is: often another interface or randomised MAC of a
			 * host that is already listed. Keep it out of the device list. */
			c.llonly = !c.ipaddrs.length && !c.lease && !c.lease6 && !c.name && !c.wireless &&
				c.ip6addrs.every((a) => isLinkLocal(a));
			/* seen on the bridged VLAN of a shared port: that port */
			c.port = c.wireless ? null : brw?.members.find((x) => x.dev == port?.port)?.port ?? port?.port;
			c.gateway = !!(gw && c.ipaddrs.indexOf(gw) >= 0);

			/* Name: alias > identified name > lease hostname > IP. The
			   backend's name already prefers the alias. */
			const id = idents[mac];

			c.hostname = c.name;
			c.ident = id || null;
			c.name = id?.name || c.name;
			/* the line's address, which is in none of our own networks, is the router's that it is passed to */
			c.behind = !!ptw && !c.wireless && c.ipaddrs.some((a) => [ null, ...ptw.own ].includes(netNameOf(a)));
			if (c.behind) c.port ??= ptw.port;
			c.kind = c.gateway || c.behind && !id?.class ? 'router' : CLASS_GLYPH[id?.icon] || CLASS_GLYPH[id?.class] || guessKind(c.name, !!c.wireless);
			c.os = id?.os || null;
			c.model = id?.model || null;
			c.dev = c.gateway ? null : this.devOf(id);
			/* unnamed: the matched device's name, as UniFi shows it */
			c.display = c.name || (devIcons && c.dev?.id ? c.dev.name : null) ||
				(c.behind ? routerName(isPrivateMac(mac) && !id?.vendor ? null : this.vendorOf(id, mac), ptw.port) : c.ipaddrs[0]) || mac;
			c.online = !!(c.wireless || c.seen || (c.lease && (c.lease.expires == null || c.lease.expires > 0)));

			if (c.wireless) {
				const s = c.wireless.sta;
				c.signal = s.signal;
				c.rxrate = (s.rx?.rate || 0) * 1000;
				c.txrate = (s.tx?.rate || 0) * 1000;
				c.rxbytes = s.rx?.bytes;
				c.txbytes = s.tx?.bytes;
				c.uptime = s.connected_time;
				c.ways = linkWays(s, c.wireless.iface.radio.band);
				/* the most of both directions */
				c.streams = Math.max(...[ c.ways.down, c.ways.up ].map((w) => w?.gen && w.streams || 0)) || null;
				c.mhz = Math.max(s.rx?.mhz || 0, s.tx?.mhz || 0) || +widthOf(c.wireless.iface.radio.htmode) || null;
				c.retries = s.tx?.packets > 0 && s.tx.retries != null ? s.tx.retries / (s.tx.packets + s.tx.retries) : null;
				c.via = `${c.wireless.iface.ssid || '?'} · ${c.wireless.iface.radio.band}`;
			}
			else {
				c.via = c.port ? this.portLabel(c.port) : _('Wired');
			}

			const pdev = c.port ? d.devices[c.port]?.link : null;
			const nl = d.nlbw ? d.nlbw[mac] : null;

			c.vendor = this.vendorOf(id, mac);
			c.network = nets(c.ip);
			c.tech = c.wireless ? [ genName(wifiGen(c)), fmtMimo(c.streams, c.streams) ].filter(Boolean).join(', ') : linkSpeed(pdev?.speed);
			c.experience = this.experience(c, pdev);
			c.rx_bytes = nl ? nl.rx : null;
			c.tx_bytes = nl ? nl.tx : null;
			c.down = nl ? nl.down : null;
			c.up = nl ? nl.up : null;
			/* what hardware NAT forwards, these readings may miss: no 0 that is not one */
			c.how = nl && d.ident?.uncounted == 'all' ? (c.down + c.up > 0 ? LEAST : NONE) : null;
			c.activity = (c.down != null) ? c.down + c.up : null;
			c.conns = nl ? nl.conns : null;
			c.day = this.clientDay(d.ident, mac);

			/* A phone, tablet, watch or private address that is not on WiFi,
			 * not in the bridge table and moves no traffic has left: only its
			 * lease (or an old neighbour entry) is still there. The same for
			 * the unused network card of a computer that is here under the
			 * same name with its other card. Any other wired device can be
			 * quiet for long: it has left when it does not answer the router
			 * any more (silent, from cortex-clientid; older ones do not say). */
			if (fdbKnown && !c.wireless && !c.gateway && !port && !(c.activity > 0) &&
			    (isPrivateMac(mac) || [ 'handheld', 'watch' ].includes(CLASS_GROUP[id?.class]) || present.has(ownName(mac)) || id?.silent === true)) {
				c.online = false;
				c.via = '';
			}

			return c;
		}).filter((c) => {
			if (c.llonly)
				hidden.push(c);

			/* Clients are the LAN's: hosts seen only on a WAN (the upstream
			 * gateway, other devices of the network the WAN is plugged into)
			 * are not listed. A wired host counts as WAN-side when every
			 * IPv4 address it has lies in a WAN interface's subnet. */
			const wanSide = !c.wireless && !c.lease && c.ipaddrs.length > 0 &&
				c.ipaddrs.every((a) => wanNets.some(([ net, bits ]) => inNet(a, net, bits)));

			return !c.llonly && !wanSide;
		}).sort((a, b) => (b.gateway - a.gateway) || (b.online - a.online) ||
			String(a.display).localeCompare(String(b.display), undefined, { numeric: true }));

		/* Devices seen earlier in this browser session stay listed as
		   offline after they drop out of the neighbour table. */
		let seen = {};

		try { seen = JSON.parse(sessionStorage.getItem(net.SEEN)) || {}; }
		catch (e) { seen = {}; }

		list.forEach((c) => {
			if (c.online)
				seen[c.mac] = { name: c.name, ip: c.ip, kind: c.kind };
		});

		Object.keys(seen).forEach((mac) => {
			/* late: it may still be among the WiFi clients */
			if (clients[mac] || d.late)
				return;

			const o = seen[mac];
			const id = idents[mac];
			const name = id?.name || o.name;

			list.push({
				mac: mac, ipaddrs: o.ip && o.ip.indexOf(':') < 0 ? [ o.ip ] : [], ip6addrs: [], ip: o.ip || '',
				name: name, display: name || o.ip || mac, kind: CLASS_GLYPH[id?.icon] || CLASS_GLYPH[id?.class] || o.kind || 'generic',
				ident: id || null, os: id?.os || null, model: id?.model || null, dev: this.devOf(id),
				online: false, stale: true, via: '', vendor: this.vendorOf(id, mac)
			});
		});

		/* not from a page that still waits for the names */
		try { if (net.old() == null) sessionStorage.setItem(net.SEEN, JSON.stringify(seen)); }
		catch (e) {}

		/* Physical ports (LAN/WAN), in a stable order. The board's role is
		 * the factory default; a port that carries an Internet interface
		 * (PPPoE, DHCP, ... on the port or a VLAN of it) is a WAN port. */
		const wanPorts = this.wanPorts(d.netcfg);
		const ports = (d.ports || []).map((p) => {
			const dev = d.devices[p.device] || {};
			const link = dev.link || {};
			const role = wanPorts.has(p.device) ? 'wan' : p.role;

			return {
				device: p.device,
				role: role,
				label: this.portLabel(p.device, role),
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
			/* bridgedWan() and whether netifd has it up */
			bridge: brw ? Object.assign({ up: !!d.ifaces.find((i) => i.interface == brw.iface)?.up }, brw) : null,
			/* passthroughWan() and whether its session is up */
			passthrough: ptw ? Object.assign({ up: !!d.ifaces.find((i) => i.interface == ptw.iface)?.up }, ptw) : null,
			lan: d.ifaces.filter((i) => i.interface == 'lan')[0] || null,
			ports: ports,
			clients: list,
			llonly: hidden,
			identify: d.ident != null,
			/* what hardware NAT forwards and the connection counters miss: 'all', 'some' or null */
			uncounted: d.ident?.uncounted ?? null,
			/* raw `uci get network` (session view): port VLAN profiles, cortex/vlanui.js */
			netcfg: d.netcfg || {}
		};
	},

	/* Glyph names a client can be given, in picker order. */
	classes: Object.keys(CLASS_NAME),
	classGlyph: (cls) => CLASS_GLYPH[cls] || 'generic',
	CLASS_NAME: CLASS_NAME,
	CLASS_GROUP: CLASS_GROUP,
	KIND: KIND,
	/* a class or glyph id -> its name (Device when unknown) */
	kindName: (id) => KIND[id] || KIND.generic,

	/* A note, vendor and model (strings, '' clears them) are kept across
	   updates that omit them; vendor and model left undefined keep the
	   alias's own. */
	setAlias(mac, name, alias, note, vendor, model) {
		const n = String(name || '').trim();
		const v = vendor === undefined ? alias?.vendor : vendor;
		const m = model === undefined ? alias?.model : model;

		if (!n && !alias?.icon && !alias?.class && !note && !v && !m)
			return note === undefined ? callIdentDel(mac) : callIdentSet(mac, undefined, undefined, undefined, '', '', '');

		/* undefined keys are left out of the request */
		return callIdentSet(mac, n || undefined, alias?.icon || undefined, alias?.class || undefined, note, vendor, model);
	},

	refreshIdent: (mac) => quiet(callIdentRefresh(mac), null),
	searchDevices: (q, category, limit) => callIdentSearch(q, category, limit),
	setIconOverride: (mac, selection) =>
		callIdentOverride(mac, selection?.dev_id ?? undefined, selection?.dev_id ? undefined : selection?.glyph),

	/* "Device icons from ui.com": on unless turned off; asked once per
	   session (cortex-clientid missing: off) */
	deviceIcons() {
		if (devIcons == null)
			devIcons = memo('devIcons');

		if (devIcons != null)
			return Promise.resolve(devIcons);

		/* the promise is kept, so callers during the first request share it */
		return devIconsP ??= quiet(callIdentGetSet(), {}).then((r) => {
			devIcons = r?.device_icons ?? false;
			memo('devIcons', devIcons);
			devIconsP = null;

			return devIcons;
		});
	},

	setDeviceIcons(on) {
		return callIdentSetSet(!!on).then((r) => {
			devIcons = !!r?.device_icons;
			memo('devIcons', devIcons);

			return devIcons;
		});
	},

	/* The matched device of a cortex-clientid entry: { id, vid, name, vendor } */
	devOf(id) {
		const ok = (n) => Number.isInteger(n) && n > 0;

		return id && (ok(id.dev_id) || ok(id.dev_vendor_id))
			? { id: ok(id.dev_id) ? id.dev_id : null, vid: ok(id.dev_vendor_id) ? id.dev_vendor_id : null, name: id.dev_name || null, vendor: id.dev_vendor || null }
			: null;
	},

	/* Image URLs of a client's device for a box of px CSS pixels:
	   { src, srcset } or null (no match, or device icons turned off). */
	devImage(dev, px) {
		if (!devIcons || !dev || !(dev.id || dev.vid))
			return null;

		const pick = (n) => FP_SIZES.filter((s) => s >= n)[0] || FP_SIZES[FP_SIZES.length - 1];
		const url = (n) => dev.id ? `${FP_BASE}${dev.id}_${n}x${n}.png` : `${FP_BASE}vendors/${dev.vid}_${n}x${n}.png`;
		const a = pick(px), b = pick(px * 2);

		return { src: url(a), srcset: b != a ? `${url(a)} 1x, ${url(b)} 2x` : null };
	},

	/* Ports an upstream interface sits on: any interface but the LAN and
	 * loopback with an upstream protocol, on the port itself, a dotted
	 * VLAN (lan4.100), an 802.1q device section on the port, or a macvlan
	 * (an additional PPPoE session) on either. */
	wanPorts(netcfg) {
		const cfg = netcfg || {};
		const set = new Set();
		const devOf = (name) => Object.values(cfg).find((s) => s?.['.type'] == 'device' && s.name == name);

		Object.keys(cfg).forEach((n) => {
			const s = cfg[n];

			if (s?.['.type'] != 'interface' || n == 'lan' || n == 'loopback' || s.disabled == '1')
				return;
			if (![ 'pppoe', 'dhcp', 'dhcpv6', 'static', 'pppoa', 'l2tp', 'pptp', PASSTHROUGH_PROTO ].includes(s.proto))
				return;

			let dev = String(s.device || (Array.isArray(s.ifname) ? s.ifname[0] : s.ifname) || '');
			const vd = devOf(dev);
			if (vd && /^8021ad|^8021q|^macvlan/.test(vd.type || '') && vd.ifname)
				dev = String(vd.ifname);
			if (dev && !/^(br-|@)/.test(dev))
				set.add(dev.split('.')[0]);
		});

		return set;
	},

	netLabel: netLabel,

	portLabel, devName, wayName, plainText,

	/* load() of a page with the router's picture (no traffic per client) and its provider, which view.isp has then */
	start(view, ...more) {
		return Promise.all([ this.useStyles(), this.load(false, { bandwidth: false }), this.isp(null), ...more ]).then((r) => { view.isp = r[2]; return r[1]; });
	},

	/* what the names need, for a page that does not load a snapshot */
	learnNames() {
		return Promise.all([ this.ifaces(), this.wireless(), quiet(callUci('network'), null) ]).then(([ ifaces, , net ]) => {
			if (ifaces.length) known.ifaces = ifaces;
			if (net) known.net = net;
		});
	},

	/* bridge mode b (bridgedWan(), snap.bridge) in words: "LAN 4 ↔ Fibre (VLAN 100)",
	 * "LAN 4 (VLAN 100) ↔ Fibre (VLAN 100)" when only that VLAN of the port is bridged */
	bridgeText(b) {
		const lan = (b?.members || []).map((x) => x.vid ? _('%s (VLAN %s)').format(this.portLabel(x.port), x.vid) : this.portLabel(x.port)).join(', ') || '-';

		return b?.vid ? _('%s ↔ Fibre (VLAN %s)').format(lan, b.vid) : _('%s ↔ Fibre (all VLANs)').format(lan);
	},

	/* passthrough p (passthroughWan(), snap.passthrough) in words:
	 * "Fibre (VLAN 100) → LAN 1 (VLAN 100)" */
	passthroughText(p) {
		const lan = !p?.port ? '-' : p.tag ? _('%s (VLAN %s)').format(this.portLabel(p.port), p.tag) : this.portLabel(p.port);

		return p?.vid ? _('Fibre (VLAN %s) → %s').format(p.vid, lan) : _('Fibre → %s').format(lan);
	},

	/* The device whose counters represent "internet" traffic. */
	trafficDevice(snap) {
		const w = snap.uplink?.kind != 'lan' && snap.uplink?.iface || snap.wans.filter((i) => i.up)[0] || (snap.uplink && snap.uplink.iface);

		if (w)
			return { name: w.l3_device || w.device, label: netLabel(w.interface) };

		if (snap.lan)
			return { name: snap.lan.l3_device || snap.lan.device, label: netLabel(snap.lan.interface) };

		return null;
	},

	vendorOf(id, mac) {
		const vendor = id?.vendor || (id?.dev_match == 'model' ? id.dev_vendor : null);

		if (vendor)
			return vendor;

		return isPrivateMac(mac) ? _('Private') : null;
	},

	/*
	 * A heuristic, not a measurement: wired clients on a full-duplex port
	 * are Excellent; Wi-Fi clients are graded by signal.
	 */
	experience(c, link) {
		if (c.wireless) {
			return signalLevel(c.signal)?.word ?? null;
		}

		if (link && link.carrier !== false && link.speed > 0)
			return link.duplex == 'half' ? _('Fair') : _('Excellent');

		return null;
	},

	/* Icons come from the theme sprite (luci-theme-cortex is a dependency). */
	icon(name, cls) {
		const svg = document.createElementNS(SVG_NS, 'svg');
		const use = document.createElementNS(SVG_NS, 'use');
		const base = L.env.resource.replace(/\/resources\/?$/, '/cortex');

		svg.setAttribute('class', cls || 'cx-icon');
		svg.setAttribute('aria-hidden', 'true');
		use.setAttribute('href', `${base}/icons.svg?v=${L.env.resource_version}#${/^[id]-/.test(name) ? name : `i-${name}`}`);
		svg.appendChild(use);

		return svg;
	},

	/* The views' stylesheet; resolves once it has loaded, so views do not
	   flash unstyled. */
	useStyles() {
		/* Another theme is active: use the light fallback tokens. */
		if (!document.querySelector('link[data-cortex-app]') && !getComputedStyle(document.documentElement).getPropertyValue('--u-blue'))
			document.body.classList.add('u-fallback');

		return loadCss('app');
	},

	loadCss: loadCss,

	/* a separate scale from SIGNAL_TIERS on purpose: four bars, not words */
	signalBars(dbm) {
		const q = (dbm == null) ? 0 : (dbm >= -55 ? 4 : dbm >= -65 ? 3 : dbm >= -73 ? 2 : dbm >= -82 ? 1 : 0);

		return E('span', { 'class': `cx-bars q${q}`, 'title': (dbm != null) ? `${dbm} dBm` : '' }, [
			E('i'), E('i'), E('i'), E('i')
		]);
	}
});
