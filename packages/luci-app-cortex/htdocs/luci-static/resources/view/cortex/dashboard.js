'use strict';
'require view';
'require poll';
'require rpc';
'require dom';
'require uci';
'require cortex.data as data';
'require cortex.net as net';
'require cortex.ui as cui';
'require cortex.slot as slot';
'require cortex.chart as chart';
'require cortex.speedtest as speedtest';
'require cortex.latency as latency';
'require cortex.dashw as dashw';
'require cortex.hw as hw';
'require cortex.chanai as chanai';
'require cortex.update as upd';
'require cortex.voice as voice';
'require cortex.brand as brand';
'require cortex.radio as radio';
'require cortex.nlbw as nlbw';

/*
 * Cortex dashboard (UniFi Network 11.1 layout): the console column (this
 * router, device chain, gateway, uptime, firmware state, the uplink with
 * its 24 h reachability, IPv4 address, period usage, live throughput with
 * a scrolling sparkline, internet latency and the speed test), Default
 * WiFi Speeds, the chart card (collectd history, the newest point kept
 * live, a latency strip under it and the health bar) and the widget cards
 * (cortex/dashw.js). Styles: cortex/dash.css.
 *
 * Live throughput: the cortex.live server-sent event stream (its period
 * comes with each sample),
 * or a network.device status read every 500 ms if it is unavailable; only
 * while the tab is visible. The
 * source is the uplink's own device: the WAN device, or on a router that
 * reaches the Internet through its LAN, the one LAN port that is up.
 * Those counters come from the hardware (switch MIB, frame-engine GDM),
 * so flows the PPE forwards are included; the bridge (br-lan) only counts
 * what reaches the CPU. Licensed to the public under the Apache License 2.0.
 */

/* the hourly latency per WAN to the health target (/usr/libexec/cortex-health) */
const callHealth = rpc.declare({ object: 'cortex.health', method: 'status', expect: { '': {} } });
/* SSL certificates of the Dynamic DNS names (Settings › Internet) */
const callCerts = rpc.declare({ object: 'cortex.wan', method: 'certs', expect: { certs: [] } });
/* STREAM: cortex-live's period until its first sample names it (older routers do not) */
const LIVE = 500, STREAM = 250, SPAN = 20000, STREAM_RETRY = 30000;
/* the last throughput samples and applications, for the next visit without a page load */
let kept = null;
/* Internet uptime at least this share of latency probes answered (percent) is healthy */
const HEALTHY_PCT = 99;

/* not answered yet */
const WAIT = '…';

function chartEmpty(title, text) {
	return E('div', { 'class': 'u-cgrid' }, [
		E('div', { 'class': 'u-cgrid-g' }, Array.from({ length: 6 }, () => E('i'))),
		E('div', { 'class': 'u-cgrid-m' }, [ cui.icon('chart-column'), E('div', {}, [ E('strong', {}, [ title ]), text ? E('span', {}, [ text ]) : '' ]) ])
	]);
}

function chainItem(icon, n, label) {
	return E('span', { 'class': 'u-chain-i', 'data-tip': label }, [ cui.icon(icon), String(n) ]);
}

const upLong = (s) => data.fmtDuration(s, { long: true });
/* the uplink's short name: Fibre, WiFi Repeater (cortex/repeater.js), or its network */
const upName = (u) => u.kind == 'fibre' ? _('Fibre') : u.kind == 'repeater' ? _('WiFi Repeater') : data.netLabel(u.iface?.interface);

/* the device whose counters stand for Internet traffic (see the header) */
function uplinkDev(s) {
	const u = s.uplink;
	const w = u && u.kind != 'lan' ? u.iface : s.wans.filter((i) => i.up)[0];
	const up = s.ports.filter((p) => p.up);

	if (u?.kind == 'fibre')
		return { name: u.device, label: _('Fibre (GPON)'), facing: false };
	if (w)
		return { name: w.device || w.l3_device, label: data.netLabel(w.interface), facing: false };
	if (s.lan && up.length == 1)
		return { name: up[0].device, label: _('LAN uplink'), facing: false };
	if (s.lan)
		return { name: s.lan.l3_device || s.lan.device, label: _('Local LAN bridge'), facing: true };

	return null;
}

return view.extend({
	/* the first picture does without these (cortex/net.js) */
	late: [ 'luci-rpc.getWirelessDevices', 'cortex.clientid.list', 'cortex.update.status', 'g2425g.slot.status', 'cortex.wan.certs', 'cortex.latency.histories', 'cortex.latency.history' ],

	load() {
		const cfgs = data.loadOpt([ 'nlbwmon', 'sqm', 'ddns' ]);
		const ssl = () => cfgs.then((h) => h.indexOf('ddns') >= 0 ? L.resolveDefault(callCerts(), []) : []);
		this.ssl = ssl;
		this.stored = nlbw.periods();

		return Promise.all([ data.useStyles(), data.load(), slot.status(),
			/* one load of the optional configs (one uci changes request, not three) */
			cfgs.then((h) => h.indexOf('nlbwmon') >= 0 ? uci.get_first('nlbwmon', 'nlbwmon', 'database_interval') : null),
			chanai.status(), upd.rawStatus().catch((e) => e.late ? null : { error: _('The update service did not answer.') }), latency.status(),
			nlbw.names(),
			cfgs.then((h) => h.indexOf('sqm') >= 0 || null),
			data.isp(null), L.resolveDefault(data.deviceIcons(), false),
			ssl(),
			data.loadCss('dash') ]);
	},

	/* the Phone Calls widget's data, only while it is shown; redraws on a change */
	loadCalls() {
		if (!dashw.layout().includes('calls'))
			return Promise.resolve();

		return voice.calls(5).then((r) => {
			const c = r?.ok && r.enabled ? { calls: r.calls || [], missed: r.missed || 0 } : null;

			if (JSON.stringify(c) == JSON.stringify(this.calls ?? null))
				return;
			this.calls = c;
			dashw.draw(this);
		});
	},

	/* DDNS names with an issued SSL certificate (Settings › Internet ›
	   Dynamic DNS), per address family: v4 = A records, v6 = AAAA */
	sslNames(fam) {
		const have = new Set(this.certs.filter((c) => c.exists && (c.enabled || c.manual)).map((c) => c.domain));
		return uci.sections('ddns', 'service').filter((d) => d.enabled == '1' && (fam == 6) == (d.use_ipv6 == '1'))
			.map((d) => d.lookup_host).filter((h) => h && have.has(h))
			.filter((h, i, a) => a.indexOf(h) == i);
	},

	/* an address with the padlock before it when a certificate covers it */
	addr(text, fam, long) {
		const names = text ? this.sslNames(fam) : [];
		const t = long ? E('span', { 'class': 'u-ip6', 'data-tip': text }, [ text ]) : E('span', {}, [ text || '-' ]);
		if (!names.length) return text ? (long ? t : text) : '-';
		/* the padlock before the address, as a browser shows it before the URL */
		return E('span', { 'class': 'u-addr' }, [
			E('a', { 'class': 'u-ssl', 'href': L.url('admin/settings/internet'), 'data-tip': names.join(', ') }, [ cui.icon('lock') ]), t ]);
	},

	render([ , snap, st, interval, ai, us, lat, protos, sqm, isp, devIcons, certs ]) {
		this.certs = certs || [];
		this.snap = snap;
		this.isp = isp;
		this.devIcons = devIcons;
		this.haveSqm = sqm != null;
		this.snapAt = Date.now();
		this.chanai = ai;	/* not "chanai": that is the module, the refresh below calls it */
		this.upd = us;	/* not "upd": that is the module, the refresh below calls it */
		this.latSt = lat;
		this.monthly = /^\d+$/.test(String(interval || '')) && +interval > 0;
		this.periodStart = dashw.period(null, interval);
		this.stored.then((periods) => {
			const at = dashw.period(periods, interval);

			if (at != this.periodStart) { this.periodStart = at; this.draw(); }
		});
		this.dev = uplinkDev(snap);
		this.names = protos;
		const savedRange = cui.store('cortex.dash.range');
		this.range = Object.hasOwn(chart.RANGES, savedRange) ? savedRange : '1h';
		this.chartView = cui.store('cortex.dash.source-view') == 'wifi' ? 'wifi' : 'internet';
		this.historyRequest = 0;
		this.historyTime = new Intl.DateTimeFormat(undefined, data.DATETIME);
		this.live = null;
		this.last = {};
		this.samples = [];
		this.tail = [];
		if (kept && kept.dev == this.dev?.name) { this.samples = kept.samples; this.live = kept.live; }
		this.apps = kept?.apps;
		this.hist = null;
		this.sparkEl = data.svgEl('svg', { 'class': 'u-dspark', 'viewBox': '0 0 100 48', 'preserveAspectRatio': 'none', 'aria-hidden': 'true' });
		this.liveEl = E('span', { 'class': 'u-live' }, [ '-' ]);
		this.uptimeEl = E('span', {}, [ upLong(snap.info?.uptime) ]);
		this.ispEl = E('span', {}, [ '' ]);
		this.console = E('div', { 'class': 'u-dcol' });

		/* a speed test borrows the throughput row and its sparkline */
		this.speed = speedtest.widget({ onMode: (on) => this.testMode(on), onLive: (st) => { this.testSt = st; } });
		this.speed.load();
		this.chartBody = E('div', { 'class': 'u-chart-box' });
		this.healthEl = E('div', { 'class': 'u-dhealth-box', 'hidden': '' });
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
			/* an even grid, close to UniFi's Internet chart (its is about
			   23 x 10) without copying it */
			grid: { cols: 20, rows: 8 },
			/* straight lines between the one-minute (1h) to 35-minute (1W)
			   averages: a curve would invent values between them. Latency
			   has a strip of its own under the throughput, on its own scale;
			   its probes are not on the minute, so one missing bucket in a
			   row is not a gap there */
			curve: 'linear',
			values: true,
			strip: 72,
			min: 1000,
			series: [ { label: _('Download'), cls: 'down', arrow: '↓' }, { label: _('Upload'), cls: 'up', arrow: '↑' },
				{ label: _('Latency'), cls: 'lat', axis: 'y2', bridge: 2 } ],
			fmt: (v) => data.fmtRate(v),
			y2fmt: (v) => data.fmtMs(v),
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
						cui.cap(Object.entries(chart.RANGES).map(([ id, range ]) => ({ id, label: range.label })), this.range, (r) => {
							this.range = r;
							cui.store('cortex.dash.range', r);
							this.history();
						}, 'u-cap-sm u-drange')
					]),
					/* the legend: each series with its newest value; a chip hides or shows it */
					this.chart.legend,
					this.chartBody,
					this.healthEl
				], null, 'u-chart-card'),
				this.widgets
			])
		]);

		this.slotBox = E('div', {});
		const slotDraw = (s) => dom.content(this.slotBox, slot.banner(s, slotDraw));

		slotDraw(st);
		if (st || net.old() != null)
			data.poll(() => slot.status().then(slotDraw), 60);
		net.again(() => this.ssl().then((c) => { this.certs = c; this.draw(); }));

		this.draw();
		this.history();
		this.uptime();
		this.loadApps().then(() => dashw.draw(this));
		this.loadCalls();
		this.startLive();

		data.poll(() => Promise.all([ data.load(true), this.chanai && dashw.layout().includes('channels') ? chanai.status().then((r) => r ?? this.chanai) : this.chanai ]).then(([ s, c ]) => {
			this.snap = s;
			this.snapAt = Date.now();
			this.chanai = c;
			const dev = uplinkDev(s);
			if (dev?.name != this.dev?.name) { this.dev = dev; this.samples = []; }
			if (this.updateSources())
				this.history();
			this.draw();
		}), 30);
		/* data.poll: these were all fetched just now (load(), above) */
		data.poll(() => this.history(), 60);
		data.poll(() => this.loadApps().then(() => dashw.draw(this)), 120);
		data.poll(() => this.loadCalls(), 60);
		data.poll(() => Promise.all([ L.resolveDefault(upd.rawStatus(), this.upd), latency.status(), data.isp(this.isp) ]).then(([ u, l, isp ]) => {
			this.upd = u;
			this.isp = isp;
			this.latSt = l || this.latSt;
			this.uptime();
			this.draw();
		}), 300);
		this.ispWait();

		return E('div', {}, [ this.slotBox, root ]);
	},

	/*
	 * Live counters: the cortex.live event stream (uhttpd server-sent events,
	 * pushed by the router every STREAM ms with its own timestamps), or a LIVE
	 * ms poll of network.device status when the stream is unavailable (then
	 * the stream is tried again every 30 s). Neither runs while the tab is
	 * hidden; a poll never has two reads in flight.
	 */
	startLive() {
		this.runPoll = () => {
			window.clearTimeout(this.liveTimer);
			if (this.stream || this.busy || document.hidden || (this.root.isConnected === false && this.shown))
				return;
			this.shown ||= this.root.isConnected;
			this.busy = true;
			const t0 = Date.now();
			this.tick().catch(() => {}).finally(() => {
				this.busy = false;
				if (!document.hidden && !this.stream)
					this.liveTimer = window.setTimeout(this.runPoll, Math.max(200, LIVE - (Date.now() - t0)));
			});
		};

		const seen = () => {
			window.clearTimeout(this.liveTimer);
			/* the gap is not one sample: start the rates again */
			this.last = {};
			if (document.hidden)
				this.stopStream();
			else {
				this.openStream();
				this.glide();
			}
		};
		document.addEventListener('visibilitychange', seen);
		net.onLeave(() => {
			document.removeEventListener('visibilitychange', seen);
			window.clearTimeout(this.liveTimer);
			window.clearInterval(this.testTimer);
			this.stopStream();
			kept = { dev: this.dev?.name, samples: this.samples, live: this.live, apps: this.apps };
		});
		this.openStream();
		this.glide();
	},

	stopStream() {
		const s = this.stream;

		window.clearTimeout(this.streamTimer);
		window.clearTimeout(this.streamTimeout);
		this.stream = null;
		s?.abort();
	},

	openStream() {
		this.stopStream();
		if (document.hidden || (this.shown && !this.root.isConnected))
			return;
		this.last = {};
		this.tOff = null;
		this.streamPeriod = null;

		if (!window.ReadableStream || !window.AbortController || !L.env.sessionid)
			return this.runPoll();

		const remaining = (this.streamRetry || 0) - Date.now();
		if (remaining > 0) {
			this.streamTimer = window.setTimeout(() => this.openStream(), remaining);
			return this.runPoll();
		}

		const ctl = this.stream = new AbortController();
		const fallback = () => {
			if (this.stream !== ctl)
				return;

			this.stopStream();
			this.streamRetry = Date.now() + STREAM_RETRY;
			this.last = {};
			this.runPoll();
			this.streamTimer = window.setTimeout(() => this.openStream(), STREAM_RETRY);
		};
		/* A proxy may keep the connection open without delivering samples. */
		const arm = () => {
			window.clearTimeout(this.streamTimeout);
			this.streamTimeout = window.setTimeout(fallback, 5000);
		};
		arm();

		fetch(`${(L.env.ubuspath || '/ubus').replace(/\/+$/, '')}/subscribe/cortex.live`, {
			headers: { 'Authorization': `Bearer ${L.env.sessionid}` }, cache: 'no-store', signal: ctl.signal
		}).then((res) => {
			if (!res.ok || !/event-stream/.test(res.headers.get('Content-Type') || ''))
				throw new Error('no event stream');

			const reader = res.body.getReader(), dec = new TextDecoder();
			let buf = '';
			const pump = () => reader.read().then(({ done, value }) => {
				if (done)
					throw new Error('event stream ended');

				if (this.stream !== ctl)
					return;
				if (this.shown && !this.root.isConnected)
					return this.stopStream();
				this.shown ||= this.root.isConnected;
				buf = (buf + dec.decode(value, { stream: true })).replace(/\r\n/g, '\n');

				for (let k; (k = buf.indexOf('\n\n')) >= 0; ) {
					const ev = buf.slice(0, k);
					const data = ev.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5)).join('\n');

					buf = buf.slice(k + 2);
					if (data && this.stream === ctl) {
						try {
							if (this.feed(JSON.parse(data)))
								arm();
						}
						catch (e) {}
					}
				}

				return pump();
			});

			return pump();
		}).catch(fallback);
	},

	/* one pushed sample: { t: router ms, period: ms, d: { netdev: [ rx_bytes, tx_bytes ] } } */
	feed(msg) {
		const cd = this.chartDev(), now = Date.now();

		if (!Number.isFinite(msg?.t) || msg.t < 0 || !msg.d)
			return false;

		if (Number.isFinite(msg.period) && msg.period > 0)
			this.streamPeriod = +msg.period;

		/* place samples on the browser clock by the router's own spacing:
		   router time plus the smallest delay seen, so jitter in delivery
		   does not show as jitter in the chart */
		if (this.tOff == null || now - msg.t < this.tOff)
			this.tOff = now - msg.t;

		dom.content(this.uptimeEl, upLong((this.snap.info?.uptime || 0) + (now - this.snapAt) / 1000));

		const names = new Set([ this.dev?.name, cd?.name ].filter(Boolean));
		let fresh = !names.size;

		for (const n of names) {
			const c = msg.d[n];

			if (!Array.isArray(c) || !Number.isFinite(c[0]) || !Number.isFinite(c[1]) ||
			    c[0] < 0 || c[1] < 0 || msg.t <= this.last[n]?.t)
				continue;

			this.count(n, msg.t, c[0], c[1], msg.t + this.tOff, cd);
			fresh = true;
		}
		return fresh;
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

		const baseline = this.last;
		return Promise.all(names.map((n) => data.devStatus(n))).then((res) => {
			if (baseline !== this.last)
				return;

			const now = Date.now();

			names.forEach((n, i) => {
				const s = res[i]?.statistics;

				if (s)
					this.count(n, now, s.rx_bytes, s.tx_bytes, now, cd);
			});
		});
	},

	/* rates from two counter readings `t` ms apart, drawn at browser time `now` */
	count(n, t, rxb, txb, now, cd) {
		const l = this.last[n];

		this.last[n] = { t, rx: rxb, tx: txb };

		if (!l || t <= l.t || rxb < l.rx || txb < l.tx)
			return;

		const dt = (t - l.t) / 1000, rx = (rxb - l.rx) * 8 / dt, tx = (txb - l.tx) * 8 / dt;

		if (n == this.dev?.name) {
			this.live = this.dev.facing ? [ tx, rx ] : [ rx, tx ];
			this.samples = this.samples.filter((p) => p[0] > now - SPAN - LIVE).concat([ [ now, ...this.live ] ]);
			if (!this.testing)
				this.spark();
			dom.content(this.liveEl, this.rate2(this.live));
		}

		if (n == cd?.name) {
			const row = [ now, ...(cd.facing ? [ tx, rx ] : [ rx, tx ]) ];

			this.tail.push(row);
			this.drawChart();
		}
	},

	/* the sparkline: the live samples of the last SPAN, entering on the right */
	spark() {
		chart.spark(this.sparkEl, this.samples, SPAN, Date.now(), this.delay());
	},

	/*
	 * A speed test in the sparkline, as UniFi draws it: its download and
	 * upload figures (the average so far, then the result) every 300 ms on
	 * the same scrolling time line as live throughput. Upload appears when
	 * its phase starts.
	 */
	testMode(on) {
		this.testing = on;
		this.testRows = [];
		window.clearInterval(this.testTimer);
		if (on)
			this.testTimer = window.setInterval(() => this.testFeed(), 300);
		this.draw();
		if (!on)
			this.spark();
	},

	testFeed() {
		const st = this.testSt || {}, now = Date.now();
		const avg = (a) => { const x = (a || []).filter((v) => v != null); return x.length ? x.reduce((m, v) => m + v, 0) / x.length : 0; };
		const down = st.down ?? (st.phase == 'download' || st.phase == 'upload' ? avg(st.live?.down) : 0);
		const up = st.up ?? (st.phase == 'upload' ? avg(st.live?.up) : null);

		this.testRows = this.testRows.filter((r) => r[0] > now - SPAN - 1000).concat([ [ now, down * 1e6, up == null ? null : up * 1e6 ] ]);
		chart.spark(this.sparkEl, this.testRows, SPAN, now, this.delay());
	},

	/* how far the sparkline trails real time: one sample and a margin, so
	   the newest point is already there when it scrolls into view */
	delay() {
		return (this.stream ? (this.streamPeriod || STREAM) : LIVE) + 150;
	},

	/* every frame while visible: slide the sparkline */
	glide() {
		if (this.glideOn || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches)
			return;

		this.glideOn = true;

		const frame = () => {
			if (document.hidden || (this.root.isConnected === false && this.shown)) {
				this.glideOn = false;
				return;
			}

			chart.sparkScroll(this.sparkEl, Date.now());
			window.requestAnimationFrame(frame);
		};

		window.requestAnimationFrame(frame);
	},

	rate2(r) {
		return [
			E('span', { 'class': 'u-down' }, [ '↓ ', data.fmtRate(r[0]) ]), ' ',
			E('span', { 'class': 'u-up' }, [ '↑ ', data.fmtRate(r[1]) ])
		];
	},

	updateSources() {
		const up = this.dev && !this.dev.facing ? [ this.dev ] : [];
		const wired = this.snap.wans.filter((w) => w.up).map((w) => ({ name: w.device || w.l3_device, label: data.netLabel(w.interface), facing: false }));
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

		return Promise.all(ts.map((t) => L.resolveDefault(latency.history(t.id, range), null)));
	},

	/* latency points into the chart's buckets: [avg, min, max, loss%] or null;
	   one bucket more than times: the probes after the last row, for the live point */
	alignLat(times, lists) {
		const out = times.map(() => null).concat([ null ]), step = times.length > 1 ? times[1] - times[0] : 60000;

		(lists || []).forEach((r) => (r?.points || []).forEach(([ t, avg, min, max, loss ]) => {
			const i = Math.min(times.length, Math.ceil((t * 1000 - times[0]) / step));

			if (i < 0)
				return;

			const o = out[i] ??= { n: 0, na: 0, avg: 0, min: Infinity, max: 0, loss: 0 };

			o.n++;
			o.loss += +loss || 0;
			if (avg != null) { o.na++; o.avg += avg; o.min = Math.min(o.min, min ?? avg); o.max = Math.max(o.max, max ?? avg); }
		}));

		return out.map((o) => o && [ o.na ? o.avg / o.na : null, o.na ? o.min : null, o.na ? o.max : null, o.loss / o.n ]);
	},

	/* the ISP of the uplink: its logo (by AS number, from static.ui.com) and name */
	ispTag(isp) {
		/* kept between redraws so the logo does not reload */
		const key = `${isp.asn}/${isp.name}`;

		if (this.ispNode?.key == key)
			return this.ispNode.el;

		const img = E('img', { 'class': 'u-disp-logo', 'alt': '', 'referrerpolicy': 'no-referrer', 'loading': 'lazy',
			'src': data.ispLogo(isp.asn) });

		/* no logo for this AS: the name alone */
		img.addEventListener('error', () => img.remove());

		const el = E('span', { 'class': 'u-disp-n' }, [ isp.asn ? img : '', isp.name ]);

		this.ispNode = { key, el };
		return el;
	},

	/* the router looks the ISP up in the background on first use: ask
	   again shortly instead of waiting for the next five-minute poll */
	ispWait(n = 0) {
		if (!this.isp?.pending || n >= 6)
			return;

		window.setTimeout(() => data.isp(this.isp).then((r) => {
			this.isp = r;
			r?.pending ? this.ispWait(n + 1) : this.draw();
		}), 3000);
	},

	/*
	 * Reachability of the uplink from the latency probes, over the history
	 * there is (at most 24 h; it is kept in RAM, so it starts again at each
	 * boot): for each 5-minute point the best target's loss, averaged.
	 * -> { pct, span (seconds covered) } or null; also fills the console row
	 */
	uptime() {
		return this.latHist('24h').then((lists) => {
			const best = {};

			lists.forEach((r) => (r?.points || []).forEach((p) => { best[p[0]] = Math.min(best[p[0]] ?? 100, +p[4] || 0); }));

			const ts = Object.keys(best).map(Number);
			const v = Object.values(best);
			const pct = v.length ? 100 - v.reduce((a, b) => a + b, 0) / v.length : null;
			const span = ts.length ? Math.max(...ts) - Math.min(...ts) + 300 : 0;
			const full = span >= 86400 - 600;
			const range = full ? _('24 h') : '%t'.format(span).replace(/ ?\d+s$/, '') || _('5 min');

			this.ispEl.className = pct == null ? '' : pct >= HEALTHY_PCT ? 'u-dok' : 'u-dwarn';
			this.ispEl.dataset.tip = pct == null ? '' : full ? _('Share of latency probes answered in the last 24 hours') :
				_('Share of latency probes answered in the last %s (the history starts again after each reboot)').format(range);
			dom.content(this.ispEl, pct == null ? '' : full ? `${pct.toFixed(2)}%` : [ `${pct.toFixed(2)}%`, E('span', { 'class': 'u-muted' }, [ ` · ${range}` ]) ]);

			return pct == null ? null : { pct, span, full, range };
		});
	},

	/* Top Apps and the Application card: the bandwidth monitor's totals per
	   protocol and port, download (rx of the local hosts) and upload */
	loadApps() {
		return nlbw.run([ 'download', '-g', 'proto,port', '-o', '-rx_bytes' ]).then((j) => {
			if (!j || !Array.isArray(j.columns)) {
				this.apps = null;
				return;
			}

			const col = {}, by = {};

			j.columns.forEach((c, i) => col[c] = i);
			(j.data || []).forEach((r) => {
				const proto = r[col.proto], port = r[col.port];
				const name = this.names[nlbw.key(proto, port)] || [ proto, port || null ].filter(Boolean).join('/');

				const a = by[name] ||= { name, rx: 0, tx: 0 };

				a.rx += r[col.rx_bytes] || 0;
				a.tx += r[col.tx_bytes] || 0;
			});
			this.apps = Object.values(by).map((a) => Object.assign(a, { bytes: a.rx + a.tx })).filter((a) => a.bytes > 0).sort((a, b) => b.bytes - a.bytes);
		});
	},

	/* Throughput history from collectd (RAM-backed, empty after a reboot). */
	history() {
		const host = this.snap.board?.hostname;
		const range = this.range, R = chart.RANGES[range] ?? {};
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

		const file = data.rrdPath(host, source.name);
		const key = `${range}/${source.name}/${metric}`;
		const traffic = Promise.all([ chart.rrd(file, range), chart.rrd(file, range, 'MAX') ]);
		const all = Promise.all([ traffic, lr ? this.latHist(lr) : null ]).then(([ t, lat ]) => [ ...t, lat ]);

		traffic.then(([ average ]) => {
			if (request === this.historyRequest)
				L.resolveDefault(callHealth(), null).then((h) => {
					if (request === this.historyRequest)
						this.drawHealth(average?.times || [], h);
				});
		});

		const show = ([ average, maximum, lat ]) => {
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
			const latv = this.alignLat(times, lat), latLive = latv.pop();

			if (values[0].filter((v) => v != null).length < 5) {
				this.hist = null;
				this.chart.hide();
				dom.content(this.chartBody, chartEmpty(_('Needs More Data'),
					metric == 'peak' && !maximum ? _('This interface does not have a peak-rate archive.') :
						_('The statistics service keeps available history in RAM and starts again after each reboot.')));
				return;
			}

			this.hist = { times, values: values.concat([ latv.map((l) => l?.[0] ?? null) ]), detail: { avg, peak, lat: latv }, latLive,
				labels: chart.labels(times, R.every, new Intl.DateTimeFormat(undefined, R.axis)) };
			/* fade in only a different chart (range, source, metric), not the minute refresh */
			this.drawChart(key != this.histKey);
			this.histKey = key;

			if (this.chartBody.firstChild !== this.chart.node)
				dom.content(this.chartBody, this.chart.node);
		};

		/* a new chart starts with the traffic: the latency takes ten times as long */
		if (lr && key != this.histKey)
			traffic.then(show);
		return all.then(show);
	},

	/* the history plus one live point: the 500 ms samples since its last row */
	drawChart(fade) {
		const h = this.hist;

		if (!h)
			return;

		const end = h.times[h.times.length - 1] || 0;

		this.tail = this.tail.filter((p) => p[0] > end);

		if (!this.tail.length)
			return this.chart.update(fade ? Object.assign({ fade }, h) : h);

		const n = this.tail.length, now = this.tail[n - 1][0];
		const avg = [ 1, 2 ].map((k) => this.tail.reduce((a, p) => a + p[k], 0) / n);
		const max = [ 1, 2 ].map((k) => Math.max(...this.tail.map((p) => p[k])));
		const pick = this.metricMenu.value == 'peak' ? max : avg;

		this.chart.update({ fade, times: h.times.concat([ now ]), labels: h.labels,
			values: [ h.values[0].concat([ pick[0] ]), h.values[1].concat([ pick[1] ]), h.values[2].concat([ h.latLive?.[0] ?? null ]) ],
			detail: { avg: h.detail.avg.map((a, k) => a.concat([ avg[k] ])), peak: h.detail.peak.map((a, k) => a.concat([ max[k] ])), lat: h.detail.lat.concat([ h.latLive ?? null ]) } });
	},

	/*
	 * The health line under the chart, from the hourly health check
	 * (cortex.health TARGET, a few pings through each WAN; kept on flash
	 * for 31 days). One row per WAN that has a check inside the chart's
	 * span (a WAN removed since then has none and no row), one cell per
	 * hour, as wide as the part of the chart that hour covers, so the cells
	 * line up with the time axis: green up to latency.GOOD (50 ms), yellow
	 * above, red when the WAN was down or nothing answered, grey for an
	 * hour without a check (router off) and striped for the current hour
	 * until its check has run. A key under the rows names the colours.
	 */
	drawHealth(times, h) {
		const t0 = (times[0] ?? 0) / 1000, t1 = (times[times.length - 1] ?? 0) / 1000;
		const now = +h?.now || Date.now() / 1000;
		const hours = [];

		for (let t = t0 - t0 % 3600; times.length && t < t1; t += 3600)
			hours.push([ t, Math.min(t + 3600, t1) - Math.max(t, t0) ]);

		const wans = Object.entries(h?.wans || {}).map(([ wan, list ]) => {
			const by = {};
			list.forEach(([ t, ms ]) => { if (hours.some(([ s ]) => s == t)) by[t] = ms; });
			return [ wan, by ];
		}).filter(([ , by ]) => Object.keys(by).length);

		if (!wans.length) {
			this.healthEl.hidden = true;
			return;
		}

		const target = h?.target;
		const cur = this.snap?.uplink?.iface?.interface?.replace(/_?6$/, '');
		const isp = this.isp?.enabled && this.isp.name ? this.isp.name : null;
		const KIND = {
			'': _('Under %d ms').format(latency.GOOD), warn: _('Slower'), bad: _('Down'),
			none: _('No check (router off)'), wait: _('Not checked yet')
		};
		const seen = new Set();

		this.healthEl.hidden = false;
		dom.content(this.healthEl, wans.sort(([ x ], [ y ]) => x.localeCompare(y)).map(([ wan, by ]) => {
			const name = wan == cur && isp ? `${isp} (${data.netLabel(wan)})` : data.netLabel(wan);

			return E('div', { 'class': 'u-dhrow' }, [
				E('span', { 'class': 'u-dhlbl', 'data-tip': name }, [ data.netLabel(wan) ]),
				E('div', { 'class': `u-dhealth${hours.length > 96 ? ' dense' : ''}` }, hours.map(([ t, span ]) => {
					const has = t in by, ms = by[t];
					const cls = !has ? (t + 3600 > now ? 'wait' : 'none') : ms == null ? 'bad' : ms > latency.GOOD ? 'warn' : '';
					const what = !has ? KIND[cls] : ms == null ? _('Down or no Internet') : target ? _('%d ms to %s').format(Math.round(ms), target) : _('%d ms').format(Math.round(ms));

					seen.add(cls);
					return E('i', { 'class': cls, 'style': `flex-grow:${Math.round(span)}`, 'data-tip': `${name} · ${data.fmtDateTime(t)} · ${what}` });
				}))
			]);
		}).concat([
			E('div', { 'class': 'u-dhkey' }, [
				E('span', {}, [ target ? _('Hourly check to %s').format(target) : _('Hourly check') ]),
				...Object.keys(KIND).filter((k) => seen.has(k)).map((k) => E('span', {}, [ E('i', { 'class': k }), KIND[k] ]))
			])
		]));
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
		const ip6 = this.uplinkIp6(s, ui);
		const since = this.periodStart ? new Date(this.periodStart).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : null;
		const u = this.upd;
		/* Cortex (this firmware's release) and the OpenWrt it is built on */
		const fwNew = u?.compare == 'upgrade' || (u?.available && u?.compare == 'unknown' && u?.latest?.tag);
		const fwState = u == null ? WAIT : fwNew ? _('Update Available') :
			{ current: _('Up to date'), newer: _('Newer than the latest release'), unknown: _('Development build') }[u?.compare] ||
			/* checked, and GitHub has no release to offer: nothing newer to install */
			(!u?.latest && u?.last_check ? _('Up to date') : u?.error ? _('Could not check') : _('Not checked yet'));
		const fwTip = u?.latest?.tag ? _('Latest release: %s').format(u.latest.tag) :
			!u?.latest && u?.last_check ? _('No newer release is published.') : u?.error || null;
		const rel = b.release || {};
		const owRev = (/^r\d+(?:\+\d+)?/.exec(rel.revision || '') || [])[0];
		const isp = this.isp?.enabled && this.isp.name ? this.isp : null;
		const widths = (r) => {
			const cur = String(radio.widthOf(r.htmode) || '');
			const five = !/^2/.test(r.band);
			const w160 = chanai.w160Ok(chanai.radio(this.chanai, r.name));
			const dfs = chanai.dfsOk(chanai.radio(this.chanai, r.name));

			return E('div', { 'class': 'u-wspeed' }, [ E('span', { 'class': 'u-wspeed-b' }, [ r.band.replace(/\s*GHz/, ' GHz') ]),
				...(five ? [ '20', '40', '80', '160' ] : [ '20', '40' ]).map((w) => E('span', {
					'class': `u-wspeed-w${w == cur ? ' on' : ''}${r.disabled ? ' off' : ''}${w == '160' && !w160 ? ' na' : ''}`,
					'data-tip': w == '160' && !w160 ? _('160 MHz is not available on this radio') : null }, [ w ])),
				five ? E('span', { 'class': `u-wspeed-w dfs${dfs ? '' : ' na'}`, 'data-tip': dfs ? _('DFS channels in use') : _('DFS channels are not available on this radio') }, [ 'DFS' ]) : '' ]);
		};

		dom.content(this.console, [
			E('section', { 'class': 'u-box u-console' }, [
				E('div', { 'class': 'u-dident' }, [ brand.PHOTO_MODEL.test(b.model || '')
					? E('img', { 'class': 'u-dphoto', 'src': `${L.resource('cortex/router-sm.webp')}?v=${L.env.resource_version}`, 'alt': '', 'width': 46, 'height': 38 })
					: cui.glyph('gateway'), E('strong', {}, [ b.hostname || '?' ]) ]),
				E('div', { 'class': 'u-chain' }, [
					chainItem('router', 1, _('Gateway')),
					E('i', { 'class': 'u-chain-l' }),
					chainItem('ethernet-port', s.ports.filter((p) => p.up).length, _('Ports in use')),
					E('i', { 'class': 'u-chain-l dot' }),
					chainItem('wifi', s.late ? WAIT : aps, _('Radios on')),
					E('i', { 'class': 'u-chain-l dot' }),
					chainItem('monitor-smartphone', s.late ? WAIT : online.length, _('Clients online'))
				]),
				E('div', {}, cui.kv([
					[ _('Gateway IP'), (s.lan?.['ipv4-address'] || [])[0]?.address || '-' ],
					[ _('System Uptime'), this.uptimeEl ],
					[ `Cortex ${u?.installed?.release || ''}`.trim(),
						E('a', { 'class': `u-dfw${fwNew ? ' new' : ''}`, 'href': L.url('admin/settings/updates'), 'data-tip': fwTip }, [ fwState ]) ],
					[ `${rel.distribution || 'OpenWrt'} ${rel.version || ''}`.trim(), E('span', { 'data-tip': rel.revision || null }, [ owRev || '-' ]) ]
				])),
				E('div', { 'class': 'u-dsep' }),
				E('div', {}, cui.kv([
					/* the ISP (logo and name) in place of the globe and interface, once known */
					[ E('a', { 'class': 'u-dwan', 'href': L.url('admin/settings/internet'), 'click': (ev) => { if (ui) { ev.preventDefault(); this.ispPanel(); } },
						'data-tip': ui && isp ? `${s.uplink.kind == 'fibre' ? _('Fibre (GPON)') : upName(s.uplink)} · AS${+isp.asn}` : null },
						ui && isp ? [ this.ispTag(isp) ] : [ cui.icon('globe'), ui ? upName(s.uplink) : _('Internet') ]),
						/* Bridge mode (cortex/bridge.js) and passthrough: the router behind it is online, not this one */
						ui ? this.ispEl : s.bridge || s.passthrough?.up ? _('Passed to the router behind') : E('span', { 'class': 'u-bad' }, [ _('Offline') ]) ],
					s.bridge ? [ _('Bridge Mode'), E('a', { 'href': L.url('admin/settings/internet') }, [ data.bridgeText(s.bridge) ]) ] : null,
					s.passthrough ? [ _('Passthrough'), E('a', { 'href': L.url('admin/settings/internet') }, [ s.passthrough.up ? data.passthroughText(s.passthrough) :
						E('span', { 'class': 'u-bad' }, [ _('Not connected') ]) ]) ] : null,
					[ _('IPv4 Address'), this.addr(ip4, 4) ],
					[ _('IPv6 Address'), this.addr(ip6, 6, true) ],
					[ this.monthly ? _('Monthly Data Usage') : since ? _('Data Usage since %s').format(since) : _('Data Usage'),
						haveNlbw ? E('span', { 'data-tip': _('Traffic to and from outside the local networks in the current bandwidth monitor period (nlbwmon).') }, [ data.fmtBytes(usage) ]) : s.late ? WAIT : '-' ],
					this.testing ? [ _('Speed Test'), this.speed.values ] :
						[ _('Throughput'), E('span', { 'data-tip': this.dev ? _('Live, from the hardware counters of %s (%s)').format(this.dev.name, this.dev.label) : null }, [ this.liveEl ]) ]
				])),
				this.dev || this.testing ? this.sparkEl : '',
				this.testing ? this.speed.info : '',
				this.latency.bar,
				this.speed.node
			]),
			s.radios.length ? E('section', { 'class': 'u-box u-console' }, [
				E('a', { 'class': 'u-kv u-wspeed-h', 'href': L.url('admin/settings/wifi') }, [ E('span', {}, [ _('Default WiFi Speeds') ]),
					E('span', {}, [ _('Per Radio'), cui.icon('chevron-right') ]) ]),
				E('div', { 'class': 'u-wspeed-l' }, [ _('Channel Widths (MHz)') ]),
				...s.radios.map(widths)
			]) : s.late ? E('section', { 'class': 'u-box u-console u-wait' }, [ E('div', { 'style': 'height:108px' }) ]) : '',
			this.qosCard(),
			E('button', { 'type': 'button', 'class': 'u-link u-dlink', 'click': () => dashw.customize(this) }, [ _('Dashboard Widgets') ])
		]);

		dashw.draw(this);
	},

	/* the uplink's global IPv6: its own address, else its dynamic _6 companion, else the router's
	   address from the delegated prefix (ISPs that only delegate put none on the WAN) */
	uplinkIp6(s, ui) {
		/* offline: a LAN address from an old prefix is not the uplink's */
		if (!ui)
			return null;

		const name = ui.interface;
		const g = (i) => (i?.['ipv6-address'] || []).map((a) => a.address).filter((a) => !data.isLinkLocal(a) && !data.isULA(a))[0];
		const all = s.ifaces || [];
		const six = all.filter((i) => i.interface == `${name}_6` || i.interface == `${name}6`);

		return g(ui) || six.map(g).filter(Boolean)[0] ||
			all.filter((i) => i.interface != name).map((i) => (i['ipv6-prefix-assignment'] || []).map((p) => p['local-address']?.address).filter((a) => a && !data.isULA(a))[0]).filter(Boolean)[0];
	},

	/*
	 * The uplink's side panel, as UniFi opens it from the ISP on the
	 * dashboard: Wired Connectivity Details (status, provider, interface,
	 * port, addresses), Connection (throughput, latency, loss, uptime),
	 * Physical & Link Details (fibre optics, or the Ethernet link), SLA
	 * Monitor (the latency targets: latency and availability over 24 h) and
	 * Capacity (Smart Queues' rates). Everything comes from what the
	 * router measures; nothing is estimated.
	 */
	ispPanel() {
		const s = this.snap;
		const ui = s.uplink?.iface;

		if (!ui)
			return;

		const fibre = s.uplink.kind == 'fibre';
		/* a WiFi uplink or repeater: the station's link to the network it joined */
		const sta = s.uplink.kind == 'wifi' || s.uplink.kind == 'repeater' ? s.uplink.wifi : null;
		const isp = this.isp?.enabled && this.isp.name ? this.isp : null;
		const title = `${isp?.name || _('Internet')} (${upName(s.uplink)})`;
		const body = E('div', {}, [ cui.section(null, [ E('span', { 'class': 'u-muted' }, [ _('Loading…') ]) ]) ]);
		const dev = s.devices?.[ui.l3_device || ui.device] || {};
		const lower = s.devices?.[ui.device] || {};
		const ok = (t) => E('span', { 'class': 'u-dok' }, [ t ]);
		const warn = (t) => E('span', { 'class': 'u-dwarn' }, [ t ]);
		const ip6 = this.uplinkIp6(s, ui);
		const ms = (v) => v == null ? '-' : `${Math.round(v)} ms`;

		this.wpanel?.close();
		this.lpanel?.close();
		this.ipanel ??= new cui.Panel({});
		this.ipanel.open(title, [ { id: 'isp', icon: 'binoculars', label: _('Overview'), render: () => body } ], 'isp');

		Promise.all([ fibre ? hw.gponStatus() : null, this.latHist('24h'), this.uptime() ]).then(([ g, hist, up ]) => {
			const win = up || { full: false, range: null };
			const targets = (this.latSt?.targets || []).filter((t) => t.enabled);
			/* per target: share of 24 h probes answered (100 - mean loss of its points) */
			const avail = targets.map((t, i) => {
				const pts = (hist[i]?.points || []).filter((p) => p[4] != null);
				return pts.length ? 100 - pts.reduce((a, p) => a + +p[4], 0) / pts.length : null;
			});
			const cur = targets.map((t) => t.current).filter((v) => v != null);
			const loss = targets.map((t) => t.loss).filter((v) => v != null);
			const lat = cur.length ? Math.min(...cur) : null;
			const lossNow = loss.length ? Math.min(...loss) : null;
			const up24 = avail.filter((v) => v != null);
			const uptime24 = up24.length ? Math.max(...up24) : null;
			/* the targets' best latency and loss, graded as on the latency card */
			const level = lat == null ? null : latency.fmt.level({ current: lat, loss: lossNow ?? 0 });
			const gt = fibre ? hw.gponText(g) : null;
			const q = (uci.sections('sqm', 'queue') || []).filter((x) => x.enabled == '1' && (x.interface == ui.l3_device || x.interface == ui.device || x.interface == ui.interface))[0];
			const passing = up24.length && up24.every((v) => v >= HEALTHY_PCT);

			dom.content(body, [
				cui.section(sta ? _('WiFi Connectivity Details') : _('Wired Connectivity Details'), cui.kv([
					[ _('Connection Status'), ui.up ? ok(_('Online')) : E('span', { 'class': 'u-bad' }, [ _('Offline') ]) ],
					[ _('Service Provider'), isp ? this.ispTag(isp) : '-' ],
					[ _('Interface'), data.netLabel(ui.interface) ],
					[ sta ? _('WiFi Network') : _('Port'), E('a', { 'href': L.url('admin/settings/internet') }, [ fibre ? _('Fibre (GPON)') : sta ? `${sta.ssid || '-'} · ${sta.radio?.band || ''}` : (lower.name || ui.device || '-') ]) ],
					[ _('Protocol'), (ui.proto || '-').toUpperCase() ],
					[ _('IPv4 Address'), this.addr((ui['ipv4-address'] || [])[0]?.address, 4) ],
					[ _('IPv6 Address'), this.addr(ip6, 6, true) ]
				])),
				cui.section(_('Connection'), cui.kv([
					[ _('Throughput'), this.live ? E('span', {}, [ E('span', { 'class': 'u-down' }, [ '↓ ', data.fmtRate(this.live[0]) ]), '  ', E('span', { 'class': 'u-up' }, [ '↑ ', data.fmtRate(this.live[1]) ]) ]) : '-' ],
					[ _('Latency'), ms(lat) ],
					[ _('Packet Loss'), lossNow == null ? '-' : `${+lossNow.toFixed(1)}%` ],
					[ win.full ? _('Internet Uptime (24h)') : _('Internet Uptime (%s)').format(win.range || '-'), uptime24 == null ? '-' : `${+uptime24.toFixed(2)}%` ],
					[ _('Connected For'), ui.uptime ? data.fmtDuration(ui.uptime) : '-' ]
				]), { extra: level ? E('span', { 'class': level == 'good' ? 'u-dok' : 'u-dwarn' }, [ latency.fmt.label(level) ]) : null }),
				fibre ? cui.section(_('Physical & Link Details'), cui.kv([
					[ _('Registration'), gt.registered ? ok(gt.short) : warn(gt.short || '-') ],
					[ _('Received Power'), gt.rx ],
					[ _('Transmit Power'), gt.txpower ],
					[ _('Optics Temperature'), gt.temp ],
					[ _('ONU-ID'), gt.onuId ]
				])) : sta ? cui.section(_('Physical & Link Details'), cui.kv([
					[ _('Signal'), sta.signal != null ? `${sta.signal} dBm${data.signalLevel(sta.signal) ? ` · ${data.signalLevel(sta.signal).word}` : ''}` : '-' ],
					[ _('Channel'), sta.channel ?? '-' ],
					[ _('Link Rate'), sta.link?.rx?.rate ? `${data.fmtKbit(sta.link.rx.rate)} / ${data.fmtKbit(sta.link.tx?.rate)}` : '-' ]
				])) : cui.section(_('Physical & Link Details'), cui.kv([
					[ _('Speed'), lower.speed ? ok(lower.speed) : '-' ],
					[ _('Duplex'), lower.duplex || '-' ]
				])),
				targets.length ? cui.section(_('SLA Monitor'), targets.map((t, i) => E('div', { 'class': 'u-sla' }, cui.kv([
					[ _('Verification Server %d').format(i + 1), E('span', {}, [ E('i', { 'class': `u-sla-dot${t.current == null ? ' off' : ''}` }), ' ', `${t.method == 'tcp' || t.probe == 'tcp' ? 'TCP' : 'Ping'} (${t.host})` ]) ],
					[ _('Latency'), ms(t.current) ],
					[ win.full ? _('Availability') : _('Availability (%s)').format(win.range || '-'), avail[i] == null ? '-' : `${+avail[i].toFixed(2)}%` ]
				]))), { extra: up24.length ? (passing ? ok(_('Passing')) : warn(_('Degraded'))) : null }) : '',
				q ? cui.section(_('Capacity'), cui.kv([
					[ _('ISP Download Capacity'), data.fmtKbit(q.download) ],
					[ _('ISP Upload Capacity'), data.fmtKbit(q.upload) ]
				])) : ''
			]);
		});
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
