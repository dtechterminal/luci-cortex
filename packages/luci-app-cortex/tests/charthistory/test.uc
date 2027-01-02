'use strict';
import * as store from 'cortex.store';
import * as ch from 'cortex.charthistory';
import { drive_ranges } from 'cortex.common';

let bad = 0, n = 0;
const eq = (got, want, what) => { n++; if (sprintf('%J', got) != sprintf('%J', want)) { bad++; printf('FAIL %s: %J, not %J\n', what, got, want); } };
const open = (name) => store.open(name, { mount: getenv('CORTEX_STORE_ROOT') + '/drive', limit: ch.LIMIT }) ?? die(store.error());
const DAY = 86400, HOUR = 3600, T0 = 1798848000;	/* a whole day */

eq(drive_ranges({ get_all: () => ({ history: '1', history_drive: 'AB12-34CD' }) }), keys(ch.RANGES), 'the ranges that the charts are told of');
eq(drive_ranges({ get_all: () => ({ history: '0', history_drive: 'AB12-34CD' }) }), [], 'none when it is off');

/* -- latency -- */
eq(ch.points('100 1.5 1 2 0\n400 - - - 100\n\nx\n700 3\n'), [ [ 100, 1.5, 1, 2, 0 ], [ 400, null, null, null, 100 ] ], 'the lines of the points');

let db = open('latency');
const day = (from, to, ms) => { const l = []; for (let t = from; t < to; t += 300) push(l, [ t, ms, ms - 1, ms + 1, 0 ]); return l; };
let now = T0 + DAY;

eq(ch.keep_latency(db, { '192.0.2.1': day(T0, now, 10), 'example.net': day(T0, now, 20) }, now), null, 'kept');
eq(db.total([]), 2 * 287, 'every whole slot, the newest waits');
eq(ch.keep_latency(db, { '192.0.2.1': day(T0, now, 10), 'example.net': day(T0, now, 20) }, now), null, 'again');
eq(db.total([]), 2 * 287, 'nothing twice');
now += HOUR;
eq(ch.keep_latency(db, { '192.0.2.1': day(T0 + HOUR, now, 30) }, now), null, 'an hour later');
eq(db.total([ { col: 'host', op: 'in', v: [ '192.0.2.1' ] } ]), 287 + 12, 'the hour is added');
eq(ch.keep_latency(db, { '192.0.2.1': day(T0, now, 1) }, now - 3 * HOUR), 'clock', 'records from later: not now');

let l = ch.latency(db, '192.0.2.1', '1w', now, [ [ now - 300, 50, 50, 50, 50 ] ]);
eq(l[0], [ T0, 10.0, 9.0, 11.0, 0.0 ], 'a slot of half an hour');
eq(length(l), 50, 'as many slots as there is something in');
eq(l[-1], [ now - 1800, 33.3, 29.0, 50.0, 8.3 ], 'what is in memory comes after it');
l = ch.latency(db, '192.0.2.1', '1m', now, []);
eq(length(l), 13, 'the month in two-hour slots');
eq(ch.latency(db, '192.0.2.9', '1m', now, []), [], 'another host');
eq(ch.latency(null, '192.0.2.1', '1w', now, [ [ now - 300, null, null, null, 100 ] ]), [ [ now - 1800, null, null, null, 100.0 ] ], 'only memory, and no answer');
eq(ch.latency(db, '192.0.2.1', '1w', now + 8 * DAY, []), [], 'older than the range');
db.close();

/* -- traffic -- */
const A = '00:00:5E:00:53:01', B = '00:00:5E:00:53:02';
db = open('traffic');
now = T0 + 5 * HOUR + 100;
eq(ch.keep_traffic(db, [ [ T0, { [A]: [ 100, 10 ] } ], [ T0 + HOUR, {} ], [ T0 + 2 * HOUR, { [A]: [ 5, 6 ], [B]: [ 1, 1 ] } ] ], now), null, 'kept');
eq(ch.keep_traffic(db, [ [ T0 + 2 * HOUR, { [A]: [ 5, 6 ] } ] ], now), null, 'again');
eq(db.total([]), 6, 'nothing twice');
let q = ch.traffic(db, A, '1w', now, [ [ T0 + 4 * HOUR, { [A]: [ 7, 8 ] } ] ]);
eq([ q.step, slice(q.rx, -6), slice(q.tx, -5) ], [ HOUR, [ null, 100, 0, 5, null, 7 ], [ 10, 0, 6, null, 8 ] ], 'by the hour; not counted is not zero');
eq([ q.start + (length(q.rx) - 1) * q.step, q.span ], [ T0 + 4 * HOUR, HOUR ], 'the last slot');
q = ch.traffic(db, A, '1m', now, [ [ T0 + 4 * HOUR, { [A]: [ 7, 8 ] } ] ]);
eq([ q.step, q.rx[-1], q.span, q.start % q.step ], [ 6 * HOUR, 112, 5 * HOUR, 0 ], 'the month: six hours in a slot');
q = ch.traffic(db, B, '1w', now, []);
eq(slice(q.rx, -3), [ 0, 0, 1 ], 'another client');
eq(ch.keep_traffic(db, [ [ T0 + 3 * HOUR, {} ] ], T0), 'clock', 'records from later: not now');
db.close();

/* as long as the longest range, with every target and client */
db = open('latency');
eq(db.clear(), null, 'cleared');
db.close();
db = open('latency');
const hosts = map([ 1, 2, 3, 4, 5, 6 ], (i) => `192.0.2.${i}`);
for (let d = 0; d < 31; d++) {
	const t = {};
	for (let h in hosts) t[h] = day(T0 + d * DAY, T0 + (d + 1) * DAY, 10);
	eq(ch.keep_latency(db, t, T0 + (d + 1) * DAY + 600), null, `day ${d}`);
}
l = ch.latency(db, hosts[5], '1m', T0 + 31 * DAY, []);
eq([ length(l), l[0][0] ], [ 360, T0 + DAY ], 'the whole month is there');
db.close();

printf('charthistory: %d passed, %d failed\n', n - bad, bad);
exit(bad ? 1 : 0);
