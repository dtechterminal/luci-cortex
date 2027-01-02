// Host-side tests for cortex.speedtest: statistics, schedule/cron line,
// history file, server list, and (with FAKE_PORT) a short run against the
// fake protocol server in fake_server.py.
'use strict';

import * as fs from 'fs';
import * as socket from 'socket';
import * as st from 'cortex.speedtest';
import * as history from 'cortex.speedhistory';

let pass = 0, fail = 0;

function ok(c, what) {
	if (c) pass++;
	else { fail++; warn(`FAIL ${what}\n`); }
}

/* JSON compare, with 100.0 == 100 */
function norm(v) {
	return replace(sprintf('%J', v), /([0-9])\.0([^0-9]|$)/g, '$1$2');
}

function eq(a, b, what) {
	ok(norm(a) == norm(b), `${what}: got ${sprintf('%J', a)}, want ${sprintf('%J', b)}`);
}

/*
 * A stand-in for kmod-cortex-speedtest with the driver interface of
 * st.kernel_open(): it moves the data in this process whenever it is
 * polled (the module does it in kernel threads), framed the same way: the
 * request line `depth` times then a new one whenever fewer than one
 * response is owed (down); request line + payload to `size` bytes ending
 * in "\n" (up). fail: 'add' refuses the first socket, 'start' refuses
 * to start, 'stats' stops answering after two polls, 'late' refuses
 * streams once it runs (a module from before they could be added then).
 */
function fake_driver(log, fail) {
	const S = { started: false, stopped: false, closed: false, polls: 0 };
	const streams = [];
	const NB = socket.MSG_DONTWAIT | socket.MSG_NOSIGNAL;
	let t0 = 0, t1 = 0, last = null;

	function pump(ms) {
		const end = st.now() + ms;

		while (st.now() < end && !S.stopped) {
			for (let t in streams) {
				if (t.kind == 'down') {
					for (let k = 0; k < 16; k++) {
						const d = t.s.recv(65536, NB);

						if (d == null || d == '') break;
						t.bytes += length(d);
						t.owed -= length(d);

						while (t.owed <= t.size * (t.depth - 1)) {
							t.s.send(t.req, socket.MSG_NOSIGNAL);
							t.owed += t.size;
						}
					}
				}
				else {
					while (t.s.recv(65536, NB)) ;	/* replies */

					for (let k = 0; k < 16; k++) {
						if (t.cur == null) {
							if (!t.left) {
								t.cur = t.req;
								t.left = t.size - length(t.req);
							}
							else {
								const m = min(t.left, 32768);

								t.cur = m == t.left ? substr(t.pay, 0, m - 1) + '\n' : substr(t.pay, 0, m);
								t.left -= m;
							}
						}

						const n = t.s.send(t.cur, NB);

						if (!n) break;
						t.bytes += n;
						if (n < length(t.cur)) { t.cur = substr(t.cur, n); break; }
						t.cur = null;
					}
				}
			}
		}
	}

	function begin(t) {
		let p = 'p';

		while (length(p) < 32768) p += p;
		t.pay = p;

		if (t.kind == 'down')
			for (let i = 0; i < t.depth; i++) {
				t.s.send(t.req, socket.MSG_NOSIGNAL);
				t.owed += t.size;
			}
	}

	return {
		state: S,
		add: function(s, kind, size, depth, req) {
			if ((S.started && fail == 'late') || fail == 'add') { last = fail == 'add' ? 'Protocol not supported' : 'busy'; return null; }

			push(log, [ kind, size, depth, req ]);
			push(streams, { s: s, kind: kind, size: size, depth: depth, req: req + '\n', bytes: 0, owed: 0, left: 0, cur: null, pay: null });
			if (S.started) begin(streams[length(streams) - 1]);

			return length(streams) - 1;
		},
		start: function(ms) {
			/* the module fails START before it touches the sockets */
			if (fail == 'start') { last = 'Cannot allocate memory'; return null; }

			S.started = true;
			t0 = st.now();

			for (let t in streams) begin(t);

			return 0;
		},
		stats: function() {
			if (fail == 'stats' && ++S.polls > 2) { last = 'Input/output error'; return null; }

			pump(150);

			const b = map(streams, (t) => t.bytes);
			let tot = 0;

			for (let x in b) tot += x;

			return {
				state: S.stopped ? 'stopped' : 'running', ns: ((S.stopped ? t1 : st.now()) - t0) * 1000000,
				streams: length(streams), active: S.stopped ? 0 : length(streams), errors: 0, err: 0,
				per: b, bytes: tot, dev: 'fake0', dev_rx: tot, dev_tx: tot
			};
		},
		stop: function() { if (!S.stopped) { S.stopped = true; t1 = st.now(); } return 0; },
		close: function() { S.closed = true; },
		error: () => last
	};
}

/* statistics */
eq(st.latency_stats([ 10, 12, 11, 30, 10 ]), { latency: 11, jitter: 10.5, min: 10 }, 'latency median/jitter');
eq(st.latency_stats([]), { latency: null, jitter: null, min: null }, 'latency empty');
eq(st.latency_stats([ 7.26 ]), { latency: 7.3, jitter: 0, min: 7.3 }, 'latency single');

/* 100 Mbit/s = 12500 bytes/ms, with a slow first second */
const curve = [ [ 0, 0 ], [ 1000, 2500000 ], [ 2000, 15000000 ], [ 10000, 115000000 ] ];

eq(st.throughput(curve), 100, 'throughput skips the ramp');
eq(st.throughput([ [ 0, 0 ] ]), null, 'throughput needs two samples');
eq(st.live_rate(curve, 1000), 100, 'live rate over the last second');
eq(st.round1(12.345), 12.3, 'round1');

/* schedule */
eq(st.check_schedule({ interval: 'monthly' }).error, 'interval', 'bad interval');
eq(st.check_schedule({ interval: 'hours', hours: 5 }).error, 'hours', 'bad hours');
eq(st.check_schedule({ interval: 'daily', time: '25:00' }).error, 'time', 'bad time');
eq(st.check_schedule({ interval: 'weekly', time: '03:00', weekday: 9 }).error, 'weekday', 'bad weekday');
eq(st.cron_entry({ enabled: '0' }, 'x'), null, 'off: no cron line');

const sp = st.spread('aa:bb:cc:dd:ee:ff', 15);

ok(sp >= 0 && sp < 15 && st.spread('aa:bb:cc:dd:ee:ff', 15) == sp, 'spread is stable and in range');
ok(st.spread('aa:bb:cc:dd:ee:00', 60) != st.spread('aa:bb:cc:dd:ee:01', 60) || st.spread('11', 60) != st.spread('12', 60), 'spread differs by seed');

const d = st.cron_entry({ enabled: '1', interval: 'daily', time: '03:00' }, 'seed', 'X');

eq(d.line, `${d.minute} 3 * * * X ${st.TAG}`, 'daily line');
ok(d.minute >= 0 && d.minute < 15, 'daily offset < 15 min');

const w = st.cron_entry({ enabled: true, interval: 'weekly', time: '23:59', weekday: 6 }, 'seed', 'X');

ok(w.minute == (59 + st.spread('seed', 15)) % 60, 'weekly minute');
ok(st.spread('seed', 15) == 0 ? (w.hour == 23 && w.weekday == 6) : (w.hour == 0 && w.weekday == 0), 'weekly wraps to Sunday 00:xx');

const h = st.cron_entry({ enabled: '1', interval: 'hours', hours: '6' }, 'seed', 'X');

eq(h.line, `${st.spread('seed', 60)} */6 * * * X ${st.TAG}`, 'every 6 hours');
eq(st.cron_entry({ enabled: '1', interval: 'hours', hours: 1 }, 'seed', 'X').line, `${st.spread('seed', 60)} * * * * X ${st.TAG}`, 'every hour');

/* crontab merge */
eq(st.crontab_merge('0 1 * * * a\n5 2 * * * b # cortex-speedtest\n', 'L # cortex-speedtest'), '0 1 * * * a\nL # cortex-speedtest\n', 'merge replaces our line');
eq(st.crontab_merge('0 1 * * * a\n5 2 * * * b # cortex-speedtest\n', null), '0 1 * * * a\n', 'merge removes our line');
eq(st.crontab_merge('', null), '', 'merge empty');

/* router seed and the locked crontab writer (crontab - replaced by cat) */
const ct = fs.mkdtemp('/tmp/cst-cron-XXXXXX');
const cf = `${ct}/crontabs/root`, lk = `${ct}/lock`, inst_cmd = `cat > ${cf}`;

eq(st.router_seed(ct), null, 'seed: no interfaces');
fs.mkdir(`${ct}/eth0`); fs.writefile(`${ct}/eth0/address`, '00:00:00:00:00:00\n');
fs.mkdir(`${ct}/br-lan`); fs.writefile(`${ct}/br-lan/address`, 'aa:bb:cc:dd:ee:ff\n');
eq(st.router_seed(ct), 'aa:bb:cc:dd:ee:ff', 'seed: zero MAC skipped');
fs.mkdir(`${ct}/crontabs`);
fs.writefile(cf, '1 2 * * * a\nL # cortex-update\n');
eq(st.crontab_update('S # cortex-speedtest', cf, inst_cmd, lk), { changed: true, ok: true }, 'crontab: line added');
eq(fs.readfile(cf), '1 2 * * * a\nL # cortex-update\nS # cortex-speedtest\n', 'crontab: the updater line kept');
ok(!fs.access(lk), 'crontab: lock released');
eq(st.crontab_update('S # cortex-speedtest', cf, inst_cmd, lk).changed, false, 'crontab: unchanged');
fs.mkdir(lk);
system(`touch -d '-60 seconds' ${lk}`);
eq(st.crontab_update(null, cf, inst_cmd, lk), { changed: true, ok: true }, 'crontab: stale lock taken over, line removed');
eq(fs.readfile(cf), '1 2 * * * a\nL # cortex-update\n', 'crontab: only our line removed');
eq(st.crontab_update('S # cortex-speedtest', cf, 'exit 3', lk).ok, false, 'crontab: a failing crontab is reported');
/* a crontab that exits unread: more than a pipe buffer must fail the write, not kill us (SIGPIPE) */
const pipe0 = signal('PIPE');
let big = '';
for (let i = 0; i < 4000; i++) big += `${i % 60} 1 * * * /bin/true padding-padding-padding ${i}\n`;
fs.writefile(cf, big);
eq(st.crontab_update('S # cortex-speedtest', cf, 'exit 0', lk).ok, false, 'crontab: an unread write is reported');
ok(!fs.access(lk), 'crontab: lock released after an unread write');
eq(signal('PIPE'), pipe0, 'crontab: SIGPIPE action restored');
/* a stale lock that cannot be removed: waits about 5 s, then writes unlocked */
fs.mkdir(lk); fs.writefile(`${lk}/junk`, 'x');
system(`touch -d '-60 seconds' ${lk}`);
const t0 = time();
eq(st.crontab_update('S # cortex-speedtest', cf, inst_cmd, lk), { changed: true, ok: true }, 'crontab: a stuck lock does not block the write');
ok(time() - t0 >= 4, `crontab: a stuck lock is waited for (${time() - t0} s)`);
ok(fs.access(`${lk}/junk`), 'crontab: a lock that is not ours is left alone');
system(`rm -rf ${ct}`);
eq(st.check_schedule({}).time, st.DEFAULT_TIME, 'default time is DEFAULT_TIME');
eq(st.check_schedule({}), { enabled: false, interval: 'daily', hours: 6, time: '03:00', weekday: 0 }, 'schedule defaults (rpcd fallback)');

/* history: the store in CORTEX_STORE_ROOT (run.sh) */
const tmp = fs.mkdtemp('/tmp/cst-XXXXXX');
const hf = `${tmp}/h.jsonl`;
const MARK = `<b>"o'x</b>'); DROP TABLE speedtest; --`;
const before = map([ 1, 2, 3 ], (i) => ({ id: `old${i}`, time: i, trigger: 'manual', down: 90.5, up: 9.5, latency: 4.5, jitter: 0.5, error: null, server: { name: MARK }, streams: 4 }));

eq(history.read(5, hf), [], 'history: none yet');
fs.writefile(hf, 'garbage\n' + join('\n', map(before, (r) => sprintf('%J', r))) + '\n[1]\n');
eq(history.read(0, hf), before, 'history: what the file of before has');
ok(fs.access(hf), 'history: the file stays until there is a new result');
eq(history.read(0, hf), before, 'history: taken over once');
for (let i = 4; i <= 103; i++)
	if (i < 90 || i == 103) eq(history.append({ id: `n${i}`, time: i, trigger: 'schedule', down: null, up: i, error: MARK, iface: 'wan' }, hf), null, `history: result ${i}`);
ok(!fs.access(hf), 'history: the file is gone then');

const all = history.read(0, hf);

eq(length(all), 90, 'history: all of them');
eq([ all[0].id, all[-1].id, all[-1].error, all[-1].iface, all[-1].down, all[-1].up ], [ 'old1', 'n103', MARK, 'wan', null, 103 ], 'history: oldest first, texts as they were');
eq(map(history.read(2, hf), (r) => r.id), [ 'n89', 'n103' ], 'history: a limit keeps the newest');

/* servers */
eq(st.parse_servers('[{"id":"1","host":"a.example:8080","name":"A","sponsor":"S","distance":3},{"id":2,"host":"bad host"},7]'),
	[ { id: '1', host: 'a.example:8080', name: 'A', sponsor: 'S', country: null, cc: null, distance: 3 } ], 'server list');
eq(st.parse_servers('<html>'), [], 'server list garbage');

/* which servers: one of each sponsor first, a host once */
const sl = map([ [ 'a', 'S1' ], [ 'b', 's1 ' ], [ 'c', 'S2' ], [ 'a', 'S3' ], [ 'd', null ], [ 'e', null ] ],
	(x) => ({ id: x[0], host: `${x[0]}.example:8080`, sponsor: x[1] }));
const ids = (l) => join('', map(l, (s) => s.id));

eq(ids(st.pick_servers(sl, 10)), 'acdeb', 'pick: each sponsor first, no host twice');
eq(ids(st.pick_servers(sl, 2)), 'ac', 'pick: limit');
eq(ids(st.pick_servers([], 4)), '', 'pick: no servers');
eq(ids(st.choose_servers([ { s: sl[0], rtt: 9 }, { s: sl[1], rtt: 3.14 }, { s: sl[2], rtt: 5 }, { s: sl[4], rtt: 3 + st.MULTI.near_ms + 1 } ])), 'bca',
	'choose: nearest first, a second of one sponsor last, a distant one not at all');
eq(st.choose_servers([ { s: sl[1], rtt: 3.14 } ])[0].rtt, 3.1, 'choose: only one answered');

/* uci: several servers unless one is named; a config from before the choice */
eq(st.chosen_server({ streams: '4', duration: '10', mode: 'auto' }), null, 'uci: an old config means several');
eq([ st.chosen_server(null), st.chosen_server({ server: 'multi' }), st.chosen_server({ server: '' }) ], [ null, null, null ], 'uci: several');
eq(st.chosen_server({ server: '7', server_host: 'a.example:8080', server_name: 'N', server_sponsor: 'S' }), { id: '7', host: 'a.example:8080', name: 'N', sponsor: 'S' }, 'uci: one server');

/* streams: uci's 4 of today's routers, other values, and the cap */
eq(st.stream_plan(4, 4), { start: 4, each: 3 }, 'plan: 4 servers, 4 streams');
eq(st.stream_plan(1, 4), { start: 4, each: st.MULTI.per_server }, 'plan: one server');
eq(st.stream_plan(4, 1).start, 4, 'plan: each server gets one');
eq(st.stream_plan(2, 99).start, st.MULTI.streams, 'plan: the cap');
eq(st.stream_plan(3, 'x').start, st.ENGINE_DEFAULTS.streams, 'plan: a bad value');

eq([ st.cpu_times('cpu  10 5 20 50 5 1 9 0 3 0\ncpu0 1 1 1 1\n'), st.cpu_times('') ], [ [ 45, 100 ], null ], 'cpu: /proc/stat');
eq([ st.cpu_share([ 0, 0 ], [ 45, 100 ]), st.cpu_share([ 5, 9 ], [ 5, 9 ]), st.cpu_share(null, [ 1, 2 ]) ], [ 45, null, null ], 'cpu: share');
eq(st.own_time('12 (a (b) c) S 1 2 3 4 5 6 7 8 9 10 30 12 0 0'), 42, 'cpu: /proc/self/stat');
{
	const w = st.cpu_watch(), end = st.now() + 300;
	let n = 0;

	while (st.now() < end) n++;
	eq(w(9999), false, 'cpu: below the limit');
	while (st.now() < end + 300) n++;
	ok(w(10), 'cpu: a process that spins is at the limit');
}

/*
 * stream_pool on a made-up line, 10 s in samples of 250 ms. srv: what each
 * server gives at most, each(stream) at most, line: all together, in
 * bytes/ms. dead: { server: ms it stops at }. Returns what was started.
 */
function play(srv, line, each, start, dead, busy) {
	const groups = map(srv, (c, i) => ({ s: { id: i }, conns: map([ 1, 2, 3 ], (k) => ({ i: i })) }));
	const pool = st.stream_pool(groups, start, 10000, busy);
	const on = pool.first(), per = map(on, () => 0), samples = [ [ 0, 0 ] ];
	let total = 0, late = 0;

	for (let t = 250; t <= 10000; t += 250) {
		const n = map(srv, () => 0);

		for (let s in on) n[s.i]++;

		const want = map(srv, (c, i) => dead?.[i] != null && t > dead[i] ? 0 : min(c, n[i] * each));
		let sum = 0;

		for (let w in want) sum += w;

		const k = sum > line ? line * 1.0 / sum : 1.0;

		for (let j, s in on)
			if (n[s.i]) {
				const b = want[s.i] * k * 250 / n[s.i];

				per[j] += b;
				total += b;
			}

		push(samples, [ t, total ]);

		for (let s in pool.more(t, [ ...per ])) {
			push(on, s);
			push(per, 0);
			if (t > 4000) late++;
		}
	}

	return { n: length(on), on: on, late: late, mbps: st.throughput(samples, pool.ramp(10000)), res: pool.results(10000), ramp: pool.ramp(10000) };
}

/* 100 Mbit/s = 12500 bytes/ms. The owner's case: the nearest gives 94, the line 300 */
{
	let p = play([ 11750, 125000, 125000, 125000 ], 37500, 125000, 4);

	eq(p.mbps, 300, 'pool: a slow server does not set the result');
	ok(p.n <= 6, `pool: a full line gets no more streams (${p.n})`);
	const sum = p.res[0].mbps + p.res[1].mbps + p.res[2].mbps + p.res[3].mbps;

	ok(sum > 299.5 && sum < 300.5, 'pool: the servers add up to the total');

	/* a stream gives 30 Mbit/s: more are needed, and they go to the fast servers */
	p = play([ 625, 125000, 125000, 125000 ], 1250000, 3750, 4);
	ok(p.n > 8 && p.n <= st.MULTI.streams, `pool: streams are added while the line gets faster (${p.n})`);
	eq(p.res[0].streams, 1, 'pool: none of them to the slow server');
	eq(p.late, 0, 'pool: not in the part that is measured');
	p = play([ 125000, 125000, 125000, 125000 ], 1250000, 3750, 4);
	eq(p.n, st.MULTI.streams, 'pool: up to the cap');
	ok(p.ramp > st.RAMP && p.ramp <= st.RAMP_MAX, `pool: the time of adding is left out (${p.ramp})`);

	/* the same with a busy router */
	eq(play([ 625, 125000, 125000, 125000 ], 1250000, 3750, 4, null, () => true).n, 4, 'pool: no more streams on a busy router');

	/* one dies in the middle: its streams start elsewhere, the line stays full */
	p = play([ 125000, 125000, 125000, 125000 ], 37500, 125000, 4, { '1': 6000 });
	eq([ p.mbps, map(p.res, (r) => r.stalled) ], [ 300, [ false, true, false, false ] ], 'pool: a dead server is told, the line stays full');
	ok(p.late >= 1, `pool: its streams start at the others (${p.late})`);

	/* all but one dead from the start */
	p = play([ 125000, 125000, 125000, 125000 ], 37500, 12500, 4, { '0': 0, '1': 0, '2': 0 });
	eq([ p.mbps, p.res[3].streams ], [ 300, 3 ], 'pool: one server left');

	const u = st.stream_pool([ { s: {}, conns: [ 1, 2, 3 ] } ], 2, 10000);

	u.first(); u.more(500, [ 1000000, 0 ]); u.undo(1);
	eq(u.results(500)[0].streams, 2, 'pool: undo');
}

/* end to end against fake_server.py */
const port = getenv('FAKE_PORT');

if (port) {
	const s = st.open(`127.0.0.1:${port}`, 2000);

	ok(s != null, 'connect + HELLO');

	const r = st.ping(s, 1000);

	ok(r != null && r >= 0 && r < 100, `ping ${r}`);
	s.close();

	for (let kind in [ 'down', 'up' ]) {
		const conns = [ st.open(`127.0.0.1:${port}`), st.open(`127.0.0.1:${port}`) ];
		let ticks = 0;
		const res = st.transfer(kind, conns, 1500, () => { ticks++; return true; });

		for (let c in conns) c.close();
		ok(res.bytes > 1000000 && !res.error, `${kind}: ${res.bytes} bytes`);
		ok(ticks >= 4, `${kind}: progress ticks ${ticks}`);
		ok(st.throughput(res.samples) > 0, `${kind}: ${st.throughput(res.samples)} Mbit/s`);
	}

	/* cancel from the tick callback */
	const c2 = [ st.open(`127.0.0.1:${port}`) ];
	let n = 0;
	const rc = st.transfer('down', c2, 5000, () => ++n < 3);

	c2[0].close();
	ok(rc.cancelled && rc.ms < 2000, 'cancel stops the phase');
	eq(rc.engine, 'userspace', 'userspace engine is recorded');

	/* kernel engine against a fake driver that does what the module does */
	const log = [];

	for (let kind in [ 'down', 'up' ]) {
		const conns = [ st.open(`127.0.0.1:${port}`), st.open(`127.0.0.1:${port}`) ];
		const drv = fake_driver(log);
		let ticks = 0;
		const res = st.transfer_kernel(kind, conns, 1500, () => { ticks++; return true; }, drv);

		for (let c in conns) c.close();
		ok(!res.fallback && res.engine == 'kernel', `kernel ${kind}: engine ${res.engine}`);
		ok(res.bytes > 1000000 && !res.error, `kernel ${kind}: ${res.bytes} bytes ${res.error}`);
		ok(ticks >= 4, `kernel ${kind}: progress ticks ${ticks}`);
		ok(st.throughput(res.samples) > 0, `kernel ${kind}: ${st.throughput(res.samples)} Mbit/s`);
		ok(res.ms >= 1400 && res.ms < 3000, `kernel ${kind}: phase ${res.ms} ms`);
		ok(drv.state.stopped && drv.state.closed, `kernel ${kind}: stopped and closed`);
		eq(res.nic, { dev: 'fake0', bytes: res.bytes }, `kernel ${kind}: nic counters`);
		eq(res.streams, 2, `kernel ${kind}: streams`);
	}

	eq(log, [
		[ 'down', st.REQ_BYTES, 2, `DOWNLOAD ${st.REQ_BYTES}` ], [ 'down', st.REQ_BYTES, 2, `DOWNLOAD ${st.REQ_BYTES}` ],
		[ 'up', st.REQ_BYTES, 1, `UPLOAD ${st.REQ_BYTES} 0` ], [ 'up', st.REQ_BYTES, 1, `UPLOAD ${st.REQ_BYTES} 0` ]
	], 'kernel requests');

	/* cancel */
	const c3 = [ st.open(`127.0.0.1:${port}`) ];
	const d3 = fake_driver([]);
	let n3 = 0;
	const r3 = st.transfer_kernel('down', c3, 5000, () => ++n3 < 3, d3);

	c3[0].close();
	ok(r3.cancelled && r3.ms < 2000 && d3.state.stopped && d3.state.closed, 'kernel: cancel stops and closes');

	/* streams added on the way: the module takes them, an older one refuses */
	for (let old in [ false, true ]) {
		const all = map([ 1, 2, 3, 4 ], () => st.open(`127.0.0.1:${port}`));
		const pool = st.stream_pool([ { s: { id: 1 }, conns: slice(all, 0, 2) }, { s: { id: 2 }, conns: slice(all, 2) } ], 2, 2000);
		const drv = fake_driver([], old ? 'late' : null);
		const res = st.transfer_kernel('down', pool.first(), 2000, null, drv, pool);
		const sv = pool.results(res.ms);

		for (let c in all) c.close();
		eq([ !!res.fixed, res.streams ], old ? [ true, 2 ] : [ false, 4 ], `kernel ${old ? 'without' : 'with'} adding: streams`);
		ok(!res.error && sv[0].mbps > 0 && sv[1].mbps > 0, `kernel ${old ? 'without' : 'with'} adding: ${sv[0].mbps} + ${sv[1].mbps} Mbit/s`);
		eq(sv[0].streams + sv[1].streams, res.streams, 'kernel adding: streams counted');
	}

	/* the module refuses a socket: fallback, sockets untouched, session closed */
	const c4 = [ st.open(`127.0.0.1:${port}`) ];
	const d4 = fake_driver([], 'add');
	const r4 = st.transfer_kernel('down', c4, 1000, null, d4);

	ok(r4.fallback && d4.state.closed && !d4.state.started, `kernel refused: ${r4.error}`);
	ok(st.ping(c4[0], 1000) != null, 'kernel refused: socket still usable');
	c4[0].close();

	/* START fails (e.g. no memory for a thread): same fallback, socket usable */
	const c8 = [ st.open(`127.0.0.1:${port}`) ];
	const d8 = fake_driver([], 'start');
	const r8 = st.transfer_kernel('up', c8, 1000, null, d8);

	ok(r8.fallback && d8.state.closed && !d8.state.started, `kernel start refused: ${r8.error}`);
	ok(st.ping(c8[0], 1000) != null, 'kernel start refused: socket still usable');
	c8[0].close();

	/* a device that is not the module (ioctl ENOTTY): fallback */
	const plain = `${tmp}/notadev`;

	fs.writefile(plain, '');

	const c5 = [ st.open(`127.0.0.1:${port}`) ];
	const d5 = st.kernel_open(plain);
	const r5 = st.transfer_kernel('down', c5, 1000, null, d5);

	ok(r5.fallback && match(r5.error, /kernel engine: /), `not a device: ${r5.error}`);
	c5[0].close();
	eq(st.kernel_open(`${tmp}/missing`), null, 'kernel_open without the device');

	/* stats lost mid-phase: error, not a hang */
	const c6 = [ st.open(`127.0.0.1:${port}`) ];
	const d6 = fake_driver([], 'stats');
	const r6 = st.transfer_kernel('down', c6, 3000, null, d6);

	c6[0].close();
	ok(r6.error && d6.state.closed, `kernel stats lost: ${r6.error}`);

	/* the server saw well-formed requests and uploads throughout */
	const s7 = st.open(`127.0.0.1:${port}`);

	s7.send('STATS\n');

	const sv = json(st.readline(s7, 2000) ?? '{}');

	s7.close();
	ok(sv.uploads > 0 && sv.downloads > 0, `server served ${sv.downloads} downloads, ${sv.uploads} uploads`);
	eq(sv.errors, 0, `server framing errors (${sv.last_error})`);
}

/* ---- single sources: cortex.common's helpers, and the copies of speedtest.uc's facts ---- */
{
	const pkg = replace(sourcepath(0, true), /\/tests$/, '');

	/* the schedule offsets did not move with the code (values of the old copy) */
	eq([ st.spread('aa:bb:cc:dd:ee:ff', 15), st.spread('seed', 60), st.spread('00:00:5e:00:53:01', 60), st.spread('update-00:00:5e:00:53:01', 1440) ],
		[ 11, 58, 44, 1236 ], 'spread: the same offsets as before');
	eq([ st.parse_time('3:05'), st.parse_time('23:59'), st.parse_time('24:00') ], [ [ 3, 5 ], [ 23, 59 ], null ], 'parse_time: cortex.common');

	/* the shipped config names speedtest.uc's defaults */
	const conf = {};
	let sec = null;

	for (let l in split(fs.readfile(`${pkg}/files/cortex-speedtest.config`) ?? '', '\n')) {
		let m = match(l, /^config [a-z]+ '([a-z]+)'/);

		if (m) conf[sec = m[1]] = {};
		else if ((m = match(l, /^[ \t]+option ([a-z]+) '([^']*)'/)) && sec)
			conf[sec][m[1]] = m[2];
	}

	const d = st.SCHEDULE_DEFAULTS, e = st.ENGINE_DEFAULTS;

	eq(conf.schedule, { enabled: d.enabled ? '1' : '0', interval: d.interval, hours: `${d.hours}`, time: d.time, weekday: `${d.weekday}` },
		'config: schedule defaults are SCHEDULE_DEFAULTS');
	eq(conf.engine, { streams: `${e.streams}`, duration: `${e.duration}`, mode: e.mode, server: e.server }, 'config: engine defaults are ENGINE_DEFAULTS');
	eq(trim(fs.readfile(`${pkg}/files/cortex-speedtest.keep`) ?? ''), st.HISTORY_OLD, 'keep file: HISTORY_OLD');

	/* the kernel module's interface header */
	const h = fs.readfile(`${pkg}/src/cortex_speedtest.h`) ?? '';
	const def = (n) => match(h, regexp(`#define ${n}[ \t]+([^ \t\n]+)`))?.[1];

	eq([ json(def('CST_DEV_NAME') ?? 'null'), +def('CST_IOC_TYPE'),
		{ stream: +def('CST_NR_STREAM'), start: +def('CST_NR_START'), stop: +def('CST_NR_STOP'), stats: +def('CST_NR_STATS') } ],
		[ st.KNAME, st.KIOC, st.KNR ], 'ioctl ABI: cortex_speedtest.h is KNAME, KIOC, KNR');
	eq([ st.KDEV, st.KSYS ], [ `/dev/${st.KNAME}`, `/sys/class/misc/${st.KNAME}/dev` ], 'KDEV and KSYS are built from KNAME');
	eq(match(fs.readfile(`${pkg}/src/Makefile`) ?? '', /obj-m[ \t]*\+?=[ \t]*([A-Za-z0-9_]+)\.o/)?.[1], st.KMOD,
		'src/Makefile builds KMOD');
	ok(index(fs.readfile(`${pkg}/Makefile`) ?? '', `/src/${st.KMOD}.ko`) >= 0, 'the kernel package ships KMOD');
	ok(index(fs.readfile(`${pkg}/src/cortex_speedtest.c`) ?? '', '#include "cortex_speedtest.h"') >= 0, 'the module includes the header');

	/* the module's limits hold what the client asks of it */
	const c = fs.readfile(`${pkg}/src/cortex_speedtest.c`) ?? '';
	const cmax = +match(c, /#define CST_MAX_STREAMS[ \t]+([0-9]+)/)?.[1];
	const big = '18446744073709551615';	/* a u64 at its largest */
	const line = sprintf('{"state":"running","ns":%s,"streams":%d,"active":%d,"errors":%d,"err":-2147483648,"per":[%s],"bytes":%s,"dev":"%s","dev_rx":%s,"dev_tx":%s}\n',
		big, cmax, cmax, cmax, join(',', map(split(rtrim(replace(sprintf(`%${cmax}s`, ''), / /g, 'x,'), ','), ','), () => big)), big, '123456789012345', big, big);

	ok(st.MULTI.streams <= cmax && st.MULTI.per_server <= st.MULTI.streams, `MULTI.streams (${st.MULTI.streams}) is not above CST_MAX_STREAMS (${cmax})`);
	ok(length(line) < st.K_STATS_LEN && st.K_STATS_LEN <= +match(c, /#define CST_STATS_MAX[ \t]+([0-9]+)/)?.[1], `the longest stats line (${length(line)}) fits K_STATS_LEN (${st.K_STATS_LEN})`);

	/* the web UI's fallbacks (for a router that does not send choices yet) */
	const js = fs.readfile(`${pkg}/../luci-app-cortex/htdocs/luci-static/resources/cortex/speedtest.js`) ?? '';
	const at = index(js, 'const FALLBACK = {');
	const fb = at < 0 ? '' : substr(js, at, index(substr(js, at), '};'));
	const list = (k) => match(fb, regexp(`${k}: \\[([^]]*)]`))?.[1];
	const strs = (v) => map(split(v ?? '', ','), (x) => trim(replace(x, /'/g, '')));
	const fd = match(fb, /defaults: \{ enabled: (false|true), interval: '([a-z]+)', hours: ([0-9]+), time: '([0-9:]+)', weekday: ([0-9]+) \}/);

	eq([ strs(list('intervals')), map(strs(list('hours')), (x) => +x) ], [ st.INTERVALS, st.HOURS ], 'speedtest.js FALLBACK choices are speedtest.uc\'s');
	eq(match(js, /const MULTI = '([a-z]+)';/)?.[1], st.SERVER_MULTI, 'speedtest.js MULTI is SERVER_MULTI');
	eq(fd ? { enabled: fd[1] == 'true', interval: fd[2], hours: +fd[3], time: fd[4], weekday: +fd[5] } : null, d, 'speedtest.js FALLBACK defaults are SCHEDULE_DEFAULTS');
}

system(`rm -rf ${tmp}`);
print(`${pass} passed, ${fail} failed\n`);
exit(fail ? 1 : 0);
