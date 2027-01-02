// The bench's cortex-flow-history: what the service does, without waiting. A
// drive has records of three more weeks when the page asks first.
'use strict';

import * as fs from 'realfs';
import { JOBS, settings } from 'cortex.flowhistory';

const AT = getenv('BENCH_STATE') + '/at', DB = `${getenv('BENCH_DRIVE')}/.dttos/flows.json`, DAY = 86400;

function saved() { return json(fs.readfile(AT) ?? 'null'); }

function begin(cfg) {
	JOBS.write(cfg);
	const rows = json(fs.readfile(DB)), old = [];

	/* below zero: of one whose start is not known (flowhistory.uc) */
	for (let d = 21; d > 0; d--)
		for (let r in rows) {
			const end = r.end ? r.end < 0 ? -r.end : r.end : r.start + 60;

			push(old, { ...r, id: length(old) + 1, start: r.start - d * DAY, end: (r.end != null && r.end <= 0 ? -1 : 1) * (end - d * DAY) });
		}
	fs.writefile(DB, sprintf('%J', old));
	const w = JOBS.write(cfg);
	fs.writefile(AT, sprintf('%J', w));
	return w;
}

export function call(method, args) {
	const cfg = settings(), trouble = getenv('DRIVE_STATE');

	if (!cfg.drive) return null;
	if (method == 'clear') {
		const r = JOBS.clear(cfg);
		fs.writefile(AT, sprintf('%J', { ...saved(), ...r, error: null }));
		return r;
	}
	const w = cfg.on ? saved() ?? begin(cfg) : {};

	if (method == 'status')
		return { on: cfg.on, state: !cfg.on ? 'off' : trouble || 'ok', oldest: trouble == 'gone' ? null : w.oldest, rows: w.rows, bytes: w.bytes, written: time() };
	return trouble ? { error: trouble } : JOBS.ask({ ...cfg, ...args, at: w.at });
};
