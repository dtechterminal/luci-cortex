/*
 * The lists in a real browser (Chromium), on a made-up home with something in
 * every column (listdata.mjs) and on a router's first day: what a list shows when
 * it opens, its filters, its side panel, and the same on a phone.
 *   node lists.mjs <chromium>
 */
import { sleep } from './cdp.mjs';
import { suite } from './suite.mjs';
import { firstDay } from './dashdata.mjs';
import { AWAY, BLOCKED, PHONE, lists, mac } from './listdata.mjs';

const { test, run } = await suite('lists');
const home = { change: lists }, first = { change: firstDay };
const rows = (p) => p.eval(() => [ ...document.querySelectorAll('#view .u-tbl tbody tr[data-key]') ].map((r) => r.dataset.key));
const some = (p) => p.until(() => document.querySelector('#view .u-tbl tbody tr[data-key]'), 'the list');
/* with the WiFi's answers, which come after the first picture */
const all = (p) => p.until(() => [ ...document.querySelectorAll('#view .u-tbl tbody tr[data-key] td') ].some((d) => d.textContent == 'WiFi 6, 2x2'), 'the WiFi clients');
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
	is(await cell(p, PHONE, 'Technology') == 'WiFi 5, 2x2' && await cell(p, PHONE, 'Channel') == '6 (2.4 GHz, 80 MHz)', 'standard and channel in words', [ await cell(p, PHONE, 'Technology'), await cell(p, PHONE, 'Channel') ]);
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

	is(/Acme Phone 15/.test(head) && head.includes('Ch. 6 (2.4 GHz, 80 MHz)') && head.includes(PHONE.toLowerCase()), 'model, address, channel', head);
	is(f['IP Address'] == '192.0.2.13' && f['MIMO Configuration'] == '2x2' && /%$/.test(f['TX Retries']) && f.Vendor == 'Acme Phones' && f.OS == 'Example OS 9', 'one list with all of it', f);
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

await run();
