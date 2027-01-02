// The two rpc objects: a week and a month only with a drive, and from there.
'use strict';
let bad = 0, n = 0;
const eq = (got, want, what) => { n++; if (sprintf('%J', got) != sprintf('%J', want)) { bad++; printf('FAIL %s: %J, not %J\n', what, got, want); } };
const MAC = '00:00:5E:00:53:01', ON = { '.type': 'flows', history: '1', history_drive: 'AB12-34CD' };
let asked = null, drive = {};

global.UBUS_STATUS_INVALID_ARGUMENT = 2;
global.UCI = { cortex: { flows: { '.type': 'flows' } }, 'cortex-latency': { t1: { '.type': 'target', '.name': 't1', host: 'example.net' } } };
global.BUS = (o, m, a) => {
	if (o == 'cortex-flow-history') { asked = [ m, a ]; return drive; }
	return o == 'cortex-clientid' && m == 'history' ? { mac: a.mac, range: a.range, step: 60, rx: [], tx: [] } : null;
};
const call = (method, args) => {
	let out = null;
	const r = method.call({ args, reply: (d) => { out = d; }, error: (c) => ({ status: c }) });
	return r == 'deferred' ? out : r;
};
const lat = loadfile(ARGV[0], { raw_mode: true })()['cortex.latency'], cid = loadfile(ARGV[1], { raw_mode: true })()['cortex.clientid'];

eq(call(lat.status, {}).longer, [], 'no drive: no longer ranges');
eq(call(lat.history, { target: 't1', range: '1w' }).error, 'range must be 1h or 24h', 'and no answer');
eq(call(cid.history, { mac: MAC, range: '1h' }).longer, [], 'the same for a client');
eq(call(cid.history, { mac: MAC, range: '1w' }), { status: 2 }, 'and no answer');
eq(asked, null, 'the drive is not asked');

global.UCI.cortex.flows = ON;
eq(call(lat.status, {}).longer, [ '1w', '1m' ], 'a drive: a week and a month');
drive = { points: [ [ 1, 2, 3, 4, 5 ] ] };
eq(call(lat.history, { target: 't1', range: '1w' }).points, drive.points, 'the points of the drive');
eq(asked, [ 'chart', { kind: 'latency', id: 't1', host: 'example.net', range: '1w' } ], 'what it is asked');
eq(call(lat.history, { target: 't9', range: '1w' }).error, 'no such target', 'only targets that there are');
eq(call(lat.history, { target: 't1', range: '1y' }).error, 'range must be 1h or 24h', 'only ranges that there are');
drive = { step: 3600, start: 0, rx: [ 1 ], tx: [ 2 ], span: 3600 };
const r = call(cid.history, { mac: lc(MAC), range: '1m' });
eq([ r.mac, r.range, r.rx, r.longer ], [ MAC, '1m', [ 1 ], [ '1w', '1m' ] ], 'a client');
eq(asked, [ 'chart', { kind: 'traffic', mac: MAC, range: '1m' } ], 'what it is asked');
drive = null;
eq([ call(cid.history, { mac: MAC, range: '1w' }).error, call(lat.history, { target: 't1', range: '1m' }).error ], [ 'slow', 'slow' ], 'the drive does not answer');
eq(call(cid.history, { mac: MAC, range: '1d' }).longer, [ '1w', '1m' ], 'the day is still in memory');

/* what Flows' object hands on for the charts of collectd and the totals of nlbwmon */
const fl = loadfile(ARGV[2], { raw_mode: true })()['cortex.flows'];
drive = { hours: [ [ 0, 1, 2, 3, 4 ] ] };
eq(call(fl.kept, { kind: 'ports', dev: 'wan', range: '1w' }), { longer: [ '1w', '1m' ], ...drive }, 'an interface');
eq(asked, [ 'chart', { kind: 'ports', dev: 'wan', range: '1w' } ], 'what it is asked');
asked = null;
eq(call(fl.kept, {}), { longer: [ '1w', '1m' ] }, 'only which there are');
eq(call(fl.kept, { kind: 'flows', range: '1w' }), { longer: [ '1w', '1m' ] }, 'only these two');
global.UCI.cortex.flows = { '.type': 'flows' };
eq(call(fl.kept, { kind: 'usage', range: '1w' }), { longer: [] }, 'no drive');
eq(asked, null, 'and it is not asked');

printf('charthistory, the calls: %d passed, %d failed\n', n - bad, bad);
exit(bad ? 1 : 0);
