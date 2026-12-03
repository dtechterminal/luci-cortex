// Shared state of the host-test stubs for nl80211, ubus, uci and uloop:
// global.STUB when the test sets it, else the JSON file in $CHANAI_STUB.
// Every call is logged in STUB.log, so tests can check exactly what the
// code under test would have sent to the router.
'use strict';

import * as fs from 'fs';

export function data() {
	if (global.STUB == null) {
		const p = getenv('CHANAI_STUB');

		global.STUB = p ? json(fs.readfile(p)) : {};
	}

	global.STUB.log ??= [];

	return global.STUB;
}

export function log(kind, what) {
	push(data().log, { kind: kind, ...what });
}

/* the log as JSON lines, for tests that run the code in another process */
export function flush() {
	const p = getenv('CHANAI_STUB_LOG');

	if (p)
		fs.writefile(p, join('\n', map(data().log, (e) => sprintf('%J', e))) + '\n');
}
