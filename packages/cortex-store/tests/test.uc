// cortex.store against a plain model of it: every answer for random rows and
// random conditions, and what happens to a damaged, full or strange file.
//   test.uc <seed>      CORTEX_STORE_ROOT is a scratch folder
'use strict';

import * as fs from 'fs';
import * as store from 'cortex.store';

const ROOT = getenv('CORTEX_STORE_ROOT'), DRIVE = `${ROOT}/drive`, FILE = `${DRIVE}/.dttos/flows.db`, MB = 1048576;
let n = 0, bad = 0, seed = +(ARGV[0] ?? 1);
const is = (ok, what, got) => { n++; if (!ok) { bad++; printf('FAIL %s%s\n', what, got === null ? '' : `: ${substr(sprintf('%J', got), 0, 600)}`); } };
const same = (a, b) => sprintf('%J', a) == sprintf('%J', b);
const sorted = (o) => { const r = {}; for (let k in sort(keys(o))) r[k] = o[k]; return r; };
const raises = (f) => { try { f(); } catch (e) { return e.message; } return null; };
const rnd = (m) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff, (seed >> 8) % m);
const pick = (l) => l[rnd(length(l))];
const range = (m) => { const l = []; for (let i = 0; i < m; i++) push(l, i); return l; };
const open = (o) => store.open("flows", { mount: DRIVE, limit: 64 * MB, ...(o ?? {}) }) ?? die(`open: ${store.error()}`);

fs.mkdir(ROOT); fs.mkdir(DRIVE);

/* -- the same answers as the model -- */
const TEXTS = [ 'youtube.com', 'YouTube', "a'b", '"', '100%', '_', '%', 'a_b', '\\', ';--', "') OR 1=1 --", '<b>x</b>', '', ' ', 'größe', '192.0.2.1', '2001:db8::1' ];
const COLS = { start: 1, end: 1, sport: 1, dport: 1, src: 0, dst: 0, proto: 0, result: 0, dir: 0, src_mac: 0, dst_mac: 0, host: 0, policy: 0, app: 0, cc: 0,
	in: 0, out: 0, src_cc: 0, dst_cc: 0, src_dev: 0, dst_dev: 0, site: 0, client: 0 };
let rows = [], id = 0, clock = 1767225600;
const row = () => {
	const r = { id: (id += 1 + rnd(3)) };

	for (let c, num in COLS) r[c] = rnd(5) ? (num ? pick([ 53, 80, 443, 4430, 65535 ]) : pick(TEXTS)) : null;
	r.start = (clock += rnd(40)) - rnd(30);
	return r;
};
function holds(r, c) {
	if (c.any) return length(filter(c.any, (x) => holds(r, x))) > 0;
	const v = r[c.col];

	switch (c.op) {
	case 'in': return v != null && v in c.v;
	case 'not_in': return v == null || !(v in c.v);
	case 'has': return v != null && index(lc('' + v), lc(c.v[0])) >= 0;
	case 'has_not': return v == null || index(lc('' + v), lc(c.v[0])) < 0;
	case 'ge': return v != null && v >= c.v[0];
	case 'lt': return v != null && v < c.v[0];
	}
}
let cond;
cond = (deep) => {
	if (deep && !rnd(4)) return { any: map([ 1, 2, 3 ], () => cond(false)) };
	const col = pick(keys(COLS)), num = COLS[col];

	switch (rnd(num ? 5 : 4)) {
	case 0: return { col, op: 'in', v: map([ 1, 2 ], () => num ? pick([ 53, 443, 7 ]) : pick([ ...TEXTS, 'none' ])) };
	case 1: return { col, op: 'not_in', v: [ num ? 80 : pick(TEXTS) ] };
	case 2: return { col, op: 'has', v: [ num ? pick([ '4', '43', '%' ]) : pick([ ...TEXTS, 'TUBE', 'B' ]) ] };
	case 3: return { col, op: 'has_not', v: [ num ? '5' : pick(TEXTS) ] };
	default: return { col, op: pick([ 'ge', 'lt' ]), v: [ pick([ 80, 443 ]) ] };
	}
};
const model = (where) => filter(rows, (r) => length(filter(where, (c) => !holds(r, c))) == 0);
const period = () => {
	const l = [], a = rows[0].start, z = clock - a;

	if (rnd(2)) push(l, { col: 'start', op: 'ge', v: [ rnd(3) ? a + rnd(z) : (a + rnd(z)) / 3600 * 3600 ] });
	if (rnd(2)) push(l, { col: 'start', op: 'lt', v: [ rnd(3) ? a + rnd(z) : (a + rnd(z)) / 3600 * 3600 ] });
	if (rnd(2)) push(l, { col: 'id', op: pick([ 'lt', 'ge' ]), v: [ rnd(id + 5) ] });
	return l;
};
const COUNTED = filter(keys(COLS), (c) => c != 'start');
function compare(db, where, what) {
	const m = model(where);

	is(db.total(where) == length(m), `${what}: as many`, [ where, db.total(where), length(m) ]);
	is(same(map(db.find(where, 20), sorted), map(slice(reverse([ ...m ]), 0, 20), sorted)), `${what}: the same rows`, where);

	const cols = [ 'site', 'app', pick(COUNTED), pick(COUNTED) ], g = db.groups(map(cols, (c, i) => ({ name: `${i}`, col: c, where: i == 3 ? [ ...where, { col: 'dport', op: 'in', v: [ 443 ] } ] : where })), 1000);
	for (let i, c in cols) {
		const want = {};
		for (let r in m) if (r[c] != null && (i != 3 || r.dport == 443)) want[r[c]] = (want[r[c]] ?? 0) + 1;
		is(same(sorted(g[i]), sorted(want)), `${what}: the same counts of ${c}`, [ where, sorted(g[i]), sorted(want) ]);
	}
}

let db = open();
is(same(db.info(), { last_id: null, oldest: null, newest: null, rows: 0, bytes: db.info().bytes, restarted: false }), 'a new one is empty', db.info());
for (let round = 0; round < 6; round++) {
	const add = map(range(300), row);

	db.add(slice(add, 0, 100)); db.add(slice(add, 100));
	push(rows, ...add);
	for (let i = 0; i < 40; i++) {
		const r = pick(rows), v = { end: clock, site: pick([ null, ...TEXTS ]), app: pick(TEXTS), host: 'later' };
		db.set(r.id, v);
		for (let k, x in v) r[k] = x;
	}
	db.set(id + 1000, { end: 1 });
	if (round % 2) { is(db.flush() == null, 'kept'); db.close(); db = open(); }
	for (let i = 0; i < 12; i++) compare(db, i ? [ ...period(), ...(i % 2 ? [ cond(true), cond(true) ] : []) ] : [], `round ${round}`);
}
is(db.flush() == null && db.info().rows == length(rows) && db.info().last_id == id && db.info().oldest == rows[0].start && db.info().newest == rows[-1].start, 'info', db.info());
{
	const g = db.groups([ { name: 'x', col: 'site', where: [] } ], 3).x, all = db.groups([ { name: 'x', col: 'site', where: [] } ], 1000).x;
	let sum = 0;

	for (let k, v in all) sum += v;
	is(length(g) == 4 && g._rest == sum - g[keys(g)[0]] - g[keys(g)[1]] - g[keys(g)[2]], 'the top ones and the sum of the rest', g);
}

/* -- nothing but what the module knows -- */
for (let w in [ 'start > 0', { col: 'start' }, [ 'x' ], [ {} ], [ { col: 'rowid', op: 'ge', v: [ 1 ] } ], [ { col: 'sites', op: 'in', v: [ '' ] } ], [ { col: 'site"', op: 'in', v: [ '' ] } ],
	[ { col: 'site', op: '=', v: [ '' ] } ], [ { col: 'site', op: 'IN', v: [ '' ] } ], [ { col: 'site', op: 'has', v: [] } ], [ { col: 'site', op: 'has', v: [ 1 ] } ], [ { col: 'site', op: 'in', v: 'x' } ],
	[ { col: 'dport', op: 'in', v: [ '443' ] } ], [ { col: 'site', op: 'ge', v: [ 1 ] } ], [ { col: 'site', op: 'in', v: [ 'x' ], sql: 'x' } ], [ { any: 'x' } ], [ { any: [ { any: [] } ] } ],
	[ { any: [], col: 'x' } ], [ { col: 'dport', op: 'in', v: map(range(1000), (x) => x) } ] ])
	is(raises(() => db.total(w)) && raises(() => db.find(w, 1)) && raises(() => db.groups([ { name: 'x', col: 'site', where: w } ], 1)), 'a condition it does not know', w);
is(raises(() => db.find([], 'x')) && raises(() => db.find([], 1000000)) && raises(() => db.groups([ { name: 'x', col: 'nope', where: [] } ], 1)) && raises(() => db.groups('x', 1)), 'limits and lists');
for (let r in [ [ { id: id } ], [ { id: id + 5, start: 1 }, { id: id + 5, start: 1 } ], [ { id: id + 5 } ], [ { id: id + 5, start: '1' } ], [ { id: id + 5, start: 1, site: 1 } ], [ { id: id + 5, start: 1, nope: 1 } ], 'x', [ { id: 'x', start: 1 } ], [ { id: id + 5, start: -1 } ] ])
	is(raises(() => db.add(r)), 'a row that does not fit', r);
is(raises(() => db.set(1, { nope: 1 })) && raises(() => db.set(1, { start: 1 })) && raises(() => db.set(1, { id: 5 })) && raises(() => db.set('1', { end: 1 })), 'set: only what may change');
is(db.total([]) == length(rows), 'none of that changed anything');
for (let a in [ [ 'nope', { mount: DRIVE } ], [ '../flows', { mount: DRIVE } ], [ 'flows' ], [ 'flows', {} ], [ 'speedtest', { mount: DRIVE } ], [ null ] ])
	is(raises(() => store.open(...a)), 'a store that it does not know', a);

/* -- what was not flushed is not there; one writer at a time -- */
db.add([ { id: id + 1, start: clock } ]); db.close();
is(raises(() => db.total([])), 'closed');
db = open();
is(db.info().last_id == id, 'without flush nothing stays');
db.close();

/* -- files that are not ours -- */
const aside = (what, make) => {
	db = open(); db.clear(); db.add([ { id: 1, start: clock, site: 'x' } ]); db.flush(); db.close();
	make();
	db = open();
	is(db.info().restarted && db.info().rows == 0 && !db.add([ { id: 1, start: clock } ]) && db.flush() == null, `${what}: set aside, begun anew`, db.info());
	db.close();
	is(length(fs.lsdir(`${DRIVE}/.dttos`)) <= 3, `${what}: one is kept`, fs.lsdir(`${DRIVE}/.dttos`));
	db = open();
	is(!db.info().restarted && db.info().rows == 1, `${what}: and it is said once`);
	db.close();
};
const poke = (at, s) => { const f = fs.open(FILE, 'r+'); f.seek(at); f.write(s); f.close(); };
/* made by prepare.py: our own file with one thing more, or another program's */
for (let f in fs.glob(`${ROOT}/strange/*.db`))
	aside(fs.basename(f), () => fs.writefile(FILE, fs.readfile(f)));
aside('not a database', () => fs.writefile(FILE, 'hello, this is a text file, and not a short one'));
aside('a file cut in half', () => fs.writefile(FILE, substr(fs.readfile(FILE), 0, 9000)));
aside('a page of zeros', () => poke(4096, substr(sprintf('%04096d', 0), 0)));
aside('the file of WAL', () => poke(18, '\x02\x02'));
aside('a folder', () => { fs.unlink(FILE); fs.mkdir(FILE); });
fs.writefile(`${ROOT}/mine`, 'mine');
aside('a link', () => { fs.unlink(FILE); fs.symlink(`${ROOT}/mine`, FILE); });
aside('a journal that names another file', () => {
	const p = `${ROOT}/mine`;
	let sum = 0;

	for (let i = 0; i < length(p); i++) sum += ord(p, i);
	const be = (x) => chr((x >> 24) & 255, (x >> 16) & 255, (x >> 8) & 255, x & 255);
	fs.writefile(`${FILE}-journal`, '\xd9\xd5\x05\xf9\x20\xa1\x63\xd7' + be(0) + be(1) + be(5) + be(512) + be(4096) + substr(sprintf('%0484d', 0), 0) + be(262145) + p + be(length(p)) + be(sum) + '\xd9\xd5\x05\xf9\x20\xa1\x63\xd7');
});
is(fs.readfile(`${ROOT}/mine`) == 'mine', 'nobody else\'s file was touched');
fs.unlink(`${ROOT}/mine`);

/* damaged in the middle of a big one: said at the first question that meets it, then begun anew */
db = open(); db.clear();
id = 0; rows = [];
for (let i = 0; i < 110; i++) db.add(map(range(1000), () => ({ id: ++id, start: clock + id / 10, src: `h${id % 5000}`, dst: `d${id % 7000}`, site: `s${id % 300}`, host: `n${id}`, dport: 443 })));
is(db.flush() == null && db.info().bytes > 8 * MB, 'a big one', db.info());
db.close();
for (let p = 500; p < 1500; p++) poke(p * 4096, '\xff\xff\xff\xff\xff\xff\xff\xff');
db = store.open('flows', { mount: DRIVE, limit: 64 * MB });
if (db) is(raises(() => db.total([ { col: 'dport', op: 'in', v: [ 443 ] } ])) && db.error() == 'damaged' && raises(() => db.total([])), 'damaged: said', db.error());
db = open();
is(db.info().rows == 0, 'and begun anew', db.info());

/* -- the limit: the oldest go first, and every sum still fits -- */
db.clear(); db.close();
id = 0; rows = []; clock = 1767225600;
for (let i = 0; i < 40; i++) {
	const add = map(range(1000), () => ({ id: ++id, start: (clock += rnd(20)), src: `192.0.2.${rnd(250)}`, host: `name-${id}`, site: `s${rnd(50)}`, app: pick([ 'a', 'b', null ]), result: pick([ 'allowed', 'blocked' ]), dport: rnd(100) }));

	db = open({ limit: 2 * MB });
	db.add(add); push(rows, ...add);
	is(db.flush() == null, 'kept', db.error());
	const i2 = db.info();
	is(i2.bytes <= 2 * MB + 1 * MB && i2.last_id == id && i2.rows >= 1000, 'within its limit', i2);
	rows = slice(rows, -i2.rows);
	is(rows[0].start == i2.oldest, 'the newest stay', [ rows[0].start, i2.oldest ]);
	if (i > 35) for (let j = 0; j < 5; j++) {
		const w = period();
		is(db.total(w) == length(model(w)), 'as many after the oldest went', w);
		const want = {};
		for (let r in model(w)) want[r.site] = (want[r.site] ?? 0) + 1;
		is(same(sorted(db.groups([ { name: 'x', col: 'site', where: w } ], 1000).x), sorted(want)), 'the same counts after the oldest went', w);
		is(same(map(db.find(w, 50), (r) => r.host), map(slice(reverse(model(w)), 0, 50), (r) => r.host)), 'and the same names', w);
	}
	db.close();
}
/* a smaller limit: the file follows */
db = open({ limit: 1 * MB });
for (let i = 0; i < 4; i++) { db.add([ { id: ++id, start: clock } ]); db.flush(); }
is(fs.stat(FILE).size <= 1 * MB + 4096, 'a smaller limit', fs.stat(FILE).size);
is(db.clear() == null && same(fs.lsdir(`${DRIVE}/.dttos`), []), 'clear: no file stays', fs.lsdir(`${DRIVE}/.dttos`));
is(db.info().rows == 0 && !db.add([ { id: 1, start: clock } ]) && db.flush() == null, 'and it can go on');
db.close();

/* -- no drive -- */
is(store.open('flows', { mount: `${ROOT}/none` }) == null && store.error() == 'gone', 'no drive', store.error());

/* -- the store on the router's flash: few rows, and not written all day -- */
db = store.open('speedtest') ?? die(store.error());
for (let i = 1; i <= 96; i++) { db.add([ { id: i, time: clock + i, down: i * 1.5, job: `j${i}`, detail: sprintf('%J', { server: "<i>o'x</i>" }) } ]); db.flush(); }
is(db.info().rows == 96 && db.find([], 1)[0].down == 144.0 && json(db.find([], 1)[0].detail).server == "<i>o'x</i>", 'speed tests', db.find([], 1));
is(raises(() => db.add([ { id: 97, time: clock } ])) && db.error() == 'busy' && db.info().rows == 96, 'so many writes a day, not more', db.error());
is(raises(() => db.groups([ { name: 'x', col: 'down', where: [] } ], 5)) && db.total([ { col: 'down', op: 'ge', v: [ 100 ] } ]) == 30, 'conditions on it');
db.close();

printf('cortex.store: %d passed, %d failed\n', n - bad, bad);
exit(bad ? 1 : 0);
