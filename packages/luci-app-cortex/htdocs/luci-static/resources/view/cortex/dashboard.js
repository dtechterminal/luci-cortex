'use strict';
'require view';
'require poll';
'require dom';
'require fs';
'require uci';
'require cortex.data as data';
'require cortex.ui as cui';
'require cortex.slot as slot';
'require cortex.chart as chart';
'require cortex.speedtest as speedtest';
'require cortex.latency as latency';

/*
 * Cortex dashboard (10.6 layout): a console column (this router, device
 * chain, uptime, period usage, throughput and the speed test from
 * cortex/speedtest.js, Default WiFi Speeds, Dashboard Widgets), the
 * throughput chart from collectd's rrd files with internet latency
 * (cortex/latency.js), the widget slots (Top APs, Top Clients, TX
 * retries, WiFi connectivity, signal), and a banner while a dual-slot
 * board runs a one-shot trial boot. Licensed to the public under the Apache
 * License 2.0.
 */

function box(title, body, extra, cls) {
	return E('section', { 'class': `u-box u-widget ${cls || ''}` }, [
		title ? E('header', { 'class': 'u-widget-h' }, [ E('span', {}, [ title ]), extra || '' ]) : ''
	].concat(body));
}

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
			L.resolveDefault(uci.load('nlbwmon').then(() => uci.get_first('nlbwmon', 'nlbwmon', 'database_interval')), null) ]);
	},

	render([ , snap, st, periods, interval ]) {
		this.snap = snap;
		this.periodStart = this.period(periods, interval);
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
		data.poll(() => data.load(true).then((s) => {
			this.snap = s;
			if (this.updateSources())
				this.history();
			this.draw();
		}), 30);
		poll.add(() => this.history(), 60);

		return E('div', {}, [ this.slotBox, root ]);
	},

	/*
	 * Start of the current bandwidth-monitor (nlbwmon) accounting period:
	 * the newest stored period, else derived from database_interval (a
	 * day of the month, or "YYYY-MM-DD/days"); null when neither is known.
	 */
	period(periods, interval) {
		const stored = (periods?.periods || []).slice().sort().reverse()[0];
		const now = new Date();
		let m;

		if (stored)
			return stored;

		if ((m = /^(-?\d+)$/.exec(String(interval || '')))) {
			const day = +m[1];
			const at = (y, mo) => day > 0 ? new Date(y, mo, day) : new Date(y, mo + 1, day + 1);
			let d = at(now.getFullYear(), now.getMonth());

			if (d > now)
				d = at(now.getFullYear(), now.getMonth() - 1);

			return d.getTime();
		}

		if ((m = /^(\d{4})-(\d\d)-(\d\d)\/(\d+)$/.exec(String(interval || '')))) {
			const base = new Date(+m[1], +m[2] - 1, +m[3]).getTime();
			const step = +m[4] * 86400000;

			return base + Math.floor((now.getTime() - base) / step) * step;
		}

		return null;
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
	 * release, then Data Usage (labelled with the real nlbwmon accounting
	 * period) and Throughput (the speed test reports there while it runs),
	 * then Default WiFi Speeds and the Dashboard Widgets link. LAN IP,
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
					[ since ? _('Data Usage since %s').format(since) : _('Data Usage'), haveNlbw ? E('span', { 'data-tip': _('Traffic to and from outside the local networks in the current bandwidth monitor period (nlbwmon).') }, [ data.fmtBytes(usage) ]) : '-' ],
					this.testing ? [ _('Speed Test'), this.speed.values ] :
						[ _('Throughput'), E('span', { 'id': 'u-live' }, this.live ? this.rate2(this.live) : [ '-' ]) ]
				])),
				this.speed.node
			]),
			E('section', { 'class': 'u-box u-console' }, [
				E('a', { 'class': 'u-kv u-wspeed-h', 'href': L.url('admin/settings/wifi') }, [ E('span', {}, [ _('Default WiFi Speeds') ]),
					E('span', {}, [ s.radios.length ? _('Per Radio') : _('No Radios'), cui.icon('chevron-right') ]) ]),
				s.radios.length ? E('div', { 'class': 'u-wspeed-l' }, [ _('Channel Widths (MHz)') ]) : '',
				...s.radios.map(widths)
			]),
			E('button', { 'type': 'button', 'class': 'u-link u-dlink', 'click': () => this.customize() }, [ _('Dashboard Widgets') ])
		]);

		this.drawWidgets();
	},

	/* D02: the 10.6 widget slots, in the stored order; each shows its real
	   data or the reference empty state (no AP/client telemetry invented). */
	drawWidgets() {
		const s = this.snap;
		const on = this.layout();
		const wclients = s.clients.filter((c) => c.online && c.wireless);
		const radios = s.radios.filter((r) => !r.disabled);
		const W = {
			aps: () => box(_('Top APs'), radios.length ? E('div', { 'class': 'u-tiles' }, radios.map((r) => E('a', { 'class': 'u-tile-i', 'href': L.url('admin/settings/wifi'),
				'data-tip': `${r.band} · ${r.ifaces.reduce((n, w) => n + w.clients.length, 0)} ${_('clients')}` },
				[ E('span', { 'class': 'u-tile-g' }, [ cui.icon('wifi') ]), E('span', { 'class': 'u-tile-l' }, [ r.band ]) ]))) :
				E('div', { 'class': 'u-wempty' }, [ s.radios.length ? _('All radios are off') : _('No Access Points') ])),
			clients: () => box(_('Top Clients'), this.topClients(s), E('a', { 'href': L.url('admin/clients') }, [ _('All') ])),
			retries: () => box(_('AP Radio TX Retries'), [ E('div', { 'class': 'u-wscale' }, [ '35%+', '25%', '20%', '15%', '10%', '5%', '0%' ].map((t, i) =>
				E('div', {}, [ E('i', { 'class': `r${i}` }), E('span', {}, [ t ]) ]))),
				E('div', { 'class': 'u-wempty sm' }, [ wclients.length ? _('Retry rates are not reported by these radios.') : _('No WiFi Clients') ]) ], null, 'u-w-half'),
			connectivity: () => box(_('WiFi Connectivity'), [ E('div', { 'class': 'u-wsteps' }, [ _('Association'), _('Authentication'), _('DHCP'), _('DNS') ].map((t) =>
				E('span', {}, [ t ]))), E('div', { 'class': 'u-wempty sm' }, [ wclients.length ? _('Connection attempts are not recorded.') : _('No WiFi Clients') ]) ], null, 'u-w-half'),
			signal: () => box(_('Signal Strength'), [ E('div', { 'class': 'u-wsignal' }, [ E('div', { 'class': 'u-wsignal-bar' },
				wclients.filter((c) => c.signal != null).map((c) => E('i', { 'style': `left:${Math.max(0, Math.min(100, (c.signal + 90) / 60 * 100)).toFixed(1)}%`, 'data-tip': `${c.display} · ${c.signal} dBm` }))),
				E('div', { 'class': 'u-wsignal-l' }, [ -90, -85, -80, -75, -70, -65, -60, -55, -50, -45, -40, -35, -30 ].map((n) => E('span', {}, [ String(n) ]))) ]),
				wclients.length ? '' : E('div', { 'class': 'u-wempty sm' }, [ _('No WiFi Clients') ]) ])
		};

		dom.content(this.widgets, on.filter((k) => W[k]).map((k) => W[k]()));
	},

	/* Stored widget order and visibility (this browser). */
	layout() {
		const all = [ 'aps', 'clients', 'retries', 'connectivity', 'signal' ];
		const saved = cui.store('cortex.dash.widgets');

		return Array.isArray(saved) ? saved.filter((k) => all.indexOf(k) >= 0) : all;
	},

	/* D06: Dashboard Widgets drawer (choose and reorder, Restore Default). */
	customize() {
		const names = { aps: _('Top APs'), clients: _('Top Clients'), retries: _('AP Radio TX Retries'), connectivity: _('WiFi Connectivity'), signal: _('Signal Strength') };
		const all = Object.keys(names);
		const panel = this.wpanel ??= new cui.Panel({});
		const render = () => {
			const on = this.layout();
			const order = on.concat(all.filter((k) => on.indexOf(k) < 0));
			const save = (list) => { cui.store('cortex.dash.widgets', list); this.drawWidgets(); panel.draw(); };
			const move = (k, d) => {
				const list = on.slice();
				const i = list.indexOf(k);

				if (i < 0 || i + d < 0 || i + d >= list.length)
					return;

				list.splice(i, 1);
				list.splice(i + d, 0, k);
				save(list);
			};

			return [
				cui.section(null, order.map((k) => E('div', { 'class': 'u-wpick' }, [
					E('label', { 'class': 'u-check' }, [ E('input', { 'type': 'checkbox', 'checked': on.indexOf(k) >= 0 ? '' : null,
						'change': (ev) => save(ev.target.checked ? on.concat([ k ]) : on.filter((x) => x != k)) }), E('span', {}, [ names[k] ]) ]),
					E('button', { 'type': 'button', 'class': 'u-iconbtn', 'aria-label': _('Move up'), 'disabled': on.indexOf(k) <= 0 ? '' : null,
						'click': () => move(k, -1) }, [ cui.icon('chevron-up') ]),
					E('button', { 'type': 'button', 'class': 'u-iconbtn', 'aria-label': _('Move down'), 'disabled': on.indexOf(k) < 0 || on.indexOf(k) == on.length - 1 ? '' : null,
						'click': () => move(k, 1) }, [ cui.icon('chevron-down') ])
				]))),
				cui.note(_('The chart stays at the top. Choices are kept in this browser.')),
				E('button', { 'type': 'button', 'class': 'u-link', 'click': () => { cui.store('cortex.dash.widgets', null); this.drawWidgets(); panel.draw(); } }, [ _('Restore Default') ])
			];
		};

		panel.open(_('Dashboard Widgets'), [ { id: 'widgets', icon: 'layout-grid', label: _('Dashboard Widgets'), render } ], 'widgets');
	},

	topClients(s) {
		const list = s.clients.filter((c) => c.online)
			.map((c) => [ c, (c.rx_bytes || 0) + (c.tx_bytes || 0) ])
			.sort((a, b) => b[1] - a[1]).slice(0, 12);

		if (!list.length)
			return E('div', { 'class': 'u-wempty' }, [ _('No Active Clients') ]);

		return E('div', { 'class': 'u-tiles' }, list.map(([ c, n ]) => E('a', {
			'class': 'u-tile-i',
			'href': L.url('admin/clients') + `#client=${c.mac}`,
			'data-tip': `${c.display}${n ? ` · ${data.fmtBytes(n)}` : ''}`
		}, [ E('span', { 'class': 'u-tile-g' }, [ cui.client(c, 24) ]), E('span', { 'class': 'u-tile-l' }, [ c.display ]) ])));
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
