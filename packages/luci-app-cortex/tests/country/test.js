// node test.js RESOURCES_DIR 94-g2425g-country (see run.sh)
'use strict';
const fs = require('fs'), os = require('os'), path = require('path'), cp = require('child_process');
const RES = process.argv[2], SCRIPT = process.argv[3];
String.prototype.format = function (...a) { let i = 0; return this.replace(/%[sd]/g, () => String(a[i++])); };
let passed = 0;
const eq = (a, b, w) => { const x = JSON.stringify(a), y = JSON.stringify(b); if (x == y) passed++; else { console.log('FAIL', w, x, '!=', y); process.exitCode = 1; } };

/* anything a page touches that this test does not care about */
const any = new Proxy(function () {}, { get: (t, k) => k == Symbol.toPrimitive ? () => '' : k == Symbol.iterator ? function* () {} : k == 'then' ? undefined : any, apply: () => any, construct: () => any, has: () => true });
const load = (rel, deps) => {
	const src = fs.readFileSync(`${RES}/${rel}`, 'utf8');
	const names = [ ...src.matchAll(/^'require ([A-Za-z0-9_.-]+)(?: as ([A-Za-z0-9_]+))?';$/gm) ].map((m) => m[2] || m[1].split('.').pop()).filter((n) => n != 'E');
	const env = Object.assign({ _: (s) => s, E: () => any, L: { toArray: (v) => v == null ? [] : Array.isArray(v) ? v : [ v ], url: (u) => u, resolveDefault: (p) => p, env: {} },
		location: { hash: '' }, history: any, document: any, window: any, sessionStorage: any }, deps);
	const free = [ '_', 'E', 'L', 'location', 'history', 'document', 'window', 'sessionStorage' ];

	return new Function(...free, ...names, src)(...free.map((n) => env[n]), ...names.map((n) => n in deps ? deps[n] : any));
};

/* uci over { conf: { section: { '.type', option } } } */
let db;
const uci = {
	sections: (c, t) => Object.entries(db[c] || {}).map(([ n, s ]) => Object.assign({ '.name': n }, s)).filter((s) => !t || s['.type'] == t),
	get: (c, s, o) => o == null ? (db[c]?.[s] ? Object.assign({ '.name': s }, db[c][s]) : null) : db[c]?.[s]?.[o] ?? null,
	set: (c, s, o, v) => { db[c][s][o] = v; }, unset: (c, s, o) => { delete db[c][s][o]; },
	add: (c, t, n) => { (db[c] ??= {})[n] = { '.type': t }; return n; }, load: () => Promise.resolve(), unload() {}
};
class Form {
	constructor() { this.f = {}; this.node = any; }
	add(key, label, val, o, choices) { const r = { key, label, val, o: o || {}, choices, ctl: { options: [] } }; if (key) this.f[key] = r; return r; }
	input(k, l, v, o) { return this.add(k, l, v, o); }
	check(k, l, v, t, o) { return this.add(k, l, v, o); }
	select(k, l, v, c, o) { return this.add(k, l, v, o, c); }
	chips(k, l, v, c, o) { return this.add(k, l, v, o, c); }
	text() { return any; } head() {} fold() {} refresh() {}
	values() { return Object.fromEntries(Object.values(this.f).map((r) => [ r.key, r.val ])); }
}
let editor = null;
const set = new Proxy({ Form, editor: (o) => { editor = o; return any; }, quiet: (p, fb) => Promise.resolve(p).catch(() => fb), loadOpt: () => Promise.resolve([]),
	put: (c, s, o, v) => v == null || v === '' ? uci.unset(c, s, o) : uci.set(c, s, o, v), freqs: () => Promise.resolve([]), powers: () => Promise.resolve([]) },
	{ get: (t, k) => k in t ? t[k] : any });
const base = { extend: (o) => o };
const replies = {};
const rpc = { declare: (o) => (...a) => { const r = replies[o.method]; return r instanceof Error ? Promise.reject(r) : Promise.resolve(typeof r == 'function' ? r(...a) : r); } };
const tzc = load('cortex/tzcountry.js', { baseclass: base });
const country = load('cortex/country.js', { baseclass: base, uci, rpc, set, tzc });

const LIST = [ [ 'IN', 'India' ], [ 'DE', 'Germany' ], [ 'US', 'United States' ], [ '00', 'World' ] ].map(([ iso3166, c ]) => ({ iso3166, country: c }));
const router = (o) => {
	db = { cortex: o.home === undefined ? {} : { setup: Object.assign({ '.type': 'setup' }, o.home ? { country: o.home } : {}) },
		wireless: Object.fromEntries((o.radios || [ null, null ]).map((cc, i) => [ `radio${i}`, Object.assign({ '.type': 'wifi-device', band: i ? '5g' : '2g', htmode: i ? 'HE80' : 'HT20' }, cc ? { country: cc } : {}) ])),
		system: { sys: { '.type': 'system', hostname: 'r', zonename: o.zone || 'UTC' } } };
	country.use(o.list || LIST, o.image);
	country.browserZone = () => o.browser ?? null;
};
const state = () => [ uci.get('cortex', 'setup', 'country'), ...uci.sections('wireless', 'wifi-device').map((d) => d.country ?? null) ];
const field = (o) => { const f = new Form(); country.field(f, 'Country', o); return f.f.country; };

/* ---- the default: saved, then the browser's zone, then the router's, then nothing ---- */
{
	router({ browser: 'Asia/Kolkata' });
	let f = field();
	eq([ f.val, f.o.unsaved ], [ 'IN', true ], 'fresh router: the browser zone\'s country, as a change to save');
	eq(/Suggested from this browser/.test(f.o.help), true, 'fresh: says where it comes from');
	eq(state(), [ null, null, null ], 'fresh: nothing is stored by showing it');
	eq(f.choices[0], [ '', 'Select a country' ], 'the empty choice'); eq(f.choices.some(([ k ]) => k == '00'), false, 'the world domain is no country to pick');

	router({ home: 'DE', radios: [ 'DE', 'DE' ], browser: 'Asia/Kolkata' });
	f = field({ help: 'x' });
	eq([ f.val, f.o.unsaved, f.o.help ], [ 'DE', false, 'x' ], 'a saved country is kept, without a suggestion');
	eq(f.o.validate('') != null, true, 'a saved country cannot be emptied');

	router({ browser: 'UTC', zone: 'Europe/Berlin' });
	f = field(); eq([ f.val, /router's time zone \(Europe\/Berlin\)/.test(f.o.help) ], [ 'DE', true ], 'browser on UTC: the router\'s zone');
	router({ browser: 'Nowhere/Else' });
	f = field(); eq([ f.val, f.o.unsaved, f.o.validate('') ], [ '', false, null ], 'unknown zone, router on UTC: select a country; may stay empty');
	eq(field({ required: true }).o.validate('') != null, true, 'required: may not stay empty');
	router({ browser: 'Asia/Tokyo' }); eq(country.value(), '', 'no suggestion the driver does not list');
	router({ browser: 'Asia/Tokyo', list: [] }); eq([ country.value(), country.choices().length > 200 ], [ 'JP', true ], 'no list from the driver: every country');
}

/* ---- 160 MHz does not outlive a change of the country: it may not be allowed there ---- */
{
	const r5 = () => [ db.wireless.radio1.htmode, db.wireless.radio1.channel ?? null, db.wireless.radio0.htmode ];
	for (const [ ch, cc, want, what ] of [ [ '36', 'US', [ 'HE80', '36', 'HT20' ], 'back to 80 MHz' ], [ '100', 'US', [ 'HE80', 'auto', 'HT20' ], 'and off a channel with radar' ],
		[ '100', 'IN', [ 'HE160', '100', 'HT20' ], 'the same country: nothing changes' ] ]) {
		router({ home: 'IN', radios: [ 'IN', 'IN' ] });
		Object.assign(db.wireless.radio1, { htmode: 'HE160', channel: ch });
		country.put(cc);
		eq(r5(), want, `160 MHz: ${what}`);
	}
}

/* ---- what the firmware brings is no choice ---- */
{
	router({ radios: [ 'IN', 'IN' ], image: 'IN', browser: 'Europe/Berlin' });
	let f = field();
	eq([ f.val, f.o.unsaved ], [ 'DE', true ], 'the image\'s country does not hide the suggestion');
	eq(/use India \(IN\) from the firmware/.test(f.o.help), true, 'and the field says what the radios use now');
	router({ radios: [ '00', '00' ], browser: 'Europe/Berlin' }); eq(country.value(), 'DE', 'nor does the world domain');
	router({ home: 'IN', radios: [ 'IN', 'IN' ], image: 'IN', browser: 'Europe/Berlin' }); eq(country.value(), 'IN', 'saved and the image\'s own: kept');
	router({ home: 'DE', radios: [ 'IN', 'IN' ], image: 'IN', browser: 'Asia/Tokyo' }); eq(country.value(), 'DE', 'radios back at the image\'s: the saved one');
	router({ home: 'IN', radios: [ 'DE', 'DE' ] }); eq(country.value(), 'DE', 'all radios changed elsewhere (LuCI): that is the newer choice');
	router({ radios: [ 'US', 'US' ], browser: 'Europe/Berlin' }); eq(country.value(), 'US', 'chosen on the radios only: kept');
	router({ radios: [ 'US', 'DE' ], browser: 'Asia/Kolkata' });
	f = field(); eq([ f.val, f.choices[0][1], f.o.unsaved ], [ '', 'Different on each radio', false ], 'radios that differ: no suggestion over them');
}

/* ---- each page saves it in the same way, and an update keeps it ---- */
const tmp = fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'country.'));
const haveScript = fs.existsSync(SCRIPT);
function update(image, fresh) {
	if (!haveScript) return;

	if (fresh) uci.sections('wireless', 'wifi-device').forEach((d) => { db.wireless[d['.name']].country = image || ''; });
	const lines = [];
	for (const [ c, ss ] of Object.entries(db)) for (const [ s, o ] of Object.entries(ss))
		for (const [ k, v ] of Object.entries(o)) lines.push(k == '.type' ? `${c}.${s}=${v}` : `${c}.${s}.${k}=${v}`);
	fs.writeFileSync(`${tmp}/db`, lines.join('\n') + '\n');
	fs.writeFileSync(`${tmp}/uci`, `#!/bin/sh
DB=${tmp}/db
[ "$1" != -q ] || shift
case $1 in
get) v=$(sed -n "s|^$2=||p" $DB); [ -n "$v" ] && echo "$v" ;;
show) grep "^$2\\." $DB ;;
set) k=\${2%%=*}; grep -v "^$k=" $DB >$DB.n; echo "$2" >>$DB.n; mv $DB.n $DB ;;
esac
`, { mode: 0o755 });
	fs.writeFileSync(`${tmp}/jsonfilter`, `#!/bin/sh\necho '${image || ''}'\n`, { mode: 0o755 });
	fs.writeFileSync(`${tmp}/s`, fs.readFileSync(SCRIPT, 'utf8').replaceAll('/etc/config/cortex', `${tmp}/cortex`));
	cp.execFileSync('sh', [ `${tmp}/s` ], { env: { PATH: `${tmp}:${process.env.PATH}` } });
	for (const l of fs.readFileSync(`${tmp}/db`, 'utf8').split('\n')) {
		const m = l.match(/^(\w+)\.(\w+)\.(\w+)=(.*)$/);
		if (m) ((db[m[1]] ??= {})[m[2]] ??= {})[m[3]] = m[4];
	}
}
const view = { extend: (o) => o };
const deps = { view, baseclass: base, uci, rpc, set, country, dom: { content() {} },
	cui: new Proxy({ drawer: (t, fn) => fn(() => {}) }, { get: (t, k) => t[k] ?? any }) };
const pages = {
	'Settings > System': () => { const p = Object.assign(Object.create(load('view/cortex/set/management.js', deps)), { root: any, zones: {}, memory: () => any }); p.draw(); },
	'radio editor': async () => {
		const p = Object.assign(Object.create(load('view/cortex/set/wifi.js', Object.assign({ chanai: new Proxy({ blocks: () => ({}), default2g: () => [], edge: () => null, isDfs: () => false, dfsOk: () => true }, { get: (t, k) => t[k] ?? any }) }, deps))),
			{ rinfo: {}, uplinkNote: () => null, fam: () => 'HE', widths: () => [ '80' ], aiRadio: () => null, caps: () => null, devices: () => uci.sections('wireless', 'wifi-device') });
		await p.editRadio('radio1');
	}
};
(async () => {
	for (const [ n, open ] of Object.entries(pages)) {
		for (const [ what, o, want, pick ] of [
			[ 'fresh router, the suggestion saved', { browser: 'Asia/Kolkata' }, 'IN' ],
			[ 'an image with a country, the suggestion saved', { radios: [ 'IN', 'IN' ], image: 'IN', browser: 'Europe/Berlin' }, 'DE' ],
			[ 'changed from a saved one', { home: 'IN', radios: [ 'IN', 'IN' ], image: 'IN' }, 'US', 'US' ],
			[ 'changed back to the image\'s', { home: 'US', radios: [ 'US', 'US' ], image: 'IN' }, 'IN', 'IN' ],
			[ 'saved without touching it', { home: 'DE', radios: [ 'DE', 'DE' ], browser: 'Asia/Kolkata' }, 'DE' ] ]) {
			router(o); editor = null;
			await open();
			const v = editor.form.values();
			if (pick) v.country = pick;
			else eq(v.country, want, `${n}: ${what}: preselected`);
			editor.save(v);
			eq(state(), [ want, want, want ], `${n}: ${what}: one country`);
			update(o.image); eq(state(), [ want, want, want ], `${n}: ${what}, then an update`);
			update(o.image, true); if (haveScript) eq(state(), [ want, want, want ], `${n}: ${what}, then an update that makes new radios`);
		}
		router({ browser: 'UTC' }); await open(); editor.save(editor.form.values());
		eq(state(), [ null, null, null ], `${n}: no suggestion, saved: still no country`);
	}

	/* ---- the phone's tones ---- */
	const regions = [ { id: 'in', iso: 'IN', alias: null }, { id: 'uk', iso: 'GB', alias: null }, { id: 'us', iso: 'US', alias: null } ];
	const voice = { catalog: (st) => Object.assign({ regions, tone_default: 'us' }, st?.catalog) };
	const tones = load('cortex/tones.js', { baseclass: base, voice, country });
	const tone = (st, o) => { const f = new Form(); tones.field(f, { voice: st }, 'Tone', o); return f.f.region; };
	router({ home: 'IN', radios: [ 'IN' ] });
	let t = tone({ region: 'in', region_set: '' });
	eq([ t.val, t.choices[0][0], /India/.test(t.choices[0][1]), t.o.unsaved ], [ '', '', true, false ], 'tones: follow the router\'s country');
	eq(tone({ region: 'uk', region_set: 'uk' }).val, 'uk', 'tones: one that was picked stays');
	eq(/United Kingdom|GB/.test(tone({ region: 'in', region_set: '' }, { cc: 'GB' }).choices[0][1]), true, 'tones: follow the country picked on the same page');
	eq([ tone({ region: 'us' }).val, tone({ region: 'us' }).choices[0][0] != '' ], [ 'us', true ], 'tones: an older router does not follow');
	router({ browser: 'Europe/London', list: [] });
	t = tone({ region: 'us', region_set: '' }); eq([ t.val, t.o.unsaved ], [ 'uk', true ], 'tones: no country yet: suggested from the browser');
	router({ browser: 'Asia/Colombo' , list: [] });
	eq(tone({ region: 'us', region_set: '' }).val, '', 'tones: a country without tones of its own: the default');

	/* ---- load(): the driver's list from the first radio that has one, the image's country ---- */
	router({}); const asked = [];
	replies.countrylist = (r) => { asked.push(r); return r == 'radio1' ? LIST : []; };
	replies.getBoardJSON = { wlan: { defaults: { country: 'IN' } } };
	db.wireless.radio0.country = db.wireless.radio1.country = 'IN';
	await country.load(); eq([ asked, country.saved(), country.choices().length ], [ [ 'radio0', 'radio1' ], null, 3 ], 'load');
	replies.getBoardJSON = new Error('denied');
	await country.load(); eq(country.saved(), 'IN', 'load: image unknown: the radios\' country counts as chosen');

	fs.rmSync(tmp, { recursive: true });
	console.log(`country: ${passed} passed${haveScript ? '' : ' (no DTTOS-wrt-main: the update was not run)'}`);
})().catch((e) => { console.log('FAIL', e); process.exitCode = 1; });
