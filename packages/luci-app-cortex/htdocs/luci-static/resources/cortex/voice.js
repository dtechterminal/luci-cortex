'use strict';
'require baseclass';
'require dom';
'require rpc';
'require ui';
'require cortex.data as data';
'require cortex.set as set';
'require cortex.ui as cui';
'require cortex.net as net';

/*
 * Phone settings cards for Settings > Phone, on the rpcd object
 * cortex.voice (packages g2425g-voice and g2425g-cwmp; API in
 * notes/research/voice-tr069.md §7): SIP accounts with their registration
 * state, the line (tone region, caller ID), TR-069 provisioning and the
 * phone service itself (g2425g-voice: state and the Enable switch), and
 * the TR-069 card of Settings > Management (management(), record()): on/off,
 * what the router takes from the ISP, the ACS and the record of what the
 * ISP pushed, and the web phone (webphone(): the browser phone of the Web
 * Phone page, a WebRTC extension of the router's Asterisk), and the call
 * log (calls(): the router's record of calls, newest first).
 *
 * Writes are staged in this browser's rpcd session, like LuCI form changes,
 * and applied with Save & Apply (rollback-protected). The API validates on
 * the router and answers with per-field errors, shown next to the field.
 * Passwords are write-only: the router only says whether one is set.
 * Only edited fields are sent, so an untouched field keeps its owner
 * (manual or TR-069). Licensed to the public under the Apache License 2.0.
 */

const ACC = { id: 1, enabled: 1, registrar: 1, registrar_port: 1, proxy: 1, proxy_port: 1, outbound_proxy: 1, outbound_proxy_port: 1, domain: 1,
	user: 1, auth_user: 1, password: 1, clear_password: 1, display_name: 1, transport: 1, ip_version: 1, expiry: 1, codec: 1, dtmf_mode: 1, line: 1,
	source: 1, sources: 1, keep_source: 1 };

const callStatus = rpc.declare({ object: 'cortex.voice', method: 'status', expect: { '': {} } });
const callMode = rpc.declare({ object: 'cortex.voice', method: 'set_mode', params: { mode: 1, allow_firmware_download: 1, voice_only_mgmt: 1, apply_all: 1 }, expect: { '': {} } });
const callAcs = rpc.declare({ object: 'cortex.voice', method: 'set_acs', params: { url: 1, username: 1, password: 1, periodic_enable: 1, periodic_interval: 1,
	cr_port: 1, cr_username: 1, cr_password: 1, identity: 1, mode: 1 }, expect: { '': {} } });
const callAcsPreset = rpc.declare({ object: 'cortex.voice', method: 'set_acs_preset', params: { preset: 1, serial: 1, username: 1, password: 1, interface: 1 }, expect: { '': {} } });
const callAccount = rpc.declare({ object: 'cortex.voice', method: 'set_account', params: ACC, expect: { '': {} } });
const callDelAccount = rpc.declare({ object: 'cortex.voice', method: 'del_account', params: { id: 1 }, expect: { '': {} } });
const callVoice = rpc.declare({ object: 'cortex.voice', method: 'set_voice', params: { region: 1, wan_interface: 1, call_log: 1, call_log_keep: 1 }, expect: { '': {} } });
/* the call log: calls newest first; seen marks the missed ones as seen; clear deletes it */
const callCalls = rpc.declare({ object: 'cortex.voice', method: 'call_log', params: { limit: 1 }, expect: { '': {} } });
const callCallsSeen = rpc.declare({ object: 'cortex.voice', method: 'call_log_seen', expect: { '': {} } });
const callCallsClear = rpc.declare({ object: 'cortex.voice', method: 'clear_call_log', expect: { '': {} } });
const callLine = rpc.declare({ object: 'cortex.voice', method: 'set_line', params: { id: 1, callerid_name: 1, callerid_number: 1, outgoing_account: 1 }, expect: { '': {} } });
const callInform = rpc.declare({ object: 'cortex.voice', method: 'inform', expect: { '': {} } });
const callService = rpc.declare({ object: 'cortex.voice', method: 'set_service', params: { enabled: 1 }, expect: { '': {} } });
const callWebphone = rpc.declare({ object: 'cortex.voice', method: 'set_webphone', params: { enabled: 1, extension: 1, line_extension: 1, port: 1, regenerate_password: 1 },
	expect: { '': {} } });
/* the web phone's own SIP credentials, for the Web Phone page */
const callWebLogin = rpc.declare({ object: 'cortex.voice', method: 'webphone_login', expect: { '': {} } });
const callRevert = rpc.declare({ object: 'uci', method: 'revert', params: [ 'config' ] });
/* reads the stock slot read-only; a few seconds, well inside the rpc timeout */
const callCopyFw = rpc.declare({ object: 'cortex.voice', method: 'copy_firmware_from_stock', expect: { '': {} } });
/* starts the add-on download + install in the background; status.addon tracks it */
const callAddon = rpc.declare({ object: 'cortex.voice', method: 'install_addon', expect: { '': {} } });

/*
 * The session has write but no read access to g2425g-voice/g2425g-cwmp
 * (passwords stay unreadable), so rpcd's "uci changes" - and with it
 * LuCI's Unsaved Changes counter and Revert - does not see these staged
 * changes, while "uci apply" does apply them. This page therefore keeps
 * its own note (per session, in sessionStorage) and offers Apply and
 * Discard itself.
 */
const PKEY = () => `cortex.voice.staged.${L.env.sessionid}`;
const pending = {
	get: () => { try { return sessionStorage.getItem(PKEY()) == '1'; } catch (e) { return false; } },
	set: (on) => { try { on ? sessionStorage.setItem(PKEY(), '1') : sessionStorage.removeItem(PKEY()); } catch (e) {} pending.onchange?.(); },
	onchange: null
};

/* Codecs, providers, tone regions and account options come from the
 * router (cortex.voice status: catalog, g2425g-voice voice.uc catalog());
 * this file keeps only how an option is worded. */
const DTMF_TEXT = { rfc4733: _('RFC 4733 (RTP events)'), inband: _('In-band audio'), info: _('SIP INFO'), auto: _('Automatic') };
const IPV_TEXT = { auto: _('Automatic'), 4: 'IPv4', 6: 'IPv6' };

/*
 * What an older router's cortex.voice status does not send yet. This feed
 * ships separately from the firmware, so each rule the router sends has
 * its one fallback here, equal to the router's own rule (g2425g-voice
 * voice.uc). Nothing else in this file or the Web Phone page writes them.
 */
const FALLBACK = {
	/* status.catalog (voice.uc catalog()); a router without a catalog
	 * still sends its codecs (status.codecs) */
	catalog: {
		default: [], auto: [], providers: [], regions: [], max_accounts: 4,
		transports: [ 'udp', 'tcp', 'tls' ], ip_versions: [ 'auto', '4', '6' ], dtmf_modes: Object.keys(DTMF_TEXT),
		tone_default: 'us',
		/* the uci path of the one country the user picks at setup (the SSOT
		 * every country-derived setting is kept in sync from) */
		country_uci: 'cortex.setup.country',
		webphone: {
			defaults: { extension: '101', line_extension: '200', port: '8089' },
			port_reserved: [ '80', '443', '8088' ],
			test_extensions: [ '600', '601' ],
			ws_path: '/ws'
		},
		number_re: '^[0-9+*#]{1,32}$',
		callerid_re: '^[0-9+*#]{1,32}$',
		sip_port: { udp: '5060', tcp: '5060', tls: '5061' },
		expiry: { min: 60, max: 86400, default: '3600' },
		default_line: 'line0',
		account_fields: [ 'enabled', 'registrar', 'registrar_port', 'proxy', 'proxy_port', 'outbound_proxy', 'outbound_proxy_port', 'domain',
			'user', 'auth_user', 'password', 'display_name', 'transport', 'ip_version', 'expiry', 'codec', 'dtmf_mode', 'line' ]
	},
	/* catalog.regions[].alias: a zone that is another zone's older variant */
	region_alias: { 'us-old': 'us' },
	/* status.cwmp (g2425g-cwmp installed) */
	cwmp: {
		modes: [ 'off', 'voice-only', 'provision', 'full' ],
		inform: { min: 30, voice_only_min: 300, max: 604800, default: 3600 },
		connreq_port: { default: 7547, min: 1, max: 65535 },
		acs_url_re: '^https?://[^ \\t\\r\\n"<>]+$',
		acs_url_max: 500,
		identity_sources: [ 'ri', 'manual', 'openwrt' ],
		identity_default: 'ri',
		push_window_h: 6
	},
	/* status.accounts[].number: Tata Play Fiber's SIP user is "50" and the
	 * 10-digit number, shown as +91-<number> */
	number: { provider: 'tataplay', user_re: '^50([0-9]{10})$', cc: '91' }
};

function catalog(st) {
	const c = st?.catalog;

	return Object.assign({}, FALLBACK.catalog, c?.codecs ? c :
		{ codecs: Object.keys(st?.codecs || {}).map((id) => ({ id, name: id, label: id, installed: st.codecs[id] })) });
}

/* the TR-069 rules of a status's cwmp, with the fallbacks; periodicMin(mode)
 * is the inform interval's lower bound in that mode */
function cwmpRules(c) {
	const r = Object.assign({}, FALLBACK.cwmp);
	const a = c?.acs || {};

	/* a router without cwmp.inform sends the bounds of its current mode only */
	r.inform = Object.assign({}, r.inform, a.periodic_max != null ? { max: a.periodic_max } : {},
		a.periodic_min != null ? { [c.mode == 'full' ? 'min' : 'voice_only_min']: a.periodic_min } : {});
	Object.keys(FALLBACK.cwmp).forEach((k) => { if (c?.[k] != null) r[k] = c[k]; });
	r.periodicMin = (mode) => mode == 'full' ? r.inform.min : r.inform.voice_only_min;
	r.urlOk = (v) => v.length <= r.acs_url_max && new RegExp(r.acs_url_re).test(v);

	return r;
}

/* an extension or caller ID number: the router's pattern (catalog) */
const numberCheck = (re) => (v) => new RegExp(re).test(v || '') ? null : _('Digits and + * # only (up to 32).');

/* codec ids -> "A, B, then C" by short name (G.711 once, for A-law and µ-law) */
function codecOrder(cat, ids) {
	const names = [];

	(ids || []).forEach((id) => {
		const n = cat.codecs.find((c) => c.id == id)?.name || id;

		if (names.indexOf(n) < 0) names.push(n);
	});

	return names.length == 1 ? _('%s only').format(names[0]) : names.length ? _('%s, then %s').format(names.slice(0, -1).join(', '), names[names.length - 1]) : '';
}

/* a tone region's country, in the browser's language */
let countryNames;
function regionText(r) {
	try { countryNames ??= new Intl.DisplayNames(undefined, { type: 'region' }); } catch (e) { countryNames = null; }

	let n = r.iso;
	try { n = countryNames?.of(r.iso) || r.iso; } catch (e) {}

	/* the fallback map only when the router sends no alias field (null: not an alias) */
	return ('alias' in r ? r.alias : FALLBACK.region_alias[r.id]) ? _('%s (old)').format(n) : n;
}

/* [ [ id, "Country (id)" ] ] by country name */
function regionList(st) {
	return catalog(st).regions.map((r) => [ r.id, regionText(r) ]).sort((x, y) => x[1].localeCompare(y[1])).map(([ k, n ]) => [ k, `${n} (${k})` ]);
}

/* TR-069 modes (the router's list: status.cwmp.modes) */
const MODE_TEXT = { off: _('Off'), 'voice-only': _('Voice only'), provision: _('VoIP, Internet and IPTV'), full: _('Full') };
/* Settings > Management: what the router takes from the ISP's ACS, in
 * this order (the recommended one first) */
const POLICY_TEXT = { provision: _('VoIP, Internet and IPTV settings only (recommended)'), 'voice-only': _('Phone service only, refuse everything else'),
	full: _('Everything (standard TR-069)') };
/* identity.source: where the identity the ACS sees comes from */
const ID_TEXT = { ri: _('Factory record'), manual: _('Manual'), openwrt: 'OpenWrt' };
const CATS = { voice: _('VoIP'), wan: _('Internet (WAN)'), iptv: _('IPTV'), wifi: _('WiFi'), lan: _('LAN'), firewall: _('Firewall and remote access'),
	mgmt: _('Management server'), security: _('Passwords and accounts'), time: _('Time'), device: _('Device'), routing: _('Routing'), qos: _('QoS'),
	ddns: _('Dynamic DNS'), diagnostics: _('Diagnostics'), firmware: _('Firmware'), config: _('Configuration file'), other: _('Other') };
const ACTIONS = { applied: _('Applied'), recorded: _('Recorded, not applied'), ignored: _('Ignored'), kept: _('Kept (set by hand)'), invalid: _('Invalid value'),
	refused: _('Refused'), faked: _('Answered as done, not done'), note: _('Note'), fetched: _('Fetched'), failed: _('Failed'), 'rolled back': _('Rolled back') };
const KEEP = _('Set; leave empty to keep');

const FWDOC = data.repoUrl('#phone-port-fxs');

/* call log: what happened to an outgoing call (the phone: data.phoneLabel) */
const OUTCOME = { busy: _('Busy'), 'no-answer': _('No answer'), failed: _('Failed'), congestion: _('Network busy') };

const same = (a, b) => JSON.stringify(a ?? '') == JSON.stringify(b ?? '');
const num = (v) => v === '' || v == null ? undefined : +v;

/* show the router's per-field errors on the form; keys maps API -> form key */
function fieldErrors(f, fields, keys) {
	const rest = [];

	Object.keys(fields || {}).forEach((k) => {
		const row = f.rows.filter((r) => r.key == (keys?.[k] || k))[0];

		if (row?.err && !row.row.hidden) {
			dom.content(row.err, fields[k]);
			row.row.classList.add('u-invalid');
		}
		else
			rest.push(`${k}: ${fields[k]}`);
	});

	return rest;
}

function clearErrors(f) {
	f.rows.forEach((r) => { if (r.err) { dom.content(r.err, ''); r.row.classList.remove('u-invalid'); } });
}

/* reply -> resolved, or rejected with the message (fields marked) */
function check(f, keys) {
	return (r) => {
		if (r?.ok) return r;

		const rest = fieldErrors(f, r?.fields, keys);

		throw new Error([ r?.error || _('The router refused the change.') ].concat(rest).join(' · '));
	};
}

/* an account's user as the phone number it stands for (status number,
 * e.g. Tata Play Fiber's), else the user */
function userText(a) {
	const u = a?.user || '';
	const n = FALLBACK.number;
	const m = !a?.number && a?.offer?.provider == n.provider ? new RegExp(n.user_re).exec(u) : null;

	return a?.number || (m ? `+${n.cc}-${m[1]}` : u);
}

function regText(r) {
	if (r == null) return [ false, _('Unknown (phone service not running)') ];
	if (r.state == 'registered') return [ true, r.server ? _('Registered with %s').format(r.server) : _('Registered') ];
	if (r.state == 'none') return [ false, _('Not registered') ];
	/* g2425g.voice reachable(): registered, but the server stopped answering */
	if (r.state == 'unreachable') return [ false, r.server ? _('Not registered: %s does not answer').format(r.server) : _('Not registered: the server does not answer') ];

	return [ false, r.state.charAt(0).toUpperCase() + r.state.slice(1) ];
}

function srcChip(s) {
	return cui.chip(s == 'tr069' ? 'TR-069' : _('Manual'), s == 'tr069' ? '' : 'off');
}

/* inline form card body: form, Save button and message */
function card(f, save) {
	const msg = E('span', { 'class': 'u-ebar-msg' });
	const btn = E('button', { 'type': 'button', 'class': 'btn' }, [ _('Save') ]);

	btn.addEventListener('click', () => {
		clearErrors(f);
		msg.className = 'u-ebar-msg';

		if (!f.validate())
			return;

		btn.disabled = true;
		Promise.resolve(save(f.values())).then((n) => {
			dom.content(msg, n ? _('Staged. Apply it with the Apply button at the top of this page.') : _('Nothing changed.'));
			msg.className = 'u-ebar-msg u-ok';

			if (n) pending.set(true);
		}, (e) => {
			dom.content(msg, e.message);
			msg.className = 'u-ebar-msg u-bad';
		}).finally(() => { btn.disabled = false; });
	});
	f.refresh();

	return [ f.node, E('div', { 'class': 'u-frow' }, [ E('div', { 'class': 'u-flabel' }), E('div', { 'class': 'u-sacts' }, [ btn, msg ]) ]) ];
}

return baseclass.extend({
	/* { late } while it has not answered yet (cortex/net.js) */
	status: () => callStatus().catch((e) => e.late ? { late: true } : null).then((r) => r && (r.voice || r.late) ? r : null),

	/* tone regions ([ [ id, label ] ], [ { id, iso } ]) of a status, and the
	 * two settings the setup wizard stages in this session */
	regionList: regionList,
	regions: (st) => catalog(st).regions,
	/* the uci path of the one country the user picks at setup (the SSOT the
	 * radios' country and the tone region are kept in sync from: g2425g-voice
	 * voice.uc COUNTRY_UCI, sent as catalog.country_uci). countrySel splits it
	 * into the [ config, section, option ] that uci.get/set take. */
	countryUci: (st) => catalog(st).country_uci,
	countrySel: (st) => catalog(st).country_uci.split('.'),
	/* the router's voice rules (status.catalog), with the fallbacks of an
	 * older router (e.g. tone_default) */
	catalog: catalog,
	setService: (enabled) => callService({ enabled: !!enabled }),
	setRegion: (region) => callVoice({ region: region }),
	/* a provider's TR-069 preset (status cwmp.presets; older firmware has
	 * none): the ACS with this router standing in for the box it replaces,
	 * staged in this session; resolves { ok, error, fields } */
	acsPresets: (st) => st?.cwmp?.presets || [],
	setAcsPreset: (preset, serial, password, iface) => callAcsPreset({ preset: preset, serial: serial, password: password, interface: iface }),

	/* DXS_FW.bin + DXS_BBD_IBB12.bin from this router's stock firmware
	 * (slot A, read-only, SHA-256 checked); resolves { ok, error, output } */
	copyFirmware: () => callCopyFw(),

	/* Apply / Discard bar for phone changes staged in this session */
	bar() {
		const node = E('div');
		const draw = () => dom.content(node, pending.get() ? E('div', { 'class': 'u-sinfo warn u-vbar' }, [
			data.icon('triangle-alert'),
			E('span', {}, [ _('Phone or TR-069 settings are staged but not applied yet. They are not listed under Unsaved Changes; apply or discard them here.') ]),
			E('span', { 'class': 'u-sacts' }, [
				E('button', { 'type': 'button', 'class': 'btn', 'click': () => Promise.all([ callRevert('g2425g-voice'), callRevert('g2425g-cwmp') ].map((p) => p.catch(() => null)))
					.then(() => { pending.set(false); location.reload(); }) }, [ _('Discard') ]),
				E('button', { 'type': 'button', 'class': 'btn cbi-button-positive important', 'click': () => { pending.set(false); ui.changes.apply(true); } }, [ _('Apply') ])
			])
		]) : '');

		pending.onchange = draw;
		draw();

		return node;
	},

	/* SIP accounts table; edit(account | null) opens the editor */
	accounts(st, staged, edit) {
		const rows = st.accounts || [];

		return [
			st.voice.enabled ? '' : set.info(_('The phone service is off, so these accounts are kept but not registered. Turn it on under Phone Service above.')),
			set.table([
				[ _('Account'), (a) => E('span', { 'class': 'u-two' }, [ E('strong', {}, [ a.display_name || userText(a) || _('Account %s').format(a.instance || a.id) ]), E('small', {}, [ a.id ]) ]) ],
				[ _('Registrar'), (a) => a.registrar ? `${a.registrar}${a.registrar_port ? `:${a.registrar_port}` : ''}` : '-' ],
				[ _('User'), (a) => userText(a) || '-' ],
				[ _('Source'), (a) => srcChip(a.source) ],
				[ _('Registration'), (a) => { const [ ok, t ] = a.enabled == '1' ? regText(a.registration) : [ false, _('Disabled') ]; return set.status(ok, t); } ],
				[ '', (a) => staged[a.id] ? cui.chip(_('Staged'), '') : a.errors?.length ? cui.chip(_('Incomplete'), 'bad', { 'title': a.errors.join(', ') }) : '' ]
			], rows, edit, _('No SIP account.')),
			set.links([ rows.length < catalog(st).max_accounts ? [ _('Add Account'), () => edit(null) ] : null ])
		];
	},

	/* account editor (set.editor); a: account or null for a new one */
	editAccount(root, st, a, back, staged) {
		const src0 = a?.source || 'manual';
		/* what this router offers in a call (codecs, DTMF) stays the owner's
		 * on a TR-069 account too: saving one makes that field manual, and
		 * the ACS can then no longer change it */
		const LOCAL = [ 'codec', 'codec_auto', 'dtmf_mode' ];
		const own = (k, v) => !a || v.source == 'manual' || LOCAL.indexOf(k) >= 0 || (a.sources?.[k] || src0) == 'manual';
		const cat = catalog(st);
		/* the account fields TR-069 can own (catalog.account_fields) that
		 * have a row here, and the codec's auto switch; set once the form
		 * is built */
		let lockable = [];
		/* a server port's placeholder: the default port of the transport */
		const PORTS = [ 'registrar_port', 'proxy_port', 'outbound_proxy_port' ];
		const sipPort = (t) => cat.sip_port[t] || cat.sip_port[cat.transports[0]] || '';
		const f = new set.Form(() => lock());
		const lock = () => {
			const v = f.values();

			f.rows.forEach((r) => {
				if (PORTS.indexOf(r.key) >= 0)
					r.row.querySelectorAll('input').forEach((i) => { i.placeholder = sipPort(v.transport); });
				if (lockable.indexOf(r.key) < 0) return;
				r.row.querySelectorAll('input, select, button').forEach((i) => { i.disabled = !own(r.key, v); });
				r.row.classList.toggle('u-ro', !own(r.key, v));
			});
		};
		const port = (v) => !v || (/^\d+$/.test(v) && +v >= 1 && +v <= 65535) ? null : _('A port number, 1-65535.');
		const reg = a ? regText(a.registration) : null;

		if (a)
			f.text(_('Registration'), set.status(a.enabled == '1' && reg[0], a.enabled == '1' ? reg[1] : _('Disabled')));

		f.radios('source', _('Source'), src0, [ [ 'manual', _('Manual') ], [ 'tr069', _('TR-069 (provider)') ] ], {
			help: _('TR-069 fields are filled in by your provider\'s ACS and are read-only here. Switch to Manual to enter them yourself; the ACS then cannot change them.') });
		f.check('enabled', _('Enabled'), a ? a.enabled == '1' : true, _('Register this account and use it for calls'));
		f.input('registrar', _('Registrar'), a?.registrar || '', { placeholder: 'sip.provider.example', validate: (v, all) => v || !all.enabled ? null : _('Enter the registrar host.') });
		f.input('user', _('User'), a?.user || '', { placeholder: _('Phone number or user name'), help: a && userText(a) != a.user ? _('Your phone number: %s. The provider\'s server knows it by this SIP user.').format(userText(a)) : null, validate: (v, all) => v || !all.enabled ? null : _('Enter the SIP user.') });
		f.input('auth_user', _('Auth User'), a?.auth_user || '', { placeholder: _('Same as User') });
		f.input('password', _('Password'), '', { password: true, placeholder: a?.password_set ? KEEP : _('Not set'),
			help: _('Write-only: the router never shows the saved password.') });

		if (a?.password_set)
			f.check('clear_password', '', false, _('Remove the saved password'), { show: (v) => own('password', v) && !v.password });

		f.input('display_name', _('Display Name'), a?.display_name || '');
		const tr0 = a?.transport || cat.transports[0];

		f.radios('transport', _('Transport'), tr0, cat.transports.map((t) => [ t, t.toUpperCase() ]));
		/* codec "auto" (the default): the router picks the order by provider;
		 * the list below is the owner's own order when it is off */
		const auto0 = !a?.codec || a.codec[0] == 'auto';
		const off = a?.offer;
		const label = (id) => cat.codecs.find((c) => c.id == id)?.label || id;
		const prov = cat.providers.find((p) => p.id == off?.provider);
		const now = off?.auto && off.codecs?.length ? _('Now: %s').format(off.codecs.map(label).join(', ')) : null;
		/* providers with the same order share a sentence: "Jio and Airtel: ..." */
		const orders = [];

		cat.providers.forEach((p) => {
			const o = codecOrder(cat, p.codecs), g = orders.find((x) => x.o == o);

			g ? g.names.push(p.label) : orders.push({ o, names: [ p.label ] });
		});

		const byProvider = orders.map((g) => _('%s: %s.').format(g.names.length > 1 ? _('%s and %s').format(g.names.slice(0, -1).join(', '), g.names[g.names.length - 1]) : g.names[0], g.o));

		if (cat.auto.length) byProvider.push(_('Other providers: %s.').format(codecOrder(cat, cat.auto)));
		f.check('codec_auto', _('Codecs'), auto0,
			off?.auto && off.provider ? _('Automatic: %s (%s)').format(off.provider_label || prov?.label || off.provider, codecOrder(cat, prov?.codecs)) : _('Automatic (by provider)'), {
			toggle: true,
			help: byProvider.concat([ _('Codecs that are not installed are left out. The provider is known from the server name or from the ISP of the connection.'), now ]).filter(Boolean).join(' ') });
		/* a codec whose module the installed voice add-on lacks is still
		 * selectable but the router leaves it out of calls */
		const missing = _('not installed');
		f.order('codec', '', auto0 ? cat.default : a.codec,
			cat.codecs.map((c) => [ c.id, c.label, c.installed === false ? missing : null ]), {
			show: (v) => !v.codec_auto,
			help: _('Offered in this order on every call; the other side takes the first one it supports. Use the arrows to reorder. EVS and AMR are the VoLTE/IMS codecs (EVS and AMR-WB give HD voice through the Web Phone); µ-law and A-law work with every provider.'),
			validate: (v, all) => all.codec_auto || v.length ? null : _('Pick at least one codec.') });
		f.select('dtmf_mode', _('DTMF'), a?.dtmf_mode || cat.dtmf_modes[0], cat.dtmf_modes.map((d) => [ d, DTMF_TEXT[d] || d ]));
		f.fold(_('Advanced'));
		f.input('registrar_port', _('Registrar Port'), a?.registrar_port || '', { adv: true, placeholder: sipPort(tr0), validate: port });
		f.input('proxy', _('Proxy'), a?.proxy || '', { adv: true });
		f.input('proxy_port', _('Proxy Port'), a?.proxy_port || '', { adv: true, placeholder: sipPort(tr0), validate: port });
		f.input('outbound_proxy', _('Outbound Proxy'), a?.outbound_proxy || '', { adv: true });
		f.input('outbound_proxy_port', _('Outbound Proxy Port'), a?.outbound_proxy_port || '', { adv: true, placeholder: sipPort(tr0), validate: port });
		f.input('domain', _('Domain'), a?.domain || '', { adv: true, placeholder: _('Same as Registrar') });
		f.radios('ip_version', _('IP Version'), a?.ip_version || 'auto', cat.ip_versions.map((v) => [ v, IPV_TEXT[v] || v ]), { adv: true,
			help: _('Automatic uses IPv6 when the registrar (or outbound proxy) is an IPv6 address or a name with only IPv6 addresses.') });
		const ex = cat.expiry;
		f.input('expiry', _('Registration Expiry'), a?.expiry || ex.default, { adv: true, placeholder: ex.default, helpPopover: true, help: _('Seconds.'),
			validate: (v) => !v || (/^\d+$/.test(v) && +v >= ex.min && +v <= ex.max) ? null : _('%d-%d seconds.').format(ex.min, ex.max) });

		lockable = cat.account_fields.filter((k) => f.rows.some((r) => r.key == k)).concat('codec_auto');
		const init = f.values();

		dom.content(root, set.editor({
			title: a ? (a.display_name || userText(a) || _('Account %s').format(a.instance || a.id)) : _('Add SIP Account'),
			creating: !a,
			note: a?.source == 'tr069' ? _('Provisioned by your provider over TR-069 (account %s). Fields owned by TR-069 are read-only; the codecs and DTMF are yours to set.').format(a.id) : null,
			form: f,
			back: back,
			saved: back,
			save: (v) => {
				const args = { id: a?.id };
				let n = 0;

				/* the codec value: [ 'auto' ] or the owner's list */
				const cv = (x) => x.codec_auto ? [ 'auto' ] : x.codec;

				lockable.forEach((k) => {
					if (k == 'password' || k == 'codec_auto' || !own(k, v) || (k == 'codec' ? same(cv(v), cv(init)) : same(v[k], init[k]))) return;

					args[k] = k == 'codec' ? cv(v) : /port$|^expiry$/.test(k) ? num(v[k]) : v[k];
					n++;
				});

				if (v.password && own('password', v)) { args.password = v.password; n++; }
				if (v.clear_password && !v.password) { args.clear_password = true; n++; }
				if (v.source != src0 || !a) { args.source = v.source; n++; }

				if (!n) return;

				return callAccount(args).then(check(f)).then((r) => { staged[a?.id || 'new'] = true; pending.set(true); return r; });
			},
			remove: a ? () => callDelAccount({ id: a.id }).then(check(f)).then(() => { staged[a.id] = true; pending.set(true); }) : null,
			removeLabel: _('Remove Account'),
			removeText: a?.source == 'tr069' ? _('Remove account %s? Your provider\'s ACS may create it again.').format(a.id) : _('Remove account %s?').format(a?.id)
		}));

		lock();
	},

	/* the voice add-on: release images carry no Asterisk, and a firmware
	   update removes an installed add-on, so this shows whenever it is missing */
	addon(st) {
		const ad = st.addon;

		if (!ad?.available || !ad.needed)
			return '';

		const PHASE = { starting: _('Starting…'), downloading: _('Downloading…'), verifying: _('Checking the download…'),
			installing: _('Installing…'), restarting: _('Starting the phone service…') };
		const msg = E('span', { 'class': 'u-ebar-msg' });
		const btn = E('button', { 'type': 'button', 'class': 'btn cbi-button-positive' }, [ _('Install voice add-on (about 7 MB)') ]);
		/* true while the installer runs */
		const show = (a) => {
			if (a.busy && PHASE[a.state]) {
				btn.disabled = true;
				msg.className = 'u-ebar-msg';
				dom.content(msg, [ PHASE[a.state], a.detail ? ` ${a.detail}` : '' ]);
				return true;
			}
			btn.disabled = false;
			if (a.state == 'error') {
				msg.className = 'u-ebar-msg u-bad';
				dom.content(msg, _('The add-on was not installed: %s').format(a.detail || _('unknown error')));
			}
			return false;
		};
		/* until the page goes, or is drawn again with a loop of its own */
		const here = net.here();
		let seen = false;
		const poll = () => (seen ||= btn.isConnected) != btn.isConnected || !here() ? null : callStatus().then((s) => {
			if (!here())
				return;
			if (show(s.addon || {}))
				return window.setTimeout(poll, 2000);
			if (!s.addon?.needed)
				window.location.reload();
		}, () => window.setTimeout(poll, 4000));

		btn.addEventListener('click', () => {
			btn.disabled = true;
			msg.className = 'u-ebar-msg';
			dom.content(msg, PHASE.starting);
			callAddon().then((r) => {
				if (r?.error)
					return show({ state: 'error', detail: r.error });
				window.setTimeout(poll, 1000);
			}, (e) => show({ state: 'error', detail: e.message }));
		});

		if (show(ad))
			window.setTimeout(poll, 2000);

		return E('div', { 'class': 'u-sinfo warn', 'data-state': 'addon' }, [ data.icon('download'), E('div', {}, [
			E('strong', {}, [ _('Calls need the voice add-on.') ]), ' ',
			_('Asterisk, the phone software, is not part of the firmware image. The router downloads the add-on of this release from GitHub, checks it and installs it. A firmware update removes it: install it again afterwards.'),
			E('div', { 'class': 'u-sacts' }, [ btn, msg ])
		]) ]);
	},

	/* the g2425g-voice service: state line and the Enable switch (staged like the rest) */
	service(st) {
		const sv = st.service;
		const missing = sv.firmware_missing || [];
		const f = new set.Form();
		let state, icon, cls;

		if (missing.length) {
			state = [ E('strong', {}, [ _('Phone service: Firmware missing.') ]), ' ',
				_('The voice chip needs %s, extracted from the stock firmware.').format(missing.join(', ')), ' ',
				E('a', { 'href': FWDOC, 'target': '_blank', 'rel': 'noreferrer' }, [ _('How to extract it') ]) ];
			icon = 'triangle-alert'; cls = ' warn';
		}
		else if (sv.running) {
			state = [ E('strong', {}, [ _('Phone service: Running') ]) ];
			icon = 'circle-check'; cls = '';
		}
		else {
			state = [ E('strong', {}, [ _('Phone service: Stopped') ]), sv.enabled && sv.detail ? ` (${sv.detail})` : '' ];
			icon = 'info'; cls = sv.enabled ? ' warn' : '';
		}

		f.check('enabled', _('Enable'), !!sv.enabled, _('Run the phone service, now and at boot'));

		/* the interface SIP accounts register through: the internet (wan),
		 * or the provider's separate voice connection (a VLAN interface) */
		const vo = st.voice || {};
		const ifs = (vo.interfaces || []).slice();

		if (vo.wan_interface && !ifs.some((i) => i.name == vo.wan_interface))
			ifs.unshift({ name: vo.wan_interface, missing: true });
		if (ifs.length)
			f.select('wan_interface', _('SIP Interface'), vo.wan_interface || 'wan', ifs.map((i) => [ i.name,
				i.missing ? _('%s (missing)').format(i.name) :
				`${i.name} (${[ i.proto, i.up ? null : _('down'), i.ipv4 ? 'IPv4' : null, i.ipv6 ? 'IPv6' : null ].filter(Boolean).join(', ')})` ]),
				{ help: _('Accounts register through this interface: the internet connection, or your provider\'s separate voice connection (for example its VoIP VLAN). IPv6 accounts use its IPv6 address.') });

		const init = f.values();

		return [
			this.addon(st),
			E('div', { 'class': `u-sinfo${cls}`, 'data-state': missing.length ? 'firmware' : sv.running ? 'running' : 'stopped' }, [ data.icon(icon), E('span', {}, state) ]),
			E('details', { 'class': 'u-hw-details' }, [ E('summary', {}, [ _('Phone service controls') ]),
				...card(f, (v) => {
					const n = (v.enabled != init.enabled ? 1 : 0) + (v.wan_interface != null && v.wan_interface != init.wan_interface ? 1 : 0);

					return Promise.resolve(v.wan_interface != null && v.wan_interface != init.wan_interface ? callVoice({ wan_interface: v.wan_interface }).then(check(f)) : null)
						.then(() => v.enabled != init.enabled ? callService({ enabled: v.enabled }).then(check(f)) : null)
						.then(() => n);
				}) ])
		];
	},

	/* the Web Phone page's login: { ok, username, password, host, port,
	 * extension, line_extension, ws_path } or { ok: false, error } */
	webLogin: () => callWebLogin().then((r) => r?.ok ? Object.assign({ ws_path: FALLBACK.catalog.webphone.ws_path }, r) : r),

	/*
	 * Web phone: browsers on the LAN as a phone extension (the Web Phone
	 * page). Asterisk serves it over a secure websocket on the LAN address
	 * with the web interface's certificate; media is DTLS-SRTP, so the
	 * voice add-on must have res_srtp.
	 */
	webphone(st) {
		const wp = st.webphone || {};
		const cat = catalog(st);
		const w = cat.webphone;
		const f = new set.Form();
		/* the router's rules (validate_webphone); that the two numbers
		 * differ is left to it */
		const num = numberCheck(cat.number_re);
		const ext = (v) => num(v) || (w.test_extensions.indexOf(v) >= 0 ? _('%s is a test number (echo test or test tone).').format(v) : null);
		const port = (v) => /^[0-9]{1,5}$/.test(v) && +v >= 1 && +v <= 65535 && w.port_reserved.indexOf(String(+v)) < 0 ? null :
			_('A port number, 1-65535, other than %s.').format(w.port_reserved.join(', '));
		let state, icon = 'info', cls = '';

		if (!wp.srtp) {
			state = _('The installed voice add-on has no secure media (SRTP), which browsers require. Install the voice add-on of this firmware\'s release to use the web phone.');
			icon = 'triangle-alert'; cls = ' warn';
		}
		else if (wp.active)
			state = [ _('On. Open the Web Phone page on any computer on your network to make and take calls.'), ' ',
				E('a', { 'href': L.url('admin/webphone') }, [ _('Open the Web Phone') ]) ];
		else if (wp.enabled)
			state = st.service?.running ? _('Enabled, but the phone service has not started it yet. Apply any staged change, or restart the phone service.')
				: _('Enabled. It starts with the phone service.');
		else
			state = _('Off. When on, a browser on your network becomes a phone: calls out through your SIP account, and it rings with the phone port.');

		f.check('enabled', _('Enable'), !!wp.enabled, _('Let browsers on the LAN use the phone service'));
		f.input('extension', _('Web Phone Number'), wp.extension || w.defaults.extension, { validate: ext, help: _('The extension the web phone has on the router. Dial it from the phone port to ring every open Web Phone page.') });
		f.input('line_extension', _('Phone Port Number'), wp.line_extension || w.defaults.line_extension, { validate: ext, help: _('Dial this from the web phone to ring the phone port.') });
		f.input('port', _('Secure Port'), String(wp.port || w.defaults.port), { validate: port,
			help: _('The web phone connects to this port on the router (HTTPS, with the web interface\'s certificate).') });
		if (wp.password_set)
			f.check('regenerate_password', _('Password'), false, _('Make a new one (open Web Phone pages reconnect)'));

		const init = f.values();

		return [
			E('div', { 'class': `u-sinfo${cls}` }, [ data.icon(icon), E('span', {}, [].concat(state)) ]),
			...card(f, (v) => {
				const req = {};

				[ 'extension', 'line_extension', 'port' ].forEach((k) => { if (!same(v[k], init[k])) req[k] = v[k]; });
				/* a boolean: rpcd rejects a call whose argument type differs
				 * from the method's (set_webphone declares enabled: false) */
				if (v.enabled != init.enabled) req.enabled = !!v.enabled;
				if (v.regenerate_password) req.regenerate_password = true;

				const n = Object.keys(req).length;

				return n ? callWebphone(req).then(check(f)).then(() => n) : 0;
			})
		];
	},

	/* line: tone region and caller ID of the phone port */
	line(st) {
		const cat = catalog(st);
		const ln = (st.lines || [])[0] || { id: cat.default_line };
		const f = new set.Form();
		const cur = st.voice.region || cat.tone_default;
		const regions = regionList(st);
		const num = numberCheck(cat.callerid_re);

		/* the Asterisk channel (ln.device) as the router names it */
		f.text(_('Port'), ln.device ? `${_('Phone port')} 1 · ${ln.device}` : `${_('Phone port')} 1`);
		f.select('region', _('Tone Region'), cur, regions.length ? regions : [ [ cur, cur ] ], { help: _('Dial tone, ringback and busy tones of this country.') });
		f.input('callerid_name', _('Caller ID Name'), ln.callerid_name || '', { help: _('Sent with outgoing calls where the provider allows it.') });
		f.input('callerid_number', _('Caller ID Number'), ln.callerid_number || '', { validate: (v) => v ? num(v) : null });
		f.select('outgoing_account', _('Outgoing Account'), ln.outgoing_account || '', [ [ '', _('First enabled account') ] ].concat((st.accounts || []).map((a) => [ a.id, a.display_name || userText(a) || a.id ])));

		const init = f.values();

		return card(f, (v) => {
			const line = { id: ln.id };
			let n = 0;

			[ 'callerid_name', 'callerid_number', 'outgoing_account' ].forEach((k) => { if (!same(v[k], init[k])) { line[k] = v[k]; n++; } });

			return Promise.resolve(v.region != init.region ? callVoice({ region: v.region }).then(check(f)) : null)
				.then(() => n ? callLine(line).then(check(f)) : null)
				.then(() => n + (v.region != init.region ? 1 : 0));
		});
	},

	/* { calls, missed, seen, enabled, ... } or null (no call log on the router);
	 * without a limit, as many as the router keeps */
	calls: (limit) => set.quiet(callCalls(limit ? { limit } : {}), null).then((r) => r?.ok ? r : null),
	callsSeen: () => callCallsSeen(),

	/* one call: [ icon, text ] for its direction and outcome */
	callKind(c) {
		const icon = data.callIcon(c);

		if (c.direction == 'in')
			return [ icon, c.answered ? _('Incoming') : _('Missed') ];
		if (c.direction == 'internal')
			return [ icon, _('Internal') ];

		return [ icon, c.answered ? _('Outgoing') : `${_('Outgoing')} · ${OUTCOME[c.status] || c.status}` ];
	},

	/*
	 * Call log: calls on the phone port, the web phone and the LAN
	 * softphone, newest first (as many as the router keeps). Missed
	 * calls newer than the last visit are marked New, then marked seen on
	 * the router (onseen() is told). Export saves the list as CSV; Clear
	 * deletes it on the router (memory and flash copy).
	 */
	callLog(st, onseen) {
		const cl = st.call_log || {};
		const node = E('div', { 'class': 'u-calls' });
		const acc = (id) => {
			const a = (st.accounts || []).filter((x) => x.id == id)[0];

			return id ? (a ? a.display_name || userText(a) || a.id : id) : '-';
		};
		const seen0 = cl.seen || 0;
		let show = 'all', list = [];

		const csv = () => {
			const q = (v) => /[",\n]/.test(String(v ?? '')) ? `"${String(v).replace(/"/g, '""')}"` : String(v ?? '');
			const rows = [ [ 'time', 'direction', 'status', 'number', 'name', 'duration_s', 'account', 'phone' ] ].concat(list.map((c) => [
				new Date(c.time * 1000).toISOString(), c.direction, c.status, c.number, c.name, c.duration, c.account || '', c.device || '' ]));
			const url = URL.createObjectURL(new Blob([ rows.map((r) => r.map(q).join(',')).join('\r\n') + '\r\n' ], { type: 'text/csv' }));
			const d = new Date(), day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
			const a = E('a', { 'href': url, 'download': `call-log-${day}.csv` });

			document.body.appendChild(a);
			a.click();
			a.remove();
			window.setTimeout(() => URL.revokeObjectURL(url), 1000);
		};

		const clear = () => ui.showModal(_('Clear Call Log'), [
			E('p', {}, [ _('Delete every call in the log, on the router and in its saved copy? This cannot be undone.') ]),
			E('div', { 'class': 'right' }, [
				E('button', { 'class': 'btn', 'click': ui.hideModal }, [ _('Cancel') ]), ' ',
				E('button', { 'class': 'btn cbi-button-negative important', 'click': () => {
					ui.hideModal();
					callCallsClear().then(() => load(), (e) => ui.addNotification(null, E('p', {}, [ e.message ]), 'danger'));
				} }, [ _('Clear') ])
			])
		]);

		const draw = () => {
			const rows = list.filter((c) => show == 'all' || (show == 'missed' ? c.status == 'missed' : c.direction == show));
			const fresh = list.filter((c) => c.status == 'missed' && c.time > seen0).length;

			dom.content(node, [
				fresh ? E('div', { 'class': 'u-sinfo warn' }, [ data.icon(data.CALL_DIR.missed), E('span', {}, [ fresh == 1 ? _('1 missed call since your last visit.') :
					_('%d missed calls since your last visit.').format(fresh) ]) ]) : '',
				list.length ? cui.cap([ { id: 'all', label: _('All') }, { id: 'missed', label: _('Missed') }, { id: 'in', label: _('Incoming') }, { id: 'out', label: _('Outgoing') } ],
					show, (id) => { show = id; draw(); }) : '',
				set.table([
					[ _('Call'), (c) => {
						const [ icon, text ] = this.callKind(c);

						return E('span', { 'class': `u-call${c.status == 'missed' ? ' u-bad' : ''}` }, [ data.icon(icon), text,
							c.status == 'missed' && c.time > seen0 ? cui.chip(_('New'), 'bad') : '' ]);
					} ],
					[ _('Number'), (c) => E('span', { 'class': 'u-two' }, [ E('strong', { 'class': 'u-mono' }, [ c.number || _('Unknown') ]), c.name ? E('small', {}, [ c.name ]) : '' ]) ],
					[ _('Time'), (c) => E('span', { 'title': new Date(c.time * 1000).toLocaleString() }, [ data.fmtDateTime(c.time) ]) ],
					[ _('Duration'), (c) => c.answered ? data.fmtCallDur(c.duration) : '-' ],
					[ _('Account'), (c) => acc(c.account) ],
					[ _('Phone'), (c) => c.device ? data.phoneLabel(c.device) : '-' ]
				], rows, null, list.length ? _('No calls of this kind.') : _('No calls yet.')),
				set.links([
					[ _('Refresh'), () => load() ],
					list.length ? [ _('Export CSV'), csv ] : null,
					list.length ? [ _('Clear Log'), clear ] : null
				])
			]);
		};

		const load = () => set.quiet(callCalls({}), null).then((r) => {
			if (!r?.ok) {
				dom.content(node, set.info(r?.error || _('The call log is not available.')));
				return;
			}
			list = r.calls || [];
			draw();
			if (r.missed > 0)
				callCallsSeen().then(() => onseen?.(), () => null);
		});

		/* call_log settings, staged and applied like the rest of the page */
		const f = new set.Form();

		f.check('call_log', _('Call Log'), cl.enabled !== false, _('Keep a record of calls'));
		f.check('call_log_keep', _('Keep After Restart'), cl.keep !== false, _('Also save it on the router\'s flash (at most hourly, only when a call came in or went out)'),
			{ show: (v) => v.call_log });

		const init = f.values();
		const settings = E('details', { 'class': 'u-hw-details' }, [ E('summary', {}, [ _('Call log settings') ]), ...card(f, (v) => {
			const req = {};

			if (v.call_log != init.call_log) req.call_log = !!v.call_log;
			if (v.call_log && v.call_log_keep != init.call_log_keep) req.call_log_keep = !!v.call_log_keep;

			const n = Object.keys(req).length;

			return n ? callVoice(req).then(check(f)).then(() => n) : 0;
		}) ]);

		if (cl.enabled === false)
			dom.content(node, set.info(_('The call log is off: calls are not recorded. Turning it off deleted what was recorded.')));
		else {
			dom.content(node, E('div', { 'class': 'u-sempty' }, [ _('Loading…') ]));
			load();
		}

		return [
			cl.enabled !== false && cl.available === false && st.voice?.asterisk?.installed ?
				E('div', { 'class': 'u-sinfo warn' }, [ data.icon('triangle-alert'), E('span', {}, [
					_('The installed voice add-on cannot record calls (it is older than the call log). Install the voice add-on of this release again to record them.') ]) ]) : '',
			node,
			E('p', { 'class': 'u-muted' }, [ _('Calls on the phone port, the Web Phone and the LAN softphone. Only this router keeps the log; it is not sent anywhere.') ]),
			settings
		];
	},

	/*
	 * Settings > Management: TR-069 on/off and what it may change, the ACS,
	 * periodic inform and the connection-request credentials. Only changed
	 * fields are sent; passwords are write-only (the router only says
	 * whether one is set). Firmware from the ISP is always ignored.
	 */
	management(st) {
		const c = st.cwmp;
		const r = cwmpRules(c);
		const f = new set.Form();
		const mode0 = c.mode || 'off';
		const on = (v) => v.enabled;
		/* the providers whose ACS the firmware knows and that ask for a user
		 * name and password (the others are set up in the setup wizard) */
		const info = c.preset_info || {};
		const known = Object.keys(info).filter((k) => info[k].login == 'user');
		const preset0 = known.includes(c.preset) ? c.preset : '';
		const own = (v) => on(v) && !v.provider;
		/* the login in this router's own stock firmware: nothing to type */
		const stock = (v) => !!info[v.provider]?.stock;
		const typed = (v) => on(v) && (!v.provider || !stock(v) || !!v.other);

		f.check('enabled', _('TR-069 (CWMP)'), mode0 != 'off', _('Let your provider\'s management server (ACS) set up this router'), { toggle: true,
			help: _('Off: nothing runs and nothing listens. Settings already taken from the provider stay as they are.') });
		f.select('policy', _('Take From the Provider'), mode0 == 'off' ? 'provision' : mode0,
			Object.keys(POLICY_TEXT).filter((m) => r.modes.indexOf(m) >= 0).map((m) => [ m, POLICY_TEXT[m] ]), { show: on,
			help: _('Recommended: the phone (SIP) accounts, the Internet connection (PPPoE or DHCP, VLAN and priority), IPTV (multicast VLAN, IGMP proxy) and the provider\'s own management login are applied, its ping and traceroute tests run, and it can read the fibre\'s health. A reboot, factory reset or firmware update is answered as done and not done. Everything else the provider sends (passwords, WiFi, port forwards) is recorded below and not applied, and the provider is told it was accepted.') });
		f.check('apply_all', _('Apply All ISP-Pushed Settings'), !!c.apply_all, _('Also apply the other settings that exist on this router'), {
			show: (v) => on(v) && v.policy == 'provision',
			help: _('Off by default. On: WiFi names and passwords and NTP servers the provider sends are applied too. Settings without an equivalent here (passwords of the provider\'s own web interface, port forwards, LAN) stay recorded only.') });
		f.text(_('Firmware Updates From the ISP'), E('span', {}, [ data.icon('lock'), ' ', _('Always ignored') ]), {
			help: _('A firmware update from the provider is recorded and never downloaded or installed, whatever the settings above say. In the recommended mode the provider is told it was installed; the same push again within %d hours is answered as denied, so its update campaign cannot loop.').format(r.push_window_h) });
		f.text('', E('div', { 'class': 'u-sinfo warn' }, [ data.icon('triangle-alert'), E('span', {}, [
			_('Everything lets your provider change any setting, reboot or reset this router.') ]) ]), { show: (v) => on(v) && v.policy == 'full' });

		f.head(_('Management Server (ACS)'), { show: on });
		if (known.length) {
			f.select('provider', _('Provider'), preset0, known.map((k) => [ k, info[k].label || k ]).concat([ [ '', _('Other') ] ]), { show: on,
				help: _('A provider in this list needs no server address. It can read this router and set up the phone; the Internet settings it sends are recorded and not applied.') });
			f.text(_('Login'), _('From this router\'s original firmware'), { show: (v) => on(v) && stock(v) && !v.other });
			f.check('other', _('Other Login'), false, _('Use a different user name and password'), { show: (v) => on(v) && stock(v) });
		}
		f.input('url', _('ACS URL'), '', { show: own, placeholder: c.acs?.host && !preset0 ? _('Set (%s); leave empty to keep').format(c.acs.host) : 'https://acs.provider.example/',
			validate: (v) => (v ? r.urlOk(v) : !preset0) ? null : _('An http:// or https:// URL.') });
		/* a provider picked now needs both; one that is set keeps its login */
		const need = (msg) => (v, vals) => v || !vals?.provider || (vals.provider == preset0 && !vals.username && !vals.password) ? null : msg;
		f.input('username', _('ACS User'), '', { show: typed, placeholder: c.acs?.username_set ? KEEP : _('Not set'),
			help: known.length ? _('For a provider in the list: from the TR-069 page or a configuration backup of the box it gave you.') : null,
			validate: need(_('Enter the user name.')) });
		f.input('password', _('ACS Password'), '', { show: typed, password: true, placeholder: c.acs?.password_set ? KEEP : _('Not set'),
			validate: need(_('Enter the password.')) });
		f.check('periodic_enable', _('Periodic Inform'), c.acs?.periodic_enable !== false, _('Contact the ACS regularly'), { show: on });
		const ival = String(c.acs?.periodic_interval || r.inform.default);
		const pmax = r.inform.max;
		const pmin = (v) => r.periodicMin(v.policy);
		f.input('periodic_interval', _('Inform Interval'), ival, { show: (v) => on(v) && v.periodic_enable,
			help: _('Seconds between two contacts.'),
			validate: (v, vals) => same(v, ival) || (/^\d+$/.test(v) && +v >= pmin(vals) && +v <= pmax) ? null : _('%d-%d seconds.').format(pmin(vals), pmax) });

		f.head(_('Connection Request'), { show: on });
		f.input('cr_username', _('User'), '', { show: on, placeholder: c.connreq?.username_set ? KEEP : _('Generated on first start') });
		f.input('cr_password', _('Password'), '', { show: on, password: true, placeholder: c.connreq?.password_set ? KEEP : _('Generated on first start'),
			help: _('What the provider uses to ask this router to call in. Port %d, open on the WAN only while TR-069 is on.').format(c.connreq?.port || r.connreq_port.default) });

		const init = f.values();
		const keys = { url: 'url', username: 'username', password: 'password', periodic_enable: 'periodic_enable', periodic_interval: 'periodic_interval',
			cr_username: 'cr_username', cr_password: 'cr_password', mode: 'policy', apply_all: 'apply_all' };

		return card(f, (v) => {
			const mode = v.enabled ? v.policy : 'off';
			const acs = {};
			const login = typed(v) && !!(v.username || v.password);
			/* the provider's address and rules, with the login typed in or
			 * (none given) the original firmware's */
			const preset = v.enabled && v.provider && (v.provider != preset0 || login);
			let n = preset ? 1 : 0;

			if (v.enabled) {
				[ 'url', 'username', 'password', 'cr_username', 'cr_password' ].forEach((k) => {
					if (v[k] && !(v.provider && [ 'url', 'username', 'password' ].includes(k))) { acs[k] = v[k]; n++; }
				});
				if (!same(v.periodic_interval, init.periodic_interval)) { acs.periodic_interval = +v.periodic_interval; n++; }
				if (v.periodic_enable != init.periodic_enable) { acs.periodic_enable = v.periodic_enable; n++; }
			}

			const all = mode == 'provision' && v.apply_all != !!c.apply_all;
			/* a preset stages its own mode: the one picked here goes after it */
			const m = mode != mode0 || all || (preset && mode != 'provision');

			return Promise.resolve(preset ? callAcsPreset(Object.assign({ preset: v.provider }, login ? { username: v.username, password: v.password } : {})).then(check(f, keys)) : null)
				.then(() => m ? callMode(Object.assign({ mode }, all ? { apply_all: v.apply_all } : {})).then(check(f, keys)) : null)
				.then(() => Object.keys(acs).length ? callAcs({ ...acs, mode }).then(check(f, keys)) : null)
				.then(() => n + (m ? 1 : 0));
		});
	},

	/* the TR-069 client's state and the last session */
	session(st) {
		const c = st.cwmp;
		const li = c.last_inform;
		const lp = c.last_provisioning;
		const f = new set.Form();
		const when = (t) => t ? new Date(t * 1000).toLocaleString() : '-';

		f.text(_('Client'), set.status(c.running, c.running ? _('Running') : _('Not running')));
		f.text(_('ACS Host'), c.acs?.host || c.acs?.dhcp_host || '-');
		f.text(_('Last Session'), li ? [ when(li.time), li.stage, li.result, li.retry_count ? _('%d retries').format(li.retry_count) : '' ].filter(Boolean).join(' · ') : _('Never'));
		f.text(_('Last Phone Change'), lp ? _('%s: %d parameter(s)').format(when(lp.time), lp.count || 0) : _('None'));
		f.text(_('Refused Requests'), c.last_rejected ? _('%d (last: %s, fault %s)').format(c.rejected, c.last_rejected.method, c.last_rejected.fault) : String(c.rejected || 0));
		f.refresh();

		return f.node;
	},

	/*
	 * What the ISP pushed and what became of it: counts per category (the
	 * persistent summary, no values) and the newest entries of the log in
	 * RAM (values of non-secret parameters only).
	 */
	record(st) {
		const p = st.cwmp?.pushed || {};
		const sm = p.summary;
		const log = (p.log || []).slice().reverse();
		const when = (t) => t ? new Date(t * 1000).toLocaleString() : '-';
		const counts = Object.entries(sm?.counts || {}).map(([ k, a ]) => ({ cat: k, a }));
		const total = (a, ...ks) => ks.reduce((n, k) => n + (a[k] || 0), 0);
		const fw = (sm?.firmware || []).slice().reverse();

		if (!sm && !log.length)
			return E('div', { 'class': 'u-sempty' }, [ _('Nothing pushed by the provider yet.') ]);

		return E('div', {}, [
			sm ? E('p', { 'class': 'u-muted' }, [ _('Last update %s, %d session(s). Kept across reboots without any values.').format(when(sm.updated), sm.sessions || 0) ]) : '',
			set.table([
				[ _('Category'), (r) => CATS[r.cat] || r.cat ],
				[ _('Applied'), (r) => String(total(r.a, 'applied')) ],
				[ _('Recorded'), (r) => String(total(r.a, 'recorded')) ],
				[ _('Ignored'), (r) => String(total(r.a, 'ignored', 'kept', 'invalid', 'refused')) ]
			], counts.sort((x, y) => x.cat < y.cat ? -1 : 1), null, _('No counts yet.')),
			fw.length ? E('div', { 'class': 'u-fhead' }, [ _('Firmware Pushes (ignored)') ]) : '',
			fw.length ? set.table([
				[ _('Time'), (r) => when(r.t) ],
				[ _('Type'), (r) => r.file_type || '-' ],
				[ _('Server'), (r) => r.host || '-' ],
				[ _('Size'), (r) => r.size ? data.fmtBytes(+r.size) : '-' ]
			], fw) : '',
			E('div', { 'class': 'u-fhead' }, [ _('Latest Pushed Settings') ]),
			E('p', { 'class': 'u-muted' }, [ _('Kept in memory until the next restart. Passwords and keys are never shown.') ]),
			set.table([
				[ _('Time'), (r) => when(r.t) ],
				[ _('Request'), (r) => r.rpc || '-' ],
				[ _('Setting'), (r) => E('span', { 'class': 'u-two' }, [ E('span', { 'class': 'u-mono', 'style': 'word-break:break-all' }, [ r.name || r.file_type || '-' ]), r.note ? E('small', {}, [ r.note ]) : '' ]) ],
				[ _('Category'), (r) => CATS[r.cat] || r.cat || '-' ],
				[ _('Value'), (r) => r.value != null ? E('span', { 'class': 'u-mono' }, [ r.value ]) : '-' ],
				[ _('Result'), (r) => cui.chip(ACTIONS[r.action] || r.action, r.action == 'applied' ? '' : 'off') ]
			], log.slice(0, 100), null, _('The log in memory is empty (it starts again after a restart).'))
		]);
	},

	/* TR-069 provisioning: mode, ACS, connection request, identity, status */
	cwmp(st) {
		const c = st.cwmp;
		const r = cwmpRules(c);
		const f = new set.Form();
		const li = c.last_inform;
		const rj = c.last_rejected;
		const inform = E('button', { 'type': 'button', 'class': 'btn', 'disabled': c.running ? null : '',
			'title': c.running ? null : _('The TR-069 client is not running (mode Off or no ACS URL).') }, [ _('Inform Now') ]);
		const imsg = E('span', { 'class': 'u-ebar-msg' });

		const sendInform = () => {
			ui.hideModal();
			inform.disabled = true;
			callInform().then((r) => {
				dom.content(imsg, r?.ok ? _('Inform requested.') : (r?.error || _('The client did not accept the request.')));
				imsg.className = `u-ebar-msg ${r?.ok ? 'u-ok' : 'u-bad'}`;
			}).catch((error) => {
				dom.content(imsg, error.message);
				imsg.className = 'u-ebar-msg u-bad';
			}).finally(() => { inform.disabled = !c.running; });
		};
		inform.addEventListener('click', () => ui.showModal(_('Send a provisioning Inform?'), [
			E('p', {}, [ _('This asks the TR-069 client to contact the configured provisioning service immediately.') ]),
			E('div', { 'class': 'button-row' }, [
				E('button', { 'type': 'button', 'class': 'btn', 'click': ui.hideModal }, [ _('Cancel') ]),
				E('button', { 'type': 'button', 'class': 'btn primary', 'click': sendInform }, [ _('Send Inform') ])
			])
		]));

		f.head(_('Status'));
		f.text(_('Client'), set.status(c.running, c.running ? _('Running') : _('Not running')));
		f.text(_('ACS Host'), c.acs?.host || c.acs?.dhcp_host || '-');
		f.text(_('Last Inform'), li ? [ li.time ? new Date(li.time * 1000).toLocaleString() : '-', li.stage, li.result, li.retry_count ? _('%d retries').format(li.retry_count) : '' ].filter(Boolean).join(' · ') : _('Never'));
		f.text(_('Rejected Requests'), rj ? _('%d (last: %s, fault %s)').format(c.rejected, rj.method, rj.fault) : String(c.rejected || 0),
			{ help: _('Requests from the ACS that this mode does not allow, e.g. Reboot or Download in Voice only.') });
		f.head(_('Provisioning actions'));
		f.text('', E('div', { 'class': 'u-sacts' }, [ inform, imsg ]));

		f.head(_('Mode'));
		f.radios('mode', _('TR-069'), c.mode || 'off', r.modes.map((m) => [ m, MODE_TEXT[m] || m ]), { help: _('Off: nothing runs and nothing listens. Voice only: the provider may read the device and set up the phone service, nothing else. VoIP, Internet and IPTV: those settings are taken, everything else the provider sends is recorded (Settings > Management). Full: standard TR-069.') });
		f.text('', E('div', { 'class': 'u-sinfo warn' }, [ data.icon('triangle-alert'), E('span', {}, [
			_('Full lets your provider\'s ACS change any setting, reboot or reset this router. Configuration backup and restore stay blocked unless g2425g-cwmp.main.allow_config_transfer is set. Use it only if your provider needs more than the phone service.') ]) ]),
			{ show: (v) => v.mode == 'full' });
		f.text(_('Firmware Download'), E('span', {}, [ data.icon('lock'), ' ', _('Always blocked: a provider firmware image would not boot on this router.') ]));

		f.head(_('ACS'), { show: (v) => v.mode != 'off' });
		const on = (v) => v.mode != 'off';
		f.input('url', _('ACS URL'), '', { show: on, placeholder: c.acs?.host ? _('Set (%s); leave empty to keep').format(c.acs.host) : 'https://acs.provider.example/',
			validate: (v) => !v || r.urlOk(v) ? null : _('An http:// or https:// URL.') });
		f.input('username', _('ACS User'), '', { show: on, placeholder: c.acs?.username_set ? KEEP : _('Not set') });
		f.input('password', _('ACS Password'), '', { show: on, password: true, placeholder: c.acs?.password_set ? KEEP : _('Not set') });
		f.check('periodic_enable', _('Periodic Inform'), c.acs?.periodic_enable !== false, _('Contact the ACS regularly'), { show: on });
		/* the data model's bounds (cortex.voice status) for the mode picked
		 * above; an unchanged stored value is not sent, so not checked */
		const ival = String(c.acs?.periodic_interval || r.inform.default);
		const pmax = r.inform.max;
		const pfull = r.periodicMin('full'), pvoice = r.periodicMin('voice-only');
		const pmin = (vals) => r.periodicMin(vals?.mode ?? c.mode);
		f.input('periodic_interval', _('Inform Interval'), ival, { show: (v) => on(v) && v.periodic_enable,
			help: _('Seconds: %d-%d in Full, %d-%d in Voice only.').format(pfull, pmax, pvoice, pmax),
			validate: (v, vals) => same(v, ival) || (/^\d+$/.test(v) && +v >= pmin(vals) && +v <= pmax) ? null : _('%d-%d seconds in this mode.').format(pmin(vals), pmax) });

		f.head(_('Connection Request'), { show: on });
		const crp = r.connreq_port;
		f.input('cr_port', _('Port'), String(c.connreq?.port || crp.default), { show: on,
			validate: (v) => /^\d+$/.test(v) && +v >= crp.min && +v <= crp.max ? null : _('A port number, %d-%d.').format(crp.min, crp.max) });
		f.input('cr_username', _('User'), '', { show: on, placeholder: c.connreq?.username_set ? KEEP : _('Generated on first start') });
		f.input('cr_password', _('Password'), '', { show: on, password: true, placeholder: c.connreq?.password_set ? KEEP : _('Generated on first start') });

		f.head(_('Identity'), { show: on });
		f.radios('id_source', _('Identity'), c.identity?.source || r.identity_default, r.identity_sources.map((k) => [ k, ID_TEXT[k] || k ]), { show: on,
			help: _('What the router reports to the ACS. The factory record (vendor, model and serial from the flash) is what your provider knows from the original firmware.') });
		[ [ 'manufacturer', _('Manufacturer') ], [ 'oui', 'OUI' ], [ 'product_class', _('Product Class') ], [ 'serial_number', _('Serial Number') ], [ 'model_name', _('Model Name') ] ]
			.forEach(([ k, t ]) => f.input(`id_${k}`, t, '', { show: (v) => on(v) && v.id_source == 'manual', placeholder: _('Leave empty to keep') }));

		const init = f.values();
		const keys = { url: 'url', username: 'username', password: 'password', periodic_enable: 'periodic_enable', periodic_interval: 'periodic_interval',
			cr_port: 'cr_port', cr_username: 'cr_username', cr_password: 'cr_password', mode: 'mode' };

		[ 'source', 'manufacturer', 'oui', 'product_class', 'serial_number', 'model_name' ].forEach((k) => { keys[`identity.${k}`] = `id_${k}`; });

		return card(f, (v) => {
			const acs = {};
			const id = {};
			let n = 0;

			[ 'url', 'username', 'password', 'cr_username', 'cr_password' ].forEach((k) => { if (v[k] && on(v)) { acs[k] = v[k]; n++; } });
			[ 'periodic_interval', 'cr_port' ].forEach((k) => { if (on(v) && !same(v[k], init[k])) { acs[k] = +v[k]; n++; } });
			if (on(v) && v.periodic_enable != init.periodic_enable) { acs.periodic_enable = v.periodic_enable; n++; }
			if (on(v) && v.id_source != init.id_source) id.source = v.id_source;
			if (on(v) && v.id_source == 'manual')
				[ 'manufacturer', 'oui', 'product_class', 'serial_number', 'model_name' ].forEach((k) => { if (v[`id_${k}`]) id[k] = v[`id_${k}`]; });
			if (Object.keys(id).length) { acs.identity = id; n++; }

			const mode = v.mode != init.mode;

			return Promise.resolve(mode ? callMode({ mode: v.mode, allow_firmware_download: false }).then(check(f, keys)) : null)
				.then(() => n ? callAcs({ ...acs, mode: v.mode }).then(check(f, keys)) : null)
				.then(() => n + (mode ? 1 : 0));
		});
	}
});
