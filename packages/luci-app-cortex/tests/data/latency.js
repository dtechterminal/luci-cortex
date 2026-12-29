// Host test of history() in cortex/latency.js: one call per range for all
// targets, the old call only for a firmware without the new one or for a
// target the answer lacks, and never because an answer is still on its way
// (cortex/net.js: e.late).
// node latency.js path/to/latency.js
'use strict';
const src = require('fs').readFileSync(process.argv[2], 'utf8');
const ok = (v, w) => { if (!v) { console.log('FAIL', w); process.exitCode = 1; } };

function load(answer) {
	const asked = [];
	const rpc = { declare: (d) => (...a) => { asked.push(`${d.method} ${JSON.stringify(a)}`); return answer(d.method, ...a); } };
	const m = new Function('baseclass', 'dom', 'rpc', 'poll', 'ui', 'data', 'chart', '_', 'E', 'window', 'document', src)(
		{ extend: (o) => o }, {}, rpc, {}, {}, {}, {}, (s) => s, () => ({}), globalThis, {});

	return { asked, history: m.history };
}

const all = (m, range, ids) => Promise.all(ids.map((id) => m.history(id, range)));

(async () => {
	const lines = { a: '100 5 4 6 0\n160 - - - 100\n', b: '100 7 7 7 0\n' };
	const old = (id, range) => Promise.resolve({ target: id, range, step: 60, points: [ [ 100, 9, 9, 9, 0 ] ] });

	/* this firmware */
	let m = load((method, a, b) => method == 'histories' ? Promise.resolve(Object.fromEntries(a.map((r) => [ r, lines ]))) : old(a, b));
	let [ h, d ] = await Promise.all([ all(m, '1h', [ 'a', 'b' ]), all(m, '24h', [ 'a', 'b' ]) ]);

	ok(m.asked.join() == 'histories [["1h"]],histories [["24h"]]', `one call per range: ${m.asked}`);
	ok(JSON.stringify(h[0]) == '{"target":"a","range":"1h","points":[[100,5,4,6,0],[160,null,null,null,100]]}' && d[1].points[0][1] == 7, 'the points of each target');
	await all(m, '1h', [ 'a' ]);
	ok(m.asked.length == 3, 'the next time asks again');
	h = await all(m, '1h', [ 'a', 'new' ]);
	ok(m.asked.slice(3).join() == 'histories [["1h"]],history ["new","1h"]' && h[1].points[0][1] == 9, `a target the answer lacks is asked for alone: ${m.asked.slice(3)}`);

	/* a firmware, or a session, from before it: rpc.js rejects the call, or an empty answer comes */
	for (const none of [ () => Promise.reject(new Error('Method not found')), () => Promise.resolve({}) ]) {
		m = load((method, a, b) => method == 'histories' ? none() : old(a, b));
		h = await all(m, '1h', [ 'a', 'b' ]);
		ok(m.asked.length == 3 && h[1].target == 'b' && h[1].points[0][1] == 9, `firmware without histories: ${m.asked}`);
	}

	/* a page that opens: the answer comes later */
	m = load(() => Promise.reject(Object.assign(new Error('not answered yet'), { late: true })));
	h = await Promise.all([ 'a', 'b' ].map((id) => m.history(id, '1h').catch((e) => e)));
	ok(m.asked.length == 1 && h.every((e) => e.late), `an answer on its way is waited for, not asked for in another way: ${m.asked}`);

	console.log(process.exitCode ? 'latency.js: failed' : 'latency.js: ok');
})();
