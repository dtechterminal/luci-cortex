// Smoke test of the setup wizard (view/cortex/setup.js) with gjs: the real
// cortex/set.js, cortex/wan.js, cortex/chanai.js and the view are compiled
// as Function bodies, the way LuCI loads them, against stub LuCI objects
// (uci, rpc, view, baseclass, the Cortex backends). No DOM: it checks the
// step list, the defaults, what each step stages in UCI and the review.
//   gjs -m smoke.js RESOURCES_DIR
import GLib from 'gi://GLib';
import System from 'system';

const RES = ARGV[0];
const decoder = new TextDecoder();
let passed = 0, failed = 0;

function check(cond, what) {
	if (cond) {
		passed++;
	}
	else {
		failed++;
		print(`FAIL ${what}`);
	}
}

/* ---- LuCI globals ---- */

String.prototype.format = function(...args) {
	let i = 0;

	return this.replace(/%(0?\d*)(\.\d+)?([sdhqx%])/g, (m, w, p, t) => {
		if (t == '%') return '%';
		let v = args[i++];
		if (t == 'd') v = String(Math.floor(+v));
		v = String(v);
		return w && w[0] == '0' ? v.padStart(+w, '0') : v;
	});
};

const _ = (s) => s;
const E = () => { throw new Error('E() called: the DOM is not part of this test'); };
const L = {
	env: { apply_rollback: 90 },
	toArray(v) {
		if (v == null) return [];
		if (Array.isArray(v)) return v;
		if (typeof v == 'object') return [ v ];
		const s = String(v).trim();
		return s ? s.split(/\s+/) : [];
	},
	url: (...p) => `/cgi-bin/luci/${p.join('/')}`,
	resolveDefault: (p, d) => Promise.resolve(p).catch(() => d),
	resource: (p) => `/luci-static/resources/${p}`
};

function Base() {}
Base.extend = function(proto) {
	const C = function(...a) { if (this.__init__) this.__init__(...a); };
	C.prototype = Object.assign(Object.create(this.prototype), proto);
	C.extend = Base.extend;
	return C;
};

/* ---- a uci store with LuCI's semantics, over { conf: [ section ] } ---- */

function Uci(data) {
	this.d = JSON.parse(JSON.stringify(data));
	this.n = 0;
}

Object.assign(Uci.prototype, {
	sec(conf, sid) { return (this.d[conf] || []).find((s) => s['.name'] == sid) || null; },
	sections(conf, type) { return (this.d[conf] || []).filter((s) => !type || s['.type'] == type); },
	get(conf, sid, opt) {
		const s = this.sec(conf, sid);
		if (!s) return null;
		return opt == null ? s : (s[opt] ?? null);
	},
	set(conf, sid, opt, val) {
		const s = this.sec(conf, sid);
		if (!s) return;
		if (val == null || val === '' || (Array.isArray(val) && !val.length)) delete s[opt];
		else s[opt] = val;
	},
	unset(conf, sid, opt) { const s = this.sec(conf, sid); if (s) delete s[opt]; },
	add(conf, type, name) {
		const sid = name || `new${++this.n}`;
		(this.d[conf] ??= []).push({ '.name': sid, '.type': type });
		return sid;
	},
	remove(conf, sid) { this.d[conf] = (this.d[conf] || []).filter((s) => s['.name'] != sid); },
	load: () => Promise.resolve(),
	save: () => Promise.resolve()
});

/* ---- module loading ---- */

function load(rel, deps) {
	const [ ok, bytes ] = GLib.file_get_contents(`${RES}/${rel}`);
	if (!ok) throw new Error(`cannot read ${rel}`);

	const src = decoder.decode(bytes);
	const names = [];

	for (const m of src.matchAll(/^'require ([A-Za-z0-9_.-]+)(?: as ([A-Za-z0-9_]+))?';$/gm))
		names.push(m[2] || m[1].split('.').pop());

	const fn = new Function('_', 'L', 'E', ...names, src);
	const cls = fn(_, L, E, ...names.map((n) => {
		if (!(n in deps)) throw new Error(`${rel}: no stub for ${n}`);
		return deps[n];
	}));

	return typeof cls == 'function' ? new cls() : cls;
}

let uci;
const uciProxy = new Proxy({}, { get: (t, k) => typeof uci[k] == 'function' ? uci[k].bind(uci) : uci[k] });
const rpc = { declare: () => () => Promise.resolve({}) };
const dom = { content() {}, append() {} };
const ui = { menu: { load: () => Promise.resolve({}) }, changes: { init: () => Promise.resolve(), apply() {} } };
const data = { icon: () => null, portLabel: (d) => String(d || '').toUpperCase(), useStyles: () => Promise.resolve(), load: () => Promise.resolve(null) };
const view = { extend: (p) => Base.extend(p) };
const tasks = [];
const REGIONS = { in: 'India', de: 'Germany', uk: 'United Kingdom', us: 'United States' };
const voice = { REGIONS, status: () => null, setService: (on) => { tasks.push([ 'phone', on ]); return { ok: true }; },
	setRegion: (r) => { tasks.push([ 'region', r ]); return { ok: true }; } };
const upd = { isDev: (st) => st?.installed?.flavour != 'release', status: () => null,
	setSettings: (e, a, t) => { tasks.push([ 'update', e, a, t ]); return { ok: true }; } };
const speedtest = { DAYS: [ 'Sunday', 'Monday' ], schedule: () => null, setSchedule: (o) => { tasks.push([ 'speedtest', o ]); return { ok: true }; } };
const vlan = { model: () => null, write() {} };
const vui = { io: {}, label: (n) => n, wanGuard: (snap, p) => p == 'lan1' ? 'This browser uses LAN1.' : null };
const hw = { offload: () => null };

const set = load('cortex/set.js', { baseclass: Base, dom, uci: uciProxy, ui, rpc, data });
const cui = { cap: () => null };
const chanaiReal = load('cortex/chanai.js', { baseclass: Base, rpc, ui, cui });
const chanai = Object.assign(Object.create(Object.getPrototypeOf(chanaiReal)), chanaiReal, {
	setSettings: (o) => { tasks.push([ 'chanai', o ]); return Promise.resolve({ ok: true }); }
});
const wan = load('cortex/wan.js', { baseclass: Base, uci: uciProxy, set, vlan, vui });
const tzc = load('cortex/tzcountry.js', { baseclass: Base });
function wizard() {
	return load('view/cortex/setup.js', { view, dom, uci: uciProxy, ui, rpc, request: {}, data, set, hw, wan, vui, chanai, upd, speedtest, voice, tzc });
}

/* ---- fixtures ---- */

const FRESH = {
	network: [
		{ '.name': 'loopback', '.type': 'interface', proto: 'static', device: 'lo', ipaddr: '127.0.0.1', netmask: '255.0.0.0' },
		{ '.name': 'globals', '.type': 'globals', ula_prefix: 'auto' },
		{ '.name': 'br', '.type': 'device', name: 'br-lan', type: 'bridge', ports: [ 'lan1', 'lan2', 'lan3', 'lan4' ], igmp_snooping: '1', multicast_querier: '1' },
		{ '.name': 'lan', '.type': 'interface', device: 'br-lan', proto: 'static', ipaddr: '192.168.1.254', netmask: '255.255.255.0', ip6assign: '60' }
	],
	wireless: [
		{ '.name': 'radio0', '.type': 'wifi-device', band: '2g', country: 'IN', htmode: 'HT20', disabled: '1' },
		{ '.name': 'default_radio0', '.type': 'wifi-iface', device: 'radio0', network: 'lan', mode: 'ap', ssid: 'OpenWrt', encryption: 'none', disabled: '1' },
		{ '.name': 'radio1', '.type': 'wifi-device', band: '5g', country: 'IN', htmode: 'VHT80', disabled: '1' },
		{ '.name': 'default_radio1', '.type': 'wifi-iface', device: 'radio1', network: 'lan', mode: 'ap', ssid: 'OpenWrt', encryption: 'none', disabled: '1' }
	],
	dhcp: [
		{ '.name': 'lan', '.type': 'dhcp', interface: 'lan', start: '100', limit: '150', leasetime: '12h' },
		{ '.name': 'wan', '.type': 'dhcp', interface: 'wan', ignore: '1' }
	],
	firewall: [
		{ '.name': 'd', '.type': 'defaults', flow_offloading: '1', flow_offloading_hw: '1' },
		{ '.name': 'zl', '.type': 'zone', name: 'lan', network: [ 'lan' ] },
		{ '.name': 'zw', '.type': 'zone', name: 'wan', network: [ 'wan', 'wan6' ] },
		{ '.name': 'ping', '.type': 'rule', name: 'Allow-Ping', src: 'wan' }
	],
	system: [ { '.name': 'sys', '.type': 'system', hostname: 'OpenWrt', zonename: 'UTC', timezone: 'UTC0', g2425g_defaults: '1' } ],
	cortex: [ { '.name': 'setup', '.type': 'setup' } ],
	luci: [ { '.name': 'main', '.type': 'core', lang: 'auto' }, { '.name': 'languages', '.type': 'internal' } ],
	dropbear: [ { '.name': 'main', '.type': 'dropbear', PasswordAuth: 'on', Port: '22' } ],
	'adblock-fast': [ { '.name': 'config', '.type': 'adblock-fast', enabled: '0' } ],
	upnpd: [ { '.name': 'config', '.type': 'upnpd', enabled: '0' } ]
};

const PPE = { driver: true, active: true, next: 'on', recovered: false };

function loadResults(st) {
	return [ null, st, null,
		{ 'UTC': { tzstring: 'UTC0' }, 'Asia/Kolkata': { tzstring: 'IST-5:30' } },
		{ radio0: { config: { band: '2g' }, iwinfo: { htmodes: [ 'HT20', 'HT40' ] } },
			radio1: { config: { band: '5g' }, iwinfo: { htmodes: [ 'HT20', 'HT40', 'VHT20', 'VHT40', 'VHT80', 'VHT160' ] } } },
		[ { device: 'lan1' }, { device: 'lan2' }, { device: 'lan3' }, { device: 'lan4' } ],
		[], { ports: [ { device: 'lan1', up: true } ] },
		{ radios: [] }, { enabled: false }, { software: true, hardware: true, hardware_driver: true },
		{ installed: { flavour: 'release' }, settings: { enabled: true, auto_install: false, time: '04:00' } },
		{ enabled: false, interval: 'daily', hours: 6, weekday: 0, time: '03:00' },
		{ voice: { region: '' }, service: { installed: true, enabled: false, firmware_missing: [] } },
		0,
		[ { iso3166: 'IN', country: 'India' }, { iso3166: 'DE', country: 'Germany' } ] ];
}

/* confirm a step with its defaults plus overrides; keep: "Keep the default" */
function confirm(w, id, over, keep) {
	const s = w.steps.find((x) => x.id == id);

	if (!s) throw new Error(`no step ${id}`);
	if (keep) { w.state[id].kept = true; return; }
	w.state[id].kept = false;
	w.state[id].values = Object.assign(s.defaults(), over || {});
}

const sec = (conf, sid) => uci.get(conf, sid);

/* ---- 1. pure helpers ---- */
{
	uci = new Uci(FRESH);
	const w = wizard();

	check(w.strength('') == 0 && w.strength('short') == 0, 'strength: short is 0');
	check(w.strength('password123') == 1 && w.strength('aaaaaaaa') == 1 && w.strength('abcabcabc') == 1, 'strength: obvious ones are weak');
	check(w.strength('abcdefgh12') == 1, 'strength: two kinds under 12 is weak');
	check(w.strength('Tr0ub4dor&3xyz!') == 3, 'strength: mixed 15 characters is good');
	check(w.strength('Correct Horse Battery 9') == 4, 'strength: long and mixed is strong');
	check(w.regionOf('IN') == 'in' && w.regionOf('GB') == 'uk' && w.regionOf('ZZ') == null, 'tone region from country');
}

/* ---- 2. a fresh release router, every step confirmed ---- */
{
	uci = new Uci(FRESH);
	tasks.length = 0;
	const w = wizard();

	w.prepare(loadResults({ done: false, password_set: false, flavour: 'release', ppe: PPE }));

	const ids = w.steps.map((s) => s.id);
	check(ids.join(',') == 'password,region,name,internet,wifi,local,perf,phone,updates,security,review', `fresh step order (${ids})`);
	check(w.steps[0].required === true, 'password step is required with no password');
	check(w.first === true, 'first run');

	const d = (id) => w.steps.find((s) => s.id == id).defaults();
	check(d('wifi').on === true && d('wifi').enc == 'sae-mixed' && d('wifi').chanai === true, 'wifi defaults: on, WPA2/WPA3, Channel AI on');
	check(d('wifi').ssid_radio1 == 'OpenWrt-5G', `5 GHz name suggestion (${d('wifi').ssid_radio1})`);
	check(JSON.stringify(d('perf')) == JSON.stringify({ offload: true, hwnat: true, igmp: true, steering: true }), 'performance defaults on');
	check(d('internet').mode == 'none' && d('internet').port == 'lan4', `internet: nothing configured, lan4 suggested (${d('internet').port})`);
	check(d('local').address == '192.168.1.254' && d('local').start == '192.168.1.100' && d('local').end == '192.168.1.249', 'local network defaults');
	check(d('region').country == 'IN', 'country from the radios');
	check(d('phone').region == 'in', `tone region from the country (${d('phone').region})`);
	check(d('updates').upd === true && d('updates').auto === false, 'update checks on, auto install as before');

	confirm(w, 'password', {});
	w.pwDone = true;
	confirm(w, 'region', { zonename: 'Asia/Kolkata' });
	confirm(w, 'name', { hostname: 'home-gw' });
	confirm(w, 'internet', { mode: 'port', port: 'lan4', proto: 'dhcp' });
	confirm(w, 'wifi', { ssid: 'Home', key: 'a-long-wifi-pass' });
	confirm(w, 'local');
	confirm(w, 'perf');
	confirm(w, 'phone', { service: true });
	confirm(w, 'updates', { st: true, stime: '02:30' });
	confirm(w, 'security', { ssh: 'on', adblock: true });

	check(w.lanChange() == null, 'no LAN change');
	w.stamp = '123';
	w.stageAll();

	check(sec('system', 'sys').hostname == 'home-gw', 'hostname staged');
	check(sec('system', 'sys').zonename == 'Asia/Kolkata' && sec('system', 'sys').timezone == 'IST-5:30', 'time zone staged');
	check(sec('wireless', 'radio0').disabled == null && sec('wireless', 'radio1').disabled == null, 'both radios on');
	for (const r of [ 'default_radio0', 'default_radio1' ]) {
		const s = sec('wireless', r);
		check(s.ssid == 'Home' && s.key == 'a-long-wifi-pass' && s.encryption == 'sae-mixed' && s.disabled == null && s.network == 'lan', `${r} staged`);
	}
	check(sec('network', 'wan')?.proto == 'dhcp' && sec('network', 'wan').device == 'lan4', 'wan on lan4 by DHCP');
	check(sec('network', 'wan6')?.proto == 'dhcpv6', 'IPv6 companion');
	check(JSON.stringify(sec('network', 'br').ports) == JSON.stringify([ 'lan1', 'lan2', 'lan3' ]), 'lan4 left the LAN bridge');
	check(JSON.stringify(sec('firewall', 'zw').network) == JSON.stringify([ 'wan', 'wan6' ]), 'wan zone unchanged (already listed)');
	check(sec('firewall', 'd').flow_offloading == '1' && sec('firewall', 'd').flow_offloading_hw == '1', 'offload unchanged');
	check(w.ppeChange == null, 'PPE switch not touched');
	check(sec('network', 'lan').ipaddr == '192.168.1.254' && sec('dhcp', 'lan').start == '100', 'local network unchanged');
	check(sec('adblock-fast', 'config').enabled == '1', 'ad blocking on');
	check(sec('dropbear', 'main').enable == null, 'SSH untouched');
	check(sec('cortex', 'setup').done == '1' && sec('cortex', 'setup').how == 'completed' && sec('cortex', 'setup').stamp == '123', 'done marker staged');

	const kinds = w.tasks.length;
	w.tasks.forEach((t) => t());
	check(kinds == 4, `session-staged calls: Channel AI, phone service, tone region, speed test (${kinds})`);
	check(tasks.some((t) => t[0] == 'chanai' && t[1].enabled === true), 'Channel AI turned on');
	check(tasks.some((t) => t[0] == 'phone' && t[1] === true), 'phone service on');
	check(tasks.some((t) => t[0] == 'speedtest' && t[1].enabled && t[1].time == '02:30'), 'speed test scheduled');
	check(tasks.some((t) => t[0] == 'region' && t[1] == 'in'), 'tone region from the country');

	const rev = Object.fromEntries(w.summary().map((r) => [ r.step.id, r ]));
	check(rev.password.lines.length == 1, 'review: password set');
	check(rev.name.lines[0]?.[1] == 'home-gw', 'review: router name');
	check(rev.internet.lines[0]?.[1].startsWith('Automatic (DHCP) · LAN4'), `review: internet (${rev.internet.lines[0]?.[1]})`);
	check(rev.wifi.lines[0]?.[1] == 'Home (2.4 GHz, 5 GHz)', `review: wifi (${rev.wifi.lines[0]?.[1]})`);
	check(rev.local.lines.length == 0 && !rev.local.kept, 'review: local network unchanged');
	check(rev.perf.lines.length == 0, 'review: performance unchanged');
	check(rev.security.lines.length == 1, 'review: ad blocking');
}

/* ---- 3. LAN address change, gateway mode, keep, PPE off ---- */
{
	uci = new Uci(FRESH);
	tasks.length = 0;
	const w = wizard();

	w.prepare(loadResults({ done: false, password_set: true, flavour: 'release', ppe: PPE }));
	check(w.steps[0].id == 'region' && !w.steps.find((s) => s.id == 'password').required, 'password optional and second when set');

	confirm(w, 'local', { address: '10.0.0.1', mask: '24', start: '10.0.0.100', end: '10.0.0.199' });
	confirm(w, 'wifi', null, true);
	confirm(w, 'perf', { hwnat: false });
	check(w.lanChange() == '10.0.0.1', 'LAN change detected');

	w.stageAll();
	check(sec('network', 'lan').ipaddr == '10.0.0.1' && sec('network', 'lan').netmask == '255.255.255.0', 'new LAN address');
	check(sec('dhcp', 'lan').start == '100' && sec('dhcp', 'lan').limit == '100', `DHCP range offsets (${sec('dhcp', 'lan').start}+${sec('dhcp', 'lan').limit})`);
	check(sec('wireless', 'default_radio0').ssid == 'OpenWrt' && sec('wireless', 'radio0').disabled == '1', 'wifi kept as it was');
	check(sec('firewall', 'd').flow_offloading_hw == null && sec('firewall', 'd').flow_offloading == '1', 'hardware flag off, software stays');
	check(sec('system', 'sys').g2425g_ppe_default == '1', 'explicit choice marker');
	check(w.ppeChange === false, 'PPE off at the next boot');
	const rev = Object.fromEntries(w.summary().map((r) => [ r.step.id, r ]));
	check(rev.wifi.kept && rev.wifi.lines.length == 0, 'review: wifi kept');
	check(rev.perf.lines.some((l) => l[0] == 'Hardware NAT'), 'review: hardware NAT after restart');

	uci = new Uci(FRESH);
	const g = wizard();
	g.prepare(loadResults({ done: false, password_set: true, flavour: 'release', ppe: PPE }));
	confirm(g, 'internet', { mode: 'gw', gwaddr: '192.168.1.1', gwdns: '', dhcpoff: true });
	confirm(g, 'local', { dhcp: true, start: '192.168.1.50', end: '192.168.1.60' });
	g.stageAll();
	check(sec('network', 'lan').gateway == '192.168.1.1' && JSON.stringify(sec('network', 'lan').dns) == '["192.168.1.1"]', 'gateway mode: LAN gateway and DNS');
	check(sec('dhcp', 'lan').ignore == '1' && sec('dhcp', 'lan').start == '100', 'gateway mode: DHCP off, the local step leaves it');
	check(sec('network', 'wan') == null, 'gateway mode: no wan');
}

/* ---- 4. re-run on a set-up router, everything kept; dev flavour ---- */
{
	const SETUP = JSON.parse(JSON.stringify(FRESH));
	SETUP.cortex[0].done = '1';
	uci = new Uci(SETUP);
	tasks.length = 0;
	const w = wizard();

	w.prepare(loadResults({ done: true, password_set: true, flavour: 'dev', ppe: Object.assign({}, PPE, { recovered: true, active: false, next: 'off' }) }));
	check(w.first === false, 're-run is not a first run');
	check(w.steps.find((s) => s.id == 'wifi').defaults().on === false, 're-run: wifi as configured (off)');
	check(w.steps.find((s) => s.id == 'perf').defaults().hwnat === false, 're-run: hardware NAT as configured');

	const before = JSON.stringify(uci.d);
	w.steps.forEach((s) => s.id != 'review' && confirm(w, s.id, null, true));
	w.stamp = '9';
	w.stageAll();
	const after = JSON.parse(JSON.stringify(uci.d));
	after.cortex[0] = JSON.parse(before).cortex[0];
	check(JSON.stringify(after) == before, 'everything kept: only the marker changes');
	check(w.tasks.length == 0, 'everything kept: no session calls');

	uci = new Uci(SETUP);
	const v = wizard();
	v.prepare(loadResults({ done: true, password_set: true, flavour: 'dev', ppe: PPE }));
	confirm(v, 'security', { ssh: 'off' });
	confirm(v, 'perf', {});
	v.stageAll();
	check(sec('dropbear', 'main').enable == null, 'dev flavour: SSH never changed');
	check(v.ppeChange == null && sec('firewall', 'd').flow_offloading_hw == '1', 'perf confirmed unchanged: nothing staged');

	/* a first run whose PPE was switched off by the recovery keeps it off */
	uci = new Uci(FRESH);
	const r = wizard();
	r.prepare(loadResults({ done: false, password_set: false, flavour: 'release', ppe: Object.assign({}, PPE, { recovered: true, active: false, next: 'off' }) }));
	check(r.steps.find((s) => s.id == 'perf').defaults().hwnat === false, 'recovered PPE is not switched back on by default');
}

/* ---- 5. country suggestion from the time zone ---- */
{
	check(tzc.of('Asia/Kolkata') == 'IN' && tzc.of('Asia/Calcutta') == 'IN' && tzc.of('US/Eastern') == 'US', 'tz table: zones and old names');
	check(tzc.of('Atlantic/Jan_Mayen') == 'SJ' && tzc.of('Pacific/Yap') == 'FM' && tzc.of('Europe/Vaduz') == 'LI', 'tz table: merged zones keep their country');
	check(tzc.of('UTC') == null && tzc.of('Etc/UTC') == null && tzc.of('Nowhere/Else') == null, 'tz table: no country for UTC and unknown names');

	const noCountry = JSON.parse(JSON.stringify(FRESH));
	noCountry.wireless.forEach((x) => delete x.country);
	const region = (zone, fix, countries) => {
		uci = new Uci(fix);
		const w = wizard();
		w.browserZone = () => zone;
		const r = loadResults({ done: false, password_set: true, flavour: 'release', ppe: PPE });
		if (countries) r[r.length - 1] = countries;
		w.prepare(r);
		return w.steps.find((x) => x.id == 'region').defaults();
	};

	check(region('Asia/Calcutta', noCountry).country == 'IN', 'country suggested from the browser time zone (old name)');
	check(region('Europe/Berlin', noCountry).country == 'DE', 'country follows the browser time zone');
	check(region('Europe/Berlin', FRESH).country == 'IN', 'a country already set wins over the time zone');
	check(region('UTC', noCountry).country == '', 'no suggestion from UTC');
	check(region('America/New_York', noCountry).country == '', 'no suggestion outside the radio country list');
	check(region('America/New_York', noCountry, []).country == 'US', 'suggestion kept when the country list is unavailable');
}

print(`setup wizard smoke test: ${passed} passed, ${failed} failed`);
System.exit(failed ? 1 : 0);
