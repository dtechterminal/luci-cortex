'use strict';
'require baseclass';
'require dom';
'require rpc';
'require ui';
'require cortex.data as data';
'require cortex.set as set';

/*
 * Phone settings cards for Settings > Phone, on the rpcd object
 * cortex.voice (packages g2425g-voice and g2425g-cwmp; API in
 * notes/research/voice-tr069.md §7): SIP accounts with their registration
 * state, the line (tone region, caller ID), TR-069 provisioning and the
 * phone service itself (g2425g-voice: state and the Enable switch).
 *
 * Writes are staged in this browser's rpcd session, like LuCI form changes,
 * and applied with Save & Apply (rollback-protected). The API validates on
 * the router and answers with per-field errors, shown next to the field.
 * Passwords are write-only: the router only says whether one is set.
 * Only edited fields are sent, so an untouched field keeps its owner
 * (manual or TR-069). Licensed to the public under the Apache License 2.0.
 */

const ACC = { id: 1, enabled: 1, registrar: 1, registrar_port: 1, proxy: 1, proxy_port: 1, outbound_proxy: 1, outbound_proxy_port: 1, domain: 1,
	user: 1, auth_user: 1, password: 1, clear_password: 1, display_name: 1, transport: 1, expiry: 1, codec: 1, dtmf_mode: 1, line: 1,
	source: 1, sources: 1, keep_source: 1 };

const callStatus = rpc.declare({ object: 'cortex.voice', method: 'status', expect: { '': {} } });
const callMode = rpc.declare({ object: 'cortex.voice', method: 'set_mode', params: { mode: 1, allow_firmware_download: 1, voice_only_mgmt: 1 }, expect: { '': {} } });
const callAcs = rpc.declare({ object: 'cortex.voice', method: 'set_acs', params: { url: 1, username: 1, password: 1, periodic_enable: 1, periodic_interval: 1,
	cr_port: 1, cr_username: 1, cr_password: 1, identity: 1, mode: 1 }, expect: { '': {} } });
const callAccount = rpc.declare({ object: 'cortex.voice', method: 'set_account', params: ACC, expect: { '': {} } });
const callDelAccount = rpc.declare({ object: 'cortex.voice', method: 'del_account', params: { id: 1 }, expect: { '': {} } });
const callVoice = rpc.declare({ object: 'cortex.voice', method: 'set_voice', params: { region: 1 }, expect: { '': {} } });
const callLine = rpc.declare({ object: 'cortex.voice', method: 'set_line', params: { id: 1, callerid_name: 1, callerid_number: 1, outgoing_account: 1 }, expect: { '': {} } });
const callInform = rpc.declare({ object: 'cortex.voice', method: 'inform', expect: { '': {} } });
const callService = rpc.declare({ object: 'cortex.voice', method: 'set_service', params: { enabled: 1 }, expect: { '': {} } });
const callRevert = rpc.declare({ object: 'uci', method: 'revert', params: [ 'config' ] });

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

const CODECS = [ [ 'ulaw', 'G.711 µ-law' ], [ 'alaw', 'G.711 A-law' ], [ 'g722', 'G.722' ], [ 'g729', 'G.729' ], [ 'g726', 'G.726' ], [ 'gsm', 'GSM' ], [ 'ilbc', 'iLBC' ], [ 'opus', 'Opus' ] ];
const DTMF = [ [ 'rfc4733', _('RFC 4733 (RTP events)') ], [ 'inband', _('In-band audio') ], [ 'info', _('SIP INFO') ], [ 'auto', _('Automatic') ] ];
const REGIONS = { at: 'Austria', au: 'Australia', be: 'Belgium', bg: 'Bulgaria', br: 'Brazil', ch: 'Switzerland', cl: 'Chile', cn: 'China', cz: 'Czechia',
	de: 'Germany', dk: 'Denmark', ee: 'Estonia', es: 'Spain', fi: 'Finland', fr: 'France', gr: 'Greece', hu: 'Hungary', il: 'Israel', in: 'India', it: 'Italy',
	jp: 'Japan', lt: 'Lithuania', mx: 'Mexico', my: 'Malaysia', nl: 'Netherlands', no: 'Norway', nz: 'New Zealand', ph: 'Philippines', pl: 'Poland',
	pt: 'Portugal', ru: 'Russia', se: 'Sweden', sg: 'Singapore', th: 'Thailand', tw: 'Taiwan', uk: 'United Kingdom', us: 'United States',
	'us-old': 'United States (old)', ve: 'Venezuela', za: 'South Africa' };
const MODES = [ [ 'off', _('Off') ], [ 'voice-only', _('Voice only') ], [ 'full', _('Full') ] ];
const KEEP = _('Set; leave empty to keep');

const FWDOC = 'https://github.com/dtechterminal/g2425g-openwrt#phone-port-fxs';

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

function regText(r) {
	if (r == null) return [ false, _('Unknown (phone service not running)') ];
	if (r.state == 'registered') return [ true, r.server ? _('Registered with %s').format(r.server) : _('Registered') ];
	if (r.state == 'none') return [ false, _('Not registered') ];

	return [ false, r.state.charAt(0).toUpperCase() + r.state.slice(1) ];
}

function srcChip(s) {
	return set.chip(s == 'tr069' ? 'TR-069' : _('Manual'), s == 'tr069' ? '' : 'off');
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
	status: () => set.quiet(callStatus(), null).then((r) => r && r.voice ? r : null),

	/* tone regions, and the two settings the setup wizard stages in this session */
	REGIONS: REGIONS,
	setService: (enabled) => callService({ enabled: !!enabled }),
	setRegion: (region) => callVoice({ region: region }),

	/* Apply / Discard bar for phone changes staged in this session */
	bar() {
		const node = E('div');
		const draw = () => dom.content(node, pending.get() ? E('div', { 'class': 'u-sinfo warn u-vbar' }, [
			data.icon('triangle-alert'),
			E('span', {}, [ _('Phone settings are staged but not applied yet. They are not listed under Unsaved Changes; apply or discard them here.') ]),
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
				[ _('Account'), (a) => E('span', { 'class': 'u-two' }, [ E('strong', {}, [ a.display_name || a.user || _('Account %s').format(a.instance || a.id) ]), E('small', {}, [ a.id ]) ]) ],
				[ _('Registrar'), (a) => a.registrar ? `${a.registrar}${a.registrar_port ? `:${a.registrar_port}` : ''}` : '-' ],
				[ _('User'), (a) => a.user || '-' ],
				[ _('Source'), (a) => srcChip(a.source) ],
				[ _('Registration'), (a) => { const [ ok, t ] = a.enabled == '1' ? regText(a.registration) : [ false, _('Disabled') ]; return set.status(ok, t); } ],
				[ '', (a) => staged[a.id] ? set.chip(_('Staged'), '') : a.errors?.length ? E('span', { 'class': 'u-chip bad', 'title': a.errors.join(', ') }, [ _('Incomplete') ]) : '' ]
			], rows, edit, _('No SIP account.')),
			set.links([ rows.length < 4 ? [ _('Add Account'), () => edit(null) ] : null ])
		];
	},

	/* account editor (set.editor); a: account or null for a new one */
	editAccount(root, st, a, back, staged) {
		const src0 = a?.source || 'manual';
		const own = (k, v) => !a || v.source == 'manual' || (a.sources?.[k] || src0) == 'manual';
		const lockable = [ 'enabled', 'registrar', 'registrar_port', 'proxy', 'proxy_port', 'outbound_proxy', 'outbound_proxy_port', 'domain',
			'user', 'auth_user', 'password', 'display_name', 'transport', 'expiry', 'codec', 'dtmf_mode' ];
		const f = new set.Form(() => lock());
		const lock = () => {
			const v = f.values();

			f.rows.forEach((r) => {
				if (lockable.indexOf(r.key) < 0) return;
				r.row.querySelectorAll('input, select').forEach((i) => { i.disabled = !own(r.key, v); });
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
		f.input('user', _('User'), a?.user || '', { placeholder: _('Phone number or user name'), validate: (v, all) => v || !all.enabled ? null : _('Enter the SIP user.') });
		f.input('auth_user', _('Auth User'), a?.auth_user || '', { placeholder: _('Same as User') });
		f.input('password', _('Password'), '', { password: true, placeholder: a?.password_set ? KEEP : _('Not set'),
			help: _('Write-only: the router never shows the saved password.') });

		if (a?.password_set)
			f.check('clear_password', '', false, _('Remove the saved password'), { show: (v) => own('password', v) && !v.password });

		f.input('display_name', _('Display Name'), a?.display_name || '');
		f.radios('transport', _('Transport'), a?.transport || 'udp', [ [ 'udp', 'UDP' ], [ 'tcp', 'TCP' ], [ 'tls', 'TLS' ] ]);
		f.multi('codec', _('Codecs'), a?.codec || [ 'alaw', 'ulaw' ], CODECS, { help: _('In order of preference: µ-law and A-law work with every provider.'),
			validate: (v) => v.length ? null : _('Pick at least one codec.') });
		f.select('dtmf_mode', _('DTMF'), a?.dtmf_mode || 'rfc4733', DTMF);
		f.fold(_('Advanced'));
		f.input('registrar_port', _('Registrar Port'), a?.registrar_port || '', { adv: true, placeholder: '5060', validate: port });
		f.input('proxy', _('Proxy'), a?.proxy || '', { adv: true });
		f.input('proxy_port', _('Proxy Port'), a?.proxy_port || '', { adv: true, placeholder: '5060', validate: port });
		f.input('outbound_proxy', _('Outbound Proxy'), a?.outbound_proxy || '', { adv: true });
		f.input('outbound_proxy_port', _('Outbound Proxy Port'), a?.outbound_proxy_port || '', { adv: true, placeholder: '5060', validate: port });
		f.input('domain', _('Domain'), a?.domain || '', { adv: true, placeholder: _('Same as Registrar') });
		f.input('expiry', _('Registration Expiry'), a?.expiry || '3600', { adv: true, placeholder: '3600', helpPopover: true, help: _('Seconds.'),
			validate: (v) => !v || /^\d+$/.test(v) ? null : _('Seconds, e.g. 3600.') });

		const init = f.values();

		dom.content(root, set.editor({
			title: a ? (a.display_name || a.user || _('Account %s').format(a.instance || a.id)) : _('Add SIP Account'),
			creating: !a,
			note: a?.source == 'tr069' ? _('Provisioned by your provider over TR-069 (account %s). Fields owned by TR-069 are read-only.').format(a.id) : null,
			form: f,
			back: back,
			saved: back,
			save: (v) => {
				const args = { id: a?.id };
				let n = 0;

				lockable.forEach((k) => {
					if (k == 'password' || !own(k, v) || same(v[k], init[k])) return;

					args[k] = /port$|^expiry$/.test(k) ? num(v[k]) : v[k];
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

		const init = f.values();

		return [
			E('div', { 'class': `u-sinfo${cls}`, 'data-state': missing.length ? 'firmware' : sv.running ? 'running' : 'stopped' }, [ data.icon(icon), E('span', {}, state) ]),
			E('details', { 'class': 'u-hw-details' }, [ E('summary', {}, [ _('Phone service controls') ]),
				...card(f, (v) => v.enabled == init.enabled ? 0 : callService({ enabled: v.enabled }).then(check(f)).then(() => 1)) ])
		];
	},

	/* line: tone region and caller ID of the phone port */
	line(st) {
		const ln = (st.lines || [])[0] || { id: 'line0' };
		const f = new set.Form();
		const regions = Object.keys(REGIONS).sort((x, y) => REGIONS[x].localeCompare(REGIONS[y])).map((k) => [ k, `${REGIONS[k]} (${k})` ]);

		f.text(_('Port'), `${_('Phone port')} 1 · ${ln.device || 'EN75XX/0'}`);
		f.select('region', _('Tone Region'), st.voice.region || 'us', regions, { help: _('Dial tone, ringback and busy tones of this country.') });
		f.input('callerid_name', _('Caller ID Name'), ln.callerid_name || '', { help: _('Sent with outgoing calls where the provider allows it.') });
		f.input('callerid_number', _('Caller ID Number'), ln.callerid_number || '', { validate: (v) => !v || /^\+?[0-9*#]{1,32}$/.test(v) ? null : _('Digits, optionally starting with +.') });
		f.select('outgoing_account', _('Outgoing Account'), ln.outgoing_account || '', [ [ '', _('First enabled account') ] ].concat((st.accounts || []).map((a) => [ a.id, a.display_name || a.user || a.id ])));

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

	/* TR-069 provisioning: mode, ACS, connection request, identity, status */
	cwmp(st) {
		const c = st.cwmp;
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
		f.radios('mode', _('TR-069'), c.mode || 'off', MODES, { help: _('Off: nothing runs and nothing listens. Voice only: the provider may read the device and set up the phone service, nothing else. Full: standard TR-069.') });
		f.text('', E('div', { 'class': 'u-sinfo warn' }, [ data.icon('triangle-alert'), E('span', {}, [
			_('Full lets your provider\'s ACS change any setting, reboot or reset this router. Configuration backup and restore stay blocked unless g2425g-cwmp.main.allow_config_transfer is set. Use it only if your provider needs more than the phone service.') ]) ]),
			{ show: (v) => v.mode == 'full' });
		f.text(_('Firmware Download'), E('span', {}, [ data.icon('lock'), ' ', _('Always blocked: a provider firmware image would not boot on this router.') ]));

		f.head(_('ACS'), { show: (v) => v.mode != 'off' });
		const on = (v) => v.mode != 'off';
		f.input('url', _('ACS URL'), '', { show: on, placeholder: c.acs?.host ? _('Set (%s); leave empty to keep').format(c.acs.host) : 'https://acs.provider.example/',
			validate: (v) => !v || /^https?:\/\/\S+$/.test(v) ? null : _('An http:// or https:// URL.') });
		f.input('username', _('ACS User'), '', { show: on, placeholder: c.acs?.username_set ? KEEP : _('Not set') });
		f.input('password', _('ACS Password'), '', { show: on, password: true, placeholder: c.acs?.password_set ? KEEP : _('Not set') });
		f.check('periodic_enable', _('Periodic Inform'), c.acs?.periodic_enable !== false, _('Contact the ACS regularly'), { show: on });
		/* the data model's bounds (cortex.voice status) for the mode picked
		 * above; an unchanged stored value is not sent, so not checked */
		const ival = String(c.acs?.periodic_interval || 3600);
		const pmax = c.acs?.periodic_max ?? 604800;
		const pfull = (c.mode == 'full' ? c.acs?.periodic_min : null) ?? 30, pvoice = (c.mode == 'full' ? null : c.acs?.periodic_min) ?? 300;
		const pmin = (vals) => (vals?.mode ?? c.mode) == 'full' ? pfull : pvoice;
		f.input('periodic_interval', _('Inform Interval'), ival, { show: (v) => on(v) && v.periodic_enable,
			help: _('Seconds: %d-%d in Full, %d-%d in Voice only.').format(pfull, pmax, pvoice, pmax),
			validate: (v, vals) => same(v, ival) || (/^\d+$/.test(v) && +v >= pmin(vals) && +v <= pmax) ? null : _('%d-%d seconds in this mode.').format(pmin(vals), pmax) });

		f.head(_('Connection Request'), { show: on });
		f.input('cr_port', _('Port'), String(c.connreq?.port || 7547), { show: on, validate: (v) => /^\d+$/.test(v) && +v >= 1 && +v <= 65535 ? null : _('A port number, 1-65535.') });
		f.input('cr_username', _('User'), '', { show: on, placeholder: c.connreq?.username_set ? KEEP : _('Generated on first start') });
		f.input('cr_password', _('Password'), '', { show: on, password: true, placeholder: c.connreq?.password_set ? KEEP : _('Generated on first start') });

		f.head(_('Identity'), { show: on });
		f.radios('id_source', _('Identity'), c.identity?.source || 'ri', [ [ 'ri', _('Factory record') ], [ 'manual', _('Manual') ], [ 'openwrt', 'OpenWrt' ] ], { show: on,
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
