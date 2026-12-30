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
eq('a passthrough WAN is no candidate', mw.candidate('pppoept', null), false);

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
	{ name: 'wan', index: 0, mark: 0x10000, from: 0, to: 69 }, { name: 'usb', index: 1, mark: 0x20000, from: 70, to: 99 } ], idle: [] });
eq('balance one unhealthy', mw.decide(cfg, links, { wan: { healthy: false }, usb: { healthy: true } }).shares,
	[ { name: 'usb', index: 1, mark: 0x20000, from: 0, to: 99 } ]);
eq('none healthy -> use up ones', length(mw.decide(cfg, links, { wan: { healthy: false }, usb: { healthy: false } }).shares), 2);
eq('one link up -> no steering', mw.decide(cfg, { wan: links.wan, usb: { up: false } }, allok), { steer: false, active: 'wan', shares: [], idle: [] });
/* a member with Use off that is down changes nothing (lte is one) */
eq('one link up, Use off member down -> no steering', mw.decide(cfg, { wan: links.wan, usb: { up: false }, lte: { up: false } }, allok).steer, false);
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
eq('nft no idle chain without idle WANs', !!match(nft, /chain unused/), false);

/*
 * Issue #70: Failover, WAN (PPPoE) up with Use off at priority 1, WiFi WAN
 * up and in use at priority 2, USB in use but down. netifd gives the PPPoE
 * default route in main no metric, so it beat the WiFi WAN's metric 30 and
 * the LAN went out through the WAN marked "Not used": with one WAN in use
 * up the service did not steer at all.
 */
{
	const c70 = mw.parse_config({
		main: { '.type': 'settings', '.index': 0, mode: 'failover' },
		wan: { '.type': 'wan', '.index': 1, priority: '1', enabled: '0' },
		usb: { '.type': 'wan', '.index': 2, priority: '3' },
		wwan: { '.type': 'wan', '.index': 3, priority: '2' }
	});
	const wwan = { up: true, l3_device: 'phy1-sta0', 'ipv4-address': [ { address: '192.0.2.6', mask: 24 } ],
		route: [ { target: '0.0.0.0', mask: 0, nexthop: '192.0.2.1' } ], 'dns-server': [ '192.0.2.1' ] };
	const l70 = { wan: mw.link_of(pppoe), usb: { up: false }, wwan: mw.link_of(wwan) };
	const ok70 = { wan: { healthy: true }, usb: { healthy: false }, wwan: { healthy: true } };
	const d70 = mw.decide(c70, l70, ok70);
	/* what the daemon passes: members in use that are up, plus the idle ones */
	const m70 = map(filter(c70.wans, (w) => l70[w.name].up && (w.enabled || w.name in d70.idle)), (w) => ({ ...w, link: l70[w.name] }));
	const r70 = mw.routing(d70, m70);
	const n70 = mw.nft_script(d70, m70);

	eq('#70 steers with one WAN in use up and one unused up', d70, { steer: true, active: 'wwan', shares: [
		{ name: 'wwan', index: 2, mark: 0x30000, from: 0, to: 99 } ], idle: [ 'wan' ] });
	eq('#70 only the WAN in use carries', mw.carriers(d70), [ 'wwan' ]);
	/* the main table's defaults (the PPPoE one included) are skipped, the
	 * rest goes to the WiFi WAN's table; the PPPoE keeps its own table and
	 * rules for the router's traffic through it and inbound connections */
	eq('#70 routes', r70.routes, [ [ '201', 'default', 'dev', 'pppoe-wan' ], [ '203', 'default', 'via', '192.0.2.1', 'dev', 'phy1-sta0', 'onlink' ] ]);
	eq('#70 rules', r70.rules, [
		[ 2000, 'lookup', 'main', 'suppress_prefixlength', '0' ],
		[ 2010, 'oif', 'pppoe-wan', 'lookup', '201' ], [ 2020, 'from', '100.64.1.2', 'lookup', '201' ], [ 2030, 'to', '203.0.113.53', 'lookup', '201' ],
		[ 2050, 'fwmark', '0x00010000/0x00ff0000', 'lookup', '201' ],
		[ 2012, 'oif', 'phy1-sta0', 'lookup', '203' ], [ 2022, 'from', '192.0.2.6', 'lookup', '203' ], [ 2032, 'to', '192.0.2.1', 'lookup', '203' ],
		[ 2052, 'fwmark', '0x00030000/0x00ff0000', 'lookup', '203' ],
		[ 2090, 'lookup', '203' ] ]);
	eq('#70 new connections only get the WiFi WAN mark', !!match(n70, /numgen random mod 100 map \{ 0-99 : 0x00030000 \}/), true);
	eq('#70 inbound through the unused WAN keeps its mark', !!match(n70, /iifname "pppoe-wan" ct state new ct mark set 0x00010000/), true);
	eq('#70 new IPv6 from the LAN refused out of the unused WAN', !!match(n70,
		/chain unused \{\n\t\ttype filter hook forward priority filter - 1; policy accept;\n\t\tmeta nfproto ipv6 oifname \{ "pppoe-wan" \} ct state new reject with icmpx type admin-prohibited\n\t\}\n\}\n$/), true);
	eq('#70 the WAN in use is not refused', !!match(n70, /oifname \{[^}]*phy1-sta0/), false);
	/* the same in Load Balance: the one WAN in use gets every share */
	eq('#70 balance', mw.decide({ ...c70, mode: 'balance' }, l70, ok70).shares, [ { name: 'wwan', index: 2, mark: 0x30000, from: 0, to: 99 } ]);
	/* the LAN's connections through the PPPoE from before (main table, or
	 * an earlier steering with it in use) are dropped on the first round
	 * that sees it idle, and only then */
	const a70 = { wan: '100.64.1.2', wwan: '192.0.2.6' };

	eq('#70 flush the unused WAN at the first round', mw.flush_addresses(d70.idle, [], a70), [ '100.64.1.2' ]);
	eq('#70 no flush while it stays unused', mw.flush_addresses(d70.idle, d70.idle, a70), []);

	/* Use back on: both up and in use, the PPPoE (priority 1) carries again
	 * and nothing is refused */
	const on = mw.parse_config({
		main: { '.type': 'settings', '.index': 0, mode: 'failover' },
		wan: { '.type': 'wan', '.index': 1, priority: '1' },
		usb: { '.type': 'wan', '.index': 2, priority: '3' },
		wwan: { '.type': 'wan', '.index': 3, priority: '2' }
	});
	const don = mw.decide(on, l70, ok70);
	const mon = map(filter(on.wans, (w) => l70[w.name].up && (w.enabled || w.name in don.idle)), (w) => ({ ...w, link: l70[w.name] }));

	eq('#70 Use back on', [ don.active, mw.carriers(don), don.idle ], [ 'wan', [ 'wan' ], [] ]);
	eq('#70 Use back on: no refusal', !!match(mw.nft_script(don, mon), /chain unused|reject/), false);
	/* Use back on with only the PPPoE up: no steering, as before */
	eq('#70 Use back on, one WAN up', mw.decide(on, { wan: l70.wan, usb: { up: false }, wwan: { up: false } }, ok70),
		{ steer: false, active: 'wan', shares: [], idle: [] });
	/* mode off: the Use switch does nothing, the router routes alone */
	eq('#70 mode off', mw.decide({ ...c70, mode: 'off' }, l70, ok70), { steer: false, active: 'wwan', shares: [], idle: [] });

	/* no WAN in use up, the unused one up: the LAN gets no way out (not
	 * the unused WAN); the router's own traffic still has the main table */
	const lb = { wan: l70.wan, usb: { up: false }, wwan: { up: false } };
	const db = mw.decide(c70, lb, ok70);
	const mb = map(filter(c70.wans, (w) => lb[w.name].up && (w.enabled || w.name in db.idle)), (w) => ({ ...w, link: lb[w.name] }));
	const nb = mw.nft_script(db, mb);

	eq('#70 nothing in use up', db, { steer: true, active: null, shares: [], idle: [ 'wan' ] });
	eq('#70 nothing in use up: carriers', mw.carriers(db), []);
	eq('#70 nothing in use up: LAN refused', mw.routing(db, mb).rules[-1], [ 2090, 'not', 'iif', 'lo', 'unreachable' ]);
	eq('#70 nothing in use up: no pick', !!match(nb, /numgen/), false);
	eq('#70 nothing in use up: inbound kept', !!match(nb, /iifname "pppoe-wan" ct state new ct mark set 0x00010000/), true);
	eq('#70 nothing in use up: IPv6 refused', !!match(nb, /oifname \{ "pppoe-wan" \} ct state new reject/), true);
}

/* an idle WAN's device that a WAN in use shares is never refused */
eq('idle devices', mw.idle_devices({ idle: [ 'a', 'b', 'c' ] }, [
	{ name: 'a', link: { device: 'pppoe-wan' } }, { name: 'b', link: { device: 'eth1' } }, { name: 'c', link: { device: 'pppoe-wan' } },
	{ name: 'd', link: { device: 'eth1' } } ]), [ 'pppoe-wan' ]);
eq('idle devices none', mw.idle_devices({ steer: false }, []), []);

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
