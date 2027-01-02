// How well each WiFi client was connected in the last 24 hours, in RAM: its
// signal, how often the router had to send again, which access point it was on
// and for how long, in slots of 5 minutes.
//
// sample() takes the stations of all access points once a minute. A slot is one
// number (see pack()), so a client takes 2.3 KB, and all 64 about 150 KB. The
// least recently seen one makes way. Nothing is written to flash.
//
//   const a = create({ max_clients: 64 });
//   sample(a, now, [ { mac, ap, signal, packets, retries } ]);
//   query(a, mac) -> { step, start, aps: [ name ], signal: [ dBm ], retries: [ 0..1 ],
//                      ap: [ index into aps ], minutes: [ 0..5 ] }, oldest slot first; null
//                      where it was not connected
'use strict';

export const EVERY = 60;	// s between two samples
export const STEP = 300, SLOTS = 288;
const PER = STEP / EVERY;
const APS = 31;			// names that fit into a slot
const SHARE = 200, UNKNOWN = 255;	// steps of half a percent

const EMPTY = [];

for (let i = 0; i < SLOTS; i++)
	push(EMPTY, 0);

// 0: nothing. Else minutes (3 bits), access point (5), retries (8), signal (7)
function pack(c) {
	const sent = c.packets + c.retries;

	return !c.n ? 0 : min(c.n, PER) | (c.ap << 3) | ((sent > 0 ? int(c.retries * SHARE / sent + 0.5) : UNKNOWN) << 8) |
		(min(127, max(1, int(c.signal / c.n + 0.5))) << 16);
}

function fresh(slot) {
	return { slot, n: 0, signal: 0, packets: 0, retries: 0, ap: 0 };
}

export function create(opts) {
	return { max: opts?.max_clients ?? 64, rings: {}, aps: [], last: null };
};

function ap_index(a, name) {
	let i = index(a.aps, name);

	if (i < 0 && length(a.aps) < APS)
		i = push(a.aps, name) && length(a.aps) - 1;
	return i < 0 ? APS : i;
}

function ring(a, mac, slot) {
	if (length(a.rings) >= a.max) {
		let old = null;

		for (let m, r in a.rings)
			if (old == null || r.now.slot < a.rings[old].now.slot)
				old = m;
		delete a.rings[old];
	}

	return a.rings[mac] = { v: slice(EMPTY), now: fresh(slot), was: null };
}

// the slot that is over goes into the ring, those without the client are empty
function turn(r, slot) {
	const from = r.now.slot;

	for (let s = max(from + 1, slot - SLOTS + 1); s < slot; s++)
		r.v[s % SLOTS] = 0;
	r.v[from % SLOTS] = slot - from < SLOTS ? pack(r.now) : 0;
	r.now = fresh(slot);
}

export function sample(a, now, stations) {
	const slot = int(now / STEP);

	// the clock was set back: what is there has no place any more
	if (a.last != null && slot < int(a.last / STEP))
		a.rings = {};
	a.last = now;

	for (let s in stations) {
		// 0 and above: the driver does not know
		if (type(s.mac) != 'string' || !(s.signal < 0))
			continue;

		const r = a.rings[s.mac] ?? ring(a, s.mac, slot), i = ap_index(a, s.ap), w = r.was;

		if (r.now.slot != slot)
			turn(r, slot);
		r.now.n++;
		r.now.signal -= s.signal;
		r.now.ap = i;
		// counters begin anew with each connection
		if (w && w.ap == i && s.packets >= w.packets && s.retries >= w.retries && now - w.t < 3 * EVERY) {
			r.now.packets += s.packets - w.packets;
			r.now.retries += s.retries - w.retries;
		}
		r.was = s.packets != null && s.retries != null ? { ap: i, packets: s.packets, retries: s.retries, t: now } : null;
	}
};

export function query(a, mac) {
	const r = a.rings[mac], out = { step: STEP, start: null, aps: a.aps, signal: [], retries: [], ap: [], minutes: [] };

	if (a.last == null || !r)
		return out;

	const end = int(a.last / STEP), first = end - SLOTS + 1;

	out.start = first * STEP;
	for (let s = first; s <= end; s++) {
		const v = s == r.now.slot ? pack(r.now) : s < r.now.slot ? r.v[s % SLOTS] : 0, share = (v >> 8) & 255;

		push(out.signal, v ? -(v >> 16) : null);
		push(out.retries, v && share != UNKNOWN ? share / (1.0 * SHARE) : null);
		push(out.ap, v ? (v >> 3) & APS : null);
		push(out.minutes, v ? v & 7 : null);
	}

	return out;
};

// bytes, roughly
export function size(a) {
	return length(a.rings) * (SLOTS * 8 + 600);
};
