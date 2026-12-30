// Host test of history() in cortex/latency.js: what a page asks for in one go
// is one call for all targets, and the old call only for a firmware without
// the new one or for a target the answer lacks.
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

	ok(m.asked.join() == 'histories [["1h","24h"]]', `one call for all: ${m.asked}`);
	ok(JSON.stringify(h[0]) == '{"target":"a","range":"1h","points":[[100,5,4,6,0],[160,null,null,null,100]]}' && d[1].points[0][1] == 7, 'the points of each target');
	await all(m, '1h', [ 'a' ]);
	ok(m.asked.length == 2, 'the next time asks again');
	h = await all(m, '1h', [ 'a', 'new' ]);
	ok(m.asked.slice(2).join() == 'histories [["1h"]],history ["new","1h"]' && h[1].points[0][1] == 9, `a target the answer lacks is asked for alone: ${m.asked.slice(2)}`);

	/* a firmware, or a session, from before it: rpc.js rejects the call, or an empty answer comes */
	for (const none of [ () => Promise.reject(new Error('Method not found')), () => Promise.resolve({}) ]) {
		m = load((method, a, b) => method == 'histories' ? none() : old(a, b));
		h = await all(m, '1h', [ 'a', 'b' ]);
		ok(m.asked.length == 3 && h[1].target == 'b' && h[1].points[0][1] == 9, `firmware without histories: ${m.asked}`);
	}

	console.log(process.exitCode ? 'latency.js: failed' : 'latency.js: ok');
})();
