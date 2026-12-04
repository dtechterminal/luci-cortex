'use strict';
'require view';
'require poll';
'require rpc';
'require dom';
'require fs';
'require uci';
'require cortex.data as data';
'require cortex.ui as cui';
'require cortex.slot as slot';
'require cortex.chart as chart';
'require cortex.speedtest as speedtest';
'require cortex.latency as latency';
'require cortex.dashw as dashw';

/*
 * Cortex dashboard (10.6 layout): a console column (this router, device
 * chain, uptime, internet uplink, period usage, throughput, internet
 * latency from cortex/latency.js and the speed test from
 * cortex/speedtest.js, Default WiFi Speeds, Dashboard Widgets), the
 * throughput chart from collectd's rrd files, the widget slots
 * (cortex/dashw.js) and a banner while a dual-slot board runs a one-shot
 * trial boot. Licensed to the public under the Apache License 2.0.
 */

/* Channel AI (package cortex-chanai): channel, width and outside airtime per radio */
const callChanai = rpc.declare({ object: 'cortex.chanai', method: 'status', expect: { '': {} } });
/* D04: the 10.6 chart empty state, an empty plot grid with the pictogram,
   title and text left-aligned over it, not a bare message. */
function chartEmpty(title, text) {
	return E('div', { 'class': 'u-cgrid' }, [
		E('div', { 'class': 'u-cgrid-g' }, Array.from({ length: 6 }, () => E('i'))),
		E('div', { 'class': 'u-cgrid-m' }, [ cui.icon('chart-column'), E('div', {}, [ E('strong', {}, [ title ]), text ? E('span', {}, [ text ]) : '' ]) ])
	]);
}

function chainItem(icon, n, label) {
	return E('span', { 'class': 'u-chain-i', 'data-tip': label }, [ cui.icon(icon), String(n) ]);
}

return view.extend({
	load() {
		return Promise.all([ data.useStyles(), data.load(), slot.status(),
			L.resolveDefault(fs.exec_direct('/usr/libexec/nlbwmon-action', [ 'periods' ], 'json'), null),
			L.resolveDefault(uci.load('nlbwmon').then(() => uci.get_first('nlbwmon', 'nlbwmon', 'database_interval')), null),
			L.resolveDefault(callChanai(), null) ]);
	},

	render([ , snap, st, periods, interval, chanai ]) {
		this.snap = snap;
		this.chanai = chanai;
		this.periodStart = dashw.period(periods, interval);
		this.dev = data.trafficDevice(snap);
		const savedRange = cui.store('cortex.dash.range');
		this.range = Object.hasOwn(chart.RANGES, savedRange) ? savedRange : '1h';
		this.chartView = cui.store('cortex.dash.source-view') == 'wifi' ? 'wifi' : 'internet';
		this.historyRequest = 0;
		this.historyTime = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
		this.live = null;
		/* D03: UniFi's live throughput sparkline under the Throughput row */
		this.samples = [];
		this.sparkEl = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
		[ [ 'class', 'u-dspark' ], [ 'viewBox', '0 0 100 48' ], [ 'preserveAspectRatio', 'none' ], [ 'aria-hidden', 'true' ] ].forEach(([ k, v ]) => this.sparkEl.setAttribute(k, v));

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
		this.latency = latency.widget({ open: () => {
			this.wpanel?.close();
			this.lpanel ??= new cui.Panel({});
			this.lpanel.open(_('Internet Latency'), [ { id: 'lat', icon: 'globe', label: _('Internet Latency'), render: () => this.latency.node } ], 'lat');
		} });
		this.latency.load();
		this.widgets = E('div', { 'class': 'u-dgrid' });

		/* interactive throughput chart (cortex/chart.js), kept across polls */
		this.chart = chart.create({
			title: _('Throughput'),
			height: 220,
			series: [ { label: _('Download'), cls: 'down', arrow: '↓' }, { label: _('Upload'), cls: 'up', arrow: '↑' } ],
			fmt: (v) => data.fmtRate(v),
			tooltip: (d, i, hidden) => dashw.tooltip(this.historyTime, d, i, hidden),
			hidden: cui.store('cortex.dash.hidden') || [],
			onToggle: (h) => cui.store('cortex.dash.hidden', h)
		});
		this.chart.tip.classList.add('u-dash-tip');

		const legend = this.chart.legend;

		const root = E('div', { 'class': 'u-dash' }, [
			this.console,
			E('div', { 'class': 'u-dmain' }, [
				dashw.box(null, [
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
					this.chartBody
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
		/* Channel AI only while it answered at load and its widget is shown */
		data.poll(() => Promise.all([ data.load(true), this.chanai && dashw.layout().includes('channels') ? L.resolveDefault(callChanai(), this.chanai) : this.chanai ]).then(([ s, c ]) => {
			this.snap = s;
			this.chanai = c;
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
				this.samples = this.samples.concat([ this.live ]).slice(-60);
				chart.spark(this.sparkEl, this.samples);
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

	/* Throughput history from collectd (RAM-backed, empty after a reboot). */
	history() {
		const host = this.snap.board?.hostname;
		const range = this.range, R = chart.RANGES[range];
		const source = this.sources.get(this.sourceMenu.value);
		const metric = this.metricMenu.value;
		const request = ++this.historyRequest;

		if (!source || !host) {
			this.chart.hide();
			dom.content(this.chartBody, this.chartView == 'wifi' ? chartEmpty(_('No WiFi Clients Found'), _('Turn on a WiFi radio and add WiFi clients to see performance data.')) :
				chartEmpty(_('Needs More Data'), _('The router has no interface with traffic counters.')));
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
				dom.content(this.chartBody, chartEmpty(_('Needs More Data'),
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

	/*
	 * D03 console, in the 10.6 order: device chain, System Uptime and the
	 * release, then Internet (the default route's interface and uptime),
	 * Data Usage (labelled with the real nlbwmon accounting period) and
	 * Throughput (the speed test reports there while it runs) with its
	 * live sparkline, internet latency, the speed test button, then
	 * Default WiFi Speeds and the Dashboard Widgets link. LAN IP,
	 * Fibre and the memory/storage meters are diagnostics: they live on
	 * Settings › Internet and Devices › Insights.
	 */
	draw() {
		const s = this.snap;
		const b = s.board || {};
		const info = s.info || {};
		const online = s.clients.filter((c) => c.online);
		const aps = s.radios.filter((r) => !r.disabled).length;
		const usage = s.clients.reduce((n, c) => n + (c.rx_bytes || 0) + (c.tx_bytes || 0), 0);
		const haveNlbw = s.clients.some((c) => c.rx_bytes != null);
		const up = s.uplink?.iface;
		const since = this.periodStart ? new Date(this.periodStart).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : null;
		const widths = (r) => {
			const cur = (/(\d+)$/.exec(r.htmode || '') || [])[1];
			const all = /^2/.test(r.band) ? [ '20', '40' ] : [ '20', '40', '80', '160' ];

			return E('div', { 'class': 'u-wspeed' }, [ E('span', { 'class': 'u-wspeed-b' }, [ r.band.replace(/\s*GHz/, ' GHz') ]),
				...all.map((w) => E('span', { 'class': `u-wspeed-w${w == cur ? ' on' : ''}${r.disabled ? ' off' : ''}` }, [ w ])) ]);
		};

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
				E('div', {}, cui.kv([ [ _('System Uptime'), data.fmtDuration(info.uptime) ] ])),
				E('a', { 'class': 'u-rel', 'href': L.url('admin/settings/system') + '#firmware' },
					[ b.release ? `${b.release.distribution} ${b.release.version}` : _('Firmware') ]),
				E('div', { 'class': 'u-console-kv' }, cui.kv([
					[ E('a', { 'class': 'u-dwan', 'href': `${L.url('admin/settings/internet')}#speedtest` }, [ cui.icon('globe'), _('Internet') ]),
						up ? E('span', { 'data-tip': _('Default route via %s').format(up.interface.toUpperCase()) }, [ data.fmtDuration(up.uptime) ]) : E('span', { 'class': 'u-bad' }, [ _('Offline') ]) ],
					[ since ? _('Data Usage since %s').format(since) : _('Data Usage'), haveNlbw ? E('span', { 'data-tip': _('Traffic to and from outside the local networks in the current bandwidth monitor period (nlbwmon).') }, [ data.fmtBytes(usage) ]) : '-' ],
					this.testing ? [ _('Speed Test'), this.speed.values ] :
						[ _('Throughput'), E('span', { 'id': 'u-live' }, this.live ? this.rate2(this.live) : [ '-' ]) ]
				])),
				this.dev ? this.sparkEl : '',
				this.latency.bar,
				this.speed.node
			]),
			E('section', { 'class': 'u-box u-console' }, [
				E('a', { 'class': 'u-kv u-wspeed-h', 'href': L.url('admin/settings/wifi') }, [ E('span', {}, [ _('Default WiFi Speeds') ]),
					E('span', {}, [ s.radios.length ? _('Per Radio') : _('No Radios'), cui.icon('chevron-right') ]) ]),
				s.radios.length ? E('div', { 'class': 'u-wspeed-l' }, [ _('Channel Widths (MHz)') ]) : '',
				...s.radios.map(widths)
			]),
			E('button', { 'type': 'button', 'class': 'u-link u-dlink', 'click': () => dashw.customize(this) }, [ _('Dashboard Widgets') ])
		]);

		dashw.draw(this);
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
