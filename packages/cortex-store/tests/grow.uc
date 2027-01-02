// grow.uc old|new ROWS: a firmware whose tables have one column more, and the
// one before it, take turns on the same files (run.sh). Nothing may be lost,
// and every sum must fit its rows, also those of the column that only one of
// them knows.
'use strict';

import * as store from 'cortex.store';
import * as fs from 'fs';

const NEW = ARGV[0] == 'new', ROWS = +ARGV[1], ROOT = getenv('CORTEX_STORE_ROOT'), DRIVE = `${ROOT}/drive`, LIMIT = 1048576;
const LOG = `${ROOT}/log.json`, was = json(fs.readfile(LOG) ?? '{ "flows": 0, "first": 1, "health": [] }');
const range = (n) => { const l = []; for (let i = 0; i < n; i++) push(l, i); return l; };
let fails = 0;
const is = (ok, what, got) => { if (!ok) { fails++; printf('FAIL %s (%s): %J\n', what, ARGV[0], got); } };
const same = (a, b) => length(a) == length(b) && !length(filter(keys(a), (k) => a[k] != b[k]));

let db = store.open('flows', { mount: DRIVE, limit: LIMIT }) ?? die(store.error());
const before = db.info();
is(!before.restarted && (before.last_id ?? 0) == was.flows && before.rows == (was.rows ?? 0), 'every flow is still there', [ before, was ]);

const fits = (when) => {
	const all = { col: 'dport', op: 'has_not', v: [ '9' ] };	/* holds for every row, and makes it look at them */

	for (let col in [ 'site', 'app', ...(NEW ? [ 'added' ] : []) ]) {
		const a = db.groups([ { name: 'x', col: col, where: [] } ], 1000).x, b = db.groups([ { name: 'x', col: col, where: [ all ] } ], 1000).x;
		is(same(a, b), `${when}: the sums of ${col}`, [ a, b ]);
	}
};
fits('before');
if (NEW) {
	/* what this firmware wrote the last time, as far as it is still there */
	for (let r in db.find([ { col: 'added', op: 'has', v: [ 'n' ] } ], 50))
		is(r.added == `n${r.id % 5}`, 'the value of its own column', r);
}
let id = was.flows;
for (let i = 0; i < ROWS / 500; i++) {
	db.add(map(range(500), () => ({ id: ++id, start: 1767225600 + id * 3, site: `s${id % 40}`, host: `host-${id}`, app: `a${id % 7}`, ...(NEW ? { added: `n${id % 5}` } : {}) })));
	is(db.flush() == null, 'kept', db.error());
}
fits('after');
was.flows = id;
was.rows = db.info().rows;
db.close();
is(fs.access(`${DRIVE}/.dttos/flows.db.bad`) != true, 'no file was set aside');

db = store.open('health') ?? die(store.error());
const have = reverse(db.find([], 1000));
is(length(have) == length(was.health) && !length(filter(have, (r, i) => r.ms != was.health[i].ms || (NEW && r.added != was.health[i].added))), 'the same outages', [ have, was.health ]);
const row = { id: length(have) + 1, time: 1767225600 + length(have), wan: 'wan', ms: length(have) + 0.5, ...(NEW ? { added: 7 } : {}) };
db.add([ row ]);
is(db.flush() == null, 'kept', db.error());
push(was.health, { ms: row.ms, added: row.added });
db.close();
fs.writefile(LOG, sprintf('%J', was));
if (!fails) printf('ok   %s firmware: %d flows, %d outages, nothing lost\n', ARGV[0], was.rows, length(was.health));
exit(fails ? 1 : 0);
