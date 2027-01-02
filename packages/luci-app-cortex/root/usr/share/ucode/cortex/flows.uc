// What the router knows about the two sides of a flow: names, networks, zones.
// For the lists (rpcd cortex.flows) and for the news that follow them
// (cortex-live), so both say the same.
'use strict';

import * as uci from 'uci';
import * as fs from 'fs';

/* the names in the leases, by address, or by MAC */
export function dhcp_hosts(by_mac) {
	const raw = fs.readfile('/tmp/dhcp.leases', 65536);
	if (!raw) return {};
	const map = {};
	const lines = split(rtrim(raw, '\n'), '\n');
	for (let i = 0; i < length(lines); i++) {
		const parts = split(lines[i], ' ');
		if (length(parts) >= 4 && parts[3] != '*')
			map[by_mac ? lc(parts[1]) : parts[2]] = parts[3];
	}
	return map;
};

let oui_mod;
try {
	oui_mod = loadstring('import { DIR, lookup } from "cortex.clientid.oui"; return { DIR, lookup };')();
} catch (e) {}

function oui_vendor(mac) {
	if (!mac || length(mac) < 8 || !oui_mod) return null;
	const r = oui_mod.lookup(oui_mod.DIR, mac);
	return r ? r.vendor : null;
}

/* "192.0.2.0/24" or "2001:db8::/48" -> { net: [bytes], bits }, or null */
export function parse_cidr(s) {
	const m = match(type(s) == 'string' ? s : '', /^([0-9a-fA-F.:]+)\/([0-9]{1,3})$/);
	const net = m ? iptoarr(m[1]) : null;

	return net && +m[2] <= length(net) * 8 ? { net, bits: +m[2] } : null;
};

function in_net(addr, c) {
	if (!addr || !c || length(addr) != length(c.net))
		return false;
	for (let i = 0, left = c.bits; left > 0; i++, left -= 8) {
		const mask = left >= 8 ? 0xff : (0xff << (8 - left)) & 0xff;
		if ((addr[i] & mask) != (c.net[i] & mask))
			return false;
	}
	return true;
}

/* What the firmware's g2425g-passthrough has set up, as it writes it down for
 * itself (its module g2425g.passthrough: STATE_DIR, lease_file(), parse_lease();
 * tests/flows/passthrough.uc holds this against it). Not asked over ubus:
 * rpcd itself serves cortex.passthrough, one call at a time, and would wait
 * for its own answer. Without the package there is no such directory. */
const PASSTHROUGH_DIR = '/var/run/g2425g-passthrough';

function passthrough_state() {
	let s = null;
	try { s = json(fs.readfile(`${PASSTHROUGH_DIR}/state.json`)); } catch (e) {}
	if (type(s) != 'object' || type(s.x) != 'string' || !iptoarr(s.x)) return null;

	const lease = match(fs.readfile(`${PASSTHROUGH_DIR}/leases.${s.x}`) ?? '', /^[0-9]+ ([^ ]{17}) ([^ ]+) /);
	return { ...s, mac: lease?.[2] == s.x ? lease[1] : null };
}

/* The router behind a passthrough port: no lease and no LAN address of ours,
 * but still one of our devices. cidrs: its address and IPv6 prefix; near, far:
 * the interfaces of its port and of the connection it goes out by. */
export function passthrough_client() {
	const s = passthrough_state();
	if (!s) return null;

	const cidrs = [ s.x + (index(s.x, ':') < 0 ? '/32' : '/128') ];
	if (parse_cidr(s.prefix)) push(cidrs, s.prefix);

	return { address: s.x, mac: s.mac, vendor: oui_vendor(s.mac), prefix: s.prefix, cidrs, nets: map(cidrs, parse_cidr), near: s.downstream, far: s.ppp };
};

/* The networks that are up: { name, zone, dev, nets, own, wan4, wan6 }.
 * own: the router's addresses; wan4, wan6: the default route goes there. */
function networks(bus) {
	const dump = bus.call('network.interface', 'dump', {});

	const zones = {};
	const cur = uci.cursor();
	cur.load('firewall');
	cur.foreach('firewall', 'zone', (z) => {
		for (let n in (type(z.network) == 'array' ? z.network : split(z.network ?? '', ' ')))
			if (n != '' && z.name) zones[n] = z.name;
	});

	const out = [];
	for (let i in dump?.interface ?? []) {
		if (!i.up || i.interface == 'loopback') continue;
		const e = { name: i.interface, zone: zones[i.interface], dev: i.l3_device ?? i.device, nets: [], own: {} };
		for (let a in [ ...(i['ipv4-address'] ?? []), ...(i['ipv6-address'] ?? []) ]) {
			push(e.nets, parse_cidr(`${a.address}/${a.mask}`));
			e.own[a.address] = true;
		}
		for (let p in i['ipv6-prefix-assignment'] ?? [])
			push(e.nets, parse_cidr(`${p.address}/${p.mask}`));
		for (let r in i.route ?? []) {
			if (r.mask != 0) continue;
			if (r.target == '0.0.0.0') e.wan4 = true;
			if (r.target == '::') e.wan6 = true;
		}
		push(out, e);
	}
	return out;
}

/* The network on an interface. IPv4 and IPv6 of a WAN are two on the same one
 * ("wan", "wan_6"): the one with a firewall zone, then the one with the shorter
 * name. */
function network_on(nets, dev) {
	const on = dev ? filter(nets, (n) => n.dev == dev) : [];
	return sort(on, (a, b) => (b.zone ? 1 : 0) - (a.zone ? 1 : 0) || length(a.name) - length(b.name))[0];
}

/* The network of one side of a flow: by the interface, where it is known, else
 * by the address. An address of the Internet is at the WAN when there is just
 * one WAN; with more of them the router doesn't know, and nothing is said. */
function network_of(nets, dev, addr, remote) {
	const on = network_on(nets, dev);
	if (on) return on;

	const a = iptoarr(addr ?? '');
	if (!a) return null;

	if (remote) {
		const key = length(a) == 16 ? 'wan6' : 'wan4';
		const wans = filter(nets, (n) => n[key]);
		const first = wans[0];
		return first && !length(filter(wans, (n) => n.dev != first.dev)) ? network_on(nets, first.dev) : null;
	}

	let best = null, bits = -1;
	for (let n in nets)
		for (let c in n.nets)
			if (c && c.bits > bits && in_net(a, c)) {
				best = n;
				bits = c.bits;
			}
	return best;
}

function is_passthrough(pt, addr) {
	const a = iptoarr(addr ?? '');
	return pt && a && length(filter(pt.nets, (c) => in_net(a, c))) > 0;
}

/* What is known about the addresses of this router's side: -> (addr) -> {
 * name: from the lease, mac and vendor: of the router behind a passthrough
 * port (behind), self: this router } or null */
function devices(nets, pt, hosts) {
	return (addr) => {
		const d = {};
		const a = iptoarr(addr ?? '');
		/* a MAC: what the lease of it says */
		if (!a) return hosts[addr] ? { name: hosts[addr] } : pt?.mac == addr ? { mac: pt.mac, vendor: pt.vendor, behind: true } : null;

		if (hosts[addr]) d.name = hosts[addr];
		if (is_passthrough(pt, addr)) {
			d.behind = true;
			if (pt.mac) d.mac = pt.mac;
			if (pt.vendor) d.vendor = pt.vendor;
		}
		if (length(filter(nets, (n) => n.own[addr]))) d.self = true;

		return length(d) ? d : null;
	};
}

/* The places a flow can come from or go to: [ { dev, name, zone } ], one for each
 * interface. "-": no interface, the router itself. */
export function interfaces(bus) {
	const nets = networks(bus), out = [ { dev: '-', name: '-', zone: '-' } ];
	const pt = passthrough_client();

	for (let dev in uniq(filter(map(nets, (n) => n.dev), (d) => d))) {
		const n = network_on(nets, dev);
		push(out, { dev, name: n.name, zone: n.zone ?? '' });
	}
	for (let dev in [ pt?.near, pt?.far ])
		if (dev && !length(filter(out, (o) => o.dev == dev)))
			push(out, { dev, name: dev, zone: '' });
	return out;
};

const KNOWN_MAX = 2000;	/* addresses remembered at a time */

/* The router as it is now: -> { device(addr), on(interface), enrich(flows) }, see devices()
 * and network_of(). bus: a ubus connection. */
export function surroundings(bus) {
	const nets = networks(bus), pt = passthrough_client();
	const find = devices(nets, pt, { ...dhcp_hosts(), ...dhcp_hosts(true) });
	let known = {}, n = 0;

	/* the same few addresses come again and again */
	function once(key, fn) {
		if (!(key in known)) {
			if (n++ >= KNOWN_MAX) {
				known = {};
				n = 0;
			}
			known[key] = fn();
		}
		return known[key];
	}

	const device = (addr) => once(addr ?? '', () => find(addr));
	/* the network on an interface, for the lists: { name, zone } */
	const on = (dev) => once(`on ${dev}`, () => {
		const n = dev == '-' ? { name: '-', zone: '-' } : network_on(nets, dev);
		return { name: n?.name ?? dev, zone: n?.zone ?? '' };
	});
	const network = (dev, addr, remote) => once(`${dev} ${addr} ${remote}`, () => network_of(nets, dev, addr, remote));

	function enrich(flows) {
		for (let e in flows) {
			/* the recorder says which side is the remote one */
			const remote = e.remote == 'src' ? 'src' : e.dir == 'internal' ? null : 'dst';

			/* by the interface in the firewall's log line. What belongs to the
			 * passthrough has its own way out, whatever this router's own is */
			const at = { src: e['in'], dst: e.out };
			for (let side, other in { src: 'dst', dst: 'src' })
				if (side != remote && is_passthrough(pt, e[side])) {
					at[side] ??= pt.near;
					if (other == remote) at[other] ??= pt.far;
				}

			for (let side in [ 'src', 'dst' ]) {
				for (let k, v in device(e[side]) ?? {})
					e[`${side}_${k}`] = v;

				const n = network(at[side], e[side], side == remote);
				if (n) {
					e[`${side}_net`] = n.name;
					if (n.zone) e[`${side}_zone`] = n.zone;
				}
			}
		}
	}

	return { device, enrich, on };
};

/* The recorder's answer r, and what the drive has from before it: d. top: so
 * many values of a list, the others are its "_rest". */
export function merge(r, d, top) {
	r.flows = [ ...(r.flows ?? []), ...d.flows ];
	r.total += d.total;
	r.has_more = r.has_more || d.has_more;
	for (let list, more in r.counts ? d.counts : {}) {
		const c = r.counts[list] ?? {};

		for (let v, n in more) c[v] = (c[v] ?? 0) + n;
		const names = sort(filter(keys(c), (v) => v != '_rest'), (a, b) => c[b] - c[a]), out = {};
		let rest = c._rest ?? 0;

		for (let i, v in names)
			if (i < top) out[v] = c[v];
			else rest += c[v];
		if (rest) out._rest = rest;
		r.counts[list] = out;
	}
	if (r.counts) r.counts.total = r.total;
	return r;
};
