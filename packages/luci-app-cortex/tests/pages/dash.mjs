/*
 * The dashboard in a real browser (Chromium), on a busy made-up home
 * (dashdata.mjs): the chart's views, choices and hover box, the connections'
 * tabs, the folding column, the widgets, and a phone moved with a finger.
 *   node dash.mjs <chromium>
 */
import { sleep } from './cdp.mjs';
import { suite } from './suite.mjs';
import { busy, firstDay, logo, restarted } from './dashdata.mjs';

const { test, run } = await suite('dashboard');
const PHONE = { page: { width: 390, height: 844, phone: true } };
const chart = (p) => p.until(() => document.querySelector('.u-plot .u-line.down')?.getAttribute('d')?.length > 50, 'the chart');
const lines = (p) => p.eval(() => [ 'u-line.down', 'u-line.up', 'u-line.lat', 'u-line.loss', 'u-blocks', 'u-bars' ].filter((c) => document.querySelector(`.u-plot .${c}`)).join(' '));
const kv = (p, name) => p.eval((name) => [ ...document.querySelectorAll('.u-dcol .u-kv') ].find((r) => r.firstChild.textContent.startsWith(name))?.lastChild.textContent, name);
const text = (p, sel) => p.eval((sel) => document.querySelector(sel)?.textContent ?? '', sel);
const open = { change: busy };

test('the chart: what it has, and what its boxes take away', 'g2425g', 'admin/dashboard', async (p, is) => {
	await chart(p);
	await p.until(() => document.querySelector('.u-plot .u-line.lat') && document.querySelector('.u-plot .u-blocks'), 'latency and devices');
	is(await lines(p) == 'u-line.down u-line.up u-line.lat u-line.loss u-blocks', 'all five of them', await lines(p));
	for (const [ box, gone ] of [ [ 'Avg. Latency', 'u-line.lat' ], [ 'Packet Loss', 'u-line.loss' ], [ 'WiFi Devices', 'u-blocks' ] ]) {
		await p.click(`.u-dbox[aria-label="${box}"]`);
		is(!(await lines(p)).includes(gone), `${box}: gone without its box`);
	}
	await p.eval(() => { const s = document.querySelector('.u-dway select'); s.value = 'down'; s.dispatchEvent(new Event('change')); });
	is(await lines(p) == 'u-line.down', 'download alone', await lines(p));
	const b = await p.box('.u-plot .u-chart');
	await p.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: b.x + b.w * .5, y: b.y + 90 });
	await p.until(() => !document.querySelector('.u-dash-tip').hidden, 'the box with the values');
	const tip = await text(p, '.u-dash-tip');
	is(/Avg\. Download↓.*bps.*Max\. Download↓.*bps/.test(tip) && !/Upload|Latency/.test(tip), 'the hover box says what is drawn', tip);
}, open);

test('the chart: another range, and where the data begins', 'g2425g', 'admin/dashboard', async (p, is) => {
	await chart(p);
	await p.click('.u-drange button', '1M');
	is(await p.until(() => /^Data since /.test(document.querySelector('.u-plot-note:not([hidden])')?.textContent), 'the note').catch(() => false), 'a month says since when there is data');
	is(await p.until(() => document.querySelector('.u-dbox[aria-label="Avg. Latency"]').disabled == !document.querySelector('.u-plot .u-line.lat'), 'latency').catch(() => false), 'latency: a box only with its data');
	await p.click('.u-drange button', '1h');
	await p.until(() => document.querySelector('.u-plot-note').hidden, 'no note');
	is((await text(p, '.u-plot .u-chart-x')).endsWith('Now'), 'the time axis ends now');
}, open);

test('the chart: WiFi and Flows', 'g2425g', 'admin/dashboard', async (p, is, s) => {
	await chart(p);
	await p.click('.u-chart-bar .u-cap button', 'WiFi');
	is(await p.until(() => [ ...document.querySelector('.u-chart-bar > select').options ].map((o) => o.text).join() == 'All Radios,2.4 GHz,5 GHz', 'the radios').catch(() => false), 'its radios');
	is(!(await text(p, '.u-dboxes')).includes('Latency'), 'no latency of WiFi');
	await p.click('.u-chart-bar .u-cap button', 'Flows');
	await p.until(() => document.querySelector('.u-plot .u-bars.allowed') && document.querySelector('.u-plot .u-bars.blocked'), 'columns');
	is(/Allowed[\d,.\s]+Blocked[\d,.\s]+/.test(await text(p, '.u-dboxes')), 'both totals', await text(p, '.u-dboxes'));
	s.router.answers['cortex.flows.status'] = { mode: 'off', running: false };
	await p.click('.u-drange button', '1W');
	is(await p.until(() => /Not Recorded/.test(document.querySelector('.u-chart-box').textContent), 'the reason').catch(() => false), 'not recorded: it says so');
	const count = s.router.answers['cortex.flows.counts'];
	s.router.answers['cortex.flows.status'] = { mode: 'all', running: true, oldest: 1 };
	s.router.answers['cortex.flows.counts'] = (q) => ({ ...count(q), bars: undefined });
	await p.click('.u-drange button', '1D');
	is(await p.until(() => /Needs an Update/.test(document.querySelector('.u-chart-box').textContent), 'the reason').catch(() => false), 'an older recorder: it says so');
	await p.click('.u-chart-bar .u-cap button', 'Internet');
	await chart(p);
}, open);

test('the connections: tabs and health bars', 'g2425g', 'admin/dashboard', async (p, is) => {
	await chart(p);
	await p.until(() => document.querySelectorAll('.u-dhealth i').length > 5, 'the health bars');
	const n = await p.eval(() => document.querySelectorAll('.u-dtabs button').length);
	is(n == 2 && n == await p.eval(() => document.querySelectorAll('.u-dhrow').length), 'a tab and a bar for each connection', n);
	is(await p.eval(() => { const b = document.querySelector('.u-dhealth').getBoundingClientRect(), c = document.querySelector('.u-plot .u-chart').getBoundingClientRect(); return Math.abs(b.left - c.left) < 2 && Math.abs(b.right - c.right) < 2; }), 'the bars line up with the chart');
	const was = await kv(p, 'IPv4 Address');
	await p.click('.u-dtabs button:last-child');
	is(await kv(p, 'IPv4 Address') != was, 'the other one has its own address');
	is(!(await p.eval(() => !!document.querySelector('.u-dcol .u-dlat'))), 'latency is not measured there');
	await p.click('.u-dtabs button:first-child');
	is(await kv(p, 'IPv4 Address') == was && await p.eval(() => !!document.querySelector('.u-dcol .u-dlat')), 'and back');
}, open);

test('the column folds and stays so', 'mt41p', 'admin/dashboard', async (p, is) => {
	await chart(p);
	const wide = () => p.eval(() => Math.round(document.querySelector('.u-dmain').getBoundingClientRect().width));
	const was = await wide();
	await p.click('.u-dfold');
	is(await wide() == was + 288, 'the chart has its place', await wide() - was);
	await p.send('Page.reload'); await sleep(300); await chart(p);
	is(await p.eval(() => !document.querySelector('.u-dcol').offsetWidth), 'still folded after a new load');
	await p.click('.u-dfold');
	is(await wide() == was, 'and back');
}, open);

test('widgets: as many pictures as fit, chosen and moved in the drawer', 'g2425g', 'admin/dashboard', async (p, is) => {
	await p.until(() => document.querySelectorAll('.u-dtop-c.clients .u-tile-i').length == 17, 'the clients');
	const inside = () => p.eval(() => { const r = document.querySelector('.u-dtop').getBoundingClientRect().right; return [ ...document.querySelectorAll('.u-dtop .u-tile-i:not([hidden])') ].every((t) => t.getBoundingClientRect().right <= r); });
	is(await inside(), 'none is cut off');
	is(await p.eval(() => !document.querySelector('.u-dband button:nth-child(3)')), 'no button for a band that the router does not have');
	await p.click('.u-dlink');
	await p.click('.u-wgroup[data-k="channels"] label');
	is(await p.until(() => document.querySelector('.u-dchanw'), 'channels').catch(() => false), 'a widget more');
	await p.click('.u-wreorder');
	await p.eval(() => document.querySelector('.u-wgroup[data-k="wifi"] .u-wgrip').dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp' })));
	is(await p.eval(() => document.querySelector('.u-dgrid').firstChild.classList.contains('u-dwifi')), 'WiFi first');
	await p.click('.u-wrestore');
	is(await p.eval(() => document.querySelector('.u-dgrid').firstChild.classList.contains('u-dtop') && !document.querySelector('.u-dchanw')), 'as it was');
}, open);

test('a phone: a finger moves the pictures, never the page sideways', 'g2425g', 'admin/dashboard', async (p, is) => {
	await chart(p);
	await p.until(() => document.querySelectorAll('.u-dtop-c.clients .u-tile-i').length == 17, 'the clients');
	const drag = async (sel, dx, dy) => {
		await p.eval((sel) => document.querySelector(sel).scrollIntoView({ block: 'center', behavior: 'instant' }), sel);
		await sleep(300);
		const b = await p.eval((sel) => { const b = document.querySelector(sel).getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height }; }, sel), x = b.x + Math.min(b.w, 360) * .8, y = b.y + Math.min(b.h / 2, 300);
		await p.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [ { x, y } ] });
		for (let i = 1; i <= 8; i++) { await p.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [ { x: x + dx * i / 8, y: y + dy * i / 8 } ] }); await sleep(16); }
		await p.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
		await sleep(250);
	};
	const side = () => p.eval(() => [ window.scrollX, document.documentElement.scrollWidth - innerWidth ].join());

	await drag('.u-dtop-r', -220, 0);
	is(await p.eval(() => document.querySelector('.u-dtop-r').scrollLeft) > 100, 'the row of pictures moved');
	is(await side() == '0,0', 'the page did not', await side());
	/* the row glides on after the finger has left it: put back only once it stands still */
	await p.eval(async () => { const e = document.querySelector('.u-dtop-r'); for (let was = -1, still = 0, n = 0; still < 10 && n < 200; n++) { still = e.scrollLeft == was ? still + 1 : 0; was = e.scrollLeft; await new Promise((r) => setTimeout(r, 30)); } e.scrollLeft = 0; });
	const cut = await p.eval(() => { const l = document.querySelector('.u-dtop-r').getBoundingClientRect().left; return [ ...document.querySelectorAll('.u-dtop-r .u-tile-l, .u-dtop-h') ].filter((e) => e.getBoundingClientRect().left < l).map((e) => e.textContent); });
	is(!cut.length, 'no name is cut off at the left', cut);
	is(await p.eval(() => Math.abs(document.querySelector('.u-dtop-h').getBoundingClientRect().left - document.querySelector('.u-dtop').getBoundingClientRect().left - 13) < 1.5), 'and the row begins where the others do');
	is(await p.eval(() => innerWidth) == 390, 'the page is as wide as the screen', await p.eval(() => innerWidth));
	for (const sel of [ '.u-chart-bar', '.u-plot', '.u-dwifi', '.u-console' ]) {
		await drag(sel, -200, 0);
		is(await side() == '0,0', `nor at ${sel}`, await side());
	}
	const top = await p.eval(() => scrollY);
	await drag('.u-plot', 0, -200);
	is(await p.eval(() => scrollY) != top, 'over the chart the page still moves up and down');
}, { ...open, ...PHONE });

test('the first half hour behind another router', 'rh821', 'admin/dashboard', async (p, is, s) => {
	await chart(p);
	await p.until(() => document.querySelector('.u-dtop-c.apps .u-appi') && document.querySelectorAll('.u-dhealth i').length > 1 && /B$/.test([ ...document.querySelectorAll('.u-dcol .u-kv') ].find((r) => /^(Monthly Data|Data) Usage/.test(r.textContent))?.lastChild.textContent), 'the cards');
	is(await p.eval(() => [ ...document.querySelector('.u-chart-bar > select').options ].map((o) => o.text).join()) == 'Example Fibre,Example Net', 'the line that is passed on first, and no sum', await p.eval(() => [ ...document.querySelector('.u-chart-bar > select').options ].map((o) => o.text).join()));
	is(await p.eval(() => [ ...document.querySelectorAll('.u-dtabs button') ].map((b) => b.textContent).join()) == 'Example Fibre,Example Net', 'the same names on the tabs');
	is(await p.eval(() => document.querySelector('.u-drange .active').textContent) == '1h', 'an hour, while there is no more to see');
	is(await kv(p, 'Passed to') == 'LAN 1' && await kv(p, 'Primary DNS') == '203.0.113.53' && await kv(p, 'IPv4 Address') == '203.0.113.20', 'what it is passed to, and its addresses');
	is(/^Built /.test(await kv(p, 'OpenWrt')) && !/r0/.test(await text(p, '.u-dcol')), 'a day, not r0');
	const rows = await p.eval(() => [ ...document.querySelectorAll('.u-dcol .u-console:first-child .u-kv') ].map((r) => Math.round(r.getBoundingClientRect().height)));
	is(new Set(rows).size == 1 && rows[0] == 28, 'every row one line', rows.join());
	const bars = await p.eval(() => [ ...document.querySelectorAll('.u-dhealth') ].map((b) => { const w = b.getBoundingClientRect().width; return [ ...b.children ].reduce((n, i) => n + i.getBoundingClientRect().width, 0) / w; }));
	is(bars.length == 2 && bars.every((w) => w > .35 && w < .55), 'a bar for each, without holes, from the start on', bars.join());
	is(await text(p, '.u-doff') == 'WiFi is off.Turn On WiFi' && !(await p.eval(() => !!document.querySelector('.u-dtop-c.aps, .u-dretry, .u-druler'))), 'no dead scales');
	is(await text(p, '.u-dtop-c.clients .u-tiles') == 'Router on LAN 1', 'the router behind is a client, by a name that stays', await text(p, '.u-dtop-c.clients'));
	is(!(await p.eval(() => !!document.querySelector('.u-dcallsw'))), 'no phone without an account');
	const tiles = await p.eval(() => [ ...document.querySelectorAll('.u-dtop-c.apps .u-tile-i') ].map((t) => `${t.textContent.trim()}:${t.querySelector('.u-appi use')?.getAttribute('href').split('#')[1] ?? t.querySelector('.u-appi').className.split(' ')[1]}`));
	is(tiles[0] == 'YouTube:a-youtube' && tiles.includes('HHotstar:letter') && tiles.at(-1) == 'Other:i-ellipsis' && tiles.length == 12, 'applications with their icons, the rest last', tiles.join());
	await p.click('.u-dtabs button:last-child');
	is(await p.eval(() => !!document.querySelector('.u-dcol .u-dlat')) && await kv(p, 'Example Net') == '100%', 'this router\'s own way out has latency', await kv(p, 'Example Net'));
	await p.click('.u-chart-bar .u-cap button', 'Flows');
	await p.until(() => /Nothing Blocked Yet/.test(document.querySelector('.u-chart-box').textContent), 'what is recorded');
	is(await p.eval(() => !!document.querySelector('.u-chart-box a[href$="admin/insights"]')), 'and the way to the setting');
	/* an older recorder: kinds of traffic, and only what is an application */
	s.router.answers['cortex.flows.apps'] = {};
	await p.send('Page.reload'); await sleep(300);
	await p.until(() => document.querySelector('.u-dtop-c.apps .u-tile-i'), 'kinds');
	is(await p.eval(() => [ ...document.querySelectorAll('.u-dtop-c.apps .u-tile-i') ].map((t) => t.textContent.trim()).join()) == 'HTTPS', 'no ping and no DNS among the applications');
}, { change: firstDay });

/* what the router counted on the line itself */
const counted = (gaps, ok) => (r) => {
	const d = new Date(), days = Array.from({ length: d.getDate() }, (x, i) => [ Math.floor(new Date(d.getFullYear(), d.getMonth(), i + 1).getTime() / 1000), i ? 0 : 3e9, i ? 0 : 1e9, gaps ]);
	r.answers['cortex.wan.usage'] = { now: Math.floor(Date.now() / 1000), lines: { wan: { since: days[0][0], counted: ok, days, hours: [] } } };
};
test('the usage of the month is the line\'s own', 'g2425g', 'admin/dashboard', async (p, is) => {
	await chart(p);
	await p.until(() => [ ...document.querySelectorAll('.u-dcol .u-kv') ].some((r) => /^Monthly Data Usage/.test(r.textContent) && /B$/.test(r.lastChild.textContent)), 'the row');
	is(/^4(\.0+)? G/.test(await p.eval(() => [ ...document.querySelectorAll('.u-dcol .u-kv') ].find((r) => /^Monthly/.test(r.textContent)).lastChild.textContent)), 'down and up together');
	is(await p.eval(() => /router's own traffic.*Counted since/.test(document.querySelector('.u-dcol .u-kv .u-muted[data-tip*="own traffic"]')?.dataset.tip)), 'what it means, behind the "i"');
}, { change: counted(0, true) });

const row = (p, n) => p.eval((n) => [ ...document.querySelectorAll('.u-dcol .u-kv') ].find((r) => r.textContent.startsWith(n))?.lastChild.textContent, n);
const unknown = (r) => { busy(r); counted(5, false)(r); };
test('a line that the router cannot count', 'g2425g', 'admin/dashboard', async (p, is) => {
	await p.until(() => /Not known/.test(document.querySelector('.u-plot-note:not([hidden])')?.textContent), 'the chart says so');
	await p.until(() => document.querySelector('.u-plot .u-line.lat')?.getAttribute('d')?.length > 50 && document.querySelector('.u-plot .u-blocks.conn'), 'latency and devices stay');
	await p.until(() => [ ...document.querySelectorAll('.u-dcol .u-kv') ].some((r) => /^Throughput/.test(r.textContent) && /Not known$/.test(r.textContent)), 'and the throughput');
	await sleep(1500);	/* live points too */
	is(!(await p.eval(() => !!document.querySelector('.u-plot :is(.u-line.down, .u-line.up)'))), 'no curve of the traffic');
	is(/^At least 4(\.0+)? G/.test(await row(p, 'Monthly Data Usage')), 'the usage is the least there was', await row(p, 'Monthly Data Usage'));
}, { change: unknown });

test('a minute of the month was not counted', 'g2425g', 'admin/dashboard', async (p, is) => {
	await chart(p);
	await p.until(() => [ ...document.querySelectorAll('.u-dcol .u-kv') ].some((r) => /^Monthly.*At least/.test(r.textContent)), 'the usage says so');
	is(!(await p.eval(() => /Not known/.test(document.querySelector('.u-dash').textContent))), 'and nothing else does, as now everything is counted');
}, { change: counted(1, true) });

test('a month of which nothing was counted', 'g2425g', 'admin/dashboard', async (p, is) => {
	await p.until(() => [ ...document.querySelectorAll('.u-dcol .u-kv') ].some((r) => /^Monthly.*Not known$/.test(r.textContent)), 'Not known');
}, { change: (r) => { counted(5, false)(r); r.answers['cortex.wan.usage'].lines.wan.days.forEach((d) => { d[1] = d[2] = 0; }); } });

test('after two planned restarts', 'rh821', 'admin/dashboard', async (p, is) => {
	await chart(p);
	const r = await p.eval(() => { const l = document.querySelector('.u-plot .u-line').getBoundingClientRect(), b = document.querySelector('.u-plot').getBoundingClientRect(); return { said: document.querySelector('.u-chart-box').textContent, wide: l.width / b.width }; });
	is(!/Needs More Data/.test(r.said) && r.wide > .85, 'the chart still shows the hour', r);
	is(/^1[0-9]m/.test(await kv(p, 'System Uptime')), 'of a router that started a few minutes ago', await kv(p, 'System Uptime'));
}, { change: restarted });

test('a provider has its logo', 'g2425g', 'admin/dashboard', async (p, is) => {
	await p.until(() => document.querySelectorAll('.u-dhlbl img').length == 2 && [ ...document.querySelectorAll('.u-dhlbl img') ].every((i) => i.naturalWidth), 'before each bar', 15000);
	is(!(await p.eval(() => !!document.querySelector('.u-dhlbl .u-dmarkl'))), 'and no letter');
}, { ...open, page: { logo } });

for (const id of [ 'g2425g', 'mt41p', 'h660', 'rh821' ])
	for (const dark of [ false, true ])
		test(`${id}, ${dark ? 'dark' : 'light'}: nothing sticks out at any width`, id, 'admin/dashboard', async (p, is) => {
			await chart(p);
			for (const width of [ 1900, 1310, 1000, 800 ]) {
				await p.send('Emulation.setDeviceMetricsOverride', { width, height: 900, deviceScaleFactor: 1, mobile: false });
				await sleep(150);
				const out = await p.eval(() => [ ...document.querySelectorAll('.u-dash .u-box') ].filter((b) => { const r = b.getBoundingClientRect(); return [ ...b.querySelectorAll('*') ].some((e) => { const q = e.getBoundingClientRect(); return q.width && !e.closest('.u-chart-bar, .u-tiles') && q.right > r.right + 1; }); }).map((b) => b.className));
				is(!out.length && await p.eval(() => document.documentElement.scrollWidth <= innerWidth), `${width} px`, out.join());
			}
		}, { ...open, page: { dark } });

await run();
