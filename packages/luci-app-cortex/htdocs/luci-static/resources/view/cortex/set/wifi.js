'use strict';
'require view';
'require dom';
'require uci';
'require cortex.data as data';
'require cortex.set as set';
'require cortex.vlan as vlan';
'require cortex.vlanui as vui';

/*
 * Settings > WiFi: WiFi networks (one row per name, broadcast on one or
 * more radios: OpenWrt keeps one wifi-iface per radio) and the radios
 * (wifi-device: channel, width, power). Edits are staged as UCI changes.
 * Licensed to the public under the Apache License 2.0.
 */

const BAND = { '2g': '2.4 GHz', '5g': '5 GHz', '6g': '6 GHz', '60g': '60 GHz' };
const SEC = [ [ 'psk2', 'WPA2' ], [ 'sae-mixed', 'WPA2/WPA3' ], [ 'sae', 'WPA3' ], [ 'owe', _('Enhanced Open') ], [ 'none', _('Open') ] ];
const SEC_NAME = { psk: 'WPA', psk2: 'WPA2', 'psk-mixed': 'WPA/WPA2', sae: 'WPA3', 'sae-mixed': 'WPA2/WPA3', owe: _('Enhanced Open'), none: _('Open'),
	wpa: 'WPA Enterprise', wpa2: 'WPA2 Enterprise', wpa3: 'WPA3 Enterprise', 'wpa3-mixed': 'WPA2/WPA3 Enterprise' };

/* hostapd's PMF default for each protocol (netifd) */
const PMF = { psk2: '0', 'sae-mixed': '1', sae: '2', owe: '2' };

const enc = (s) => String(s?.encryption || 'none').split('+')[0];
const on = (v) => v == '1' || v === true;

return view.extend({
	load() {
		return Promise.all([ set.useStyles(), uci.load([ 'wireless', 'network' ]), set.radios(), data.load() ]);
	},

	render([ , , radios, snap ]) {
		this.rinfo = radios || {};
		this.snap = snap;
		this.root = E('div', { 'class': 'u-set' });

		const m = /^#radio=(\w+)/.exec(location.hash);

		if (m) this.editRadio(m[1]); else if (location.hash == '#new') this.edit(null); else this.list();

		return this.root;
	},

	devices() {
		return uci.sections('wireless', 'wifi-device').map((d) => Object.assign({}, d, {
			band: d.band || this.rinfo[d['.name']]?.config?.band || (/^11a/.test(d.hwmode) ? '5g' : '2g')
		}));
	},

	/* wifi-iface sections grouped by name (access points) */
	groups() {
		const by = {};

		uci.sections('wireless', 'wifi-iface').forEach((s) => {
			const k = (s.mode || 'ap') == 'ap' ? `ap\0${s.ssid}` : `x\0${s['.name']}`;

			(by[k] ??= { ssid: s.ssid || '?', mode: s.mode || 'ap', ifaces: [] }).ifaces.push(s);
		});

		return Object.values(by);
	},

	clients(g) {
		const secs = g.ifaces.map((s) => s['.name']);

		return (this.snap?.wifaces || []).filter((w) => secs.indexOf(w.section) >= 0).reduce((n, w) => n + w.clients.length, 0);
	},

	list() {
		const devs = this.devices();
		const band = (s) => BAND[devs.filter((d) => d['.name'] == s.device)[0]?.band] || s.device;
		const groups = this.groups();
		const allOff = devs.length && devs.every((d) => on(d.disabled));

		history.replaceState(null, '', location.pathname);
		dom.content(this.root, [
			set.box(null, null, set.table([
				[ _('Name'), (g) => E('strong', {}, [ g.ssid ]) ],
				[ _('Network'), (g) => L.toArray(g.ifaces[0].network).map((n) => this.netName(n)).join(', ') ],
				[ _('Broadcasting APs'), (g) => this.snap && g.mode == 'ap' ?
					(this.snap.wifaces.some((w) => w.up && g.ifaces.some((s) => s['.name'] == w.section)) ? 1 : 0) : null ],
				[ _('Radio Band'), (g) => E('span', { 'class': 'u-chips-ro' }, g.ifaces.map((s) => set.chip(band(s), on(s.disabled) ? 'off' : ''))) ],
				[ _('Clients'), (g) => String(this.clients(g)) ],
				[ _('Security'), (g) => g.mode == 'ap' ? (SEC_NAME[enc(g.ifaces[0])] || enc(g.ifaces[0])) : `${_('Mode')}: ${g.mode}` ]
			], groups, (g) => g.mode == 'ap' ? this.edit(g) : location.href = L.url('admin/network/wireless'),
			devs.length ? _('No WiFi networks yet.') : _('This router has no WiFi radios.')), [ devs.length && [ _('Create New'), () => this.edit(null) ] ]),
			allOff ? set.info(_('All WiFi radios are turned off, so no WiFi network is broadcast. Turn a radio on under Radios.')) : '',
			devs.length ? set.box(_('Radios'), 'wifi', set.table([
				[ _('Radio'), (d) => E('span', { 'class': 'u-two' }, [ E('strong', {}, [ BAND[d.band] || d.band ]), E('small', {}, [ `${d['.name']} · ${this.rinfo[d['.name']]?.iwinfo?.hardware?.name || ''}` ]) ]) ],
				[ _('Channel'), (d) => d.channel == 'auto' || !d.channel ? _('Auto') : String(d.channel) ],
				[ _('Channel Width'), (d) => (/(\d+)$/.exec(d.htmode || '') || [])[1] ? `${/(\d+)$/.exec(d.htmode)[1]} MHz` : '-' ],
				[ _('Transmit Power'), (d) => d.txpower ? `${d.txpower} dBm` : _('Auto') ],
				[ _('Status'), (d) => set.status(!on(d.disabled)) ]
			], devs, (d) => this.editRadio(d['.name']))) : '',
			set.links([ [ _('Advanced WiFi settings (LuCI)'), L.url('admin/network/wireless') ] ])
		]);
	},

	/* "GUEST (VLAN 20)": an SSID on a VLAN network joins the LAN bridge as an
	   untagged member of that VLAN (netifd, through br-lan.N) */
	netName(n) {
		this.vm ??= vlan.model(vui.io);

		const v = this.vm?.vidOfNet(n);

		return v != null && this.vm.nets.length > 1 ? `${vui.label(n)} (VLAN ${v})` : vui.label(n);
	},

	nets() {
		return uci.sections('network', 'interface').map((s) => s['.name']).filter((n) => n != 'loopback').map((n) => [ n, this.netName(n) ]);
	},

	edit(g) {
		const devs = this.devices();
		const s0 = g ? g.ifaces[0] : {};
		/* PMF follows the protocol (WPA3/OWE: required, WPA2/WPA3: optional) unless set by hand */
		let lastEnc = null;
		const f = new set.Form((form) => {
			const v = form.values(), pf = form.rows.filter((r) => r.key == 'pmf')[0];

			if (lastEnc != null && v.encryption != lastEnc && pf && PMF[v.encryption]) {
				const r = pf.row.querySelector(`input[value="${PMF[v.encryption]}"]`);

				if (r) r.checked = true;
			}

			lastEnc = v.encryption;
		});
		const e = g ? enc(s0) : 'psk2';

		f.input('ssid', _('Name'), g ? g.ssid : '', { validate: (v) => v && new TextEncoder().encode(v).length <= 32 ? null : _('Enter a name of 1-32 bytes.') });
		f.input('key', _('Password'), s0.key || '', { password: true, show: (v) => v.encryption != 'none' && v.encryption != 'owe',
			validate: (v) => v.length >= 8 && v.length <= 63 ? null : _('Use 8-63 characters.') });
		f.select('network', _('Network'), L.toArray(s0.network)[0] || 'lan', this.nets(), {
			help: _('Clients of this WiFi join that network; on a VLAN network the WiFi is an untagged member of its VLAN on the LAN bridge.') });
		f.multi('radios', _('Radios'), g ? g.ifaces.map((s) => s.device) : devs.map((d) => d['.name']),
			devs.map((d) => [ d['.name'], `${BAND[d.band] || d.band}${on(d.disabled) ? ` (${_('radio off')})` : ''}` ]),
			{ validate: (v) => v.length ? null : _('Select at least one radio.') });
		f.check('enabled', _('Enabled'), g ? g.ifaces.some((s) => !on(s.disabled)) : true, _('Broadcast this WiFi network'),
			{ help: devs.some((d) => on(d.disabled)) ? _('A radio that is turned off broadcasts nothing; see Radios.') : null });
		f.fold();
		f.radios('encryption', _('Security Protocol'), SEC.some((x) => x[0] == e) ? e : 'psk2', SEC, { adv: true });
		f.check('hidden', _('Hide WiFi Name'), on(s0.hidden), _('Do not broadcast the name'), { adv: true });
		f.check('isolate', _('Client Device Isolation'), on(s0.isolate), _('Devices on this WiFi cannot reach each other'), { adv: true });
		f.radios('pmf', _('Protected Management Frames'), s0.ieee80211w ?? PMF[e] ?? '0',
			[ [ '0', _('Disabled') ], [ '1', _('Optional') ], [ '2', _('Required') ] ],
			{ adv: true, show: (v) => v.encryption != 'none', validate: (v, all) => (all.encryption == 'sae' || all.encryption == 'owe') && v != '2' ? _('%s requires PMF.').format(SEC_NAME[all.encryption]) : null });
		f.input('dtim', _('DTIM Period'), s0.dtim_period || '2', { adv: true,
			validate: (v) => /^\d+$/.test(v) && +v >= 1 && +v <= 255 ? null : _('Enter 1-255.') });

		lastEnc = f.values().encryption;

		dom.content(this.root, set.editor({
			title: g ? g.ssid : _('Create New WiFi'),
			creating: !g,
			form: f,
			back: () => this.list(),
			saved: () => this.list(),
			save: (v) => this.save(g, v),
			remove: g ? () => g.ifaces.forEach((s) => uci.remove('wireless', s['.name'])) : null,
			removeLabel: _('Remove WiFi'),
			removeText: _('Remove the WiFi network %s from every radio?').format(g?.ssid)
		}));
	},

	save(g, v) {
		this.devices().forEach((d) => {
			const name = d['.name'];
			const ex = g ? g.ifaces.filter((s) => s.device == name)[0] : null;

			if (v.radios.indexOf(name) < 0) {
				if (ex) uci.remove('wireless', ex['.name']);
				return;
			}

			const sid = ex ? ex['.name'] : uci.add('wireless', 'wifi-iface');
			const put = (k, val) => set.put('wireless', sid, k, val);
			const open = v.encryption == 'none' || v.encryption == 'owe';

			if (!ex) {
				put('device', name);
				put('mode', 'ap');
			}

			put('ssid', v.ssid);
			put('network', v.network);
			put('encryption', v.encryption);
			put('key', open ? null : v.key);
			put('hidden', v.hidden ? '1' : null);
			put('isolate', v.isolate ? '1' : null);
			put('ieee80211w', v.encryption == 'none' || (ex?.ieee80211w == null && v.pmf == PMF[v.encryption]) ? null : v.pmf);
			put('dtim_period', v.dtim == '2' ? null : v.dtim);
			put('disabled', v.enabled ? (ex?.disabled == '0' ? '0' : null) : '1');
		});
	},

	editRadio(name) {
		const d = this.devices().filter((x) => x['.name'] == name)[0];

		if (!d)
			return this.list();

		const info = this.rinfo[name]?.iwinfo || {};
		const modes = info.htmodes || [ 'HT20' ];
		/* HT on 2.4 GHz, VHT on 5 GHz, as iwinfo reports them. No HE/EHT (neither radio has it), and
		   nothing wider than 80 MHz: mt76 advertises VHT160 / 80+80 on the 2x2 MT7663, but the
		   choices stop at 80, which is what the chip does reliably. A wider configured value is kept. */
		const fam = [ 'VHT', 'HT' ].filter((p) => modes.some((m) => new RegExp(`^${p}\\d+$`).test(m)))[0] || 'HT';
		const curW = (/(\d+)$/.exec(d.htmode || '') || [])[1];
		const widths = modes.filter((m) => new RegExp(`^${fam}\\d+$`).test(m)).map((m) => m.slice(fam.length))
			.filter((w) => +w <= 80 || w == curW);

		if (curW && widths.indexOf(curW) < 0) widths.push(curW);

		history.replaceState(null, '', `#radio=${name}`);
		dom.content(this.root, E('div', { 'class': 'u-muted' }, [ _('Loading…') ]));

		return Promise.all([ set.freqs(name), set.powers(name) ]).then(([ freqs, powers ]) => {
			const f = new set.Form();
			const chans = [ [ 'auto', _('Auto') ] ].concat(freqs.filter((c) => !c.restricted).map((c) => [ String(c.channel), `${c.channel} (${c.mhz} MHz)` ]));

			if (d.channel && d.channel != 'auto' && !chans.some((c) => c[0] == String(d.channel)))
				chans.push([ String(d.channel), String(d.channel) ]);

			f.text(_('Radio'), `${BAND[d.band] || d.band} · ${info.hardware?.name || name} (${info.hwmodes_text || ''})`);
			f.check('enabled', _('Enabled'), !on(d.disabled), _('Radio on'),
				{ help: _('Turning a radio on starts broadcasting every enabled WiFi network on it.') });
			f.select('channel', _('Channel'), d.channel || 'auto', chans);
			f.chips('width', _('Channel Width'), curW || widths[0], widths.map((w) => [ w, _('%s MHz').format(w) ]), {
				helpPopover: true, help: _('Available widths depend on the radio and driver. Unsupported widths and PHY modes are unavailable.') });
			f.select('txpower', _('Transmit Power'), d.txpower || '', [ [ '', _('Auto') ] ].concat(powers.map((p) => [ String(p.dbm), `${p.dbm} dBm (${p.mw} mW)` ])));
			f.input('country', _('Country Code'), d.country || '', { placeholder: info.country || '00',
				validate: (v) => !v || /^[A-Z]{2}$/.test(v) ? null : _('Use a two-letter code, e.g. DE.') });

			dom.content(this.root, set.editor({
				title: `${_('Radio')} ${BAND[d.band] || name}`,
				form: f,
				back: () => this.list(),
				save: (v) => {
					const put = (k, val) => set.put('wireless', name, k, val);

					put('disabled', v.enabled ? (d.disabled == '0' ? '0' : null) : '1');
					put('channel', v.channel);
					put('htmode', v.width == curW ? d.htmode : `${fam}${v.width}`);
					put('txpower', v.txpower);
					put('country', v.country);
				}
			}));
		});
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
