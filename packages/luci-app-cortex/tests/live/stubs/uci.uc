'use strict';

import { world } from 'world';

export function cursor() {
	// W.uci: 'config type' -> [ section ]
	return { get: () => null, get_all: () => null, load: () => true, foreach: (c, t, cb) => { for (let s in world().uci[`${c} ${t}`] ?? []) cb(s); return true; } };
};
