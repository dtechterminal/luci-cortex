// rpcd ucode plugin: object "cortex.flows"
//
// Proxy to the cortex-flowd daemon (ubus object cortex-flowd).
// Uses the native ubus module for typed calls — no shell, no popen.
//
// Traffic records are private: only for logged-in admins through the
// ACL, never leaving the router.
'use strict';

import { connect } from 'ubus';
import * as uci from 'uci';
import * as fs from 'fs';

function dhcp_hosts() {
	const raw = fs.readfile('/tmp/dhcp.leases', 65536);
	if (!raw) return {};
	const map = {};
	const lines = split(rtrim(raw, '\n'), '\n');
	for (let i = 0; i < length(lines); i++) {
		const parts = split(lines[i], ' ');
		if (length(parts) >= 4 && parts[3] != '*')
			map[parts[2]] = parts[3];
	}
	return map;
}

function daemon_call(method, args) {
	const c = connect();
	if (!c) return null;
	const r = c.call('cortex-flowd', method, args ?? {});
	c.disconnect();
	return r;
}

function uci_mode() {
	const cur = uci.cursor();
	cur.load('cortex');
	return cur.get('cortex', 'flows', 'mode') ?? 'blocked';
}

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
function parse_cidr(s) {
	const m = match(type(s) == 'string' ? s : '', /^([0-9a-fA-F.:]+)\/([0-9]{1,3})$/);
	const net = m ? iptoarr(m[1]) : null;

	return net && +m[2] <= length(net) * 8 ? { net, bits: +m[2] } : null;
}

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

	const lease = match(fs.readfile(`${PASSTHROUGH_DIR}/leases.${s.x}`) ?? '', /^[0-9]+ ([0-9a-f:]{17}) ([0-9.]+) /);
	return { ...s, mac: lease?.[2] == s.x ? lease[1] : null };
}

/* The router behind a passthrough port: no lease and no LAN address of ours,
 * but still one of our devices. cidrs: its address and IPv6 prefix; near, far:
 * the interfaces of its port and of the connection it goes out by. */
function passthrough_client() {
	const s = passthrough_state();
	if (!s) return null;

	const cidrs = [ s.x + (index(s.x, ':') < 0 ? '/32' : '/128') ];
	if (parse_cidr(s.prefix)) push(cidrs, s.prefix);

	return { address: s.x, mac: s.mac, vendor: oui_vendor(s.mac), cidrs, nets: map(cidrs, parse_cidr), near: s.downstream, far: s.ppp };
}

/* The networks that are up: { name, zone, dev, nets, own, wan4, wan6 }.
 * own: the router's addresses; wan4, wan6: the default route goes there. */
function networks() {
	const c = connect();
	if (!c) return [];
	const dump = c.call('network.interface', 'dump', {});
	c.disconnect();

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
 * port, self: this router } or null */
function devices(nets, pt) {
	const hosts = dhcp_hosts();

	return (addr) => {
		const d = {};
		const a = iptoarr(addr ?? '');
		if (!a) return null;

		if (hosts[addr]) d.name = hosts[addr];
		if (is_passthrough(pt, addr)) {
			if (pt.mac) d.mac = pt.mac;
			if (pt.vendor) d.vendor = pt.vendor;
		}
		if (length(filter(nets, (n) => n.own[addr]))) d.self = true;

		return length(d) ? d : null;
	};
}

function enrich_flows(flows) {
	const nets = networks();
	const pt = passthrough_client();
	const device = devices(nets, pt);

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

			const n = network_of(nets, at[side], e[side], side == remote);
			if (n) {
				e[`${side}_net`] = n.name;
				if (n.zone) e[`${side}_zone`] = n.zone;
			}
		}
	}
}

const LIST_MAX = 32;	/* the recorder's own limit for a list */
const DIRECTIONS = [ 'incoming', 'outgoing', 'internal' ];

const FILTER_ARGS = {
	status: '', search: '', addrs: '', since: 0, before: 0, direction: '', locals: [],
	proto: '', dport: 0, ports: '', country: '', src: '', dst: '', policy: '', hosts: ''
};

function words(s) {
	return filter(map(split(s, ','), (w) => trim(w)), (w) => w != '');
}

/* addresses of the devices with this text in their name */
function device_addrs(text, hosts, pt) {
	const out = filter(keys(hosts), (ip) => index(lc(hosts[ip]), lc(text)) >= 0);
	if (pt?.vendor && index(lc(pt.vendor), lc(text)) >= 0)
		push(out, pt.address);
	return out;
}

/*
 * The filters of query, live and counts, checked, as the recorder wants them.
 * null: a value that cannot be right, or that no flow can have; the answer is
 * empty then, never everything.
 */
function recorder_args(a) {
	const p = {};
	const text = (k, max) => type(a[k]) != 'string' || a[k] == '' ? null : length(a[k]) > max ? false : a[k];
	let bad = false;

	for (let k, max in { search: 128, country: 128, proto: 8, policy: 64, ports: 256, hosts: 1024, addrs: 2048, filter: 16 }) {
		const v = text(k, max);
		if (v === false) bad = true;
		else if (v != null) p[k] = v;
	}
	for (let k in [ 'offset', 'limit', 'since', 'before', 'dport' ])
		if (type(a[k]) == 'int' && a[k] > 0)
			p[k] = a[k];

	const status = text('status', 16);
	if (status === false || (status != null && status != 'blocked' && status != 'allowed'))
		bad = true;
	else if (status != null)
		p.filter ??= status;

	const direction = text('direction', 64);
	if (direction != null) {
		const good = uniq(filter(words(direction || ''), (d) => d in DIRECTIONS));
		if (!length(good)) bad = true;
		else if (length(good) < length(DIRECTIONS)) p.direction = join(',', good);
	}

	if (bad) return null;

	const pt = passthrough_client();
	const hosts = dhcp_hosts();

	/* for flows recorded before the recorder knew an address of ours */
	const locals = uniq([ ...(pt?.cidrs ?? []),
		...filter(type(a.locals) == 'array' ? a.locals : [], (s) => parse_cidr(s) && !match(s, /^fe80/i)) ]);
	if (length(locals)) p.locals = slice(locals, 0, 64);

	const src = text('src', 2048), dst = text('dst', 2048);
	if (src === false || dst === false) return null;

	if (src != null) {
		const addrs = [];
		for (let w in words(src))
			push(addrs, ...(iptoarr(w) ? [ w ] : device_addrs(w, hosts, pt)));
		if (!length(addrs)) return null;
		p.src = join(',', slice(uniq(addrs), 0, LIST_MAX));
	}
	if (dst != null) {
		const list = [];
		for (let w in words(dst))
			push(list, w, ...(iptoarr(w) ? [] : device_addrs(w, hosts, pt)));
		if (!length(list)) return null;
		p.dst = join(',', slice(uniq(list), 0, LIST_MAX));
	}

	return p;
}

function flow_list(method) {
	return function(req) {
		const p = recorder_args(req.args ?? {});
		const r = (p ? daemon_call(method, p) : null) ?? { flows: [], total: 0, has_more: false };

		if (length(r.flows))
			enrich_flows(r.flows);
		return r;
	};
}

const methods = {
	query: {
		args: { ...FILTER_ARGS, filter: '', offset: 0, limit: 0 },
		call: flow_list('query')
	},

	live: {
		args: { ...FILTER_ARGS, offset: 0, limit: 0 },
		call: flow_list('live')
	},

	counts: {
		args: { ...FILTER_ARGS, filter: '', limit: 0, live: false },
		call: function(req) {
			const p = recorder_args(req.args ?? {});
			if (p && req.args?.live === true) p.live = true;

			const r = (p ? daemon_call('counts', p) : null) ?? { total: 0 };

			/* the filter lists show device names too */
			if (length(r.source) || length(r.site)) {
				const device = devices(networks(), passthrough_client());
				r.devices = {};
				for (let addr in [ ...keys(r.source ?? {}), ...keys(r.site ?? {}) ]) {
					const d = device(addr);
					if (d) r.devices[addr] = d;
				}
			}
			return r;
		}
	},

	status: {
		call: function() {
			const r = daemon_call('status');

			return {
				mode: r?.mode ?? uci_mode(),
				running: !!r,
				entries: r?.entries ?? 0,
				capacity: r?.capacity ?? 0,
				entry_bytes: r?.entry_bytes ?? 0,
				ram_bytes: r?.ram_bytes ?? 0,
				since: r?.since ?? 0,
				now: r?.now ?? 0,
				oldest: r?.oldest ?? 0,
				events_lost: r?.events_lost ?? 0,
				ct_ok: r?.ct_ok ?? false,
				kmsg_ok: r?.kmsg_ok ?? false,
				dns_ok: r?.dns_ok ?? false,
				tls_ok: r?.tls_ok ?? false
			};
		}
	},

	set_mode: {
		args: { mode: '' },
		call: function(req) {
			const m = '' + (req.args?.mode ?? '');

			if (m != 'off' && m != 'blocked' && m != 'all')
				return { mode: uci_mode() };

			const old = uci_mode();

			const cur = uci.cursor();
			cur.load('cortex');

			if (!cur.get('cortex', 'flows'))
				cur.set('cortex', 'flows', 'flows');

			cur.set('cortex', 'flows', 'mode', m);
			cur.commit('cortex');

			if (old == 'off' && m != 'off') {
				system('/usr/share/cortex/flow-log sync');
				system('/etc/init.d/cortex-flowd start');
			} else if (m == 'off' && old != 'off') {
				system('/etc/init.d/cortex-flowd stop');
				system('/usr/share/cortex/flow-log sync');
			} else if (m != 'off') {
				system('/usr/share/cortex/flow-log sync');
				if (!daemon_call('set_mode', { mode: m }))
					system('/etc/init.d/cortex-flowd restart');
			}

			return { mode: m };
		}
	}
};

global.rpcd_idle_unload = true;

return { 'cortex.flows': methods };
