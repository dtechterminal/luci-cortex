// The bench's ubus: cortex-flowd is the real recorder (recorder.c), started
// for each call; everything else answers from router.json.
'use strict';

import * as fs from 'fs';

const answers = json(fs.readfile(getenv('BENCH') + '/router.json'));

// rpcd answers one call at a time: a plugin that asks for what rpcd itself
// serves waits for its own answer. (The page's templates are not rpcd.)
function not_rpcd(obj) {
	if (match(ARGV[0] ?? '', /cortex-flows\.uc$/) && !match(obj, /^(cortex-flowd|cortex-flow-history|network\.|service$|system$)/))
		die(`the plugin calls ${obj}, which rpcd serves\n`);
}

export function call(obj, method, args) {
	not_rpcd(obj);
	if (obj == 'cortex-flow-history')
		return getenv('BENCH_DRIVE') ? loadfile(getenv('BENCH') + '/drive/call.uc')()(method, args) : null;
	if (obj != 'cortex-flowd')
		return answers[`${obj}.${method}`];
	if (getenv('FLOWS_MODE') == 'off' || getenv('FLOWS_DOWN'))
		return null;

	const quote = (s) => `'${replace(s, "'", "'\\''")}'`;
	const p = fs.popen(join(' ', map([ getenv('RECORDER'), getenv('BENCH') + '/connections.tsv', method, sprintf('%J', args ?? {}) ], quote)));
	const r = json(p.read('all'));
	p.close();
	return r;
};

export function connect() {
	return { call, defer: (obj, method, args, done) => {
		const r = call(obj, method, args);
		done(r ? 0 : 4, r);
		return 'deferred';
	}, disconnect: () => true };
};
