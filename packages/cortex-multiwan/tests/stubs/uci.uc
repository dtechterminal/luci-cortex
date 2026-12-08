// Test stub of the uci module: a cursor over the object in global.UCI
// ({ config: { section: { '.type', options... } } }); writes are recorded
// in global.UCI_SET.
'use strict';

export function cursor() {
	const db = global.UCI ?? {};

	return {
		load: () => true,
		get_all: (c, s) => s ? db[c]?.[s] : db[c],
		get: (c, s, o) => o ? db[c]?.[s]?.[o] : db[c]?.[s]?.['.type'],
		foreach: (c, t, fn) => { for (let n in keys(db[c] ?? {})) if (db[c][n]['.type'] == t) fn({ ...db[c][n], '.name': n }); },
		add: (c, t) => { db[c] ??= {}; db[c].cfg01 = { '.type': t }; return 'cfg01'; },
		set: (c, s, o, v) => { push(global.UCI_SET, [ c, s, o, v ]); return true; },
		delete: (c, s) => { push(global.UCI_SET, [ c, s, null, null ]); return true; },
		save: () => true,
		commit: () => true
	};
}
