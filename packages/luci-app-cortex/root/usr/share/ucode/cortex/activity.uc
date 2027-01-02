// What each device on the LAN sends and receives right now, for the open
// pages (cortex-live loads this with the first of them).
//
// The best counters there are for a device:
//   OWN   its own: the radio's for a WiFi client, the LAN port's for a wired
//         one that is alone on it. They count all it does, also what hardware
//         NAT forwards past the processor
//   NET   its connections through the router (/proc/net/nf_conntrack). For
//         devices that share a port, behind a switch or an access point
//   LEAST the same, but hardware NAT forwards some without counting
//         (cortex.hwnat): at least so much
//   NONE  nothing was counted although hardware NAT forwards for it
//
// nlbwmon sets the connection counters to zero every 30 s as it books them.
// Reading them here changes nothing; what it does is noticed and a rate goes on.
//
// Licensed to the public under the Apache License 2.0.
'use strict';

import { readfile, access } from 'fs';
import { cursor } from 'uci';
import * as rtnl from 'rtnl';
import { network } from 'cortex.common';
import { hwnat } from 'cortex.hwnat';

export const OWN = 0, NET = 1, LEAST = 2, NONE = 3;

const SYS = '/sys/class/net';
const CONNTRACK = '/proc/net/nf_conntrack';
const PROTOCOLS = '/usr/share/nlbwmon/protocols';
const LOOK = 30000;	// ms between two looks who is where; news of the clients end it at once
const LOOK_GAP = 5000;	// ms at least between two
const AF_INET = 2, AF_INET6 = 10, AF_BRIDGE = 7;
const PERMANENT = 0x80, GONE = 0x21;	// neighbour states: our own; incomplete or failed
const AP = { '3': true, '4': true };	// interface types: access point, and a VLAN of one

function counter(dev, name) {
	const v = readfile(`${SYS}/${dev}/statistics/${name}`);

	return v != null ? +v : null;
}

function dump(cmd, family) {
	return rtnl.request(cmd, rtnl.const.NLM_F_DUMP, { family }) ?? [];
}

// IPv4 as [ address, mask ], two numbers: what cortex.conntrack takes, and quick to
// compare every second. null for anything else
const number = (a) => ((a[0] * 256 + a[1]) * 256 + a[2]) * 256 + a[3];

function subnet(cidr) {
	const n = network(cidr);

	return n && length(n.a) == 4 && n.bits > 0 ? [ number(n.a), 0x100000000 - (1 << (32 - n.bits)) ] : null;
}

const within = (ip, n) => { const a = iptoarr(ip); return !!a && length(a) == 4 && (number(a) & n[1]) == n[0]; };

// an address of a group (multicast), not of a device
const group = (mac) => (int(substr(mac, 0, 2), 16) & 1) != 0;

/*
 * nl: the nl80211 module, ct: cortex.conntrack (package cortex-conntrack), or
 * null. create() -> { look(), rates(now), usage(now, all), end() }
 */
export function create(nl, ct) {
	let at = null, stale = true;
	let aps = [], alone = {}, shared = {}, who = {}, aside = {}, books = { nets: [], devs: {} }, nat;
	let ready = false, told = false, round = null, meters = {};

	/* what nlbwmon takes as local, and books: networks, and the devices of
	   interfaces. The router in a passthrough has an address of the Internet
	   and is on neither: its traffic is not in the totals */
	function nlbwmon() {
		const c = cursor(), out = { nets: [], devs: {} }, dev = {};
		c.load('network');
		c.foreach('network', 'interface', (s) => { dev[s['.name']] = s.device ?? `br-${s['.name']}`; });

		c.load('nlbwmon');
		c.foreach('nlbwmon', 'nlbwmon', (s) => {
			for (let n in type(s.local_network) == 'array' ? s.local_network : [ s.local_network ]) {
				const net = n ? subnet(n) : null;

				if (net)
					push(out.nets, net);
				else if (dev[n])
					out.devs[dev[n]] = true;
			}
		});

		return out;
	}

	/* who is where: WiFi networks, devices per LAN port, addresses */
	function look(now) {
		at = now;
		stale = told = false;
		nat = hwnat();

		const own = {}, out = {}, bridge = (n) => access(`${SYS}/${n}/bridge`), ports = {};
		const wifi = {};

		aps = [];
		for (let i in nl?.request(nl.const.NL80211_CMD_GET_INTERFACE, nl.const.NLM_F_DUMP) ?? []) {
			const dev = i.dev ?? i.ifname;

			if (dev) {
				wifi[dev] = true;
				if (AP['' + i.iftype])
					push(aps, dev);
			}
		}

		// each bridge and the switch itself say which device is behind which port
		for (let e in dump(rtnl.const.RTM_GETNEIGH, AF_BRIDGE)) {
			const mac = uc(e.lladdr ?? ''), port = replace(e.dev ?? '', /\.[0-9]+$/, '');

			if (mac == '' || port == '' || group(mac) || wifi[port])
				continue;
			if (e.state & PERMANENT)
				own[mac] = true;
			else if (access(`${SYS}/${port}/device`))
				(ports[port] ??= {})[mac] = true;
		}

		alone = {};
		shared = {};
		for (let port, macs in ports) {
			const list = filter(keys(macs), (m) => !own[m]);

			if (length(list) == 1)
				alone[list[0]] = port;
			else
				for (let m in list)
					shared[m] = true;
		}
		// seen on two ports: it moved, or the switch forgets it soon
		for (let m in keys(alone))
			if (shared[m])
				delete alone[m];

		// where the default routes go are no clients, except on the LAN's bridge
		for (let family in [ AF_INET, AF_INET6 ])
			for (let r in dump(rtnl.const.RTM_GETROUTE, family))
				if (!r.dst && r.oif && !bridge(r.oif))
					out[r.oif] = true;

		who = {};
		aside = {};
		books = nlbwmon();
		for (let family in [ AF_INET, AF_INET6 ])
			for (let e in dump(rtnl.const.RTM_GETNEIGH, family)) {
				const mac = uc(e.lladdr ?? '');

				if (!e.dst || mac == '' || mac == '00:00:00:00:00:00' || group(mac) || (e.state & GONE) || (e.state & PERMANENT) || out[e.dev] || own[mac])
					continue;
				const ip = split(e.dst, '/')[0];
				who[ip] = mac;
				if (!books.devs[e.dev] && !length(filter(books.nets, (n) => within(ip, n))))
					aside[ip] = true;
				// not behind a bridge: a network on a port of its own
				if (!bridge(e.dev) && !bridge(replace(e.dev ?? '', /\.[0-9]+$/, '')) && !wifi[e.dev])
					shared[mac] = true;
			}
	}

	/* bit/s from two readings of one pair of counters; null without two */
	function meter(mac, down, up, now) {
		const m = meters[mac];

		meters[mac] = { down, up, now, seen: now };
		if (!m || down < m.down || up < m.up || now <= m.now)
			return null;

		return [ (down - m.down) * 8000 / (now - m.now), (up - m.up) * 8000 / (now - m.now) ];
	}

	/* the connections, read once per round */
	function read(now, booking, all) {
		if (!ct)
			return null;
		if (!ready) {
			ct.setup({ path: CONNTRACK, protocols: PROTOCOLS, nets: books.nets });
			ready = true;
			told = false;
		}
		if (!told) {
			ct.who(who, aside);
			told = true;
		}
		if (!round || round.at != now || booking) {
			round = ct.round(now, booking, all);
			if (round)
				round.at = now;
		}
		if (round?.missed)
			stale = true;

		return round;
	}

	function around(now) {
		if (at == null || now - at >= LOOK || (stale && now - at >= LOOK_GAP))
			look(now);
	}

	return {
		// the clients or their ports changed
		look: () => { stale = true; },

		/* MAC -> [ down, up, how ] in bit/s */
		rates: (now) => {
			const out = {};

			around(now);
			for (let dev in aps)
				for (let s in nl.request(nl.const.NL80211_CMD_GET_STATION, nl.const.NLM_F_DUMP, { dev }) ?? []) {
					const i = s.sta_info, mac = uc(s.mac ?? '');
					const r = i ? meter(mac, i.tx_bytes64 ?? i.tx_bytes ?? 0, i.rx_bytes64 ?? i.rx_bytes ?? 0, now) : null;

					// a first reading says nothing, but it will have its own
					out[mac] = r ? [ ...r, OWN ] : null;
				}

			for (let mac, port in alone) {
				const down = counter(port, 'tx_bytes'), up = counter(port, 'rx_bytes');

				if (mac in out || down == null || up == null)
					continue;

				const r = meter(mac, down, up, now);

				out[mac] = r ? [ ...r, OWN ] : null;
			}

			for (let mac in keys(meters))
				if (meters[mac].seen != now)
					delete meters[mac];

			const rest = filter(keys(shared), (m) => !(m in out));

			// without the module for it these devices are left to nlbwmon's rates
			const net = length(rest) ? read(now) : null;

			if (net?.rates)
				for (let m in rest) {
					const r = net.rates[m], low = r?.[2] && nat.flows != null && net.hw > nat.flows;

					out[m] = [ r?.[0] ?? 0, r?.[1] ?? 0, !low ? NET : r[0] + r[1] ? LEAST : NONE ];
				}

			for (let m in keys(out))
				if (out[m])
					out[m] = [ int(out[m][0] + 0.5), int(out[m][1] + 0.5), out[m][2] ];
				else
					delete out[m];

			return out;
		},

		/*
		 * the traffic nlbwmon has not booked yet: { zeros, sums }, see
		 * cortex.conntrack. sums: what changed since the last call, or all.
		 * What a page read from nlbwmon, plus the first two numbers of a sum,
		 * less the two that were booked when it read, is the total now.
		 */
		usage: (now, all) => {
			around(now);

			const r = read(now, true, all);

			return r ? { zeros: r.zeros, sums: r.sums } : null;
		},

		// no page is open any more
		end: () => ct?.reset()
	};
};
