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
const SEC = [
	[ 'sae-mixed', _('WPA2/WPA3 Personal (Recommended)') ],
	[ 'sae', _('WPA3 Personal') ],
	[ 'psk2', _('WPA2 Personal') ],
	[ 'owe', _('Enhanced Open (No Password)') ],
	[ 'none', _('Open (No Password)') ]
];
const SEC_NAME = { psk: 'WPA', psk2: 'WPA2', 'psk-mixed': 'WPA/WPA2', sae: 'WPA3', 'sae-mixed': 'WPA2/WPA3', owe: _('Enhanced Open'), none: _('Open'),
	wpa: 'WPA Enterprise', wpa2: 'WPA2 Enterprise', wpa3: 'WPA3 Enterprise', 'wpa3-mixed': 'WPA2/WPA3 Enterprise' };

/* hostapd's PMF default for each protocol (netifd) */
const PMF = { psk2: '0', 'sae-mixed': '1', sae: '2', owe: '2' };

const enc = (s) => String(s?.encryption || 'none').split('+')[0];
const on = (v) => v == '1' || v === true;
const personal = (v) => v == 'psk2' || v == 'sae-mixed' || v == 'sae';

return view.extend({
	load() {
		return Promise.all([ set.useStyles(), uci.load([ 'wireless', 'network', 'firewall' ]), set.radios(), data.load() ]).then((r) =>
			Promise.all(uci.sections('wireless', 'wifi-device').map((d) => set.freqs(d['.name']))).then((f) => r.concat([ f ])));
	},

	render([ , , radios, snap, freqs ]) {
		this.rinfo = radios || {};
		this.freq = {};
		uci.sections('wireless', 'wifi-device').forEach((d, i) => this.freq[d['.name']] = (freqs || [])[i] || []);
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
				[ _('Broadcasting APs'), (g) => this.snap?.wifaces && g.mode == 'ap' ?
					(this.snap.wifaces.some((w) => w.up && g.ifaces.some((s) => s['.name'] == w.section)) ? 1 : 0) : null ],
				[ _('Radio Band'), (g) => E('span', { 'class': 'u-chips-ro' }, g.ifaces.map((s) => set.chip(band(s), on(s.disabled) ? 'off' : ''))) ],
				[ _('Clients'), (g) => String(this.clients(g)) ],
				[ _('Security'), (g) => g.mode == 'ap' ? (SEC_NAME[enc(g.ifaces[0])] || enc(g.ifaces[0])) : `${_('Mode')}: ${g.mode}` ]
			], groups, (g) => g.mode == 'ap' ? this.edit(g) : location.href = L.url('admin/network/wireless'),
			devs.length ? _('No WiFi networks yet.') : _('This router has no WiFi radios.')), [ devs.length && [ _('Create New'), () => this.edit(null) ], [ _('Manage'), L.url('admin/network/wireless') ] ]),
			allOff ? set.info(_('All WiFi radios are turned off, so no WiFi network is broadcast. Turn a radio on from its band below.')) : '',
			devs.length ? this.plan(devs) : '',
			devs.length ? this.globals(devs) : '',
			set.links([ [ _('Advanced WiFi settings (LuCI)'), L.url('admin/network/wireless') ] ])
		]);
	},

	/*
	 * WF02: the 10.6 Channel Plan. One grid per radio from iwinfo's
	 * frequency list: a row per channel width with the channel blocks that
	 * width uses. A block is "Not available" when the regulatory flags rule
	 * it out (no_ir, no_ht40±, no_80mhz, no_160mhz); "In Use" only while the
	 * radio is on. Channel exclusion has no OpenWrt equivalent here, so the
	 * cells are read-only; the band label opens the radio editor.
	 */
	plan(devs) {
		const grids = devs.map((d) => {
			const fl = (this.freq[d['.name']] || []).filter((c) => c.channel);
			if (!fl.length)
				return E('div', { 'class': 'u-cp-band' }, [ E('div', { 'class': 'u-cp-h' }, [ E('button', { 'type': 'button', 'class': 'u-link', 'click': () => this.editRadio(d['.name']) }, [ BAND[d.band] || d.band ]) ]),
					E('div', { 'class': 'u-muted' }, [ _('The driver did not report a channel list.') ]) ]);

			const info = this.rinfo[d['.name']]?.iwinfo || {};
			const fam = (info.htmodes || []).some((m) => /^VHT/.test(m)) ? 'VHT' : 'HT';
			const max = Math.max(20, ...(info.htmodes || [ 'HT20' ]).filter((m) => m.indexOf(fam) == 0).map((m) => +m.slice(fam.length) || 20));
			const curW = +((/(\d+)$/.exec(d.htmode || '') || [])[1] || 20);
			/* the same widths the radio editor offers: up to 80 MHz, plus a wider configured one */
			const widths = [ 20, 40, 80, 160 ].filter((w) => w <= max && (w <= 80 || w == curW) && (d.band != '2g' || w <= 40));
			const curC = d.channel && d.channel != 'auto' ? +d.channel : null;
			const live = !on(d.disabled);
			const flag = (c, f) => (c.flags || []).indexOf(f) >= 0;
			const ok = (c, w) => !c.restricted && !flag(c, 'no_ir') && (w < 40 || !(flag(c, 'no_ht40+') && flag(c, 'no_ht40-'))) &&
				(w < 80 || !flag(c, 'no_80mhz')) && (w < 160 || !flag(c, 'no_160mhz'));
			const col = (ch) => fl.findIndex((c) => c.channel == ch);
			const cell = (cs, w) => {
				const avail = cs.every((c) => ok(c, w));
				const used = live && curW == w && cs.some((c) => c.channel == curC);
				const st = used ? 'use' : avail ? 'on' : 'na';
				const label = cs.length > 1 ? `${cs[0].channel}-${cs[cs.length - 1].channel}` : String(cs[0].channel);
				return E('span', { 'class': `u-cp-c u-cp-${st}`, 'style': `grid-column:${col(cs[0].channel) + 2} / span ${cs.length}`,
					'title': `${label} · ${w} MHz · ${used ? _('In Use') : avail ? _('Enabled') : _('Not available')}` });
			};
			const rows = widths.map((w) => {
				let blocks;
				if (d.band == '2g' || w == 20)
					blocks = fl.map((c) => [ c ]);
				else {
					const n = w / 20, by = {};
					fl.forEach((c) => (by[Math.floor((c.channel - 36) / (4 * n))] ??= []).push(c));
					blocks = Object.values(by).filter((b) => b.length == n && b.every((c, i) => !i || c.channel == b[i - 1].channel + 4));
				}
				return [ E('span', { 'class': 'u-cp-w' }, [ `${w} MHz` ]), ...blocks.map((b) => cell(b, w)) ];
			});
			const lo = Math.min(...fl.map((c) => c.mhz)), hi = Math.max(...fl.map((c) => c.mhz));

			return E('div', { 'class': 'u-cp-band' }, [
				E('div', { 'class': 'u-cp-h' }, [
					E('button', { 'type': 'button', 'class': 'u-link', 'data-tip': _('Edit this radio'), 'click': () => this.editRadio(d['.name']) }, [ BAND[d.band] || d.band ]),
					E('span', { 'class': 'u-muted' }, [ `${lo}-${hi} MHz` ]), live ? '' : E('span', { 'class': 'u-chip off' }, [ _('Radio Off') ]) ]),
				E('div', { 'class': 'u-cp-grid', 'style': `grid-template-columns:56px repeat(${fl.length}, minmax(14px, 1fr))` }, [
					E('span', { 'class': 'u-cp-w' }, [ _('Channels') ]), ...fl.map((c) => E('span', { 'class': 'u-cp-n' }, [ String(c.channel) ])),
					...[].concat(...rows)
				])
			]);
		});

		return set.box(_('Channel Plan'), null, [
			E('div', { 'class': 'u-muted u-cp-sub' }, [ _('Channel exclusion is not available on this router; pick a channel in the radio editor.') ]),
			E('div', { 'class': 'u-cp' }, grids),
			E('div', { 'class': 'u-cp-legend' }, [ [ 'use', _('In Use') ], [ 'on', _('Enabled') ], [ 'na', _('Not available') ] ]
				.map(([ k, t ]) => E('span', {}, [ E('i', { 'class': `u-cp-${k}` }), t ]))),
			E('div', { 'class': 'u-slinks' }, [ E('button', { 'type': 'button', 'class': 'u-link', 'disabled': '', 'data-tip': _('Nothing is excluded.') }, [ _('Restore to Defaults') ]) ])
		]);
	},

	/*
	 * WF02: the page-wide AP settings under the plan. Channel widths are the
	 * radios' real htmode; a band opens its radio editor (channel, width,
	 * power, on/off). Meshing, speed limits and the vendor app features have
	 * no installed equivalent and are shown unavailable.
	 */
	globals(devs) {
		const na = (t) => _('%s is not available on this router.').format(t);
		const radio = (name, items, cur, tip) => E('div', { 'class': 'u-fradios' }, items.map(([ v, t ]) =>
			E('label', { 'class': 'u-fcheck u-fdis', 'data-tip': tip }, [
				E('input', { 'type': 'radio', 'name': name, 'disabled': '', 'checked': v == cur ? '' : null }), E('span', {}, [ t ]) ])));
		const check = (on_, tip, text) => E('label', { 'class': 'u-fcheck u-fdis', 'data-tip': tip }, [
			E('input', { 'type': 'checkbox', 'disabled': '', 'checked': on_ ? '' : null }), text ? E('span', {}, [ text ]) : '' ]);
		const row = (label, ctl) => E('div', { 'class': 'u-frow' }, [ E('div', { 'class': 'u-flabel' }, [ label ]), E('div', { 'class': 'u-fctl' }, [ ctl ]) ]);
		const widthsOf = (d) => {
			const info = this.rinfo[d['.name']]?.iwinfo || {};
			const fam = (info.htmodes || []).some((m) => /^VHT/.test(m)) ? 'VHT' : 'HT';
			const cur = (/(\d+)$/.exec(d.htmode || '') || [])[1];
			return (info.htmodes || [ 'HT20' ]).filter((m) => new RegExp(`^${fam}\\d+$`).test(m)).map((m) => m.slice(fam.length))
				.filter((w) => +w <= 80 || w == cur);
		};
		const speeds = E('div', { 'class': 'u-wf-speeds' }, devs.map((d) => {
			const cur = (/(\d+)$/.exec(d.htmode || '') || [])[1];
			return E('div', { 'class': 'u-wf-band' }, [
				E('button', { 'type': 'button', 'class': 'u-link', 'click': () => this.editRadio(d['.name']) },
					[ `${BAND[d.band] || d.band}${on(d.disabled) ? ` · ${_('Off')}` : ''}` ]),
				E('div', { 'class': 'u-wf-ws' }, widthsOf(d).map((w) => E('button', { 'type': 'button',
					'class': `u-wf-w${w == cur ? ' on' : ''}`, 'data-tip': _('Change in the radio editor'), 'click': () => this.editRadio(d['.name']) }, [ w ])))
			]);
		}));
		const dfs = devs.some((d) => d.band == '5g');

		return E('div', { 'class': 'u-form u-wf-glob' }, [
			row(_('Default WiFi Speeds'), E('div', {}, [
				radio('wf-speed', [ [ 'max', _('Maximum Speed') ], [ 'cons', _('Conservative') ], [ 'custom', _('Custom') ] ], 'custom',
					_('Each radio keeps its own width; set it per band below.')),
				E('div', { 'class': 'u-wf-sub' }, [ _('Channel Width (MHz)') ]), speeds,
				dfs ? check(false, _('DFS channels follow the regulatory domain; pick one in the 5 GHz radio editor.'), _('Extended 5 GHz Spectrum (DFS)')) : ''
			])),
			row(_('Wireless Meshing'), check(false, na(_('Wireless meshing')))),
			row(_('Mesh Monitor'), radio('wf-mesh', [ [ 'gw', _('Gateway') ], [ 'ip', _('Custom IP') ] ], 'gw', na(_('Wireless meshing')))),
			row(_('Auto-Link'), check(false, na(_('Automatic AP linking')))),
			row(_('Companion App Support'), check(false, na(_('Companion app support')))),
			row(_('WiFi Speed Limit'), E('div', {}, [
				set.table([ [ _('Name'), (r) => r[0] ], [ _('Download'), (r) => r[1] ], [ _('Upload'), (r) => r[2] ] ], [ [ _('Default'), _('Unlimited'), _('Unlimited') ] ]),
				E('div', { 'class': 'u-slinks' }, [ E('button', { 'type': 'button', 'class': 'u-link', 'disabled': '', 'data-tip': na(_('Per-WiFi speed limiting')) }, [ _('Create New') ]) ])
			]))
		]);
	},

	/* "GUEST (VLAN 20)": an SSID on a VLAN network joins the LAN bridge as an
	   untagged member of that VLAN (netifd, through br-lan.N) */
	netName(n) {
		this.vm ??= vlan.model(vui.io);

		const v = this.vm?.vidOfNet(n);

		return v != null && this.vm.nets.length > 1 ? `${vui.label(n)} (VLAN ${v})` : vui.label(n);
	},

	edit(g) {
		const devs = this.devices();
		if (!devs.length && !g)
			return this.list();

		const source = g?.ifaces[0];
		const currentSecurity = g ? enc(source) : 'sae-mixed';
		const securityChoices = SEC.some(([ value ]) => value == currentSecurity)
			? SEC
			: [ [ currentSecurity, _('Current Setting: %s').format(SEC_NAME[currentSecurity] || currentSecurity) ], ...SEC ];

		const nets = set.lans().map((s) => [ s['.name'], this.netName(s['.name']) ]);
		const defaultNetwork = nets.find(([ name ]) => name == 'lan')?.[0] ?? (nets.length == 1 ? nets[0][0] : '');
		const network = g ? L.toArray(source.network)[0] || '' : defaultNetwork;
		const choices = [ [ '', g && !network ? _('Unassigned') : _('Select a Network') ], ...nets ];
		if (network && !nets.some(([ name ]) => name == network))
			choices.push([ network, this.netName(network) ]);

		const enabledRadios = devs.filter((d) => !on(d.disabled));
		const selected = g ? g.ifaces.map((s) => s.device) : (enabledRadios.length ? enabledRadios : devs).map((d) => d['.name']);
		const addsRadio = (radios) => radios.some((radio) => !selected.includes(radio));
		let lastSecurity = currentSecurity;
		const f = new set.Form((form) => {
			const { encryption } = form.values();
			if (encryption != lastSecurity && Object.hasOwn(PMF, encryption))
				pmf.ctl.querySelector('input[value="' + PMF[encryption] + '"]').checked = true;
			lastSecurity = encryption;
		});

		f.input('ssid', _('WiFi Name'), g?.ssid || '', {
			validate: (v) => {
				if (!v || new TextEncoder().encode(v).length > 32)
					return _('Enter a WiFi name of 1–32 bytes.');
				if (v != g?.ssid && this.groups().some((other) => other.mode == 'ap' && other.ssid == v))
					return _('A WiFi network with this name already exists.');
				return null;
			}
		});
		f.select('network', _('Local Network'), network, choices, {
			helpPopover: true, help: _('Devices that connect to this WiFi join the selected local network.'),
			validate: (v) => v || (g && !network) ? null : _('Choose a local network for connected devices.')
		});
		f.multi('radios', _('WiFi Bands'), selected, devs.map((d) => {
			const label = BAND[d.band] || d.band;
			return [ d['.name'], on(d.disabled) ? _('%s (Radio Off)').format(label) : label ];
		}), {
			validate: (v, all) => {
				if (!v.length)
					return _('Select at least one WiFi band.');
				if (!SEC.some(([ value ]) => value == all.encryption) && addsRadio(v))
					return _('Choose a supported security mode before adding a band.');
				return null;
			}
		});
		f.text('', _('The selected radios are off. Enable one under Radios to start broadcasting.'), {
			show: (v) => v.radios.length > 0 && !enabledRadios.some((d) => v.radios.includes(d['.name']))
		});

		f.select('encryption', _('Security'), currentSecurity, securityChoices);

		const key = personal(currentSecurity) ? source?.key || '' : '';
		f.input('key', _('Password'), key, {
			password: true, trim: false, show: (v) => personal(v.encryption),
			validate: (v, all) => {
				if (g && all.encryption == currentSecurity && v == key && !addsRadio(all.radios))
					return null;
				if (all.encryption == 'psk2' && /^[a-fA-F0-9]{64}$/.test(v))
					return null;
				const size = new TextEncoder().encode(v).length;
				return size >= 8 && size <= 63 ? null : _('Enter a password of 8–63 bytes.');
			}
		});
		f.fold();
		f.check('enabled', _('Broadcasting'), g ? g.ifaces.some((s) => !on(s.disabled)) : true, _('Broadcast this WiFi network'), { adv: true });
		f.check('hidden', _('Hide WiFi Name'), on(source?.hidden), _('Do not broadcast the name'), { adv: true });
		f.check('isolate', _('Client Device Isolation'), on(source?.isolate), _('Devices on this WiFi cannot reach each other'), { adv: true });
		const pmfDefault = Object.hasOwn(PMF, currentSecurity) ? PMF[currentSecurity] : '0';
		const pmf = f.radios('pmf', _('Protected Management Frames'), source?.ieee80211w ?? pmfDefault,
			[ [ '0', _('Disabled') ], [ '1', _('Optional') ], [ '2', _('Required') ] ],
			{ adv: true, show: (v) => Object.hasOwn(PMF, v.encryption),
				validate: (v, all) => PMF[all.encryption] == '2' && v != '2'
					? _('%s requires protected management frames.').format(SEC_NAME[all.encryption]) : null });
		f.input('dtim', _('DTIM Period'), source?.dtim_period || '2', {
			adv: true, helpPopover: true, help: _('Controls how often WiFi tells sleeping devices about waiting broadcast traffic.'),
			validate: (v) => /^\d+$/.test(v) && +v >= 1 && +v <= 255 ? null : _('Enter 1-255.')
		});

		const initial = f.values();
		dom.content(this.root, set.editor({
			title: g ? g.ssid : _('Create WiFi Network'),
			setup: true,
			creating: !g,
			applyLabel: !g ? _('Create WiFi Network') : null,
			form: f,
			back: () => this.list(),
			saved: () => this.list(),
			save: (v) => this.save(g, v, initial),
			remove: g ? () => g.ifaces.forEach((s) => uci.remove('wireless', s['.name'])) : null,
			removeLabel: _('Remove WiFi'),
			removeText: _('Remove the WiFi network %s from every radio?').format(g?.ssid)
		}));
	},

	save(g, v, initial) {
		const source = g?.ifaces[0];
		const securityChanged = v.encryption != initial.encryption;
		const open = v.encryption == 'none' || v.encryption == 'owe';

		for (const d of this.devices()) {
			const name = d['.name'];
			const ex = g?.ifaces.find((s) => s.device == name);

			if (!v.radios.includes(name)) {
				if (ex)
					uci.remove('wireless', ex['.name']);
				continue;
			}

			const sid = ex ? ex['.name'] : uci.add('wireless', 'wifi-iface');
			const put = (k, val) => set.put('wireless', sid, k, val);
			/* Each band can have different legacy settings. Only change edited fields. */
			const putChanged = (field, option, val) => {
				if (!ex || v[field] != initial[field])
					put(option, val);
			};

			if (!ex) {
				put('device', name);
				put('mode', 'ap');
			}

			putChanged('ssid', 'ssid', v.ssid);
			putChanged('network', 'network', source && v.network == initial.network ? source.network : v.network);
			putChanged('encryption', 'encryption', !securityChanged ? source?.encryption ?? v.encryption : v.encryption);
			if (!ex || securityChanged || v.key != initial.key)
				put('key', open ? null : v.key);
			putChanged('hidden', 'hidden', v.hidden ? '1' : null);
			putChanged('isolate', 'isolate', v.isolate ? '1' : null);
			if (!ex || securityChanged || v.pmf != initial.pmf)
				put('ieee80211w', v.encryption == 'none' || (ex?.ieee80211w == null && v.pmf == PMF[v.encryption]) ? null : v.pmf);
			putChanged('dtim', 'dtim_period', v.dtim == '2' ? null : v.dtim);
			putChanged('enabled', 'disabled', v.enabled ? null : '1');
		}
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
