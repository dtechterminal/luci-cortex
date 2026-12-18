'use strict';
'require baseclass';
'require rpc';
'require uci';
'require cortex.data as data';
'require cortex.set as set';
'require cortex.wan as wan';

/*
 * WiFi as the Internet connection (Settings › Internet): this router joins
 * another WiFi network as a client and routes to it. It keeps its own LAN,
 * DHCP, firewall and NAT, as with any other WAN. The uplink is
 *   a wifi-iface   mode sta on one radio, network NET, with the ssid (and
 *                  bssid), encryption and key of the network it joins;
 *   NET            a DHCP interface without a device option: netifd puts
 *                  the station in it by the wifi-iface's network;
 *   NET6           its DHCPv6 companion on "@NET" (cortex/wan.js
 *                  companion(), so the WAN list shows one connection),
 * both in the wan zone. An uplink set up elsewhere (LuCI's Join Network
 * writes the same) is found by its wifi-iface and edited the same way.
 * Everything here only stages UCI changes; applying is LuCI's Save &
 * Apply. Licensed to the public under the Apache License 2.0.
 *
 * The subnet check: a WAN whose IPv4 subnet overlaps a local network
 * (most routers hand out 192.168.1.x, which is this router's LAN too)
 * cannot route; moveTarget() picks a free subnet of the same size next
 * to the LAN, and stageMove() moves the LAN there with its fixed DHCP
 * addresses and port forwards.
 */

/* the wireless scan, as LuCI's Join Network asks it (iwinfo picks or makes
   an interface on the radio) */
const callScan = rpc.declare({ object: 'iwinfo', method: 'scan', params: [ 'device' ], nobatch: true, expect: { results: [] } });

/* the uplink's network: the name LuCI's Join Network gives it, which
   data.js already counts as a WAN */
const NET = 'wwan';
const STA = 'sta';
/* a new uplink sits behind the WANs already there by this much metric */
const METRIC_STEP = 10;

/*
 * A scan result's security (rpcd iwinfo: { enabled, wpa: [ 1, 2, 3 ],
 * authentication: [ 'psk', 'sae', '802.1x', 'owe' ], wep }) -> the wifi-iface
 * "encryption" this page writes (names: set.SEC_NAME), or null for one it
 * does not set up (WPA Enterprise, WEP).
 */
function encOf(e) {
	const auth = L.toArray(e?.authentication);
	const wpa = L.toArray(e?.wpa).map(Number);

	if (!e?.enabled) return 'none';
	if (e.wep || auth.indexOf('802.1x') >= 0) return null;
	if (auth.indexOf('owe') >= 0) return 'owe';
	if (auth.indexOf('sae') >= 0) return auth.indexOf('psk') >= 0 ? 'sae-mixed' : 'sae';
	if (auth.indexOf('psk') >= 0) return wpa.indexOf(1) >= 0 ? (wpa.some((v) => v > 1) ? 'psk-mixed' : 'psk') : 'psk2';

	return null;
}

/* the encryptions a typed-in (hidden) network may use, strongest first */
const ENC_CHOICES = [ 'sae-mixed', 'sae', 'psk2', 'psk-mixed', 'owe', 'none' ];

/* "a.b.c.d/n" -> [ network number, n ], or null */
function cidrOf(c) {
	const m = /^([0-9.]+)\/([0-9]{1,2})$/.exec(String(c || ''));
	const n = m ? data.ip2n(m[1]) : null;

	return n != null && +m[2] <= 32 ? [ data.netOf(n, +m[2]), +m[2] ] : null;
}

/* do two subnets ("a.b.c.d/n") share any address? */
function overlaps(a, b) {
	const x = cidrOf(a), y = cidrOf(b);

	if (!x || !y) return false;

	const bits = Math.min(x[1], y[1]);

	return data.netOf(x[0], bits) == data.netOf(y[0], bits);
}

return baseclass.extend({
	NET, STA, ENC_CHOICES, encOf, overlaps,

	/* the companion name (cortex/wan.js "<name>6") */
	net6: (n) => `${n || NET}6`,

	/* the radios: [ { name, band, disabled } ] (rinfo: set.radios(), for the band) */
	radios(rinfo) {
		return uci.sections('wireless', 'wifi-device').map((d) => ({ name: d['.name'], band: data.bandOf(d, rinfo), disabled: d.disabled == '1' }));
	},

	/* WiFi uplinks: station wifi-ifaces whose network is in the wan zone
	   -> [ { sid, s, net, radio } ] */
	uplinks() {
		const zn = L.toArray(set.wanZone()?.network);

		return uci.sections('wireless', 'wifi-iface').filter((s) => s.mode == STA).map((s) => ({
			sid: s['.name'], s, net: L.toArray(s.network).filter((n) => zn.indexOf(n) >= 0)[0], radio: s.device
		})).filter((u) => u.net && uci.get('network', u.net));
	},

	/* the uplink whose network is n (or the first one), or null */
	uplink(n) {
		return this.uplinks().filter((u) => n == null || u.net == n)[0] || null;
	},

	/* is network n a WiFi uplink (its WAN row opens the WiFi editor) */
	isUplink(n) {
		return !!n && !!this.uplink(n);
	},

	/* the radio sections that carry an uplink */
	uplinkRadios() {
		return this.uplinks().map((u) => u.radio).filter(Boolean);
	},

	/* the editor's values for uplink u (null: a new one) */
	read(u) {
		const s = u?.s;
		const c6 = u ? wan.companion(u.net) : null;

		return {
			radio: s?.device || '', ssid: s?.ssid || '', bssid: s?.bssid || '',
			enc: set.enc(s) || 'none', key: s?.key || '',
			v6: u ? !!c6?.ours : true
		};
	},

	/*
	 * Stage uplink u (null: a new one) from v: { radio, ssid, bssid, enc,
	 * key, v6 }. A new one gets a metric behind the WANs already there, so
	 * a connection that is up stays in front, and joins WAN Mode
	 * (cortex-multiwan) when that is loaded. A radio that is off is
	 * turned on.
	 */
	save(u, v) {
		const z = set.wanZone();
		const join = (x) => { const l = L.toArray(set.wanZone()?.network); if (z && l.indexOf(x) < 0) set.put('firewall', z['.name'], 'network', l.concat([ x ])); };
		const n = u?.net || NET;
		const six = this.net6(n);
		let sid = u?.sid;

		if (!u) {
			const others = wan.wans().filter((w) => w['.name'] != n);

			if (!uci.get('network', n)) uci.add('network', 'interface', n);
			set.put('network', n, 'proto', 'dhcp');
			if (others.length)
				set.put('network', n, 'metric', String(others.reduce((a, w) => Math.max(a, +w.metric || 0), 0) + METRIC_STEP));
			join(n);
			wan.mwanJoin(n);
			sid = uci.add('wireless', 'wifi-iface');
		}

		const put = (k, x) => set.put('wireless', sid, k, x);
		const open = set.isOpen(v.enc);

		put('device', v.radio);
		put('mode', STA);
		put('network', u ? u.s.network : n);
		put('ssid', v.ssid);
		put('bssid', v.bssid || null);
		/* a key written with a cipher suffix (psk2+ccmp) stays as it is */
		if (set.enc(u?.s) != v.enc) put('encryption', v.enc);
		put('key', open ? null : v.key);
		put('disabled', null);
		if (uci.get('wireless', v.radio, 'disabled') == '1')
			set.put('wireless', v.radio, 'disabled', null);

		/* IPv6 from the network it joins (DHCPv6 / SLAAC) */
		const c6 = wan.companion(n);

		if (v.v6 && !c6) {
			uci.add('network', 'interface', six);
			set.put('network', six, 'proto', 'dhcpv6');
			set.put('network', six, 'device', `@${n}`);
			join(six);
		}
		else if (!v.v6 && c6?.ours)
			wan.drop(six);
	},

	/* remove uplink u: its wifi-iface, network, companion and WAN Mode entry */
	remove(u) {
		if (!u) return;

		uci.remove('wireless', u.sid);
		if (wan.companion(u.net)?.ours) wan.drop(this.net6(u.net));
		wan.drop(u.net);
		if (uci.get('cortex-multiwan', u.net)?.['.type'] == 'wan') uci.remove('cortex-multiwan', u.net);
	},

	/*
	 * Networks the radio can hear: one row per name (the strongest of its
	 * access points), strongest first; hidden networks are left out.
	 * -> Promise of [ { ssid, bssid, channel, mhz, band, signal, enc, aps } ];
	 * rejects when the scan fails.
	 */
	scan(radio) {
		return callScan(radio).then((l) => this.networks(l));
	},

	networks(l) {
		const by = {};

		(Array.isArray(l) ? l : []).forEach((r) => {
			if (!r?.ssid) return;

			const x = { ssid: r.ssid, bssid: String(r.bssid || '').toLowerCase(), channel: +r.channel || null, mhz: +r.mhz || null,
				band: r.band ? `${r.band}g` : data.freqBand(r.mhz), signal: r.signal != null ? +r.signal : null,
				enc: encOf(r.encryption), aps: 1 };
			const o = by[x.ssid];

			if (!o) by[x.ssid] = x;
			else if ((x.signal ?? -999) > (o.signal ?? -999)) by[x.ssid] = Object.assign(x, { aps: o.aps + 1 });
			else o.aps++;
		});

		return Object.values(by).sort((a, b) => (b.signal ?? -999) - (a.signal ?? -999));
	},

	/*
	 * WANs whose IPv4 subnet overlaps a local network, from the live
	 * interfaces (network.interface dump):
	 * -> [ { wan, wanNet, lan, lanNet } ]
	 */
	clashes(ifaces) {
		const live = {};
		const out = [];

		(ifaces || []).forEach((i) => live[i.interface] = i);
		wan.wans().forEach((w) => {
			const a = (live[w['.name']]?.['ipv4-address'] || [])[0];
			const wn = a ? cidrOf(`${a.address}/${a.mask}`) : null;

			/* a /0../7 is no subnet (a point-to-point or odd lease) */
			if (!wn || wn[1] < 8) return;

			const wanNet = `${data.n2ip(wn[0])}/${wn[1]}`;

			set.lans().forEach((l) => {
				const ln = set.subnet(l);

				if (ln && overlaps(wanNet, ln))
					out.push({ wan: w['.name'], wanNet, lan: l['.name'], lanNet: ln });
			});
		});

		return out;
	},

	/*
	 * A new address for local network lan (a static interface) that
	 * overlaps none of avoid ("a.b.c.d/n" subnets) or the other local
	 * networks: the next subnet of the same size within its /16 (from
	 * 192.168.1.0/24: 192.168.2.0/24), with the router at the same host
	 * part. -> { address, netmask, cidr, offset } or null (no static
	 * address, or a network wider than a /16).
	 */
	moveTarget(lan, avoid) {
		const s = uci.get('network', lan);
		const c = set.cidr(s);
		const m = c && /^([0-9.]+)\/([0-9]+)$/.exec(c);
		const bits = m ? +m[2] : 0;

		if (!m || bits < 16 || bits > 30) return null;

		const ip = data.ip2n(m[1]);
		const net = data.netOf(ip, bits);
		const size = 2 ** (32 - bits);
		const base = data.netOf(net, 16);
		const taken = (avoid || []).concat(set.lans().filter((l) => l['.name'] != lan).map((l) => set.subnet(l)).filter(Boolean));

		for (let k = 1; k * size < 65536; k++) {
			const n = (base + ((net - base + k * size) % 65536)) >>> 0;
			const cidr = `${data.n2ip(n)}/${bits}`;

			if (!taken.some((t) => overlaps(t, cidr)))
				return { address: data.n2ip((n + (ip - net)) >>> 0), netmask: set.bits2mask(bits), cidr, offset: (n - net) | 0 };
		}

		return null;
	},

	/*
	 * Stage the move of local network lan to t (moveTarget()): its address,
	 * and the fixed DHCP addresses and port forward targets in its old
	 * subnet, which keep their host part. The DHCP range is kept as an
	 * offset (dnsmasq start/limit), so it moves along by itself.
	 */
	stageMove(lan, t) {
		const old = set.subnet(uci.get('network', lan));
		const moved = (ip) => old && data.inCidr(ip, old) ? data.n2ip((data.ip2n(ip) + t.offset) >>> 0) : null;

		/* "a.b.c.d/n" stays in that form (LuCI writes either) */
		const slash = String(L.toArray(uci.get('network', lan, 'ipaddr'))[0] || '').indexOf('/') > 0;

		set.put('network', lan, 'ipaddr', slash ? `${t.address}/${t.cidr.split('/')[1]}` : t.address);
		if (!slash)
			set.put('network', lan, 'netmask', t.netmask);

		uci.sections('dhcp', 'host').forEach((h) => {
			const ips = L.toArray(h.ip);
			const nw = ips.map((ip) => moved(ip) || ip);

			if (nw.join() != ips.join()) set.put('dhcp', h['.name'], 'ip', Array.isArray(h.ip) ? nw : nw[0]);
		});
		uci.sections('firewall', 'redirect').forEach((r) => {
			const nw = moved(r.dest_ip);

			if (nw) set.put('firewall', r['.name'], 'dest_ip', nw);
		});
	}
});
