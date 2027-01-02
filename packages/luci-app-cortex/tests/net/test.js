// Host test of cortex/net.js with a made-up router: no network, no browser.
// node test.js path/to/net.js [the directory of all modules]
'use strict';
const src = require('fs').readFileSync(process.argv[2], 'utf8');
let bad = 0;
const ok = (c, w) => { if (!c) { bad++; console.log('FAIL', w); } };
const wait = (ms) => new Promise((r) => setTimeout(r, ms || 5));
/* ms, and on a busy computer up to two seconds more, until fn() is true */
const soon = async (ms, fn) => { await wait(ms); for (let i = 0; i < 400 && !fn(); i++) await wait(); };

/* one browser tab: store is its sessionStorage, sid the LuCI session */
/* live: the router's event stream, { hang() } to refuse it */
function tab(store, sid, answer, live) {
	const sent = [], on = {}, icpt = [], seen = [], lines = [];
	const xhr = { addEventListener: (t, fn) => { xhr.fn = fn; }, readyState: 3, status: 200 };
	const request = { request(target, opt) {
		const calls = JSON.parse(opt.content(xhr));

		sent.push(calls.map((c) => `${c.params[1]}.${c.params[2]}`));
		const text = JSON.stringify(calls.map((c) => ({ jsonrpc: '2.0', id: c.id, result: [ 0, answer(c.params[1], c.params[2], c.params[3]) ] })));

		return wait().then(() => ({ status: 200, text: () => text }));
	} };
	const el = () => ({ classList: { toggle() {} }, prepend() {}, remove() {}, querySelector: () => null });
	const document = Object.assign(el(), { body: el(), getElementById: () => null, hidden: false, addEventListener: (t, fn) => { if (t == 'visibilitychange') seen.push(fn); } });
	const timers = new Set();
	const window = { setTimeout: (fn, ms, ...a) => { const t = setTimeout(fn, ms, ...a); timers.add(t); return t; }, clearTimeout, clearInterval, setInterval: (fn, ms) => { const t = setInterval(fn, ms); timers.add(t); return t; }, addEventListener: (t, fn) => { on[t] = fn; }, ReadableStream: live && ReadableStream };
	const fetch = (url, { headers, signal }) => {
		const l = { url, headers, open: true };

		lines.push(l);
		if (live.refuse)
			return Promise.resolve({ headers: { get: () => 'application/json' } });
		const body = new ReadableStream({ start(c) {
			l.say = (ev, d) => c.enqueue(new TextEncoder().encode(`event: ${ev}\ndata: ${JSON.stringify(d)}\n\n`));
			l.raw = (t) => c.enqueue(new TextEncoder().encode(t));
			l.end = () => { l.open = false; c.close(); };
			signal.addEventListener('abort', () => { if (l.open) { l.open = false; c.error(new Error('abort')); } });
		} });
		return Promise.resolve({ headers: { get: () => 'text/event-stream' }, body });
	};
	const poll = { queue: [], remove() {}, active: () => true, step() { poll.steps++; }, steps: 0, tick: 7 };
	function View() { return this.__init__(); }
	View.prototype.__init__ = function() { this.done = this.load().then((r) => this.render(r)); };
	const uci = { state: { values: {}, creates: {}, reorder: {} }, loaded: {}, unload() {}, save: () => wait(20) };
	const net = new Function('baseclass', 'request', 'rpc', 'poll', 'uci', 'view', 'L', 'window', 'document', 'sessionStorage', 'location', 'E', '_', 'fetch', src)(
		{ extend: (o) => o }, request, { getBaseURL: () => '/ubus', addInterceptor: (fn) => icpt.push(fn), declare: ({ object, method, params }) => (...a) => call(object, method, Object.fromEntries((params || []).map((p, i) => [ p, a[i] ]))) }, poll, uci, View,
		{ env: { sessionid: sid, resource_version: '1', scriptname: '/cgi-bin/luci' }, probeRPCBaseURL: () => '/ubus/' }, window, document,
		{ getItem: (k) => store[k] ?? null, setItem: (k, v) => { store[k] = v; }, removeItem: (k) => { delete store[k]; } }, { hash: '' }, el, (s) => Object.assign(new String(s), { format: () => s }), fetch);
	let id = 0;
	const call = (o, m, a) => request.request('/ubus/', { method: 'POST', content: { id: ++id, method: 'call', params: [ sid, o, m, a || {} ] } }).then((r) => r.json().result[1]);
	/* moved: a view that comes without a page load */
	const open = (late, load, moved) => {
		class V extends View {}
		Object.assign(V.prototype, { late, load, render: (r) => r });
		return moved ? net.start({ constructor: V }) : new V();
	};

	return { net, uci, call, open, sent, icpt, poll, lines, show: (y) => { document.hidden = !y; seen.forEach((fn) => fn()); }, stop: () => timers.forEach(clearTimeout), hide: () => on.pagehide(), raw: (url, opt) => request.request(url, opt) };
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
	await soon(150, () => t.sent.flat().includes('system.board') && t.sent.flat().includes('cortex.voice.status') && t.net.old() == null);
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
		const CHANGES = new Set(`cortex.awg.parse cortex.awg.remove cortex.awg.save cortex.ikev2.key cortex.ikev2.make cortex.ikev2.take cortex.brand.logo_remove cortex.brand.logo_set
			cortex.chanai.apply cortex.chanai.dismiss cortex.chanai.optimize cortex.chanai.set_settings
			cortex.clientid.del_alias cortex.clientid.refresh cortex.clientid.search_devices cortex.clientid.set_alias cortex.clientid.set_override cortex.clientid.set_settings
			cortex.hw.gpon_serial cortex.isp.set_settings cortex.latency.refresh_icon cortex.latency.set_targets cortex.multiwan.set cortex.nas.eject cortex.nas.set
			cortex.crypt.encrypt cortex.crypt.unlock cortex.crypt.lock cortex.crypt.password cortex.crypt.auto cortex.crypt.forget cortex.usb.use
			cortex.report.generate cortex.setup.set_done cortex.setup.set_ppe cortex.speedtest.cancel cortex.speedtest.set_schedule cortex.speedtest.set_server cortex.speedtest.start
			cortex.tailscale.api_key cortex.tailscale.check cortex.tailscale.connect cortex.tailscale.job cortex.tailscale.keep cortex.tailscale.login cortex.tailscale.logout
			cortex.tailscale.service cortex.tailscale.set cortex.tailscale.set_ip
			cortex.flows.clear_history cortex.flows.set_history cortex.flows.set_mode
			cortex.update.dismiss cortex.update.download cortex.update.install cortex.update.cortex_install cortex.update.set_settings
			cortex.voice.clear_call_log cortex.voice.copy_firmware_from_stock cortex.voice.del_account cortex.voice.inform cortex.voice.install_addon cortex.voice.set_account
			cortex.voice.set_acs cortex.voice.set_acs_preset cortex.voice.set_line cortex.voice.set_mode cortex.voice.set_service cortex.voice.set_voice cortex.voice.set_webphone
			cortex.voice.webphone_login cortex.wan.acme_eab cortex.wan.cert_export cortex.wan.cert_import cortex.wan.mtu_probe cortex.wan.upstream6
			file.exec g2425g.slot.keep g2425g.slot.keep_stock g2425g.slot.keepalive g2425g.slot.previous g2425g.slot.revert g2425g.reset.run luci.setPassword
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

	/* the router's news */
	{
		const news = { epoch: 'e1', ver: { net: 1, clients: 1 }, lease: 30, rates: [] };
		const say = (o, m) => o == 'cortex.live' && m == 'watch' ? { ...news, ver: { ...news.ver } } : { m };
		const live = {}, asked = (t, n) => t.sent.flat().filter((c) => c == n).length;
		const dump = [ 'network.interface', 'dump' ], hosts = [ 'luci-rpc', 'getHostHints' ];
		let t = tab({}, 's1', say, live), told = 0;

		await t.call(...dump);
		await t.call(...dump);
		ok(asked(t, 'network.interface.dump') == 2 && !t.lines.length, 'no stream: nothing counts, and none is opened unasked');

		const off = t.net.onNews('net', () => { told++; });
		await soon(30, () => t.lines.length == 1 && t.net.live());
		ok(t.lines.length == 1 && t.net.live(), 'one stream, up after the first watch');
		ok(t.lines[0]?.headers.Authorization == 'Bearer s1' && !/s1/.test(t.lines[0].url), 'the session goes in the header, not in the address');
		t.net.onNews('clients', () => {});
		await soon(20, () => t.lines.length == 1);
		ok(t.lines.length == 1, 'a second listener uses the same stream');

		/* known from before the stream: asked once more, then it counts */
		t.sent.length = 0;
		for (let i = 0; i < 3; i++) { await t.call(...dump); await t.call(...hosts); }
		ok(asked(t, 'network.interface.dump') == 1 && asked(t, 'luci-rpc.getHostHints') == 1, `asked once while nothing changes: ${JSON.stringify(t.sent)}`);
		await t.call('uci', 'get'); await t.call('uci', 'get');
		ok(asked(t, 'uci.get') == 2, 'a read no topic covers is asked each time');

		/* a change of one topic, in pieces, and told twice */
		const msg = `event: changed\ndata: ${JSON.stringify({ epoch: 'e1', ver: { net: 2, clients: 1 } })}\n\n`;
		t.lines[0].raw(msg.slice(0, 20)); await wait(); t.lines[0].raw(msg.slice(20) + msg);
		await soon(10, () => told == 1);
		ok(told == 1, `the listener of the topic is told once: ${told}`);
		t.sent.length = 0;
		await t.call(...dump); await t.call(...hosts);
		ok(asked(t, 'network.interface.dump') == 1 && !asked(t, 'luci-rpc.getHostHints'), 'only the answers of that topic are out of date');

		/* an answer asked before the change does not count after it */
		const p = t.call(...hosts.slice(0, 1), 'getDHCPLeases');
		t.lines[0].say('changed', { epoch: 'e1', ver: { net: 2, clients: 2 } });
		await p; await wait(10); t.sent.length = 0;
		await t.call('luci-rpc', 'getDHCPLeases');
		ok(asked(t, 'luci-rpc.getDHCPLeases') == 1, 'an answer that crossed the change is asked again');

		/* a write empties the memory */
		await t.call('uci', 'set'); t.sent.length = 0;
		await t.call(...dump);
		ok(asked(t, 'network.interface.dump') == 1, 'nothing from before a write counts');

		/* counters: named to the router, given to the view; a fault in it ends nothing */
		let got = 0;
		news.rates = [ 'pon0' ];
		t.net.rates([ 'pon0' ], () => { got++; throw new Error('view'); });
		await wait(20);
		t.lines[0].say('rates', { t: 1, period: 250, d: {} }); t.lines[0].say('rates', { t: 2, period: 250, d: {} });
		await soon(10, () => got == 2 && t.net.live());
		ok(got == 2 && t.net.live(), `counters arrive, a fault in the view ends nothing: ${got}`);

		/* the stream stays over a page move, the old view hears nothing more */
		told = 0;
		t.net.leave();
		t.lines[0].say('changed', { epoch: 'e1', ver: { net: 3, clients: 2 } });
		await soon(10, () => told == 0 && t.lines[0].open && t.lines.length == 1);
		ok(told == 0 && t.lines[0].open && t.lines.length == 1, 'a page move keeps the stream and drops the listeners');
		off();

		/* hidden: no stream, no polls; shown: a new one, and what changed meanwhile is known */
		t.net.onNews('net', () => { told++; });
		await t.call(...dump);
		t.show(false);
		await wait(10);
		const steps = t.poll.steps;
		t.poll.step();
		ok(!t.lines[0].open && !t.net.live() && t.poll.steps == steps, 'a hidden tab has no stream and does not poll');
		news.ver = { net: 9, clients: 2 };
		t.show(true);
		await wait(30);
		t.poll.step();
		ok(t.lines.length == 2 && t.net.live() && told == 1 && t.poll.steps == steps + 1 && t.poll.tick == 0, `back on show: a new stream, the change of the meantime, the polls: ${told}`);

		/* the router started again: other epoch, small numbers */
		await t.call(...dump); told = 0;
		t.lines[1].say('changed', { epoch: 'e2', ver: { net: 1, clients: 1 } });
		await wait(10); t.sent.length = 0;
		await t.call(...dump);
		ok(told == 1 && asked(t, 'network.interface.dump') == 1, 'a new epoch: nothing old counts');

		/* a change while a page opens: its next question is not served from before it */
		{
			const v = t.open(null, () => t.call(...hosts), true);

			await wait(2);
			t.lines[1].say('changed', { epoch: 'e2', ver: { net: 1, clients: 2 } });
			await v.done;
			t.sent.length = 0;
			await t.call(...hosts);
			ok(asked(t, 'luci-rpc.getHostHints') == 1, 'an opening page asks again after a change');
			await wait(20);
		}

		/* work that ends later knows whether its view is still there */
		const here = t.net.here();
		ok(here(), 'the view shows');
		t.net.leave();
		ok(!here(), 'the view has gone');

		/* sign-out */
		t.net.forget();
		ok(t.net.over(), 'the session is over');
		await soon(10, () => !t.lines[1].open && !t.net.live());
		ok(!t.lines[1].open && !t.net.live(), 'a sign-out ends the stream');
		t.show(false); t.show(true); await soon(20, () => t.lines.length == 2);
		ok(t.lines.length == 2, 'and none comes after it');
		t.stop();

		/* counters named while the first watch is on its way are asked for as well */
		{
			t = tab({}, 's1', say, {});
			t.net.onNews('net', () => {});
			await wait(1);
			t.net.rates([ 'lan1' ], () => {});
			await soon(40, () => asked(t, 'cortex.live.watch') == 2 && t.net.live());
			ok(asked(t, 'cortex.live.watch') == 2 && t.net.live(), `the late counters are asked for: ${asked(t, 'cortex.live.watch')}`);
			t.stop();
		}

		/* a feed that goes on from an answer (Flows): told when it comes and when it ends */
		{
			const ev = [], flows = { open: (id) => ev.push('open ' + id), take: (d) => ev.push(d), lost: () => ev.push('lost') };
			const up = () => t.lines.filter((l) => l.open).map((l) => l.url.split('/').pop()).join();
			let id = '11', may = [ 'flows' ];

			news.rates = []; news.ver = { net: 1, clients: 1 };
			t = tab({}, 's1', (o, m, a) => m == 'page' ? (id ? { id, stream: `cortex.live.page.${id}` } : {}) : m == 'watch' && a?.page ? { ...news, feeds: a.feeds.filter((f) => may.includes(f)) } : say(o, m), {});
			told = 0;
			t.net.onNews('net', () => { told++; });
			await soon(20, () => t.net.feed('flows', flows));
			ok(t.net.feed('flows', flows), 'there are streams here');
			await soon(30, () => up() == 'cortex.live.page.11' && ev.join() == 'open 11');
			ok(up() == 'cortex.live.page.11' && ev.join() == 'open 11', `its own stream instead of the common one, never "lost" on the way: ${up()} ${ev}`);
			t.lines[1].say('flows', { ver: 1 }); t.lines[1].say('changed', { epoch: 'e1', ver: { net: 2, clients: 1 } }); t.lines[1].say('other', {});
			await soon(20, () => ev.length == 2 && ev[1].ver == 1 && told == 1);
			ok(ev.length == 2 && ev[1].ver == 1 && told == 1, `it brings the news of the page and the topics: ${JSON.stringify(ev)} ${told}`);
			t.net.feed('activity', () => {});
			await soon(30, () => ev.length == 2 && t.lines.length == 2);
			ok(ev.length == 2 && t.lines.length == 2, 'another feed: the same stream, no new "open"');

			/* questions that the news go on from are never shared */
			t.sent.length = 0;
			await Promise.all([ 1, 2 ].map(() => t.call('cortex.flows', 'live', { watch: 'a' })));
			ok(asked(t, 'cortex.flows.live') == 2, 'each question with a watch is asked');

			ev.length = 0;
			t.show(false); await soon(10, () => !up() && ev.join() == 'lost');
			ok(!up() && ev.join() == 'lost', `hidden: none, and the page knows: ${up()} ${ev}`);
			id = '22';
			t.show(true); await soon(30, () => up() == 'cortex.live.page.22' && ev.join() == 'lost,open 22');
			ok(up() == 'cortex.live.page.22' && ev.join() == 'lost,open 22', `on show: asked for again: ${ev}`);

			/* the recorder is off */
			may = []; ev.length = 0;
			t.net.feed('flows', null); t.net.feed('flows', flows); await soon(30, () => up() == 'cortex.live.page.22' && ev.join() == 'lost' && t.net.live());
			ok(up() == 'cortex.live.page.22' && ev.join() == 'lost' && t.net.live(), `not given: the page is told, the stream stays: ${up()} ${ev}`);
			may = [ 'flows' ];
			t.net.feed('flows', null); t.net.feed('flows', flows); await soon(30, () => ev.join() == 'lost,open 22');
			ok(ev.join() == 'lost,open 22', `wanted once more: ${ev}`);

			/* no stream of its own to be had: the common one, and the page is told */
			id = null; ev.length = 0;
			t.show(false); t.show(true); await soon(30, () => up() == 'cortex.live' && ev.join() == 'lost,lost' && t.net.live());
			ok(up() == 'cortex.live' && ev.join() == 'lost,lost' && t.net.live(), `no own stream: the common one: ${up()} ${ev}`);
			ev.length = 0;
			t.net.leave(); await soon(30, () => up() == 'cortex.live' && !ev.length);
			ok(up() == 'cortex.live' && !ev.length, 'it goes with the page');
			t.stop();
		}

		/* feeds: one stream on an object of its own, which the watch names; a view that goes ends them */
		{
			t = tab({}, 's1', (o, m) => m == 'page' ? { id: 'ab', stream: 'cortex.live.page.ab' } : say(o, m), {});
			const got = [];
			t.net.onNews('net', () => {});
			await wait(20);
			t.net.feed('activity', (d) => got.push(d));
			await soon(40, () => !t.lines[0].open && t.lines.length == 2 && /\/subscribe\/cortex\.live\.page\.ab$/.test(t.lines[1].url));
			ok(!t.lines[0].open && t.lines.length == 2 && /\/subscribe\/cortex\.live\.page\.ab$/.test(t.lines[1].url), `a stream of its own, the other ends: ${t.lines.map((l) => l.url)}`);
			ok(!t.net.fed('activity'), 'asked for, not here yet');
			t.lines[1].say('activity', { all: true }); t.lines[1].say('usage', { all: true });
			await soon(10, () => got.length == 1 && t.net.fed('activity') && !t.net.fed('usage'));
			ok(got.length == 1 && t.net.fed('activity') && !t.net.fed('usage'), 'the feed comes to the view, one nobody wants does not');
			t.sent.length = 0;
			t.net.feed('usage', () => {});
			await soon(20, () => t.lines.length == 2 && asked(t, 'cortex.live.watch') == 1);
			ok(t.lines.length == 2 && asked(t, 'cortex.live.watch') == 1, 'another feed on the same stream');
			t.net.leave();
			t.lines[1].say('activity', {});
			await soon(10, () => got.length == 1 && !t.net.fed('activity') && t.lines[1].open);
			ok(got.length == 1 && !t.net.fed('activity') && t.lines[1].open, 'the view goes: no more of it, the stream stays');
			await t.open(null, () => 1, true).done;
			await soon(30, () => asked(t, 'cortex.live.watch') == 2);
			ok(asked(t, 'cortex.live.watch') == 2, 'and the router is told that nobody wants them');
			t.stop();

			/* what a service answers comes with its feed: the page's own question gets it */
			const srv = {};
			t = tab({}, 's1', (o, m) => m == 'page' ? { id: 'ab', stream: 'cortex.live.page.ab' } : o == 'cortex.gpon' ? { rx: 1 } : say(o, m), srv);
			let heard = 0;
			t.net.feed('gpon', () => {});
			t.net.onNews('gpon', () => heard++);
			await soon(40, () => t.lines[t.lines.length - 1]?.say);
			const l = t.lines[t.lines.length - 1], gpon = () => t.call('cortex.gpon', 'status');
			l.say('gpon', { all: true, of: [ 'cortex.gpon.status', {} ], r: { rx: 2 } });
			await wait(10);
			t.sent.length = 0;
			ok((await gpon()).rx == 2 && !t.sent.length && heard == 1, 'the answer from the stream, without a question');
			l.say('gpon', { of: [ 'cortex.gpon.status', {} ] });
			await wait(10);
			ok((await gpon()).rx == 1 && asked(t, 'cortex.gpon.status') == 1, 'too long for the stream: the page asks');
			l.say('gpon', { of: [ 'cortex.gpon.status', {} ], r: { rx: 3 } });
			await wait(10);
			await t.call('uci', 'set');
			ok((await gpon()).rx == 1, 'nothing from before a write');

			/* a page that follows a job: the next step, or the clock without one */
			const t0 = Date.now();
			setTimeout(() => l.say('changed', { epoch: 'e1', ver: { net: 1, clients: 1, update: 7 } }), 30);
			await t.net.next('update', 5000);
			ok(Date.now() - t0 < 1000, 'the next step ends the wait');
			srv.refuse = true;
			l.end();
			await wait(20);
			await t.net.next('update', 20);
			ok(Date.now() - t0 < 2000, 'and without a stream the clock does');
			t.stop();

			/* a router that has no stream of its own to give */
			t = tab({}, 's1', say, {});
			t.net.feed('activity', () => {});
			await soon(40, () => t.lines.length == 1 && /cortex\.live$/.test(t.lines[0].url) && t.net.live() && !t.net.fed('activity'));
			ok(t.lines.length == 1 && /cortex\.live$/.test(t.lines[0].url) && t.net.live() && !t.net.fed('activity'), 'refused: the plain stream, and the view polls');
			t.stop();
		}

		/* settings on their way hold page moves */
		{
			t = tab({}, 's1', say);
			const p = t.uci.save();

			ok(t.net.held(), 'held while uci saves');
			await p; await wait();
			ok(!t.net.held(), 'and free after it');
			await t.net.hold(Promise.reject(new Error('x'))).catch(() => {});
			ok(!t.net.held(), 'also after a failure');
		}

		/* refused, or a router without watch: every page polls as before */
		for (const [ what, l, a ] of [ [ 'refused', { refuse: true }, say ], [ 'older firmware', {}, () => ({}) ] ]) {
			t = tab({}, 's1', a, l);
			t.net.onNews('net', () => {});
			await wait(30);
			t.sent.length = 0;
			await t.call(...dump); await t.call(...dump);
			ok(!t.net.live() && asked(t, 'network.interface.dump') == 2 && t.lines.length == 1, `${what}: polls as before, no new try at once (${t.lines.length})`);
			t.stop();
		}
	}

	console.log(bad ? `${bad} failed` : 'net.js: ok');
	process.exit(bad ? 1 : 0);
})();
