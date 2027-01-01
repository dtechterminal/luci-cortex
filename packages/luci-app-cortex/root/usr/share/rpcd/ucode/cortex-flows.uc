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
import { dhcp_hosts, parse_cidr, passthrough_client, surroundings } from 'cortex.flows';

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

function here() {
	const c = connect(), around = c ? surroundings(c) : null;
	c?.disconnect();
	return around;
}

/* the filter lists show device names too */
function add_devices(counts, around) {
	counts.devices = {};
	for (let addr in [ ...keys(counts.source ?? {}), ...keys(counts.site ?? {}) ]) {
		const d = around?.device(addr);
		if (d) counts.devices[addr] = d;
	}
}

function status() {
	const r = daemon_call('status'), out = { mode: r?.mode ?? uci_mode(), running: !!r };

	/* tls_*: the packets that open a TLS connection, and what came of them:
	 * a name; none, because it is in the next packet (split), the client sent
	 * none (noname) or it made no sense (invalid); seen before (duplicate) */
	for (let k in [ 'entries', 'capacity', 'entry_bytes', 'ram_bytes', 'since', 'now', 'oldest', 'events_lost', 'watches',
	                'tls_packets', 'tls_names', 'tls_split', 'tls_noname', 'tls_invalid', 'tls_duplicate' ])
		out[k] = r?.[k] ?? 0;
	for (let k in [ 'ct_ok', 'kmsg_ok', 'dns_ok', 'tls_ok', 'following' ])
		out[k] = r?.[k] ?? false;
	return out;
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

		const r = (p ? daemon_call(method, p) : null) ?? { flows: [], total: 0, has_more: false };
		const around = length(r.flows) || r.counts ? here() : null;

		around?.enrich(r.flows);
		if (r.counts) add_devices(r.counts, around);
		if (a.counts > 0) r.status = status();
		return r;
	};
}

const methods = {
	query: {
		args: { ...FILTER_ARGS, filter: '', offset: 0, limit: 0, counts: 0, watch: '' },
		call: flow_list('query')
	},

	live: {
		args: { ...FILTER_ARGS, offset: 0, limit: 0, counts: 0, watch: '' },
		call: flow_list('live')
	},

	counts: {
		args: { ...FILTER_ARGS, filter: '', limit: 0, live: false },
		call: function(req) {
			const p = recorder_args(req.args ?? {});
			if (p && req.args?.live === true) p.live = true;

			const r = (p ? daemon_call('counts', p) : null) ?? { total: 0 };

			if (length(r.source) || length(r.site))
				add_devices(r, here());
			return r;
		}
	},

	status: { call: status },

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
