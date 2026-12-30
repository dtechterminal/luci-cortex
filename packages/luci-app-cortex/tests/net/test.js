// Host test of cortex/net.js with a made-up router: no network, no browser.
// node test.js path/to/net.js [the directory of all modules]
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
		{ env: { sessionid: sid, resource_version: '1', scriptname: '/cgi-bin/luci' }, probeRPCBaseURL: () => '/ubus/' }, window, document,
		{ getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = v; }, removeItem: (k) => { delete store[k]; } }, { hash: '' }, el, (s) => Object.assign(new String(s), { format: () => s }));
	let id = 0;
	const call = (o, m, a) => request.request('/ubus/', { method: 'POST', content: { id: ++id, method: 'call', params: [ sid, o, m, a || {} ] } }).then((r) => r.json().result[1]);
	const open = (late, load) => {
		class V extends View {}
		Object.assign(V.prototype, { late, load, render: (r) => r });
		return new V();
	};

	return { net, call, open, sent, icpt, hide: () => on.pagehide(), raw: (url, opt) => request.request(url, opt) };
}

/* LuCI's Save & Apply is a POST to its own address */
const request_apply = (t) => t.raw('/cgi-bin/luci/admin/uci/apply_rollback', { method: 'POST', content: () => '[]' });

(async () => {
	/* an answer cut at any place gives the same elements */
	const list = [ { a: 'x],[{"' }, { b: [ 1, { c: '\\"' } ] }, { id: 3, result: [ 0 ] } ], text = JSON.stringify(list);
	for (let n = 1; n < text.length; n += 3) {
		const got = [], t = tab({}, 's1', () => ({})).net.splitter((x) => got.push(JSON.parse(x)));
		for (let i = n; i < text.length + n; i += n) t(text.slice(0, i));
		ok(JSON.stringify(got) == text, `answer in pieces of ${n}`);
	}

	/* quick calls first and together, the slow ones after them, the slowest last */
	const store = {}, reply = (o, m) => m == 'status' && o == 'cortex.isp' ? { n: 1, key: 'secret1', sub: { password: 'secret2', up: true }, sae_password: [ 'secret3' ], r0kh: [ '02:00:00:00:00:01,secret4' ], psks: { a: 'secret5' } } : { m };
	let t = tab(store, 's1', reply);
	await Promise.all([ [ 'cortex.voice', 'status' ], [ 'luci-rpc', 'getWirelessDevices' ], [ 'system', 'board' ], [ 'cortex.isp', 'status' ], [ 'system', 'board' ] ].map(([ o, m ]) => t.call(o, m)));
	ok(JSON.stringify(t.sent) == '[["system.board","cortex.isp.status"],["luci-rpc.getWirelessDevices"],["cortex.voice.status"]]', `order: ${JSON.stringify(t.sent)}`);

	/* a call that may change something is never answered from here, and ends the sharing */
	t.sent.length = 0;
	await Promise.all([ t.call('uci', 'set'), t.call('uci', 'set') ]);
	ok(t.sent.flat().length == 2, 'writes go out each time');

	/* nor do answers from before it stay for the next page */
	t.hide();
	ok(!JSON.parse(store['cortex.last']).d.length, 'nothing from before a write is kept');
	await t.call('system', 'board');
	request_apply(t);
	t.hide();
	ok(!JSON.parse(store['cortex.last']).d.length, 'nothing from before Save & Apply is kept');
	await Promise.all([ t.call('system', 'board'), t.call('cortex.isp', 'status'), t.call('cortex.voice', 'status') ]);
	await t.call('cortex.update', 'check');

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
	const frame = [ 'uci', 'cortex.setup', 'system' ].map((o, i) => t.call(o, [ 'changes', 'status', 'board' ][i]).then(() => 'answered', (e) => e.late));
	t.net.leave();
	ok((await Promise.all(frame)).join() == 'answered,answered,true', `the frame's own calls stay when a view goes: ${await Promise.all(frame)}`);

	/* every call the modules declare is known: as a read (net.js KEEP, READ),
	   or here because it changes something. A new one belongs in one of them */
	if (process.argv[3]) {
		const CHANGES = new Set(`cortex.awg.parse cortex.awg.remove cortex.awg.save cortex.brand.logo_remove cortex.brand.logo_set
			cortex.chanai.apply cortex.chanai.dismiss cortex.chanai.optimize cortex.chanai.set_settings
			cortex.clientid.del_alias cortex.clientid.refresh cortex.clientid.search_devices cortex.clientid.set_alias cortex.clientid.set_override cortex.clientid.set_settings
			cortex.hw.gpon_serial cortex.isp.set_settings cortex.latency.refresh_icon cortex.latency.set_targets cortex.multiwan.set cortex.nas.eject cortex.nas.set
			cortex.report.generate cortex.setup.set_done cortex.setup.set_ppe cortex.speedtest.cancel cortex.speedtest.set_schedule cortex.speedtest.start
			cortex.tailscale.api_key cortex.tailscale.check cortex.tailscale.connect cortex.tailscale.job cortex.tailscale.keep cortex.tailscale.login cortex.tailscale.logout
			cortex.tailscale.service cortex.tailscale.set cortex.tailscale.set_ip
			cortex.update.dismiss cortex.update.download cortex.update.install cortex.update.set_settings
			cortex.voice.clear_call_log cortex.voice.copy_firmware_from_stock cortex.voice.del_account cortex.voice.inform cortex.voice.install_addon cortex.voice.set_account
			cortex.voice.set_acs cortex.voice.set_acs_preset cortex.voice.set_line cortex.voice.set_mode cortex.voice.set_service cortex.voice.set_voice cortex.voice.set_webphone
			cortex.voice.webphone_login cortex.wan.acme_eab cortex.wan.cert_export cortex.wan.cert_import cortex.wan.mtu_probe cortex.wan.upstream6
			file.exec g2425g.slot.keep g2425g.slot.keepalive g2425g.slot.revert luci.setPassword
			luci.wireguard.generateKeyPair luci.wireguard.generatePsk system.reboot uci.revert`.split(/\s+/));
		const fs = require('fs'), path = require('path'), n = tab({}, 's1', () => ({})).net, late = [];
		const js = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? js(path.join(d, e.name)) : /\.js$/.test(e.name) ? [ path.join(d, e.name) ] : []);
		const calls = new Set(js(process.argv[3]).flatMap((f) => {
			const t = fs.readFileSync(f, 'utf8');

			for (const m of t.matchAll(/^\tlate: \[([^\]]*)\]/gm))
				late.push(...(m[1].match(/[\w.-]+/g) || []));

			return Array.from(t.matchAll(/object: '([^']+)', method: '([^']+)'/g), (m) => `${m[1]}.${m[2]}`);
		}));

		ok(calls.size > 80, `${calls.size} declared calls found`);
		for (const c of calls)
			ok(n.reads(c) != CHANGES.has(c), `${c}: ${CHANGES.has(c) ? 'both a read and a change' : 'neither known as a read (net.js) nor as a change (this test)'}`);
		for (const c of late)
			ok(calls.has(c) && n.reads(c), `a view does not wait for ${c}, which is no declared read`);
	}

	console.log(bad ? `${bad} failed` : 'net.js: ok');
	process.exit(bad ? 1 : 0);
})();
