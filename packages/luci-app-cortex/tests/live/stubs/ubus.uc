'use strict';

import { world, event } from 'world';

const W = world();

export function error() { return null; };

export function connect() {
	return {
		publish: (name, methods, cb) => {
			let o;

			o = W.objs[name] = {
				methods, cb: cb ?? (() => null),
				subscribed: () => W.objs[name] === o && W.viewers > 0,
				notify: (type, data) => {
					// uhttpd forwards text: what is told must not change afterwards
					push(W.notes, { at: W.ms, type, data: json(sprintf('%J', data)) });
					return 0;
				},
				remove: () => {
					W.viewers = 0;	/* the streams end */
					delete W.objs[name];
				}
			};

			return o;
		},
		event: (name, data) => event(name, data),
		listener: (name, cb) => { push(W.lists, { name, cb }); return {}; },
		subscriber: (cb, gone, names) => {
			const s = { cb, gone, objs: {} };

			for (let n in names ?? [])
				s.objs[n] = true;

			push(W.subs, s);

			return {
				subscribe: (n) => {
					if (!W.rpcd)
						return null;

					s.objs[n] = true;
					return true;
				}
			};
		},
		list: (name) => W.bus && name in W.objs ? [ {} ] : null,
		call: () => null
	};
};
