// the settings of the test: global.UCI
'use strict';
export function cursor() {
	return {
		load: () => true,
		get: (c, s, o) => o ? global.UCI[c]?.[s]?.[o] : global.UCI[c]?.[s]?.['.type'],
		get_all: (c, s) => global.UCI[c]?.[s],
		foreach: (c, t, fn) => { for (let k, s in global.UCI[c]) if (s['.type'] == t) fn(s); }
	};
};
