'use strict';

import { world, event, timer } from 'world';

const W = world();

export function error() { return null; };

export function connect() {
	return {
		publish: (name, methods, cb) => {
			let o;

			o = W.objs[name] = {
				methods, cb: cb ?? (() => null),
				subscribed: () => W.objs[name] === o && (name == 'cortex.live' ? W.viewers : W.here[name] ?? 0) > 0,
				notify: (type, data) => {
					// uhttpd forwards text: what is told must not change afterwards
					push(W.notes, { at: W.ms, type, to: name, data: json(sprintf('%J', data)) });
					return 0;
				},
				remove: () => {
					if (name == 'cortex.live')
						W.viewers = 0;	/* the streams end */
					delete W.here[name];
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

					if (n == 'cortex-flowd' && !W.recorder)
						return null;

					s.objs[n] = true;
					return true;
				},
				remove: () => { W.subs = filter(W.subs, (x) => x !== s); }
			};
		},
		list: (name) => W.bus && name in W.objs ? [ {} ] : null,
		// answered a moment later, as rpcd does
		defer: (object, method, args, cb) => {
			push(W.asked, [ object, method, args ]);
			// W.answers: 'object method' -> what a service says (null: it is not there)
			const k = `${object} ${method}`;

			if (k in W.answers && W.answers[k] == null)
				return null;
			timer(W.slow_bus ?? 20, () => k in W.answers ? cb(0, json(sprintf('%J', W.answers[k]))) : cb(0, { access: !(args.object in W.denied) }));
			return {};
		},
		call: (obj, method, args) => {
			if (obj == 'cortex-flowd') {
				push(W.watched, args);
				return W.recorder ? { ok: true } : null;
			}
			if (obj == 'network.interface') {
				W.dumps++;
				return { interface: [ { interface: 'lan', up: true, l3_device: 'br-lan', 'ipv4-address': [ { address: '192.0.2.1', mask: 24 } ] },
				                      { interface: 'wan', up: true, l3_device: 'pppoe-wan', route: [ { target: '0.0.0.0', mask: 0 } ] } ] };
			}
			return null;
		}
	};
};
