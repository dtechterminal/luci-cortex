// cortex.multiwan: several internet connections at once, the way UniFi
// does it: Failover (one WAN carries the traffic, the next healthy one by
// priority takes over) or Load Balance (new connections are spread over the
// healthy WANs by weight). IPv4 only; IPv6 keeps following the WANs'
// route metrics, except that a WAN with Use off never carries it for the
// LAN (see below).
//
// How traffic is steered:
//   - every member WAN gets its own routing table (TABLE0 + index) holding
//     a copy of the default route netifd gave it in main;
//   - policy rules (RULE_PRIO..): connected/LAN routes from main first
//     (suppress_prefixlength 0), then per WAN: sockets bound to its device,
//     packets from its address, its DNS servers, and packets carrying its
//     mark; last, everything else goes to the active WAN;
//   - nftables (table inet cortex_mwan) gives each new IPv4 connection the
//     mark of one WAN (MARK_MASK bits of the conntrack mark): inbound
//     connections keep the WAN they arrived on; others get the active WAN
//     (failover) or one picked by weight (balance). The mark is copied to
//     every packet of the connection, so a connection never moves while its
//     WAN stays usable (and fail-back does not cut anything).
//
// The service only steers when at least two member WANs are up, or when
// a member with Use off ("enabled 0") is up: netifd gives that WAN a
// default route in main like any other, often with the lowest metric, so
// the router would send the LAN through it (issue #70). Otherwise it
// removes everything and the router routes exactly as without it.
//
// A WAN with Use off that is up ("idle") keeps its table and its oif,
// from, DNS and mark rules, so the router's own traffic through it and
// replies to connections that came in through it still work, but it gets
// no share: new IPv4 connections from the LAN go to the WANs in use, and
// new IPv6 connections from the LAN that would leave through its device
// are refused (nft chain "unused"), so devices fall back to IPv4. With no
// WAN in use up, the LAN gets "unreachable" (rule P_ACTIVE, forwarded
// packets only) instead of falling back to the idle WAN: Use off means not
// used; priority is the way to make a WAN a last resort.
//
// Pure functions only (no ubus, files or processes), so they are tested on
// the build host (tests/). The constants below are the one home of the
// service's defaults and limits: the daemon and the rpcd plugin import them,
// and cortex.multiwan status sends the ones the web UI needs (limits()).
// Licensed under the GNU General Public License v2.0 only.
'use strict';

import { PROBE_TARGETS } from 'cortex.common';

export const MODES = [ 'off', 'failover', 'balance' ];
export const DEFAULT_MODE = 'failover';
export const TABLE0 = 201;		/* routing table of member 0 */
export const RULE_PRIO = 2000;		/* rules use RULE_PRIO .. RULE_PRIO + RULE_SPAN - 1 */
export const RULE_SPAN = 100;
export const MAX_WANS = 8;
export const MARK_SHIFT = 16;
export const MARK_MASK = 0xff << MARK_SHIFT;
/* numgen's range in balance mode: a WAN's share is a slice of 0 .. SHARES - 1 */
export const SHARES = 100;
export const NFT_TABLE = 'cortex_mwan';

/* where the daemon keeps its state; rpcd reads STATUS_FILE */
export const RUN_DIR = '/tmp/cortex-multiwan';
export const STATUS_FILE = RUN_DIR + '/status.json';

/* health checks: the hosts pinged through every WAN (cortex.common's
 * reachability targets), at most MAX_TARGETS of them, every INTERVALS
 * seconds; a WAN is down after DEFAULT_DOWN failed rounds in a row and up
 * again after DEFAULT_UP good ones (each ROUNDS_MIN .. ROUNDS_MAX) */
export const DEFAULT_TARGETS = PROBE_TARGETS;
export const MAX_TARGETS = 4;
export const INTERVALS = [ 5, 10, 20, 30, 60 ];
export const DEFAULT_INTERVAL = 10;
export const DEFAULT_DOWN = 3, DEFAULT_UP = 3;
export const ROUNDS_MIN = 1, ROUNDS_MAX = 10;

/* a member's weight in balance mode */
export const WEIGHT_DEFAULT = 50, WEIGHT_MIN = 0, WEIGHT_MAX = 100;

/* the connection types that can be a member (the failover set, not the
 * web UI's editor list) */
export const WAN_PROTOS = [ 'dhcp', 'static', 'pppoe' ];

/* rule priorities, relative to RULE_PRIO */
const P_MAIN = 0, P_OIF = 10, P_FROM = 20, P_DNS = 30, P_MARK = 50, P_ACTIVE = 90;

function num(v, def, lo, hi) {
	if (v == null || v == '')
		return def;

	const n = +v;

	if (type(n) != 'int' || n < lo || n > hi)
		return def;
	return n;
}

function bool(v, def) {
	if (v == null || v == '')
		return def;
	return v in [ '1', 'yes', 'on', 'true', true, 1 ];
}

function reduce(arr, fn, acc) {
	for (let x in arr)
		acc = fn(acc, x);
	return acc;
}

export function mark_of(index) {
	return (index + 1) << MARK_SHIFT;
}

export function table_of(index) {
	return TABLE0 + index;
}

function hex(n) {
	return sprintf('0x%08x', n);
}

function valid_ip4(a) {
	if (type(a) != 'string')
		return false;

	const m = match(a, /^([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})\.([0-9]{1,3})$/);

	if (!m)
		return false;
	for (let i = 1; i <= 4; i++)
		if (+m[i] > 255)
			return false;
	return true;
}

export function valid_target(a) {
	return valid_ip4(a);
}

/*
 * Settings from uci (cortex-multiwan): sections is the result of
 * cursor.get_all('cortex-multiwan') (or a test object of the same shape).
 * Returns { mode, targets, interval, down, up, wans: [{ name, index,
 * priority, weight, enabled }] } with wans in priority order; index is the
 * member's position in the config (it fixes its mark and table).
 */
export function parse_config(sections) {
	const s = sections ?? {};
	let main = null;
	const wans = [];

	for (let name in sort(keys(s), (a, b) => (s[a]['.index'] ?? 0) - (s[b]['.index'] ?? 0))) {
		const v = s[name];

		if (v['.type'] == 'settings' && !main)
			main = v;
		else if (v['.type'] == 'wan' && length(wans) < MAX_WANS)
			push(wans, {
				name,
				index: length(wans),
				priority: num(v.priority, length(wans) + 1, 1, 99),
				weight: num(v.weight, WEIGHT_DEFAULT, WEIGHT_MIN, WEIGHT_MAX),
				enabled: bool(v.enabled, true)
			});
	}

	main ??= {};

	let targets = filter(type(main.target) == 'array' ? main.target : (main.target ? split(main.target, /\s+/) : []), valid_target);

	if (!length(targets))
		targets = DEFAULT_TARGETS;

	return {
		mode: (main.mode in MODES) ? main.mode : DEFAULT_MODE,
		targets: slice(targets, 0, MAX_TARGETS),
		interval: num(main.interval, DEFAULT_INTERVAL, INTERVALS[0], INTERVALS[-1]),
		down: num(main.down, DEFAULT_DOWN, ROUNDS_MIN, ROUNDS_MAX),
		up: num(main.up, DEFAULT_UP, ROUNDS_MIN, ROUNDS_MAX),
		wans: sort(wans, (a, b) => a.priority - b.priority || a.index - b.index)
	};
}

/*
 * The limits and defaults the web UI needs to build its form, sent as
 * cortex.multiwan status "limits" (the UI keeps a fallback for routers
 * whose cortex-multiwan does not send them yet).
 */
export function limits() {
	return {
		intervals: INTERVALS, max_targets: MAX_TARGETS, default_targets: DEFAULT_TARGETS,
		weight_default: WEIGHT_DEFAULT, weight_min: WEIGHT_MIN, weight_max: WEIGHT_MAX
	};
}

/* a routing table that is the main one: unset, 'main' or 254 (the same
 * test as the web UI's data.isMainTable) */
export function main_table(t) {
	return t == null || t === '' || ('' + t) in [ 'main', '254' ];
}

/*
 * Can an interface of the wan zone become a member? Only a connection type
 * of WAN_PROTOS that routes through the main table: an interface with its
 * own routing table (a fibre ISP's voice VLAN) only reaches its own
 * network, so no internet failover goes through it.
 */
export function candidate(proto, ip4table) {
	return (proto in WAN_PROTOS) && main_table(ip4table);
}

/*
 * What netifd says about one interface, from a `ubus call
 * network.interface dump` entry: { up, device, gateway, address, dns }.
 * gateway is null for point-to-point links (PPPoE).
 */
export function link_of(iface) {
	if (!iface)
		return { up: false };

	const def = filter(iface.route ?? [], (r) => r.target == '0.0.0.0' && +r.mask == 0)[0];
	const addr = (iface['ipv4-address'] ?? [])[0]?.address;
	const dev = iface.l3_device ?? iface.device;

	return {
		up: !!(iface.up && def && dev),
		device: dev,
		gateway: (def && def.nexthop && def.nexthop != '0.0.0.0') ? def.nexthop : null,
		address: addr,
		dns: filter(iface['dns-server'] ?? [], valid_ip4)
	};
}

/*
 * One health round. prev: { healthy, fails, oks } (or null for a new
 * member); ok: did any target answer through this WAN; up: is the link up.
 * A WAN turns unhealthy after cfg.down failed rounds in a row and healthy
 * again after cfg.up good ones. A new member starts healthy (no probe
 * history yet) and a down link is unhealthy at once.
 */
export function health_step(cfg, prev, up, ok) {
	const h = prev ? { ...prev } : { healthy: true, fails: 0, oks: 0 };

	if (!up)
		return { healthy: false, fails: cfg.down, oks: 0 };

	if (ok) {
		h.oks++;
		h.fails = 0;
		if (!h.healthy && h.oks >= cfg.up)
			h.healthy = true;
	}
	else {
		h.fails++;
		h.oks = 0;
		if (h.healthy && h.fails >= cfg.down)
			h.healthy = false;
	}
	return h;
}

/*
 * The decision: links { name: link_of(...) }, health { name: { healthy } }.
 * Returns { steer, active, shares: [{ name, index, mark, from, to }], idle }:
 * idle names the members with Use off that are up (they carry nothing for
 * the LAN); steer is false when mode is off, or when fewer than two
 * members in use are up and no idle one is; shares cover numgen's range
 * 0 .. SHARES - 1 (one share in failover). Steering with no member in use
 * up leaves active null and shares empty: the LAN has no way out. When no
 * member is healthy, the up ones are used anyway (probes can fail while
 * the internet works, e.g. the targets are blocked), in priority order.
 */
export function decide(cfg, links, health) {
	const members = filter(cfg.wans, (w) => w.enabled);
	const up = filter(members, (w) => links[w.name]?.up);
	const idle = map(filter(cfg.wans, (w) => !w.enabled && links[w.name]?.up), (w) => w.name);

	if (cfg.mode == 'off' || (length(up) < 2 && !length(idle)))
		return { steer: false, active: length(up) ? up[0].name : null, shares: [], idle: [] };

	if (!length(up))
		return { steer: true, active: null, shares: [], idle };

	let use = filter(up, (w) => health[w.name]?.healthy !== false);

	if (!length(use))
		use = up;

	const active = use[0];

	if (cfg.mode == 'failover')
		return { steer: true, active: active.name, shares: [ { name: active.name, index: active.index, mark: mark_of(active.index), from: 0, to: SHARES - 1 } ], idle };

	let weighted = filter(use, (w) => w.weight > 0);

	if (!length(weighted))
		weighted = [ active ];

	const total = reduce(weighted, (a, w) => a + (w.weight || 1), 0);
	const shares = [];
	let from = 0;

	for (let i = 0; i < length(weighted); i++) {
		const w = weighted[i];
		const n = (i == length(weighted) - 1) ? SHARES - from : int(((w.weight || 1) * SHARES + int(total / 2)) / total);

		if (n <= 0)
			continue;
		push(shares, { name: w.name, index: w.index, mark: mark_of(w.index), from, to: min(SHARES - 1, from + n - 1) });
		from += n;
		if (from >= SHARES)
			break;
	}
	if (length(shares) && shares[-1].to < SHARES - 1)
		shares[-1].to = SHARES - 1;

	return { steer: true, active: active.name, shares, idle };
}

function map_items(shares) {
	return map(shares, (s) => (s.from == s.to ? `${s.from}` : `${s.from}-${s.to}`) + ` : ${hex(s.mark)}`);
}

function q(s) {
	return '"' + replace(s, /["\\]/g, '') + '"';
}

/*
 * The devices of the idle members (decision.idle) that no member in use
 * shares: new IPv6 connections from the LAN must not leave through them.
 */
export function idle_devices(decision, members) {
	const idle = decision?.idle ?? [];
	const busy = map(filter(members, (w) => !(w.name in idle)), (w) => w.link.device);
	const out = [];

	for (let w in members)
		if ((w.name in idle) && w.link.device && !(w.link.device in busy) && !(w.link.device in out))
			push(out, w.link.device);
	return out;
}

/*
 * The nftables script for a decision (applied with nft -f). members: the
 * cfg wans that are up and either in use or idle, with link_of() data as
 * .link. Deletes and recreates the table, so applying it twice is
 * harmless.
 */
export function nft_script(decision, members) {
	const lines = [ `table inet ${NFT_TABLE}`, `delete table inet ${NFT_TABLE}` ];

	if (!decision.steer)
		return join('\n', lines) + '\n';

	const shares = decision.shares ?? [];
	const inbound = [];

	/* the mark bits are this service's own: nothing else on the router
	 * marks packets or connections */
	for (let w in members)
		push(inbound, `\t\tiifname ${q(w.link.device)} ct state new ct mark set ${hex(mark_of(w.index))}`);

	const restore = `\t\tct mark and ${hex(MARK_MASK)} != 0 meta mark set ct mark and ${hex(MARK_MASK)} return`;
	/* no member in use up: nothing to pick (the LAN is refused by the
	 * routing rules, the router's own traffic uses the main table) */
	const pick = length(shares) ? [
		'\t\tfib daddr type local return',
		`\t\tct state new ct mark set numgen random mod ${SHARES} map { ${join(', ', map_items(shares))} }`,
		`\t\tmeta mark set ct mark and ${hex(MARK_MASK)}`
	] : [];
	const idle = idle_devices(decision, members);

	push(lines,
		`table inet ${NFT_TABLE} {`,
		'\tchain pre {',
		'\t\ttype filter hook prerouting priority mangle + 1; policy accept;',
		'\t\tmeta nfproto != ipv4 return',
		restore,
		...inbound,
		...pick,
		'\t}',
		'\tchain out {',
		'\t\ttype route hook output priority mangle + 1; policy accept;',
		'\t\tmeta nfproto != ipv4 return',
		restore,
		...pick,
		'\t}');
	/* IPv6 has no marks or tables here: the LAN's addresses come from a
	 * WAN's prefix and only work through it, so a WAN with Use off is
	 * closed to new IPv6 connections from the LAN (replies to ones that
	 * came in through it still pass); devices fall back to IPv4 */
	if (length(idle))
		push(lines,
			'\tchain unused {',
			'\t\ttype filter hook forward priority filter - 1; policy accept;',
			`\t\tmeta nfproto ipv6 oifname { ${join(', ', map(idle, q))} } ct state new reject with icmpx type admin-prohibited`,
			'\t}');
	push(lines, '}');

	return join('\n', lines) + '\n';
}

/*
 * The routing state for a decision: { routes: [[table, args...]], rules:
 * [[prio, args...]] } as `ip` argument lists (without "ip -4 route
 * replace" / "ip -4 rule add"). members as for nft_script. With no member
 * in use up (no active), the last rule refuses forwarded packets ("not iif
 * lo": the router's own traffic still reaches the main table).
 */
export function routing(decision, members) {
	const routes = [], rules = [];

	if (!decision.steer)
		return { routes, rules };

	push(rules, [ RULE_PRIO + P_MAIN, 'lookup', 'main', 'suppress_prefixlength', '0' ]);

	for (let w in members) {
		const t = '' + table_of(w.index);
		const l = w.link;

		push(routes, [ t, 'default', ...(l.gateway ? [ 'via', l.gateway ] : []), 'dev', l.device, ...(l.gateway ? [ 'onlink' ] : []) ]);
		push(rules, [ RULE_PRIO + P_OIF + w.index, 'oif', l.device, 'lookup', t ]);
		if (l.address)
			push(rules, [ RULE_PRIO + P_FROM + w.index, 'from', l.address, 'lookup', t ]);
		for (let d in slice(l.dns, 0, 2))
			push(rules, [ RULE_PRIO + P_DNS + w.index, 'to', d, 'lookup', t ]);
		push(rules, [ RULE_PRIO + P_MARK + w.index, 'fwmark', `${hex(mark_of(w.index))}/${hex(MARK_MASK)}`, 'lookup', t ]);
	}

	const act = filter(members, (w) => w.name == decision.active)[0];

	if (act)
		push(rules, [ RULE_PRIO + P_ACTIVE, 'lookup', '' + table_of(act.index) ]);
	else
		push(rules, [ RULE_PRIO + P_ACTIVE, 'not', 'iif', 'lo', 'unreachable' ]);

	return { routes, rules };
}

/*
 * The WANs that carry new IPv4 connections after a decision: the shares
 * when steering, else the one the main table uses (the first member up by
 * priority; with fewer than two WANs up that is the only one).
 */
export function carriers(decision) {
	if (!decision)
		return [];
	if (decision.steer)
		return map(decision.shares, (s) => s.name);
	return decision.active ? [ decision.active ] : [];
}

/*
 * The addresses whose connections to drop after a round: those of the WANs
 * that carried traffic before (prev, a carriers() list) and no longer do
 * (now), from addrs { name: last IPv4 address it had }. Their connections
 * are re-made through the WAN that carries traffic now: without that, a
 * connection made through the backup during an outage (a persistent ping,
 * a download; offloaded flows keep their path) stays on it after the main
 * WAN is back. Only valid addresses: the kernel's flush (writing to
 * /proc/net/nf_conntrack) drops EVERY connection when given no address.
 */
export function flush_addresses(prev, now, addrs) {
	const out = [];

	for (let n in prev ?? [])
		if (!(n in (now ?? [])) && valid_ip4(addrs?.[n]) && !(addrs[n] in out))
			push(out, addrs[n]);
	return out;
}

/* parses busybox/iputils ping output: { ok, rtt } */
export function parse_ping(text) {
	const m = match(text ?? '', /min\/avg\/max[^=]*= *[0-9.]+\/([0-9.]+)\//);

	if (m)
		return { ok: true, rtt: +m[1] };
	return { ok: !!match(text ?? '', /[1-9][0-9]* (packets )?received/), rtt: null };
}
