'use strict';
'require view';
'require dom';
'require cortex.data as data';
'require cortex.ui as cui';
'require cortex.chart as chart';
'require cortex.vlanui as vui';

/*
 * Cortex port list: the router's Ethernet ports with link state, speed,
 * live rates from the interface counters, errors and the clients seen
 * behind each port (bridge forwarding table).
 * Licensed to the public under the Apache License 2.0.
 */

function speedName(p) {
	if (!p.up || !p.speed) return null;

	return p.speed >= 1000 ? (p.speed == 1000 ? 'GbE' : `${p.speed / 1000} GbE`) : p.speed == 100 ? 'FE' : `${p.speed} Mbps`;
}

function tone(p) {
	return !p.up ? 'down' : p.speed > 1000 ? 'mg' : p.speed == 1000 ? 'ge' : 'fe';
}

const GROUPS = [
	[ 'status', _('Status'), (p) => p.up ? _('In Use') : _('Not Connected') ],
	[ 'speed', _('Link Speed'), (p) => speedName(p) ],
	[ 'role', _('Role'), (p) => p.role == 'wan' ? 'WAN' : 'LAN' ],
	/* VLAN port profiles (cortex/vlanui.js) */
	[ 'native', _('Native VLAN'), (p) => p.vlan?.native ]
];

return view.extend({
	load() {
		return Promise.all([ data.useStyles(), data.load() ]).then((r) => r[1]);
	},

	render(snap) {
		this.prev = {};
		this.rates = {};
		this.query = '';
		this.filters = {};
		this.selection = new Set();
		this.selectionStatus = E('span', { 'class': 'u-tbl-note', 'role': 'status' });
		this.take(snap);

		/* For a switch port, what the port transmits goes to the client. */
		this.table = new cui.Table([
			{ key: 'select', title: '', cls: 'u-c-select', fixed: true, render: (p) => E('input', {
				'type': 'checkbox', 'aria-label': _('Select %s').format(p.label),
				'data-table-focus': `port-selection:${p.device}`,
				'checked': this.selection.has(p.device) ? '' : null,
				'click': (ev) => ev.stopPropagation(),
				'change': (ev) => {
					if (ev.target.checked)
						this.selection.add(p.device);
					else
						this.selection.delete(p.device);
					this.updateSelection();
				}
			}) },
			{ key: 'idx', title: _('Port'), fixed: true, phone: true, action: true, cls: 'u-c-port',
				render: (p) => E('span', { 'class': 'u-name' }, [ E('i', { 'class': `u-port ${tone(p)}` }, [ String(p.idx) ]), E('span', { 'class': 'u-name-t' }, [
					E('span', {}, [ p.label ]), E('span', { 'class': 'u-sub' }, [ [ speedName(p) || _('Not Connected'), p.conn ].filter(Boolean).join(' · ') ]) ]) ]) },
			{ key: 'state', title: _('Status'), value: (p) => p.up ? 1 : 0, render: (p) => p.up ? E('span', { 'class': 'u-ok' }, [ _('Up') ]) : E('span', { 'class': 'u-muted' }, [ _('Down') ]) },
			{ key: 'device', title: _('Interface') },
			{ key: 'anomaly', title: _('Anomaly'), render: () => '—' },
			{ key: 'stp', title: _('STP'), render: () => '—' },
			{ key: 'conn', title: _('Connection') },
			{ key: 'role', title: _('Operation'), render: (p) => p.role ? String(p.role).toUpperCase() : null },
			{ key: 'speed', title: _('Link Speed'), render: (p) => speedName(p) ? E('span', { 'class': 'u-ok' }, [ speedName(p) ]) : null },
			{ key: 'duplex', title: _('Duplex'), hidden: true, render: (p) => p.up ? p.duplex : null },
			/* VLAN port profile (cortex/vlanui.js) */
			{ key: 'native', title: _('Native VLAN'), value: (p) => p.vlan?.native },
			{ key: 'tagged', title: _('Tagged VLANs'), value: (p) => p.vlan?.tagged },
			{ key: 'poe', title: _('PoE'), hidden: true, render: () => '—' },
			{ key: 'down', title: _('Download'), phone: true, value: (p) => this.rates[p.device]?.[0], render: (p) => this.rate(p, 0, 'u-down', '↓') },
			{ key: 'up', title: _('Upload'), value: (p) => this.rates[p.device]?.[1], render: (p) => this.rate(p, 1, 'u-up', '↑') },
			{ key: 'tx', title: _('Total ↓'), hidden: true, value: (p) => p.stats.tx_bytes, render: (p) => data.fmtBytes(p.stats.tx_bytes) },
			{ key: 'rx', title: _('Total ↑'), hidden: true, value: (p) => p.stats.rx_bytes, render: (p) => data.fmtBytes(p.stats.rx_bytes) },
			{ key: 'err', title: _('Errors'), hidden: true, value: (p) => (p.stats.rx_errors || 0) + (p.stats.tx_errors || 0),
				render: (p) => { const n = (p.stats.rx_errors || 0) + (p.stats.tx_errors || 0); return E('span', { 'class': n ? 'u-bad' : '' }, [ String(n) ]); } },
			{ key: 'drops', title: _('Drops'), hidden: true, value: (p) => (p.stats.rx_dropped || 0) + (p.stats.tx_dropped || 0) }
		], { id: 'ports', rowKey: 'device', noun: _('Ports'), onclick: (p) => this.open(p.device),
			noData: [ _('No ports available'), _('The router did not report any network ports.') ] });

		this.panel = new cui.Panel({ onclose: () => { this.table.select(null); history.replaceState(null, '', location.pathname); } });
		this.groupsBox = E('div');

		const phonebar = cui.side([
			cui.search(_('Search'), (q) => { this.query = q; this.draw(); }),
			this.groupsBox,
			cui.links([
				[ _('Clear Filters'), () => { this.filters = {}; this.draw(); } ],
				[ _('Customize Columns'), () => this.table.customize() ]
			])
		]);

		const root = E('div', { 'class': 'u-list' }, [ phonebar, this.table.node,
			E('div', { 'class': 'u-tbl-bar' }, [ this.table.foot, this.selectionStatus ]) ]);

		this.draw();

		const m = /port=([\w.-]+)/.exec(location.hash);

		if (m)
			window.setTimeout(() => this.open(m[1]), 0);

		data.poll(() => data.load().then((s) => {
			this.take(s);
			this.draw();

			if (this.panel.isOpen && this.table.selected && this.panel.active != 'settings')
				this.open(this.table.selected, true);
		}), 5);

		return root;
	},

	updateSelection() {
		const count = this.selection.size;
		const label = count ? _('%d selected').format(count) : '';
		if (this.selectionStatus.textContent !== label)
			this.selectionStatus.textContent = label;
	},

	/* Snapshot -> port rows, with rates from the previous counters. */
	take(snap) {
		const now = Date.now();

		this.snap = snap;
		this.vm = vui.fromSnap(snap);	/* VLAN layout, for the port profiles */
		this.ports = snap.ports.map((p, i) => {
			const prev = this.prev[p.device];
			const st = p.stats || {};

			if (prev && now > prev.t)
				this.rates[p.device] = [ (st.tx_bytes - prev.tx) * 8000 / (now - prev.t), (st.rx_bytes - prev.rx) * 8000 / (now - prev.t) ].map((v) => Math.max(0, v));

			this.prev[p.device] = { t: now, tx: st.tx_bytes, rx: st.rx_bytes };

			const names = p.clients.map((c) => c.display);

			return Object.assign({}, p, {
				idx: +(String(p.label).match(/\d+/) || [ i + 1 ])[0],
				conn: names.length ? names[0] + (names.length > 1 ? ` +${names.length - 1}` : '') : null,
				vlan: vui.summary(this.vm, p.device)
			});
		});
		const known = new Set(this.ports.map((p) => p.device));
		for (const device of this.selection) {
			if (!known.has(device))
				this.selection.delete(device);
		}
		this.updateSelection();
	},

	rate(p, i, cls, arrow) {
		const r = this.rates[p.device];

		return (r && p.up) ? E('span', { 'class': cls }, [ E('span', { 'class': 'u-arrow' }, [ arrow ]), data.fmtRate(r[i]) ]) : null;
	},

	draw() {
		const q = this.query;
		const searched = this.ports.filter((p) => !q || [ p.label, p.device, p.conn ].some((v) => v && String(v).toLowerCase().indexOf(q) >= 0));
		const rows = searched.filter((p) => GROUPS.every(([ id, , fn ]) => !this.filters[id] || this.filters[id].indexOf(fn(p)) >= 0));

		dom.content(this.groupsBox, GROUPS.map(([ id, title, fn ]) => {
			const counts = {};

			searched.forEach((p) => { const v = fn(p); if (v != null) counts[v] = (counts[v] || 0) + 1; });

			const keys = Object.keys(counts).sort();

			return keys.length ? cui.group(`ports.${id}`, title, keys.map((k) => cui.check(k, counts[k], (this.filters[id] || []).indexOf(k) >= 0, (on) => {
				const f = (this.filters[id] || []).filter((x) => x != k);

				if (on) f.push(k);
				if (f.length) this.filters[id] = f; else delete this.filters[id];

				this.draw();
			}))) : '';
		}));

		this.table.update(rows, q || Object.keys(this.filters).length);
	},

	open(dev, refresh) {
		const p = this.ports.filter((x) => x.device == dev)[0];

		if (!p)
			return;

		this.table.select(dev);

		/* #port=lan1&tab=settings opens the Port Manager (links from Settings › Networks) */
		const tab = /[#&]tab=settings/.test(location.hash) ? 'settings' : 'overview';

		if (!refresh)
			history.replaceState(null, '', `#port=${dev}`);

		this.panel.open(p.label, [
			{ id: 'overview', icon: 'info', label: _('Overview'), render: () => this.overview(p) },
			{ id: 'settings', icon: 'settings', label: _('Settings'), render: () => [ this.portManager(p), cui.card([ E('div', { 'class': 'u-actions' }, [
				E('a', { 'class': 'btn u-wide', 'href': L.url('admin/network/network') }, [ _('Interfaces') ]),
				E('a', { 'class': 'btn u-wide', 'href': L.url('admin/network/network') + '#devices' }, [ _('Devices') ])
			]) ]) ] }
		], refresh ? this.panel.active : tab);
	},

	/* VLAN Port Manager form (cortex/vlanui.js), kept per port across the 5 s refresh */
	portManager(p) {
		this.pm ??= {};

		return this.pm[p.device] ??= cui.card([ E('div', { 'class': 'u-card-t' }, [ _('Port Profile') ]), vui.portForm({
			port: p.device,
			snap: this.snap,
			saved: () => data.load().then((s) => { this.take(s); this.draw(); })
		}) ], 'u-pm-card');
	},

	/* "Native: Default · Tagged: All" (cortex/vlanui.js) */
	profileCard(p) {
		return p.vlan ? cui.card(cui.kv([
			[ _('Native VLAN'), p.vlan.native ],
			[ _('Tagged VLANs'), p.vlan.tagged ]
		])) : '';
	},

	/* per-port throughput history (collectd, cortex/chart.js), kept per port across refreshes */
	history(p) {
		const host = this.snap?.board?.hostname;

		this.charts ??= {};

		if (!host)
			return '';

		let node = this.charts[p.device];

		if (!node) {
			const wan = (p.role == 'wan');

			node = this.charts[p.device] = chart.card({
				title: _('Throughput'), key: 'port', poll: 60, height: 160,
				series: [ { label: _('Download'), cls: 'down', arrow: '↓' }, { label: _('Upload'), cls: 'up', arrow: '↑' } ],
				fmt: (v) => data.fmtRate(v),
				empty: [ _('Needs More Data'), _('Port history is recorded once a minute by the statistics service and kept in RAM until the next reboot.') ],
				load: (range) => chart.rrd(`/tmp/rrd/${host}/interface-${p.device}/if_octets.rrd`, range).then((d) => {
					if (!d) return null;

					/* a LAN port transmits what its client downloads */
					const bits = (a) => (a || []).map((v) => v == null ? null : v * 8);
					const rx = bits(d.cols[0]), tx = bits(d.cols[1]);

					return { times: d.times, values: wan ? [ rx, tx ] : [ tx, rx ] };
				})
			});
		}
		else {
			node.resume();
		}

		return cui.card([ node ], 'u-cx-pcard');
	},

	overview(p) {
		const st = p.stats || {};
		const r = this.rates[p.device];

		return [
			cui.card([
				E('div', { 'class': 'u-ident' }, [
					E('span', { 'class': 'u-tile' }, [ E('i', { 'class': `u-port big ${tone(p)}` }, [ String(p.idx) ]) ]),
					E('div', {}, [
						E('strong', {}, [ p.label ]),
						E('span', { 'class': 'u-muted u-mono' }, [ p.device ]),
						E('span', { 'class': p.up ? 'u-ok' : 'u-muted' }, [ p.up ? `${speedName(p)} · ${p.duplex || ''}` : _('Not Connected') ])
					])
				])
			]),
			this.profileCard(p),
			this.history(p),
			cui.card(cui.kv([
				[ _('Download'), r ? E('span', { 'class': 'u-down' }, [ '↓ ', data.fmtRate(r[0]) ]) : '-' ],
				[ _('Upload'), r ? E('span', { 'class': 'u-up' }, [ '↑ ', data.fmtRate(r[1]) ]) : '-' ],
				[ _('Total ↓ (sent to client)'), data.fmtBytes(st.tx_bytes) ],
				[ _('Total ↑ (from client)'), data.fmtBytes(st.rx_bytes) ],
				[ _('Packets ↓/↑'), `${st.tx_packets ?? 0} / ${st.rx_packets ?? 0}` ],
				[ _('Errors ↓/↑'), `${st.tx_errors ?? 0} / ${st.rx_errors ?? 0}` ],
				[ _('Drops ↓/↑'), `${st.tx_dropped ?? 0} / ${st.rx_dropped ?? 0}` ]
			])),
			cui.card([ E('div', { 'class': 'u-card-t' }, [ _('Connected Clients') ]) ].concat(p.clients.length ? p.clients.map((c) =>
				E('a', { 'class': 'u-kv u-row-link', 'href': L.url('admin/clients') + `#client=${c.mac}` }, [
					E('span', { 'class': 'u-name' }, [ cui.glyph(c.kind), c.display ]), E('span', {}, [ c.ip || c.mac ])
				])) : [ E('span', { 'class': 'u-muted' }, [ _('None') ]) ]))
		];
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
