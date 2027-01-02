// The Logs page with a log kept on the flash (g2425g-logs), and without one; no network.
'use strict';
const assert = require('assert').strict;
const read = (n) => require('fs').readFileSync(process.argv[n], 'utf8');
const ui = read(2), from = ui.indexOf('const LOG_LINE'), to = ui.indexOf('const Timeline');
const { parseLog, joinLog } = new Function(`${ui.slice(from, to)}; return { parseLog, joinLog };`)();
const line = (n) => `Thu Dec 31 10:${String(n).padStart(2, '0')}:00 2026 daemon.info x: line ${n}\n`;
const lines = (a, b) => Array.from({ length: b - a }, (_, i) => line(a + i)).join('');

/* logread begins inside the kept log, and either may be read first */
assert.equal(joinLog(lines(0, 20), lines(10, 20)), lines(0, 20));
assert.equal(joinLog(lines(0, 20), lines(10, 25)), lines(0, 25));
assert.equal(joinLog(lines(0, 25), lines(10, 25)), lines(0, 25));
/* the same line again and again: two lines together tell where */
const same = line(1).repeat(3) + lines(2, 6);
assert.equal(joinLog(lines(0, 1) + same, same.slice(line(1).length * 2)), lines(0, 1) + same);
/* nothing in common, or nothing at all */
assert.equal(joinLog(lines(0, 3), lines(5, 8)), lines(0, 3) + lines(5, 8));
assert.equal(joinLog(lines(0, 3), ''), lines(0, 3));

const view = new Function('view', 'dom', 'fs', 'ui', 'data', 'cui', '_', 'L', 'E', 'ev', read(3));
const page = (answer) => {
	const asked = [];
	const v = view({ extend: (o) => o }, {}, { exec_direct: (c, a) => { asked.push([ c, ...(a || []) ].join(' ')); return answer(c, a); } }, {}, { plainText: String, SPAN: { '1d': 86400 } }, { parseLog, joinLog }, (s) => s,
		{ resolveDefault: (p, d) => Promise.resolve(p).catch(() => d) }, () => ({}), { of: (e) => ({ text: e.msg }) });

	return Object.assign(v, { asked, draw() { this.drawn = (this.drawn || 0) + 1; }, text: '', rows: [], days: 1, kept: 0 });
};
const wait = () => new Promise((r) => setTimeout(r, 5));

(async () => {
	let live = lines(10, 20);
	let p = page((c) => Promise.resolve(c == '/sbin/logread' ? live : lines(0, 20)));
	await p.refresh();
	assert.equal(p.rows.length, 10);
	p.older(); await wait();
	assert.equal(p.rows.length, 20);
	assert.equal(p.rows[0].text, 'line 19');
	/* logread forgets, the page does not; nor is anything there twice */
	live = lines(15, 30); await p.refresh();
	assert.equal(p.rows.length, 30);
	/* a longer window asks again, a shorter one does not */
	p.days = 7; p.older(); await wait();
	p.days = 1; p.older(); await wait();
	assert.deepEqual(p.asked.filter((c) => c != '/sbin/logread'), [ '/usr/sbin/g2425g-logs read 1', '/usr/sbin/g2425g-logs read 7' ]);

	/* older firmware: asked once, the page as before */
	live = lines(10, 20);
	p = page((c) => c == '/sbin/logread' ? Promise.resolve(live) : Promise.reject(new Error('no')));
	await p.refresh(); p.older(); await wait(); p.days = 7; p.older(); await wait();
	assert.equal(p.asked.length, 2);
	live = lines(15, 25); await p.refresh();
	assert.equal(p.rows.length, 10);
	console.log('logs.js: ok');
})().catch((e) => { console.error(e); process.exit(1); });
