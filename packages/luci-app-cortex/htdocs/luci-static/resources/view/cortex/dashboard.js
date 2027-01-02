'use strict';
'require view';
'require poll';
'require rpc';
'require cortex.dom as dom';
'require uci';
'require cortex.data as data';
'require cortex.net as net';
'require cortex.ui as cui';
'require cortex.slot as slot';
'require cortex.chart as chart';
'require cortex.dashchart as dashchart';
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
'require cortex.apps as apps';
'require cortex.e as E';

/*
 * Cortex dashboard, laid out like UniFi Network 11.2's: the column of this
 * router on the left (name, device chain, addresses, firmware, a tab for each
 * Internet connection with its availability, addresses, live throughput and
 * latency, then the radios' widths and Smart Queues), the large chart
 * (cortex/dashchart.js) and the widget cards (cortex/dashw.js). The column
 * folds away. What differs from UniFi and why: notes/ui/dashboard.md.
 * Styles: cortex/dash.css.
 *
 * Live throughput: the counters on the router's event stream
 * (cortex/net.js rates(); its period comes with each sample), or a
 * network.device status read every 500 ms while there are none; only
 * while the tab is visible. The
 * source is the connection's own device: the WAN device, or on a router that
 * reaches the Internet through its LAN, the one LAN port that is up. A line that
 * is passed to a router behind (passthrough, Bridge mode) is a connection of its
 * own, the first one: it has the home's traffic. Its source is the whole fibre
 * port, the only counter that sees what the hardware forwards there.
 * Those counters come from the hardware (switch MIB, frame-engine GDM),
 * so flows the PPE forwards are included; the bridge (br-lan) only counts
 * what reaches the CPU. Licensed to the public under the Apache License 2.0.
 */

/* SSL certificates of the Dynamic DNS names (Settings › Internet) */
const callCerts = rpc.declare({ object: 'cortex.wan', method: 'certs', expect: { certs: [] } });
/* bytes of each Internet line by the day, counted on the router (cortex.lineusage) */
const callUsage = rpc.declare({ object: 'cortex.wan', method: 'usage', expect: { lines: {} } });
/* connections per application, which the recorder of Flows counts in every mode */
const callApps = rpc.declare({ object: 'cortex.flows', method: 'apps', expect: { '': {} } });
/* STREAM: cortex-live's period until its first sample names it (older routers do not) */
const LIVE = 500, STREAM = 250, SPAN = 20000;
/* ms without a pushed sample before the page asks itself */
const QUIET = 3000;
/* the last throughput samples and applications, for the next visit without a page load */
let kept = null;
/* Internet uptime at least this share of latency probes answered (percent) is healthy */
const HEALTHY_PCT = 99;

/* not answered yet */
const WAIT = '…';

function chainItem(icon, n, label) {
	return E('span', { 'class': 'u-chain-i', 'data-tip': label }, [ cui.icon(icon), String(n) ]);
}

const upLong = (s) => data.fmtDuration(s, { long: true });
/* the uplink's short name: Fibre, WiFi Repeater (cortex/repeater.js), or its network */
const upName = (u) => u.kind == 'fibre' || u.passed ? _('Fibre') : u.kind == 'repeater' ? _('WiFi Repeater') : data.netLabel(u.iface?.interface);

/* the device whose counters a WAN has: on fibre that of its PPP session, if any */
const wanDev = (w) => /^pon\d/.test(w.device || '') ? w.l3_device || w.device : w.device || w.l3_device;

/* the device whose counters stand for Internet traffic (see the header) */
function uplinkDev(s) {
	const u = s.uplink;
	const w = u && u.kind != 'lan' ? u.iface : s.wans.filter((i) => i.up)[0];
	const up = s.ports.filter((p) => p.up);

	if (u?.kind == 'fibre')
		return { name: u.device, label: data.wayName(u.device), facing: false };
	if (w)
		return { name: wanDev(w), label: data.wayName(w.l3_device || w.device), facing: false };
	/* the line that is passed on goes through this port as well: only the LAN's own counter is this router's */
	if (s.lan && up.length == 1 && s.passthrough?.port == up[0].device)
		return { name: s.lan.l3_device || s.lan.device, label: data.netLabel(s.lan.interface), facing: false };
	if (s.lan && up.length == 1)
		return { name: up[0].device, label: data.netLabel(s.lan.interface), facing: false };
	if (s.lan)
		return { name: s.lan.l3_device || s.lan.device, label: _('Home network'), facing: true };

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

		return voice.calls(5).then((r) => r?.enabled && !r.calls?.length && this.phone == null ?
			/* no call yet: is there an account to make one with? */
			L.resolveDefault(voice.status(), null).then((st) => { this.phone = !st || !!st.accounts?.length; return r; }) : r).then((r) => {
			const c = r?.ok && r.enabled && (r.calls?.length || this.phone) ? { calls: r.calls || [], missed: r.missed || 0 } : null;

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
		this.line = this.lineOf();
		this.live = null;
		this.last = {};
		this.samples = [];
		if (kept && kept.dev == this.line?.name) { this.samples = kept.samples; this.live = kept.live; }
		this.apps = kept?.apps;
		this.sparkEl = data.svgEl('svg', { 'class': 'u-dspark', 'viewBox': '0 0 100 48', 'preserveAspectRatio': 'none', 'aria-hidden': 'true' });
		this.liveEl = E('span', { 'class': 'u-live' }, [ '-' ]);
		this.uptimeEl = E('span', {}, [ upLong(snap.info?.uptime) ]);
		this.ispEl = E('span', {}, [ '' ]);
		this.console = E('div', { 'class': 'u-dcol' });

		/* a speed test borrows the throughput row and its sparkline */
		this.speed = speedtest.widget({ onMode: (on) => this.testMode(on), onLive: (st) => { this.testSt = st; } });
		this.speed.load();
		this.chart = dashchart.create(this);
		this.latency = latency.widget({ open: () => {
			this.wpanel?.close();
			this.lpanel ??= new cui.Panel({});
			this.lpanel.open(_('Internet Latency'), [ { id: 'lat', icon: 'globe', label: _('Internet Latency'), render: () => this.latency.node } ], 'lat');
		} });
		this.latency.load();
		this.widgets = E('div', { 'class': 'u-dgrid' });

		this.fold = E('button', { 'type': 'button', 'class': 'u-dfold', 'click': () => this.folded(!this.root.classList.contains('fold')) });
		const root = this.root = E('div', { 'class': 'u-dash' }, [ this.console, this.fold, E('div', { 'class': 'u-dmain' }, [ this.chart.node, this.widgets ]) ]);

		this.folded(!!cui.store('cortex.dash.fold'));

		this.slotBox = E('div', {});
		const slotDraw = (s) => dom.content(this.slotBox, slot.banner(s, slotDraw, upd.guide(this.upd)));

		slotDraw(st);
		slot.follow(st, slotDraw);
		net.again(() => this.ssl().then((c) => { this.certs = c; this.draw(); }));

		this.draw();
		this.chart.load();
		this.uptime();
		this.loadApps().then(() => dashw.draw(this));
		this.loadCalls();
		this.loadUsage();
		this.startLive();

		data.follow(() => data.load(true).then((s) => {
			this.snap = s;
			this.snapAt = Date.now();
			this.dev = uplinkDev(s);
			this.follow();
			if (this.chart.update())
				this.chart.restart();
			this.counters();
			this.draw();
		}), 30);
		data.poll(() => this.chart.load(), 120);
		data.poll(() => this.loadApps().then(() => dashw.draw(this)), 120);
		data.poll(() => this.loadUsage(), 120);
		if (snap.passthrough) {
			this.loadPassed();
			data.follow(() => this.loadPassed(), 60, { on: 'net', rest: 120 });
		}
		data.follow(() => this.loadCalls(), 60, { on: 'calls', rest: 60 });
		if (this.chanai)
			data.follow(() => chanai.status().then((r) => {
				this.chanai = r ?? this.chanai;
				this.draw();
				if (dashw.layout().includes('channels')) dashw.draw(this);
			}), 60, { on: 'chanai', rest: 300 });
		data.follow(() => Promise.all([ L.resolveDefault(upd.rawStatus(), this.upd), data.isp(this.isp) ]).then(([ u, isp ]) => {
			this.upd = u;
			this.isp = isp;
			this.draw();
			this.ispsLoad();
		}), 300, { on: 'update net', rest: 300 });
		data.follow(() => latency.status().then((l) => {
			this.latSt = l || this.latSt;
			this.draw();
		}), 300, { on: 'latency', rest: 300 });
		/* its histories cover a day */
		data.poll(() => this.uptime(), 300);
		this.ispWait();
		this.ispsLoad();

		return E('div', {}, [ this.slotBox, root ]);
	},

	/* -- the Internet connections -- */

	/* the line that is passed to a router behind; each WAN once, not the IPv6 companion of another
	   one nor one that was switched off; and the LAN, where this router goes online through it */
	connections() {
		const s = this.snap, names = new Set(s.wans.map((w) => w.interface)), p = s.passthrough ?? s.bridge, own = s.uplink?.iface;

		return [
			...(p ? [ { interface: p.iface, passed: p, up: p.up, device: (p.pon ?? p.device).split('.')[0] } ] : []),
			...s.wans.filter((w) => !names.has(w.interface.replace(/_?6$/, '')) || !/6$/.test(w.interface)).filter((w) => w.up || w.autostart !== false),
			...(own && !names.has(own.interface) ? [ own ] : [])
		];
	},

	/* what the router knows of the line that is passed on: addresses, name servers, since when */
	loadPassed() {
		return L.require('cortex.passthroughui').then((m) => m.status()).then((st) => {
			if (JSON.stringify(st) == JSON.stringify(this.passed))
				return;
			this.passed = st;
			this.draw();
			this.chart.bars();
		});
	},

	isUplink(w) {
		return !!w && w.interface == this.snap.uplink?.iface?.interface;
	},

	wanDev(w) {
		return this.isUplink(w) && this.dev ? this.dev.name : wanDev(w);
	},

	/* the provider of a WAN: { asn, name } or null */
	wanIsp(w) {
		const isp = w.passed ? this.isps?.['@passed'] : this.isUplink(w) ? this.isp?.enabled && this.isp : [ w.interface, `${w.interface}_6`, `${w.interface}6` ].map((n) => this.isps?.[n]).find((x) => x?.name);

		return isp?.name ? isp : null;
	},

	/* the provider's name; with the network's where two have the same provider */
	wanName(w) {
		const name = this.wanIsp(w)?.name, own = this.isUplink(w) ? upName(this.snap.uplink) : w.passed ? upName(w) : data.netLabel(w.interface);

		return !name ? own : this.connections().some((x) => x.interface != w.interface && this.wanIsp(x)?.name == name) ? _('%s (%s)').format(name, own) : name;
	},

	/* on its tab: the provider, where that tells the connections apart */
	wanShort(w) {
		const name = this.wanIsp(w)?.name;

		return name && this.connections().every((x) => x.interface == w.interface || this.wanIsp(x)?.name != name) ? name : w.passed ? upName(w) : data.netLabel(w.interface);
	},

	/* its logo, or its first letter */
	wanMark(w) {
		const isp = this.wanIsp(w), letter = E('span', { 'class': 'u-dmarkl' }, [ (Array.from(this.wanName(w))[0] || '?').toUpperCase() ]);

		if (!isp?.asn)
			return letter;

		const img = this.ispImg(isp);

		img.addEventListener('error', () => img.replaceWith(letter));
		return img;
	},

	wanPanel(w) {
		this.isUplink(w) ? this.ispPanel() : window.location.assign(L.url('admin/settings/internet'));
	},

	/* the connection of the chosen tab; until one is picked the home's: the one that is passed on, else the one in use */
	wan() {
		const list = this.connections();

		return list.find((w) => w.interface == this.tab) ?? list.find((w) => w.passed || this.isUplink(w)) ?? list[0] ?? null;
	},

	/* the throughput row's counters */
	lineOf() {
		const w = this.wan();

		return !w || this.isUplink(w) || !w.passed && !this.snap.uplink && !this.tab ? this.dev && { ...this.dev, label: w ? this.wanName(w) : this.dev.label } : { name: this.wanDev(w), label: this.wanName(w), facing: false };
	},

	follow() {
		const line = this.lineOf();

		if (line?.name != this.line?.name) {
			this.samples = [];
			this.live = null;
			dom.content(this.liveEl, '-');
			this.spark();
		}
		this.line = line;
	},

	pick(name) {
		this.tab = name;
		this.follow();
		this.counters();
		this.draw();
		this.loadUsage();
	},

	/* a speed test goes out by the connection in use: it borrows that tab's throughput */
	inTest() {
		return this.testing && this.line?.name == this.dev?.name;
	},

	/* the providers of the other connections; the router may have to look them up first */
	ispsLoad(n = 0) {
		const all = this.connections(), list = all.filter((w) => !w.passed);

		if (all.length < 2)
			return;

		return data.ispWans(list.flatMap((w) => [ w.interface, `${w.interface}_6`, `${w.interface}6` ])).then((r) => {
			if (!r)
				return;

			const was = JSON.stringify(this.isps);

			this.isps = r;
			if (JSON.stringify(r) != was) {
				this.draw();
				this.chart.update();
				this.chart.bars();
			}
			if (n < 3 && Object.values(r).some((x) => x.pending))
				window.setTimeout(() => this.ispsLoad(n + 1), 12000);
		});
	},

	/* the left column away or back; kept in this browser */
	folded(on) {
		const what = on ? _('Show the left column') : _('Hide the left column');

		cui.store('cortex.dash.fold', on ? 1 : null);
		this.root.classList.toggle('fold', on);
		this.fold.setAttribute('aria-label', what);
		this.fold.setAttribute('aria-expanded', String(!on));
		this.fold.dataset.tip = what;
		dom.content(this.fold, cui.icon(on ? 'chevron-right' : 'chevron-left'));
	},

	/*
	 * Live counters: pushed by the router every STREAM ms with its own
	 * timestamps, or read every LIVE ms while its stream is down. Neither
	 * runs while the tab is hidden; a poll never has two reads in flight.
	 */
	startLive() {
		this.here = net.here();
		this.runPoll = () => {
			window.clearTimeout(this.liveTimer);
			if (!this.here() || net.over())
				return;
			if (Date.now() - this.pushed < QUIET) {
				this.liveTimer = window.setTimeout(this.runPoll, QUIET);
				return;
			}
			if (this.busy || document.hidden || (this.root.isConnected === false && this.shown))
				return;
			this.shown ||= this.root.isConnected;
			this.busy = true;
			const t0 = Date.now();
			this.tick().catch(() => {}).finally(() => {
				this.busy = false;
				if (!document.hidden)
					this.liveTimer = window.setTimeout(this.runPoll, Math.max(200, LIVE - (Date.now() - t0)));
			});
		};

		const seen = () => {
			window.clearTimeout(this.liveTimer);
			/* the gap is not one sample: start the rates again */
			this.from = null;
			if (!document.hidden) {
				this.pushed = Date.now();
				this.runPoll();
				this.glide();
			}
		};
		document.addEventListener('visibilitychange', seen);
		net.onLeave(() => {
			document.removeEventListener('visibilitychange', seen);
			window.clearTimeout(this.liveTimer);
			window.clearInterval(this.testTimer);
			kept = { dev: this.line?.name, samples: this.samples, live: this.live, apps: this.apps };
		});
		this.pushed = Date.now();	/* the stream has QUIET ms to begin */
		this.runPoll();
		this.counters();
		this.glide();
	},

	/* the devices of the throughput row and of the chart */
	counted() {
		return [ ...new Set([ this.line?.name, ...this.chart.picked().map((s) => s.name) ].filter(Boolean)) ];
	},

	/* the devices whose counters the stream sends */
	counters() {
		/* a refresh can end after the user went to another page */
		if (!this.here?.())
			return;
		net.rates(this.counted(), (m) => { if (this.feed(m)) this.pushed = Date.now(); });
	},

	/* the pushed samples carry the router's clock, the page's own the
	   browser's: two samples of different clocks give no rate */
	clock(from) {
		if (this.from == from)
			return;
		this.from = from;
		this.last = {};
		this.tOff = null;
	},

	/* one pushed sample: { t: router ms, period: ms, d: { netdev: [ rx_bytes, tx_bytes ] } } */
	feed(msg) {
		const now = Date.now();

		if (!Number.isFinite(msg?.t) || msg.t < 0 || !msg.d)
			return false;

		/* a clock that goes back: the router has restarted */
		if (msg.t < this.pushT)
			this.from = null;
		this.pushT = msg.t;
		this.clock('router');

		if (Number.isFinite(msg.period) && msg.period > 0)
			this.streamPeriod = +msg.period;

		/* place samples on the browser clock by the router's own spacing:
		   router time plus the smallest delay seen, so jitter in delivery
		   does not show as jitter in the chart */
		if (this.tOff == null || now - msg.t < this.tOff)
			this.tOff = now - msg.t;

		dom.content(this.uptimeEl, upLong((this.snap.info?.uptime || 0) + (now - this.snapAt) / 1000));

		const names = this.counted(), rates = {};
		let fresh = !names.length;

		for (const n of names) {
			const c = msg.d[n];

			if (!Array.isArray(c) || !Number.isFinite(c[0]) || !Number.isFinite(c[1]) ||
			    c[0] < 0 || c[1] < 0 || msg.t <= this.last[n]?.t)
				continue;

			rates[n] = this.count(n, msg.t, c[0], c[1], msg.t + this.tOff);
			fresh = true;
		}
		this.chart.live(msg.t + this.tOff, rates);
		return fresh;
	},

	tick() {
		const names = this.counted();

		dom.content(this.uptimeEl, upLong((this.snap.info?.uptime || 0) + (Date.now() - this.snapAt) / 1000));

		if (!names.length)
			return Promise.resolve();

		this.clock('browser');
		const baseline = this.last;
		return Promise.all(names.map((n) => data.devStatus(n))).then((res) => {
			if (baseline !== this.last)
				return;

			const now = Date.now(), rates = {};

			names.forEach((n, i) => {
				const s = res[i]?.statistics;

				if (s)
					rates[n] = this.count(n, now, s.rx_bytes, s.tx_bytes, now);
			});
			this.chart.live(now, rates);
		});
	},

	/* [ rx, tx ] in bit/s from two counter readings `t` ms apart, drawn at browser
	   time `now`; null: the first reading */
	count(n, t, rxb, txb, now) {
		const l = this.last[n];

		this.last[n] = { t, rx: rxb, tx: txb };

		if (!l || t <= l.t || rxb < l.rx || txb < l.tx)
			return null;

		const dt = (t - l.t) / 1000, rx = (rxb - l.rx) * 8 / dt, tx = (txb - l.tx) * 8 / dt;

		if (n == this.line?.name) {
			this.live = this.line.facing ? [ tx, rx ] : [ rx, tx ];
			this.samples = this.samples.filter((p) => p[0] > now - SPAN - LIVE).concat([ [ now, ...this.live ] ]);
			if (!this.inTest())
				this.spark();
			dom.content(this.liveEl, this.unknown?.includes(this.line?.name) ? _('Not known') : this.rate2(this.live));
		}
		return [ rx, tx ];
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
		if (this.inTest())
			chart.spark(this.sparkEl, this.testRows, SPAN, now, this.delay());
	},

	/* how far the sparkline trails real time: one sample and a margin, so
	   the newest point is already there when it scrolls into view */
	delay() {
		return (Date.now() - this.pushed < QUIET ? (this.streamPeriod || STREAM) : LIVE) + 150;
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

	/* latency history of the enabled targets (cortex-latency keeps 24 h) */
	latHist(range) {
		const ts = (this.latSt?.targets || []).filter((t) => t.enabled).slice(0, 3);

		return Promise.all(ts.map((t) => L.resolveDefault(latency.history(t.id, range), null)));
	},

	/* a provider's logo, by AS number, from static.ui.com */
	ispImg(isp) {
		return E('img', { 'class': 'u-disp-logo', 'alt': '', 'referrerpolicy': 'no-referrer', 'loading': 'lazy', 'src': data.ispLogo(isp.asn) });
	},

	/* a provider: its logo and name */
	ispTag(isp) {
		/* kept between redraws so the logo does not reload */
		const key = `${isp.asn}/${isp.name}`;

		if (this.ispNode?.key == key)
			return this.ispNode.el;

		const img = this.ispImg(isp);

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
			const full = span >= data.SPAN['1d'] - 600;
			const range = full ? _('24 h') : '%t'.format(span).replace(/ ?\d+s$/, '') || _('5 min');

			this.ispEl.className = pct == null ? '' : pct >= HEALTHY_PCT ? 'u-dok' : 'u-dwarn';
			this.ispEl.dataset.tip = pct == null ? '' : full ? _('Share of latency probes answered in the last 24 hours') :
				_('Share of latency probes answered in the last %s (the history starts again after each reboot)').format(range);
			dom.content(this.ispEl, pct == null ? '' : `${+pct.toFixed(2)}%`);

			return pct == null ? null : { pct, span, full, range };
		});
	},

	/* bytes of the chosen connection since the month began, as the router counted them on the line
	   itself. Of a router whose Cortex does not do that yet: from the line's recorded traffic where
	   the bandwidth monitor does not see its devices, else null (draw() has the monitor's sum) */
	loadUsage() {
		const w = this.wan(), dev = this.lineOf()?.name, host = this.snap.board?.hostname;
		const now = new Date(), from = this.monthly && this.periodStart || new Date(now.getFullYear(), now.getMonth(), 1).getTime();
		const done = (u) => { this.usage = u; this.draw(); };

		return L.resolveDefault(callUsage(), {}).then((lines) => {
			/* the lines whose counters miss something: the chart draws no traffic of them, the throughput shows no number */
			const l = lines[w?.interface], unknown = this.connections().filter((c) => lines[c.interface]?.counted === false).map((c) => this.wanDev(c)), was = this.unknown ?? [];

			this.unknown = unknown;
			if (unknown.join() != was.join())
				this.chart.load();
			if (l) {
				/* a day begins by the router's clock, which may be in another time zone */
				const days = l.days.filter(([ t ]) => t * 1000 > from - 43200000);
				const sum = (n) => days.reduce((v, d) => v + d[n], 0);

				return done({ dev, from, since: l.since * 1000, bytes: sum(1) + sum(2), known: !sum(3), line: true });
			}
			if (!dev || !host || (!w?.passed && this.snap.clients.some((c) => c.rx_bytes != null)))
				return done(null);

			return Promise.all([ '1h', '1d', '1w', '1m' ].map((r) => L.resolveDefault(chart.rrd(data.rrdPath(host, dev), r), null)))
				.then((all) => done({ dev, from, ...chart.total(all, from) }));
		});
	},

	/* the row with it: [ name, value ] */
	usageRow(dev) {
		const u = this.usage?.dev == dev ? this.usage : null, day = (t) => new Date(t).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
		const part = u?.since - u?.from > 3 * 3600000, name = part ? _('Data Usage since %s').format(day(u.since)) : _('Monthly Data Usage');

		if (u?.line)
			return [ E('span', {}, [ name, ' ', E('span', { 'class': 'u-muted', 'data-tip': [ _('Everything that went through this connection, down and up, with the router\'s own traffic.'), _('Counted since %s.').format(day(u.since)) ].join(' ') }, [ cui.icon('info') ]) ]),
				u.known ? data.fmtBytes(u.bytes) : E('span', { 'data-tip': _('Hardware NAT forwarded some traffic that the router could not count.') }, [ u.bytes ? _('At least %s').format(data.fmtBytes(u.bytes)) : _('Not known') ]) ];

		return [ name,
			!u ? WAIT : u.since == null ? '-' : E('span', { 'data-tip': _('Recorded since %s').format(data.fmtDateTime(u.since / 1000)) }, [ data.fmtBytes(u.bytes) ]) ];
	},

	/* Top Apps: the applications that the recorder of Flows recognised. Without them, and for the
	   Application card, the bandwidth monitor's totals per
	   protocol and port, download (rx of the local hosts) and upload. Only
	   what an application sends: no ping, no names and addresses being asked for */
	loadApps() {
		L.resolveDefault(callApps(), {}).then((r) => apps.load().then(() => {
			const list = Object.entries(r?.apps || {}).map(([ name, n ]) => ({ name, n, app: true })).sort((a, b) => b.n - a.n);

			/* only if it knows one: a list of nothing but "Other" is no list */
			this.topApps = list.length ? list.concat(r.other ? [ { name: apps.OTHER, n: r.other, app: true } ] : []) : null;
			dashw.draw(this);
		}));

		return nlbw.run([ 'download', '-g', 'proto,port', '-o', '-rx_bytes' ]).then((j) => {
			if (!j || !Array.isArray(j.columns)) {
				this.apps = null;
				return;
			}

			const col = {}, by = {};

			j.columns.forEach((c, i) => col[c] = i);
			(j.data || []).forEach((r) => {
				const proto = r[col.proto], port = r[col.port];

				if (!nlbw.isApp(proto, port))
					return;

				const name = this.names[nlbw.key(proto, port)] || [ proto, port || null ].filter(Boolean).join('/');

				const a = by[name] ||= { name, rx: 0, tx: 0 };

				a.rx += r[col.rx_bytes] || 0;
				a.tx += r[col.tx_bytes] || 0;
			});
			this.apps = Object.values(by).map((a) => Object.assign(a, { bytes: a.rx + a.tx })).filter((a) => a.bytes > 0).sort((a, b) => b.bytes - a.bytes);
		});
	},

	/* the hourly checks as the chart has read them (cortex.health) */
	checked(h) {
		this.health = h;
		if (!this.isUplink(this.wan()))
			this.draw();
	},

	/* share of the last day's hourly checks that were answered, of a WAN without latency probes */
	checksPct(w) {
		const list = (this.health?.wans?.[w.interface] || []).filter(([ t ]) => t > Date.now() / 1000 - data.SPAN['1d']);
		const pct = list.length ? list.filter(([ , ms ]) => ms != null).length / list.length * 100 : null;

		return !w.up ? E('span', { 'class': 'u-bad' }, [ _('Offline') ]) : pct == null ? E('span', { 'class': 'u-dok' }, [ _('Online') ]) :
			E('span', { 'class': pct >= HEALTHY_PCT ? 'u-dok' : 'u-dwarn', 'data-tip': _('Share of hourly checks answered in the last 24 hours') }, [ `${+pct.toFixed(2)}%` ]);
	},

	/* the column: identity, gateway, uptime, firmware, the connections, radios, Smart Queues */
	draw() {
		const s = this.snap;
		const b = s.board || {};
		const online = dashw.clients(this);
		const aps = s.radios.filter(dashw.radioOn).length;
		const usage = s.clients.reduce((n, c) => n + (c.rx_bytes || 0) + (c.tx_bytes || 0), 0);
		const haveNlbw = s.clients.some((c) => c.rx_bytes != null);
		const wan = this.wan(), wans = this.connections();
		/* the connection of the tab: the one in use, or another one (main: false) */
		const main = !wan || this.isUplink(wan) || (!wan.passed && !s.uplink && !this.tab), ui = main ? s.uplink?.iface : wan;
		const ip4 = (ui?.['ipv4-address'] || [])[0]?.address;
		const ip6 = this.uplinkIp6(s, ui);
		const dns = ui?.['dns-server']?.[0];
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
		/* a build between two releases of OpenWrt has no number that says something: its day */
		const built = /snapshot/i.test(rel.version || '') && +rel.builddate ? new Date(rel.builddate * 1000).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }) : null;
		const isp = ui ? main ? this.isp?.enabled && this.isp.name ? this.isp : null : this.wanIsp(ui) : null;
		const usageWord = this.monthly ? _('Monthly Data Usage') : since ? _('Data Usage since %s').format(since) : _('Data Usage');
		const widths = (r) => {
			const cur = String(radio.widthOf(r.htmode) || '');
			const five = !/^2/.test(r.band);
			const ai = chanai.radio(this.chanai, r.name);
			/* what 160 MHz and the DFS channels are to this radio, and why */
			const caps = five ? chanai.caps(ai, { htmodes: r.htmodes }, '5g', !!this.chanai) : null;
			const cac = chanai.cacNode(ai);
			const row = E('div', { 'class': 'u-wspeed' }, [ E('span', { 'class': 'u-wspeed-b' }, [ r.band.replace(/\s*GHz/, ' GHz') ]),
				...(five ? [ '20', '40', '80', '160' ] : [ '20', '40' ]).map((w) => E('span', {
					'class': `u-wspeed-w${w == cur ? ' on' : ''}${dashw.radioOn(r) ? '' : ' off'}${w == '160' && !caps.w160.available ? ' na' : ''}`,
					'data-tip': w == '160' ? caps.w160.text : null }, [ w ])),
				five ? E('span', { 'class': `u-wspeed-w dfs${caps.dfs.available ? '' : ' na'}`, 'data-tip': caps.dfs.text }, [ 'DFS' ]) : '' ]);

			return cac ? E('div', {}, [ row, cac ]) : row;
		};

		dom.content(this.console, [
			E('section', { 'class': 'u-box u-console' }, [
				E('div', { 'class': 'u-dident' }, [ brand.PHOTO_MODEL.test(b.model || '')
					? E('img', { 'class': 'u-dphoto', 'src': `${L.resource('cortex/router-sm.webp')}?v=${L.env.resource_version}`, 'alt': '', 'width': 46, 'height': 38 })
					: cui.glyph('gateway'), E('strong', {}, [ b.hostname || '?' ]),
					E('a', { 'class': 'u-dset', 'href': L.url('admin/settings'), 'aria-label': _('Settings'), 'data-tip': _('Settings') }, [ cui.icon('settings') ]) ]),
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
					[ `${rel.distribution || 'OpenWrt'} ${built ? '' : rel.version || ''}`.trim(), E('span', { 'data-tip': rel.description || rel.revision || null }, [ built ? _('Built %s').format(built) : owRev || '-' ]) ]
				])),
				wans.length > 1 ? E('div', { 'class': 'u-dtabs', 'role': 'tablist', 'aria-label': _('Internet connections') }, wans.map((w) => E('button', { 'type': 'button', 'role': 'tab',
					'aria-selected': String(w.interface == wan?.interface), 'data-tip': this.wanName(w), 'click': () => this.pick(w.interface) },
					[ E('i', { 'class': w.up ? '' : 'off' }), E('span', {}, [ this.wanShort(w) ]) ]))) : '',
				wan?.passed ? E('div', {}, cui.kv(this.passedRows(wan))) : E('div', {}, cui.kv([
					/* the ISP (logo and name) in place of the globe and interface, once known */
					[ E('a', { 'class': 'u-dwan', 'href': L.url('admin/settings/internet'), 'click': (ev) => { if (ui && main) { ev.preventDefault(); this.ispPanel(); } },
						'data-tip': ui && isp ? `${main ? s.uplink.kind == 'fibre' ? _('Fibre (GPON)') : upName(s.uplink) : data.netLabel(ui.interface)} · AS${+isp.asn}` : null },
						ui && isp ? [ this.ispTag(isp) ] : [ cui.icon('globe'), ui ? (main ? upName(s.uplink) : data.netLabel(ui.interface)) : _('Internet') ]),
						!main ? this.checksPct(ui) : ui ? this.ispEl : E('span', { 'class': 'u-bad' }, [ _('Offline') ]) ],
					[ _('IPv4 Address'), this.addr(ip4, 4) ],
					[ _('IPv6 Address'), ip6 ? this.addr(ip6, 6, true) : null ],
					[ _('Primary DNS'), dns ? E('span', { 'class': 'u-ip6', 'data-tip': ui['dns-server'].join('\n') }, [ dns ]) : null ],
					this.usage !== null ? this.usageRow(this.line?.name) : haveNlbw || s.late ? [ wans.filter((w) => !w.passed).length > 1 ? _('%s (All)').format(usageWord) : usageWord,
						haveNlbw ? E('span', { 'data-tip': _('Traffic to and from outside the local networks in the current bandwidth monitor period (nlbwmon).') }, [ data.fmtBytes(usage) ]) : WAIT ] : null,
					this.inTest() ? [ _('Speed Test'), this.speed.values ] :
						[ _('Throughput'), E('span', { 'data-tip': this.line ? _('Live, from the counters of: %s').format(this.line.label) : null }, [ this.liveEl ]) ]
				])),
				this.line || this.inTest() ? this.sparkEl : '',
				this.inTest() ? this.speed.info : '',
				main && !wan?.passed ? this.latency.bar : '',
				main || this.chanai ? E('div', { 'class': 'u-dbtns' }, [ main ? this.speed.node : '', this.chanai && !this.inTest() ? E('a', { 'class': 'u-dbtn', 'href': L.url('admin/settings/wifi/chanai'), 'data-tip': _('How busy the WiFi channels are, and the best ones') },
					[ cui.icon('wand-sparkles'), _('Channel AI') ]) : '' ]) : ''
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

	/* the rows of the line that is passed on: its addresses are the router's behind */
	passedRows(w) {
		const p = w.passed, isp = this.wanIsp(w), st = this.passed, wait = st === undefined && this.snap.passthrough ? WAIT : null, go = L.url('admin/settings/internet');
		const to = Array.from(new Set((p.lan ?? [ p.port ]).filter(Boolean).map((x) => data.portLabel(x)))).join(', ');

		return [
			[ E('a', { 'class': 'u-dwan', 'href': go, 'data-tip': isp ? `${upName(w)} · AS${+isp.asn}` : null }, isp ? [ this.ispTag(isp) ] : [ cui.icon('globe'), upName(w) ]), w.up ? E('span', { 'class': 'u-dok', 'data-tip': st?.uptime ? _('Connected for %s').format(upLong(st.uptime)) : null }, [ _('Connected') ]) :
				E('span', { 'class': 'u-bad' }, [ _('Not connected') ]) ],
			[ _('Passed to'), E('a', { 'href': go, 'data-tip': this.snap.bridge ? data.bridgeText(p) : data.passthroughText(p) }, [ to || '-' ]) ],
			[ _('IPv4 Address'), st?.address ?? wait ],
			[ _('IPv6 Prefix'), st?.prefix ? E('span', { 'class': 'u-ip6', 'data-tip': st.prefix }, [ st.prefix ]) : null ],
			[ _('Primary DNS'), st?.dns?.[0] ? E('span', { 'class': 'u-ip6', 'data-tip': st.dns.join('\n') }, [ st.dns[0] ]) : wait ],
			this.usageRow(w.device),
			[ _('Throughput'), E('span', { 'data-tip': _('Live: everything on the fibre, for the router behind and for this one') }, [ this.liveEl ]) ]
		];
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

		return g(ui) || six.map(g).filter(Boolean)[0] || (ui !== s.uplink?.iface ? null :
			all.filter((i) => i.interface != name).map((i) => (i['ipv6-prefix-assignment'] || []).map((p) => p['local-address']?.address).filter((a) => a && !data.isULA(a))[0]).filter(Boolean)[0]);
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
					[ sta ? _('WiFi Network') : _('Port'), E('a', { 'href': L.url('admin/settings/internet') }, [ fibre ? _('Fibre (GPON)') : sta ? `${sta.ssid || '-'} · ${sta.radio?.band || ''}` : data.portLabel(ui.device) || '-' ]) ],
					[ _('Protocol'), (ui.proto || '-').toUpperCase() ],
					[ _('IPv4 Address'), this.addr((ui['ipv4-address'] || [])[0]?.address, 4) ],
					[ _('IPv6 Address'), this.addr(ip6, 6, true) ]
				])),
				cui.section(_('Connection'), cui.kv([
					[ _('Throughput'), this.live && this.line === this.dev ? E('span', {}, [ E('span', { 'class': 'u-down' }, [ '↓ ', data.fmtRate(this.live[0]) ]), '  ', E('span', { 'class': 'u-up' }, [ '↑ ', data.fmtRate(this.live[1]) ]) ]) : '-' ],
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

		return E('section', { 'class': 'u-box u-console', 'data-tip': q
			? _('Smart Queues on %s: ↓ %s, ↑ %s Mbit/s. Calls and games go first when the line is busy.').format(data.wayName(q.interface) || '?', mbit(q.download), mbit(q.upload))
			: _('Turn on Smart Queues so calls and games stay smooth when the line is busy.') }, [
			E('a', { 'class': 'u-kv u-wspeed-h', 'href': L.url('admin/settings/internet') }, [ E('span', {}, [ _('Traffic Prioritization') ]),
				E('span', {}, [ q ? _('Active') : _('Off'), cui.icon('chevron-right') ]) ]),
			E('div', { 'class': 'u-dqos' }, kinds.map(([ i, t ]) => E('span', { 'class': `u-dqos-i${q ? '' : ' off'}`, 'role': 'img', 'aria-label': t }, [ cui.icon(i) ])))
		]);
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
