// cortex.healthstore: the hours of the Internet health check on the flash, in
// the store "health" (cortex.store). Written once a day, and before a restart
// or an upgrade; a power cut costs the hours since.
//
// ms is 0 for a line that is passed on to another router: it was connected, and
// nobody measured how fast (health.uc passed()). Leave those out of an average.
//
// A module of its own, so that rpcd, which only reads LOG, does not load the
// database.
'use strict';

import { readfile, unlink } from 'fs';
import * as store from 'cortex.store';
import { LOG_OLD, KEEP, parse } from 'cortex.health';

const DAY = 86400;
const key = (f) => sprintf('%d %s', f[0], f[1]);

/* [ hour, iface, ms | null ] of the old file's lines */
const before = (old) => filter(map(split(trim(readfile(old) ?? ''), '\n'), parse), (f) => f);

/* what the store has, the oldest first; the last one of an hour counts */
function rows(db) {
	return map(reverse(db.find([], 10000)), (r) => [ r.time, r.wan, r.ms ]);
}

/* the hours since KEEP, sorted, and the newest one on the flash:
   { lines: [ [ hour, iface, ms | null ] ], saved } */
export function load(now, old) {
	const all = {};
	let saved = 0;

	for (let f in before(old ?? LOG_OLD))
		all[key(f)] = f;
	try {
		const db = store.open('health');

		for (let f in (db ? rows(db) : [])) {
			all[key(f)] = f;
			saved = max(saved, f[0]);
		}
		db?.close();
	} catch (e) {}

	return { saved, lines: sort(filter(values(all), (f) => f[0] > now - KEEP), (a, b) => a[0] - b[0] || (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0)) };
};

/* is it time to write again? */
export function due(saved, hour) { return hour - saved >= DAY || saved > hour; };

/* null, or the word why they were not kept (cortex.store) */
export function save(lines, now, old) {
	let db = null, why = null;

	old ??= LOG_OLD;
	try {
		db = store.open('health');
		if (!db) return store.error();

		const has = {};
		for (let f in rows(db)) has[key(f)] = f[2] ?? 'down';

		let id = db.info().last_id ?? 0;
		const add = map(filter(lines, (f) => { const h = has[key(f)]; return h == null || h != (f[2] ?? 'down'); }),
			(f) => ({ id: ++id, time: f[0], wan: f[1], ms: f[2] }));

		if (length(add)) {
			db.add(add);
			why = db.flush();
		}
	} catch (e) { why = db?.error() ?? 'io'; }
	db?.close();

	/* nothing in it that is still shown */
	const o = before(old);
	if (why == null && length(o) && !length(filter(o, (f) => f[0] > now - KEEP)))
		unlink(old);

	return why;
};
