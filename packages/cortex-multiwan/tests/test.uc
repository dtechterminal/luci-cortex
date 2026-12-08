// Host tests for cortex.multiwan (pure functions).
'use strict';

import * as mw from 'cortex.multiwan';
import * as common from 'cortex.common';

let fails = 0, n = 0;

function eq(name, got, want) {
	n++;
	if (sprintf('%J', got) != sprintf('%J', want)) {
		fails++;
		print(`FAIL ${name}\n  got:  ${sprintf('%J', got)}\n  want: ${sprintf('%J', want)}\n`);
	}
}

const conf = {
	main: { '.type': 'settings', '.index': 0, mode: 'balance', target: [ '1.1.1.1', 'bogus', '9.9.9.9' ], interval: '10' },
	wan: { '.type': 'wan', '.index': 1, priority: '1', weight: '70' },
	usb: { '.type': 'wan', '.index': 2, priority: '2', weight: '30' },
	lte: { '.type': 'wan', '.index': 3, enabled: '0' }
};
const cfg = mw.parse_config(conf);

eq('targets', cfg.targets, [ '1.1.1.1', '9.9.9.9' ]);
eq('order', map(cfg.wans, (w) => [ w.name, w.index, w.priority, w.weight, w.enabled ]),
	[ [ 'wan', 0, 1, 70, true ], [ 'usb', 1, 2, 30, true ], [ 'lte', 2, 3, 50, false ] ]);
/* the defaults: the values the service has always used, now in one place */
eq('defaults', mw.parse_config({ m: { '.type': 'settings' } }), { mode: 'failover', targets: [ '1.1.1.1', '8.8.8.8' ], interval: 10, down: 3, up: 3, wans: [] });
eq('default targets from cortex.common', mw.DEFAULT_TARGETS, common.PROBE_TARGETS);
eq('default targets are public resolvers', filter(mw.DEFAULT_TARGETS, (t) => !(t in common.PUBLIC_RESOLVERS)), []);
eq('default weight', mw.parse_config({ w: { '.type': 'wan' } }).wans[0].weight, 50);
eq('weight out of range -> default', mw.parse_config({ w: { '.type': 'wan', weight: '101' } }).wans[0].weight, mw.WEIGHT_DEFAULT);
eq('weight bounds', [ mw.parse_config({ w: { '.type': 'wan', weight: '0' } }).wans[0].weight, mw.parse_config({ w: { '.type': 'wan', weight: '100' } }).wans[0].weight ], [ 0, 100 ]);
eq('interval bounds', map([ '4', '5', '7', '60', '61' ], (i) => mw.parse_config({ m: { '.type': 'settings', interval: i } }).interval), [ 10, 5, 7, 60, 10 ]);
eq('at most 4 targets', length(mw.parse_config({ m: { '.type': 'settings', target: [ '192.0.2.1', '192.0.2.2', '192.0.2.3', '192.0.2.4', '192.0.2.5' ] } }).targets), 4);
eq('down/up bounds', [ mw.parse_config({ m: { '.type': 'settings', down: '10', up: '11' } }).down, mw.parse_config({ m: { '.type': 'settings', down: '10', up: '11' } }).up ], [ 10, 3 ]);
eq('mark mask', mw.MARK_MASK, 0x00ff0000);
eq('status file', [ mw.RUN_DIR, mw.STATUS_FILE ], [ '/tmp/cortex-multiwan', '/tmp/cortex-multiwan/status.json' ]);
/* what cortex.multiwan status sends the web UI (cortex/multiwan.js) */
eq('limits', mw.limits(), { intervals: [ 5, 10, 20, 30, 60 ], max_targets: 4, default_targets: [ '1.1.1.1', '8.8.8.8' ], weight_default: 50, weight_min: 0, weight_max: 100 });
eq('default interval is offered', mw.DEFAULT_INTERVAL in mw.INTERVALS, true);

/* the main table test and the member candidates (rpcd status) */
eq('main table', map([ null, '', 'main', '254', 254, 'voip', '100', 100 ], mw.main_table), [ true, true, true, true, true, false, false, false ]);
eq('candidate', [ mw.candidate('dhcp', null), mw.candidate('pppoe', 'main'), mw.candidate('static', '254'), mw.candidate('dhcp', 'voip'),
	mw.candidate('dhcpv6', null), mw.candidate('wireguard', null), mw.candidate(null, null) ], [ true, true, true, false, false, false, false ]);

const pppoe = { up: true, l3_device: 'pppoe-wan', 'ipv4-address': [ { address: '100.64.1.2', mask: 32 } ],
	route: [ { target: '0.0.0.0', mask: 0, nexthop: '0.0.0.0', source: '0.0.0.0/0' } ], 'dns-server': [ '203.0.113.53', '2001:db8::53' ] };
const usb = { up: true, l3_device: 'usbwan', 'ipv4-address': [ { address: '192.168.42.20', mask: 24 } ],
	route: [ { target: '0.0.0.0', mask: 0, nexthop: '192.168.42.129' } ], 'dns-server': [ '192.168.42.129' ] };
const links = { wan: mw.link_of(pppoe), usb: mw.link_of(usb), lte: mw.link_of(null) };

eq('link pppoe', links.wan, { up: true, device: 'pppoe-wan', gateway: null, address: '100.64.1.2', dns: [ '203.0.113.53' ] });
eq('link usb gw', links.usb.gateway, '192.168.42.129');
eq('link none', links.lte, { up: false });
eq('link no default route', mw.link_of({ up: true, l3_device: 'x', route: [] }).up, false);

/* health */
let h = null;
h = mw.health_step(cfg, h, true, false); h = mw.health_step(cfg, h, true, false);
eq('2 fails still healthy', h.healthy, true);
h = mw.health_step(cfg, h, true, false);
eq('3 fails unhealthy', h.healthy, false);
h = mw.health_step(cfg, h, true, true); h = mw.health_step(cfg, h, true, true);
eq('2 oks still unhealthy', h.healthy, false);
h = mw.health_step(cfg, h, true, true);
eq('3 oks healthy', h.healthy, true);
eq('link down unhealthy at once', mw.health_step(cfg, { healthy: true, fails: 0, oks: 9 }, false, true).healthy, false);

/* decisions */
const allok = { wan: { healthy: true }, usb: { healthy: true } };
let d = mw.decide(cfg, links, allok);
eq('balance shares', d, { steer: true, active: 'wan', shares: [
	{ name: 'wan', index: 0, mark: 0x10000, from: 0, to: 69 }, { name: 'usb', index: 1, mark: 0x20000, from: 70, to: 99 } ] });
eq('balance one unhealthy', mw.decide(cfg, links, { wan: { healthy: false }, usb: { healthy: true } }).shares,
	[ { name: 'usb', index: 1, mark: 0x20000, from: 0, to: 99 } ]);
eq('none healthy -> use up ones', length(mw.decide(cfg, links, { wan: { healthy: false }, usb: { healthy: false } }).shares), 2);
eq('one link up -> no steering', mw.decide(cfg, { wan: links.wan, usb: { up: false } }, allok), { steer: false, active: 'wan', shares: [] });
const fo = { ...cfg, mode: 'failover' };
eq('failover primary', mw.decide(fo, links, allok).shares, [ { name: 'wan', index: 0, mark: 0x10000, from: 0, to: 99 } ]);
eq('failover to usb', mw.decide(fo, links, { wan: { healthy: false }, usb: { healthy: true } }).active, 'usb');
eq('off', mw.decide({ ...cfg, mode: 'off' }, links, allok).steer, false);
const w3 = mw.parse_config({ a: { '.type': 'wan', '.index': 0, weight: '1' }, b: { '.type': 'wan', '.index': 1, weight: '1' }, c: { '.type': 'wan', '.index': 2, weight: '1' }, s: { '.type': 'settings', '.index': 3, mode: 'balance' } });
const l3 = { a: links.wan, b: links.usb, c: links.usb };
eq('three equal cover 0-99', map(mw.decide(w3, l3, {}).shares, (s) => [ s.from, s.to ]), [ [ 0, 32 ], [ 33, 65 ], [ 66, 99 ] ]);
eq('zero weights -> active only', length(mw.decide({ ...cfg, wans: map(cfg.wans, (w) => ({ ...w, weight: 0 })) }, links, allok).shares), 1);

/* routing + nft */
const members = map(filter(cfg.wans, (w) => links[w.name].up), (w) => ({ ...w, link: links[w.name] }));
const r = mw.routing(d, members);

eq('routes', r.routes, [ [ '201', 'default', 'dev', 'pppoe-wan' ], [ '202', 'default', 'via', '192.168.42.129', 'dev', 'usbwan', 'onlink' ] ]);
eq('rules', r.rules, [
	[ 2000, 'lookup', 'main', 'suppress_prefixlength', '0' ],
	[ 2010, 'oif', 'pppoe-wan', 'lookup', '201' ], [ 2020, 'from', '100.64.1.2', 'lookup', '201' ], [ 2030, 'to', '203.0.113.53', 'lookup', '201' ],
	[ 2050, 'fwmark', '0x00010000/0x00ff0000', 'lookup', '201' ],
	[ 2011, 'oif', 'usbwan', 'lookup', '202' ], [ 2021, 'from', '192.168.42.20', 'lookup', '202' ], [ 2031, 'to', '192.168.42.129', 'lookup', '202' ],
	[ 2051, 'fwmark', '0x00020000/0x00ff0000', 'lookup', '202' ],
	[ 2090, 'lookup', '201' ] ]);
/* every rule of the most members stays inside RULE_PRIO .. + RULE_SPAN - 1 */
{
	const many = [];

	for (let i = 0; i < mw.MAX_WANS; i++)
		push(many, { name: `w${i}`, index: i, link: { up: true, device: `d${i}`, gateway: '192.0.2.1', address: '192.0.2.2', dns: [ '192.0.2.53', '192.0.2.54' ] } });

	const rr = mw.routing({ steer: true, active: 'w0' }, many).rules;

	eq('rule span', filter(rr, (x) => x[0] < mw.RULE_PRIO || x[0] >= mw.RULE_PRIO + mw.RULE_SPAN), []);
	eq('marks fit the mask', filter(many, (w) => (mw.mark_of(w.index) & mw.MARK_MASK) != mw.mark_of(w.index)), []);
}
eq('no routing when not steering', mw.routing({ steer: false }, members), { routes: [], rules: [] });

const nft = mw.nft_script(d, members);
eq('nft map', !!match(nft, /numgen random mod 100 map \{ 0-69 : 0x00010000, 70-99 : 0x00020000 \}/), true);
eq('nft inbound', !!match(nft, /iifname "usbwan" ct state new ct mark set 0x00020000/), true);
eq('nft teardown only', mw.nft_script({ steer: false }, []), 'table inet cortex_mwan\ndelete table inet cortex_mwan\n');

/* ping */
eq('ping busybox', mw.parse_ping('1 packets transmitted, 1 packets received, 0% packet loss\nround-trip min/avg/max = 4.123/4.123/4.123 ms'), { ok: true, rtt: 4.123 });
eq('ping fail', mw.parse_ping('1 packets transmitted, 0 packets received, 100% packet loss'), { ok: false, rtt: null });

/* carriers and the fail-back flush */
eq('carriers steer', mw.carriers({ steer: true, active: 'wan', shares: [ { name: 'wan' }, { name: 'usb' } ] }), [ 'wan', 'usb' ]);
eq('carriers single', mw.carriers({ steer: false, active: 'usb', shares: [] }), [ 'usb' ]);
eq('carriers none', mw.carriers({ steer: false, active: null, shares: [] }), []);
const ad = { wan: '100.64.1.2', usb: '192.168.42.20', bad: '' };
/* outage: wan down, usb alone (not steering) */
eq('flush outage', mw.flush_addresses([ 'wan' ], [ 'usb' ], ad), [ '100.64.1.2' ]);
/* fail-back: the backup stops carrying, its connections move back */
eq('flush failback', mw.flush_addresses([ 'usb' ], [ 'wan' ], ad), [ '192.168.42.20' ]);
eq('flush same', mw.flush_addresses([ 'wan', 'usb' ], [ 'usb', 'wan' ], ad), []);
/* never an empty or invalid address: the kernel would flush everything */
eq('flush no address', mw.flush_addresses([ 'bad', 'lte' ], [], ad), []);
eq('flush null', mw.flush_addresses(null, null, null), []);
/* the whole fail-back through decide(): usb carried during the outage */
{
	const c = mw.parse_config({ m: { '.type': 'settings', mode: 'failover' }, wan: { '.type': 'wan', '.index': 1 }, usb: { '.type': 'wan', '.index': 2 } });
	const during = mw.decide(c, { wan: { up: false }, usb: links.usb }, {});
	const back = mw.decide(c, { wan: links.wan, usb: links.usb }, { wan: { healthy: true }, usb: { healthy: true } });

	eq('failback flow', mw.flush_addresses(mw.carriers(during), mw.carriers(back), ad), [ '192.168.42.20' ]);
}

/* the web UI's fallback (for a cortex-multiwan that does not send its
 * limits yet) must stay multiwan.uc's */
{
	const js = require('fs').readfile(`${sourcepath(0, true)}/../../luci-app-cortex/htdocs/luci-static/resources/cortex/multiwan.js`) ?? '';
	const fb = match(js, /const LIMITS_OLD = \{ intervals: \[([0-9, ]+)\], max_targets: ([0-9]+), weight_default: ([0-9]+), weight_min: ([0-9]+), weight_max: ([0-9]+) \}/);

	eq('multiwan.js LIMITS_OLD is multiwan.uc\'s', fb ? [ map(split(fb[1], ','), (x) => +x), +fb[2], +fb[3], +fb[4], +fb[5] ] : null,
		[ mw.INTERVALS, mw.MAX_TARGETS, mw.WEIGHT_DEFAULT, mw.WEIGHT_MIN, mw.WEIGHT_MAX ]);
}

print(`${n - fails}/${n} passed\n`);
if (fails) exit(1);
