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

/* -- the interfaces' traffic (collectd) -- */
eq(ch.fetched('        rx    tx\n\n1798848300: 1.0000000000e+03 2.5e+01\n1798848600: -nan -nan\n1798848900: nan 1\n'), [ [ T0 + 300, 1000.0, 25.0 ] ], 'the output of rrdtool');
db = open('ports');
const steps = (from, to, rx, tx) => { const l = []; for (let t = from + 300; t <= to; t += 300) push(l, [ t, rx, tx ]); return l; };
now = T0 + 2 * HOUR + 700;
const wan = { avg: [ ...steps(T0, T0 + HOUR, 100, 10), ...steps(T0 + HOUR, now, 300, 30) ], max: [ [ T0 + 300, 900, 90 ] ] };
eq(ch.keep_ports(db, { wan, lan1: { avg: steps(T0 + HOUR, T0 + 2 * HOUR, 1, 2), max: [] } }, now), null, 'kept');
eq(ch.ports(db, 'wan', '1w', now), [ [ T0, 100, 10, 900, 90 ], [ T0 + HOUR, 300, 30, 300, 30 ] ], 'whole hours: the mean and the peak');
eq(ch.ports(db, 'lan1', '1m', now), [ [ T0 + HOUR, 1, 2, 1, 2 ] ], 'another interface');
eq(ch.keep_ports(db, { wan }, now), null, 'again');
eq(db.total([]), 3, 'nothing twice');
db.close();

/* -- the totals of clients and applications (nlbwmon) -- */
const nl = (rows) => ch.totals(sprintf('%J', { columns: [ 'mac', 'proto', 'port', 'conns', 'rx_bytes', 'rx_pkts', 'tx_bytes', 'tx_pkts' ], data: rows }));
const t1 = nl([ [ lc(A), 'TCP', 443, 3, 1000, 1, 100, 1 ], [ B, 'UDP', 53, 3, 50, 1, 5, 1 ] ]);
eq(t1, { [`${A}|TCP 443`]: [ 1000, 100 ], [`${B}|UDP 53`]: [ 50, 5 ] }, 'what nlbw says');
eq([ ch.totals('no'), ch.totals('{}') ], [ null, null ], 'no answer of it');
const t2 = nl([ [ A, 'TCP', 443, 3, 1500, 1, 100, 1 ], [ B, 'UDP', 53, 3, 50, 1, 5, 1 ], [ B, 'TCP', 22, 1, 7, 1, 7, 1 ] ]);
eq(ch.moved(t2, t1), { [`${A}|TCP 443`]: [ 500, 0 ], [`${B}|TCP 22`]: [ 7, 7 ] }, 'what moved since');
eq(ch.moved(t1, t2)[`${A}|TCP 443`], [ 1000, 100 ], 'less than before: begun anew');
db = open('usage');
now = T0 + 10 * HOUR;
eq(ch.keep_usage(db, ch.moved(t1, {}), now), null, 'kept');
eq(ch.keep_usage(db, ch.moved(t2, t1), now + HOUR), null, 'an hour later');
eq(ch.keep_usage(db, {}, now + HOUR), null, 'nothing moved');
eq(db.total([]), 3, 'one row a day');
eq(ch.keep_usage(db, { [`${A}|TCP 443`]: [ 1, 1 ] }, now + DAY), null, 'the next day');
eq(db.total([]), 4, 'has a row of its own');
let u = ch.usage(db, '1w', now + DAY);
eq(filter(u.data, (r) => r[0] == A), [ [ A, 'TCP', 443, null, 1501, 101 ] ], 'the sums, as nlbw has them');
eq(length(filter(ch.usage(db, '1w', now + 8 * DAY).data, (r) => r[0] == A)), 1, 'eight days later: the second day');
eq(ch.usage(db, '1w', now + 9 * DAY).data, [], 'then none');
const many = {};
for (let i = 1; i <= 300; i++) many[`${A}|TCP ${i}`] = [ 1000 - i, 0 ];
eq(ch.keep_usage(db, many, now + 2 * DAY), null, 'many');
eq(db.total([]), 4 + 201, 'the largest have a row, the others share one');
u = ch.usage(db, '1m', now + 2 * DAY);
let all = 0; for (let r in u.data) all += r[4] + r[5];
let want = 1500 + 100 + 50 + 5 + 7 + 7 + 2; for (let i = 1; i <= 300; i++) want += 1000 - i;
eq(all, want, 'not one byte is missing');
eq(ch.keep_usage(db, {}, now), 'clock', 'rows from later: not now');
db.close();

printf('charthistory: %d passed, %d failed\n', n - bad, bad);
exit(bad ? 1 : 0);
