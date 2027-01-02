// cut.uc write|check: a writer that is killed at any moment (run.sh), and what
// the next one finds: whole batches, and sums that fit the rows.
'use strict';

import { stdout } from 'fs';
import * as store from 'cortex.store';

const db = store.open('flows', { mount: `${getenv('CORTEX_STORE_ROOT')}/drive`, limit: 3 * 1048576 }) ?? die(store.error()), BATCH = 50;
let id = db.info().last_id ?? 0;
const batch = () => {
	const l = [];

	for (let i = 0; i < BATCH; i++) push(l, { id: ++id, start: 1767225600 + id * 7, site: `s${id % 90}`, host: `h${id}`, app: `a${id % 7}`, result: 'allowed' });
	return l;
};

if (ARGV[0] == 'write') {
	for (let first = true; ; first = false) {
		db.add(batch());
		if (db.flush()) die(db.error());
		if (first) { print('rows\n'); stdout.flush(); }
	}
}
const i = db.info(), all = { col: 'dport', op: 'has_not', v: [ '9' ] };	/* holds for every row, and makes it look at them */
const a = db.groups([ { name: 'x', col: 'site', where: [] } ], 1000).x, b = db.groups([ { name: 'x', col: 'site', where: [ all ] } ], 1000).x;
let bad = i.restarted || id % BATCH || i.rows != db.total([ all ]) || length(a) != length(b);

for (let k, v in a) if (v != b[k]) bad = true;
if (bad || !i.rows) { printf('FAIL after a cut: %J %J %J\n', i, a, b); exit(1); }
printf('%d\n', i.rows);
