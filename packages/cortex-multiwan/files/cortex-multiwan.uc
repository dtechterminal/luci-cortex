#!/usr/bin/ucode -S
// cortex-multiwan: Failover / Load Balance over several WANs (see
// /usr/share/ucode/cortex/multiwan.uc for how traffic is steered).
//
//   cortex-multiwan daemon     check and steer every interval (procd)
//   cortex-multiwan once       one round, print the status as JSON
//   cortex-multiwan stop       remove the rules, routes and nft table
//
// Every round: read the member WANs from netifd, ping the targets through
// each one that is up (bound to its device, so the probe always leaves
// through that WAN), update their health, decide, and apply only what
// changed. When the WANs that carry traffic change (failover, fail-back,
// a WAN going down or coming up), the connections of the ones that no
// longer do are dropped (kernel conntrack flush by address), so they
// reconnect through the WAN in use. So are those of a WAN with Use off
// when it is first seen up (at start, or when it connects): until then the
// main table may have sent the LAN through it. Status: mw.STATUS_FILE (in
// mw.RUN_DIR).
// Licensed under the GNU General Public License v2.0 only.
'use strict';

import * as fs from 'fs';
import * as uloop from 'uloop';
import { connect } from 'ubus';
import { cursor } from 'uci';
import * as mw from 'cortex.multiwan';
import { news } from 'cortex.news';

const RUN = mw.RUN_DIR;
const CMD = ARGV[0] ?? 'once';
/* once: decide and report, change nothing */
const DRY = (CMD == 'once');

function sh_quote(s) {
	return "'" + replace('' + s, "'", "'\\''") + "'";
}

function run(cmd) {
	const p = fs.popen(cmd + ' 2>&1', 'r');

	if (!p)
		return { code: -1, out: '' };

	const out = p.read('all') ?? '';

	return { code: p.close(), out };
}

function log(msg) {
	run('logger -t cortex-multiwan ' + sh_quote(msg));
}

function load_config() {
	/* tests: CORTEX_MULTIWAN_CONFDIR points at another uci directory */
	const c = cursor(getenv('CORTEX_MULTIWAN_CONFDIR'));

	c.load('cortex-multiwan');
	return mw.parse_config(c.get_all('cortex-multiwan'));
}

function dump() {
	const u = connect();
	const d = u?.call('network.interface', 'dump');
	const out = {};

	for (let i in d?.interface ?? [])
		out[i.interface] = i;
	u?.disconnect();
	return out;
}

/* pings every target through every listed device at once (busybox ping,
 * -I binds to the device); returns { dev: { ok, rtt } } */
function probe(cfg, devs) {
	if (!length(devs))
		return {};

	let script = '';

	for (let d in devs)
		for (let t in cfg.targets)
			script += `(r=$(ping -q -c 1 -W 2 -I ${sh_quote(d)} ${sh_quote(t)} 2>&1); printf '%s\\t%s\\n' ${sh_quote(d)} "$(echo $r)") & `;
	script += 'wait';

	const res = {};
	const lines = split(run('sh -c ' + sh_quote(script)).out, '\n');

	for (let d in devs)
		res[d] = { ok: false, rtt: null };
	for (let l in lines) {
		const tab = index(l, '\t');

		if (tab < 0)
			continue;

		const d = substr(l, 0, tab), p = mw.parse_ping(substr(l, tab + 1));

		if (!res[d] || !p.ok)
			continue;
		res[d].ok = true;
		if (p.rtt != null && (res[d].rtt == null || p.rtt < res[d].rtt))
			res[d].rtt = p.rtt;
	}
	return res;
}

/* ---- applying ---- */

let applied = { key: null, rules: [], tables: [] };

function teardown() {
	for (let l in split(run('ip -4 rule show').out, '\n')) {
		const m = match(l, /^([0-9]+):/);

		if (m && +m[1] >= mw.RULE_PRIO && +m[1] < mw.RULE_PRIO + mw.RULE_SPAN)
			run(`ip -4 rule del pref ${m[1]}`);
	}
	for (let i = 0; i < mw.MAX_WANS; i++)
		run(`ip -4 route flush table ${mw.table_of(i)}`);
	run(`nft delete table inet ${mw.NFT_TABLE}`);
	applied = { key: null, rules: [], tables: [] };
}

function apply(decision, members) {
	if (DRY)
		return false;

	const r = mw.routing(decision, members);
	const nft = mw.nft_script(decision, members);
	const key = sprintf('%J', [ r, nft ]);

	if (key == applied.key)
		return false;

	if (!decision.steer) {
		if (applied.key != null)
			teardown();
		applied.key = key;
		return true;
	}

	/* routes first, so a rule never points at an empty table it needs */
	const tables = map(r.routes, (x) => x[0]);

	for (let x in r.routes)
		run('ip -4 route replace table ' + join(' ', map(x, sh_quote)));
	for (let t in applied.tables)
		if (!(t in tables))
			run(`ip -4 route flush table ${t}`);

	/* the rules: add the new set, then remove whatever of the old set is
	 * not in it (no moment without a rule for the main table) */
	const want = map(r.rules, (x) => join(' ', x));

	for (let x in r.rules)
		if (!(join(' ', x) in applied.rules))
			run('ip -4 rule add pref ' + join(' ', map(x, sh_quote)));
	for (let x in applied.rules)
		if (!(x in want)) {
			const parts = split(x, ' ');

			run('ip -4 rule del pref ' + join(' ', map(parts, sh_quote)));
		}

	fs.mkdir(RUN);
	fs.writefile(`${RUN}/nft`, nft);

	const n = run(`nft -f ${RUN}/nft`);

	if (n.code != 0)
		log('nft failed: ' + trim(n.out));

	applied = { key, rules: want, tables };
	return true;
}

/* drops the connections of a WAN address (the kernel's conntrack flush,
 * OpenWrt patch 600-netfilter_conntrack_flush): they are re-made through
 * the WAN that carries traffic now. One write without a newline: the
 * kernel treats each write() on its own, and one with no address in it
 * (a lone newline, which busybox printf sends separately) flushes EVERY
 * connection. */
function flush_conntrack(addrs) {
	for (let a in addrs) {
		if (!mw.valid_target(a))
			continue;

		const f = fs.open('/proc/net/nf_conntrack', 'w');

		if (!f)
			return;
		f.write(a);
		f.close();
	}
}

/* ---- one round ---- */

let health = {};
let said = 'fewer than two WANs up: not steering';
let carried = [];
/* the idle WANs (up with Use off) of the last round; null before the first */
let idle_prev = null;
/* the last IPv4 address of each WAN: a WAN that just went down has none in
 * netifd any more, but its connections still carry it */
const addrs = {};

function round_once() {
	const cfg = load_config();
	const ifs = dump();
	const links = {};

	for (let w in cfg.wans) {
		links[w.name] = mw.link_of(ifs[w.name]);
		if (links[w.name].address)
			addrs[w.name] = links[w.name].address;
	}

	const up = filter(cfg.wans, (w) => w.enabled && links[w.name].up);
	const res = (cfg.mode != 'off' && length(up) >= 2) ? probe(cfg, map(up, (w) => links[w.name].device)) : {};

	for (let w in cfg.wans) {
		const l = links[w.name];
		const p = l.up ? res[l.device] : null;

		/* not probed (steering off): keep healthy, reset the counters */
		health[w.name] = p ? mw.health_step(cfg, health[w.name], true, p.ok) :
			(l.up ? { healthy: true, fails: 0, oks: 0 } : mw.health_step(cfg, health[w.name], false, false));
		health[w.name].rtt = p?.rtt;
	}

	const decision = mw.decide(cfg, links, health);
	/* the WANs in use that are up, and the idle ones: their tables and
	 * rules stay for the router's own traffic and inbound connections */
	const members = map(filter(cfg.wans, (w) => links[w.name].up && (w.enabled || w.name in decision.idle)),
		(w) => ({ ...w, link: links[w.name] }));

	apply(decision, members);

	/* WANs that carried traffic before and no longer do, steering or not
	 * (an outage of the main WAN leaves one WAN up: no steering; its
	 * return starts steering again). Mode off: the router routes alone. */
	const now = mw.carriers(decision);

	if (!DRY && cfg.mode != 'off' && length(carried) && sprintf('%J', now) != sprintf('%J', carried)) {
		const gone = mw.flush_addresses(carried, now, addrs);

		flush_conntrack(gone);
		log(`traffic moved: ${join(', ', carried)} -> ${join(', ', now) || 'none'}` +
			(length(gone) ? ` (connections through ${join(', ', gone)} restarted)` : ''));
	}
	/* idle WANs seen up for the first time: drop what the LAN started
	 * through them before the rules were in place */
	if (!DRY) {
		const fresh = mw.flush_addresses(decision.idle, idle_prev ?? [], addrs);

		if (length(fresh)) {
			flush_conntrack(fresh);
			log(`connections through ${join(', ', fresh)} restarted (WAN not used)`);
		}
		carried = now;
		idle_prev = decision.idle;
	}

	const unused = length(decision.idle) ? `; not used: ${join(', ', decision.idle)}` : '';
	const say = !decision.steer ? 'fewer than two WANs up: not steering' :
		decision.active ? `steering ${cfg.mode} over ${join(', ', map(up, (w) => w.name))}${unused}` :
		`no WAN in use is up: the LAN has no Internet${unused}`;

	if (!DRY && say != said)
		log(say);
	said = say;

	const total = mw.SHARES;
	const status = {
		updated: time(),
		mode: cfg.mode,
		steering: decision.steer,
		active: decision.active,
		targets: cfg.targets,
		interval: cfg.interval,
		wans: map(cfg.wans, (w) => {
			const s = filter(decision.shares, (x) => x.name == w.name)[0];

			return {
				name: w.name, priority: w.priority, weight: w.weight, enabled: w.enabled,
				up: links[w.name].up, device: links[w.name].device ?? null,
				healthy: health[w.name]?.healthy ?? false, rtt: health[w.name]?.rtt ?? null,
				share: s ? int((s.to - s.from + 1) * 100 / total) : 0
			};
		})
	};

	fs.mkdir(RUN);
	fs.writefile(`${mw.STATUS_FILE}.new`, sprintf('%J', status));
	fs.rename(`${mw.STATUS_FILE}.new`, mw.STATUS_FILE);
	return status;
}

/* ---- commands ---- */

if (CMD == 'stop') {
	teardown();
	fs.unlink(mw.STATUS_FILE);
	exit(0);
}

if (CMD == 'once') {
	print(sprintf('%.J\n', round_once()));
	exit(0);
}

if (CMD != 'daemon') {
	warn('usage: cortex-multiwan daemon|once|stop\n');
	exit(2);
}

/* a restart starts from a clean state (rules of a previous run included) */
teardown();
uloop.init();

let timer, told;

function tick() {
	const st = round_once();
	/* which WANs work and carry traffic; the round trip times are asked for (cortex-live) */
	const now = sprintf('%J', [ st.mode, st.steering, st.active, map(st.wans, (w) => [ w.name, w.up, w.healthy, w.share ]) ]);

	if (now != told) {
		told = now;
		news('wans');
	}

	timer.set((st.interval ?? mw.DEFAULT_INTERVAL) * 1000);
}

timer = uloop.timer(10, tick);
uloop.run();

teardown();
fs.unlink(mw.STATUS_FILE);
