'use strict';

import * as fs from 'fs';
import * as store from 'cortex.store';
import * as lu from 'cortex.lineusage';

let bad = 0;
const eq = (a, b, what) => {
	const x = sprintf('%J', a), y = sprintf('%J', b);

	if (x == y) return printf('ok   %s\n', what);
	bad++;
	printf('FAIL %s: %s, not %s\n', what, x, y);
};
const M = 1000000, NOON = timegm({ year: 2027, mon: 1, mday: 30, hour: 12, min: 0, sec: 0 }), DAY = 86400;

/* -- which device -- */
const routers = json(fs.readfile(`${fs.dirname(sourcepath(0))}/routers.json`)), chosen = {};
for (let name, r in routers) {
	const net = {};

	for (let n, s in r.net) net[n] = { '.name': n, '.type': 'interface', ...s };
	chosen[name] = lu.lines(net, r.ifaces, () => r.ports ?? []);
	eq(chosen[name], r.want, `the line of: ${name}`);
}
fs.writefile(OUT, sprintf('%J', chosen));

/* -- readings -- */
const at = (up, t, clock) => ({ up, time: t, clock: clock ?? true });
const c = (rx, tx, more) => ({ dev: 'pon0.3501', index: 7, rx, tx, ...(more ?? {}) });
const sum = (s, line) => { let r = [ 0, 0, 0 ]; for (let d in values(s.days)) { const x = d[line ?? 'wan']; if (x) { r[0] += x.rx; r[1] += x.tx; r[2] += x.gaps; } } return r; };

let s = lu.add(null, at(90000, NOON), { wan: c(5 * M, M) });
eq(sum(s), [ 0, 0, 0 ], 'put on a router that runs for a day: what was before is not known');
s = lu.add(s, at(90060, NOON + 60), { wan: c(7 * M, 2 * M) });
eq(sum(s), [ 2 * M, M, 0 ], 'then every byte');
s = lu.add(s, at(90120, NOON + 120), { wan: c(1000, 100) });
eq(sum(s), [ 2 * M + 1000, M + 100, 0 ], 'a counter that began anew');
s = lu.add(s, at(90180, NOON + 180), { wan: c(9000, 900, { index: 12 }) });
eq(sum(s), [ 2 * M + 10000, M + 1000, 0 ], 'a device that was made again, also when it has more by now');
s = lu.add(s, at(90240, NOON + 240), { wan: { dev: 'pon0.77', index: 20, rx: 8 * M, tx: 8 * M } });
s = lu.add(s, at(90300, NOON + 300), { wan: { dev: 'pon0.77', index: 20, rx: 9 * M, tx: 8 * M } });
eq([ keys(s.days[keys(s.days)[0]]), sum(s)[0] ], [ [ 'wan' ], 3 * M + 10000 ], 'another VLAN: the same line goes on, without what that one had before');
s = lu.add(s, at(90360, NOON + 360), { wan: { dev: 'pon0.77', index: 20, rx: 9 * M, tx: 8 * M, gap: true } });
eq(sum(s)[2], 1, 'a minute that the hardware did not tell');
eq(sum(lu.add(null, at(60, NOON), { wan: c(3 * M, M) })), [ 3 * M, M, 0 ], 'a new router: from its first byte');
eq(sum(lu.add(null, at(4000, NOON), { wan: c(3 * M, M, { known: true }) })), [ 3 * M, M, 0 ], 'after a restart: all that the counter has');
s = lu.add(null, at(60, NOON), { wan: c(0, 0), wanb: { dev: 'lan3', index: 3, rx: 0, tx: 0 } });
s = lu.add(s, at(120, NOON + 60), { wan: c(M, 0), wanb: { dev: 'lan3', index: 3, rx: 5, tx: 6 } });
eq([ sum(s), sum(s, 'wanb') ], [ [ M, 0, 0 ], [ 5, 6, 0 ] ], 'two lines at once');

/* -- the clock: the router starts on 1 February, 00:20, and believes it is still 30 January -- */
const FEB = timegm({ year: 2027, mon: 2, mday: 1, hour: 0, min: 20, sec: 0 }), feb1 = `${FEB - 1200}`, jan31 = `${FEB - 1200 - DAY}`;
s = lu.add(null, at(60, NOON, false), { wan: c(M, 10, { known: true }) });
s = lu.add(s, at(1000, NOON + 940, false), { wan: c(3 * M, 30) });
eq(s.days, {}, 'nothing is booked before the clock is set');
s = lu.add(s, at(2400, FEB, true), { wan: c(7 * M, 70) });
eq([ sort(keys(s.days)), s.days[jan31].wan.rx, s.days[feb1].wan.rx, length(s.wait) ], [ [ jan31, feb1 ], M * 3, M * 4, 0 ], 'then each part goes to its own day and month');

/* -- the flash -- */
const open = () => store.open('lines');
const days = (r) => map(r.wan.days, (d) => [ d[1], d[2], d[3] ]);
let db = open();
s = lu.add(null, at(100, NOON), { wan: c(0, 0) });
let writes = 0, mem = s, up = 100, rx = 0;
for (let i = 1; i <= 2880; i++) {	/* two days, minute by minute */
	up += 60; rx += M;
	mem = lu.add(mem, at(up, NOON + i * 60), { wan: c(rx, 0) });
	if (lu.due(mem, up)) { eq(lu.save(db, mem, at(up, NOON + i * 60)), null, `write ${++writes} after ${(up - 100) / 3600} h`); }
}
eq(writes, 8, 'eight writes in two days');
const end = NOON + 2880 * 60;
eq(days(lu.answer(lu.kept(db, end), mem, end)), [ [ 719 * M, 0, 0 ], [ 1440 * M, 0, 0 ], [ 721 * M, 0, 0 ] ], 'flash and memory together are right');
const lost = lu.answer(lu.kept(db, end), null, end);
let n = 0; for (let d in lost.wan.days) n += d[1];
eq(n >= (2880 - 360) * M && n < 2880 * M, true, 'a power cut costs less than six hours');
const a = lu.answer(lu.kept(db, end), mem, end).wan;
let h24 = 0; for (let h in a.hours) h24 += h[1];
eq([ length(a.hours), h24 ], [ 25, 1441 * M ], 'the hours of the last day, for a usage over 24 hours');
eq(length(filter(db.find([], 100), (r) => r.hours)), 2, 'older days have no hours on the flash');
eq(lu.save(db, mem, at(up, end)), null, 'a planned restart');
db.close(); db = open();
eq(days(lu.answer(lu.kept(db, end), null, end)), [ [ 719 * M, 0, 0 ], [ 1440 * M, 0, 0 ], [ 721 * M, 0, 0 ] ], 'loses nothing');
/* 13 months of 8 lines fit */
let id = db.info().last_id;
const many = [];
for (let i = 1; i <= 395 * 8; i++) push(many, { id: id + i, time: end + int(i / 8) * DAY, line: `wan${i % 8}`, rx: 1, tx: 1, gaps: 0 });
db.add(many); eq(db.flush(), null, '13 months of 8 lines');
eq(db.info().rows >= 395 * 8, true, 'are all there');
db.clear(); db.close();

/* -- the whole way, with files -- */
const net = { wan: { '.name': 'wan', '.type': 'interface', proto: 'dhcp', device: 'pon0.3501' } };
const uci = { load: () => true, get: () => null, foreach: (f, t, fn) => { for (let k, v in net) fn(v); } };
const dump = routers['fibre, a VLAN with DHCP'].ifaces, D = `${T}/net/pon0.3501`;
const put = (rx, tx) => { fs.writefile(`${D}/statistics/rx_bytes`, `${rx}\n`); fs.writefile(`${D}/statistics/tx_bytes`, `${tx}\n`); };
for (let d in [ `${T}/net`, D, `${D}/statistics`, `${T}/module`, `${T}/module/econet_eth`, `${T}/module/econet_eth/parameters` ]) fs.mkdir(d);
fs.writefile(`${D}/ifindex`, '9\n');
fs.writefile(`${T}/module/econet_eth/parameters/en75_ppe`, 'Y\n');
put(1000, 100);
lu.round(uci, dump);
eq(lu.usage().lines.wan?.days, null, 'without NTP: nothing yet');
fs.writefile(lu.CLOCK, '');
put(5000, 200);
lu.round(uci, dump);
eq(lu.usage().lines.wan.counted, false, 'hardware NAT of a kernel that does not add to the devices: the page is told');
fs.writefile(`${T}/module/econet_eth/parameters/uncounted`, '');
eq(lu.usage().lines.wan.counted, true, 'one that does');
fs.writefile(`${T}/module/econet_eth/parameters/uncounted`, 'pon0.9\npon0.3501\n');
eq(lu.usage().lines.wan.counted, false, 'and names this one as not complete');
db = open();
put(6000, 300);
eq(lu.keep(db, uci, dump), null, 'the keeper');
db.close();
fs.unlink(lu.STATE);	/* a restart */
const u = lu.usage().lines.wan.days, tot = (i) => { let n = 0; for (let d in u) n += d[i]; return n; };
eq(tot(1) >= 4000 && tot(1) <= 6000 && tot(2) >= 100, true, 'the sum is there after it');
exit(bad ? 1 : 0);
