// cortex.day: the last 24 hours of something that is measured again and again,
// in slots of 5 minutes, in RAM. A slot that is over is one number, so a day
// takes 2.3 KB.
//
//   const r = create(fresh, pack)   fresh() -> an empty slot, pack(slot) -> its
//                                   number, 0 when nothing was measured
//   at(r, now)                      the running slot, to add to
//   values(r, now)                  SLOTS numbers, the oldest first; the first
//                                   one is of start(now)
//   load(r, list, then)             values(r, then) of before a restart
// A clock that was set back: the caller begins anew.
'use strict';

export const STEP = 300, SLOTS = 288;

const EMPTY = [];

for (let i = 0; i < SLOTS; i++)
	push(EMPTY, 0);

const slot_of = (t) => int(t / STEP);

export function start(t) {
	return (slot_of(t) - SLOTS + 1) * STEP;
};

export function create(fresh, pack) {
	return { fresh, pack, v: slice(EMPTY), slot: null, now: null };
};

export function at(r, t) {
	const slot = slot_of(t), from = r.slot;

	if (from == slot)
		return r.now;
	if (from != null) {
		for (let s = max(from + 1, slot - SLOTS + 1); s < slot; s++)
			r.v[s % SLOTS] = 0;
		r.v[from % SLOTS] = slot - from < SLOTS ? r.pack(r.now) : 0;
	}
	r.slot = slot;

	return r.now = r.fresh();
};

export function values(r, t) {
	const out = [], end = slot_of(t);

	for (let s = end - SLOTS + 1; s <= end; s++)
		push(out, r.slot == null || s > r.slot || s <= r.slot - SLOTS ? 0 : s == r.slot ? r.pack(r.now) : r.v[s % SLOTS]);

	return out;
};

export function load(r, list, then) {
	const end = slot_of(then);

	if (type(list) != 'array' || length(list) != SLOTS)
		return;
	at(r, then);
	for (let i = 0; i < SLOTS - 1; i++)
		r.v[(end - SLOTS + 1 + i) % SLOTS] = type(list[i]) == 'int' ? list[i] : 0;
};
