'use strict';
'require baseclass';
'require cortex.dom as dom';
'require rpc';
'require cortex.data as data';
'require cortex.ui as cui';
'require cortex.chart as chart';
'require cortex.plot as plot';
'require cortex.latency as latency';
'require cortex.e as E';

/*
 * The large chart of the dashboard and the health bars under it
 * (view/cortex/dashboard.js). One plot (cortex/plot.js) for
 *
 *   Internet  traffic of one or all connections, latency and loss of the
 *             probes, WiFi devices
 *   WiFi      traffic and devices of all radios or one band
 *   Flows     connections that were allowed and blocked (cortex-flowd)
 *
 * Traffic and devices come from collectd, whose files are in memory and begin
 * again with the router; a part of a range without data says so. The newest
 * point moves with the page's live counters. Nothing here is estimated: a
 * figure that the router does not keep has no box.
 * Licensed to the public under the Apache License 2.0.
 */

/* the hourly check of each WAN (/usr/libexec/cortex-health) */
const callHealth = rpc.declare({ object: 'cortex.health', method: 'status', expect: { '': {} } });
const callFlowStatus = rpc.declare({ object: 'cortex.flows', method: 'status', expect: { '': {} } });
const callFlowCounts = rpc.declare({ object: 'cortex.flows', method: 'counts', params: [ 'since', 'cols', 'step' ], expect: { '': {} } });

const VIEWS = { internet: _('Internet'), wifi: _('WiFi'), flows: _('Flows') };
/* the series of the Internet and the WiFi chart, by number */
const DOWN = 0, UP = 1, LAT = 2, LOSS = 3, CONN = 4;
const SPAN = data.SPAN;
/* seconds of a column of Flows: as many columns as the traffic has points, and no more than
   the recorder gives (cortex-flowd.c BARS_MAX, checked by tests/ssot/rules.d/dash.sh) */
const FLOW_STEP = { '1h': 60, '1d': 600, '1w': 3600, '1m': 14400 };
/* a range of the chart -> of the latency history */
const LAT_RANGE = { '1h': '1h', '1d': '24h', '1w': '1w', '1m': '1m' };
/* upper ends of the scales without labels: a usual line stays near the bottom */
const LAT_TOP = 150, LOSS_TOP = 100;
/* a health bar is cut into this many pieces while all is well */
const PIECES = 23;
/* ms between two pictures of the live point on a long range */
const CALM = 2000;

const saved = (key, list, dflt) => { const v = cui.store(key); return list.includes(v) ? v : dflt; };

const median = (l) => l.slice().sort((a, b) => a - b)[l.length >> 1] ?? 0;

/* several files of one range as one: { times, cols } of each, added up */
function add(list) {
	const have = list.filter((d) => d?.times?.length);

	if (have.length < 2)
		return have[0] ?? null;

	const times = have.reduce((a, d) => d.times.length > a.length ? d.times : a, []), at = new Map(times.map((t, i) => [ t, i ]));
	const cols = [];

	have.forEach((d) => d.cols.forEach((col, k) => {
		const out = cols[k] ??= times.map(() => null);

		d.times.forEach((t, j) => { const i = at.get(t); if (i != null && col[j] != null) out[i] = (out[i] ?? 0) + col[j]; });
	}));
	return { times, cols };
}

/* the newest value of points [ [ t (ms), v ] ] in each time slot of the chart */
function align(times, points) {
	const step = times.length > 1 ? times[1] - times[0] : 60000, out = times.map(() => null);

	points.forEach(([ t, v ]) => { const i = Math.ceil((t - times[0]) / step - .5); if (i >= 0 && i < out.length && v != null) out[i] = v; });
	return out;
}

const State = baseclass.extend({
	__init__(v) {
		const select = (label, change) => E('select', { 'class': 'cbi-input-select', 'aria-label': label, change });

		this.v = v;
		this.view = saved('cortex.dash.source-view', Object.keys(VIEWS), 'internet');
		this.range = saved('cortex.dash.range', Object.keys(chart.RANGES), null);
		/* until one is chosen: a day, or an hour while there is not more to see */
		this.free = !this.range;
		this.range ??= '1d';
		this.boxes = Object.assign({ lat: true, loss: true, conn: true, allowed: true, blocked: true }, cui.store('cortex.dash.boxes'));
		this.time = new Intl.DateTimeFormat(undefined, data.DATETIME);
		this.request = 0;
		this.tail = [];
		this.sources = new Map();

		this.pick = select(_('Traffic source'), () => { cui.store(`cortex.dash.source.${this.view}`, this.pick.value); this.restart(); });
		this.way = select(_('Direction'), () => { this.hidden(); this.draw(); });
		this.ways = E('span', { 'class': 'u-dway' }, [ E('i', { 'class': 'u-dway-i', 'aria-hidden': 'true' }, [ E('i'), E('i') ]), this.way ]);
		this.checks = E('div', { 'class': 'u-dboxes' });
		this.body = E('div', { 'class': 'u-chart-box' });
		this.health = E('div', { 'class': 'u-dhealth-box', 'hidden': '' });

		const clients = data.icon('monitor-smartphone');

		clients.setAttribute('class', `${clients.getAttribute('class')} u-plot-ico`);
		this.traffic = plot.create({
			title: _('Throughput'), right: true, icon: clients, fmt: (n) => data.fmtRate(n),
			series: [ { label: _('Download'), cls: 'down' }, { label: _('Upload'), cls: 'up' },
				{ label: _('Latency'), cls: 'lat', axis: 'free', dash: true, bridge: 2, top: (m) => Math.max(LAT_TOP, m * 1.2) },
				{ label: _('Packet Loss'), cls: 'loss', axis: 'free', dash: true, bridge: 2, top: () => LOSS_TOP },
				{ label: _('WiFi Devices'), cls: 'conn', axis: 'left' } ],
			tooltip: (d, i, hidden) => this.tip(d, i, hidden)
		});
		this.flows = plot.create({
			title: _('Flows'), lfmt: data.fmtCount, fmt: data.fmtCount,
			series: [ { label: _('Allowed'), cls: 'allowed', bars: true }, { label: _('Blocked'), cls: 'blocked', bars: true } ],
			tooltip: (d, i, hidden) => ({ title: this.span(d, i), rows: d.values.map((s, k) => hidden.has(k) ? null :
				{ label: [ _('Allowed'), _('Blocked') ][k], cls: [ 'allowed', 'blocked' ][k], value: (s[i] ?? 0).toLocaleString() }).filter(Boolean) })
		});
		[ this.traffic, this.flows ].forEach((c) => c.tip.classList.add('u-dash-tip'));

		this.bar = E('div', { 'class': 'u-chart-bar' }, [
			cui.cap(Object.entries(VIEWS).map(([ id, label ]) => ({ id, label })), this.view, (id) => {
				this.view = id;
				cui.store('cortex.dash.source-view', id);
				this.update();
				this.restart();
			}),
			this.pick, E('span', { 'class': 'u-dfill' }), this.ways, this.checks,
			this.ranges = E('span', {})
		]);
		this.rangesDraw();
		this.node = E('section', { 'class': 'u-box u-chart-card' }, [ this.bar, this.body, this.health ]);

		/* three tenths of the window, as much as there is on a small one */
		const size = () => [ this.traffic, this.flows ].forEach((c) => c.height(Math.round(Math.min(480, Math.max(200, window.innerHeight * .305))) + 27));

		size();
		window.addEventListener('resize', size);
		this.stop = () => window.removeEventListener('resize', size);
		this.update();
	},

	rangesDraw() {
		const cap = cui.cap(Object.entries(chart.RANGES).map(([ id, r ]) => ({ id, label: r.label })), this.range, (id) => {
			this.range = id;
			this.free = false;
			cui.store('cortex.dash.range', id);
			this.boxesDraw();
			this.load();
		}, 'u-drange');

		this.ranges.replaceWith(cap);
		this.ranges = cap;
	},

	/* what can be chosen now; true: it is another list than before */
	update() {
		const s = this.v.snap, list = new Map();

		if (this.view == 'internet') {
			const up = this.v.dev && !this.v.dev.facing && !this.v.connections().some((w) => this.v.wanDev(w) == this.v.dev.name) ? [ this.v.dev ] : [];
			const wans = this.v.connections().map((w) => ({ name: this.v.wanDev(w), label: this.v.wanName(w), facing: this.v.isUplink(w) && !!this.v.dev?.facing }));
			const lan = s.lan && { name: s.lan.l3_device || s.lan.device, label: data.netLabel(s.lan.interface), facing: true };

			/* the connection in use, or a name that is not among them (a repeater) */
			[ ...wans, ...up, ...(wans.length || up.length || !lan ? [] : [ lan ]) ].forEach((w) => { if (w.name && !list.has(w.name)) list.set(w.name, [ w ]); });
		}
		else if (this.view == 'wifi')
			s.wifaces.filter((w) => w.up && w.ifname && w.mode != 'sta').forEach((w) => {
				const band = w.radio?.band || data.devName(w.ifname);

				list.set(band, (list.get(band) ?? []).concat([ { name: w.ifname, label: band, facing: true } ]));
			});

		const catalog = JSON.stringify([ this.view, [ ...list ], s.wifaces.length > 0 ]);

		if (catalog == this.catalog)
			return false;
		this.catalog = catalog;
		this.sources = list;

		/* a line that is passed on and this router's own way out through the router behind: no sum, it would count twice */
		const all = this.view == 'wifi' ? _('All Radios') : this.v.connections().some((w) => w.passed) ? null : _('All Connections');
		const was = cui.store(`cortex.dash.source.${this.view}`);

		dom.content(this.pick, [ ...(list.size > 1 && all ? [ [ 'all', all ] ] : []), ...[ ...list ].map(([ id, l ]) => [ id, l[0].label ]) ]
			.map(([ id, label ]) => E('option', { 'value': id }, [ label ])));
		if (list.has(was))
			this.pick.value = was;
		this.pick.hidden = this.view == 'flows' || !list.size;

		const way = this.way.value || 'both';

		dom.content(this.way, [ [ 'both', this.view == 'wifi' ? _('WiFi Activity') : _('Internet Activity') ], [ 'down', _('Download') ], [ 'up', _('Upload') ] ].map(([ id, label ]) => E('option', { 'value': id }, [ label ])));
		this.way.value = way;
		this.ways.hidden = this.view == 'flows';
		this.boxesDraw();
		return true;
	},

	/* the counters of the chart: [ { name, label, facing } ] */
	picked() {
		return this.view == 'flows' ? [] : this.sources.get(this.pick.value) ?? [ ...this.sources.values() ].flat();
	},

	/* the latency probes go out by the connection in use */
	probed() {
		const p = this.picked();

		return this.view == 'internet' && p.some((s) => s.name == this.v.dev?.name);
	},

	latRange() {
		const r = LAT_RANGE[this.range];

		return /^1[hd]$/.test(this.range) || this.v.latSt?.longer?.includes(r) ? r : null;
	},

	boxesDraw() {
		this.pick.title = this.picked().some((s) => this.v.connections().some((w) => w.passed && w.device == s.name)) ?
			_('Everything on the fibre, for the router behind and for this one') : this.pick.selectedOptions[0]?.text ?? '';

		const lat = !this.v.latSt ? _('Internet latency is not measured.') : !this.probed() ? _('Latency is measured on the connection that this router uses itself.') :
			!this.latRange() ? _('A week and a month of latency are kept with a history on a USB drive (Settings › Storage).') : null;
		const total = (k) => this.totals ? E('span', { 'class': 'u-dbox-n' }, [ this.totals[k].toLocaleString() ]) : '';
		const box = (id, label, cls, off, extra) => E('button', { 'type': 'button', 'class': 'u-dbox', 'role': 'checkbox', 'aria-checked': String(!!this.boxes[id] && !off), 'aria-label': label,
			'title': off || label, 'disabled': off ? '' : null, 'click': () => {
				this.boxes[id] = !this.boxes[id];
				cui.store('cortex.dash.boxes', this.boxes);
				this.boxesDraw();
				/* figures that were not asked for yet */
				if (this.boxes[id] && this.view != 'flows') this.load(); else { this.hidden(); this.draw(); }
			} }, [ E('i', { 'class': 'u-dbox-t' }), E('i', { 'class': `u-dbox-s ${cls}` }), E('span', {}, [ label ]), extra || '' ]);

		dom.content(this.checks, this.view == 'flows' ? [
			this.flowMode == 'blocked' ? '' : box('allowed', _('Allowed'), 'allowed', null, total('allowed')), box('blocked', _('Blocked'), 'blocked', null, total('blocked'))
		] : [
			...(this.view == 'internet' ? [ box('lat', _('Avg. Latency'), 'lat', lat), box('loss', _('Packet Loss'), 'loss', lat) ] : []),
			this.v.snap.wifaces.length ? box('conn', _('WiFi Devices'), 'conn') : ''
		]);
		this.hidden();
	},

	hidden() {
		const way = this.way.value, off = [];

		if (way == 'up') off.push(DOWN);
		if (way == 'down') off.push(UP);
		[ [ LAT, 'lat' ], [ LOSS, 'loss' ], [ CONN, 'conn' ] ].forEach(([ k, id ]) => { if (!this.boxes[id] || (k != CONN && !(this.probed() && this.latRange()))) off.push(k); });
		this.ways.dataset.way = way;
		this.traffic.only(off);
		this.flows.only([ 'allowed', 'blocked' ].flatMap((id, k) => this.boxes[id] ? [] : [ k ]));
	},

	/* another source or view: its counters, its history */
	restart() {
		this.tail = [];
		this.boxesDraw();
		this.v.counters();
		return this.load();
	},

	say(title, text, more) {
		[ this.traffic, this.flows ].forEach((c) => c.hide());
		this.hist = null;
		dom.content(this.body, E('div', { 'class': 'u-cgrid', 'style': `min-height:${this.traffic.H}px` }, [
			E('div', { 'class': 'u-cgrid-g' }, Array.from({ length: 6 }, () => E('i'))),
			E('div', { 'class': 'u-cgrid-m' }, [ cui.icon('chart-column'), E('div', {}, [ E('strong', {}, [ title ]), text ? E('span', {}, [ text ]) : '', more || '' ]) ])
		]));
	},

	put(c) {
		if (this.body.firstChild !== c.node)
			dom.content(this.body, c.node);
	},

	since(t) {
		return _('Data since %s').format(data.fmtDateTime(t / 1000));
	},

	/* asks for everything the picture has; the traffic is drawn first */
	load() {
		const req = ++this.request, now = () => req === this.request, range = this.range;

		L.resolveDefault(callHealth(), null).then((h) => Promise.all([ h, this.latRange() ? this.v.latHist(this.latRange()) : null ])).then((got) => { if (now()) { this.got = got; this.v.checked(got[0]); this.bars(); } });
		if (this.view == 'flows')
			return this.loadFlows(now);

		const host = this.v.snap.board?.hostname, from = this.picked();

		if (!from.length || !host) {
			this.view == 'wifi' ? this.say(_('WiFi Is Off'), _('Turn it on to see its traffic and devices.'), E('a', { 'href': L.url('admin/settings/wifi') }, [ _('WiFi Settings') ])) :
				this.say(_('Needs More Data'), _('The router has no interface with traffic counters.'));
			return Promise.resolve();
		}

		/* traffic that the counters miss: no curves of it, the rest of the picture stays */
		const said = from.some((s) => this.v.unknown?.includes(s.name)) ? _('Traffic: Not known. Hardware NAT forwards some that the router cannot count.') : null;

		const R = chart.RANGES[range], key = `${this.view}/${range}/${this.pick.value}`;
		const read = (af) => Promise.all(from.map((s) => chart.rrd(data.rrdPath(host, s.name), range, af).then((d) => d && s.facing ? { times: d.times, cols: [ d.cols[1] ?? [], d.cols[0] ?? [] ] } : d))).then(add);
		const radios = this.view == 'wifi' ? from : [ ...new Set(this.v.snap.wifaces.filter((w) => w.up && w.ifname && w.mode != 'sta').map((w) => w.ifname)) ].map((name) => ({ name }));
		const conn = this.boxes.conn ? Promise.all(radios.map((s) => chart.rrd(data.rrdPath(host, s.name, 'iwinfo', 'stations'), range))).then(add) : null;
		const lat = this.probed() && this.latRange() && (this.boxes.lat || this.boxes.loss) ? this.v.latHist(this.latRange()) : null;
		const traffic = Promise.all([ read('AVERAGE'), read('MAX') ]);

		const show = (fade) => ([ [ avg, max ], stations, probes ]) => {
			if (!now())
				return;

			const times = avg?.times ?? [], at = new Map((max?.times ?? []).map((t, i) => [ t, i ]));
			const bits = (d, k, idx) => times.map((t, i) => { const x = d?.cols[k]?.[idx ? idx.get(t) : i]; return x == null ? null : x * 8; });
			const a = [ 0, 1 ].map((k) => bits(avg, k)), m = [ 0, 1 ].map((k) => bits(max, k, at));

			/* under a quarter of a day: the hour says more */
			if (this.free && range == '1d') {
				const from = a[0].findIndex((x) => x != null);

				if (from < 0 || from > times.length * .75) {
					this.free = false;
					this.range = '1h';
					this.rangesDraw();
					this.boxesDraw();
					return this.load();
				}
			}

			if (a[0].filter((x) => x != null).length < 3)
				return this.say(_('Needs More Data'), _('The chart starts when the router has measured for a few minutes.'));

			const l = this.alignLat(times, probes), latLive = l.pop();
			const c = stations ? align(times, stations.times.map((t, i) => [ t, stations.cols[0]?.[i] ])) : times.map(() => null);
			const first = times[a[0].findIndex((x) => x != null)];

			if (said)
				[ ...a, ...m ].forEach((l) => l.fill(null));

			this.hist = { times, said, since: this.since(first), labels: chart.labels(times, R.every, new Intl.DateTimeFormat(undefined, R.axis)), latLive,
				values: [ ...a, l.map((x) => x?.[0] ?? null), l.map((x) => x?.[3] ?? null), c ], detail: { max: m, lat: l } };
			this.draw(fade && key != this.key);
			this.key = key;
			this.put(this.traffic);
		};

		/* a new chart starts with the traffic: the others take longer */
		if (key != this.key)
			traffic.then((t) => show(true)([ t, null, null ]));
		return Promise.all([ traffic, conn, lat ]).then(show(false));
	},

	/* latency points into the chart's time slots: [ avg, min, max, loss% ] or null, as the mean of
	   the targets; one slot more than times: the probes after the last row, for the live point */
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

	/* -- the live point -- */

	/* rates of the counters at browser time t: { device: [ rx, tx ] in bit/s, or null before it has one } */
	live(t, rates) {
		const from = this.picked().filter((s) => rates[s.name] !== undefined), sum = [ 0, 0 ];

		if (!from.length || from.some((s) => !rates[s.name]))
			return;
		from.forEach((s) => [ 0, 1 ].forEach((k) => { sum[k] += rates[s.name][s.facing ? 1 - k : k]; }));
		this.tail.push([ t, ...(this.hist?.said ? [ null, null ] : sum) ]);
		if (this.range == '1h' || t - (this.drawn ?? 0) >= CALM)
			this.draw();
	},

	/* the history and one point more: the live counters since its last row */
	draw(fade) {
		const h = this.hist;

		if (!h || this.view == 'flows')
			return;

		const end = h.times[h.times.length - 1] || 0;

		this.tail = this.tail.filter((p) => p[0] > end);
		if (!this.tail.length)
			return this.traffic.update({ ...h, fade });

		const n = this.tail.length, t = this.drawn = this.tail[n - 1][0];
		const mean = (k) => h.said ? null : this.tail.reduce((a, p) => a + p[k], 0) / n, most = (k) => h.said ? null : this.tail.reduce((a, p) => Math.max(a, p[k]), 0);
		const wifi = this.view == 'wifi' ? new Set(this.picked().map((s) => s.name)) : null;
		const here = this.v.snap.late ? null : this.v.snap.clients.filter((c) => c.online && c.wireless && (!wifi || wifi.has(c.wireless.iface?.ifname))).length;
		const more = [ mean(1), mean(2), h.latLive?.[0] ?? null, h.latLive?.[3] ?? null, h.values[CONN].some((x) => x != null) ? here : null ];

		this.traffic.update({ fade, times: h.times.concat([ t ]), labels: h.labels, said: h.said, since: h.since, values: h.values.map((l, k) => l.concat([ more[k] ])),
			detail: { max: h.detail.max.map((l, k) => l.concat([ most(k + 1) ])), lat: h.detail.lat.concat([ h.latLive ?? null ]) } });
	},

	span(d, i) {
		const t = d.times[i], before = d.times[i - 1] ?? t - (d.times[i + 1] - t);

		return t == null ? '' : Number.isFinite(before) && this.time.formatRange ? this.time.formatRange(before, t) : this.time.format(t);
	},

	tip(d, i, hidden) {
		const rows = [], l = d.detail.lat?.[i], none = '—', ms = (v) => data.fmtMs(v, none);
		const rate = (v, arrow) => v == null ? (d.said ? _('Not known') : none) : `${arrow} ${data.fmtRate(v)}`;

		[ [ DOWN, _('Avg. Download'), _('Max. Download'), 'down', '↓' ], [ UP, _('Avg. Upload'), _('Max. Upload'), 'up', '↑' ] ].forEach(([ k, avg, max, cls, arrow ]) => {
			if (!hidden.has(k))
				rows.push({ label: avg, value: rate(d.values[k][i], arrow), cls }, { label: max, value: rate(d.detail.max[k][i], arrow), cls, sub: true });
		});
		if (!hidden.has(LAT))
			rows.push({ label: _('Avg. Latency'), value: ms(l?.[0]), cls: 'lat' }, { label: _('Min. Latency'), value: ms(l?.[1]), cls: 'lat', sub: true }, { label: _('Max. Latency'), value: ms(l?.[2]), cls: 'lat', sub: true });
		if (!hidden.has(LOSS))
			rows.push({ label: _('Packet Loss'), value: l?.[3] == null ? none : `${+l[3].toFixed(1)}%`, cls: 'loss' });
		if (!hidden.has(CONN))
			rows.push({ label: _('WiFi Devices'), value: d.values[CONN][i] == null ? none : String(Math.round(d.values[CONN][i])), cls: 'conn' });
		return { title: this.span(d, i), rows };
	},

	/* -- Flows -- */

	loadFlows(now) {
		const range = this.range, step = FLOW_STEP[range], end = Math.floor(Date.now() / 1000);
		const from = Math.ceil((end - SPAN[range]) / step) * step;

		return Promise.all([ L.resolveDefault(callFlowStatus(), null), L.resolveDefault(callFlowCounts(from, 'result', step), null) ]).then(([ st, r ]) => {
			if (!now())
				return;

			const open = E('a', { 'href': L.url('admin/insights') }, [ _('Open Flows') ]);

			this.totals = null;
			this.flowMode = st?.mode;
			if (!st?.running || st.mode == 'off') {
				this.boxesDraw();
				return this.say(_('Flows Are Not Recorded'), _('The router can keep a list of its connections in memory.'), open);
			}
			if (!r?.bars) {
				this.boxesDraw();
				return this.say(_('Needs an Update'), _('The recorder of this router cannot count by time yet.'), open);
			}

			const b = r.bars, times = b.allowed.map((n, i) => (b.from + (i + 1) * b.step) * 1000), R = chart.RANGES[range];
			/* before the oldest one that is kept there is nothing to say; the recorder's memory is a ring */
			const oldest = st.oldest_memory || st.oldest || end, known = (l) => l.map((n, i) => times[i] / 1000 <= oldest ? null : n);
			const sum = (l) => l.reduce((x, y) => x + y, 0);

			this.totals = { allowed: sum(b.allowed), blocked: sum(b.blocked) };
			this.boxesDraw();
			if (!this.totals.allowed && !this.totals.blocked)
				return st.mode == 'blocked' ? this.say(_('Nothing Blocked Yet'), _('This router records only the connections that it blocks.'), E('a', { 'href': L.url('admin/insights') }, [ _('Choose What Is Recorded') ])) :
					this.say(_('No Flows Yet'), null, open);
			this.flows.update({ times, labels: chart.labels(times, R.every, new Intl.DateTimeFormat(undefined, R.axis)), since: this.since(oldest * 1000),
				values: [ st.mode == 'blocked' ? times.map(() => null) : known(b.allowed), known(b.blocked) ] });
			this.put(this.flows);
		});
	},

	/* -- the health bars -- */

	/*
	 * One bar per connection over the chart's time. The connection in use has
	 * the latency probes (a point each 1 or 5 minutes), the others, and hours
	 * without probes, the hourly check (a few pings through each WAN). Green,
	 * yellow above latency.GOOD or with lost probes, red without an answer;
	 * nothing where the router did not look. A line that is passed on answers
	 * nobody here: its bar says when it was connected, also by the hour, and
	 * from the start of its session on.
	 */
	bars() {
		if (!this.got)
			return;

		const [ h, lists ] = this.got;
		const end = Date.now() / 1000, from = end - SPAN[this.range], cur = this.v.snap.uplink?.iface?.interface?.replace(/_?6$/, '');
		const wans = this.v.connections();
		const parts = (wan) => {
			const out = [], probes = new Map();
			/* the targets are asked one after the other, seconds apart: one round has one place */
			const step = Math.min(3600 * 6, Math.max(...(lists || []).map((r) => median((r?.points || []).slice(1).map((p, i) => p[0] - r.points[i][0]))), 1));

			if (wan == cur)
				(lists || []).forEach((r) => (r?.points || []).forEach(([ at, avg, , max, loss ]) => {
					const t = Math.round(at / step) * step;
					const o = probes.get(t) ?? { avg: null, max: null, loss: 100 };

					/* the target that answers best: one that is down is not the connection's fault */
					if ((+loss || 0) < o.loss || (avg != null && (o.avg == null || avg < o.avg)))
						probes.set(t, { avg: avg ?? o.avg, max: max ?? o.max, loss: Math.min(o.loss, +loss || 0) });
				}));

			const ts = [ ...probes.keys() ].sort((a, b) => a - b);
			const kind = (ms, loss) => ms == null || loss >= 100 ? 'bad' : ms > latency.GOOD || loss >= latency.LOSSY ? 'warn' : 'good';

			/* a round that came late leaves no hole */
			ts.forEach((t, i) => { const p = probes.get(t); out.push({ a: t - ts[i - 1] <= 2 * step ? ts[i - 1] : t - step, b: t, kind: kind(p.avg, p.loss), ...p, probes: true }); });
			/* the next round is on its way */
			if (ts.length && end - ts.at(-1) < 2.5 * step) out.at(-1).b = end;

			const mine = this.v.passed?.up && this.v.passed.uptime > 0 && wans.some((w) => w.passed && w.interface == wan) ? end - this.v.passed.uptime : null;

			if (mine != null)
				for (let a = mine, n = (end - from) / PIECES; a < end; a = Math.max(from, a) + n) out.push({ a, b: Math.max(from, a) + n, kind: 'good', avg: 0, loss: 0, probes: true });

			const first = mine ?? (ts.length ? ts[0] - step : Infinity);

			(h?.wans?.[wan] ?? []).forEach(([ t, ms ]) => { if (t < first) out.push({ a: t, b: Math.min(t + 3600, first), kind: kind(ms, 0), avg: ms, loss: ms == null ? 100 : 0 }); });
			return out.map((p) => ({ ...p, a: Math.max(from, p.a), b: Math.min(end, p.b) })).filter((p) => p.b > p.a).sort((a, b) => a.a - b.a);
		};
		const WHAT = { good: _('Good'), warn: _('High Latency'), bad: _('No Internet') };
		const tip = (p, passed) => passed ? [ p.kind == 'bad' ? _('Not connected') : _('Connected'), this.time.formatRange ? this.time.formatRange(p.a * 1000, p.b * 1000) : data.fmtDateTime(p.a) ].join('\n') : [ p.kind == 'warn' && p.loss >= latency.LOSSY ? _('Packet Loss') : WHAT[p.kind], this.time.formatRange ? this.time.formatRange(p.a * 1000, p.b * 1000) : data.fmtDateTime(p.a),
			p.avg != null ? `${_('Avg. Latency')}: ${data.fmtMs(p.avg)}` : null, p.max != null ? `${_('Max. Latency')}: ${data.fmtMs(p.max)}` : null, p.loss && p.avg != null ? `${_('Packet Loss')}: ${+p.loss.toFixed(1)}%` : null,
			p.probes ? null : h?.target ? _('Hourly check to %s').format(h.target) : _('Hourly check') ].filter(Boolean).join('\n');
		const rows = wans.map((w) => [ w, parts(w.interface) ]);

		this.health.hidden = !rows.length;
		dom.content(this.health, rows.map(([ w, list ]) => {
			const name = this.v.wanName(w), out = [], share = (s) => (s / (end - from) * 100).toFixed(3);

			/* good ones next to each other are one piece, a column of the grid long: its box says when */
			list.forEach((p) => {
				const o = out[out.length - 1];

				if (o && o.kind == 'good' && p.kind == 'good' && p.a - o.b < 1 && !o.probes == !p.probes && p.b - o.a <= (end - from) / PIECES) {
					o.n++; o.sum += p.avg; o.avg = o.sum / o.n; o.max = Math.max(o.max ?? 0, p.max ?? 0) || null; o.b = p.b; o.loss = Math.max(o.loss, p.loss);
				}
				else
					out.push({ ...p, n: 1, sum: p.avg });
			});

			return E('div', { 'class': 'u-dhrow' }, [
				E('span', { 'class': 'u-dhlbl', 'title': name, 'role': 'img', 'aria-label': name }, [ this.v.wanMark(w) ]),
				E('div', { 'class': 'u-dhealth' }, out.map((p) => E('i', { 'class': p.kind, 'style': `left:${share(p.a - from)}%;width:${share(p.b - p.a)}%`, 'data-tip': tip(p, w.passed) }))),
				E('button', { 'type': 'button', 'class': 'u-dhmore', 'aria-label': _('Details of %s').format(name), 'click': () => this.v.wanPanel(w) }, [ cui.icon('chevron-right') ])
			]);
		}));
	}
});

return baseclass.extend({
	/* for the host test */
	add, align, State,
	create: (v) => new State(v)
});
