/*
 * Live traffic in a real browser (Chromium): the clients' rates and the totals
 * of Insights as the router's event stream brings them, without a new load of
 * the page. What the router itself counts is tested in tests/live.
 *   node live.mjs <chromium>
 */
import { launch, sleep } from './cdp.mjs';
import { serve } from './serve.mjs';

let checks = 0, failed = 0;
const browser = await launch(process.argv[2]);
const tests = [], test = (name, id, path, what, o = {}) => tests.push({ name, id, path, what, o });
const M = 1e6;

/* the text of a client's or an application's cell, by the column's title */
const cell = (p, row, col) => p.eval((row, col) => {
	const t = document.querySelector('.u-tbl'), i = [ ...t.tHead.rows[0].cells ].findIndex((c) => c.textContent.trim() == col);
	return [ ...t.tBodies[0].rows ].find((r) => r.textContent.includes(row))?.cells[i]?.textContent.trim();
}, row, col);
const shows = (p, row, col, text, ms = 3000) => p.until((row, col, text) => {
	const t = document.querySelector('.u-tbl'), i = [ ...t.tHead.rows[0].cells ].findIndex((c) => c.textContent.trim() == col);
	return [ ...t.tBodies[0].rows ].find((r) => r.textContent.includes(row))?.cells[i]?.textContent.trim() == text;
}, `${row}, ${col}: ${text}`, ms, row, col, text).then(() => true, async () => `${row}, ${col}: ${await cell(p, row, col)}, not ${text}`);
const ready = async (p, s, feed) => { await p.until(() => document.querySelector('.u-tbl tbody tr'), 'the table'); for (const end = Date.now() + 8000; !s.wants(feed); await sleep(30)) if (Date.now() > end) throw new Error(`nobody asked for ${feed}`); await sleep(150); };

test('clients: rates come and are drawn', 'g2425g', 'admin/clients', async (p, is, s) => {
	const { PC, TV, NAS, PHONE } = s.router.macs;
	await ready(p, s, 'activity');
	await p.eval(() => { window.mark = 1; document.querySelector('.u-tbl tbody tr').dataset.same = '1'; });
	s.feed('activity', { all: true, c: { [PC]: [ 8 * M, 2 * M, 0 ], [TV]: [ 50 * M, 1 * M, 2 ], [NAS]: [ 0, 0, 3 ], [PHONE]: [ 0, 0, 0 ] }, gone: [] });
	is(await shows(p, 'Desk PC', 'Activity', '10.0 Mbps'), 'the rate of a wired client');
	is(await shows(p, 'Desk PC', 'Download', '↓8.0 Mbps'), 'its download');
	is(await shows(p, 'Living Room TV', 'Activity', '≥ 51.0 Mbps'), 'counted in part: at least');
	is(await shows(p, 'NAS', 'Activity', 'Not known'), 'not counted at all: not a wrong 0');
	is(await shows(p, 'Phone', 'Activity', '0 bps'), 'a real 0 stays one');
	for (let i = 1; i <= 3; i++) { s.feed('activity', { c: { [PC]: [ i * 3 * M, 0, 0 ] }, gone: [] }); is(await shows(p, 'Desk PC', 'Activity', `${(i * 3).toFixed(1)} Mbps`, 800), `change ${i} within a second`); }
	is(await p.eval(() => window.mark == 1 && !!document.querySelector('.u-tbl tbody tr[data-same]')), 'without a new page, and the rows were not drawn anew');
	is(s.lines.size == 1, 'one stream', s.lines.size);
	is(s.watched.every((w) => !(w.feeds ?? []).includes('usage')), 'only what the page asked for');
});

test('clients: one that goes, and one that comes', 'mt41p', 'admin/clients', async (p, is, s) => {
	const { PC, TV } = s.router.macs;
	await ready(p, s, 'activity');
	s.feed('activity', { all: true, c: { [PC]: [ 8 * M, 0, 0 ], [TV]: [ 1 * M, 0, 1 ] }, gone: [] });
	is(await shows(p, 'Desk PC', 'Activity', '8.0 Mbps'), 'it is there');
	delete s.router.answers['luci-rpc.getHostHints'][PC];
	s.router.answers['luci-rpc.getDHCPLeases'].dhcp_leases.shift();
	s.feed('activity', { c: {}, gone: [ PC ] });
	s.changed('clients');
	/* listed as offline when this tab knew it for a while, else not at all */
	is(await p.until(() => { const r = [ ...document.querySelectorAll('.u-tbl tbody tr') ]; return r.length && r.filter((x) => x.textContent.includes('Desk PC')).every((x) => x.classList.contains('off') && !x.textContent.includes('bps')); }, 'gone', 8000).catch(() => false), 'a client that went is offline, without a rate');
	s.router.answers['luci-rpc.getHostHints'][PC] = { name: 'Desk PC', ipaddrs: [ '192.0.2.10' ], ip6addrs: [] };
	s.feed('activity', { c: { [PC]: [ 3 * M, 0, 0 ] }, gone: [] });
	s.changed('clients');
	is(await shows(p, 'Desk PC', 'Activity', '3.0 Mbps', 9000), 'back again: listed with its rate');
});

test('clients: the stream ends and comes back', 'g2425g', 'admin/clients', async (p, is, s) => {
	const { PC } = s.router.macs;
	await ready(p, s, 'activity');
	s.feed('activity', { all: true, c: { [PC]: [ 8 * M, 0, 0 ] }, gone: [] });
	await shows(p, 'Desk PC', 'Activity', '8.0 Mbps');
	s.cut();
	await sleep(100);
	for (const end = Date.now() + 6000; !s.wants('activity') && Date.now() < end; await sleep(50));
	await sleep(100);
	is(s.feed('activity', { all: true, c: { [PC]: [ 5 * M, 0, 0 ] }, gone: [] }) == 1 && s.lines.size == 1, 'a new stream, one');
	is(await shows(p, 'Desk PC', 'Activity', '5.0 Mbps'), 'and the rates go on');
});

test('clients: a hidden tab asks for nothing', 'g2425g', 'admin/clients', async (p, is, s) => {
	const { PC } = s.router.macs;
	await ready(p, s, 'activity');
	await p.hide(true);
	for (const end = Date.now() + 3000; s.lines.size && Date.now() < end; await sleep(50));
	const n = p.calls.length;
	await sleep(1500);
	is(!s.lines.size && !s.wants('activity') && p.calls.length == n, 'no stream, no feed, no question', [ s.lines.size, p.calls.slice(n) ]);
	await p.hide(false);
	await ready(p, s, 'activity');
	s.feed('activity', { all: true, c: { [PC]: [ 7 * M, 0, 0 ] }, gone: [] });
	is(await shows(p, 'Desk PC', 'Activity', '7.0 Mbps'), 'back on show: live again');
});

test('clients: an older firmware without the stream', 'g2425g', 'admin/clients', async (p, is, s) => {
	await p.until(() => document.querySelector('.u-tbl tbody tr'), 'the table');
	is(await shows(p, 'Living Room TV', 'Activity', '110 Kbps'), 'the bandwidth monitor\'s rates, as before');
}, { before: (s) => { s.live = false; } });

test('clients: no stream and nothing counted', 'mt41p', 'admin/clients', async (p, is) => {
	await p.until(() => document.querySelector('.u-tbl tbody tr'), 'the table');
	is(await shows(p, 'Desk PC', 'Activity', 'Not known'), 'a 0 that means nothing is not shown as 0');
	is(await shows(p, 'Living Room TV', 'Activity', '≥ 110 Kbps'), 'what was counted is the least');
}, { before: (s) => { s.live = false; } });

test('clients: 250 of them', 'g2425g', 'admin/clients', async (p, is, s) => {
	await ready(p, s, 'activity');
	const c = {}, mac = (i) => `02:00:5E:00:10:${i.toString(16).padStart(2, '0').toUpperCase()}`;
	for (let i = 0; i < 250; i++) c[mac(i)] = [ i * M, 0, i % 3 ];
	s.feed('activity', { all: true, c, gone: [] });
	await sleep(300);
	/* how long the page is busy with one message */
	const t = await p.eval(() => new Promise((ok) => { window.busy = 0; new PerformanceObserver((l) => l.getEntries().forEach((e) => window.busy = Math.max(window.busy, e.duration))).observe({ entryTypes: [ 'longtask' ] }); setTimeout(ok, 50); })
		.then(() => 1));
	for (let k = 0; k < 5; k++) { for (const m in c) c[m] = [ c[m][0] + M, 0, 0 ]; s.feed('activity', { c, gone: [] }); await sleep(150); }
	const busy = await p.eval(() => window.busy);
	is(t && busy < 150, 'a message of all of them is drawn quickly', busy);
}, { change: (r) => {
	for (let i = 0; i < 250; i++) r.answers['luci-rpc.getHostHints'][`02:00:5E:00:10:${i.toString(16).padStart(2, '0').toUpperCase()}`] = { name: `Device ${i}`, ipaddrs: [ `198.51.100.${i}` ], ip6addrs: [] };
} });

test('clients: the panel of one', 'g2425g', 'admin/clients', async (p, is, s) => {
	const { PC } = s.router.macs;
	await ready(p, s, 'activity');
	await p.click('.u-tbl tbody tr', 'Desk PC');
	await p.until(() => document.querySelector('.u-pnl .u-pnl-tabs'), 'the panel');
	await p.eval(() => [ ...document.querySelectorAll('.u-pnl-tabs button') ].find((b) => /Insights/.test(b.textContent + b.title + b.ariaLabel + b.dataset.tip)).click());
	for (const v of [ 4, 6 ]) {
		s.feed('activity', { all: v == 4, c: { [PC]: [ v * M, 1 * M, 0 ] }, gone: [] });
		is(await p.until((v) => document.querySelector('.u-pnl').textContent.includes(`↓${v}.0 Mbps`), `${v} Mbps`, 2000, v).catch(() => false), `the panel's rate: ${v}`);
	}
});

test('insights: totals go on, and stay right when nlbwmon books', 'g2425g', 'admin/insights', async (p, is, s) => {
	const { PC } = s.router.macs, k = `${PC} 6 443`, G = 1e9;
	await ready(p, s, 'usage');
	const row = s.router.nlbw.data[0];	/* PC, HTTPS: 6 GB down */
	is(await shows(p, 'HTTPS', 'Download', '8.0 GB'), 'what is stored (6 and 2 GB)');
	s.feed('usage', { all: true, zeros: 1, c: { [k]: [ 1 * G, 0, 0, 0 ] } });
	is(await shows(p, 'HTTPS', 'Download', '8.0 GB'), 'the first message: counted from here on');
	await p.until(() => true, '', 100).catch(() => {}); await sleep(300);
	s.feed('usage', { zeros: 1, c: { [k]: [ 2 * G, 0, 0, 0 ] } });
	is(await shows(p, 'HTTPS', 'Download', '10.0 GB'), 'two more, not booked yet: on top of it');
	/* booked: 2 GB go into the stored total, the sums go on */
	row[4] += 2 * G;
	s.feed('usage', { zeros: 2, c: { [k]: [ 2.5 * G, 0, 2 * G, 0 ] } });
	is(await shows(p, 'HTTPS', 'Download', '10.5 GB'), 'booked: once, not twice');
	s.feed('usage', { zeros: 2, c: { [k]: [ 3 * G, 0, 2 * G, 0 ], [`${PC} 17 9999`]: [ 1 * G, 0, 0, 0 ] } });
	is(await shows(p, 'HTTPS', 'Download', '11.0 GB'), 'and goes on');
	is(await shows(p, '9999', 'Download', '1.0 GB'), 'a new application comes by itself');
	const n = p.calls.filter((c) => c.call == 'file.exec').length;
	await p.eval(() => [ ...document.querySelectorAll('select') ].find((x) => x.ariaLabel == 'Accounting period' && ((x.value = '2026-12-01'), x.dispatchEvent(new Event('change')))));
	for (const end = Date.now() + 3000; s.wants('usage') && Date.now() < end; await sleep(50));
	is(!s.wants('usage'), 'a stored period needs no feed', n);
});

test('insights: says when the totals are too low', 'mt41p', 'admin/insights', async (p, is) => {
	await p.until(() => document.querySelector('.u-tbl tbody tr'), 'the table');
	is(await p.eval(() => document.querySelector('.u-ins').textContent.includes('too low')), 'hardware NAT that is not counted');
});

test('a page without traffic asks for none', 'g2425g', 'admin/settings/overview', async (p, is, s) => {
	await sleep(2500);
	is(!s.wants('activity') && !s.wants('usage'), 'no feed');
});

async function run({ name, id, path, what, o }) {
	const t0 = Date.now(), say = [], is = (ok, text, got) => { checks++; if (ok !== true && !(ok && typeof ok != 'string')) { failed++; say.push(`    FAILED ${text}${typeof ok == 'string' ? `: ${ok}` : got === undefined ? '' : `: ${JSON.stringify(got)}`}`); } };
	const s = await serve(id, o.change), p = await browser.page({ width: 1900, height: 900 });
	try {
		o.before?.(s);
		await p.goto(s.at(path));
		await what(p, is, s);
		is(!p.errors.length, 'no error or warning in the console', p.errors);
		is(!p.outside.length, 'nothing asked outside this computer', p.outside);
	}
	catch (e) { checks++; failed++; say.push(`    FAILED ${e.stack}`, `    console: ${JSON.stringify(p.errors)}`); }
	await p.close().catch(() => {});
	s.close();
	console.log([ `  ${say.length ? 'FAILED' : 'ok'} ${name} (${((Date.now() - t0) / 1000).toFixed(1)} s)`, ...say ].join('\n'));
}

const list = tests.filter((t) => !process.argv[3] || t.name.includes(process.argv[3]));
await Promise.all([ 1, 2, 3 ].map(async () => { for (let t; (t = list.shift()); ) await run(t); }));
await browser.close();
console.log(`live pages: ${checks - failed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
