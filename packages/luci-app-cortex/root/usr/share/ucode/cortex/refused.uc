// Which open connections the firewall's own rules refuse.
//
// The firewall (fw4) lets a connection that is open through before it looks at
// any rule, and the fast paths (software and hardware) do not even ask it. So a
// rule that begins to refuse leaves running what runs: /usr/libexec/cortex-block
// ends it. This module says which: the first rule that fits a connection
// decides, in the order the firewall has them. What a rule asks that cannot be
// told here (a mark, a domain's addresses) leaves the connection alone.
'use strict';

import { in_network, network } from 'cortex.common';

const DAYS = [ 'sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat' ];
const UNKNOWN = [ 'mark', 'limit', 'extra', 'helper', 'dscp', 'device', 'direction', 'start_date', 'stop_date', 'monthdays', 'utc_time' ];
const DAY = 86400;

const words = (v) => filter(type(v) == 'array' ? v : split(v ?? '', /[ \t,]+/), (w) => w != '');

/* true, false, or null: cannot be told. One of the list fits; "!x": x does not */
function fits(list, test) {
	let some = false, yes = false, unsure = false, doubt = false;

	for (let w in list) {
		const not = substr(w, 0, 1) == '!', r = test(not ? trim(substr(w, 1)) : w);

		if (not && r)
			return false;
		some ||= !not;
		yes ||= !not && r;
		unsure ||= !not && r == null;
		doubt ||= not && r == null;
	}

	if (some && !yes)
		return unsure ? null : false;

	return doubt ? null : true;
}

function address(a) {
	const raw = iptoarr(a);

	return (w) => {
		const c = network(w);

		return c ? in_network(raw, c) : null;
	};
}

/* an address without a neighbour entry is behind a router: none of the devices */
const mac = (m) => (w) => m != null && lc(w) == lc(m);

const port = (p) => (w) => {
	const m = match(w, /^([0-9]+)([:-]([0-9]+))?$/);

	return m ? p >= +m[1] && p <= +(m[3] ?? m[1]) : null;
};

const proto = (p) => (w) => w in [ 'all', 'any', '*', p ] || (w == 'tcpudp' || w == (p == 'tcp' ? '6' : '17'));

/* seconds since midnight, null for what is no time */
function clock(t) {
	const m = match(t ?? '', /^([0-9]{1,2})(:([0-9]{1,2})(:([0-9]{1,2}))?)?$/);

	return m ? +m[1] * 3600 + +(m[3] ?? 0) * 60 + +(m[5] ?? 0) : null;
}

/* when: { wday: 0 (Sunday) to 6, sec: since midnight } */
function in_time(r, when) {
	const a = clock(r.start_time), b = clock(r.stop_time), s = when.sec;

	if ((r.start_time && a == null) || (r.stop_time && b == null))
		return null;
	if (r.weekdays && !fits(words(r.weekdays), (w) => lc(substr(w, 0, 3)) == DAYS[when.wday]))
		return false;
	if (a != null && b != null && a > b)
		return s >= a || s <= b;

	return (a == null || s >= a) && (b == null || s <= b);
}

/* "Kids src": a set (an object of the web UI) by the sender or by the far side */
function in_set(r, sets, c) {
	const w = words(r.ipset), not = substr(w[0], 0, 1) == '!', s = sets[not ? substr(w[0], 1) : w[0]];
	const kind = s && length(s.match) == 1 ? match(s.match[0], /^((src|dst|dest)_)?(mac|ip|net|port)$/) : null;

	/* the firewall leaves a rule out whose set is not there */
	if (!s)
		return false;
	if (!kind || s.loadfile || s.external || !length(s.entry))
		return null;

	const src = (w[1] ?? kind[2] ?? 'src') == 'src';
	const test = kind[3] == 'mac' ? mac(src ? c.mac : null) : kind[3] == 'port' ? port(src ? c.sport : c.dport) : address(src ? c.from : c.to);
	const yes = fits(s.entry, test);

	return yes == null ? null : yes != not;
}

function match_rule(r, sets, c, when) {
	if (r.src != '*' && r.src != c.src_zone)
		return false;
	if (r.dest != '*' && r.dest != c.dest_zone)
		return false;
	if (r.family && r.family in [ 'ipv4', 'ipv6' ] && r.family != (index(c.from, ':') < 0 ? 'ipv4' : 'ipv6'))
		return false;

	const all = [
		() => fits(r.proto, proto(c.proto)),
		() => !r.src_port || fits(words(r.src_port), port(c.sport)),
		() => !r.dest_port || fits(words(r.dest_port), port(c.dport)),
		() => !r.src_ip || fits(words(r.src_ip), address(c.from)),
		() => !r.dest_ip || fits(words(r.dest_ip), address(c.to)),
		() => !r.src_mac || fits(words(r.src_mac), mac(c.mac)),
		() => !r.ipset || in_set(r, sets, c),
		() => in_time(r, when),
		() => length(filter(UNKNOWN, (o) => r[o] != null)) ? null : true
	];
	let told = true;

	for (let f in all) {
		const yes = f();

		if (yes === false)
			return false;
		told &&= yes != null;
	}

	return told ? true : null;
}

/* The rules about what goes through the router, in the firewall's order: those
 * from any zone are asked before those from one. null when none refuses. */
export function load(cur) {
	const rules = [], sets = {};

	cur.load('firewall');
	cur.foreach('firewall', 'ipset', (s) => {
		if (s.enabled != '0' && s.name)
			sets[s.name] = { ...s, match: words(s.match), entry: words(s.entry) };
	});
	cur.foreach('firewall', 'rule', (r) => {
		const target = uc(r.target ?? '');

		if (r.enabled == '0' || !r.src || !r.dest || !(target in [ 'ACCEPT', 'REJECT', 'DROP' ]))
			return;
		const e = { ...r, refuses: target != 'ACCEPT', proto: words(r.proto) };

		if (!length(e.proto))
			e.proto = [ 'tcpudp' ];
		/* it keeps a device out altogether: then also what others opened to it */
		e.whole = e.refuses && e.src == '*' && (r.src_mac || r.src_ip || r.ipset) && fits(e.proto, (w) => w in [ 'all', 'any', '*' ]) &&
			!length(filter([ 'src_port', 'dest_ip', 'dest_port' ], (o) => r[o] != null));
		push(rules, e);
	});

	if (!length(filter(rules, (r) => r.refuses)))
		return null;

	return { sets, rules: [ ...filter(rules, (r) => r.src == '*'), ...filter(rules, (r) => r.src != '*') ] };
};

/* Is this connection refused now? c: { proto, from, to, sport, dport, mac (of
 * from), to_mac, src_zone, dest_zone }, from: who opened it */
export function refused(fw, c, when) {
	for (let r in fw.rules) {
		const yes = match_rule(r, fw.sets, c, when);

		if (yes)
			return r.refuses;
		if (yes == null)
			return false;
	}

	const back = { ...c, from: c.to, to: c.from, sport: c.dport, dport: c.sport, mac: c.to_mac, to_mac: c.mac, src_zone: c.dest_zone, dest_zone: c.src_zone };

	return length(filter(fw.rules, (r) => r.whole && match_rule(r, fw.sets, back, when))) > 0;
};

/* seconds until a rule begins or ends by the clock, null without such a rule */
export function next_turn(fw, when) {
	let next = null;

	for (let r in fw.rules)
		for (let t in [ clock(r.start_time), clock(r.stop_time), r.weekdays ? 0 : null ]) {
			if (t == null)
				continue;
			const left = (t - when.sec + DAY) % DAY || DAY;

			next = next == null ? left : min(next, left);
		}

	return next;
};

export function now() {
	const t = localtime();

	return { wday: t.wday % 7, sec: t.hour * 3600 + t.min * 60 + t.sec };
};
