// Host-side tests for cortex.speedtest: statistics, schedule/cron line,
// history file, server list, and (with FAKE_PORT) a short run against the
// fake protocol server in fake_server.py.
'use strict';

import * as fs from 'fs';
import * as st from 'cortex.speedtest';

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

/* history */
const tmp = fs.mkdtemp('/tmp/cst-XXXXXX');
const hf = `${tmp}/sub/h.jsonl`;

for (let i = 0; i < 105; i++)
	st.history_append(hf, { id: i, down: i * 1.5 }, 100);

const all = st.history_read(hf);

eq(length(all), 100, 'history keeps 100');
eq(all[0].id, 5, 'history drops the oldest');
eq(st.history_read(hf, 3)[2].id, 104, 'history limit keeps the newest');
fs.writefile(hf, fs.readfile(hf) + 'garbage\n');
eq(length(st.history_read(hf)), 100, 'history skips bad lines');
eq(st.history_read(`${tmp}/none`), [], 'history missing file');

/* servers */
eq(st.parse_servers('[{"id":"1","host":"a.example:8080","name":"A","sponsor":"S","distance":3},{"id":2,"host":"bad host"},7]'),
	[ { id: '1', host: 'a.example:8080', name: 'A', sponsor: 'S', country: null, cc: null, distance: 3 } ], 'server list');
eq(st.parse_servers('<html>'), [], 'server list garbage');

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
}

system(`rm -rf ${tmp}`);
print(`${pass} passed, ${fail} failed\n`);
exit(fail ? 1 : 0);
