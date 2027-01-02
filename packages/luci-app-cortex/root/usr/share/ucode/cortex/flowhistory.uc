// The history of Insights > Flows on a USB drive: what the recorder
// (cortex-flowd) has in memory, kept for longer. The person chooses the drive
// (uci cortex.flows); nothing is written to one without that.
//
// JOBS run in a child process of cortex-flow-history, one at a time: a drive
// that hangs stops that child, and neither the recorder nor the router. The
// database is the shared module's (cortex.store); no SQL here.
//
// A record has the recorder's number. Those of an earlier start of the
// recorder go on below its first one, so that a list has one order.
//
// Licensed to the public under the Apache License 2.0.

'use strict';

import * as fs from 'fs';
import * as ubus from 'ubus';
import { cursor } from 'uci';
import { passthrough_client } from 'cortex.flows';
import * as charts from 'cortex.charthistory';
import { drive_ranges } from 'cortex.common';

/* MB on the drive. One file of FAT32 ends at 4 GB */
export const SIZES = [ 256, 1024, 2048, 3900 ];
export const SIZE = 1024;
export const UUID_RE = /^[0-9A-Za-z-]{4,64}$/;
export const EVERY = 300;	/* s between two writes; sooner when a quarter of the memory waits */
/* a clock before this has not been set since the start */
const CLOCK_MIN = timegm({ year: 2026, mon: 12, mday: 1 });
const PAGE = 200, OPEN_MAX = 1000;
const USB = '/sys/bus/usb/devices';

/* the shared database module, or null on a router without it */
function store() {
	try { return loadstring('import * as s from "cortex.store"; return s;')(); }
	catch (e) { return null; }
}

/* the router has a USB port (its controller started), and what a drive needs */
export function usable() {
	return store() != null && length(filter(fs.lsdir(USB) ?? [], (d) => match(d, /^usb[0-9]+$/))) > 0 && !!fs.access('/usr/sbin/cortex-nas');
};

export function settings() {
	const c = cursor();

	c.load('cortex');
	const s = c.get_all('cortex', 'flows') ?? {}, size = +s.history_size;

	return {
		/* the charts that are kept with it (cortex.charthistory) do not need the recorder */
		charts: length(drive_ranges(c)) > 0 && !!match(s.history_drive ?? '', UUID_RE),
		on: s.history == '1' && !!match(s.history_drive ?? '', UUID_RE) && s.mode != 'off',
		drive: match(s.history_drive ?? '', UUID_RE) ? s.history_drive : null,
		name: s.history_name ?? null,
		size: size in SIZES ? size : SIZE
	};
};

/* -- a record in the database, and back -- */

/* the column of each list of the page ("cols"), as the recorder names them */
export const COLS = {
	source: 'src', destination: 'dst', dst_ip: 'dst', site: 'site', country: 'cc', protocol: 'proto', port: 'dport', result: 'result',
	policy: 'policy', direction: 'dir', src_device: 'src_dev', dst_device: 'dst_dev', src_mac: 'src_mac', dst_mac: 'dst_mac',
	src_port: 'sport', src_country: 'src_cc', dst_country: 'dst_cc', in: 'in', out: 'out', app: 'app', client: 'client', hostname: 'host'
};

/* The start of some is not known, only that they were open at a time ("before"):
 * that time is their start here, and their end is below zero, or 0 while it is
 * not known. The table has no column of its own for it: a drive that is in use
 * keeps its records. */
const end_of = (flow) => flow.before == null ? flow.end ?? null : -(flow.end ?? 0);

/* flow: an entry of the recorder's list; more: its values in the other columns */
export function to_row(flow, more, shift) {
	return {
		id: flow.i + shift, start: flow.start ?? flow.before, end: end_of(flow),
		src: flow.src, dst: flow.dst, sport: flow.sport, dport: flow.dport, proto: flow.proto, result: flow.result, dir: flow.dir ?? null,
		src_mac: flow.src_mac ?? null, dst_mac: flow.dst_mac ?? null, host: flow.hostname ?? null, policy: flow.rule ?? null, app: flow.app ?? null,
		cc: flow.country ?? 'unknown', in: flow.in ?? '-', out: flow.out ?? '-',
		src_cc: more.src_country ?? null, dst_cc: more.dst_country ?? null, src_dev: more.src_device ?? null, dst_dev: more.dst_device ?? null,
		site: more.site ?? flow.dst, client: more.client ?? null
	};
};

export function to_flow(r, shift) {
	const older = r.end != null && r.end <= 0;
	const f = {
		src: r.src, dst: r.dst, sport: r.sport, dport: r.dport, proto: r.proto, result: r.result, [older ? 'before' : 'start']: r.start,
		family: index(r.src, ':') >= 0 ? 'ipv6' : 'ipv4', i: r.id - shift
	};

	if (r.end) f.end = older ? -r.end : r.end;
	if (r.end > 0) f.dur = r.end - r.start;
	for (let k, col in { rule: 'policy', hostname: 'host', app: 'app', src_mac: 'src_mac', dst_mac: 'dst_mac', dir: 'dir' })
		if (r[col] != null) f[k] = r[col];
	if (r.cc != null && r.cc != 'unknown') f.country = r.cc;
	if (r.src_cc != null) f.remote = 'src';
	for (let k in [ 'in', 'out' ])
		if (r[k] != null && r[k] != '-') f[k] = r[k];
	return f;
};

/* -- the filters -- */

const words = (s, sep) => filter(map(split(s, sep ?? ','), (w) => trim(w)), (w) => w != '');

/* filter of the recorder -> [ the list whose values it picks, separator, numbers ] */
const LISTS = {
	filter: [ 'result' ], proto: [ 'protocol' ], ports: [ 'port', ',', true ], src_ports: [ 'src_port', ',', true ],
	country: [ 'country' ], src_country: [ 'src_country' ], dst_country: [ 'dst_country' ], direction: [ 'direction' ],
	policy: [ 'policy', '\n' ], app: [ 'app', '\n' ], in: [ 'in', '\n' ], out: [ 'out', '\n' ],
	src_mac: [ 'src_mac' ], dst_mac: [ 'dst_mac' ], dst_ip: [ 'dst_ip' ], src: [ 'source' ]
};

/*
 * The recorder's filters (the arguments of its query) for the database:
 * { all: [ condition ], own: { list: [ condition ] } }, or null when no record
 * can pass. A condition is { any: [ { col, op, v } ] } or { col, op, v }; they
 * all hold. own: what a list does not apply to itself, so that more can be
 * picked. "not" turns a filter around; a record without a value passes then.
 */
export function conditions(p) {
	const no = words(p.not ?? ''), all = [], own = {};
	const pick = (name, list, parts) => {
		/* none of them, or one of them */
		own[list] = name in no ? map(parts, (c) => ({ ...c, op: c.op == 'has' ? 'has_not' : 'not_in' })) : [ { any: parts } ];
	};

	if (p.hosts != null) return null;
	if (p.since > 0) push(all, { col: 'start', op: 'ge', v: [ p.since ] });
	if (p.before > 0) push(all, { col: 'start', op: 'lt', v: [ p.before ] });
	if (p.dport > 0) push(all, { col: 'dport', op: 'in', v: [ p.dport ] });

	for (let name, l in LISTS) {
		if (p[name] == null) continue;
		let v = words(p[name], l[1]);

		if (l[2]) v = filter(map(v, (x) => int(x)), (x) => x >= 0 && x < 65536);
		if (name in [ 'filter', 'proto', 'direction', 'src_mac', 'dst_mac', 'src', 'dst_ip' ]) v = map(v, (x) => lc(x));
		if (name == 'filter' && !(v[0] in [ 'allowed', 'blocked' ])) return null;
		if (!length(v)) return null;
		pick(name, l[0], [ { col: COLS[l[0]], op: 'in', v } ]);
	}

	/* a device: by its MAC, or by the address of one without */
	for (let side in [ 'src', 'dst' ]) {
		const name = `${side}_device`;
		if (p[name] == null) continue;
		const v = map(words(p[name]), (x) => lc(x));

		if (!length(v)) return null;
		pick(name, name, [ { col: `${side}_dev`, op: 'in', v } ]);
	}

	/* a destination: an address, "=" and a whole name, or a part of either */
	if (p.dst != null) {
		const v = words(p.dst), addrs = filter(v, (x) => iptoarr(x)), names = filter(v, (x) => !iptoarr(x));
		const whole = map(filter(names, (x) => ord(x) == 61), (x) => substr(x, 1)), parts = [];

		if (length(addrs)) push(parts, { col: 'dst', op: 'in', v: addrs });
		if (length(whole)) push(parts, { col: 'site', op: 'in', v: whole });
		for (let x in names)
			if (ord(x) != 61)
				push(parts, { col: 'site', op: 'has', v: [ x ] }, { col: 'dst', op: 'has', v: [ x ] });
		if (!length(parts)) return null;
		pick('dst', 'site', parts);
	}

	if (length(p.search ?? '')) {
		const any = map([ 'src', 'dst', 'host', 'policy', 'proto', 'dport' ], (col) => ({ col, op: 'has', v: [ p.search ] }));
		const devs = map(words(p.addrs ?? ''), (x) => lc(x));

		if (length(devs))
			for (let col in [ 'src', 'dst', 'src_mac', 'dst_mac' ])
				push(any, { col, op: 'in', v: devs });
		push(all, { any });
	}
	return { all, own };
};

/* -- the drive -- */

/* the mounted partition with this UUID: { mount, ro }, or null */
function find_mount(uuid) {
	const nas = loadstring('import { parse_mounts, parse_block_info } from "cortex.nas"; return { parse_mounts, parse_block_info };')();
	const p = fs.popen('block info 2>/dev/null', 'r'), info = nas.parse_block_info(p?.read('all'));

	p?.close();
	return filter(nas.parse_mounts(fs.readfile('/proc/mounts')), (m) => info[m.device]?.uuid == uuid)[0];
}

/* fn(database) with the drive's database open. -> what it gives, or { error }:
 * gone, readonly, full, damaged, io (the module's words), clock */
function with_store(a, fn, name, limit) {
	const s = store(), m = s ? find_mount(a.drive) : null;

	if (!s) return { error: 'missing' };
	if (!m) return { error: 'gone' };
	if (m.ro) return { error: 'readonly' };

	const db = s.open(name ?? 'flows', { mount: m.mount, limit: limit ?? a.size * 1048576 });
	if (!db) return { error: s.error() ?? 'io' };

	let r;
	try { r = fn(db, s); }
	catch (e) {
		warn(`cortex-flow-history: ${e}\n`);
		r = { error: db.error() ?? 'io' };
	}
	db.close();
	return r;
}

const facts = (db) => {
	const i = db.info();

	return { oldest: i.oldest, newest: i.newest, rows: i.rows, bytes: i.bytes, restarted: !!i.restarted };
};

/* what the recorder has and the drive does not. at: { run, shift, upto, open }
 * of the last time, null after a start of the router */
function write(a) {
	return with_store(a, (db) => {
		const bus = ubus.connect(), info = db.info(), pt = passthrough_client();
		const ask = (o) => bus?.call('cortex-flowd', 'records', { ...o, locals: pt?.cidrs ?? [], via: pt?.far ? join(',', map(pt.cidrs, (c) => `${c} ${pt.far}`)) : '' });
		let at = a.at, r = ask({ limit: 0 }), missed = 0;

		if (!r) return { error: 'recorder' };
		/* the start of the router, before the time of day is known; or a drive with records from tomorrow */
		if (time() < CLOCK_MIN || (info.newest ?? 0) > time() + 3600) return { error: 'clock', ...facts(db) };
		/* another start of the recorder: its first record follows the last one there */
		if (at?.run != r.run || (info.last_id ?? 0) != at.upto + at.shift)
			at = { run: r.run, shift: (info.last_id ?? 0) + 1 - r.first, upto: r.first - 1, open: [] };
		const open = {};

		for (let id in at.open) open[id] = true;
		for (let i = 0, ids = keys(open); i < length(ids); i += PAGE) {
			r = ask({ limit: 0, ids: map(slice(ids, i, i + PAGE), (x) => int(x)) });
			for (let j = 0; j < length(r?.ended); j += 2) {
				const row = to_row(r.ended[j], r.ended[j + 1], at.shift);

				db.set(row.id, { end: row.end, host: row.host, site: row.site, app: row.app });
				delete open[row.id - at.shift];
			}
		}
		for (let more = true; more; ) {
			r = ask({ after: at.upto, limit: PAGE });
			if (r?.run != at.run) return { error: 'recorder' };
			if (r.first > at.upto + 1) missed += r.first - at.upto - 1;

			const rows = [];
			for (let j = 0; j < length(r.flows); j += 2) {
				if (r.flows[j].start ?? r.flows[j].before) push(rows, to_row(r.flows[j], r.flows[j + 1], at.shift));
				if (r.flows[j].end == null) open[r.flows[j].i] = true;
				at.upto = r.flows[j].i;
			}
			if (length(rows)) db.add(rows);
			more = at.upto + 1 < r.next && length(r.flows) > 0;
		}

		const error = db.flush();
		if (error) return { error, ...facts(db) };
		/* the oldest of them are out of the recorder's memory by now: their end stays unknown */
		at.open = slice(sort(filter(map(keys(open), (x) => int(x)), (id) => id >= r.first), (x, y) => y - x), 0, OPEN_MAX);
		return { at, missed, ...facts(db) };
	});
}

/* { p: the filters, below: a record's number, limit, cols, top } ->
 * { flows, total, has_more, counts } */
function ask(a) {
	return with_store(a, (db) => {
		const c = conditions(a.p), r = ubus.connect()?.call('cortex-flowd', 'records', { limit: 0 });
		/* the recorder has started anew since the last write */
		const shift = r && a.at?.run != r.run ? (db.info().last_id ?? 0) + 1 - r.first : a.at.shift;
		const out = { flows: [], total: 0, has_more: false, counts: {} };

		if (!c) return out;
		const older = { col: 'id', op: 'lt', v: [ a.first + shift ] };
		const but = (list) => {
			const w = [ older, ...c.all ];
			for (let l, conds in c.own) if (l != list) push(w, ...conds);
			return w;
		};

		if (a.limit > 0) {
			const rows = db.find([ ...but(), { col: 'id', op: 'lt', v: [ min(a.first, a.below) + shift ] } ], a.limit + 1);

			out.has_more = length(rows) > a.limit;
			out.flows = map(slice(rows, 0, a.limit), (r) => to_flow(r, shift));
		}
		out.total = db.total(but());
		if (a.top > 0)
			/* { list: { value: n, _rest: n } }, in one go over the records where the conditions are the same */
			out.counts = db.groups(map(filter(a.cols, (l) => l in COLS), (l) => ({ name: l, col: COLS[l], where: but(l) })), a.top);
		return out;
	});
}

function info(a) { return with_store(a, facts); }

/* the stores of cortex.charthistory */
const KEPT = [ 'latency', 'traffic', 'ports', 'usage' ];

function clear(a) {
	const r = with_store(a, (db) => ({ error: db.clear() ?? null, rows: 0, bytes: 0, oldest: null, newest: null }));

	for (let name in KEPT)
		if (!r.error)
			r.error = with_store(a, (db) => ({ error: db.clear() ?? null }), name, charts.LIMIT).error;
	return r;
}

/* -- the charts -- */

const lat = () => { try { return loadstring('import * as l from "cortex.latency"; return l;')(); } catch (e) { return null; } };
/* a target's points of the last day, from the files of cortex-latency */
const day = (l, id, host) => charts.points(l?.points_text(`${l.RUN_DIR}/hist`, `${l.RUN_DIR}/day`, id, host, '24h', time()));
const hours = (after) => ubus.connect()?.call('cortex-clientid', 'hours', { after })?.hours ?? [];

const output = (cmd) => { const p = fs.popen(`${cmd} 2>/dev/null`, 'r'), t = p?.read('all'); p?.close(); return t; };

/* collectd's file of an interface; its folder has the router's name (data.js rrdPath()) */
const RRD = (host, dev) => `/tmp/rrd/${host}/interface-${dev}/if_octets.rrd`;

/* the interfaces that collectd has files of, since the newest hour on the drive */
function interfaces(newest) {
	const out = {}, from = max(newest + charts.HOUR, time() - 26 * charts.HOUR);

	for (let path in fs.glob(RRD('*', '*'))) {
		const dev = match(path, /^[A-Za-z0-9_.@\/-]+$/) ? match(path, /interface-([^\/]+)\/[^\/]+$/)?.[1] : null;
		const get = (what) => charts.fetched(output(`rrdtool fetch ${path} ${what} -r 300 -s ${from}`));

		if (dev) out[dev] = { avg: get('AVERAGE'), max: get('MAX') };
	}
	return out;
}

const READ = '/var/run/cortex-usage.json';	/* nlbwmon's totals at the last reading; in memory */

function keep_usage(db) {
	const now = charts.totals(output('nlbw -c json -g mac,proto,port'));
	let before = null;

	if (!now) return null;
	try { before = json(fs.readfile(READ)); } catch (e) {}
	/* after a start of the router all of it is new; else nobody knows since when it is */
	before ??= clock(true)[0] < 2 * charts.HOUR ? {} : now;

	const why = charts.keep_usage(db, charts.moved(now, before), time());
	/* not kept: the next time has it too */
	if (!why) fs.writefile(READ, sprintf('%J', now));
	return why;
}

/* what the services have in memory and the drive does not */
function keep(a) {
	if (time() < CLOCK_MIN) return { error: 'clock' };

	const l = lat(), targets = {};
	cursor().foreach('cortex-latency', 'target', (t) => { if (l && t.host && t.enabled != '0') targets[t.host] = day(l, t['.name'], t.host); });

	const r = with_store(a, (db) => ({ error: charts.keep_latency(db, targets, time()) }), 'latency', charts.LIMIT);
	const next = {
		traffic: (db) => charts.keep_traffic(db, hours(db.info().newest ?? 0), time()),
		ports: (db) => charts.keep_ports(db, interfaces(db.info().newest ?? 0), time()),
		usage: keep_usage
	};
	for (let name, fn in next)
		if (!r.error)
			r.error = with_store(a, (db) => ({ error: fn(db) }), name, charts.LIMIT).error;
	return r;
}

/* { kind, range } and, for latency: id, host; traffic: mac; ports: dev */
const CHARTS = {
	latency: (db, a) => ({ points: charts.latency(db, a.host, a.range, time(), day(lat(), a.id, a.host)) }),
	traffic: (db, a) => charts.traffic(db, a.mac, a.range, time(), hours(db.info().newest ?? 0)),
	ports: (db, a) => ({ hours: charts.ports(db, a.dev, a.range, time()) }),
	usage: (db, a) => charts.usage(db, a.range, time())
};

function chart(a) { return with_store(a, (db) => CHARTS[a.kind](db, a), a.kind, charts.LIMIT); }

export const JOBS = { write, ask, info, clear, keep, chart };

/* -- the service: when which job runs -- */

const MAX_WAIT = 8;
const LATE = { write: 120, clear: 120, info: 60, ask: 20, keep: 60, chart: 20 };	/* s */

/*
 * env: { run(job, args, done) -> { kill, alive }, now(), call(object, method,
 * args), mounts(), load(), save(o) }. The service keeps the state that the
 * page shows, and never touches the drive itself.
 */
export function service(cfg, env) {
	const s = { state: cfg.on ? 'start' : 'off', oldest: null, newest: null, rows: 0, bytes: 0, written: null, missed: 0, restarted: false };
	const queue = [];
	let at = env.load(), busy = null, mounts = null, held = 0, last = 0;
	/* the charts: when they were kept, whether that went well, and the drives then */
	let kept = null, kept_ok = false, kept_mounts = null;

	let next;
	next = () => {
		if (busy || !length(queue)) return;
		const j = shift(queue);
		const mine = busy = { job: j.job, since: env.now(), late: false, done: j.done };

		mine.child = env.run(j.job, { ...j.args, drive: cfg.drive, size: cfg.size, at }, (r) => {
			if (busy === mine) busy = null;
			if (!mine.late) j.done(r ?? { error: 'io' });
			/* it came back after all */
			else if (s.state == 'slow') s.state = 'start';
			next();
		});
	};
	const add = (job, args, done, first) => {
		if (length(queue) >= MAX_WAIT) return done({ error: 'busy' });
		if (first) unshift(queue, { job, args, done });
		else push(queue, { job, args, done });
		next();
	};
	const took = (r) => {
		for (let k in [ 'oldest', 'newest', 'rows', 'bytes' ])
			if (exists(r, k)) s[k] = r[k];
		if (r.restarted) s.restarted = true;
		if (r.error == 'gone') s.oldest = s.newest = null;
		/* the recorder starts later, or its records are not for now: no fault of the drive */
		s.state = r.error && r.error != 'recorder' ? r.error : 'ok';
	};
	const write = (done) => {
		last = env.now();
		mounts = env.mounts();
		add('write', {}, (r) => {
			took(r);
			if (r.at) {
				at = r.at;
				env.save(at);
				s.written = time();
				s.missed += r.missed;
			}
			if (done) done(r);
		});
	};

	return {
		/* every minute, and when drives come or go */
		tick: () => {
			if (busy && !busy.late && env.now() - busy.since > LATE[busy.job]) {
				const j = busy;

				/* a child that waits for the drive cannot be ended; no other one until it comes back */
				j.late = true;
				s.state = 'slow';
				j.child?.kill();
				j.done({ error: 'slow' });
				for (let q in splice(queue, 0)) q.done({ error: 'slow' });
			}
			if (busy || env.now() < held) return;
			/* once an hour; sooner when it did not work and another drive is there */
			if (cfg.charts && (kept == null || env.now() - kept >= charts.EVERY || (!kept_ok && env.mounts() != kept_mounts))) {
				kept = env.now();
				kept_mounts = env.mounts();
				add('keep', {}, (r) => { kept_ok = !r.error; });
			}
			if (!cfg.on) return;
			if (s.state == 'gone' && env.mounts() == mounts) return;

			const r = last && s.state == 'ok' ? env.call('cortex-flowd', 'records', { limit: 0 }) : null;
			if (!last || s.state != 'ok' || env.now() - last >= EVERY || (r && at?.run == r.run && r.next - at.upto > r.capacity / 4))
				write();
		},
		status: () => ({ ...s, on: cfg.on, drive: cfg.drive, name: cfg.name, size: cfg.size, upto: at?.upto ?? null }),
		ask: (a, done) => {
			if (!cfg.on || s.state in [ 'off', 'start', 'gone', 'slow', 'missing' ] || !at || env.now() < held) return done({ error: s.state });
			add('ask', a, done, true);
		},
		chart: (a, done) => {
			if (!cfg.charts || s.state == 'slow' || env.now() < held || !(a.range in keys(charts.RANGES)) || !(a.kind in KEPT))
				return done({ error: s.state });
			add('chart', a, done, true);
		},
		clear: (done) => add('clear', {}, (r) => {
			if (!r.error) {
				took(r);
				s.state = cfg.on ? 'ok' : 'off';
				/* what is in memory goes there again only as it comes */
				const now = env.call('cortex-flowd', 'records', { limit: 0 });
				at = now ? { run: now.run, shift: 1 - now.next, upto: now.next - 1, open: [] } : null;
				env.save(at);
			}
			done(r);
		}),
		/* before the drive is ejected: what waits is written, then nobody touches it for a while */
		release: (done) => {
			const end = (r) => {
				held = env.now() + 60;
				s.state = cfg.on ? 'gone' : 'off';
				done({ ok: true });
			};

			if (cfg.on && s.state == 'ok') write(end);
			else if (busy && !busy.late) add('info', {}, end);
			else end();
		}
	};
};
