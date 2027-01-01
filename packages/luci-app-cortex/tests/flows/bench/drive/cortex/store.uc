// Stands in for the shared database module (package cortex-store) on a made-up
// drive: what cortex/flowhistory.uc asks of it, in one JSON file. BENCH_DRIVE
// is the folder of the drive; a file "fails" in it has the error of a write.
'use strict';

import * as fs from 'realfs';

const NUMBERS = { id: 1, start: 1, end: 1, sport: 1, dport: 1 };
let failed = null;

export function error() { return failed; };

function holds(r, c) {
	if (c.any) return length(filter(c.any, (x) => holds(r, x))) > 0;
	const v = r[c.col];

	switch (c.op) {
	case 'in': return v != null && v in c.v;
	case 'not_in': return v == null || !(v in c.v);
	case 'has': return v != null && index(lc('' + v), lc('' + c.v[0])) >= 0;
	case 'has_not': return v == null || index(lc('' + v), lc('' + c.v[0])) < 0;
	case 'ge': return v >= c.v[0];
	case 'lt': return v < c.v[0];
	}
	die(`no such condition: ${c.op}`);
}

export function open(name, o) {
	const dir = getenv('BENCH_DRIVE'), path = `${dir}/.dttos/${name}.json`;
	let rows = [], bad = false, dirty = false;

	failed = null;
	if (!fs.access(dir)) { failed = 'gone'; return null; }
	try { rows = json(fs.readfile(path) ?? '[]'); }
	catch (e) { fs.rename(path, `${path}.bad`); rows = []; bad = true; }

	const all = (where) => filter(rows, (r) => length(filter(where, (c) => !holds(r, c))) == 0);

	return {
		error: () => failed,
		info: () => ({ last_id: rows[-1]?.id, oldest: rows[0]?.start, newest: rows[-1]?.start, rows: length(rows), bytes: length(rows) * 100, restarted: bad }),
		add: (l) => {
			for (let r in l) {
				for (let k, v in r) if (v != null && type(v) != (NUMBERS[k] ? 'int' : 'string')) die(`${k} is ${type(v)}`);
				if (r.id <= rows[-1]?.id) die(`${r.id} comes after ${rows[-1].id}`);
				push(rows, r);
			}
			dirty = true;
		},
		set: (id, v) => { for (let r in rows) if (r.id == id) for (let k, x in v) r[k] = x; dirty = true; },
		flush: () => {
			failed = trim(fs.readfile(`${dir}/fails`) ?? '') || null;
			if (failed || !dirty) return failed;
			fs.mkdir(`${dir}/.dttos`);
			/* the limit: the oldest go first */
			while (length(rows) * 100 > o.limit) splice(rows, 0, max(1, length(rows) / 10));
			fs.writefile(path, sprintf('%J', rows));
			return null;
		},
		find: (where, limit) => slice(reverse(all(where)), 0, limit),
		total: (where) => length(all(where)),
		groups: (list, top) => {
			const out = {};
			for (let g in list) {
				const n = {}, t = out[g.name] = {};
				for (let r in all(g.where)) if (r[g.col] != null) n[r[g.col]] = (n[r[g.col]] ?? 0) + 1;
				for (let i, k in sort(keys(n), (a, b) => n[b] - n[a])) if (i < top) t[k] = n[k]; else t._rest = (t._rest ?? 0) + n[k];
			}
			return out;
		},
		clear: () => { rows = []; fs.unlink(path); fs.unlink(`${path}.bad`); return null; },
		close: () => true
	};
};
