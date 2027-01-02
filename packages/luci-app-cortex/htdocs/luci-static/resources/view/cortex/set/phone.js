'use strict';
'require view';
'require cortex.dom as dom';
'require cortex.data as data';
'require cortex.renew as renew';
'require cortex.set as set';
'require cortex.hw as hw';
'require cortex.voice as voice';
'require cortex.country as country';
'require cortex.tones as tones';
'require cortex.ui as cui';
'require cortex.e as E';

/*
 * Settings > Phone, in tabs: Line (the phone service, SIP accounts, the
 * line), Calls (web phone, call log; cortex/voice.js) and Hardware:
 * the analog phone port (FXS): what the g2425g-fxs package reports
 * (bring-up stage, device-tree nodes, firmware files, loaded modules),
 * read-only. Licensed to the public under the Apache License 2.0.
 */

const STAGE = {
	identify: _('Identify (access test only)'),
	firmware: _('Firmware download'),
	start: _('Device start'),
	bbd: _('BBD download'),
	calibrate: _('Calibration (line voltage on)'),
	voice: _('Voice')
};
const DT = { pcm: 'PCM', csi: 'CSI', dxs: 'SLIC' };
const MOD = { 'en75xx-lec': _('Echo canceller'), 'en75xx-pcm': 'PCM', 'en75xx-voice': _('Voice'), 'en75xx-isi-spi': 'CSI', 'drv_tapi_dxs': 'TAPI DXS', 'en75xx-slic-dxs': _('SLIC bridge') };

return view.extend({
	/* cortex/net.js: the port first, the phone service when it has answered */
	redraw: true,
	late: [ 'cortex.voice.status' ],

	load() {
		return Promise.all([ set.useStyles(), hw.fxs(), voice.status(), country.load() ]);
	},

	render([ , f, vs ]) {
		/* one page for TR-069 */
		if (location.hash == '#cwmp') {
			location.replace(`${L.url('admin/settings/management')}#cwmp`);
			return E('div');
		}
		this.f = f;
		this.asking = !!vs?.late;
		this.vs = this.asking ? null : vs;
		this.staged = {};
		this.tab = location.hash.slice(1);
		this.root = E('div', { 'class': 'u-set u-fold' });
		this.list();
		/* the service, the line and the SIP accounts; the phone hardware on its tab */
		renew.page(this, { on: 'services calls', every: 30, draw: this.list, feed: () => [ 'voice' ].concat(this.tab == 'hardware' ? 'phone' : []),
			load: () => Promise.all([ voice.status(), this.tab == 'hardware' ? hw.fxs() : this.f ]).then(([ v, f ]) => {
				if (v && !v.late) { this.vs = v; this.asking = false; }
				this.f = f ?? this.f;
			}),
			/* the call log follows by itself */
			keep: () => this.tab == 'calls' });

		return this.root;
	},

	list() {
		const f = this.f;
		const vs = this.vs;
		const notes = [ [ _('Phone port notes on GitHub'), `${hw.NOTES}fxs.md#8-packages-and-bring-up-procedure-2026-12-01` ] ];
		const vnotes = [ vs?.cwmp?.installed ? [ _('Settings from your provider (TR-069)'), `${L.url('admin/settings/management')}#cwmp` ] : null, [ _('Phone and TR-069 notes on GitHub'), `${hw.NOTES}voice-tr069.md` ] ];

		const hwBox = () => set.box(_('Phone Hardware Status'), 'phone', f?.installed ? this.status(f) : [
				E('div', { 'class': 'u-sinfo' }, [ data.icon('info'), E('span', {}, [
					f ? _('This firmware does not include the phone port software (g2425g-fxs), so the port is not used.')
						: _('The phone port status is not available.')
				]) ])
			], notes, 'phone-status');
		const tabs = vs ? [ { id: 'line', label: _('Line') },
			vs.webphone || vs.call_log ? { id: 'calls', label: _('Calls') } : null,
			{ id: 'hardware', label: _('Hardware') } ].filter(Boolean) : [];
		const tab = tabs.some((t) => t.id == this.tab) ? this.tab : 'line';

		if (vs && tab != 'line')
			return dom.content(this.root, [
				this.tabBar(tabs, tab),
				voice.bar(),
				...(tab == 'hardware' ? [ hwBox() ] : [
					vs.webphone ? set.box(_('Web Phone'), 'phone-call', voice.webphone(vs), null, 'phone-web') : '',
					vs.call_log ? set.box(_('Call Log'), 'history', voice.callLog(vs), null, 'phone-calls') : ''
				])
			]);

		dom.content(this.root, [
			vs ? this.tabBar(tabs, tab) : '',
			vs ? voice.bar() : '',
			/* first here while the port does not work yet; not before the service has answered: it may go again */
			this.asking || vs && f?.devices?.length ? '' : hwBox(),
			/* without this the SIP, line and web phone boxes just vanish
			 * when cortex.voice fails, and the page looks half built */
			vs ? '' : set.box(_('Phone Service'), 'power', [
				this.asking ? E('div', { 'class': 'u-sinfo' }, [ data.icon('info'), E('span', {}, [ _('Asking the phone service…') ]) ]) : E('div', { 'class': 'u-sinfo warn' }, [ data.icon('triangle-alert'), E('span', {}, [
					_('The phone service did not answer, so SIP accounts and line settings cannot be shown.'), ' ',
					_('Reload this page to try again.')
				]) ])
			], null, 'phone-service'),
			vs?.service?.installed ? set.box(_('Phone Service'), 'power', voice.service(vs), null, 'phone-service') : '',
			vs ? set.box(_('SIP Accounts'), 'phone', voice.accounts(vs, this.staged, (a) => voice.editAccount(this.root, vs, a, () => this.list(), this.staged)), vnotes, 'phone-sip') : '',
			vs ? set.box(_('Line'), 'settings', voice.line(vs, tones), null, 'phone-line') : ''
		]);
	},

	tabBar(tabs, tab) {
		return cui.cap(tabs, tab, (t) => { this.tab = t; history.replaceState(null, '', `#${t}`); this.list(); this.refeed?.(); }, 'u-stabs');
	},

	status(f) {
		const fm = new set.Form();
		const dtOn = Object.values(f.dt).every((s) => s == 'okay');
		const mods = Object.keys(f.modules);
		const loaded = mods.filter((m) => f.modules[m]);
		const fwMissing = f.firmware_missing ?? [];
		const chips = (keys, on, name) => E('span', { 'class': 'u-chips-ro' }, keys.map((k) => set.chip(name(k), on(k) ? '' : 'off')));
		let state;

		if (!dtOn)
			state = _('Off in this firmware: the phone port\'s device-tree nodes are disabled, so no driver can start. The first bring-up step is a firmware built with them enabled.');
		else if (fwMissing.length && !f.devices.length)
			state = _('Firmware missing: the voice chip needs %s, which this firmware does not ship. The stock firmware still on this router has it: copy it from there with the button below (read-only, checked against the known stock files).').format(fwMissing.join(', '));
		else if (f.devices.length)
			state = _('The phone line device is up (%s). Calls also need Asterisk and a SIP account.').format(f.devices.map((d) => `/dev/${d}`).join(', '));
		else if (loaded.length)
			state = _('Bring-up in progress: %d of %d voice drivers loaded, stage "%s".').format(loaded.length, mods.length, STAGE[f.mode] || f.mode);
		else
			state = _('Ready for bring-up: the drivers are installed but not loaded.');

		/* the phone service (g2425g-voice) loads the stack itself in voice
		 * mode and leaves the bring-up service (g2425g-fxs) off: with the
		 * line device up that is the normal state, not "Disabled" */
		const byVoice = !f.enabled && f.devices.length > 0;

		fm.text(_('Service'), set.status(f.enabled || byVoice, byVoice ? _('Run by the phone service') :
			f.enabled ? (f.boot ? _('Enabled, starts at boot') : _('Enabled, manual start')) : _('Disabled')));
		fm.text(_('Bring-up Stage'), byVoice ? STAGE.voice : (STAGE[f.mode] || f.mode || '-'));
		fm.text(_('Device Tree'), chips(Object.keys(DT), (k) => f.dt[k] == 'okay', (k) => `${DT[k]} ${f.dt[k] == 'okay' ? _('enabled') : f.dt[k] == 'absent' ? _('absent') : _('disabled')}`));
		fm.text(_('SLIC Reset (GPIO2)'), f.reset_gpios ? _('Driven by the voice driver when it loads') : _('Not used; the SLIC works with it high'));
		fm.text(_('Voice Firmware'), fwMissing.length ? _('Missing: %s').format(fwMissing.join(', ')) : f.firmware.join(', '));
		fm.text(_('Drivers'), loaded.length ? chips(mods, (m) => f.modules[m], (m) => MOD[m] || m) : _('None loaded'));
		fm.text(_('Line Device'), f.devices.length ? f.devices.map((d) => `/dev/${d}`).join(', ') : _('None'));

		return [
			E('div', { 'class': `u-sinfo${f.devices.length ? '' : ' warn'}` }, [ data.icon(f.devices.length ? 'info' : 'triangle-alert'), E('span', {}, [ state ]) ]),
			dtOn && fwMissing.length && !f.devices.length && this.vs ? this.copyFirmware() : '',
			fm.node
		];
	},

	/* "Copy the phone firmware from this router's stock firmware" */
	copyFirmware() {
		const msg = E('span', { 'class': 'u-ebar-msg' });
		const btn = E('button', { 'type': 'button', 'class': 'btn cbi-button-positive' }, [ _('Copy the phone firmware from this router\'s stock firmware') ]);
		const fail = (t, out) => {
			dom.content(msg, [ t, ...(out?.length ? [ E('br'), E('small', {}, [ out[out.length - 1] ]) ] : []) ]);
			msg.className = 'u-ebar-msg u-bad';
			btn.disabled = false;
		};

		btn.addEventListener('click', () => {
			btn.disabled = true;
			msg.className = 'u-ebar-msg';
			dom.content(msg, _('Reading the stock firmware…'));
			voice.copyFirmware().then((r) => {
				if (!r?.ok)
					return fail(r?.error || _('The copy failed.'), r?.output);

				dom.content(msg, r.service_restarted ? _('Copied. The phone service is starting.') : _('Copied.'));
				msg.className = 'u-ebar-msg u-ok';

				return Promise.all([ hw.fxs(), voice.status() ]).then(([ f, vs ]) => {
					this.f = f;
					this.vs = vs;
					this.list();
				});
			}, (e) => fail(e.message));
		});

		return E('div', { 'class': 'u-frow' }, [
			E('div', { 'class': 'u-flabel' }),
			E('div', { 'class': 'u-sacts' }, [ btn, msg ]),
			E('p', { 'class': 'u-muted' }, [ _('The router reads its stock firmware (slot A) without changing it and keeps the two files across firmware updates. Nothing is downloaded.') ])
		]);
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
