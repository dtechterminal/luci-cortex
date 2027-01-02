// cortex.speedhistory: the results of the speed tests, in the store "speedtest"
// (cortex.store), the last HISTORY_MAX. What has no column of its own there is
// the text "detail". HISTORY_OLD is where they were before: read into an empty
// store once, removed when a new result is in.
//
// A module of its own, so that who only measures (cortex-chanai) does not load
// the database.
// Licensed under the GNU General Public License v2.0 only.
'use strict';

import * as fs from 'fs';
import * as store from 'cortex.store';
import * as st from 'cortex.speedtest';

const NUMBERS = [ 'down', 'up', 'latency', 'jitter' ];

function to_row(id, r) {
	const row = { id, time: int(+r.time || 0), job: `${r.id ?? ''}`, trigger: `${r.trigger ?? ''}`, error: r.error == null ? null : `${r.error}` };
	const rest = {};

	for (let k in NUMBERS)
		if (type(r[k]) in [ 'int', 'double' ]) row[k] = r[k];
	for (let k, v in r)
		if (!(k in [ 'id', 'time', 'trigger', 'error', ...NUMBERS ])) rest[k] = v;
	row.detail = sprintf('%J', rest);

	return row;
}

function to_result(row) {
	let rest;

	try { rest = json(row.detail); } catch (e) {}

	return { id: row.job, time: row.time, trigger: row.trigger, down: row.down, up: row.up,
		latency: row.latency, jitter: row.jitter, error: row.error, ...(type(rest) == 'object' ? rest : {}) };
}

/* what the file of before has, the oldest first */
function before(old) {
	const rows = [];

	for (let l in split(fs.readfile(old) ?? '', '\n')) {
		let r = null;

		try { r = json(l); } catch (e) {}
		if (type(r) == 'object') push(rows, r);
	}

	return slice(rows, -st.HISTORY_MAX);
}

/* the store, or null; with what the file of before has when it is new. When
 * that cannot be kept (a full flash) the file stays, and read() shows it */
function open(old) {
	const db = store.open('speedtest');

	if (!db || db.info().rows) return db;

	const rows = before(old);

	if (length(rows)) {
		try {
			db.add(map(rows, (r, i) => to_row(i + 1, r)));
			db.flush();
		} catch (e) {}
	}

	return db;
}

/* the newest `limit` results, newest last */
export function read(limit, old) {
	let out = [];

	old ??= st.HISTORY_OLD;
	try {
		const db = open(old);

		out = reverse(map(db?.find([], limit || st.HISTORY_MAX) ?? [], to_result));
		db?.close();
	} catch (e) {}

	return length(out) ? out : slice(map(before(old), (r, i) => to_result(to_row(i + 1, r))), -(limit || st.HISTORY_MAX));
}

/* null, or the word why it was not kept (cortex.store) */
export function append(rec, old) {
	let db = null, why;

	try {
		db = open(old ?? st.HISTORY_OLD);
		if (!db) return store.error();
		db.add([ to_row((db.info().last_id ?? 0) + 1, rec) ]);
		why = db.flush();
	} catch (e) { why = db?.error() ?? 'io'; }

	db?.close();
	if (why == null) fs.unlink(old ?? st.HISTORY_OLD);

	return why;
}
