// Host test of cortex/slot.js and the texts of cortex/update.js. LuCI, the DOM and
// the clock are stand-ins; data.poll() is a list this test runs second by second.
// node test.js path/to/luci-static/resources
'use strict';
String.prototype.format = function (...a) { let i = 0; return this.replace(/%[sd]/g, () => String(a[i++])); };
const fs = require('fs');
const dir = process.argv[2];
const E = (tag, attrs, kids) => ({ tag, attrs: attrs || {}, kids: [].concat(kids ?? []) });
const text = (n) => n == null ? '' : typeof n == 'string' ? n : n.tag == 'button' ? `[${n.kids.map(text).join('').trim()}]` : n.kids.map(text).filter(Boolean).join(' ');

let now = 1e12, reply, asked = 0, old = null, polls = [], again = [], modal = null, calls = [], interval = [];
Date.now = () => now;
const rpc = { declare: (o) => (...a) => {
	if (o.method != 'status') { calls.push([ o.method, ...a ]); return Promise.resolve({ ok: true, output: 'the plan', save_dir: 'x', status: reply }); }
	asked++;
	return reply instanceof Error ? Promise.reject(reply) : Promise.resolve(JSON.parse(JSON.stringify(reply)));
} };
const ui = { showModal: (title, body) => { modal = [ title, ...body ].map(text).filter(Boolean).join(' '); ui.nodes = body; }, hideModal() {}, createHandlerFn: (c, fn) => fn, addNotification() {} };
const data = { icon: () => '', poll: (fn, every) => { interval.push(every); again.push(fn); polls.push([ fn, every ]); } };
const L = { resolveDefault: (p, d) => Promise.resolve(p).catch(() => d), url: (s) => s };
const load = (name, deps) => new Function(...Object.keys(deps), fs.readFileSync(`${dir}/cortex/${name}.js`, 'utf8'))(...Object.values(deps));
globalThis.window = { setInterval: () => 0, clearInterval() {} };
const slot = load('slot', { baseclass: { extend: (o) => o }, dom: { content() {} }, ui, rpc, data, net: { old: () => old, feed() {}, fed: () => false }, L, _: (s) => s, E });

let failed = 0, n = 0;
const ok = (good, what, got) => { n++; if (!good) { failed++; console.log(`FAIL ${what}${got === undefined ? '' : `: ${got}`}`); } };
const eq = (got, want, what) => ok(got === want, what, `got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`);

const rec = (on) => ({ commit: on, next_active: on, image0_is_valid: 1, image1_is_valid: 1, boot_fail_num: 0, active: 1, records_match: true });
const st = (state, more) => ({ available: true, state, check_failed: false, record: rec(state == 'committed' ? 1 : 0), max_fail: 9,
	next_slot: state == 'committed' ? 'B' : 'A', default_slot: state == 'committed' ? 'B' : 'A', deadman: { armed: false, remaining: null }, ...more });
const ARMED = { deadman: { armed: true, remaining: 800, window: 900 } };
const S = {
	first: st('trial', ARMED), checking: st('checking', ARMED), failed: st('trial', { check_failed: true, ...ARMED }),
	failedStays: st('trial', { check_failed: true }), good: st('committed'), odd: st('unknown')
};
const at = (s) => Object.assign({}, s, { _at: now });
const banner = (s) => text(slot.banner(at(s))), card = (s) => text(slot.card(at(s)));
/* seconds pass: LuCI's poller */
const tick = async (s) => { for (let i = 0; i < s; i++) { now += 1000; for (const [ fn, every ] of polls) if ((now / 1000) % every == 0) { await fn(); await 0; } } };
const fresh = () => { polls = []; again = []; asked = 0; old = null; };

(async () => {
	/* --- the words */
	let b = banner(S.first), c = card(S.first);
	ok(/^Trial boot of OpenWrt Unless you keep OpenWrt, .*about 13 minutes\. \[Keep OpenWrt\] \[Return to stock\]/.test(b), 'first installation: the banner as before', b);
	ok(/This is a trial boot\./.test(c) && /\[Keep OpenWrt\].*\[More time\].*\[Return to stock\]/.test(c), 'first installation: the card as before', c);

	b = banner(S.checking); c = card(S.checking);
	ok(/^Checking the new firmware This takes about two minutes, and there is nothing to confirm\./.test(b), 'checking: the banner says so', b);
	for (const [ where, t ] of [ [ 'banner', b ], [ 'card', c ] ]) {
		ok(!/\[/.test(t), `checking: no button in the ${where}`, t);
		ok(!/Keep|minutes\.|trial|13/.test(t), `checking: no Keep and no countdown in the ${where}`, t);
	}
	ok(/Next start Stock firmware \(slot A\), until the check is over/.test(c) && /Automatic return to stock If the check fails/.test(c) && !/Default firmware/.test(c), 'checking: the card tells what a restart does', c);

	b = banner(S.failed); c = card(S.failed);
	ok(/^The firmware did not pass its check Unless you use it anyway, .*about 13 minutes\. \[Use it anyway\] \[Go back\]/.test(b), 'failed: the choice in the banner', b);
	ok(/\[Use it anyway\].*\[More time\].*\[Go back\]/.test(c) && !/Keep OpenWrt|trial/.test(b + c), 'failed: the choice in the card', c);
	ok(/the next restart starts the stock firmware\. \[Use/.test(banner(S.failedStays)), 'failed, and no restart by itself', banner(S.failedStays));
	eq(banner(S.good), '', 'normal: no banner');
	ok(/^OpenWrt is the default firmware\./.test(card(S.good)) && !/Use it|Keep OpenWrt|check/.test(card(S.good)), 'normal: the card', card(S.good));
	ok(/does not manage/.test(card(S.odd)) && banner(S.odd) == '', 'unknown: as before');
	eq(slot.banner(null), '', 'a router without slots: no banner');
	ok(/no second firmware slot/.test(text(slot.card(null))), 'a router without slots: the card');
	const before = { ...S.first }; delete before.check_failed;
	ok(banner(before) == banner(S.first) && card(before) == card(S.first), 'an old firmware, without the new fields: as before');

	/* --- the buttons */
	const press = async (node, label) => { let hit; (function walk(k) { if (k?.tag == 'button' && text(k) == `[${label}]`) hit = k; k?.kids?.forEach(walk); })(node); await hit.attrs.click(); await 0; };
	reply = S.good; calls = [];
	await press(slot.banner(at(S.failed), () => {}), 'Use it anyway');
	ok(/^Use this firmware anyway\? The router could not confirm/.test(modal) && /\[Use it anyway\]$/.test(modal), '"Use it anyway" asks first', modal);
	eq(JSON.stringify(calls), '[["keep",true]]', 'and has only tried it');
	await press({ tag: 'div', kids: ui.nodes }, 'Use it anyway');
	eq(JSON.stringify(calls), '[["keep",true],["keep",false]]', 'then it keeps the firmware');
	calls = [];
	await press(slot.banner(at(S.failed)), 'Go back');
	ok(/^Return to the stock firmware\?/.test(modal) && JSON.stringify(calls) == '[["revert",true]]', '"Go back" asks first', modal);
	await press(slot.banner(at(S.first)), 'Keep OpenWrt');
	ok(/^Keep OpenWrt\? OpenWrt \(/.test(modal), 'the first installation\'s question is the old one', modal);

	/* --- the page follows the router */
	const follow = (s) => { const seen = []; fresh(); slot.follow(s && at(s), (x) => seen.push(x ? x.silent ? 'silent' : x.check_failed ? 'failed' : x.state : 'none')); return seen; };
	let seen = follow(S.checking);
	reply = S.checking;
	await tick(60);
	eq(seen.length, 0, 'checking: not drawn again while nothing changed');
	reply = S.good;
	await tick(4);
	eq(String(seen), 'committed', 'found good: the page shows it within 4 seconds');
	const a = asked;
	await tick(600);
	eq(asked, a, 'and the router is left alone after that');

	seen = follow(S.checking); reply = S.failed; await tick(4);
	eq(String(seen), 'failed', 'the check fails: the choice within 4 seconds');
	reply = S.good; await tick(61);
	eq(String(seen), 'failed,committed', 'kept from another browser: shown as well');

	seen = follow(S.checking); reply = new Error('gone'); await tick(6);
	eq(seen.length, 0, 'two answers missing: nothing yet');
	await tick(6);
	eq(String(seen), 'silent', 'the router restarts during the check: the page says so, once');
	ok(/The router does not answer\. If it restarted before the check was over, it starts the stock firmware now\./.test(text(slot.banner({ ...at(S.checking), silent: true }))), 'in these words');
	reply = S.checking; await tick(4);
	eq(String(seen), 'silent,checking', 'it answers again and still checks');
	reply = S.good; await tick(4);
	eq(String(seen), 'silent,checking,committed', 'and then it is normal');

	seen = follow(S.first); reply = S.first; await tick(50);
	eq(asked, 0, 'first installation: asked once a minute');
	reply = S.good; await tick(15);
	eq(String(seen), 'committed', 'an old firmware that keeps itself: gone within a minute, without a reload');

	seen = follow(S.good); reply = S.checking; await tick(300);
	eq(asked, 0, 'normal: never asked');
	seen = follow(null); await tick(300);
	eq(polls.length + asked, 0, 'a router without slots: never asked');

	/* opened with a last answer, from before the update */
	const later = (s) => { const r = []; fresh(); old = 5; slot.follow(s && at(s), (x) => r.push(x?.state ?? 'none')); return r; };
	reply = S.checking; seen = later(S.good);
	await again[0](); await 0;
	eq(String(seen), 'checking', 'the last answer was "normal": the new one counts');
	reply = S.good; await tick(4);
	eq(String(seen), 'checking,committed', 'and is followed');
	reply = { available: false }; seen = later(null);
	await again[0](); await tick(600);
	eq(asked, 1, 'no last answer and no slots: asked once');
	reply = new Error('no such object'); seen = later(null);
	await again[0](); await tick(600);
	eq(`${asked} ${seen.length}`, '3 0', 'no such object: given up, nothing drawn');

	/* --- the words while an update is installed */
	const src = fs.readFileSync(`${dir}/cortex/update.js`, 'utf8');
	const fn = src.slice(src.indexOf('function rebooting('), src.indexOf('\n}\n', src.indexOf('function rebooting(')) + 2);
	const rebooting = new Function('ui', 'E', '_', 'olderCortex', `${fn}; return rebooting;`)(ui, E, (s) => s, () => '');
	rebooting({ latest: { tag: 'v1' } }, S.good);
	ok(/the router checks the new firmware by itself, which takes about two minutes\. There is nothing to confirm\. If the check fails, it goes back/.test(modal), 'installing: what comes after the restart', modal);
	rebooting({ latest: { tag: 'v1' } }, null);
	ok(!/check|stock/.test(modal) && /Writing the new firmware/.test(modal), 'installing on a router without slots: no such promise', modal);

	console.log(`${n - failed} of ${n} passed`);
	process.exit(failed ? 1 : 0);
})();
