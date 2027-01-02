// Host test of the dashboard's chart: cortex/plot.js's columns and "since", cortex/dashchart.js's sums and
// time slots. node plot.js plot.js dashchart.js
'use strict';
const assert = require('assert').strict, fs = require('fs');
const load = (file, more = {}) => new Function(...Object.keys(more), fs.readFileSync(file, 'utf8'))(...Object.values(more));
const baseclass = { extend: (o) => o }, _ = (s) => s;
const plot = load(process.argv[2], { baseclass, chart: { Chart: { extend: (o) => o } }, data: {}, E() {}, _ });
const dc = load(process.argv[3], { baseclass, rpc: { declare() {} }, data: {}, cui: {}, chart: {}, plot, latency: { GOOD: 50 }, dom: {}, E() {}, _ });

/* where the data begins: the earliest of all series */
assert.equal(plot.begins([ [ null, null, 1, 2, 3 ], [ null, null, null, 4, 5 ] ]), .5);
assert.equal(plot.begins([ [ 0, 1 ] ]), 0);
assert.equal(plot.begins([ [ null, null ], [] ]), 1);

/* columns: nothing for an empty one, none leaves the plot */
assert.equal(plot.columns([ [ 1, 5, 5 ] ], 3, (i) => i * 300, (v) => v), '');
assert.equal(plot.columns([ [ 0, 0, 2 ], [ 2, 2, 4 ] ], 3, (i) => i * 300, (v) => 100 - v), 'M0.00,100.00V98.00H120.00V100.00ZM480.00,98.00V96.00H600.00V98.00Z');

/* all connections: by time, not by place; a missing value takes nothing away, two missing ones stay missing */
assert.equal(dc.add([ null, { times: [], cols: [] } ]), null);
const one = { times: [ 1, 2, 3 ], cols: [ [ 1, null, 3 ], [ 1, 1, 1 ] ] };
assert.equal(dc.add([ one, null ]), one);
assert.deepEqual(dc.add([ one, { times: [ 2, 3, 4 ], cols: [ [ null, 10, 10 ], [ 5, 5, 5 ] ] } ]), { times: [ 1, 2, 3 ], cols: [ [ 1, null, 13 ], [ 1, 6, 6 ] ] });
assert.deepEqual(one.cols[0], [ 1, null, 3 ]);

/* other times than the chart's: the newest value of each slot, none from outside */
assert.deepEqual(dc.align([ 1000, 2000, 3000 ], [ [ 100, 9 ], [ 900, 1 ], [ 1600, 2 ], [ 2100, 3 ], [ 9000, 4 ] ]), [ 1, 3, null ]);
assert.deepEqual([ 7, 999, 1000, 2149, 2.5e6 ].map(dc.short), [ '7', '999', '1K', '2.1K', '2.5M' ]);

/* the live point: the sum of the picked counters, each in its own direction; not before all of them have a rate */
const state = { picked: () => [ { name: 'wan' }, { name: 'phy0', facing: true } ], tail: [], range: '1h', draw() {} };
const live = (r) => dc.State.live.call(state, 1, r);
live({ other: [ 1, 1 ] }); live({ wan: [ 1, 2 ], phy0: null });
assert.equal(state.tail.length, 0);
live({ wan: [ 1, 2 ], phy0: [ 10, 20 ] }); live({ wan: [ 1, 2 ] });
assert.deepEqual(state.tail, [ [ 1, 21, 12 ], [ 1, 1, 2 ] ]);

/* latency: the mean of the targets, the probes after the last row apart */
const lat = dc.State.alignLat.call(null, [ 60000, 120000 ], [ { points: [ [ 60, 10, 8, 12, 0 ], [ 130, 30, 30, 30, 0 ] ] }, { points: [ [ 50, 20, 18, 40, 10 ], [ 115, null, null, null, 100 ] ] } ]);
assert.deepEqual(lat, [ [ 15, 8, 40, 5 ], [ null, null, null, 100 ], [ 30, 30, 30, 0 ] ]);
console.log('plot.js, dashchart.js: ok');
