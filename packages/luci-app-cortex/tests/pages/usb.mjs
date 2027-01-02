/*
 * Settings > USB in a real browser (Chromium): the port has one use, a hub one for
 * each device, and only the settings of that use are there.
 *   node usb.mjs <chromium>
 */
import { suite } from './suite.mjs';
import { usbport } from './routers.mjs';

const { test, run } = await suite('the USB port');
const PATH = 'admin/settings/storage', NET = 'admin/settings/internet';
const has = (p, t, where = '#view', ms = 8000) => p.until((a) => document.querySelector(a[0])?.textContent.includes(a[1]), t, ms, [ where, t ]).then(() => true, () => `not there: ${t}`);
const gone = (p, t, ms = 5000) => p.until((a) => !document.querySelector('#view').textContent.includes(a), t, ms, t).then(() => true, () => `still there: ${t}`);
const boxes = (p) => p.eval(() => [ ...document.querySelectorAll('#view .u-sbox-h > span:not([class])') ].map((x) => x.textContent).join(', '));
const press = (p, what, where = '.modal') => p.eval(([ b, w ]) => { [ ...document.querySelectorAll(`${w} button`) ].find((x) => x.textContent.trim() == b).click(); }, [ what, where ]);
const port = (kind, more) => ({ change: (r) => { Object.assign(r.answers, usbport(kind)); r.answers['cortex.crypt.status'] = null; more?.(r.answers); } });
const now = (s) => s.router.answers['cortex.usb.status']();
const FILES = 'USB Disks, File Sharing';

test('nothing plugged in', 'h660', PATH, async (p, is) => {
	is(await has(p, 'Nothing is plugged in. This port takes a phone or modem for the Internet, or a drive or stick for files'), 'what the port takes');
	is(await boxes(p) == 'USB Port', 'and no settings of a use', await boxes(p));
}, port('none'));

test('a stick', 'h660', PATH, async (p, is) => {
	is(await has(p, 'Example Flash'), 'its name');
	is(await boxes(p) == `USB Port, ${FILES}`, 'the settings of storage only', await boxes(p));
	is(!(await p.eval(() => document.querySelector('#view').textContent)).includes('Change Use'), 'nothing to choose');
}, port('stick'));

test('swapped for a phone', 'h660', PATH, async (p, is, s) => {
	await has(p, 'Example Flash');
	for (const end = Date.now() + 8000; !s.lines.size && Date.now() < end; ) await new Promise((ok) => setTimeout(ok, 50));
	await new Promise((ok) => setTimeout(ok, 1200));
	const st = now(s);
	st.devices = usbport('phone')['cortex.usb.status']().devices;
	s.changed('usb');
	is(await has(p, 'Example Phone 9'), 'the page says so by itself');
	is(await boxes(p) == 'USB Port, Internet over USB', 'the settings of storage are gone', await boxes(p));
	st.devices = [];
	s.changed('usb');
	is(await has(p, 'Nothing is plugged in'), 'and when it is pulled out');
}, port('stick'));

test('a phone with files and tethering', 'h660', PATH, async (p, is, s) => {
	const t = setInterval(() => s.changed('usb'), 500);
	is(await has(p, 'Change Use'), 'a person can choose');
	is(await boxes(p) == 'USB Port, Internet over USB', 'no settings of storage', await boxes(p));
	await press(p, 'Change Use', '#view');
	is(await has(p, 'The Internet through this device stops', '.modal'), 'what stops is said');
	await press(p, 'Change Use');
	is(await has(p, 'is now used for: Storage', 'body'), 'done');
	is(await has(p, 'File Sharing') === true && await gone(p, 'Internet over USB') === true, 'now the other settings are there');
	now(s).held = true;
	await p.until(() => !document.body.classList.contains('modal-overlay-active'), 'closed');
	await press(p, 'Change Use', '#view');
	is(await has(p, 'An encrypted drive is locked', '.modal'), 'what happens to the files is said');
	await press(p, 'Change Use');
	is(await has(p, 'Files on it are in use, so nothing was changed', '.modal'), 'a drive in use stays');
	is(now(s).devices[0].use == 'storage', 'with its use');
	clearInterval(t);
}, port('phone'));

test('a hub with one device', 'h660', PATH, async (p, is) => {
	await has(p, 'Example Flash');
	is(!(await p.eval(() => document.querySelector('#view').textContent)).includes('on the hub'), 'is that device');
}, port('hub', (a) => { const st = a['cortex.usb.status'](); st.devices = st.devices.slice(1, 2); }));

test('a hub with two', 'h660', PATH, async (p, is) => {
	is(await has(p, 'Each device on the hub has one use'), 'a list');
	is(await boxes(p) == `USB Port, Internet over USB, ${FILES}`, 'the settings of both', await boxes(p));
}, port('hub', (a) => { const st = a['cortex.usb.status'](); st.devices = st.devices.slice(0, 2); }));

test('a phone without tethering', 'h660', PATH, async (p, is) => {
	is(await has(p, 'turn on USB tethering in its settings'), 'what to do');
	is(await boxes(p) == 'USB Port', 'no settings', await boxes(p));
}, port('phone', (a) => Object.assign(a['cortex.usb.status']().devices[0], { offers: [], use: null, online: false, link: false })));

test('an older firmware', 'mt41p', PATH, async (p, is) => {
	is(await has(p, 'File Sharing'), 'the page is as before');
	is((await boxes(p)).startsWith('USB Disks'), 'without the port', await boxes(p));
});

const WAN = (used) => async (p, is) => {
	await has(p, 'WAN Mode');
	const t = await p.eval(() => document.querySelector('#u-multiwan').textContent);
	is(t.includes('USB tethering') == used, used ? 'the USB connection is in the list' : 'the USB connection is not in the list', t.slice(0, 300));
};
test('Internet: with a phone in the port', 'g2425g', NET, WAN(true), port('phone'));
test('Internet: with a stick in the port', 'g2425g', NET, WAN(false), port('stick'));

run();
