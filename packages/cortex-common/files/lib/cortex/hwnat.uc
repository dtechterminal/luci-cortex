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

// Whether the counters of a device miss what the engine forwards. The kernel
// adds that to the fibre, VLAN, PPPoE and bridge devices and names in
// "uncounted" those where it can not. An older kernel has no such parameter and
// adds nothing: only the sockets count by themselves then.
export function missed(dev) {
	for (let driver, e in ENGINES) {
		const on = param(driver, e.on);

		if (on != 'Y' && on != '1')
			continue;
		const list = readfile(`/sys/module/${driver}/parameters/uncounted`);

		return list == null ? !match(dev, /^(lan|wan|eth)[0-9]*$/) : dev in split(trim(list), '\n');
	}

	return false;
};
