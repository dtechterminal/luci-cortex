/*
 * Settings > Storage > Encrypted Drives in a real browser (Chromium): which drive
 * is erased is named and asked for, a wrong password is said in the window, and
 * no password stays in the page's storage.
 *   node crypt.mjs <chromium>
 */
import { sleep } from './cdp.mjs';
import { suite } from './suite.mjs';

/* the router tells when a job goes on (cortex.news); without that the page looks every few seconds */
const { test, run } = await suite('encrypted USB drives');
const PATH = 'admin/settings/storage', PW = 'correct horse';
const text = (p, where) => p.eval((w) => document.querySelector(w)?.textContent ?? '', where);
const has = (p, t, where = '#view', ms = 8000) => p.until((a) => document.querySelector(a[0])?.textContent.includes(a[1]), t, ms, [ where, t ]).then(() => true, () => `not there: ${t}`);
const shut = (p) => p.until(() => !document.body.classList.contains('modal-overlay-active'), 'the window is closed', 8000).then(() => true, () => 'the window stays');
const row = (p, name, what) => p.eval(([ n, b ]) => { [ ...[ ...document.querySelectorAll('#view tr') ].filter((r) => r.textContent.includes(n)).at(-1).querySelectorAll('button') ].find((x) => x.textContent.trim() == b).click(); }, [ name, what ]);
const press = (p, what) => p.eval((b) => { [ ...document.querySelectorAll('.modal button') ].find((x) => x.textContent.trim() == b).click(); }, what);
const type = (p, label, v) => p.eval(([ l, t ]) => { const i = document.querySelector(`.modal input[aria-label="${l}"]`); i.value = t; i.dispatchEvent(new Event('input', { bubbles: true })); }, [ label, v ]);
const tick = (p, t) => p.eval((l) => { [ ...document.querySelectorAll('.modal label') ].find((x) => x.textContent.includes(l)).querySelector('input').click(); }, t);
const sent = (p, m) => p.calls.filter((c) => c.call == `cortex.crypt.${m}`);

test('encrypt a drive', 'h660', PATH, async (p, is) => {
	is(await has(p, 'No encrypted drive yet'), 'none yet');
	await p.click('#view .u-link', 'Encrypt a Drive');
	is(await has(p, 'Erase everything on Example Flash · 68.7 GB', '.modal'), 'the drive and its size are named');
	is(await has(p, 'USB (32.2 GB used)', '.modal'), 'and what is on it');
	await type(p, 'Name', 'Backup');
	await type(p, 'Password', 'short');
	await press(p, 'Erase and Encrypt');
	is(await has(p, 'Use 12 to 128 characters', '.modal'), 'a short password is refused');
	await type(p, 'Password', PW);
	await type(p, 'Repeat the Password', 'correct hose');
	await press(p, 'Erase and Encrypt');
	is(await has(p, 'not the same', '.modal'), 'and one with a slip');
	await type(p, 'Repeat the Password', PW);
	await press(p, 'Erase and Encrypt');
	is(await has(p, 'Tick this to go on', '.modal'), 'nothing is erased without the tick');
	is(!sent(p, 'encrypt').length, 'the router was asked for nothing so far');
	await tick(p, 'Erase everything');
	await press(p, 'Erase and Encrypt');
	is(await has(p, 'The router is working', '.modal'), 'it says that it works');
	is(await shut(p), 'and closes at the end');
	is(await has(p, 'Unlocked'), 'the drive is there');
	const a = sent(p, 'encrypt');
	is(a.length == 1, 'asked once', a.length);
	is(await has(p, 'Backup is encrypted and ready', 'body'), 'and it is said');
	is(await p.eval((w) => !JSON.stringify([ { ...sessionStorage }, { ...localStorage }, location.href ]).includes(w), PW), 'the password is in no storage of the browser');
});

test('another drive needs another yes', 'g2425g', PATH, async (p, is) => {
	await has(p, 'Papers');
	await p.click('#view .u-link', 'Encrypt a Drive');
	await has(p, 'Example Flash', '.modal');
	is(!(await text(p, '.modal')).includes('Example Apps'), 'the drive of the router itself is not offered');
	await tick(p, 'Erase everything');
	await p.eval(() => { const s = document.querySelector('.modal select'); s.value = 'sdc'; s.dispatchEvent(new Event('change', { bubbles: true })); });
	is(await has(p, 'Erase everything on Example Mini · 32.0 GB', '.modal'), 'the other one is named');
	is(await p.eval(() => ![ ...document.querySelectorAll('.modal label') ].find((x) => x.textContent.includes('Erase everything')).querySelector('input').checked), 'and the tick is gone');
});

test('unlock, lock and the key of the router', 'g2425g', PATH, async (p, is, s) => {
	const t = setInterval(() => s.changed('disks'), 500);
	await has(p, 'Papers');
	await row(p, 'Papers', 'Unlock');
	await type(p, 'Password', 'wrong horse 1');
	await press(p, 'Unlock');
	is(await has(p, 'This is not the password', '.modal'), 'a wrong password is said in the window');
	await type(p, 'Password', PW);
	await press(p, 'Unlock');
	is(await shut(p), 'the right one opens it');
	is(await p.eval(() => [ ...document.querySelectorAll('#view tr') ].filter((r) => r.textContent.includes('Papers')).at(-1).textContent.includes('No')), 'not by itself after a restart, as nobody asked for that');
	await row(p, 'Papers', 'Options');
	await press(p, 'Turn On');
	is(await has(p, 'takes the router together with the drive can read the files', '.modal'), 'what it does not protect is said');
	await type(p, 'Password', PW);
	await press(p, 'Turn On');
	is(await shut(p), 'turned on');
	await p.until(() => [ ...document.querySelectorAll('#view tr') ].filter((r) => r.textContent.includes('Papers')).at(-1).textContent.includes('Yes'), 'yes');
	await row(p, 'Papers', 'Lock');
	is(await has(p, 'Papers is locked and can be unplugged now', 'body'), 'locked');
	await row(p, 'Travel', 'Options');
	await press(p, 'Remove from the List');
	await press(p, 'Remove');
	is(await shut(p), 'removed');
	is(await p.until(() => !document.querySelector('#view').textContent.includes('Travel'), 'gone', 5000).then(() => true), 'from the list');
	clearInterval(t);
});

test('a firmware without it', 'rh821', PATH, async (p, is) => {
	is(await has(p, 'USB Disks'), 'the page is there');
	is(!(await text(p, '#view')).includes('Encrypted Drives'), 'without a word of encrypted drives');
	await sleep(100);
});

run();
