// The module loader of the theme's header.ut, run with a made-up browser.
// node test.js path/to/header.ut
'use strict';
const ut = require('fs').readFileSync(process.argv[2], 'utf8');
const src = ut.slice(ut.indexOf('(function(V, P, M, MU, S'), ut.indexOf("})('{{ cxv }}', '{{ resource }}/'")) + '})';
const wait = (ms) => new Promise((r) => setTimeout(r, ms || 5));
let bad = 0;
const ok = (c, w) => { if (!c) { bad++; console.log('FAIL', w); } };

/* one page: files are answered after 2 ms each; proto is the connection's */
function page({ local, session, proto, mods, menu, sid, version, next }) {
	const sent = [], on = {}, top = { now: 0, most: 0 };
	const store = (d) => {
		const o = {};

		for (const [ k, v ] of Object.entries({ getItem: (k) => d[k] ?? null, setItem: (k, v) => { d[k] = String(v); }, removeItem: (k) => { delete d[k]; }, key: (i) => Object.keys(d)[i] }))
			Object.defineProperty(o, k, { value: v, configurable: true });
		return new Proxy(o, { ownKeys: () => Object.keys(d), getOwnPropertyDescriptor: (t, k) => k in d ? { value: d[k], enumerable: true, configurable: true } : undefined, get: (t, k) => k == 'length' ? Object.keys(d).length : o[k] });
	};
	class XMLHttpRequest extends EventTarget {
		open(m, u) { this.u = u; }
		send() {
			sent.push(this.u);
			top.most = Math.max(top.most, ++top.now);
			setTimeout(() => { top.now--; this.status = 200; this.responseText = `text of ${this.u}`; this.dispatchEvent(new Event('loadend')); }, 2);
		}
	}
	const location = { href: 'https://192.0.2.1/cgi-bin/luci/', origin: 'https://192.0.2.1' };
	const window = { localStorage: store(local), performance: { getEntriesByType: () => [ { nextHopProtocol: proto } ] } };
	const run = new Function('window', 'performance', 'sessionStorage', 'XMLHttpRequest', 'location', 'addEventListener', 'document', `return ${src}`)(
		window, window.performance, store(session), XMLHttpRequest, location, (t, fn) => { on[t] = fn; }, { addEventListener() {}, visibilityState: 'visible' });

	run(version || '9-a', '/res/', mods, menu, sid, next || []);

	return { sent, on, top, XMLHttpRequest, get: (u) => new Promise((res) => { const x = new XMLHttpRequest(); x.open('GET', u); x.addEventListener('loadend', () => res(x.responseText)); x.send(); }) };
}

/* what LuCI does with an answer: into the tab's store, for this session (luci.js setLocalData) */
function learn(session, sid, key, value) {
	let d = JSON.parse(session['luci-session-store'] ?? 'null');

	if (!d?.[sid])
		d = { [sid]: {} };

	d[sid][key] = value;
	session['luci-session-store'] = JSON.stringify(d);
}

(async () => {
	const none = '00000000000000000000000000000000', mods = [ 'ui.js', 'rpc.js', 'view/a.js', 'cortex/b.js' ];
	const local = { 'cxm.v': '8-z', 'cxm:/res/old.js?v=8-z': 'x', 'cxm:/res/ui.js?v=8-z': 'x', 'cxm:/session': '{}', other: 'stays' };
	const session = {}, kept = (sid) => JSON.parse(session['luci-session-store'])[sid];

	/* a new version, HTTP/1.1: the sign-in page, then the first page */
	page({ local, session, proto: 'http/1.1', mods: [], menu: null, sid: '' });
	ok(!Object.keys(local).some((k) => /8-z/.test(k)) && local['cxm.v'] == '9-a' && local.other == 'stays', `an old version leaves nothing: ${Object.keys(local)}`);
	learn(session, none, 'features', { sae: true });
	learn(session, none, 'rpcBaseURL', '/ubus/');

	let p = page({ local, session, proto: 'http/1.1', mods, menu: '/m', sid: 's1' });
	ok(kept('s1')?.features?.sae === true && kept('s1').rpcBaseURL == '/ubus/', "the sign-in page's features are kept");
	const early = p.get('/res/view/a.js?v=9-a');
	await wait(60);
	ok(p.top.most == 1, `HTTP/1.1: ${p.top.most} at a time, not 1`);
	ok(p.sent.length == 5 && p.sent[0] == '/m', `each once: ${p.sent}`);
	ok(await early == 'text of /res/view/a.js?v=9-a', 'luci.js gets a file that was already on its way');
	ok(local['cxm:/res/cortex/b.js?v=9-a'], 'a module is kept');

	/* the same version again: nothing is fetched */
	p = page({ local, session, proto: 'http/1.1', mods, menu: null, sid: 's1' });
	ok(await p.get('/res/ui.js?v=9-a') == 'text of /res/ui.js?v=9-a' && !p.sent.length, `kept modules are not fetched: ${p.sent}`);

	/* a sign-in page that was open since before an update */
	page({ local, session, proto: 'http/1.1', mods: [], menu: null, sid: '' });
	ok(!kept('s1') && !kept(none).features, 'the sign-in page starts without the last session');
	learn(session, none, 'features', { sae: false });
	page({ local, session, proto: 'http/1.1', mods: [], menu: null, sid: '' });
	ok(kept(none).features?.sae === false, 'the sign-in page again: its features stay');
	page({ local, session, proto: 'http/1.1', mods: [], menu: null, sid: 's2', version: '10-b' });
	ok(!kept('s2')?.features, "an old version's features are not kept");

	/* a list that is not whole is not handed on: a failed call leaves {}, and
	   the firmware marks one that lacks a program's answer */
	for (const [ what, list, goes ] of [ [ 'an empty list', {}, false ], [ 'an incomplete list', { sae: false, incomplete: true }, false ], [ 'a whole list', { sae: true }, true ] ]) {
		const local = {}, tab = {}, other = {}, got = (s, sid) => JSON.parse(s['luci-session-store'])[sid]?.features;
		const visit = (session, sid) => page({ local, session, proto: 'h2', mods: [], menu: null, sid });

		visit(tab, '');
		learn(tab, none, 'features', list);
		visit(tab, 's3');
		ok(!!got(tab, 's3') == goes, `${what} of the sign-in page: ${goes ? 'kept' : 'asked again'}`);

		learn(tab, 's4', 'menu', { title: 'm' });
		learn(tab, 's4', 'features', list);
		visit(tab, 's4').on.pagehide();
		visit(other, 's4');
		ok(JSON.parse(other['luci-session-store']).s4.menu && !!got(other, 's4') == goes, `${what} in another tab: ${goes ? 'kept' : 'asked again'}`);
	}

	/* HTTP/2: side by side */
	p = page({ local: {}, session: {}, proto: 'h2', mods, menu: null, sid: 's1' });
	await wait(30);
	ok(p.top.most == mods.length, `HTTP/2: ${p.top.most} at a time`);

	/* the sign-in page: the next page's modules after it has loaded, and nothing of the last session stays */
	const old = { 'cortex.last': 'x', 'cortex.seen': 'x' };
	p = page({ local: {}, session: old, proto: 'http/1.1', mods: [ 'ui.js' ], menu: null, sid: '', next: mods });
	await wait(20);
	ok(!Object.keys(old).some((k) => /^cortex/.test(k)) && p.sent.length == 1, `the sign-in page: ${p.sent}`);
	p.on.load?.();
	await wait(200);
	ok(p.sent.length == mods.length && p.top.most == 1, `the next page's modules: ${p.sent}`);

	console.log(bad ? `${bad} failed` : 'module loader: ok');
	process.exit(bad ? 1 : 0);
})();
