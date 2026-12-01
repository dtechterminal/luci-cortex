'use strict';
'require view';
'require dom';
'require cortex.data as data';
'require cortex.ui as cui';
'require cortex.chart as chart';

/*
 * Cortex device list. OpenWrt manages exactly one device, this router, so
 * the list has one row; its panel shows the port map, radios and system
 * state. Licensed to the public under the Apache License 2.0.
 */

function speedCls(p) {
	if (!p.up) return 'down';
	if (p.speed > 1000) return 'mg';
	if (p.speed == 1000) return 'ge';

	return 'fe';
}

/* Port map: one square per port plus a greyed WAN/PON placeholder. */
function portMap(snap) {
	const ports = snap.ports.filter((p) => p.role != 'wan');
	const wan = snap.ports.filter((p) => p.role == 'wan')[0];

	return E('div', {}, [
		E('div', { 'class': 'u-pmap', 'role': 'group', 'aria-label': _('Port map') }, ports.map((p) => E('a', {
			'class': `u-port ${speedCls(p)}`,
			'href': L.url('admin/ports') + `#port=${p.device}`,
			'aria-label': `${p.label}: ${p.up ? `${p.speed} Mbps` : _('Disconnected')}`,
			'data-tip': `${p.label}: ${p.up ? `${p.speed} Mbps ${p.duplex || ''}` : _('Disconnected')}`
		}, [ String(p.label).replace(/\D+/g, '') || p.label ])).concat([
			E('span', { 'class': `u-port ${wan ? speedCls(wan) : 'na'}`, 'role': 'img',
				'aria-label': wan ? _('WAN port') : _('Fibre uplink unavailable'),
				'data-tip': wan ? `WAN: ${wan.up ? `${wan.speed} Mbps` : _('Disconnected')}` : _('PON / WAN: not available yet') }, [ wan ? 'W' : 'P' ])
		])),
		E('div', { 'class': 'u-legend' }, [
			E('span', {}, [ E('i', { 'class': 'u-port fe' }), 'FE' ]),
			E('span', {}, [ E('i', { 'class': 'u-port ge' }), 'GbE' ]),
			ports.some((p) => p.up && p.speed > 1000) ? E('span', {}, [ E('i', { 'class': 'u-port mg' }), _('Multi-gigabit') ]) : '',
			E('span', {}, [ E('i', { 'class': 'u-port down' }), _('Disconnected') ]),
			E('span', {}, [ E('i', { 'class': 'u-port na' }), _('Not available') ])
		])
	]);
}

return view.extend({
	load() {
		return Promise.all([ data.useStyles(), data.load() ]).then((r) => r[1]);
	},

	render(snap) {
		this.snap = snap;
		this.query = '';
		this.rates = null;

		this.table = new cui.Table([
			{ key: 'online', title: '', cls: 'u-c-dot', fixed: true, phone: true, render: () => cui.dot('ok') },
			{ key: 'name', title: _('Name'), fixed: true, phone: true, action: true, cls: 'u-c-name', render: (d) => E('span', { 'class': 'u-name' }, [
				cui.glyph('gateway'),
				E('span', { 'class': 'u-name-t' }, [ E('span', {}, [ d.name ]), E('span', { 'class': 'u-sub' }, [ [ d.model, d.ip ].filter(Boolean).join(' · ') ]) ])
			]) },
			{ key: 'app', title: _('Application') },
			{ key: 'status', title: _('Status'), phone: true, render: () => E('span', { 'class': 'u-ok' }, [ _('Online') ]) },
			{ key: 'ip', title: _('IP Address') },
			{ key: 'uplink', title: _('Uplink'), render: (d) => d.uplink ? E('span', { 'class': 'u-ok' }, [ d.uplink ]) : null },
			{ key: 'parent', title: _('Parent Device') },
			{ key: 'ch2', title: _('Ch. 2.4 GHz') },
			{ key: 'ch5', title: _('Ch. 5 GHz') },
			{ key: 'ch6', title: _('Ch. 6 GHz') },
			{ key: 'clients', title: _('Connected') },
			{ key: 'model', title: _('Model'), hidden: true },
			{ key: 'type', title: _('Type'), hidden: true, render: () => cui.glyph('gateway') },
			{ key: 'version', title: _('Firmware'), hidden: true },
			{ key: 'uptime', title: _('Uptime'), hidden: true, render: (d) => data.fmtDuration(d.uptime) }
		], { id: 'devices', rowKey: 'id', noun: _('Devices'), onclick: (d) => this.open() });

		this.panel = new cui.Panel({ onclose: () => { this.table.select(null); history.replaceState(null, '', location.pathname); } });
		this.groupsBox = E('div');

		const phonebar = cui.side([
			cui.search(_('Search'), (q) => { this.query = q; this.draw(); }),
			this.groupsBox,
			cui.links([ [ _('Customize Columns'), () => this.table.customize() ] ])
		]);

		const root = E('div', { 'class': 'u-list' }, [ phonebar, this.table.node, E('div', { 'class': 'u-tbl-bar' }, [ this.table.foot ]) ]);

		this.draw();

		if (/device=/.test(location.hash))
			window.setTimeout(() => this.open(), 0);

		data.poll(() => data.load().then((s) => {
			const dev = data.trafficDevice(s);
			const st = dev ? s.devices[dev.name]?.stats : null;
			const now = Date.now();

			if (st && this.last && now > this.last.t)
				this.rates = [ (st.rx_bytes - this.last.rx) * 8000 / (now - this.last.t), (st.tx_bytes - this.last.tx) * 8000 / (now - this.last.t) ];

			if (st)
				this.last = { t: now, rx: st.rx_bytes, tx: st.tx_bytes };

			this.snap = s;
			this.draw();

			if (this.panel.isOpen)
				this.open(true);
		}), 5);

		return root;
	},

	row() {
		const s = this.snap;
		const b = s.board || {};
		const lan = s.lan;
		const gw = s.clients.filter((c) => c.gateway)[0];
		const band = (bd) => s.radios.filter((r) => r.band == bd)[0];
		const ch = (r) => r ? (r.disabled ? _('Off') : String(r.channel ?? '-')) : null;

		return {
			id: 'self',
			name: b.hostname || '?',
			model: b.model,
			app: b.release ? `${b.release.distribution} ${b.release.version}` : 'OpenWrt',
			version: b.release ? b.release.description : null,
			ip: lan ? (lan['ipv4-address'] || [])[0]?.address : null,
			uplink: gw ? [ gw.via, gw.tech ].filter(Boolean).join(' ') : null,
			parent: gw ? gw.display : null,
			ch2: ch(band('2.4 GHz')),
			ch5: ch(band('5 GHz')),
			clients: String(s.clients.filter((c) => c.online).length),
			uptime: (s.info || {}).uptime
		};
	},

	draw() {
		const d = this.row();
		const q = this.query;
		const rows = (!q || [ d.name, d.model, d.ip, d.app ].some((v) => v && String(v).toLowerCase().indexOf(q) >= 0)) ? [ d ] : [];

		dom.content(this.groupsBox, [
			cui.group('devices.status', _('Status'), [ cui.check(_('Online'), 1, false, () => {}) ]),
			cui.group('devices.type', _('Devices'), [ cui.check(_('Gateway'), 1, false, () => {}) ]),
			d.model ? cui.group('devices.model', _('Models'), [ cui.check(d.model, 1, false, () => {}) ]) : ''
		]);

		this.table.update(rows, q);
	},

	open(refresh) {
		const d = this.row();

		this.table.select('self');

		if (!refresh)
			history.replaceState(null, '', '#device=self');

		this.panel.open(d.name, [
			{ id: 'overview', icon: 'info', label: _('Overview'), render: () => this.overview(d) },
			{ id: 'insights', icon: 'chart-column', label: _('Insights'), render: () => this.insights() },
			{ id: 'settings', icon: 'settings', label: _('Settings'), render: () => this.settings() }
		], refresh ? this.panel.active : 'overview');
	},

	overview(d) {
		const s = this.snap;
		const lan = s.lan;
		const br = lan ? s.devices[lan.l3_device || lan.device] : null;

		return [
			cui.card([
				E('div', { 'class': 'u-ident' }, [
					E('span', { 'class': 'u-tile' }, [ cui.glyph('gateway') ]),
					E('div', {}, [
						E('strong', {}, [ d.name ]),
						E('span', { 'class': 'u-muted' }, [ d.model ]),
						E('span', { 'class': 'u-muted' }, [ `${_('Connected To')} `, d.parent ? E('a', { 'href': L.url('admin/clients') }, [ d.parent ]) : '-' ])
					])
				]),
				E('div', { 'class': 'u-actions u-mt' }, [
					E('a', { 'class': 'btn u-wide', 'href': L.url('admin/ports') }, [ _('Port Manager') ])
				])
			]),
			cui.card([ E('div', { 'class': 'u-card-t' }, [ _('Ports') ]), portMap(s) ]),
			cui.card(cui.kv([
				[ _('Firmware'), d.version ],
				[ _('Kernel'), s.board?.kernel ],
				[ _('IP Address'), d.ip ],
				[ _('Network'), lan ? 'LAN' : null ],
				[ _('MAC Address'), br?.mac ? br.mac.toUpperCase() : null ],
				[ _('Uptime'), data.fmtDuration(d.uptime) ]
			])),
			cui.card([ E('div', { 'class': 'u-card-t' }, [ _('Uplink') ]) ].concat(cui.kv([
				[ _('Connection'), d.uplink || '-' ],
				[ _('Down Activity'), this.rates ? E('span', { 'class': 'u-down' }, [ '↓ ', data.fmtRate(this.rates[0]) ]) : '-' ],
				[ _('Up Activity'), this.rates ? E('span', { 'class': 'u-up' }, [ '↑ ', data.fmtRate(this.rates[1]) ]) : '-' ]
			]))),
			cui.card([ E('div', { 'class': 'u-card-t' }, [ _('Radios') ]) ].concat(s.radios.length ? cui.kv(s.radios.map((r) => [
				r.band, r.disabled ? E('span', { 'class': 'u-muted' }, [ _('Disabled') ]) : `${_('Channel')} ${r.channel ?? '?'} · ${r.ifaces.length} SSID`
			])) : [ E('span', { 'class': 'u-muted' }, [ _('No radios') ]) ]))
		];
	},

	insights() {
		const i = this.snap.info || {};
		const m = i.memory || {};
		const used = m.total ? (m.total - (m.available ?? m.free)) : 0;
		const meter = (label, pct, text) => E('div', { 'class': 'u-meter' }, [
			E('div', { 'class': 'u-kv' }, [ E('span', {}, [ label ]), E('span', {}, [ text ]) ]),
			E('div', { 'class': 'u-bar' }, [ E('i', { 'style': `width:${Math.min(100, pct).toFixed(1)}%` }) ])
		]);
		const load = (i.load || []).map((l) => (l / 65536).toFixed(2));

		return [
			cui.card([
				meter(_('Memory'), m.total ? used / m.total * 100 : 0, m.total ? `${data.fmtBytes(used)} / ${data.fmtBytes(m.total)}` : '-'),
				meter(_('Storage'), i.root?.total ? i.root.used / i.root.total * 100 : 0, i.root?.total ? `${data.fmtBytes(i.root.used * 1024)} / ${data.fmtBytes(i.root.total * 1024)}` : '-'),
				meter(_('Temporary'), i.tmp?.total ? i.tmp.used / i.tmp.total * 100 : 0, i.tmp?.total ? `${data.fmtBytes(i.tmp.used * 1024)} / ${data.fmtBytes(i.tmp.total * 1024)}` : '-')
			]),
			cui.card(cui.kv([ [ _('Load Average'), load.join(' · ') ], [ _('Uptime'), data.fmtDuration(i.uptime) ] ])),
			...this.wifi()
		];
	},

	/*
	 * Wi-Fi throughput per SSID interface (collectd interface plugin, in RAM),
	 * shown only for interfaces with recorded data; kept across refreshes.
	 */
	wifi() {
		const host = this.snap.board?.hostname;
		const ifs = (this.snap.radios || []).flatMap((r) => r.ifaces.filter((w) => w.ifname).map((w) => [ r, w ]));

		this.wcharts ??= {};

		/* the radios first, disabled ones included */
		const list = (this.snap.radios || []).length ? [ cui.card([ E('div', { 'class': 'u-card-t' }, [ _('WiFi') ]) ].concat(cui.kv(this.snap.radios.map((r) => [
			r.band, r.disabled ? E('span', { 'class': 'u-muted' }, [ _('Disabled') ]) :
				`${_('Channel')} ${r.channel ?? '?'} · ${r.ifaces.reduce((n, w) => n + w.clients.length, 0)} ${_('clients')}`
		])))) ] : [];

		if (!host || !ifs.length)
			return list;

		return list.concat(ifs.map(([ r, w ]) => {
			let node = this.wcharts[w.ifname];

			if (node) {
				node.resume();
			}
			else {
				node = this.wcharts[w.ifname] = chart.card({
					title: w.ssid || w.ifname, sub: [ r.band, w.ifname ].filter(Boolean).join(' · '), key: 'wifi', poll: 60, height: 140, hideEmpty: true,
					series: [ { label: _('Download'), cls: 'down', arrow: '↓' }, { label: _('Upload'), cls: 'up', arrow: '↑' } ],
					fmt: (v) => data.fmtRate(v),
					/* an access point transmits what its clients download */
					load: (range) => chart.rrd(`/tmp/rrd/${host}/interface-${w.ifname}/if_octets.rrd`, range).then((d) => d && {
						times: d.times, values: [ 1, 0 ].map((k) => (d.cols[k] || []).map((v) => v == null ? null : v * 8))
					})
				});
			}

			return cui.card([ node ], 'u-cx-wcard');
		}));
	},

	settings() {
		const link = (path, label) => E('a', { 'class': 'btn u-wide', 'href': L.url(path) }, [ label ]);

		return cui.card([ E('div', { 'class': 'u-actions' }, [
			link('admin/system/system', _('System')),
			link('admin/network/network', _('Interfaces')),
			link('admin/network/wireless', _('Wireless')),
			link('admin/system/flash', _('Backup / Flash Firmware')),
			link('admin/system/reboot', _('Reboot…'))
		]) ]);
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
