// Dashboard stream timeout and resume, with no network or real timers.
'use strict';
const assert = require('assert').strict;
const src = require('fs').readFileSync(process.argv[2], 'utf8');
const timers = new Map();
const win = {
	ReadableStream: true, AbortController: true,
	setTimeout(fn, ms) { timers.set(fn, ms); return fn; },
	clearTimeout(fn) { timers.delete(fn); }
};
const doc = { hidden: false };
const d = new Function('view', 'rpc', 'window', 'document', 'L', 'fetch', 'data', 'dom', src)(
	{ extend: o => o }, { declare() {} }, win, doc, { env: { sessionid: 'test' } },
	() => new Promise(() => {}), { fmtDuration: String }, { content() {} });
let polls = 0;
Object.assign(d, {
	root: { isConnected: true }, dev: { name: 'wan' }, snap: {},
	chartDev: () => null, runPoll: () => polls++
});
d.openStream();
const signal = d.stream.signal;
assert.equal(d.feed({ t: 1, d: { wan: [ null, 1 ] } }), false);
assert.equal(d.feed({ t: 1, d: { wan: [ 0, 1 ] } }), true);
assert.equal(d.feed({ t: 1, d: { wan: [ 0, 2 ] } }), false);
d.last = {};
d.chartDev = () => ({ name: 'wifi' });
assert.equal(d.feed({ t: 2, d: { wan: [ 1, 2 ] } }), true);
assert.equal(d.feed({ t: 3, d: { wifi: [ 4, 5 ] } }), true);
assert.equal(d.feed({ t: 4, d: {} }), false);
d.streamTimeout();
assert.ok(signal.aborted);
assert.equal(polls, 1);
assert.deepEqual(d.last, {});
const retry = d.streamRetry;
d.stopStream();
assert.equal(timers.size, 0);
d.openStream();
assert.ok(timers.has(d.streamTimer));
assert.equal(d.streamRetry, retry);
assert.equal(polls, 2);
doc.hidden = true;
d.streamTimer();
assert.equal(timers.size, 0);
assert.equal(d.stream, null);
