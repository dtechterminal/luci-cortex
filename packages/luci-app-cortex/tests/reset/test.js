// Host test of cortex/reset.js. LuCI, the DOM and the clock are stand-ins.
// node test.js path/to/cortex/reset.js
'use strict';
String.prototype.format = function (...a) { let i = 0; return this.replace(/%s/g, () => String(a[i++])); };
const fs = require('fs');
const E = (tag, attrs, kids) => {
	const n = { tag, attrs: attrs || {}, kids: [].concat(kids ?? []), isConnected: true, disabled: attrs?.disabled != null, focus() { focused = n; } };
	return n;
};
const text = (n) => n == null ? '' : typeof n == 'string' ? n : n.kids.map(text).join('');
const find = (n, f) => typeof n != 'object' || !n ? null : f(n) ? n : n.kids.reduce((a, k) => a || find(k, f), null);

let now = 1e12, modal = null, ran = [], waited = null, notes = [], timers = [], focused = null, reply, answer;
Date.now = () => now;
const rpc = { declare: (o) => (...a) => {
	if (o.method == 'run') { ran.push(a[0]); return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer); }
	return reply == null ? Promise.reject(new Error('Object not found')) : Promise.resolve(typeof reply == 'object' ? { ...reply } : reply);
} };
const ui = { showModal: (title, kids) => { modal = E('div', {}, [ E('h4', {}, title), ...kids ]); }, hideModal() { modal = null; },
	addNotification: (t, n) => notes.push(text(n)), awaitReconnect: (...h) => { waited = h; } };
globalThis.window = { setTimeout: (fn, ms) => timers.push([ now + ms, fn ]) };
globalThis.document = { body: { classList: { contains: () => true } } };
globalThis.requestAnimationFrame = (fn) => fn();
const reset = new Function('baseclass', 'dom', 'ui', 'rpc', 'data', 'L', '_', 'E', fs.readFileSync(process.argv[2], 'utf8'))(
	{ extend: (o) => o }, { content: (n, k) => { n.kids = [].concat(k); } }, ui, rpc, { icon: () => '' },
	{ resolveDefault: (p, d) => Promise.resolve(p).catch(() => d) }, (s) => s, E);

let n = 0, failed = 0;
const ok = (good, what, got) => { n++; if (!good) { failed++; console.log(`FAIL ${what}${got === undefined ? '' : `: ${got}`}`); } };
const settle = async () => { for (let i = 0; i < 12; i++) await 0; };
const pass = async (s) => { for (const end = now + s * 1000; now < end;) { now += 1000; const due = timers.filter(([ t ]) => t <= now); timers = timers.filter(([ t ]) => t > now); for (const [ , fn ] of due) { fn(); await settle(); } } };
const go = () => find(modal, (x) => /negative/.test(x.attrs.class || '')), tick = () => find(modal, (x) => x.attrs.type == 'checkbox');
const S = (o) => ({ possible: true, wait: false, address: '192.0.2.7', dhcp: true, wifi: true, failed: null, ...o });

(async () => {
	reply = null;
	ok(await reset.status() === null, 'firmware without it: nothing to show');
	for (const code of [ 0, 4, 7 ]) {
		reply = code;
		ok(await reset.status().catch((e) => e.message) === null, `an error number instead of an answer: nothing to show (${code})`);
	}
	reply = S({ possible: false });
	ok((await reset.status())?.possible === false, 'nothing to erase is an answer');

	reply = S();
	await reset.open({ focus() { focused = 'opener'; } });
	let t = text(modal);
	ok(/^Erase all settings\?/.test(t) && /cannot be undone/.test(t) && /passwords/.test(t) && /restarts/.test(t), 'asks, and says what goes', t);
	ok(/find it at http:\/\/192\.0\.2\.7, and/.test(t) && find(modal, (x) => x.attrs.href == 'http://192.0.2.7/'), 'the address is the router\'s answer', t);
	ok(/gets its address by itself/.test(t) && /WiFi is on/.test(t), 'DHCP and WiFi afterwards', t);
	ok(go().disabled && focused == find(modal, (x) => text(x) == 'Cancel' && x.tag == 'button'), 'not without the tick; Cancel has the focus');
	tick().checked = true; tick().attrs.change(); ok(!go().disabled, 'the tick allows it');
	tick().checked = false; tick().attrs.change(); ok(go().disabled, 'and takes it back');
	ok(ran.length == 0, 'nothing was sent so far');

	/* refused by the router: stays in the question */
	tick().checked = true; tick().attrs.change(); answer = { ok: false, message: 'not now' };
	await go().attrs.click(); ok(/not now/.test(text(modal)) && !go().disabled, 'a refusal is shown, and can be tried again', text(modal));
	answer = { ok: true, address: '192.0.2.9' };
	await go().attrs.click();
	ok(ran.length == 2 && ran[1] === true, 'sent with the confirmation', JSON.stringify(ran));
	ok(/^Erasing all settings/.test(text(modal)) && /http:\/\/192\.0\.2\.9/.test(text(modal)), 'waits for the new address', text(modal));
	reply = null;
	await pass(20); ok(waited === null, 'does not look for the router before it is gone');
	await pass(20); ok(waited?.join() == '192.0.2.9', 'then at the new address', waited);

	/* the router could not erase: no restart, and the page does not wait for ever */
	waited = null; timers = []; reply = S();
	await reset.open(); tick().checked = true; tick().attrs.change(); await go().attrs.click();
	reply = S({ failed: '3 files could not be deleted' });
	await pass(60); t = text(modal);
	ok(/^The settings were not erased/.test(t) && /3 files could not be deleted/.test(t) && waited === null, 'an erase that failed', t);
	await reset.open(); ok(/The last try did not work/.test(text(modal)), 'and the next question tells it', text(modal));

	reply = S({ dhcp: false, wifi: false }); await reset.open(); t = text(modal);
	ok(/gives out no addresses/.test(t) && /WiFi is off until/.test(t), 'an image without DHCP and WiFi', t);
	reply = S({ wait: true }); await reset.open();
	ok(/still checking/.test(text(modal)) && !go() && !tick(), 'not while the firmware is checked', text(modal));
	reply = S({ possible: false }); await reset.open(); ok(/no settings on the flash/.test(text(modal)) && !go(), 'nothing to erase', text(modal));
	reply = null; await reset.open(); ok(/did not answer/.test(notes[0]), 'no answer', notes[0]);

	console.log(`cortex/reset.js: ${n - failed} passed, ${failed} failed`);
	process.exit(failed ? 1 : 0);
})();
