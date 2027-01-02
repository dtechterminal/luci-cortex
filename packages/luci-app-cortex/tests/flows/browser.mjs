/*
 * The Flows page in Chromium, against the packages' own files, the real rpcd
 * plugin and the real recorder (bench/). What must be on the page is worked
 * out here from connections.tsv, not read from the page or its answers.
 *
 *   node browser.mjs <work dir> <chromium>		(browser.sh prepares both)
 *
 * Each test has its own server and its own tab; they run side by side, some at a time.
 */
import { spawn } from 'node:child_process';
import { cpSync, readFileSync, appendFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { availableParallelism } from 'node:os';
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
const settled = async (p) => {
	for (const end = Date.now() + 15000; p.waits.size; await sleep(20))
		if (Date.now() > end) throw new Error('no answer');
	await p.until(() => !document.querySelector('.u-fl.busy') && document.querySelector('.u-fl-t'), 'an answer');
};
/* after(): what a click asks for has come and is drawn */
async function after(p, act, method) {
	const n = p.calls.length, found = (c) => method ? c.method == method : c.args.counts;
	await act();
	for (const end = Date.now() + 8000; !p.calls.slice(n).some(found); await sleep(30))
		if (Date.now() > end) throw new Error(`no ${method || 'question'} after the click`);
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
	return Object.fromEntries([ ...g.querySelectorAll('.u-fb-list .u-check') ].map((c) => { const m = /^(.*?)\s*(?:\((\d+)\))?$/s.exec(c.textContent.trim()); return [ m[1], +m[2] ]; }));
}, title);
const pick = async (p, title, label) => {
	await openGroup(p, title);
	/* a list loads its values when it is opened */
	await p.until((title, label) => [ ...([ ...document.querySelectorAll('#u-side .u-fgrp') ].find((g) => g.textContent.trim().startsWith(title))?.querySelectorAll('.u-fb-list .u-check, .u-fb-mode .u-check') || []) ].some((c) => c.textContent.trim().startsWith(label)), `${label} in ${title}`, 5000, title, label);
	return after(p, () => p.eval((title, label) => {
		const g = [ ...document.querySelectorAll('#u-side .u-fgrp') ].find((g) => g.textContent.trim().startsWith(title));
		[ ...g.querySelectorAll('.u-fb-list .u-check, .u-fb-mode .u-check') ].find((c) => c.textContent.trim().startsWith(label)).querySelector('input').click();
	}, title, label));
};
/* one of the three buttons */
const way = (p, dir) => after(p, () => p.click(`.u-fl-dirs [aria-label="${dir}"]`));
/* the cards: { title: [ [ label, text ] ] } */
const cards = (p) => p.eval(() => Object.fromEntries([ ...document.querySelectorAll('.u-fl-cards:not([hidden]) .u-fl-card') ].map((c) =>
	[ c.getAttribute('aria-label'), [ ...c.querySelectorAll('.u-fl-line') ].map((l) => [ l.firstElementChild.textContent.trim(), l.lastElementChild.textContent ]) ])));
const clear = (p) => after(p, () => p.click('.u-side-links button, .u-side-links a', 'Clear Filters'));
const more = (p) => p.eval(() => document.querySelector('.u-fl-more').textContent);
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
		await p.goto(`${s.url}/cgi-bin/luci/admin/${o.path || 'insights'}`);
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
	is(p.calls.length == 1 && p.calls[0].method == 'live' && p.calls[0].args.counts > 0, 'one question brings the rows and their counts');
	await after(p, () => openGroup(p, 'Destination Region'));
	const c = await group(p, 'Destination Region'), out = tally(LIVE.filter((f) => f.dir == 'Outgoing'), 'land');
	is(c['United States'] == out.US && c.Sweden == out.SE && Object.values(c).reduce((a, b) => a + b, 0) == LIVE.filter((f) => f.dir == 'Outgoing').length,
		'Destination Region counts those of Live', c);
	is(!(await p.eval(() => document.querySelector('.u-fl-cards').offsetHeight)), 'no cards in Live, as the list is what runs now');

	const map = await p.eval(() => ({
		lands: document.querySelectorAll('.u-fl-map path[data-cc]').length, has: [ ...document.querySelectorAll('.u-fl-map .has') ].map((e) => e.dataset.cc),
		box: document.querySelector('.u-fl-map svg').getBoundingClientRect().toJSON(), view: document.querySelector('.u-fl-map svg').getAttribute('viewBox').split(' '),
		wide: [ ...document.querySelectorAll('.u-fl-map path[data-cc]') ].filter((e) => {
			/* a line across the world: one step of more than a third of it */
			const w = e.ownerSVGElement.viewBox.baseVal.width, n = Math.ceil(e.getTotalLength() / 4);
			for (let i = 0, was; i <= n; i++) { const q = e.getPointAtLength(i * 4); if (was && Math.abs(was.y - q.y) < .05 && Math.abs(q.x - was.x) < 4.01) e.run = (e.run || 0) + Math.abs(q.x - was.x); else e.run = 0; if (e.run > w / 3) return true; was = q; }
			return false;
		}).map((e) => e.dataset.cc),
		credit: [ ...document.querySelector('.u-fl-map').children ].filter((e) => e.localName != 'svg' && e.textContent).map((e) => e.textContent).join(), bars: document.querySelectorAll('.u-fl-map li, .u-fl-map .u-bar, .u-fl-map button').length,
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
	is((await p.eval(() => document.querySelector('.u-fl-land').textContent)) == 'Sweden', 'and the map says which one');
	await after(p, () => p.click('.u-fl-land'));
	is(await count(p) == LIVE.length, 'a click there takes it back', await count(p));
	await pick(p, 'Destination Region', 'Sweden');
	is(await count(p) == out.SE, 'the list does the same for destinations', await count(p));
	await clear(p);
	is(await count(p) == LIVE.length, 'Clear Filters brings all rows back', await count(p));
});

test('filter icons', 'history', async (p, is) => {
	const h = await p.eval(() => [ ...document.querySelectorAll('.u-fl-t th') ].map((th) => {
		const b = th.querySelector('.u-fl-f'), r = b?.getBoundingClientRect(), s = b && getComputedStyle(b.querySelector('.cx-icon'));
		return { title: th.textContent, ok: !!b && r.width >= 14 && +s.opacity == 1 && s.visibility == 'visible' && document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2).closest('.u-fl-f') == b };
	}));
	is(same(h.map((x) => x.title), [ 'Source', 'Destination', 'Service', 'Application', 'Dir.', 'In', 'Out', 'Action', 'Date / Time' ]), 'the columns', h.map((x) => x.title));
	is(h.every((x) => x.ok || x.title == 'Date / Time'), 'every column but the time has its filter icon on show', h);
	for (const [ id, arg ] of [ [ 'source', 'src_device' ], [ 'destination', 'dst' ], [ 'service', 'services' ], [ 'application', 'app' ], [ 'direction', 'direction' ], [ 'src_net', 'src_net' ], [ 'dst_net', 'dst_net' ], [ 'status', 'status' ] ]) {
		await p.click(`[data-filter="${id}"]`);
		const at = '.u-fl-menu .u-fb-list .u-check, .u-fl-menu > .u-check';
		const label = await p.until((at) => document.querySelector(at)?.textContent, `${id}'s values`, 5000, at);
		const c = await after(p, () => p.eval((at) => document.querySelector(at).querySelector('input').click(), at));
		is(c.some((x) => x.method == 'query' && x.args[arg]), `${id}: the recorder filters (${label})`, c.map((x) => x.args));
		const n = /\((\d+)\)$/.exec(label)?.[1];
		if (n) is((await more(p)).endsWith(` of ${n} Flows`), `${id}: as many rows as its count (${label})`, await more(p));
		await p.clickAt(900, 20);
		await clear(p);
	}
});

test('pictures of applications and devices', 'history', async (p, is) => {
	await p.until(() => [ ...document.querySelectorAll('.u-fl-t tbody use') ].some((u) => u.getBoundingClientRect().width > 8), 'an icon that is drawn');
	const r = await p.eval(() => {
		const col = [ ...document.querySelectorAll('.u-fl-t th') ].findIndex((th) => th.textContent == 'Application');
		const row = [ ...document.querySelectorAll('.u-fl-t tbody tr') ].map((tr) => tr.cells[col]).filter((c) => c?.querySelector('.u-fl-side'));
		const pic = (e) => e.querySelector('.u-appi use')?.getAttribute('href').split('#')[1] ?? (e.querySelector('.u-appi.letter') ? 'letter' : null);
		const card = [ ...document.querySelectorAll('.u-fl-card') ].find((c) => c.textContent.startsWith('Top Apps'));
		return { rows: row.map((c) => [ c.textContent, pic(c) ]), card: [ ...card.querySelectorAll('.u-fl-line') ].map(pic), youtube: row.filter((c) => c.textContent == 'YouTube').map(pic),
			devices: [ ...document.querySelectorAll('.u-fl-t tbody tr') ].filter((tr) => tr.cells.length > 2 && !tr.querySelector('.u-fl-side :is(img, .cx-icon, svg)')).length };
	});
	is(r.rows.length > 5 && r.rows.every(([ , i ]) => i), 'every application has a picture', r.rows.filter(([ , i ]) => !i));
	is(r.youtube.length && r.youtube.every((i) => i == 'a-youtube'), 'YouTube its own', r.youtube);
	is(r.card.length == 5 && r.card.every(Boolean), 'and those of Top Apps', r.card);
	is(!r.devices, 'every row has the picture of its device', r.devices);
	if (process.env.SHOT) await p.shot(process.env.SHOT);
});

test('cards', 'history', async (p, is, s) => {
	const c = await cards(p), blocked = PAST.filter((f) => f.blocked).length;
	is(same(Object.keys(c), [ 'Flow Summary', 'Top Destinations', 'Top Clients', 'Top Apps' ]), 'four cards', Object.keys(c));
	const sum = Object.fromEntries(c['Flow Summary']);
	is(sum.Total == PAST.length && sum.Blocked.startsWith(`${blocked} (`) && sum.Allowed.startsWith(`${PAST.length - blocked} (`), 'the summary is what was recorded', sum);
	is(/^\d+h \d+m$/.test(sum['Time Covered']), 'and says how long that is', sum['Time Covered']);
	const mine = PAST.filter((f) => [ '192.0.2.10', '2001:db8:1::10' ].includes(f.src)).length;
	is(c['Top Clients'][0][0] == 'WorkLaptop' && c['Top Clients'][0][1] == mine, 'a device counts with all its addresses', [ c['Top Clients'], mine ]);
	is([ 'Top Destinations', 'Top Clients', 'Top Apps' ].every((k) => c[k].length == 5 && c[k].every((l, i) => !i || +l[1] <= +c[k][i - 1][1])), 'five lines each, the most first', c);

	await p.click('.u-fl-card [data-card="site"]');
	await p.until(() => document.querySelectorAll('.u-pnl .u-fl-line').length > 5, 'See More');
	is(/^By number of flows\. Showing \d+ records\.$/.test(await p.eval(() => document.querySelector('.u-pnl .u-fl-note').textContent)), 'See More has more of them');
	await p.click('.u-pnl .u-pnl-x');

	/* the cards follow the filters, and leave out what an own filter leaves out */
	await pick(p, 'Application', 'YouTube');
	let d = await cards(p);
	is(same(d['Top Apps'].map((l) => l[0]), [ 'YouTube' ]) && Object.fromEntries(d['Flow Summary']).Total == d['Top Apps'][0][1], 'with a filter they count its flows only', d);
	await pick(p, 'Application', 'Exclude');
	d = await cards(p);
	is(!d['Top Apps'].some((l) => l[0] == 'YouTube') && Object.fromEntries(d['Flow Summary']).Total == PAST.length - c['Top Apps'].find((l) => l[0] == 'YouTube')[1], 'Exclude: all but that', d);
	await clear(p);

	await p.click('.u-fl-top .u-toggle');
	is(!Object.keys(await cards(p)).length, 'the switch takes them away');
	const calls = await after(p, () => p.click('.u-fl-refresh'));
	is(!/client/.test(calls[0].args.cols), 'and nobody counts for them', calls[0].args.cols);
	await after(p, () => p.click('.u-fl-top .u-toggle'));
	is((await cards(p))['Top Clients'][0][1] == mine, 'and brings them back');
});

test('filters of both sides', 'history', async (p, is) => {
	const total = async () => +/ of ([\d,]+) /.exec(await more(p))?.[1].replace(',', '') || 0;
	const LAN = (a) => /^192\.0\.2\.|^2001:db8:1:/.test(a);
	await pick(p, 'Source Network', 'LAN');
	is(await total() == PAST.filter((f) => LAN(f.src) && f.src != '192.0.2.1').length, 'Source Network', await total());
	await pick(p, 'Source Network', 'Exclude');
	is(await total() == PAST.filter((f) => !LAN(f.src) || f.src == '192.0.2.1').length, 'Exclude', await total());
	await clear(p);
	await pick(p, 'Destination Zone', 'This router');
	is(await total() == PAST.filter((f) => [ '192.0.2.1', '203.0.113.254' ].includes(f.dst)).length, 'Destination Zone: the router itself', await total());
	await clear(p);
	await pick(p, 'Source MAC', '02:00:5e:00:00:10');
	is(await total() == PAST.filter((f) => [ '192.0.2.10', '2001:db8:1::10' ].includes(f.src)).length, 'Source MAC: IPv4 and IPv6', await total());
	await clear(p);
	await pick(p, 'Destination Port', '443');
	const n = await total();
	is(n == PAST.filter((f) => f.dport == 443).length, 'Destination Port', n);
	await pick(p, 'Service', 'SSH');
	is(await total() == 0 && /No matching results/.test(await p.eval(() => document.querySelector('.u-fl').textContent)), 'with a service that is another port: nothing, and it says so');
	await clear(p);
	/* a search in a list; a value that is not on it */
	await openGroup(p, 'Source IP');
	await p.until(() => document.querySelectorAll('[data-of="192.0.2.10"]').length, 'the addresses');
	const at = (t) => p.eval((t) => { const g = [ ...document.querySelectorAll('#u-side .u-fgrp') ].find((g) => g.textContent.trim().startsWith('Source IP')); const i = g.querySelector('input[type=search]'); i.value = t; i.dispatchEvent(new Event('input')); return [ ...g.querySelectorAll('.u-fb-list [data-of]') ].map((c) => c.dataset.of); }, t);
	is((await at('.14')).every((x) => x.includes('.14')), 'the search leaves what fits', await at('.14'));
	is(same(await at('192.0.2.99'), [ '192.0.2.99' ]), 'an address that is not on the list can be asked for', await at('192.0.2.99'));
	is(!(await at('<img src=x>')).length, 'anything else not');
	await p.eval(() => scrollTo(0, 0));
});

test('a drive keeps more', 'history', async (p, is, s) => {
	const reach = () => p.eval(() => { const e = document.querySelector('.u-fl-reach'); return [ e.hidden ? '' : e.textContent, e.querySelector('a')?.getAttribute('href') || '' ]; });
	let r = await reach();
	is(/^Goes back 1h \d+m so far\. Plug in a USB drive to keep more\.$/.test(r[0]) && r[1].endsWith('/admin/settings/storage'), 'a router with a USB port says so, with the way to the setting', r);

	const set = (on) => p.eval(async (on) => (await L.require('cortex.flowdrive')).set(on, '1234-ABCD', 'Stick', 1024), on);
	is((await set(true)).ok, 'it is turned on');
	await after(p, () => p.click('.u-fl-refresh'));
	r = await reach();
	is(r[0] == '', 'a day back: all of it is there', r);
	const day = Object.fromEntries((await cards(p))['Flow Summary']);
	is(+day.Total == PAST.length && /^1d/.test(day['Time Covered']), 'the whole day is covered', day);
	await after(p, () => p.click('.u-fl-seg button', '1M'));
	const all = 22 * PAST.length, total = all.toLocaleString('en');
	is(await more(p) == `1-100 of ${total} Flows`, 'a month', await more(p));
	r = await reach();
	is(/^Keeps about the last 21d \d+h\.$/.test(r[0]), 'how long it really is', r);
	const seen = new Set((await rows(p)).map((x) => x.key));
	for (let n = 1; n < 4; n++) {
		await p.click('.u-fl-foot [aria-label="Next"]');
		await p.until((t) => document.querySelector('.u-fl-more').textContent.startsWith(t) && document.querySelectorAll('.u-fl-t tbody tr').length == 100, `page ${n + 1}`, 8000, `${n * 100 + 1}-`);
		(await rows(p)).forEach((x) => seen.add(x.key));
	}
	is(seen.size == 400, 'from memory to the drive, page by page, no row twice', seen.size);
	await p.click('.u-fl-foot [aria-label="Previous"]'); await p.click('.u-fl-foot [aria-label="Previous"]');
	await after(p, () => p.click('.u-fl-foot [aria-label="Previous"]')).catch(() => {});
	await pick(p, 'Application', 'YouTube');
	is((await more(p)).endsWith(` of ${22 * PAST.filter((f) => f.dst == '198.51.100.17').length} Flows`), 'a filter looks there too', await more(p));
	await clear(p);

	/* pulled out, hanging, full: the memory goes on */
	for (const [ state, text ] of [ [ 'gone', 'Stick is not plugged in.' ], [ 'slow', 'Stick does not answer.' ], [ 'full', 'Stick has no room left.' ], [ 'readonly', 'Stick can only be read, not written to.' ] ]) {
		await s.set({ trouble: state });
		await after(p, () => p.click('.u-fl-refresh'));
		r = await reach();
		is(r[0].startsWith(`${text} The newest connections are kept in the router's memory meanwhile.`) && await count(p) == 100, `${state}: said, and the list is there`, r);
	}
	is(await more(p) == `1-100 of ${PAST.length} Flows`, 'with what is in memory', await more(p));
}, { bench: { drive: true } });

test('no USB port', 'history', async (p, is) => {
	is(/^Goes back 1h \d+m so far\.$/.test(await p.eval(() => document.querySelector('.u-fl-reach').textContent)), 'no word of a drive');
});

test('the setting', 'history', async (p, is, s) => {
	const text = () => p.eval(() => [ ...document.querySelectorAll('.u-set > *') ].find((b) => b.textContent.startsWith('Flow History')).innerText);
	const inBox = (fn) => p.eval(new Function(`return (${fn})([ ...document.querySelectorAll('.u-set > *') ].find((b) => b.textContent.startsWith('Flow History')))`));
	await p.until(() => [ ...document.querySelectorAll('.u-set > *') ].some((b) => b.textContent.startsWith('Flow History')), 'the section');
	let t = await text();
	is(/Off\. Insights > Flows keeps connections in the router's memory only/.test(t) && /Whoever takes the drive can read it/.test(t), 'off at first, and it says what the history tells', t);
	is(!p.calls.some((c) => c.method == 'set_history'), 'nobody turned it on');
	await inBox((box) => box.querySelector('input[type=checkbox]').click());
	is(/Stick · 29\.0 GB free of 31\.0 GB/.test(await inBox((box) => box.querySelector('select').textContent)), 'the drives to choose from', await inBox((box) => box.innerText));
	await inBox((box) => [ ...box.querySelectorAll('button') ].find((b) => b.textContent == 'Save').click());
	await p.until(() => /Goes back to/.test(document.querySelector('.u-set').textContent), 'on', 9000).catch(async () => is(false, 'on', await text()));
	const c = p.calls.find((c) => c.method == 'set_history');
	is(same(Object.entries(c.args).filter(([ k ]) => k != 'ubus_rpc_session').map(String), [ 'on,true', 'drive,1234-ABCD', 'name,Stick', 'size,1024' ]), 'this drive, this size', c.args);
	is(/more than 2 years at the rate so far/.test(await inBox((box) => box.querySelectorAll('select')[1].textContent)), 'how long each size lasts', await inBox((box) => box.querySelectorAll('select')[1].textContent));
	await inBox((box) => [ ...box.querySelectorAll('button') ].find((b) => b.textContent == 'Delete History').click());
	is(/Other files on the drive stay/.test(await p.until(() => document.querySelector('.modal')?.textContent, 'the question')) && !p.calls.some((c) => c.method == 'clear_history'), 'Delete History asks first');
	await p.eval(() => [ ...document.querySelectorAll('.modal button') ].find((b) => b.textContent == 'Delete History').click());
	await p.until(() => /Nothing is written yet/.test(document.querySelector('.u-set').textContent), 'deleted', 9000);
	is(p.calls.some((c) => c.method == 'clear_history'), 'and then it is gone');
}, { bench: { drive: true }, raw: true, path: 'settings/storage' });

test('time ranges', 'history', async (p, is) => {
	const asked = (c) => c.find((x) => x.method == 'query').args, near = (t, s) => Math.abs(Date.now() / 1000 - s - t) < 30;
	is(near(asked(p.calls).since, 86400), 'one day at first', asked(p.calls));
	is(/^Goes back 1h \d+m so far\.$/.test(await p.eval(() => document.querySelector('.u-fl-reach').textContent)), 'with how far the list really goes back', await p.eval(() => document.querySelector('.u-fl-reach').textContent));
	for (const [ t, s ] of [ [ '1h', 3600 ], [ '1W', 604800 ], [ '1M', 2592000 ] ]) {
		const c = await after(p, () => p.click('.u-fl-seg button', t));
		is(near(asked(c).since, s), t, asked(c));
	}
	await p.click('.u-fl-calb');
	is(await p.eval(() => document.querySelectorAll('.u-cal-month').length == 2 && [ ...document.querySelectorAll('.u-cal-days button') ].filter((b) => !b.disabled).length <= 2), 'the calendar: two months; days without flows cannot be picked');
	const c = await after(p, () => p.click('.u-cal-quick button', 'Last Hour'));
	is(near(asked(c).since, 3600) && near(asked(c).before, 0), 'a quick choice', asked(c));
	is(await p.eval(() => document.querySelector('.u-fl-calb').classList.contains('active') && !document.querySelector('.u-cal')), 'the calendar closes and is marked');
});

test('refresh interval', 'history', async (p, is) => {
	const n = () => p.calls.filter((c) => c.args.counts).length;
	await after(p, () => p.click('.u-fl-seg button', '10s'));
	const was = n();
	await sleep(10800);
	is(n() == was + 1, 'History asks every 10 seconds as well', n() - was);
	is(!(await p.eval(() => document.querySelector('.u-fl.busy'))), 'quietly');
});

test('pages', 'history', async (p, is, s) => {
	await ready(p, s);
	const all = PAST.length, first = keys(await rows(p));
	is(await more(p) == `1-100 of ${all} Flows` && first.length == 100, 'a hundred at a time', await more(p));
	await p.click('.u-fl-foot [aria-label="Next"]');
	await p.until((n) => document.querySelectorAll('.u-fl-t tbody tr').length == n, 'the next page', 5000, all - 100);
	const second = keys(await rows(p));
	is(await more(p) == `101-${all} of ${all} Flows` && !second.some((k) => first.includes(k)), 'then the rest', await more(p));
	await s.set({ do: [ open(51501), open(51502), READ ] });
	await sleep(1800);
	is(same(keys(await rows(p)), second) && await more(p) == `101-${all} of ${all} Flows`, 'news do not move a page that somebody reads');
	await p.click('.u-fl-foot [aria-label="Previous"]');
	await shown(p, 51502);
	is((await more(p)).endsWith(` of ${all + 2} Flows`), 'they are on the first one', await more(p));
	await p.eval(() => { const e = document.querySelector('.u-fl-size select'); e.value = 25; e.dispatchEvent(new Event('change')); });
	is(await count(p) == 25 && await more(p) == `1-25 of ${all + 2} Flows`, 'Rows Per Page', await more(p));
}, { bench: { stream: true } });

for (const view of [ 'live', 'history' ])
	test(`direction in ${view}`, view, async (p, is) => {
		const all = view == 'live' ? LIVE : PAST;
		let sum = 0;
		for (const dir of [ 'Incoming', 'Outgoing', 'Internal' ]) {
			await way(p, dir);
			await p.until(() => { const m = /-(\d+) of (\d+)/.exec(document.querySelector('.u-fl-more').textContent); return m && m[1] == m[2]; }, 'all rows');
			const r = await rows(p), want = all.filter((f) => f.dir == dir);
			sum += r.length;
			is(want.length > 0 && same(keys(r), want.map(key)), `the ${dir} filter shows the ${dir} flows`, [ r.length, want.length ]);
			is(await p.eval((dir) => [ ...document.querySelectorAll('.u-fl-t .u-fl-dir') ].every((e) => e.getAttribute('aria-label') == dir), dir), 'and their arrows say so');
			/* the far side carries the flag, and no other */
			is(r.every((x) => x.flagSrc == (dir == 'Incoming') && x.flagDst == (dir == 'Outgoing')), `${dir}: the flag is on the far side`, r.find((x) => x.flagSrc != (dir == 'Incoming')));
			await p.eval(() => scrollTo(0, 0));
			await sleep(100);
			await p.click(`${TABLE}:nth-child(1)`);
			await p.until(() => document.querySelector('.u-pnl .u-kv'), 'the panel');
			is(await line(p, 'Direction') == dir, `${dir}: the panel's Direction line agrees`, await line(p, 'Direction'));
			/* the passthrough gateway's flows, both ways */
			if (dir != 'Internal') is(r.some((x) => (dir == 'Incoming' ? x.dst_name : x.src_name) == 'Ubiquiti Router'), `${dir}: with the router behind the passthrough port, by name`, r.map((x) => [ x.src_name, x.dst_name ]));
			await p.eval(() => document.querySelector('.u-pnl button[aria-label="Close"], .u-pnl .u-pnl-x')?.click());
			await way(p, dir);
		}
		is(sum == all.length, 'the three directions are all flows', [ sum, all.length ]);
	}, { store: { 'cortex.ins.fsize': 200 } });

test('incoming flow', 'live', async (p, is) => {
	const f = LIVE.find((f) => f.src == '203.0.113.99'), at = (await rows(p)).findIndex((r) => r.key.includes(` ${f.sport} `)) + 1;
	await p.click(`${TABLE}:nth-child(${at})`);
	await p.until(() => document.querySelector('.u-pnl .u-kv'), 'the panel');
	const d = await detail(p), v = (k) => d[Object.keys(d).find((x) => x.endsWith('/' + k))];
	is(!Object.keys(d).some((k) => /Data|Byte/.test(k)), 'no amount of data is claimed', d);
	is(v('Direction') == 'Incoming', 'Direction', d);
	is(d['Source/Region'] == 'Netherlands' && !d['Destination/Region'], 'the country is the source\'s', d);
	is(v('Incoming Network / Interface') == 'WAN' && v('Outgoing Network / Interface') == 'LAN 1', 'the networks: in by the WAN, out by the passthrough\'s port', d);
});

/* DNS said ui.com for that address; this connection asked for another site there */
test('name from the connection', 'live', async (p, is) => {
	const r = (await rows(p)).filter((x) => x.key.includes(' 198.51.100.11 '));
	is(r.length == 1 && r[0].dst_name.includes('store.ui.com'), 'the name it asks for (TLS) goes before the one from DNS', r);
});

test('filters stay in Live', 'live', async (p, is) => {
	let calls = await pick(p, 'Source', 'WorkLaptop');
	const mine = LIVE.filter((f) => [ '192.0.2.10', '2001:db8:1::10' ].includes(f.src));
	is(calls.some((c) => c.method == 'live' && c.args.src_device) && !calls.some((c) => c.method == 'query'), 'a filter in Live asks live', calls);
	is(same(keys(await rows(p)), mine.map(key)), 'and shows that device\'s connections, by all its addresses', await count(p));
	await p.click('#u-side .u-ins-tabs button, #u-side .u-cap button', 'Activity');
	await p.until(() => document.querySelector('.u-fl').hidden, 'Activity');
	calls = await after(p, () => p.click('#u-side .u-cap button', 'Flows'));
	is(calls.some((c) => c.method == 'live' && c.args.src_device) && !calls.some((c) => c.method == 'query'), 'back from Activity: still live, still filtered', calls);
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
	await after(p, () => openGroup(p, 'Destination Region'));
	const tick = (label) => p.eval((label) => [ ...document.querySelectorAll('#u-side .u-fgrp .u-check') ].find((c) => c.textContent.trim().startsWith(label)).querySelector('input').click(), label);
	await s.set({ slow: { query: 2500 } });
	await tick('Sweden');
	await sleep(300);
	await s.set({ slow: { query: 0 } });
	await tick('Sweden');
	await tick('Brazil');
	await settled(p);
	await sleep(3000);
	const r = await rows(p), want = PAST.filter((f) => f.land == 'BR' && f.dir == 'Outgoing');
	is(want.length > 0 && !PAST.some((f) => f.land == 'SE' && want.includes(f)), 'the two filters differ');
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
		const pnl = document.querySelector('.u-pnl').getBoundingClientRect().left, text = (td) => { const r = document.createRange(); r.selectNodeContents(td); return r.getBoundingClientRect(); }, mid = (b) => (b.top + b.bottom) / 2;
		const trs = [ ...document.querySelectorAll('.u-fl-t tbody tr') ];
		return { pnl, right: Math.max(...trs.map((r) => text(r.querySelector('.u-fl-c-service')).right)), sel: getComputedStyle(document.querySelector('.u-fl-t tr.sel td')).backgroundColor, dst: Math.max(...trs.map((r) => r.querySelector('.u-fl-c-dst_name').getBoundingClientRect().right)),
			line: getComputedStyle(trs[0].cells[0]).borderBottomWidth, h: trs[1].getBoundingClientRect().height,
			off: Math.max(...trs.slice(0, 20).map((r) => Math.abs(mid(text(r.cells[0])) - mid(text(r.querySelector('.u-fl-c-service')))))) };
	});
	is(look.dst < look.pnl, 'Source and Destination can be read beside the panel', look);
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
	await s.set({ slow: {}, fail: [ 'live' ] });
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
}, { bench: { slow: { live: 1500 } }, raw: true, fails: true });

/* names that would run, or calculate, if anything took them for more than text */
const EVIL = Object.fromEntries([ 'WorkLaptop', 'LAN', 'Internet', 'YouTube', 'www.youtube.com', 'store.ui.com', '203.0.113.66', 'graph.microsoft.com' ].map((n, i) =>
	[ n, [ `<img src=x onerror="window.hacked=${i + 1}">`, `"><svg onload=window.hacked=${i + 1}>`, `=HYPERLINK("http://${i}.example.net","${n}")`, `'; DROP TABLE flows; --<b>${i}</b>` ][i % 4] ]));
for (const view of [ 'live', 'history' ])
	test(`names are text: ${view}`, view, async (p, is) => {
		const shown = new Set(), look = async (where) => {
			const o = await p.eval((evil) => {
				const box = [ ...document.querySelectorAll('.u-fl, .u-pnl, #u-side, .u-fl-menu, .u-modal') ];
				return { hacked: window.hacked, made: box.flatMap((b) => [ ...b.querySelectorAll('script, img, b, [onload], [onerror]') ].map((x) => x.outerHTML.slice(0, 80))),
					seen: evil.filter((n) => box.some((b) => b.textContent.includes(n) || [ ...b.querySelectorAll('[title], [aria-label], title') ].some((x) => (x.title || x.getAttribute('aria-label') || x.textContent || '').includes(n)))) };
			}, Object.values(EVIL));
			is(o.hacked === undefined && !o.made.length, `${where}: nothing runs, nothing becomes HTML`, o);
			o.seen.forEach((n) => shown.add(n));
		};
		const r = await rows(p);
		await look('the page');
		if (view == 'history') {
			is((await cards(p))['Top Clients'].some((l) => l[0] == EVIL.WorkLaptop), 'a card shows the name as it is', (await cards(p))['Top Clients']);
			for (const c of [ 'site', 'client', 'app' ]) {
				await p.click(`.u-fl-card [data-card="${c}"]`);
				await p.until(() => document.querySelectorAll('.u-pnl .u-fl-line').length > 2, 'See More');
				await look(`See More of ${c}`);
				await p.click('.u-pnl .u-pnl-x');
			}
		}
		for (const title of [ 'Source', 'Destination', 'Source Network', 'Destination Network', 'Source Zone', 'Application', 'Policy', 'Destination Region' ]) await openGroup(p, title);
		await sleep(1200); await settled(p);
		await look('the filter lists');
		await p.click(`${TABLE}:nth-child(${r.findIndex((x) => x.src_name.includes(EVIL.WorkLaptop)) + 1})`);
		await p.until(() => document.querySelector('.u-pnl .u-kv'), 'the panel');
		await look('the details');
		await p.click('.u-pnl .u-pnl-x');
		await p.click('[data-filter="source"]');
		await p.until(() => document.querySelector('.u-fl-menu .u-fb-list .u-check'), 'the menu');
		await p.eval(() => { const i = document.querySelector('.u-fl-menu input[type=search]'); if (i) { i.value = '<img src=x onerror="window.hacked=9">'; i.dispatchEvent(new Event('input')); } });
		await look('a menu and its search');
		await p.clickAt(900, 20);
		is(shown.size == new Set(Object.values(EVIL)).size || shown.size >= 5, 'the names were on the screen', [ ...shown ]);

		await p.eval(() => { const was = URL.createObjectURL; URL.createObjectURL = (b) => { b.text().then((t) => window.csv = t); return was.call(URL, b); }; });
		await p.click('.u-side-links button, .u-side-links a', 'Download');
		const csv = await p.until(() => window.csv, 'the file');
		is(csv.includes(EVIL.WorkLaptop.replace(/"/g, '""')) && !/(^|,|\n)"?[=+@]/.test(csv), 'the file: no cell calculates', csv.split(/\r?\n/).find((l) => /(^|,)"?[=+@]/.test(l)));
		await sleep(200);
		await look('at the end');
	}, { bench: { names: EVIL } });

/* Connections that were there before anybody looked: when they began is not
   known, only before when. Never an empty field, never a time as if it were known */
const BEFORE = /^Before (.+ at )?\d\d?:\d\d:\d\d( [AP]M)?$/, AT = /^Today at \d\d?:\d\d:\d\d( [AP]M)?$|^[\w ]{5,6} at \d/;
const older = (r) => r.filter((x) => BEFORE.test(x.start)), timed = (r) => r.every((x) => BEFORE.test(x.start) || AT.test(x.start));

test('open before the page, Live', 'live', async (p, is, s) => {
	let r = await rows(p);
	is(r.length == LIVE.length && older(r).length == r.length, 'each one says before when it began', r.map((x) => x.start).slice(0, 5));
	const was = r[0].start;

	/* in its first second there is no "at least" to show yet, and the panel is drawn again only after ten */
	await sleep(2100);
	await p.click(`${TABLE}:nth-child(3)`);
	const t = await p.until(() => document.querySelector('.u-pnl-title')?.textContent, 'the panel\'s title');
	is(/^Before .*\d{4} at \d/.test(t) && await line(p, 'Session Started') == t, 'the panel too', [ t, await line(p, 'Session Started') ]);

	await sleep(1500);
	await s.set({ do: [ { open: [ 'tcp', '192.0.2.10', '45001', '198.51.100.11', '443' ] }, { read: true } ] });
	await p.until((t, n) => document.querySelectorAll(t).length == n, 'the new one', 8000, TABLE, LIVE.length + 1);
	r = await rows(p);
	is(AT.test(r[0].start) && r[0].key.includes('45001') && older(r).length == LIVE.length, 'a new one has its time, over the others', r.map((x) => x.start).slice(0, 3));
	is(r[1].start == was, 'and those keep theirs', [ was, r[1].start ]);
	is(/^At least \d+s$/.test(await line(p, 'Duration')), 'how long at least', await line(p, 'Duration'));

	await p.eval(() => { const was = URL.createObjectURL; URL.createObjectURL = (b) => { b.text().then((t) => window.csv = t); return was.call(URL, b); }; });
	await p.click('.u-side-links button, .u-side-links a', 'Download');
	const csv = (await p.until(() => window.csv, 'the file')).trim().split(/\r?\n/).slice(1);
	is(csv.length == LIVE.length + 1 && csv.filter((l) => /^"?Before \d{4}-\d\d-\d\d \d\d:\d\d:\d\d/.test(l)).length == LIVE.length, 'the file says so too', csv.slice(0, 2));
}, { bench: { mode: 'blocked', stream: true } });

test('open before the page, without the stream', 'live', async (p, is) => {
	const a = await rows(p);
	is(a.length == LIVE.length && older(a).length == a.length, 'each one says before when it began', a.map((x) => x.start).slice(0, 5));
	await sleep(1200);
	await after(p, () => p.eval(() => document.dispatchEvent(new Event('visibilitychange'))), 'live').catch(() => {});
	const b = await rows(p);
	is(same(a.map((x) => x.start), b.map((x) => x.start)), 'the next answer does not make it later', [ a[0].start, b[0].start ]);
}, { bench: { nostart: true }, store: { 'cortex.ins.every': 10 } });

test('open before the recorder', 'history', async (p, is, s) => {
	const D = LINES.filter((l) => l[0] == 'D').map((l) => flow(l[4], l[5], l[6], l[7])), all = PAST.length + D.length + 150;
	const get = async () => { const o = new Map(); for (let n = 0; ; n++) {
		(await rows(p)).forEach((x) => o.set(x.key, x));
		if (await p.eval(() => document.querySelector('.u-fl-foot [aria-label="Next"]').disabled)) return [ ...o.values() ];
		await p.click('.u-fl-foot [aria-label="Next"]');
		await p.until((t) => document.querySelector('.u-fl-more').textContent.startsWith(t) && !document.querySelector('.u-fl.busy'), `page ${n + 2}`, 8000, `${(n + 1) * 100 + 1}-`);
		await sleep(300);
	} };
	const r = await get(), o = older(r);
	is(r.length == all && timed(r), 'further pages: every one has its time', [ r.length, all, r.find((x) => !timed([ x ])) ]);
	is(o.length == D.length + 150 && D.every((f) => keys(o).includes(key(f))), 'those that the recorder found as it started: before then', o.length);
	is(r.slice(-o.length).every((x) => BEFORE.test(x.start)), 'the list stays in its order');
	await p.click(`${TABLE}:last-child`);
	await p.until(() => document.querySelector('.u-pnl-title')?.textContent, 'the panel');
	is(/^Before /.test(await line(p, 'Session Started')), 'the panel too', await line(p, 'Session Started'));
}, { bench: { found: true, extra: 150 } });

test('open before the recorder, on a drive', 'history', async (p, is) => {
	await p.eval(async () => (await L.require('cortex.flowdrive')).set(true, '1234-ABCD', 'Stick', 1024));
	await after(p, () => p.click('.u-fl-seg button', '1M'));
	await p.eval(() => { const e = document.querySelector('.u-fl-size select'); e.value = '200'; e.dispatchEvent(new Event('change')); });
	await sleep(500); await settled(p);
	await p.click('.u-fl-foot [aria-label="Next"]');
	await p.until(() => document.querySelector('.u-fl-more').textContent.startsWith('201-') && document.querySelectorAll('.u-fl-t tbody tr').length > 100, 'the next page').catch(async (e) => { throw new Error(`${e.message} ${await more(p)} ${await count(p)}`); });
	const r = await rows(p);
	is(timed(r) && older(r).length > 0 && older(r).length < r.length, 'from the drive: with a time, or before when', [ older(r).length, r.length, r.find((x) => !timed([ x ])) ]);
}, { bench: { found: true, drive: true } });

test('the router learns the time', 'history', async (p, is, s) => {
	/* the newest one began seconds ago; nobody knows that while the clock is behind */
	const right = () => p.eval((t) => {
		const text = [ ...document.querySelectorAll(t) ].find((r) => r.dataset.key.includes(' 40001 ')).lastElementChild.textContent, now = Date.now();
		return Array.from({ length: 90 }, (x, i) => new Date(now - i * 1000).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit', second: '2-digit' })).some((c) => text.endsWith(c));
	}, TABLE);
	is(!await right() && await count(p) > 50, 'recorded while its clock was behind');
	await s.set({ do: [ { day: 5 * 3600 }, { open: [ 'tcp', '192.0.2.10', '45002', '198.51.100.11', '443' ] }, { read: true } ] });
	for (const end = Date.now() + 20000; !await right() && Date.now() < end; await sleep(200));
	is(await right() && timed(await rows(p)), 'the right time, also on those that were there', (await rows(p)).slice(0, 3).map((x) => x.start));
}, { bench: { stream: true, do: [ { day: -5 * 3600 } ] } });

test('more than a page', 'live', async (p, is, s) => {
	const all = LIVE.length + 900;
	is(await count(p) == 100 && await more(p) == `1-100 of ${all} Connections`, 'says how many of how many', await more(p));
	await sleep(700); await settled(p);
	const ids = async () => (await rows(p)).map((r) => r.key), seen = new Set(await ids());
	for (let n = 1; n * 100 < all; n++) {
		await p.click('.u-fl-foot [aria-label="Next"]');
		await p.until((t) => document.querySelector('.u-fl-more').textContent.startsWith(t) && document.querySelectorAll('.u-fl-t tbody tr').length > 30, `page ${n + 1}`, 8000, `${n * 100 + 1}-`);
		(await ids()).forEach((k) => seen.add(k));
	}
	is(seen.size == all && await p.eval(() => document.querySelector('.u-fl-foot [aria-label="Next"]').disabled), 'every row is on one of the pages, no row twice', [ seen.size, all, await more(p), await p.eval(() => document.querySelector('.u-fl-foot [aria-label="Next"]').disabled) ]);
	const head = await p.eval(() => { const v = document.querySelector('.u-fl .u-tbl-viewport'); v.scrollTop = 1e6; return document.querySelector('.u-fl-t th').getBoundingClientRect().top - v.getBoundingClientRect().top; });
	is(head == 0, 'the titles stay in place', head);
	/* Download: this view, its filters, every row */
	await p.eval(() => { const was = URL.createObjectURL; URL.createObjectURL = (b) => { b.text().then((t) => window.csv = t); return was.call(URL, b); }; });
	await p.click('.u-side-links button, .u-side-links a', 'Download');
	const csv = (await p.until(() => window.csv, 'the file')).trim().split('\n');
	is(csv.length == all + 1 && csv[1].includes('Allow'), 'Download has every row of Live', [ csv.length, csv[0] ]);
}, { bench: { extra: 900 } });

test('phone', 'live', async (p, is) => {
	const look = () => p.eval(() => ({ wide: document.documentElement.scrollWidth, table: document.querySelector('.u-fl-t').getBoundingClientRect().toJSON(), side: document.querySelector('#u-side').getBoundingClientRect().toJSON(),
		heads: [ ...document.querySelectorAll('.u-fl-t th') ].filter((e) => e.offsetWidth).map((e) => { const s = e.querySelector('.u-fl-h > span'); return s.textContent + (s.scrollWidth > s.clientWidth ? '...' : ''); }) }));
	const a = await look();
	is(a.wide == 390 && a.side.right <= 0, 'no sideways scrolling, no filters in the way', a);
	is(same(a.heads, [ 'Source', 'Destination', 'Service', 'Application', 'Dir.', 'In', 'Out', 'Action', 'Date / Time' ]), 'every column is there, also on a phone', a.heads);
	const cut = await p.eval(() => [ ...document.querySelectorAll('.u-fl-c-dst_name .u-fl-side > span:last-child') ].filter((e) => e.scrollWidth > e.clientWidth).map((e) => getComputedStyle(e).textOverflow + e.getBoundingClientRect().right));
	is(cut.length > 3 && cut.every((c) => c.startsWith('ellipsis') && +c.slice(8) <= 350), 'long names end in "..."', cut);
	await p.click('.u-fl-filters');
	await sleep(400);
	const b = await look();
	is(b.side.left == 0 && b.side.width >= 280 && b.table.width == a.table.width, 'the filters open over the page', b);
	is(await p.eval(() => document.elementFromPoint(150, 400).closest('#u-side') && document.elementFromPoint(360, 400).id == 'u-scrim'), 'with the page dimmed behind');
	await pick(p, 'Destination Region', 'Sweden');
	await p.clickAt(370, 500);
	await sleep(400);
	const c = await look();
	is(c.side.right <= 0 && await count(p) == LIVE.filter((f) => f.land == 'SE' && f.dir == 'Outgoing').length, 'a tap beside them closes them; the filter stays', c);
	await p.click(`${TABLE}:nth-child(1) td`);
	await p.until(() => document.querySelector('.u-pnl .u-kv'), 'the panel');
	await sleep(300);
	is((await p.eval(() => document.querySelector('.u-pnl').getBoundingClientRect().width)) == 390, 'a flow opens over the whole screen');
}, { page: { width: 390, height: 844, phone: true } });

/* A finger on the page, in the sizes of phones, also held sideways. Chromium's
 * touch, not an iPhone's */
[ [ 360, 780 ], [ 390, 844 ], [ 430, 932 ], [ 780, 360 ], [ 844, 390 ], [ 932, 430 ] ].forEach(([ width, height ], i) => test(`a finger, ${width} x ${height}`, 'history', async (p, is) => {
	const at = () => p.eval(() => { const q = document.querySelector('.u-fl-pane'), d = document.documentElement;
		return { x: Math.round(q.scrollLeft), y: Math.round(q.scrollTop), end: q.scrollWidth - q.clientWidth, more: q.classList.contains('more'), cards: Math.round(document.querySelector('.u-fl-cards').scrollLeft),
			page: [ scrollX, scrollY, d.scrollWidth - innerWidth, d.scrollHeight - innerHeight ] }; });
	const still = (a) => a.page.every((v) => v <= 0), y = height - 30, left = width > height ? 60 : 10;
	/* the columns that are whole between the edges */
	const whole = () => p.eval(() => { const b = document.querySelector('.u-fl-pane').getBoundingClientRect();
		return [ ...document.querySelectorAll('.u-fl-t th') ].filter((t) => { const r = t.getBoundingClientRect(); return r.left >= b.left - 1 && r.right <= b.right + 1; }).map((t) => t.textContent); });
	const all = await p.eval(() => [ ...document.querySelectorAll('.u-fl-t th') ].map((t) => t.textContent)), seen = new Set(await whole());
	let a = await at();
	is(a.end > 50 && a.more && still(a), 'more to the right, and it shows; the page itself is as wide as the phone', a);
	is(await p.eval(() => { const b = document.querySelector('.u-fl-edge button').getBoundingClientRect(); return b.right <= innerWidth + 1 && document.elementFromPoint(b.right - 12, b.top + 16)?.closest('.u-fl-edge') != null; }), 'with an arrow at the right edge');

	/* the table, step by step to its end and back */
	for (let n = 0; n < 12 && (a = await at()).x < a.end; n++) {
		await p.drag(left + 190, y, left + 60, y);
		(await whole()).forEach((t) => seen.add(t));
	}
	a = await at();
	is(a.x == a.end && !a.more && still(a) && a.y == 0, 'a finger moves it to its last column, and nothing else moves', a);
	is(all.length == 9 && all.every((t) => seen.has(t)), 'each column came by', all.filter((t) => !seen.has(t)));
	for (let n = 0; n < 12 && (await at()).x > 0; n++) await p.drag(left + 20, y, left + 260, y);
	is((await at()).x == 0, 'and back');
	await p.until(() => document.querySelector('.u-fl-pane.more'), 'the arrow again');
	const b = await p.eval(() => document.querySelector('.u-fl-edge button').getBoundingClientRect().toJSON());
	await p.tap(b.right - 12, b.top + 16);
	await p.until(() => document.querySelector('.u-fl-pane').scrollLeft > 40, 'the arrow moves it');
	await sleep(500);
	is(!await p.eval(() => document.querySelector('.u-pnl.open, .u-pnl .u-kv')), 'no row was opened by all that');

	/* the cards have a movement of their own, and stay in sight */
	const x = (await at()).x, c = await p.eval(() => document.querySelector('.u-fl-cards').getBoundingClientRect().toJSON());
	is(c.left >= 0 && c.right <= width + 1, 'the cards stay when the table moves', c);
	await p.drag(left + 260, c.top + 90, left + 20, c.top + 90);
	a = await at();
	is(a.cards > 60 && a.x == x && still(a), 'a finger on the cards moves the cards only', a);

	/* up and down */
	await p.drag(left + 150, height - 20, left + 150, height - 220);
	await p.drag(left + 150, height - 20, left + 150, height - 220);
	a = await at();
	is(a.y > 150 && a.x == x && still(a), 'up and down as well', a);
	is(await p.eval(() => { const q = document.querySelector('.u-fl-pane').getBoundingClientRect(), t = document.querySelector('.u-fl-t th').getBoundingClientRect(); return t.top - q.top; }) >= -1, 'the titles stay');

	/* the page numbers */
	await p.eval(() => { const q = document.querySelector('.u-fl-pane'); q.scrollTop = q.scrollHeight; });
	await sleep(100);
	const out = (sel) => p.eval((sel) => [ ...document.querySelectorAll(sel) ].filter((e) => e.offsetWidth).map((e) => [ e.className || e.tagName, e.getBoundingClientRect() ]).filter(([ , r ]) => r.left < -1 || r.right > innerWidth + 1 || r.bottom > innerHeight + 1).map(([ n ]) => n), sel);
	is(!(await out('.u-fl-foot, .u-fl-foot > *')).length, 'the page numbers are in sight', await out('.u-fl-foot, .u-fl-foot > *'));
	const next = await p.eval(() => document.querySelectorAll('.u-fl-step')[1].getBoundingClientRect().toJSON());
	await p.tap(next.left + 13, next.top + 13);
	await p.until(() => /^101-/.test(document.querySelector('.u-fl-more').textContent), 'the second page');
	is((await at()).y == 0, 'from its top');

	/* the filters, with the buttons of time */
	const f = await p.eval(() => document.querySelector('.u-fl-filters').getBoundingClientRect().toJSON());
	await p.tap(f.left + 20, f.top + 16);
	await sleep(500);
	const wide = await p.eval(() => { const s = document.querySelector('#u-side').getBoundingClientRect();
		return [ s.left, ...[ ...document.querySelectorAll('#u-side .u-fl-seg > button, #u-side .u-fl-q') ].filter((e) => e.offsetWidth).filter((e) => { const r = e.getBoundingClientRect(); return r.left < s.left || r.right > s.right; }).map((e) => e.textContent) ]; });
	is(wide.length == 1 && wide[0] >= 0, 'the time and the quick buttons fit', wide);
	const top = () => p.eval(() => document.querySelector('.u-fl-scroll').scrollTop);
	await p.drag(left + 130, height - 120, left + 130, height - 240);
	is(await top() > 60 && still(await at()), 'the filters move up and down', await top());
	await p.tap(width - 15, height - 40);
	await sleep(400);

	/* one flow */
	await p.tap(left + 100, height - 50);
	await p.until(() => document.querySelector('.u-pnl .u-kv'), 'the panel');
	await sleep(400);
	const pn = await p.eval(() => { const b = document.querySelector('.u-pnl-body'), r = document.querySelector('.u-pnl').getBoundingClientRect(); return [ b.scrollWidth - b.clientWidth, r.left, r.right - innerWidth, b.scrollHeight - b.clientHeight ]; });
	is(pn[0] <= 0 && pn[1] >= 0 && pn[2] <= 0, 'the details fit', pn);
	if (pn[3] > 40) {
		await p.drag(width - 100, height - 30, width - 100, height - 200);
		is(await p.eval(() => document.querySelector('.u-pnl-body').scrollTop) > 20, 'and move up and down');
	}
}, { page: { width, height, phone: true, dark: !!(i % 2) } }));

test('digits', 'history', async (p, is) => {
	await p.click(`${TABLE}:nth-child(2)`);
	await p.until(() => document.querySelector('.u-pnl .u-kv'), 'the panel');
	const odd = await p.eval(() => [ ...document.querySelectorAll('.u-fl *, #u-side *, .u-pnl *') ].filter((e) => [ ...e.childNodes ].some((n) => n.nodeType == 3 && n.data.includes('0')) && !/slashed-zero/.test(getComputedStyle(e).fontVariantNumeric)).map((e) => `${e.className} ${e.textContent}`));
	is(!odd.length, 'all zeros are drawn alike', odd.slice(0, 5));
});

/* -- with a stream --------------------------------------------------------- */

const STREAM = { bench: { stream: true } };
const asked = (p) => p.calls.filter((c) => c.method == 'live' || c.method == 'query').length;
const open = (port, dst = '198.51.100.20', src = '192.0.2.10', dport = 443) => ({ open: [ 'tcp', src, String(port), dst, String(dport) ] });
const close = (port) => ({ close: String(port) });
const READ = { read: true };
/* the row with this source port is there, or is not */
const shown = (p, port, yes = true) => p.until((t, port, yes) => [ ...document.querySelectorAll(t) ].some((r) => r.dataset.key.split(' ')[2] == port) == yes, `${port} ${yes ? 'on' : 'off'} the list`, 4000, TABLE, port, yes);
const ready = (p, s, ms = 5000) => p.until(() => true).then(async () => { for (let i = 0; i < ms / 50; i++) { const b = await (await fetch(s.url + '/bench')).json(); if (b.tabs == 1 && b.now == 1) return b; await sleep(50); } throw new Error('no stream'); });
const alone = async (s) => (await (await fetch(s.url + '/bench')).json()).tabs == 0;

test('news in History', 'history', async (p, is, s) => {
	await ready(p, s);
	is(asked(p) == 1, 'one question at the start', p.calls.map((c) => c.method));
	await after(p, () => openGroup(p, 'Destination Region'));
	const n = asked(p), before = await count(p), c0 = await group(p, 'Destination Region'), t0 = await cards(p);
	await s.set({ do: [ open(51001, '203.0.113.34'), READ ] });
	await shown(p, 51001);
	const first = (await rows(p))[0];
	is(first.key.includes(' 51001 ') && first.src_name.includes('WorkLaptop') && first.dst_name.includes('bbc.co.uk'), 'a new connection is the first row, with its names', first);
	is(await count(p) == before + 1 || before == 100, 'one row more', [ before, await count(p) ]);
	await p.eval(() => document.activeElement.blur());
	const c = await group(p, 'Destination Region'), t1 = await cards(p);
	is(+t1['Flow Summary'][0][1] == +t0['Flow Summary'][0][1] + 1 && +t1['Top Clients'][0][1] == +t0['Top Clients'][0][1] + 1, 'the cards count it', [ t0, t1 ]);
	is(c['United Kingdom'] == (c0['United Kingdom'] || 0) + 1, 'its country counts one more', [ c0, c ]);
	const shade = () => p.eval(() => document.querySelector('.u-fl-map [data-cc="GB"] title').textContent);
	is((await shade()).endsWith(`: ${c['United Kingdom']}`), 'on the map too', await shade());

	/* the same rows stay: no new elements for what did not change */
	await p.eval((t) => { document.querySelectorAll(t).forEach((r) => r.old = true); }, TABLE);
	await s.set({ do: [ { blocked: 'DTTOS DROP wan in: IN=pppoe-wan OUT= SRC=203.0.113.99 DST=203.0.113.254 LEN=60 TTL=52 PROTO=TCP SPT=51002 DPT=23 SYN' } ] });
	await sleep(1500);
	const log = await p.eval((t) => [ ...document.querySelectorAll(t) ].map((r) => !!r.old).filter((x) => !x).length, TABLE);
	is(log <= 1, 'the other rows are left alone', log);
	await s.set({ do: [ close(51001), READ ] });
	await sleep(1500);
	is((await rows(p)).some((r) => r.key.includes(' 51001 ')), 'an ended one stays in History');
	is(asked(p) == n, 'and nothing was asked for all that', asked(p) - n);
}, STREAM);

test('news in Live', 'live', async (p, is, s) => {
	await ready(p, s);
	is(asked(p) == 1, 'one question at the start', asked(p));
	await after(p, () => openGroup(p, 'Destination Region'));
	const n = asked(p), c0 = await group(p, 'Destination Region');
	await s.set({ do: [ open(51011, '203.0.113.34'), open(51012), READ ] });
	await shown(p, 51011); await shown(p, 51012);
	is(await count(p) == LIVE.length + 2 && await more(p) == `1-${LIVE.length + 2} of ${LIVE.length + 2} Connections`, 'two more connections', await more(p));
	await p.click(`${TABLE}[data-key*=" 51011 "]`);
	await p.until(() => document.querySelector('.u-pnl .u-kv'), 'the panel');
	await s.set({ do: [ close(51011), READ ] });
	await shown(p, 51011, false);
	is((await p.eval(() => document.querySelector('.u-pnl').textContent)).includes('This connection has ended.'), 'the open panel says that it ended');
	is(await count(p) == LIVE.length + 1, 'and its row goes', await count(p));
	await sleep(300);
	const c = await group(p, 'Destination Region');
	is((c['United Kingdom'] || 0) == (c0['United Kingdom'] || 0), 'the counts are back', c);
	const dur = () => p.eval(() => document.querySelector('.u-fl-t tbody .u-fl-c-dur').textContent), d = await dur();
	await sleep(6000);
	is(await dur() != d, 'the durations go on by themselves', d);
	is(asked(p) == n, 'nothing was asked for all that', asked(p) - n);
}, { ...STREAM, store: { 'cortex.cols.flows': [ 'dur' ] } });

test('news and filters', 'history', async (p, is, s) => {
	await ready(p, s);
	await pick(p, 'Destination Region', 'Sweden');
	const n = asked(p), had = await count(p), se = PAST.find((f) => f.land == 'SE' && !f.dst.includes(':') && f.dir == 'Outgoing');
	await s.set({ do: [ open(51021, '203.0.113.34'), open(51022, se.dst), READ ] });
	await shown(p, 51022);
	const r = await rows(p);
	is(r.length == had + 1 && !r.some((x) => x.key.includes(' 51021 ')), 'only what the filter lets through', r.length);
	is(asked(p) == n && p.calls[n - 1].args.watch?.length == 16, 'without a question; the filter came with the last one', p.calls[n - 1].args);
	await after(p, () => p.click('.u-side-links button, .u-side-links a', 'Clear Filters'));
	is((await rows(p)).some((x) => x.key.includes(' 51021 ')), 'the other one was not lost');
}, STREAM);

for (const view of [ 'history', 'live' ])
	test(`a scrolled list in ${view}`, view, async (p, is, s) => {
		await ready(p, s);
		await p.eval(() => document.querySelector('.u-fl .u-tbl-viewport').scrollTop = 620);
		await sleep(400);
		/* the rows on show and where */
		const look = () => p.eval((t) => { const edge = document.querySelector('.u-fl-t th').getBoundingClientRect().bottom; return [ ...document.querySelectorAll(t) ].map((r) => [ r.dataset.key, Math.round(r.getBoundingClientRect().top) ]).filter((x) => x[1] >= edge).slice(0, 10); }, TABLE);
		const was = await look(), y = await p.eval(() => document.querySelector('.u-fl .u-tbl-viewport').scrollTop), n = asked(p);
		is(y > 300 && was.length == 10, 'the page is scrolled', [ y, was.length ]);
		await p.eval(() => { window.ys = []; const f = () => { window.ys.push(document.querySelector('.u-fl .u-tbl-viewport').scrollTop); window.raf = requestAnimationFrame(f); }; f(); });
		for (let k = 0; k < 3; k++) {
			await s.set({ do: [ ...[ 0, 1, 2, 3 ].map((i) => open(51100 + k * 10 + i)), READ ] });
			await shown(p, 51103 + k * 10);
		}
		const now = await look();
		is(JSON.stringify(now) == JSON.stringify(was), 'twelve new rows above: what is on show stays where it is', [ was.slice(0, 3), now.slice(0, 3) ]);
		is(await p.eval(() => document.querySelector('.u-fl .u-tbl-viewport').scrollTop) == y + 12 * 24, 'the list got longer above', [ y, await p.eval(() => document.querySelector('.u-fl .u-tbl-viewport').scrollTop) ]);
		is(asked(p) == n, 'without a question', asked(p) - n);
		if (view == 'live') {
			await s.set({ do: [ close(51100), close(51101), READ ] });
			await shown(p, 51101, false);
			is(JSON.stringify(await look()) == JSON.stringify(was), 'two rows above go: the same', (await look()).slice(0, 3));
		}
		/* the whole question once more, as after a lost stream */
		await s.set({ cut: true });
		for (let i = 0; asked(p) == n && i < 100; i++) await sleep(50);
		await settled(p); await sleep(300);
		is(asked(p) == n + 1, 'the stream was lost: one question', asked(p) - n);
		is(JSON.stringify(await look()) == JSON.stringify(was), 'and still the same rows in the same place', (await look()).slice(0, 3));
		await p.eval(() => document.querySelector('.u-fl .u-tbl-viewport').scrollTop = 0);
		await sleep(300);
		await s.set({ do: [ open(51190), READ ] });
		await shown(p, 51190);
		is(await p.eval(() => document.querySelector('.u-fl .u-tbl-viewport').scrollTop) == 0 && (await rows(p))[0].key.includes(' 51190 '), 'at the top new rows are in sight');
	}, STREAM);

test('a lost message', 'live', async (p, is, s) => {
	await ready(p, s);
	const n = asked(p);
	await s.set({ swallow: 1, do: [ open(51201), READ ] });
	await sleep(1500);
	is(!(await rows(p)).some((r) => r.key.includes(' 51201 ')) && asked(p) == n, 'a message got lost');
	await s.set({ do: [ open(51202), READ ] });
	await shown(p, 51201); await shown(p, 51202);
	is(asked(p) == n + 1, 'the next one shows the gap: one question brings both', asked(p) - n);
	await s.set({ do: [ open(51203), READ ] });
	await shown(p, 51203);
	is(asked(p) == n + 1, 'then the news go on', asked(p) - n);
}, STREAM);

test('no stream for a while', 'live', async (p, is, s) => {
	await ready(p, s);
	const n = asked(p);
	await s.set({ stream: false });
	for (let i = 0; asked(p) == n && i < 180; i++) await sleep(50);
	is(asked(p) == n + 1, 'without a stream the page asks by itself', asked(p) - n);
	await s.set({ stream: true });
	await ready(p, s, 40000);
	await settled(p);
	await s.set({ do: [ open(51301), READ ] });
	await shown(p, 51301);
}, STREAM);

test('pages that nobody sees', 'live', async (p, is, s) => {
	const tabs = async () => (await (await fetch(s.url + '/bench')).json());
	await ready(p, s);
	const n = asked(p), hide = (yes) => p.eval((yes) => {
		Object.defineProperty(document, 'hidden', { configurable: true, get: () => yes });
		Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => yes ? 'hidden' : 'visible' });
		document.dispatchEvent(new Event('visibilitychange'));
	}, yes);
	await hide(true);
	await sleep(600);
	let b = await tabs();
	is(b.tabs == 0 && b.watches == 0, 'a hidden tab: no stream, and the recorder follows nothing', b);
	await s.set({ do: [ open(51401), READ ] });
	await sleep(6000);
	is(asked(p) == n && (await tabs()).sent == b.sent, 'nothing asked and nothing sent', asked(p) - n);
	await hide(false);
	await shown(p, 51401);
	is(asked(p) == n + 1, 'on show again: one question', asked(p) - n);
	await ready(p, s);
	await p.click('#u-side .u-cap button', 'Activity');
	await sleep(600);
	b = await tabs();
	is(b.watches == 0, 'nor while Activity is on show', b);
	await p.click('#u-side .u-cap button', 'Flows');
	await ready(p, s);
	await p.goto(`${s.url}/luci-static/resources/cortex/flags-licence.txt`);
	await sleep(600);
	b = await tabs();
	is(b.tabs == 0 && b.watches == 0, 'nor after the page was left', b);
}, STREAM);

test('a flood', 'history', async (p, is, s) => {
	await ready(p, s);
	const n = asked(p), flood = () => p.eval(() => { const f = document.querySelector('.u-fl-flood'); return !f.hidden && f.textContent; });
	is(!(await flood()), 'no note while it is calm');
	let port = 52000;
	for (const end = Date.now() + 5000; Date.now() < end; await sleep(200))
		await s.set({ do: [ ...Array.from({ length: 200 }, () => open(port++)), READ ] });
	is(/^Too many changes/.test(await flood()), 'the page says that it does not show each one', await flood());
	is(asked(p) - n <= 1, 'and does not ask each time', asked(p) - n);
	const r = await rows(p);
	is(r.length < 1000 && +r[0].key.split(' ')[2] > 52500, 'the newest are there', [ r.length, r[0].key ]);
	await s.set({ do: [ close(port - 1), READ ] });
	await p.until(() => document.querySelector('.u-fl-flood').hidden, 'the note goes', 8000);
	for (let i = 0; asked(p) < n + 2 && i < 200; i++) await sleep(50);
	await settled(p); await sleep(300);
	const want = (await (await fetch(s.url + '/ubus', { method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'call', params: [ '', 'cortex.flows', 'query', { offset: 0, limit: 100 } ] }) })).json()).result[1];
	is((await more(p)).endsWith(` of ${want.total.toLocaleString('en')} Flows`) && (await rows(p))[0].key.endsWith(` ${want.flows[0].i}`), 'then the list is complete again', [ await more(p), want.total ]);
}, STREAM);

test('a flood above', 'history', async (p, is, s) => {
	await ready(p, s);
	await p.eval(() => document.querySelector('.u-fl .u-tbl-viewport').scrollTop = 620);
	await sleep(400);
	const look = () => p.eval((t) => { const edge = document.querySelector('.u-fl-t th').getBoundingClientRect().bottom; return [ ...document.querySelectorAll(t) ].map((r) => [ r.dataset.key, Math.round(r.getBoundingClientRect().top) ]).filter((x) => x[1] >= edge).slice(0, 10); }, TABLE);
	const was = JSON.stringify(await look()), full = () => p.calls.filter((c) => c.args.counts).length, n = full();
	let port = 53000;
	for (let i = 0; i < 4; i++) await s.set({ do: [ ...Array.from({ length: 100 }, () => open(port++)), READ ] });
	await p.until(() => !document.querySelector('.u-fl-flood').hidden, 'the note');
	is(JSON.stringify(await look()) == was, 'the note comes: a scrolled list stays where it is', [ was, await look() ]);
	await p.until(() => document.querySelector('.u-fl-flood').hidden, 'the note goes', 8000);
	is(JSON.stringify(await look()) == was, 'it goes: the same', await look());
	for (let i = 0; full() == n && i < 240; i++) await sleep(50);
	await settled(p); await sleep(500);
	is(JSON.stringify(await look()) == was, 'and when the list is complete again', await look());
	await p.eval(() => { const e = document.querySelector('.u-fl-size select'); e.value = 200; e.dispatchEvent(new Event('change')); });
	const ports = new Set();
	for (let k = 0; k < 3; k++) {
		await p.until((t) => document.querySelector('.u-fl-more').textContent.startsWith(t), 'the page', 5000, `${k * 200 + 1}-`);
		(await rows(p)).forEach((r) => ports.add(+r.key.split(' ')[2]));
		if (k < 2) await p.click('.u-fl-foot [aria-label="Next"]');
	}
	is(Array.from({ length: 400 }, (x, i) => 53000 + i).every((q) => ports.has(q)), 'with every one of them', ports.size);
}, STREAM);

/* -- run ------------------------------------------------------------------- */

const only = process.env.ONLY;
browser = await launch(CHROMIUM);
/* side by side, but no more of them than the computer has room for */
const left = tests.filter((t) => !only || t.name.includes(only)), many = Math.max(3, Math.min(10, availableParallelism() / 2));
try { await Promise.all(Array.from({ length: many }, async () => { for (let t; (t = left.shift());) await run(t); })); }
finally { servers.forEach((s) => s.proc.kill()); await browser.close(); }
console.log(`Flows page in the browser: ${checks - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
