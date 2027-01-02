/*
 * 160 MHz and radar on the pages, in a real browser (Chromium): the true reason
 * while it is held back, the countdown before WiFi starts, where a radar moved
 * WiFi, DFS channels only at 160 MHz, and a change of the country.
 *   node wifi160.mjs <chromium>
 */
import { sleep } from './cdp.mjs';
import { suite } from './suite.mjs';

const { test, run } = await suite('160 MHz and radar on the pages');
const now = () => Math.floor(Date.now() / 1000);
const has = (p, text, ms = 4000) => p.until((t) => document.body.textContent.includes(t), text, ms, text).then(() => true, () => `not there: ${text}`);
const gone = (p, text, ms = 4000) => p.until((t) => !document.body.textContent.includes(t), text, ms, text).then(() => true, () => `still there: ${text}`);
const live = async (s) => { for (const end = Date.now() + 8000; !s.lines.size; await sleep(30)) if (Date.now() > end) throw new Error('no stream'); await sleep(1200); };
const WIFI = 'admin/settings/wifi';
const WAIT = 'Checking for radar, WiFi starts in';
const LINE = '.u-console .u-cac';
const five = (s) => s.router.answers['cortex.chanai.status'].radios[1];

/* ok: the chip has passed its test; wide: the radio is set to 160 MHz */
const change = (ok, wide) => (r) => {
	const all = (b, ch) => ({ name: b == '2g' ? 'radio0' : 'radio1', band: b, country: 'IN', up: true, enabled_ai: true, state: 'idle', busy: false, channel: ch, width: b == '2g' ? 20 : wide ? 160 : 80, scan: { supported: true }, channels: [] });
	const dfs = [ 52, 56, 60, 64 ].map((c) => ({ channel: c, freq: 5000 + c * 5, usable: false, reason: 'dfs', dfs: true }));
	const a = r.answers, w = a['luci-rpc.getWirelessDevices'].radio1;

	a['cortex.chanai.status'] = { running: true, enabled: true, updated: now(), blocks_5g: { 20: [], 40: [], 80: [], 160: [ [ 36, 64 ] ] }, radios: [ all('2g', 6), { ...all('5g', 36),
		channels: dfs, radar_widths: [ 20, 40, 80, 160 ], dfs_region: 'etsi', dfs: wide && ok ? { available: true } : { available: false, reason: 'off' },
		width160: ok ? { available: true, blocks: [ '36-64' ] } : { available: false, reason: 'not_verified', reasons: [ 'not_verified' ] } } ] };
	w.iwinfo.htmodes.push('HE160');
	const list = a['iwinfo.freqlist'];
	a['iwinfo.freqlist'] = (q) => { const l = list(q); if (l.results.length > 3) l.results = [ 36, 40, 44, 48, 52, 56, 60, 64, 149 ].map((channel) => ({ channel, mhz: 5000 + channel * 5, restricted: false, active: false, flags: channel == 149 ? [ 'no_160mhz' ] : [] })); return l; };
	if (wide) {
		w.config.htmode = 'HE160';
		a['uci.get']({ config: 'wireless' }).values.radio1.htmode = 'HE160';
	}
};

test('held back: the dashboard says why', 'mt41p', 'admin/dashboard', async (p, is) => {
	is(await p.until(() => document.querySelectorAll('.u-console .u-wspeed-w.dfs').length == 1, 'the widths').then(() => true, () => 'no widths'), 'the widths');
	const tip = await p.eval(() => [ ...document.querySelectorAll('.u-console .u-wspeed-w') ].find((x) => x.textContent == '160').dataset.tip);
	is(/has not passed its test on this router yet/.test(tip), 'the true reason', tip);
	is(!await p.eval((q) => !!document.querySelector(q), LINE), 'no line about radar');
}, { change: change(false) });

test('the dashboard counts down, in one line', 'mt41p', 'admin/dashboard', async (p, is, s) => {
	await live(s);
	const high = () => p.eval(() => document.querySelector('.u-console').scrollHeight);
	const before = await high();
	five(s).cac = { channel: 36, seconds: 60, left: 40, until: now() + 40 };
	s.changed('chanai');
	is(await has(p, WAIT), 'the line');
	const n = () => p.eval((q) => +/(\d+) s/.exec(document.querySelector(q).textContent)[1], LINE);
	const a = await n();
	is(a > 30 && a <= 40, 'the seconds left', a);
	await sleep(2300);
	is(await n() < a, 'they go down', await n());
	is((await high()) - before <= 20, 'one line more', (await high()) - before);
	five(s).cac = null;
	s.changed('chanai');
	is(await gone(p, WAIT), 'gone when WiFi has started');
}, { change: change(true, true) });

test('Channel AI: the check for radar, and where a radar moved WiFi', 'mt41p', `${WIFI}/chanai`, async (p, is, s) => {
	await live(s);
	Object.assign(five(s), { state: 'cac', cac: { channel: 36, seconds: 60, left: 50, until: now() + 50 } });
	s.changed('chanai');
	is(await has(p, WAIT), 'the countdown');
	is(await has(p, 'still checking for radar'), 'no scan meanwhile');
	Object.assign(five(s), { state: 'idle', cac: null, width: 80, channel: 36, scan: { supported: false, reason: 'radar_channel' },
		radar: { t: now(), channels: '52-64', from: { channel: 36, width: 160 }, to: { channel: 36, width: 80 }, until: now() + 1800 } });
	s.changed('chanai');
	is(await has(p, 'Radar was heard on channel 52-64'), 'what was heard');
	is(await has(p, 'WiFi moved to channel 36 at 80 MHz.'), 'where WiFi went');
	is(await has(p, 'It goes back to 160 MHz when'), 'how it comes back');
}, { change: change(true, true) });

const editor = async (p) => {
	await p.until(() => document.querySelectorAll('#view .u-wf-w').length > 1, 'the radios');
	await p.eval(() => { const l = [ ...document.querySelectorAll('#view .u-wf-w') ]; (l.find((x) => x.textContent == '160') ?? l.findLast((x) => x.textContent == '80')).click(); });
	await p.until(() => document.querySelector('.u-wf-wch'), 'the editor');
};

test('the radio editor: held back', 'mt41p', WIFI, async (p, is) => {
	await editor(p);
	is(await has(p, 'has not passed its test on this router yet'), 'the true reason');
	is(!await p.eval(() => [ ...document.querySelectorAll('.u-wf-wch button, .u-wf-wch label') ].some((b) => b.textContent.trim() == '160')), 'no 160 to pick');
}, { change: change(false) });

test('the radio editor: 160 MHz, and another country', 'mt41p', WIFI, async (p, is) => {
	await editor(p);
	const visible = (t) => p.eval((x) => [ ...document.querySelectorAll('.u-sinfo') ].some((n) => n.textContent.includes(x) && n.offsetParent), t);
	is(await visible('first listens for radar'), 'what 160 MHz means');
	is(!await visible('goes back to 80 MHz'), 'nothing about the country yet');
	is(await p.eval(() => [ ...document.querySelectorAll('select option') ].some((o) => o.value == '52' && !o.disabled && /only at 160 MHz/.test(o.textContent))), 'channel 52 is for 160 MHz');
	await p.eval(() => { const s = [ ...document.querySelectorAll('select') ].find((x) => [ ...x.options ].some((o) => o.value == 'IN')); s.add(new Option('Germany', 'DE')); s.value = 'DE'; s.dispatchEvent(new Event('change', { bubbles: true })); s.dispatchEvent(new Event('input', { bubbles: true })); });
	is(await visible('goes back to 80 MHz'), 'another country: back to 80 MHz');
}, { change: change(true, true) });

await run();
