'use strict';
'require view';
'require cortex.dom as dom';
'require uci';
'require cortex.modal as ui';
'require rpc';
'require cortex.data as data';
'require cortex.net as net';
'require cortex.set as set';
'require cortex.country as country';
'require cortex.slot as slot';
'require cortex.update as upd';
'require cortex.brand as brand';
'require cortex.voice as voice';
'require cortex.report as report';
'require cortex.reset as reset';
'require cortex.ui as cui';
'require cortex.renew as renew';
'require cortex.e as E';

/*
 * Settings > Management: General (memory, one staged form with name, time zone,
 * country, language, NTP and SSH; backups; Advanced; firmware slots, setup
 * wizard, a redacted issue report (cortex/report.js), restart, factory reset
 * (cortex/reset.js)) and TR-069 (the provider's management server: what the
 * router takes from it and the record of what it pushed, cortex/voice.js).
 * Firmware updates: Settings › Updates.
 * Old System links (#password, #backups, ...) land on their section.
 * Licensed to the public under the Apache License 2.0.
 */

/* time zones, the radios' country list, the password and restart calls:
 * cortex/set.js; system info and cortex.isp status: cortex/data.js */
const callIspSet = rpc.declare({ object: 'cortex.isp', method: 'set_settings', params: [ 'enabled' ], expect: { '': {} } });

/* firmware with room for apps of its own on the flash (g2425g-apps) mounts it over /usr */
const callMounts = rpc.declare({ object: 'luci', method: 'getMountPoints', expect: { result: [] } });
const appRoom = (mounts) => (Array.isArray(mounts) ? mounts : []).find((m) => m.device == 'g2425g-apps' && m.mount == '/usr');

/* from here on it gets tight */
const ELEVATED = 0.85;

const TABS = [ { id: 'general', label: _('General') }, { id: 'cwmp', label: _('TR-069') } ];

return view.extend({
	/* cortex/net.js: the settings first, slots and TR-069 when they have answered */
	redraw: true,
	late: [ 'cortex.voice.status', 'cortex.update.status', 'g2425g.slot.status' ],

	load() {
		return Promise.all([ set.useStyles(), set.loadOpt([ 'system', 'luci', 'dropbear' ]), set.timezones(), slot.status(), data.deviceIcons(), upd.status(),
			null, country.load(), null, data.info(), data.board(), voice.status(),
			data.isp({}), report.available(), L.resolveDefault(callMounts(), []), reset.status() ]);
	},

	render([ , , zones, st, devIcons, us, , , , info, board, vs, isp, canReport, mounts, canReset ]) {
		/* System › Firmware moved to Updates; a trial boot or a check keeps it here */
		if (location.hash == '#firmware' && us && !slot.isOpen(st)) {
			location.replace(L.url('admin/settings/updates'));
			return E('div');
		}

		this.zones = zones || {};
		this.canReport = canReport;
		this.canReset = canReset;
		this.devIcons = devIcons;
		this.ispOn = isp?.enabled !== false;
		this.slot = st;
		this.upd = us;
		this.info = info || {};
		this.apps = appRoom(mounts);
		this.board = board || {};
		this.voice = vs;
		this.root = E('div', { 'class': 'u-set u-mgmt' });
		this.slotBox = E('div', {});
		this.draw();
		/* once: this page may be drawn again from the new answers */
		if (!this.follows) {
			slot.follow(st, (s) => this.slotDraw(s));
			/* memory, and what the provider's management server did; a form stays as it is */
			this.refeed = data.follow(() => this.state(), 60, { on: 'services', rest: 60, feed: () => this.tab == 'cwmp' && this.voice?.cwmp?.installed ? 'voice' : [] });
		}
		this.follows = true;
		const jump = () => this.jump();

		if (this.jumps)
			window.removeEventListener('hashchange', this.jumps);
		window.addEventListener('hashchange', this.jumps = jump);
		net.onLeave(() => window.removeEventListener('hashchange', jump));
		requestAnimationFrame(() => this.jump());

		return this.root;
	},

	/* the boxes of the tab on show that tell of the router */
	state() {
		const fill = (shown, now) => shown.forEach((n, i) => { if (n?.isConnected && now[i]) renew.children(n, now[i]); });

		if (this.tab == 'general')
			return data.info().then((i) => { if (i?.memory) { this.info = i; fill([ this.mem ], [ this.memory() ]); } });
		if (this.tab != 'cwmp' || !this.voice?.cwmp?.installed)
			return Promise.resolve();
		return voice.status().then((v) => {
			if (!v?.cwmp?.installed) return;
			this.voice = v;
			fill(this.told || [], this.tells(v));
		});
	},

	/* #section -> its tab, and scroll there (and open the password form) */
	jump() {
		const at = location.hash.slice(1);
		const id = { maintenance: 'controls', reset: 'controls', firmware: 'controls', branding: 'advanced', tr069: 'cwmp' }[at] ?? ([ 'password', 'backups', 'controls', 'advanced', 'cwmp' ].includes(at) ? at : null);
		const tab = id == 'cwmp' ? id : id || at == 'general' ? 'general' : null;

		if (tab && tab != this.tab) {
			this.tab = tab;
			this.draw();
			this.refeed?.();
		}

		const node = id == 'cwmp' ? null : id && this.root.querySelector(`[data-sec="${id}"]`);

		if (id == 'password')
			this.pwOpen(true);

		node?.scrollIntoView({ block: 'start' });
	},

	/*
	 * Memory and the writable flash as two vessels, filled as far as they are
	 * used. Memory: used is what programs hold (total less MemAvailable); the
	 * file cache counts as free, the kernel gives it back on demand. Storage:
	 * /overlay (settings and added packages), from statvfs in KiB; free is what
	 * is available to new files. Apps have their own place on some firmware;
	 * the overlay is the settings' then.
	 */
	memory() {
		const m = this.info.memory, r = this.info.root;

		if (!m?.total)
			return '';

		const cache = Math.min((m.buffered || 0) + (m.cached || 0), m.available ?? Infinity);
		const avail = m.available ?? Math.min(m.total, (m.free || 0) + cache);
		const tile = (title, total, free, note) => {
			const used = Math.max(0, total - free), part = used / total;

			return E('div', { 'class': `u-mem${part > ELEVATED ? ' high' : ''}` }, [
				E('i', { 'style': `height:${Math.min(100, part * 100).toFixed(1)}%` }),
				E('span', {}, [ title ]), E('strong', {}, [ data.fmtBytes(used) ]),
				E('small', {}, [ _('%s free of %s').format(data.fmtBytes(free), data.fmtBytes(total)), note ? E('br') : '', note || '' ]) ]);
		};
		const tiles = [ tile(_('Memory'), m.total, avail, cache ? _('%s of it holds files for speed').format(data.fmtBytes(cache)) : null) ];

		if (r?.total)
			tiles.push(tile(this.apps ? _('Storage for Settings') : _('Storage'), r.total * 1024, (r.avail ?? r.free) * 1024));
		if (this.apps)
			tiles.push(tile(_('Storage for Apps'), this.apps.size, this.apps.avail ?? this.apps.free));

		return set.box(E('span', {}, [ _('Memory and Storage'), ' ', E('span', { 'class': 'u-muted' }, [ this.board.model || '' ]) ]), null, [
			E('div', { 'class': 'u-mem-key' }, [ E('span', { 'class': 'ok' }, [ _('Normal') ]), E('span', { 'class': 'high' }, [ _('Elevated') ]) ]),
			E('div', { 'class': 'u-mems' }, tiles) ], null, 'mgmt-mem');
	},

	draw() {
		const sys = uci.sections('system', 'system')[0] || {};
		const ntp = uci.get('system', 'ntp') || {};
		const f = new set.Form();
		const zn = Object.keys(this.zones).sort();
		const lang = uci.get('luci', 'main') ? uci.get('luci', 'main', 'lang') || 'auto' : null;
		const langs = Object.entries(Object.assign({ en: 'English' }, uci.get('luci', 'languages'))).filter(([ k ]) => k[0] != '.');
		const ssh = uci.sections('dropbear', 'dropbear');
		const sshOn = ssh.some((d) => d.enable != '0');

		if (sys.zonename && zn.indexOf(sys.zonename) < 0) zn.unshift(sys.zonename);

		f.input('hostname', _('Name'), sys.hostname || '', { validate: (v) => set.vHost(v) });
		f.select('zonename', _('Location / Time Zone'), sys.zonename || 'UTC', zn.map((z) => [ z, z.replace(/_/g, ' ') ]));
		country.field(f, _('Country/Region'), { helpPopover: true, help: _('Sets the WiFi radio rules (channels and transmit power) on every radio. Other country choices, such as the phone\'s tones, start with it.') });
		if (lang != null)
			f.select('lang', _('Language'), lang, [ [ 'auto', _('Same as this browser') ] ].concat(langs));
		f.check('ntp', _('Network Time Protocol (NTP)'), ntp.enabled != '0', _('Auto'));
		f.input('servers', _('NTP Servers'), L.toArray(ntp.server).join(' '), { show: (v) => v.ntp,
			validate: (v) => v.split(/\s+/).filter(Boolean).length ? null : _('Enter at least one server.') });
		f.check('ntpd', _('NTP Server for Clients'), ntp.enable_server == '1', _('Answer time requests from the local network'), { show: (v) => v.ntp });
		if (ssh.length)
			f.check('ssh', _('SSH'), sshOn, _('SSH server (dropbear)'), { helpPopover: true, help: _('Turning it off also stops SSH logins with a key.') });

		const general = set.editor({
			flat: true,
			form: f,
			back: () => { [ 'system', 'dropbear', 'luci', 'wireless', 'cortex' ].forEach((c) => uci.unload(c)); Promise.all([ uci.load('system'), set.quiet(uci.load('dropbear'), null),
				set.quiet(uci.load('luci'), null), set.quiet(uci.load('wireless'), null), set.quiet(uci.load('cortex'), null) ]).then(() => this.draw()); },
			save: (v) => {
				const sid = sys['.name'];

				set.put('system', sid, 'hostname', v.hostname);

				country.put(v.country);

				if (v.lang != null && v.lang != lang)
					set.put('luci', 'main', 'lang', v.lang);

				if (v.zonename != (sys.zonename || 'UTC')) {
					set.put('system', sid, 'zonename', v.zonename);
					set.put('system', sid, 'timezone', this.zones[v.zonename]?.tzstring || 'UTC0');
				}

				if (v.ssh != null && v.ssh != sshOn)
					ssh.forEach((d) => set.put('dropbear', d['.name'], 'enable', v.ssh ? (d.enable == '1' ? '1' : null) : '0'));

				if (!uci.get('system', 'ntp'))
					uci.add('system', 'timeserver', 'ntp');

				set.put('system', 'ntp', 'enabled', v.ntp ? (ntp.enabled == '1' ? '1' : null) : '0');
				set.put('system', 'ntp', 'server', v.ntp ? v.servers.split(/\s+/).filter(Boolean) : L.toArray(ntp.server));
				set.put('system', 'ntp', 'enable_server', v.ntp && v.ntpd ? '1' : (ntp.enable_server == '0' ? '0' : null));
			}
		});

		const tab = this.tab ||= 'general';

		dom.content(this.root, [
			cui.cap(TABS, tab, (t) => { this.tab = t; history.replaceState(null, '', `#${t}`); this.draw(); this.refeed?.(); }, 'u-stabs'),
			...(tab == 'cwmp' ? [ this.section('cwmp', null, this.cwmp()) ] :
				[ this.mem = this.memory(), general, this.section('backups', null, this.backups()),
					this.section('advanced', _('Advanced'), this.advanced()), this.section('controls', _('Controls'), this.controls()) ])
		]);
	},

	section(id, title, rows) {
		return E('div', { 'class': 'u-form', 'data-sec': id }, [ title ? E('div', { 'class': 'u-fhead' }, [ title ]) : '' ].concat(rows));
	},

	row(label, ctl, cls) {
		return E('div', { 'class': `u-frow${cls ? ` ${cls}` : ''}` }, [ E('div', { 'class': 'u-flabel' }, [ label ]), E('div', { 'class': 'u-fctl u-fstatic' }, Array.isArray(ctl) ? ctl : [ ctl ]) ]);
	},

	link(icon, label, o) {
		return E(o.href ? 'a' : 'button', Object.assign({ 'class': 'u-link u-bk-act' }, o.href ? { 'href': o.href } : { 'type': 'button', 'click': o.click }),
			[ icon ? data.icon(icon) : '', E('span', {}, [ label ]) ]);
	},

	/*
	 * Backup Files: Download streams LuCI's configuration archive
	 * (cgi-backup, as System › Backup / Flash Firmware does); Restore goes to
	 * LuCI's restore, which checks the archive and asks before it reboots.
	 */
	backups() {
		const download = (ev) => {
			const form = E('form', { 'method': 'post', 'action': `${L.env.cgi_base}/cgi-backup`, 'enctype': 'application/x-www-form-urlencoded' },
				E('input', { 'type': 'hidden', 'name': 'sessionid', 'value': rpc.getSessionID() }));

			ev.currentTarget.parentNode.appendChild(form);
			form.submit();
			form.remove();
		};

		return [
			this.row(_('Backup Files'), E('div', { 'class': 'u-bk-col' }, [
				this.link(null, _('Download Backup'), { click: download }),
				this.link(null, _('Restore from Backup'), { href: L.url('admin/system/flash') }),
				E('p', { 'class': 'u-fhelp' }, [ _('Backups are downloaded to this computer and are not stored on the router. Restoring a backup reboots the router.') ])
			]))
		];
	},

	pwOpen(on) {
		if (this.pw) this.pw.hidden = !on;
		if (on) this.pw?.querySelector('input')?.focus();
	},

	/* password (applied at once through rpcd, like LuCI's own page), appearance, logo */
	advanced() {
		const nopw = !!document.getElementById('u-nopw');
		const pf = new set.Form();
		const pmsg = E('div', { 'class': 'u-acts-msg', 'role': 'status' });
		const leds = uci.sections('system', 'led').length;

		pf.input('pw', _('New Password'), '', { password: true, validate: (v) => set.vAdminPw(v) });
		pf.input('pw2', _('Confirm Password'), '', { password: true, validate: (v, a) => v == a.pw ? null : _('The passwords do not match.') });
		pf.text('', E('button', { 'type': 'button', 'class': 'btn cbi-button-positive', 'click': () => {
			if (!pf.validate()) return;

			set.setPassword('root', pf.values().pw).then((ok) => {
				dom.content(pmsg, ok ? _('Password set. Log in with it from now on.') : _('The password could not be set.'));
				pmsg.className = `u-acts-msg ${ok ? 'u-ok' : 'u-bad'}`;
			});
		} }, [ _('Set Password') ]));
		pf.refresh();
		this.pw = E('div', { 'class': 'u-mgmt-pw', 'data-sec': 'password', 'hidden': nopw ? null : '' }, [
			E('p', { 'class': 'u-muted' }, [ _('The password of the root account, for this web interface and SSH.') ]), pf.node, pmsg ]);

		const mode = document.documentElement.getAttribute('data-cx-mode') || 'auto';
		const af = new set.Form(() => {
			const v = af.values();

			window.cortexSetMode?.(v.mode);

			/* applied at once, for every browser (cortex-clientid) */
			if (v.devIcons != this.devIcons)
				data.setDeviceIcons(v.devIcons).then((on) => { this.devIcons = on; }).catch(() => {});
			if (v.ispOn != this.ispOn)
				callIspSet(!!v.ispOn).then((r) => { this.ispOn = r?.enabled !== false; }).catch(() => {});
		});

		af.radios('mode', _('Theme'), mode, [ [ 'light', _('Light') ], [ 'dark', _('Dark') ], [ 'auto', _('System') ] ],
			{ helpPopover: true, help: _('Saved in this browser.') });
		af.check('devIcons', _('Device icons from ui.com'), this.devIcons, _('Show product pictures of clients'), {
			helpPopover: true, help: _('Client pictures are loaded by the browser from Ubiquiti\'s server (static.ui.com); the router downloads Ubiquiti\'s device list once a day to match clients. Off: the built-in icons only, nothing is fetched.')
		});
		af.check('ispOn', _('ISP lookup'), this.ispOn, _('Show the name and logo of your Internet provider'), {
			helpPopover: true, help: _('The router asks Cloudflare (speed.cloudflare.com) once a day, and when the Internet connection changes, for the AS number of its public address, and names it from a built-in list of Indian providers. For a line that is passed on to another router it asks Team Cymru (cymru.com, over DNS) instead, with the first 32 bits of the line\'s IPv6 prefix, and once more with the first 40 if nobody is known for those: a part that many customers share, never your whole prefix. The browser loads the logo from Ubiquiti\'s server (static.ui.com). Off: nothing is fetched.')
		});
		af.text(_('Custom Logo'), brand.control(), { help: _('Shown in the header and on the login page. %s, up to %d KB; SVGs with scripts or external links are refused. Kept over firmware upgrades.')
			.format(brand.LOGO_TYPES.map((t) => t.toUpperCase()).join(_(' or ')), brand.LOGO_MAX / 1024) });

		return [
			this.row(_('Password'), [
				nopw ? set.info(_('No administrator password is set. Anyone on your network can sign in and change this router.')) : '',
				this.link(null, _('Change Password'), { click: () => this.pwOpen(this.pw.hidden) })
			], nopw ? 'warn' : null),
			this.pw,
			af.node,
			this.row(_('LED / Screen'), this.link(null, leds ? _('LEDs: %d configured').format(leds) : _('LED Configuration'), { href: L.url('admin/system/leds') })),
			this.row(_('More'), E('div', { 'class': 'u-bk-col' }, [
				this.link(null, _('Scheduled Tasks'), { href: L.url('admin/system/crontab') }),
				this.link(null, _('All system settings (LuCI)'), { href: L.url('admin/system/system') })
			]))
		];
	},

	tells(st) {
		return [ set.box(_('TR-069 Status'), 'server-cog', voice.session(st), null, 'mgmt-cwmp-status'),
			set.box(_('Settings Pushed by the Provider'), 'list-checks', voice.record(st), null, 'mgmt-cwmp-record') ];
	},

	/* TR-069 (g2425g-cwmp through cortex.voice): settings, status, record */
	cwmp() {
		const st = this.voice;

		if (st?.late)
			return [ this.row(_('TR-069'), E('span', { 'class': 'u-muted' }, [ '…' ])) ];
		if (!st?.cwmp?.installed)
			return [ this.row(_('TR-069'), E('span', { 'class': 'u-muted' }, [ _('Not included in this firmware.') ])) ];

		return [
			voice.bar(),
			...voice.management(st),
			...(this.told = this.tells(st))
		];
	},

	/* in a place of its own: a new state leaves what is typed elsewhere alone */
	slotDraw(s) {
		this.slot = s;
		this.slotBox.hidden = !s;
		dom.content(this.slotBox, s ? set.box(_('Firmware slots'), 'hard-drive', slot.card(s, (n) => this.slotDraw(n), upd.guide(this.upd))) : '');
		return this.slotBox;
	},

	/* firmware slots, the setup wizard and a restart with a confirmation */
	controls() {
		const reboot = (ev) => {
			const opener = ev.currentTarget;
			const close = () => { ui.hideModal(); opener.focus(); };
			const cancel = E('button', { 'type': 'button', 'class': 'btn', 'click': close }, [ _('Cancel') ]);

			ui.showModal(_('Restart the router?'), [
				E('p', {}, [ _('The router restarts now. Every device loses its connection for about two minutes.') ]),
				slot.isChecking(this.slot) ? E('p', {}, [ E('strong', {}, [ _('The router is still checking its new firmware: a restart now starts %s.').format(slot.back(this.slot)) ]) ]) : '',
				E('div', { 'class': 'button-row' }, [ cancel,
					E('button', { 'type': 'button', 'class': 'btn cbi-button-negative important', 'click': () => set.reboot().then((r) => {
						if (r != 0) throw new Error(_('The reboot command failed with code %d').format(r));

						ui.showModal(_('Rebooting…'), [ E('p', { 'class': 'spinning' }, [ _('Waiting for the router to come back…') ]) ]);
						window.setTimeout(() => ui.awaitReconnect(), 15000);
					}).catch((e) => { ui.hideModal(); ui.addNotification(null, E('p', {}, [ e.message ])); }) }, [ _('Restart') ])
				])
			]);
			requestAnimationFrame(() => requestAnimationFrame(() => {
				if (cancel.isConnected && document.body.classList.contains('modal-overlay-active'))
					cancel.focus();
			}));
		};

		return [
			this.slotDraw(this.slot),
			this.row(_('Firmware'), this.link(null, _('Updates') + ' ›', { href: L.url('admin/settings/updates') })),
			this.row(_('Setup'), this.link('list-checks', _('Run setup again'), { href: L.url('admin/setup') })),
			this.canReport ? this.row(_('Support'), E('div', { 'class': 'u-bk-col' }, [ report.button(),
				E('p', { 'class': 'u-fhelp' }, [ _('Makes a report of the router\'s status and logs with private details hidden, and opens a GitHub issue for it.') ]) ])) : '',
			this.row(_('Restart'), E('button', { 'type': 'button', 'class': 'btn u-danger', 'click': reboot }, [ data.icon('power'), ' ', _('Restart') ])),
			this.canReset ? this.row(_('Factory Reset'), E('div', { 'class': 'u-bk-col' }, [ reset.button(),
				E('p', { 'class': 'u-fhelp' }, [ _('Erases all settings and restarts, like holding the RESET button for 5 seconds.') ]) ])) : ''
		];
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
