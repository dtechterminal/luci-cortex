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
 * Cortex dashboard (UniFi Network 11.1 layout): the console column (this
 * router, device chain, gateway, uptime, firmware state, the uplink with
 * its 24 h reachability, IPv4 address, period usage, live throughput with
 * a scrolling sparkline, internet latency and the speed test), Default
 * WiFi Speeds, the chart card (collectd history, the newest point kept
 * live, latency overlay and the health bar) and the widget cards
 * (cortex/dashw.js). Styles: cortex/dash.css.
 *
 * Live throughput: one batched network.device status read every 2 s
 * while the tab is visible (none while hidden, never two at once). The
 * source is the uplink's own device: the WAN device, or on a router that
 * reaches the Internet through its LAN, the one LAN port that is up.
 * Those counters come from the hardware (switch MIB, frame-engine GDM),
 * so flows the PPE forwards are included; the bridge (br-lan) only counts
 * what reaches the CPU. Licensed to the public under the Apache License 2.0.
 */

const callChanai = rpc.declare({ object: 'cortex.chanai', method: 'status', expect: { '': {} } });
const callUpdate = rpc.declare({ object: 'cortex.update', method: 'status', expect: { '': {} } });
const callLatHist = rpc.declare({ object: 'cortex.latency', method: 'history', params: [ 'target', 'range' ], expect: { '': {} } });
const callDev = rpc.declare({ object: 'network.device', method: 'status', params: [ 'name' ], expect: { '': {} } });
const PROTO = { ICMP: 1, IGMP: 2, TCP: 6, UDP: 17, GRE: 47, ESP: 50, ICMPV6: 58, SCTP: 132 };
const LIVE = 2000, SPAN = 300000;

function chartEmpty(title, text) {
	return E('div', { 'class': 'u-cgrid' }, [
		E('div', { 'class': 'u-cgrid-g' }, Array.from({ length: 6 }, () => E('i'))),
		E('div', { 'class': 'u-cgrid-m' }, [ cui.icon('chart-column'), E('div', {}, [ E('strong', {}, [ title ]), text ? E('span', {}, [ text ]) : '' ]) ])
	]);
}

function chainItem(icon, n, label) {
	return E('span', { 'class': 'u-chain-i', 'data-tip': label }, [ cui.icon(icon), String(n) ]);
}

function upLong(s) {
	s = Math.max(0, Math.floor(+s || 0));
	const d = Math.floor(s / 86400), h = Math.floor(s / 3600) % 24, m = Math.floor(s / 60) % 60;

	return `${d ? `${d}d ` : ''}${d || h ? `${h}h ` : ''}${m}m ${s % 60}s`;
}

/* the device whose counters stand for Internet traffic (see the header) */
function uplinkDev(s) {
	const w = s.wans.filter((i) => i.up)[0];
	const up = s.ports.filter((p) => p.up);

	if (w)
		return { name: w.device || w.l3_device, label: w.interface.toUpperCase(), facing: false };
	if (s.lan && up.length == 1)
		return { name: up[0].device, label: _('LAN uplink'), facing: false };
	if (s.lan)
		return { name: s.lan.l3_device || s.lan.device, label: _('Local LAN bridge'), facing: true };

	return null;
}

return view.extend({
	load() {
		const css = document.querySelector('link[data-cortex-dash]') || document.head.appendChild(
			E('link', { 'rel': 'stylesheet', 'href': `${L.resource('cortex/dash.css')}?v=${L.env.resource_version}`, 'data-cortex-dash': '' }));

		return Promise.all([ data.useStyles(), data.load(), slot.status(),
			L.resolveDefault(fs.exec_direct('/usr/libexec/nlbwmon-action', [ 'periods' ], 'json'), null),
			L.resolveDefault(uci.load('nlbwmon').then(() => uci.get_first('nlbwmon', 'nlbwmon', 'database_interval')), null),
			L.resolveDefault(callChanai(), null), L.resolveDefault(callUpdate(), null), latency.status(),
			L.resolveDefault(fs.read('/usr/share/nlbwmon/protocols'), ''),
			L.resolveDefault(uci.load('sqm'), null),
			css.sheet ? null : new Promise((r) => { css.addEventListener('load', r); css.addEventListener('error', r); }) ]);
	},

	render([ , snap, st, periods, interval, chanai, upd, lat, protos, sqm ]) {
		this.snap = snap;
		this.haveSqm = sqm != null;
		this.snapAt = Date.now();
		this.chanai = chanai;
		this.upd = upd;
		this.latSt = lat;
		this.monthly = /^\d+$/.test(String(interval || '')) && +interval > 0;
		this.periodStart = dashw.period(periods, interval);
		this.dev = uplinkDev(snap);
		this.names = {};
		String(protos || '').split('\n').forEach((l) => { const m = l.match(/^(\d+)\s+(\d+)\s+(.+)$/); if (m) this.names[`${m[1]} ${m[2]}`] = m[3].trim(); });
		const savedRange = cui.store('cortex.dash.range');
		this.range = Object.hasOwn(chart.RANGES, savedRange) ? savedRange : '1h';
		this.chartView = cui.store('cortex.dash.source-view') == 'wifi' ? 'wifi' : 'internet';
		this.historyRequest = 0;
		this.historyTime = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
		this.live = null;
		this.last = {};
		this.samples = [];
		this.tail = [];
		this.hist = null;
		this.sparkEl = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
		[ [ 'class', 'u-dspark' ], [ 'viewBox', '0 0 100 48' ], [ 'preserveAspectRatio', 'none' ], [ 'aria-hidden', 'true' ] ].forEach(([ k, v ]) => this.sparkEl.setAttribute(k, v));
		this.liveEl = E('span', { 'class': 'u-live' }, [ '-' ]);
		this.uptimeEl = E('span', {}, [ upLong(snap.info?.uptime) ]);
		this.ispEl = E('span', {}, [ '' ]);
		this.console = E('div', { 'class': 'u-dcol' });

		this.speed = speedtest.widget({ onMode: (on) => { this.testing = on; this.draw(); } });
		this.speed.load();
		this.chartBody = E('div', { 'class': 'u-chart-box' });
		this.healthEl = E('div', { 'class': 'u-dhealth', 'hidden': '' });
		this.sourceMenu = E('select', { 'class': 'cbi-input-select', 'aria-label': _('Traffic source'), 'change': () => {
			cui.store(`cortex.dash.source.${this.chartView}`, this.sourceMenu.value);
			this.tail = [];
			this.history();
		} });
		this.metricMenu = E('select', { 'class': 'cbi-input-select', 'aria-label': _('Chart metric'), 'change': () => this.history() }, [
			E('option', { 'value': 'avg' }, [ _('Average throughput') ]),
			E('option', { 'value': 'peak' }, [ _('Peak throughput') ])
		]);
		this.updateSources();
		this.latency = latency.widget({ open: () => {
			this.wpanel?.close();
			this.lpanel ??= new cui.Panel({});
			this.lpanel.open(_('Internet Latency'), [ { id: 'lat', icon: 'globe', label: _('Internet Latency'), render: () => this.latency.node } ], 'lat');
		} });
		this.latency.load();
		this.widgets = E('div', { 'class': 'u-dgrid' });

		this.chart = chart.create({
			title: _('Throughput'),
			height: 430,
			vgrid: true,
			series: [ { label: _('Download'), cls: 'down', arrow: '↓' }, { label: _('Upload'), cls: 'up', arrow: '↑' },
				{ label: _('Latency'), cls: 'lat', axis: 'y2' } ],
			fmt: (v) => data.fmtRate(v),
			y2fmt: (v) => `${Math.round(v)} ms`,
			tooltip: (d, i, hidden) => dashw.tooltip(this.historyTime, d, i, hidden),
			hidden: cui.store('cortex.dash.hidden') || [],
			onToggle: (h) => cui.store('cortex.dash.hidden', h)
		});
		this.chart.tip.classList.add('u-dash-tip');

		const root = this.root = E('div', { 'class': 'u-dash' }, [
			this.console,
			E('div', { 'class': 'u-dmain' }, [
				dashw.box(null, [
					E('div', { 'class': 'u-chart-bar' }, [
						cui.cap([ { id: 'internet', label: _('Internet') }, { id: 'wifi', label: _('WiFi') } ], this.chartView, (view) => {
							this.chartView = view;
							cui.store('cortex.dash.source-view', view);
							this.tail = [];
							this.updateSources();
							this.history();
						}, 'u-cap-sm'),
						this.sourceMenu,
						this.metricMenu,
						this.chart.legend,
						cui.cap(Object.entries(chart.RANGES).map(([ id, range ]) => ({ id, label: range.label })), this.range, (r) => {
							this.range = r;
							cui.store('cortex.dash.range', r);
							this.history();
						}, 'u-cap-sm')
					]),
					this.chartBody,
					this.healthEl
				], null, 'u-chart-card'),
				this.widgets
			])
		]);

		this.slotBox = E('div', {});
		const slotDraw = (s) => dom.content(this.slotBox, slot.banner(s, slotDraw));

		slotDraw(st);
		if (st)
			poll.add(() => slot.status().then(slotDraw), 60);

		this.draw();
		this.history();
		this.uptime();
		this.loadApps().then(() => dashw.draw(this));
		this.startLive();

		data.poll(() => Promise.all([ data.load(true), this.chanai && dashw.layout().includes('channels') ? L.resolveDefault(callChanai(), this.chanai) : this.chanai ]).then(([ s, c ]) => {
			this.snap = s;
			this.snapAt = Date.now();
			this.chanai = c;
			const dev = uplinkDev(s);
			if (dev?.name != this.dev?.name) { this.dev = dev; this.samples = []; }
			if (this.updateSources())
				this.history();
			this.draw();
		}), 30);
		poll.add(() => this.history(), 60);
		poll.add(() => this.loadApps().then(() => dashw.draw(this)), 120);
		poll.add(() => Promise.all([ L.resolveDefault(callUpdate(), this.upd), latency.status() ]).then(([ u, l ]) => {
			this.upd = u;
			this.latSt = l || this.latSt;
			this.uptime();
			this.draw();
		}), 300);

		return E('div', {}, [ this.slotBox, root ]);
	},

	/* the 2 s loop: paused while the tab is hidden, one read in flight at most */
	startLive() {
		const run = () => {
			window.clearTimeout(this.liveTimer);
			if (this.busy || document.hidden || (this.root.isConnected === false && this.shown))
				return;
			this.shown ||= this.root.isConnected;
			this.busy = true;
			const t0 = Date.now();
			this.tick().catch(() => {}).finally(() => {
				this.busy = false;
				if (!document.hidden)
					this.liveTimer = window.setTimeout(run, Math.max(500, LIVE - (Date.now() - t0)));
			});
		};

		document.addEventListener('visibilitychange', () => {
			window.clearTimeout(this.liveTimer);
			if (!document.hidden) {
				/* the gap is not one sample: start the rates again */
				this.last = {};
				run();
			}
		});
		run();
	},

	chartDev() {
		return this.sources.get(this.sourceMenu.value);
	},

	tick() {
		const cd = this.chartDev();
		const names = [ ...new Set([ this.dev?.name, cd?.name ].filter(Boolean)) ];

		dom.content(this.uptimeEl, upLong((this.snap.info?.uptime || 0) + (Date.now() - this.snapAt) / 1000));

		if (!names.length)
			return Promise.resolve();

		return Promise.all(names.map((n) => L.resolveDefault(callDev(n), null))).then((res) => {
			const now = Date.now();

			names.forEach((n, i) => {
				const s = res[i]?.statistics, l = this.last[n];

				if (!s)
					return;

				this.last[n] = { t: now, rx: s.rx_bytes, tx: s.tx_bytes };

				if (!l || now <= l.t || s.rx_bytes < l.rx || s.tx_bytes < l.tx)
					return;

				const dt = (now - l.t) / 1000, rx = (s.rx_bytes - l.rx) * 8 / dt, tx = (s.tx_bytes - l.tx) * 8 / dt;

				if (n == this.dev?.name) {
					this.live = this.dev.facing ? [ tx, rx ] : [ rx, tx ];
					this.samples = this.samples.filter((p) => p[0] > now - SPAN - LIVE).concat([ [ now, ...this.live ] ]);
					this.spark(now);
					dom.content(this.liveEl, this.rate2(this.live));
				}

				if (n == cd?.name) {
					this.tail.push([ now, ...(cd.facing ? [ tx, rx ] : [ rx, tx ]) ]);
					this.drawChart();
				}
			});
		});
	},

	/* the sparkline: the minute averages of the history until the live samples start */
	spark(now) {
		const first = this.samples[0]?.[0] ?? Infinity;

		chart.spark(this.sparkEl, (this.seed || []).filter((r) => r[0] < first).concat(this.samples), SPAN, now);
	},

	rate2(r) {
		return [
			E('span', { 'class': 'u-down' }, [ '↓ ', data.fmtRate(r[0]) ]), ' ',
			E('span', { 'class': 'u-up' }, [ '↑ ', data.fmtRate(r[1]) ])
		];
	},

	updateSources() {
		const up = this.dev && !this.dev.facing ? [ this.dev ] : [];
		const wired = this.snap.wans.filter((w) => w.up).map((w) => ({ name: w.device || w.l3_device, label: w.interface.toUpperCase(), facing: false }));
		const lan = this.snap.lan && { name: this.snap.lan.l3_device || this.snap.lan.device, label: _('Local LAN bridge'), facing: true };
		const sources = this.chartView == 'wifi' ? this.snap.wifaces.filter((w) => w.up).map((w) => ({
			name: w.ifname, label: w.ssid || w.ifname, facing: w.mode != 'sta'
		})) : up.concat(wired, lan ? [ lan ] : []);
		this.sources = new Map();
		sources.forEach((s) => { if (s.name && !this.sources.has(s.name)) this.sources.set(s.name, s); });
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

	/* latency history of the enabled targets (cortex-latency keeps 24 h) */
	latHist(range) {
		const ts = (this.latSt?.targets || []).filter((t) => t.enabled).slice(0, 3);

		return Promise.all(ts.map((t) => L.resolveDefault(callLatHist(t.id, range), null)));
	},

	/* latency points into the chart's buckets: [avg, min, max, loss%] or null */
	alignLat(times, lists) {
		const out = times.map(() => null), step = times.length > 1 ? times[1] - times[0] : 60000;

		(lists || []).forEach((r) => (r?.points || []).forEach(([ t, avg, min, max, loss ]) => {
			const i = Math.ceil((t * 1000 - times[0]) / step);

			if (i < 0 || i >= times.length)
				return;

			const o = out[i] ??= { n: 0, na: 0, avg: 0, min: Infinity, max: 0, loss: 0 };

			o.n++;
			o.loss += +loss || 0;
			if (avg != null) { o.na++; o.avg += avg; o.min = Math.min(o.min, min ?? avg); o.max = Math.max(o.max, max ?? avg); }
		}));

		return out.map((o) => o && [ o.na ? o.avg / o.na : null, o.na ? o.min : null, o.na ? o.max : null, o.loss / o.n ]);
	},

	/* 24 h reachability of the uplink from the latency probes */
	uptime() {
		return this.latHist('24h').then((lists) => {
			const best = {};

			lists.forEach((r) => (r?.points || []).forEach((p) => { best[p[0]] = Math.min(best[p[0]] ?? 100, +p[4] || 0); }));

			const v = Object.values(best);
			const pct = v.length ? 100 - v.reduce((a, b) => a + b, 0) / v.length : null;

			this.ispEl.className = pct == null ? '' : pct >= 99 ? 'u-dok' : 'u-dwarn';
			this.ispEl.dataset.tip = _('Share of latency probes answered in the last 24 hours');
			dom.content(this.ispEl, pct == null ? '' : `${pct.toFixed(2)}%`);
		});
	},

	/* Top Apps: the bandwidth monitor's totals per protocol and port */
	loadApps() {
		return L.resolveDefault(fs.exec_direct('/usr/libexec/nlbwmon-action', [ 'download', '-g', 'proto,port', '-o', '-rx_bytes' ], 'json'), null).then((j) => {
			if (!j || !Array.isArray(j.columns)) {
				this.apps = null;
				return;
			}

			const col = {}, by = {};

			j.columns.forEach((c, i) => col[c] = i);
			(j.data || []).forEach((r) => {
				const proto = r[col.proto], port = r[col.port];
				const name = this.names[`${PROTO[String(proto).toUpperCase()] ?? proto} ${port}`] || [ proto, port || null ].filter(Boolean).join('/');

				by[name] = (by[name] || 0) + (r[col.rx_bytes] || 0) + (r[col.tx_bytes] || 0);
			});
			this.apps = Object.entries(by).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([ name, bytes ]) => ({ name, bytes }));
		});
	},

	/* Throughput history from collectd (RAM-backed, empty after a reboot). */
	history() {
		const host = this.snap.board?.hostname;
		const range = this.range, R = chart.RANGES[range];
		const source = this.chartDev();
		const metric = this.metricMenu.value;
		const request = ++this.historyRequest;
		const lr = this.chartView == 'internet' && { '1h': '1h', '1d': '24h' }[range];

		if (!source || !host) {
			this.hist = null;
			this.chart.hide();
			this.healthEl.hidden = true;
			dom.content(this.chartBody, this.chartView == 'wifi' ? chartEmpty(_('No WiFi Clients Found'), _('Turn on a WiFi radio and add WiFi clients to see performance data.')) :
				chartEmpty(_('Needs More Data'), _('The router has no interface with traffic counters.')));
			return Promise.resolve();
		}

		const file = `/tmp/rrd/${host}/interface-${source.name}/if_octets.rrd`;
		return Promise.all([ chart.rrd(file, range), chart.rrd(file, range, 'MAX'), lr ? this.latHist(lr) : null ]).then(([ average, maximum, lat ]) => {
			if (request !== this.historyRequest)
				return;
			const current = metric == 'peak' ? maximum : average;
			const times = current?.times || [];
			const valuesFor = (sample) => {
				const indices = new Map(sample?.times.map((time, i) => [ time, i ]));
				return (source.facing ? [ 1, 0 ] : [ 0, 1 ]).map((k) => times.map((time) => {
					const value = sample?.cols[k]?.[indices.get(time)];
					return value == null ? null : value * 8;
				}));
			};
			const avg = valuesFor(average), peak = valuesFor(maximum);
			const values = metric == 'peak' ? peak : avg;
			const latv = this.alignLat(times, lat);

			if (source.name == this.dev?.name && !source.facing == !this.dev.facing) {
				this.seed = times.map((t, i) => [ t, avg[0][i], avg[1][i] ]).filter((r) => r[1] != null && r[2] != null);
				this.spark(Date.now());
			}

			this.drawHealth(latv);

			if (values[0].filter((v) => v != null).length < 5) {
				this.hist = null;
				this.chart.hide();
				dom.content(this.chartBody, chartEmpty(_('Needs More Data'),
					metric == 'peak' && !maximum ? _('This interface does not have a peak-rate archive.') :
						_('The statistics service keeps available history in RAM and starts again after each reboot.')));
				return;
			}

			this.hist = { times, values: values.concat([ latv.map((l) => l?.[0] ?? null) ]), detail: { avg, peak, lat: latv },
				labels: chart.labels(times, R.every, new Intl.DateTimeFormat(undefined, R.axis)) };
			this.drawChart();

			if (this.chartBody.firstChild !== this.chart.node)
				dom.content(this.chartBody, this.chart.node);
		});
	},

	/* the history plus one live point: the 2 s samples since its last row */
	drawChart() {
		const h = this.hist;

		if (!h)
			return;

		const end = h.times[h.times.length - 1] || 0;

		this.tail = this.tail.filter((p) => p[0] > end);

		if (!this.tail.length)
			return this.chart.update(h);

		const n = this.tail.length, now = this.tail[n - 1][0];
		const avg = [ 1, 2 ].map((k) => this.tail.reduce((a, p) => a + p[k], 0) / n);
		const max = [ 1, 2 ].map((k) => Math.max(...this.tail.map((p) => p[k])));
		const pick = this.metricMenu.value == 'peak' ? max : avg;

		this.chart.update({ times: h.times.concat([ now ]), labels: h.labels,
			values: [ h.values[0].concat([ pick[0] ]), h.values[1].concat([ pick[1] ]), h.values[2].concat([ null ]) ],
			detail: { avg: h.detail.avg.map((a, k) => a.concat([ avg[k] ])), peak: h.detail.peak.map((a, k) => a.concat([ max[k] ])), lat: h.detail.lat.concat([ null ]) } });
	},

	/* green while the latency probes were answered, orange with loss, red when none were */
	drawHealth(latv) {
		const known = latv.some(Boolean);

		this.healthEl.hidden = !known;
		dom.content(this.healthEl, known ? latv.map((l) => E('i', { 'class': !l ? 'none' : l[3] >= 100 ? 'bad' : l[3] > 0 ? 'warn' : '' })) : []);
	},

	/* the 11.1 console: identity, gateway, uptime, firmware, uplink, usage, throughput */
	draw() {
		const s = this.snap;
		const b = s.board || {};
		const online = s.clients.filter((c) => c.online);
		const aps = s.radios.filter((r) => !r.disabled).length;
		const usage = s.clients.reduce((n, c) => n + (c.rx_bytes || 0) + (c.tx_bytes || 0), 0);
		const haveNlbw = s.clients.some((c) => c.rx_bytes != null);
		const ui = s.uplink?.iface;
		const ip4 = (ui?.['ipv4-address'] || [])[0]?.address;
		const since = this.periodStart ? new Date(this.periodStart).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : null;
		const u = this.upd;
		const fw = u?.installed?.release ? `${_('Firmware')} ${u.installed.release}` : b.release ? `${b.release.distribution} ${b.release.version}` : _('Firmware');
		const fwState = { current: _('Up to date'), upgrade: _('Update available'), newer: _('Newer than the latest release'), unknown: _('Development build') }[u?.compare] || '-';
		const ai = (name) => (this.chanai?.radios || []).filter((x) => x.name == name)[0];
		const widths = (r) => {
			const cur = (/(\d+)$/.exec(r.htmode || '') || [])[1];
			const five = !/^2/.test(r.band);
			const w160 = ai(r.name)?.width160?.available === true;
			const dfs = ai(r.name)?.dfs?.available === true;

			return E('div', { 'class': 'u-wspeed' }, [ E('span', { 'class': 'u-wspeed-b' }, [ r.band.replace(/\s*GHz/, ' GHz') ]),
				...(five ? [ '20', '40', '80', '160' ] : [ '20', '40' ]).map((w) => E('span', {
					'class': `u-wspeed-w${w == cur ? ' on' : ''}${r.disabled ? ' off' : ''}${w == '160' && !w160 ? ' na' : ''}`,
					'data-tip': w == '160' && !w160 ? _('160 MHz is not available on this radio') : null }, [ w ])),
				five ? E('span', { 'class': `u-wspeed-w dfs${dfs ? '' : ' na'}`, 'data-tip': dfs ? _('DFS channels in use') : _('DFS channels are not available on this radio') }, [ 'DFS' ]) : '' ]);
		};

		dom.content(this.console, [
			E('section', { 'class': 'u-box u-console' }, [
				E('div', { 'class': 'u-dident' }, [ /G-2425G/.test(b.model || '')
					? E('img', { 'class': 'u-dphoto', 'src': `${L.resource('cortex/router-sm.webp')}?v=${L.env.resource_version}`, 'alt': '', 'width': 46, 'height': 38 })
					: cui.glyph('gateway'), E('strong', {}, [ b.hostname || '?' ]) ]),
				E('div', { 'class': 'u-chain' }, [
					chainItem('router', 1, _('Gateway')),
					E('i', { 'class': 'u-chain-l' }),
					chainItem('ethernet-port', s.ports.filter((p) => p.up).length, _('Ports in use')),
					E('i', { 'class': 'u-chain-l dot' }),
					chainItem('wifi', aps, _('Radios on')),
					E('i', { 'class': 'u-chain-l dot' }),
					chainItem('monitor-smartphone', online.length, _('Clients online'))
				]),
				E('div', {}, cui.kv([
					[ _('Gateway IP'), s.uplink?.gateway || '-' ],
					[ _('System Uptime'), this.uptimeEl ],
					[ fw, E('a', { 'class': 'u-dfw', 'href': L.url('admin/settings/updates') }, [ fwState ]) ]
				])),
				E('div', { 'class': 'u-dsep' }),
				E('div', {}, cui.kv([
					[ E('a', { 'class': 'u-dwan', 'href': L.url('admin/settings/internet') }, [ cui.icon('globe'), ui ? ui.interface.toUpperCase() : _('Internet') ]),
						ui ? this.ispEl : E('span', { 'class': 'u-bad' }, [ _('Offline') ]) ],
					[ _('IPv4 Address'), ip4 || '-' ],
					[ this.monthly ? _('Monthly Data Usage') : since ? _('Data Usage since %s').format(since) : _('Data Usage'),
						haveNlbw ? E('span', { 'data-tip': _('Traffic to and from outside the local networks in the current bandwidth monitor period (nlbwmon).') }, [ data.fmtBytes(usage) ]) : '-' ],
					this.testing ? [ _('Speed Test'), this.speed.values ] :
						[ _('Throughput'), E('span', { 'data-tip': this.dev ? _('Live, every 2 seconds, from the hardware counters of %s (%s)').format(this.dev.name, this.dev.label) : null }, [ this.liveEl ]) ]
				])),
				this.dev ? this.sparkEl : '',
				this.latency.bar,
				this.speed.node
			]),
			s.radios.length ? E('section', { 'class': 'u-box u-console' }, [
				E('a', { 'class': 'u-kv u-wspeed-h', 'href': L.url('admin/settings/wifi') }, [ E('span', {}, [ _('Default WiFi Speeds') ]),
					E('span', {}, [ _('Per Radio'), cui.icon('chevron-right') ]) ]),
				E('div', { 'class': 'u-wspeed-l' }, [ _('Channel Widths (MHz)') ]),
				...s.radios.map(widths)
			]) : '',
			this.qosCard(),
			E('button', { 'type': 'button', 'class': 'u-link u-dlink', 'click': () => dashw.customize(this) }, [ _('Dashboard Widgets') ])
		]);

		dashw.draw(this);
	},

	/* Smart Queues (sqm-scripts, cake): cake serves sparse, latency-sensitive
	   flows (calls, games, DNS) ahead of bulk transfers, so the card shows
	   those kinds of traffic. Hidden when sqm-scripts is not installed. */
	qosCard() {
		const qs = uci.sections('sqm', 'queue');

		if (!this.haveSqm)
			return '';

		const q = qs.filter((x) => x.enabled == '1')[0];
		const mbit = (k) => (+k > 0 ? String(Math.round(+k / 100) / 10) : '-');
		const kinds = [ [ 'phone-call', _('Voice calls') ], [ 'video', _('Video calls') ], [ 'gamepad-2', _('Gaming') ], [ 'globe', _('DNS and browsing') ] ];

		return E('section', { 'class': 'u-box u-console' }, [
			E('a', { 'class': 'u-kv u-wspeed-h', 'href': L.url('admin/settings/internet') }, [ E('span', {}, [ _('Traffic Prioritization') ]),
				E('span', {}, [ q ? _('Active') : _('Off'), cui.icon('chevron-right') ]) ]),
			E('div', { 'class': 'u-dqos' }, kinds.map(([ i, t ]) => E('span', { 'class': `u-dqos-i${q ? '' : ' off'}`, 'data-tip': t, 'aria-label': t }, [ cui.icon(i) ]))),
			E('div', { 'class': 'u-wspeed-l' }, [ q
				? _('Smart Queues on %s: ↓ %s, ↑ %s Mbit/s. Calls and games go first when the line is busy.').format(q.interface || '?', mbit(q.download), mbit(q.upload))
				: _('Turn on Smart Queues so calls and games stay smooth when the line is busy.') ])
		]);
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
