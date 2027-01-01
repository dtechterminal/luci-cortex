// cortex.speedtest: internet speed test engine for the Cortex UI.
//
// Speaks the speedtest.net (Ookla) TCP protocol to several servers at once
// (or to one chosen server), with parallel streams, from ucode: no extra
// binaries. Only the server list is
// fetched over HTTPS (curl, by the caller); the test itself is plain TCP, so
// the router spends its CPU on moving data, not on TLS.
//
//   HI                 -> HELLO <version> ...
//   PING <ms>          -> PONG <ms>
//   DOWNLOAD <n>       -> n bytes ("DOWNLOAD ..." filler, ends in "\n")
//   UPLOAD <n> 0\n...  -> n bytes in total sent by us -> OK <n> <ms>
//
// The pure helpers (statistics, cron line, history file, server list) need
// only the fs module and are unit-tested on the build host.
// Licensed under the GNU General Public License v2.0 only.
'use strict';

import * as fs from 'fs';
import * as socket from 'socket';
import * as common from 'cortex.common';

export const REQ_BYTES = 25000000;	/* one DOWNLOAD / UPLOAD request */
export const CHUNK = 32768;		/* upload send size */
export const PHASE_MAX_MS = 60000;	/* hard cap per phase */
export const SAMPLE_MS = 250;

/* monotonic milliseconds (float) */
export function now() {
	const c = clock(true);

	return c[0] * 1000 + c[1] / 1000000;
}

/* ---------------------------------------------------------------------
 * statistics
 * ------------------------------------------------------------------ */

export function round1(v) {
	return v == null ? null : int(v * 10 + (v < 0 ? -0.5 : 0.5)) / 10.0;
}

function median(a) {
	const s = sort([ ...a ], (x, y) => x - y);
	const n = length(s);

	if (!n) return null;

	return n % 2 ? s[n / 2 | 0] : (s[n / 2 - 1] + s[n / 2]) / 2;
}

/* ping round trips (ms) -> { latency: median, jitter: mean |delta|, min } */
export function latency_stats(rtts) {
	const n = length(rtts);

	if (!n) return { latency: null, jitter: null, min: null };

	let j = 0;

	for (let i = 1; i < n; i++)
		j += rtts[i] > rtts[i - 1] ? rtts[i] - rtts[i - 1] : rtts[i - 1] - rtts[i];

	return {
		latency: round1(median(rtts)),
		jitter: n > 1 ? round1(j / (n - 1.0)) : 0,
		min: round1(min(...rtts))
	};
}

/* the share of a phase left out as the ramp-up */
export const RAMP = 0.2, RAMP_MAX = 0.4;

/* bytes at time t on a cumulative [[ms, bytes], ...] curve (linear) */
function at(samples, t) {
	let prev = samples[0];

	for (let s in samples) {
		if (s[0] >= t) {
			if (s[0] == prev[0]) return s[1];
			return prev[1] + (s[1] - prev[1]) * (t - prev[0]) / (s[0] - prev[0]);
		}

		prev = s;
	}

	return prev[1];
}

/*
 * Throughput of a phase in Mbit/s from cumulative samples, leaving out the
 * TCP ramp-up: the first `ramp` share of the phase (default 20%, at least
 * one sample interval).
 */
export function throughput(samples, ramp) {
	const n = length(samples);

	if (n < 2) return null;

	const end = samples[n - 1][0];
	const t0 = max(SAMPLE_MS, end * (ramp ?? RAMP));

	if (end - t0 < SAMPLE_MS)
		return end > 0 ? round1(samples[n - 1][1] * 8 / end / 1000) : null;

	const bytes = samples[n - 1][1] - at(samples, t0);

	return round1(bytes * 8 / (end - t0) / 1000);
}

/* current rate (Mbit/s) over the last `win` ms of the curve */
export function live_rate(samples, win) {
	const n = length(samples);

	if (n < 2) return null;

	const end = samples[n - 1][0];
	const t0 = max(0, end - (win ?? 1000));

	if (end <= t0) return null;

	return round1((samples[n - 1][1] - at(samples, t0)) * 8 / (end - t0) / 1000);
}

/* ---------------------------------------------------------------------
 * schedule -> crontab line
 * ------------------------------------------------------------------ */

/* the crontab line's marker (the package's prerm removes the line with
   crontab_update(null), so it names it only here) */
export const TAG = '# cortex-speedtest';
/* the schedule's choices and defaults: check_schedule() applies them,
   cortex.speedtest get_schedule sends them to the web UI (choices), and
   cortex-speedtest.config names the defaults (checked by the tests) */
export const INTERVALS = [ 'daily', 'weekly', 'hours' ];
export const HOURS = [ 1, 2, 3, 4, 6, 8, 12 ];
export const DEFAULT_TIME = '03:00';
export const SCHEDULE_DEFAULTS = { enabled: false, interval: 'daily', hours: 6, time: DEFAULT_TIME, weekday: 0 };
/* engine.server (uci), --server and start { server }: several servers */
export const SERVER_MULTI = 'multi';
/* the engine's defaults (uci cortex-speedtest.engine) */
export const ENGINE_DEFAULTS = { streams: 4, duration: 10, mode: 'auto', server: SERVER_MULTI };
export const ENGINE_MODES = [ 'auto', 'kernel', 'userspace' ];
/*
 * Several servers at once ("Multi"), as speedtest.net does it: its engine
 * "dynamically scales the number of connections to multiple servers, in
 * order to saturate" the line, and tests "to multiple nearby servers
 * concurrently" (https://www.ookla.com/resources/guides/speedtest-methodology).
 * Ookla does not publish the numbers; these are ours.
 *
 * servers     loaded at the same time, from different sponsors if possible
 * candidates  asked for a ping, to choose them from
 * near_ms     a server this much slower to answer than the nearest is left out
 * streams     the most connections in a direction, over all servers: each
 *             costs the router a kernel thread (or a turn of the userspace
 *             loop) and its socket buffers. Not above the module's
 *             CST_MAX_STREAMS (checked by the tests)
 * per_server  the most to one server
 */
export const MULTI = { servers: 4, candidates: 10, near_ms: 60, streams: 12, per_server: 8 };
/* adding streams: how often to look (ms), how much faster the line must have
   become (a share), and how long a server may be silent before it counts as
   dead (ms) */
const STEP_MS = 500, GAIN = 1.05, STALL_MS = 2000, ADD = 2;
/* the state files: the running test in RAM, the results on flash (kept
   over sysupgrade: cortex-speedtest.keep, checked by the tests) */
export const RUN_DIR = '/tmp/cortex-speedtest';
export const SERVERS = 'servers.json';	/* in RUN_DIR: the last server list */
export const HISTORY = '/etc/cortex/speedtest.jsonl';
export const HISTORY_MAX = 100;

/* the per-router seed, spread and HH:MM: cortex.common's, one copy for
   cortex-speedtest and cortex-update */
export const router_seed = common.router_seed, spread = common.spread, parse_time = common.parse_time;

/* validated schedule: { enabled, interval, hours, time, weekday } or error string */
export function check_schedule(s) {
	const out = {
		enabled: s?.enabled === true || s?.enabled == '1',
		interval: s?.interval ?? SCHEDULE_DEFAULTS.interval,
		hours: +(s?.hours ?? SCHEDULE_DEFAULTS.hours),
		time: s?.time ?? SCHEDULE_DEFAULTS.time,
		weekday: +(s?.weekday ?? SCHEDULE_DEFAULTS.weekday)
	};

	if (!(out.interval in INTERVALS))
		return { error: 'interval', message: 'interval must be daily, weekly or hours' };
	if (out.interval == 'hours' && !(out.hours in HOURS))
		return { error: 'hours', message: `hours must be one of ${join(', ', HOURS)}` };
	if (out.interval != 'hours' && !parse_time(out.time))
		return { error: 'time', message: 'time must be HH:MM' };
	if (out.interval == 'weekly' && !(out.weekday >= 0 && out.weekday <= 6))
		return { error: 'weekday', message: 'weekday must be 0 (Sunday) to 6' };

	return out;
}

/*
 * The crontab entry for a schedule, or null when it is off. Daily and
 * weekly runs start up to 14 minutes after the chosen time, every-N-hours
 * runs at a fixed minute of the hour; both come from the router's seed.
 * Returns { line, minute, hour, weekday }.
 */
export function cron_entry(s, seed, cmd) {
	s = check_schedule(s);

	if (s.error || !s.enabled) return null;

	cmd ??= '/usr/sbin/cortex-speedtest start --trigger schedule >/dev/null 2>&1';

	if (s.interval == 'hours') {
		const m = spread(seed, 60);

		return { line: `${m} ${s.hours == 1 ? '*' : `*/${s.hours}`} * * * ${cmd} ${TAG}`, minute: m, hour: null, weekday: null };
	}

	let [ h, m ] = parse_time(s.time);
	let d = s.weekday;

	m += spread(seed, 15);

	if (m >= 60) {
		m -= 60;
		h++;

		if (h == 24) {
			h = 0;
			d = (d + 1) % 7;
		}
	}

	return {
		line: `${m} ${h} * * ${s.interval == 'weekly' ? d : '*'} ${cmd} ${TAG}`,
		minute: m, hour: h, weekday: s.interval == 'weekly' ? d : null
	};
}

/* crontab text with our line replaced (or removed when line is null) */
export function crontab_merge(text, line) {
	return common.crontab_merge(text, line, TAG);
}

/*
 * Put our line into root's crontab (or take it out when line is null),
 * under the lock every cortex package takes: cortex.common crontab_update.
 * path, install and lockdir are for tests. Returns { changed, ok }.
 */
export function crontab_update(line, path, install, lockdir) {
	return common.crontab_update(line, TAG, path, install, lockdir);
}

/* ---------------------------------------------------------------------
 * history: JSON lines, newest last, at most `max` entries
 * ------------------------------------------------------------------ */

export function history_read(path, limit) {
	const out = [];
	const text = fs.readfile(path);

	for (let l in split(text ?? '', '\n')) {
		if (l == '') continue;

		let r;

		try { r = json(l); } catch (e) { r = null; }
		if (type(r) == 'object') push(out, r);
	}

	return limit ? slice(out, -limit) : out;
}

export function history_append(path, rec, cap) {
	const all = history_read(path);

	push(all, rec);

	const keep = slice(all, -(cap ?? HISTORY_MAX));
	const dir = replace(path, /\/[^\/]*$/, '');

	if (dir != path) fs.mkdir(dir);

	const tmp = `${path}.tmp`;

	if (!fs.writefile(tmp, join('\n', map(keep, (r) => sprintf('%J', r))) + '\n'))
		return false;

	return fs.rename(tmp, path);
}

/* ---------------------------------------------------------------------
 * server list (speedtest.net "servers" JSON)
 * ------------------------------------------------------------------ */

export function parse_servers(text) {
	let l;

	try { l = json(text ?? ''); } catch (e) { return []; }

	if (type(l) != 'array') return [];

	const out = [];

	for (let s in l) {
		if (type(s) != 'object' || !match(s.host ?? '', /^[A-Za-z0-9.-]+:[0-9]+$/))
			continue;

		push(out, {
			id: '' + s.id, host: s.host, name: s.name, sponsor: s.sponsor,
			country: s.country, cc: s.cc, distance: s.distance != null ? +s.distance : null
		});
	}

	return out;
}

/*
 * Up to n servers from list, in its order: first one of each sponsor, then
 * the rest. A host that is listed twice counts once.
 */
export function pick_servers(list, n) {
	const hosts = {}, sponsors = {}, first = [], rest = [];

	for (let s in list) {
		if (hosts[s.host]) continue;

		const sp = lc(trim(s.sponsor ?? '')) || s.host;

		hosts[s.host] = true;
		push(sponsors[sp] ? rest : first, s);
		sponsors[sp] = true;
	}

	return slice([ ...first, ...rest ], 0, n);
}

/*
 * The servers of a test from those that answered ([{ s, rtt }]): the
 * nearest first. Its ping is the test's latency.
 */
export function choose_servers(answered) {
	const a = sort([ ...answered ], (x, y) => x.rtt - y.rtt);
	const near = filter(a, (x) => x.rtt <= a[0].rtt + MULTI.near_ms);

	return pick_servers(map(near, (x) => ({ ...x.s, rtt: round1(x.rtt) })), MULTI.servers);
}

/* the one server uci names, or null: several. { id, host, name, sponsor } */
export function chosen_server(engine) {
	const id = engine?.server || ENGINE_DEFAULTS.server;

	return match(id, /^[0-9]+$/) ? { id: id, host: engine.server_host, name: engine.server_name, sponsor: engine.server_sponsor } : null;
}

/* ---------------------------------------------------------------------
 * streams over the servers
 * ------------------------------------------------------------------ */

/* how many connections a direction starts with, and the most to one server */
export function stream_plan(nservers, streams) {
	return {
		start: min(MULTI.streams, max(nservers, int(streams) || ENGINE_DEFAULTS.streams)),
		each: min(MULTI.per_server, max(1, int((MULTI.streams + nservers - 1) / nservers)))
	};
}

/*
 * Shares the streams of one direction over the servers. groups: [{ s: the
 * server, conns: its open connections }]; start: how many streams begin;
 * dur: the phase in ms. Streams are added for more speed only in the part
 * that is left out of the result anyway.
 * The connections left over are the reserve, opened before the phase, so
 * nothing waits for a handshake while the data runs.
 *
 *   first()       the connections to begin with, one server after the other
 *   more(t, per)  at every sample (ms, bytes per stream in the order they
 *                 were started): the connections to add now. While the line
 *                 got faster since the last look, ADD more, to the servers
 *                 whose streams are the fastest; for a server that went
 *                 silent, as many as it had.
 *   undo(n)       the last n of them could not be started
 *   end(t, per)   a sample after which nothing is added
 *   ramp(ms)      the share of the phase to leave out: until the last streams
 *                 that were added had STEP_MS to get going
 *   results(ms)   [{ s, mbps, streams, stalled }], over the same time as the
 *                 total, so they add up to it
 *
 * busy(): true when the router's CPU is used up; then more streams only cost.
 */
export function stream_pool(groups, start, dur, busy) {
	const gs = map(groups, (g) => ({ s: g.s, free: [ ...g.conns ], n: 0, curve: [ [ 0, 0 ] ], moved: 0, lost: false }));
	const owner = [], total = [ [ 0, 0 ] ];
	const until = dur * RAMP_MAX;
	let next = STEP_MS, best = 0, settled = 0;

	function take(i) {
		const c = shift(gs[i].free);

		if (c) {
			gs[i].n++;
			push(owner, i);
		}

		return c;
	}

	function sample(t, per) {
		const sum = map(gs, () => 0);
		let all = 0;

		for (let i, b in per) {
			sum[owner[i]] += b;
			all += b;
		}

		for (let i, g in gs) {
			if (sum[i] > g.curve[length(g.curve) - 1][1]) g.moved = t;
			push(g.curve, [ t, sum[i] ]);
		}

		push(total, [ t, all ]);
	}

	/* `want` connections, each to the server that gives most per stream;
	   none to one whose streams give less than a quarter of the best's */
	function grow(want) {
		const out = [];
		const rate = map(gs, (g) => g.lost ? 0 : live_rate(g.curve, STEP_MS) ?? 0);

		const least = max(...map(gs, (g, i) => rate[i] / (g.n || 1))) / 4;

		for (; want > 0; want--) {
			let b = null, top = least;

			for (let i, g in gs) {
				const y = rate[i] / (g.n || 1);

				if (length(g.free) && y > 0 && y >= top) {
					b = i;
					top = y;
				}
			}

			if (b == null) break;
			push(out, take(b));
		}

		return out;
	}

	return {
		first: function() {
			const out = [];

			for (let some = true; some && length(out) < start; ) {
				some = false;

				for (let i = 0; i < length(gs) && length(out) < start; i++) {
					const c = take(i);

					if (c) {
						push(out, c);
						some = true;
					}
				}
			}

			return out;
		},

		more: function(t, per) {
			let want = 0;

			sample(t, per);

			for (let g in gs)
				if (!g.lost && g.n && t - g.moved > STALL_MS) {
					g.lost = true;
					want += g.n;
				}
				else if (g.lost && g.moved == t)
					g.lost = false;

			if (t >= next && t <= until) {
				const r = live_rate(total, STEP_MS) ?? 0;

				next = t + STEP_MS;

				if (r > best * GAIN) {
					best = r;
					if (!(busy && busy())) want += ADD;
				}
				/* an upload begins with the socket buffers filling up, which
				   looks faster than the line: come down from that */
				else
					best = (best + r) / 2;
			}

			const out = want ? grow(want) : [];

			if (length(out)) settled = t + STEP_MS;

			return out;
		},

		/* the last n connections of more() were not started after all */
		undo: function(n) {
			for (; n > 0; n--) gs[pop(owner)].n--;
		},

		end: sample,
		ramp: (ms) => ms > 0 ? min(RAMP_MAX, max(RAMP, 1.0 * settled / ms)) : RAMP,
		results: function(ms) {
			const ramp = this.ramp(ms);

			return map(gs, (g) => ({ s: g.s, mbps: throughput(g.curve, ramp) ?? 0, streams: g.n, stalled: ms - g.moved > STALL_MS }));
		}
	};
}

const JIFFIES = 100.0;	/* a second in /proc (USER_HZ) */

/* CPU time so far from /proc/stat: [ busy, all ] jiffies */
export function cpu_times(text) {
	const f = match(text ?? fs.readfile('/proc/stat') ?? '', /^cpu +([0-9 ]+)/);

	if (!f) return null;

	const v = map(split(trim(f[1]), ' '), (x) => +x);
	let all = 0;

	/* user nice system idle iowait irq softirq steal; guest is in user */
	for (let x in slice(v, 0, 8)) all += x;

	return [ all - v[3] - (v[4] ?? 0), all ];
}

/* CPU time of this process from /proc/self/stat, in jiffies */
export function own_time(text) {
	const f = split(replace(text ?? fs.readfile('/proc/self/stat') ?? '', /^.*\) /, ''), ' ');

	return length(f) > 12 ? +f[11] + +f[12] : null;
}

/* the share of the CPUs in use between two cpu_times(), in % */
export function cpu_share(a, b) {
	return a && b && b[1] > a[1] ? int((b[0] - a[0]) * 100 / (b[1] - a[1])) : null;
}

/*
 * Is the router the limit? check(pct), each time since the last one: true
 * when the CPUs together were in use for pct %, or this process for pct % of
 * the time: the userspace loop runs on one CPU only, and there more streams
 * cost more for each byte (12 about half as much again as 4).
 */
export function cpu_watch() {
	let all = cpu_times(), own = own_time(), t = now();

	return function(pct) {
		const a = cpu_times(), o = own_time(), t1 = now();
		const mine = o != null && own != null && t1 > t ? (o - own) * 1000 / JIFFIES / (t1 - t) * 100 : 0;
		const share = cpu_share(all, a) ?? 0;

		all = a; own = o; t = t1;

		return share >= pct || mine >= pct;
	};
}

/* ---------------------------------------------------------------------
 * protocol
 * ------------------------------------------------------------------ */

const NB = socket.MSG_DONTWAIT | socket.MSG_NOSIGNAL;

/* read one "\n"-terminated line (without it) within tmo ms */
export function readline(s, tmo) {
	const end = now() + tmo;
	let buf = '';

	while (now() < end) {
		const ev = socket.poll(max(1, int(end - now())), s);

		if (!ev || !ev[0] || !ev[0][1]) continue;

		const d = s.recv(4096, NB);

		if (d == null) continue;
		if (d == '') return null;

		buf += d;

		const i = index(buf, '\n');

		if (i >= 0) return trim(substr(buf, 0, i));
	}

	return null;
}

function split_host(hp) {
	const i = rindex(hp, ':');

	return [ substr(hp, 0, i), +substr(hp, i + 1) ];
}

/* connect and greet; returns the socket or null */
export function open(hostport, tmo) {
	const [ h, p ] = split_host(hostport);
	const s = socket.connect(h, p, { socktype: socket.SOCK_STREAM }, tmo ?? 3000);

	if (!s) return null;

	s.setopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, true);
	s.send('HI\n', socket.MSG_NOSIGNAL);

	const hello = readline(s, tmo ?? 3000);

	if (!hello || substr(hello, 0, 6) != 'HELLO ') {
		s.close();
		return null;
	}

	return s;
}

export function ping(s, tmo) {
	const t = now();

	if (s.send(`PING ${int(t)}\n`, socket.MSG_NOSIGNAL) == null) return null;

	const r = readline(s, tmo ?? 2000);

	return r && substr(r, 0, 5) == 'PONG ' ? now() - t : null;
}

/*
 * One timed transfer phase over `conns` (open sockets): kind 'down' or
 * 'up', for dur ms (capped at PHASE_MAX_MS). tick(samples) is called every
 * SAMPLE_MS with the cumulative [[ms, bytes]] curve; returning false stops
 * the phase (cancel). pool (a stream_pool, optional) says which connections
 * to add on the way. Returns { samples, bytes, ms, streams (still alive),
 * error }.
 */
export function transfer(kind, conns, dur, tick, payload, pool) {
	const st = [];
	const t0 = now();
	const stop = t0 + min(dur, PHASE_MAX_MS);
	const samples = [ [ 0, 0 ] ];
	let total = 0, next = t0 + SAMPLE_MS, cancelled = false;

	payload ??= CHUNK;

	if (type(payload) == 'int') {
		const r = fs.readfile('/dev/urandom', payload);

		if (r && length(r) == payload)
			payload = r;
		else {
			let x = 'x';

			while (length(x) < payload) x += x;
			payload = substr(x, 0, payload);
		}
	}

	/* On the EN7528 (MIPS 1004Kc) a 100 Mbit/s download costs about one
	 * core in this process, ~60% of it kernel time (TCP receive and copy)
	 * and ~40% ucode; upload about a third of a core. */
	function add(s) {
		const c = { s: s, n: 0, rem: 0, cur: null, left: 0, dead: false };

		/* keep two requests in flight per stream so the line never idles */
		if (kind == 'down') {
			if (s.send(`DOWNLOAD ${REQ_BYTES}\nDOWNLOAD ${REQ_BYTES}\n`, socket.MSG_NOSIGNAL) != null)
				c.rem = 2 * REQ_BYTES;
			else
				c.dead = true;
		}

		push(st, c);
	}

	const per = () => map(st, (c) => c.n);

	for (let s in conns) add(s);

	while (true) {
		const t = now();

		if (t >= next) {
			push(samples, [ t - t0, total ]);
			next += SAMPLE_MS;

			if (tick && tick(samples) === false) {
				cancelled = true;
				break;
			}

			for (let s in pool?.more(t - t0, per()) ?? []) add(s);
		}

		if (t >= stop) break;

		const live = filter(st, (c) => !c.dead);

		if (!length(live)) break;

		const ev = socket.poll(max(1, int(min(next, stop) - t)),
			...map(live, (c) => [ c.s, kind == 'down' ? socket.POLLIN : (socket.POLLIN | socket.POLLOUT), c ]));

		for (let e in ev ?? []) {
			const c = e[2], f = e[1];

			if (!f) continue;

			if (f & (socket.POLLERR | socket.POLLHUP) && !(f & socket.POLLIN)) {
				c.dead = true;
				continue;
			}

			if (f & socket.POLLIN) {
				for (let k = 0; k < 16; k++) {
					const d = c.s.recv(65536, NB);

					if (d == null) break;
					if (d == '') { c.dead = true; break; }

					if (kind == 'down') {
						const n = length(d);

						total += n;
						c.n += n;
						c.rem -= n;

						if (c.rem < REQ_BYTES) {
							c.s.send(`DOWNLOAD ${REQ_BYTES}\n`, socket.MSG_NOSIGNAL);
							c.rem += REQ_BYTES;
						}
					}
					/* upload: "OK <n> <ms>" replies, nothing to keep */
				}
			}

			if (kind == 'up' && (f & socket.POLLOUT)) {
				for (let k = 0; k < 16; k++) {
					if (c.cur == null) {
						if (c.left > 0) {
							const m = min(c.left, length(payload));

							c.cur = m == c.left ? substr(payload, 0, m - 1) + '\n' : (m == length(payload) ? payload : substr(payload, 0, m));
							c.left -= m;
						}
						else {
							c.cur = `UPLOAD ${REQ_BYTES} 0\n`;
							c.left = REQ_BYTES - length(c.cur);
						}
					}

					const n = c.s.send(c.cur, NB);

					if (n == null || n == 0) break;

					total += n;
					c.n += n;

					if (n < length(c.cur)) {
						c.cur = substr(c.cur, n);
						break;
					}

					c.cur = null;
				}
			}
		}
	}

	const end = now();

	if (!cancelled && samples[length(samples) - 1][0] < end - t0 - 1) {
		push(samples, [ end - t0, total ]);
		pool?.end(end - t0, per());
	}

	return {
		samples: samples, bytes: total, ms: end - t0, cancelled: cancelled,
		streams: length(filter(st, (c) => !c.dead)),
		error: total == 0 && !cancelled ? 'no data moved' : null,
		engine: 'userspace'
	};
}

/* ---------------------------------------------------------------------
 * kernel engine (kmod-cortex-speedtest)
 *
 * The module moves the bulk data itself: it gets the connected sockets
 * and the request lines, discards the download in the kernel and sends
 * the upload from kernel pages. Here we only poll its byte counters.
 * ------------------------------------------------------------------ */

/* the module's interface: src/cortex_speedtest.h (CST_DEV_NAME,
   CST_IOC_TYPE, CST_NR_*) and src/Makefile (obj-m), checked against
   these by the tests */
export const KNAME = 'cortex-speedtest';		/* the misc device */
export const KDEV = '/dev/' + KNAME;
export const KSYS = '/sys/class/misc/' + KNAME + '/dev';	/* MAJOR:MINOR */
export const KMOD = 'cortex_speedtest';		/* the kernel module */
export const KIOC = 0xCE;
export const KNR = { stream: 1, start: 2, stop: 3, stats: 4 };
const K_STREAM = KNR.stream, K_START = KNR.start, K_STOP = KNR.stop, K_STATS = KNR.stats;
/* read size of the stats line: enough for CST_MAX_STREAMS (checked by the tests) */
export const K_STATS_LEN = 1024;

/*
 * A driver for the module's device, or null (absent, not root, busy).
 * { add(sock, kind, size, depth, request), start(ms), stats(), stop(),
 *   close(), error() }; add/start/stop return null on failure.
 */
export function kernel_open(path) {
	const f = fs.open(path ?? KDEV, 'r');

	if (!f) return null;

	let last = null;

	function io(dir, nr, val) {
		const r = f.ioctl(dir, KIOC, nr, val);

		if (r == null) last = fs.error();

		return r;
	}

	return {
		add: (s, kind, size, depth, req) =>
			io(fs.IOC_DIR_WRITE, K_STREAM, `${s.fileno()} ${kind} ${size} ${depth} ${req}`),
		start: (ms) => io(fs.IOC_DIR_WRITE, K_START, `${int(ms)}`),
		stop: () => io(fs.IOC_DIR_NONE, K_STOP),
		stats: function() {
			const r = io(fs.IOC_DIR_READ, K_STATS, K_STATS_LEN);
			let j = null;

			try { j = r != null ? json(trim(r)) : null; } catch (e) { last = `bad stats: ${e}`; }

			return type(j) == 'object' ? j : null;
		},
		close: () => f.close(),
		error: () => last
	};
}

/* the request a stream of `kind` sends: [ size, depth, line ] */
export function kernel_request(kind) {
	return kind == 'down' ? [ REQ_BYTES, 2, `DOWNLOAD ${REQ_BYTES}` ] : [ REQ_BYTES, 1, `UPLOAD ${REQ_BYTES} 0` ];
}

/*
 * transfer() on the kernel engine, same contract and result (engine:
 * 'kernel', plus nic: { dev, bytes } from the egress device's counters).
 * If the module refuses the sockets before the phase starts, the result
 * is { fallback: true, error } and the sockets are untouched, so the
 * caller can run transfer() on them instead. A module from before streams
 * could be added to a running session refuses pool's additions: the phase
 * goes on with those it has (the result's fixed: true).
 */
export function transfer_kernel(kind, conns, dur, tick, drv, pool) {
	const [ size, depth, req ] = kernel_request(kind);

	dur = min(dur, PHASE_MAX_MS);

	/* closing the session before start only drops the module's references */
	function refuse() {
		const e = drv.error();

		drv.close();

		return { fallback: true, error: `kernel engine: ${e}` };
	}

	for (let c in conns)
		if (drv.add(c, kind, size, depth, req) == null)
			return refuse();

	/* the module also stops by itself a little after the phase */
	if (drv.start(dur + 2000) == null)
		return refuse();

	const t0 = now();
	const samples = [ [ 0, 0 ] ];
	let next = t0 + SAMPLE_MS, cancelled = false, s = null, err = null, fixed = false;

	while (true) {
		const wait = next - now();

		if (wait > 0) sleep(max(1, int(wait)));
		next += SAMPLE_MS;

		s = drv.stats();

		if (!s) {
			err = drv.error() ?? 'no stats';
			break;
		}

		push(samples, [ s.ns / 1000000.0, s.bytes ]);

		if (tick && tick(samples) === false) {
			cancelled = true;
			break;
		}

		let added = 0;

		if (fixed)
			pool.end(s.ns / 1000000.0, s.per);
		else if (pool) {
			const more = pool.more(s.ns / 1000000.0, s.per);

			while (added < length(more) && drv.add(more[added], kind, size, depth, req) != null)
				added++;

			fixed = added < length(more);
			pool.undo(length(more) - added);
		}

		if (s.ns / 1000000.0 >= dur || (s.active == 0 && !added)) break;
	}

	drv.stop();

	const f = drv.stats() ?? s;

	drv.close();

	if (!cancelled && f && f.ns / 1000000.0 > samples[length(samples) - 1][0] + 1) {
		push(samples, [ f.ns / 1000000.0, f.bytes ]);
		pool?.end(f.ns / 1000000.0, f.per);
	}

	const total = f?.bytes ?? 0;

	return {
		samples: samples, bytes: total, ms: (f?.ns ?? (now() - t0) * 1000000) / 1000000.0, cancelled: cancelled,
		streams: f ? f.streams - f.errors : 0,
		error: err ? `kernel engine: ${err}` : (total == 0 && !cancelled ? (f?.err ? `no data moved (error ${f.err})` : 'no data moved') : null),
		engine: 'kernel', fixed: fixed,
		nic: f?.dev ? { dev: f.dev, bytes: kind == 'down' ? f.dev_rx : f.dev_tx } : null
	};
}
