// cortex.wifipower: High, Medium and Low follow what the radio may use, a typed
// number stays, and a radio without calibration is told from a careful country.
'use strict';

global.SET = [];

import * as w from 'cortex.wifipower';
const SYS = getenv('T') + '/phys';
let fail = 0, pass = 0;
const eq = (a, b, what) => { if (sprintf('%J', a) == sprintf('%J', b)) pass++; else { fail++; warn(`FAIL ${what}: got ${a}, want ${b}\n`); } };

/* phy1: 36-48, 52 and 149, with these limits in dBm */
function world(a, b, c, now, mhz) {
	const f = (mhz, dbm) => ({ freq: mhz, max_tx_power: dbm * 100 });

	global.NL = {
		wiphy: [
			{ wiphy: 0, wiphy_name: 'phy0', wiphy_bands: [ { freqs: [ f(2412, 20), f(2437, 20), { freq: 2484, disabled: true, max_tx_power: 3000 } ] } ] },
			{ wiphy: 1, wiphy_name: 'phy1', wiphy_bands: [ null, { freqs: [ f(5180, a), { ...f(5260, b), radar: true } ] } ] },
			{ wiphy: 1, wiphy_bands: [ null, { freqs: [ f(5745, c) ] } ] }	/* a split dump */
		],
		interface: now == null ? [] : [ { dev: 'phy1-ap0', wiphy: 1, wiphy_freq: mhz ?? 5180, wiphy_tx_power_level: now * 100 } ]
	};
	global.SET = [];
}
const radio = (o) => { global.DEV = [ { '.name': 'radio1', band: '5g', phy: 'phy1', channel: '36', country: 'IN', ...o } ]; };
const one = () => w.status(SYS).radios.radio1;

/* who needs the service */
eq(map([ {}, { txpower_choice: 'high' }, { txpower_choice: 'medium' }, { txpower_choice: 'low', disabled: '1' }, { txpower_choice: 'low', txpower: '20' }, { txpower_choice: 'constructor' } ], w.kept),
	[ false, false, true, false, false, false ], 'kept');
eq([ w.level(27, 'high'), w.level(27, 'medium'), w.level(27, 'low'), w.level(3, 'low'), w.level(null, 'low') ], [ 27, 21, 15, 1, null ], 'level');

/* what the pages get */
world(27, 24, 27, 20); radio({ txpower: '20' });
eq(one(), { band: '5g', country: 'IN', up: true, channel: 36, max: 27, top: 27, now: 20.0, choice: null, levels: { high: 27, medium: 21, low: 15 }, saved: 20, uncalibrated: false }, 'status: a typed number');
world(27, 24, 27); radio({ channel: '52', txpower_choice: 'low' });
eq([ one().up, one().channel, one().max, one().top, one().choice ], [ false, 52, 24, 27, 'low' ], 'status: a radio that is off');
radio({ channel: 'auto' });
eq([ one().channel, one().max ], [ null, 27 ], 'status: off and on Auto');
world(3, 3, 3, 3); radio({});
eq(one().uncalibrated, true, 'no calibration: 3 dBm everywhere');
world(23, 23, 14, 14, 5745); radio({ country: 'DE' });
eq([ one().max, one().uncalibrated ], [ 14, false ], 'a careful country is not that');
world(14, 30, 20); radio({ country: 'DE' });
eq([ one().max, one().top ], [ 14, 20 ], 'the best channel is one without radar detection');
world(27, 24, 27); radio({ phy: 'phy7' });
eq([ one().max, one().uncalibrated ], [ null, false ], 'a radio that is not there');
radio({ phy: 'phy0', band: '2g', channel: '6' });
eq([ one().channel, one().max, one().top ], [ 6, 20, 20 ], '2.4 GHz: a forbidden channel does not count');

/* the service */
const fixed = (dbm) => [ { wiphy: 1, wiphy_tx_power_setting: 2, wiphy_tx_power_level: dbm * 100 } ];
const look = (done) => { global.SET = []; w.keep(done, SYS); return global.SET; };
let done = {};

radio({ txpower_choice: 'medium' });
world(27, 24, 27, 27); eq(look(done), fixed(21), 'keep: Medium at the start');
world(27, 24, 27, 21); eq(look(done), [], 'keep: nothing to do');
world(27, 24, 27, 27); eq(look(done), fixed(21), 'keep: WiFi started again at the full level');
world(27, 24, 27, 21, 5260); eq(look(done), fixed(18), 'keep: another channel');
world(23, 23, 14, 14, 5745); eq(look(done), fixed(8), 'keep: another country');
world(27, 24, 27, 8); eq(look(done), fixed(21), 'keep: and back: it goes up again');
world(27, 24, 27, 27); global.NL.error = 'no'; done = {}; look(done); eq(done, {}, 'keep: a refusal is tried again');
world(27, 24, 27, 27); radio({ txpower: '20', txpower_choice: 'low' }); eq(look({}), [], 'keep: a typed number is left alone');
radio({ txpower_choice: 'high' }); eq(look({}), [], 'keep: High is the driver\'s own');
world(27, 24, 27); radio({ txpower_choice: 'low' }); eq(look({}), [], 'keep: a radio that is off');

/* its end */
const end = (d) => { global.SET = []; radio(d); w.release({ radio1: 21 }, SYS); return global.SET; };
eq(end({}), [ { wiphy: 1, wiphy_tx_power_setting: 0 } ], 'release: Auto again');
eq(end({ txpower: '20' }), [], 'release: a typed number has netifd\'s level');
eq(end({ txpower_choice: 'low' }), [], 'release: only a restart');

print(`${pass} passed, ${fail} failed\n`);
exit(fail ? 1 : 0);
