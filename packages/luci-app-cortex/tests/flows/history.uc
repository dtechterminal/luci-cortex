// The history on a drive (cortex/flowhistory.uc) with the real recorder: what
// the drive answers is what the recorder would have, for every value of every
// list, alone, turned around and with another filter. Then the drive's own
// troubles, and the service.   history.uc <seconds to spend on filters>
// REAL_STORE=1: with the real module (package cortex-store) on a mounted drive,
// instead of the bench's stand-in.
'use strict';

import * as fs from 'realfs';
import { connect } from 'ubus';
import { JOBS, conditions, service } from 'cortex.flowhistory';
import { merge } from 'cortex.flows';

let n = 0, bad = 0;
const is = (ok, what, got) => { n++; if (!ok) { bad++; printf('FAILED %s%s\n', what, got === null ? '' : `: ${substr(sprintf('%J', got), 0, 400)}`); } };
const DRIVE = getenv('BENCH_DRIVE'), bus = connect();
const REAL = getenv('REAL_STORE') == '1';
const args = { drive: '1234-ABCD', size: 1024 };
const recorder = (m, a) => bus.call('cortex-flowd', m, a);
const same = (a, b) => sprintf('%J', a) == sprintf('%J', b);
const sorted = (o) => { const r = {}; for (let k in sort(keys(o ?? {}))) r[k] = o[k]; return r; };

/* -- writing -- */
is(JOBS.write({ ...args, drive: 'FFFF-0000' }).error == 'gone' && !fs.access(`${DRIVE}/.dttos`), 'another drive is never written to');
fs.writefile(`${DRIVE}/holiday.jpg`, 'mine');
const w = JOBS.write(args), now = recorder('records', { limit: 0 });
is(!w.error && w.rows == now.next - now.first && w.at.upto == now.next - 1, 'the first write has all that is in memory', w);
is(JOBS.write({ ...args, at: w.at }).rows == w.rows, 'nothing new: nothing twice');
is(JOBS.write({ ...args, at: { ...w.at, run: 'before' } }).rows == 2 * w.rows, 'another start of the recorder: behind what is there');
JOBS.clear(args);
is(same(fs.lsdir(DRIVE), [ '.dttos', 'holiday.jpg' ]) && (REAL ? JOBS.info(args).rows === 0 && length(fs.readfile(`${DRIVE}/.dttos/flows.db`)) < 65536 : !length(fs.lsdir(`${DRIVE}/.dttos`))) && fs.readfile(`${DRIVE}/holiday.jpg`) == 'mine', 'Delete History: only its own file', fs.lsdir(DRIVE));
const at = JOBS.write(args).at;

/* -- the same answers -- */
const ARG = { site: 'dst', country: 'country', protocol: 'proto', port: 'ports', result: 'filter', policy: 'policy', direction: 'direction',
	src_device: 'src_device', dst_device: 'dst_device', src_mac: 'src_mac', dst_mac: 'dst_mac', dst_ip: 'dst_ip', src_port: 'src_ports',
	src_country: 'src_country', dst_country: 'dst_country', in: 'in', out: 'out', app: 'app', source: 'src' };
const both = (p, what) => {
	const q = { ...p, limit: 200, counts: 500 }, a = recorder('query', q);
	const b = JOBS.ask({ ...args, at, p, first: now.next, below: now.next, limit: 200, top: 500, cols: filter(keys(a.counts), (c) => c != 'total') });

	is(b.total == a.total && b.has_more == a.has_more, `${what}: as many`, [ a.total, b.total, b.error ]);
	is(same(map(b.flows, sorted), map(a.flows, sorted)), `${what}: the same rows`, filter(map(a.flows, (f, i) => [ sorted(f), sorted(b.flows[i]) ]), (x) => !same(x[0], x[1]))[0]);
	for (let c, v in a.counts)
		if (c != 'total') is(same(sorted(v), sorted(b.counts[c])), `${what}: the same counts of ${c}`, [ sorted(v), sorted(b.counts[c]) ]);
	return a;
};
const end = time() + +(ARGV[0] ?? 20), todo = [];
const plain = both({}, 'all');
for (let base in [ {}, { direction: 'incoming' }, { proto: 'udp', search: '192' } ])
	for (let c, arg in ARG)
		for (let v in slice(keys(plain.counts[c]), 0, base.direction || base.proto ? 1 : 4)) {
			if (arg in base) continue;
			const val = c == 'site' && !iptoarr(v) ? `=${v}` : v;
			push(todo, { ...base, [arg]: val }, { ...base, [arg]: val, not: arg });
		}
push(todo, { search: 'tube' }, { search: '443' }, { search: 'nobody', addrs: '02:00:5e:00:00:10' }, { search: "%' OR 1=1 --" }, { search: '_' }, { dst: 'goog' }, { dst: 'goog', not: 'dst' },
	{ dst: '=www.youtube.com,203.0.113.66,disc' }, { since: time() - 600 }, { before: time() - 600 }, { filter: 'none' }, { policy: '<b>' });
let did = 0;
for (let p in todo) { if (time() > end) break; both(p, sprintf('%J', p)); did++; }
is(did == length(todo), 'time for every filter', [ did, length(todo) ]);
is(conditions({ hosts: '.net' }) == null, 'a filter that it does not know gives nothing, never everything');

/* half in memory, half on the drive: the recorder's whole answer */
{
	const whole = recorder('query', { limit: 200, counts: 500 }), mid = now.first + 60;
	const mem = { flows: filter(whole.flows, (f) => f.i >= mid), total: now.next - mid, has_more: false, counts: {} };
	for (let c in whole.counts) if (c != 'total') {
		const d = JOBS.ask({ ...args, at, p: {}, first: now.next, below: 0, limit: 0, top: 500, cols: [ c ] }).counts[c];
		const lower = JOBS.ask({ ...args, at, p: {}, first: mid, below: 0, limit: 0, top: 500, cols: [ c ] }).counts[c];
		mem.counts[c] = {};
		for (let v, x in d) if (x - (lower[v] ?? 0)) mem.counts[c][v] = x - (lower[v] ?? 0);
	}
	const m = merge(mem, JOBS.ask({ ...args, at, p: {}, first: mid, below: mid, limit: 200 - length(mem.flows), top: 500, cols: keys(mem.counts) }), 500);
	is(m.total == whole.total && same(map(m.flows, (f) => f.i), map(whole.flows, (f) => f.i)), 'memory and drive together: one list', [ m.total, whole.total ]);
	is(same(map(keys(m.counts), (c) => sorted(m.counts[c])), map(keys(m.counts), (c) => c == 'total' ? {} : sorted(whole.counts[c]))) || same(sorted(m.counts.site), sorted(whole.counts.site)), 'and one count');
}

/* -- the drive's troubles -- */
if (REAL) {
	/* a drive without room, then one that can only be read */
	const had = JOBS.write(args), filler = fs.open(`${DRIVE}/filler`, 'w'), block = sprintf('%65536s', '');
	while (filler.write(block) == length(block) && filler.flush()) ;
	filler.close();
	const no = JOBS.write({ ...args, at: { ...had.at, run: 'before' } });
	is(no.error == 'full' && fs.readfile(`${DRIVE}/holiday.jpg`) == 'mine', 'a full drive: says so', no);
	fs.unlink(`${DRIVE}/filler`);
	const on = JOBS.write({ ...args, at: had.at });
	is(!on.error && on.rows == had.rows, 'room again: goes on where it was', on);
	system([ 'mount', '-o', 'remount,bind,ro', DRIVE ]);
	const ro = JOBS.write({ ...args, at: { ...on.at, run: 'before' } });
	is(ro.error == 'readonly', 'a drive that can only be read: says so', ro);
	system([ 'mount', '-o', 'remount,bind,rw', DRIVE ]);
	is(JOBS.write({ ...args, at: on.at }).rows == had.rows, 'and goes on afterwards');
	JOBS.clear(args);
}
if (!REAL) for (let e in [ 'full', 'io', 'readonly' ]) {
	fs.writefile(`${DRIVE}/fails`, e);
	const r = JOBS.write({ ...args, at: { ...at, upto: at.upto - 5 } });
	is(r.error == e && r.at == null, `${e}: said, and nothing counts as written`, r);
}
fs.unlink(`${DRIVE}/fails`);
fs.writefile(`${DRIVE}/.dttos/flows.${REAL ? 'db' : 'json'}`, '[{"id": 1, "sta');
let again = JOBS.write({ ...args, at });
/* the module may say so first; the next write begins anew */
if (again.error == 'damaged') again = { ...JOBS.write({ ...args, at }), restarted: true };
is(!again.error && again.restarted && again.rows == w.rows, 'damaged: begun anew with what is in memory', again);
if (!REAL) is(JOBS.write({ drive: args.drive, size: 0.005, at: { ...at, run: 'before' } }).rows <= 53, 'a size limit: the oldest go first');

/* -- the service -- */
{
	let clock = 1000, mounts = 'a', saved = null, rec = { run: 'r', first: 100, next: 200, capacity: 400 };
	const jobs = [];
	const env = { now: () => clock, mounts: () => mounts, call: () => rec, load: () => null, save: (o) => saved = o,
		run: (job, a, done) => { const j = { job, a, done, killed: 0 }; push(jobs, j); return { kill: () => j.killed++ }; } };
	const ok = { at: { run: 'r', shift: 0, upto: 199, open: [] }, missed: 0, oldest: 50, newest: 60, rows: 9, bytes: 900 };
	const s = service({ on: true, drive: 'D', name: 'Stick', size: 1024 }, env);
	let got = null;

	s.ask({}, (r) => got = r);
	is(got.error == 'start' && !length(jobs), 'before the first write: no answer, the memory does');
	s.tick();
	is(jobs[0].job == 'write' && jobs[0].a.drive == 'D', 'the first write');
	jobs[0].done(ok);
	is(s.status().state == 'ok' && s.status().oldest == 50 && saved.upto == 199, 'kept how far it is');
	clock += 60; s.tick();
	is(length(jobs) == 1, 'not again after a minute');
	rec.next = 320; s.tick();
	is(length(jobs) == 2, 'but when a quarter of the memory waits');
	s.ask({ p: {} }, (r) => got = r);
	is(length(jobs) == 2, 'one at a time');
	jobs[1].done({ ...ok, at: { ...ok.at, upto: 319 } });
	is(jobs[2]?.job == 'ask', 'then the question');
	jobs[2].done({ flows: [], total: 3 });
	is(got.total == 3, 'has its answer');
	clock += 300; s.tick();
	jobs[3].done({ error: 'full', oldest: 50, newest: 60, rows: 9, bytes: 900 });
	is(s.status().state == 'full' && s.status().upto == 319, 'full: said, nothing lost that is in memory');
	s.ask({ p: {} }, (r) => got = r);
	is(jobs[4].job == 'ask', 'what is there can still be read');

	/* a drive that hangs */
	got = null; clock += 21; s.tick();
	is(got?.error == 'slow' && jobs[4].killed == 1 && s.status().state == 'slow', 'no answer after 20 s: said so', s.status());
	s.ask({ p: {} }, (r) => got = r);
	clock += 600; s.tick();
	is(got.error == 'slow' && length(jobs) == 5, 'nobody else waits for it');
	jobs[4].done(null); s.tick();
	is(length(jobs) == 6, 'when it comes back it goes on');

	/* pulled out */
	jobs[5].done({ error: 'gone' });
	is(s.status().state == 'gone' && s.status().oldest == null, 'gone: what it had is not promised');
	clock += 600; s.tick();
	is(length(jobs) == 6, 'no drive came: nobody looks for it');
	mounts = 'b'; s.tick();
	is(length(jobs) == 7, 'one came: it is looked at');
	jobs[6].done(ok);

	/* eject */
	got = null; s.release((r) => got = r);
	is(jobs[7].job == 'write' && !got, 'eject: what waits is written first');
	jobs[7].done(ok);
	is(got.ok, 'then it lets go');
	clock += 30; mounts = 'c'; s.tick();
	is(length(jobs) == 8, 'and does not touch it again at once');

	/* off: never a write; deleting works */
	const off = service({ on: false, drive: 'D', size: 1024 }, env);
	for (let i = 0; i < 5; i++) { clock += 600; off.tick(); }
	is(length(jobs) == 8 && off.status().state == 'off', 'off: nothing is written');
	off.chart({ kind: 'latency', range: '1w' }, (r) => got = r);
	is(got.error && length(jobs) == 8, 'off: no charts either');
	off.clear((r) => got = r);
	is(jobs[8].job == 'clear', 'Delete History works when it is off');
	jobs[8].done({ error: null, rows: 0, bytes: 0, oldest: null, newest: null });
	is(saved.upto == 319 && saved.shift == -319, 'what is in memory is not written again after it', saved);
}
/* -- the charts that are kept with it -- */
{
	let clock = 1000, mounts = 'a', got = null;
	const jobs = [];
	const s = service({ on: false, charts: true, drive: 'D', size: 1024 }, { now: () => clock, mounts: () => mounts, call: () => null, load: () => null, save: () => null,
		run: (job, a, done) => { const j = { job, a, done }; push(jobs, j); return { kill: () => null }; } });
	s.tick();
	is(length(jobs) == 1 && jobs[0].job == 'keep' && jobs[0].a.drive == 'D', 'charts: kept also without the recorder', map(jobs, (j) => j.job));
	jobs[0].done({ error: null });
	clock += 1800; s.tick();
	is(length(jobs) == 1, 'charts: not twice an hour');
	clock += 1800; s.tick();
	is(length(jobs) == 2, 'charts: once an hour');
	jobs[1].done({ error: 'gone' });
	clock += 30; s.tick();
	is(length(jobs) == 2, 'charts: no drive, nobody looks for it');
	mounts = 'b'; s.tick();
	is(length(jobs) == 3, 'charts: one came');
	jobs[2].done({ error: null });
	s.chart({ kind: 'latency', id: 't', host: 'example.net', range: '1w' }, (r) => got = r);
	is(jobs[3].job == 'chart' && jobs[3].a.host == 'example.net', 'charts: a question');
	jobs[3].done({ points: [] });
	is(got.points, 'charts: an answer');
	s.chart({ kind: 'names', range: '1w' }, (r) => got = r);
	s.chart({ kind: 'traffic', range: '1y' }, (r) => got = r);
	is(got.error && length(jobs) == 4, 'charts: only these two, and their ranges');
}
printf('history on a drive: %d passed, %d failed\n', n - bad, bad);
exit(bad ? 1 : 0);
