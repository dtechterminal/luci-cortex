// Host test of cortex/voice.js against an older router's status (no rules
// in it: the FALLBACK values) and a newer one (rules with other values, so
// the test sees they are read). LuCI, the DOM and cortex.set are stubbed;
// cortex/data.js is the real one.
// node test.js path/to/data.js path/to/voice.js
'use strict';
String.prototype.format = function (...a) { let i = 0; return this.replace(/%[sd]/g, () => String(a[i++])); };
const fs = require('fs');
const el = (tag, attrs, kids) => ({ tag, attrs: attrs || {}, kids, setAttribute() {}, appendChild() {}, addEventListener(ev, fn) { this[`on${ev}`] = fn; },
	querySelectorAll: () => [], classList: { toggle() {}, add() {}, remove() {} } });
const E = (tag, attrs, kids) => el(tag, attrs, kids);
const document = { createElementNS: (ns, t) => el(t) };
const L = { env: { resource: '/luci-static/resources', sessionid: 'x' }, url: (p) => `/cgi-bin/luci/${p}`, resource: (x) => x,
	toArray: (v) => v == null ? [] : Array.isArray(v) ? v : String(v).split(/\s+/).filter(Boolean) };
const B = { extend: (o) => o };
const _ = (s) => s;
const data = new Function('L', 'baseclass', 'rpc', 'poll', 'uci', '_', 'E', 'document', fs.readFileSync(process.argv[2], 'utf8'))(
	L, B, { declare: () => () => Promise.resolve(null) }, {}, { get: () => null }, _, E, document);

/* a form that records its fields: { key: { kind, val, o, choices } }, texts by label */
class Form {
	constructor(onchange) { this.rows = []; this.f = {}; this.texts = {}; this.node = el('div'); this.onchange = onchange; }
	add(kind, key, label, val, o, choices) {
		const inputs = [ { placeholder: o?.placeholder } ];
		const r = { kind, key, label, val, o: o || {}, choices, row: Object.assign(el('div'), { querySelectorAll: (q) => q == 'input' ? inputs : [] }), inputs };

		this.rows.push(r);
		if (key) this.f[key] = r;
		return r;
	}
	input(k, l, v, o) { return this.add('input', k, l, v, o); }
	check(k, l, v, t, o) { return this.add('check', k, l, v, o); }
	radios(k, l, v, c, o) { return this.add('radios', k, l, v, o, c); }
	select(k, l, v, c, o) { return this.add('select', k, l, v, o, c); }
	order(k, l, v, c, o) { return this.add('order', k, l, v, o, c); }
	text(l, v, o) { this.texts[l] = v; return this.add('text', null, l, v, o); }
	head() {} fold() {} refresh() {}
	values() { const v = {}; this.rows.forEach((r) => { if (r.key) v[r.key] = r.val; }); return v; }
	validate() { return true; }
}
let editor = null;
const set = { Form, editor: (o) => { editor = o; return el('div'); }, quiet: (p, fb) => Promise.resolve(p).catch(() => fb),
	info: () => el('div'), table: (cols, rows) => ({ cols, rows }), links: () => el('div'), status: () => el('span'), chip: data.chip };
const calls = [];
let reply = {};
const rpc = { declare: (o) => (args) => { calls.push([ o.method, args ]); return Promise.resolve(reply[o.method] ?? {}); } };
const voice = new Function('L', 'baseclass', 'dom', 'rpc', 'ui', 'data', 'set', 'cui', '_', 'E', 'sessionStorage', 'window', fs.readFileSync(process.argv[3], 'utf8'))(
	L, B, { content() {} }, rpc, { changes: {} }, data, set, { chip: data.chip, cap: () => el('div') }, _, E,
	{ getItem: () => null, setItem() {}, removeItem() {} }, { setTimeout() {} });

const country = { saved: () => null, guess: () => null, name: (cc) => cc };
const tones = new Function('baseclass', 'voice', 'country', '_', fs.readFileSync(process.argv[3].replace(/voice\.js$/, 'tones.js'), 'utf8'))(B, voice, country, _);

const eq = (a, b, w) => { const x = JSON.stringify(a), y = JSON.stringify(b); if (x != y) { console.log('FAIL', w, x, '!=', y); process.exitCode = 1; } };
const bad = (fn, v, w) => eq(fn(v, {}) != null, true, `${w}: ${v} refused`);
const good = (fn, v, w, vals) => eq(fn(v, vals || {}), null, `${w}: ${v} accepted`);
const user = '50' + '7'.repeat(10);

const codecs = [ { id: 'ulaw', name: 'G.711', label: 'G.711 µ-law' } ];
const base = { voice: { installed: true, enabled: true, region: '' }, service: {}, webphone: { srtp: true }, lines: [] };
/* a router without the rules: catalog of the first release with one, cwmp without modes/inform/... */
const OLD = Object.assign({}, base, {
	catalog: { codecs, default: [ 'ulaw' ], auto: [], providers: [], transports: [ 'udp', 'tcp', 'tls' ], ip_versions: [ 'auto', '4', '6' ],
		dtmf_modes: [ 'rfc4733' ], regions: [ { id: 'us', iso: 'US' }, { id: 'us-old', iso: 'US' } ], max_accounts: 4 },
	accounts: [ { id: 'a1', user, offer: { provider: 'tataplay' } }, { id: 'a2', user, offer: { provider: 'jio' } } ],
	cwmp: { mode: 'voice-only', acs: { periodic_min: 300, periodic_max: 604800 }, connreq: {}, identity: {} }
});
/* a router with them, all different from the fallbacks */
const NEW = Object.assign({}, base, {
	catalog: Object.assign({}, OLD.catalog, {
		regions: [ { id: 'gb', iso: 'GB', alias: null }, { id: 'gb-old', iso: 'GB', alias: 'gb' } ], tone_default: 'gb',
		webphone: { defaults: { extension: '102', line_extension: '201', port: '8090' }, port_reserved: [ '80', '443', '8088', '8443' ],
			test_extensions: [ '600', '601', '602' ], user: 'webphone', ws_path: '/ws' },
		number_re: '^[0-9]{1,4}$', callerid_re: '^[0-9]{1,5}$', sip_port: { udp: '5070', tcp: '5070', tls: '5071' },
		expiry: { min: 120, max: 7200, default: '1800' }, default_line: 'line1', account_fields: [ 'enabled', 'user', 'transport' ] }),
	accounts: [ { id: 'a1', user: 'x', number: '+1-555', offer: { provider: 'tataplay' } } ],
	cwmp: { mode: 'voice-only', acs: { periodic_min: 300, periodic_max: 604800 }, connreq: {}, identity: {},
		modes: [ 'off', 'provision', 'full' ], inform: { min: 60, voice_only_min: 600, max: 86400, default: 7200 },
		connreq_port: { default: 7548, min: 1024, max: 65535 }, acs_url_re: '^https://', acs_url_max: 30,
		identity_sources: [ 'ri', 'manual' ], identity_default: 'manual', push_window_h: 12 }
});

/* web phone */
{
	let f = null;
	const grab = (st) => { const F = set.Form; set.Form = class extends F { constructor(c) { super(c); f = this; } }; voice.webphone(st); set.Form = F; return f.f; };
	let w = grab(OLD);
	eq([ w.extension.val, w.line_extension.val, w.port.val ], [ '101', '200', '8089' ], 'old: web phone defaults');
	for (const p of [ '1', '1023', '8089', '65535' ]) good(w.port.o.validate, p, 'old port');
	for (const p of [ '0', '80', '443', '8088', '65536', 'x' ]) bad(w.port.o.validate, p, 'old port');
	for (const x of [ '12', '1', '*1#', '+101' ]) good(w.extension.o.validate, x, 'old ext');
	for (const x of [ '', '600', '601', 'a1', '1'.repeat(33) ]) bad(w.extension.o.validate, x, 'old ext');
	w = grab(NEW);
	eq([ w.extension.val, w.line_extension.val, w.port.val ], [ '102', '201', '8090' ], 'new: web phone defaults');
	bad(w.port.o.validate, '8443', 'new port'); good(w.port.o.validate, '9000', 'new port');
	bad(w.extension.o.validate, '602', 'new ext'); bad(w.extension.o.validate, '12345', 'new ext'); bad(w.extension.o.validate, '+1', 'new ext');
	w = grab(Object.assign({}, NEW, { webphone: { srtp: true, extension: '300', line_extension: '301', port: 9000 } }));
	eq([ w.extension.val, w.line_extension.val, w.port.val ], [ '300', '301', '9000' ], 'set values win');
}

/* line card */
{
	let f = null;
	const grab = (st) => { const F = set.Form; set.Form = class extends F { constructor(c) { super(c); f = this; } }; voice.line(st, tones); set.Form = F; return f; };
	let l = grab(OLD);
	eq(l.texts.Port, 'Phone port 1', 'old: no device, no made-up channel');
	eq(l.f.region.val, 'us', 'old: tone default');
	eq(l.f.outgoing_account.choices.slice(1), [ [ 'a1', '+91-' + '7'.repeat(10) ], [ 'a2', user ] ], 'old: number from the user (Tata Play only)');
	good(l.f.callerid_number.o.validate, '+1*#', 'old cid'); good(l.f.callerid_number.o.validate, '', 'old cid empty');
	bad(l.f.callerid_number.o.validate, 'abc', 'old cid');
	l = grab(Object.assign({}, NEW, { lines: [ { id: 'line0', device: 'X/0' } ] }));
	eq(l.texts.Port, 'Phone port 1', 'the channel is not shown');
	eq(l.f.region.val, 'gb', 'new: tone default');
	eq(l.f.outgoing_account.choices.slice(1), [ [ 'a1', '+1-555' ] ], 'new: number as sent');
	bad(l.f.callerid_number.o.validate, '123456', 'new cid');
	eq(tones.regionList(OLD).map((r) => r[1]).some((n) => /\(old\)/.test(n)), true, 'old: us-old is the old variant');
	eq(tones.regionList(NEW).filter((r) => /\(old\)/.test(r[1])).map((r) => r[0]), [ 'gb-old' ], 'new: alias from the router');
	const NOALIAS = Object.assign({}, NEW, { catalog: Object.assign({}, NEW.catalog, { regions: [ { id: 'us', iso: 'US', alias: null }, { id: 'us-old', iso: 'US', alias: null } ] }) });
	eq(tones.regionList(NOALIAS).some((r) => /\(old\)/.test(r[1])), false, 'new: alias null is not an alias (no fallback map)');
	eq(voice.catalog(OLD).tone_default, 'us', 'catalog fallback'); eq(voice.catalog({ codecs: { ulaw: true } }).codecs[0].id, 'ulaw', 'no catalog');
}

/* account editor */
{
	const grab = (st, a) => { voice.editAccount(el('div'), st, a, () => null, {}); return editor.form; };
	let f = grab(OLD, null);
	eq([ f.f.registrar_port.o.placeholder, f.f.expiry.val, f.f.expiry.o.placeholder ], [ '5060', '3600', '3600' ], 'old: account defaults');
	good(f.f.expiry.o.validate, '60', 'old expiry'); good(f.f.expiry.o.validate, '86400', 'old expiry');
	bad(f.f.expiry.o.validate, '59', 'old expiry'); bad(f.f.expiry.o.validate, '86401', 'old expiry');
	f = grab(OLD, { id: 'a1', transport: 'tls', enabled: '1', sources: {}, source: 'manual' });
	eq(f.f.proxy_port.o.placeholder, '5061', 'old: TLS port');
	/* the placeholder follows the transport picked */
	f.f.transport.val = 'udp'; f.onchange();
	eq(f.f.proxy_port.inputs[0].placeholder, '5060', 'placeholder follows the transport');
	f = grab(NEW, { id: 'a1', transport: 'udp', enabled: '1', sources: {}, source: 'manual' });
	eq([ f.f.outbound_proxy_port.o.placeholder, f.f.expiry.val ], [ '5070', '1800' ], 'new: account defaults');
	bad(f.f.expiry.o.validate, '60', 'new expiry'); good(f.f.expiry.o.validate, '7200', 'new expiry');
	/* only the router's account fields are sent */
	reply = { set_account: { ok: true } };
	calls.length = 0;
	f.f.user.val = 'u2'; f.f.domain.val = 'example.net';
	editor.save(f.values());
	eq(calls.filter((c) => c[0] == 'set_account').map((c) => Object.keys(c[1]).sort()), [ [ 'id', 'user' ] ], 'new: account_fields');
	f = grab(OLD, { id: 'a1', transport: 'udp', enabled: '1', sources: {}, source: 'manual' });
	calls.length = 0;
	f.f.user.val = 'u2'; f.f.domain.val = 'example.net';
	editor.save(f.values());
	eq(calls.filter((c) => c[0] == 'set_account').map((c) => Object.keys(c[1]).sort()), [ [ 'domain', 'id', 'user' ] ], 'old: account_fields');
}

/* TR-069 (Settings > Management) */
{
	let f = null;
	const grab = (fn, st) => { const F = set.Form; set.Form = class extends F { constructor(c) { super(c); f = this; } }; voice[fn](st); set.Form = F; return f.f; };
	let c = grab('management', OLD);
	eq([ c.periodic_interval.val, c.cr_port.val, c.id_source.val ], [ '3600', '7547', 'ri' ], 'old: defaults');
	eq(c.id_source.choices.map((m) => m[0]), [ 'ri', 'manual', 'openwrt' ], 'old: identity sources');
	good(c.periodic_interval.o.validate, '30', 'old full min', { policy: 'full' }); bad(c.periodic_interval.o.validate, '29', 'old full min');
	eq(c.periodic_interval.o.validate('299', { policy: 'voice-only' }) != null, true, 'old voice min');
	eq(c.periodic_interval.o.validate('604801', { policy: 'full' }) != null, true, 'old max');
	good(c.url.o.validate, 'https://acs.example.net/x', 'old url'); bad(c.url.o.validate, 'ftp://acs.example.net/', 'old url');
	bad(c.url.o.validate, 'http://a"b.example.net/', 'old url'); bad(c.url.o.validate, 'http://acs.example.net/' + 'x'.repeat(500), 'old url');
	good(c.cr_port.o.validate, '1', 'old cr port'); bad(c.cr_port.o.validate, '65536', 'old cr port');
	c = grab('management', NEW);
	eq([ c.periodic_interval.val, c.cr_port.val, c.id_source.val ], [ '7200', '7548', 'manual' ], 'new: defaults');
	eq(c.periodic_interval.o.validate('59', { policy: 'full' }) != null, true, 'new full min');
	eq(c.periodic_interval.o.validate('599', { policy: 'provision' }) != null, true, 'new voice min');
	good(c.periodic_interval.o.validate, '600', 'new voice min', { policy: 'provision' });
	bad(c.cr_port.o.validate, '1023', 'new cr port'); bad(c.url.o.validate, 'http://acs.example.net/', 'new url');
	let m = grab('management', OLD);
	eq(m.policy.choices.map((x) => x[0]), [ 'provision', 'voice-only', 'full' ], 'old: policies, recommended first');
	eq(/within 6 hours/.test(f.rows.find((r) => r.label == 'Firmware Updates From the ISP').o.help), true, 'old: push window');
	eq(m.periodic_interval.o.validate('299', { policy: 'voice-only' }) != null, true, 'management voice min');
	m = grab('management', NEW);
	eq(m.policy.choices.map((x) => x[0]), [ 'provision', 'full' ], 'new: policies');
	eq(/within 12 hours/.test(f.rows.find((r) => r.label == 'Firmware Updates From the ISP').o.help), true, 'new: push window');
	eq(m.periodic_interval.o.validate('59', { policy: 'full' }) != null, true, 'management reads the router min');
}

/* Web Phone login, call log size */
(async () => {
	reply = { webphone_login: { ok: true, port: 8089 } };
	eq((await voice.webLogin()).ws_path, '/ws', 'old: ws path');
	reply = { webphone_login: { ok: true, port: 8089, ws_path: '/sip' } };
	eq((await voice.webLogin()).ws_path, '/sip', 'new: ws path');
	reply = { webphone_login: { ok: false, error: 'off' } };
	eq(await voice.webLogin(), { ok: false, error: 'off' }, 'error kept');
	calls.length = 0;
	reply = { call_log: { ok: true, calls: [] } };
	await voice.calls();
	await voice.calls(5);
	eq(calls.map((c) => c[1]), [ {}, { limit: 5 } ], 'call log: the router\'s size unless asked');
	eq(voice.callKind({ direction: 'in', answered: false }), [ 'phone-missed', 'Missed' ], 'callKind');
	eq(voice.acsPresets(OLD), [], 'old: no TR-069 presets');
	eq(voice.acsPresets({ cwmp: { presets: [ 'jio' ] } }), [ 'jio' ], 'new: TR-069 presets');
	calls.length = 0;
	reply = { set_acs_preset: { ok: true } };
	await voice.setAcsPreset('jio', 'TEST0001', 'pw-example', 'wan');
	eq(calls, [ [ 'set_acs_preset', { preset: 'jio', serial: 'TEST0001', password: 'pw-example', interface: 'wan' } ] ], 'setAcsPreset: its arguments');

	/* Settings > Management with a provider the firmware knows (Hathway) */
	const HW = (cw) => Object.assign({}, NEW, { cwmp: Object.assign({}, NEW.cwmp, { mode: 'off', preset: null }, cw,
		{ preset_info: { jio: { label: 'JioFiber', login: 'box', stock: false }, hathway: { label: 'Hathway', login: 'user', stock: !!cw.stock } } }) });
	const manage = async (st, vals) => {
		let f = null;
		const F = set.Form;
		set.Form = class extends F { constructor(c) { super(c); f = this; } };
		const [ , row ] = voice.management(st);
		set.Form = F;
		Object.entries(vals).forEach(([ k, v ]) => { f.f[k].val = v; });
		calls.length = 0;
		reply = { set_acs_preset: { ok: true }, set_mode: { ok: true }, set_acs: { ok: true } };
		row.kids[1].kids[0].onclick();
		await new Promise((r) => setTimeout(r, 5));
		return f.f;
	};
	let p = await manage(HW({ stock: true }), { enabled: true, policy: 'provision', provider: 'hathway' });
	eq(p.provider.choices.map((x) => x[0]), [ 'hathway', '' ], 'preset: only providers with a user name and password, then Other');
	eq(calls[0], [ 'set_acs_preset', { preset: 'hathway' } ], 'preset: the original firmware\'s login');
	eq(calls.map((x) => x[0]).includes('set_acs'), false, 'preset: no server address of its own');
	const shown = (r, v) => r.o.show(Object.assign({ enabled: true }, v));
	eq([ shown(p.url, { provider: 'hathway' }), shown(p.username, { provider: 'hathway' }), shown(p.username, { provider: 'hathway', other: true }), shown(p.url, { provider: '' }) ],
		[ false, false, true, true ], 'preset: which fields show');
	p = await manage(HW({}), { enabled: true, policy: 'full', provider: 'hathway', username: 'u', password: 'p', url: 'https://left.example.net/' });
	eq(calls.map((x) => x[0]), [ 'set_acs_preset', 'set_mode' ], 'preset: then the mode picked');
	eq([ calls[0][1], calls[1][1].mode ], [ { preset: 'hathway', username: 'u', password: 'p' }, 'full' ], 'preset: a typed login');
	eq(p.username.o.validate('', { provider: 'hathway' }) != null, true, 'preset: a login is needed');
	p = await manage(HW({ preset: 'hathway', mode: 'provision' }), { enabled: true, policy: 'provision' });
	eq(calls, [], 'preset: unchanged');
	eq(p.username.o.validate('', { provider: 'hathway' }), null, 'preset: a login that is set is kept');
	eq(p.url.o.validate('', { provider: '' }) != null, true, 'preset: Other needs an address');
	await manage(HW({ preset: 'hathway', mode: 'provision' }), { enabled: true, policy: 'provision', provider: '', url: 'https://acs.example.net/' });
	eq(calls.map((x) => [ x[0], x[1].url ]), [ [ 'set_acs', 'https://acs.example.net/' ] ], 'preset: another server');
	await manage(HW({ mode: 'provision' }), { enabled: true, policy: 'provision', provider: '', url: 'https://acs.example.net/', cr_port: '7600', id_source: 'manual', id_oui: 'ABCDEF' });
	eq(calls.map((x) => [ x[0], x[1].cr_port, x[1].identity ]), [ [ 'set_acs', 7600, { oui: 'ABCDEF' } ] ], 'the port and the identity; an empty field keeps what is set');
	if (!process.exitCode) console.log('ok   cortex/voice.js: rules from the router, fallbacks for an older one');
})();
