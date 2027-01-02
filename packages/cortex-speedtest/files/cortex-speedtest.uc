#!/usr/bin/ucode -S
// cortex-speedtest: run and schedule internet speed tests.
//
//   cortex-speedtest start [--trigger manual|schedule] [--server multi|ID]
//       start a test in the background (nice 10); prints {ok, job} or
//       {ok: false, error: "running", job}
//   cortex-speedtest run --job ID [--trigger T] [--server multi|ID]
//       [--host H:P[,H:P...]] [--streams N] [--duration S] [--engine auto|kernel|userspace]
//       [--state DIR] [--history FILE] [--kdev PATH (tests; no modprobe)]
//       [--cpu PERCENT (tests: no more streams above it)]
//       the test itself (what "start" spawns)
//   cortex-speedtest cron      write the crontab entry from uci (init script)
//   cortex-speedtest status    print the status file
//   cortex-speedtest servers   fetch the list of nearby servers (for the web UI)
//
// A test loads several nearby servers at once (speedtest.uc MULTI) and adds
// streams, to the faster ones first, while the line still gets faster: the
// sum is the result. --server or uci cortex-speedtest.engine.server picks
// one server instead. Latency and jitter are the nearest server's, measured
// before the line is loaded.
//
// Progress goes to /tmp/cortex-speedtest/status.json (rewritten every 250
// ms while a test runs; rpcd's cortex.speedtest status only reads it).
// Results go to the store "speedtest" of cortex.store (last 100, one write
// per test); --history: the file they were in before. Only one test runs at a time.
//
// Engines: "kernel" hands the connected sockets to kmod-cortex-speedtest,
// which moves the data without copies to userspace (loaded on demand);
// "userspace" is the ucode loop in cortex.speedtest. "auto" (uci
// cortex-speedtest.engine.mode, the default) uses the kernel engine when
// the module is there and falls back otherwise. Each result records the
// engine that ran.
// Licensed under the GNU General Public License v2.0 only.
'use strict';

import * as fs from 'fs';
import * as st from 'cortex.speedtest';
import * as history from 'cortex.speedhistory';
import { news } from 'cortex.news';

const CONF = 'cortex-speedtest';
const SERVERS_URL = 'https://www.speedtest.net/api/js/servers?engine=js&limit=20&https_functional=true';
const UA = 'cortex-speedtest/1.0';

const CPU_FULL = 90;	/* % of the router's CPUs, or of one by this process; above it no stream is added for speed */

let RUN = st.RUN_DIR;
let KDEV = null;	/* --kdev: the module's device elsewhere, for tests */
let HISTORY_OLD = st.HISTORY_OLD;

function opts(args) {
	const o = { _: [] };

	for (let i = 0; i < length(args); i++) {
		if (substr(args[i], 0, 2) == '--')
			o[substr(args[i], 2)] = args[++i];
		else
			push(o._, args[i]);
	}

	return o;
}

function config() {
	const out = { schedule: {}, engine: {} };
	let uci;

	try { uci = require('uci'); } catch (e) { return out; }

	const c = uci.cursor();

	out.schedule = c.get_all(CONF, 'schedule') ?? {};
	out.engine = c.get_all(CONF, 'engine') ?? {};

	return out;
}

function alive(pid) {
	if (!(pid > 0)) return false;

	const cmd = fs.readfile(`/proc/${pid}/cmdline`);

	return cmd != null && index(cmd, 'cortex-speedtest') >= 0;
}

function read_status() {
	let s;

	try { s = json(fs.readfile(`${RUN}/status.json`) ?? ''); } catch (e) { s = null; }

	return type(s) == 'object' ? s : null;
}

let told;

function write_status(s) {
	s.updated = time();
	fs.writefile(`${RUN}/status.json.tmp`, sprintf('%J', s));
	fs.rename(`${RUN}/status.json.tmp`, `${RUN}/status.json`);

	/* a step; the live speed is asked for by the pages that show it (cortex-live) */
	if (`${s.job} ${s.state} ${s.phase}` != told) {
		told = `${s.job} ${s.state} ${s.phase}`;
		news('speed');
	}
}

/* the kernel engine's driver, loading the module on demand; null without it */
function kernel_driver() {
	if (KDEV)
		return st.kernel_open(KDEV);

	if (!fs.access(st.KDEV)) {
		system(`modprobe ${st.KMOD} >/dev/null 2>&1`);

		/* no devtmpfs: make the node from sysfs if hotplug has not yet */
		const dev = trim(fs.readfile(st.KSYS) ?? '');
		const m = match(dev, /^([0-9]+):([0-9]+)$/);

		for (let i = 0; m && !fs.access(st.KDEV) && i < 10; i++)
			sleep(50);
		if (m && !fs.access(st.KDEV))
			system(`mknod -m 600 ${st.KDEV} c ${m[1]} ${m[2]}`);
	}

	return fs.access(st.KDEV) ? st.kernel_open() : null;
}

function shq(s) {
	return "'" + replace('' + s, "'", "'\\''") + "'";
}

/* ------------------------------------------------------------------ */

function cmd_start(o) {
	const lock = `${RUN}/lock`;

	fs.mkdir(RUN);

	if (!fs.mkdir(lock)) {
		const pid = +(fs.readfile(`${RUN}/pid`) ?? 0);
		const age = time() - (fs.stat(lock)?.mtime ?? 0);

		/* a worker that is still starting has no pid file yet */
		if (alive(pid) || (age < 15 && !pid))
			return { ok: false, error: 'running', job: read_status()?.job };

		fs.unlink(`${RUN}/pid`);
		fs.rmdir(lock);

		if (!fs.mkdir(lock))
			return { ok: false, error: 'running', job: read_status()?.job };
	}

	const rnd = fs.readfile('/dev/urandom', 3);
	const job = sprintf('%d-%s', time(), rnd ? hexenc(rnd) : '0');
	const trigger = o.trigger == 'schedule' ? 'schedule' : 'manual';

	fs.unlink(`${RUN}/cancel`);
	fs.unlink(`${RUN}/pid`);
	write_status({ job: job, state: 'running', phase: 'start', progress: 0, trigger: trigger, started: time() });

	let args = `run --job ${shq(job)} --trigger ${trigger}`;

	if (o.server == st.SERVER_MULTI || match(o.server ?? '', /^[0-9]+$/))
		args += ` --server ${o.server}`;

	system(`nice -n 10 setsid /usr/sbin/cortex-speedtest ${args} </dev/null >/dev/null 2>&1 &`);

	return { ok: true, job: job };
}

/* egress for a destination address: { iface, gateway, src } */
function route(addr) {
	const p = fs.popen(`ip ${index(addr, ':') >= 0 ? '-6' : '-4'} route get ${shq(addr)} 2>/dev/null`);
	const l = p ? p.read('all') : '';

	p?.close();

	return {
		iface: match(l, /dev ([^ \n]+)/)?.[1],
		gateway: match(l, /via ([^ \n]+)/)?.[1],
		src: match(l, /src ([^ \n]+)/)?.[1]
	};
}

function fetch_servers() {
	const p = fs.popen(`curl -sS --max-time 10 -A ${shq(UA)} ${shq(SERVERS_URL)} 2>/dev/null`);
	const text = p ? p.read('all') : '';

	p?.close();

	const l = st.parse_servers(text);

	/* the web UI offers these as the one server to test against */
	if (length(l)) {
		fs.writefile(`${RUN}/${st.SERVERS}.tmp`, sprintf('%J', l));
		fs.rename(`${RUN}/${st.SERVERS}.tmp`, `${RUN}/${st.SERVERS}`);
	}

	return l;
}

/* what the result says of a server */
function server_info(s) {
	return { id: s.id, name: s.name, sponsor: s.sponsor, country: s.country, cc: s.cc, distance: s.distance, rtt: s.rtt };
}

/*
 * Open connections of one direction: one to each server in turn, so a
 * server that does not answer costs one timeout and leaves its share to
 * the others. Returns stream_pool()'s groups, or null when cancelled.
 */
function open_conns(servers, plan, cancelled) {
	const gs = map(servers, (s) => ({ s: s, conns: [], ok: true }));
	let n = 0;

	for (let k = 0; k < plan.each; k++)
		for (let g in gs) {
			if (!g.ok || n >= st.MULTI.streams) continue;

			if (cancelled()) {
				for (let x in gs) for (let c in x.conns) c.close();
				return null;
			}

			const c = st.open(g.s.host, 1500);

			if (c) { push(g.conns, c); n++; }
			else g.ok = false;
		}

	return gs;
}

function cmd_run(o) {
	const cfg = config();
	const streams = +(o.streams ?? cfg.engine.streams ?? st.ENGINE_DEFAULTS.streams);
	const dur = +(o.duration ?? cfg.engine.duration ?? st.ENGINE_DEFAULTS.duration) * 1000;
	let mode = o.engine ?? cfg.engine.mode ?? st.ENGINE_DEFAULTS.mode;

	if (!(mode in st.ENGINE_MODES)) mode = st.ENGINE_DEFAULTS.mode;

	const S = {
		job: o.job, state: 'running', phase: 'select', progress: 0, trigger: o.trigger ?? 'manual',
		started: time(), mbps: null, down: null, up: null, latency: null, jitter: null,
		server: null, servers: [], iface: null, gateway: null, src: null, live: { down: [], up: [] }, error: null,
		engine: null, engines: {}, nic: null, cpu: {}
	};
	let sock = null;

	fs.mkdir(RUN);
	fs.writefile(`${RUN}/pid`, split(fs.readfile('/proc/self/stat') ?? '0', ' ')[0]);
	write_status(S);

	const cancelled = () => fs.access(`${RUN}/cancel`);

	function finish(state, err) {
		S.state = state;
		S.error = err;
		S.mbps = null;
		S.progress = state == 'done' ? 1 : S.progress;
		S.finished = time();

		if (state == 'done' || (state == 'failed' && S.phase != 'select') || (state == 'failed' && S.trigger == 'schedule')) {
			const why = history.append({
				id: S.job, time: S.started, trigger: S.trigger,
				down: S.down, up: S.up, latency: S.latency, jitter: S.jitter,
				server: S.server, servers: S.servers, iface: S.iface, gateway: S.gateway, src: S.src,
				streams: S.streams, bytes: S.bytes, engine: S.engine, engines: S.engines, nic: S.nic, cpu: S.cpu, error: err
			}, HISTORY_OLD);

			if (why) warn(`cortex-speedtest: the result was not kept: ${why}\n`);
		}

		write_status(S);
		fs.unlink(`${RUN}/pid`);
		fs.unlink(`${RUN}/cancel`);
		fs.rmdir(`${RUN}/lock`);

		return state == 'done' ? 0 : 1;
	}

	/* 1. servers: those that answer a ping soonest, or the chosen one */
	const saved = st.chosen_server(cfg.engine);
	const want = o.server || saved?.id || st.SERVER_MULTI;
	const one = !o.host && want != st.SERVER_MULTI ? want : null;
	let list;

	if (o.host)
		list = map(split(o.host, ','), (h) => ({ id: 'local', host: h, name: h, sponsor: null }));
	else if (one && one == saved?.id && saved.host)
		list = [ saved ];
	else
		list = fetch_servers();

	if (!length(list))
		return finish('failed', 'could not get the speedtest.net server list');

	if (one) {
		list = filter(list, (s) => s.id == one);

		if (!length(list))
			return finish('failed', `server ${one} is not in speedtest.net's list of nearby servers`);
	}

	const answered = [];
	let best = null;

	for (let s in st.pick_servers(list, st.MULTI.candidates)) {
		if (cancelled()) {
			best?.sock.close();
			return finish('cancelled');
		}

		const c = st.open(s.host, 1500);

		if (!c) continue;

		let rtt = null;

		for (let i = 0; i < 3; i++) {
			const r = st.ping(c, 1500);

			if (r != null && (rtt == null || r < rtt)) rtt = r;
		}

		if (rtt != null) push(answered, { s: s, rtt: rtt });

		if (rtt != null && (best == null || rtt < best.rtt)) {
			best?.sock.close();
			best = { s: s, rtt: rtt, sock: c };
		}
		else
			c.close();
	}

	if (!best)
		return finish('failed', one ? 'the chosen server did not answer' : 'no speedtest.net server answered');

	const servers = st.choose_servers(answered);

	sock = best.sock;
	/* server: the nearest, whose latency is shown; servers: all that are used */
	S.server = server_info(servers[0]);
	S.servers = map(servers, server_info);

	const peer = sock.peername();
	const r = peer?.address ? route(peer.address) : {};

	S.iface = r.iface;
	S.gateway = r.gateway;
	S.src = r.src;

	/* 2. latency: ten pings on an idle line */
	S.phase = 'latency';
	S.progress = 0.05;
	write_status(S);

	const rtts = [];

	for (let i = 0; i < 10; i++) {
		if (cancelled()) { sock.close(); return finish('cancelled'); }

		const t = st.ping(sock, 2000);

		if (t != null) push(rtts, t);
	}

	sock.close();

	if (!length(rtts))
		return finish('failed', 'the server stopped answering pings');

	const ls = st.latency_stats(rtts);

	S.latency = ls.latency;
	S.jitter = ls.jitter;
	S.progress = 0.1;
	S.bytes = {};
	write_status(S);

	/* 3. download, 4. upload */
	for (let kind in [ 'down', 'up' ]) {
		S.phase = kind == 'down' ? 'download' : 'upload';
		S.mbps = null;
		write_status(S);

		const plan = st.stream_plan(length(servers), streams);
		const groups = open_conns(servers, plan, cancelled);

		if (!groups)
			return finish('cancelled');

		const all = [];

		for (let g in groups) push(all, ...g.conns);

		if (!length(all))
			return finish('failed', `could not open ${S.phase} connections`);

		const cpu0 = st.cpu_times();
		const watch = st.cpu_watch();
		/* the CPUs are used up: more streams would only cost */
		const pool = st.stream_pool(groups, plan.start, dur, () => watch(+(o.cpu ?? CPU_FULL)));
		const conns = pool.first();
		const base = kind == 'down' ? 0.1 : 0.55;
		const tick = (samples) => {
			const t = samples[length(samples) - 1][0];

			S.mbps = st.live_rate(samples, 1000);
			push(S.live[kind], S.mbps);
			S.progress = st.round1((base + 0.45 * min(1, t / dur)) * 100) / 100;
			write_status(S);

			return !cancelled();
		};
		let res = null;

		if (mode != 'userspace') {
			const drv = kernel_driver();

			if (drv) {
				res = st.transfer_kernel(kind, conns, dur, tick, drv, pool);

				/* refused before it started: the sockets are untouched */
				if (res.fallback) {
					S.engine_note = res.error;
					res = null;
				}
			}

			if (!res && mode == 'kernel') {
				for (let c in all) c.close();
				return finish('failed', S.engine_note ?? 'the kernel engine (kmod-cortex-speedtest) is not available');
			}
		}

		res ??= st.transfer(kind, conns, dur, tick, null, pool);

		for (let c in all) c.close();

		S.cpu[kind] = st.cpu_share(cpu0, st.cpu_times());

		S.engines[kind] = res.engine;
		S.engine = S.engines.down && S.engines.up && S.engines.down != S.engines.up ? 'mixed' : res.engine;

		if (res.nic) {
			S.nic ??= { dev: res.nic.dev };
			S.nic[kind] = res.ms > 0 ? st.round1(res.nic.bytes * 8 / res.ms / 1000) : null;
		}

		if (res.cancelled)
			return finish('cancelled');
		if (res.error)
			return finish('failed', `${S.phase}: ${res.error}`);

		S[kind] = st.throughput(res.samples, pool.ramp(res.ms));
		S.bytes[kind] = res.bytes;
		S.streams = 0;

		for (let i, g in pool.results(res.ms)) {
			S.servers[i][kind] = g.mbps;
			if (g.stalled) S.servers[i].stalled = true;
			S.streams += g.streams;
		}
	}

	return finish('done');
}

function cmd_cron() {
	const e = st.cron_entry(config().schedule, st.router_seed());
	const w = st.crontab_update(e?.line);

	if (!w.ok)
		system(`logger -t cortex-speedtest 'could not ${e ? 'add' : 'remove'} the crontab entry for scheduled tests' 2>/dev/null`);
	/* busybox crond only runs when there is a crontab to read */
	else if (w.changed && e)
		system('/etc/init.d/cron enabled || /etc/init.d/cron enable; /etc/init.d/cron running || /etc/init.d/cron start');

	print(sprintf('%J\n', { ok: w.ok, line: e?.line, minute: e?.minute, hour: e?.hour, weekday: e?.weekday }));

	return w.ok ? 0 : 1;
}

const o = opts(slice(ARGV, 0));
const cmd = o._[0];

if (o.state) RUN = o.state;
if (o.history) HISTORY_OLD = o.history;
if (o.kdev) KDEV = o.kdev;

if (cmd == 'start') {
	const r = cmd_start(o);

	print(sprintf('%J\n', r));
	exit(r.ok ? 0 : 1);
}
else if (cmd == 'run') {
	if (!o.job) o.job = sprintf('%d', time());
	exit(cmd_run(o));
}
else if (cmd == 'cron')
	exit(cmd_cron());
else if (cmd == 'status') {
	print(sprintf('%J\n', read_status()));
	exit(0);
}
else if (cmd == 'servers') {
	fs.mkdir(RUN);

	const l = fetch_servers();

	print(sprintf('%J\n', l));
	exit(length(l) ? 0 : 1);
}
else {
	warn('usage: cortex-speedtest start|run|cron|status|servers [options]\n');
	exit(2);
}
