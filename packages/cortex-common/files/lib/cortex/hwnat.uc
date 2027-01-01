// Hardware NAT (the packet engine, PPE) and the bytes it reports. What it
// forwards never reaches the processor, so a connection's counters, and all
// that is read from them (nlbwmon, live rates), stand still unless the engine
// counts. The EN7528 counts a limited number of connections at a time, the
// EN7523 none.
'use strict';

import { readfile } from 'fs';

// the Ethernet driver -> its parameter for the engine, and the one with the
// number of flows (directions of a connection) that it can count
const ENGINES = {
	econet_eth: { on: 'en75_ppe', counts: 'en75_ppe_acnt' },
	airoha_eth: { on: 'ppe' }
};

function param(driver, name) {
	return name ? trim(readfile(`/sys/module/${driver}/parameters/${name}`) ?? '') : '';
}

// { on, flows }: whether it runs, and how many flows it counts at a time;
// flows is null for a driver not listed here, which counts all of them
export function hwnat() {
	for (let driver, e in ENGINES) {
		const on = param(driver, e.on);

		if (on != '')
			return { on: on == 'Y' || on == '1', flows: +param(driver, e.counts) || 0 };
	}

	return { on: false, flows: null };
};
