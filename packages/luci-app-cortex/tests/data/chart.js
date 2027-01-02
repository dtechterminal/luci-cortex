// Host test of the chart's drawing rules in cortex/chart.js: round axis
// ticks, gaps kept as gaps, straight lines, and the monotone curve never
// overshooting its samples. The module is loaded the way LuCI loads it.
// node chart.js path/to/chart.js
'use strict';
const fs = require('fs');
const src = fs.readFileSync(process.argv[2], 'utf8');
const data = { store: () => null, svgEl: () => ({}), DATETIME: {}, TIMEOFDAY: {}, SPAN: { '1d': 86400 } };
const mod = new Function('baseclass', 'dom', 'poll', 'rpc', 'data', 'rrd', 'E', '_', src)({ extend: (o) => o }, {}, {}, { declare: () => () => null }, data, {}, () => ({}), (s) => s);
const rrd = new Function('baseclass', 'rpc', 'data', 'L', fs.readFileSync(require('path').join(require('path').dirname(process.argv[2]), 'rrd.js'), 'utf8'))({ extend: (o) => o }, { declare: () => () => null }, data, {});
const eq = (a, b, w) => { const x = JSON.stringify(a), y = JSON.stringify(b); if (x != y) { console.log('FAIL', w, x, '!=', y); process.exitCode = 1; } };
const ok = (c, w) => { if (!c) { console.log('FAIL', w); process.exitCode = 1; } };

/* fmtRate, as in cortex/data.js */
const rate = (bps) => { const u = [ 'bps', 'Kbps', 'Mbps', 'Gbps' ]; let i = 0; while (bps >= 1000 && i < 3) { bps /= 1000; i++; } return `${bps >= 100 || i == 0 ? bps.toFixed(0) : bps.toFixed(1)} ${u[i]}`; };

/* a round top in 4 steps: 11.8 Mbps -> steps of 5 Mbps (2.95 rounds up), 9.3 Mbps -> 2.5 */
eq(mod.scaleTop(11.8e6, 4), 20e6, 'top 11.8 Mbps');
eq(mod.scaleTop(9.3e6, 4), 10e6, 'top 9.3 Mbps');
eq(mod.scaleTop(0, 4, 1000), 1000, 'top of an empty chart');
eq(mod.scaleTop(18, 2), 20, 'latency strip top');
eq(mod.scaleTop(0, 4), 1, 'default floor');
eq([ 0, 1, 2, 3, 4 ].map((g) => mod.tick(rate, 10e6 * g / 4)), [ '0', '2.5 Mbps', '5 Mbps', '7.5 Mbps', '10 Mbps' ], 'ticks');
eq(mod.tick((v) => `${v} ms`, 20), '20 ms', 'ms tick');
/* every top is 1, 2, 2.5 or 5 times a power of ten, times the steps */
for (const v of [ 1, 7, 99, 1234, 5e5, 3.3e7, 9.99e8 ]) {
	const s = mod.scaleTop(v, 4) / 4, m = s / Math.pow(10, Math.floor(Math.log10(s)));
	ok([ 1, 2, 2.5, 5 ].some((n) => Math.abs(m - n) < 1e-9) && s * 4 >= v, `round step for ${v}`);
}

/* runs: one missing sample is bridged (bridge 1), two break the line */
const px = (j, v) => [ j, v ];
eq(mod.runs([ 1, 2, null, 3 ], 1, px).length, 1, 'one hole bridged');
eq(mod.runs([ 1, 2, null, null, 3 ], 1, px).length, 2, 'two missing samples break the line');
eq(mod.runs([ 1, null, null, 3 ], 2, px).length, 1, 'bridge 2');
eq(mod.runs([ null, null, 1, 2, null ], 0, px), [ [ [ 2, 1 ], [ 3, 2 ] ] ], 'leading and trailing nulls');
eq(mod.runs([ null, null ], 1, px), [], 'no data');

/* straight lines, and one point is a dot */
eq(mod.linear([ [ 0, 10 ], [ 5, 0 ] ]), 'M0.0,10.0L5.0,0.0', 'linear');
eq(mod.linear([ [ 3, 4 ] ]), 'M3.0,4.0h0', 'dot');
ok(!/C/.test(mod.linear([ [ 0, 1 ], [ 1, 5 ], [ 2, 1 ] ])), 'no curves');

/* the monotone curve: every control point stays between its segment's ends */
{
	const pts = [ [ 0, 100 ], [ 10, 100 ], [ 20, 5 ], [ 30, 100 ], [ 40, 100 ], [ 50, 98 ], [ 60, 0 ] ];
	const d = mod.smooth(pts), cs = [ ...d.matchAll(/C([-\d.]+),([-\d.]+),([-\d.]+),([-\d.]+),([-\d.]+),([-\d.]+)/g) ];
	eq(cs.length, pts.length - 1, 'one curve per segment');
	cs.forEach((c, i) => {
		const lo = Math.min(pts[i][1], pts[i + 1][1]) - 0.05, hi = Math.max(pts[i][1], pts[i + 1][1]) + 0.05;
		ok(+c[2] >= lo && +c[2] <= hi && +c[4] >= lo && +c[4] <= hi, `no overshoot in segment ${i}`);
	});
}

/* a week whose start is only on the USB drive */
{
	const H = 3600, t = [ H + 600, 2 * H, 2 * H + 600, 3 * H + 600 ].map((x) => x * 1000), hours = [ [ H, 5, 6, 50, 60 ], [ 2 * H, 7, 8, 70, 80 ] ];
	const d = () => ({ times: t, cols: [ [ null, null, null, 1 ], [ null, null, 3, 2 ] ] });
	eq(JSON.stringify(rrd.fill(d(), hours, 1).cols), '[[5,5,null,1],[6,6,3,2]]', 'missing times from their hour, the others stay');
	eq(JSON.stringify(rrd.fill(d(), hours, 3).cols[0]), '[50,50,null,1]', 'the peaks');
	eq(JSON.stringify(rrd.fill(d(), undefined, 1)), JSON.stringify(d()), 'no drive');
	eq(rrd.fill(null, hours, 1), null, 'no collectd');
}

if (!process.exitCode)
	console.log('chart.js: ok');

/* bytes of a month from several files: the fine one first, a coarse one for the time before it */
const MIN = 60000, fine = { times: [ 9 * MIN, 10 * MIN ], cols: [ [ 10, 10 ], [ 0, 5 ] ] }, coarse = { times: [ 5 * MIN, 10 * MIN, 15 * MIN ], cols: [ [ 2, 2, null ], [ null, 0, null ] ] };
eq(mod.total([ fine, coarse ], 0), { bytes: 25 * 60 + 2 * 180 + 2 * 300, since: 0 }, 'total: nothing counts twice');
eq(mod.total([ fine, coarse ], 4 * MIN).bytes, 25 * 60 + 2 * 180 + 2 * 60, 'total: from the beginning of the month on');
eq(mod.total([ null, { times: [ MIN, 2 * MIN ], cols: [ [ null, null ], [ null, null ] ] } ], 0), { bytes: 0, since: null }, 'total: no data is not 0 bytes since some day');
ok(mod.RANGES['1d'].axis.hour12 !== undefined || mod.RANGES['1d'].axis.minute || new Intl.DateTimeFormat(undefined, { hour: 'numeric' }).resolvedOptions().hour12, 'a full hour is 5 PM or 17:00, not 17');

/* rrdtool is asked for as much as the range is long (data.js SPAN) */
const UNIT = { h: 3600, d: 86400, w: 7 * 86400 }, asked = (s) => { const m = /^-(\d+)([hdw])$/.exec(s); return m && m[1] * UNIT[m[2]]; };
const span = Function('return ' + /^const SPAN = (\{.*\});/m.exec(require('fs').readFileSync(require('path').join(__dirname, '../../htdocs/luci-static/resources/cortex/data.js'), 'utf8'))[1])();
eq(Object.fromEntries(Object.entries(rrd.ASK).map(([ id, r ]) => [ id, asked(r[0]) ])), span, 'each range is as long as data.js says');
