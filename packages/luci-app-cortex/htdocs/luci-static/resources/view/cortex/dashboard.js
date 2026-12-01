'use strict';
'require view';
'require poll';
'require dom';
'require cortex.data as data';
'require cortex.ui as cui';
'require cortex.slot as slot';
'require cortex.hw as hw';
'require cortex.chart as chart';
'require cortex.vlanui as vui';
'require cortex.speedtest as speedtest';
'require cortex.latency as latency';

/*
 * Cortex dashboard: a console column (this router, device counts, key
 * figures, the speed test from cortex/speedtest.js) and widgets (throughput history from collectd's rrd files, top
 * clients by traffic, ports, Wi-Fi), internet latency under the throughput chart (cortex/latency.js), and a banner while a dual-slot board
 * runs a one-shot trial boot. Licensed to the public under the Apache
 * License 2.0.
 */

function box(title, body, extra, cls) {
	return E('section', { 'class': `u-box u-widget ${cls || ''}` }, [
		title ? E('header', { 'class': 'u-widget-h' }, [ E('span', {}, [ title ]), extra || '' ]) : ''
	].concat(body));
}

function chainItem(icon, n, label) {
	return E('span', { 'class': 'u-chain-i', 'data-tip': label }, [ cui.icon(icon), String(n) ]);
}

return view.extend({
	load() {
		return Promise.all([ data.useStyles(), data.load(), slot.status(), hw.gpon(), hw.gponStatus() ]);
	},

	render([ , snap, st, gpon, gst ]) {
		this.snap = snap;
		this.gpon = gpon;
		this.gst = gst;
		this.dev = data.trafficDevice(snap);
		const savedRange = cui.store('cortex.dash.range');
		this.range = Object.hasOwn(chart.RANGES, savedRange) ? savedRange : '1h';
		this.chartView = cui.store('cortex.dash.source-view') == 'wifi' ? 'wifi' : 'internet';
		this.historyRequest = 0;
		this.historyTime = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
		this.live = null;

		this.console = E('div', { 'class': 'u-dcol' });

		/* speed test (cortex/speedtest.js): its button sits under the
		 * throughput row, which shows the test while one runs */
		this.speed = speedtest.widget({ onMode: (on) => { this.testing = on; this.draw(); } });
		this.speed.load();
		this.chartBody = E('div', { 'class': 'u-chart-box' });
		this.sourceMenu = E('select', { 'class': 'cbi-input-select', 'aria-label': _('Traffic source'), 'change': () => {
			cui.store(`cortex.dash.source.${this.chartView}`, this.sourceMenu.value);
			this.history();
		} });
		this.metricMenu = E('select', { 'class': 'cbi-input-select', 'aria-label': _('Chart metric'), 'change': () => this.history() }, [
			E('option', { 'value': 'avg' }, [ _('Average throughput') ]),
			E('option', { 'value': 'peak' }, [ _('Peak throughput') ])
		]);
		this.updateSources();
		/* internet latency (package cortex-latency): hidden when it is not installed */
		this.latency = latency.widget();
		this.latency.load();
		this.widgets = E('div', { 'class': 'u-dgrid' });

		/* interactive throughput chart (cortex/chart.js), kept across polls */
		this.chart = chart.create({
			title: _('Throughput'),
			height: 220,
			series: [ { label: _('Download'), cls: 'down', arrow: '↓' }, { label: _('Upload'), cls: 'up', arrow: '↑' } ],
			fmt: (v) => data.fmtRate(v),
			tooltip: (d, i, hidden) => this.throughputTooltip(d, i, hidden),
			hidden: cui.store('cortex.dash.hidden') || [],
			onToggle: (h) => cui.store('cortex.dash.hidden', h)
		});
		this.chart.tip.classList.add('u-dash-tip');

		const legend = this.chart.legend;

		const root = E('div', { 'class': 'u-dash' }, [
			this.console,
			E('div', { 'class': 'u-dmain' }, [
				box(null, [
					E('div', { 'class': 'u-chart-bar' }, [
						E('div', { 'class': 'u-chart-title' }, [
							E('strong', {}, [ _('Throughput') ]),
						]),
						cui.cap([ { id: 'internet', label: _('Internet') }, { id: 'wifi', label: _('WiFi') } ], this.chartView, (view) => {
							this.chartView = view;
							cui.store('cortex.dash.source-view', view);
							this.updateSources();
							this.history();
						}, 'u-cap-sm'),
						this.sourceMenu,
						this.metricMenu,
						legend,
						cui.cap(Object.entries(chart.RANGES).map(([ id, range ]) => ({ id, label: range.label })), this.range, (r) => {
							this.range = r;
							cui.store('cortex.dash.range', r);
							this.history();
						}, 'u-cap-sm')
					]),
					this.chartBody,
					this.latency.node
				], null, 'u-chart-card'),
				this.widgets
			])
		]);

		/* trial boot of the firmware slot: Keep OpenWrt / Return to stock */
		this.slotBox = E('div', {});
		const slotDraw = (s) => dom.content(this.slotBox, slot.banner(s, slotDraw));

		slotDraw(st);
		if (st)
			poll.add(() => slot.status().then(slotDraw), 60);

		this.draw();
		this.history();
		/* A second quick sample, so the live figure shows straight away. */
		this.tick().then(() => window.setTimeout(() => this.tick(), 1500));

		poll.add(() => this.tick(), 5);
		poll.add(() => data.load().then((s) => {
			this.snap = s;
			if (this.updateSources())
				this.history();
			this.draw();
		}), 30);
		poll.add(() => this.history(), 60);

		return E('div', {}, [ this.slotBox, root ]);
	},

	/* Live throughput from the traffic device's counters. */
	tick() {
		if (!this.dev)
			return Promise.resolve();

		return data.devStatus(this.dev.name).then((st) => {
			const s = st?.statistics;
			const now = Date.now();

			if (!s)
				return;

			if (this.last && now > this.last.t) {
				const dt = (now - this.last.t) / 1000;
				const rx = Math.max(0, (s.rx_bytes - this.last.rx) * 8 / dt);
				const tx = Math.max(0, (s.tx_bytes - this.last.tx) * 8 / dt);

				/* On the LAN bridge the router transmits what clients download. */
				this.live = (this.dev.label == 'LAN') ? [ tx, rx ] : [ rx, tx ];
			}

			this.last = { t: now, rx: s.rx_bytes, tx: s.tx_bytes };

			const el = document.getElementById('u-live');

			if (el && this.live)
				dom.content(el, this.rate2(this.live));
		});
	},

	rate2(r) {
		return [
			E('span', { 'class': 'u-down' }, [ '↓ ', data.fmtRate(r[0]) ]), ' ',
			E('span', { 'class': 'u-up' }, [ '↑ ', data.fmtRate(r[1]) ])
		];
	},

	updateSources() {
		const wired = this.snap.wans.filter((w) => w.up).map((w) => ({
			name: w.l3_device || w.device, label: w.interface.toUpperCase(), clientFacing: false
		}));
		const fallback = this.snap.lan && {
			name: this.snap.lan.l3_device || this.snap.lan.device,
			label: _('Local LAN bridge'), clientFacing: true
		};
		const sources = this.chartView == 'wifi' ? this.snap.wifaces.filter((w) => w.up).map((w) => ({
			name: w.ifname, label: w.ssid || w.ifname, clientFacing: w.mode != 'sta'
		})) : wired.concat(fallback && !wired.some((source) => source.name === fallback.name) ? [ fallback ] : []);
		this.sources = new Map(sources.filter((source) => source.name).map((source) => [ source.name, source ]));
		const preferred = cui.store(`cortex.dash.source.${this.chartView}`);
		const catalog = JSON.stringify(Array.from(this.sources.values()));
		if (catalog === this.sourceCatalog)
			return false;
		this.sourceCatalog = catalog;
		const options = Array.from(this.sources.values(), ({ name, label }) => E('option', { 'value': name }, [ `${label} · ${name}` ]));
		this.sourceMenu.disabled = !options.length;
		dom.content(this.sourceMenu, options.length ? options : E('option', { 'value': '' }, [ _('No source available') ]));
		if (this.sources.has(preferred))
			this.sourceMenu.value = preferred;
		return true;
	},

	throughputTooltip(d, i, hidden) {
		const time = d.times[i], start = d.times[i - 1] ?? (time - (d.times[i + 1] - time));
		const date = this.historyTime;
		const rows = [];
		const series = [ [ _('Avg. Download'), _('Peak Download'), 'down' ], [ _('Avg. Upload'), _('Peak Upload'), 'up' ] ];
		series.forEach(([ average, peak, cls ], k) => {
			if (!hidden.has(k)) {
				for (const [ label, samples ] of [ [ average, d.detail.avg ], [ peak, d.detail.peak ] ]) {
					const value = samples[k]?.[i];
					rows.push({ label, value: value == null ? '—' : data.fmtRate(value), cls });
				}
			}
		});
		for (const label of [ _('Avg. Latency'), _('Min. Latency'), _('Max. Latency'), _('Packet Loss') ])
			rows.push({ label, value: '—' });
		const title = time == null ? '' : Number.isFinite(start) && date.formatRange ? date.formatRange(start, time) : date.format(time);
		return { title, rows };
	},

	/* Throughput history from collectd (RAM-backed, empty after a reboot). */
	history() {
		const host = this.snap.board?.hostname;
		const range = this.range, R = chart.RANGES[range];
		const source = this.sources.get(this.sourceMenu.value);
		const metric = this.metricMenu.value;
		const request = ++this.historyRequest;

		if (!source || !host) {
			this.chart.hide();
			dom.content(this.chartBody, cui.empty('chart-no-axes-column', _('No traffic source'),
				this.chartView == 'wifi' ? _('There are no active WiFi interfaces.') : _('The router has no interface with traffic counters.')));
			return Promise.resolve();
		}

		const file = `/tmp/rrd/${host}/interface-${source.name}/if_octets.rrd`;
		return Promise.all([ chart.rrd(file, range), chart.rrd(file, range, 'MAX') ]).then(([ average, maximum ]) => {
			if (request !== this.historyRequest)
				return;
			const current = metric == 'peak' ? maximum : average;
			const times = current?.times || [];
			const valuesFor = (sample) => {
				const indices = new Map(sample?.times.map((time, i) => [ time, i ]));
				return (source.clientFacing ? [ 1, 0 ] : [ 0, 1 ]).map((k) => times.map((time) => {
					const value = sample?.cols[k]?.[indices.get(time)];
					return value == null ? null : value * 8;
				}));
			};
			const avg = valuesFor(average), peak = valuesFor(maximum);
			const values = metric == 'peak' ? peak : avg;

			if (values[0].filter((v) => v != null).length < 5) {
				this.chart.hide();
				dom.content(this.chartBody, cui.empty('chart-no-axes-column', _('Needs More Data'),
					metric == 'peak' && !maximum ? _('This interface does not have a peak-rate archive.') :
						_('The statistics service keeps available history in RAM and starts again after each reboot.')));
				return;
			}

			this.chart.update({ times, values, detail: { avg, peak },
				labels: chart.labels(times, R.every, new Intl.DateTimeFormat(undefined, R.axis)) });

			if (this.chartBody.firstChild !== this.chart.node)
				dom.content(this.chartBody, this.chart.node);
		});
	},

	draw() {
		const s = this.snap;
		const b = s.board || {};
		const info = s.info || {};
		const online = s.clients.filter((c) => c.online);
		const aps = s.radios.filter((r) => !r.disabled).length;
		const gw = s.uplink?.gateway;
		const lanIp = s.lan ? (s.lan['ipv4-address'] || [])[0]?.address : null;
		const mem = info.memory || {};
		const used = mem.total ? mem.total - (mem.available ?? mem.free) : 0;
		const usage = s.clients.reduce((n, c) => n + (c.rx_bytes || 0) + (c.tx_bytes || 0), 0);
		const haveNlbw = s.clients.some((c) => c.rx_bytes != null);

		dom.content(this.console, [
			E('section', { 'class': 'u-box u-console' }, [
				E('div', { 'class': 'u-ident' }, [
					E('span', { 'class': 'u-tile' }, [ cui.glyph('gateway') ]),
					E('div', {}, [
						E('strong', {}, [ b.hostname || '?' ]),
						E('div', { 'class': 'u-chain' }, [
							chainItem('router', 1, _('Gateway')),
							E('i', { 'class': 'u-chain-l' }),
							chainItem('ethernet-port', s.ports.filter((p) => p.up).length, _('Ports in use')),
							E('i', { 'class': 'u-chain-l dot' }),
							chainItem('wifi', aps, _('Radios on')),
							E('i', { 'class': 'u-chain-l dot' }),
							chainItem('monitor-smartphone', online.length, _('Clients online'))
						])
					])
				]),
				E('div', { 'class': 'u-console-kv' }, cui.kv([
					[ _('Gateway IP'), gw || '-' ],
					[ _('Fibre (GPON)'), this.gst || this.gpon ? E('a', { 'href': `${L.url('admin/settings/internet')}#fibre` },
						[ this.gst ? hw.gponText(this.gst).short : this.gpon.pon?.supported ? _('Driver loaded') : _('Not supported yet') ]) : null ],
					[ _('LAN IP'), lanIp ],
					[ _('System Uptime'), data.fmtDuration(info.uptime) ],
					[ E('small', {}, [ b.release ? `${b.release.distribution} ${b.release.version}` : '' ]), E('small', { 'class': 'u-muted' }, [ b.model || '' ]) ]
				])),
				E('div', { 'class': 'u-console-kv' }, cui.kv([
					[ _('Data Usage'), haveNlbw ? E('span', { 'data-tip': _('Traffic to and from outside the local networks in the current bandwidth monitor period (nlbwmon).') }, [ data.fmtBytes(usage) ]) : '-' ],
					this.testing ? [ _('Speed Test'), this.speed.values ] :
						[ _('Throughput'), E('span', { 'id': 'u-live' }, this.live ? this.rate2(this.live) : [ '-' ]) ]
				])),
				this.speed.node
			]),
			E('section', { 'class': 'u-box u-console' }, [
				E('div', { 'class': 'u-widget-h' }, [ E('span', {}, [ _('System') ]) ]),
				this.meter(_('Memory'), mem.total ? used / mem.total * 100 : 0, mem.total ? `${data.fmtBytes(used)} / ${data.fmtBytes(mem.total)}` : '-'),
				this.meter(_('Storage'), info.root?.total ? info.root.used / info.root.total * 100 : 0, info.root?.total ? `${data.fmtBytes(info.root.used * 1024)} / ${data.fmtBytes(info.root.total * 1024)}` : '-'),
				E('div', { 'class': 'u-console-kv' }, cui.kv([ [ _('Load Average'), (info.load || []).map((l) => (l / 65536).toFixed(2)).join(' · ') ] ]))
			]),
			E('a', { 'class': 'u-dlink', 'href': L.url('admin/status/overview') }, [ _('Status Overview') ])
		]);

		dom.content(this.widgets, [
			box(_('Top Clients'), this.topClients(s), E('a', { 'href': L.url('admin/clients') }, [ _('All') ]), 'u-w-wide'),
			box(_('Ports'), E('div', { 'class': 'u-pstrip' }, s.ports.map((p, i, all, vs = vui.summary(vui.fromSnap(s), p.device)) => E('a', {
				'class': 'u-pstrip-i',
				'href': L.url('admin/ports') + `#port=${p.device}`,
				'data-tip': vs?.text || null	/* VLAN port profile (cortex/vlanui.js) */
			}, [
				E('i', { 'class': `u-port ${!p.up ? 'down' : p.speed > 1000 ? 'mg' : p.speed == 1000 ? 'ge' : 'fe'}` }, [ String(p.label).replace(/\D+/g, '') || 'W' ]),
				E('span', {}, [ p.label ]),
				E('span', { 'class': 'u-muted' }, [ p.up ? `${p.speed} Mbps` : _('Down') ]),
				vs ? E('span', { 'class': 'u-muted', 'style': 'white-space:nowrap' }, [ vs.short ]) : ''
			])))),
			/* every radio, disabled ones too (as UniFi lists them) */
			box(_('WiFi'), s.radios.length ?
				E('div', {}, cui.kv(s.radios.map((r) => [ r.band, r.disabled ? _('Disabled') : `${_('Channel')} ${r.channel ?? '?'} · ${r.ifaces.reduce((n, w) => n + w.clients.length, 0)} ${_('clients')}` ]))) :
				E('div', { 'class': 'u-empty sm' }, [ cui.icon('wifi-off'), E('strong', {}, [ _('No WiFi radios') ]),
					E('a', { 'href': L.url('admin/network/wireless') }, [ _('Settings › WiFi') ]) ]))
		]);
	},

	meter(label, pct, text) {
		return E('div', { 'class': 'u-meter' }, [
			E('div', { 'class': 'u-kv' }, [ E('span', {}, [ label ]), E('span', {}, [ text ]) ]),
			E('div', { 'class': 'u-bar' }, [ E('i', { 'style': `width:${Math.min(100, pct).toFixed(1)}%` }) ])
		]);
	},

	topClients(s) {
		const list = s.clients.filter((c) => c.online)
			.map((c) => [ c, (c.rx_bytes || 0) + (c.tx_bytes || 0) ])
			.sort((a, b) => b[1] - a[1]).slice(0, 12);

		if (!list.length)
			return cui.empty('monitor-smartphone', _('No Active Clients'));

		return E('div', { 'class': 'u-tiles' }, list.map(([ c, n ]) => E('a', {
			'class': 'u-tile-i',
			'href': L.url('admin/clients') + `#client=${c.mac}`,
			'data-tip': `${c.display}${n ? ` · ${data.fmtBytes(n)}` : ''}`
		}, [ E('span', { 'class': 'u-tile-g' }, [ cui.glyph(c.kind) ]), E('span', { 'class': 'u-tile-l' }, [ c.display ]) ])));
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
