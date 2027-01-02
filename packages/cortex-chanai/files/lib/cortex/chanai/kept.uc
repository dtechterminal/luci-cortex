// cortex.chanai.kept: the history of Channel AI on the flash, in the store
// "chanai" (cortex.store): written once a day, and before a restart or an
// upgrade (/usr/libexec/cortex-keep/chanai). PERSIST is where it was before:
// read as well and left alone, so that an older version finds it, until
// nothing in it counts any more.
//
// Only that program loads this, not the daemon or rpcd: the database is big.
// Licensed under the GNU General Public License v2.0 only.
'use strict';

import * as fs from 'fs';
import * as store from 'cortex.store';
import * as ai from 'cortex.chanai';

/* JSON-lines history file -> array */
function history_read(path) {
	const out = [];

	for (let l in split(fs.readfile(path) ?? '', '\n')) {
		if (l == '') continue;

		let r;

		try { r = json(l); } catch (e) { r = null; }
		if (type(r) == 'object') push(out, r);
	}

	return out;
}

const key = (r) => `${r.time} ${r.radio} ${r.type} ${r.detail}`;

function to_row(e) {
	const rest = { ...e };

	for (let k in [ 't', 'radio', 'type' ]) delete rest[k];
	return { time: int(+e.t || 0), radio: `${e.radio ?? ''}`, type: `${e.type ?? ''}`, detail: sprintf('%J', rest) };
}

function to_event(r) {
	let rest;

	try { rest = json(r.detail); } catch (e) {}
	return { t: r.time, radio: r.radio, type: r.type, ...(type(rest) == 'object' ? rest : {}) };
}

/* the events of the last days, the oldest first */
export function load(now, old) {
	const all = {};

	try {
		const db = store.open('chanai');

		for (let r in db?.find([], ai.HISTORY_CAP) ?? []) all[key(r)] = r;
		db?.close();
	} catch (e) {}
	for (let e in history_read(old ?? ai.PERSIST)) {
		const r = to_row(e);

		all[key(r)] ??= r;
	}

	return slice(map(sort(filter(values(all), (r) => r.time > 0 && r.time >= now - ai.HISTORY_AGE), (a, b) => a.time - b.time), to_event), -ai.HISTORY_CAP);
};

/* what is new of these events; null, or the word why not (cortex.store) */
export function save(events, now, old) {
	let db = null, why = null;

	old ??= ai.PERSIST;
	try {
		db = store.open('chanai');
		if (!db) return store.error();

		const has = {};
		for (let r in db.find([], ai.HISTORY_CAP)) has[key(r)] = true;

		let id = db.info().last_id ?? 0;
		const add = map(filter(map(events, to_row), (r) => r.time > 0 && !has[key(r)]), (r) => ({ id: ++id, ...r }));

		if (length(add)) {
			db.add(add);
			why = db.flush();
		}
	} catch (e) { why = db?.error() ?? 'io'; }
	db?.close();

	if (why == null && fs.stat(old) && !length(filter(history_read(old), (e) => e.t >= now - ai.HISTORY_AGE)))
		fs.unlink(old);

	return why;
};
