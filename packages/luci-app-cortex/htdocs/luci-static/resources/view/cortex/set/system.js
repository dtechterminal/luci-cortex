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
'require cortex.brand as brand';

/*
 * Settings > System: device name, time zone and NTP (staged UCI changes),
 * the administrator password, appearance, LEDs, backup / firmware links,
 * reboot and, on dual-slot boards, the firmware slot (Keep OpenWrt /
 * Return to stock). Licensed to the public under the Apache License 2.0.
 */

const callTimezones = rpc.declare({ object: 'luci', method: 'getTimezones', expect: { '': {} } });
const callSetPassword = rpc.declare({ object: 'luci', method: 'setPassword', params: [ 'username', 'password' ], expect: { result: false } });
const callReboot = rpc.declare({ object: 'system', method: 'reboot', expect: { result: 0 } });

return view.extend({
	load() {
		return Promise.all([ set.useStyles(), uci.load('system'), set.quiet(callTimezones(), {}), slot.status() ]);
	},

	render([ , , zones, st ]) {
		const fromHash = () => ({ '#password': 'password', '#firmware': 'firmware' })[location.hash];

		this.zones = zones || {};
		this.slot = st;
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

		if (sys.zonename && zn.indexOf(sys.zonename) < 0) zn.unshift(sys.zonename);

		f.input('hostname', _('Device Name'), sys.hostname || '', { validate: (v) => /^[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/.test(v) ? null : _('Letters, digits and hyphens; up to 63 characters.') });
		f.select('zonename', _('Timezone'), sys.zonename || 'UTC', zn.map((z) => [ z, z.replace(/_/g, ' ') ]));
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
		const af = new set.Form(() => window.cortexSetMode?.(af.values().mode));

		af.radios('mode', _('Theme'), mode, [ [ 'light', _('Light') ], [ 'dark', _('Dark') ], [ 'auto', _('System') ] ], { help: _('Saved in this browser.') });
		af.text(_('Custom Logo'), brand.control(), { help: _('Shown in the header and on the login page. SVG or PNG, up to 64 KB; SVGs with scripts or external links are refused. Kept over firmware upgrades.') });

		const reboot = () => ui.showModal(_('Reboot the router?'), [
			E('p', {}, [ _('The router restarts now. Every device loses its connection for about two minutes.') ]),
			E('div', { 'class': 'right' }, [
				E('button', { 'class': 'btn', 'click': ui.hideModal }, [ _('Cancel') ]), ' ',
				E('button', { 'class': 'btn cbi-button-negative important', 'click': () => callReboot().then((r) => {
					if (r != 0) throw new Error(_('The reboot command failed with code %d').format(r));

					ui.showModal(_('Rebooting…'), [ E('p', { 'class': 'spinning' }, [ _('Waiting for the router to come back…') ]) ]);
					window.setTimeout(() => ui.awaitReconnect(), 15000);
				}).catch((e) => { ui.hideModal(); ui.addNotification(null, E('p', {}, [ e.message ])); }) }, [ _('Reboot') ])
			])
		]);

		const tabs = {
			general: [ general, E('div', { 'class': 'u-fhead' }, [ _('Appearance') ]), af.node ],
			firmware: [ slot.card(this.slot, (s) => { this.slot = s; this.draw(); }) ],
			password: [
				nopw ? set.info(_('No administrator password is set. Anyone on your network can sign in and change this router.')) : '',
				E('p', { 'class': 'u-muted' }, [ _('The password of the root account, for this web interface and SSH.') ]),
				pf.node, pmsg
			],
			maintenance: [
				E('div', { 'class': 'u-sact' }, [
					E('a', { 'class': 'btn', 'href': L.url('admin/system/flash') }, [ _('Backup / Restore') ]),
					E('a', { 'class': 'btn', 'href': L.url('admin/system/flash') }, [ _('Firmware Update') ]),
					E('button', { 'type': 'button', 'class': 'btn u-danger', 'click': reboot }, [ data.icon('power'), ' ', _('Reboot') ])
				]),
				set.links([
					leds ? [ _('LEDs: %d configured').format(leds) + ' ›', L.url('admin/system/leds') ] : null,
					[ _('Scheduled Tasks') + ' ›', L.url('admin/system/crontab') ],
					[ _('All system settings (LuCI)') + ' ›', L.url('admin/system/system') ]
				])
			]
		};
		const body = E('div', { 'class': 'u-stab' }, tabs[this.tab]);

		if (nopw)
			tabs.password[0].classList.add('warn');

		dom.content(this.root, [
			cui.cap([
				{ id: 'general', label: _('General') },
				{ id: 'password', label: nopw ? `${_('Password')} ⚠` : _('Password') },
				{ id: 'maintenance', label: _('Maintenance') },
				this.slot ? { id: 'firmware', label: slot.isTrial(this.slot) ? `${_('Firmware')} ⚠` : _('Firmware') } : null
			].filter(Boolean), this.tab, (t) => {
				this.tab = t;
				history.replaceState(null, '', t == 'password' || t == 'firmware' ? `#${t}` : location.pathname);
				dom.content(body, tabs[t]);
			}, 'u-stabs'),
			body
		]);
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
