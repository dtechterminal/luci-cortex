// Host test of cortex/net.js with a made-up router: no network, no browser.
// node test.js path/to/net.js
'use strict';
const src = require('fs').readFileSync(process.argv[2], 'utf8');
let bad = 0;
const ok = (c, w) => { if (!c) { bad++; console.log('FAIL', w); } };
const wait = (ms) => new Promise((r) => setTimeout(r, ms || 5));

/* one browser tab: store is its sessionStorage, sid the LuCI session */
function tab(store, sid, answer) {
	const sent = [], on = {}, icpt = [];
	const xhr = { addEventListener: (t, fn) => { xhr.fn = fn; }, readyState: 3, status: 200 };
	const request = { request(target, opt) {
		const calls = JSON.parse(opt.content(xhr));

		sent.push(calls.map((c) => `${c.params[1]}.${c.params[2]}`));
		const text = JSON.stringify(calls.map((c) => ({ jsonrpc: '2.0', id: c.id, result: [ 0, answer(c.params[1], c.params[2]) ] })));

		return wait().then(() => ({ status: 200, text: () => text }));
	} };
	const el = () => ({ classList: { toggle() {} }, prepend() {}, remove() {}, querySelector: () => null });
	const document = Object.assign(el(), { body: el(), getElementById: () => null, addEventListener() {} });
	const window = { setTimeout, addEventListener: (t, fn) => { on[t] = fn; } };
	function View() { return this.__init__(); }
	View.prototype.__init__ = function() { this.done = this.load().then((r) => this.render(r)); };
	const uci = { state: { values: {}, creates: {}, reorder: {} }, loaded: {}, unload() {} };
	const net = new Function('baseclass', 'request', 'rpc', 'poll', 'uci', 'view', 'L', 'window', 'document', 'sessionStorage', 'location', 'E', '_', src)(
		{ extend: (o) => o }, request, { getBaseURL: () => '/ubus', addInterceptor: (fn) => icpt.push(fn) }, { queue: [], remove() {} }, uci, View,
		{ env: { sessionid: sid, resource_version: '1' }, probeRPCBaseURL: () => '/ubus/' }, window, document,
		{ getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = v; }, removeItem: (k) => { delete store[k]; } }, { hash: '' }, el, (s) => Object.assign(new String(s), { format: () => s }));
	let id = 0;
	const call = (o, m, a) => request.request('/ubus/', { method: 'POST', content: { id: ++id, method: 'call', params: [ sid, o, m, a || {} ] } }).then((r) => r.json().result[1]);
	const open = (late, load) => {
		class V extends View {}
		Object.assign(V.prototype, { late, load, render: (r) => r });
		return new V();
	};

	return { net, call, open, sent, icpt, hide: () => on.pagehide() };
}

(async () => {
	/* an answer cut at any place gives the same elements */
	const list = [ { a: 'x],[{"' }, { b: [ 1, { c: '\\"' } ] }, { id: 3, result: [ 0 ] } ], text = JSON.stringify(list);
	for (let n = 1; n < text.length; n += 3) {
		const got = [], t = tab({}, 's1', () => ({})).net.splitter((x) => got.push(JSON.parse(x)));
		for (let i = n; i < text.length + n; i += n) t(text.slice(0, i));
		ok(JSON.stringify(got) == text, `answer in pieces of ${n}`);
	}

	/* quick calls first and together, the slow ones after them, the slowest last */
	const store = {}, reply = (o, m) => m == 'status' && o == 'cortex.isp' ? { n: 1, key: 'secret1', sub: { password: 'secret2', up: true } } : { m };
	let t = tab(store, 's1', reply);
	await Promise.all([ [ 'cortex.voice', 'status' ], [ 'luci-rpc', 'getWirelessDevices' ], [ 'system', 'board' ], [ 'cortex.isp', 'status' ], [ 'system', 'board' ] ].map(([ o, m ]) => t.call(o, m)));
	ok(JSON.stringify(t.sent) == '[["system.board","cortex.isp.status"],["luci-rpc.getWirelessDevices"],["cortex.voice.status"]]', `order: ${JSON.stringify(t.sent)}`);

	/* a call that may change something is never answered from here, and ends the sharing */
	t.sent.length = 0;
	await Promise.all([ t.call('uci', 'set'), t.call('uci', 'set') ]);
	ok(t.sent.flat().length == 2, 'writes go out each time');

	/* what stays for the next page */
	t.hide();
	const kept = store['cortex.last'];
	ok(kept && kept.includes('system.board') && !kept.includes('secret') && !kept.includes('voice') && !kept.includes('s1'), 'kept without passwords, phone and session');

	/* a view with a late list opens from it and asks behind it */
	t = tab({ 'cortex.last': kept }, 's1', () => ({ m: 'new' }));
	let v = t.open([ 'cortex.voice.status' ], () => Promise.all([ t.call('system', 'board'), t.call('cortex.voice', 'status').catch((e) => e.late), t.call('uci', 'get') ]));
	let r = await v.done;
	ok(r[0].m == 'board' && r[1] === true && r[2].m == 'new', `last, late and new answers: ${JSON.stringify(r)}`);
	ok(JSON.stringify(t.sent) == '[["uci.get"]]', `only uci is waited for: ${JSON.stringify(t.sent)}`);
	await wait(30);
	ok(t.sent.flat().includes('system.board') && t.sent.flat().includes('cortex.voice.status') && t.net.old() == null, 'the rest is asked behind it');

	/* any other view, another session, and after a sign-out: only new answers */
	t = tab({ 'cortex.last': kept }, 's1', () => ({ m: 'new' }));
	ok((await t.open(null, () => t.call('system', 'board')).done).m == 'new', 'a view without a late list waits');
	const other = { 'cortex.last': kept };
	t = tab(other, 's2', () => ({ m: 'new' }));
	ok((await t.open([], () => t.call('system', 'board')).done).m == 'new' && !other['cortex.last'], 'another session gets nothing');
	const out = { 'cortex.seen': '{}' };
	t = tab(out, 's1', () => ({}));
	await t.call('system', 'board');
	t.icpt[0]({ error: { code: -32002 } }, { object: 'session' });
	t.hide();
	ok(!out['cortex.last'] && !out['cortex.seen'], 'a session that ended leaves nothing');

	/* leave(): what was not sent is not sent any more */
	t = tab({}, 's1', () => ({}));
	const slow = [ 'cortex.voice', 'luci-rpc' ].map((o, i) => t.call(o, [ 'status', 'getWirelessDevices' ][i]).catch((e) => e.late));
	await wait(2);
	t.net.leave();
	ok((await Promise.all(slow)).includes(true) && t.sent.length == 1, 'one slow call at most after a view is left');

	console.log(bad ? `${bad} failed` : 'net.js: ok');
	process.exit(bad ? 1 : 0);
})();
