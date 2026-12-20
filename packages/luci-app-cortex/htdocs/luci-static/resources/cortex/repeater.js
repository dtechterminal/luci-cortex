'use strict';
'require baseclass';
'require uci';
'require cortex.data as data';
'require cortex.set as set';
'require cortex.wan as wan';
'require cortex.wifiwan as wifiwan';

/*
 * WiFi repeater (Settings › Internet): this router joins another WiFi
 * network as a client and extends it. Devices on its LAN ports and WiFi
 * get their addresses from the main router, on the main router's subnet.
 * relayd (LuCI system feature "relayd") is the pseudo-bridge between the
 * station and the LAN: it passes ARP, DHCP and broadcasts and routes each
 * host it learns. odhcpd relays IPv6 (RA, DHCPv6, NDP).
 *
 * A repeater starts from a WiFi Internet connection (cortex/wifiwan.js)
 * that is connected, so the main router's subnet and the address it gave
 * this router are known before the switch: the LAN must not share that
 * subnet, and that address is where this router answers afterwards.
 *
 * stage(u, o) turns WiFi uplink u into a repeater:
 *   network RELAY    proto data.RELAY_PROTO, network [ LAN, NET ],
 *                    LOCAL the address the main router gave this router
 *                    (relayd -L: without it, replies to devices behind the
 *                    repeater leave through the station and this router
 *                    cannot be reached from them, issue #70). The
 *                    45-cortex-relay hotplug keeps it equal to the lease.
 *   firewall         NET (and NET6) leave the wan zone for the LAN's zone,
 *                    whose forward policy becomes ACCEPT (relayd routes)
 *   cortex-multiwan  NET leaves WAN Mode
 *   dhcp <LAN>       ignore 1 (no DHCP server of its own; the main
 *                    router's answers are relayed); ra, dhcpv6 and ndp
 *                    relay with IPv6, else disabled
 *   dhcp NET6        with IPv6: the relay master (UP6_DHCP)
 *   wireless AP_SID  optional: the main network's name and password on the
 *                    uplink's radio, in the LAN, so phones move between
 *                    the two routers
 * The values it replaces go to RELAY's SAVED list as "<role>.<option>=
 * <value>" (no "=": the option was unset; a role alone: the section did
 * not exist), roles lan (the LAN's dhcp section), up6 (NET6's) and zone
 * (the LAN's firewall zone). unstage() puts them back. A repeater set up
 * elsewhere (no SAVED list) gets the LAN's DHCP server back as OpenWrt
 * sets it up. Everything here only stages UCI changes; applying is
 * LuCI's. Licensed to the public under the Apache License 2.0.
 */

const RELAY = 'repeater';
const AP_SID = 'repeater_ap';
const SAVED = set.SAVED_OPT;
/* relayd's local address option (relay.init: -L) */
const LOCAL = 'ipaddr';
/* the LAN's dhcp options in repeater mode: [ with IPv6, IPv4 only ] */
const LAN_DHCP = { ignore: [ '1', '1' ], ra: [ 'relay', 'disabled' ], dhcpv6: [ 'relay', 'disabled' ], ndp: [ 'relay', 'disabled' ], master: [ null, null ] };
/* the station's IPv6 companion relays to the LAN */
const UP6_DHCP = { master: '1', ra: 'relay', dhcpv6: 'relay', ndp: 'relay' };
/* the LAN's DHCP server as OpenWrt sets it up (for a repeater without SAVED) */
const LAN_DEFAULT = { ignore: null, ra: 'server', dhcpv6: 'server', ndp: null, master: null };
/* relayd routes between the station and the LAN, inside the LAN's zone */
const FORWARD = 'ACCEPT';
const AP_MODE = 'ap';
/* sessionStorage: a new WiFi connection made to become a repeater once it is connected */
const WANT = 'cortex.repeater.want';

const dhcpsOf = (n) => set.dhcpsOf(n);

/* "<role>.<opt>[=<value>]" for each option of section sec */
function record(list, role, sec, opts) {
	opts.forEach((k) => {
		const v = sec?.[k];

		list.push(v == null ? `${role}.${k}` : `${role}.${k}=${L.toArray(v).join(' ')}`);
	});
}

/* the SAVED list -> { vals: { role: { opt: value or null } }, made: { role: true } } */
function parse(list) {
	const out = { vals: {}, made: {} };

	L.toArray(list).forEach((e) => {
		const m = /^([a-z0-9]+)(?:\.([A-Za-z0-9_]+)(=([^]*))?)?$/.exec(String(e));

		if (!m) return;
		if (!m[2]) out.made[m[1]] = true;
		else (out.vals[m[1]] ??= {})[m[2]] = m[3] ? m[4] : null;
	});

	return out;
}

/* networks nets go to firewall zone z (its name; null: no zone) and leave every other zone */
function moveZones(nets, z) {
	uci.sections('firewall', 'zone').forEach((x) => {
		const l = L.toArray(x.network);
		const next = x.name == z ? l.concat(nets.filter((n) => l.indexOf(n) < 0)) : l.filter((n) => nets.indexOf(n) < 0);

		set.put('firewall', x['.name'], 'network', next);
	});
}

return baseclass.extend({
	RELAY, AP_SID, SAVED, LOCAL, LAN_DHCP, UP6_DHCP, LAN_DEFAULT, FORWARD, parse,

	/* relayd is installed (LuCI's rpc luci getFeatures; false on firmware without it) */
	available: () => typeof L.hasSystemFeature == 'function' && !!L.hasSystemFeature('relayd'),

	/*
	 * The repeater: a station whose network a relay bridge joins.
	 * -> { sid, s, net, radio (as wifiwan.uplink()), relay, lan, ours } or null
	 */
	find() {
		const rel = data.relayed(uci.sections('network', 'interface'));

		for (const s of uci.sections('wireless', 'wifi-iface')) {
			const net = s.mode == wifiwan.STA ? L.toArray(s.network).filter((n) => rel[n])[0] : null;

			if (!net) continue;

			const relay = rel[net];

			return { sid: s['.name'], s, net, radio: s.device, relay,
				lan: L.toArray(uci.get('network', relay, 'network')).filter((n) => n != net)[0] || null,
				ours: uci.get('network', relay, SAVED) != null };
		}

		return null;
	},

	/* the radio sections that carry a repeater */
	radios() {
		const r = this.find();

		return r?.radio ? [ r.radio ] : [];
	},

	/* the local network a repeater extends: lan, else the first static one */
	lanOf() {
		const l = set.lans().filter((x) => x.proto == 'static' && set.cidr(x));

		return (l.find((x) => x['.name'] == 'lan') || l[0])?.['.name'] || null;
	},

	/*
	 * Can WiFi uplink u become a repeater now? live: network.interface dump.
	 * -> { why, lan, lanAddr, lanNet, address, upNet, clash, v6 }; why:
	 *   null      yes
	 *   'relayd'  this firmware has no relayd
	 *   'nolan'   no local network with a fixed address
	 *   'down'    not connected (no IPv4 address from the main router yet)
	 *   'clash'   a local network (clash) uses the main router's subnet
	 */
	check(u, live) {
		const lan = this.lanOf();
		const ls = lan ? uci.get('network', lan) : null;
		const out = { why: null, lan, lanAddr: ls ? set.cidr(ls).split('/')[0] : null, lanNet: ls ? set.subnet(ls) : null,
			address: null, upNet: null, clash: null, v6: !!wan.companion(u?.net)?.ours };
		const i = (live || []).find((x) => x.interface == u?.net);
		const a = i?.up ? (i['ipv4-address'] || [])[0] : null;

		if (!this.available()) return Object.assign(out, { why: 'relayd' });
		if (!lan) return Object.assign(out, { why: 'nolan' });
		if (!a || !(+a.mask >= 8)) return Object.assign(out, { why: 'down' });

		out.address = a.address;
		out.upNet = `${data.n2ip(data.netOf(data.ip2n(a.address), +a.mask))}/${+a.mask}`;
		out.clash = set.lans().filter((l) => set.subnet(l) && wifiwan.overlaps(out.upNet, set.subnet(l)))[0]?.['.name'] || null;
		if (out.clash) out.why = 'clash';

		return out;
	},

	/*
	 * Stage WiFi uplink u (wifiwan.uplink()) as a repeater of LAN o.lan;
	 * o.local: u's IPv4 address (check().address); o.ap: also broadcast
	 * the main network's name and password. IPv6 is relayed when the
	 * uplink has its IPv6 companion.
	 */
	stage(u, o) {
		const lan = o.lan, n = u.net, six = wifiwan.net6(n);
		const v6 = !!wan.companion(n)?.ours;
		const lz = set.zoneOf(lan);
		const saved = [];

		if (!uci.get('network', RELAY)) uci.add('network', 'interface', RELAY);
		set.put('network', RELAY, 'proto', data.RELAY_PROTO);
		set.put('network', RELAY, 'network', [ lan, n ]);
		set.put('network', RELAY, LOCAL, o.local || null);

		moveZones(v6 ? [ n, six ] : [ n ], lz?.name || null);
		if (lz) {
			record(saved, 'zone', lz, [ 'forward' ]);
			set.put('firewall', lz['.name'], 'forward', FORWARD);
		}
		if (uci.get('cortex-multiwan', n)?.['.type'] == 'wan') uci.remove('cortex-multiwan', n);

		let d = dhcpsOf(lan)[0]?.['.name'];

		if (!d) {
			d = uci.add('dhcp', 'dhcp', uci.get('dhcp', lan) ? undefined : lan);
			set.put('dhcp', d, 'interface', lan);
			saved.push('lan');
		}
		else
			record(saved, 'lan', uci.get('dhcp', d), Object.keys(LAN_DHCP));
		Object.keys(LAN_DHCP).forEach((k) => set.put('dhcp', d, k, LAN_DHCP[k][v6 ? 0 : 1]));

		if (v6) {
			let m = dhcpsOf(six)[0]?.['.name'];

			if (!m) {
				m = uci.add('dhcp', 'dhcp', uci.get('dhcp', six) ? undefined : six);
				set.put('dhcp', m, 'interface', six);
				saved.push('up6');
			}
			else
				record(saved, 'up6', uci.get('dhcp', m), Object.keys(UP6_DHCP));
			Object.keys(UP6_DHCP).forEach((k) => set.put('dhcp', m, k, UP6_DHCP[k]));
		}

		if (o.ap) this.syncAp(u.s, lan);
		set.put('network', RELAY, SAVED, saved);
	},

	/* the AP with the main network's name and password, from station sta (wifi-iface values) */
	syncAp(sta, lan) {
		const put = (k, x) => set.put('wireless', AP_SID, k, x);

		if (!uci.get('wireless', AP_SID)) uci.add('wireless', 'wifi-iface', AP_SID);
		put('device', sta.device);
		put('mode', AP_MODE);
		put('network', lan);
		put('ssid', sta.ssid);
		put('encryption', sta.encryption || 'none');
		put('key', set.isOpen(set.enc(sta) || 'none') ? null : sta.key);
		put('disabled', null);
	},

	/* does uplink or repeater u carry IPv6 (its companion; relayed in a repeater) */
	v6: (u) => !!wan.companion(u?.net)?.ours,

	/* is the main network's name broadcast too (AP_SID) */
	hasAp: () => !!uci.get('wireless', AP_SID),

	/*
	 * Undo repeater r (find()): the LAN's DHCP and zone as they were, no
	 * relay bridge or extra AP. routed: the station stays as the WiFi
	 * Internet connection (back in the wan zone and WAN Mode); else it is
	 * removed with its networks.
	 */
	unstage(r, routed) {
		const sv = parse(uci.get('network', r.relay, SAVED));
		const n = r.net, six = wifiwan.net6(n);
		const nets = [ n, six ].filter((x) => uci.get('network', x));
		const d = r.lan ? dhcpsOf(r.lan)[0] : null;
		const m = dhcpsOf(six)[0];
		const lz = r.lan ? set.zoneOf(r.lan) : null;

		if (d && sv.made.lan) uci.remove('dhcp', d['.name']);
		else if (d) Object.entries(r.ours ? sv.vals.lan || {} : LAN_DEFAULT).forEach(([ k, v ]) => set.put('dhcp', d['.name'], k, v));
		if (m && sv.made.up6) uci.remove('dhcp', m['.name']);
		else if (m && sv.vals.up6) Object.entries(sv.vals.up6).forEach(([ k, v ]) => set.put('dhcp', m['.name'], k, v));
		if (lz && sv.vals.zone && 'forward' in sv.vals.zone) set.put('firewall', lz['.name'], 'forward', sv.vals.zone.forward);

		if (uci.get('wireless', AP_SID)) uci.remove('wireless', AP_SID);
		uci.remove('network', r.relay);

		if (routed) {
			moveZones(nets, set.wanZone()?.name || null);
			wan.mwanJoin(n);
			return;
		}

		uci.remove('wireless', r.sid);
		if (wan.companion(n)?.ours) wan.drop(six);
		wan.drop(n);
	},

	/* a new WiFi connection to become a repeater once connected: ssid, or
	   null to forget it; want() -> the ssid or null */
	want(ssid) {
		try {
			if (ssid === undefined) return sessionStorage.getItem(WANT);
			if (ssid) sessionStorage.setItem(WANT, ssid); else sessionStorage.removeItem(WANT);
		}
		catch (e) {}

		return null;
	}
});
