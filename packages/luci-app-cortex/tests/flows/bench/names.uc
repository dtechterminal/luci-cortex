// What cortex-live does with the recorder's news: the names of devices and
// networks are added. One message a line, until the input ends.
'use strict';

import { stdin, stdout } from 'realfs';
import { connect } from 'ubus';
import { surroundings } from 'cortex.flows';

const around = surroundings(connect());

for (let line = stdin.read('line'); length(line); line = stdin.read('line')) {
	const d = json(line);

	around.enrich(d.flows);
	d.devices = {};
	for (let col in [ 'source', 'site' ])
		for (let addr in d.counts?.[col]) {
			const is = around.device(addr);
			if (is) d.devices[addr] = is;
		}
	stdout.write(sprintf('%J\n', d));
	stdout.flush();
}
