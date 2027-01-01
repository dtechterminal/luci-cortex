/*
 * The Flows page in Chromium, against the packages' own files, the real rpcd
 * plugin and the real recorder (bench/). What must be on the page is worked
 * out here from connections.tsv, not read from the page or its answers.
 *
 *   node browser.mjs <work dir> <chromium>		(browser.sh prepares both)
 *
 * Each test has its own server and its own tab; they run side by side.
 */
import { spawn } from 'node:child_process';
import { cpSync, readFileSync, appendFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { launch, sleep } from './bench/cdp.mjs';

const [ , , WORK, CHROMIUM ] = process.argv;
const BENCH = fileURLToPath(new URL('./bench/', import.meta.url));

/* -- what is true ---------------------------------------------------------- */

const LINES = readFileSync(join(BENCH, 'connections.tsv'), 'utf8').split('\n').filter((l) => l && l[0] != '#').map((l) => l.split('\t'));
const RANGES = readFileSync(join(BENCH, 'countries.csv'), 'utf8').trim().split('\n').map((l) => l.split(',')).filter((r) => !r[0].includes(':'));
const num = (a) => a.split('.').reduce((n, x) => n * 256 + +x, 0);
/* our side: the LAN, the router's own WAN address, the passthrough's address and prefix */
const own = (a) => /^192\.0\.2\.|^2001:db8:1:|^2001:db8:7b:1e:/.test(a) || a == '203.0.113.254' || a == '198.51.100.77';
const landOf = (a) => a.includes(':') ? 'US' : RANGES.filter((r) => num(r[0]) <= num(a)).sort((x, y) => num(y[0]) - num(x[0]))[0]?.[2];
const flow = (src, sport, dst, dport, o) => {
	const dir = own(src) ? own(dst) ? 'Internal' : 'Outgoing' : 'Incoming';
	return { src, sport, dst, dport, dir, land: dir == 'Internal' ? null : landOf(dir == 'Incoming' ? src : dst), ...o };
};
const LIVE = LINES.filter((l) => 'LD'.includes(l[0])).map((l) => flow(l[4], l[5], l[6], l[7]));
const PAST = LINES.filter((l) => 'LH'.includes(l[0])).map((l) => flow(l[4], l[5], l[6], l[7])).concat(LINES.filter((l) => l[0] == 'B').map((l) => {
	const w = (k) => new RegExp(`${k}=(\\S+)`).exec(l[2])[1];
	return flow(w('SRC'), w('SPT'), w('DST'), w('DPT'), { blocked: true });
}));
const tally = (list, key) => list.reduce((o, f) => { if (f[key]) o[f[key]] = (o[f[key]] || 0) + 1; return o; }, {});

/* -- the bench ------------------------------------------------------------- */

let browser, checks = 0, failed = 0;
const servers = [];

async function serve(name) {
	const dir = `${WORK}-${name}`;
	cpSync(WORK, dir, { recursive: true, verbatimSymlinks: true });
	const proc = spawn('python3', [ '-I', join(BENCH, 'serve.py'), dir ], { stdio: [ 'ignore', 'pipe', 'pipe' ] });
	const s = { proc, err: '' };
	servers.push(s);
	proc.stderr.on('data', (d) => s.err += d);
	const port = await new Promise((ok, no) => { proc.stdout.once('data', (d) => ok(+String(d))); proc.once('exit', () => no(new Error(s.err))); });
	s.url = `http://127.0.0.1:${port}`;
	s.set = (o) => fetch(s.url + '/bench', { method: 'POST', body: JSON.stringify(o) });
	return s;
}

const TABLE = '.u-fl-t tbody tr';
const count = (p) => p.eval((t) => document.querySelectorAll(t).length, TABLE);
/* every row: its key and the text of its cells by column */
const rows = (p) => p.eval((t) => [ ...document.querySelectorAll(t) ].map((r) => {
	const o = { key: r.dataset.key, flagSrc: !!r.querySelector('.u-fl-c-src_name .u-flag'), flagDst: !!r.querySelector('.u-fl-c-dst_name .u-flag') };
	for (const c of r.cells) o[c.className.match(/u-fl-c-(\w+)/)[1]] = c.textContent;
	return o;
}), TABLE);
const settled = (p) => p.until(() => !document.querySelector('.u-fl.busy') && document.querySelector('.u-fl-t'), 'an answer');
/* after(): what a click asks for has come and is drawn */
async function after(p, act, method) {
	const n = p.calls.length;
	await act();
	for (const end = Date.now() + 8000; !p.calls.slice(n).some((c) => c.method == (method || 'counts')); await sleep(30))
		if (Date.now() > end) throw new Error(`no ${method || 'counts'} call after the click`);
	await sleep(50);
	await settled(p);
	await sleep(150);
	return p.calls.slice(n);
}
const detail = (p) => p.eval(() => [ ...document.querySelectorAll('.u-pnl .u-psec, .u-pnl .u-card') ].reduce((o, c) => {
	const title = c.querySelector('.u-psec-h, button')?.textContent.trim() || '';
	c.querySelectorAll('.u-kv').forEach((kv) => o[`${title}/${kv.firstElementChild.textContent}`] = kv.lastElementChild.textContent.trim());
	return o;
}, {}));
const line = async (p, name) => { const d = await detail(p), k = Object.keys(d).find((k) => k.endsWith('/' + name)); return d[k]; };
const openGroup = async (p, title) => p.eval((title) => {
	const b = [ ...document.querySelectorAll('#u-side .u-fgrp button') ].find((b) => b.textContent.trim().startsWith(title) && b.hasAttribute('aria-expanded'));
	if (b.getAttribute('aria-expanded') != 'true') b.click();
}, title);
const group = (p, title) => p.eval((title) => {
	const g = [ ...document.querySelectorAll('#u-side .u-fgrp') ].find((g) => g.textContent.trim().startsWith(title));
	return Object.fromEntries([ ...g.querySelectorAll('.u-check') ].map((c) => { const m = /^(.*?)\s*(?:\((\d+)\))?$/s.exec(c.textContent.trim()); return [ m[1], +m[2] ]; }));
}, title);
const pick = async (p, title, label) => {
	await openGroup(p, title);
	return after(p, () => p.eval((title, label) => {
		const g = [ ...document.querySelectorAll('#u-side .u-fgrp') ].find((g) => g.textContent.trim().startsWith(title));
		[ ...g.querySelectorAll('.u-check') ].find((c) => c.textContent.trim().startsWith(label)).querySelector('input').click();
	}, title, label));
};
const key = (f) => `${f.src} ${f.sport} ${f.dst} ${f.dport}`;
const same = (a, b) => JSON.stringify([ ...a ].sort()) == JSON.stringify([ ...b ].sort());
const keys = (r) => r.map((x) => x.key.split(' ').slice(1, 5).join(' '));

/* test(name, view, what, options): what(p, is, server) */
const tests = [];
const test = (name, view, what, o = {}) => tests.push({ name, view, what, o });

async function run({ name, view, what, o }) {
	const t0 = Date.now(), say = [], is = (ok, text, got) => {
		checks++;
		if (!ok) { failed++; say.push(`    FAILED ${text}${got === undefined ? '' : `: ${JSON.stringify(got)}`}`); }
	};
	let p;
	try {
		const s = await serve(name.replace(/\W+/g, '-'));
		if (o.bench) await s.set(o.bench);
		p = await browser.page({ ...o.page, store: { 'cortex.ins.view': 'flows', 'cortex.ins.fview': view, ...o.store } });
		await p.goto(`${s.url}/cgi-bin/luci/admin/insights`);
		if (!o.raw) { await p.until((t) => document.querySelectorAll(t).length, 'rows', 15000, TABLE); await settled(p); await sleep(150); }
		await what(p, is, s);
		if (!o.fails) is(!p.errors.length, 'no error or warning in the console', p.errors);
		is(!p.outside.length, 'nothing asked outside this computer', p.outside);
		is(!/ 404 /.test(s.err), 'every file the page asks for is there', s.err);
		is(!/Error|no such argument/.test(s.err), 'the plugin takes every argument', s.err);
	}
	catch (e) { checks++; failed++; say.push(`    FAILED ${e.stack}`); if (p) await p.shot(`${WORK}-failed.png`).catch(() => {}); }
	console.log([ `  ${say.length ? 'FAILED' : 'ok'} ${name} (${((Date.now() - t0) / 1000).toFixed(1)} s)`, ...say ].join('\n'));
}

/* -- the tests ------------------------------------------------------------- */

test('live rows, counts and map', 'live', async (p, is) => {
	const r = await rows(p), lands = tally(LIVE, 'land');
	is(LIVE.length >= 30 && same(keys(r), LIVE.map(key)), 'Live shows every running connection', r.length);
	is(p.calls.some((c) => c.method == 'counts' && c.args.live === true), 'the counts are asked for Live');
	await openGroup(p, 'Country'); await openGroup(p, 'Direction'); await openGroup(p, 'Status');
	const c = await group(p, 'Country');
	is(c['United States'] == lands.US && c.Sweden == lands.SE && Object.values(c).reduce((a, b) => a + b, 0) == LIVE.length && c.Unknown == LIVE.filter((f) => !f.land).length,
		'Country counts those of Live', c);
	const d = await group(p, 'Direction'), dirs = tally(LIVE, 'dir');
	is([ 'Incoming', 'Outgoing', 'Internal' ].every((k) => d[k] == dirs[k] && d[k] > 0), 'Direction counts those of Live', d);

	const map = await p.eval(() => ({
		lands: document.querySelectorAll('.u-fl-map path[data-cc]').length, has: [ ...document.querySelectorAll('.u-fl-map .has') ].map((e) => e.dataset.cc),
		box: document.querySelector('.u-fl-map svg').getBoundingClientRect().toJSON(), view: document.querySelector('.u-fl-map svg').getAttribute('viewBox').split(' '),
		wide: [ ...document.querySelectorAll('.u-fl-map path[data-cc]') ].filter((e) => {
			/* a line across the world: one step of more than a third of it */
			const w = e.ownerSVGElement.viewBox.baseVal.width, n = Math.ceil(e.getTotalLength() / 4);
			for (let i = 0, was; i <= n; i++) { const q = e.getPointAtLength(i * 4); if (was && Math.abs(was.y - q.y) < .05 && Math.abs(q.x - was.x) < 4.01) e.run = (e.run || 0) + Math.abs(q.x - was.x); else e.run = 0; if (e.run > w / 3) return true; was = q; }
			return false;
		}).map((e) => e.dataset.cc),
		credit: [ ...document.querySelector('.u-fl-map').children ].filter((e) => e.localName != 'svg').map((e) => e.textContent).join(), bars: document.querySelectorAll('.u-fl-map li, .u-fl-map .u-bar, .u-fl-map button').length,
		shade: [ 'US', 'SE', 'BR' ].map((c) => +getComputedStyle(document.querySelector(`.u-fl-map [data-cc="${c}"]`)).fillOpacity), ant: !!document.querySelector('.u-fl-map [data-cc="AQ"]')
	}));
	is(map.lands > 170 && !map.ant, 'the map has all countries, without Antarctica', map.lands);
	is(!map.wide.length, 'no line runs across the map', map.wide);
	is(Math.abs(map.box.width / map.box.height - map.view[2] / map.view[3]) < .02, 'the map keeps its proportions', map.box);
	is(same(map.has, Object.keys(lands)), 'the map colours the countries of the rows', map.has);
	is(map.shade[0] == 1 && map.shade[1] < 1 && map.shade[1] > map.shade[2], 'more flows, darker', map.shade);
	is(map.credit == 'IP Geolocation by DB-IP' && !map.bars, 'under the map only the DB-IP credit', map.credit);

	/* a click into Sweden, in the middle of its path */
	const calls = await after(p, async () => {
		const at = await p.eval(() => { const e = document.querySelector('.u-fl-map [data-cc="SE"]'), b = e.getBoundingClientRect();
			for (let y = b.top; y < b.bottom; y++) for (let x = b.left; x < b.right; x++) if (document.elementFromPoint(x, y)?.closest('[data-cc]') == e && document.elementFromPoint(x + 1, y + 1)?.closest('[data-cc]') == e) return [ x + 1, y + 1 ]; });
		await p.clickAt(...at);
	});
	is(calls.some((c) => c.method == 'live' && c.args.country == 'SE') && !calls.some((c) => c.method == 'query'), 'a click on a country asks Live for it', calls);
	is(lands.SE > 0 && same(keys(await rows(p)), LIVE.filter((f) => f.land == 'SE').map(key)), 'and shows its flows only', await count(p));
	is((await group(p, 'Country')).Sweden == lands.SE, 'the Country group has it ticked', await group(p, 'Country'));
	await after(p, () => p.click('.u-side-links button, .u-side-links a', 'Clear Filters'));
	is(await count(p) == LIVE.length, 'Clear Filters brings all rows back', await count(p));
});

test('filter icons', 'history', async (p, is) => {
	const h = await p.eval(() => [ ...document.querySelectorAll('.u-fl-t th') ].map((th) => {
		const b = th.querySelector('.u-fl-f'), r = b?.getBoundingClientRect(), s = b && getComputedStyle(b.querySelector('.cx-icon'));
		return { title: th.textContent, ok: !!b && r.width >= 14 && +s.opacity == 1 && s.visibility == 'visible' && document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2).closest('.u-fl-f') == b };
	}));
	is(h.length == 5 && h.every((x) => x.ok), 'every column has its filter icon on show', h);
	for (const [ id, calls ] of [ [ 'status', 'status' ], [ 'source', 'src' ], [ 'destination', 'dst' ], [ 'service', 'ports' ], [ 'time', 'since' ] ]) {
		await p.click(`[data-filter="${id}"]`);
		const label = await p.until(() => document.querySelector('.u-fl-menu .u-check')?.textContent, `${id}'s values`);
		const c = await after(p, () => p.click('.u-fl-menu .u-check input'));
		is(c.some((x) => x.method == 'query' && x.args[calls]), `${id}: the recorder filters (${label})`, c.map((x) => x.args));
		const n = /\((\d+)\)$/.exec(label)?.[1];
		if (n) is((await p.eval(() => document.querySelector('.u-fl-more').textContent)).includes(n), `${id}: as many rows as its count (${label})`, await p.eval(() => document.querySelector('.u-fl-more').textContent));
		await p.clickAt(900, 20);
		await after(p, () => p.click('.u-side-links button, .u-side-links a', 'Clear Filters'));
	}
});

for (const view of [ 'live', 'history' ])
	test(`direction in ${view}`, view, async (p, is) => {
		const all = view == 'live' ? LIVE : PAST;
		let sum = 0;
		for (const dir of [ 'Incoming', 'Outgoing', 'Internal' ]) {
			await pick(p, 'Direction', dir);
			/* History comes a page at a time */
			for (let n = -1; n != (n = await count(p));) { await p.eval(() => scrollTo(0, 1e6)); await sleep(700); }
			const r = await rows(p), want = all.filter((f) => f.dir == dir);
			sum += r.length;
			is(want.length > 0 && same(keys(r), want.map(key)), `the ${dir} filter shows the ${dir} flows`, [ r.length, want.length ]);
			is(r.every((x) => x.direction == dir), 'and their Direction says so', r.find((x) => x.direction != dir));
			/* the far side carries the flag, and no other */
			is(r.every((x) => x.flagSrc == (dir == 'Incoming') && x.flagDst == (dir == 'Outgoing')), `${dir}: the flag is on the far side`, r.find((x) => x.flagSrc != (dir == 'Incoming')));
			await p.eval(() => scrollTo(0, 0));
			await sleep(100);
			await p.click(`${TABLE}:nth-child(1)`);
			await p.until(() => document.querySelector('.u-pnl .u-kv'), 'the panel');
			is(await line(p, 'Direction') == dir, `${dir}: the panel's Direction line agrees`, await line(p, 'Direction'));
			/* the passthrough gateway's flows, both ways */
			if (dir != 'Internal') is(r.some((x) => (dir == 'Incoming' ? x.dst_name : x.src_name) == 'Ubiquiti 4e:12'), `${dir}: with the router behind the passthrough port, by name`, r.map((x) => [ x.src_name, x.dst_name ]));
			await p.eval(() => document.querySelector('.u-pnl button[aria-label="Close"], .u-pnl .u-pnl-x')?.click());
			await pick(p, 'Direction', dir);
		}
		is(sum == all.length, 'the three directions are all flows', [ sum, all.length ]);
	}, { store: { 'cortex.cols.flows': [ 'direction', 'bytes', 'start' ] } });

test('incoming flow', 'live', async (p, is) => {
	const f = LIVE.find((f) => f.src == '203.0.113.99'), at = (await rows(p)).findIndex((r) => r.key.includes(` ${f.sport} `)) + 1;
	await p.click(`${TABLE}:nth-child(${at})`);
	await p.until(() => document.querySelector('.u-pnl .u-kv'), 'the panel');
	const d = await detail(p), v = (k) => d[Object.keys(d).find((x) => x.endsWith('/' + k))];
	is(!Object.keys(d).some((k) => /Data|Byte/.test(k)), 'no amount of data is claimed', d);
	is(v('Direction') == 'Incoming', 'Direction', d);
	is(d['Source/Country'] == 'Netherlands' && !d['Destination/Country'], 'the country is the source\'s', d);
	is(v('Incoming Network / Interface') == 'WAN' && v('Outgoing Network / Interface') == 'ptlan', 'the networks: in by the WAN, out by the passthrough\'s port', d);
});

/* DNS said ui.com for that address; this connection asked for another site there */
test('name from the connection', 'live', async (p, is) => {
	const r = (await rows(p)).filter((x) => x.key.includes(' 198.51.100.11 '));
	is(r.length == 1 && r[0].dst_name.includes('store.ui.com'), 'the name it asks for (TLS) goes before the one from DNS', r);
});

test('filters stay in Live', 'live', async (p, is) => {
	let calls = await pick(p, 'Source', 'WorkLaptop');
	const mine = LIVE.filter((f) => [ '192.0.2.10', '2001:db8:1::10' ].includes(f.src));
	is(calls.some((c) => c.method == 'live' && c.args.src) && !calls.some((c) => c.method == 'query'), 'a filter in Live asks live', calls);
	is(same(keys(await rows(p)), mine.map(key)), 'and shows that device\'s connections, by all its addresses', await count(p));
	await p.click('#u-side .u-ins-tabs button, #u-side .u-cap button', 'Activity');
	await p.until(() => document.querySelector('.u-fl').hidden, 'Activity');
	calls = await after(p, () => p.click('#u-side .u-cap button', 'Flows'));
	is(calls.some((c) => c.method == 'live' && c.args.src) && !calls.some((c) => c.method == 'query'), 'back from Activity: still live, still filtered', calls);
	is(same(keys(await rows(p)), mine.map(key)), 'with the same rows', await count(p));
	await after(p, () => p.click('.u-side-links button, .u-side-links a', 'Clear Filters'));
	await p.click('#u-side .u-search input');
	calls = await after(p, () => p.type('graph.micro'));
	is(calls.some((c) => c.method == 'live' && c.args.search == 'graph.micro') && !calls.some((c) => c.method == 'query'), 'the search in Live asks live', calls);
	const r = await rows(p);
	is(r.length == LIVE.filter((f) => f.dst == '203.0.113.66').length && r.every((x) => x.dst_name.includes('graph.microsoft.com')), 'and finds the host', r);
});

test('timer', 'live', async (p, is) => {
	const lives = () => p.calls.filter((c) => c.method == 'live').length;
	await p.click('#u-side .u-cap button', 'Activity');
	await sleep(200);
	const n = lives();
	await sleep(11000);
	is(lives() == n, 'no live call while Activity is on show', lives() - n);
	await after(p, () => p.click('#u-side .u-cap button', 'Flows'));
	is(lives() == n + 1, 'on the way back it asks at once, once', lives() - n);
});

/* an answer that takes longer than the interval */
test('slow answers', 'live', async (p, is, s) => {
	const lives = () => p.calls.filter((c) => c.method == 'live').length, n = lives() - 1;
	await s.set({ slow: { live: 11500 } });
	const t = Date.now();
	while (lives() < n + 2 && Date.now() - t < 12000) await sleep(50);
	is(lives() == n + 2, 'and goes on every 10 seconds', lives() - n);
	await sleep(10800);
	is(lives() == n + 2, 'no second live call while one is on its way', lives() - n);
});

test('the newest filter wins', 'history', async (p, is, s) => {
	await openGroup(p, 'Country');
	const tick = (label) => p.eval((label) => [ ...document.querySelectorAll('#u-side .u-fgrp .u-check') ].find((c) => c.textContent.trim().startsWith(label)).querySelector('input').click(), label);
	await s.set({ slow: { query: 2500 } });
	await tick('Sweden');
	await sleep(300);
	await s.set({ slow: { query: 0 } });
	await tick('Sweden');
	await tick('Brazil');
	await settled(p);
	await sleep(3000);
	const r = await rows(p), want = PAST.filter((f) => f.land == 'BR');
	is(want.length > 0 && want.length != PAST.filter((f) => f.land == 'SE').length, 'the two filters differ');
	is(same(keys(r), want.map(key)), 'the late answer to the old filter is dropped', [ r.length, want.length ]);
});

test('the open panel', 'live', async (p, is, s) => {
	const f = LIVE.find((f) => f.dst == '203.0.113.66');
	const at = (await rows(p)).findIndex((r) => r.key.includes(` ${f.sport} `)) + 1;
	await p.click(`${TABLE}:nth-child(${at})`);
	await p.until(() => document.querySelector('.u-pnl .u-kv'), 'the panel');
	const sel = () => p.eval(() => document.querySelector('.u-fl-t tr.sel')?.dataset.key);
	const refresh = () => after(p, () => p.click('.u-fl-refresh'));
	is((await sel()).includes(key(f)), 'its row is marked', await sel());

	const look = await p.eval(() => {
		const pnl = document.querySelector('.u-pnl').getBoundingClientRect().left, text = (td) => { const r = document.createRange(); r.selectNodeContents(td); return r.getBoundingClientRect(); };
		const trs = [ ...document.querySelectorAll('.u-fl-t tbody tr') ];
		return { pnl, right: Math.max(...trs.map((r) => text(r.querySelector('.u-fl-c-service')).right)), sel: getComputedStyle(document.querySelector('.u-fl-t tr.sel td')).backgroundColor,
			line: getComputedStyle(trs[0].cells[0]).borderBottomWidth, h: trs[1].getBoundingClientRect().height,
			off: Math.max(...trs.slice(0, 20).map((r) => Math.abs(text(r.cells[0]).bottom - text(r.querySelector('.u-fl-c-service')).bottom))) };
	});
	is(look.right < look.pnl, 'Service can be read beside the panel', look);
	is(/^rgba\(\d+, \d+, 255, 0\.1\)$/.test(look.sel) , 'the marked row is light blue', look);
	is(look.h == 24 && look.line == '1px' && look.off < .6, 'rows of 24 px with a line between, all text at one height', look);

	await s.set({ hide: String(LIVE[0].sport), reverse: true });
	await refresh();
	is(await count(p) == LIVE.length - 1, 'another connection ended', await count(p));
	is((await sel()).includes(key(f)) && await line(p, 'Service') == 'HTTPS', 'the panel stays with its connection', await sel());
	await s.set({ hide: String(f.sport) });
	await refresh();
	is(!(await sel()) && (await p.eval(() => document.querySelector('.u-pnl').textContent)).includes('This connection has ended.'), 'and says when it has ended');
});

test('recorder states', 'live', async (p, is, s) => {
	const note = () => p.eval(() => { const n = document.querySelector('.u-fl-state'); return n && !n.hidden ? n.textContent : ''; });
	await p.until(() => document.querySelector('.u-fl-seg'), 'the filters');
	await sleep(500);
	is(await note() == '', 'nothing about the recorder before it has answered', await note());
	await p.until((t) => document.querySelectorAll(t).length, 'rows', 8000, TABLE);
	is(await note() == '', 'nor when all is well', await note());
	await s.set({ slow: {}, fail: [ 'status' ] });
	await after(p, () => p.click('.u-fl-refresh'));
	is(/could not be read/.test(await note()), 'an unread state says so', await note());
	await s.set({ fail: [ 'live', 'counts', 'status' ] });
	await after(p, () => p.click('.u-fl-refresh'));
	is(/did not answer/.test(await p.eval(() => document.querySelector('.u-fl').textContent)), 'no answer says so');
	await s.set({ fail: [] });
	await openGroup(p, 'Recording');
	await p.until(() => document.querySelector('input[name="fl-mode"]'), 'the modes', 12000);
	const modes = await p.eval(() => [ ...document.querySelectorAll('input[name="fl-mode"]') ].map((i) => i.parentNode.textContent + (i.checked ? '*' : '')));
	is(same(modes, [ 'Off', 'Blocked Only', 'All Traffic*' ]), 'the three recording modes', modes);
	await p.eval(() => [ ...document.querySelectorAll('input[name="fl-mode"]') ].find((i) => i.parentNode.textContent == 'Off').click());
	await p.until(() => /Recording is off/.test(document.querySelector('.u-fl-state').textContent), 'off');
	is(p.calls.some((c) => c.method == 'set_mode' && c.args.mode == 'off') && /Recording Off/.test(await p.eval(() => document.querySelector('.u-fl').textContent)), 'Off is set and shown');
}, { bench: { slow: { status: 1500 } }, raw: true, fails: true });

test('names are text', 'live', async (p, is) => {
	const r = await rows(p);
	is(r.some((x) => x.src_name.includes('<script>window.hacked=1</script>')), 'the device\'s name is shown as it is');
	await openGroup(p, 'Source');
	await p.click(`${TABLE}:nth-child(${r.findIndex((x) => x.src_name.includes('<script>')) + 1})`);
	await p.until(() => document.querySelector('.u-pnl .u-kv'), 'the panel');
	await p.click('[data-filter="source"]').catch(() => {});
	is(await p.eval(() => window.hacked === undefined && !document.querySelector('.u-fl script, .u-pnl script, #u-side script, .u-fl-menu script')), 'and never run');
});

test('no start known', 'live', async (p, is) => {
	const r = await rows(p);
	is(r.length == LIVE.length && r.every((x) => !('start' in x)), 'without one known start there is no Time column', Object.keys(r[0]));
	await p.click(`${TABLE}:nth-child(3)`);
	const t = await p.until(() => document.querySelector('.u-pnl-title')?.textContent, 'the panel\'s title');
	is(/^Seen \d\d:\d\d:\d\d$/.test(t), 'the panel says when it was seen', t);
}, { bench: { nostart: true } });

test('more than a page', 'live', async (p, is, s) => {
	const more = () => p.eval(() => document.querySelector('.u-fl-more').textContent), all = LIVE.length + 900;
	is(await count(p) == 500 && await more() == `500 of ${all}`, 'says how many of how many', await more());
	await p.eval(() => scrollTo(0, 1e6));
	await p.until((n) => document.querySelectorAll('.u-fl-t tbody tr').length == n, 'the other rows', 8000, all);
	is(new Set((await rows(p)).map((r) => r.key)).size == all, 'the rest comes on scrolling, no row twice');
	const head = await p.eval(() => document.querySelector('.u-fl-t th').getBoundingClientRect().top);
	is(head >= 49 && head <= 51, 'the titles stay in place', head);
	/* Download: this view, its filters, every row */
	await p.eval(() => { const was = URL.createObjectURL; URL.createObjectURL = (b) => { b.text().then((t) => window.csv = t); return was.call(URL, b); }; });
	await p.click('.u-side-links button, .u-side-links a', 'Download');
	const csv = (await p.until(() => window.csv, 'the file')).trim().split('\n');
	is(csv.length == all + 1 && csv[1].includes('Active'), 'Download has every row of Live', [ csv.length, csv[0] ]);
}, { bench: { extra: 900 } });

test('phone', 'live', async (p, is) => {
	const look = () => p.eval(() => ({ wide: document.documentElement.scrollWidth, table: document.querySelector('.u-fl-t').getBoundingClientRect().toJSON(), side: document.querySelector('#u-side').getBoundingClientRect().toJSON(),
		heads: [ ...document.querySelectorAll('.u-fl-t th') ].filter((e) => e.offsetWidth).map((e) => { const s = e.querySelector('.u-fl-h > span'); return s.textContent + (s.scrollWidth > s.clientWidth ? '...' : ''); }) }));
	const a = await look();
	is(a.wide == 390 && a.side.right <= 0, 'no sideways scrolling, no filters in the way', a);
	is(same(a.heads, [ 'Status', 'Source', 'Destination' ]), 'Status, Source and Destination', a.heads);
	const cut = await p.eval(() => [ ...document.querySelectorAll('.u-fl-c-dst_name .u-fl-side > span:last-child') ].filter((e) => e.scrollWidth > e.clientWidth).map((e) => getComputedStyle(e).textOverflow + e.getBoundingClientRect().right));
	is(cut.length > 3 && cut.every((c) => c.startsWith('ellipsis') && +c.slice(8) <= 390), 'long names end in "..."', cut);
	await p.click('.u-fl-filters');
	await sleep(400);
	const b = await look();
	is(b.side.left == 0 && b.side.width >= 280 && b.table.width == a.table.width, 'the filters open over the page', b);
	is(await p.eval(() => document.elementFromPoint(150, 400).closest('#u-side') && document.elementFromPoint(360, 400).id == 'u-scrim'), 'with the page dimmed behind');
	await pick(p, 'Country', 'Sweden');
	await p.clickAt(370, 500);
	await sleep(400);
	const c = await look();
	is(c.side.right <= 0 && await count(p) == LIVE.filter((f) => f.land == 'SE').length, 'a tap beside them closes them; the filter stays', c);
	await p.click(`${TABLE}:nth-child(1)`);
	await p.until(() => document.querySelector('.u-pnl .u-kv'), 'the panel');
	await sleep(300);
	is((await p.eval(() => document.querySelector('.u-pnl').getBoundingClientRect().width)) == 390, 'a flow opens over the whole screen');
}, { page: { width: 390, height: 844, phone: true } });

test('digits', 'history', async (p, is) => {
	await p.click(`${TABLE}:nth-child(2)`);
	await p.until(() => document.querySelector('.u-pnl .u-kv'), 'the panel');
	const odd = await p.eval(() => [ ...document.querySelectorAll('.u-fl *, #u-side *, .u-pnl *') ].filter((e) => [ ...e.childNodes ].some((n) => n.nodeType == 3 && n.data.includes('0')) && !/slashed-zero/.test(getComputedStyle(e).fontVariantNumeric)).map((e) => `${e.className} ${e.textContent}`));
	is(!odd.length, 'all zeros are drawn alike', odd.slice(0, 5));
});

/* -- run ------------------------------------------------------------------- */

const only = process.env.ONLY;
browser = await launch(CHROMIUM);
try { await Promise.all(tests.filter((t) => !only || t.name.includes(only)).map(run)); }
finally { servers.forEach((s) => s.proc.kill()); await browser.close(); }
console.log(`Flows page in the browser: ${checks - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
