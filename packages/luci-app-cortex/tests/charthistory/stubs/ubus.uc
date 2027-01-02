// the bus of the test: global.BUS(object, method, arguments)
'use strict';
export function connect() {
	return {
		call: (o, m, a) => global.BUS(o, m, a),
		defer: (o, m, a, done) => { const r = global.BUS(o, m, a); done(r ? 0 : 4, r); return 'deferred'; },
		disconnect: () => null, error: () => null
	};
};
