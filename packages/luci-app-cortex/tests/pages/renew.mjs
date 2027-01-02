/*
 * Pages that stay new by themselves, in a real browser (Chromium): what the
 * router tells is on them within a moment, no page asks by the clock while
 * it has the stream, and nobody loses what they type.
 *   node renew.mjs <chromium>
 */
import { sleep } from './cdp.mjs';
import { VIEWS } from './serve.mjs';
import { suite } from './suite.mjs';

const { test, run } = await suite('pages that stay new');
const has = (p, text, ms = 3000) => p.until((t) => document.querySelector('#view').textContent.includes(t), text, ms, text).then(() => true, () => `not there: ${text}`);
const gone = (p, text, ms = 3000) => p.until((t) => !document.querySelector('#view').textContent.includes(t), text, ms, text).then(() => true, () => `still there: ${text}`);
const shown = (p) => p.until(() => document.querySelector('#view .u-set, #view .u-page, #view table, #view .u-tbl'), 'the page');
const wants = async (s, f) => { for (const end = Date.now() + 25000; !s.wants(f); await sleep(30)) if (Date.now() > end) throw new Error(`nobody asked for ${f}`); await sleep(200); };
/* the stream is there */
const live = async (s) => { for (const end = Date.now() + 8000; !s.lines.size; await sleep(30)) if (Date.now() > end) throw new Error('no stream'); await sleep(1200); };
const SET = 'admin/settings/';

test('fibre: the light level', 'g2425g', `${SET}internet#fibre`, async (p, is, s) => {
	await wants(s, 'gpon');
	const a = s.router.answers['cortex.gpon.status'];
	const old = a.rx_power_dbm;
	await p.click('#view details summary', 'Fibre hardware details');
	is(await has(p, String(old)), 'the level of now');
	/* from here on: a slow computer may still be loading the page before this */
	const n = p.calls.filter((c) => c.call == 'cortex.gpon.status').length;
	a.rx_power_dbm = -27.43;
	a.voltage_v = 3.19;
	s.tell('gpon');
	is(await has(p, '-27.4'), 'the new one');
	is(await p.eval(() => [ ...document.querySelectorAll('#view details') ].some((d) => d.open && d.textContent.includes('3.19 V'))), 'in the details somebody has opened');
	is(p.calls.filter((c) => c.call == 'cortex.gpon.status').length == n, 'from the stream, without a question');
});

test('VPN: a handshake', 'g2425g', `${SET}vpn#server`, async (p, is, s) => {
	await wants(s, 'wg');
	const peer = s.router.answers['luci.wireguard.getWgInstances'].wg0.peers[0];
	is(await has(p, '2 hours ago'), 'the last one');
	peer.latest_handshake = Math.floor(Date.now() / 1000);
	s.tell('wg');
	is(await gone(p, '2 hours ago'), 'a new one');
}, { change: (r) => { r.answers['luci.wireguard.getWgInstances'].wg0.peers[0].latest_handshake = Math.floor(Date.now() / 1000) - 7300; } });

test('storage: a disk comes and goes', 'mt41p', `${SET}storage`, async (p, is, s) => {
	await live(s);
	const d = s.router.answers['cortex.nas.status'].disks;
	d.push({ ...d[0], device: '/dev/sdb1', label: 'Camera', mount: '/mnt/sdb1', share: 'camera' });
	s.changed('disks');
	is(await has(p, 'Camera'), 'a disk was plugged in');
	d.pop();
	s.changed('disks');
	is(await gone(p, 'Camera'), 'and pulled out');
});

test('phone: an account loses its registration', 'g2425g', `${SET}hardware/phone`, async (p, is, s) => {
	await wants(s, 'voice');
	const a = s.router.answers['cortex.voice.status'].accounts[0];
	is(await has(p, 'Registered with sip.example.net'), 'registered');
	a.registration = { state: 'unreachable', server: 'sip.example.net' };
	s.tell('voice');
	is(await has(p, 'sip.example.net does not answer'), 'its server stopped to answer');
	a.registration = { state: 'registered', server: 'sip.example.net' };
	s.tell('voice');
	is(await has(p, 'Registered with sip.example.net'), 'and is back');
}, { change: (r) => Object.assign(r.answers['cortex.voice.status'].accounts[0], { enabled: '1', registration: { state: 'registered', server: 'sip.example.net' } }) });

test('updates: a new release is found', 'g2425g', `${SET}updates`, async (p, is, s) => {
	await live(s);
	const u = s.router.answers['cortex.update.status'];
	Object.assign(u, { available: true, compare: 'newer', latest: { ...u.latest, tag: 'v2026.12.9', name: 'v2026.12.9' } });
	s.changed('update');
	is(await has(p, 'v2026.12.9'), 'it is on the page');
});

/* another window has updated Cortex: this one has the offer open, a field that was typed in, or nothing */
const offer = (r) => { for (const n of [ 'status', 'check' ]) r.answers[`cortex.update.${n}`] = { ...r.answers['cortex.update.status'], cortex: { installed: '1.1.1', available: true, latest: { version: '1.2.1', published: '2026-12-31T00:00:00Z', body: '' } } }; };
const updated = (s) => { for (const n of [ 'status', 'check' ]) s.router.answers[`cortex.update.${n}`].cortex = { installed: '1.2.1', available: false, latest: { version: '1.2.1' } }; s.changed('update'); };
const mark = (p) => p.eval(() => { window.__old = 1; }), again = (p) => p.until(() => !window.__old && !!document.querySelector('#view > *'), 'a new page', 15000).then(() => true, () => false);

test('updates: an open window loads again, the offer of the update is no obstacle', 'g2425g', 'admin/dashboard', async (p, is, s) => {
	await live(s);
	is(await p.until(() => document.querySelector('.modal.u-upd-modal')?.innerText.includes('1.2.1'), 'the offer').then(() => true, () => false), 'the update is offered');
	await mark(p);
	s.router.answers['cortex.update.status'].cortex.progress = { phase: 'installing', updated: Math.floor(Date.now() / 1000) };
	s.changed('update'); await sleep(1500);
	is(await p.eval(() => !!window.__old), 'not while the router still installs');
	updated(s);
	is(await again(p), 'the new version is loaded');
	is(await p.eval(() => !document.body.classList.contains('modal-overlay-active')), 'and nothing is offered any more');
}, { change: offer });

test('updates: what somebody has typed stays', 'g2425g', `${SET}management`, async (p, is, s) => {
	const ok = await p.until(() => { const b = document.querySelector('.modal.u-upd-modal .btn'); b?.click(); return !!b; }, 'the offer').then(() => true, () => false);
	is(ok, 'the update is offered');
	await p.until(() => !!document.querySelector('#view input[type=text]'), 'a field');
	await p.eval(() => document.querySelector('#view input[type=text]').focus()); await p.type('abc'); await p.eval(() => document.activeElement.blur());
	await mark(p);
	updated(s); await sleep(3000);
	is(await p.eval(() => !!window.__old && document.querySelector('#view input[type=text]').value.includes('abc')), 'the page waits, and the text is there');
}, { change: offer });

test('logs: new lines', 'mt41p', 'admin/status/logs/events', async (p, is, s) => {
	await wants(s, 'log');
	await shown(p); await sleep(600);
	await p.eval(() => document.querySelectorAll('input[name="logs-type"]')[1].click());
	const n = p.calls.length, at = new Date().toString().replace(/ GMT.*/, '').replace(/ (\d{4}) (.*)/, ' $2 $1');
	s.feed('log', { text: `${at} daemon.notice netifd: a line just now\n` });
	is(await has(p, 'a line just now'), 'a line is there when it is written');
	s.feed('log', { text: `${at} daemon.notice netifd: and one more\n` });
	is(await has(p, 'and one more') === true && await has(p, 'a line just now') === true, 'the next one joins it');
	is(p.calls.length == n, 'the log is not read again', p.calls.slice(n));
});

test('logs: an older firmware without the stream', 'mt41p', 'admin/status/logs/events', async (p, is, s) => {
	const was = s.router.answers['file.exec'];
	let n = 0;
	s.router.answers['file.exec'] = (a) => { if (/logread/.test(a.command)) n++; return was(a); };
	await shown(p); await sleep(1000);
	const had = n;
	await sleep(16000);
	is(n > had, 'asks every 15 s, as before', [ had, n ]);
}, { before: (s) => { s.live = false; } });

test('ports: the counters', 'g2425g', 'admin/ports', async (p, is, s) => {
	await p.until(() => document.querySelector('.u-tbl tbody tr'), 'the table');
	await p.eval(() => [ ...document.querySelectorAll('button, label') ].find((e) => e.textContent.trim() == 'Stats').click());
	for (const end = Date.now() + 8000; !s.watched.some((w) => w.rates?.includes('lan1')); await sleep(30)) if (Date.now() > end) throw new Error('no counters asked for');
	await sleep(300);
	const t = 1000, d = (x) => ({ lan1: [ 1e9 + x, 2e9 ], lan2: [ 0, 0 ] });
	s.say('rates', { t, period: 250, d: d(0) });
	s.say('rates', { t: t + 1000, period: 250, d: d(125e6 / 2) });
	is(await has(p, '500 Mbps'), 'what goes through a port now');
});

/* somebody is at work on the page */
test('management: a name half typed', 'g2425g', `${SET}management`, async (p, is, s) => {
	await live(s);
	const mem = () => p.eval(() => document.querySelector('.u-mems').textContent), was = await mem();
	await p.click('#view .u-form input[type=text]');
	await p.type('kitchen');
	s.router.answers['system.info'] = { ...s.router.answers['system.info'], memory: { total: 256 * 2 ** 20, free: 11 * 2 ** 20, available: 22 * 2 ** 20, buffered: 0, cached: 0 } };
	s.changed(...Object.keys(s.ver), 'config', 'services', 'update');
	await sleep(1500);
	is(await p.eval(() => document.activeElement.value.includes('kitchen')), 'what is typed stays, and the cursor in it');
	is(await mem() != was, 'the memory beside it is the one of now');
});

test('zones: settings saved somewhere else', 'g2425g', `${SET}policy/zones`, async (p, is, s) => {
	await live(s);
	await p.eval(() => { window.mark = 1; });
	const was = s.router.answers['uci.get'];
	s.router.answers['uci.get'] = (a) => JSON.parse(JSON.stringify(was(a)).replaceAll('"name":"guest"', '"name":"visitors"'));
	s.changed('config');
	is(await p.until(() => /visitors/i.test(document.querySelector('#view').textContent), 'the new name', 3000).catch(() => false), 'the new name of a zone');
	is(await p.eval(() => window.mark == 1), 'without a new page');
});

/* every page: with the stream, no question by the clock. 17 s is longer than the shortest timers were */
const QUIET = Object.keys(VIEWS).filter((v) => !/setup|webphone/.test(v));
const quiet = (id, path) => test(`${id} ${path}: no question by the clock`, id, path, async (p, is, s) => {
	await live(s);
	/* the counters come all the time */
	const names = [ ...new Set(s.watched.flatMap((w) => w.rates ?? [])) ], every = setInterval(() => s.say('rates', { t: Date.now(), period: 250, d: Object.fromEntries(names.map((n) => [ n, [ 1e9, 1e9 ] ])) }), 250);
	try {
		await sleep(2500);
		const n = p.calls.length, again = {};
		await sleep(17000);
		p.calls.slice(n).filter((c) => !/^(cortex\.live|session)\./.test(c.call)).forEach((c) => { const k = `${c.call} ${JSON.stringify(c.args)}`; again[k] = (again[k] ?? 0) + 1; });
		is(!Object.keys(again).length, 'nothing was asked', again);
	}
	finally { clearInterval(every); }
});
QUIET.forEach((path) => quiet('g2425g', path));
[ 'dashboard', 'devices', 'ports', 'settings/internet', 'settings/wifi' ].forEach((x) => quiet('mt41p', `admin/${x}`));

test('a form that is being filled in keeps its bar', 'g2425g', `${SET}cybersecure#filter`, async (p, is, s) => {
	const apply = () => p.eval(() => [ ...document.querySelectorAll('.u-ebar button') ].some((b) => b.textContent == 'Apply Changes' && b.getClientRects().length > 0));
	const again = async (status, text) => { s.router.answers['luci.adblock-fast.getInitStatus'] = { 'adblock-fast': { status } }; s.changed('services'); return has(p, text); };
	await live(s);
	await p.eval(() => { const t = document.querySelector('textarea[aria-label="Blocked Domains"]'); t.value = 'not a domain!'; t.dispatchEvent(new Event('input', { bubbles: true })); });
	is(await apply(), 'Apply Changes is there');
	is(await again('statusStopped', 'Stopped'), 'the page is new');
	is(await apply() && await p.eval(() => document.querySelector('textarea[aria-label="Blocked Domains"]').value) == 'not a domain!', 'what was typed and its bar are still there');
	await p.eval(() => [ ...document.querySelectorAll('.u-ebar button') ].find((b) => b.textContent == 'Apply Changes').click());
	is(await has(p, 'Enter domains'), 'the bar works');
	is(await again('statusPaused', 'Paused') === true && await has(p, 'Enter domains'), 'what is wrong stays there too');
});

await run(8);
