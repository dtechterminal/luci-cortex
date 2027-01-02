// The dashboard's live throughput: pushed samples, its own reads, and the change between the two; no network, no real timers.
'use strict';
const assert = require('assert').strict;
const src = require('fs').readFileSync(process.argv[2], 'utf8');
const timers = new Map();
const win = { setTimeout(fn, ms) { timers.set(fn, ms); return fn; }, clearTimeout(fn) { timers.delete(fn); }, clearInterval() {} };
const on = {}, doc = { hidden: false, addEventListener(t, fn) { on[t] = fn; }, removeEventListener() {} };
let gone = false, over = false, want = null, now = 1e12, reads = 0;
const net = { here: () => () => !gone, over: () => over, rates(names, fn) { want = { names, fn }; }, onLeave() {} };
const clock = Object.assign(function() {}, Date, { now: () => now });
const d = new Function('view', 'rpc', 'window', 'document', 'L', 'data', 'dom', 'net', 'wans', 'Date', src)(
	{ extend: o => o }, { declare() {} }, win, doc, { env: { sessionid: 'test' } },
	{ fmtDuration: String, devStatus: () => { reads++; return Promise.resolve({ statistics: { rx_bytes: reads * 1000, tx_bytes: reads * 1000 } }); } },
	{ content() {} }, net, {}, clock);
const flush = async () => { for (let i = 0; i < 20; i++) await null; };
const rates = [], drawn = [];
let picked = [];

Object.assign(d, { root: { isConnected: true }, dev: { name: 'wan' }, line: { name: 'wan' }, snap: {}, last: {}, samples: [], chart: { picked: () => picked, live: (t, r) => drawn.push(r) }, glide() {}, spark() {}, rate2: (l) => rates.push(l[0]) });

(async () => {
	/* what counts as a sample */
	assert.equal(d.feed({ t: 1, d: { wan: [ null, 1 ] } }), false);
	assert.equal(d.feed({ t: 1, d: { wan: [ 0, 1 ] } }), true);
	assert.equal(d.feed({ t: 1, d: { wan: [ 0, 2 ] } }), false);
	d.from = null;
	picked = [ { name: 'wifi' }, { name: 'wan' } ];
	assert.equal(d.feed({ t: 2, d: { wan: [ 1, 2 ] } }), true);
	assert.equal(d.feed({ t: 3, d: { wifi: [ 4, 5 ] } }), true);
	assert.equal(d.feed({ t: 4, d: {} }), false);
	/* the chart is told every counter of its own at once; the first reading of one is no rate yet */
	d.feed({ t: 1003, d: { wan: [ 1001, 2 ], wifi: [ 4, 130 ] } });
	assert.deepEqual(drawn.at(-1), { wan: [ 1000 * 8 / 1.001, 0 ], wifi: [ 0, 1000 ] });
	picked = []; rates.length = 0;

	/* the stream has 3 s to begin; without it the page reads by itself */
	d.from = null;
	d.startLive();
	assert.deepEqual(want.names, [ 'wan' ]);
	assert.equal(reads, 0);
	now += 3100;
	d.runPoll(); await flush();
	now += 500;
	d.runPoll(); await flush();
	assert.equal(reads, 2);
	assert.equal(rates.length, 1);

	/* then it comes: other clock, so the first sample is no rate, the second one is; no more reads */
	want.fn({ t: 5000, period: 250, d: { wan: [ 1000, 1000 ] } });
	assert.equal(rates.length, 1);
	want.fn({ t: 5250, period: 250, d: { wan: [ 2000, 2000 ] } });
	assert.equal(rates.length, 2);
	assert.equal(rates[1], 32000);
	d.runPoll(); await flush();
	assert.equal(reads, 2);

	/* the router starts again: its clock begins anew, so does the rate */
	want.fn({ t: 100, period: 250, d: { wan: [ 10, 10 ] } });
	want.fn({ t: 350, period: 250, d: { wan: [ 1010, 1010 ] } });
	assert.equal(rates.length, 3);
	assert.equal(rates[2], 32000);
	assert.equal(d.tOff, now - 350);

	/* and back to its own reads when the stream goes */
	now += 3100;
	d.runPoll(); await flush();
	now += 500;
	d.runPoll(); await flush();
	assert.equal(reads, 4);
	assert.equal(rates.length, 4);

	/* hidden: neither */
	doc.hidden = true; on.visibilitychange(); now += 10000;
	d.runPoll(); await flush();
	assert.equal(reads, 4);
	assert.equal([ ...timers.keys() ].length, 0);

	/* the session is over: no more questions; a page left does not take the counters back */
	doc.hidden = false; over = true;
	d.runPoll(); await flush();
	assert.equal(reads, 4);
	over = false; gone = true; want = null;
	d.runPoll(); d.counters(); await flush();
	assert.equal(reads, 4);
	assert.equal(want, null);
	assert.equal([ ...timers.keys() ].length, 0);
})().catch((e) => { console.error(e); process.exit(1); });
