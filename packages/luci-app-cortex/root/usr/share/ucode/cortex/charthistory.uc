// A week and a month of two charts on the USB drive that the person chose for
// Flows: the latency targets (five-minute points) and the traffic of each
// client (by the hour). In memory they reach back one day; what is kept here
// is copied from there once an hour, by cortex-flow-history.
//
// The functions get an open database (cortex.store) and what the services have
// in memory. A time is the start of its slot, in seconds.
//
// Licensed to the public under the Apache License 2.0.

'use strict';

export const EVERY = 3600;	/* s between two copies; the services have 24 hours in memory */
export const LIMIT = 64 * 1048576;	/* bytes of each of the two files */
export const POINT = 300, HOUR = 3600;
/* range of a chart -> how far back, and the seconds of its slots */
export const RANGES = {
	'1w': { back: 7 * 86400, latency: 1800, traffic: 3600 },
	'1m': { back: 30 * 86400, latency: 7200, traffic: 21600 }
};
/* the row that says "this hour was counted", also when no client had traffic */
const COUNTED = '-';
const ROWS = 10000;	/* of one question to the store */

const num = (v) => v == null || v == '-' ? null : +v;
/* lines of cortex.latency points_text(): t avg min max loss */
export function points(text) {
	return filter(map(split(text ?? '', '\n'), (l) => map(split(trim(l), ' '), num)), (p) => length(p) == 5 && p[0] > 0);
};

/* -> null, or the word why nothing was kept */
function put(db, rows) {
	let id = db.info().last_id ?? 0;

	if (!length(rows)) return null;
	db.add(map(rows, (r) => ({ id: ++id, ...r })));
	return db.flush();
}

const ahead = (db, now) => (db.info().newest ?? 0) > now + HOUR;

/* targets: { host: points }. Only whole slots; each once */
export function keep_latency(db, targets, now) {
	const last = db.info().newest ?? 0, slots = {}, rows = [];

	if (ahead(db, now)) return 'clock';
	for (let host, list in targets)
		for (let p in list) {
			const t = p[0] - p[0] % POINT;

			if (t > last && t + 2 * POINT <= now) {
				slots[t] ??= {};
				slots[t][host] = p;
			}
		}
	for (let t in sort(map(keys(slots), (t) => +t), (a, b) => a - b))
		for (let host, p in slots[t])
			push(rows, { time: t, host, avg: p[1], min: p[2], max: p[3], loss: p[4] });
	return put(db, rows);
};

/* hours: [ [ hour, { MAC: [ rx, tx ] } ] ] of cortex.clientid.history hours() */
export function keep_traffic(db, hours, now) {
	const last = db.info().newest ?? 0, rows = [];

	if (ahead(db, now)) return 'clock';
	for (let h in hours) {
		if (h[0] <= last) continue;
		push(rows, { time: h[0], mac: COUNTED, rx: 0, tx: 0 });
		for (let mac, v in h[1])
			push(rows, { time: h[0], mac, rx: v[0], tx: v[1] });
	}
	return put(db, rows);
};

const since = (R, step, now) => { const t = now - R.back; return t - t % step; };
const find = (db, col, v, from) => db?.find([ { col, op: 'in', v }, { col: 'time', op: 'ge', v: [ from ] } ], ROWS) ?? [];

/* a target's points, oldest first: [ [ t, avg, min, max, loss ] ]. now_points: what is in memory */
export function latency(db, host, range, now, now_points) {
	const R = RANGES[range], step = R.latency, from = since(R, step, now), slots = {};
	const all = {};

	for (let r in find(db, 'host', [ host ], from))
		all[r.time] = [ r.avg, r.min, r.max, r.loss ];
	for (let p in now_points)
		if (p[0] >= from)
			all[p[0] - p[0] % POINT] ??= slice(p, 1);

	for (let t, p in all) {
		const k = +t - +t % step, s = slots[k] ??= { n: 0, sum: 0, min: null, max: null, loss: 0, all: 0 };

		s.all++;
		s.loss += p[3] ?? 0;
		if (p[0] == null) continue;
		s.n++;
		s.sum += p[0];
		s.min = s.min == null ? p[1] : min(s.min, p[1] ?? p[0]);
		s.max = s.max == null ? p[2] : max(s.max, p[2] ?? p[0]);
	}
	const r1 = (v) => v == null ? null : int(v * 10 + 0.5) / 10.0;

	return map(sort(map(keys(slots), (t) => +t), (a, b) => a - b), (t) => {
		const s = slots[t];

		return [ t, s.n ? r1(s.sum / s.n) : null, r1(s.min), r1(s.max), r1(s.loss / s.all) ];
	});
};

/* as cortex.clientid.history query(): { step, start, rx, tx, span }; null where nothing was counted */
export function traffic(db, mac, range, now, hours) {
	const R = RANGES[range], step = R.traffic, from = since(R, step, now), n = int((now - from) / step) + 1;
	const all = {}, out = { step, start: from, rx: [], tx: [], span: 0 };
	let end = from;

	for (let r in find(db, 'mac', [ COUNTED, mac ], from)) {
		all[r.time] ??= [ 0, 0 ];
		if (r.mac == mac) all[r.time] = [ r.rx, r.tx ];
	}
	for (let h in hours)
		if (h[0] >= from) all[h[0]] ??= h[1][mac] ?? [ 0, 0 ];

	for (let i = 0; i < n; i++) { push(out.rx, null); push(out.tx, null); }
	for (let t, v in all) {
		const i = int((+t - from) / step);

		if (i >= n) continue;
		out.rx[i] = (out.rx[i] ?? 0) + v[0];
		out.tx[i] = (out.tx[i] ?? 0) + v[1];
		end = max(end, +t + HOUR);
	}
	/* the last slots: only whole hours are counted */
	while (length(out.rx) > 1 && out.rx[-1] == null) { pop(out.rx); pop(out.tx); }
	out.span = end - (from + (length(out.rx) - 1) * step);
	return out;
};
