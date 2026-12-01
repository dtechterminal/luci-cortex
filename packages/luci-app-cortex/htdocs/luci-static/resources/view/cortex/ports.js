'use strict';
'require view';
'require dom';
'require fs';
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

/* 10.6 filter order: 24h Anomaly Score, Native VLAN, Status, PoE, Link
   Speed. Status keeps both reference keys at zero; PoE is "None" on every
   port of this router (no PoE hardware). */
const GROUPS = [
	[ 'native', _('Native VLAN'), (p) => p.vlan?.native ],
	[ 'status', _('Status'), (p) => p.up ? _('In Use') : _('Not Connected'), [ _('In Use'), _('Not Connected') ] ],
	[ 'poe', _('PoE'), () => _('None') ],
	[ 'speed', _('Link Speed'), (p) => speedName(p) ],
	[ 'role', _('Operation'), (p) => p.role == 'wan' ? 'WAN' : 'LAN' ]
];

const NO_ANOMALY = _('Port anomaly scores need long-term link statistics, which this router does not record.');

/* netifd's retained "Network device 'lan1' link is up|down" lines (RAM log). */
const LINK = /^\w{3} (\w{3}) +(\d+) (\d\d):(\d\d):(\d\d) (\d{4}) \S+ netifd: Network device '([^']+)' link is (up|down)/;
const MON = { Jan: 0, Feb: 1, Mar: 2, Apr: 3, May: 4, Jun: 5, Jul: 6, Aug: 7, Sep: 8, Oct: 9, Nov: 10, Dec: 11 };

function linkEvents(text, ports) {
	const want = new Set(ports);
	const since = Date.now() - 86400000;
	const out = [];

	String(text || '').split('\n').forEach((l) => {
		const m = l.match(LINK);

		if (!m || !want.has(m[7]))
			return;

		const t = new Date(+m[6], MON[m[1]] ?? 0, +m[2], +m[3], +m[4], +m[5]).getTime();

		if (t >= since)
			out.push({ t, dev: m[7], up: m[8] == 'up' });
	});

	return out.reverse();
}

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
		this.events = [];
		this.stats = !!cui.store('cortex.ports.stats');
		this.applyStats();

		const host = this.snap?.board?.hostname || _('Router');
		const search = cui.search(_('Search'), (q) => { this.query = q; this.draw(); });

		/* PT03: the 10.6 column. The device scope lists the one managed
		   device; Time Machine, the anomaly score, Reset Stats and Clear
		   Last Seen Device need history or counters the router cannot
		   reset, so they are shown disabled with the reason. */
		const phonebar = cui.side([
			E('label', { 'class': 'u-fscope' }, [ data.icon('ethernet-port'), E('select', { 'aria-label': _('Devices') }, [
				E('option', { 'value': '' }, [ _('All Ports') ]), E('option', { 'value': host }, [ host ]) ]) ]),
			search,
			cui.toggle(_('Time Machine'), false, null, _('Port history before this page was opened is not recorded.')),
			cui.toggle(_('Stats'), this.stats, (on) => { this.stats = on; cui.store('cortex.ports.stats', on); this.applyStats(); this.draw(); }),
			cui.group('ports.anomaly', _('24h Anomaly Score'), [ E('div', { 'class': 'u-ticks-v' }, [ _('0 to 100') ]),
				cui.ticks([ '0', '100' ], 0, null, NO_ANOMALY) ]),
			this.groupsBox,
			cui.links([
				[ _('Reset Stats'), null, true, _('Port counters reset only when the router restarts.') ],
				[ _('Clear Last Seen Device'), null, true, _('The router keeps no last-seen device per port.') ],
				[ _('Clear Filters'), () => {
					search.querySelector('input').value = '';
					this.query = '';
					this.filters = {};
					this.draw();
				} ],
				[ _('Customize Columns'), () => this.table.customize() ]
			])
		]);

		/* PT01: the Last 24h / LIVE events timeline between the filter
		   column and the table, from the link events still in the log. */
		this.scale = 10;
		this.tlTitle = E('span', { 'class': 'u-tl-t' });
		this.tlTrack = E('div', { 'class': 'u-tl-track' });
		this.tlScroll = E('div', { 'class': 'u-tl-scroll', 'tabindex': '0', 'aria-label': _('Port events, last 24 hours') }, [ this.tlTrack ]);
		this.zoom = E('input', { 'type': 'range', 'min': 0, 'max': 2, 'step': 1, 'value': 1, 'aria-label': _('Timeline zoom'),
			'input': (ev) => { this.scale = [ 2, 10, 20 ][+ev.target.value]; this.drawTimeline(); } });

		const step = (d) => { this.zoom.value = Math.max(0, Math.min(2, +this.zoom.value + d)); this.zoom.dispatchEvent(new Event('input')); };
		const timeline = E('section', { 'class': 'u-tl', 'aria-label': _('Timeline') }, [
			this.tlTitle,
			E('div', { 'class': 'u-tl-zoom' }, [
				E('button', { 'type': 'button', 'aria-label': _('Zoom out'), 'click': () => step(-1) }, [ data.icon('zoom-out') ]),
				this.zoom,
				E('button', { 'type': 'button', 'aria-label': _('Zoom in'), 'click': () => step(1) }, [ data.icon('zoom-in') ])
			]),
			this.tlScroll
		]);

		const root = E('div', { 'class': 'u-list u-ports' }, [ phonebar, timeline, E('div', { 'class': 'u-ports-main' }, [ this.table.node,
			E('div', { 'class': 'u-tbl-bar' }, [ this.table.foot, this.selectionStatus ]) ]) ]);

		this.loadEvents();
		this.draw();

		const m = /port=([\w.-]+)/.exec(location.hash);

		if (m)
			window.setTimeout(() => this.open(m[1]), 0);

		data.poll(() => data.load().then((s) => {
			this.take(s);
			this.draw();
			this.loadEvents();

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

	/* Stats (PT03): the live rate and counter columns, off by default as in
	   10.6; an explicit Customize Columns choice still wins. */
	applyStats() {
		this.table.cols.forEach((c) => {
			if ([ 'down', 'up', 'tx', 'rx', 'err', 'drops' ].indexOf(c.key) >= 0)
				c.hidden = !this.stats || (c.key != 'down' && c.key != 'up');
		});
	},

	loadEvents() {
		if (this.evAt && Date.now() - this.evAt < 30000)
			return Promise.resolve();

		this.evAt = Date.now();

		return L.resolveDefault(fs.exec_direct('/sbin/logread'), null).then((text) => {
			this.evOk = text != null;
			this.events = linkEvents(text, this.ports.map((p) => p.device));
			this.drawTimeline();
		});
	},

	/* Vertical 24 h scale: LIVE at the top, a tick every 10 minutes (labels
	   every 30/60/120 minutes by zoom), link events as up/down markers. */
	drawTimeline() {
		const now = Date.now();
		const ppm = this.scale / 10;	/* px per minute */
		const H = Math.round(1440 * ppm);
		const label = this.scale >= 20 ? 30 : this.scale >= 10 ? 60 : 120;
		const ticks = [];
		const first = new Date(now);

		first.setSeconds(0, 0);
		first.setMinutes(first.getMinutes() - first.getMinutes() % 10);

		for (let t = first.getTime(); t > now - 86400000; t -= 600000) {
			const d = new Date(t);
			const y = Math.round((now - t) / 60000 * ppm) + 24;
			const major = (d.getHours() * 60 + d.getMinutes()) % label == 0;

			ticks.push(E('span', { 'class': `u-tl-tick${major ? ' major' : ''}`, 'style': `top:${y}px` },
				major ? [ d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }) ] : []));
		}

		const n = this.events.length;

		this.tlTitle.textContent = n ? _('Last 24h (%d Events)').format(n) : _('Last 24h');

		dom.content(this.tlTrack, [
			/* solid while the router has been up (the log's possible span), hatched before boot */
			E('div', { 'class': 'u-tl-bar', 'style': `top:24px;height:${H}px` }, [
				E('i', { 'style': `height:${Math.round(Math.min(1440, (this.snap?.info?.uptime || 0) / 60) * ppm)}px` }) ]),
			...ticks,
			...this.events.map((e) => {
				const p = this.ports.filter((x) => x.device == e.dev)[0];
				const y = Math.round((now - e.t) / 60000 * ppm) + 24;
				const tip = `${p?.label || e.dev}: ${e.up ? _('link up') : _('link down')} · ${new Date(e.t).toLocaleTimeString()}`;

				return E('button', { 'type': 'button', 'class': `u-tl-ev${e.up ? ' up' : ' down'}`, 'style': `top:${y - 8}px`,
					'aria-label': tip, 'data-tip': tip, 'click': () => this.open(e.dev) }, [ data.icon(e.up ? 'plug' : 'unplug') ]);
			}),
			!n ? E('div', { 'class': 'u-tl-empty' }, [ this.evOk === false ? _('Log unavailable') : _('No events') ]) : '',
			E('div', { 'class': 'u-tl-live' }, [ E('span', {}, [ _('LIVE') ]) ])
		]);
		this.tlTrack.style.height = `${H + 48}px`;
	},

	draw() {
		const q = this.query;
		const searched = this.ports.filter((p) => !q || [ p.label, p.device, p.conn ].some((v) => v && String(v).toLowerCase().indexOf(q) >= 0));
		const rows = searched.filter((p) => GROUPS.every(([ id, , fn ]) => !this.filters[id] || this.filters[id].indexOf(fn(p)) >= 0));

		dom.content(this.groupsBox, GROUPS.map(([ id, title, fn, fixed ]) => {
			const counts = {};

			(fixed || []).forEach((k) => counts[k] = 0);
			searched.forEach((p) => { const v = fn(p); if (v != null) counts[v] = (counts[v] || 0) + 1; });

			const keys = fixed ? Object.keys(counts) : Object.keys(counts).sort();

			return keys.length ? cui.group(`ports.${id}`, title, keys.map((k) => {
				const box = cui.check(k, counts[k], (this.filters[id] || []).indexOf(k) >= 0, (on) => {
					const f = (this.filters[id] || []).filter((x) => x != k);

					if (on) f.push(k);
					if (f.length) this.filters[id] = f; else delete this.filters[id];

					this.draw();
				});

				/* a reference key with no ports is shown greyed, as in 10.6 */
				if (!counts[k] && !(this.filters[id] || []).length) {
					box.classList.add('u-fdis');
					box.querySelector('input').disabled = true;
				}

				return box;
			})) : '';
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

		/* 10.6: Settings (gear) and the port's statistics (chart) */
		this.panel.open(p.label, [
			{ id: 'overview', icon: 'chart-column', label: _('Overview'), render: () => this.overview(p) },
			{ id: 'settings', icon: 'settings', label: _('Settings'), render: () => this.settings(p) }
		], refresh ? this.panel.active : tab);
	},

	/*
	 * Settings (PT04/PT05 hierarchy): Name and Port State, Port Profile,
	 * Core Settings (the VLAN form, cortex/vlanui.js), Advanced, Services.
	 * Name, state, PoE, link speed and services have no per-port setting
	 * here, so they show the live value, disabled, with the reason.
	 */
	settings(p) {
		const off = (label, on, tip) => E('label', { 'class': 'u-fcheck u-fdis', 'data-tip': tip }, [
			E('input', { 'type': 'radio', 'disabled': '', 'checked': on ? '' : null }), E('span', {}, [ label ]) ]);
		const field = (label, body) => E('div', { 'class': 'u-pfield' }, [ E('span', { 'class': 'u-pfield-l' }, [ label ]), body ]);
		const noState = _('Disabling a port is not available here; unplug the cable or change the device in Advanced (LuCI).');

		return [
			cui.section(null, [
				field(_('Name'), E('input', { 'type': 'text', 'value': p.label, 'disabled': '', 'aria-label': _('Name'),
					'data-tip': _('Port names come from the hardware and cannot be changed here.') })),
				field(_('Port State'), E('div', { 'class': 'u-fradios' }, [ off(_('Active'), true, noState), off(_('Disabled'), false, noState) ]))
			], { cls: 'u-psec-form' }),
			cui.section(null, [ cui.toggle(_('Port Profile'), false, null, _('Port profiles are not available; set the networks of this port under Core Settings.')) ]),
			this.portManager(p),
			cui.section(null, [
				field(_('PoE'), E('div', { 'class': 'u-fradios' }, [ off(_('Off'), true, _('This router has no PoE ports.')) ])),
				E('label', { 'class': 'u-check u-fdis', 'data-tip': _('Link speed is always negotiated on this router.') }, [
					E('input', { 'type': 'checkbox', 'disabled': '', 'checked': '' }), E('span', {}, [ _('Auto Negotiate Link Speed') ]) ])
			], { cls: 'u-psec-form' }),
			cui.section(_('Advanced'), [ cui.note(_('Interface and device options for this port are in Advanced (LuCI).')),
				E('div', { 'class': 'u-actions' }, [
					E('a', { 'class': 'btn u-pact', 'href': L.url('admin/network/network') }, [ _('Interfaces') ]),
					E('a', { 'class': 'btn u-pact', 'href': L.url('admin/network/network') + '#devices' }, [ _('Devices') ])
				]) ]),
			cui.section(_('Services'), [ E('label', { 'class': 'u-check u-fdis', 'data-tip': _('SD-WAN is not available on this router.') }, [
				E('input', { 'type': 'checkbox', 'disabled': '' }), E('span', {}, [ _('SD-WAN Underlay Port') ]) ]) ])
		];
	},

	/* VLAN Port Manager form (cortex/vlanui.js), kept per port across the 5 s refresh */
	portManager(p) {
		this.pm ??= {};

		return this.pm[p.device] ??= cui.card([ vui.portForm({
			port: p.device,
			snap: this.snap,
			saved: () => data.load().then((s) => { this.take(s); this.draw(); })
		}) ], 'u-pm-card');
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

		return node;
	},

	/*
	 * Overview (PT05): identity and live rates, history, connection,
	 * profile and operation, with the raw counters last and folded. A LAN
	 * port transmits what its client downloads.
	 */
	overview(p) {
		const st = p.stats || {};
		const r = this.rates[p.device];
		const role = p.role == 'wan' ? 'WAN' : _('Switching');
		const link = p.up ? `${speedName(p)}${p.duplex ? ` · ${p.duplex}` : ''}` : _('Not Connected');
		const oper = E('div', {}, cui.kv([ [ _('Operation'), role ], [ _('Link Speed'), link ] ]));
		const hist = this.history(p);

		data.devStatus(p.device).then((ds) => {
			if (!ds || !oper.isConnected)
				return;

			dom.content(oper, cui.kv([
				[ _('Operation'), role ],
				[ _('Link Speed'), link ],
				[ _('Auto Negotiation'), ds.autoneg == null ? null : ds.autoneg ? _('On') : _('Off') ],
				[ _('Flow Control'), ds['flow-control'] ? (ds['flow-control'].autoneg ? _('Auto') : _('Off')) : null ],
				[ _('PoE'), _('None') ]
			]));
		});

		return [
			cui.section(null, [
				cui.ident({
					glyph: E('i', { 'class': `u-port big ${tone(p)}` }, [ String(p.idx) ]),
					off: !p.up, sub: p.device, title: p.label, when: link
				}),
				...cui.kv([
					[ _('Download'), r && p.up ? E('span', { 'class': 'u-down' }, [ '↓ ', data.fmtRate(r[0]) ]) : '-' ],
					[ _('Upload'), r && p.up ? E('span', { 'class': 'u-up' }, [ '↑ ', data.fmtRate(r[1]) ]) : '-' ]
				])
			]),
			hist ? cui.section(null, [ hist ], { cls: 'u-psec-chart' }) : '',
			cui.section(_('Connection'), p.clients.length ? p.clients.map((c) =>
				E('a', { 'class': 'u-kv u-row-link', 'href': L.url('admin/clients') + `#client=${c.mac}` }, [
					E('span', { 'class': 'u-name' }, [ cui.glyph(c.kind), c.display ]), E('span', {}, [ c.ip || c.mac ])
				])) : [ cui.note(p.up ? _('No clients seen behind this port.') : _('Nothing is connected to this port.')) ]),
			cui.section(_('Port Profile'), cui.kv([
				[ _('Native VLAN'), p.vlan?.native || '-' ],
				[ _('Tagged VLANs'), p.vlan?.tagged || '-' ]
			])),
			cui.section(_('Operation'), [ oper ]),
			cui.section(_('Statistics'), cui.kv([
				[ _('Total ↓ (sent to client)'), data.fmtBytes(st.tx_bytes) ],
				[ _('Total ↑ (from client)'), data.fmtBytes(st.rx_bytes) ],
				[ _('Packets ↓/↑'), `${st.tx_packets ?? 0} / ${st.rx_packets ?? 0}` ],
				[ _('Errors ↓/↑'), `${st.tx_errors ?? 0} / ${st.rx_errors ?? 0}` ],
				[ _('Drops ↓/↑'), `${st.tx_dropped ?? 0} / ${st.rx_dropped ?? 0}` ]
			]), { id: 'port.stats', open: false })
		];
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
