// cortex.lineusage: how much went through each Internet line, by the day.
//
// The counter of the line's device (/sys/class/net/<dev>/statistics), the one
// that the dashboard's throughput shows, is read once a minute by cortex-live.
// What it moved since the last time is booked on the line's own name (its
// section in /etc/config/network), so another VLAN or socket does not begin a
// new line. A counter that began anew (a restart, a PPPoE session) is noticed.
//
// Kept in two places: STATE in memory has the last readings and what is not on
// the flash yet, the store "lines" (cortex.store) a row per day and line. It is
// written every SAVE seconds (once FIRST seconds after a start) and before a planned restart or a firmware update
// (/usr/libexec/cortex-keep/lines), so a power cut costs SAVE at most. An update
// of Cortex alone loses nothing, as STATE stays. A factory reset clears it.
//
// Until NTP has set the clock nothing is booked: the amounts wait in STATE with
// the uptime and go to their right day then (CLOCK, hotplug.d/ntp).
//
// A minute in which the hardware forwarded something that the device's counter
// misses (cortex.hwnat missed()) is noted as a gap: the sum is then only the
// least there was, and the pages say "Not known".
//
// The store is only opened by the keeper, so that cortex-live and rpcd do not
// load the database; KEPT is what the pages need of it.
//
// Licensed to the public under the Apache License 2.0.

'use strict';

import { open, readfile, rename, stat, writefile } from 'fs';
import { missed } from 'cortex.hwnat';
import { measurable, passed } from 'cortex.health';

export const STATE = '/var/run/cortex-lines.json';
export const KEPT = '/var/run/cortex-lines.kept.json';
export const LOCK = '/var/run/cortex-lines.lock';
export const CLOCK = '/var/run/cortex-clock';	/* there: NTP has set the clock */
export const EVERY = 60;	/* s between two readings */
export const SAVE = 6 * 3600;	/* s between two writes to the flash */
const FIRST = 3600;	/* the first write after a start, for a router that is switched off often */
export const SHOW = 70 * 86400;	/* how far back a page can ask: a month that began late in the last one */
const NET = '/sys/class/net';
const WAIT_STEP = 900;	/* s of uptime that are kept as one while the clock is not set */
const YOUNG = 600;	/* s of uptime: a line seen for the first time now has counted from 0 */

const arr = (v) => type(v) == 'array' ? v : v == null ? [] : split(trim(`${v}`), /\s+/);
const base = (dev) => split(dev ?? '', '.')[0];
const on_fibre = (dev) => !!match(dev ?? '', /^pon[0-9]/);

/* the device whose counters a line has: view/cortex/dashboard.js wanDev() (tests/lines compares) */
export function line_dev(i) {
	return on_fibre(i.device) ? i.l3_device ?? i.device : i.device ?? i.l3_device;
};

/* { line: device } as the dashboard's tabs have them. net: the sections of
   /etc/config/network by name, ifaces: netifd's dump, ports: the sockets that
   have a link (only asked for when the router is online through its LAN) */
export function lines(net, ifaces, ports) {
	const out = {}, skip = { loopback: true, lan: true }, relay = {};
	const has_default = (i, any, len) => length(filter(i.route ?? [], (r) => r.target == any && r.mask == len)) > 0;
	const main = (t) => t == null || t == '' || t == 'main' || t == '254';
	let handed = null;	/* the socket of a router behind that has the line */

	for (let n, s in net) {
		if (s['.type'] != 'interface') continue;
		if (s.proto == 'relay')
			for (let r in arr(s.network)) relay[r] = true;
		if (passed(s.proto) && s.device) {
			/* passed on: all that is on the fibre */
			out[n] = base(s.device);
			handed = base(s.downstream);
			skip[n] = skip[`${n}_6`] = true;
			for (let m, x in net)
				if (x['.type'] == 'interface' && s.downstream && x.device == s.downstream) skip[m] = true;
		}
		if (!measurable(s.proto) && !passed(s.proto) && s.device)
			for (let d in values(net))
				if (d['.type'] == 'device' && d.type == 'bridge' && d.name == s.device) {
					const pon = filter(arr(d.ports), on_fibre)[0];

					if (pon) {
						out[n] = base(pon);
						skip[n] = true;
					}
				}
	}

	let best = null;

	for (let i in ifaces) {
		const n = i.interface, cfg = net[n] ?? {};
		const d4 = main(cfg.ip4table) && (has_default(i, '0.0.0.0', 0) || i.up && cfg.proto == 'static' && cfg.gateway && cfg.gateway != '0.0.0.0');
		const d6 = main(cfg.ip6table) && has_default(i, '::', 0);

		if (skip[n] && n != 'lan') continue;
		if (i.up && (d4 || d6)) {
			const r = filter(i.route ?? [], (r) => r.target == (d4 ? '0.0.0.0' : '::') && r.mask == 0)[0];
			const c = { i, v4: d4, metric: +(r?.metric ?? i.metric ?? 0), wan: n != 'lan' };

			if (!best || c.v4 != best.v4 ? c.v4 || !best : c.metric != best.metric ? c.metric < best.metric : c.wan && !best.wan)
				best = c;
		}
		/* a repeater's station network is the LAN's own */
		if (n == 'lan' || relay[n] || relay[substr(cfg.device ?? '', 0, 1) == '@' ? substr(cfg.device, 1) : '']) continue;
		if (!match(n, /^(wan|wwan|pppoe|gpon|modem)/) && !d4 && !d6) continue;
		if (match(n, /6$/) && length(filter(ifaces, (x) => x.interface == replace(n, /_?6$/, '')))) continue;
		const dev = line_dev(i);

		if (dev) out[n] = dev;
	}

	/* online through the LAN, behind another router: the one socket in use, else the whole LAN */
	if (best?.i.interface == 'lan') {
		const up = ports() ?? [];

		out.lan = length(up) == 1 && up[0] != handed ? up[0] : best.i.l3_device ?? best.i.device;
	}

	return out;
};

/* local time: the start of t's day, and of its hour */
export function day_of(t) {
	const l = localtime(t);

	return timelocal({ year: l.year, mon: l.mon, mday: l.mday, hour: 0, min: 0, sec: 0, isdst: -1 });
};

const fresh = () => ({ lines: {}, wait: {}, days: {}, saved: 0 });

function book(state, t, line, rx, tx, gap) {
	const day = `${day_of(t)}`, hour = `${localtime(t).hour}`;

	state.days[day] ??= {};
	const d = state.days[day][line] ??= { rx: 0, tx: 0, gaps: 0, hours: {} };

	d.rx += rx;
	d.tx += tx;
	d.gaps += gap;
	const h = d.hours[hour] ??= [ 0, 0 ];
	h[0] += rx;
	h[1] += tx;
}

/* One reading. state: what the last one gave back, null after a start.
   now: { up, time, clock: whether the time is right }
   read: { line: { dev, index, rx, tx, gap, known } }, known: the store has it */
export function add(state, now, read) {
	const first = state == null;

	state ??= fresh();
	for (let line, c in read) {
		const was = state.lines[line];
		let rx = 0, tx = 0;

		if (was && was.index == c.index) {
			/* less than before: the counter began anew */
			rx = c.rx >= was.rx ? c.rx - was.rx : c.rx;
			tx = c.tx >= was.tx ? c.tx - was.tx : c.tx;
		}
		/* a new device of the same name (a PPPoE session, a restarted network), or the router was
		   restarted: all it has is new. Another device has counted for something else so far, and
		   so has that of a line never seen before */
		else if (was ? was.dev == c.dev : c.known || now.up < YOUNG) {
			rx = c.rx;
			tx = c.tx;
		}
		state.lines[line] = { dev: c.dev, index: c.index, rx: c.rx, tx: c.tx };

		const gap = c.gap ? 1 : 0;

		if (now.clock)
			book(state, now.time, line, rx, tx, gap);
		else {
			const k = `${int(now.up / WAIT_STEP)}`;

			state.wait[k] ??= {};
			const w = state.wait[k][line] ??= [ 0, 0, 0 ];
			w[0] += rx;
			w[1] += tx;
			w[2] += gap;
		}
	}

	if (now.clock && length(state.wait)) {
		for (let k, list in state.wait)
			for (let line, w in list)
				book(state, now.time - max(0, now.up - +k * WAIT_STEP), line, ...w);
		state.wait = {};
	}
	if (first) state.saved = now.up - SAVE + FIRST;

	return state;
};

export function due(state, up) { return length(state.days) > 0 && up - state.saved >= SAVE; };

const hours_in = (text) => text ? json(text) : {};

/* What is new goes to the store; state is changed only after it is there.
   -> null, or the word why not (cortex.store) */
export function save(db, state, now) {
	const today = day_of(now.time), old = day_of(today - 43200);
	const rows = {};
	const add = [];
	let id = db.info().last_id ?? 0;

	for (let r in db.find([ { col: 'time', op: 'ge', v: [ today - SHOW ] } ], 10000)) {
		rows[`${r.time} ${r.line}`] ??= r;
		/* hours are for the last day only */
		if (r.hours && r.time < old && !state.days[`${r.time}`]?.[r.line]) db.set(r.id, { hours: null });
	}

	for (let day, list in state.days)
		for (let line, d in list) {
			const r = rows[`${day} ${line}`], h = hours_in(r?.hours);

			for (let k, v in d.hours)
				h[k] = [ (h[k]?.[0] ?? 0) + v[0], (h[k]?.[1] ?? 0) + v[1] ];

			const v = { rx: (r?.rx ?? 0) + d.rx, tx: (r?.tx ?? 0) + d.tx, gaps: (r?.gaps ?? 0) + d.gaps, hours: +day < old ? null : sprintf('%J', h) };

			if (r) db.set(r.id, v);
			else push(add, { id: ++id, time: +day, line, ...v });
		}
	if (length(add)) db.add(add);

	const why = db.flush();

	if (why == null) {
		state.days = {};
		state.saved = now.up;
	}
	return why;
};

/* what the pages need of the store: { line: { since, days: { day: [ rx, tx, gaps ] }, hours: { day: {} } } } */
export function kept(db, time) {
	const out = {};

	for (let r in db?.find([], 10000) ?? []) {
		const l = out[r.line] ??= { since: r.time, days: {}, hours: {} };

		l.since = min(l.since, r.time);
		if (r.time < time - SHOW) continue;
		const d = l.days[`${r.time}`] ??= [ 0, 0, 0 ];

		d[0] += r.rx ?? 0;
		d[1] += r.tx ?? 0;
		d[2] += r.gaps ?? 0;
		if (r.hours) l.hours[`${r.time}`] = hours_in(r.hours);
	}
	return out;
};

/* The answer for a page, flash and memory together:
   { line: { since, counted, days: [ [ start of the day, rx, tx, minutes not counted ] ],
   hours: [ [ start of the hour, rx, tx ] ] } }, the oldest first, hours of the last 24 */
export function answer(had, state, time, uncounted) {
	const all = {}, out = {};

	for (let n, l in had ?? {})
		all[n] = { since: l.since, days: { ...l.days }, hours: { ...l.hours } };
	for (let day, list in state?.days ?? {})
		for (let n, d in list) {
			const l = all[n] ??= { since: +day, days: {}, hours: {} }, v = l.days[day] ?? [ 0, 0, 0 ], h = { ...(l.hours[day] ?? {}) };

			l.since = min(l.since, +day);
			l.days[day] = [ v[0] + d.rx, v[1] + d.tx, v[2] + d.gaps ];
			for (let k, x in d.hours)
				h[k] = [ (h[k]?.[0] ?? 0) + x[0], (h[k]?.[1] ?? 0) + x[1] ];
			l.hours[day] = h;
		}
	for (let n, l in all) {
		const hours = [];

		for (let day, h in l.hours) {
			const t = localtime(+day + 43200);

			for (let k, v in h)
				push(hours, [ timelocal({ year: t.year, mon: t.mon, mday: t.mday, hour: +k, min: 0, sec: 0, isdst: -1 }), ...v ]);
		}
		out[n] = {
			since: l.since, counted: !uncounted?.[n],
			days: sort(map(keys(l.days), (d) => [ +d, ...l.days[d] ]), (a, b) => a[0] - b[0]),
			hours: sort(filter(hours, (h) => h[0] > time - 86400 - 3600 && h[0] <= time), (a, b) => a[0] - b[0])
		};
	}
	return out;
};

const load = (file) => { try { return json(readfile(file)); } catch (e) { return null; } };
function put(file, v) {
	return writefile(`${file}.new`, sprintf('%J', v)) && rename(`${file}.new`, file);
}
const uptime = () => int(clock(true)[0]);
/* NTP has set the clock, or nobody asks it to */
const clock_ok = (c) => !!stat(CLOCK) || c.get('system', 'ntp', 'enabled') == '0';

/* the sockets of the case that have a link */
function linked() {
	const b = load('/etc/board.json')?.network ?? {}, all = {};

	for (let n in [ 'lan', 'wan' ])
		for (let p in [ ...arr(b[n]?.ports), ...arr(b[n]?.device) ]) all[p] = true;
	return filter(keys(all), (p) => trim(readfile(`${NET}/${p}/carrier`) ?? '') == '1');
}

/* one at a time: cortex-live, and the keeper when the router goes down */
function locked(fn) {
	const f = open(LOCK, 'w');
	let r, e;

	f?.lock('x');
	try { r = fn(); } catch (x) { e = x; }
	f?.lock('u');
	f?.close();
	if (e) die(e);
	return r;
}

function reading(c, ifaces, state) {
	const net = {}, out = {}, known = load(KEPT) ?? {};

	c.load('network');
	c.foreach('network', null, (s) => { net[s['.name']] = s; });
	for (let line, dev in lines(net, ifaces, linked)) {
		const rx = readfile(`${NET}/${dev}/statistics/rx_bytes`), tx = readfile(`${NET}/${dev}/statistics/tx_bytes`);

		if (rx != null && tx != null)
			out[line] = { dev, index: +readfile(`${NET}/${dev}/ifindex`), rx: +rx, tx: +tx, gap: missed(dev), known: !!known[line] };
	}
	return add(state, { up: uptime(), time: time(), clock: clock_ok(c) }, out);
}

/* cortex-live, every minute. -> whether it is time for the keeper.
   c: a uci cursor, ifaces: netifd's dump */
export function round(c, ifaces) {
	return locked(() => {
		const state = reading(c, ifaces, load(STATE));

		put(STATE, state);
		return due(state, uptime());
	});
};

/* the keeper: a last reading (ifaces null: none) and everything to the flash.
   db: the open store or null. -> null, or the word why not */
export function keep(db, c, ifaces) {
	return locked(() => {
		let state = load(STATE), why = null;

		if (ifaces) state = reading(c, ifaces, state);
		if (db && length(state?.days)) why = save(db, state, { up: uptime(), time: time() });
		/* not again in a minute when the flash does not take it */
		if (why != null) state.saved = uptime();
		if (state) put(STATE, state);
		if (db && why == null) put(KEPT, kept(db, time()));
		return why;
	});
};

/* cortex.wan usage */
export function usage() {
	const state = load(STATE), no = {};

	for (let n, l in state?.lines ?? {})
		if (missed(l.dev)) no[n] = true;
	return { now: time(), lines: answer(load(KEPT), state, time(), no) };
};
