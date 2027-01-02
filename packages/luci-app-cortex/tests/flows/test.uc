// Host test of the cortex.flows rpcd plugin: verifies the rpcd ucode
// proxy correctly forwards requests to the daemon's ubus object and
// shapes responses for the web UI.
'use strict';

import * as fs from 'realfs';
import * as uci_stub from 'uci';

let plugin = ARGV[0];
let root = getenv('FLOWS_TEST_ROOT');
let passed = 0, failed = 0;

if (length(root ?? '') < 8 || substr(root, 0, 1) != '/')
	die('FLOWS_TEST_ROOT: a fresh directory, please\n');

function eq(a, b, what) {
	if (sprintf('%J', a) == sprintf('%J', b)) passed++;
	else { failed++; warn(`FAIL: ${what}: got ${sprintf('%J', a)}, want ${sprintf('%J', b)}\n`); }
}

global.SYSTEM_CALLS = [];
let real_system = system;

system = function(cmd) {
	if (index(cmd, 'cortex-flowd') >= 0 || index(cmd, 'firewall') >= 0 || index(cmd, 'flow-log') >= 0) {
		push(global.SYSTEM_CALLS, cmd);
		return 0;
	}
	return real_system(cmd);
};

function clean() {
	real_system(`rm -rf '${root}'`);
	fs.mkdir(root);
	global.FLOWS_MOCK_RESPONSES = null;
	global.FLOWS_CALLS = [];
	global.SYSTEM_CALLS = [];
	global.FLOWS_IFACES = null;
	uci_stub.reset();
}

/* what g2425g-passthrough leaves in /var/run (passthrough.uc checks the form) */
const PT = '/var/run/g2425g-passthrough';
function passthrough(state, lease) {
	for (let d in [ '/var', '/var/run', PT ]) fs.mkdir(root + d);
	fs.writefile(`${root}${PT}/state.json`, type(state) == 'string' ? state : sprintf('%J', state));
	if (lease) fs.writefile(`${root}${PT}/leases.${state.x}`, lease);
}
const X = '198.51.100.77', STATE = { up: true, x: X, prefix: '2001:db8:7b:1e::/64', ppp: 'pppoept-wan', downstream: 'lan1.4051' };
const LEASE = `40000 02:00:5e:00:4e:12 ${X} gateway *\n`;

function call(m, args) {
	let methods = loadfile(plugin, { raw_mode: true })()['cortex.flows'];
	return methods[m].call({ args: args || {} });
}

/* ---- query: daemon returns flows, plugin forwards them ---- */
clean();
global.FLOWS_MOCK_RESPONSES = {
	query: {
		flows: [
			{ src: '192.0.2.10', dst: '198.51.100.1', sport: 45123, dport: 443,
			  proto: 'tcp', result: 'allowed', start: 1735689600, end: 1735689660,
			  dur: 60,
			  offload: false, family: 'ipv4' },
			{ src: '2001:db8::1', dst: '2001:db8::2', sport: 80, dport: 12345,
			  proto: 'tcp', result: 'allowed', start: 1735689700,
			  offload: false, family: 'ipv6' }
		],
		total: 2,
		has_more: false
	}
};

let r = call('query', {});
eq(length(r.flows), 2, 'query returns two flows');
eq(r.flows[0].src, '192.0.2.10', 'first flow src');
eq(r.flows[0].dst, '198.51.100.1', 'first flow dst');
eq(r.flows[0].sport, 45123, 'first flow sport');
eq(r.flows[0].dport, 443, 'first flow dport');
eq(r.flows[0].proto, 'tcp', 'first flow proto is string');
eq(r.flows[0].result, 'allowed', 'first flow result');
eq(r.flows[0].dur, 60, 'first flow duration');
eq(r.flows[0].family, 'ipv4', 'first flow ipv4');
eq(r.flows[1].family, 'ipv6', 'second flow ipv6');
eq(r.flows[1].src, '2001:db8::1', 'ipv6 src');
eq(r.total, 2, 'total count');

/* ---- query with blocked filter ---- */
clean();
global.FLOWS_MOCK_RESPONSES = {
	query: {
		flows: [
			{ src: '198.51.100.99', dst: '192.0.2.1', sport: 54321, dport: 23,
			  proto: 'tcp', result: 'blocked', start: 1735689800,
			  offload: false, family: 'ipv4' }
		],
		total: 1,
		has_more: false
	}
};

r = call('query', { filter: 'blocked' });
eq(length(r.flows), 1, 'blocked filter returns one flow');
eq(r.flows[0].result, 'blocked', 'blocked result');
eq(r.flows[0].src, '198.51.100.99', 'blocked src');

let lastCall = global.FLOWS_CALLS[length(global.FLOWS_CALLS) - 1];
eq(lastCall.args.filter, 'blocked', 'filter param forwarded to daemon');

/* ---- query with search ---- */
clean();
global.FLOWS_MOCK_RESPONSES = {
	query: { flows: [], total: 0, has_more: false }
};

r = call('query', { search: '192.0.2' });
lastCall = global.FLOWS_CALLS[length(global.FLOWS_CALLS) - 1];
eq(lastCall.args.search, '192.0.2', 'search param forwarded');

/* ---- query with pagination ---- */
clean();
global.FLOWS_MOCK_RESPONSES = {
	query: { flows: [], total: 1000, has_more: true }
};

r = call('query', { offset: 100, limit: 50 });
lastCall = global.FLOWS_CALLS[length(global.FLOWS_CALLS) - 1];
eq(lastCall.args.offset, 100, 'offset forwarded');
eq(lastCall.args.limit, 50, 'limit forwarded');
eq(r.has_more, true, 'has_more flag');

/* ---- query when daemon is down (null response) ---- */
clean();
global.FLOWS_MOCK_RESPONSES = {};
r = call('query', {});
eq(length(r.flows), 0, 'daemon down: empty flows');
eq(r.total, 0, 'daemon down: total 0');

/* ---- status: daemon running ---- */
clean();
uci_stub.seed('cortex', 'flows', 'mode', 'all');
global.FLOWS_MOCK_RESPONSES = {
	status: {
		running: true,
		mode: 'all',
		entries: 150,
		capacity: 8192,
		entry_bytes: 64,
		ram_bytes: 622592,
		since: 1735689500,
		now: 1735700000,
		oldest: 1735689600,
		events_lost: 0,
		ct_ok: true,
		kmsg_ok: true
	}
};

r = call('status');
eq(r.running, true, 'status: running');
eq(r.entries, 150, 'status: entries');
eq(r.capacity, 8192, 'status: capacity');
eq(r.ram_bytes, 622592, 'status: ram_bytes');
eq(r.mode, 'all', 'status: mode string');
eq(r.oldest, 1735689600, 'status: oldest');
eq(r.events_lost, 0, 'status: events_lost');
eq(r.ct_ok, true, 'status: ct_ok');
eq(r.kmsg_ok, true, 'status: kmsg_ok');

/* ---- status: daemon not running ---- */
clean();
uci_stub.seed('cortex', 'flows', 'mode', 'blocked');
global.FLOWS_MOCK_RESPONSES = {};

r = call('status');
eq(r.running, false, 'status: not running');
eq(r.entries, 0, 'status: no entries when down');
eq(r.mode, 'blocked', 'status: mode from UCI when down');
eq(r.ct_ok, false, 'status: ct_ok false when down');
eq(r.kmsg_ok, false, 'status: kmsg_ok false when down');

/* ---- status: mode defaults to blocked ---- */
clean();
global.FLOWS_MOCK_RESPONSES = {};

r = call('status');
eq(r.mode, 'blocked', 'status: default mode is blocked');

/* ---- set_mode: change to all ---- */
clean();
uci_stub.seed('cortex', 'flows', 'mode', 'blocked');
global.FLOWS_MOCK_RESPONSES = {
	set_mode: { mode: 'all' }
};

r = call('set_mode', { mode: 'all' });
eq(r.mode, 'all', 'set_mode: changed to all');

let setCalls = filter(global.FLOWS_CALLS, (c) => c.method == 'set_mode');
eq(length(setCalls), 1, 'set_mode: called on daemon');
eq(setCalls[0].args.mode, 'all', 'set_mode: string mode forwarded');

/* verify UCI was persisted */
let cur = uci_stub.cursor();
cur.load('cortex');
eq(cur.get('cortex', 'flows', 'mode'), 'all', 'set_mode: persisted to UCI');

/* ---- set_mode: invalid mode ignored ---- */
clean();
uci_stub.seed('cortex', 'flows', 'mode', 'blocked');
global.FLOWS_MOCK_RESPONSES = {};

r = call('set_mode', { mode: 'invalid' });
eq(r.mode, 'blocked', 'set_mode: invalid mode keeps old value');
eq(length(global.FLOWS_CALLS), 0, 'set_mode: invalid mode does not call daemon');

/* ---- set_mode: off mode ---- */
clean();
uci_stub.seed('cortex', 'flows', 'mode', 'all');
global.FLOWS_MOCK_RESPONSES = {
	set_mode: { mode: 'off' }
};

r = call('set_mode', { mode: 'off' });
eq(r.mode, 'off', 'set_mode: off mode');

/* ---- set_mode: creates UCI section if missing ---- */
clean();
global.FLOWS_MOCK_RESPONSES = {
	set_mode: { mode: 'blocked' }
};

r = call('set_mode', { mode: 'blocked' });
cur = uci_stub.cursor();
cur.load('cortex');
eq(cur.get('cortex', 'flows', 'mode'), 'blocked', 'set_mode: creates section + option');

/* ---- ICMP flow (no ports) ---- */
clean();
global.FLOWS_MOCK_RESPONSES = {
	query: {
		flows: [
			{ src: '192.0.2.1', dst: '198.51.100.1', sport: 0, dport: 0,
			  proto: 'icmp', result: 'allowed', start: 1735690000,
			  end: 1735690001, dur: 1,
			  offload: false, family: 'ipv4' }
		],
		total: 1, has_more: false
	}
};

r = call('query', {});
eq(r.flows[0].proto, 'icmp', 'ICMP proto string');
eq(r.flows[0].sport, 0, 'ICMP no sport');
eq(r.flows[0].dport, 0, 'ICMP no dport');

/* ---- ICMPv6 flow ---- */
clean();
global.FLOWS_MOCK_RESPONSES = {
	query: {
		flows: [
			{ src: '2001:db8::1', dst: '2001:db8::2', sport: 0, dport: 0,
			  proto: 'icmpv6', result: 'allowed', start: 1735690000,
			  offload: false, family: 'ipv6' }
		],
		total: 1, has_more: false
	}
};

r = call('query', {});
eq(r.flows[0].proto, 'icmpv6', 'ICMPv6 proto string');
eq(r.flows[0].family, 'ipv6', 'ICMPv6 is ipv6');

/* ---- offloaded flow ---- */
clean();
global.FLOWS_MOCK_RESPONSES = {
	query: {
		flows: [
			{ src: '192.0.2.20', dst: '203.0.113.5', sport: 1234, dport: 80,
			  proto: 'tcp', result: 'allowed', start: 1735690000,
			  offload: true, family: 'ipv4' }
		],
		total: 1, has_more: false
	}
};

r = call('query', {});
eq(r.flows[0].offload, true, 'offloaded flow flag');

/* ---- UDP flow ---- */
clean();
global.FLOWS_MOCK_RESPONSES = {
	query: {
		flows: [
			{ src: '192.0.2.5', dst: '198.51.100.53', sport: 39001, dport: 53,
			  proto: 'udp', result: 'allowed', start: 1735690100,
			  end: 1735690100, dur: 0,
			  offload: false, family: 'ipv4' }
		],
		total: 1, has_more: false
	}
};

r = call('query', {});
eq(r.flows[0].proto, 'udp', 'UDP proto string');
eq(r.flows[0].dport, 53, 'DNS port');

/* ---- blocked flow from fw4 zone log ---- */
clean();
global.FLOWS_MOCK_RESPONSES = {
	query: {
		flows: [
			{ src: '203.0.113.99', dst: '192.0.2.1', sport: 12345, dport: 22,
			  proto: 'tcp', result: 'blocked', start: 1735690200,
			  offload: false, family: 'ipv4' }
		],
		total: 1, has_more: false
	}
};

r = call('query', { filter: 'blocked' });
eq(r.flows[0].result, 'blocked', 'blocked flow from zone log');
eq(r.flows[0].src, '203.0.113.99', 'blocked flow external src');
eq(r.flows[0].dport, 22, 'blocked flow SSH port');

/* ---- empty ring ---- */
clean();
global.FLOWS_MOCK_RESPONSES = {
	query: { flows: [], total: 0, has_more: false }
};

r = call('query', {});
eq(length(r.flows), 0, 'empty ring: no flows');
eq(r.total, 0, 'empty ring: total 0');

/* ---- ACL: methods match what the plugin exports ---- */
clean();
let methods = loadfile(plugin, { raw_mode: true })()['cortex.flows'];
let exported = sort(keys(methods));
eq(exported, [ "app_hours", "apps", "clear_history", "counts", "kept", "live", "query", "set_history", "set_mode", "status" ], 'exported methods match ACL');

/* ---- SECURITY: injection via search is impossible with native ubus ---- */
clean();
global.FLOWS_MOCK_RESPONSES = {
	query: { flows: [], total: 0, has_more: false }
};

r = call('query', { search: "'; rm -rf /; echo '" });
lastCall = global.FLOWS_CALLS[length(global.FLOWS_CALLS) - 1];
eq(lastCall.args.search, "'; rm -rf /; echo '", 'injection: single quotes passed as data');

clean();
global.FLOWS_MOCK_RESPONSES = {
	query: { flows: [], total: 0, has_more: false }
};

r = call('query', { search: '$(reboot)' });
lastCall = global.FLOWS_CALLS[length(global.FLOWS_CALLS) - 1];
eq(lastCall.args.search, '$(reboot)', 'injection: $() passed as data');

clean();
global.FLOWS_MOCK_RESPONSES = {
	query: { flows: [], total: 0, has_more: false }
};

r = call('query', { search: '`id`' });
lastCall = global.FLOWS_CALLS[length(global.FLOWS_CALLS) - 1];
eq(lastCall.args.search, '`id`', 'injection: backticks passed as data');

clean();
global.FLOWS_MOCK_RESPONSES = {
	query: { flows: [], total: 0, has_more: false }
};

r = call('query', { search: "line1\nline2" });
lastCall = global.FLOWS_CALLS[length(global.FLOWS_CALLS) - 1];
eq(lastCall.args.search, "line1\nline2", 'injection: newlines passed as data');

/* ---- SECURITY: search length limit (128 bytes) ---- */
clean();
global.FLOWS_MOCK_RESPONSES = {
	query: { flows: [], total: 0, has_more: false }
};

let long129 = 'A';
for (let i = 1; i < 129; i++) long129 += 'A';
r = call('query', { search: long129 });
lastCall = global.FLOWS_CALLS[length(global.FLOWS_CALLS) - 1];
eq(lastCall, null, 'search of more than 128 bytes: the recorder is not asked');

clean();
global.FLOWS_MOCK_RESPONSES = {
	query: { flows: [], total: 0, has_more: false }
};

let long128 = '';
for (let i = 0; i < 128; i++) long128 += 'B';
r = call('query', { search: long128 });
lastCall = global.FLOWS_CALLS[length(global.FLOWS_CALLS) - 1];
eq(lastCall.args.search, long128, 'injection: search exactly 128 bytes allowed');

/* ---- direction filter forwarded to daemon ---- */
clean();
global.FLOWS_MOCK_RESPONSES = {
	query: { flows: [], total: 0, has_more: false }
};

r = call('query', { direction: 'incoming', locals: ['192.0.2.0/24', '2001:db8::/32'] });
lastCall = global.FLOWS_CALLS[length(global.FLOWS_CALLS) - 1];
eq(lastCall.args.direction, 'incoming', 'direction: incoming forwarded');
eq(lastCall.args.locals, ['192.0.2.0/24', '2001:db8::/32'], 'direction: locals forwarded');

/* direction: invalid value not forwarded */
clean();
global.FLOWS_MOCK_RESPONSES = {
	query: { flows: [], total: 0, has_more: false }
};

r = call('query', { direction: 'sideways' });
lastCall = global.FLOWS_CALLS[length(global.FLOWS_CALLS) - 1];
eq(lastCall, null, 'direction: an invalid value finds nothing');

/* direction: locals validation */
clean();
global.FLOWS_MOCK_RESPONSES = {
	query: { flows: [], total: 0, has_more: false }
};

r = call('query', { direction: 'outgoing', locals: ['192.0.2.0/24', 42, 'bad cidr', '$(reboot)/24'] });
lastCall = global.FLOWS_CALLS[length(global.FLOWS_CALLS) - 1];
eq(lastCall.args.locals, ['192.0.2.0/24'], 'direction: invalid locals filtered out');

/* the recorder keeps the direction itself: no networks needed */
clean();
global.FLOWS_MOCK_RESPONSES = { query: { flows: [], total: 0, has_more: false } };
call('query', { direction: 'incoming', locals: [] });
eq(global.FLOWS_CALLS[0].args, { direction: 'incoming' }, 'direction: asked without locals too');

/* ---- multi-direction: comma-separated ---- */
clean();
global.FLOWS_MOCK_RESPONSES = {
	query: { flows: [], total: 0, has_more: false }
};

r = call('query', { direction: 'incoming,outgoing', locals: ['192.0.2.0/24'] });
lastCall = global.FLOWS_CALLS[length(global.FLOWS_CALLS) - 1];
eq(lastCall.args.direction, 'incoming,outgoing', 'direction: comma pair forwarded');

/* all three = no filter */
clean();
global.FLOWS_MOCK_RESPONSES = {
	query: { flows: [], total: 0, has_more: false }
};

r = call('query', { direction: 'incoming,outgoing,internal', locals: ['192.0.2.0/24'] });
lastCall = global.FLOWS_CALLS[length(global.FLOWS_CALLS) - 1];
eq(lastCall.args.direction, null, 'direction: all three = no filter');

/* invalid in comma list */
clean();
global.FLOWS_MOCK_RESPONSES = {
	query: { flows: [], total: 0, has_more: false }
};

r = call('query', { direction: 'incoming,sideways', locals: ['192.0.2.0/24'] });
lastCall = global.FLOWS_CALLS[length(global.FLOWS_CALLS) - 1];
eq(lastCall.args.direction, 'incoming', 'direction: invalid in comma list filtered');

/* ---- locals: de-duplication ---- */
clean();
global.FLOWS_MOCK_RESPONSES = {
	query: { flows: [], total: 0, has_more: false }
};

r = call('query', { direction: 'incoming', locals: ['192.0.2.0/24', '192.0.2.0/24', '2001:db8::/32'] });
lastCall = global.FLOWS_CALLS[length(global.FLOWS_CALLS) - 1];
eq(lastCall.args.locals, ['192.0.2.0/24', '2001:db8::/32'], 'locals: duplicates removed');

/* ---- locals: fe80 link-local skipped ---- */
clean();
global.FLOWS_MOCK_RESPONSES = {
	query: { flows: [], total: 0, has_more: false }
};

r = call('query', { direction: 'incoming', locals: ['192.0.2.0/24', 'fe80::1/10', 'fe80::abcd/64'] });
lastCall = global.FLOWS_CALLS[length(global.FLOWS_CALLS) - 1];
eq(lastCall.args.locals, ['192.0.2.0/24'], 'locals: fe80 link-locals skipped');

/* ---- locals: over old limit (16) still forwarded ---- */
clean();
global.FLOWS_MOCK_RESPONSES = {
	query: { flows: [], total: 0, has_more: false }
};

let many = [];
for (let i = 0; i < 20; i++) push(many, '192.0.2.' + i + '/32');
r = call('query', { direction: 'incoming', locals: many });
lastCall = global.FLOWS_CALLS[length(global.FLOWS_CALLS) - 1];
eq(length(lastCall.args.locals), 20, 'locals: 20 entries forwarded (old limit was 16)');

/* ---- SECURITY: filter length limit (16 bytes) ---- */
clean();
global.FLOWS_MOCK_RESPONSES = {
	query: { flows: [], total: 0, has_more: false }
};

r = call('query', { filter: 'a_very_long_filter_name' });
lastCall = global.FLOWS_CALLS[length(global.FLOWS_CALLS) - 1];
eq(lastCall, null, 'filter of more than 16 bytes: the recorder is not asked');

/* ---- SECURITY: non-string types rejected ---- */
clean();
global.FLOWS_MOCK_RESPONSES = {
	query: { flows: [], total: 0, has_more: false }
};

r = call('query', { search: 42 });
lastCall = global.FLOWS_CALLS[length(global.FLOWS_CALLS) - 1];
eq(lastCall.args.search, null, 'injection: numeric search not forwarded');

clean();
global.FLOWS_MOCK_RESPONSES = {
	query: { flows: [], total: 0, has_more: false }
};

r = call('query', { search: ['array'] });
lastCall = global.FLOWS_CALLS[length(global.FLOWS_CALLS) - 1];
eq(lastCall.args.search, null, 'injection: array search not forwarded');

/* ---- SECURITY: set_mode rejects injected mode strings ---- */
clean();
uci_stub.seed('cortex', 'flows', 'mode', 'blocked');
global.FLOWS_MOCK_RESPONSES = {};

r = call('set_mode', { mode: "all'; reboot" });
eq(r.mode, 'blocked', 'injection: mode with shell chars rejected');
eq(length(global.FLOWS_CALLS), 0, 'injection: shell mode does not call daemon');

clean();
uci_stub.seed('cortex', 'flows', 'mode', 'blocked');
global.FLOWS_MOCK_RESPONSES = {};

r = call('set_mode', { mode: '$(reboot)' });
eq(r.mode, 'blocked', 'injection: $() mode rejected');

/* ---- set_mode: off->blocked calls flow-log sync then starts service ---- */
clean();
uci_stub.seed('cortex', 'flows', 'mode', 'off');
global.FLOWS_MOCK_RESPONSES = {};

r = call('set_mode', { mode: 'blocked' });
eq(r.mode, 'blocked', 'set_mode: off->blocked returns blocked');
eq(length(global.FLOWS_CALLS), 0, 'set_mode: off->blocked does not call daemon (init starts it)');
eq(length(global.SYSTEM_CALLS), 2, 'set_mode: off->blocked calls system twice');
eq(index(global.SYSTEM_CALLS[0], 'flow-log') >= 0, true, 'set_mode: off->blocked calls flow-log sync');
eq(index(global.SYSTEM_CALLS[1], 'start') >= 0, true, 'set_mode: off->blocked calls start');

/* ---- set_mode: blocked->off stops service then calls flow-log sync ---- */
clean();
uci_stub.seed('cortex', 'flows', 'mode', 'blocked');
global.FLOWS_MOCK_RESPONSES = {};

r = call('set_mode', { mode: 'off' });
eq(r.mode, 'off', 'set_mode: blocked->off returns off');
eq(length(global.FLOWS_CALLS), 0, 'set_mode: blocked->off does not call daemon (init stops it)');
eq(length(global.SYSTEM_CALLS), 2, 'set_mode: blocked->off calls system twice');
eq(index(global.SYSTEM_CALLS[0], 'stop') >= 0, true, 'set_mode: blocked->off calls stop');
eq(index(global.SYSTEM_CALLS[1], 'flow-log') >= 0, true, 'set_mode: blocked->off calls flow-log sync');

/* ---- status: events_lost reported ---- */
clean();
uci_stub.seed('cortex', 'flows', 'mode', 'all');
global.FLOWS_MOCK_RESPONSES = {
	status: {
		mode: 'all',
		entries: 500,
		capacity: 8192,
		entry_bytes: 64,
		ram_bytes: 622592,
		since: 1735689500,
		now: 1735700000,
		oldest: 1735695000,
		events_lost: 37,
		ct_ok: true,
		kmsg_ok: false
	}
};

r = call('status');
eq(r.events_lost, 37, 'status: events_lost forwarded');
eq(r.ct_ok, true, 'status: ct_ok true');
eq(r.kmsg_ok, false, 'status: kmsg_ok false (kmsg failed)');

/* ---- FLOW-LOG: off->blocked calls flow-log sync (zone logging delegated) ---- */
clean();
uci_stub.seed('cortex', 'flows', 'mode', 'off');
global.FLOWS_MOCK_RESPONSES = {};

r = call('set_mode', { mode: 'blocked' });
let flowLogCalls = filter(global.SYSTEM_CALLS, (c) => index(c, 'flow-log') >= 0 && index(c, 'sync') >= 0);
eq(length(flowLogCalls), 1, 'flow-log: called on off->blocked');

/* ---- FLOW-LOG: blocked->off calls flow-log sync ---- */
clean();
uci_stub.seed('cortex', 'flows', 'mode', 'blocked');
global.FLOWS_MOCK_RESPONSES = {};

r = call('set_mode', { mode: 'off' });
flowLogCalls = filter(global.SYSTEM_CALLS, (c) => index(c, 'flow-log') >= 0 && index(c, 'sync') >= 0);
eq(length(flowLogCalls), 1, 'flow-log: called on blocked->off');

/* ---- FLOW-LOG: blocked->all calls flow-log sync ---- */
clean();
uci_stub.seed('cortex', 'flows', 'mode', 'blocked');
global.FLOWS_MOCK_RESPONSES = {
	set_mode: { mode: 'all' }
};

r = call('set_mode', { mode: 'all' });
flowLogCalls = filter(global.SYSTEM_CALLS, (c) => index(c, 'flow-log') >= 0 && index(c, 'sync') >= 0);
eq(length(flowLogCalls), 1, 'flow-log: called on blocked->all');

/* ---- FLOW-LOG: no direct firewall reload from rpcd ---- */
clean();
uci_stub.seed('cortex', 'flows', 'mode', 'off');
global.FLOWS_MOCK_RESPONSES = {};

r = call('set_mode', { mode: 'blocked' });
let fwReloads = filter(global.SYSTEM_CALLS, (c) => index(c, 'firewall') >= 0 && index(c, 'reload') >= 0);
eq(length(fwReloads), 0, 'flow-log: rpcd does not reload firewall directly (flow-log does)');

/* ---- DAEMON RESTART: mode change when daemon is not answering ---- */
clean();
uci_stub.seed('cortex', 'flows', 'mode', 'blocked');
global.FLOWS_MOCK_RESPONSES = {};

r = call('set_mode', { mode: 'all' });
eq(r.mode, 'all', 'daemon down: mode changed to all');
let restarts = filter(global.SYSTEM_CALLS, (c) => index(c, 'cortex-flowd') >= 0 && index(c, 'restart') >= 0);
eq(length(restarts), 1, 'daemon down: restart called when daemon_call fails');

/* ---- query, live and counts take the same filters ---- */
for (let m in [ 'query', 'live', 'counts' ]) {
	clean();
	fs.mkdir(root + '/tmp');
	fs.writefile(root + '/tmp/dhcp.leases', '1 02:00:5e:00:00:01 192.0.2.50 test-phone *\n1 02:00:5e:00:00:02 192.0.2.51 printer *\n');
	global.FLOWS_MOCK_RESPONSES = { [m]: { total: 0 } };
	const asked = (a) => { global.FLOWS_CALLS = []; call(m, a); return global.FLOWS_CALLS[0]?.args; };

	eq(asked({ status: 'blocked' }), { filter: 'blocked' }, `${m}: status`);
	eq(asked({ src: 'phone' }), { src: '192.0.2.50' }, `${m}: source by device name`);
	eq(asked({ src: '192.0.2.50,192.0.2.51' }), { src: '192.0.2.50,192.0.2.51' }, `${m}: two sources`);
	eq(asked({ src: 'nobody' }), null, `${m}: a source that no device has finds nothing`);
	eq(asked({ dst: 'www.example.net,printer' }), { dst: 'www.example.net,printer,192.0.2.51' }, `${m}: destinations by site and device name`);
	eq(asked({ ports: '443,80', hosts: '.example.net', addrs: '192.0.2.50' }),
		{ hosts: '.example.net', addrs: '192.0.2.50', ports: '443,80' }, `${m}: ports, sites, search addresses`);
	eq(asked({ country: 'DE,SE' }), { country: 'DE,SE' }, `${m}: two countries`);
	for (let k in [ 'status', 'direction' ])
		eq(asked({ [k]: 'nonsense' }), null, `${m}: ${k}=nonsense finds nothing`);
	eq(asked({ proto: 'nonsense,that,is,longer,than,all,of,them' }), null, `${m}: proto=nonsense finds nothing`);

	passthrough(STATE, LEASE);
	eq(asked({ direction: 'incoming' }), { direction: 'incoming', via: '198.51.100.77/32 pppoept-wan,2001:db8:7b:1e::/64 pppoept-wan',
		locals: [ '198.51.100.77/32', '2001:db8:7b:1e::/64' ] }, `${m}: the router behind a passthrough port counts as ours, with its own way out`);
	eq(asked({ src: 'ubiq' })?.src, '198.51.100.77', `${m}: and is found by its vendor`);
}
eq(call('counts', { live: true }) && global.FLOWS_CALLS[-1]?.args?.live, true, 'counts: of the live connections');

/* ---- what the plugin adds to a flow ---- */
clean();
fs.mkdir(root + '/tmp');
fs.writefile(root + '/tmp/dhcp.leases', '1 02:00:5e:00:00:01 192.0.2.50 test-phone *\n');
passthrough(STATE, LEASE);
const LAN = { interface: 'lan', up: true, l3_device: 'br-lan', 'ipv4-address': [ { address: '192.0.2.1', mask: 24 } ],
	'ipv6-prefix-assignment': [ { address: '2001:db8:1::', mask: 64 } ] };
const WAN = { interface: 'wan', up: true, l3_device: 'pppoe-wan', 'ipv4-address': [ { address: '203.0.113.254', mask: 32 } ],
	route: [ { target: '0.0.0.0', mask: 0 } ] };
global.FLOWS_IFACES = [ { interface: 'loopback', up: true, device: 'lo' }, LAN, WAN ];
uci_stub.seed_section('firewall', 'z1', 'zone', { name: 'internal', network: [ 'lan' ] });
uci_stub.seed_section('firewall', 'z2', 'zone', { name: 'external', network: 'wan wan6' });
/* ---- filters by network and zone are the recorder's by interface ---- */
{
	const asked = (args) => {
		global.FLOWS_MOCK_RESPONSES = { query: { flows: [], total: 0 } };
		global.FLOWS_CALLS = [];
		call('query', args);
		return global.FLOWS_CALLS[0]?.args;
	};
	passthrough('');
	eq(asked({ src_net: 'lan' }), { 'in': 'br-lan' }, 'sides: a network is its interface');
	eq(asked({ dst_zone: 'external', not: 'dst_zone' }), { out: 'pppoe-wan', not: 'out' }, 'sides: all but a zone');
	eq(asked({ src_net: 'lan,wan', src_zone: 'external' }), { 'in': 'pppoe-wan' }, 'sides: network and zone, what both allow');
	eq(asked({ src_net: 'lan', src_zone: 'external' }), null, 'sides: network and zone that exclude each other find nothing');
	eq(asked({ src_zone: 'internal', src_net: 'lan', not: 'src_net' }), null, 'sides: a zone without its only network finds nothing');
	eq(asked({ src_zone: '-' }), { 'in': '-' }, 'sides: the router itself');
	eq(asked({ src_net: "lan' OR 1=1 --" }), null, 'sides: a network that is not there finds nothing');
	eq(asked({ ports: '80,443', services: '443,22' }), { ports: '443' }, 'sides: port and service, what both allow');
	eq(asked({ ports: '80,443', services: '443', not: 'services,nonsense' }), { ports: '80' }, 'sides: a port without a service');
	eq(asked({ app: 'Videos, more\nOther', not: 'app', cols: 'app,in', from: 77 }), { app: 'Videos, more\nOther', cols: 'app,in', from: 77, not: 'app' }, 'sides: the rest goes as it is');

	global.FLOWS_MOCK_RESPONSES = { query: { flows: [], total: 1, counts: { 'in': { 'br-lan': 1, '-': 2, eth9: 1, _rest: 3 }, src_device: { '192.0.2.50': 1, '02:00:5e:00:00:01': 1, '02:00:00:00:00:99': 1 } } } };
	const c = call('query', { counts: 5 }).counts;
	eq(c.nets, { 'br-lan': { name: 'lan', zone: 'internal' }, '-': { name: '-', zone: '-' }, eth9: { name: 'eth9', zone: '' } }, 'names: the networks of the interfaces');
	passthrough(STATE, LEASE);
	eq([ c.devices['192.0.2.50']?.name, c.devices['02:00:5e:00:00:01']?.name, c.devices['02:00:00:00:00:99'] ], [ 'test-phone', 'test-phone', null ], 'names: devices by address and by MAC');
}

const FLOWS = () => ({ live: { flows: [
	{ src: '192.0.2.50', dst: '198.51.100.1', dir: 'outgoing' },
	{ src: '203.0.113.9', dst: '192.0.2.50', dir: 'incoming', remote: 'src' },
	{ src: '2001:db8:7b:1e::99', dst: '2001:db8:f00::1', dir: 'outgoing' },
	{ src: '2001:db8:7b:1f::99', dst: '2001:db8:f00::1' },
	{ src: '203.0.113.254', dst: '198.51.100.1', dir: 'outgoing' }
], total: 5 } });
global.FLOWS_MOCK_RESPONSES = FLOWS();
r = call('live', {}).flows;
eq([ r[0].src_name, r[0].src_net, r[0].src_zone, r[0].dst_net, r[0].dst_zone ], [ 'test-phone', 'lan', 'internal', 'wan', 'external' ], 'outgoing flow: name, networks, zones');
eq([ r[1].dst_name, r[1].dst_net, r[1].src_net, r[1].hostname ], [ 'test-phone', 'lan', 'wan', null ], 'incoming flow: our device is the destination');
eq([ r[2].src_mac, r[2].src_vendor, r[2].src_net ], [ '02:00:5e:00:4e:12', 'Ubiquiti', null ], 'IPv6 inside the passthrough prefix: the same device, no LAN');
eq(r[3].src_mac, null, 'IPv6 outside of it: not that device');
eq([ r[0].src_self, r[4].src_self ], [ null, true ], "the router's own address is marked");

push(global.FLOWS_IFACES, { ...WAN, interface: 'wan2', l3_device: 'eth2' });
global.FLOWS_MOCK_RESPONSES = FLOWS();
r = call('live', {}).flows;
eq([ r[0].dst_net, r[0].src_net ], [ null, 'lan' ], 'two WANs: which one is not known, nothing is said');

global.FLOWS_MOCK_RESPONSES = { query: { flows: [ { src: '203.0.113.9', dst: '203.0.113.254', 'in': 'eth2', dir: 'incoming', remote: 'src' } ], total: 1 } };
r = call('query', {}).flows;
eq(r[0].src_net, 'wan2', "the interface of the firewall's log line decides");

/* ---- a passthrough: its traffic goes out by the WAN's session, this router's own by another way ---- */
global.FLOWS_IFACES = [
	{ ...LAN, route: [ { target: '0.0.0.0', mask: 0 } ] },
	{ interface: 'wan_6', up: true, l3_device: 'pppoept-wan', route: [ { target: '::', mask: 0 } ] },
	{ interface: 'wan', up: true, l3_device: 'pppoept-wan', 'ipv4-address': [ { address: '169.254.1.2', mask: 32 } ] },
	{ interface: 'ptlan', up: true, l3_device: 'lan1.4051' }
];
uci_stub.seed_section('firewall', 'z2', 'zone', { name: 'external', network: [ 'wan_6', 'wan' ] });
uci_stub.seed_section('firewall', 'z3', 'zone', { name: 'port', network: [ 'ptlan' ] });
const nets = (f) => {
	global.FLOWS_MOCK_RESPONSES = { live: { flows: [ f ], total: 1 } };
	const e = call('live', {}).flows[0];
	return [ e.src_net, e.src_zone, e.dst_net, e.dst_zone ];
};
const OUT = [ 'ptlan', 'port', 'wan', 'external' ], IN = [ 'wan', 'external', 'ptlan', 'port' ];
eq(nets({ src: X, dst: '203.0.113.9', dir: 'outgoing' }), OUT, 'passthrough, out');
eq(nets({ src: '203.0.113.9', dst: X, dir: 'incoming', remote: 'src' }), IN, 'passthrough, in');
eq(nets({ src: '2001:db8:7b:1e::99', dst: '2001:db8:f00::1', dir: 'outgoing' }), OUT, 'passthrough, out, IPv6');
eq(nets({ src: '2001:db8:f00::1', dst: '2001:db8:7b:1e::99', dir: 'incoming', remote: 'src' }), IN, 'passthrough, in, IPv6');
eq(nets({ src: '2001:db8:5::1', dst: '2001:db8:f00::1', dir: 'outgoing' })[2], 'wan', 'IPv6 that is not the passthrough: the same WAN by its name');
eq(nets({ src: X, dst: '203.0.113.9', dir: 'outgoing', out: 'br-lan' })[2], 'lan', "but the log line's interface is what happened");
eq(nets({ src: '192.0.2.1', dst: '203.0.113.9', dir: 'outgoing' }), [ 'lan', 'internal', 'lan', 'internal' ], "this router's own traffic goes out by its LAN here");
eq(nets({ src: '192.0.2.50', dst: X, dir: 'internal' }), [ 'lan', 'internal', 'ptlan', 'port' ], 'from the LAN to the passthrough');

/* files that are not as they should be */
for (let bad in [ '', '{', '[]', '"x"', '{"x":5}', '{"x":"../../etc/passwd"}', '{"x":null,"up":false}' ]) {
	passthrough(bad);
	eq(nets({ src: X, dst: '203.0.113.9', dir: 'outgoing' }), [ null, null, 'lan', 'internal' ], `state.json ${bad}: no passthrough`);
}
passthrough(STATE, '40000 02:00:5e:00:4e:12 198.51.100.7 gateway *\n');
call('live', {});
eq([ global.FLOWS_MOCK_RESPONSES.live.flows[0].src_mac, nets({ src: X, dst: '203.0.113.9', dir: 'outgoing' }) ], [ null, OUT ], "another address's lease: no MAC address");

/* ---- the history on a drive ---- */
{
	const cur = uci_stub.cursor(), flows = { query: { flows: [ { src: '192.0.2.50', dst: '203.0.113.9', i: 1000 } ], total: 1, has_more: false, first: 1000, counts: { total: 1, result: { allowed: 1 } } }, status: { mode: 'all', oldest: 5000, list_max: 64 } };
	let asked = [];

	const fresh = () => { global.FLOWS_MOCK_RESPONSES = json(sprintf('%J', flows)); };
	fresh();
	for (let bad in [ { on: true, drive: '', size: 1024 }, { on: true, drive: "x' y", size: 1024 }, { on: true, drive: '../../etc', size: 1024 }, { on: true, drive: '1234-ABCD', size: 1024 } ])
		eq(call('set_history', { name: '', ...bad }).ok, false, `set_history ${sprintf('%J', bad)}: no drive, or a router without one`);
	eq(cur.get('cortex', 'flows', 'history'), null, 'nothing is turned on by that');

	/* off: the drive is never asked */
	global.HISTORY = (m, a) => { push(asked, m); return m == 'status' ? { state: 'ok', oldest: 100, rows: 7, bytes: 700 } : { flows: [ { src: '192.0.2.51', dst: '203.0.113.9', i: 999 } ], total: 4, has_more: true, counts: { result: { allowed: 3, blocked: 1 } } }; };
	eq([ call('query', { limit: 100, counts: 5 }).total, asked ], [ 1, [] ], 'off: the memory alone');

	cur.set('cortex', 'flows', 'history', '1');
	cur.set('cortex', 'flows', 'history_drive', '1234-ABCD');
	let r = null;
	methods.query.call({ args: { limit: 100, counts: 5 }, reply: (x) => r = x });
	eq([ r.total, r.has_more, map(r.flows, (f) => f.i), r.counts.result, r.status.oldest, r.status.oldest_memory ], [ 5, true, [ 1000, 999 ], { allowed: 4, blocked: 1 }, 100, 5000 ], 'on: memory, then drive, one count');
	eq(global.FLOWS_CALLS[-2].args.keep ?? global.FLOWS_CALLS[-1].args.keep ?? filter(global.FLOWS_CALLS, (c) => c.args.keep)[0]?.args.keep, true, 'the watch is told that nothing goes away');

	/* it does not answer */
	fresh();
	global.HISTORY = (m, a) => m == 'status' ? { state: 'ok', oldest: 100 } : null;
	r = null;
	methods.query.call({ args: { limit: 100, counts: 5 }, reply: (x) => r = x });
	eq([ r.total, r.part ], [ 1, 'slow' ], 'no answer from the drive: what is in memory');
	global.HISTORY = null;
	eq(call('query', { limit: 100 }).total, 1, 'nor its service: the same');
	cur.set('cortex', 'flows', 'history', '0');
}

/* done */
if (failed)
	die(`cortex.flows: ${failed} FAILED, ${passed} passed\n`);
printf('cortex.flows: %d tests passed\n', passed);
