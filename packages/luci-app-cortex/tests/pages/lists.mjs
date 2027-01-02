/*
 * The lists in a real browser (Chromium), on a made-up home with something in
 * every column (listdata.mjs) and on a router's first day: what a list shows when
 * it opens, its filters, its side panel, and the same on a phone.
 *   node lists.mjs <chromium>
 */
import { sleep } from './cdp.mjs';
import { suite } from './suite.mjs';
import { firstDay } from './dashdata.mjs';
import { AWAY, BLOCKED, PHONE, TABLET, lists, mac } from './listdata.mjs';

const { test, run } = await suite('lists');
const home = { change: lists }, first = { change: firstDay };
const rows = (p) => p.eval(() => [ ...document.querySelectorAll('#view .u-tbl tbody tr[data-key]') ].map((r) => r.dataset.key));
const some = (p) => p.until(() => document.querySelector('#view .u-tbl tbody tr[data-key]'), 'the list');
/* with the WiFi's answers, which come after the first picture */
const all = (p) => p.until(() => [ ...document.querySelectorAll('#view .u-tbl tbody tr[data-key] td') ].some((d) => d.textContent == 'WiFi 5, 2x2'), 'the WiFi clients');
const side = (p) => p.eval(() => document.querySelector('.u-sidep-in').textContent);
const press = (p, sel, text) => p.eval((sel, text) => { const e = [ ...document.querySelectorAll(sel) ].find((b) => (b.getAttribute('aria-label') || b.textContent).trim() == text); e?.click(); return !!e; }, sel, text);
/* a client's line, by its address, and the cell under a title */
const cell = (p, key, col) => p.eval((key, col) => {
	const t = document.querySelector('#view .u-tbl'), i = [ ...t.tHead.rows[0].cells ].findIndex((c) => c.textContent.trim() == col);

	return t.querySelector(`tr[data-key="${key}"]`)?.cells[i]?.textContent.trim();
}, key, col);
const facts = (p) => p.eval(() => Object.fromEntries([ ...document.querySelectorAll('.u-pnl .u-kv') ].map((r) => [ r.firstChild.textContent, r.lastChild.textContent ])));

test('clients: who is here, the busiest first', 'g2425g', 'admin/clients', async (p, is) => {
	await some(p);
	await p.until(() => document.querySelector('.u-sidep-in').textContent.includes('Blocked(2)'), 'who is blocked');
	await all(p);
	const l = await rows(p);

	is(l.length == 18 && l.includes(BLOCKED), 'all that are online, also who is blocked', l);
	is(l[0] == mac(17) && l[l.length - 1] == mac(0), 'by their traffic', [ l[0], l[l.length - 1] ]);
	is(await cell(p, PHONE, 'Technology') == 'WiFi 4, 2x2' && await cell(p, PHONE, 'Channel') == '6 (2.4 GHz, 20 MHz)', 'standard and channel in words', [ await cell(p, PHONE, 'Technology'), await cell(p, PHONE, 'Channel') ]);
	is(/^Anna's Phone 00:13/.test(await cell(p, PHONE, 'Name')), 'two of one name: the end of the address', await cell(p, PHONE, 'Name'));
	is(await cell(p, mac(0), 'Connection') == 'LAN 1', 'the port by its name', await cell(p, mac(0), 'Connection'));
	is(await p.eval(() => document.querySelector('#view .u-tbl-foot').hidden), 'a short list has no pager');
	is(await press(p, '.u-side-links button', 'Clear Filters'), 'Clear Filters');
	is((await rows(p)).length == 18 && await p.eval(() => [ ...document.querySelectorAll('.u-side-links button') ].find((b) => b.textContent == 'Clear Filters').disabled), 'shows all, and has nothing more to clear', (await rows(p)).length);
	is(await p.eval(() => { const c = [ ...document.querySelectorAll('.u-fb .u-check') ].find((x) => x.dataset.of == 'Acme Phones'); c?.querySelector('input').click(); return !!c; }), 'a maker from the box');
	is((await rows(p)).length == 4, 'only that maker\'s', (await rows(p)).length);
}, home);

test('clients: a column sorts when its title is pressed', 'g2425g', 'admin/clients', async (p, is) => {
	await some(p);
	await press(p, '#view .u-tbl-sort', 'IP Address');
	const l = await rows(p);

	is(l[0] == mac(0) && await p.eval(() => document.querySelector('#view th[aria-sort]')?.textContent) == 'IP Address', 'by address', l.slice(0, 3));
}, home);

test('clients: the panel', 'g2425g', 'admin/clients', async (p, is, s) => {
	await all(p);
	await p.eval((m) => document.querySelector(`#view tr[data-key="${m}"]`).click(), PHONE);
	await p.until(() => document.querySelector('.u-pnl .u-kv'), 'the panel');
	const f = await facts(p), head = await p.eval(() => document.querySelector('.u-pnl .u-pid').textContent);

	is(/Acme Phone 15/.test(head) && head.includes('Ch. 6 (2.4 GHz, 20 MHz)') && head.includes(PHONE.toLowerCase()), 'model, address, channel', head);
	is(f['IP Address'] == '192.0.2.13' && f.Streams == '2 down, 1 up' && !('Standard in Use' in f) && !('Width in Use' in f) && /%$/.test(f['TX Retries']) && f.Vendor == 'Acme Phones' && f.OS == 'Example OS 9', 'one list with all of it', f);
	for (let i = 0; i < 3; i++) { s.feed('activity', { all: !i, c: { [PHONE]: [ 1e6 * (i + 1), 1e5, 0 ] }, gone: [] }); await sleep(1000); }
	is(await p.eval(() => /L|C/.test(document.querySelector('.u-plive .u-line.down')?.getAttribute('d') ?? '')), 'its rates are drawn as they come');
	await p.eval(() => document.querySelectorAll('.u-pnl [role=tab]')[1].click());
	is(await p.until(() => document.querySelector('.u-pevs')?.textContent.includes('Connected to Home (2.4 GHz)') && document.querySelector('.u-pevs').textContent.includes('Got the address 192.0.2.13'), 'the log', 5000).catch(() => false), 'the log in words', await p.eval(() => document.querySelector('.u-pevs')?.textContent));
}, home);

test('clients: the Settings tab and the icons', 'g2425g', 'admin/clients', async (p, is) => {
	await all(p);
	is(!p.calls.some((c) => /clientset/.test(c)) && await p.eval(() => !performance.getEntriesByType('resource').some((r) => /clientset/.test(r.name))), 'not loaded before somebody asks');
	await p.eval((m) => document.querySelector(`#view tr[data-key="${m}"]`).click(), mac(2));
	await p.until(() => document.querySelector('.u-pnl .u-kv'), 'the panel');
	await p.eval(() => document.querySelectorAll('.u-pnl [role=tab]')[2].click());
	await p.until(() => document.querySelector('.u-pnl .u-pdanger'), 'the tab');
	is(await p.eval(() => [ 'Hostname', 'Name (Alias)', 'Vendor', 'Model', 'Note', 'Fixed IP Address' ].every((l) => document.querySelector(`.u-pnl input[aria-label="${l}"]`)) && document.querySelector('.u-pnl input[aria-label="Fixed IP Address"]').value == '192.0.2.12'), 'all its fields, and the address that is kept');
	is(await p.eval(() => [ ...document.querySelectorAll('.u-pnl .u-pdanger-i') ].map((b) => b.textContent).join()) == 'Block,Remove', 'Block and Remove');
	await p.eval(() => document.querySelectorAll('.u-pnl [role=tab]')[0].click());
	await p.eval(() => document.querySelector('.u-icon-edit').click());
	is(await p.until(() => document.querySelectorAll('.u-icon-grid button').length > 5, 'the icons', 5000).catch(() => false), 'the icons to choose from');
}, home);

test('clients: observability', 'g2425g', 'admin/clients', async (p, is) => {
	await all(p);
	await p.eval((m) => document.querySelector(`#view tr[data-key="${m}"]`).click(), PHONE);
	await p.until(() => document.querySelector('.u-pact'), 'the panel');
	await p.eval(() => document.querySelector('.u-pact').click());
	await p.until(() => document.querySelector('.u-obs-logs td + td'), 'the log of it', 8000);
	is(await p.eval(() => document.querySelector('.u-obs tr.sel')?.dataset.key) == PHONE && await p.eval(() => document.querySelector('.u-pnl').ariaHidden == 'true'), 'opens with that client chosen, and the panel goes');
	is(/Disconnected from Home/.test(await p.eval(() => document.querySelector('.u-obs-logs').textContent)) && await p.eval(() => document.querySelectorAll('.u-obs .u-tl-ev').length) == 3, 'what happened');
	is(await p.until(() => document.querySelectorAll('.u-obs-card svg .u-line').length >= 3, 'the charts', 5000).catch(() => false), 'traffic and delay');
	await p.eval((m) => document.querySelector(`#view tr[data-key="${m}"]`).click(), mac(0));
	is(await p.until(() => document.querySelector('.u-obs-way').textContent.includes('Desk PC') && document.querySelector(".u-obs-logs").textContent.includes("Got the address 192.0.2.10") && !/Home/.test(document.querySelector('.u-obs-logs').textContent), 'another one', 5000).catch(() => false), 'another one: its own log, and no longer the first one\'s log');
}, home);

test('clients: the addresses', 'g2425g', 'admin/clients#view=ip', async (p, is) => {
	await some(p);
	await p.until((m) => document.querySelector(`#view tr[data-key="${m}"]`), 'a reservation of a device that is away', 5000, AWAY);
	is((await rows(p)).length == 19 && await cell(p, AWAY, 'Status') == 'Offline' && await cell(p, AWAY, 'Lease Type') == 'Fixed', 'all that are here, and who has an address kept', (await rows(p)).length);
	is(await cell(p, PHONE, 'Lease Type') == 'Dynamic' && /202\d/.test(await cell(p, PHONE, 'Expiration Time')) && await cell(p, mac(8), 'Expiration Time') == '-', 'until when a lease lasts, and none for a fixed one');
	is(/Fixed\(3\)/.test(await side(p)), 'filters of its own', await side(p));
}, home);

test('clients: the first day, a router behind this one', 'rh821', 'admin/clients', async (p, is) => {
	await some(p);
	const l = await rows(p);

	is(l.length == 1 && await cell(p, l[0], 'Connection') == 'LAN 1' && await cell(p, l[0], 'Technology') == '1 GbE', 'by the port it is on', [ l, await cell(p, l[0], 'Connection'), await cell(p, l[0], 'Technology') ]);
	is(await p.eval(() => [ ...document.querySelectorAll('.u-sidep-in .u-check') ].filter((c) => /\(0\)/.test(c.textContent)).every((c) => c.querySelector('input').disabled)), 'what nobody has can not be picked');
}, first);

test('clients: a phone', 'g2425g', 'admin/clients', async (p, is) => {
	await some(p);
	is(await p.eval(() => document.documentElement.scrollWidth <= innerWidth), 'nothing sticks out');
	await p.eval((m) => document.querySelector(`#view tr[data-key="${m}"]`).click(), PHONE);
	await p.until(() => document.querySelector('.u-pnl .u-kv'), 'the panel');
	await sleep(400);
	is(await p.eval(() => { const r = document.querySelector('.u-pnl').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && [ ...document.querySelectorAll('.u-pnl .u-kv, .u-pnl .u-pid') ].every((e) => e.getBoundingClientRect().right <= innerWidth); }), 'the panel fits');
}, { ...home, page: { width: 390, height: 844, phone: true } });

/* -- Topology -- */

const names = (p) => p.eval(() => [ ...document.querySelectorAll('.u-tnode-l') ].map((t) => t.textContent));
const drawn = (p) => p.until(() => document.querySelectorAll('.u-topo-links .wifi').length > 10, 'the WiFi clients');
const inView = (p) => p.eval(() => { const c = document.querySelector('.u-topo').getBoundingClientRect(), r = document.querySelector('.u-tnode[href*="device=self"]').getBoundingClientRect(); return Math.abs((r.left + r.right - c.left - c.right) / 2) < c.width / 3 && r.top > c.top && r.bottom < c.bottom; });
const tick = (p, text) => p.eval((text) => { const c = [ ...document.querySelectorAll('.u-sidep-in label') ].find((l) => l.textContent.replace(/\(\d+\)$/, '').trim() == text); c?.querySelector('input').click(); return !!c; }, text);

test('topology: who hangs where', 'g2425g', 'admin/topology', async (p, is) => {
	await drawn(p);
	const l = await names(p);

	is(l.includes('Example Net') && l.includes('Router') && l.includes('Desk PC') && l.length == 20, 'the provider, the router and all that are online', l);
	is(await p.eval(() => document.querySelectorAll('.u-topo-links path:not(.wifi)').length == 4 && !!document.querySelector('.u-topo-links .wifi.u-ok')), 'wired and WiFi lines');
	is(await inView(p), 'the router is in the middle');
	is(!/Pending|STP/.test(await side(p)), 'no filter that can never do anything');
	is(await tick(p, 'Wired') && (await names(p)).length == 6, 'a filter', await names(p));
	is(await press(p, '.u-side-links button', 'Clear Filters') && (await names(p)).length == 21, 'Clear Filters shows all, also who is away', (await names(p)).length);
	is(await tick(p, 'Ports and Radios') && (await names(p)).includes('LAN 1') && (await names(p)).includes('5 GHz'), 'the ports and radios between them', await names(p));
	await p.eval(() => document.querySelector('[data-branch="port:lan1"]').dispatchEvent(new MouseEvent('click', { bubbles: true })));
	is(!(await names(p)).includes('Desk PC') && await p.eval(() => document.querySelector('[data-branch="port:lan1"] text').textContent) == '+1', 'a folded branch');
}, home);

test('topology: a client opens its panel', 'g2425g', 'admin/topology', async (p, is) => {
	await drawn(p);
	await tick(p, 'Selection Spotlight');
	await p.eval((m) => document.querySelector(`[data-mac="${m}"]`).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })), PHONE);
	await p.until(() => document.querySelector('.u-pnl .u-kv'), 'the panel');
	is((await facts(p))['IP Address'] == '192.0.2.13' && await p.eval(() => location.pathname.endsWith('/topology')), 'here, not on another page');
	is(await p.eval((m) => document.querySelector(`[data-mac="${m}"]`).matches('.sel:not(.dim)') && !document.querySelector('.u-tnode[href*="device=self"]').matches('.dim') && document.querySelectorAll('.u-tnode.dim').length == 16, PHONE), 'its way to the Internet stays bright');
	await p.eval(() => document.querySelector('.u-pnl-x').click());
	is(await p.until(() => !document.querySelector('.u-tnode.dim, .u-tnode.sel') && !location.hash, 'closed').then(() => true, () => false), 'and all of it when the panel is closed');
}, home);

test('topology: infrastructure', 'g2425g', 'admin/topology', async (p, is) => {
	await drawn(p);
	await press(p, '.u-sidep-in .u-cap button', 'Infrastructure');
	is(await p.eval(() => [ ...document.querySelectorAll('.u-tcard-t') ].map((t) => t.textContent).join()) == 'Example Net,Example Mobile,Router', 'a card for each connection and the router');
	is(await p.eval(() => [ ...document.querySelectorAll('.u-tchip .u-tcard-n') ].map((t) => t.textContent).join()) == 'Fibre,USB tethering', 'and the ports they come in at', await p.eval(() => [ ...document.querySelectorAll('.u-tchip .u-tcard-n') ].map((t) => t.textContent).join()));
}, home);

test('topology: the first day, a router behind this one', 'rh821', 'admin/topology', async (p, is) => {
	await p.until(() => document.querySelector('.u-topo').textContent.includes('Example Fibre'), 'the provider');
	const l = await names(p);

	is(l.join() == 'Example Fibre,Router,Router on LAN 1', 'from the fibre through this router to the one behind it', l);
	await press(p, '.u-sidep-in .u-cap button', 'Infrastructure');
	is(await p.eval(() => document.querySelector('.u-topo').textContent.includes('Passed on to LAN 1') && document.querySelectorAll('.u-tcard').length == 3), 'the same as cards', await p.eval(() => document.querySelector('.u-topo').textContent));
}, first);

test('topology: a phone', 'g2425g', 'admin/topology', async (p, is) => {
	await drawn(p);
	is(await p.eval(() => document.documentElement.scrollWidth <= innerWidth) && await inView(p), 'nothing sticks out, the router in the middle');
}, { ...home, page: { width: 390, height: 844, phone: true } });

/* -- Devices -- */

const ours = (p) => p.eval(() => document.querySelector('#view tr[data-key="self"]').click());
const asked = (p, name) => p.eval((n) => performance.getEntriesByType('resource').some((r) => r.name.includes(n)), name);

test('devices: this router and its panel', 'g2425g', 'admin/devices', async (p, is) => {
	await some(p);
	await p.until(() => document.querySelector('#view tr[data-key="self"]').textContent.includes('36 (80 MHz)') && document.querySelector('#view tbody').textContent.includes('Example Net'), 'its radios and the provider');
	is(await p.until(() => /[GM]B/.test(document.querySelector('#view tr[data-key="self"]').textContent), 'the sum', 5000).then(() => true, () => false), 'what went through it in 24 hours');
	is(await cell(p, 'self', 'Type') == 'Gateway' && await cell(p, 'self', 'Uplink') == 'Fibre' && await cell(p, 'self', 'Parent Device') == 'Example Net', 'what it is and where it hangs', [ await cell(p, 'self', 'Uplink'), await cell(p, 'self', 'Parent Device') ]);
	is(!await asked(p, 'devicepanel'), 'the panel is not loaded before somebody asks');
	await ours(p);
	await p.until(() => document.querySelector('.u-ptbl tbody tr'), 'the panel');
	is(await p.eval(() => document.querySelectorAll('.u-pmap .u-port').length) == 5 && await p.eval(() => [ ...document.querySelectorAll('.u-pmap .u-port') ].every((t) => t.ariaLabel && !/lan\d|pon/.test(t.ariaLabel))), 'its ports and the fibre, each with a name');
	is(await p.eval(() => document.querySelectorAll('.u-ptbl tbody tr').length) == 10 && await p.eval(() => document.querySelector('.u-ptbl tbody tr').textContent) == 'Desk PCLANLAN 1', 'the first ten that are connected');
	await press(p, '.u-pshown button', 'Show All');
	is(await p.eval(() => document.querySelectorAll('.u-ptbl tbody tr').length) > 10 && !await p.eval(() => document.querySelector('.u-pshown')), 'and all of them');
	is(await press(p, '.u-pnl .u-cap-line button', 'Example Mobile') && (await facts(p))['IP Address'] && await p.eval(() => document.querySelector('.u-pnl .u-cap-line [aria-pressed=true], .u-pnl .u-cap-line .on')?.textContent) == 'Example Mobile', 'the other Internet connection');
	is(!await asked(p, 'deviceset'), 'nor its settings');
	await p.eval(() => document.querySelectorAll('.u-pnl [role=tab]')[1].click());
	is(await p.until(() => /LAN 3: Disconnected/.test(document.querySelector('.u-plines')?.textContent), 'the log', 5000).then(() => true, () => false), 'the history in words', await p.eval(() => document.querySelector('.u-plist')?.textContent));
	await p.eval(() => document.querySelectorAll('.u-pnl [role=tab]')[2].click());
	is(await p.until(() => document.querySelector('.u-pnl input[type=text]')?.value == 'Router' && /Restart/.test(document.querySelector('.u-pnl').textContent), 'the settings', 5000).then(() => true, () => false), 'its settings');
}, home);

test('devices: the first day, a router behind this one', 'rh821', 'admin/devices', async (p, is) => {
	await some(p);
	await p.until(() => document.querySelectorAll('#view tr[data-key]').length == 2 && document.querySelector('#view tbody').textContent.includes('Example Fibre'), 'both, and the provider');
	const l = await rows(p);

	is(l[0] == 'self' && await cell(p, l[1], 'Type') == 'Router' && await cell(p, l[1], 'Parent Device') == 'RouterLAN 1' && await cell(p, 'self', 'Parent Device') == 'Example Fibre', 'this one first, the other on LAN 1', [ l, await cell(p, l[1], 'Parent Device') ]);
	await p.eval((k) => document.querySelector(`#view tr[data-key="${k}"]`).click(), l[1]);
	await p.until(() => document.querySelector('.u-pnl .u-kv'), 'the panel');
	is((await facts(p)).Connection == 'LAN 1', 'its own panel, that of a client');
	await ours(p);
	is(await p.until(() => document.querySelectorAll('.u-pnl').length && [ ...document.querySelectorAll('.u-pnl') ].filter((n) => n.ariaHidden != 'true').length == 1 && document.querySelector('.u-ptbl'), 'one panel', 5000).then(() => true, () => false), 'one panel at a time');
}, first);

test('devices: a phone', 'g2425g', 'admin/devices', async (p, is) => {
	await some(p);
	await ours(p);
	await p.until(() => document.querySelector('.u-ptbl tbody tr'), 'the panel');
	await sleep(400);
	is(await p.eval(() => document.documentElement.scrollWidth <= innerWidth && [ ...document.querySelectorAll('.u-pnl .u-kv, .u-ptbl, .u-pmap') ].every((e) => e.getBoundingClientRect().right <= innerWidth)), 'nothing sticks out');
}, { ...home, page: { width: 390, height: 844, phone: true } });

test('topology: this router opens its panel', 'g2425g', 'admin/topology', async (p, is) => {
	await drawn(p);
	await p.eval(() => document.querySelector('.u-tnode[href*="device=self"]').dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })));
	is(await p.until(() => document.querySelector('.u-ptbl tbody tr'), 'the panel', 8000).then(() => true, () => false) && await p.eval(() => location.pathname.endsWith('/topology')), 'here, not on another page');
}, home);

/* -- Ports -- */

test('ports: what is at each, and the fibre', 'g2425g', 'admin/ports', async (p, is) => {
	await some(p);
	await p.until(() => document.querySelector('#view tr[data-key="pon0"]')?.textContent.includes('Example Net'), 'the provider');
	is((await rows(p)).join() == 'lan1,lan2,lan4,pon0', 'those in use, by their number, the fibre last', await rows(p));
	is(await cell(p, 'lan1', 'Connection') == 'Desk PC' && await cell(p, 'lan1', 'Connected IP') == '192.0.2.10' && await cell(p, 'lan2', 'Connection') == 'Living Room TV and 1 more', 'who is there', [ await cell(p, 'lan1', 'Connection'), await cell(p, 'lan2', 'Connection') ]);
	is(await cell(p, 'pon0', 'Name') == 'Fibre' && await cell(p, 'pon0', 'Operation') == 'Internet' && await cell(p, 'pon0', 'Speed') == '-', 'the fibre by its name, and no speed made up');
	is(!/PoE|STP|Time Machine|Last Seen/.test(await p.eval(() => document.body.textContent)), 'nothing the router can not know');
	is(await p.until(() => /^48$/.test(document.querySelector('#view tr[data-key="lan2"] .u-warn')?.textContent), 'the score', 5000).then(() => true, () => false) && await cell(p, 'lan1', 'Anomaly') == '0' && await cell(p, 'pon0', 'Anomaly') == '-', 'how sound each link is, nothing about the fibre', [ await cell(p, 'lan1', 'Anomaly'), await cell(p, 'pon0', 'Anomaly') ]);
	is(await tick(p, 'Fair') && (await rows(p)).join() == 'lan2', 'a filter for it', await rows(p));
	await tick(p, 'Fair');
	await tick(p, 'Stats');
	is(await p.eval(() => [ ...document.querySelectorAll('#view .u-tbl th') ].map((t) => t.textContent).join()).then((t) => /Download,Upload/.test(t)), 'Stats adds the rates');
	await tick(p, 'Event Timeline');
	is(await p.eval(() => !document.querySelector('.u-tl').getClientRects().length), 'the timeline goes');
	await press(p, '.u-side-links button', 'Clear Filters');
	is((await rows(p)).join() == 'lan1,lan2,lan3,lan4,pon0', 'Clear Filters shows all', await rows(p));
}, home);

test('ports: the panel', 'g2425g', 'admin/ports', async (p, is) => {
	await some(p);
	is(!await asked(p, 'portpanel'), 'not loaded before somebody asks');
	await p.eval(() => document.querySelector('#view tr[data-key="lan2"] .u-c-select input').click());
	await p.until(() => document.querySelector('.u-pnl select'), 'its networks');
	const title = () => p.eval(() => document.querySelector('.u-pnl-title').textContent);

	is(await title() == 'LAN 2 Settings' && await p.eval(() => location.hash) == '#port=lan2', 'opens with its settings', await title());
	await p.eval(() => document.querySelectorAll('.u-pnl [role=tab]')[1].click());
	await p.until(() => document.querySelector('.u-plines, .u-pnl .u-muted a'), 'its log');
	is(await title() == 'LAN 2 Stats' && (await facts(p)).Speed == '1 GbE' && await p.eval(() => [ ...document.querySelectorAll('.u-pnl .u-row-link') ].length) == 2, 'its state, and both that are there', await facts(p));
	is((await facts(p)).Cable == 'Fair' && (await facts(p))['Link Stability'] == 'Fair' && /9\.2K damaged packets arrived, the link went down 14 times since .*Try another cable/.test(await p.eval(() => document.querySelector('.u-pnl').textContent)), 'how sound its link was, and what to do', await facts(p));
	await p.eval(() => { location.hash = '#port=pon0'; });
	await p.until(() => document.querySelector('.u-pnl-title').textContent == 'Fibre Settings', 'the fibre');
	is(await p.eval(() => !document.querySelector('.u-pnl select') && /Example Net/.test(document.querySelector('.u-pnl').textContent)), 'the fibre has no VLANs, and leads to Internet');
	await p.eval(() => document.querySelector('.u-pnl-x').click());
	is(await p.eval(() => !location.hash && !document.querySelector('#view .u-c-select input:checked, #view tr.sel')), 'closed: nothing is chosen');
}, home);

test('ports: the first day, a router behind this one', 'rh821', 'admin/ports', async (p, is) => {
	await some(p);
	await p.until(() => document.querySelector('#view tbody').textContent.includes('Example Fibre'), 'the provider');
	is((await rows(p)).length == 2 && /^Router on LAN 1/.test(await cell(p, 'lan1', 'Connection')), 'the line that comes in, and where it goes', await rows(p));
}, first);

test('ports: a phone', 'g2425g', 'admin/ports', async (p, is) => {
	await some(p);
	is(await p.eval(() => document.documentElement.scrollWidth <= innerWidth && !document.querySelector('.u-tl').getClientRects().length), 'the list has the room, the timeline is off at first');
}, { ...home, page: { width: 390, height: 844, phone: true } });

/* ---- radios */
test('radios: each one, and what it does', 'g2425g', 'admin/radios', async (p, is) => {
	await some(p);
	is((await rows(p)).join() == 'radio0,radio1', 'both radios, 2.4 GHz first', await rows(p));
	is(await p.until(() => [ ...document.querySelectorAll('#view .u-tbl tbody tr[data-key]') ].every((r) => /[GM]B/.test(r.textContent)), 'the sum of 24 hours', 5000).then(() => true, () => false), 'what went over each in 24 hours');
	is(await p.until(() => /31\.0%/.test(document.querySelector('#view tr[data-key="radio0"]').textContent), 'Channel AI', 5000).then(() => true, () => false), 'the interference Channel AI measured');
	is(/^-\d+ dBm$/.test(await cell(p, 'radio0', 'Avg. Signal')) && +await cell(p, 'radio0', 'Clients') > 0, 'its clients and their signal', await cell(p, 'radio0', 'Avg. Signal'));
	is(await tick(p, '5 GHz') && (await rows(p)).join() == 'radio1', 'a filter', await rows(p));
	await press(p, '.u-sidep-in button, .u-sidep-in a', 'Clear Filters');
	is(await cell(p, 'radio0', 'Avg. Airtime') == '43.0%', 'the airtime of the day', await cell(p, 'radio0', 'Avg. Airtime'));
	is([ await cell(p, 'radio0', 'MIMO'), await cell(p, 'radio0', 'WiFi Generation') ].join() == '2x2,WiFi 4', 'streams and generation', [ await cell(p, 'radio0', 'MIMO'), await cell(p, 'radio0', 'WiFi Generation') ]);
	is(await tick(p, '2x2') && (await rows(p)).length == 2, 'the filter for streams', await rows(p));
	await press(p, '.u-sidep-in button, .u-sidep-in a', 'Clear Filters');
	await p.eval(() => document.querySelector('#view tr[data-key="radio0"]').click());
	is(await p.until(() => /Transmit Power/.test(document.querySelector('.u-pnl')?.textContent), 'the settings', 5000).then(() => true, () => false), 'a radio opens the router\'s settings');
	is(await p.until(() => document.querySelectorAll('.u-pnl .u-air-card .u-line').length >= 5, 'its charts', 5000).then(() => true, () => false), 'airtime, other networks, retries, packets and devices over the day', await p.eval(() => document.querySelectorAll('.u-pnl .u-air-card .u-line').length));
	const pnl = () => p.eval(() => document.querySelector('.u-pnl').textContent);
	is(/2\.4 GHz Key MetricsChannel: 6 \(20 MHz\)/.test(await pnl()) && /Airtime now: 45/.test(await pnl()) && !/5 GHz Key Metrics/.test(await pnl()), 'of the radio that was opened, and how busy it is now', (await pnl()).slice(0, 200));
	is(await cell(p, 'radio0', 'Avg. TX Retries') == '16.7%', 'the retries of the day', await cell(p, 'radio0', 'Avg. TX Retries'));
}, home);

test('radios: one that is set far too weak says so', 'g2425g', 'admin/radios', async (p, is) => {
	await some(p);
	const tip = (k) => p.eval((id) => document.querySelector(`#view tr[data-key="${id}"] .u-warn[data-tip*="Auto would allow"]`)?.dataset.tip ?? null, k);
	is(await p.until(() => document.querySelector('#view tr[data-key="radio0"] .u-warn[data-tip*="Auto would allow"]'), 'the warning', 5000).then(() => true, () => false), 'beside the power', await tip('radio0'));
	is(await tip('radio1') == null, 'not beside the other radio');
}, { change: (r) => { r.answers['luci-rpc.getWirelessDevices'].radio0.config.txpower = 8; } });

test('radios: nobody connected', 'rh821', 'admin/radios', async (p, is) => {
	await some(p);
	is((await rows(p)).length == 2 && await cell(p, 'radio0', 'Avg. Signal') == '-', 'no signal without clients, and no made-up number', await cell(p, 'radio0', 'Avg. Signal'));
}, first);

test('radios: WiFi 6, and a router that does not tell its streams', 'mt41p', 'admin/radios', async (p, is) => {
	await some(p);
	is([ await cell(p, 'radio1', 'WiFi Generation'), await cell(p, 'radio1', 'MIMO') ].join() == 'WiFi 6,-', 'nothing made up', [ await cell(p, 'radio1', 'WiFi Generation'), await cell(p, 'radio1', 'MIMO') ]);
}, { change: (r) => { r.answers['cortex.hw.radios'] = { phys: {} }; } });

test('devices: a line for each radio', 'g2425g', 'admin/devices', async (p, is) => {
	await some(p);
	await p.eval(() => document.querySelector('#view .u-tbl tbody tr[data-key]').click());
	is(await p.until(() => /2x2WiFi 4.*2x2WiFi 5/.test(document.querySelector('.u-prad')?.textContent), 'the radios', 5000).then(() => true, () => false), 'channel, streams, generation', await p.eval(() => document.querySelector('.u-prad')?.textContent));
}, home);

test('a dot says what it means', 'g2425g', 'admin/clients', async (p, is) => {
	await some(p);
	is(await p.until((m) => document.querySelector(`#view tr[data-key="${m}"] [role=img]`)?.ariaLabel == 'Blocked', 'who is blocked', 5000, BLOCKED).then(() => true, () => false), 'blocked, in words');
}, home);

/* ---- Insights > Activity */
const sums = (p) => p.eval(() => [ ...document.querySelectorAll('#view .u-tbl tbody tr') ].map((r) => r.textContent));
const about = (p) => p.eval(() => document.querySelector('.u-ins-metric').textContent);

test('activity: applications, and who used them', 'g2425g', 'admin/insights', async (p, is) => {
	await some(p);
	is((await rows(p))[0] == 'all' && /^All Traffic/.test((await sums(p))[0]), 'the sum of all on top', await sums(p));
	is(/^Doorbell ?[\d.]+ [GM]B \([\d.]+%\)$/.test(await cell(p, 'HTTPS', 'Top Client')), 'who used it most, and how much', await cell(p, 'HTTPS', 'Top Client'));
	await p.until(() => /Internet Activity.*B$/.test(document.querySelector('.u-ins-metric').textContent), 'the chart');
	const before = (await sums(p))[0];
	is(await tick(p, 'Anna\'s Phone') && await p.until(() => /^Anna's Phone/.test(document.querySelector('.u-ins-metric').textContent), 'its chart', 4000).then(() => true, () => false), 'one client: its own chart', await about(p));
	is((await sums(p))[0] != before && /Anna's Phone.*\(100\.0%\)/.test((await sums(p))[0]), 'and its own sums', await sums(p));
	await press(p, '.u-sidep-in button', 'Clear Filters');
	is((await sums(p))[0] == before && /^Internet/.test(await about(p)), 'cleared');
	await press(p, '.u-sidep-in button', 'Customize Columns');
	await p.eval(() => [ ...document.querySelectorAll('.u-colpick label') ].find((l) => l.textContent == 'Connections').querySelector('input').click());
	is(+await cell(p, 'all', 'Connections') > 100, 'more columns');
}, home);

test('activity: applications by the hour', 'g2425g', 'admin/insights', async (p, is) => {
	await p.until(() => document.querySelector('.u-aph-r'), 'the hours');
	const lines = () => p.eval(() => [ ...document.querySelectorAll('.u-aph-r:not(.u-aph-x)') ].map((r) => `${r.firstChild.textContent} ${r.lastChild.textContent} ${r.querySelectorAll('i').length}`));

	is((await lines()).length == 5 && /^YouTube [\d.]+K 24$/.test((await lines())[0]), 'the busiest first, 24 hours each', await lines());
	await press(p, '.u-aph button', 'Show All (13)');
	is((await lines()).length == 13, 'all of them', await lines());
}, home);

test('activity: an older recorder knows no hours', 'g2425g', 'admin/insights', async (p, is) => {
	await some(p);
	is(await p.until(() => document.querySelector('.u-aph'), 'the box', 4000).then(() => true, () => false) && await p.eval(() => document.querySelector('.u-aph').hidden), 'nothing in its place');
}, { ...home, change: (r) => { home.change?.(r); r.answers['cortex.flows.app_hours'] = {}; } });

test('activity: clients of one application', 'g2425g', 'admin/insights', async (p, is) => {
	await some(p);
	await p.eval(() => [ ...document.querySelectorAll('input[name="ins-anchor"]') ][0].click());
	is(await cell(p, PHONE, 'Client') != null && /^Anna's Phone/.test(await cell(p, PHONE, 'Client')), 'the table shows clients', await rows(p));
	is(await tick(p, 'SSH') && (await rows(p)).length > 2 && (await sums(p)).slice(1).every((t) => /SSH/.test(t)), 'who used it', await sums(p));
}, home);

test('activity: a line that is passed on', 'rh821', 'admin/insights', async (p, is) => {
	is(await p.until(() => /The router behind counts/.test(document.querySelector('#view').textContent), 'the words', 5000).then(() => true, () => false), 'says who counts');
	is(!/No Internet connection/.test(await p.eval(() => document.querySelector('#view').textContent)) && /B$/.test(await about(p)), 'the chart is of the line', await about(p));
}, first);

/* ---- Logs */
const said = (p) => p.eval(() => [ ...document.querySelectorAll('#view .u-tbl tbody tr') ].map((r) => [ ...r.cells ].slice(0, 3).map((c) => c.textContent).join(' | ')));

test('logs: what happened, in words', 'g2425g', 'admin/status/logs/events', async (p, is) => {
	await p.until(() => /Anna's Phone/.test(document.querySelector('#view tbody')?.textContent), 'the names');
	const l = await said(p);
	for (const t of [ "Client Devices | WiFi Client Connected | Anna's Phone connected to Home (2.4 GHz).", 'Ethernet Ports | Port Disconnected | LAN 3 was disconnected.', 'Internet and WAN | Internet Down | WAN is down.',
		'Security | SSH Sign-in Failed | A wrong SSH password for root, from 192.0.2.10.', 'Security | Blocked by Firewall | 198.51.100.7 was blocked from reaching 203.0.113.20, port 23.', 'Software Updates | Update | Version 1.2 is ready to install' ]) is(l.includes(t), t, l);
	is(!l.some((t) => /AP-STA|DHCPACK|phy\d|netifd/.test(t)), 'no line of a program as it is', l);
	await p.eval(() => [ ...document.querySelectorAll('.u-tgl-row') ].find((r) => /Similarity/.test(r.textContent)).querySelector('input').click());
	is((await said(p)).filter((t) => /198\.51\.100\.7/.test(t)).join() == 'Security | Blocked by Firewall | 198.51.100.7 was blocked from reaching 203.0.113.20, port 23. (3 times)', 'the same again and again is one row', await said(p));
	is(await tick(p, 'Security') && (await said(p)).every((t) => /^Security/.test(t)) && (await said(p)).length == 4, 'a category', await said(p));
	await press(p, '.u-sidep-in button', 'Clear Filters');
	is(await tick(p, "Anna's Phone") && (await said(p)).length > 3 && (await said(p)).every((t) => /Anna's Phone/.test(t)), 'one client', await said(p));
}, home);

/* ---- Settings */
const box = (p, title) => p.eval((t) => [ ...document.querySelectorAll('.u-sbox') ].filter((b) => b.querySelector('.u-sbox-h span')?.textContent == t).map((b) => [ ...b.querySelectorAll('tr') ].map((r) => [ ...r.cells ].map((c) => c.textContent.trim()).join(' | ')))[0], title);

test('settings: the overview has every area', 'g2425g', 'admin/settings/overview', async (p, is) => {
	await p.until(() => (document.querySelector('#view').textContent.match(/↑ \d+%\d+ ms/g) ?? []).length == 2, 'latency and peak use');
	await p.until(() => ![ ...document.querySelectorAll('#view .u-stbl td') ].some((d) => d.textContent == '…'), 'what the WiFi says', 8000);
	const net = await box(p, 'Internet');
	is(net[0] == 'Name | Interface | ISP | IPv4 Address | IPv6 Address | Uptime | Peak Util. | Latency' && net.length == 3, 'the connections', net);
	is(/^Example Net \| Fibre \| Example Net \| 203\.0\.113\.20 \| 2001:db8:1::\/56 \| .* \| ↓ \d+%↑ \d+% \| \d+ ms$/.test(net[1]), 'what is known of one', net);
	is(/^Home \| LAN \| This router \| 2\.4 GHz5 GHz \| \d+ \| WPA2$/.test((await box(p, 'WiFi'))[1]), 'a WiFi network', await box(p, 'WiFi'));
	for (const t of [ 'Networks', 'VPN Server', 'Content Filter', 'Network Lists' ]) is(await box(p, t), t, t);
}, home);

test('settings: a line that is passed on is a connection too', 'rh821', 'admin/settings/overview', async (p, is) => {
	await p.until(() => /\d+ ms/.test(document.querySelector('#view').textContent), 'latency');
	const net = await box(p, 'Internet');
	is(net.length == 3 && / \| - \| - \| [^|]+ \| - \| -$/.test(net[1]), 'its address, peak use and latency are the other router\'s', net);
}, first);

test('settings: excluding a channel and another country wait for Save', 'g2425g', 'admin/settings/wifi', async (p, is) => {
	const links = () => p.eval(() => [ ...document.querySelectorAll('#u-plan .u-slinks button') ].map((b) => b.textContent));
	await p.until(() => document.querySelector('.u-cp-tog'), 'the plan');
	is(!(await links()).includes('Save Channel Plan'), 'nothing to save', await links());
	await p.eval(() => document.querySelector('.u-cp-tog').click());
	is((await links()).includes('Save Channel Plan') && await p.eval(() => document.querySelectorAll('.u-cp-grid .u-cp-off').length) > 0, 'an excluded channel', await links());
	await press(p, '#u-plan .u-slinks button', 'Discard');
	is(!(await links()).includes('Save Channel Plan') && await p.eval(() => document.querySelector('.u-cp-cc select').value) == 'IN', 'discarded', await links());
}, home);

/* what a page sends to the router when somebody applies it */
const sent = (s) => { const l = []; for (const m of [ 'add', 'set', 'delete' ]) s.router.answers[`uci.${m}`] = (q) => { l.push([ m, q.config, q.section ?? q.type, q.values ?? q.options ?? null ]); return m == 'add' ? { section: 'new1' } : {}; }; return l; };
const shown = (p, text) => p.eval((t) => [ ...document.querySelectorAll('.u-sinfo.warn') ].some((e) => e.textContent.includes(t) && e.getClientRects().length > 0), text);

test('settings: spanning tree and the LAN zone are real switches', 'g2425g', 'admin/settings/networks', async (p, is, s) => {
	const l = sent(s);
	await p.until(() => document.querySelector('.u-nw-glob input[value=stp]'), 'the switches');
	is(await p.eval(() => !document.querySelector('.u-nw-glob input[disabled]')), 'nothing greyed out');
	is(!await shown(p, 'pause'), 'no warning before');
	await p.eval(() => { document.querySelector('.u-nw-glob input[value=stp]').click(); document.querySelector('.u-nw-glob input[value=block]').click(); });
	is(await shown(p, 'pause for about 20 seconds') && await shown(p, 'clients of a VPN server'), 'what it does to the network, before it is applied');
	await press(p, '.u-nw-glob .u-ebar button', 'Apply Changes');
	await p.sleep?.(1500);
	for (let i = 0; i < 40 && l.length < 2; i++) await new Promise((r) => setTimeout(r, 100));
	is(l.some(([ , c, n, v ]) => c == 'network' && n == 'brlan' && v.stp == '1') && l.some(([ , c, , v ]) => c == 'firewall' && v.forward == 'REJECT') && l.length == 2, 'only these two', l);
}, home);

test('settings: mDNS between the networks somebody picks', 'g2425g', 'admin/settings/networks', async (p, is, s) => {
	const l = sent(s), row = (t) => p.eval((x) => [ ...document.querySelectorAll('.u-nw-glob .u-frow') ].find((r) => r.textContent.startsWith(x))?.getClientRects().length > 0, t);
	const tick = (i) => p.eval((n) => [ ...document.querySelectorAll('.u-nw-glob .u-frow') ].find((r) => r.textContent.startsWith('Networks')).querySelectorAll('input')[n].click(), i);
	await p.until(() => document.querySelector('.u-nw-glob input[value=custom]'), 'the setting');
	is(await p.eval(() => document.querySelector('.u-nw-glob input[value=off]').checked) && !await row('Networks'), 'off at first, and no networks to pick');
	await p.eval(() => document.querySelector('.u-nw-glob input[value=custom]').click());
	is(await row('Networks') && await shown(p, 'also those of guests'), 'the networks, and who sees what');
	await tick(0);
	await press(p, '.u-nw-glob .u-ebar button', 'Apply Changes');
	is(await p.eval(() => /at least two/.test(document.querySelector('.u-nw-glob').textContent)) && !l.length, 'one network is not enough', l);
	await tick(1);
	await press(p, '.u-nw-glob .u-ebar button', 'Apply Changes');
	for (let i = 0; i < 40 && !l.length; i++) await new Promise((r) => setTimeout(r, 100));
	await new Promise((r) => setTimeout(r, 300));
	is(l.length == 1 && l[0][1] == 'mdns_repeater' && l[0][3].enabled == '1' && l[0][3].network.join() == 'lan,guest', 'the switch and its networks, nothing else', l);
}, home);

test('settings: a network that goes leaves mDNS too', 'g2425g', 'admin/settings/networks', async (p, is, s) => {
	const was = s.router.answers['uci.get'], l = sent(s);
	s.router.answers['uci.get'] = (a) => a.config == 'mdns_repeater' ? { values: { main: { '.name': 'main', '.type': 'mdns_repeater', enabled: '1', network: [ 'lan', 'guest' ] } } } : was(a);
	await p.eval(() => location.reload());
	await p.until(() => document.querySelector('.u-nw-glob input[value=custom]')?.checked, 'it is on');
	await p.eval(() => [ ...document.querySelectorAll('.u-set tbody tr, .u-set .u-tbl tr') ].find((r) => /guest/i.test(r.textContent)).click());
	await p.until(() => [ ...document.querySelectorAll('button') ].some((b) => /Remove/.test(b.textContent)), 'its panel');
	await p.eval(() => [ ...document.querySelectorAll('button') ].find((b) => /Remove/.test(b.textContent)).click());
	await p.until(() => document.querySelector('.modal button, dialog button, [role=dialog] button'), 'the question');
	await p.eval(() => [ ...document.querySelectorAll('.modal button, dialog button, [role=dialog] button') ].filter((b) => /Remove/.test(b.textContent)).at(-1).click());
	for (let i = 0; i < 40 && !l.some(([ , c ]) => c == 'mdns_repeater'); i++) await new Promise((r) => setTimeout(r, 100));
	const m = l.find(([ , c ]) => c == 'mdns_repeater')?.[3];
	is(m?.enabled == '0' && m.network.join() == 'lan', 'one network is left, so it is off', l);
}, home);

test('settings: no mDNS where the router does not have it', 'mt41p', 'admin/settings/networks', async (p, is) => {
	await p.until(() => document.querySelector('.u-nw-glob input[value=stp]'), 'the switches');
	is(!await p.eval(() => /mDNS/.test(document.querySelector('.u-nw-glob').textContent)), 'not a word of it');
}, home);

test('settings: flow control off and on again', 'g2425g', 'admin/settings/internet', async (p, is, s) => {
	const l = sent(s), sw = () => p.eval(() => [ ...document.querySelectorAll('.u-frow') ].find((r) => r.textContent.startsWith('Flow Control'))?.querySelector('input')?.click());
	await p.until(() => /In use on 3 of 4 ports/.test(document.querySelector('#view').textContent), 'what the ports say');
	await sw();
	is(await shown(p, 'Every network cable pauses'), 'the warning');
	await p.eval(() => [ ...document.querySelectorAll('.u-ebar button') ].find((b) => b.textContent == 'Apply Changes' && b.getClientRects().length).click());
	for (let i = 0; i < 40 && l.length < 8; i++) await new Promise((r) => setTimeout(r, 100));
	is(l.filter(([ m ]) => m == 'add').length == 4 && l.every(([ m, c ]) => c == 'network') && /"pause":"0","asym_pause":"0"/.test(JSON.stringify(l)), 'each socket, and not the fibre', l);
}, home);

/* the cards at the left: which are there, and the one picked */
const cards = (p) => p.eval(() => [ ...document.querySelectorAll('.u-sc button') ].map((b) => (b.ariaSelected == 'true' ? '*' : '') + b.querySelector('strong').textContent).join());

test('settings: the kinds of VPN are cards', 'g2425g', 'admin/settings/vpn', async (p, is) => {
	await p.until(() => document.querySelector('.u-sc .on'), 'the cards');
	is(await cards(p) == '*VPN Server,IKEv2,VPN Client,Site-to-Site VPN,Tailscale,AmneziaWG', 'all of them, the server first', await cards(p));
	await press(p, '.u-sc button strong', 'VPN Client');
	is(/,\*VPN Client,/.test(await cards(p)) && await p.eval(() => location.hash) == '#client', 'another one, and its address', await cards(p));
}, home);

test('settings: the VPN page opens on the card of its address', 'g2425g', 'admin/settings/vpn#s2s', async (p, is) => {
	await p.until(() => document.querySelector('.u-sc .on'), 'the cards');
	is(/\*Site-to-Site VPN/.test(await cards(p)), 'Site-to-Site', await cards(p));
}, home);

test('settings: domains that are blocked and allowed', 'g2425g', 'admin/settings/cybersecure#filter', async (p, is, s) => {
	const l = sent(s), box = '.u-split-b textarea[aria-label="Blocked Domains"]';
	await p.until(() => document.querySelector('.u-split-b textarea'), 'the lists');
	is(await p.eval((b) => document.querySelector(b).value, box) == 'ads.example.net', 'what is blocked now');
	const type = (v) => p.eval((b, v) => { const t = document.querySelector(b); t.value = v; t.dispatchEvent(new Event('input', { bubbles: true })); }, box, v);
	await type('not a domain!');
	await press(p, '.u-split-b .u-ebar button', 'Apply Changes');
	await sleep(300);
	is(!l.length && await p.eval(() => document.querySelector('.u-split-b').textContent.includes('Enter domains')), 'no domain: said, and nothing sent', l);
	await type('ads.example.net\ntrack.example.org');
	await press(p, '.u-split-b .u-ebar button', 'Apply Changes');
	for (let i = 0; i < 40 && !l.length; i++) await sleep(100);
	await sleep(300);
	const v = Object.assign({}, ...l.map((x) => x[3]));
	is(l.every((x) => x[1] == 'adblock-fast') && String(v.blocked_domain) == 'ads.example.net,track.example.org' && !('allowed_domain' in v), 'only the list that changed', l);
}, home);

test('settings: what Flows records', 'g2425g', 'admin/settings/cybersecure#logging', async (p, is, s) => {
	const asked = [];
	s.router.answers['cortex.flows.set_mode'] = (q) => { asked.push(q.mode); s.router.answers['cortex.flows.status'] = { mode: q.mode, running: true }; return { mode: q.mode }; };
	await p.until(() => document.querySelector('input[name=cs-mode]:checked'), 'the choice');
	is(await p.eval(() => document.querySelector('input[name=cs-mode]:checked').value) == 'all', 'as it is');
	await p.eval(() => document.querySelector('input[name=cs-mode][value=blocked]').click());
	is(await p.until(() => { const c = document.querySelector('input[name=cs-mode]:checked'); return c?.value == 'blocked' && !c.closest('[inert]'); }, 'the new one', 5000).catch(() => false) && asked.join() == 'blocked', 'asked once, and shown', asked);
}, home);

test('settings: zones, a pair and the search', 'g2425g', 'admin/settings/policy/zones', async (p, is) => {
	const names = () => p.eval(() => [ ...document.querySelectorAll('[data-part=table] tbody tr') ].map((r) => r.textContent));
	const pair = () => p.eval(() => { const c = [ ...document.querySelectorAll('[data-part=matrix] button, [data-part=matrix] td') ].find((e) => e.textContent.startsWith('Allow All') && e.getClientRects().length); (c.querySelector('button') ?? c).click(); });
	const find = (v) => p.eval((v) => { const i = document.querySelector('.u-psearch'); i.value = v; i.dispatchEvent(new Event('input', { bubbles: true })); }, v);
	await p.until(() => document.querySelector('[data-part=table] tbody tr'), 'the policies');
	const all = (await names()).length;
	is(!await p.eval(() => /Hits/.test(document.querySelector('[data-part=table] thead').textContent)), 'no column that is always empty');
	await find('nas');
	is((await names()).length == 1 && /NAS web/.test((await names())[0]), 'the search', await names());
	await find('');
	await pair();
	is((await names()).length < all && await p.eval(() => /→/.test(document.querySelector('[data-part=pair]').textContent)), 'only the policies of a pair', (await names()).length);
	await press(p, '[data-part=pair] button', 'Clear zone filter');
	is((await names()).length == all, 'and all again', (await names()).length);
}, home);

test('settings: the policy table, its search and filters', 'g2425g', 'admin/settings/policy/table', async (p, is, s) => {
	const exec = s.router.answers['file.exec'];
	let looked = 0;

	s.router.answers['file.exec'] = (q) => { if (/policyhits/.test(q.command)) looked++; return exec(q); };
	const names = () => p.eval(() => [ ...document.querySelectorAll('.u-pt-main tbody tr') ].map((r) => r.cells[0].textContent));
	const find = (v) => p.eval((v) => { const i = document.querySelector('.u-pt-side > .u-search input'); i.value = v; i.dispatchEvent(new Event('input', { bubbles: true })); }, v);
	const choose = (group, of) => p.eval((g, of) => { const b = [ ...document.querySelectorAll('.u-pt-side .u-fgrp') ].find((x) => x.firstChild.textContent == g); [ ...b.querySelectorAll('.u-check') ].find((c) => c.dataset.of == of)?.querySelector('input').click(); }, group, of);
	await p.until(() => document.querySelector('.u-pt-main tbody tr'), 'the policies');
	const l = await names();
	is(l[0] == 'nas.lan' && l.includes('Allow Return External to Internal') && l.indexOf('Allow Return External to Internal') + 1 == l.indexOf('Reject External to Internal'), 'the own ones first, and two lines where only answers pass', l);
	is(!/WAN, WAN|, WAN, .*WAN/.test(await p.eval(() => document.querySelector('.u-pt-main tbody').textContent)), 'no connection twice');
	await find('kids');
	is((await names()).join() == 'Kids: No Internet', 'the search', await names());
	s.changed('config');
	await sleep(1500);
	is((await names()).join() == 'Kids: No Internet' && await p.eval(() => document.querySelector('.u-pt-side > .u-search input').value) == 'kids', 'still there when the page is new');
	await find('');
	await choose('Action', 'Forward');
	is((await names()).join() == 'NAS web,DNS to this router', 'a filter', await names());
	await press(p, '.u-pt-side button', 'Clear Filters');
	is((await names()).length == 25, 'and all again');
	const heads = () => p.eval(() => [ ...document.querySelectorAll('.u-pt-main th') ].map((t) => t.textContent).join());
	const hits = () => p.eval(() => Object.fromEntries([ ...document.querySelectorAll('.u-pt-main tbody tr') ].map((r) => [ r.cells[0].textContent, r.cells[r.cells.length - 1].textContent ])));

	is(!/Hits/.test(await heads()) && !looked, 'nobody asked how often they matched');
	await p.eval(() => [ ...document.querySelectorAll('.u-pt-side .u-check') ].find((c) => c.textContent == 'View Hits').querySelector('input').click());
	await p.until(() => [ ...document.querySelectorAll('.u-pt-main tbody tr') ].some((r) => r.lastChild.textContent == '1.2K'), 'the hits');
	is((await hits())['Kids: No Internet'] == '1.2K' && (await hits())['NAS web'] == '37' && (await hits())['nas.lan'] == '-' && looked == 1, 'and then how often', await hits());
}, home);

test('settings: routes, also one that refuses', 'g2425g', 'admin/settings/policy/routing', async (p, is) => {
	await p.until(() => document.querySelector('.u-pt-main tbody tr'), 'the routes');
	const l = await p.eval(() => [ ...document.querySelectorAll('.u-pt-main tbody tr') ].map((r) => [ ...r.cells ].map((c) => c.textContent).join('|')));
	is(l.includes('2001:db8:1::/56|-|-|Connected|-|Refused: no network uses these addresses') && !l.some((x) => /unreachable/.test(x)), 'in words', l);
}, home);

test('settings: an object without Internet', 'g2425g', 'admin/settings/policy/objects', async (p, is, s) => {
	const l = sent(s);
	await p.until(() => document.querySelector('.u-stbl tbody tr'), 'the objects');
	is(/Blocked at set times\|-\|/.test(await p.eval(() => [ ...document.querySelector('.u-stbl tbody tr').cells ].map((c) => c.textContent).join('|'))), 'its state; its own policy is no other user');
	await p.eval(() => document.querySelector('.u-stbl tbody tr').click());
	await p.until(() => document.querySelector('.u-form input[value=no]'), 'the editor', 8000);
	is(await p.eval(() => document.querySelector('.u-form input[value=no]').checked && document.querySelector('.u-form input[value=weekly]').checked), 'as it is');
	await p.eval(() => document.querySelector('.u-form input[value=daily]').click());
	await press(p, '.u-ebar button', 'Apply Changes');
	for (let i = 0; i < 40 && !l.length; i++) await sleep(100);
	await sleep(300);
	is(l.length > 0 && l.every(([ , c, n ]) => c == 'firewall' && n == 'rule3') && /weekdays/.test(JSON.stringify(l)), 'only its policy changes, and its name is not taken', l);
}, home);

test('settings: updates, the hour beside Daily', 'g2425g', 'admin/settings/updates', async (p, is) => {
	await p.until(() => document.querySelector('.u-upds .u-stbl tbody tr'), 'the firmware');
	const r = await p.eval(() => { const t = document.querySelector('.u-upds .u-stbl tbody tr'), c = [ ...t.cells ]; return [ c.length, c[4].textContent.includes('Daily') && !!c[4].querySelector('select'), t.getBoundingClientRect().height ]; });
	is(r[0] == 5 && r[1] && r[2] < 40, 'one line, with the hour', r);
}, home);

test('settings: management, old links find their part', 'g2425g', 'admin/settings/management#maintenance', async (p, is) => {
	await p.until(() => document.querySelector('[data-sec=controls]'), 'the page');
	const parts = await p.eval(() => [ ...document.querySelectorAll('.u-mgmt [data-sec]') ].map((x) => x.dataset.sec));
	is(parts.join() == 'backups,advanced,password,controls', 'all on one page', parts);
	const full = await p.eval(() => [ ...document.querySelectorAll('.u-mem') ].map((x) => [ parseFloat(x.querySelector('i').style.height), x.querySelector('small').textContent ]));
	is(full.length == 2 && full.every(([ h, t ]) => h > 0 && h <= 100 && /free of/.test(t)), 'memory and flash, as full as they are', full);
	await sleep(600);
	is(await p.eval(() => { const b = document.querySelector('[data-sec=controls]').getBoundingClientRect(); return b.top < innerHeight && b.bottom > 0; }), 'the part is in sight');
}, home);

test('settings: USB on a phone, every action in sight', 'g2425g', 'admin/settings/storage', async (p, is) => {
	await p.until(() => document.querySelector('.u-usb .u-stbl .btn'), 'the drives');
	const out = () => p.eval(() => [ ...document.querySelectorAll('.u-usb .u-stbl .btn') ].filter((b) => b.getBoundingClientRect().right > innerWidth).length);
	is(await p.eval(() => [ ...document.querySelectorAll('.u-usb .u-stbl tbody tr') ].every((r) => r.getBoundingClientRect().height < 40)), 'wide: one line each');
	await p.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
	await sleep(300);
	is(await out() == 0 && await p.eval(() => [ ...document.querySelectorAll('.u-usb .u-stbl .btn') ].some((b) => /Eject/.test(b.textContent))), 'Eject too', await out());
}, home);

/* the rows of a form: { label: value } */
const fields = (p) => p.eval(() => Object.fromEntries([ ...document.querySelectorAll('#view .u-frow') ].filter((r) => r.getClientRects().length).map((r) => [ r.querySelector('.u-flabel')?.firstChild?.textContent ?? '', r.lastChild.innerText.trim() ])));

test('clients: how well one was connected in 24 hours', 'g2425g', `admin/clients#client=${PHONE}`, async (p, is, s) => {
	const line = (ago, t) => `${((d) => `${d[0]} ${d[1]} ${String(+d[2]).padStart(2)} ${d[4]} ${d[3]}`)(new Date(Date.now() - ago * 1000).toString().split(' '))} daemon.notice hostapd: ${t} ${PHONE.toLowerCase()}\n`, was = s.router.answers['file.exec'];
	s.router.answers['file.exec'] = (a) => /logread/.test(a.command) ? { code: 0, stdout: [ line(9000, 'phy1-ap0: AP-STA-CONNECTED'), line(5000, 'phy0-ap0: AP-STA-CONNECTED'), line(4700, 'phy1-ap0: AP-STA-DISCONNECTED'), line(1900, 'phy0-ap0: AP-STA-DISCONNECTED'), line(900, 'phy1-ap0: AP-STA-CONNECTED') ].join('') } : was(a);
	await p.until(() => document.querySelectorAll('.u-pnl [role=tab]').length > 1, 'the panel');
	await p.eval(() => document.querySelectorAll('.u-pnl [role=tab]')[1].click());
	await p.until(() => document.querySelector('.u-air-bar i') && document.querySelector('.u-pevs li'), 'the strip and the log');
	const r = await p.eval(() => { const b = [ ...document.querySelectorAll('.u-air-bar i') ]; return { tones: [ ...new Set(b.map((x) => x.className)) ].sort().join(), wide: b.reduce((a, x) => a + parseFloat(x.style.width), 0), lines: document.querySelectorAll('.u-pnl .u-line.up, .u-pnl .u-line.retry').length, axis: [ ...document.querySelectorAll('.u-pnl .u-chart-y span') ].some((x) => x.textContent == '100%'), list: [ ...document.querySelectorAll('.u-air-list > div') ].map((x) => x.textContent), ring: document.querySelector('.u-air-ring').textContent, log: [ ...document.querySelectorAll('.u-pevs li') ].map((x) => x.textContent) }; });
	is(r.tones == 'ok,warn' && r.wide > 90 && r.wide < 95, 'good and fair times, and gaps while it was away', r);
	is(r.lines >= 2 && r.axis, 'signal and retries on a scale to 100%', r);
	is(r.ring == '2 radios' && /^2\.4 GHz20h/.test(r.list[0]) && /^5 GHz2h/.test(r.list[1]), 'how long on which radio', r.list);
	is(/^Connected to Home \(5 GHz\)-\d+ dBm/.test(r.log[0]) && /^Moved to Home \(2\.4 GHz\)-\d+ dBm/.test(r.log[3]) && /^Connected to/.test(r.log[4]), 'moved, or came back after a while; with the signal then', r.log);
}, home);

test('clients: what each direction of the link uses', 'g2425g', `admin/clients#client=${TABLET}`, async (p, is) => {
	/* the WiFi's answer can come after the panel */
	await p.until(() => /WiFi Standard/.test(document.querySelector('.u-pnl .u-pfacts')?.textContent), 'the panel with its WiFi');
	const f = await facts(p), std = await p.eval(() => document.querySelector('.u-pfacts')?.textContent);

	is(f.Streams == '2 down, 1 up' && f['Standard in Use'] == 'WiFi 5 down, WiFi 4 up' && f['Width in Use'] == '80 MHz down, 40 MHz up', 'streams, standard and width', f);
	is(/WiFi StandardWiFi 5/.test(std), 'the newer standard is the client\'s', std);
}, home);

test('clients: a wired one has no signal', 'g2425g', `admin/clients#client=${mac(0)}`, async (p, is) => {
	await p.until(() => document.querySelectorAll('.u-pnl [role=tab]').length > 1, 'the panel');
	await p.eval(() => document.querySelectorAll('.u-pnl [role=tab]')[1].click());
	await p.until(() => document.querySelector('.u-pnl .u-psec-chart'), 'its insights');
	is(await p.eval(() => !document.querySelector('.u-air') && !/Session Time|Signal Strength/.test(document.querySelector('.u-pnl').textContent)), 'nothing about WiFi');
}, home);

test('clients: what each used in 24 hours', 'g2425g', 'admin/clients', async (p, is) => {
	await p.until(() => document.querySelectorAll('#view tbody tr').length > 5, 'the list');
	const r = await p.eval(() => { const t = document.querySelector('#view table'), i = [ ...t.querySelectorAll('th') ].findIndex((h) => h.textContent.trim() == '24h Usage'); const c = [ ...t.querySelectorAll('tbody tr') ].map((x) => x.children[i]); return { i, have: c.filter((x) => /B$/.test(x.textContent.trim())).length, none: c.filter((x) => !/\d/.test(x.textContent)).length, tip: c.map((x) => x.querySelector('[data-tip]')?.dataset.tip).find(Boolean), total: [ ...t.querySelectorAll('th') ].some((h) => h.textContent.trim() == 'Total Usage') }; });
	is(r.i > 0 && r.have > 5 && r.none >= 2, 'a figure for who was counted, none made up', r);
	is(/^Since .*\n↓ .*↑ .*\nThese totals can be too low/s.test(r.tip), 'since when, and that it may be too low', r);
	is(!r.total, 'the total of the month is a column to add');
}, home);

test('ours: a working phone line', 'g2425g', 'admin/settings/hardware/phone', async (p, is) => {
	await p.until(() => document.querySelector('.u-stbl tbody tr'), 'the accounts');
	const f = await fields(p), t = await p.eval(() => document.querySelector('#view').innerText);
	is(f.Status == 'Running' && f['SIP Interface']?.includes('VoIP (DHCP, IPv4)'), 'the service in one line', f);
	is(t.includes('Registered with sip.example.net') && t.includes('pbx.example.net does not answer') && !/Hardware Status|Asking/.test(t), 'both accounts, and nothing of the hardware', t.slice(0, 300));
	is(!/\ba[12]\b/.test(t), 'no internal names');
	await p.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
	await sleep(300);
	is(await p.eval(() => [ ...document.querySelectorAll('#view .u-stbl td') ].every((c) => c.getBoundingClientRect().right <= innerWidth)), 'on a phone no column is out of sight');
}, home);

test('ours: TR-069, what the provider did', 'g2425g', 'admin/settings/management#cwmp', async (p, is) => {
	await p.until(() => document.querySelector('.u-stbl tbody tr'), 'the record');
	const f = await fields(p), fw = await p.eval(() => [ ...document.querySelectorAll('.u-stbl tbody tr') ].find((r) => r.cells[0].textContent == 'Firmware')?.cells[3].textContent);
	is(/Completed$/.test(f['Last Session']), 'the last session in words', f['Last Session']);
	is(f.Identity?.includes('Factory record') && f.Port == '', 'the port of the provider and the identity are here too', f);
	is(await p.eval(() => [ ...document.querySelectorAll('#view .btn') ].some((b) => b.textContent == 'Inform Now' && !b.disabled)), 'and Inform Now');
	is(fw == '1', 'a firmware that was not installed counts as ignored', fw);
	is(await p.eval(() => { const c = document.querySelector('.u-cap').getBoundingClientRect(); return c.top >= 0; }), 'the tabs are in sight');
}, home);

test('ours: the old address of TR-069', 'g2425g', 'admin/settings/hardware/phone#cwmp', async (p, is) => {
	await p.until(() => /management$/.test(location.pathname) && document.querySelector('.u-stbl tbody tr'), 'Management');
	is(await p.eval(() => location.hash) == '#cwmp', 'leads to its one page');
}, home);

test('ours: Tailscale', 'g2425g', 'admin/settings/vpn#tailscale', async (p, is) => {
	await p.until(() => document.querySelector('.u-stbl tbody tr'), 'the devices');
	const f = await fields(p);
	is(f.Status == 'Connected' && f.Tailnet == 'user@example.net' && !!f['Use Exit Node'], 'its state', f);
	is(!await p.eval(() => document.querySelector('#view').innerText.includes('Keep LAN access')), 'a choice for an exit node only with one');
}, home);

test('ours: the fibre', 'g2425g', 'admin/settings/internet#fibre', async (p, is) => {
	await p.until(() => document.querySelector('#u-fibre .u-frow'), 'the fibre');
	const f = await fields(p);
	is(f.Status == 'Registered with your provider (O5)' && /dBm/.test(f['Receive Power']) && f.Laser == 'On', 'its state first', f);
	is(!await p.eval(() => document.querySelector('#u-fibre .u-sinfo')), 'no advice for what is set up');
}, home);

test('ours: the Web Phone stands beside Phone', 'g2425g', 'admin/webphone', async (p, is) => {
	await p.until(() => document.querySelector('.u-wp-pad'), 'the keys');
	is(await p.eval(() => [ ...document.querySelectorAll('.u-snav .active, #u-snav-list .active') ].map((a) => a.textContent.trim()).filter((t, i, l) => l.indexOf(t) == i).join()) == 'Web Phone', 'in the menu');
	is(await p.eval(() => !document.querySelector('.u-wp-help details').open), 'the causes are folded');
}, home);

await run();
