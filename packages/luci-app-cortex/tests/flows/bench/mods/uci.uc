// The bench's uci: the sections of router.json, and the recording mode.
'use strict';

import * as fs from 'fs';

const conf = json(fs.readfile(getenv('BENCH') + '/router.json'))['uci.get'];
const modefile = getenv('BENCH_STATE') + '/mode';

export function cursor() {
	return {
		load: (c) => true,
		get: (c, s, o) => c == 'cortex' && s == 'flows' ? (o ? trim(fs.readfile(modefile) ?? 'all') : 'flows') : conf[c]?.values?.[s]?.[o],
		set: (c, s, o, v) => { if (o == 'mode') fs.writefile(modefile, v); },
		commit: (c) => true,
		foreach: (c, t, fn) => { for (let k, s in conf[c]?.values ?? {}) if (s['.type'] == t) fn(s); }
	};
};
