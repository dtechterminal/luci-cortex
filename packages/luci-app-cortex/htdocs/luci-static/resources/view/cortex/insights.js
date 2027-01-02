'use strict';
'require view';
'require cortex.dom as dom';
'require cortex.data as data';
'require cortex.ui as cui';
'require cortex.chart as chart';
'require cortex.apps as apps';
'require cortex.nlbw as nlbw';
'require cortex.net as net';
'require cortex.filterbox as fb';
'require cortex.wans as wans';
'require rpc';
'require cortex.e as E';

/*
 * Cortex insights: Flows (cortex/flows.js) and Activity (traffic from
 * nlbwmon).
 * Licensed to the public under the Apache License 2.0.
 */

/* of a whole: "9.62 GB (13.9%)" */
const part = (n, all) => `${data.fmtBytes(n)} (${data.fmtShare(all ? n / all : 0)})`;
const share = (n, all) => E('span', { 'class': 'u-share' }, [ E('span', { 'class': 'u-bar' }, [ E('i', { 'style': `width:${data.fmtShare(all ? n / all : 0)}` }) ]), data.fmtShare(all ? n / all : 0) ]);
const NOBODY = '00:00:00:00:00:00';	/* where nlbwmon books what it cannot tie to a host */
const SUM = 8;		/* clients whose charts are added up */

/* nlbwmon knows a port, not an application: the picture is of its kind */
const appTag = (name) => E('span', { 'class': 'u-fl-side' }, [ name == apps.OTHER ? apps.icon(name) : apps.kind(name), E('span', { 'title': name }, [ name ]) ]);

const callKept = rpc.declare({ object: 'cortex.flows', method: 'kept', params: [ 'kind', 'range' ], expect: { '': {} } });
const KEPT = { '1w': _('Last 7 days (USB drive)'), '1m': _('Last 30 days (USB drive)') };

return view.extend({
	load() {
		return Promise.all([
			data.useStyles(),
			data.load(),
			nlbw.periods(),
			nlbw.names()
		]);
	},

	render([ , snap, periods, protos ]) {
		this.snap = snap;
		this.period = '';
		this.view = cui.store('cortex.ins.view') == 'flows' ? 'flows' : 'activity';
		this.mode = cui.store('cortex.ins.mode') == 'clients' ? 'clients' : 'apps';
		this.stats = cui.store('cortex.ins.stats') ?? true;
		this.range = cui.store('cortex.ins.range') || '1d';
		this.query = '';
		this.filters = {};
		this.picked = [];
		this.names = protos;

		this.periods = (periods && Array.isArray(periods.periods)) ? periods.periods.slice().sort().reverse() : [];
		this.groupsBox = E('div');
		this.sideBox = E('div', { 'class': 'u-ins-side' });
		this.search = cui.search(_('Search the table'), (q) => { this.query = q; this.draw(); });

		const phonebar = cui.side([
			cui.cap([ { id: 'flows', label: _('Flows'), icon: 'arrow-down-up' }, { id: 'activity', label: _('Activity'), icon: 'chart-column' } ], this.view, (v) => {
				if (v == this.view) return;
				this.view = v;
				cui.store('cortex.ins.view', v);
				this.show();
			}),
			this.sideBox
		]);

		this.table = new cui.Table([], { id: 'ins' });
		this.chartBox = E('div', { 'class': 'u-ins-chart' });
		this.hoursBox = E('div', { 'class': 'u-contents' });
		this.body = E('div', { 'class': 'u-ins u-card' }, [ this.chartBox, this.hoursBox, this.table.node, E('p', { 'class': 'u-muted u-ins-src' }, [ data.countNote(snap) ]), E('div', { 'class': 'u-tbl-bar' }, [ this.table.foot ]) ]);
		this.flowsBox = E('div', { 'class': 'u-contents' });
		this.show();
		/* the stored totals every 30 s; what moves between two bookings comes with the stream */
		data.poll(() => this.view == 'flows' || this.period || net.fed('usage') ? Promise.resolve() : this.fetch(), 30);

		return E('div', { 'class': 'u-list u-ins-page' }, [ phonebar, this.flowsBox, this.body ]);
	},

	/* one of the two; the other one asks the router nothing */
	show() {
		const on = this.view == 'flows';

		this.body.hidden = on;
		this.follow();
		/* Flows is as much again as the rest of this page: when somebody opens it */
		if (on)
			return (this.coming ??= L.require('cortex.flows').then((m) => {
				this.flows = new m.Page(this.snap, this.sideBox);
				dom.content(this.flowsBox, this.flows.node);
			})).then(() => this.view == 'flows' ? this.flows.start() : null);
		this.flows?.hide();
		this.drawSide();
		this.fetch();
		this.byHour();
	},

	/* which applications, by the hour: after the rest of the page */
	byHour() {
		(this.hoursComing ??= L.require('cortex.apphours').then((m) => { this.hours = new m.AppHours(); dom.content(this.hoursBox, this.hours.node); })).then(() => this.hours.refresh());
	},

	drawSide() {
		/* the sums of the USB drive, when one keeps them */
		if (!this.kept) {
			this.kept = [];
			L.resolveDefault(callKept('', ''), null).then((k) => {
				this.kept = k?.longer || [];
				if (this.kept.length && this.view != 'flows') this.drawSide();
			});
		}

		const sel = E('select', { 'aria-label': _('Accounting period'), 'change': (ev) => { this.period = ev.target.value; this.follow(); this.fetch(); } },
			[ E('option', { 'value': '' }, [ _('Current period') ]) ].concat(this.kept.filter((id) => KEPT[id]).map((id) => E('option', { 'value': id, 'selected': id == this.period ? '' : null }, [ KEPT[id] ])), this.periods.map((p) => E('option', { 'value': p, 'selected': p == this.period ? '' : null }, [ `${_('Period from')} ${p}` ]))));
		this.metric = E('span', { 'class': 'u-ins-metric-v' });

		dom.content(this.sideBox, [
			E('div', { 'class': 'u-ins-stats' }, [
				cui.toggle(_('Stats'), this.stats, (on) => { this.stats = on; cui.store('cortex.ins.stats', on); this.drawChart(); }),
				E('div', { 'class': 'u-ins-metric' }, [ E('i', { 'class': 'u-ins-sw' }), this.of = E('span'), this.metric ])
			]),
			E('div', { 'class': 'u-ins-ranges' }, [ cui.cap([ [ '1h', '30m' ], [ '1h', '1h' ], [ '1d', '1D' ], [ '1w', '1W' ], [ '1m', '1M' ] ]
				.map(([ id, label ], i) => ({ id: i ? id : '30m', label })), this.range, (id) => {
					this.range = id == '30m' ? '1h' : id;
					cui.store('cortex.ins.range', this.range);
					this.drawChart(id == '30m');
				}, 'u-cap-sm') ]),
			/* whom the list beside it is about; the table shows the others */
			cui.group('ins.anchor', _('Anchor by'), [ E('div', { 'class': 'u-fradios' }, [ [ 'clients', _('Applications') ], [ 'apps', _('Clients') ] ].map(([ id, label ]) =>
				E('label', { 'class': 'u-fcheck' }, [ E('input', { 'type': 'radio', 'name': 'ins-anchor', 'checked': this.mode == id ? '' : null, 'change': () => {
					this.mode = id;
					this.filters = {};
					this.picked = [];
					this.box = null;
					cui.store('cortex.ins.mode', id);
					this.draw();
					this.drawChart();
				} }), E('span', {}, [ label ]) ]))) ]),
			this.groupsBox,
			cui.group('ins.period', _('Accounting Period'), [ E('div', { 'class': 'u-fgrp-sel' }, [ sel ]),
				E('p', { 'class': 'u-muted u-ins-pnote' }, [ _('Totals cover the bandwidth monitor accounting period, not the chart range.') ]) ]),
			this.search,
			this.linkBox = E('div', { 'class': 'u-contents' })
		]);
		this.drawChart();
	},

	/* -- Activity -------------------------------------------------------- */

	/* the line to the Internet, or the clients that were picked */
	drawChart(half) {
		const s = this.snap, host = s.board?.hostname, lan = s.lan?.l3_device || s.lan?.device, R = chart.RANGES[this.range];
		/* a line that is passed on carries the home's traffic; else every connection that is up */
		const lines = wans.connections(s), line = lines.find((w) => w.passed), up = [ ...new Set((line ? [ line ] : lines.filter((w) => w.up)).map(wans.wanDev).filter(Boolean)) ];
		const who = this.mode == 'apps' && this.picked.length <= SUM ? this.picked.filter((m) => m != NOBODY) : [];
		const none = (text) => dom.content(this.chartBox, cui.empty('chart-no-axes-column', _('Needs More Data'), text));
		const req = this.chartReq = (this.chartReq || 0) + 1;

		dom.content(this.of, [ !who.length ? _('Internet Activity') : who.length == 1 ? this.known?.[who[0]]?.display ?? who[0] : _('%d Clients').format(who.length) ]);
		this.metric.textContent = '';
		if (!this.stats)
			return dom.content(this.chartBox, '');

		this.chart ??= chart.create({ title: _('Internet Activity'), height: innerWidth < 768 ? 240 : 440, vgrid: true, fmt: (v) => data.fmtRate(v), series: chart.UPDOWN });
		if (!who.length && (!host || !(up.length || lan)))
			return none(_('The router has no interface with traffic counters.'));

		/* the LAN's own counter sees the home from the other side */
		const read = (dev) => chart.rrd(data.rrdPath(host, dev), this.range).then((d) => {
			const c = (d?.cols || []).map((a) => a.map((v) => v == null ? null : v * 8));

			return { data: d ? { times: d.times || [], values: up.length ? [ c[0] || [], c[1] || [] ] : [ c[1] || [], c[0] || [] ] } : null };
		});

		return Promise.all(who.length ? who.map((m) => chart.client(m, this.range)) : (up.length ? up : [ lan ]).map(read)).then((l) => this.addUp(l)).then(({ times, values }) => {
			if (req != this.chartReq)
				return;

			if (half && times.length) {
				const cut = Math.max(0, times.findIndex((t) => t >= Date.now() - 1800000));

				times = times.slice(cut);
				values = values.map((v) => v.slice(cut));
			}

			const total = (a) => a.reduce((n, v, i) => n + (v || 0) / 8 * (i ? (times[i] - times[i - 1]) / 1000 : 0), 0);

			this.metric.textContent = data.fmtBytes(total(values[0]) + total(values[1]));
			if (values[0].filter((v) => v != null).length < 3)
				return none(who.length ? _('The router has counted this client for a few minutes only.') : _('The statistics service has just begun. A power cut clears what it has.'));

			this.chart.update({ times, values, labels: chart.labels(times, this.range == '1d' && innerWidth > 1400 ? R.every / 2 : R.every, new Intl.DateTimeFormat(undefined, R.axis)) });
			dom.content(this.chartBox, [ up.length || who.length ? '' : E('p', { 'class': 'u-muted u-ins-src' }, [ _('No Internet connection is configured; showing the LAN bridge.') ]), this.chart.node ]);
		});
	},

	/* several charts as one: they are sampled at the same times */
	addUp(list) {
		const at = new Map();

		list.forEach(({ data: d }) => d?.times.forEach((t, i) => {
			const v = at.get(t) ?? [ null, null ];

			[ 0, 1 ].forEach((k) => { if (d.values[k][i] != null) v[k] = (v[k] ?? 0) + d.values[k][i]; });
			at.set(t, v);
		}));

		const times = Array.from(at.keys()).sort((a, b) => a - b);

		return { times, values: [ 0, 1 ].map((k) => times.map((t) => at.get(t)[k])) };
	},

	/* live totals: only of the current period, and only while they show */
	follow() {
		const on = this.view != 'flows' && !this.period;

		if (on == !!this.now)
			return;
		this.now = on ? nlbw.running() : null;
		net.feed('usage', !on ? null : (m) => {
			if (this.now.add(m))
				this.fetch();
			else
				this.draw(true);
		});
	},

	fetch() {
		const now = this.now;
		const period = this.period;
		const args = [ 'download', '-g', 'mac,proto,port', '-o', '-rx_bytes' ];

		if (this.period)
			args.push('-t', this.period);

		return (KEPT[period] ? L.resolveDefault(callKept('usage', period), null) : nlbw.run(args)).then((j) => {
			var rows = [];

			if (j && Array.isArray(j.columns)) {
				var col = {};
				j.columns.forEach((c, i) => col[c] = i);
				(j.data || []).forEach((r) => rows.push({
					mac: String(r[col.mac] || '').toUpperCase(), proto: r[col.proto], port: r[col.port],
					conns: r[col.conns] || 0, rx: r[col.rx_bytes] || 0, tx: r[col.tx_bytes] || 0
				}));
			}

			/* meanwhile another period was chosen */
			if (now !== this.now || period != this.period)
				return;
			this.raw = Array.isArray(j?.columns) ? rows : null;
			this.hours?.refresh();
			if (j) now?.read(rows);
			this.draw();
		});
	},

	appName(proto, port) {
		/* what the USB drive keeps as one row a day (cortex/charthistory.uc) */
		if (proto == '-') return _('Other');
		var service = [ proto || _('Protocol'), port || null ].filter(Boolean).join('/');
		return this.names[nlbw.key(proto, port)] || _('Unknown (%s)').format(service);
	},

	download() {
		var period = KEPT[this.period] || this.period || _('Current period');
		var subject = this.mode == 'clients' ? _('Client') : _('Application');
		var columns = [ subject, _('Period'), _('Download bytes'), _('Upload bytes'), _('Connections') ];
		var rows = (this.table.rows || []).filter((row) => !row.pin).map((row) => [ row.name, period, row.rx, row.tx, row.conns ]);
		cui.downloadCSV('cortex-activity.csv', [ columns, ...rows ]);
	},

	rows() {
		var by = Object.create(null);
		var clients = {};

		this.snap.clients.forEach((c) => clients[c.mac] = c);

		Object.values(this.snap.devices || {}).forEach((d) => {
			if (d.mac) clients[String(d.mac).toUpperCase()] ??= { display: this.snap.board?.hostname || _('This router'), kind: 'gateway', vendor: _('This router') };
		});

		this.known = clients;

		const other = new Map();

		((net.fed('usage') && this.now?.rows()) || this.raw || []).forEach((r) => {
			const c = clients[r.mac];
			const app = this.appName(r.proto, r.port);
			const k = this.mode == 'clients' ? r.mac : app, o = this.mode == 'clients' ? app : r.mac;

			other.set(o, (other.get(o) || 0) + r.rx + r.tx);
			if (this.picked.length && !this.picked.includes(o))
				return;

			const e = by[k] ??= this.mode == 'clients' ?
				{ id: k, mac: r.mac, name: c ? c.display : (r.mac == NOBODY ? _('Unattributed') : r.mac), kind: c ? c.kind : 'generic', dev: c?.dev,
				  ip: c?.ip, vendor: c?.vendor || data.vendorHint(r.mac), apps: {}, conns: 0, rx: 0, tx: 0 } :
				{ id: k, name: app, proto: String(r.proto), port: r.port, apps: {}, conns: 0, rx: 0, tx: 0 };

			e.conns += r.conns;
			e.rx += r.rx;
			e.tx += r.tx;
			e.apps[o] = (e.apps[o] || 0) + r.rx + r.tx;
		});

		this.other = Array.from(other).sort((a, b) => b[1] - a[1]).map(([ k ]) => k);

		return Object.values(by).map((e) => Object.assign(e, { total: e.rx + e.tx, n: Object.keys(e.apps).length }));
	},

	columns(total) {
		const byApp = this.mode != 'clients', down = (r) => E('span', { 'class': 'u-down' }, [ data.fmtBytes(r.rx) ]), up = (r) => E('span', { 'class': 'u-up' }, [ data.fmtBytes(r.tx) ]);
		const all = () => E('span', { 'class': 'u-fl-side' }, [ data.icon('layers'), E('span', {}, [ _('All Traffic') ]) ]);

		return [
			byApp ? { key: 'name', w: 300, title: _('Application'), fixed: true, phone: true, cls: 'u-c-name', render: (r) => r.pin ? all() : appTag(r.name) } :
				{ key: 'name', w: 300, title: _('Client'), fixed: true, phone: true, action: true, cls: 'u-c-name', render: (r) => r.pin ? all() : E('span', { 'class': 'u-name' }, [ cui.client(r, 20),
					E('span', { 'class': 'u-name-t' }, [ E('span', {}, [ r.name ]), E('span', { 'class': 'u-sub' }, [ r.ip || r.mac ]) ]) ]) },
			{ key: 'total', w: 216, title: _('Total Data (Traffic %)'), live: true, render: (r) => r.pin ? data.fmtBytes(r.total) : part(r.total, total) },
			{ key: 'rx', w: 150, title: _('Download'), phone: true, live: true, render: down },
			{ key: 'tx', w: 150, title: _('Upload'), live: true, render: up },
			{ key: 'topname', w: 266, title: byApp ? _('Top Client') : _('Top Application'), live: true, value: (r) => this.top(r)?.name, render: (r) => this.topCell(r) },
			{ key: 'n', w: 110, title: byApp ? _('Clients') : _('Applications'), live: true },
			{ key: 'share', title: _('Share'), hidden: true, live: true, value: (r) => r.total, render: (r) => share(r.total, total) },
			byApp ? { key: 'proto', title: _('Protocol'), hidden: true } : { key: 'ip', title: _('IP Address'), hidden: true },
			byApp ? { key: 'port', title: _('Port'), hidden: true, render: (r) => r.port ? String(r.port) : '-' } : { key: 'vendor', title: _('Vendor'), hidden: true },
			{ key: 'conns', title: _('Connections'), hidden: true }
		];
	},

	/* who or what moved most of it: { key, name, n } */
	top(r) {
		const key = Object.keys(r.apps).reduce((a, b) => a == null || r.apps[b] > r.apps[a] ? b : a, null);

		return key == null ? null : { key, n: r.apps[key], name: this.mode == 'clients' ? key : this.nameOf(key) };
	},

	nameOf(mac) { return this.known?.[mac]?.display || (mac == NOBODY ? _('Unattributed') : mac); },

	topCell(r) {
		const t = this.top(r);

		if (!t)
			return null;
		if (this.mode == 'clients')
			return E('span', { 'class': 'u-ins-top' }, [ appTag(t.name), E('span', {}, [ part(t.n, r.total) ]) ]);

		const c = this.known?.[t.key];

		return E('span', { 'class': 'u-ins-top' }, [ c ? cui.client(c, 20) : '', c?.mac ? E('a', { 'href': data.clientUrl(t.key) }, [ t.name ]) : E('span', {}, [ t.name ]), E('span', {}, [ part(t.n, r.total) ]) ]);
	},

	/* the row above all others */
	sum(rows) {
		const apps = Object.create(null), of = (k) => rows.reduce((n, r) => n + r[k], 0);

		rows.forEach((r) => Object.entries(r.apps).forEach(([ k, v ]) => apps[k] = (apps[k] || 0) + v));

		return { id: 'all', pin: true, name: _('All Traffic'), apps, n: Object.keys(apps).length, rx: of('rx'), tx: of('tx'), total: of('total'), conns: of('conns') };
	},

	/* whom the table is about: a list with a search, the busiest first */
	pickBox() {
		const byApp = this.mode != 'clients';

		this.box ??= new fb.FilterBox({ title: byApp ? _('Clients') : _('Applications'), values: () => this.picked,
			options: () => this.other.map((k) => ({ value: k, label: this.mode == 'clients' ? k : this.nameOf(k), node: () => this.mode == 'clients' ? appTag(k) : E('span', { 'class': 'u-fl-side' }, [ cui.client(this.known[k] ?? { kind: 'generic' }, 20), E('span', { 'title': this.nameOf(k) }, [ this.nameOf(k) ]) ]) })),
			pick: (v, on) => { this.picked = on ? [ ...new Set([ ...this.picked, ...v ]) ] : this.picked.filter((x) => !v.includes(x)); this.draw(); this.drawChart(); } });
		this.box.draw();

		return cui.group('ins.pick', byApp ? _('Clients') : _('Applications'), [ this.box.node ]);
	},

	/* live: only the numbers changed */
	draw(live) {
		if (this.view == 'flows')
			return;

		const [ id, title, fn ] = this.mode == 'clients' ? [ 'vendor', _('Vendor'), (r) => r.vendor ] : [ 'proto', _('Protocol'), (r) => r.proto ];
		const q = this.query, all = this.rows();
		const searched = all.filter((r) => !q || [ r.name, r.ip, r.mac, r.proto, r.port ].some((v) => v != null && String(v).toLowerCase().includes(q)));
		const rows = searched.filter((r) => !this.filters[id] || this.filters[id].includes(fn(r)));
		const total = rows.reduce((n, r) => n + r.total, 0);

		if (rows.length)
			rows.unshift(this.sum(rows));
		if (live && this.table.rows) {
			this.table.cols = this.columns(total);
			this.table.live(rows);
			return;
		}

		const counts = {};

		searched.forEach((r) => { const v = fn(r); if (v != null) counts[v] = (counts[v] || 0) + 1; });

		const keys = Object.keys(counts).sort((a, b) => counts[b] - counts[a] || a.localeCompare(b)).slice(0, 12);

		dom.content(this.groupsBox, [ this.other.length ? this.pickBox() : '', keys.length > 1 ? cui.group('ins.' + id, title, keys.map((k) => cui.check(k, counts[k], (this.filters[id] || []).includes(k), (on) => {
			const f = (this.filters[id] || []).filter((x) => x != k).concat(on ? k : []);

			if (f.length) this.filters[id] = f; else delete this.filters[id];
			this.draw();
		}))) : '' ]);

		dom.content(this.linkBox, cui.links([
			[ _('Clear Filters'), () => { this.filters = {}; this.picked = []; this.search.querySelector('input').value = ''; this.query = ''; this.draw(); this.drawChart(); }, !q && !this.picked.length && !this.filters[id] ],
			[ _('Customize Columns'), () => this.table.customize() ],
			[ _('Download activity CSV'), () => this.download() ],
			[ _('Bandwidth Monitor Settings'), () => location.href = L.url('admin/services/nlbw/config') ]
		]));

		this.table.cols = this.columns(total);
		this.table.opts = {
			id: 'ins-' + this.mode, rowKey: 'id', noun: this.mode == 'clients' ? _('Clients') : _('Applications'),
			onclick: this.mode == 'clients' ? (r) => { location.href = data.clientUrl(r.mac); } : null,
			canOpen: (r) => r.mac && r.mac != NOBODY,
			noData: wans.connections(this.snap).some((w) => w.passed) ? [ _('No traffic of its own'), _('The line is passed on. The router behind counts what each device uses.') ] : [ _('There is no traffic on this network.'), '' ],
			unavailable: () => this.raw == null ? [ _('Activity unavailable'),
				KEPT[this.period] ? _('The USB drive does not answer.') : _('The bandwidth monitor (nlbwmon) is not running or returned no data.') ] : null
		};
		this.table.sort = cui.store('cortex.sort.ins-' + this.mode) || { key: 'total', dir: -1 };

		if (!this.table.cols.some((c) => c.key == this.table.sort.key))
			this.table.sort = { key: 'total', dir: -1 };

		this.table.shown = cui.store('cortex.cols.ins-' + this.mode);
		this.table.update(rows, q || this.picked.length || Object.keys(this.filters).length);
	},

	handleSave: null,
	handleSaveApply: null,
	handleReset: null
});
