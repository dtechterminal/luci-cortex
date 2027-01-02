// The WiFi of the last 24 hours, in RAM, in slots of 5 minutes (cortex.day):
// for each client its signal, how often the router had to send again, which
// access point it was on and for how long; for each radio its clients, packets
// and the same share of packets sent again.
//
// sample() takes the stations of all access points once a minute. A client or
// radio takes 2.3 KB, all 64 clients about 150 KB. The least recently seen one
// makes way. Nothing is written to flash.
//
//   const a = create({ max_clients: 64 });
//   sample(a, now, [ { mac, ap, signal, packets, received, retries } ], { <radio>: [ access points ] });
//   query(a, mac) -> { step, start, aps: [ name ], signal: [ dBm ], retries: [ 0..1 ],
//                      ap: [ index into aps ], minutes: [ 0..5 ] }, oldest slot first; null
//                      where it was not connected
//   radio(a, ap)  -> { step, start, clients: [ mean ], packets: [ per second, both ways ],
//                      retries: [ 0..1 ] } of the radio with this access point
//   means(a)      -> [ { aps, retries } ], the mean of 24 hours of each radio
'use strict';

import * as day from 'cortex.day';

export const EVERY = 60;	// s between two samples
const PER = day.STEP / EVERY;
const APS = 31;			// names that fit into a slot
const SHARE = 200, UNKNOWN = 255;	// steps of half a percent

const share_of = (n) => n == UNKNOWN ? null : n / (1.0 * SHARE);

function again(c) {
	const sent = c.packets + c.retries;

	return sent > 0 ? int(c.retries * SHARE / sent + 0.5) : UNKNOWN;
}

// 0: nothing. Else minutes (3 bits), access point (5), retries (8), signal (7)
const pack = (c) => !c.n ? 0 : min(c.n, PER) | (c.ap << 3) | (again(c) << 8) | (min(127, max(1, int(c.signal / c.n + 0.5))) << 16);
const fresh = () => ({ n: 0, signal: 0, packets: 0, retries: 0, ap: 0 });

// 1, clients (8 bits), retries (8), packets
const pack_radio = (c) => !c.n ? 0 : 1 | (min(255, int(1.0 * c.clients / c.n + 0.5)) << 1) | (again(c) << 9) | ((c.packets + c.received) << 17);
const fresh_radio = () => ({ n: 0, clients: 0, packets: 0, received: 0, retries: 0 });

export function create(opts) {
	return { max: opts?.max_clients ?? 64, rings: {}, radios: {}, aps: [], last: null };
};

function ap_index(a, name) {
	let i = index(a.aps, name);

	if (i < 0 && length(a.aps) < APS)
		i = push(a.aps, name) && length(a.aps) - 1;
	return i < 0 ? APS : i;
}

function client(a, mac) {
	if (length(a.rings) >= a.max) {
		let old = null;

		for (let m, r in a.rings)
			if (old == null || r.day.slot < a.rings[old].day.slot)
				old = m;
		delete a.rings[old];
	}

	return a.rings[mac] = { day: day.create(fresh, pack), was: null };
}

export function sample(a, now, stations, radios) {
	const of = {};

	// the clock was set back: what is there has no place any more
	if (a.last != null && int(now / day.STEP) < int(a.last / day.STEP))
		a.rings = a.radios = {};
	a.last = now;

	for (let id, aps in radios) {
		const r = a.radios[id] ??= { day: day.create(fresh_radio, pack_radio) };

		r.aps = aps;
		day.at(r.day, now).n++;
		for (let ap in aps)
			of[ap] = r.day.now;
	}
	for (let id in keys(a.radios))
		if (radios && !radios[id] && now - a.radios[id].day.slot * day.STEP > day.STEP * day.SLOTS)
			delete a.radios[id];

	for (let s in stations) {
		// 0 and above: the driver does not know
		if (type(s.mac) != 'string' || !(s.signal < 0))
			continue;

		const r = a.rings[s.mac] ?? client(a, s.mac), i = ap_index(a, s.ap), w = r.was, c = day.at(r.day, now), all = of[s.ap];

		c.n++;
		c.signal -= s.signal;
		c.ap = i;
		if (all) all.clients++;
		// counters begin anew with each connection
		if (w && w.ap == i && s.packets >= w.packets && s.retries >= w.retries && now - w.t < 3 * EVERY)
			for (let x in [ c, all ]) {
				if (!x) continue;
				x.packets += s.packets - w.packets;
				x.retries += s.retries - w.retries;
				if (x.received != null)
					x.received += max(0, (s.received ?? 0) - (w.received ?? 0));
			}
		r.was = s.packets != null && s.retries != null ? { ap: i, packets: s.packets, received: s.received, retries: s.retries, t: now } : null;
	}
};

export function query(a, mac) {
	const r = a.rings[mac], out = { step: day.STEP, start: null, aps: a.aps, signal: [], retries: [], ap: [], minutes: [] };

	if (a.last == null || !r)
		return out;

	out.start = day.start(a.last);
	for (let v in day.values(r.day, a.last)) {
		push(out.signal, v ? -(v >> 16) : null);
		push(out.retries, v ? share_of((v >> 8) & 255) : null);
		push(out.ap, v ? (v >> 3) & APS : null);
		push(out.minutes, v ? v & 7 : null);
	}

	return out;
};

export function radio(a, ap) {
	const out = { step: day.STEP, start: null, clients: [], packets: [], retries: [] };

	for (let id, r in a.radios) {
		if (!(ap in r.aps))
			continue;
		out.start = day.start(a.last);
		for (let v in day.values(r.day, a.last)) {
			push(out.clients, v ? (v >> 1) & 255 : null);
			push(out.retries, v ? share_of((v >> 9) & 255) : null);
			push(out.packets, v ? (v >> 17) / day.STEP : null);
		}
		break;
	}

	return out;
};

export function means(a) {
	const out = [];

	for (let id, r in a.radios) {
		let n = 0, sum = 0.0;

		// a slot counts as much as went over the radio in it
		for (let v in day.values(r.day, a.last)) {
			const s = v ? share_of((v >> 9) & 255) : null;

			if (s == null)
				continue;
			n += v >> 17;
			sum += s * (v >> 17);
		}
		push(out, { aps: r.aps, retries: n ? sum / n : null });
	}

	return out;
};

// bytes, roughly
export function size(a) {
	return (length(a.rings) + length(a.radios)) * (day.SLOTS * 8 + 600);
};
