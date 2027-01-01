// Host test of cortex/slot.js and the texts of cortex/update.js. LuCI, the DOM and
// the clock are stand-ins; data.poll() is a list this test runs second by second.
// node test.js path/to/luci-static/resources
'use strict';
String.prototype.format = function (...a) { let i = 0; return this.replace(/%[sd]/g, () => String(a[i++])); };
const fs = require('fs');
const dir = process.argv[2];
const E = (tag, attrs, kids) => { const on = {}; return { tag, attrs: attrs || {}, kids: [].concat(kids ?? []), on, addEventListener: (e, fn) => { on[e] = fn; } }; };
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
globalThis.window = { setInterval: () => 0, clearInterval() {}, localStorage: { getItem: () => null, setItem() {} } };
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

	/* --- updates into the slot that does not run (g2425g.slot status: slots) */
	const two = (on, kind, more) => ({ running: on, other: on == 'A' ? 'B' : 'A', kind, release: kind == 'openwrt' ? 'v1' : null, failed: kind == 'broken' ? 'v3' : null,
		count: 4, count_min: 2, ready: true, why: null, stock_name: 'Nokia', keep_stock: null, ...more });
	const inA = (state, slots, more) => { const on = state == 'committed' ? 0 : 1; return { ...st(state, more), record: { ...rec(on), active: 0 }, next_slot: on ? 'B' : 'A', default_slot: on ? 'B' : 'A', slots }; };
	const A = inA('committed', two('A', 'openwrt')), stockLeft = (more) => st('committed', { slots: two('B', 'stock', more) });
	ok(slot.mayReplace(stockLeft({ count: 2 })) && !slot.mayReplace(stockLeft({ count: 1 })) && !slot.mayReplace(stockLeft({ ready: false, why: 'flash' })) &&
		!slot.mayReplace(stockLeft({ keep_stock: true })) && !slot.mayReplace(stockLeft({ keep_stock: false })) && !slot.mayReplace(A) && !slot.mayReplace(S.good) && !slot.mayReplace(null) &&
		!slot.mayReplace(st('checking', { slots: two('B', 'stock') })), 'the stock firmware may be replaced: after two updates, and only then');
	b = text(slot.banner(at(stockLeft()), null, 'https://example.net/guide')); c = card(stockLeft());
	ok(/^Make a backup of the Nokia firmware now .*where the Nokia firmware is\. That erases it, and the router keeps no copy\. .*\[OK\] \[Keep the Nokia firmware\] How to make a backup/.test(b), 'after the second update: the note', b);
	ok(/Make a backup.*Nothing chosen yet.*\[Return to stock\]/.test(c), 'and in the card', c);
	eq(banner(stockLeft({ count: 1 })), '', 'after the first update: no note');
	eq(banner(stockLeft({ keep_stock: true })), '', 'the Nokia firmware is kept: no note');

	/* --- the setting "Stock firmware" */
	const inputs = (node) => { const r = []; (function walk(k) { if (k?.tag == 'input') r.push(k); k?.kids?.forEach(walk); })(node); return r; };
	const radios = (x) => inputs(slot.stockSetting(x)).map((r) => (r.attrs.checked === '' ? 'on' : 'off') + (r.attrs.disabled === '' ? ' no' : '')).join(', ');
	eq(radios(stockLeft({ count: 0 })), 'off, off', 'the setting is there before the first update, nothing chosen');
	eq(radios(stockLeft({ keep_stock: true })), 'on, off', 'keep it: chosen');
	eq(radios(stockLeft({ keep_stock: false })), 'off, on', 'use its place: chosen');
	eq(radios(stockLeft({ ready: false, why: 'untested' })), 'off, off no', 'a kind nobody has tried: only "Keep it"');
	for (const [ why, want ] of [ [ 'untested', /nobody has tried it/ ], [ 'voice', /the phone port/ ], [ 'flash', /bad block/ ], [ 'store', /record of its updates/ ], [ 'new', /Not possible on this router\./ ] ])
		ok(want.test(text(slot.stockSetting(stockLeft({ ready: false, why })))), `and why: ${why}`, text(slot.stockSetting(stockLeft({ ready: false, why }))));
	for (const [ count, want ] of [ [ 0, /After 2 more updates, .* The Nokia firmware is erased then/ ], [ 1, /After one more update, .* The Nokia firmware is erased then/ ], [ 2, /From the next update on, .* The Nokia firmware is erased, and no copy is kept/ ] ])
		ok(want.test(text(slot.stockSetting(stockLeft({ count })))), `when, after ${count} updates`, text(slot.stockSetting(stockLeft({ count }))));
	for (const [ what, x ] of [ [ 'another board', S.good ], [ 'no slots', null ], [ 'the stock firmware is gone', A ], [ 'a broken update', st('committed', { slots: two('B', 'broken') }) ], [ 'checking', st('checking', { slots: two('B', 'stock') }) ],
		[ 'a board that cannot use the other slot', st('committed', { slots: { kind: 'stock', keep_stock: null } }) ] ]) eq(slot.stockSetting(x), '', `no setting: ${what}`);
	ok(!/Nokia/.test(text(slot.stockSetting(stockLeft({ stock_name: undefined })))) && /The stock firmware is erased/.test(text(slot.stockSetting(stockLeft({ stock_name: undefined })))), 'without a name it is "the stock firmware"');

	eq([ 'none', true, false ].map((k) => [ 1, 2 ].map((count) => { const x = stockLeft({ count, keep_stock: k == 'none' ? null : k }); return `${slot.mayReplace(x) ? 'ask' : ''}${slot.willReplace(x) ? 'erase' : ''}`; })).join(' '), ',ask , ,erase', 'what an update does: asks, keeps, erases');
	ok(!slot.willReplace(stockLeft({ keep_stock: false, ready: false })) && !slot.willReplace(A) && !slot.willReplace(null), 'chosen, but not possible here: nothing is erased');
	eq(slot.updateLine(stockLeft({ keep_stock: false })), 'This update erases the Nokia firmware. The version that runs now stays as the way back.', 'the line in the install dialog: erases');
	eq(slot.updateLine(stockLeft({ keep_stock: false, count: 1 })), 'This update replaces the version that runs now. The Nokia firmware stays.', 'chosen, but too early: it stays');
	eq(slot.updateLine(stockLeft({ keep_stock: true })), 'This update replaces the version that runs now. The Nokia firmware stays.', 'kept');
	eq([ stockLeft(), A, S.good, null ].map((x) => slot.updateLine(x)).join(), ',,,', 'no line: not chosen, no stock firmware, no slots');
	c = card(A);
	ok(/^This version is the default firmware\. DTTOS v1 stays in slot B: you can start it again here\./.test(c) && /Running This version \(slot A\)/.test(c) && /Way back DTTOS v1 \(slot B\)/.test(c) &&
		/\[Start the previous version\]/.test(c) && !/[Ss]tock|Nokia/.test(c), 'slot A runs: the card', c);
	eq(banner(A), '', 'and no banner');
	ok(/DTTOS v1 stays in slot A as the fallback: after 9 failed starts/.test(card(st('committed', { slots: two('B', 'openwrt') }))), 'slot B runs, the version before in slot A');
	for (const [ what, s, want ] of [
		[ 'checking', inA('checking', two('A', 'openwrt'), ARMED), /it would start DTTOS v1\./ ],
		[ 'silent', { ...inA('checking', two('A', 'openwrt')), silent: true }, /it starts DTTOS v1 now\./ ],
		[ 'check failed', inA('trial', two('A', 'openwrt'), { check_failed: true, ...ARMED }), /returns to DTTOS v1 in about 13 minutes\. \[Use it anyway\].*\[Go back\]/ ],
		[ 'not kept', inA('trial', two('A', 'openwrt')), /^This version is not confirmed The next restart starts DTTOS v1 .*\[Use it anyway\] \[Go back\]/ ]
	]) ok(want.test(banner(s)) && !/[Ss]tock|Nokia/.test(banner(s) + card(s)), `${what}: back to the version before, no stock firmware`, `${banner(s)} | ${card(s)}`);
	const broke = st('committed', { slots: two('B', 'broken') });
	ok(/^The last update did not work DTTOS v3 did not pass its check.* \[OK\]$/.test(banner(broke)) && /Way back None until the next update/.test(card(broke)) && !/Start the previous|Return to stock/.test(card(broke)), 'an update that did not work', card(broke));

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

	calls = []; await press(slot.card(at(A)), 'Start the previous version');
	ok(/^Start DTTOS v1 again\? .*slot B\..*settings of that time/.test(modal) && JSON.stringify(calls) == '[["previous",true]]', '"Start the previous version" asks first', modal);
	calls = []; await press(slot.banner(at(inA('trial', two('A', 'openwrt')))), 'Go back');
	ok(/^Go back to DTTOS v1\?/.test(modal) && !/Nokia|stock/.test(modal) && JSON.stringify(calls) == '[["revert",true]]', '"Go back" to the version before', modal);
	calls = []; reply = stockLeft({ keep_stock: true }); let drawn;
	await press(slot.banner(at(stockLeft()), (x) => { drawn = x; }), 'Keep the Nokia firmware'); await 0; await 0; await 0;
	ok(JSON.stringify(calls) == '[["keep_stock",true]]' && drawn?.slots.keep_stock, '"Keep the Nokia firmware" is saved and shown', JSON.stringify(calls));

	/* choosing in the card */
	const wait = async () => { for (let i = 0; i < 6; i++) await 0; };
	const live = (x) => { const list = inputs(slot.stockSetting(x, (y) => { drawn = y; })); list.forEach((r) => { r.checked = r.attrs.checked === ''; }); return list; };
	calls = []; drawn = null; reply = stockLeft({ keep_stock: true });
	let [ keepIt, useIt ] = live(stockLeft());
	await keepIt.attrs.change(); await wait();
	ok(JSON.stringify(calls) == '[["keep_stock",true]]' && drawn?.slots.keep_stock === true, '"Keep it" is saved at once', JSON.stringify(calls));
	for (const [ was, want ] of [ [ null, 'false,false' ], [ true, 'true,false' ] ]) {
		calls = []; [ keepIt, useIt ] = live(stockLeft({ keep_stock: was })); useIt.checked = true; keepIt.checked = false;
		await useIt.attrs.change(); await wait();
		ok(/^Use the place of the Nokia firmware for updates\? Nothing is erased now\. .*automatic updates never erase it.*keeps no copy of it.*I have a backup/.test(modal) && !calls.length, '"Use its place" asks first', modal);
		eq(`${keepIt.checked},${useIt.checked}`, want, 'and is not chosen yet');
		const box = inputs({ kids: ui.nodes })[0], go = (() => { let hit; (function walk(k) { if (k?.tag == 'button' && text(k) == '[Use its place]') hit = k; k?.kids?.forEach(walk); })({ kids: ui.nodes }); return hit; })();
		box.checked = false; go.on.click(); await wait();
		ok(!calls.length && go.attrs.disabled === '', 'without the tick nothing happens');
		box.checked = true; box.on.change(); reply = stockLeft({ keep_stock: false }); go.on.click(); await wait();
		ok(JSON.stringify(calls) == '[["keep_stock",false]]' && drawn?.slots.keep_stock === false && go.disabled === false, 'with it the choice is saved', JSON.stringify(calls));
	}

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
	rebooting({ latest: { tag: 'v2' } }, A, 'the version that runs now (v1), with its settings');
	ok(/If the check fails, it goes back to the version that runs now \(v1\)/.test(modal) && !/stock/.test(modal), 'installing into the other slot: back to this version', modal);
	rebooting({ latest: { tag: 'v1' } }, null);
	ok(!/check|stock/.test(modal) && /Writing the new firmware/.test(modal), 'installing on a router without slots: no such promise', modal);

	console.log(`${n - failed} of ${n} passed`);
	process.exit(failed ? 1 : 0);
})();
