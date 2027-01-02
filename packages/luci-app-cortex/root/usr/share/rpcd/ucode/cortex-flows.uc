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
import { dhcp_hosts, interfaces, merge, passthrough_client, surroundings } from 'cortex.flows';
import * as history from 'cortex.flowhistory';
import { drive_ranges, network } from 'cortex.common';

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

const LIST_MAX = 64;	/* the recorder's own limit for a list */
const DIRECTIONS = [ 'incoming', 'outgoing', 'internal' ];

const FILTER_ARGS = {
	status: '', search: '', addrs: '', since: 0, before: 0, direction: '', locals: [],
	proto: '', dport: 0, ports: '', country: '', src: '', dst: '', policy: '', hosts: '',
	/* one side each. device: MACs, or addresses of devices without one; net, zone:
	 * their names here, "-" is the router itself. services: ports again */
	src_device: '', dst_device: '', src_mac: '', dst_mac: '', dst_ip: '', src_ports: '', services: '',
	src_country: '', dst_country: '', src_net: '', dst_net: '', src_zone: '', dst_zone: '',
	app: '', not: '',	/* not: the filters that leave out what they name, by these names */
	cols: ''		/* the counts that are wanted; none: all */
};

/* what goes to the recorder as it is, and how long it may be */
const TEXT_ARGS = {
	search: 128, country: 256, proto: 32, policy: 4096, hosts: 1024, addrs: 2048, filter: 16,
	src_device: 4096, dst_device: 4096, src_mac: 2048, dst_mac: 2048, dst_ip: 4096, src_ports: 512,
	src_country: 256, dst_country: 256, app: 2048, cols: 512
};

/* Several filters of one thing, [ { list, not } ] -> one of them: { list, not },
 * null when they leave nothing, or false when there is none. */
function combine(filters) {
	let only = null;
	const no = {};

	for (let f in filters) {
		if (f.not) for (let v in f.list) no[v] = true;
		else only = only == null ? uniq(f.list) : filter(only, (v) => v in f.list);
	}
	if (only == null) return length(no) ? { list: keys(no), not: true } : false;
	only = filter(only, (v) => !no[v]);
	return length(only) ? { list: only, not: false } : null;
}

/* the counts that have devices' addresses or MACs */
const DEVICE_COLS = [ 'source', 'site', 'src_device', 'dst_device', 'src_mac', 'dst_mac', 'dst_ip', 'client' ];

function filter_keys(o, fn) {
	const out = {};
	for (let k, v in o) if (fn(v)) out[k] = v;
	return out;
}

function on_bus(fn) {
	const c = connect(), r = c ? fn(c) : null;
	c?.disconnect();
	return r;
}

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

	for (let k, max in TEXT_ARGS) {
		const v = text(k, max);
		if (v === false) bad = true;
		else if (v != null) p[k] = v;
	}
	for (let k in [ 'offset', 'limit', 'since', 'before', 'dport', 'from', 'step' ])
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

	/* what is combined from several filters */
	const not = words(text('not', 512) || ''), no = filter(not, (k) => k in TEXT_ARGS || k in [ 'src', 'dst', 'direction' ]);
	const put = (key, filters) => {
		const c = combine(map(filter(filters, (f) => f.list != null), (f) => ({ ...f, not: f.name in not })));
		if (!c) return c !== null;
		p[key] = join(key in [ 'in', 'out' ] ? '\n' : ',', c.list);
		if (c.not) push(no, key);
		return true;
	};
	const list = (k) => {
		const v = text(k, 1024);
		return v == null ? null : words(v || '');
	};

	if (!put('ports', [ { name: 'ports', list: list('ports') }, { name: 'services', list: list('services') } ]))
		return null;
	if (text('src_net', 1) != null || text('src_zone', 1) != null || text('dst_net', 1) != null || text('dst_zone', 1) != null) {
		const nets = on_bus((c) => interfaces(c)) ?? [];
		const devs = (key, names) => names == null ? null :
			uniq(map(filter(nets, (n) => n[key] in names), (n) => n.dev));

		for (let side, key in { src: 'in', dst: 'out' })
			if (!put(key, [ { name: `${side}_net`, list: devs('name', list(`${side}_net`)) },
			                { name: `${side}_zone`, list: devs('zone', list(`${side}_zone`)) } ]))
				return null;
	}
	if (length(no)) p.not = join(',', no);

	const pt = passthrough_client();
	/* what belongs to the passthrough has its own way out */
	if (pt?.far) p.via = join(',', map(pt.cidrs, (c) => `${c} ${pt.far}`));
	const hosts = dhcp_hosts();

	/* for flows recorded before the recorder knew an address of ours */
	const locals = uniq([ ...(pt?.cidrs ?? []),
		...filter(type(a.locals) == 'array' ? a.locals : [], (s) => index(s, '/') > 0 && network(s) && !match(s, /^fe80/i)) ]);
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

const here = () => on_bus((c) => surroundings(c));

/* the filter lists show device names, and networks instead of interfaces */
function add_names(counts, around) {
	counts.devices = {};
	for (let col in DEVICE_COLS)
		for (let addr, n in counts[col] ?? {})
			counts.devices[addr] ??= around?.device(addr);
	counts.devices = filter_keys(counts.devices, (d) => d != null);

	counts.nets = {};
	for (let col in [ 'in', 'out' ])
		for (let dev, n in counts[col] ?? {})
			counts.nets[dev] ??= dev == '_rest' ? null : around?.on(dev);
	counts.nets = filter_keys(counts.nets, (d) => d != null);
}

function status() {
	const r = daemon_call('status'), out = { mode: r?.mode ?? uci_mode(), running: !!r };

	/* tls_*: the packets that open a TLS connection, and what came of them:
	 * a name; none, because it is in the next packet (split), the client sent
	 * none (noname) or it made no sense (invalid); seen before (duplicate) */
	for (let k in [ 'entries', 'capacity', 'entry_bytes', 'ram_bytes', 'since', 'now', 'oldest', 'events_lost', 'watches', 'list_max',
	                'tls_packets', 'tls_names', 'tls_split', 'tls_noname', 'tls_invalid', 'tls_duplicate' ])
		out[k] = r?.[k] ?? 0;
	for (let k in [ 'ct_ok', 'kmsg_ok', 'dns_ok', 'tls_ok', 'following' ])
		out[k] = r?.[k] ?? false;

	/* the history on a drive: whether this router can have one, and how it is */
	const cfg = history.settings(), h = cfg.drive ? on_bus((c) => c.call('cortex-flow-history', 'status', {})) : null;

	out.history = { usable: history.usable(), on: cfg.on, drive: cfg.drive, name: cfg.name, size: cfg.size, sizes: history.SIZES,
		state: !cfg.on ? 'off' : h ? h.state : 'start', oldest: h?.oldest, rows: h?.rows ?? 0, bytes: h?.bytes ?? 0,
		written: h?.written, missed: h?.missed ?? 0, restarted: h?.restarted ?? false };
	/* in the router's memory alone */
	out.oldest_memory = out.oldest;
	if (cfg.on && h?.oldest && (!out.oldest || h.oldest < out.oldest)) out.oldest = h.oldest;
	return out;
}

const TOP_MAX = 500;	/* values of a list, at most */

/* the part of a question that only the drive can answer: what was recorded
 * before r.first. null: nothing of it is asked for, or there is no drive */
function drive_part(p, r, limit) {
	const cfg = history.settings();

	if (!cfg.on || !r.first) return null;
	const h = on_bus((c) => c.call('cortex-flow-history', 'status', {})), rows = r.has_more ? 0 : max(0, limit - length(r.flows));

	if (!h?.oldest || (p.before && p.before <= h.oldest) || (!rows && !p.counts)) return null;
	return {
		p, first: r.first, below: min(p.from || r.first, r.first), limit: rows,
		cols: p.cols ? words(p.cols) : filter(keys(history.COLS), (c) => c != 'destination'),
		top: p.counts ? min(p.counts, TOP_MAX) : 0
	};
}

/* counts: so many values of each filter list with the flows, and the
 * recorder's state: all that the page shows, of one moment. watch: the page's
 * event stream (the feed "flows" of cortex-live); the changes after this answer come
 * there, from the number "ver" on. */
function flow_list(method) {
	return function(req) {
		const a = req.args ?? {};
		const watch = match(a.watch ?? '', /^[0-9a-f]{16}$/) ? a.watch : null;
		/* a value that no flow can have: the stream must know that as well */
		const p = recorder_args(a) ?? (watch ? { filter: 'none' } : null);

		if (p && watch) p.watch = watch;
		if (p && a.counts > 0) p.counts = a.counts;

		const limit = min(p?.limit || 200, 200), on = method == 'query' && p && history.settings().on;
		/* what leaves the recorder's memory goes on on the drive: no news of that */
		if (on) p.keep = true;
		const r = (p ? daemon_call(method, p) : null) ?? { flows: [], total: 0, has_more: false };
		const finish = (r) => {
			const around = length(r.flows) || r.counts ? here() : null;

			around?.enrich(r.flows);
			if (r.counts) add_names(r.counts, around);
			if (a.counts > 0) r.status = status();
			return r;
		};
		const part = on ? drive_part(p, r, limit) : null;
		if (!part) return finish(r);

		/* a drive can be slow: rpcd answers others meanwhile */
		const c = connect();
		return c.defer('cortex-flow-history', 'ask', part, (rc, d) => req.reply(finish(rc || !d || d.error ? { ...r, part: d?.error ?? 'slow' } : merge(r, d, part.top))));
	};
}

const methods = {
	query: {
		args: { ...FILTER_ARGS, filter: '', offset: 0, limit: 0, counts: 0, watch: '', from: 0 },
		call: flow_list('query')
	},

	live: {
		args: { ...FILTER_ARGS, offset: 0, limit: 0, counts: 0, watch: '', from: 0 },
		call: flow_list('live')
	},

	/* step: with since, also "bars", the flows of each so many seconds (as many as BARS_MAX of cortex-flowd.c, or none) */
	counts: {
		args: { ...FILTER_ARGS, filter: '', limit: 0, live: false, step: 0 },
		call: function(req) {
			const p = recorder_args(req.args ?? {});
			if (p && req.args?.live === true) p.live = true;

			const r = (p ? daemon_call('counts', p) : null) ?? { total: 0 };

			add_names(r, here());
			return r;
		}
	},

	/* connections per application in the last day, in every recording mode: { since, apps, other }; {}: an older recorder, or it is off */
	apps: { call: function() { return daemon_call('apps', {}) ?? {}; } },
	/* the same by the hour: { first, hours: { name: [ 24 numbers ] } } */
	app_hours: { call: function() { return daemon_call('app_hours', {}) ?? {}; } },

	status: { call: status },

	/* on: the person has chosen this drive, and nothing is written to one before */
	set_history: {
		args: { on: false, drive: '', name: '', size: 0 },
		call: function(req) {
			const a = req.args ?? {}, cur = uci.cursor();

			if (a.on && !match(a.drive ?? '', history.UUID_RE)) return { ok: false, error: 'drive' };
			if (a.on && !history.usable()) return { ok: false, error: 'missing' };
			if (a.on && !(a.size in history.SIZES)) return { ok: false, error: 'size' };

			cur.load('cortex');
			if (!cur.get('cortex', 'flows')) cur.set('cortex', 'flows', 'flows');
			cur.set('cortex', 'flows', 'history', a.on ? '1' : '0');
			if (a.on) {
				cur.set('cortex', 'flows', 'history_drive', a.drive);
				cur.set('cortex', 'flows', 'history_name', substr(replace(a.name ?? '', /[[:cntrl:]]/g, ''), 0, 64));
				cur.set('cortex', 'flows', 'history_size', '' + a.size);
			}
			cur.commit('cortex');
			system('/etc/init.d/cortex-flow-history restart');
			return { ok: true };
		}
	},

	/* what is kept with it, for the pages whose own source is in memory only:
	 * kind ports (dev) or usage; range 1w or 1m. {}: no drive was chosen */
	kept: {
		args: { kind: '', dev: '', range: '' },
		call: function(req) {
			const a = req.args ?? {}, cur = uci.cursor(), longer = drive_ranges(cur);

			if (!length(longer) || !(a.range in longer) || !(a.kind in [ 'ports', 'usage' ])) return { longer };
			const c = connect();
			return c.defer('cortex-flow-history', 'chart', { kind: a.kind, dev: a.dev, range: a.range },
				(rc, d) => req.reply({ longer, ...(rc || !d ? { error: 'slow' } : d) }));
		}
	},

	clear_history: {
		call: function(req) {
			const c = connect();

			return c.defer('cortex-flow-history', 'clear', {}, (rc, d) => req.reply(rc || !d || d.error ? { ok: false, error: d?.error ?? 'slow' } : { ok: true }));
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

			/* off means off for the drive as well */
			if (history.settings().drive) system('/etc/init.d/cortex-flow-history restart');

			return { mode: m };
		}
	}
};

global.rpcd_idle_unload = true;

return { 'cortex.flows': methods };
