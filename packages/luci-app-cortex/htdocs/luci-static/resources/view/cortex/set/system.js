'use strict';
'require view';
'require dom';
'require uci';
'require ui';
'require rpc';
'require cortex.data as data';
'require cortex.ui as cui';
'require cortex.set as set';
'require cortex.slot as slot';
'require cortex.update as upd';
'require cortex.brand as brand';

/*
 * Settings > System: device name, time zone and NTP (staged UCI changes),
 * the administrator password, appearance, LEDs, backup / firmware links,
 * reboot, firmware updates from the GitHub releases (cortex.update) and,
 * on dual-slot boards, the firmware slot (Keep OpenWrt / Return to stock).
 * Licensed to the public under the Apache License 2.0.
 */

const callTimezones = rpc.declare({ object: 'luci', method: 'getTimezones', expect: { '': {} } });
const callSetPassword = rpc.declare({ object: 'luci', method: 'setPassword', params: [ 'username', 'password' ], expect: { result: false } });
const callReboot = rpc.declare({ object: 'system', method: 'reboot', expect: { result: 0 } });
const callCountries = rpc.declare({ object: 'iwinfo', method: 'countrylist', params: [ 'device' ], expect: { results: [] } });

/* the regulatory countries the radios know: any radio will do, but one may list nothing */
function countries() {
	return set.quiet(uci.load('wireless'), null).then(() => {
		const radios = uci.sections('wireless', 'wifi-device').map((d) => d['.name']);
		const next = (i) => i >= radios.length ? Promise.resolve([]) :
			set.quiet(callCountries(radios[i]), []).then((l) => l?.length ? l : next(i + 1));

		return next(0);
	});
}

return view.extend({
	load() {
		return Promise.all([ set.useStyles(), uci.load('system'), set.quiet(callTimezones(), {}), slot.status(), data.deviceIcons(), upd.status(),
			set.quiet(uci.load('luci'), null), countries() ]);
	},

	render([ , , zones, st, devIcons, us, , cl ]) {
		const fromHash = () => ({ '#password': 'password', '#firmware': this.slot || this.upd ? 'firmware' : null,
			'#maintenance': 'maintenance', '#backups': 'backups', '#branding': 'branding' })[location.hash];

		this.zones = zones || {};
		this.devIcons = devIcons;
		this.slot = st;
		this.upd = us;
		this.countries = (cl || []).filter((c) => c?.iso3166 && c.iso3166 != '00');
		this.root = E('div', { 'class': 'u-set' });
		this.tab = fromHash() || (slot.isTrial(st) ? 'firmware' : 'general');
		this.draw();
		window.addEventListener('hashchange', () => { if (fromHash()) { this.tab = fromHash(); this.draw(); } });

		return this.root;
	},

	draw() {
		const sys = uci.sections('system', 'system')[0] || {};
		const ntp = uci.get('system', 'ntp') || {};
		const f = new set.Form();
		const zn = Object.keys(this.zones).sort();
		const nopw = !!document.querySelector('#maincontent .u-banner');
		const leds = uci.sections('system', 'led').length;
		/* the WiFi country of every radio and the LuCI language. Radios that
		 * disagree show '*' until a country is picked, which then goes to all */
		const radios = uci.sections('wireless', 'wifi-device');
		const ccs = [ ...new Set(radios.map((d) => d.country || '')) ];
		const cl = this.countries.map((x) => [ x.iso3166, `${x.country} (${x.iso3166})` ]);
		const cc = ccs.length > 1 ? (cl.length ? '*' : '') : ccs[0] || '';
		const lang = uci.get('luci', 'main') ? uci.get('luci', 'main', 'lang') || 'auto' : null;
		const langs = Object.entries(Object.assign({ en: 'English' }, uci.get('luci', 'languages'))).filter(([ k ]) => k[0] != '.');

		if (sys.zonename && zn.indexOf(sys.zonename) < 0) zn.unshift(sys.zonename);

		f.head(_('Router identity'));
		f.input('hostname', _('Device Name'), sys.hostname || '', { validate: (v) => /^[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/.test(v) ? null : _('Letters, digits and hyphens; up to 63 characters.') });
		if (radios.length && cl.length)
			f.select('country', _('Country/Region'), cc, [ [ '', _('Not set') ] ].concat(cc == '*' ? [ [ cc, _('Different on each radio') ] ] : [],
				cc && cc != '*' && !cl.some(([ k ]) => k == cc) ? [ [ cc, cc ] ] : [], cl),
				{ help: _('Sets the WiFi radio rules (channels and transmit power) on every radio.') });
		else if (radios.length)
			f.input('country', _('Country/Region'), cc, { placeholder: 'IN',
				validate: (v) => !v || /^[A-Z]{2}$/.test(v) ? null : _('Use a two-letter code, e.g. DE.') });
		if (lang != null)
			f.select('lang', _('Language'), lang, [ [ 'auto', _('Same as this browser') ] ].concat(langs));
		f.head(_('Time'));
		f.select('zonename', _('Time Zone'), sys.zonename || 'UTC', zn.map((z) => [ z, z.replace(/_/g, ' ') ]));
		f.check('ntp', _('Network Time Protocol (NTP)'), ntp.enabled != '0', _('Auto'));
		f.input('servers', _('NTP Servers'), L.toArray(ntp.server).join(' '), { show: (v) => v.ntp,
			validate: (v) => v.split(/\s+/).filter(Boolean).length ? null : _('Enter at least one server.') });
		f.check('ntpd', _('NTP Server for Clients'), ntp.enable_server == '1', _('Answer time requests from the local network'), { show: (v) => v.ntp });

		const general = set.editor({
			flat: true,
			form: f,
			back: () => { uci.unload('system'); uci.load('system').then(() => this.draw()); },
			save: (v) => {
				const sid = sys['.name'];

				set.put('system', sid, 'hostname', v.hostname);

				if (v.country != null && v.country != cc)
					radios.forEach((d) => set.put('wireless', d['.name'], 'country', v.country));

				if (v.lang != null && v.lang != lang)
					set.put('luci', 'main', 'lang', v.lang);

				if (v.zonename != (sys.zonename || 'UTC')) {
					set.put('system', sid, 'zonename', v.zonename);
					set.put('system', sid, 'timezone', this.zones[v.zonename]?.tzstring || 'UTC0');
				}

				if (!uci.get('system', 'ntp'))
					uci.add('system', 'timeserver', 'ntp');

				set.put('system', 'ntp', 'enabled', v.ntp ? (ntp.enabled == '1' ? '1' : null) : '0');
				set.put('system', 'ntp', 'server', v.ntp ? v.servers.split(/\s+/).filter(Boolean) : L.toArray(ntp.server));
				set.put('system', 'ntp', 'enable_server', v.ntp && v.ntpd ? '1' : (ntp.enable_server == '0' ? '0' : null));
			}
		});

		/* password: applied at once through rpcd, like LuCI's own page */
		const pf = new set.Form();
		const pmsg = E('div', { 'class': 'u-acts-msg' });

		pf.input('pw', _('New Password'), '', { password: true, validate: (v) => v.length >= 8 ? null : _('Use at least 8 characters.') });
		pf.input('pw2', _('Confirm Password'), '', { password: true, validate: (v, a) => v == a.pw ? null : _('The passwords do not match.') });
		pf.text('', E('button', { 'type': 'button', 'class': 'btn cbi-button-positive', 'click': () => {
			if (!pf.validate()) return;

			callSetPassword('root', pf.values().pw).then((ok) => {
				dom.content(pmsg, ok ? _('Password set. Log in with it from now on.') : _('The password could not be set.'));
				pmsg.className = `u-acts-msg ${ok ? 'u-ok' : 'u-bad'}`;
			});
		} }, [ _('Set Password') ]));
		pf.refresh();

		const mode = document.documentElement.getAttribute('data-cx-mode') || 'auto';
		const af = new set.Form(() => {
			const v = af.values();

			window.cortexSetMode?.(v.mode);

			/* applied at once, for every browser (cortex-clientid) */
			if (v.devIcons != this.devIcons)
				data.setDeviceIcons(v.devIcons).then((on) => { this.devIcons = on; }).catch(() => {});
		});
		const bf = new set.Form();

		af.radios('mode', _('Theme'), mode, [ [ 'light', _('Light') ], [ 'dark', _('Dark') ], [ 'auto', _('System') ] ],
			{ helpPopover: true, help: _('Saved in this browser.') });
		af.check('devIcons', _('Device icons from ui.com'), this.devIcons, _('Show product pictures of clients'), {
			help: _('Client pictures are loaded by the browser from Ubiquiti\'s server (static.ui.com); the router downloads Ubiquiti\'s device list once a day to match clients. Off: the built-in icons only, nothing is fetched.')
		});
		bf.text(_('Custom Logo'), brand.control(), { help: _('Shown in the header and on the login page. SVG or PNG, up to 64 KB; SVGs with scripts or external links are refused. Kept over firmware upgrades.') });

		const reboot = (ev) => {
			const opener = ev.currentTarget;
			const close = () => { ui.hideModal(); opener.focus(); };
			const cancel = E('button', { 'type': 'button', 'class': 'btn', 'click': close }, [ _('Cancel') ]);
			ui.showModal(_('Reboot the router?'), [
				E('p', {}, [ _('The router restarts now. Every device loses its connection for about two minutes.') ]),
				E('div', { 'class': 'button-row' }, [ cancel,
					E('button', { 'type': 'button', 'class': 'btn cbi-button-negative important', 'click': () => callReboot().then((r) => {
						if (r != 0) throw new Error(_('The reboot command failed with code %d').format(r));

						ui.showModal(_('Rebooting…'), [ E('p', { 'class': 'spinning' }, [ _('Waiting for the router to come back…') ]) ]);
						window.setTimeout(() => ui.awaitReconnect(), 15000);
					}).catch((e) => { ui.hideModal(); ui.addNotification(null, E('p', {}, [ e.message ])); }) }, [ _('Reboot') ])
				])
			]);
			requestAnimationFrame(() => {
				requestAnimationFrame(() => {
					if (cancel.isConnected && document.body.classList.contains('modal-overlay-active'))
						cancel.focus();
				});
			});
		};

		const tabs = {
			general: [ general, E('div', { 'class': 'u-fhead' }, [ _('Appearance') ]), af.node ],
			branding: [ bf.node ],
			firmware: [
				this.upd ? set.box(_('Updates'), 'download', upd.card(this.upd, (s) => { if (s) this.upd = s; this.draw(); })) : '',
				this.slot ? set.box(_('Firmware slots'), 'hard-drive', slot.card(this.slot, (s) => { this.slot = s; this.draw(); })) : ''
			],
			backups: this.backups(),
			password: [
				nopw ? set.info(_('No administrator password is set. Anyone on your network can sign in and change this router.')) : '',
				E('p', { 'class': 'u-muted' }, [ _('The password of the root account, for this web interface and SSH.') ]),
				pf.node, pmsg
			],
			maintenance: [
				E('div', { 'class': 'u-sact' }, [
					E('a', { 'class': 'btn', 'href': L.url('admin/system/flash') }, [ _('Backup / Restore') ]),
					E('a', { 'class': 'btn', 'href': L.url('admin/system/flash') }, [ _('Firmware Update') ]),
					/* the setup wizard, from the current settings (view cortex/setup) */
					E('a', { 'class': 'btn', 'href': L.url('admin/setup') }, [ data.icon('list-checks'), ' ', _('Run setup again') ]),
					E('button', { 'type': 'button', 'class': 'btn u-danger', 'click': reboot }, [ data.icon('power'), ' ', _('Reboot') ])
				]),
				set.links([
					leds ? [ _('LEDs: %d configured').format(leds) + ' ›', L.url('admin/system/leds') ] : null,
					[ _('Scheduled Tasks') + ' ›', L.url('admin/system/crontab') ],
					[ _('All system settings (LuCI)') + ' ›', L.url('admin/system/system') ]
				])
			]
		};
		const advanced = [
			{ id: 'password', label: nopw ? `${_('Password')} ⚠` : _('Password') },
			{ id: 'maintenance', label: _('Maintenance') },
			this.slot || this.upd ? { id: 'firmware', label: slot.isTrial(this.slot) ? `${_('Firmware')} ⚠` : _('Firmware') } : null,
			{ id: 'branding', label: _('Branding') }
		].filter(Boolean);
		const body = E('div', { 'class': 'u-stab' });
		const isAdvanced = (tab) => advanced.some(({ id }) => id === tab);
		const change = (tab) => {
			this.tab = tab;
			history.replaceState(history.state, '', location.pathname + location.search + (tab === 'general' ? '' : `#${tab}`));
			drawPane();
		};
		const drawPane = () => dom.content(body, isAdvanced(this.tab)
			? [ cui.cap(advanced, this.tab, change, 'u-stabs'), ...tabs[this.tab] ] : tabs[this.tab]);

		if (nopw)
			tabs.password[0].classList.add('warn');

		dom.content(this.root, [
			cui.cap([
				{ id: 'general', label: _('General') },
				{ id: 'backups', label: _('Backups') },
				{ id: 'advanced', label: _('Advanced') }
			], isAdvanced(this.tab) ? 'advanced' : this.tab, (tab) => change(tab === 'advanced' ? 'maintenance' : tab), 'u-stabs'),
			body
		]);
		drawPane();
	},

	/*
	 * The 10.6 Backups view. Download streams LuCI's configuration
	 * archive (cgi-backup, the same request as System › Backup / Flash
	 * Firmware). Restore goes to LuCI's restore, which checks the archive and
	 * asks before it reboots. OpenWrt keeps no automatic backups, so Auto
	 * Backup is shown off and unavailable. Firmware images are not handled
	 * here; the slot safeguards stay on the Firmware tab.
	 */
	backups() {
		const download = (ev) => {
			const form = E('form', { 'method': 'post', 'action': `${L.env.cgi_base}/cgi-backup`, 'enctype': 'application/x-www-form-urlencoded' },
				E('input', { 'type': 'hidden', 'name': 'sessionid', 'value': rpc.getSessionID() }));

			ev.currentTarget.parentNode.appendChild(form);
			form.submit();
			form.remove();
		};
		const act = (icon, label, o) => E(o.href ? 'a' : 'button', Object.assign({ 'class': 'u-link u-bk-act' }, o.href ? { 'href': o.href } : { 'type': 'button', 'click': o.click }),
			[ data.icon(icon), E('span', {}, [ label ]) ]);

		return [
			E('div', { 'class': 'u-form u-bk' }, [
				E('div', { 'class': 'u-frow' }, [ E('div', { 'class': 'u-flabel' }, [ _('Backups (Configuration File)') ]), E('div', { 'class': 'u-fctl u-bk-row' }, [
					act('file', _('Restore'), { href: L.url('admin/system/flash') }),
					act('download', _('Download'), { click: download })
				]) ]),
				E('div', { 'class': 'u-frow' }, [ E('div', { 'class': 'u-flabel' }), E('div', { 'class': 'u-fctl u-bk-row' }, [
					E('label', { 'class': 'u-fcheck u-fdis', 'data-tip': _('OpenWrt keeps no automatic configuration backups.') }, [
						E('input', { 'type': 'checkbox', 'disabled': '' }), E('span', {}, [ _('Auto Backup') ]) ]),
					E('span', { 'class': 'u-muted' }, [ _('Off') ])
				]) ])
			]),
			set.info(_('Backups are downloaded to this computer and are not stored on the router. Restoring a backup reboots the router.'))
		];
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
